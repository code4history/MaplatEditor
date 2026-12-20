/**
 * 特例保存した三角網の比較（提案の oracle）。保存対象に選ばれた網そのものを比べる。
 * - 保存・再起動・ZIP 往復は compiled 全体の一致（キー順は無視、配列順は正規化しない）。
 * - 編集/Undo/Redo は、独立した操作列＋清書後の参照 compiled と比べる（編集直後の raw 網と混同しない）。
 * - Transform で読み直し、両面の頂点対応・三角網・固定 probe での順変換と逆変換を比べる。
 *   逆変換は参照側の固定座標を入力にし、実測側だけの往復で済ませない。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Transform } from '@maplat/transform';

export type Pair = [number, number];
export type CompiledMesh = Record<string, any>;
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function sortedKeys(value: any): any {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, sortedKeys(value[k])]));
  }
  return value;
}

/** オブジェクトキーの順は無視する。配列の順と、保存される全ての項目は効く */
export function compiledDigest(compiled: CompiledMesh): string {
  return createHash('sha256').update(JSON.stringify(sortedKeys(json(compiled)))).digest('hex');
}

export function decodeMesh(compiled: CompiledMesh): Transform {
  const t = new Transform();
  t.setCompiled(json(compiled) as Parameters<Transform['setCompiled']>[0]);
  return t;
}

function finitePair(value: unknown): value is Pair {
  return Array.isArray(value) && value.length >= 2 &&
    Number.isFinite(value[0]) && Number.isFinite(value[1]);
}

