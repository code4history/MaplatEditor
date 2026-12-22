// パネル（v2）の Editor 側の通信。この部品だけが iframe を作成・除去する。
// 検査済みの URL に使い捨ての乱数を fragment として足して本文を読み込み、
// 本文 SDK が MessageChannel を作り hello と共に 1 つの port を移譲してくるのを受け取り、
// 以降は port 上の JSON 文字列で通信する（hello 以外の窓間の通信は無い）。
// 監視と sandbox は URL を設定する前に準備し、初回の実文書の load だけを受け入れる。
import type { PanelStateValue } from "./contract";
import {
  checkEditorToPanel,
  checkPanelHello,
  checkPanelToEditor,
  parsePortMessage,
  serializePortMessage,
} from "./panelProtocol";

/** この世代を続けられなくなった理由（固定。自由文は表示も記録もしない） */
export type PanelChannelFailureCode = "random" | "document" | "hello" | "protocol";

export interface PanelChannelEvents {
  /** 本文が start に答えて要素の定義を確認した（初期値を送れる） */
  onReady(): void;
  /** 描画が済んだ（更新を送れる） */
  onMounted(): void;
  /** 本文が自ら閉じた（Escape など） */
  onClose(): void;
  /** 本文が固定符号の error を送ってきた */
  onError(code: "definition" | "render" | "protocol"): void;
  /**
   * この世代を続けられなくなった。通信と枠内文書は既に破棄してある。
   * openPanelChannel の呼び出しの中で届くことがある（乱数が使えないとき）。
   */
  onFailure(code: PanelChannelFailureCode): void;
}

export interface PanelChannel {
  /** この部品が作った iframe（題・寸法など枠の飾りは呼び出し側が付ける） */
  readonly frame: HTMLIFrameElement | null;
  /** この世代の終了。監視・port・iframe を片付ける。重複呼び出しは無害 */
  dispose(): void;
  /** 初期値を一度送る。ready の後でなければ送らない */
  sendInit(state: PanelStateValue): void;
  /** 全量を送る。mounted の後でなければ送らない */
  sendUpdate(state: PanelStateValue): void;
}

/** sandbox 付き iframe の窓が hello で届けてくる origin（文字列の null） */
const SANDBOX_ORIGIN = "null";
/** 使い捨ての乱数の長さ（128 bit を 32 桁の十六進で表す） */
const NONCE_BYTES = 16;

/** 通信の位相: hello と load が揃い start を送る前 → ready を受けた → 初期値を送った → mounted を受けた */
type Phase = "arming" | "ready" | "init-sent" | "mounted" | "done";

/**
 * 通信を開く。呼び出し側は検査済みの URL と要素名を渡す。乱数が使えなければ
 * onFailure("random") を返して何も作らない。失敗・close・error の後は呼び出し側が
 * dispose を呼ばなくても通信と文書は破棄済みになる。
 */
