import { computed, customRef, getCurrentScope, onScopeDispose, ref, shallowRef, type Ref } from "vue";
import { useTranslation } from "i18next-vue";
import type { ExternalMoveTarget } from "../electron";
import { callPlugin, takePluginFunction, type PluginCallOutcome } from "../plugins/callPlugin";
import type { EditorActionDeclaration } from "../plugins/contract";
import { activeContributions, foldPluginId, sameContribution } from "../plugins/contributions";
import { getEditorPluginHostPort, type EditorPluginHostPort, type EditorPluginProgress } from "../plugins/hostPort";
import { PLUGIN_LIMITS, type PluginLimits } from "../plugins/limits";
import { isLocalizedValue, resolveLocalized } from "../plugins/localize";
import { useOperationNotice } from "./useOperationNotice";

/** preload が渡すネイティブのダイアログ（docs/ui-grammar.md §5.3） */
interface NativeDialogWindow {
  dialog: {
    showMessageBox(options: {
      type: string;
      buttons: string[];
      defaultId: number;
      cancelId: number;
      message: string;
    }): Promise<{ response: number } | undefined>;
  };
}

/**
 * ホストが差し出した「外の置き場へ移す」口（ExternalMoveTarget）を、地図の編集の画面と
 * アセットの一覧で共通に扱う。
 *
 * - 口はホストが後から入れ替えることがあるので、refresh() で読み直す（mount・focus など）。
 * - 移せるかは query() で、表示中の uid をまとめて 1 回だけ聞く（行ごとに呼ばない）。
 * - run() は、危険の確かめ（ネイティブ。docs/ui-grammar.md §5）→ 進み具合の画面 → move →
 *   済んだら呼び出し側の読み直し、の順に進む。失敗は notifyOperation の error で知らせ、
 *   呼び出し側の読み直し（地図・一覧の書き換え）はしない。
 * - 口が無いホスト（デスクトップ版）では target が undefined のままで、何も出ない。
 */