/** 頂点の対応は保ち、三角形の数え上げ順は許す */
export function topology(t: Transform): { forw: string[]; bakw: string[] } {
  const side = (collection: any): string[] => {
    assert.ok(collection?.features?.length > 0, '読み直した網が空');
    return collection.features.map((f: any) => {
      const ring = f.geometry.coordinates[0];
      return JSON.stringify(['a', 'b', 'c'].map((key, i) => [
        f.properties[key].index, ring[i], f.properties[key].geom,
      ]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
    }).sort();
  };
  return { forw: side(t.tins?.forw), bakw: side(t.tins?.bakw) };
}

/**
 * 見えている全ての三角形の重心と偏った内点、GCP・中継点（補完点）、画像格子、画像端の近く。
 * GCP だけでは対角線の入れ替わりに気づけない。試験の実行時に乱数で採らない（保存のたびに同じ）。
 */
export function makeMeshProbes(compiled: CompiledMesh): Pair[] {
  const t = decodeMesh(compiled);
  const candidates: Pair[] = [];
  for (const f of t.tins?.forw?.features ?? []) {
    const ring = (f.geometry as any).coordinates[0] as Pair[];
    for (const w of [[1 / 3, 1 / 3, 1 / 3], [0.2, 0.3, 0.5]]) {
      candidates.push([0, 1].map(axis =>
        w.reduce((sum, weight, i) => sum + weight * ring[i][axis], 0)) as Pair);
    }
  }
  for (const pair of [...(compiled.points ?? []), ...(compiled.edgeNodes ?? [])]) {
    if (finitePair(pair[0])) candidates.push([pair[0][0], pair[0][1]]);
  }
  const wh = compiled.wh;
  if (Array.isArray(wh) && wh.every(Number.isFinite)) {
    for (let y = 0; y <= 6; y++) for (let x = 0; x <= 6; x++) {
      candidates.push([wh[0] * x / 6, wh[1] * y / 6]);
    }
    // 画像の隅の内側（外側の帯が効く場所）
    for (const x of [1e-3, wh[0] - 1e-3]) {
      for (const y of [1e-3, wh[1] - 1e-3]) candidates.push([x, y]);
    }
  }
  const unique = new Map<string, Pair>();
  for (const xy of candidates) {
    if (!finitePair(xy)) continue;
    if (finitePair(t.transform(xy, false))) unique.set(JSON.stringify(xy), xy);
  }
  assert.ok(unique.size > (compiled.points?.length ?? 0), 'GCP 以外の probe が必要');
  return [...unique.values()];
}

function closePair(actual: unknown, expected: unknown, tolerance: number, label: string): void {
  assert.ok(finitePair(actual), label + ': 実測が有限でない・無い');
  assert.ok(finitePair(expected), label + ': 参照が有限でない・無い');
  for (let axis = 0; axis < 2; axis++) {
    assert.ok(Math.abs(actual[axis] - expected[axis]) <= tolerance,
      `${label}[${axis}]: ${actual[axis]} vs ${expected[axis]} (tol=${tolerance})`);
  }
}

/**
 * 編集を伴わない受け渡しの後と、編集/Undo/Redo の参照に対して呼ぶ。
 * 第 3 引数で probe の集合を固定して使い回せる。既定の厳密な比較には、meshOrigin・
 * 両面の tins_points・補助点/外挿のパラメータ・必須エッジ・edgeNodes・補完点の対を含む。
 *
 * 厳密な比較（既定）は compiled 全体の一致に尽きる。一致が揃えば probe の変換も一致するので、
 * そこから先の読み直しと probe は省く（probe は、字面の一致を見られないときに差を拾うためのもの）。
 * semantic では字面を比べず、三角網・対応点・固定 probe の順変換と逆変換で確かめる。
 */
export function assertMeshAndTransforms(
  actual: CompiledMesh,
  expected: CompiledMesh,
  probes?: Pair[],
  options: { encoding?: 'exact' | 'semantic'; label?: string } = {},
): void {
  const label = options.label ?? 'mesh';
  assert.equal(actual.strict_status, expected.strict_status, label + ': strict status');
  assert.equal(actual.strict_status, 'strict', label + ': strict な網でなければならない');
  assert.equal(actual.meshOrigin, expected.meshOrigin, label + ': 由来の印');
  if ((options.encoding ?? 'exact') === 'exact') {
    assert.deepEqual(json(actual), json(expected), label + ': 保存された compiled が変わった');
    return;
  }
  const probeList = probes ?? makeMeshProbes(expected);
  const a = decodeMesh(actual), e = decodeMesh(expected);
  assert.deepEqual(topology(a), topology(e), label + ': 読み直した三角網');
  assert.deepEqual(a.points, e.points, label + ': 対応点');
  assert.deepEqual(a.edges, e.edges, label + ': 必須エッジ');
  for (const [i, xy] of probeList.entries()) {
    const fixedCrs = e.transform(xy, false);
    closePair(a.transform(xy, false), fixedCrs, 1e-6, `${label}: forward ${i}`);
    assert.ok(finitePair(fixedCrs));
    // 参照側の固定座標での逆変換。実測の往復だけでは、互いに整合した誤りを通してしまう
    closePair(a.transform(fixedCrs, true), e.transform(fixedCrs, true), 1e-6,
      `${label}: inverse ${i}`);
    closePair(e.transform(fixedCrs, true), xy, 1e-6, `${label}: reference roundtrip ${i}`);
  }
}

/**
 * compiled の数値の葉を許容幅で、それ以外（キー集合・配列の並び・文字列）を厳密に比べる。
 * 三角網の角度（vertices_params など）は Math.atan2 で作り、その最下位ビットは JS エンジンの
 * V8 の版で揺れる。fixture を生成したエンジンと比べる側のエンジンが違うとき
 * （fixture 生成は Electron の Node、部品試験は Playwright の Node など）にこれで比べる。
 * 同じエンジンの間では assertMeshAndTransforms の厳密な比較を使う。
 */
export function assertCompiledClose(
  actual: CompiledMesh,
  expected: CompiledMesh,
  options: { tolerance?: number; label?: string } = {},
): void {
  const tolerance = options.tolerance ?? 1e-6;
  const label = options.label ?? 'compiled';
  const failures: string[] = [];
  const walk = (a: unknown, e: unknown, path: string, depth: number): void => {
    if (failures.length > 20) return;
    if (typeof e === 'number' && typeof a === 'number') {
      if (!(Math.abs(a - e) <= tolerance)) failures.push(`${path}: ${a} vs ${e}`);
      return;
    }
    if (Array.isArray(e) || Array.isArray(a)) {
      if (!Array.isArray(e) || !Array.isArray(a) || e.length !== a.length) {
        failures.push(`${path}: 配列の形が違う`);
        return;
      }
      for (let i = 0; i < e.length; i++) walk(a[i], e[i], `${path}[${i}]`, depth + 1);
      return;
    }
    if (e && a && typeof e === 'object' && typeof a === 'object') {
      const eKeys = Object.keys(e).sort(), aKeys = Object.keys(a).sort();
      if (JSON.stringify(eKeys) !== JSON.stringify(aKeys)) {
        failures.push(`${path}: キーの集合が違う`);
        return;
      }
      for (const k of eKeys) walk((a as any)[k], (e as any)[k], `${path}.${k}`, depth + 1);
      return;
    }
    if (!Object.is(a, e)) failures.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(e)}`);
  };
  walk(actual, expected, label, 0);
  assert.equal(failures.length, 0, `${label}: 許容幅 ${tolerance} を超える差:\n${failures.join('\n')}`);
}
