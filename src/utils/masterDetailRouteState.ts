import type { LocationQueryRaw, Router } from "vue-router";

// 保存を始めた編集画面の同一性。保存の応答で URL を書き換える直前に、いまの route が
// まだこの画面かを照合するための控え（BaseMap/Asset の master-detail 共通）。
// uid/new/duplicateFrom は query に載る選択の識別で、name と params だけでは
// 同じ画面内の行替え・一覧へ戻るを区別できない（router/index.ts の master-detail query 契約）。
export interface EditScreenIdentity {
  name: string | symbol | null | undefined;
  params: Record<string, unknown>;
  uid: string | null;
  isNew: boolean;
  duplicateFrom: string | null;
}

export function editScreenIdentity(route: {
  name?: string | symbol | null;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
}): EditScreenIdentity {
  const query = route.query ?? {};
  return {
    name: route.name ?? null,
    params: { ...(route.params ?? {}) },
    uid: typeof query.uid === "string" ? query.uid : null,
    isNew: query.new === "1",
    duplicateFrom: typeof query.duplicateFrom === "string" ? query.duplicateFrom : null,
  };
}

export function sameEditScreen(a: EditScreenIdentity, b: EditScreenIdentity): boolean {
  if (a.name !== b.name || a.uid !== b.uid || a.isNew !== b.isNew || a.duplicateFrom !== b.duplicateFrom) return false;
  const keys = new Set([...Object.keys(a.params), ...Object.keys(b.params)]);
  for (const key of keys) {
    if (String(a.params[key] ?? "") !== String(b.params[key] ?? "")) return false;
  }
  return true;
}

const routeWriteTails = new WeakMap<Router, Promise<unknown>>();

// master-detail の route 書き換え（絞り込みの replace・保存後の URL 直し）を 1 本の列で
// 直列化する。両者が重なると、古い query の写しで互いが上書きし、検索語が消えたり
// new の印が戻ったりする。compute は直前の書き換えの確定後に現在の query を受け取る。
// 列の外の移動（行選択・一覧へ戻る・ヘッダーの画面移動）は対象外で、そちらは push/replace
// の in-flight と URL の食い違いで避ける（postSaveUrlFix.ts）。
export function enqueueRouteWrite<T>(router: Router, work: () => T | Promise<T>): Promise<T> {
  const tail = routeWriteTails.get(router) ?? Promise.resolve();
  const run = tail.then(work);
  routeWriteTails.set(router, run.then(() => undefined, () => undefined));
  return run;
}

export function mergeMasterDetailQuery(
  current: LocationQueryRaw,
  selection: { uid: string | null; isNew?: boolean; duplicate?: { sourceUid: string; slug: string } },
): LocationQueryRaw {
  const query: LocationQueryRaw = { ...current };
  // duplicateFrom/slug は複製オープン専用のワンショットパラメータ。
  // 選択遷移(新規追加・行選択・保存後・クローズ)で温存すると、以後の「新規追加」が
  // 複製として開き続ける(人間検証R2指摘)ため、duplicate 選択以外では必ず剥がす。
  delete query.duplicateFrom;
  delete query.slug;
  if (!selection.uid) {
    delete query.uid;
    delete query.new;
    return query;
  }
  query.uid = selection.uid;
  if (selection.isNew) query.new = "1";
  else delete query.new;
  if (selection.duplicate) {
    query.duplicateFrom = selection.duplicate.sourceUid;
    query.slug = selection.duplicate.slug;
  }
  return query;
}

export function mergeMasterDetailFilters(
  current: LocationQueryRaw,
  filters: { q?: string | null; bbox?: string | null },
): LocationQueryRaw {
  const query: LocationQueryRaw = { ...current };
  if (filters.q === null || filters.q === "") delete query.q;
  else if (filters.q !== undefined) query.q = filters.q;
  if (filters.bbox === null || filters.bbox === "") delete query.bbox;
  else if (filters.bbox !== undefined) query.bbox = filters.bbox;
  return query;
}

export function clampScrollTop(
  requested: number,
  clientHeight: number,
  scrollHeight: number,
): number {
  return Math.max(0, Math.min(requested, Math.max(0, scrollHeight - clientHeight)));
}
