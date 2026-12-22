// パネル（v2）の画面の合成部品（MapEdit が読む側）。
// 列挙（行・無効の理由）と選択・枠の表示状態をここから出し、寿命と交代は
// panelSession が持つ。表は hostPort の取り出しの関数から、配信機能は内部の
// 取得関数から読む（画面や試験が自分で作った物を渡すこともできる）。
// プラグインを登録しないホストでは配信機能が null のままなので、行は常に空で
// 何も出ない（入口・空の領域・余分な Tab 停止を生じさせない）。
import { getCurrentScope, onScopeDispose, shallowRef, watch, type Ref } from "vue";
import type { PanelHost } from "../plugins/contract";
import { activeContributions, foldPluginId } from "../plugins/contributions";
import { getEditorPluginHostPort, getEditorPluginPanelHost, type EditorPluginHostPort } from "../plugins/hostPort";
import { resolveLocalized } from "../plugins/localize";
import { panelRowStatus } from "../plugins/panelAsset";
import {
  openPanelSession,
  type PanelRowIdentity,
  type PanelSessionFailure,
  type PanelTimers,
} from "../plugins/panelSession";
import type { openPanelChannel } from "../plugins/panelChannel";

/** 候補（選ぶ部品へ渡す行）。安定名は畳んだプラグイン id ＋「/」＋パネル id */
export interface PluginPanelRowView {
  /** 登録し直しで表の key が変わっても同じ名前 */
  name: string;
  /** 宣言の title を今の言語で解決したもの。空白だけなら name */
  title: string;
  /** manifest.name（提供元）を今の言語で解決したもの */
  provider: string;
  /** 同じ題の行があるときだけ、見分けるための表示（提供元と名）。無ければ null */
  identity: string | null;
  /** 無効な行の理由。有効な行は null */
  disabledReason: "invalid_asset" | "point_count_denied" | null;
}

/** 枠へ渡す表示。閉じていれば枠なし（null） */
export interface PluginPanelFrameView {
  state: "preparing" | "shown" | "failed";
  /** 失敗時だけ固定の理由 */
  failure: PanelSessionFailure | null;
  title: string;
  provider: string;
}

export interface UsePluginPanelsOptions {
  /** 省けば getEditorPluginHostPort()。試験が自分で作った表を渡す */
  port?: EditorPluginHostPort;
  /** 省けば getEditorPluginPanelHost()。試験が模擬を渡す */
  host?: PanelHost | null;
  /** 親の実 origin（Electron では app://bundle） */
  parentOrigin(): string;
  /** 地図の読込世代（外部文書の受け入れ・下書きの復元で進む） */
  mapLoadGeneration(): number;
  /** 選択中の層の確定済み対応点の組の数 */
  pointCount(): number;
  /** UI の言語（i18next.language。文書編集用の言語とは別） */
  locale(): string;
  /** 初期の文書・下書きの読み込みが済んだか（済むまで候補を出さない） */
  initialLoadDone(): boolean;
  /** CRS パネルの表示中か（表示中は入口を出さず、開いていれば閉じる） */
  crsVisible(): boolean;
  /** 省けば実時間（試験が模擬時計を渡す） */
  timers?: PanelTimers;
  /** 省けば panelChannel を開く（試験が模擬を渡す） */
  openChannel?: typeof openPanelChannel;
  /** 選択から mounted までの制限（既定 30 秒） */
  mountTimeoutMs?: number;
}

export interface PluginPanels {
  /** 候補の行（表・台帳・言語の変化で読み直す） */
  rows: Readonly<Ref<PluginPanelRowView[]>>;
  /** 選択中の安定名（閉じていれば null） */
  selectedName: Readonly<Ref<string | null>>;
  /** 枠の表示（閉じていれば null） */
  frame: Readonly<Ref<PluginPanelFrameView | null>>;
  /** 行を選ぶ。再検査に通らなければ false */
  select(name: string): boolean;
  /** 失敗した時の手動の再試行 */
  retry(): void;
  /** 明示の終了（地図差替え・CRS・離脱もここを通る） */
  close(): void;
  /** 枠が容器を用意した・片付けた（iframe は通信部品が入れる） */
  setContainer(element: HTMLElement | null): void;
}

