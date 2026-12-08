import { getCurrentScope, onScopeDispose, ref, shallowRef } from "vue";
import { useTranslation } from "i18next-vue";
import type { ExternalMoveTarget } from "../electron";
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
