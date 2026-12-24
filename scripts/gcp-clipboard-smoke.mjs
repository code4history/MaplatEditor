// smoke: 対応点の切り取り・コピー・貼り付けの純粋ロジック（src/utils/gcpClipboard.ts・editCommands.ts。Editor#86）。
// 運ぶ中身の作り方・読み戻し・消したあとの対応線の番号詰め・同じ位置に重ねないずらしの決め方・番号の表記を確かめる。
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const util = await import(pathToFileURL(path.join(root, 'src/utils/gcpClipboard.ts')).href);
const { buildGcpPayload, serializeGcpPayload, parseGcpPayload, removeGcpsAt, findPasteStep, formatGcpNumbers, normalizeIndices } = util;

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

// 4. ずらし: 空いていれば 0 段（切り取りのあと）。塞がっていれば右下へ、画像の外に出るなら左上へ
{
  const offsetAt = (p, n) => [p[0] + n * 10, p[1] + n * 10];
  assert.equal(findPasteStep([], [[5, 5]], offsetAt, 0.5), 0);
  assert.equal(findPasteStep([[5, 5]], [[5, 5]], offsetAt, 0.5), 1);
  assert.equal(findPasteStep([[5, 5], [15, 15]], [[5, 5]], offsetAt, 0.5), -1, '右下が塞がっていれば、同じ段の左上');
  assert.equal(findPasteStep([[5, 5], [15, 15], [-5, -5]], [[5, 5]], offsetAt, 0.5), 2, '両方塞がっていれば次の段');
  const inside = (p) => p[0] >= 0 && p[0] <= 20 && p[1] >= 0 && p[1] <= 20;
  assert.equal(findPasteStep([[15, 15]], [[15, 15]], offsetAt, 0.5, inside), -1, '右下が外なら左上');
  assert.equal(findPasteStep([[5, 5]], [[100, 100]], offsetAt, 0.5, () => false), 0, 'どこにも置けなければ元の位置');
}

// 5. 表示用の番号の表記・選択の整え方
{
  assert.equal(formatGcpNumbers([1, 2, 3, 5, 7, 8]), '1–3, 5, 7, 8');
  assert.equal(formatGcpNumbers([4]), '4');
  assert.equal(formatGcpNumbers([]), '');
  assert.deepEqual(normalizeIndices([3, 1, 1, -1, 2.5, 9], 5), [1, 3]);
}

console.log('  gcp-clipboard smoke: PASS');
