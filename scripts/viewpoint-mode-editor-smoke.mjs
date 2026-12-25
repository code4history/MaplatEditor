// 視点の変換モードとホーム位置（MaplatEditor#335）: 推奨の計算、採用の上書き（推奨のまま採用・この変換の形を
// 採用・B→C の降格・全層の推奨・Undo 1 回）、欄の選択の書き込み、採用の知らせ、層 0 を指定した Transform でのホーム位置の往復、視点の変換の作り置きの鮮度、
// 画面の配線（選択欄・採用の差し込み・旧い自前の 5 点計算の撤去）を確かめる。Electron は起こさない。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { MapTransform, mercs2MercViewpoint, xy2SysCoord } from '@maplat/transform';
import { isEqual } from 'lodash-es';
import { buildEditorLayerTin } from '../src/services/editorComputeBackend.ts';
import { updateTin } from '../src/workers/tinComputeWorker.ts';
import { tinForViewpointRecommendation, useLayerTransformState } from '../src/composables/useLayerTransformState.ts';
import { useHistorySuppression } from '../src/composables/useHistorySuppression.ts';
import { UndoStack } from '../src/services/editorUndoStack.ts';
import { prepareCrsAdoption } from '../src/utils/crsAdoption.ts';
import { adoptRecommendedPlan, manualSelection } from '../src/utils/crsEstimationPanel.ts';
import { transformLayerFromDocument } from '../src/utils/layerTransformIntent.ts';
import { crsToMercator } from '../src/utils/crsProjection.ts';
import { effectiveViewpointMode, isViewpointMode, writeViewpointModeSelection } from '../src/utils/viewpointMode.ts';
import {
  createHomeViewpointTransform, createViewpointTransformCache, homeFromImageView, imageViewFromHome,
  recommendedViewpointModeFor, recommendedViewpointModeForMap, viewpointLayerSurface, viewpointRecommendationFor,
} from '../src/utils/viewpointTransform.ts';
import {
  buildPreviewTin, candidatePreviewLayer, createKeyMemo, createLatestGuard, otherLayersMarkKey, previewBuildOptions,
  recommendationKey, trimRecommendationCache, viewpointRecommendationForCandidate,
} from '../src/utils/crsPreviewTin.ts';
import {
  combineViewpointModes, panelViewpointRecommendation, viewpointRecommendationView,
  VIEWPOINT_ROTATION_THRESHOLD_DEG, VIEWPOINT_SCALE_THRESHOLD_PERCENT,
} from '../src/utils/viewpointRecommendation.ts';
import { readViewSource } from './lib/mapedit-bundle.mjs';

