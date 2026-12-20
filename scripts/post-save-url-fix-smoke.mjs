// 保存後の URL 直し（保存結果の uid に揃え new の印を外す）が、利用者の移動と競合して
// 一覧へ戻る移動を消さない・絞り込みの検索語を消さない・new の印を戻さないことを、
// Promise を制御して順序を固定し確かめる（固定の待ち時間に頼らない）。
//
// 固定すること:
//   case 1 保存応答 → 一覧への移動: URL は保存結果に揃い new は外れ、そのあと一覧へ戻る
//          移動は生き残る（URL 直しが戻る移動を止めない）
//   case 2 一覧への push が確定前のまま保存応答: push が beforeEach の途中でも URL を
//          書き換えない。解放後の一覧への移動は取り消されない（router.push の in-flight を
//          見る。push を呼んでからガードに届くまでのすきも同じ）
//   case 3 一覧へ戻る確定済み → 保存応答: route が一覧なので URL を書き換えず、uid も
//          戻さない（編集画面が開き直さない）
//   case 4 履歴の戻るが確定前のまま保存応答: history が先行した移動中は書き換えない
//          （戻るの行き先は履歴起点で push の in-flight に出ない）。戻るは生き残る
//   case 5 絞り込みの replace と重なる（両順序）: 最終 query は検索語が残り new は外れたまま
//   case 6 uid の大小: 画像アセットは保存時に小文字へ揃うので照合も揃う。背景地図は完全一致
//   case 7 読み直しの完了を待たない: reload が未解決のままでも URL の書き換えは完了する
//
// 実行方法: node --experimental-strip-types scripts/post-save-url-fix-smoke.mjs
import assert from "node:assert/strict";
import { createMemoryHistory, createRouter, isNavigationFailure, NavigationFailureType } from "vue-router";
import {
  createPostSaveUrlFix,
} from "../src/utils/postSaveUrlFix.ts";
import {
  editScreenIdentity,
  enqueueRouteWrite,
  mergeMasterDetailFilters,
  mergeMasterDetailQuery,
} from "../src/utils/masterDetailRouteState.ts";

const ROUTES = [
  { path: "/", redirect: "/basemaps" },
  { path: "/basemaps", name: "BaseMapList", component: { render: () => null } },
  { path: "/assets", name: "AssetList", component: { render: () => null } },
  { path: "/maplist", name: "MapList", component: { render: () => null } },
];

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

// 握る移動は 1 回だけ（対象の移動を「開始したまま確定しない」状態にする。後の移動は通す）
function oneShotGate() {
  const gate = deferred();
  let armed = true;
  const remove = (router) => router.beforeEach(async () => {
    if (!armed) return;
    armed = false;
    // gate.resolve(false) で移動を取り消す（ガードの戻り値 false は移動の中止）
    return await gate.promise;
  });
  return { gate, remove };
}

async function makeRouter(initialFullPath) {
  const router = createRouter({ history: createMemoryHistory(), routes: ROUTES });
  await router.push(initialFullPath);
  return router;
}

const queryOf = (router) => router.currentRoute.value.query;
const pathAfterQuestion = (fullPath) => fullPath.includes("?") ? fullPath.slice(fullPath.indexOf("?") + 1) : "";

function clearQuery(router) {
  return mergeMasterDetailQuery(queryOf(router), { uid: null });
}

// --- case 1: 保存応答 → 一覧への移動（URL 直しが先、戻る移動は生き残る） ---
{
  const router = await makeRouter("/basemaps?uid=uid-1&new=1");
  const startedOn = editScreenIdentity(router.currentRoute.value);
  const fix = createPostSaveUrlFix(router);
  const rewritten = await fix.fixUrl("uid-1", startedOn);
  assert.equal(rewritten, true, "case 1: 保存後の URL 直しが走る");
  assert.equal(queryOf(router).uid, "uid-1", "case 1: uid は保存結果のまま");
  assert.equal(queryOf(router).new, undefined, "case 1: new の印が外れる");
  const leave = router.push({ query: clearQuery(router) });
  const leaveResult = await leave;
  assert.equal(isNavigationFailure(leaveResult), false,
    "case 1: 保存後に始めた一覧への移動は取り消されない");
  assert.equal(router.currentRoute.value.fullPath, "/basemaps",
    "case 1: 一覧へ戻ったまま（編集画面へ引き戻されない）");
  assert.equal(queryOf(router).uid, undefined, "case 1: 一覧で uid は無い");
}

