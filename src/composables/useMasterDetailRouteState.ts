import { useRoute, useRouter } from "vue-router";
import { mergeMasterDetailQuery, type EditScreenIdentity } from "../utils/masterDetailRouteState";
import { createPostSaveUrlFix } from "../utils/postSaveUrlFix";

// 保存後の URL 直し（保存結果の uid に揃え new の印を外す）は、保存の応答が返った直後に
// 一度だけ行い、一覧の読み直しの完了は待たない。書き換えの直前に、いまの route が
// 保存を始めた編集画面と同じか（name・params・選択の uid）で判断し、確定前の移動
// （一覧へ戻る・履歴の戻る）が無いかを見て、違うなら書き換えない（BaseMap/Asset の
// master-detail 共通）。
//
// uid の大小の扱いは資産の種類ごとに揃える: 画像アセットは保存結果の uid が小文字へ
// 揃うので照合も書き換えも大小を区別しない。背景地図などは完全一致。
export function useMasterDetailRouteState(options: { uidCaseInsensitive?: boolean } = {}) {
  const route = useRoute();
  const router = useRouter();
  const postSave = createPostSaveUrlFix(router, options);

  const select = async (uid: string, isNew = false) => {
    if (route.query.uid === uid && Boolean(route.query.new) === isNew && !route.query.duplicateFrom) return;
    await router.push({ query: mergeMasterDetailQuery(route.query, { uid, isNew }) });
  };

  // 複製オープン(BaseMap/Asset の master-detail 共通)。reserveCopySlug の結果を
  // 受け、duplicateFrom/slug ワンショットクエリ付きの new 選択として遷移する。
  const selectDuplicate = async (sourceUid: string, reserved: { uid: string; slug: string }) => {
    await router.push({
      query: mergeMasterDetailQuery(route.query, {
        uid: reserved.uid,
        isNew: true,
        duplicate: { sourceUid, slug: reserved.slug },
      }),
    });
  };

  const clearSelection = async () => {
    await router.push({ query: mergeMasterDetailQuery(route.query, { uid: null }) });
  };

  // 保存の後: URL を保存結果へ写すのを先に走らせ、一覧の読み直しはそれを待たずに動かす。
  // 読み直しの完了を待ってから URL を直すと、その間に利用者の「一覧へ戻る」と競合する。
  const selectSavedAfterReload = async (
    savedUid: string,
    startedOn: EditScreenIdentity,
    reload: () => Promise<void>,
  ) => {
    await postSave.fixAfterSave(savedUid, startedOn, reload);
  };

  return { select, selectDuplicate, clearSelection, selectSavedAfterReload };
}