export function useExternalMove(read: () => ExternalMoveTarget | undefined) {
  const { t } = useTranslation();
  const { notifyOperation, clearOperationNotice } = useOperationNotice();

  const target = shallowRef<ExternalMoveTarget | undefined>();
  /** canMove の答え。true のものだけ移せる */
  const movable = ref<Record<string, true | string>>({});
  /** 確かめを出してから終わるまで（確かめの答えを待つ間も含む）。二重に走らせない */
  const busy = ref(false);
  /** move の間（進み具合の画面を出す） */
  const moving = ref(false);
  /** 進み具合の画面（ProgressModal）に出す、ホストからの文 */
  const progressMessage = ref("");
  let queryToken = 0;
  /** 呼び出し側の画面が外れた（scope が止まった） */
  let disposed = false;
  if (getCurrentScope()) onScopeDispose(() => { disposed = true; });

  /** 口を読み直す。入れ替わったら true を返す（呼び出し側が query し直す） */
  function refresh(): boolean {
    const next = read();
    if (target.value === next) return false;
    target.value = next;
    movable.value = {};
    queryToken += 1;
    return true;
  }

  /** 表示中の uid をまとめて 1 回だけ聞く */
  async function query(uids: string[]): Promise<void> {
    const token = ++queryToken;
    const current = target.value;
    const unique = [...new Set(uids.filter((uid) => typeof uid === "string" && uid))];
    if (!current || unique.length === 0) {
      movable.value = {};
      return;
    }
    try {
      const answer = await current.canMove(unique);
      if (token !== queryToken || current !== target.value) return;
      movable.value = answer && typeof answer === "object" ? answer : {};
    } catch (error) {
      if (token !== queryToken) return;
      console.error("[externalMove] canMove failed:", error);
      movable.value = {};
    }
  }

  function canMove(uid: string | null | undefined): boolean {
    return !!uid && !!target.value && movable.value[uid] === true;
  }

  /**
   * 1 件を移す。確かめで「やめる」を選んだとき・失敗したとき・確かめの間に移せなくなったときは false。
   *
   * - busy は確かめを出す前に立て、最後に下ろす。確かめの答えを待つ間にもう一度押されても
   *   （ホストの確かめが待ち行列に積む作りでも）2 つ目は確かめも出さない。
   * - 確かめの後に、口が入れ替わっていないか・canMove がまだ true か・呼び出し側の
   *   「まだ移してよいか」（canProceed。理由の文を返せば止めてその文を知らせる）を見直す。
   *   確かめの間に編集が入ったまま移して、読み直しで消さないため。
   * - onDone は移し終えた後の読み直し（地図を開き直す・一覧を読み直す）。失敗では呼ばない。
   *   onDone が投げたら、移し終えたことと読み直せなかったことを知らせる。
   * - 移している間に呼び出し側の画面が外れたら（scope が止まったら）、onDone も成功の知らせも
   *   やめる（成功を別の画面へ持ち越さない。docs/ui-grammar.md §5.3）。失敗の知らせは残す。
   */
  async function run(
    uid: string,
    onDone: () => Promise<void>,
    canProceed: () => true | string = () => true,
  ): Promise<boolean> {
    const current = target.value;
    if (!current || busy.value || !canMove(uid)) return false;
    busy.value = true;
    try {
      let confirmed = false;
      try {
        const answer = await (window as unknown as NativeDialogWindow).dialog.showMessageBox({
          type: "warning",
          buttons: [current.label, t("common.cancel")],
          defaultId: 1,
          cancelId: 1,
          message: current.confirm,
        });
        confirmed = answer?.response === 0;
      } catch (error) {
        // 確かめを出せなかったときは、壊さない側（やめる）を選び、出せなかったことを知らせる
        // （docs/ui-grammar.md §5.3）
        console.error("[externalMove] confirmation failed:", error);
        notifyOperation({ type: "error", message: t("move_external.failed") });
        return false;
      }
      if (!confirmed || disposed) return false;
      // 確かめの間に変わったことを見直す
      if (target.value !== current || !canMove(uid)) {
        notifyOperation({ type: "error", message: t("move_external.failed") });
        return false;
      }
      const proceed = canProceed();
      if (proceed !== true) {
        notifyOperation({ type: "error", message: proceed });
        return false;
      }

      clearOperationNotice();
      moving.value = true;
      progressMessage.value = "";
      let moved = false;
      let failure = "";
      try {
        const result = await current.move(uid, (message) => {
          if (typeof message === "string") progressMessage.value = message;
        });
        if (result && "ok" in result && result.ok === true) {
          moved = true;
        } else {
          const err = result && "err" in result ? result.err : "";
          failure = typeof err === "string" && err.trim() ? err : t("move_external.failed");
        }
      } catch (error) {
        console.error("[externalMove] move failed:", error);
        failure = t("move_external.failed");
      } finally {
        moving.value = false;
        progressMessage.value = "";
      }
      if (!moved) {
        notifyOperation({ type: "error", message: failure });
        return false;
      }
      if (disposed) return true;
      try {
        await onDone();
      } catch (error) {
        console.error("[externalMove] reload after move failed:", error);
        if (!disposed) {
          notifyOperation({ type: "error", message: t("move_external.reload_failed", { label: current.label }) });
        }
        return true;
      }
      if (disposed) return true;
      notifyOperation({ type: "success", message: t("move_external.done", { label: current.label }) });
      return true;
    } finally {
      busy.value = false;
    }
  }

  return { target, movable, busy, moving, progressMessage, refresh, query, canMove, run };
}

// ---------------------------------------------------------------------------
// プラグインの操作（登録の表から読む）
// ---------------------------------------------------------------------------

export interface PluginActionsOptions {
  place: "mapEdit.header" | "assetList.row";
  /** targets に入れる kind */
  targetKind: "map" | "asset";
  /** その対象に、保存していない変更・保存の途中・下書きが無いか */
  isClean(uid: string): boolean;
  /** 押したときの対象が、今もこの画面の対象か */
  isSameTarget(uid: string): boolean;
  /** 置き場の既定の読み直し。読み直せなかったら拒否で終わる */
  refresh(uid: string): Promise<void>;
  /** 省けば getEditorPluginHostPort()。試験が自分で作った表を渡す */
  port?: EditorPluginHostPort;
  /** 省けば PLUGIN_LIMITS。値のある欄だけを渡す */
  limits?: Partial<PluginLimits>;
}

export interface PluginActionView {
  /** <小文字に畳んだプラグインの id>/<操作の id>。登録し直しで項目の key が変わっても、同じ操作は同じ名前 */
  name: string;
  /** 宣言の title を今の言語で 1 つの文字列にしたもの */
  title: string;
}

export type PluginActionState =
  | { shown: false }
  | { shown: true; enabled: true }
  | { shown: true; enabled: false; reason: string };