export function usePluginPanels(options: UsePluginPanelsOptions): PluginPanels {
  const port = options.port ?? getEditorPluginHostPort();
  const host = options.host !== undefined ? options.host : getEditorPluginPanelHost();

  const rows = shallowRef<PluginPanelRowView[]>([]);
  const selectedName = shallowRef<string | null>(null);
  const frame = shallowRef<PluginPanelFrameView | null>(null);
  /** 枠が用意した容器 */
  let container: HTMLElement | null = null;
  /** 安定名 → 行の身元（選択のたびに作り直す） */
  let identities = new Map<string, PanelRowIdentity>();

  const session = openPanelSession({
    port,
    host,
    parentOrigin: options.parentOrigin,
    mapLoadGeneration: options.mapLoadGeneration,
    readDisplay: () => ({ locale: options.locale(), pointCount: options.pointCount() }),
    getContainer: () => container,
    events: { onUpdated: project },
    timers: options.timers,
    openChannel: options.openChannel,
    mountTimeoutMs: options.mountTimeoutMs,
  });

  /** 候補を読み直す。非表示（配信機能なし・台帳に該当なし）の行は出さない */
  function enumerate(): void {
    if (!options.initialLoadDone() || options.crsVisible()) {
      identities = new Map();
      rows.value = [];
      return;
    }
    const entries = port.list();
    const lang = options.locale();
    const parentOrigin = options.parentOrigin();
    const list = activeContributions(entries, "panels", "mapEdit.header").map((found) => {
      const manifestName = entries.find((entry) => entry.key === found.key)?.manifest.name;
      const name = `${foldPluginId(found.pluginId)}/${found.declaration.id}`;
      return {
        identity: { key: found.key, pluginId: found.pluginId, version: found.version, declaration: found.declaration },
        status: panelRowStatus(parentOrigin, host, found),
        name,
        title: resolveLocalized(found.declaration.title, lang, name),
        provider: resolveLocalized(manifestName, lang, found.pluginId),
      };
    });
    const shown = list.filter((entry) => entry.status.kind !== "hidden");
    const titleCounts = new Map<string, number>();
    for (const entry of shown) titleCounts.set(entry.title, (titleCounts.get(entry.title) ?? 0) + 1);
    identities = new Map(shown.map((entry) => [entry.name, entry.identity]));
    rows.value = shown.map((entry) => ({
      name: entry.name,
      title: entry.title,
      provider: entry.provider,
      identity: (titleCounts.get(entry.title) ?? 0) > 1 ? `${entry.provider} / ${entry.name}` : null,
      disabledReason: entry.status.kind === "disabled" ? entry.status.reason : null,
    }));
  }

  /** 枠と選択中の名前を、今の active 行と言語で写す */
  function project(): void {
    const snapshot = session.snapshot();
    if (snapshot.state === "closed" || snapshot.row === null) {
      selectedName.value = null;
      frame.value = null;
      return;
    }
    const row = snapshot.row;
    const lang = options.locale();
    const name = `${foldPluginId(row.pluginId)}/${row.declaration.id}`;
    selectedName.value = name;
    frame.value = {
      state: snapshot.state,
      failure: snapshot.failure,
      title: resolveLocalized(row.declaration.title, lang, name),
      provider: resolveLocalized(row.manifestName, lang, row.pluginId),
    };
  }

  /** 表の知らせ（同期操作の後にまとめて届く） */
  function onTableChanged(): void {
    enumerate();
    session.onTableChanged();
    project();
  }

  /** 台帳・接続の知らせ（同期で処理する） */
  function onLedgerChanged(): void {
    enumerate();
    session.onLedgerChanged();
    project();
  }

  enumerate();
  project();
  const unsubscribePort = port.subscribe(onTableChanged);
  const unsubscribeHost = host?.subscribe(onLedgerChanged) ?? null;

  // 言語・読込完了・CRS の変化は候補に効く。CRS が開いたら閉じる
  watch(
    [() => options.locale(), () => options.initialLoadDone(), () => options.crsVisible()],
    () => {
      if (options.crsVisible()) session.close();
      enumerate();
      project();
    },
    { flush: "sync" },
  );
  // 点数は表示値（準備中は最新だけ保持され、表示中は差があれば全量を送る）
  watch([() => options.pointCount(), () => options.locale()], () => session.onDisplayChanged(), { flush: "sync" });
  // 地図の読込世代が変わったら同期で閉じる（次の描画や送信より前に）
  watch(
    () => options.mapLoadGeneration(),
    () => session.close(),
    { flush: "sync" },
  );

  if (getCurrentScope()) {
    onScopeDispose(() => {
      unsubscribePort();
      unsubscribeHost?.();
      session.dispose();
      // 閉じた後も候補の監視は残すが、離脱したら全部解く
      container = null;
    });
  }

  return {
    rows,
    selectedName,
    frame,
    select(name: string): boolean {
      // 選択の前に列挙し直す（選択時に再検査する）
      enumerate();
      const identity = identities.get(name);
      if (!identity) return false;
      return session.select(identity);
    },
    retry(): void {
      session.retry();
    },
    close(): void {
      session.close();
    },
    setContainer(element: HTMLElement | null): void {
      container = element;
      session.refreshContainer();
    },
  };
}
