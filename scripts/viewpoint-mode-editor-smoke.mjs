// 視点の変換モード（MaplatEditor#335）: 推奨の計算、採用の上書き（推奨のまま採用・この変換の形を採用・
// B→C の降格・Undo 1 回）、画面の配線（選択欄・採用の差し込み）を確かめる。Electron は起こさない。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { buildEditorLayerTin } from '../src/services/editorComputeBackend.ts';
import { updateTin } from '../src/workers/tinComputeWorker.ts';
import { useLayerTransformState } from '../src/composables/useLayerTransformState.ts';
import { useHistorySuppression } from '../src/composables/useHistorySuppression.ts';
import { UndoStack } from '../src/services/editorUndoStack.ts';
import { prepareCrsAdoption } from '../src/utils/crsAdoption.ts';
import { adoptRecommendedPlan, manualSelection } from '../src/utils/crsEstimationPanel.ts';
import { transformLayerFromDocument } from '../src/utils/layerTransformIntent.ts';
import { crsToMercator } from '../src/utils/crsProjection.ts';
import { effectiveViewpointMode, isViewpointMode } from '../src/utils/viewpointMode.ts';
import { recommendedViewpointModeFor, viewpointLayerSurface } from '../src/utils/viewpointTransform.ts';

const source = (file) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
const planeVi = {
  epsg: 6674, authority: 'EPSG', code: '6674',
  proj4: '+proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs',
};
const utm33 = {
  epsg: 32633, authority: 'EPSG', code: '32633',
  proj4: '+proj=utm +zone=33 +datum=WGS84 +units=m +no_defs',
};
const WH = [1000, 800];
const buildOptions = { strictMode: 'strict', vertexMode: 'plain' };
const pixels = [[100, 100], [900, 120], [880, 700], [120, 680], [500, 400], [300, 250], [700, 560]];

const buildTin = async (layer) => (await buildEditorLayerTin(
  { layer, layerId: layer.layerId, kind: 'edit', reqGen: 1, isCurrent: () => true }, 0, updateTin)).tin;

// 画素 → 平面直角 VI 系。warp を与えると、場所ごとに向きと縮尺が変わる（曲げた地図）。
const planeGeo = ([x, y], warp = 0) => [
  1000 + 2 * x + warp * Math.sin(y / 130), -2000 - 2 * y + warp * Math.sin(x / 150),
];
const planeWorldFile = { xScale: 2, xSkew: 0, xOrigin: 1001, ySkew: 0, yScale: -2, yOrigin: -2001 };

function layerOf(setup, { warp = 0, crs = planeVi } = {}) {
  const gcps = pixels.map((pixel) => [pixel, planeGeo(pixel, warp)]);
  const base = { layerId: 'main', buildOptions, gcps, edges: [], bounds: [...WH] };
  if (setup === 'A') return { ...base, intent: { setup, crs, worldFile: planeWorldFile } };
  if (setup === 'B') return { ...base, intent: { setup, crs, worldFile: planeWorldFile } };
  if (setup === 'C') return { ...base, intent: { setup, crs } };
  return {
    ...base, intent: { setup: 'legacyV2' },
    gcps: pixels.map((pixel) => [pixel, crsToMercator(planeGeo(pixel, warp), planeVi)]),
  };
}

// ---- 値と層のデータ ----

test('値の判定: 2 つの値だけを受け付け、省略と未知の値はグリッドを示す', () => {
  for (const value of ['constant', 'grid']) assert.ok(isViewpointMode(value));
  for (const value of [undefined, null, '', 'Constant', 1, true, ['grid']]) assert.equal(isViewpointMode(value), false);
  assert.equal(effectiveViewpointMode(undefined), 'grid');
  assert.equal(effectiveViewpointMode('rotate'), 'grid');
  assert.equal(effectiveViewpointMode('constant'), 'constant');
});

