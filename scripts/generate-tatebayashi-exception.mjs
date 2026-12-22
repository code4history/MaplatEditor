/**
 * 館林 fixture（特例保存の結合試験の入力）を生成する。
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron scripts/generate-tatebayashi-exception.mjs \
 *     [--tin-dir PATH] [--out PATH] [--expected-tin-sha SHA] [--expected-edits N]
 *
 * **Electron の Node で生成すること。** 三角網の補助頂点の扇形の角度（vertices_params）は
 * Math.atan2 で作り、その値は JS エンジンの V8 の版で最下位ビットが変わりうる。
 * Tin#restoreMesh はその角度をビット一致で確かめるため、Node（standalone）で作った compiled は
 * アプリ（Electron の V8）で restore できず、局所網を戻せずに全部組み直しへ落ちる
 * （2026-12 の結合試験で実測。通常の使い方〔同じアプリで保存と再読込〕では踏まない）。
 * ELECTRON_RUN_AS_NODE=1 の electron はアプリと同じ V8 を使うので、生成物はアプリとビット一致する。
 * manifest に実行エンジンと atan2 の指紋を記録する。
 *
 * - 使うのは MaplatTin の既存 fixture（tests/maps/tatebayashi_kaei_jokamachi.json）と
 *   tests/incremental/fixtures.ts の mapOptions、乱数 seed=1 の 90 編集の再生と、その後の 1 編集だけ。数値を作り直さない。
 * - 特例の場面は「局所更新は strict だが、清書の全部組み直しは strict_error」。清書は、アプリと同じく Tin の既定で
 *   組む。Tin は、全部組み直しが交差の残る strict_error のときに辺の反転の探索（strictFlipSearch。既定で入）を
 *   試すので、その探索でも strict に届かない入力でなければ、特例の場面にならない。
 *   seed=1 の 90 編集の状態は、探索が無ければ strict_error で、探索があれば strict に届く。そこから 1 点を
 *   少し動かして、探索でも届かなくなる最初の候補を選ぶ（下の「E0 の続き」）。
 *   アプリの動きと食い違うので、strictFlipSearch を切って場面を作らないこと。
 * - 生成物（tatebayashi-exception.json）は tests/fixtures/incremental-mesh/ に置き、
 *   tests/e2e/incremental-mesh-*.spec.ts が MAPLAT_INCREMENTAL_FIXTURE の代わりに既定で読む。
 * - 生成は MaplatTin の checkout（tests/ を含むもの）を必要とする。--tin-dir の既定は
 *   node_modules/@maplat/tin の実体（CI では scripts/ci/link-upstreams.mjs がつないだ checkout）。
 *   npm から入れた @maplat/tin には tests/ が無いので、そのときは --tin-dir で checkout を指す。
 * - 出力先は Tin の checkout の外に限る（checkout を汚さない）。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  return i < 0 ? fallback : args[i + 1];
}
assert(Number(process.versions.node.split('.')[0]) >= 24, 'Node 24 以上で実行する（既存 fixtures.ts の type-only import のため）');
if (!process.versions.electron) {
  console.warn('注意: Electron の Node ではない。vertices_params がアプリとビット一致しないため、' +
    'ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron で実行すること（冒頭の注記を参照）');
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function defaultTinDir() {
  // link-upstreams がつなぐ checkout は node_modules/@maplat/tin の実体（symlink 先）。
  // npm の版には tests/ が無いので、そこでは使える --tin-dir を要求する。
  const linked = resolve(repoRoot, 'node_modules', '@maplat', 'tin');
  if (existsSync(linked)) return realpathSync(linked);
  return null;
}

const tinDirArg = arg('--tin-dir');
const tinDir = tinDirArg ? resolve(tinDirArg) : defaultTinDir();
assert(tinDir, '--tin-dir で MaplatTin の checkout（tests/ を含むもの）を指定する');
const outArg = arg('--out');
const outFile = outArg ? resolve(outArg) : resolve(repoRoot, 'tests/fixtures/incremental-mesh/tatebayashi-exception.json');
const relOut = relative(tinDir, outFile);
assert(relOut.startsWith('..') || isAbsolute(relOut), '--out は Tin の checkout の外に置く');
const expectedTinSha = arg('--expected-tin-sha', '');
// 特例の状態が現れるまでの編集の数。Tin の組み方が変わると動く（つぶれた三角形の最終判定が入る前は 40・
// 辺の反転の探索が入る前は 90・今は、その 90 に、探索でも届かなくする 1 編集を足した 91）。
// 変わったら、黙って違うケースを使わずに、再生の中身を確かめてからこの値を直す
const expectedEdits = Number(arg('--expected-edits', '91'));
const moduleFile = resolve(tinDir, arg('--tin-module', 'dist/maplat_tin.js'));
const fixtureFile = resolve(tinDir, 'tests/maps/tatebayashi_kaei_jokamachi.json');
const helperFile = resolve(tinDir, 'tests/incremental/fixtures.ts');
for (const file of [moduleFile, fixtureFile, helperFile]) {
  assert(existsSync(file), `${file} が無い。MaplatTin の checkout（build 済み）が必要`);
}

let actualTinSha = null;
try {
  actualTinSha = execFileSync('git', ['-C', tinDir, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch { /* source snapshot（git 外） */ }
