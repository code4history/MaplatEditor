/**
 * 実 Maplat（同梱 viewer）から、保存した三角網と変換結果を読む。
 * プレビューの iframe と、書き出したアプリの両方で使える。
 * 観測する口は <maplat-ui> の app（MaplatAppElement）の先の本体だけを使い、
 * 状態を注入しない（網は保存・搬出されたものを読む）。
 */
import { expect, type Frame, type Page } from '@playwright/test';
import { waitViewerSplashHidden } from './viewerDom';
import {
  decodeMesh, topology, makeMeshProbes, type Pair, type CompiledMesh,
} from './incrementalMeshOracle';

type Scope = Frame | Page;
export type ViewerOracle = {
  mapID: string;
  strictStatus: string;
  points: unknown;
  edges: unknown;
  mesh: { forw: string[]; bakw: string[] };
  probes: { xy: Pair; merc: Pair; back: Pair }[];
};

function pair(value: number[] | false | undefined, label: string): Pair {
  if (!Array.isArray(value) || value.length < 2 ||
      !Number.isFinite(value[0]) || !Number.isFinite(value[1])) {
    throw new Error(label + ': 座標が有限でない・無い');
  }
  return [value[0], value[1]];
}

/** 実際に保存された網だけを渡す（無関係な全体再構築で代用しない） */
export function viewerOracle(
  mapID: string, compiled: CompiledMesh, probesXY = makeMeshProbes(compiled),
): ViewerOracle {
  if (!probesXY.length) throw new Error('probe 集合が空');
  const t = decodeMesh(compiled);
  if (t.strict_status !== 'strict') throw new Error('保存された strict な網が必要');
  return {
    mapID, strictStatus: t.strict_status,
    points: structuredClone(t.points), edges: structuredClone(t.edges ?? []),
    mesh: topology(t),
    probes: probesXY.map(xy => {
      const merc = pair(t.transform(xy, false), 'reference forward');
      const back = pair(t.transform(merc, true), 'reference backward');
      return { xy, merc, back };
    }),
  };
}