test('層のデータ: 主図は wh・副層は bounds、旧 V2 は crs を持たず、三角網の無い層は作らない', async () => {
  const main = viewpointLayerSurface(layerOf('A'), 'worldFile');
  assert.equal(main.kind, 'worldFile');
  assert.deepEqual(main.wh, WH);
  assert.equal(main.bounds, undefined);
  const bounds = [[0, 0], [100, 0], [100, 100]];
  const sub = viewpointLayerSurface({ ...layerOf('A'), layerId: 'sub:1', bounds }, 'worldFile');
  assert.deepEqual(sub.bounds, bounds);
  assert.equal(sub.wh, undefined);
  const legacy = layerOf('legacyV2');
  const data = viewpointLayerSurface(legacy, await buildTin(legacy));
  assert.equal(data.kind, 'tin');
  assert.equal(Object.hasOwn(data, 'crs'), false);
  assert.equal(Object.hasOwn(data, 'bounds'), false);
  for (const tin of [undefined, 'tooLessGcps', 'unknownError']) {
    assert.equal(viewpointLayerSurface(layerOf('C'), tin), undefined);
  }
});

// ---- 推奨 ----

test('推奨: 一様な地図は固定、曲がった地図はグリッド、三角網の無い層はグリッド', async () => {
  assert.equal(recommendedViewpointModeFor(layerOf('A'), 'worldFile'), 'constant');
  for (const setup of ['B', 'C', 'legacyV2']) {
    const flat = layerOf(setup);
    assert.equal(recommendedViewpointModeFor(flat, await buildTin(flat)), 'constant', `${setup} 一様`);
  }
  for (const setup of ['C', 'legacyV2']) {
    const bent = layerOf(setup, { warp: 220 });
    const tin = await buildTin(bent);
    assert.equal(typeof tin, 'object', `${setup} の三角網`);
    assert.equal(recommendedViewpointModeFor(bent, tin), 'grid', `${setup} 曲がった地図`);
  }
  assert.equal(recommendedViewpointModeFor(layerOf('C'), 'tooLessGcps'), 'grid');
});

test('推奨: Plan A でも編集中の GCP を渡し、GCP の凸包の内側で判定する', () => {
  // 北緯 56〜67 度にまたがる大きな図。図の全体では Web メルカトルの縮尺が大きく変わる
  const worldFile = { xScale: 1500, xSkew: 0, xOrigin: 300000, ySkew: 0, yScale: -1500, yOrigin: 7400000 };
  const layer = (gcpPixels) => ({
    layerId: 'main', buildOptions, edges: [], bounds: [...WH],
    intent: { setup: 'A', crs: utm33, worldFile },
    gcps: gcpPixels.map((pixel) => [pixel, [0, 0]]),
  });
  assert.equal(recommendedViewpointModeFor(layer([[490, 390], [510, 390], [510, 410], [490, 410]]), 'worldFile'), 'constant');
  assert.equal(recommendedViewpointModeFor(layer([[0, 0], [1000, 0], [1000, 800], [0, 800]]), 'worldFile'), 'grid');
});

// ---- 採用の上書き ----

/** MapEdit と同じ配線（抑止の中で反映・差し込み → 抑止を解いて 1 件記録）で、層の状態と地図の値をつなぐ。 */
function adoptionHarness(layer, viewpointMode) {
  const document = viewpointMode === undefined ? {} : { viewpointMode };
  const suppression = useHistorySuppression();
  const capture = (layers) => structuredClone({ layers, document });
  const stack = new UndoStack(capture([layer]));
  const applied = [];
  const navigate = (direction) => {
    if (!(direction === 'undo' ? stack.canUndo() : stack.canRedo())) return undefined;
    stack[direction]();
    const state = structuredClone(stack.current());
    for (const key of Object.keys(document)) delete document[key];
    Object.assign(document, state.document);
    return state.layers;
  };
  const model = useLayerTransformState([layer], {
    history: {
      commit: (layers) => { suppression.cancelPendingSnapshot(); stack.push(capture(layers)); },
      undo: () => navigate('undo'),
      redo: () => navigate('redo'),
      withoutHistoryAsync: (apply) => suppression.withoutHistoryAsync('adopt-crs', apply),
    },
    buildTin: (request) => buildEditorLayerTin(request, 0, updateTin),
    prepareAdoption: prepareCrsAdoption,
    onAdoptionApplied: (result) => {
      applied.push({ ...result, suppressed: suppression.suppressed.value, historyLength: stack.snapshot().history.length });
      document.viewpointMode = recommendedViewpointModeFor(result.layer, result.tin);
    },
  });
  return { model, stack, document, applied };
}

