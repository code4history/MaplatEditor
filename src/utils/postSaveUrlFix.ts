import type { LocationQuery, LocationQueryRaw, Router } from "vue-router";
import {
  editScreenIdentity,
  enqueueRouteWrite,
  mergeMasterDetailQuery,
  sameEditScreen,
  type EditScreenIdentity,
} from "./masterDetailRouteState.ts";

// 保存後の URL 直し（保存結果の uid に揃え、新規作成の印 new=1 と複製の印 duplicateFrom/slug
// を外す）を、読み直しの完了を待たずに一度だけ行う（BaseMap/Asset の master-detail 共通）。
//
// 競合の避け方: vue-router は「確定前の移動」を公開していないので、
//   (1) push/replace が返す promise を in-flight として捕まえる（promise は必ず settle する
//       ため、ガードの中止・読み込み失敗でも漏れない）
//   (2) 履歴起点の移動（戻る・location.hash の書き換え）は、history の行き先と
//       currentRoute の食い違いで捉える（popstate の時点ですでに history だけが先行する）
// が確定前の移動なら書き換えない。確定前の route はまだ編集画面の値なので、
// そのすきに replace すると先行の移動（一覧へ戻る）が取り消されて編集画面が残る。
// 書き換え自体は絞り込みの replace と同じ列（enqueueRouteWrite）で直列化し、
// 実行時の query を組み立てるので、検索語を消さない・new の印を戻さない。

// push/replace の確定前を表す in-flight な移動。router ごとに 1 回だけ包む
const inflightNavigations = new WeakMap<Router, Set<Promise<unknown>>>();

function trackInflight(router: Router): Set<Promise<unknown>> {
  const existing = inflightNavigations.get(router);
  if (existing) return existing;
  const inflight = new Set<Promise<unknown>>();
  inflightNavigations.set(router, inflight);
  for (const method of ["push", "replace"] as const) {
    const original = router[method].bind(router);
    const wrapped = ((to: Parameters<Router["push"]>[0]) => {
      const running = original(to);
      inflight.add(running);
      const done = (): void => { inflight.delete(running); };
      void running.then(done, done);
      return running;
    }) as Router["push"];
    (router as unknown as Record<string, unknown>)[method] = wrapped;
  }
  return inflight;
}

// 履歴起点の移動（戻る・location.hash 書き換え）が確定前のとき true。
// popStateHandler は history の行き先をその場で更新し、currentRoute は移動の確定まで
// 追いつかない。どちらも resolve で通しの形に直して比べる（書き換え側の符号化の揺れを
// 移動中と誤認しないため）。確定前に失敗した履歴移動が残す食い違いは、次の移動の確定で
// 解消するまで「移動中」として扱う
function historyMovePending(router: Router): boolean {
  const target = router.options?.history?.location;
  if (typeof target !== "string") return false;
  try {
    return router.resolve(target).fullPath !== router.currentRoute.value.fullPath;
  } catch {
    return false;
  }
}

function queryValue(value: unknown): string {
  if (value == null) return "";
  return Array.isArray(value) ? value.map((item) => String(item ?? "")).join(",") : String(value);
}

function sameQuery(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (queryValue(a[key]) !== queryValue(b[key])) return false;
  }
  return true;
}

// 保存結果の uid と編集画面の uid が同じ行か。大小の扱いは資産の種類の既存の比較に揃える:
// 画像アセットは保存時に uid を小文字へ揃えて返す（SqliteDataService.createAssetRow）ので
// 大小を区別しない。背景地図など他は完全一致（大小だけが違う uid は別の行になり得る）
function sameSavedUid(uidCaseInsensitive: boolean, urlUid: string | null, savedUid: string): boolean {
  if (urlUid == null) return false;
  return uidCaseInsensitive ? urlUid.toLowerCase() === savedUid.toLowerCase() : urlUid === savedUid;
}

export interface PostSaveUrlFix {
  /** 保存の応答が返った直後に URL を一度だけ書き換える。reload は呼ばない */
  fixUrl(savedUid: string, startedOn: EditScreenIdentity): Promise<boolean>;
  /** fixUrl を走らせたまま reload を並行で動かし、両方を待つ（読み直しの完了は URL 直しを待たない） */
  fixAfterSave(savedUid: string, startedOn: EditScreenIdentity, reload: () => Promise<void>): Promise<boolean>;
}

export function createPostSaveUrlFix(
  router: Router,
  options: { uidCaseInsensitive?: boolean } = {},
): PostSaveUrlFix {
  const inflight = trackInflight(router);
  const uidCaseInsensitive = options.uidCaseInsensitive ?? false;

  const fixUrl = async (savedUid: string, startedOn: EditScreenIdentity): Promise<boolean> =>
    enqueueRouteWrite(router, async () => {
      // 確定前の移動（一覧へ戻る・画面移動）があれば、その確定（または取り消し）を待ってから
      // 改めて照合する。移動が確定して画面が変われば下の照合で書き換えない。取り消されて
      // 同じ編集画面に留まったときは、ここで書き換えて new=1 を残さない
      for (let round = 0; round < 5 && inflight.size > 0; round += 1) {
        await Promise.allSettled([...inflight]);
      }
      if (inflight.size > 0) return false;
      if (historyMovePending(router)) return false;
      const now = editScreenIdentity(router.currentRoute.value);
      if (!sameEditScreen(startedOn, now)) return false;
      if (!sameSavedUid(uidCaseInsensitive, now.uid, savedUid)) return false;
      const current = router.currentRoute.value.query as LocationQuery;
      // 現在の query を保ったまま、新規作成の印（new=1）と複製のワンショット印だけを取り除き、
      // uid を保存結果へ揃える。絞り込み（q/bbox/page）はそのまま残る
      const query: LocationQueryRaw = mergeMasterDetailQuery(current, { uid: savedUid, isNew: false });
      if (sameQuery(current, query)) return false;
      await router.replace({ query });
      return true;
    });

  return {
    fixUrl,
    async fixAfterSave(savedUid, startedOn, reload) {
      const fixed = fixUrl(savedUid, startedOn);
      const reloaded = reload();
      const [rewritten] = await Promise.all([fixed, reloaded]);
      return rewritten;
    },
  };
}
