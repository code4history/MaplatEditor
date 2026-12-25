// パネル（v2）の画面の寿命と登録の交代（合成部品の中核。Vue に依らない）。
// 選ばれた行の発行（issue）・URL の検査・通信部品の起動・初期値と更新・時間切れ・終了の
// 後始末と、登録の表の通知での同一性判定（sameContribution）をここで持つ。
// 表は EditorPluginHostPort 経由、配信機能は PanelHost として注入する。
// 通信は既定で panelChannel を開くが差し替えられ、時計も模擬できる（試験用）。
import type { EditorPanelDeclaration, EditorPluginEntry, PanelAsset, PanelHost } from "./contract";
import { panelDeclarationsOf } from "./panelDeclaration";
import { sameContribution, type ContributionIdentity } from "./contributions";
import type { EditorPluginHostPort } from "./hostPort";
import { openPanelChannel, type PanelChannel, type PanelChannelFailureCode } from "./panelChannel";
import { panelRefOf, panelRowStatus, samePanelAsset, verifyIssuedPanelUrl } from "./panelAsset";

/** 枠の表示状態。閉じていれば枠なし */
export type PanelSessionState = "closed" | "preparing" | "shown" | "failed";

/** 失敗の固定理由（自由文は表示も記録もしない） */
export type PanelSessionFailure =
  | PanelChannelFailureCode // random | document | hello | protocol
  | "definition" | "render" // 本文の固定符号
  | "issue" // 発行の失敗・拒否
  | "delivery" // 発行された URL が台帳と照合しない
  | "timeout"; // 選択から mounted までの時間切れ

/** 枠の文言キー（plugin_panel.*）の名 */
export type PanelFailureDisplayKey = "timeout" | "protocol_error" | "failed";

/** 失敗の符号を枠の文言キーへ写す（符号や例外の自由文は
 *  表示も記録もしないので、写し先はこの 3 キーだけ） */
export const PANEL_FAILURE_DISPLAY_KEY: Record<PanelSessionFailure, PanelFailureDisplayKey> = {
  timeout: "timeout",
  protocol: "protocol_error",
  definition: "protocol_error",
  issue: "failed",
  delivery: "failed",
  random: "failed",
  document: "failed",
  hello: "failed",
  render: "failed",
};

/** 時刻の差し替え口（試験が模擬時計を渡す） */
export interface PanelTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** 今の時計（準備の途中の作り直しで期限の残りを計る。省けば実時間） */
  now?(): number;
}

/** 選ばれた行の身元（列挙から作る。key は登録の交代で変わる） */
export interface PanelRowIdentity {
  key: string;
  pluginId: string;
  version: string;
  declaration: EditorPanelDeclaration;
}

/** 交代後の active 行（題と提供元はここから引き直す） */
export interface PanelSessionRow extends PanelRowIdentity {
  /** manifest.name（提供元の名前） */
  manifestName: unknown;
}

export interface PanelSessionSnapshot {
  state: PanelSessionState;
  /** 失敗時だけ固定の理由 */
  failure: PanelSessionFailure | null;
  /** 選択中の行（閉じていれば null） */
  row: PanelSessionRow | null;
}

export interface PanelSessionEvents {
  /** 表示が変わった（状態・題・提供元・理由） */
  onUpdated(): void;
}

export interface PanelSessionOptions {
  port: EditorPluginHostPort;
  host: PanelHost | null;
  /** 親の実 origin（Electron では app://bundle、SaaS では https） */
  parentOrigin(): string;
  /** 地図の読込世代（外部文書の受け入れ・下書きの復元で進む） */
  mapLoadGeneration(): number;
  /** 表示値の読み取り元。context は宣言から導く */
  readDisplay(): { locale: string; pointCount: number };
  /** 枠が用意した容器（iframe を入れる所）。無ければ null */
  getContainer(): HTMLElement | null;
  events: PanelSessionEvents;
  /** 省けば実時間 */
  timers?: PanelTimers;
  /** 省けば panelChannel を開く。試験が模擬を渡す */
  openChannel?: typeof openPanelChannel;
  /** 選択から mounted までの制限（既定 30 秒） */
  mountTimeoutMs?: number;
}

