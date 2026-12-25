// 利用範囲の形の純関数（src/utils/envelopeShape.ts）の smoke。
// 凸・へこみ・交差・一直線・閉じた輪・頂点が少ない／多い・範囲外・矩形かどうか・外接の矩形での切り取りを表で確かめる。
// 既存 smoke と同じ Vite lib build + import の方式。
//
// 使い方: node scripts/envelope-shape-smoke.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { makeSmokeScratch } from "./smoke-scratch.mjs";

const projectRoot = path.resolve(new URL("..", import.meta.url).pathname);
const workDir = await makeSmokeScratch("envelope-shape-");
const outDir = path.join(workDir, "dist");

await build({
  root: projectRoot,
  logLevel: "error",
  configFile: false,
  build: {
    outDir,
    emptyOutDir: true,
    lib: { entry: path.join(projectRoot, "src/utils/envelopeShape.ts"), formats: ["es"], fileName: () => "envelopeShape.mjs" },
    rollupOptions: { external: [] },
  },
});
const m = await import(pathToFileURL(path.join(outDir, "envelopeShape.mjs")).href);
const { normalizeEnvelopeRing, isAxisAlignedRect, ringSelfIntersects, ringArea, pointInRing, meanVertexInside, clipRingToBbox, ringBbox, midpointMercator } = m;

const rect = [[139.1, 35.2], [139.9, 35.2], [139.9, 35.9], [139.1, 35.9]];
const pentagon = [[139.1, 35.2], [139.9, 35.2], [139.9, 35.6], [139.5, 35.9], [139.1, 35.9]];
// コの字（へこみが深く、頂点の平均が外へ出る）
const uShape = [[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30]];
const bowtie = [[0, 0], [10, 10], [10, 0], [0, 10]];
const line = [[0, 0], [1, 1], [2, 2]];
const manyPoints = (n) => Array.from({ length: n }, (_, i) => [Math.cos((2 * Math.PI * i) / n) * 10, Math.sin((2 * Math.PI * i) / n) * 10]);

// ---- normalizeEnvelopeRing ----
const normCases = [
  ["矩形はそのまま", rect, rect],
  ["5 頂点はそのまま", pentagon, pentagon],
  ["閉じた輪は末尾を 1 つ落とす", [...rect, rect[0]], rect],
  ["連続する同じ点は 1 つにする", [rect[0], rect[0], rect[1], rect[2], rect[3]], rect],
  ["6 桁に丸める", [[139.12345678, 35.2], [139.9, 35.2], [139.9, 35.9]], [[139.123457, 35.2], [139.9, 35.2], [139.9, 35.9]]],
  ["頂点 2 つは null", [[0, 0], [1, 1]], null],
  ["頂点 1 つは null", [[0, 0]], null],
  ["空は null", [], null],
  ["閉じた 2 点（3 要素で実は 2 点）は null", [[0, 0], [1, 1], [0, 0]], null],
  ["256 頂点は通る", manyPoints(256), manyPoints(256).map(([a, b]) => [Math.round(a * 1e6) / 1e6, Math.round(b * 1e6) / 1e6])],
  ["257 頂点は null", manyPoints(257), null],
  ["経度が範囲外は null", [[181, 0], [1, 1], [2, 0]], null],
  ["緯度が範囲外は null", [[0, 91], [1, 1], [2, 0]], null],
  ["経度 ±180・緯度 ±90 ちょうどは通る", [[-180, -90], [180, -90], [180, 90]], [[-180, -90], [180, -90], [180, 90]]],
  ["数でない値は null", [[0, "1"], [1, 1], [2, 0]], null],
  ["NaN は null", [[0, NaN], [1, 1], [2, 0]], null],
  ["点の要素数が違うと null", [[0, 0, 5], [1, 1], [2, 0]], null],
  ["配列でない点は null", [[0, 0], "x", [2, 0]], null],
  ["配列でないものは null", "abc", null],
  ["undefined は null", undefined, null],
  ["null は null", null, null],
];
for (const [name, input, expected] of normCases) {
  const input2 = input ? JSON.parse(JSON.stringify(input)) : input;
  assert.deepEqual(normalizeEnvelopeRing(input2), expected, `normalizeEnvelopeRing: ${name}`);
}
// 入力を書き換えない
{
  const src = JSON.parse(JSON.stringify([...rect, rect[0]]));
  const before = JSON.stringify(src);
  normalizeEnvelopeRing(src);
  assert.equal(JSON.stringify(src), before, "normalizeEnvelopeRing は入力を書き換えない");
}