/** プレビュー iframe と、書き出したアプリのページの両方で動く */
export async function assertViewerMesh(
  scope: Scope, reference: ViewerOracle,
  tolerances = { merc: 1e-6, pixel: 1e-6 },
): Promise<void> {
  // host.ready の解決を await しない（解決しない場合に待機が終わらない）。対象の地図が
  // 表示中かを観測して待つ。地図が違うときだけ changeMap を 1 回頼む
  await scope.waitForFunction((mapID: string) => {
    const host = document.querySelector('maplat-ui') as any;
    const core = host?.app?.app;
    if (!core?.from) return false;
    if (core.from.mapID === mapID) return true;
    if (!core.__meshObservationChangeRequested) {
      core.__meshObservationChangeRequested = true;
      try { void core.changeMap(mapID); } catch { /* 下の poll が締め切る */ }
    }
    return false;
  }, reference.mapID, { timeout: 90_000 });
  await waitViewerSplashHidden(scope, 90_000);
  const actual = await scope.evaluate(async ({ mapID, probes }) => {
    const host = document.querySelector('maplat-ui') as any;
    const source = host?.app?.app?.from;
    if (!source || source.mapID !== mapID) throw new Error('対象の地図が表示されていない');
    const t = source.mapTransform?.getSurfaceTransform?.(0) ?? source.mapTransform?.getLayerTransform?.(0);
    if (!t) throw new Error('地図の変換面が無い');
    const triangleSet = (collection: any): string[] => {
      if (!collection?.features?.length) throw new Error('viewer の三角形が無い');
      return collection.features.map((feature: any) => {
        const ring = feature.geometry.coordinates[0];
        return JSON.stringify(['a', 'b', 'c'].map((key, i) => [
          feature.properties[key].index, ring[i], feature.properties[key].geom,
        ]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
      }).sort();
    };
    const samples = await Promise.all(probes.map(async probe => ({
      forward: await source.xy2MercAsync_specifyLayer(probe.xy, 0),
      // 期待するメルカトル座標は固定。互いに食い違う逆変換 2 つを合格させない
      backward: await source.merc2XyAsync_specifyLayer(probe.merc, 0),
    })));
    return {
      mapID: source.mapID, strictStatus: t.strict_status,
      points: t.points, edges: t.edges ?? [],
      mesh: { forw: triangleSet(t.tins?.forw), bakw: triangleSet(t.tins?.bakw) },
      samples,
    };
  }, { mapID: reference.mapID, probes: reference.probes });
  expect(actual.mapID).toBe(reference.mapID);
  expect(actual.strictStatus).toBe('strict');
  expect(actual.points).toEqual(reference.points);
  expect(actual.edges).toEqual(reference.edges);
  expect(actual.mesh).toEqual(reference.mesh);
  expect(actual.samples).toHaveLength(reference.probes.length);
  // probe は 1 点ずつ expect すると件数が多くて遅い。最大差と件数を集めて一括で確かめる
  let maxForward = 0, maxInverse = 0, maxRoundtrip = 0, nonFinite = 0;
  for (let i = 0; i < reference.probes.length; i++) {
    const observed = actual.samples[i], expected = reference.probes[i];
    for (let axis = 0; axis < 2; axis++) {
      if (!Number.isFinite(observed.forward[axis]) || !Number.isFinite(observed.backward[axis])) {
        nonFinite++;
        continue;
      }
      maxForward = Math.max(maxForward, Math.abs(observed.forward[axis] - expected.merc[axis]));
      maxInverse = Math.max(maxInverse, Math.abs(observed.backward[axis] - expected.back[axis]));
      maxRoundtrip = Math.max(maxRoundtrip, Math.abs(expected.back[axis] - expected.xy[axis]));
    }
  }
  expect(nonFinite, 'probe の変換結果が有限であること').toBe(0);
  expect(maxForward, 'viewer の順変換が参照と一致すること').toBeLessThanOrEqual(tolerances.merc);
  expect(maxInverse, 'viewer の逆変換が参照と一致すること').toBeLessThanOrEqual(tolerances.pixel);
  expect(maxRoundtrip, '参照の往復').toBeLessThanOrEqual(tolerances.pixel);
}

/** 描画まで通ることの確認。数値の変換だけでは足りない */
export async function assertViewerRendered(scope: Scope, mapID: string) {
  await scope.evaluate(() => {
    const g = window as any;
    const core = (document.querySelector('maplat-ui') as any)?.app?.app;
    if (!core?.mapObject) throw new Error('地図の描画面が無い');
    g.__meshRenderObservation = { complete: false };
    core.mapObject.once('rendercomplete', () => { g.__meshRenderObservation.complete = true; });
    core.mapObject.renderSync();
  });
  await scope.waitForFunction(() => (window as any).__meshRenderObservation?.complete,
    undefined, { timeout: 60_000 });
  const result = await scope.evaluate(() => {
    const core = (document.querySelector('maplat-ui') as any)?.app?.app;
    const map = core.mapObject;
    const canvases = Array.from(map.getViewport().querySelectorAll('canvas')) as HTMLCanvasElement[];
    const pixels = canvases.filter(c => c.width > 0 && c.height > 0).map(c => {
      const ctx = c.getContext('2d');
      if (!ctx) return { width: c.width, height: c.height, opaque: 0, colors: 0 };
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let opaque = 0;
      const colors = new Set<number>();
      for (let i = 0; i < data.length; i += 28) {
        if (!data[i + 3]) continue;
        opaque++;
        colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
      }
      return { width: c.width, height: c.height, opaque, colors: colors.size };
    });
    return { mapID: core.from?.mapID, size: map.getSize(), pixels };
  });
  expect(result.mapID).toBe(mapID);
  expect(result.size[0]).toBeGreaterThan(0);
  expect(result.size[1]).toBeGreaterThan(0);
  expect(result.pixels.some(c => c.opaque > 10 && c.colors > 1),
    'viewer の canvas に空でない合成格子の画像が描かれていること').toBe(true);
  return result;
}
