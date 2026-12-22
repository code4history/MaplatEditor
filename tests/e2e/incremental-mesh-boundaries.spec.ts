/**
 * 保存拒否の結果が、シリアライザ・ローダの境界まで届くこと（TinWorkerSession → histMap2Store → JSON → store2HistMap）。
 * 実ディスク保存・Electron の検証ではない。個々の幾何の条件は既存の Tin 試験に任せる。
 *
 * 実 fixture（通常清書が strict_error・局所網が strict の特例）を使い、拒否の注入だけを
 * 既存の createTin の継ぎ目で行う（通常清書が strict_error になる点は実データのまま）。
 */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import Tin from '@maplat/tin';
import { TinWorkerSession } from '../../src/workers/tinWorkerSession';
import { histMap2Store, store2HistMap } from '../../electron/utils/store_handler';
import { assertCompiledClose } from './helpers/incrementalMeshOracle';

const fixturePath = process.env.MAPLAT_INCREMENTAL_FIXTURE
  ?? path.resolve(import.meta.dirname, '../fixtures/incremental-mesh/tatebayashi-exception.json');
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function loadFixture() {
  const f = JSON.parse(readFileSync(fixturePath, 'utf8'));
  if (f.exception.compiled.strict_status !== 'strict' ||
      f.exception.compiled.meshOrigin !== 'incremental' ||
      f.exception.cleanCompiled.strict_status !== 'strict_error') {
    throw new Error('実 strict/strict_error fixture の前提が満たされない');
  }
  for (const name of ['applyEdits', 'restoreMesh', 'refreshBand', 'collectIncrementalEvidence']) {
    if (typeof (Tin.prototype as any)[name] !== 'function') throw new Error('Tin API が無い: ' + name);
  }
  return f;
}

function requestOf(f: any) {
  return {
    layerKey: 'main', index: 0, gcps: clone(f.exception.gcps), edges: clone(f.exception.edges),
    bounds: [f.map.width, f.map.height], strict: 'strict' as const, vertex: f.map.vertexMode,
    incrementalEdits: true,
    tinOptions: clone(f.tinOptions),
  };
}

/**
 * E0（特例保存の状態）の局所網を、この試験の実行エンジンの中で作る。
 * Tin#restoreMesh は補助頂点の角度をビット一致で確かめるため、生成したエンジンと違う
 * エンジンでは compiled から戻せない（fixture は Electron の V8 で生成、この部品試験は
 * Playwright の Node で動く）。fixture の編集の再生は入力だけを使うので、どのエンジンでも同じ状態になる。
 */
async function buildExceptionMesh(session: TinWorkerSession, f: any) {
  const initialRequest = {
    layerKey: 'main', index: 0, gcps: clone(f.initial.gcps), edges: clone(f.initial.edges),
    bounds: [f.map.width, f.map.height], strict: 'strict' as const, vertex: f.map.vertexMode,
    incrementalEdits: true, tinOptions: clone(f.tinOptions),
  };
  const built = await session.rebuild(initialRequest);
  expect(built.stamp, '初期の網が作れること').toBeTruthy();
  let stamp = built.stamp!;
  for (const step of f.replay.steps as any[]) {
    const applied = await session.applyEdits({
      layerKey: 'main', edits: [clone(step.edit)], base: stamp, index: 0,
    });
    expect(applied.status, `再生 ${step.step} が局所更新で済むこと`).toBe('patched');
    if (applied.status !== 'patched') throw new Error(`replay step ${step.step} failed`);
    stamp = applied.stamp!;
  }
  return stamp;
}

async function serializeReload(f: any, request: any, value: any) {
  const map = { ...clone(f.map), mapID: 'boundary-contract',
    gcps: clone(request.gcps), edges: clone(request.edges), sub_maps: [] };
  const stored = await histMap2Store(map as any, [value]);
  const diskEncoding = JSON.parse(JSON.stringify(stored));
  const [loaded, tins] = await store2HistMap(diskEncoding, true);
  return { stored: diskEncoding, loaded, tins };
}