export function openPanelChannel(options: {
  container: HTMLElement;
  url: string;
  element: string;
  events: PanelChannelEvents;
}): PanelChannel {
  const { container, url, element, events } = options;
  let nonce: string;
  try {
    const bytes = new Uint8Array(NONCE_BYTES);
    crypto.getRandomValues(bytes);
    nonce = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    events.onFailure("random");
    return deadChannel();
  }

  const frame = document.createElement("iframe");
  frame.sandbox = "allow-scripts";
  frame.referrerPolicy = "no-referrer";
  let phase: Phase = "arming";
  let heldPort: MessagePort | null = null;
  let adopted = false;
  let loadSeen = false;
  let done = false;
  let windowHandler: ((event: MessageEvent) => void) | null = null;
  let loadHandler: ((event: Event) => void) | null = null;

  const closePorts = (ports: ReadonlyArray<MessagePort | null> | undefined): void => {
    for (const port of ports ?? []) {
      try {
        port?.close();
      } catch {
        // 閉じ損ねても処理を続ける
      }
    }
  };

  /** この世代の後始末。監視・port・iframe を片付ける（重複呼び出しは無害） */
  const teardown = (): void => {
    if (done) return;
    done = true;
    if (windowHandler !== null) window.removeEventListener("message", windowHandler);
    if (loadHandler !== null) frame.removeEventListener("load", loadHandler);
    heldPort?.close();
    heldPort = null;
    frame.remove();
  };

  const fail = (code: PanelChannelFailureCode): void => {
    if (done) return;
    teardown();
    events.onFailure(code);
  };

  /**
   * init・update を規定の欄だけで組み立てて、値とバイト数を確かめてから送る。
   * 通らなければ false（呼び出し側は固定理由で落とす）。余分な欄は組み立ての時に置かない。
   */
  const sendState = (type: "init" | "update", state: PanelStateValue): boolean => {
    const message = {
      type,
      locale: state.locale,
      theme: state.theme,
      revision: state.revision,
      context: state.context === null ? null : { pointCount: state.context.pointCount },
    };
    const checked = checkEditorToPanel(message);
    if (!checked.ok) return false;
    const serialized = serializePortMessage(checked.message);
    if (!serialized.ok) return false;
    heldPort?.postMessage(serialized.text);
    return true;
  };

  /** start を一度だけ送り、port の通信を始める */
  const adopt = (): void => {
    if (adopted || done) return;
    adopted = true;
    const port = heldPort;
    if (port === null) return;
    port.onmessage = (event: MessageEvent) => {
      if (done) return;
      const parsed = parsePortMessage(event.data);
      if (!parsed.ok) {
        fail("protocol");
        return;
      }
      const checked = checkPanelToEditor(parsed.value);
      if (!checked.ok) {
        fail("protocol");
        return;
      }
      const message = checked.message;
      if (message.type === "ready") {
        if (phase !== "arming") {
          fail("protocol");
          return;
        }
        phase = "ready";
        events.onReady();
        return;
      }
      if (message.type === "mounted") {
        // 初期値を送った後でだけ受け入れる（ready と初期値送信済みは別の状態）
        if (phase !== "init-sent") {
          fail("protocol");
          return;
        }
        phase = "mounted";
        events.onMounted();
        return;
      }
      if (message.type === "close") {
        teardown();
        events.onClose();
        return;
      }
      teardown();
      events.onError(message.code);
    };
    const start = serializePortMessage({ type: "start", element });
    if (!start.ok) {
      fail("protocol");
      return;
    }
    port.postMessage(start.text);
  };

  loadHandler = () => {
    if (done) return;
    // 初回の実文書だけを受け入れる。二度目の load は再読込なので失効
    if (loadSeen) {
      fail("document");
      return;
    }
    loadSeen = true;
    if (heldPort !== null && !adopted) adopt();
  };
  frame.addEventListener("load", loadHandler);

  windowHandler = (event: MessageEvent) => {
    if (done) return;
    const ports: readonly MessagePort[] = event.ports ?? [];
    // 別窓の送信は無視する。ほかの機能の port かもしれないので触れない
    if (frame.contentWindow === null || event.source !== frame.contentWindow) return;
    // hello の移譲は一度だけ。採用済み・保留済みの再送には通信を交換しない
    if (adopted || heldPort !== null) {
      closePorts(ports);
      return;
    }
    const checked = checkPanelHello(event.data);
    const origin: unknown = event.origin;
    if (
      !checked.ok ||
      origin !== SANDBOX_ORIGIN ||
      checked.hello.nonce !== nonce ||
      ports.length !== 1
    ) {
      fail("hello");
      closePorts(ports);
      return;
    }
    heldPort = ports[0];
    if (loadSeen) adopt();
  };
  window.addEventListener("message", windowHandler);

  // URL に使い捨ての乱数を fragment として付けるのは iframe に設定する直前だけ。
  // DOM に足す前に src を置く: src の無い iframe を足すと about:blank の load が起き、
  // その後の本文の load を二度目（再読込）と誤るので、初回の load を本文に揃える。
  frame.src = `${url}#${nonce}`;
  container.appendChild(frame);

  return {
    frame,
    dispose: teardown,
    sendInit(state: PanelStateValue): void {
      // 初期値は一度だけ。ready の後だけ送り、送ったら mounted を待つ状態へ移る
      if (done || phase !== "ready") return;
      if (!sendState("init", state)) {
        fail("protocol");
        return;
      }
      phase = "init-sent";
    },
    sendUpdate(state: PanelStateValue): void {
      if (done || phase !== "mounted") return;
      if (!sendState("update", state)) {
        fail("protocol");
      }
    },
  };
}

function deadChannel(): PanelChannel {
  return { frame: null, dispose: () => {}, sendInit: () => {}, sendUpdate: () => {} };
}