export interface PanelSession {
  snapshot(): PanelSessionSnapshot;
  /** 行を選ぶ。再検査に通らなければ false（連打・同じ行は何もしないで true） */
  select(row: PanelRowIdentity): boolean;
  /** 失敗した時の手動の再試行だけが新しい世代を開く */
  retry(): void;
  /** 明示の終了（地図差替え・CRS・離脱もここを通る） */
  close(): void;
  /** 表の知らせ（同期操作の後にまとめて届く） */
  onTableChanged(): void;
  /** 台帳・接続の知らせ（同期で処理する） */
  onLedgerChanged(): void;
  /** 表示値（言語・点数）が変わった */
  onDisplayChanged(): void;
  /** 容器の用意が済んだ・変わった */
  refreshContainer(): void;
  /** 画面の離脱。開いていれば閉じる */
  dispose(): void;
}

/** 選択から mounted までの制限 */
const DEFAULT_MOUNT_TIMEOUT_MS = 30000;

interface DisplayValue {
  locale: string;
  pointCount: number;
}

/** 保留した受信。通知の後に run をこの順で処理し、その前に世代が終わったら discard で片付ける */
interface HeldReceipt {
  run(): void;
  discard(): void;
}

function identityOf(row: PanelRowIdentity): ContributionIdentity {
  return { pluginId: row.pluginId, version: row.version, declaration: row.declaration };
}

function rowOfEntry(entry: EditorPluginEntry, declaration: EditorPanelDeclaration): PanelSessionRow {
  return {
    key: entry.key,
    pluginId: entry.id,
    version: entry.manifest.version,
    declaration,
    manifestName: entry.manifest.name,
  };
}