if (expectedTinSha) {
  assert.equal(actualTinSha, expectedTinSha, 'checkout が想定と違う。中身を確かめてから期待の SHA を更新する');
}

const { Tin } = await import(pathToFileURL(moduleFile).href);
const { mapOptions } = await import(pathToFileURL(helperFile).href);
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const clone = (value) => JSON.parse(JSON.stringify(value));

// MaplatEditor の CRS 指定の C 経路（TIN + 扇形外挿）に合わせる。crs が無いと legacy V2 へ進む
const tinOptions = { useV2Algorithm: false, outerTransform: 'extrapolate', strictMode: 'strict', vertexMode: 'plain', yaxisMode: 'invert' };
const options = mapOptions('tatebayashi_kaei_jokamachi', 'strict', tinOptions);
// Tin の作り方は、アプリの worker（src/workers/tinWorkerSession.ts の buildTin・restore）と同じにする:
// 局所更新の網は incremental・incrementalBand を入れ、清書は入れない。それ以外は Tin の既定のまま。
// `incrementalRebuild`（組み直しの繰り返しの置き換え）と `strictFlipSearch`（辺の反転の探索）を、ここだけ切らないこと。Tin の既定が入になってから、
// 切って作った清書は、アプリの清書と三角形の集合は同じでも並びが違い、compiled の全体の一致で比べる試験が
// 落ちる（アプリは既定のまま組む）。
const newLive = () => new Tin({ ...clone(options), incremental: true, incrementalBand: true });

function random(seed) {
  let state = seed >>> 0;
  return () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}