/** この置き場の active な操作 1 つ。宣言は、表が登録の時に写して凍結した値 */
interface ActionItem {
  name: string;
  /** 登録ごとに表が採番する鍵 */
  key: string;
  pluginId: string;
  version: string;
  declaration: EditorActionDeclaration;
}

/** canRun の答え 1 件。disabled は、JSON の値として写した文言（出す時に今の言語の文字列にする） */
type Availability = "run" | "hide" | { disabled: unknown };

interface AnswerEntry {
  /** その項目自身に聞いた答えか。false は、同じ宣言の前の項目から引き継いだ答え（出し方にだけ使う） */
  own: boolean;
  availability: Availability;
}

/** 答えの持ち物。鍵は「項目の key・操作の id・対象の uid」 */
interface AnswerBook {
  /** 表示中の対象 */
  visible: readonly string[];
  answers: ReadonlyMap<string, AnswerEntry>;
  /** 聞いている最中の印。値は、その対象へのいちばん新しい聞き方の番号 */
  asking: ReadonlyMap<string, number>;
}

/** 1 回の canRun の呼び出し */
interface AskJob {
  item: ActionItem;
  uids: string[];
  seq: number;
}

/**
 * 実行ごとの印。打ち切り（「閉じる」・画面を離れた後の無応答）は aborted を立てる。打ち切られた印の続き
 * （遅い答え・遅い進み具合・遅いタイマー）は、何も書かず、何も知らせず、何も呼ばない。
 * 実行ごとに新しく作るので、次の実行が始まっても、前の印の aborted は戻らない。
 */
interface RunToken {
  aborted: boolean;
  /** 進み具合の受け口が開いているか */
  open: boolean;
  close: (() => void) | null;
  timer: ReturnType<typeof setTimeout> | null;
  readonly uid: string;
  readonly title: string;
  readonly item: ActionItem;
  /** 打ち切った側の後始末が済んだ時に決まる（値は無い） */
  readonly whenAborted: Promise<null>;
  readonly settleAborted: () => void;
}

interface RunState {
  /** この合成部品の今の実行の印 */
  owner: RunToken | null;
  running: boolean;
  progress: { message: string; percent: number | null };
  unresponsive: boolean;
}

const IDLE_RUN: RunState = Object.freeze({
  owner: null,
  running: false,
  progress: Object.freeze({ message: "", percent: null }),
  unresponsive: false,
});

/** 窓のロック（今の持ち主の印か、無し）。どの置き場の合成部品も、この 1 つを見る */
const lockOwner = shallowRef<RunToken | null>(null);

function raiseLock(token: RunToken): void {
  lockOwner.value = token;
}