export function openPanelSession(options: PanelSessionOptions): PanelSession {
  const { port, host, parentOrigin, mapLoadGeneration, readDisplay, getContainer, events } = options;
  const timers: PanelTimers = options.timers ?? {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const openChannel = options.openChannel ?? openPanelChannel;
  const mountTimeoutMs = options.mountTimeoutMs ?? DEFAULT_MOUNT_TIMEOUT_MS;
  const now = (): number => timers.now?.() ?? Date.now();

  let state: PanelSessionState = "closed";
  let failure: PanelSessionFailure | null = null;
  let row: PanelSessionRow | null = null;
  /** 本文の起動世代 */
  let launch = 0;
  /** 発行の区切り（交代で発行し直すときに進む。遅れた旧結果はこれで見分ける） */
  let issueEpoch = 0;
  /** 待っている発行の数（交代で付け替えずに発行し直すかを決める） */
  let pendingIssues = 0;
  let capturedMap = 0;
  let capturedAsset: Readonly<PanelAsset> | null = null;
  let channel: PanelChannel | null = null;
  let lease: string | null = null;
  /** この lease の失効要求はもう出した */
  let revoking = false;
  let deadline: unknown = null;
  /** 期限が来る時計の値（作り直しで残り時間を引き継ぐために持つ） */
  let deadlineAt: number | null = null;
  let revision = 0;
  let lastSent: DisplayValue | null = null;
  /** 旧 key が消えて、表の通知を待っている間 */
  let holding = false;
  /** 保留した受信（現世代だけ。通知の後にこの順で処理する） */
  let heldReceipts: HeldReceipt[] = [];
  /** 保留した表示の変更（最新だけ保持する） */
  let heldDisplay: DisplayValue | null = null;
  /** 検査を済ませた URL（容器を待っている間だけ持つ） */
  let parkedUrl: string | null = null;

  // --- 小さな道具 -------------------------------------------------------------

  const readDisplayValue = (): DisplayValue => {
    const { locale, pointCount } = readDisplay();
    return { locale, pointCount };
  };

  const contextOf = (value: DisplayValue): null | { pointCount: number } =>
    row?.declaration.context === "point-count" ? { pointCount: value.pointCount } : null;

  const sameDisplay = (a: DisplayValue, b: DisplayValue | null): boolean =>
    b !== null && a.locale === b.locale && a.pointCount === b.pointCount;

  const clearDeadline = (): void => {
    if (deadline === null) return;
    timers.clearTimeout(deadline);
    deadline = null;
    deadlineAt = null;
  };

  /** この key の行が今も active か。読み直した表で見る */
  const rowActive = (): boolean => {
    const current = row;
    if (current === null) return false;
    return port.list().some((entry) => entry.key === current.key && entry.state === "active");
  };

  /**
   * 送受信の直前の関門。表を読み直し、旧 key が消えていたら通知まで保留にする。
   * 進んでよいときだけ true。
   */
  const gate = (): boolean => {
    if (state === "closed" || holding) return false;
    if (rowActive()) return true;
    holding = true;
    return false;
  };

  /** 地図の読込世代が変わっていれば閉じる（本来は画面が同期で閉じているはずの保険） */
  const mapChanged = (): boolean => capturedMap !== mapLoadGeneration();

  const revokeLease = (): void => {
    const held = lease;
    lease = null;
    if (held === null || revoking) return;
    revoking = true;
    try {
      host?.revoke(held)?.catch(() => {
        // 失効の失敗は内部に記録する（URL も lease も載せない。期限切れに頼る）
        console.error("[plugins] パネルの配信権の失効に失敗した");
      });
    } catch {
      // 同期で例外が出る契約違反の実装: 後始末は止めず、失効は期限切れに任せる
      console.error("[plugins] パネルの配信権の失効に失敗した");
    }
  };

  /** 受け取った発行の失効要求。契約を破って同期で例外を出す配信元でも処理を止めない */
  const revokeIssued = (issuedLease: string): void => {
    try {
      host?.revoke(issuedLease)?.catch(() => {
        // 失効の失敗は内部に記録する（URL も lease も載せない。期限切れに頼る）
        console.error("[plugins] パネルの配信権の失効に失敗した");
      });
    } catch {
      // 同期で例外が出る契約違反の実装: 失効は期限切れに任せる
      console.error("[plugins] パネルの配信権の失効に失敗した");
    }
  };

  /** この世代の後始末: 世代失効 → 監視と時計の解除 → port の終了 → iframe の除去 → 失効要求 */
  const teardownGeneration = (): void => {
    launch += 1; // 先に無効にする（遅着を受け付けない）
    clearDeadline();
    const old = channel;
    channel = null;
    old?.dispose(); // port を閉じて iframe を除くのは通信部品の中の順番
    revokeLease();
    holding = false;
    for (const held of heldReceipts) held.discard();
    heldReceipts = [];
    heldDisplay = null;
    parkedUrl = null;
  };

  const closeSession = (): void => {
    if (state === "closed") return;
    teardownGeneration();
    state = "closed";
    failure = null;
    row = null;
    events.onUpdated();
  };

  // --- 送信 -------------------------------------------------------------------

  const nextRevision = (): number => {
    revision += 1;
    return revision;
  };

  const sendUpdateNow = (value: DisplayValue): void => {
    channel?.sendUpdate({
      locale: value.locale,
      theme: "light",
      revision: nextRevision(),
      context: contextOf(value),
    });
    lastSent = value;
  };

  /** 初期値は一度だけ（ready の後で） */
  const sendInitNow = (): void => {
    const value = readDisplayValue();
    channel?.sendInit({
      locale: value.locale,
      theme: "light",
      revision: nextRevision(),
      context: contextOf(value),
    });
    lastSent = value;
  };

  /** 保留していた表示の変更のうち、送った値と差があるものだけ全量を送る */
  const flushHeldDisplay = (): void => {
    const held = heldDisplay;
    heldDisplay = null;
    if (held === null || sameDisplay(held, lastSent)) return;
    sendUpdateNow(held);
  };

  /** 保留していた受信を順に処理して、表示の変更は最新だけ送る */
  const flushHolds = (): void => {
    const receipts = heldReceipts;
    heldReceipts = [];
    for (const held of receipts) held.run();
    if (state === "shown") flushHeldDisplay();
  };

  // --- 通信の出来事 -------------------------------------------------------------

  /** 受信は現世代の手順だけ保留し、処理する。旧世代・閉じた後は捨てる */
  const receive = (my: number, run: () => void): void => {
    if (my !== launch || state === "closed") return;
    if (mapChanged()) {
      closeSession();
      return;
    }
    if (!gate()) {
      heldReceipts.push({
        run: () => {
          if (my !== launch || state === "closed") return;
          run();
        },
        discard: () => {},
      });
      return;
    }
    run();
  };

  const channelEvents = (my: number) => ({
    onReady(): void {
      receive(my, () => {
        sendInitNow();
      });
    },
    onMounted(): void {
      receive(my, () => {
        state = "shown";
        clearDeadline();
        flushHeldDisplay();
        events.onUpdated();
      });
    },
    onClose(): void {
      receive(my, () => {
        // 通信と枠内文書は通信部品が片付け済み。時計を止めて状態だけ閉じる
        launch += 1;
        clearDeadline();
        channel = null;
        revokeLease();
        state = "closed";
        failure = null;
        row = null;
        events.onUpdated();
      });
    },
    onError(code: "definition" | "render" | "protocol"): void {
      receive(my, () => {
        launch += 1;
        clearDeadline();
        channel = null;
        revokeLease();
        state = "failed";
        failure = code;
        events.onUpdated();
      });
    },
    onFailure(code: PanelChannelFailureCode): void {
      receive(my, () => {
        // 通信と枠内文書は既に破棄済み
        launch += 1;
        clearDeadline();
        channel = null;
        revokeLease();
        state = "failed";
        failure = code;
        events.onUpdated();
      });
    },
  });

  // --- 起動 ---------------------------------------------------------------------

  /** 検査済みの URL と容器が揃ったら通信部品に渡す */
  const openBody = (my: number): void => {
    if (my !== launch || state !== "preparing" || channel !== null || parkedUrl === null) return;
    // 容器を待つ間に地図の差し替えが先に来た: URL を使わずに閉じる
    if (mapChanged()) {
      closeSession();
      return;
    }
    // 登録の通知の前は保留する（同じ物の登録し直しなら後継で続け、無ければ閉じる）
    if (!gate()) {
      heldReceipts.push({ run: () => openBody(my), discard: () => {} });
      return;
    }
    const container = getContainer();
    if (container === null) return; // 容器が用意できたら refreshContainer で再開する
    const url = parkedUrl;
    parkedUrl = null;
    channel = openChannel({
      container,
      url,
      element: row?.declaration.element ?? "",
      events: channelEvents(my),
    });
  };

  /** 発行の答えを、登録・世代・台帳と照らしてから通信部品に渡す */
  const consumeIssued = (my: number, epoch: number, issued: { url: string; lease: string }): void => {
    if (my !== launch || epoch !== issueEpoch || state !== "preparing") {
      revokeIssued(issued.lease);
      return;
    }
    const asset = capturedAsset;
    const current = row;
    if (asset === null || current === null) {
      // 到達し得ないが防御: 台帳の値が無ければ URL を使わず失効させる
      revokeIssued(issued.lease);
      return;
    }
    const check = verifyIssuedPanelUrl(parentOrigin(), issued.url, asset);
    if (!check.ok) {
      // 拒否した URL は DOM に渡さず、失効させる
      revokeIssued(issued.lease);
      teardownGeneration();
      state = "failed";
      failure = "delivery";
      events.onUpdated();
      return;
    }
    // 地図の差し替えか登録の消失が先。台帳の値によらず閉じ、自動では開き直さない
    if (mapChanged() || !rowActive()) {
      revokeIssued(issued.lease);
      closeSession();
      return;
    }
    // 返却時の台帳の再照合: 台帳は通知を待たずに変わっていることがある
    const status = panelRowStatus(parentOrigin(), host, current);
    if (status.kind !== "launchable" || !samePanelAsset(asset, status.asset)) {
      // 台帳が選んだ時と違う。URL を渡さず失効させる
      revokeIssued(issued.lease);
      if (status.kind !== "launchable") {
        // 台帳が空・不適合・許可の消失。閉じる
        closeSession();
        return;
      }
      // 台帳の値が変わり、なお起動できる。新しい値で準備だけやり直す
      // （準備の途中なので、期限は初めの 30 秒の残りを引き継ぐ）
      reprepare(current, status);
      return;
    }
    lease = issued.lease;
    parkedUrl = check.url;
    openBody(my);
  };

  const issueAndLaunch = async (my: number): Promise<void> => {
    const asset = capturedAsset;
    const current = row;
    if (asset === null || current === null || host === null) return;
    const epoch = ++issueEpoch;
    pendingIssues += 1;
    let issued: { url: string; lease: string };
    try {
      issued = await host.issue(panelRefOf(current), asset.buildId);
    } catch {
      pendingIssues -= 1;
      if (my === launch && epoch === issueEpoch && state === "preparing") {
        teardownGeneration();
        state = "failed";
        failure = "issue";
        events.onUpdated();
      }
      return;
    }
    pendingIssues -= 1;
    if (epoch !== issueEpoch || my !== launch) {
      // 遅れた旧結果は失効だけする（付け替えない）
      revokeIssued(issued.lease);
      return;
    }
    if (state === "closed") {
      revokeIssued(issued.lease);
      return;
    }
    // key が消えていたら通知まで保留する（保留の中で consumeIssued を呼ぶ）。
    // 世代がその前に終わったら discard が失効だけする
    if (!gate()) {
      const revokeIssuedLate = () => {
        revokeIssued(issued.lease);
      };
      heldReceipts.push({
        run: () => {
          if (my === launch && epoch === issueEpoch && state !== "closed") consumeIssued(my, epoch, issued);
          else revokeIssuedLate();
        },
        discard: revokeIssuedLate,
      });
      return;
    }
    consumeIssued(my, epoch, issued);
  };

  /** 期限の残り（準備の途中の作り直し用。期限が生きていなければ既定の丸々 30 秒） */
  const remainingDeadlineMs = (): number => {
    if (deadline === null || deadlineAt === null) return mountTimeoutMs;
    return Math.max(deadlineAt - now(), 0);
  };

  const setDeadline = (my: number, timeoutMs: number): void => {
    clearDeadline();
    deadlineAt = now() + timeoutMs;
    deadline = timers.setTimeout(() => {
      deadline = null;
      deadlineAt = null;
      if (my !== launch || state === "shown") return;
      // 期限は応答があっても延ばさない。本文を除去して、枠に理由と再試行を残す
      teardownGeneration();
      state = "failed";
      failure = "timeout";
      events.onUpdated();
    }, timeoutMs);
  };

  const startLaunch = (
    next: PanelSessionRow,
    status: { kind: "launchable"; asset: Readonly<PanelAsset> },
    timeoutMs: number = mountTimeoutMs,
  ): void => {
    launch += 1;
    const my = launch;
    row = next;
    state = "preparing";
    failure = null;
    capturedMap = mapLoadGeneration();
    capturedAsset = status.asset;
    channel = null;
    lease = null;
    revoking = false;
    revision = 0;
    lastSent = null;
    holding = false;
    heldReceipts = [];
    heldDisplay = null;
    parkedUrl = null;
    setDeadline(my, timeoutMs);
    void issueAndLaunch(my);
    events.onUpdated();
  };

  /** 台帳の値が変わった: 枠を保ち、旧本文を破棄して準備だけやり直す。
   *  準備の途中の作り直しは初めの期限の残りを引き継ぐ。表示済みなら旧期限は終わっているので、
   *  作り直しの開始から新たに 30 秒 */
  const reprepare = (next: PanelSessionRow, status: { kind: "launchable"; asset: Readonly<PanelAsset> }): void => {
    const inherit =
      state === "preparing" ? remainingDeadlineMs() : mountTimeoutMs;
    teardownGeneration();
    startLaunch(next, status, inherit);
  };

  // --- 交代 -------------------------------------------------------------------

  /** 同じ宣言・同じ版の active な行を探す（checking・blocked は後継に数えない） */
  const findSuccessor = (entries: readonly EditorPluginEntry[]): PanelSessionRow | null => {
    const target = row;
    if (target === null) return null;
    for (const entry of entries) {
      if (entry.state !== "active") continue;
      for (const declaration of panelDeclarationsOf(entry.manifest.contributes?.editor)) {
        if (declaration.id !== target.declaration.id) continue;
        if (
          sameContribution(identityOf(target), {
            pluginId: entry.id,
            version: entry.manifest.version,
            declaration,
          })
        ) {
          return rowOfEntry(entry, declaration);
        }
      }
    }
    return null;
  };

  /** 表の通知。開いている行の同一性を見る */
  const rematchRow = (): void => {
    if (state === "closed" || row === null) return;
    const entries = port.list();
    if (rowActive()) {
      // 今の key がまだ active: 無関係な行の入れ替えは無視する
      if (holding) {
        holding = false;
        flushHolds();
      }
      return;
    }
    const successor = findSuccessor(entries);
    if (successor === null || mapChanged()) {
      // 消滅・宣言か版が違う・後継が checking・blocked
      closeSession();
      return;
    }
    const status = panelRowStatus(parentOrigin(), host, successor);
    if (status.kind !== "launchable") {
      closeSession();
      return;
    }
    if (capturedAsset === null || !samePanelAsset(capturedAsset, status.asset)) {
      if (state === "failed") {
        // 失敗の後は台帳が変わっても自動で再準備しない（再試行は手動だけ）。
        // 行の身元だけ新しい key に付け替えて、失敗の表示は保つ
        row = successor;
        return;
      }
      // 台帳の値が変わった。枠を保ち、旧本文を破棄して再準備する
      reprepare(successor, status);
      return;
    }
    // 同じ active 宣言・地図・接続・台帳なら key を付け替える。表示済みなら iframe・port・
    // フォーカス・revision を保つ（sameContribution の比較項目は増やさない）
    const changedKey = successor.key !== row.key;
    row = successor;
    if (
      state === "preparing" &&
      channel === null &&
      parkedUrl === null &&
      pendingIssues > 0
    ) {
      // 未完の発行は付け替えずに、新しい key で発行し直す
      void issueAndLaunch(launch);
    }
    if (holding || changedKey) {
      holding = false;
      flushHolds();
    }
    if (changedKey) events.onUpdated();
  };

  // ---------------------------------------------------------------------------
  const session: PanelSession = {
    snapshot(): PanelSessionSnapshot {
      return { state, failure, row: row === null ? null : { ...row } };
    },

    select(identity: PanelRowIdentity): boolean {
      const entries = port.list();
      const entry = entries.find((candidate) => candidate.key === identity.key && candidate.state === "active");
      if (!entry) return false;
      const declaration = panelDeclarationsOf(entry.manifest.contributes?.editor).find(
        (candidate) => candidate.id === identity.declaration.id,
      );
      if (!declaration || !sameContribution(identityOf(identity), identityOf(rowOfEntry(entry, declaration)))) {
        return false;
      }
      const next = rowOfEntry(entry, declaration);
      const status = panelRowStatus(parentOrigin(), host, next);
      if (status.kind !== "launchable") return false;
      if (state === "preparing" || state === "shown") {
        // 同じ行なら連打・既存の枠（何もしない）。別の行なら先に閉じる
        if (row !== null && sameContribution(identityOf(row), identityOf(next))) return true;
        closeSession();
      }
      startLaunch(next, status);
      return true;
    },

    retry(): void {
      if (state !== "failed" || row === null) return;
      const successor = findSuccessor(port.list());
      if (successor === null) {
        closeSession();
        return;
      }
      const status = panelRowStatus(parentOrigin(), host, successor);
      if (status.kind !== "launchable") {
        closeSession();
        return;
      }
      startLaunch(successor, status);
    },

    close(): void {
      closeSession();
    },

    onTableChanged(): void {
      rematchRow();
    },

    onLedgerChanged(): void {
      if (state === "closed" || row === null) return;
      if (mapChanged()) {
        closeSession();
        return;
      }
      const status = panelRowStatus(parentOrigin(), host, row);
      if (status.kind !== "launchable") {
        // 台帳が空・配信の停止・不適合・点数の許可の消失。同期で閉じる
        closeSession();
        return;
      }
      if (state === "failed") return; // 再試行は手動だけ
      if (samePanelAsset(capturedAsset as PanelAsset, status.asset)) return; // 同値の凍結値: 何もしない
      // 台帳の値が変わり、なお起動できる。枠を保ち、旧本文を破棄して再準備する
      const successor = findSuccessor(port.list());
      if (successor === null) {
        closeSession();
        return;
      }
      reprepare(successor, status);
    },

    onDisplayChanged(): void {
      if (state === "closed") return;
      const value = readDisplayValue();
      if (state === "shown") {
        if (!gate()) {
          // 通知まで保留。最新だけ持つ
          heldDisplay = value;
          return;
        }
        if (!sameDisplay(value, lastSent)) sendUpdateNow(value);
        return;
      }
      if (state === "preparing") {
        // 準備中の変更は最新だけ保持する
        heldDisplay = value;
      }
    },

    refreshContainer(): void {
      openBody(launch);
    },

    dispose(): void {
      closeSession();
    },
  };
  return session;
}
