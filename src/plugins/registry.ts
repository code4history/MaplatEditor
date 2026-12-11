// プラグインの登録の表（実装は 1 つ。ホストごとに作らない）。
// ここを直に読むのは hostPort.ts と試験だけにする。ホストは install.ts の入口から、
// Editor の画面は hostPort.ts の取り出しの関数から使う。
//
// 席の決まり（同じ id の項目の扱い。id は大文字小文字を畳んで比べる）:
// - id ごとに、active か checking の項目（席の主）は高々 1 つ。
// - 項目が checking か active に入るその時、ほかに席の主がいれば、入らずに duplicate になる。
// - duplicate を解くのは、その id でいちばん最近に席の主だった項目（席の記録）が外れた時だけ。
//   その時は、duplicate の項目を登録の順に、登録のときの検査からやり直し、
//   やり直した項目が blocked に決まったら次へ進む。
import type {
  EditorPluginBlockCode,
  EditorPluginEntry,
  EditorPluginHostApi,
  EditorPluginImpl,
  EditorPluginRegistry,
  EditorPluginState,
  EntitlementDenied,
  EntitlementDenyCode,
  EntitlementVerdict,
  EntitlementVerifier,
  PluginManifest,
} from "./contract";
import { foldPluginId } from "./contributions";
import type { EditorPluginHostPort, EditorPluginProgress } from "./hostPort";
import { PLUGIN_LIMITS, type PluginLimits } from "./limits";
import { isLocalizedValue } from "./localize";
import { checkPluginRegistration } from "./registrationChecks";

type Block = { code: EditorPluginBlockCode; verdict?: EntitlementDenied };

interface Row {
  readonly key: string;
  id: string;
  /** 畳んだ id。登録のときの検査（形・版・宣言・実装）に通った項目だけが持つ */
  folded: string | null;
  manifest: PluginManifest;
  readonly impl: unknown;
  state: EditorPluginState;
  block: Block | undefined;
  entitlement: { productId: string; requiredEntitlement: string } | null;
  /** 答えを待っている確かめの番号。いちばん新しい確かめの答えだけを使う */
  pendingCheck: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** 繰り上げでやり直した項目が、まだ checking で決まっていない */
  promoting: boolean;
  removed: boolean;
  snapshot: EditorPluginEntry | null;
}

const DENY_CODES: readonly EntitlementDenyCode[] = ["no-license", "expired", "not-included", "plan", "role", "unavailable"];
const ALLOWED: EntitlementVerdict = Object.freeze({ allowed: true });
const UNAVAILABLE: EntitlementDenied = Object.freeze({ allowed: false, code: "unavailable" });

/** 検証器の答えを読む。通る形でなければ「確かめられなかった」にする */
function readVerdict(value: unknown): EntitlementVerdict {
  try {
    if (value !== null && typeof value === "object") {
      const answer = value as Record<string, unknown>;
      if (answer.allowed === true) return ALLOWED;
      const code = answer.code as EntitlementDenyCode;
      if (answer.allowed === false && DENY_CODES.includes(code)) {
        const verdict: EntitlementDenied = { allowed: false, code };
        const detail = answer.detail;
        if (isLocalizedValue(detail)) verdict.detail = typeof detail === "string" ? detail : { ...detail };
        return verdict;
      }
    }
  } catch {
    // 読む途中の例外も「確かめられなかった」
  }
  return UNAVAILABLE;
}