const FIXTURES = ['a', 'b', 'bc-fallback', 'non3857'];

async function fixtureCase(name) {
  const fixture = JSON.parse(await source(`tests/fixtures/j6-crs/fixture-${name}.json`));
  const { estimation, inputMap, wh, strictMode, vertexMode } = fixture;
  const [authority, code] = estimation.selectedId.split(':');
  const selected = {
    id: estimation.selectedId, authority, code, name: estimation.selectedId, crs: estimation.crs,
    coreCompatible: true, rawWorldFile: estimation.rawWorldFile, worldFile: estimation.worldFile,
    gcpsNew: estimation.gcpsNew, score: estimation.score, rmsMeters: estimation.rmsMeters,
    unit: { name: 'metre', metresPerUnit: 1 }, qualityGate: 'adoptable',
  };
  const layer = transformLayerFromDocument('main', {
    ...inputMap, edges: [], width: wh[0], height: wh[1], strictMode, vertexMode,
  });
  const setup = fixture.expectedAdoption.setup;
  // 「推奨のまま採用」の選択は、画面と同じ関数で作る（候補は固定の試験データの採用先）
  const verdict = adoptRecommendedPlan({
    response: {
      requestId: name, status: 'ok', selected, ranked: [], warnings: [], untransformableIds: [],
      candidateCount: 1, transformableCount: 1, base3857Score: estimation.base3857Score,
    },
    base3857Selected: selected, vertexMode,
  });
  assert.equal(verdict.disabled, null, name);
  return { fixture, layer, selected, setup, recommended: verdict.plan.selection, vertexMode };
}

test('採用: 推奨のまま採用とこの変換の形を採用は同じ結果で、手で選んだ値を推奨で上書きし、Undo 1 回で戻る', async () => {
  const modes = new Set();
  for (const name of FIXTURES) {
    const { layer, selected, recommended } = await fixtureCase(name);
    const manual = manualSelection(selected, recommended.setup);
    const results = [];
    // 先に手で選んでいた値が、どちらでも結果は変わらない
    for (const [selection, before] of [[recommended, 'constant'], [manual, 'grid'], [manual, undefined]]) {
      const { model, stack, document, applied } = adoptionHarness(structuredClone(layer), before);
      assert.deepEqual(await model.startAdoption('main', selection), { status: 'adopted' }, name);
      const tin = model.getTinState('main').tin;
      const expected = recommendedViewpointModeFor(model.capture()[0], tin);
      assert.equal(document.viewpointMode, expected, `${name}: 推奨で上書きする（前の値 ${before}）`);
      assert.equal(applied.length, 1);
      assert.equal(applied[0].suppressed, true, '反映は履歴を抑止している間');
      assert.equal(applied[0].historyLength, 1, '記録より前');
      assert.equal(stack.snapshot().history.length, 2, '履歴は 1 件だけ増える');
      results.push(JSON.stringify({
        layers: model.capture(), document, compiled: typeof tin === 'object' ? tin.getCompiled() : tin,
      }));
      modes.add(expected);

      assert.equal(model.undo().restored, true);
      assert.equal(document.viewpointMode, before, `${name}: Undo 1 回で採用前の値`);
      assert.equal(Object.hasOwn(document, 'viewpointMode'), before !== undefined);
      assert.deepEqual(model.capture(), [layer], `${name}: Undo 1 回で採用前の層`);
      assert.equal(stack.canUndo(), false);
      assert.equal(model.redo().restored, true);
      assert.equal(document.viewpointMode, expected, 'Redo で推奨の値');
    }
    assert.equal(results[1], results[0], `${name}: 1 ビットも変わらない`);
    assert.equal(results[2], results[0]);
    console.log(`  ${name}: ${recommended.setup} → ${JSON.parse(results[0]).document.viewpointMode}`);
  }
  assert.deepEqual([...modes].sort(), ['constant', 'grid'], '固定の試験データには両方の推奨がある');
});

