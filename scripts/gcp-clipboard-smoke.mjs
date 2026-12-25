// smoke: 対応点の切り取り・コピー・貼り付けの純粋ロジック（src/utils/gcpClipboard.ts・editCommands.ts。Editor#86）。
// 運ぶ中身の作り方・読み戻し・消したあとの対応線の番号詰め・同じ位置に重ねないずらしの決め方・番号の表記を確かめる。
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const util = await import(pathToFileURL(path.join(root, 'src/utils/gcpClipboard.ts')).href);
const { buildGcpPayload, serializeGcpPayload, parseGcpPayload, removeGcpsAt, findPasteStep, formatGcpNumbers, normalizeIndices, isUsableLonLat, similarityDelta, localDelta, spotsOverlap, GCP_PASTE_MAX_POINTS } = util;
const cmd = await import(pathToFileURL(path.join(root, 'src/utils/editCommands.ts')).href);
const { editCommandOfKey, editCommandOfNativeEvent, hasSelectedText, leavesToNative } = cmd;

const toLonLat = (native) => [native[0] / 1000, native[1] / 1000];
const gcps = () => [
  [[10, 10], [1000, 2000], 0],
  [[20, 20], [3000, 4000], 0],
  [[30, 30], [5000, 6000], 0],
  [[40, 40], [7000, 8000], 0],
];
// 0-1（折れ点つき）・1-2・2-3 の対応線
const edges = () => [
  [[[15, 12]], [[2000, 3000]], [0, 1]],
  [[], [], [1, 2]],
  [[], [], [2, 3]],
];

// 1. 選んだ点どうしを結ぶ対応線だけが運ばれ、番号は選んだ順の 0 起点に付け替わる（片端だけの線は運ばない）
{
  const payload = buildGcpPayload(gcps(), edges(), [2, 1, 0, 1, 9, -1], undefined, toLonLat);
  assert.equal(payload.gcps.length, 3);
  assert.deepEqual(payload.gcps.map((g) => g.pixel), [[10, 10], [20, 20], [30, 30]]);
  assert.deepEqual(payload.edges.map((e) => [e.from, e.to]), [[0, 1], [1, 2]]);
  assert.deepEqual(payload.edges[0].pixelBends, [[15, 12]]);
  assert.deepEqual(payload.edges[0].nativeBends, [{ native: [2000, 3000], lonLat: [2, 3] }]);
  const only = buildGcpPayload(gcps(), edges(), [0, 3], undefined, toLonLat);
  assert.equal(only.edges.length, 0, '離れた 2 点は対応線を運ばない');
}

// 2. 文字列に直して読み戻せる。対応点ではない文字列・壊れた中身は null
{
  const payload = buildGcpPayload(gcps(), edges(), [0, 1], { id: 'EPSG:3857' }, toLonLat);
  const back = parseGcpPayload(serializeGcpPayload(payload));
  assert.deepEqual(back, JSON.parse(JSON.stringify(payload)));
  assert.equal(parseGcpPayload('ただの文字列'), null);
  assert.equal(parseGcpPayload('{"type":"other"}'), null);
  assert.equal(parseGcpPayload('{"type":"maplat-editor/gcps","version":1,"gcps":[]}'), null);
  assert.equal(parseGcpPayload('{"type":"maplat-editor/gcps","version":1,"gcps":[{"pixel":["a",1],"native":[1,2]}]}'), null);
  assert.equal(parseGcpPayload(undefined), null);
  // 範囲外・自己ループの対応線は読み捨てる
  const dirty = JSON.parse(serializeGcpPayload(payload));
  dirty.edges.push({ from: 0, to: 0 }, { from: 0, to: 7 });
  assert.equal(parseGcpPayload(JSON.stringify(dirty)).edges.length, 1);
}

// 3. 消す: つながる対応線も消え、残る対応線の番号が詰まる。1 回の呼び出しで複数の点を消せる
{
  const g = gcps();
  const e = edges();
  assert.equal(removeGcpsAt(g, e, [1, 99]), 1);
  assert.deepEqual(g.map((x) => x[0]), [[10, 10], [30, 30], [40, 40]]);
  assert.deepEqual(e.map((x) => x[2]), [[1, 2]], '1 に触れる 0-1・1-2 が消え、2-3 が 1-2 になる');
  const g2 = gcps();
  const e2 = edges();
  assert.equal(removeGcpsAt(g2, e2, [0, 1, 2, 3]), 4);
  assert.deepEqual([g2.length, e2.length], [0, 0]);
  assert.equal(removeGcpsAt(gcps(), edges(), []), 0);
}

