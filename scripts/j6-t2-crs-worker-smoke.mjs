import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from '@playwright/test';
import proj4 from 'proj4';
import { worldFileToCrs } from '@maplat/transform';
import { MAX_ESTIMATION_GCPS } from '../src/types/crsEstimation.ts';
import { createCandidateTransformer, listProjectedCrsFromProjWasm } from '@c4h/atlas';
import { crsToLonLat, geodesicDistanceMeters, lonLatToCrs } from '../src/utils/crsProjection.ts';
import { prepareCrsAdoption } from '../src/utils/crsAdoption.ts';
import { CrsEstimationService } from '../electron/services/CrsEstimationService.ts';
import { describeCandidate, estimate, toCenteredWorldFile } from '../electron/workers/crsEstimationProcess.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const rawWorldFile = { xScale: 2, xSkew: 3, xOrigin: 100, ySkew: 5, yScale: -7, yOrigin: 200 };
const worldFile = toCenteredWorldFile(rawWorldFile);
const pixel = [11, 13];
assert.deepEqual(worldFileToCrs(worldFile, pixel), [161, 164]);
assert.notDeepEqual(worldFileToCrs(toCenteredWorldFile(worldFile), pixel), [161, 164]);
assert.equal(rawWorldFile.xOrigin, 100);
assert.equal(rawWorldFile.yOrigin, 200);
assert.throws(() => toCenteredWorldFile({ ...rawWorldFile, yScale: 10 }));
assert.throws(() => toCenteredWorldFile({ ...rawWorldFile, xOrigin: Infinity }));
assert.throws(() => toCenteredWorldFile({ ...rawWorldFile, ySkew: 0, yScale: 0 }));

// Japan City Plans の格子: 「陸域だけ」でも候補に入り、採用した地図に書く定義で同じ座標になる
{
  const definition = describeCandidate({ id: 'UTJCP:ZONE-A', authority: 'UTJCP', code: 'ZONE-A', name: '試験用', proj4: '+proj=pipeline' });
  assert.equal(definition.coreCompatible, true);
  const truth = { xScale: 2.6, xSkew: 0, xOrigin: 690000, ySkew: 0, yScale: -2.6, yOrigin: 1420000 };
  const points = [[0, 0], [4000, 100], [200, 6000], [4200, 6500], [2000, 3000]];
  const japanCityPlan = points.map((point) => ({
    pixel: point, geo: crsToLonLat(worldFileToCrs(toCenteredWorldFile(truth), point), definition.crs),
  }));
  const result = await estimate({ type: 'estimate', requestId: 'jcp', input: { gcps: japanCityPlan, onshoreOnly: true } }, new AbortController().signal);
  const grid = result.ranked.find(({ id }) => id === 'UTJCP:ZONE-A');
  assert.ok(grid?.coreCompatible && grid.score < 1e-5, JSON.stringify(grid));
  const only = await estimate({ type: 'estimate', requestId: 'jcp-1', candidateId: 'UTJCP:ZONE-A', input: { gcps: japanCityPlan } }, new AbortController().signal);
  for (const [index, { geo }] of only.selected.gcpsNew.entries()) {
    const expected = lonLatToCrs(japanCityPlan[index].geo, only.selected.crs);
    assert.ok(Math.hypot(geo[0] - expected[0], geo[1] - expected[1]) < 0.05, `${index}: ${geo} / ${expected}`);
  }
  // 帯の四隅と中央で、表示に使う定義が元の PROJ の定義と合う（proj4js の測地系の計算が変わったら気づく）
  for (const [id, west] of [['UTJCP:ZONE-A', 139], ['UTJCP:ZONE-B', 131], ['UTJCP:ZONE-C', 123]]) {
    const corners = [[west, 24], [west + 8, 24], [west, 46], [west + 8, 46], [west + 4, 35]];
    const rows = (await listProjectedCrsFromProjWasm({
      extent: { west: west + 3.9, east: west + 4.1, south: 35, north: 36 }, area: 'Japan City Plans', includeCustomProjections: true,
    })).filter((row) => row.id === id);
    const { points: truth, unit } = await createCandidateTransformer(rows)(id, corners, { kind: 'lonlat_deg', axisOrder: 'lon-lat' });
    const { crs } = describeCandidate({ id, authority: 'UTJCP', code: id.slice('UTJCP:'.length), name: '試験用', proj4: '+proj=pipeline' });
    corners.forEach((lonLat, index) => {
      const projected = lonLatToCrs(lonLat, crs);
      const forward = Math.hypot(projected[0] - truth[index][0], projected[1] - truth[index][1]) * unit.metresPerUnit;
      const back = geodesicDistanceMeters(lonLat, crsToLonLat(truth[index], crs));
      assert.ok(forward < 0.05 && back < 0.2, `${id} ${lonLat}: ${forward} / ${back}`);
    });
  }
  // 採用（座標の突き合わせ 1 m 以内）まで通る。B 帯・C 帯も同じ
  for (const [id, longitude] of [['UTJCP:ZONE-A', 141], ['UTJCP:ZONE-B', 135.2], ['UTJCP:ZONE-C', 130.4]]) {
    const layerGcps = [[0, 0], [0.1, 0], [0, 0.1], [0.1, 0.1]].map(([x, y], index) => [
      [1000 * x * 10 + index, 1000 - 1000 * y * 10], proj4('EPSG:4326', 'EPSG:3857', [longitude + x, 33.5 + y]),
    ]);
    const { selected } = await estimate({ type: 'estimate', requestId: id, candidateId: id, input: {
      gcps: layerGcps.map(([point, geo]) => ({ pixel: point, geo: crsToLonLat(geo, undefined) })),
    } }, new AbortController().signal);
    const layer = { layerId: 'main', intent: { setup: 'legacyV2' }, buildOptions: { strictMode: 'strict', vertexMode: 'plain' }, gcps: layerGcps, edges: [] };
    const adopted = await prepareCrsAdoption(layer, { selected, setup: 'B' }, new AbortController().signal);
    assert.equal(adopted.intent.crs.code, id.slice('UTJCP:'.length));
  }

}

