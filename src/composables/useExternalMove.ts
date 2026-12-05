import { ref, shallowRef } from "vue";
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
  const moving = ref(false);
  /** 進み具合の画面（ProgressModal）に出す、ホストからの文 */
  const progressMessage = ref("");
  let queryToken = 0;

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
   * 1 件を移す。確かめで「やめる」を選んだとき・失敗したときは false。
   * onDone は移し終えた後の読み直し（地図を開き直す・一覧を読み直す）。失敗では呼ばない。
   */
  async function run(uid: string, onDone: () => Promise<void>): Promise<boolean> {
    const current = target.value;
    if (!current || moving.value || !canMove(uid)) return false;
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
      // 確かめを出せなかったときは、壊さない側（やめる）を選ぶ（docs/ui-grammar.md §5.3）
      console.error("[externalMove] confirmation failed:", error);
    }
    if (!confirmed) return false;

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
    await onDone();
    notifyOperation({ type: "success", message: t("move_external.done", { label: current.label }) });
    return true;
  }

  return { target, movable, moving, progressMessage, refresh, query, canMove, run };
}
