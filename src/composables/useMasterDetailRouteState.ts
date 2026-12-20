import { useRoute, useRouter, type Router } from "vue-router";
import { mergeMasterDetailQuery } from "../utils/masterDetailRouteState";

// 保存後の URL 直し（new の印を外す・uid を保存結果へ揃える）は、確定した route の値で
// 判断するだけでは足りない。遷移の確定前は route が編集画面の値のままで、そのすきに
// replace が先行の遷移（履歴の戻る・clearSelection() など）をキャンセルして編集 URL を
// 残してしまう。そこで router の移動を数えて、保存の後（保存の開始より後）に別の移動が
// 始まった・移動の途中なら URL を触らない（BaseMap/Asset の master-detail 共通）。
interface NavProbe {
  /** 選択・画面が変わる移動が開始した回数 */
  moves: number;
  /** 開始したがまだ確定していない移動の数 */
  inFlight: number;
}
const navProbes = new WeakMap<Router, NavProbe>();

// 絞り込み（検索語・範囲・頁）だけの変更は移動に数えない。選び直して new の印を
// 外すときに、絞り込みの変更を「別の画面へ移った」と誤認しないため
function isSelectionMove(
  to: { path: string; query: Record<string, unknown> },
  from: { path: string; query: Record<string, unknown> },
): boolean {
  return to.path !== from.path
    || String(to.query.uid ?? "") !== String(from.query.uid ?? "")
    || String(to.query.new ?? "") !== String(from.query.new ?? "")
    || String(to.query.duplicateFrom ?? "") !== String(from.query.duplicateFrom ?? "");
}

function navProbe(router: Router): NavProbe {
  const existing = navProbes.get(router);
  if (existing) return existing;
  const probe: NavProbe = { moves: 0, inFlight: 0 };
  navProbes.set(router, probe);
  router.beforeEach((to, from) => {
    if (!isSelectionMove(to, from)) return;
    probe.moves++;
    probe.inFlight++;
  });
  // afterEach は成功・中断・重複のどれでも流れるので、ここで必ず閉じる
  router.afterEach((to, from) => {
    if (!isSelectionMove(to, from)) return;
    probe.inFlight = Math.max(0, probe.inFlight - 1);
  });
  return probe;
}

export function useMasterDetailRouteState() {
  const route = useRoute();
  const router = useRouter();
  // ガードは登録順に動くため、移動の計数は画面の setup で先に差し込む。
  // 保存の直前に差し込むと、途中で止まる遷移のガードの後ろへ並び、
  // 数えられないまま URL 直しが走る（BaseMap/Asset の master-detail 共通）
  const probe = navProbe(router);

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

  // 保存の後: 一覧を読み直してから保存した行を選ぶ。読み直しの間に利用者が別の画面や行へ
  // 移ったら、保存した行へ引き戻さない（BaseMap/Asset の master-detail 共通）。
  // 検索語だけの変更は移動に数えない（選び直して new の印を外す。検索語は残る）
  const selectSavedAfterReload = async (uid: string, reload: () => Promise<void>) => {
    const pathAtSave = route.path;
    const uidAtSave = route.query.uid;
    const movesAtSave = probe.moves;
    const inFlightAtSave = probe.inFlight;
    await reload();
    // 保存の後（保存の開始より後）に別の移動が始まった・移動の途中なら URL を触らない。
    // 確定前の route は編集画面の値のままで、ここで replace すると先行の遷移が
    // 取り消されて編集 URL が残る（BaseMap/Asset の master-detail 共通）
    if (inFlightAtSave > 0 || probe.inFlight > 0 || probe.moves !== movesAtSave) return;
    if (route.path !== pathAtSave || route.query.uid !== uidAtSave) return;
    // いま保存した行が編集画面に開かれているときだけ、URL を保存結果の uid に揃えて
    // new の印を外す。uid 付きの push は、保存の直後に利用者が一覧へ戻ったときの移動を
    // 上書きして編集画面へ引き戻す経路になるため replace で行う。
    // URL の uid は大文字を含んでいても同じ行（アセットは保存時に小文字へ揃えられる）
    if (typeof uidAtSave !== "string" || uidAtSave.toLowerCase() !== uid.toLowerCase()) return;
    if (route.query.uid !== uid || route.query.new || route.query.duplicateFrom) {
      await router.replace({ query: mergeMasterDetailQuery(route.query, { uid, isNew: false }) });
    }
  };

  return { select, selectDuplicate, clearSelection, selectSavedAfterReload };
}