const esri = { id: 'ESRI:102012', authority: 'ESRI', code: '102012', name: '試験用' };
const definition = '+proj=utm +zone=53 +datum=WGS84 +units=m';
const compatible = describeCandidate({ ...esri, proj4: definition + ' +axis=enu' });
assert.equal(compatible.coreCompatible, true);
assert.deepEqual(compatible.crs, { authority: 'ESRI', code: '102012', proj4: definition });
for (const proj4 of ['', '+proj=pipeline', definition + '+axis=neu', definition + '+nadgrids=a.gsb',
  definition + '+geoidgrids=a.gtx', '+proj=hgridshift', '+proj=vgridshift', '+proj=unknown']) {
  assert.equal(describeCandidate({ ...esri, proj4 }).coreCompatible, false, proj4);
}
assert.equal(describeCandidate({ ...esri, proj4: definition + '+nadgrids=@null' }).coreCompatible, true);

const gcps = [[10, 20], [220, 20], [10, 180], [220, 180]].map(([x, y]) => ({
  pixel: [x, y],
  geo: proj4('EPSG:3857', 'EPSG:4326', [15100000 + 13 * x + 4 * y, 4160000 + 4 * x - 13 * y]),
}));
const input = { gcps };

class TestChild extends EventEmitter {
  sent = [];
  killed = 0;
  alive = true;
  constructor({ killResult = true, exitAfterMs = 0 } = {}) {
    super();
    this.killResult = killResult;
    this.exitAfterMs = exitAfterMs;
  }
  postMessage(message) { this.sent.push(message); }
  kill() {
    this.killed += 1;
    if (this.exitAfterMs !== null) setTimeout(() => this.exit(), this.exitAfterMs);
    return this.killResult;
  }
  exit() {
    if (!this.alive) return;
    this.alive = false;
    this.emit('exit', 0);
  }
  reply(result) { this.emit('message', result); }
}