// ---- isAxisAlignedRect ----
const rectCases = [
  ["矩形", rect, true],
  ["並びを入れ替えた矩形", [rect[2], rect[0], rect[3], rect[1]], true],
  ["時計回りの矩形", [rect[3], rect[2], rect[1], rect[0]], true],
  ["5 頂点", pentagon, false],
  ["3 頂点", [[0, 0], [1, 0], [1, 1]], false],
  ["傾いた 4 隅", [[0, 0], [1, 0.1], [1, 1], [0, 1]], false],
  ["幅 0 の 4 点", [[0, 0], [0, 0], [0, 1], [0, 1]], false],
  ["菱形", [[0, 1], [1, 0], [2, 1], [1, 2]], false],
  ["同じ点を含む 4 点", [[0, 0], [1, 0], [1, 1], [1, 1]], false],
];
for (const [name, ring, expected] of rectCases) assert.equal(isAxisAlignedRect(ring), expected, `isAxisAlignedRect: ${name}`);

// ---- ringSelfIntersects ----
const crossCases = [
  ["矩形", rect, false],
  ["凸の 5 頂点", pentagon, false],
  ["へこんだコの字", uShape, false],
  ["蝶ネクタイ", bowtie, true],
  ["頂点が別の辺に触れる", [[0, 0], [10, 0], [10, 10], [5, 0], [0, 10]], true],
  ["隣の辺が折り返して重なる", [[0, 0], [10, 0], [5, 0], [5, 10]], true],
  ["頂点 2 つは交わりなし（形でない）", [[0, 0], [1, 1]], false],
];
for (const [name, ring, expected] of crossCases) assert.equal(ringSelfIntersects(ring), expected, `ringSelfIntersects: ${name}`);

// ---- ringArea ----
assert.ok(Math.abs(ringArea(rect) - 0.8 * 0.7) < 1e-9, "ringArea: 矩形");
assert.ok(ringArea(rect) > 0, "ringArea: 反時計回りは正");
assert.ok(ringArea([...rect].reverse()) < 0, "ringArea: 時計回りは負");
assert.equal(ringArea(line), 0, "ringArea: 一直線は 0");
assert.equal(ringArea([[0, 0], [1, 1]]), 0, "ringArea: 頂点 2 つは 0");
assert.ok(Math.abs(Math.abs(ringArea(uShape)) - (30 * 30 - 10 * 20)) < 1e-9, "ringArea: コの字");

// ---- pointInRing ----
const inCases = [
  ["矩形の中", [139.5, 35.5], rect, true],
  ["矩形の外", [140, 35.5], rect, false],
  ["辺の上は中", [139.5, 35.2], rect, true],
  ["頂点の上は中", [139.1, 35.2], rect, true],
  ["5 頂点の切り落とした隅の外", [139.85, 35.85], pentagon, false],
  ["5 頂点の中", [139.5, 35.5], pentagon, true],
  ["コの字のへこみの中（外）", [15, 20], uShape, false],
  ["コの字の腕の中", [5, 20], uShape, true],
];
for (const [name, p, ring, expected] of inCases) assert.equal(pointInRing(p, ring), expected, `pointInRing: ${name}`);

