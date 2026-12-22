// パネル（v2）の本文側 SDK。固定 SDK として、配信の単一 HTML に同梱される。
// 配信台帳や親ページの実装は含まない。port 上の値の受信検査は引数で受け取る
// （配信ビルドが Editor と本文 SDK の共用の値検査を渡す）。親 origin は配信時に固定 SDK に
// 埋め込む（要求の自己申告を使わない。ワイルドカードにしない）。
// SDK は location の fragment の使い捨ての値を読み、MessageChannel を作り、
// hello {v:1, nonce} と port を 1 つ移譲した後に start を待つ。ready は要素の
// 定義に成功した場合だけ、mounted は init で要素を生成・描画した後だけ送る。
import type { EditorToPanel, PanelHello, PanelToEditor } from "./contract";

/** port 上で受け取った値 1 つの受信検査（文字列型 → 文字数 → バイト数 → JSON 解析の順の物） */
export interface PanelSdkParseResult {
  ok: boolean;
  value?: unknown;
}

/** Editor → 本文（port 上）の受信検査 */
export interface PanelSdkCheckResult {
  ok: boolean;
  message?: EditorToPanel;
}

/** 配信ビルドが SDK に渡す受信検査（通信契約の型に沿う） */
export interface PanelSdkChecks {
  parsePortMessage(value: unknown): { ok: true; value: unknown } | { ok: false };
  checkEditorToPanel(value: unknown): { ok: true; message: EditorToPanel } | { ok: false };
}

/** SDK が要素に渡す表示値（表示値だけ。port・nonce・lease は渡さない） */
export interface PanelDisplayValue {
  lang: string;
  /** 宣言の context が省略・none、または本文に点数を渡さないときは null */
  pointCount: number | null;
}

/** このビルドの要素が SDK から表示値を受け取る口 */
export interface PanelElementLike {
  applyPanelDisplay(values: PanelDisplayValue): void;
}

/** light 固定の共通の色変数（dark は予約）。SDK が要素に設定する */
const LIGHT_COLOR_VARIABLES: Readonly<Record<string, string>> = Object.freeze({
  "--panel-background": "#ffffff",
  "--panel-foreground": "#1f2933",
  "--panel-accent": "#2563eb",
  "--panel-muted": "#6b7280",
});

type SdkPhase = "waiting-start" | "waiting-init" | "mounted" | "closed" | "failed";

/**
 * 本文の起動を始める。使い捨ての値が URL の fragment に無ければ何も起きない。
 * 以後の例外・手順違反は固定符号の error で親に伝え、通信を閉じる。
 */
export function startPanelSdk(options: {
  /** 配信時に埋め込む許可済み親 origin（hello の targetOrigin） */
  parentOrigin: string;
  /** このビルドの要素名（start の要素名と対応させる） */
  element: string;
  /** 要素の定義。start まで実行しないファクトリに包む */
  elementFactory(): CustomElementConstructor;
  /** 通信契約の型に沿う受信検査 */
  checks: PanelSdkChecks;
}): void {
  const { parentOrigin, element, elementFactory, checks } = options;
  // iframe の外で開かれた時と、親 origin が 1 つに決まらない値の時は何もしない
  if (!parent || (parent as unknown) === globalThis || !isSingleParentOrigin(parentOrigin)) return;
  const hash: string = location.hash;
  const nonce = hash.startsWith("#") ? hash.slice(1) : hash;
  if (nonce === "") return;

  const channel = new MessageChannel();
  const port = channel.port1;
  let phase: SdkPhase = "waiting-start";
  let instance: (PanelElementLike & HTMLElement) | null = null;
  // 世代内で単調増加する番号。初期化の時の値を保ち、更新では今の値以下を無視する
  let revision: number | null = null;

  const send = (message: PanelHello | PanelToEditor | EditorToPanel): void => {
    port.postMessage(JSON.stringify(message));
  };
  const stop = (code: "definition" | "render" | "protocol"): void => {
    phase = "failed";
    send({ type: "error", code });
    port.close();
  };

  /** 要素に表示値を渡す。更新は差分を蓄積せず全量を置き換える */
  const applyValues = (message: { locale: string; context: null | { pointCount: number } }): void => {
    const target = instance;
    if (target === null) throw new Error("the element is not mounted");
    document.documentElement.lang = message.locale;
    for (const [name, value] of Object.entries(LIGHT_COLOR_VARIABLES)) {
      target.style.setProperty(name, value);
    }
    target.applyPanelDisplay({ lang: message.locale, pointCount: message.context === null ? null : message.context.pointCount });
  };

  port.onmessage = (event: MessageEvent) => {
    if (phase === "failed" || phase === "closed") return;
    const parsed = checks.parsePortMessage(event.data);
    if (!parsed.ok) {
      stop("protocol");
      return;
    }
    const checked = checks.checkEditorToPanel(parsed.value);
    if (!checked.ok) {
      stop("protocol");
      return;
    }
    const message = checked.message;
    if (message.type === "start") {
      if (phase !== "waiting-start") {
        stop("protocol");
        return;
      }
      if (message.element !== element) {
        stop("definition");
        return;
      }
      try {
        customElements.define(element, elementFactory());
      } catch {
        stop("definition");
        return;
      }
      phase = "waiting-init";
      send({ type: "ready" });
      return;
    }
    if (message.type === "init") {
      if (phase !== "waiting-init") {
        stop("protocol");
        return;
      }
      try {
        const created = document.createElement(element) as HTMLElement & Partial<PanelElementLike>;
        if (typeof created.applyPanelDisplay !== "function") {
          stop("definition");
          return;
        }
        instance = created as PanelElementLike & HTMLElement;
        document.body.appendChild(instance);
        revision = message.revision;
        applyValues(message);
      } catch {
        instance = null;
        stop("render");
        return;
      }
      phase = "mounted";
      send({ type: "mounted" });
      return;
    }
    if (phase !== "mounted") {
      stop("protocol");
      return;
    }
    // 初期化の時の番号を基準に、今の値以下の更新（逆順・同じ番号の再送）は無視する
    if (revision !== null && message.revision <= revision) return;
    try {
      applyValues(message);
      revision = message.revision;
    } catch {
      stop("render");
    }
  };

  document.addEventListener("keydown", (event: KeyboardEvent) => {
    if (phase === "failed" || phase === "closed") return;
    if (event.key !== "Escape") return;
    if (event.isComposing || event.keyCode === 229) return; // IME の変換の取り消し
    phase = "closed";
    send({ type: "close" });
    port.close();
  });

  parent.postMessage({ type: "hello", v: 1, nonce }, parentOrigin, [channel.port2]);
}

/** 親 origin が、資格情報・パス・query・fragment の無い 1 つの origin であるか */
function isSingleParentOrigin(value: string): boolean {
  if (value === "*" || value === "null" || /[?#@]/.test(value)) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:" && parsed.protocol !== "app:") return false;
  return parsed.hostname !== "" && (parsed.pathname === "" || parsed.pathname === "/");
}