// --- case 2: 一覧への push が確定前のまま保存応答（in-flight を見て書き換えない） ---
{
  const router = await makeRouter("/basemaps?uid=uid-1&new=1");
  const startedOn = editScreenIdentity(router.currentRoute.value);
  const fix = createPostSaveUrlFix(router);
  const { gate, remove } = oneShotGate();
  const removeGuard = remove(router);
  // 一覧への移動を「開始したまま確定しない」状態で止める（ガードを Promise で握る）
  const leave = router.push({ query: mergeMasterDetailQuery(queryOf(router), { uid: null }) });
  const fixing = fix.fixUrl("uid-1", startedOn);
  await new Promise((resolve) => globalThis.setImmediate(resolve));
  assert.equal(queryOf(router).new, "1",
    "case 2: push が確定前のうちは URL を書き換えない（push を呼んでからガードに届くまでのすきも同じ）");
  gate.resolve();
  const [leaveResult, rewritten] = await Promise.all([leave, fixing]);
  removeGuard();
  assert.equal(rewritten, false, "case 2: 移動の確定後は一覧なので書き換えない");
  assert.equal(isNavigationFailure(leaveResult), false,
    "case 2: 確定前の一覧への移動は URL 直しに取り消されない");
  assert.equal(router.currentRoute.value.fullPath, "/basemaps",
    "case 2: 一覧へ戻ったまま");
}

// --- case 2b: 確定前の移動が取り消されて同じ編集画面に留まる → その後で URL を直す ---
{
  const router = await makeRouter("/basemaps?uid=uid-1&new=1");
  const startedOn = editScreenIdentity(router.currentRoute.value);
  const fix = createPostSaveUrlFix(router);
  const { gate, remove } = oneShotGate();
  const removeGuard = remove(router);
  const leave = router.push({ query: mergeMasterDetailQuery(queryOf(router), { uid: null }) });
  const fixing = fix.fixUrl("uid-1", startedOn);
  await new Promise((resolve) => globalThis.setImmediate(resolve));
  assert.equal(queryOf(router).new, "1", "case 2b: 取り消しの前は書き換えない");
  gate.resolve(false);
  const [leaveResult, rewritten] = await Promise.all([leave, fixing]);
  removeGuard();
  assert.equal(isNavigationFailure(leaveResult), true, "case 2b: 一覧への移動は取り消された");
  assert.equal(rewritten, true, "case 2b: 取り消し後、同じ編集画面なので URL を直す");
  assert.equal(queryOf(router).new, undefined, "case 2b: new=1 が残らない");
  assert.equal(queryOf(router).uid, "uid-1", "case 2b: uid は保存結果のまま");
}

// --- case 3: 一覧へ戻る確定済み → 保存応答（route が違うので書き換えない） ---
{
  const router = await makeRouter("/basemaps?uid=uid-1&new=1");
  const startedOn = editScreenIdentity(router.currentRoute.value);
  await router.push({ query: mergeMasterDetailQuery(queryOf(router), { uid: null }) });
  const fix = createPostSaveUrlFix(router);
  const rewritten = await fix.fixUrl("uid-1", startedOn);
  assert.equal(rewritten, false, "case 3: 保存を始めた編集画面と違うので書き換えない");
  assert.equal(router.currentRoute.value.fullPath, "/basemaps",
    "case 3: 一覧へ戻ったまま（uid が戻って編集画面が開き直さない）");
  assert.equal(queryOf(router).uid, undefined, "case 3: uid は戻さない");
}

// --- case 4: 履歴の戻るが確定前のまま保存応答（履歴起点の移動を URL の食い違いで見る） ---
{
  const router = await makeRouter("/basemaps?uid=uid-1&new=1");
  await router.push("/basemaps?uid=uid-1&new=1&page=2");
  const startedOn = editScreenIdentity(router.currentRoute.value);
  const fix = createPostSaveUrlFix(router);
  const { gate, remove } = oneShotGate();
  const removeGuard = remove(router);
  const settled = new Promise((resolve) => {
    const off = router.afterEach(() => { off(); resolve(); });
  });
  // 履歴の戻る（push ではないので in-flight には出ない）。history だけが先行する
  router.go(-1);
  const rewritten = await fix.fixUrl("uid-1", startedOn);
  assert.equal(rewritten, false,
    "case 4: 履歴起点の移動が確定前のうちは URL を書き換えない");
  assert.equal(queryOf(router).new, "1", "case 4: new の印は動かさない");
  gate.resolve();
  await settled;
  removeGuard();
  assert.equal(router.currentRoute.value.fullPath, "/basemaps?uid=uid-1&new=1",
    "case 4: 戻った行き先が生き残る（URL 直しが取り消さない）");
}