const source = async (file) => readViewSource(file);
const planeVi = {
  epsg: 6674, authority: 'EPSG', code: '6674',
  proj4: '+proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs',
};
const utm33 = {
  epsg: 32633, authority: 'EPSG', code: '32633',
  proj4: '+proj=utm +zone=33 +datum=WGS84 +units=m +no_defs',
};
const WH = [1000, 800];
const MAXXY = 1024;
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
function adoptionHarness(layers, viewpointMode, { initialTins, unfinalized } = {}) {
  const document = viewpointMode === undefined ? {} : { viewpointMode };
  const suppression = useHistorySuppression();
  const capture = (snapshot) => structuredClone({ layers: snapshot, document });
  const initial = [layers].flat();
  const stack = new UndoStack(capture(initial));
  const applied = [];
  const navigate = (direction) => {
    if (!(direction === 'undo' ? stack.canUndo() : stack.canRedo())) return undefined;
    stack[direction]();
    const state = structuredClone(stack.current());
    for (const key of Object.keys(document)) delete document[key];
    Object.assign(document, state.document);
    return state.layers;
  };
  const model = useLayerTransformState(initial, {
    history: {
      commit: (snapshot) => { suppression.cancelPendingSnapshot(); stack.push(capture(snapshot)); },
      undo: () => navigate('undo'),
      redo: () => navigate('redo'),
      withoutHistoryAsync: (apply) => suppression.withoutHistoryAsync('adopt-crs', apply),
    },
    buildTin: (request) => buildEditorLayerTin(request, initial.findIndex((l) => l.layerId === request.layerId), updateTin),
    prepareAdoption: prepareCrsAdoption,
    ...(unfinalized ? {
      finalize: () => { throw new Error('この試験では清書しない'); },
      needsFinalize: (layerId) => unfinalized.includes(layerId),
    } : {}),
    onAdoptionApplied: (adopted) => {
      applied.push({ layers: adopted, suppressed: suppression.suppressed.value, historyLength: stack.snapshot().history.length });
      document.viewpointMode = recommendedViewpointModeForMap(adopted);
    },
  }, initialTins);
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
  const compiled = applied[0].layers[0].tin.getCompiled();
  assert.equal(compiled.outerTransform, 'extrapolate', '推奨の材料は降格した後の三角網');
  assert.equal(compiled.worldFile, undefined);
  assert.equal(document.viewpointMode, recommendedViewpointModeFor(model.capture()[0], applied[0].layers[0].tin));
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

// ---- 全層の推奨 ----

const subBounds = [[0, 0], [WH[0], 0], [WH[0], WH[1]], [0, WH[1]]];
const mainLayer = (warp = 0) => layerOf('C', { warp });
const subLayer = (warp = 0) => ({ ...layerOf('C', { warp }), layerId: 'sub:1', bounds: subBounds });

async function seededTins(...layers) {
  const entries = [];
  for (const [index, layer] of layers.entries()) {
    const built = await buildEditorLayerTin(
      { layer, layerId: layer.layerId, kind: 'edit', reqGen: 0, isCurrent: () => true }, index, updateTin);
    entries.push([layer.layerId, built]);
  }
  return new Map(entries);
}

/** 層の今の GCP（平面直角 VI 系）をそのまま基準にした、Plan A の採用の選択。 */
const planASelection = (layer) => manualSelection({
  coreCompatible: true, crs: planeVi, worldFile: planeWorldFile,
  gcpsNew: layer.gcps.map(([pixel, geo]) => ({ pixel: [...pixel], geo: [...geo] })),
}, 'A');

async function adoptTwoLayers({ mainWarp = 0, subWarp = 0, target, before, ...options }) {
  const layers = [mainLayer(mainWarp), subLayer(subWarp)];
  const initialTins = options.initialTins ?? await seededTins(...layers);
  const harness = adoptionHarness(structuredClone(layers), before, { ...options, initialTins });
  const adopted = layers.find((layer) => layer.layerId === target);
  assert.deepEqual(await harness.model.startAdoption(target, planASelection(adopted)), { status: 'adopted' });
  return { ...harness, layers };
}

test('全層の推奨: 1 層でもグリッド（計算できない層を含む）ならグリッドで、全層が固定のときだけ固定', async () => {
  const flat = { layer: layerOf('A'), tin: 'worldFile' };
  // 副層の三角網は、主図と並べて層の番号 1 で組む（番号 0 は主図の組み方になる）
  const subWith = async (warp) => ({
    layer: subLayer(warp), tin: (await seededTins(mainLayer(), subLayer(warp))).get('sub:1').tin,
  });
  const bent = await subWith(220);
  const uniformSub = await subWith(0);
  assert.equal(recommendedViewpointModeFor(uniformSub.layer, uniformSub.tin), 'constant', '一様な副層');
  assert.equal(recommendedViewpointModeFor(bent.layer, bent.tin), 'grid', '歪んだ副層');
  assert.equal(recommendedViewpointModeForMap([flat, uniformSub]), 'constant');
  assert.equal(recommendedViewpointModeForMap([flat, bent]), 'grid');
  assert.equal(recommendedViewpointModeForMap([bent, flat]), 'grid');
  assert.equal(recommendedViewpointModeForMap([flat, { ...uniformSub, tin: undefined }]), 'grid');
  assert.equal(recommendedViewpointModeForMap([flat, { ...uniformSub, tin: 'tooLessGcps' }]), 'grid');
  assert.equal(recommendedViewpointModeForMap([]), 'grid');
});

test('採用: 歪んだ主図のある地図は、一様な副層を採用してもグリッドのまま。Undo 1 回で戻る', async () => {
  for (const before of ['grid', 'constant', undefined]) {
    const { model, document, applied, stack, layers } = await adoptTwoLayers({ mainWarp: 220, target: 'sub:1', before });
    assert.equal(recommendedViewpointModeFor(model.capture()[1], 'worldFile'), 'constant', '採用した副層だけなら固定');
    assert.equal(document.viewpointMode, 'grid', `前の値 ${before}`);
    assert.deepEqual(applied[0].layers.map(({ layer }) => layer.layerId), ['main', 'sub:1']);
    assert.deepEqual(applied[0].layers.map(({ layer }) => layer.intent.setup), ['C', 'A'], '採用後の全層');
    assert.equal(applied[0].layers[1].tin, 'worldFile');
    assert.equal(applied[0].suppressed, true);
    assert.equal(stack.snapshot().history.length, 2);
    assert.equal(model.undo().restored, true);
    assert.equal(document.viewpointMode, before);
    assert.deepEqual(model.capture(), layers);
    assert.equal(stack.canUndo(), false);
  }
});

test('採用: 主図も副層も一様なら固定。ほかの層は今の構成で判定する', async () => {
  const uniform = await adoptTwoLayers({ target: 'sub:1', before: 'grid' });
  assert.equal(uniform.document.viewpointMode, 'constant');
  assert.equal(uniform.model.undo().restored, true);
  assert.equal(uniform.document.viewpointMode, 'grid');
  assert.equal(uniform.stack.canUndo(), false);
  // 主図を採用しても、歪んだ副層があればグリッド
  const bentSub = await adoptTwoLayers({ subWarp: 220, target: 'main', before: 'constant' });
  assert.equal(bentSub.document.viewpointMode, 'grid');
  assert.equal((await adoptTwoLayers({ target: 'main', before: 'grid' })).document.viewpointMode, 'constant');
});

test('採用: ほかの層の推奨を計算できないとき（未生成・清書の前）はグリッド', async () => {
  const mainOnly = await seededTins(mainLayer());
  const missing = await adoptTwoLayers({ target: 'main', before: 'constant', initialTins: mainOnly });
  assert.equal(missing.applied[0].layers[1].tin, undefined);
  assert.equal(missing.document.viewpointMode, 'grid', '三角網の無い層');
  const unfinished = await adoptTwoLayers({ target: 'main', before: 'constant', unfinalized: ['sub:1'] });
  assert.equal(unfinished.applied[0].layers[1].tin, undefined);
  assert.equal(unfinished.document.viewpointMode, 'grid', '清書の前の層');
  // 採用した層は全部組んだ結果なので、清書の印が残っていても使う
  const adoptedMarked = await adoptTwoLayers({ target: 'main', before: 'grid', unfinalized: ['main'] });
  assert.equal(adoptedMarked.document.viewpointMode, 'constant');
});

// ---- 欄で選んだ値の書き込み ----

test('欄の選択: 保存済みの値が無い地図でグリッドを選んでも鍵を書かず、未保存にならない', () => {
  for (const [saved, picks, expected] of [
    [{}, ['grid'], undefined],
    [{}, ['constant'], 'constant'],
    [{}, ['constant', 'grid'], undefined],
    [{ viewpointMode: 'grid' }, ['constant', 'grid'], 'grid'],
    [{ viewpointMode: 'constant' }, ['grid'], 'grid'],
  ]) {
    const document = structuredClone(saved);
    for (const pick of picks) writeViewpointModeSelection(document, saved, pick);
    assert.equal(document.viewpointMode, expected, `${JSON.stringify(saved)} ${picks}`);
    assert.equal(Object.hasOwn(document, 'viewpointMode'), expected !== undefined);
  }
  // 画面の履歴は、変わらない状態を積まない（isDirty は履歴の位置で決まる）
  const document = {};
  const stack = new UndoStack(structuredClone(document));
  writeViewpointModeSelection(document, {}, 'grid');
  if (!isEqual(stack.current(), document)) stack.push(structuredClone(document));
  assert.equal(stack.isDirty(), false);
});

// ---- ホーム位置 ----

const sizes = [[1200, 800], [300, 900], [640, 480], [1920, 1080], [41, 37]];
const close = (actual, expected, tolerance, label) => assert.ok(Math.abs(actual - expected) <= tolerance,
  `${label}: ${actual} と ${expected} の差が ${tolerance} を超える`);

test('ホーム位置: strict の地図は、画面の大きさが違っても同じ値に戻る（Plan A・B・C・旧 V2、固定とグリッド）', async () => {
  for (const [setup, warp] of [['A', 0], ['B', 0], ['B', 25], ['C', 25], ['legacyV2', 25]]) {
    const layer = layerOf(setup, { warp });
    const tin = setup === 'A' ? 'worldFile' : await buildTin(layer);
    if (setup !== 'A') assert.equal(tin.strict_status, 'strict', `${setup} は strict`);
    for (const mode of ['grid', 'constant']) {
      const map = createHomeViewpointTransform(layer, tin, mode, MAXXY);
      assert.ok(map, `${setup} ${mode}`);
      assert.equal(map.layerCount, 1, '層 0 だけで計算する');
      assert.equal(map.maxxy, MAXXY);
      assert.equal(map.viewpointMode, mode);
      for (const [pixel, zoom] of [[[430, 360], 3.3], [[700, 520], 5], [[210, 600], 1.7]]) {
        const view = { center: xy2SysCoord(pixel, MAXXY), zoom };
        const home = homeFromImageView(map, view, sizes[0]);
        assert.ok(home);
        // 設定のときの画面の大きさによらない
        for (const size of sizes) {
          const other = homeFromImageView(map, view, size);
          close(other.zoom, home.zoom, 5e-6, `${setup} ${mode} zoom（設定の大きさ ${size}）`);
          other.center.forEach((value, i) => close(value, home.center[i], 1e-6, '中心（設定の大きさ）'));
        }
        // 表示 → 設定を、大きさを変えながら繰り返しても同じ値に戻る
        let current = home;
        for (let round = 0; round < sizes.length; round += 1) {
          const shown = imageViewFromHome(map, current, sizes[round]);
          assert.ok(shown);
          close(shown.zoom, view.zoom, 5e-6, `${setup} ${mode} 表示の zoom`);
          shown.center.forEach((value, i) => close(value, view.center[i], 1e-2, '表示の中心（sysCoord）'));
          current = homeFromImageView(map, shown, sizes[(round + 1) % sizes.length]);
        }
        close(current.zoom, home.zoom, 3e-5, `${setup} ${mode} 往復後の zoom`);
        current.center.forEach((value, i) => close(value, home.center[i], 1e-5, '往復後の中心'));
      }
    }
  }
});

test('ホーム位置: 表示の座標の基準は、表示しているタイルの源にそろえる', () => {
  // 画像の大きさから決まる基準（1024）と違う基準の源でも、同じ画素の表示は同じホーム位置になる
  const layer = layerOf('A');
  const homes = [1024, 4096].map((maxxy) => {
    const map = createHomeViewpointTransform(layer, 'worldFile', 'grid', maxxy);
    assert.equal(map.maxxy, maxxy);
    // 表示の zoom は基準が 4 倍なら 2 段大きい
    return homeFromImageView(map, { center: xy2SysCoord([430, 360], maxxy), zoom: 3 + Math.log2(maxxy / 1024) }, sizes[0]);
  });
  close(homes[1].zoom, homes[0].zoom, 5e-6, 'zoom');
  homes[1].center.forEach((value, i) => close(value, homes[0].center[i], 1e-5, '中心'));
});

test('ホーム位置: 画面が大きさを持たなくても有限の値になり、loose の地図も有限の値で戻る', async () => {
  const layer = layerOf('C', { warp: 25 });
  const map = createHomeViewpointTransform(layer, await buildTin(layer), 'grid', MAXXY);
  const view = { center: xy2SysCoord([400, 400], MAXXY), zoom: 3 };
  for (const size of [undefined, [0, 0], [3, 500]]) {
    const home = homeFromImageView(map, view, size);
    assert.ok(home && Number.isFinite(home.zoom));
    assert.ok(imageViewFromHome(map, home, size));
  }
  const loose = { ...layerOf('legacyV2', { warp: 300 }), buildOptions: { strictMode: 'loose', vertexMode: 'plain' } };
  const looseTin = await buildTin(loose);
  assert.equal(looseTin.strict_status, 'loose');
  const looseMap = createHomeViewpointTransform(loose, looseTin, 'grid', MAXXY);
  const home = homeFromImageView(looseMap, view, sizes[0]);
  const shown = imageViewFromHome(looseMap, home, sizes[1]);
  assert.ok(home && shown && [...shown.center, shown.zoom, shown.rotation].every(Number.isFinite));
  assert.equal(createHomeViewpointTransform(layer, 'tooLessGcps', 'grid', MAXXY), undefined);
});

test('ホーム位置: 25 度回した図の、表示と設定の回転の向き（符号）', () => {
  // 画像の上が、北から反時計回りに 25 度（西寄り）を向く図
  const angle = 25 * Math.PI / 180;
  const [cos, sin] = [2 * Math.cos(angle), 2 * Math.sin(angle)];
  const layer = { ...layerOf('A'), intent: { setup: 'A', crs: planeVi, worldFile: {
    xScale: cos, xSkew: sin, xOrigin: 1000, ySkew: sin, yScale: -cos, yOrigin: -2000,
  } } };
  for (const mode of ['grid', 'constant']) {
    const map = createHomeViewpointTransform(layer, 'worldFile', mode, MAXXY);
    // 表示: Web メルカトルを北上にしたときの古地図の回転は -25 度（画面は Web メルカトルへ +25 度を設定する）
    const merc = map.getSurfaceTransform(0).transform([500, 400], false, true);
    const shown = imageViewFromHome(map, { center: merc, zoom: 14 }, sizes[0]);
    close(shown.rotation, -angle, 0.005, `${mode} 表示の回転`);
    const direct = map.mercs2Viewpoint(MapTransform.mercViewpoint2Mercs(merc, 14, 0, sizes[0]), sizes[0], 0);
    assert.deepEqual(shown, direct);
    // 設定: 古地図を回転 0 にした表示に当たる Web メルカトルの回転は +25 度
    const view = { center: xy2SysCoord([500, 400], MAXXY), zoom: 3, rotation: 0 };
    const set = mercs2MercViewpoint(map.viewpoint2Mercs(view, sizes[0], 0), sizes[0]);
    close(set.rotation, angle, 0.005, `${mode} 設定の回転`);
    assert.deepEqual(homeFromImageView(map, view, sizes[0]), { center: set.center, zoom: set.zoom });
  }
});

test('作り置き: 世代・清書の済み・視点の変換モード・三角網・地図の開き直し・表示の基準がそろう間だけ使い回す', () => {
  const cache = createViewpointTransformCache();
  let built = 0;
  const create = () => ({ built: ++built });
  const base = { model: {}, editGeneration: 1, finalized: [true, true], viewpointMode: 'grid', tin: {}, maxxy: 1024 };
  const first = cache.get(base, create);
  assert.equal(cache.get({ ...base, finalized: [true, true] }, create), first);
  assert.equal(built, 1);
  let current = base;
  for (const change of [
    { editGeneration: 2 }, { finalized: [true, false] }, { viewpointMode: 'constant' }, { tin: {} },
    { model: {} }, { maxxy: 2048 },
  ]) {
    current = { ...current, ...change };
    const before = built;
    cache.get(current, create);
    cache.get(current, create);
    assert.equal(built, before + 1, JSON.stringify(Object.keys(change)));
  }
  current = { ...current, editGeneration: 9 };
  assert.equal(cache.get(current, () => undefined), undefined);
  assert.ok(cache.get(current, create), '作れなかった結果は持たない');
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
  assert.match(handler, /writeViewpointModeSelection\(mapData\.value, originalMapData\.value, select\.value\);/);
  assert.doesNotMatch(handler, /mapData\.value\.viewpointMode =/);
  // 履歴・下書き・isDirty・保存は、mapData を丸ごと扱う既存の経路に乗る
  assert.match(mapEdit, /const WATCHED_FIELDS = \[\s*'mapData'/);
  assert.match(mapEdit, /mapData\.value = cloneDeep\(state\.mapData\);/);
  assert.match(mapEdit, /mapData: cloneDeep\(mapData\.value\),/);
  assert.doesNotMatch(await source('src/composables/useLayerTransformState.ts'), /viewpointMode/,
    '層の変換の状態には入れない');
});

test('静的: 採用は差し込みで推奨を書き、2 つの採用ボタンは同じ経路を通る', async () => {
  const mapEdit = await source('src/views/MapEdit.vue');
  assert.match(mapEdit, /onAdoptionApplied: \(layers\) => \{\s*mapData\.value\.viewpointMode = recommendedViewpointModeForMap\(layers\);\s*\},/);
  assert.match(mapEdit, /@adopt="adoptCrsEstimation"/);
  const panel = await source('src/components/mapedit/CrsEstimationPanel.vue');
  assert.match(panel, /@click="recommendedPlan && emit\('adopt', recommendedPlan\.selection\)"/);
  assert.match(panel, /@click="manual && emit\('adopt', manual\)"/);
});

test('静的: 採用の知らせは、モードが変わったときだけ変わった後の値を 1 行出す（11 言語）', async () => {
  const mapEdit = await source('src/views/MapEdit.vue');
  assert.match(mapEdit, /const viewpointModeBefore = viewpointModeSelected\.value;\s*const outcome = await layerTransformState\.value\.startAdoption\(/);
  assert.match(mapEdit, /\.\.\.\(viewpointModeSelected\.value !== viewpointModeBefore\s*\? \{ changedViewpointMode: viewpointModeSelected\.value \} : \{\}\),/);
  const items = mapEdit.match(/const changed = crsAdoptedNotice\.value\.changedViewpointMode;[\s\S]*?\n {8}\}\n/)?.[0] ?? '';
  assert.match(items, /if \(changed\) \{/);
  assert.match(items, /t\('mapedit\.crs_adopted_viewpoint_mode',/);
  assert.match(items, /changed === 'constant' \? 'mapedit\.viewpoint_mode_constant' : 'mapedit\.viewpoint_mode_grid'/);
  for (const lang of ['de', 'en', 'es', 'fr', 'id', 'ja', 'ko', 'th', 'vi', 'zh', 'zh-TW']) {
    const message = JSON.parse(await source(`public/locales/${lang}/translation.json`)).mapedit.crs_adopted_viewpoint_mode;
    assert.match(message ?? '', /\{\{mode\}\}/, lang);
    assert.equal(message.includes('\n'), false, `${lang}: 1 行`);
  }
});

test('静的: ホーム位置は層 0 の視点の変換で求め、自前の 5 点計算は無い', async () => {
  const mapEdit = await source('src/views/MapEdit.vue');
  for (const gone of ['xys2Size', 'size2Xys', 'MERC_CROSSMATRIX', 'Math.acos', 'viewpoint2SysCoords']) {
    assert.equal(mapEdit.includes(gone), false, `${gone} が残っている`);
  }
  const show = mapEdit.match(/const showHomePosition = [\s\S]*?\n\};/)?.[0] ?? '';
  const set = mapEdit.match(/const setHomeIllst = [\s\S]*?\n\};/)?.[0] ?? '';
  assert.match(show, /imageViewFromHome\(map, \{ center: merc, zoom \}, rt\.mercMap\.getSize\(\)\)/);
  assert.match(show, /mercView\.setRotation\(-view\.rotation\)/);
  assert.match(set, /homeFromImageView\(map, view, size\)/);
  for (const body of [show, set]) assert.match(body, /settleHomeTin\(\)/, '作り直しと清書を待つ');
  const util = await source('src/utils/viewpointTransform.ts');
  assert.match(util, /map\.viewpoint2Mercs\(\{[^}]*\}, size, 0\)/);
  assert.match(util, /map\.mercs2Viewpoint\([^;]*, size, 0\)/);
  assert.match(mapEdit, /finalized: layerIds\.value\.map\(\(layerId\) => !incrementalOrigins\.has\(layerId\)\)/);
});

// ---- 推定パネルの推奨の表示 ----

// パネルと同じ経路（候補×形 → 層 →（B・C は buildPreviewTin → updateTin）→ 推奨）。updateTin は worker のもの
const candidateOf = (warp = 0, crs = planeVi, worldFile = planeWorldFile) => ({
  id: 'EPSG:6674', authority: 'EPSG', code: '6674', crs, worldFile,
  gcpsNew: pixels.map((pixel) => ({ pixel, geo: planeGeo(pixel, warp) })),
});
const mainContext = { layerIndex: 0, width: WH[0], height: WH[1], edges: [], crs: undefined, ...buildOptions };
const SUB_BOUNDS = [[100, 100], [900, 120], [880, 700], [120, 680]];
const subContext = { layerIndex: 1, width: 0, height: 0, bounds: SUB_BOUNDS, edges: [], crs: undefined, ...buildOptions };
const panelRecommendation = (setup, { warp = 0, context = mainContext } = {}) =>
  viewpointRecommendationForCandidate(setup, candidateOf(warp), context, updateTin);

test('推定パネル: A・B・C のどれでも推奨と数字が出て、基準と並べて表示できる', async () => {
  assert.equal(VIEWPOINT_ROTATION_THRESHOLD_DEG, 1);
  assert.equal(VIEWPOINT_SCALE_THRESHOLD_PERCENT, 3);
  for (const setup of ['A', 'B', 'C']) {
    const rec = await panelRecommendation(setup);
    assert.equal(rec.mode, 'constant', setup);
    assert.equal(rec.failed, undefined, setup);
    assert.ok(rec.stats.sampleCount > 0, setup);
    const view = viewpointRecommendationView(panelViewpointRecommendation(rec, []));
    assert.equal(view.modeKey, 'mapedit.viewpoint_mode_constant', setup);
    assert.match(view.detail.rotationDeg, /^\d+\.\d$/, setup);
    assert.match(view.detail.scalePercent, /^\d+\.\d$/, setup);
    assert.deepEqual([view.detail.maxRotationDeg, view.detail.maxScalePercent], ['1', '3'], setup);
    assert.equal(view.noteKey, undefined, setup);
  }
  const bent = await panelRecommendation('C', { warp: 220 });
  assert.equal(bent.mode, 'grid');
  assert.equal(viewpointRecommendationView(panelViewpointRecommendation(bent, [])).modeKey, 'mapedit.viewpoint_mode_grid');
});

test('推定パネル: 副層（layerIndex>0・bounds は多角形）でも A・B・C の推奨が出る', async () => {
  for (const setup of ['A', 'B', 'C']) {
    const layer = candidatePreviewLayer(setup, candidateOf(), subContext);
    assert.equal(layer.layerId, 'preview-1');
    assert.deepEqual(layer.bounds, SUB_BOUNDS);
    const rec = await panelRecommendation(setup, { context: subContext });
    assert.equal(rec?.mode, 'constant', `副層 ${setup}`);
    assert.ok(rec.stats.sampleCount > 0, `副層 ${setup}`);
  }
  assert.equal((await panelRecommendation('C', { warp: 220, context: subContext })).mode, 'grid');
});

test('推定パネル: 層の組み立ては、形ごとの意図・主図は [幅, 高さ]・候補の対応点を使う', () => {
  const candidate = candidateOf();
  const main = candidatePreviewLayer('B', candidate, mainContext);
  assert.equal(main.layerId, 'main');
  assert.deepEqual(main.bounds, WH);
  assert.deepEqual(main.intent, { setup: 'B', crs: planeVi, worldFile: planeWorldFile });
  assert.deepEqual(candidatePreviewLayer('A', candidate, mainContext).intent, { setup: 'A', crs: planeVi, worldFile: planeWorldFile });
  assert.deepEqual(candidatePreviewLayer('C', candidate, mainContext).intent, { setup: 'C', crs: planeVi });
  assert.deepEqual(main.gcps, pixels.map((pixel) => [pixel, planeGeo(pixel)]));
  assert.deepEqual(main.buildOptions, buildOptions);
});

test('推定パネル: 依頼の番号は最新だけが有効（元のまま・切り替えで走っていた依頼の結果を捨てる）', () => {
  const guard = createLatestGuard();
  const first = guard.next();
  assert.equal(guard.isCurrent(first), true);
  const second = guard.next();
  assert.equal(guard.isCurrent(first), false, '新しい依頼を数えたら、前のは捨てる');
  assert.equal(guard.isCurrent(second), true);
});

test('推定パネル: 覚え書きの鍵は、候補・形・世代・strict/vertex・対応線・層・推定の回で変わる', () => {
  const base = { editGeneration: 1, strictMode: 'strict', vertexMode: 'plain', supplementPairs: true, layerIndex: 0, edges: [], estimateSession: 0 };
  const key = (candidate, setup, patch = {}) => recommendationKey(candidate, setup, { ...base, ...patch });
  const reference = key({ id: 'a' }, 'B');
  assert.equal(key({ id: 'a' }, 'B'), reference);
  for (const other of [
    key({ id: 'b' }, 'B'), key({ id: 'a' }, 'C'), key({ id: 'a' }, 'B', { editGeneration: 2 }),
    key({ id: 'a' }, 'B', { strictMode: 'loose' }), key({ id: 'a' }, 'B', { vertexMode: 'birdeye' }),
    key({ id: 'a' }, 'B', { edges: [{ illstNodes: [[0, 0]], mercNodes: [[0, 0]] }] }),
    key({ id: 'a' }, 'B', { layerIndex: 1 }), key({ id: 'a' }, 'B', { estimateSession: 1 }),
    key({ id: 'a' }, 'B', { supplementPairs: false }),
  ]) assert.notEqual(other, reference);
});

test('推定パネル: ほかの層がグリッドなら地図全体はグリッドになり、その旨の補足が付く', async () => {
  const own = await panelRecommendation('C');
  const rec = panelViewpointRecommendation(own, ['constant', 'grid']);
  assert.equal(rec.mode, 'grid');
  assert.equal(rec.blockedByOthers, true);
  const view = viewpointRecommendationView(rec);
  assert.equal(view.modeKey, 'mapedit.viewpoint_mode_grid');
  assert.equal(view.noteKey, 'mapedit.crs_viewpoint_recommend_blocked');
  const allConstant = panelViewpointRecommendation(own, ['constant', 'constant']);
  assert.equal(allConstant.mode, 'constant');
  assert.equal(allConstant.blockedByOthers, false);
  // 地図全体の規則は、採用時の全層の推奨と同じ関数を通る
  assert.equal(combineViewpointModes([]), 'grid');
  const flat = layerOf('A');
  assert.equal(recommendedViewpointModeForMap([{ layer: flat, tin: 'worldFile' }, { layer: flat, tin: 'worldFile' }]), 'constant');
  assert.equal(recommendedViewpointModeForMap([{ layer: flat, tin: 'worldFile' }, { layer: layerOf('C'), tin: 'tooLessGcps' }]), 'grid');
});

test('推定パネル: 計算できないときはグリッドで、その旨を出し、数字は出さない', () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const rec = viewpointRecommendationFor(candidatePreviewLayer('C', { ...candidateOf(), gcpsNew: [] }, mainContext), undefined);
    assert.deepEqual(rec, { mode: 'grid', failed: true });
    const view = viewpointRecommendationView(panelViewpointRecommendation(rec, ['constant']));
    assert.equal(view.modeKey, 'mapedit.viewpoint_mode_grid');
    assert.equal(view.detail, undefined);
    assert.equal(view.noteKey, 'mapedit.crs_viewpoint_recommend_failed');
  } finally {
    console.warn = warn;
  }
});