// 4. ずらし: 空いていれば 0 段（切り取りのあと）。塞がっていれば右下へ、画像の外に出るなら左上へ。紙と地理のどちらが重なっても塞がり
{
  const tol = { pixel: 0.5, geo: 0.5 };
  // 紙の 1 段 = 10、地理の 1 段 = 100（地理は紙と違う縮尺で動く）
  const at = (spots) => (n) => spots.map((s) => ({ pixel: [s.pixel[0] + n * 10, s.pixel[1] + n * 10], geo: s.geo && [s.geo[0] + n * 100, s.geo[1] - n * 100] }));
  const spot = (x, y, gx, gy) => ({ pixel: [x, y], geo: gx === undefined ? null : [gx, gy] });
  assert.equal(findPasteStep([], at([spot(5, 5, 500, 500)]), tol), 0);
  assert.equal(findPasteStep([spot(5, 5, 500, 500)], at([spot(5, 5, 500, 500)]), tol), 1);
  assert.equal(findPasteStep([spot(5, 5), spot(15, 15)], at([spot(5, 5)]), tol), -1, '右下が塞がっていれば、同じ段の左上');
  assert.equal(findPasteStep([spot(5, 5), spot(15, 15), spot(-5, -5)], at([spot(5, 5)]), tol), 2, '両方塞がっていれば次の段');
  const inside = (p) => p[0] >= 0 && p[0] <= 20 && p[1] >= 0 && p[1] <= 20;
  assert.equal(findPasteStep([spot(15, 15)], at([spot(15, 15)]), tol, inside), -1, '右下が外なら左上');
  assert.equal(findPasteStep([spot(5, 5)], at([spot(100, 100)]), tol, () => false), 0, 'どこにも置けなければ元の位置');
  // 紙では離れていても、地理が重なれば塞がり（別の画像から貼った点が、同じ地点に重なる場合）
  assert.equal(findPasteStep([spot(500, 500, 500, 500)], at([spot(5, 5, 500, 500)]), tol), 1, '地理だけ重なる');
  assert.equal(spotsOverlap(spot(1, 1, 5, 5), spot(900, 900, 5.2, 5.2), tol), true);
  assert.equal(spotsOverlap(spot(1, 1), spot(900, 900), tol), false, '地理が分からない点は紙だけで比べる');
  // 求められない段（null）は使わない
  assert.equal(findPasteStep([spot(5, 5)], (n) => (n === 1 ? null : at([spot(5, 5)])(n)), tol), -1);
}

// 4b. 紙のずれ → 地理のずれの相似（回転・拡縮・紙の y 下向き）
{
  // 紙 (0,0)→(100,0) が地理 (1000,2000)→(1200,2000)（2 倍・東向き）。紙の下（+y）は地理の南（-y）
  const f = similarityDelta([0, 0], [100, 0], [1000, 2000], [1200, 2000]);
  assert.deepEqual(f([10, 0]), [20, 0]);
  assert.deepEqual(f([0, 10]).map((v) => Math.round(v)), [0, -20]);
  // 90° 回転（紙の右が地理の北）
  const g = similarityDelta([0, 0], [100, 0], [0, 0], [0, 100]);
  assert.deepEqual(g([10, 0]).map((v) => Math.round(v)), [0, 10]);
  assert.equal(similarityDelta([5, 5], [5, 5], [0, 0], [1, 1]), null);
}