function externalPoints(points, follow) {
  return points.map(([f, b]) => [[...f], [b[0], follow ? -b[1] : b[1]]]);
}
function inputsOf(tin) {
  assert(tin.incrementalMesh, '局所更新の網が残っていること');
  const input = tin.incrementalMesh.inputs();
  return { gcps: externalPoints(input.points, tin.yaxisMode === 'follow'), edges: clone(input.edges) };
}
function cleanBuild(tin) {
  const input = tin.incrementalMesh.inputs();
  const other = new Tin({ ...clone(options), points: undefined, edges: undefined, incremental: false, incrementalBand: false });
  // inputs() は内部座標。そのまま渡して follow の二重反転を避ける
  other.points = clone(input.points);
  other.setEdges(clone(input.edges));
  other.updateTin();
  return other;
}
function reopen(compiled) {
  const tin = newLive();
  const gcps = externalPoints(compiled.points, compiled.yaxisMode === 'follow');
  assert.deepEqual(tin.restoreMesh(clone(compiled), { points: gcps, edges: clone(compiled.edges ?? []) }), { ok: true });
  assert.equal(tin.strict_status, 'strict');
  return tin;
}
function evidenceOnly(evidence) {
  const { compiled: omitted, ...rest } = evidence;
  return clone(rest);
}
function exceptionalFinalize(tin) {
  const clean = cleanBuild(tin);
  assert.equal(clean.strict_status, 'strict_error', 'fixture は strict_error の特例でなければならない（loose ではない）');
  const bandPatch = tin.refreshBand();
  assert(bandPatch && bandPatch.mode === 'local' && bandPatch.strict_status === 'strict' && bandPatch.boundaryStale === false);
  const evidence = tin.collectIncrementalEvidence({ status: clean.strict_status, kinks: clean.getCompiled().kinks_points?.length ?? 0 });
  assert.equal(evidence.eligible, true, JSON.stringify(evidence.failed));
  assert.equal(evidence.compiled.meshOrigin, 'incremental');
  return { compiled: clone(evidence.compiled), evidence: evidenceOnly(evidence), cleanCompiled: clone(clean.getCompiled()), bandPatch: clone(bandPatch), ...inputsOf(tin) };
}
function canonical(compiled) {
  const c = clone(compiled);
  delete c.weight_buffer;
  const sortObject = (v) => Array.isArray(v) ? v.map(sortObject) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortObject(v[k])])) : v;
  c.tins_points = c.tins_points.map(plane => plane.map(t => t.map(v => typeof v + ':' + String(v)).sort()).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  return JSON.stringify(sortObject(c));
}
function applyPhase(tin, edit) {
  const patch = tin.applyEdits([clone(edit)], tin.revision);
  assert.equal(patch.mode, 'local');
  assert.equal(patch.strict_status, 'strict');
  const rawCompiled = clone(tin.getCompiled());
  return { edit: clone(edit), patch: clone(patch), rawCompiled, ...exceptionalFinalize(tin) };
}

// ---- E0: seed=1 の編集の再生で、清書が素直には strict にならない状態を作る（今の Tin では 90 編集） ----
// 「素直には strict にならない」= 清書が strict_error か、辺の反転の探索を使って strict に届いた
const tin = newLive();
tin.updateTin();
assert.equal(tin.strict_status, 'strict');
const initial = { ...inputsOf(tin), compiled: clone(tin.getCompiled()) };
const rnd = random(1);
const xs = options.points.map(([f]) => f[0]);
const ys = options.points.map(([f]) => f[1]);
const span = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
const steps = [];
let hardClean;
for (let n = 0; n < 400 && !hardClean; n++) {
  const input = tin.incrementalMesh.inputs();
  const pointIndex = Math.floor(rnd() * input.points.length);
  const [before] = input.points[pointIndex];
  const distance = span * 0.002 * (0.2 + rnd());
  const angle = rnd() * 2 * Math.PI;
  const after = [before[0] + distance * Math.cos(angle), before[1] + distance * Math.sin(angle)];
  const edit = { type: 'movePoint', id: input.pointIds[pointIndex], forw: after };
  const patch = tin.applyEdits([edit]);
  assert.equal(patch.strict_status, 'strict', '再生中に strict を外れた（特例の状態になる前）');
  assert(tin.incrementalMesh, '局所更新の網が残っていること');
  // 試験が読むのは step と edit だけ。全ステップに gcps（782 点）を展開しない
  steps.push({ step: n + 1, pointIndex, before: [...before], after, edit: clone(edit) });
  if (steps.length % 10 === 0) {
    const other = cleanBuild(tin);
    if (other.strict_status !== 'strict' || other.rebuildDiagnostics?.flipSearch) hardClean = other;
  }
}
assert(hardClean, '400 ステップ以内に、清書が素直には strict にならない状態が現れない');