// --- case 5: 絞り込みの replace と重なる（前後どちらでも検索語が残り new は外れる） ---
{
  // 順序 A: 絞り込み → 保存後の URL 直し
  {
    const router = await makeRouter("/basemaps?uid=uid-1&new=1");
    const startedOn = editScreenIdentity(router.currentRoute.value);
    const fix = createPostSaveUrlFix(router);
    const filterWrite = enqueueRouteWrite(router, () =>
      router.replace({ query: mergeMasterDetailFilters(router.currentRoute.value.query, { q: "検索語" }) }));
    const fixed = fix.fixUrl("uid-1", startedOn);
    await Promise.all([filterWrite, fixed]);
    assert.equal(queryOf(router).q, "検索語", "case 5-A: 検索語が残る");
    assert.equal(queryOf(router).new, undefined, "case 5-A: new の印が外れたまま");
    assert.equal(queryOf(router).uid, "uid-1", "case 5-A: uid は保存結果");
  }
  // 順序 B: 保存後の URL 直し → 絞り込み（古い写しで new が戻らない）
  {
    const router = await makeRouter("/basemaps?uid=uid-1&new=1");
    const startedOn = editScreenIdentity(router.currentRoute.value);
    const fix = createPostSaveUrlFix(router);
    const fixed = fix.fixUrl("uid-1", startedOn);
    const filterWrite = enqueueRouteWrite(router, () =>
      router.replace({ query: mergeMasterDetailFilters(router.currentRoute.value.query, { q: "検索語" }) }));
    await Promise.all([filterWrite, fixed]);
    assert.equal(queryOf(router).q, "検索語", "case 5-B: 検索語が残る");
    assert.equal(queryOf(router).new, undefined, "case 5-B: 絞り込みが new の印を戻さない");
    assert.equal(queryOf(router).uid, "uid-1", "case 5-B: uid は保存結果");
  }
}

// --- case 6: uid の大小は資産の種類に従う ---
{
  // 画像アセット: 保存結果は小文字へ揃う。照合も書き換えも大小を区別しない
  const router = await makeRouter("/assets?uid=AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE&new=1");
  const startedOn = editScreenIdentity(router.currentRoute.value);
  const fix = createPostSaveUrlFix(router, { uidCaseInsensitive: true });
  const rewritten = await fix.fixUrl("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", startedOn);
  assert.equal(rewritten, true, "case 6-asset: 大小だけが違っても同じ行として書き換える");
  assert.equal(queryOf(router).uid, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    "case 6-asset: URL の uid は保存結果（小文字）に揃う");
  assert.equal(queryOf(router).new, undefined, "case 6-asset: new の印が外れる");
}
{
  // 背景地図: 大小だけが違う uid は別の行。書き換えない
  const router = await makeRouter("/basemaps?uid=AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE&new=1");
  const startedOn = editScreenIdentity(router.currentRoute.value);
  const fix = createPostSaveUrlFix(router);
  const rewritten = await fix.fixUrl("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", startedOn);
  assert.equal(rewritten, false, "case 6-basemap: 大小だけが違う uid は別行なので書き換えない");
  assert.equal(queryOf(router).new, "1", "case 6-basemap: new の印は動かさない");
  assert.equal(queryOf(router).uid, "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE",
    "case 6-basemap: URL の uid はそのまま");
}

// --- case 7: 読み直しの完了を待たない（reload 未解決のまま URL の書き換えが入る） ---
{
  const router = await makeRouter("/basemaps?uid=uid-1&new=1");
  const startedOn = editScreenIdentity(router.currentRoute.value);
  const fix = createPostSaveUrlFix(router);
  // URL 直しの router.replace を観測する（fixer の wrap の外から差し替える）
  const events = [];
  const originalReplace = router.replace.bind(router);
  router.replace = (to) => {
    events.push("replace");
    return originalReplace(to);
  };
  const reloadGate = deferred();
  let reloadResolved = false;
  const done = fix.fixAfterSave("uid-1", startedOn, () => {
    events.push("reload-called");
    return reloadGate.promise.then(() => { reloadResolved = true; });
  });
  // reload は解決を握ったまま、URL 直しの完了をマイクロタスクの送出だけで待つ
  // （固定時間の待ちに頼らない。書き換えが入らないときはここで見送り、下の assert が落ちる）
  for (let i = 0; i < 200 && !events.includes("replace"); i += 1) await Promise.resolve();
  assert.equal(events.includes("replace"), true,
    "case 7: reload が未解決のままでも URL 直しの書き換えが入る");
  assert.equal(reloadResolved, false, "case 7: 読み直しはまだ未解決");
  assert.equal(queryOf(router).uid, "uid-1", "case 7: uid は保存結果");
  reloadGate.resolve();
  await done;
}

// --- 補助: 同一性の照合は route の name/params と選択（uid/new/duplicateFrom）で見る ---
{
  const base = editScreenIdentity({ name: "BaseMapList", params: {}, query: { uid: "u", new: "1" } });
  assert.deepEqual(base, {
    name: "BaseMapList",
    params: {},
    uid: "u",
    isNew: true,
    duplicateFrom: null,
  });
  const router = await makeRouter("/basemaps?uid=uid-1&new=1");
  const onList = { name: "BaseMapList", params: {}, query: {} };
  assert.equal(pathAfterQuestion(router.currentRoute.value.fullPath), "uid=uid-1&new=1");
  assert.deepEqual(editScreenIdentity(onList), {
    name: "BaseMapList",
    params: {},
    uid: null,
    isNew: false,
    duplicateFrom: null,
  });
}

console.log("smoke post-save-url-fix: OK");