test('推定パネル: 三角網を作れないとき（生成の設定が無い）と、元のまま（推奨なし）では何も出さない', async () => {
  // 副層に bounds が無いと生成の設定を作れない
  const none = await viewpointRecommendationForCandidate('B', candidateOf(), { ...subContext, bounds: undefined }, updateTin)
    .catch(() => undefined);
  assert.equal(none, undefined);
  assert.equal(panelViewpointRecommendation(undefined, []), undefined);
  assert.equal(panelViewpointRecommendation(undefined, ['grid']), undefined);
});

test('推定パネル: 同じ候補・形で採用した後の viewpointMode と、採用前に表示する推奨が一致する（採用の経路を通しで）', async () => {
  for (const name of FIXTURES) {
    const { fixture, layer, selected, recommended } = await fixtureCase(name);
    const context = {
      layerIndex: 0, width: fixture.wh[0], height: fixture.wh[1], edges: [], crs: layer.intent.crs,
      strictMode: fixture.strictMode, vertexMode: fixture.vertexMode,
    };
    for (const setup of ['A', 'B', 'C']) {
      const shown = await viewpointRecommendationForCandidate(setup, selected, context, updateTin);
      const { model, document } = adoptionHarness(structuredClone(layer), undefined);
      const outcome = await model.startAdoption('main', manualSelection(selected, setup));
      assert.equal(outcome.status, 'adopted', `${name} ${setup}: 採用できる`);
      assert.equal(
        panelViewpointRecommendation(shown, []).mode, document.viewpointMode,
        `${name} ${setup}${setup === recommended.setup ? '（推奨）' : ''}: 表示の推奨と、採用で書かれる値`);
    }
  }
});