// ---- E0 の続き: 清書が探索で strict に届いたときは、探索でも届かなくなる 1 編集を足す ----
// 候補は、局所更新の網と清書の網で三角形が食い違う所の対応点を、対角線の 0.05〜0.4% だけ 8 方向へ動かす編集。
// 番号の小さい点・小さい動き・方向の順に試し、「局所更新は strict のまま・清書は strict_error・帯を最新にできて
// 証拠に合格」の最初の候補を採る。候補の試しは、同じ編集を再生した別の網の写しで行う（本体の網を汚さない）
if (hardClean.strict_status === 'strict') {
  const probe = newLive();
  probe.updateTin();
  for (const { edit } of steps) assert.equal(probe.applyEdits([clone(edit)]).strict_status, 'strict');
  const probeBand = probe.refreshBand();
  assert(probeBand && probeBand.strict_status === 'strict', '候補を試す網の帯を最新にできない');
  const probeCompiled = clone(probe.getCompiled());
  const triangleKey = (triangle) => triangle.map(String).sort().join('_');
  const localTriangles = probeCompiled.tins_points[0];
  const cleanTriangles = hardClean.getCompiled().tins_points[0];
  const localKeys = new Set(localTriangles.map(triangleKey));
  const cleanKeys = new Set(cleanTriangles.map(triangleKey));
  const region = new Set();
  for (const triangle of localTriangles) if (!cleanKeys.has(triangleKey(triangle))) for (const v of triangle) if (typeof v === 'number') region.add(v);
  for (const triangle of cleanTriangles) if (!localKeys.has(triangleKey(triangle))) for (const v of triangle) if (typeof v === 'number') region.add(v);
  assert(region.size > 0, '局所更新の網と清書の網が食い違う所が無い');
  let extra;
  search: for (const pointIndex of [...region].sort((a, b) => a - b)) {
    for (const factor of [0.0005, 0.001, 0.002, 0.004]) {
      for (let direction = 0; direction < 8; direction++) {
        const trial = newLive();
        assert.deepEqual(trial.restoreMesh(clone(probeCompiled), { points: externalPoints(probeCompiled.points, probeCompiled.yaxisMode === 'follow'), edges: [] }), { ok: true });
        const input = trial.incrementalMesh.inputs();
        const [before] = input.points[pointIndex];
        const after = [before[0] + span * factor * Math.cos(direction * Math.PI / 4), before[1] + span * factor * Math.sin(direction * Math.PI / 4)];
        const edit = { type: 'movePoint', id: input.pointIds[pointIndex], forw: after };
        try {
          const patch = trial.applyEdits([clone(edit)], trial.revision);
          if (patch.mode !== 'local' || patch.strict_status !== 'strict') continue;
          exceptionalFinalize(trial);
        } catch { continue; /* この候補は特例の場面にならない。次へ */ }
        extra = { pointIndex, factor, direction, before: [...before], after, edit };
        break search;
      }
    }
  }
  assert(extra, '清書が辺の反転の探索でも strict に届かなくなる 1 編集が見つからない');
  const patch = tin.applyEdits([clone(extra.edit)]);
  assert.equal(patch.strict_status, 'strict');
  assert.equal(patch.mode, 'local');
  steps.push({ step: steps.length + 1, pointIndex: extra.pointIndex, before: extra.before, after: extra.after, edit: clone(extra.edit) });
  console.log(JSON.stringify({ hardCleanAt: steps.length - 1, flipSearch: hardClean.rebuildDiagnostics.flipSearch, region: [...region].sort((a, b) => a - b), extra: { pointIndex: extra.pointIndex, factor: extra.factor, direction: extra.direction } }));
}
assert.equal(steps.length, expectedEdits, '再生が変わった（依存の版を確かめる。違うケースを黙って使わない）');
// 清書は Tin の既定（辺の反転の探索が入っている）で組んでいる。それでも strict_error であること
const failingClean = cleanBuild(tin);
assert.equal(failingClean.strict_status, 'strict_error');
assert.equal(failingClean.rebuildDiagnostics?.flipSearch, undefined);
const exception = exceptionalFinalize(tin);
assert.deepEqual(reopen(exception.compiled).getCompiled(), exception.compiled);
const repeated = exceptionalFinalize(reopen(exception.compiled));
assert.equal(canonical(repeated.compiled), canonical(exception.compiled), '開き直して清書すると網が変わった');