// ---- meanVertexInside ----
assert.equal(meanVertexInside(rect), true, "meanVertexInside: 矩形");
assert.equal(meanVertexInside(pentagon), true, "meanVertexInside: 凸の 5 頂点");
assert.equal(meanVertexInside(uShape), false, "meanVertexInside: 深いコの字は平均の点が外");
assert.equal(meanVertexInside([[0, 0], [1, 1]]), false, "meanVertexInside: 頂点 2 つ");
// へこみが浅いコの字は中
assert.equal(meanVertexInside([[0, 0], [30, 0], [30, 30], [20, 30], [20, 25], [10, 25], [10, 30], [0, 30]]), true, "meanVertexInside: 浅いへこみ");

// ---- clipRingToBbox ----
{
  const bbox = [139.3, 35.0, 139.7, 36.0];
  const clipped = clipRingToBbox(rect, bbox);
  assert.deepEqual(ringBbox(clipped), bbox.map((v, i) => [139.3, 35.2, 139.7, 35.9][i]), "clip: 矩形を切ると外接の矩形が重なり部分");
  assert.equal(isAxisAlignedRect(clipped), true, "clip: 切った矩形は矩形");
  // 5 頂点の切り落とした隅を切り取る
  const c2 = clipRingToBbox(pentagon, [139.0, 35.0, 140.0, 35.7]);
  assert.ok(c2 && c2.length >= 5, "clip: 切り口で頂点が増える");
  assert.ok(c2.every(([x, y]) => y <= 35.7 + 1e-9 && x >= 139.0), "clip: すべて枠の内側");
  assert.equal(ringSelfIntersects(c2), false, "clip: 凸の形を切っても交わらない");
  // 全部内側ならそのまま
  assert.deepEqual(clipRingToBbox(pentagon, [100, 0, 200, 80]), pentagon, "clip: 全部内側ならそのまま");
  // 重ならない
  assert.equal(clipRingToBbox(rect, [10, 10, 20, 20]), null, "clip: 重ならなければ null");
  // 辺で接するだけ（面積 0）
  assert.equal(clipRingToBbox(rect, [139.9, 35.2, 140.5, 35.9]), null, "clip: 接するだけは null");
}

// ---- EPSG:3857 での中点・切り口（MaplatCore は辺を EPSG:3857 で直線として扱う） ----
{
  const my = (lat) => Math.log(Math.tan(((90 + lat) * Math.PI) / 360));
  // 南北 60° の辺の中点は、緯度の平均（30°）ではなく EPSG:3857 の中点（約 35.5°）
  const mid = midpointMercator([0, 0], [0, 60]);
  assert.equal(mid[0], 0, "midpoint: 経度");
  assert.ok(Math.abs(mid[1] - 35.4) < 0.3, `midpoint: 緯度 ${mid[1]}`);
  // 斜めの辺を緯度 30° の線で切った切り口は、EPSG:3857 の直線の上にある
  const tri = [[0, 0], [10, 60], [0, 60]];
  const cut = clipRingToBbox(tri, [-1, -1, 11, 30]);
  assert.ok(cut, "clip: 三角形を切る");
  const expectedX = (10 * my(30)) / my(60);
  const onEdge = cut.find(([x, y]) => Math.abs(y - 30) < 1e-6 && x > 0.5);
  assert.ok(onEdge, "clip: 緯度 30° の切り口がある");
  assert.ok(Math.abs(onEdge[0] - expectedX) < 1e-5, `clip: 切り口の経度 ${onEdge[0]} ≒ ${expectedX}`);
}
// ---- 一直線の形: 面積は 0 で、辺は重なる（検査の順は呼び出し側で面積が先） ----
assert.equal(ringArea([[0, 0], [1, 1], [2, 2]]), 0, "一直線は面積 0");
assert.equal(ringSelfIntersects([[0, 0], [1, 1], [2, 2]]), true, "一直線の 3 点は辺が重なる（画面は面積の検査を先にして、広さが無いことを伝える）");
assert.equal(ringArea([[130, 33], [131, 33], [132, 33]]), 0, "緯度が同じ 3 点は面積 0");
// 257 頂点は使えない（切り取り後の上限の検査に使う）
assert.equal(normalizeEnvelopeRing(manyPoints(257)), null, "257 頂点");

console.log("envelope-shape-smoke: ok");