function sameBlock(a: Block | undefined, b: Block | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function freezeBlock(block: Block): Block {
  if (!block.verdict) return Object.freeze({ code: block.code });
  const verdict = { ...block.verdict };
  if (typeof verdict.detail === "object") verdict.detail = Object.freeze({ ...verdict.detail });
  return Object.freeze({ code: block.code, verdict: Object.freeze(verdict) });
}

export function createEditorPluginRegistry(options: {
  hostVersion: string;
  limits?: Partial<PluginLimits>;
}): { registry: EditorPluginRegistry; port: EditorPluginHostPort } {
  const limits: PluginLimits = { ...PLUGIN_LIMITS, ...options.limits };
  const checkOptions = { hostVersion: options.hostVersion, limits };

  const rows: Row[] = [];
  /** 席の記録: 畳んだ id → いちばん最近に席の主だった項目の key */
  const seatRecords = new Map<string, string>();
  const listeners = new Set<{ listener: () => void }>();
  /** 開いている実行の受け口。登録とは別に持ち、登録を外しても閉じない */
  const invocations = new Map<string, (progress: EditorPluginProgress) => void>();
  let verifier: EntitlementVerifier | null = null;
  let unsubscribeVerifier: (() => void) | null = null;
  let verifierEpoch = 0;
  let nextKey = 0;
  let nextCheck = 0;
  let noticeQueued = false;

  // --- 知らせ ---------------------------------------------------------------

  function announce(): void {
    noticeQueued = false;
    for (const item of [...listeners]) {
      if (!listeners.has(item)) continue;
      try {
        item.listener();
      } catch (error) {
        console.error("[plugins] a registry listener threw", error);
      }
    }
  }

  /** list() の中身が変わった。同じ同期の処理の中の変化は、知らせ 1 回にまとめる */
  function markChanged(): void {
    if (noticeQueued) return;
    noticeQueued = true;
    queueMicrotask(announce);
  }

  function setState(row: Row, state: EditorPluginState, block?: Block): void {
    if (row.state === state && sameBlock(row.block, block)) return;
    row.state = state;
    row.block = block;
    row.snapshot = null;
    markChanged();
  }

  // --- 席 -------------------------------------------------------------------

  function seatHolder(folded: string, except: Row): Row | undefined {
    return rows.find(
      (row) => row !== except && row.folded === folded && (row.state === "active" || row.state === "checking"),
    );
  }

  function takeSeat(row: Row, state: "active" | "checking"): void {
    setState(row, state);
    seatRecords.set(row.folded as string, row.key);
  }

  /** 登録のときの検査に通った項目を、席と権利に照らして決める */
  function enter(row: Row): void {
    if (seatHolder(row.folded as string, row)) {
      setState(row, "blocked", { code: "duplicate" });
      return;
    }
    if (!row.entitlement) {
      takeSeat(row, "active");
      return;
    }
    if (!verifier) {
      setState(row, "blocked", { code: "no-verifier" });
      return;
    }
    takeSeat(row, "checking");
    startVerification(row);
  }

  /** 席の記録の項目が外れた後、duplicate の項目を登録の順に、検査からやり直す */
  function promote(folded: string): void {
    for (;;) {
      const next = rows.find((row) => row.folded === folded && row.block?.code === "duplicate");
      if (!next) return;
      const result = checkPluginRegistration(next.manifest, next.impl, checkOptions);
      // 検査の途中（実装を読む間）にその項目が外されたら、席に入れずに次へ進む
      if (next.removed) continue;
      if (!result.ok) {
        setState(next, "blocked", { code: result.code });
        continue;
      }
      enter(next);
      if (next.state === "checking") {
        // 答えが出て blocked に決まったら、その時に続きを行う
        next.promoting = true;
        return;
      }
      if (next.state === "active" || next.block?.code === "duplicate") return;
    }
  }

  // --- 権利 -----------------------------------------------------------------

  function cancelVerification(row: Row): void {
    row.pendingCheck = null;
    if (row.timer !== null) {
      clearTimeout(row.timer);
      row.timer = null;
    }
  }

  function startVerification(row: Row): void {
    cancelVerification(row);
    const check = ++nextCheck;
    row.pendingCheck = check;
    const unavailable = () => settle(row, check, UNAVAILABLE);
    row.timer = setTimeout(unavailable, limits.answerTimeoutMs);
    const entitlement = row.entitlement as NonNullable<Row["entitlement"]>;
    let answer: unknown;
    try {
      answer = (verifier as EntitlementVerifier).verify({
        pluginId: row.id,
        productId: entitlement.productId,
        requiredEntitlement: entitlement.requiredEntitlement,
      });
    } catch {
      unavailable();
      return;
    }
    // 答えの then は、ここでは呼ばない（取り込みの途中の例外は、確かめられなかったことにする）
    new Promise((resolve) => resolve(answer)).then((value) => settle(row, check, readVerdict(value)), unavailable);
  }

  function settle(row: Row, check: number, verdict: EntitlementVerdict): void {
    if (row.removed || row.pendingCheck !== check) return;
    cancelVerification(row);
    if (verdict.allowed) {
      if (row.state === "checking") {
        row.promoting = false;
        setState(row, "active");
      } else if (row.state === "blocked") {
        // 不許可だった項目が席に入る時も、席を見る
        if (seatHolder(row.folded as string, row)) setState(row, "blocked", { code: "duplicate" });
        else takeSeat(row, "active");
      }
      return;
    }
    const wasPromoting = row.promoting;
    row.promoting = false;
    setState(row, "blocked", { code: "entitlement", verdict });
    if (wasPromoting) promote(row.folded as string);
  }

  /** 検証器を置いた・替えた時と、検証器の知らせの時。登録の順に 1 つずつ見る */
  function recheckAll(): void {
    const epoch = verifierEpoch;
    for (const row of [...rows]) {
      // 途中で検証器が替わったら、残りは見ない（替えた側の処理が全部の項目を見ている）
      if (epoch !== verifierEpoch) return;
      if (row.removed || !row.entitlement) continue;
      if (row.state === "active" || row.state === "checking") {
        // 確かめ直しの間は前の状態を保つ
        startVerification(row);
      } else if (row.block?.code === "entitlement") {
        startVerification(row);
      } else if (row.block?.code === "no-verifier") {
        enter(row);
      }
    }
  }

  function setEntitlementVerifier(next: EntitlementVerifier | null): void {
    const unsubscribePrevious = unsubscribeVerifier;
    unsubscribeVerifier = null;
    const epoch = ++verifierEpoch;
    if (unsubscribePrevious) {
      try {
        unsubscribePrevious();
      } catch (error) {
        console.error("[plugins] unsubscribing the previous entitlement verifier threw", error);
      }
    }
    // 前の検証器の解除の関数の中から別の置き換えが始まっていたら、後から始まった方を採る
    // （検証器・購読・確かめ直しは、その呼び出しが済ませている）
    if (epoch !== verifierEpoch) return;
    verifier = next ?? null;
    if (verifier === null) {
      // それまでの答えは無かったことにする
      const stalled: string[] = [];
      for (const row of [...rows]) {
        if (!row.entitlement) continue;
        if (row.state !== "active" && row.state !== "checking" && row.block?.code !== "entitlement") continue;
        cancelVerification(row);
        if (row.promoting) stalled.push(row.folded as string);
        row.promoting = false;
        setState(row, "blocked", { code: "no-verifier" });
      }
      for (const folded of stalled) promote(folded);
      return;
    }
    // 検証器を置いた・替えた 1 回につき、確かめ直しは下の 1 巡だけ。
    // subscribe の呼び出しが返るまでに届いた知らせは、その 1 巡が兼ねる
    let subscribed = false;
    try {
      const current = verifier;
      if (typeof current.subscribe === "function") {
        const unsubscribe = current.subscribe(() => {
          if (subscribed && epoch === verifierEpoch) recheckAll();
        });
        if (typeof unsubscribe === "function") {
          if (epoch === verifierEpoch) unsubscribeVerifier = unsubscribe;
          else releaseStaleSubscription(unsubscribe);
        }
      }
    } catch (error) {
      console.error("[plugins] subscribing to the entitlement verifier threw", error);
    }
    subscribed = true;
    if (epoch === verifierEpoch) recheckAll();
  }

  /** subscribe の途中で替えられた・外された検証器の購読を、その場で解く（表が持たない購読を残さない） */
  function releaseStaleSubscription(unsubscribe: () => void): void {
    try {
      unsubscribe();
    } catch (error) {
      console.error("[plugins] unsubscribing a replaced entitlement verifier threw", error);
    }
  }

  // --- 登録・解除 -------------------------------------------------------------

  function remove(row: Row): void {
    if (row.removed) return;
    row.removed = true;
    cancelVerification(row);
    rows.splice(rows.indexOf(row), 1);
    markChanged();
    if (row.folded !== null && seatRecords.get(row.folded) === row.key) {
      seatRecords.delete(row.folded);
      promote(row.folded);
    }
  }

  function register(manifest: PluginManifest, impl: EditorPluginImpl): () => void {
    const row: Row = {
      key: String(++nextKey),
      id: "",
      folded: null,
      manifest: Object.freeze({}) as PluginManifest,
      impl,
      state: "blocked",
      block: { code: "invalid-manifest" },
      entitlement: null,
      pendingCheck: null,
      timer: null,
      promoting: false,
      removed: false,
      snapshot: null,
    };
    rows.push(row);
    markChanged();
    try {
      const result = checkPluginRegistration(manifest, impl, checkOptions);
      // 検査の途中に一覧が読まれていたら、その時の写しは検査の前の姿なので捨てる
      row.snapshot = null;
      row.id = result.id;
      row.manifest = result.manifest;
      if (!result.ok) {
        row.block = { code: result.code };
      } else {
        row.folded = foldPluginId(result.id);
        row.entitlement = result.manifest.entitlement ?? null;
        enter(row);
      }
    } catch (error) {
      console.error("[plugins] registration failed unexpectedly", error);
    }
    return () => remove(row);
  }

  function snapshotOf(row: Row): EditorPluginEntry {
    if (!row.snapshot) {
      const entry: EditorPluginEntry = { key: row.key, id: row.id, manifest: row.manifest, state: row.state };
      if (row.block) entry.block = freezeBlock(row.block);
      row.snapshot = Object.freeze(entry);
    }
    return row.snapshot;
  }

  function list(): EditorPluginEntry[] {
    return rows.map(snapshotOf);
  }

  function subscribe(listener: () => void): () => void {
    const item = { listener };
    listeners.add(item);
    return () => {
      listeners.delete(item);
    };
  }

  // --- 実行の受け口 -----------------------------------------------------------

  const host: EditorPluginHostApi = Object.freeze({
    reportProgress(invocationId: string, progress: { message: unknown; percent?: number }): void {
      const onProgress = invocations.get(invocationId);
      if (!onProgress) return;
      try {
        const value: EditorPluginProgress = { message: progress?.message };
        const percent = progress?.percent;
        if (typeof percent === "number" && Number.isFinite(percent)) {
          value.percent = Math.min(100, Math.max(0, percent));
        }
        onProgress(value);
      } catch (error) {
        console.error("[plugins] a progress handler threw", error);
      }
    },
  });

  function openInvocation(onProgress: (progress: EditorPluginProgress) => void): {
    invocationId: string;
    close(): void;
  } {
    const invocationId = globalThis.crypto.randomUUID();
    invocations.set(invocationId, onProgress);
    return {
      invocationId,
      close() {
        invocations.delete(invocationId);
      },
    };
  }

  function implOf(key: string): EditorPluginImpl | null {
    const row = rows.find((item) => item.key === key);
    return row && row.state === "active" ? (row.impl as EditorPluginImpl) : null;
  }

  const registry: EditorPluginRegistry = Object.freeze({ register, subscribe, list, setEntitlementVerifier, host });
  const port: EditorPluginHostPort = Object.freeze({ list, subscribe, implOf, openInvocation });
  return { registry, port };
}