// ---- E1/EU/ER: 紙面 X だけの編集（Undo/Redo で元に戻る）を選ぶ ----
let continuation;
const trialOrder = [];
const rnd5 = random(5);
for (let n = 0; n < 400; n++) {
  const i = Math.floor(rnd5() * exception.gcps.length);
  if (!trialOrder.includes(i)) trialOrder.push(i);
}
outer: for (const pointIndex of trialOrder) {
  const [before] = exception.gcps[pointIndex];
  for (const dx of [0.25, 0.1, 0.5, 1, 0.01]) {
    const current = reopen(exception.compiled);
    const model = current.incrementalMesh;
    if (!model.band()?.keeps(model, [{ vertex: model.gcps[pointIndex], gcp: true, counted: true }])) continue;
    const id = model.inputs().pointIds[pointIndex];
    const after = [before[0] + dx, before[1]];
    const edit = { type: 'movePoint', id, forw: after };
    const undoEdit = { type: 'movePoint', id, forw: [...before] };
    try {
      const move = applyPhase(current, edit);
      const undo = applyPhase(current, undoEdit);
      const redo = applyPhase(current, edit);
      if (canonical(undo.compiled) !== canonical(exception.compiled) || canonical(redo.compiled) !== canonical(move.compiled)) continue;
      // 重ねて出さない。raw 網・証拠・清書前の参照は phases の外に置かない
      continuation = {
        pointIndex, field: 'x', before: before[0], after: after[0],
        phases: { move, undo, redo },
      };
      break outer;
    } catch { /* この候補は元に戻らない。次へ */ }
  }
}
assert(continuation, '特例のまま逆操作できる紙面 X の編集が見つからない');

// ---- R: ER の清書後から、通常清書が strict へ回復する編集 ----
const recoveryBase = continuation.phases.redo.compiled;
let recovery;
const candidates = [...steps].reverse().flatMap(step => {
  const before = recoveryBase.points[step.pointIndex][0];
  return [
    { pointIndex: step.pointIndex, before, after: [step.before[0], before[1]], field: 'x' },
    { pointIndex: step.pointIndex, before, after: [...step.before], field: 'xy' },
  ];
});
for (const candidate of [...candidates.filter(c => c.field === 'x'), ...candidates.filter(c => c.field !== 'x')]) {
  const current = reopen(recoveryBase);
  const id = current.incrementalMesh.inputs().pointIds[candidate.pointIndex];
  const edit = { type: 'movePoint', id, forw: [...candidate.after] };
  try {
    const patch = current.applyEdits([edit], current.revision);
    if (patch.mode !== 'local' || patch.strict_status !== 'strict') continue;
    const clean = cleanBuild(current);
    if (clean.strict_status !== 'strict') continue;
    const cleanCompiled = clone(clean.getCompiled());
    assert.equal(cleanCompiled.meshOrigin, undefined);
    recovery = {
      base: 'continuation.phases.redo.compiled', method: candidate.field === 'x' ? 'single-paper-x' : 'single-paper-xy',
      edits: [{ ...candidate, before: [...candidate.before], edit }],
      patch: clone(patch), rawCompiled: clone(current.getCompiled()), compiled: cleanCompiled, cleanCompiled,
      gcps: inputsOf(current).gcps, edges: inputsOf(current).edges,
    };
    break;
  } catch { /* 有界の探索。全移動が回復するという主張ではない */ }
}
if (!recovery) {
  const current = reopen(recoveryBase);
  const input = current.incrementalMesh.inputs();
  const edits = initial.gcps.flatMap(([target], pointIndex) => {
    const before = recoveryBase.points[pointIndex][0];
    return before[0] === target[0] && before[1] === target[1] ? [] : [{ pointIndex, before: [...before], after: [...target], field: 'xy', edit: { type: 'movePoint', id: input.pointIds[pointIndex], forw: [...target] } }];
  });
  const patch = current.applyEdits(edits.map(x => x.edit), current.revision);
  assert.equal(patch.strict_status, 'strict');
  const clean = cleanBuild(current);
  assert.equal(clean.strict_status, 'strict');
  const cleanCompiled = clone(clean.getCompiled());
  recovery = {
    base: 'continuation.phases.redo.compiled', method: 'restore-original-inputs-as-one-real-edit-batch', edits,
    patch: clone(patch), rawCompiled: clone(current.getCompiled()), compiled: cleanCompiled, cleanCompiled, ...inputsOf(current),
  };
}