test.describe('実特例の網: 拒否が保存される形まで届く', () => {
  test.setTimeout(120_000);
  for (const failure of ['noEvidence', 'evidenceFailed'] as const) {
    test(failure + ': 拒否された局所網を strict として保存しない', async () => {
      const f = loadFixture();
      let injected = false;
      class BoundaryProbeTin extends Tin {
        override refreshBand() {
          if (failure === 'noEvidence') { injected = true; return undefined; }
          return super.refreshBand();
        }
        override collectIncrementalEvidence(rebuild?: any) {
          const real = super.collectIncrementalEvidence(rebuild);
          if (failure === 'evidenceFailed') {
            expect(real.eligible, '実 fixture がこの境界まで届くこと').toBe(true);
            injected = true;
            return { ...real, eligible: false, failed: ['sweepKinks'] as any,
              sweepKinks: 1, compiled: undefined };
          }
          return real;
        }
      }
      // 受け付けの失敗だけを注入する。全部組み直しは実データで strict_error になる
      const session = new TinWorkerSession({ createTin: (o) => new BoundaryProbeTin(o) });
      const request = requestOf(f);
      try {
        const stamp = await buildExceptionMesh(session, f);
        const done = await session.finalize({ request, base: stamp });
        expect(injected).toBe(true);
        expect(done.decision.source).toBe('rebuild');
        expect(done.decision.reason).toBe(failure);
        // fixture は Electron の V8 で生成し、この試験の組み直しは Playwright の Node で動く。
        // 角度（vertices_params）の最下位ビットが揺れるので、数値は許容幅で比べる
        assertCompiledClose(done.result[1], f.exception.cleanCompiled, { label: 'rebuild result' });
        const result = await serializeReload(f, request, done.result[1]);
        expect(result.stored.compiled.strict_status).toBe('strict_error');
        expect(result.stored.compiled.meshOrigin).toBeUndefined();
        assertCompiledClose(result.tins[0], f.exception.cleanCompiled, { label: 'serialized' });
        expect(result.loaded.gcps).toEqual(request.gcps);
        expect(session.peekTin('main')).toBeUndefined();
        expect(session.stampOf('main')).toBeUndefined();
      } finally { await session.dispose(); }
    });
  }

  test('対応しない revision: 古い strict な網が今の出力に混ざらない', async () => {
    const f = loadFixture(), request = requestOf(f);
    const session = new TinWorkerSession();
    try {
      const stamp = await buildExceptionMesh(session, f);
      const oldTin = session.peekTin('main');
      const done = await session.finalize({ request,
        base: { ...stamp, revision: stamp.revision + 1 } });
      expect(done.decision).toEqual({ source: 'rebuild', reason: 'meshMismatch' });
      const result = await serializeReload(f, request, done.result[1]);
      assertCompiledClose(result.tins[0], f.exception.cleanCompiled, { label: 'serialized' });
      expect(result.stored.compiled.meshOrigin).toBeUndefined();
      // 証拠が無いときと違い、対応しない依頼では持っている網を変えない
      expect(session.peekTin('main')).toBe(oldTin);
      expect(session.stampOf('main')).toEqual(stamp);
    } finally { await session.dispose(); }
  });

  test('不正な入力: 入力のエラーを保存し、無関係な古い compiled を残さない', async () => {
    const f = loadFixture(), seed = requestOf(f);
    const session = new TinWorkerSession();
    try {
      const stamp = await buildExceptionMesh(session, f);
      const request = { ...seed, gcps: seed.gcps.slice(0, 2), edges: [] };
      const done = await session.finalize({ request, base: stamp });
      expect(done.decision).toEqual({ source: 'rebuild', reason: 'rebuildFailed' });
      expect(done.result[1]).toBe('tooLessGcps');
      const stored = await histMap2Store({ ...f.map, gcps: request.gcps, edges: [], sub_maps: [] } as any,
        [done.result[1]]);
      expect(stored.compiled).toBeUndefined();
      expect(stored.gcps).toEqual(request.gcps);
      expect(stored.edges).toEqual([]);
    } finally { await session.dispose(); }
  });
});