test('採用: B が C へ自動で降格したときは、降格した後の C の三角網で推奨を出す', async () => {
  const { fixture, layer, recommended } = await fixtureCase('bc-fallback');
  assert.equal(recommended.setup, 'B');
  const { model, document, applied } = adoptionHarness(layer, 'constant');
  assert.equal((await model.startAdoption('main', recommended)).status, 'adopted');
  assert.equal(model.getTinState('main').diagnostics.fallbackReason, fixture.expectedAdoption.fallbackReason);
  const compiled = applied[0].tin.getCompiled();
  assert.equal(compiled.outerTransform, 'extrapolate', '推奨の材料は降格した後の三角網');
  assert.equal(compiled.worldFile, undefined);
  assert.equal(document.viewpointMode, recommendedViewpointModeFor(model.capture()[0], applied[0].tin));
});

test('採用: 失敗と中止では視点の変換モードを変えない', async () => {
  const { layer, selected } = await fixtureCase('b');
  const { model, document, applied, stack } = adoptionHarness(layer, 'constant');
  const broken = manualSelection({ ...selected, coreCompatible: false }, 'B');
  assert.equal((await model.startAdoption('main', broken)).status, 'failed');
  const pending = model.startAdoption('main', manualSelection(selected, 'B'));
  assert.equal(model.cancelAdoption(), true);
  assert.equal((await pending).status, 'cancelled');
  assert.equal(document.viewpointMode, 'constant');
  assert.equal(applied.length, 0);
  assert.equal(stack.snapshot().history.length, 1);
});

// ---- 画面の配線 ----

test('静的: 選択欄は GCP のフッターバーに常にあり、mapData の値を読み書きする', async () => {
  const mapEdit = await source('src/views/MapEdit.vue');
  const select = mapEdit.match(/<select[^>]*data-testid="map-viewpoint-mode"[\s\S]*?<\/select>/)?.[0] ?? '';
  assert.ok(select, '選択欄がある');
  assert.match(select, /:value="viewpointModeSelected" :disabled="documentEditsBlocked" @change="selectViewpointMode\(\$event\)"/);
  assert.doesNotMatch(select, /v-if|v-show/, '推定を経ない地図でも出す');
  assert.deepEqual(Array.from(select.matchAll(/<option value="(\w+)">/g), (m) => m[1]), ['grid', 'constant']);
  assert.ok(mapEdit.indexOf('<!-- Footer Status Bar -->') < mapEdit.indexOf('data-testid="map-viewpoint-mode"'));
  assert.match(mapEdit, /const viewpointModeSelected = computed\(\(\) => effectiveViewpointMode\(mapData\.value\.viewpointMode\)\);/);
  const handler = mapEdit.match(/function selectViewpointMode[\s\S]*?\n\}\n/)?.[0] ?? '';
  assert.match(handler, /documentEditsBlocked\.value \|\| !isViewpointMode\(select\.value\)/);
  assert.match(handler, /mapData\.value\.viewpointMode = select\.value;/);
  // 履歴・下書き・isDirty・保存は、mapData を丸ごと扱う既存の経路に乗る
  assert.match(mapEdit, /const WATCHED_FIELDS = \[\s*'mapData'/);
  assert.match(mapEdit, /mapData\.value = cloneDeep\(state\.mapData\);/);
  assert.match(mapEdit, /mapData: cloneDeep\(mapData\.value\),/);
  assert.doesNotMatch(await source('src/composables/useLayerTransformState.ts'), /viewpointMode/,
    '層の変換の状態には入れない');
});

test('静的: 採用は差し込みで推奨を書き、2 つの採用ボタンは同じ経路を通る', async () => {
  const mapEdit = await source('src/views/MapEdit.vue');
  assert.match(mapEdit, /onAdoptionApplied: \(\{ layer, tin \}\) => \{\s*mapData\.value\.viewpointMode = recommendedViewpointModeFor\(layer, tin\);\s*\},/);
  assert.match(mapEdit, /@adopt="adoptCrsEstimation"/);
  const panel = await source('src/components/mapedit/CrsEstimationPanel.vue');
  assert.match(panel, /@click="recommendedPlan && emit\('adopt', recommendedPlan\.selection\)"/);
  assert.match(panel, /@click="manual && emit\('adopt', manual\)"/);
});