const transformFile = resolve(repoRoot, arg('--transform-module', 'node_modules/@maplat/transform/dist/maplat_transform.js'));
let transformHash = null;
try { transformHash = sha256(readFileSync(transformFile)); } catch { /* 記録だけ */ }
// 記録する道は、checkout と作業場所に依らない形（手元の絶対パスを残さない）
const relToTin = (file) => relative(tinDir, file).split('\\').join('/');
const relToRepo = (file) => relative(repoRoot, file).split('\\').join('/');

// 試験が読む項目だけを出力に載せる。同じ compiled や gcps を最上位と下位に重ねて書かない
const phaseOracle = (phase) => ({ compiled: phase.compiled, cleanCompiled: phase.cleanCompiled });

const artifact = {
  schemaVersion: 1,
  manifest: {
    generatedAt: new Date().toISOString(), node: process.versions.node,
    electron: process.versions.electron ?? null, v8: process.versions.v8 ?? null,
    // Math.atan2 の指紋。生成エンジンの V8 が変わると vertices_params の最下位ビットが変わる
    atan2Fingerprint: [Math.atan2(1, 2), Math.atan2(-3.5, 7.25), Math.atan2(6847 - 6000, 292.5 - 300)],
    actualTinSha, expectedTinSha: expectedTinSha || null,
    tinModuleFile: relToTin(moduleFile), tinModuleSha256: sha256(readFileSync(moduleFile)),
    fixtureFile: relToTin(fixtureFile), fixtureSha256: sha256(readFileSync(fixtureFile)),
    helperFile: relToTin(helperFile), helperSha256: sha256(readFileSync(helperFile)),
    transformModuleFile: relToRepo(transformFile), transformModuleSha256: transformHash,
    scope: 'Tin/Transform の fixture 生成と検算のみ。Electron・保存・ZIP・Maplat 表示の実行は含まない',
  },
  map: {
    width: options.wh[0], height: options.wh[1], crs: { epsg: 3857 },
    strictMode: 'strict', vertexMode: options.vertexMode ?? 'plain', yaxisMode: exception.compiled.yaxisMode ?? 'invert',
  },
  tinOptions,
  initial: { gcps: initial.gcps, edges: initial.edges },
  replay: { seed: 1, count: steps.length, span, steps: steps.map(({ step, edit }) => ({ step, edit })) },
  exception: {
    compiled: exception.compiled, evidence: exception.evidence,
    cleanCompiled: exception.cleanCompiled, gcps: exception.gcps, edges: exception.edges,
  },
  continuation: {
    pointIndex: continuation.pointIndex, field: continuation.field,
    before: continuation.before, after: continuation.after,
    phases: {
      move: phaseOracle(continuation.phases.move),
      undo: phaseOracle(continuation.phases.undo),
      redo: phaseOracle(continuation.phases.redo),
    },
  },
  recovery: {
    method: recovery.method,
    edits: recovery.edits.map(({ pointIndex, before, after, edit }) => ({ pointIndex, before, after, edit })),
    compiled: recovery.compiled, cleanCompiled: recovery.cleanCompiled,
  },
};
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, JSON.stringify(artifact));
console.log(JSON.stringify({
  outFile, replayCount: steps.length,
  exceptionStatus: exception.compiled.strict_status, cleanStatus: exception.cleanCompiled.strict_status,
  continuation: { pointIndex: continuation.pointIndex, before: continuation.before, after: continuation.after },
  recovery: { method: recovery.method, editCount: recovery.edits.length, first: recovery.edits[0] },
  manifest: artifact.manifest,
}, null, 2));