async function waitForChildCount(children, count) {
  const deadline = Date.now() + 500;
  while (children.length < count && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.equal(children.length, count, `${count} 個目の子プロセスが起動する`);
}

const children = [];
const service = new CrsEstimationService(() => {
  const child = new TestChild();
  children.push(child);
  return child;
}, { overallTimeoutMs: 100, cancelGraceMs: 10, idleTtlMs: 20 });
try {
  assert.equal(children.length, 0);
  assert.equal((await service.estimate({ gcps: Array(MAX_ESTIMATION_GCPS + 1).fill(gcps[0]) })).failureReason, 'too_many_gcps');
  assert.equal((await service.estimate({ gcps: [...gcps, { pixel: [0, NaN], geo: [135, 35] }] })).failureReason, 'invalid_input');
  assert.equal(children.length, 0);

  const pending = service.estimate(input);
  const [first] = children;
  const [{ requestId }] = first.sent;
  assert.equal((await service.estimate(input)).failureReason, 'busy');
  assert.equal(service.cancel('古い要求'), false);
  first.reply({ type: 'result', status: 'failed', requestId: '古い要求', failureReason: 'worker_error' });
  await Promise.resolve();
  assert.equal(service.cancel(requestId), true, '古い応答を受けても現在の要求を終了しない');
  assert.equal((await pending).status, 'canceled');
  assert.equal(first.killed, 1);

  const timedOut = service.estimate(input);
  await waitForChildCount(children, 2);
  const second = children[1];
  assert.equal((await timedOut).failureReason, 'timeout');
  assert.equal(second.sent[1].type, 'cancel');
  assert.equal(second.killed, 1);

  const crashed = service.estimate(input);
  await waitForChildCount(children, 3);
  const third = children[2];
  third.emit('exit', 9);
  assert.equal((await crashed).failureReason, 'worker_crashed');

  const canceled = service.estimate(input);
  await waitForChildCount(children, 4);
  const fourth = children[3];
  assert.equal(service.cancel(), true);
  fourth.reply({ type: 'result', status: 'canceled', requestId: fourth.sent[0].requestId });
  assert.equal((await canceled).status, 'canceled');

  const retried = service.estimate(input);
  await waitForChildCount(children, 5);
  const fifth = children[4];
  third.emit('exit', 9);
  fifth.reply({ type: 'result', status: 'insufficient', requestId: fifth.sent[0].requestId });
  assert.equal((await retried).status, 'insufficient');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(fifth.killed, 1, 'アイドル期限で子プロセスを破棄する');
} finally {
  service.dispose();
}

for (const scenario of [
  { label: 'kill が false', killResult: false, exitAfterMs: null, shouldRestart: false },
  { label: 'kill が true でも exit なし', killResult: true, exitAfterMs: null, shouldRestart: false },
  { label: '遅れて exit', killResult: true, exitAfterMs: 10, shouldRestart: true },
]) {
  const stoppedChildren = [];
  const guardedService = new CrsEstimationService(() => {
    const child = new TestChild(scenario);
    stoppedChildren.push(child);
    assert.ok(stoppedChildren.filter(item => item.alive).length <= 1, `${scenario.label}: 生存子プロセスが重複しない`);
    return child;
  }, { overallTimeoutMs: 100, cancelGraceMs: 2, stopWaitMs: 30, idleTtlMs: 100 });
  try {
    const caller = guardedService.estimate(input);
    assert.equal(guardedService.cancel(), true);
    assert.equal((await caller).status, 'canceled', `${scenario.label}: 呼び出し元 Promise が確定する`);
    const next = guardedService.estimate(input);
    if (scenario.shouldRestart) {
      assert.equal(stoppedChildren.length, 1, `${scenario.label}: 終了確認前は次の子を作らない`);
      assert.equal(stoppedChildren[0].alive, true);
      await new Promise(resolve => setTimeout(resolve, 15));
      const resultPromise = next;
      assert.equal(stoppedChildren.length, 2, `${scenario.label}: exit 後に次の子を起動する`);
      assert.equal(stoppedChildren[0].alive, false);
      stoppedChildren[1].reply({ type: 'result', status: 'insufficient', requestId: stoppedChildren[1].sent[0].requestId });
      assert.equal((await resultPromise).status, 'insufficient', `${scenario.label}: 次の推定が通る`);
    } else {
      const result = await next;
      assert.equal(result.failureReason, 'worker_crashed', `${scenario.label}: 上限後に明示的な失敗を返す`);
      assert.equal(stoppedChildren.length, 1, `${scenario.label}: 終了未確認のまま次の子を作らない`);
      assert.equal(stoppedChildren[0].alive, true);
    }
    assert.ok(stoppedChildren.filter(item => item.alive).length <= 1, `${scenario.label}: 生存子プロセスが重複しない`);
  } finally {
    guardedService.dispose();
  }
}

const profile = await mkdtemp(join(root, 'node_modules/.j6-profile-'));
let application;
try {
  const env = { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  application = await electron.launch({
    args: [root, '--user-data-dir=' + profile],
    env,
    timeout: 30_000,
  });
  const page = await application.firstWindow();
  const servicePids = () => application.evaluate(({ app }) => app.getAppMetrics()
    .filter(metric => metric.name === 'Maplat CRS 推定').map(metric => metric.pid));
  assert.deepEqual(await servicePids(), []);
  const result = await page.evaluate(input => window.crs.estimate(input), input);
  assert.ok(result.selected, JSON.stringify(result));
  assert.ok(result.ranked.some(row => row.authority === 'EPSG' && row.code === '3857'));
  assert.equal(result.selected.coreCompatible, true);
  assert.equal(result.selected.gcpsNew.length, gcps.length);
  assert.equal((await servicePids()).length, 1);

  const alternative = result.ranked.find(row => row.id !== result.selected.id && row.coreCompatible);
  assert.ok(alternative, '互換性のある別の候補が必要');
  const single = await page.evaluate(input => window.crs.estimateCandidate(input), { ...input, candidateId: alternative.id });
  assert.ok(single.selected, JSON.stringify(single));
  assert.deepEqual(single.ranked.map(row => row.id), [alternative.id]);
  assert.equal(single.selected.id, alternative.id);
  assert.ok(single.selected.unit.name);
  assert.equal(single.selected.qualityGate, 'adoptable');
  for (const { selected } of [result, single]) {
    const { worldFile: centered, rawWorldFile: raw } = selected;
    assert.ok(centered.xScale * centered.yScale - centered.xSkew * centered.ySkew < 0);
    assert.equal(centered.xOrigin, raw.xOrigin + 0.5 * raw.xScale + 0.5 * raw.xSkew);
    assert.equal(centered.yOrigin, raw.yOrigin + 0.5 * raw.ySkew + 0.5 * raw.yScale);
  }
  const [pid] = await servicePids();
  await application.evaluate(({ app }, pid) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      app.off('child-process-gone', onGone);
      reject(new Error('CRS 推定の子プロセスが終了しませんでした'));
    }, 5_000);
    const onGone = (_event, details) => {
      if (details.name !== 'Maplat CRS 推定') return;
      clearTimeout(timer);
      app.off('child-process-gone', onGone);
      resolve();
    };
    app.on('child-process-gone', onGone);
    process.kill(pid, 'SIGTERM');
  }), pid);
  const recovered = await page.evaluate(input => window.crs.estimate(input), input);
  assert.ok(recovered.selected, JSON.stringify(recovered));
  assert.ok(!(await servicePids()).includes(pid));
} finally {
  if (application) {
    const child = application.process();
    const forceQuit = setTimeout(() => child.kill('SIGKILL'), 5_000);
    try {
      await application.close();
      if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    } finally {
      clearTimeout(forceQuit);
    }
  }
  await rm(profile, { recursive: true, force: true });
}
console.log('CRS 推定ワーカーの IPC・半画素換算・異常終了からの復旧を確認');
process.exit(0); // 推定の本体が使う PROJ の worker が残り、自然には終わらない