test('三角網の選び方: 採用の差し込みと推定パネルは、ready かつ清書済みの三角網だけを使う規則を共有する', async () => {
  assert.equal(tinForViewpointRecommendation({ status: 'ready', tin: 'T' }, false), 'T');
  assert.equal(tinForViewpointRecommendation({ status: 'ready', tin: 'T' }, true), undefined, '清書の前');
  assert.equal(tinForViewpointRecommendation({ status: 'stale', tin: 'T' }, false), undefined);
  assert.equal(tinForViewpointRecommendation(undefined, false), undefined);
  const state = await source('src/composables/useLayerTransformState.ts');
  assert.match(state, /tin: tinForViewpointRecommendation\(volatile\.get\(entry\.layerId\), unfinished\),/);
  const mapEdit = await source('src/views/MapEdit.vue');
  assert.match(mapEdit, /tinForViewpointRecommendation\(model\.getTinState\(layer\.layerId\), incrementalOrigins\.has\(layer\.layerId\)\)/);
  assert.match(mapEdit, /\.filter\(\(layer\) => layer\.layerId !== editingId\)/);
});

test('静的: 推奨は採用の 2 つのボタンのそばに出し、見た目の比較には出さない。ほかの層の推奨は計算するときだけ求める（11 言語）', async () => {
  const panel = await source('src/components/mapedit/CrsEstimationPanel.vue');
  assert.match(panel, /\? \{ candidate: recommendedPlan\.value\.selection\.selected, setup: recommendedPlan\.value\.selection\.setup \}/);
  assert.match(panel, /targets\.push\(\{ candidate: manual\.value\.selected, setup: manual\.value\.setup \}\)/);
  assert.match(panel, /data-testid="crs-recommended-viewpoint-recommendation"/);
  assert.match(panel, /data-testid="crs-manual-viewpoint-recommendation"/);
  const preview = panel.match(/<div class="d-flex flex-column gap-2" data-testid="crs-panel-preview">[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/)?.[0] ?? '';
  assert.equal(preview.includes('viewpoint-recommendation'), false, '見た目の比較の欄には推奨を出さない');
  assert.match(panel, /const token = previewGuard\.next\(\);\s*const mode = previewMode\.value;/, '依頼の番号は watch の先頭');
  assert.equal(panel.includes('resolveTinBuildOptions'), false, '三角網の作り方は crsPreviewTin.ts の 1 か所');
  assert.equal(panel.includes('editorComputeBackend.updateTin({'), false);
  assert.match(panel, /const recommendationCache = reactive\(new Map<string, ViewpointRecommendation \| null>\(\)\);/, '覚えるのはこの層の推奨だけ');
  assert.match(panel, /props\.computeOtherLayerModes\);/, 'ほかの層の推奨は印と世代の鍵で出し直す');
  assert.match(panel, /if \(stale\.value \|\| estimating\.value\) return;\s*recommendationCache\.set\(key, own \?\? null\);/);
  assert.match(panel, /const recommendationKeyAtStart = recommendationKeyFor\(candidate, mode\);\s*const built = await buildPreviewTin\(/, '鍵は await の前');
  assert.match(panel, /responseEpoch\.value \+= 1;\s*recommendationCache\.clear\(\);/);
  assert.match(panel, /crs_viewpoint_recommend_calculating/);
  const mapEdit = await source('src/views/MapEdit.vue');
  assert.match(mapEdit, /:compute-other-layer-modes="crsOtherLayerModes"\s*:other-layers-mark="crsOtherLayersMark"\s*:supplement-pairs="supplementPairsEnabled"/);
  assert.match(mapEdit, /const incrementalOrigins = reactive\(new Set<string>\(\)\);/, '清書で印が変わる');
  const keys = ['crs_viewpoint_recommend', 'crs_viewpoint_recommend_no_stats', 'crs_viewpoint_recommend_overwrite',
    'crs_viewpoint_recommend_failed', 'crs_viewpoint_recommend_blocked'];
  for (const lang of ['de', 'en', 'es', 'fr', 'id', 'ja', 'ko', 'th', 'vi', 'zh', 'zh-TW']) {
    const mapedit = JSON.parse(await source(`public/locales/${lang}/translation.json`)).mapedit;
    for (const key of keys) assert.equal(typeof mapedit[key], 'string', `${lang}.${key}`);
    assert.equal(typeof mapedit.crs_viewpoint_recommend_calculating, 'string', `${lang}.calculating`);
    for (const param of ['mode', 'rotationDeg', 'scalePercent', 'maxRotationDeg', 'maxScalePercent', 'constantMode']) {
      assert.match(mapedit.crs_viewpoint_recommend, new RegExp(`\\{\\{${param}\\}\\}`), `${lang}: ${param}`);
    }
    assert.match(mapedit.crs_viewpoint_recommend_blocked, /\{\{constantMode\}\}.*\{\{gridMode\}\}/, lang);
    assert.match(mapedit.crs_viewpoint_recommend_failed, /\{\{gridMode\}\}/, lang);
    assert.equal(/percentile|パーセンタイル|เปอร์เซ็นไทล์|標本点/i.test(mapedit.crs_viewpoint_recommend), false, lang);
  }
});

test('推定パネル: 形によって推奨が分かれる地図で、表示の推奨が採用で書かれる値と同じ（形の取り違えを検出できる）', async () => {
  // 曲げた地図: A（ワールドファイル）は一様なので固定、C（三角網）はグリッド
  const selected = { ...candidateOf(220), name: 'EPSG:6674', coreCompatible: true, rawWorldFile: planeWorldFile,
    score: 0.01, rmsMeters: 1, unit: { name: 'metre', metresPerUnit: 1 }, qualityGate: 'adoptable' };
  const layer = layerOf('legacyV2', { warp: 220 });
  const context = { ...mainContext, crs: planeVi };
  const shown = {};
  const written = {};
  for (const setup of ['A', 'C']) {
    shown[setup] = panelViewpointRecommendation(await viewpointRecommendationForCandidate(setup, selected, context, updateTin), []).mode;
    const { model, document } = adoptionHarness(structuredClone(layer), undefined);
    assert.equal((await model.startAdoption('main', manualSelection(selected, setup))).status, 'adopted', setup);
    written[setup] = document.viewpointMode;
  }
  assert.deepEqual(shown, written, '表示と書かれる値');
  assert.deepEqual([shown.A, shown.C], ['constant', 'grid'], '形で分かれるデータ');
  // 形を取り違えると食い違う（A の表示と C の採用）
  assert.notEqual(shown.A, written.C);
});

test('推定パネル: ほかの層が未清書から清書済みになると、印が変わり、表示の推奨が採用の値と同じ「固定」に変わる', async () => {
  const layers = [mainLayer(), subLayer()];
  const tins = await seededTins(...layers);
  const other = { layer: layers[1], tin: tins.get('sub:1').tin };
  const ownRecommendation = await panelRecommendation('C');
  const marksOf = (finalized) => [tinForViewpointRecommendation({ status: 'ready', tin: other.tin }, !finalized)];
  const modesOf = (finalized) => [recommendedViewpointModeFor(other.layer, marksOf(finalized)[0])];
  const before = otherLayersMarkKey(marksOf(false));
  const after = otherLayersMarkKey(marksOf(true));
  assert.notEqual(before, after, '清書の済みで印が変わる（編集の世代は進まない）');
  assert.equal(otherLayersMarkKey(marksOf(true)), after, '同じ三角網なら同じ印');
  assert.equal(panelViewpointRecommendation(ownRecommendation, modesOf(false)).mode, 'grid', '未清書は、ほかの層を計算できずグリッド');
  const shownAfter = panelViewpointRecommendation(ownRecommendation, modesOf(true)).mode;
  assert.equal(shownAfter, 'constant');
  // 採用の差し込みが使う全層の規則（recommendedViewpointModeForMap）と同じ
  assert.equal(recommendedViewpointModeForMap([
    { layer: layerOf('C'), tin: await buildTin(layerOf('C')) }, { layer: other.layer, tin: marksOf(true)[0] },
  ]), shownAfter);
  // 三角網の参照が替わると、印も替わる
  assert.notEqual(otherLayersMarkKey([{}]), otherLayersMarkKey([{}]));
  assert.equal(otherLayersMarkKey([undefined, 'worldFile']), otherLayersMarkKey([undefined, 'worldFile']));
});

test('推定パネル: 補完点の切り替えは試しの三角網と推奨に渡り、鍵も変わる。ほかの層の推奨は印と世代の鍵が同じ間は計算し直さない', async () => {
  assert.deepEqual(previewBuildOptions({ ...mainContext, supplementPairs: false }), { ...buildOptions, supplementPairs: false });
  assert.equal(Object.hasOwn(previewBuildOptions(mainContext), 'supplementPairs'), false);
  assert.equal(candidatePreviewLayer('C', candidateOf(), { ...mainContext, supplementPairs: false }).buildOptions.supplementPairs, false);
  const seen = [];
  const spy = async (request, ...rest) => { seen.push(request.tinOptions.supplementPairs); return updateTin(request, ...rest); };
  for (const supplementPairs of [false, true]) {
    assert.equal((await buildPreviewTin('C', candidateOf(), { ...mainContext, supplementPairs }, spy)).status, 'ok');
  }
  assert.deepEqual(seen, [false, undefined], 'false のときだけ Tin へ渡る（採用の側と同じ）');

  const memo = createKeyMemo();
  let calls = 0;
  const compute = () => { calls += 1; return calls; };
  assert.equal(memo.get('1|a', compute), 1);
  assert.equal(memo.get('1|a', compute), 1);
  assert.equal(calls, 1);
  assert.equal(memo.get('2|a', compute), 2, '世代が変わったとき');
  assert.equal(memo.get('2|b', compute), 3, '印が変わったとき');
});

test('推定パネル: 覚え書きの上限では、今表示している対象を残して古いものから消す', () => {
  const cache = new Map([['a', 1], ['b', 2], ['c', 3], ['d', 4]]);
  trimRecommendationCache(cache, new Set(['a', 'b']), 3);
  assert.deepEqual([...cache.keys()], ['a', 'b', 'd']);
  trimRecommendationCache(cache, new Set(['a', 'b']), 2);
  assert.deepEqual([...cache.keys()], ['a', 'b']);
});