/** 下ろすのは、持ち主がこの印のときだけ */
function lowerLock(token: RunToken): void {
  if (lockOwner.value === token) lockOwner.value = null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * canRun の答え（JSON の値として写したもの）を読む。素の組でない・聞いた対象の値に
 * true／false／{ disabled: 文言 } 以外が 1 つでもあれば null（その回の全件を出さない）。
 * 答えに無い対象は出さない。聞いていない対象のキーは読み飛ばす。
 */
function readAvailabilities(value: unknown, uids: readonly string[]): Map<string, Availability> | null {
  if (!isRecord(value)) return null;
  const read = new Map<string, Availability>();
  for (const uid of uids) {
    if (!Object.hasOwn(value, uid)) {
      read.set(uid, "hide");
      continue;
    }
    const answer = value[uid];
    if (answer === true) read.set(uid, "run");
    else if (answer === false) read.set(uid, "hide");
    else if (isRecord(answer) && isLocalizedValue(answer.disabled)) read.set(uid, { disabled: answer.disabled });
    else return null;
  }
  return read;
}

const answerKey = (item: ActionItem, uid: string): string => `${item.key}\n${item.declaration.id}\n${uid}`;
const sameItem = (a: ActionItem, b: ActionItem): boolean => a.key === b.key && a.declaration.id === b.declaration.id;
const identityOf = (item: ActionItem) => ({
  pluginId: item.pluginId,
  version: item.version,
  declaration: item.declaration,
});

/**
 * 登録の表の、ある置き場の操作を、地図の編集の画面とアセットの一覧で共通に扱う。
 *
 * - 操作の一覧は表の知らせ（subscribe）で読み直す。新しく active になった項目だけに canRun を聞く。
 * - canRun は、表示中の対象をまとめて 1 回聞く（行ごとに呼ばない）。対象が増えたら足した分だけ、
 *   画面が「読み直した」と告げたら（requery）全件を聞き直す。
 * - run() は、ロック → 確かめ（ネイティブ。docs/ui-grammar.md の危険の確かめ）→ 見直し → 進み具合の画面 →
 *   プラグインの run → 読み直し → 知らせ、の順に進む。どのプラグインにも同じ順を掛ける。
 * - プラグインの実装の関数は callPlugin.ts の包みだけを通して呼ぶ。await の後は、必ず自分の持ち物に
 *   照らして見直してから書く。
 * - 表が空のホスト（デスクトップ版）では、操作の一覧は空のままで、何も聞かず、何も出ない。
 */
export function usePluginActions(options: PluginActionsOptions): {
  /** この置き場の active な操作。並びはプラグインの id、次に宣言の順 */
  actions: Readonly<Ref<PluginActionView[]>>;
  /** 出し方（出さない・押せる・理由つきで押せない）。ロックは含めない */
  stateOf(name: string, uid: string | null | undefined): PluginActionState;
  /** 窓のロック（どの置き場の合成部品でも同じ値） */
  busy: Readonly<Ref<boolean>>;
  /** この合成部品が始めた実行の、進み具合の画面を出している間 */
  running: Readonly<Ref<boolean>>;
  progress: Readonly<Ref<{ message: string; percent: number | null }>>;
  /** 「閉じる」を出しているか */
  unresponsive: Readonly<Ref<boolean>>;
  /** 表示中の対象を告げる（増えた分だけ聞き、消えた分の答えを捨てる） */
  setVisible(uids: readonly string[]): void;
  /** 「読み直した」と告げる。uids を渡せばそれを表示中の対象にし、全件を聞き直す */
  requery(uids?: readonly string[]): void;
  run(name: string, uid: string): Promise<boolean>;
  /** 「閉じる」が押された。返す Promise は、後始末（読み直しを含む）が済んだ時に決まる */
  closeUnresponsive(): Promise<void>;
} {
  const { t, i18next } = useTranslation();
  const { notifyOperation, clearOperationNotice } = useOperationNotice();
  const port = options.port ?? getEditorPluginHostPort();
  const limits: PluginLimits = { ...PLUGIN_LIMITS, ...options.limits };

  // 持ち物は 3 つ（操作の一覧・答え・実行の状態）。書くのは下の 3 つの関数だけにする。
  // 画面が読む actions・stateOf は、ここから毎回導く（写しを別に持たない）
  const items = shallowRef<readonly ActionItem[]>([]);
  const book = shallowRef<AnswerBook>({ visible: [], answers: new Map(), asking: new Map() });
  const runState = shallowRef<RunState>(IDLE_RUN);
  let askSeq = 0;
  /** 呼び出し側の画面が外れた（scope が止まった） */
  let disposed = false;

  function writeItems(next: readonly ActionItem[]): void {
    items.value = next;
  }

  function writeBook(next: AnswerBook): void {
    book.value = next;
  }

  /** 実行の状態を書く。書くのは、この合成部品の今の実行の印が token のときだけ */
  function writeRunState(token: RunToken, next: Omit<RunState, "owner"> | null): void {
    if (runState.value.owner !== token) return;
    runState.value = next ? { owner: token, ...next } : IDLE_RUN;
  }

  /** 実行の状態を「出している」にする（持ち主をこの印にする） */
  function claimRunState(token: RunToken): void {
    runState.value = { owner: token, running: true, progress: IDLE_RUN.progress, unresponsive: false };
  }

  const lang = (): string => i18next.language;

  /** プラグインから来た文言を、今の言語の文字列にする。空白だけの文は、無いものとして fallback にする */
  function textOf(value: unknown, fallback: string): string {
    const text = resolveLocalized(value, lang(), fallback);
    return text.trim() ? text : fallback;
  }

  const titleOf = (item: ActionItem): string => textOf(item.declaration.title, item.name);

  function readItems(): ActionItem[] {
    return activeContributions(port.list(), "actions", options.place).map((found) => ({
      name: `${foldPluginId(found.pluginId)}/${found.declaration.id}`,
      key: found.key,
      pluginId: found.pluginId,
      version: found.version,
      declaration: found.declaration,
    }));
  }

  const isActiveKey = (key: string): boolean => port.list().some((entry) => entry.key === key && entry.state === "active");

  /** uid は、空でない文字列だけを採り、重複を除く */
  const cleanUids = (uids: readonly unknown[]): string[] => [
    ...new Set(uids.filter((uid): uid is string => typeof uid === "string" && uid !== "")),
  ];

  // --- canRun を聞く ---------------------------------------------------------

  /** 聞く分の「聞いている最中の印」を asking に足し、呼び出しの一覧を返す（まだ呼ばない） */
  function planAsks(asking: Map<string, number>, list: readonly ActionItem[], uids: readonly string[]): AskJob[] {
    if (uids.length === 0) return [];
    return list.map((item) => {
      const seq = ++askSeq;
      for (const uid of uids) asking.set(answerKey(item, uid), seq);
      return { item, uids: [...uids], seq };
    });
  }

  /**
   * 1 回の canRun を呼ぶ。呼んでから答えが届くまでの間は、何も書かない。
   * 届いた答えは settleAsk が、見直してから書く。
   */
  function sendAsk(job: AskJob): Promise<Map<string, Availability> | null> {
    const taken = takePluginFunction(port.implOf(job.item.key), "actions", job.item.declaration.id, "canRun");
    const pending: Promise<PluginCallOutcome> = taken
      ? callPlugin(taken, [job.uids.map((uid) => ({ kind: options.targetKind, uid }))], {
          timeoutMs: limits.answerTimeoutMs,
          what: "canRun",
        })
      : Promise.resolve({ kind: "failed" });
    return pending.then((outcome) => settleAsk(job, outcome));
  }

  /**
   * canRun の答えを書く。対象ごとに、(1) この聞き方がいちばん新しいか (2) 聞いた項目が今の一覧にあるか
   * (3) その対象がまだ表示中か (4) 画面が外れていないか、を見て、1 つでも違えばその対象の答えは書かない。
   * 失敗・時間切れ・形の違う答えは、その回の全件を「出さない」にする（引き継いだ答えもここで終わる）。
   */
  function settleAsk(job: AskJob, outcome: PluginCallOutcome): Map<string, Availability> | null {
    const read = outcome.kind === "answer" ? readAvailabilities(outcome.value, job.uids) : null;
    if (disposed) return read;
    const current = items.value.find((item) => sameItem(item, job.item));
    const answers = new Map(book.value.answers);
    const asking = new Map(book.value.asking);
    for (const uid of job.uids) {
      const key = answerKey(job.item, uid);
      if (asking.get(key) !== job.seq) continue;
      asking.delete(key);
      if (!current || !book.value.visible.includes(uid)) continue;
      answers.set(answerKey(current, uid), { own: true, availability: read ? (read.get(uid) ?? "hide") : "hide" });
    }
    writeBook({ visible: book.value.visible, answers, asking });
    return read;
  }

  /**
   * 続けて複数の操作へ聞く。持ち物は呼び手が全部書き終えてあり、ここでは何も書かない。
   * 操作ごとに、取り出しを呼ぶ直前に、その項目がまだ active かを見る（前の操作の canRun の中から
   * 外されていれば聞かない）。1 つの操作の取り出し・呼び出しが失敗しても、残りへ聞く。
   */
  function sendAsks(jobs: readonly AskJob[]): void {
    for (const job of jobs) {
      if (!isActiveKey(job.item.key)) continue;
      void sendAsk(job);
    }
  }

  /** 1 つの操作に、対象 1 件で聞く（確かめの後の聞き直しと、実行の後の聞き直し） */
  function askOne(item: ActionItem, uid: string): Promise<Availability> {
    const asking = new Map(book.value.asking);
    const [job] = planAsks(asking, [item], [uid]);
    writeBook({ visible: book.value.visible, answers: book.value.answers, asking });
    return sendAsk(job).then((read) => read?.get(uid) ?? "hide");
  }

  function setVisible(uids: readonly string[]): void {
    if (disposed) return;
    const next = cleanUids(uids);
    const previous = book.value.visible;
    const added = next.filter((uid) => !previous.includes(uid));
    // 表示から外れた対象の答えを捨てる（外れている間に届いた答えは、settleAsk が書かない）
    const answers = new Map<string, AnswerEntry>();
    const list = items.value;
    for (const item of list) {
      for (const uid of next) {
        const entry = book.value.answers.get(answerKey(item, uid));
        if (entry) answers.set(answerKey(item, uid), entry);
      }
    }
    const asking = new Map(book.value.asking);
    const jobs = planAsks(asking, list, added);
    writeBook({ visible: next, answers, asking });
    sendAsks(jobs);
  }

  function requery(uids?: readonly string[]): void {
    if (disposed) return;
    const next = uids === undefined ? book.value.visible : cleanUids(uids);
    const answers = new Map<string, AnswerEntry>();
    const list = items.value;
    for (const item of list) {
      for (const uid of next) {
        const entry = book.value.answers.get(answerKey(item, uid));
        if (entry) answers.set(answerKey(item, uid), entry);
      }
    }
    // 前の答えは、新しい答えが届くまで出し方を保つ。古い聞き方の答えは、番号が合わないので書かれない
    const asking = new Map(book.value.asking);
    const jobs = planAsks(asking, list, next);
    writeBook({ visible: next, answers, asking });
    sendAsks(jobs);
  }

  /**
   * 表の知らせ。一覧を前の姿と比べ、新しく active になった項目だけに聞く。無くなった項目の答えと印を捨てる。
   * 同じ知らせの中で、無くなった項目と同じ宣言（同じ id・version・宣言）の項目が現れたときは、新しい答えが
   * 決まるまで、前の項目自身の答えで出し方だけを保つ（引き継いだ答え。実行には使わない）。
   */
  function onTableChanged(): void {
    if (disposed) return;
    const before = items.value;
    const next = readItems();
    const arrived = next.filter((item) => !before.some((old) => sameItem(old, item)));
    const gone = before.filter((old) => !next.some((item) => sameItem(old, item)));
    if (arrived.length === 0 && gone.length === 0) return;
    const visible = book.value.visible;
    const answers = new Map(book.value.answers);
    const asking = new Map(book.value.asking);
    for (const old of gone) {
      for (const key of [...answers.keys()]) if (key.startsWith(`${old.key}\n${old.declaration.id}\n`)) answers.delete(key);
      for (const key of [...asking.keys()]) if (key.startsWith(`${old.key}\n${old.declaration.id}\n`)) asking.delete(key);
    }
    for (const item of arrived) {
      const previous = gone.find((old) => sameContribution(identityOf(old), identityOf(item)));
      if (!previous) continue;
      for (const uid of visible) {
        const entry = book.value.answers.get(answerKey(previous, uid));
        if (entry?.own) answers.set(answerKey(item, uid), { own: false, availability: entry.availability });
      }
    }
    const jobs = planAsks(asking, arrived, visible);
    // 一覧と答えは、最初の canRun を呼ぶ前に、同じ同期の区間で書き終える
    writeItems(next);
    writeBook({ visible, answers, asking });
    sendAsks(jobs);
  }

  writeItems(readItems());
  const unsubscribe = port.subscribe(onTableChanged);

  // --- 出し方 ---------------------------------------------------------------

  function stateOf(name: string, uid: string | null | undefined): PluginActionState {
    if (!uid) return { shown: false };
    const item = items.value.find((candidate) => candidate.name === name);
    if (!item) return { shown: false };
    const entry = book.value.answers.get(answerKey(item, uid));
    if (!entry || entry.availability === "hide") return { shown: false };
    // 保存しても直らない理由（プラグインの理由）を先に見せる。理由は 1 つだけ
    if (entry.availability !== "run") {
      return { shown: true, enabled: false, reason: textOf(entry.availability.disabled, t("plugin_action.unavailable")) };
    }
    if (item.declaration.requireClean !== false && !options.isClean(uid)) {
      return { shown: true, enabled: false, reason: t("plugin_action.save_first") };
    }
    return { shown: true, enabled: true };
  }

  // 言語は使うたびに読むので、写しを持たずに毎回導く
  const actions = customRef<PluginActionView[]>(() => ({
    get: () => items.value.map((item) => ({ name: item.name, title: titleOf(item) })),
    set: () => {},
  }));

  // --- 実行 -----------------------------------------------------------------

  function createToken(item: ActionItem, uid: string, title: string): RunToken {
    let settleAborted: () => void = () => {};
    const whenAborted = new Promise<null>((resolve) => {
      settleAborted = () => resolve(null);
    });
    return { aborted: false, open: false, close: null, timer: null, uid, title, item, whenAborted, settleAborted };
  }

  function disarmTimer(token: RunToken): void {
    if (token.timer !== null) clearTimeout(token.timer);
    token.timer = null;
  }

  /** 進み具合も答えも届かない時間を、数え始める・数え直す */
  function armTimer(token: RunToken): void {
    disarmTimer(token);
    token.timer = setTimeout(() => onUnresponsive(token), limits.unresponsiveMs);
  }

  function closeHandle(token: RunToken): void {
    token.open = false;
    token.close?.();
    token.close = null;
  }

  /** 無応答のタイマーが鳴った。画面があれば「閉じる」を出し、無ければ、押す人がいないのでここで打ち切る */
  function onUnresponsive(token: RunToken): void {
    token.timer = null;
    if (token.aborted) return;
    if (disposed) {
      void abortRun(token, "left");
      return;
    }
    writeRunState(token, { running: true, progress: runState.value.progress, unresponsive: true });
  }

  /** 進み具合の受け口。文は、受けた時にその場で文字列にする */
  function onProgress(token: RunToken, progress: EditorPluginProgress): void {
    if (token.aborted || !token.open) return;
    const message = textOf(progress.message, "");
    // 文を文字列にする間に外のコードが走りうる（入れ子の進み具合・打ち切り）ので、もう一度見る
    if (token.aborted || !token.open) return;
    const percent = typeof progress.percent === "number" ? progress.percent : null;
    writeRunState(token, { running: true, progress: { message, percent }, unresponsive: false });
    armTimer(token);
  }

  /** 実行の後の聞き直し。相手は、実行した操作と同じ宣言の、その時 active な項目。画面が無ければ聞かない */
  function askAgainAfterRun(token: RunToken): void {
    if (disposed) return;
    const again = readItems().find((item) => sameContribution(identityOf(item), identityOf(token.item)));
    if (again) void askOne(again, token.uid);
  }

  /**
   * 打ち切り。最初に印へ「打ち切った」と書き、それから後始末をする。この後、この印の持ち物を書いてよいのは
   * ここだけ。"closed" は「閉じる」が押されたとき（読み直す）、"left" は画面が無いとき（読み直さない）。
   */
  async function abortRun(token: RunToken, mode: "closed" | "left"): Promise<void> {
    token.aborted = true;
    disarmTimer(token);
    closeHandle(token);
    writeRunState(token, null);
    notifyOperation({ type: "warning", message: t("plugin_action.result_unknown", { label: token.title }) });
    if (mode === "closed" && !disposed && token.item.declaration.refreshAfter !== "none") {
      try {
        await options.refresh(token.uid);
      } catch (error) {
        // 済んだかどうかを知らないので、「済みましたが読み直せませんでした」とは言わない
        console.error("[pluginActions] refresh after closing an unresponsive run failed:", error);
      }
    }
    lowerLock(token);
    if (mode === "closed") askAgainAfterRun(token);
    token.settleAborted();
  }

  function closeUnresponsive(): Promise<void> {
    const token = runState.value.owner;
    if (!token || token.aborted || !runState.value.unresponsive) return Promise.resolve();
    return abortRun(token, "closed");
  }

  /**
   * 1 件に操作を実行する。確かめで「やめる」を選んだとき・失敗したとき・確かめの間に実行できなくなったとき・
   * 打ち切ったときは false。
   */
  async function run(name: string, uid: string): Promise<boolean> {
    // 押す前: 操作が今の一覧にあり、押せる形で、ロックが下りているときだけ進む（確かめも出さない）
    const pressed = items.value.find((item) => item.name === name);
    if (disposed || !pressed || lockOwner.value !== null) return false;
    const shown = stateOf(name, uid);
    if (!shown.shown || !shown.enabled) return false;
    const declaration = pressed.declaration;
    const title = titleOf(pressed);
    // ロックは、最初の await より前に立てる。確かめの答えを待つ間にもう一度押されても、2 つ目は確かめも出さない
    const token = createToken(pressed, uid, title);
    raiseLock(token);
    try {
      if (declaration.confirm) {
        let confirmed = false;
        try {
          const answer = await (window as unknown as NativeDialogWindow).dialog.showMessageBox({
            type: declaration.confirm.destructive === true ? "warning" : "question",
            buttons: [title, t("common.cancel")],
            defaultId: 1,
            cancelId: 1,
            message: textOf(declaration.confirm.message, title),
          });
          confirmed = answer?.response === 0;
        } catch (error) {
          // 確かめを出せなかったときは、壊さない側（やめる）を選び、出せなかったことを知らせる
          console.error("[pluginActions] confirmation failed:", error);
          notifyOperation({ type: "error", message: t("plugin_action.failed") });
          return false;
        }
        if (!confirmed) return false;
      }

      // 確かめの後に見直す。順は、画面 → 対象 → 登録 → canRun → 保存していない変更
      if (disposed) return false;
      const unavailable = (): false => {
        notifyOperation({ type: "error", message: t("plugin_action.unavailable") });
        return false;
      };
      if (!options.isSameTarget(uid)) return unavailable();
      // この実行が使う項目。押したときの項目が外れていたら、同じ宣言の active な項目を探す
      const now = readItems();
      let used = now.find((item) => sameItem(item, pressed));
      const replaced = !used;
      used ??= now.find((item) => sameContribution(identityOf(item), identityOf(pressed)));
      if (!used) return unavailable();
      const atHand = book.value.answers.get(answerKey(used, uid));
      let availability: Availability;
      if (!replaced && atHand?.own) {
        // 手元にある、その項目自身の答えで見る（聞き直さない）
        availability = atHand.availability;
      } else {
        // 登録し直しがあった（項目が替わった・出ていたのが引き継いだ答えだった）。対象 1 件で 1 回だけ聞き直す
        availability = await askOne(used, uid);
        if (disposed) return false;
        if (!options.isSameTarget(uid)) return unavailable();
        if (!isActiveKey(used.key)) return unavailable();
      }
      if (availability === "hide") return unavailable();
      if (availability !== "run") {
        notifyOperation({ type: "error", message: textOf(availability.disabled, t("plugin_action.unavailable")) });
        return false;
      }
      if (declaration.requireClean !== false && !options.isClean(uid)) {
        notifyOperation({ type: "error", message: t("plugin_action.save_first") });
        return false;
      }

      // ここから先は、取り出した関数をつかんだまま進む（登録が外れても、最後まで受ける）
      const taken = takePluginFunction(port.implOf(used.key), "actions", declaration.id, "run");
      if (!taken) {
        notifyOperation({ type: "error", message: t("plugin_action.failed") });
        return false;
      }
      if (disposed) return false;
      clearOperationNotice();
      // 受け口を先に開く（実行の番号を出せなかったときに、進み具合の画面を出していない）
      const handle = port.openInvocation((progress) => onProgress(token, progress));
      token.close = handle.close;
      token.open = true;
      claimRunState(token);
      armTimer(token);
      // 持ち物を全部書き終えてから呼ぶ（プラグインは run の中から同期に進み具合を出しうる）
      const outcome = await Promise.race([
        callPlugin(taken, [{ invocationId: handle.invocationId, targets: [{ kind: options.targetKind, uid }], locale: lang() }], {
          what: "run",
        }),
        token.whenAborted,
      ]);
      // 打ち切られていたら、何も書かず、何も知らせずに終わる（後始末は、打ち切った側が済ませている）
      if (token.aborted) return false;
      disarmTimer(token);
      closeHandle(token);
      writeRunState(token, null);

      const value = outcome?.kind === "answer" ? outcome.value : undefined;
      if (!isRecord(value) || value.ok !== true) {
        // 失敗は、画面を離れていても知らせる。読み直さない
        const fallback = t("plugin_action.failed");
        const failure = isRecord(value) && Object.hasOwn(value, "err") ? textOf(value.err, fallback) : fallback;
        notifyOperation({ type: "error", message: failure });
        return false;
      }
      // 実行の間に画面を離れていたら、読み直しも成功の知らせもしない（成功を別の画面へ持ち越さない）
      if (disposed) return true;
      if (declaration.refreshAfter !== "none") {
        try {
          await options.refresh(uid);
        } catch (error) {
          console.error("[pluginActions] refresh after the action failed:", error);
          if (!disposed) notifyOperation({ type: "error", message: t("plugin_action.reload_failed", { label: title }) });
          return true;
        }
        if (disposed) return true;
      }
      notifyOperation({ type: "success", message: t("plugin_action.done", { label: title }) });
      return true;
    } finally {
      // 打ち切られた実行では、ロックを下ろすのも、後の聞き直しも、打ち切った側が 1 回だけ行う
      if (!token.aborted) {
        lowerLock(token);
        askAgainAfterRun(token);
      }
    }
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true;
      unsubscribe();
      // 「閉じる」を出した後に画面を離れたときは、押す所が無くなるので、ここで同じ後始末をする
      const token = runState.value.owner;
      if (token && !token.aborted && runState.value.unresponsive) void abortRun(token, "left");
    });
  }

  return {
    actions,
    stateOf,
    busy: computed(() => lockOwner.value !== null),
    running: computed(() => runState.value.running),
    progress: computed(() => runState.value.progress),
    unresponsive: computed(() => runState.value.unresponsive),
    setVisible,
    requery,
    run,
    closeUnresponsive,
  };
}