// 4b2. 局所の写し: 近い 3 点から 1 次の写像（拡縮・回転・せん断・紙の上下の向き）。2 点だけなら相似、1 点なら null
{
  // 紙 (x,y) → 地理 (1000+2x, 2000-3y)（東西 2 倍・南北 3 倍・紙の下が南）。離れた別の場所は別の縮尺（遠い点は使われない）
  const refs = [[0, 0], [100, 0], [0, 100], [5000, 5000]].map(([x, y], k) => ({ pixel: [x, y], geo: k === 3 ? [9e9, 9e9] : [1000 + 2 * x, 2000 - 3 * y] }));
  const f = localDelta(refs, [10, 10]);
  assert.deepEqual(f([10, 10]), [20, -30]);
  const noThird = localDelta(refs.slice(0, 2), [10, 10]); // 2 点だけ（一直線）→ 相似
  assert.ok(noThird);
  assert.equal(localDelta(refs.slice(0, 1), [0, 0]), null);
  assert.equal(localDelta([], [0, 0]), null);
  // 3 点が一直線なら、離れた 4 点目を探す。見つからなければ相似
  const line = [[0, 0], [10, 0], [20, 0]].map(([x, y]) => ({ pixel: [x, y], geo: [x * 5, y] }));
  assert.deepEqual(localDelta(line, [0, 0])([2, 0]), [10, 0]);
}

// 4c. 値の範囲: 経緯度として桁違いの値・NaN は貼らない。点数の上限が決まっている
{
  assert.equal(isUsableLonLat([139.7, 35.6]), true);
  assert.equal(isUsableLonLat([181, 0]), false);
  assert.equal(isUsableLonLat([0, 86]), false);
  assert.equal(isUsableLonLat([1e300, -1e300]), false);
  assert.equal(isUsableLonLat([Number.NaN, 0]), false);
  assert.equal(isUsableLonLat(false), false);
  assert.equal(GCP_PASTE_MAX_POINTS, 500);
  // 読み戻しは構造だけを見る（値の範囲は貼り先の層ごとに確かめる）。1e300 は数として読めても、貼り付け側で落とされる
  const big = parseGcpPayload('{"type":"maplat-editor/gcps","version":1,"gcps":[{"pixel":[1,1],"native":[1e300,-1e300]}]}');
  assert.deepEqual(big.gcps[0].native, [1e300, -1e300]);
}

// 4d. キーと文字の選択: 画面の文字が選ばれているあいだの copy・cut はネイティブへ回す
{
  assert.equal(editCommandOfKey('C'), 'copy');
  assert.equal(editCommandOfKey('x'), 'cut');
  assert.equal(editCommandOfKey('v'), 'paste');
  assert.equal(editCommandOfKey('a'), 'selectAll');
  assert.equal(editCommandOfKey('z'), undefined);
  const selected = { isCollapsed: false, toString: () => 'ラベル' };
  const caret = { isCollapsed: true, toString: () => '' };
  const emptyRange = { isCollapsed: false, toString: () => '' };
  assert.equal(hasSelectedText(selected), true);
  assert.equal(hasSelectedText(caret), false);
  assert.equal(hasSelectedText(emptyRange), false);
  assert.equal(hasSelectedText(null), false);
  assert.equal(leavesToNative('copy', selected), true);
  assert.equal(leavesToNative('cut', selected), true);
  assert.equal(leavesToNative('copy', caret), false);
  assert.equal(leavesToNative('paste', selected), false, '貼り付けは文字が選ばれていても対応点の操作');
  assert.equal(leavesToNative('selectAll', selected), false);
  assert.equal(leavesToNative('copy', null), false);
}

// 5. 表示用の番号の表記・選択の整え方
{
  assert.equal(formatGcpNumbers([1, 2, 3, 5, 7, 8]), '1–3, 5, 7, 8');
  assert.equal(formatGcpNumbers([4]), '4');
  assert.equal(formatGcpNumbers([]), '');
  assert.deepEqual(normalizeIndices([3, 1, 1, -1, 2.5, 9], 5), [1, 3]);
}

// 編集メニューの項目を押したときに届くイベントから、命令を取り出す（マウスで文字を選び始めたときは「すべて選択」にしない）
{
  const doc = { targetIsDocument: true, pointerDown: false };
  for (const type of ['cut', 'copy', 'paste']) assert.equal(editCommandOfNativeEvent(type, { targetIsDocument: false, pointerDown: false }), type);
  assert.equal(editCommandOfNativeEvent('selectstart', doc), 'selectAll');
  assert.equal(editCommandOfNativeEvent('selectstart', { ...doc, pointerDown: true }), undefined);
  assert.equal(editCommandOfNativeEvent('selectstart', { ...doc, targetIsDocument: false }), undefined);
  assert.equal(editCommandOfNativeEvent('keydown', doc), undefined);
}

console.log('  gcp-clipboard smoke: PASS');
