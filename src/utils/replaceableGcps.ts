/**
 * 補完点で代わりがきく、手で打った対応点の検査（MaplatEditor#322・MaplatTin#89 設計 §6.2・§6.3 の 6）。
 *
 * 人間が頼んだときだけ走らせる。判定は「その対応点を外して計算し直すと、同じ辺に補完点が置かれ、
 * strict と食い込みが変わらない」こと。結果は知らせるだけで、文書（gcps・edges）は一切変えない。消すのは人間。
 *
 * - 候補は、紙の面の凸包の頂点になっている対応点だけ（1 点につき三角網 1 回分の時間がかかるので絞る）。
 *   必須エッジ（対応線）の端点は、外すと線が切れるので候補にしない。
 * - 「同じ辺」は、外した対応点の凸包の両隣 a・b を結ぶ、外した後の凸包の弧（a から b まで）の辺。
 *   補完点の `edge` の両端が、その弧の上の対応点であれば、同じ辺に置かれたとみなす。
 * - 食い込みは、紙の面で、補助頂点（`b…`）を含む三角形が、対応点と内分点の凸包の内側に入る面積の割合
 *   （MaplatTin #88 の `intrusionFraction` と同じ定義。凸包は補完点を入れずに取る）。
 */
import type { EdgeSet, PointSet } from '@maplat/transform';
import type { CompiledSupplementPairRecord } from './supplementPoints.ts';

type Vec = [number, number];

/** 食い込みが「変わらない」とみなす幅（割合。MaplatTin #89 の受け入れ条件と同じ 0.01%） */
export const INTRUSION_TOLERANCE = 1e-4;

/** 検査に使う compiled の項目 */
export interface CompiledForReplaceable {
  points?: [number[], number[]][];
  edgeNodes?: [number[], number[]][];
  vertices_points?: [number[], number[]][];
  centroid_point?: [number[], number[]];
  tins_points?: (number | string)[][][];
  strict_status?: string;
  supplementPairs?: CompiledSupplementPairRecord[];
}

/** 代わりがきく対応点 1 件 */
export interface ReplaceableGcp {
  /** gcps の添字（0 起点） */
  gcpIndex: number;
  /** 外した後に補完点が置かれた辺の両端（gcps の添字。外す前の番号） */
  edge: [number, number];
}

const cross = (o: Vec, a: Vec, b: Vec) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** 凸包の頂点の添字（反時計回り。同一直線上の点は頂点にしない）。点が 3 つ未満なら全部。 */
export function convexHullIndices(points: Vec[]): number[] {
  const order = points.map((_, i) => i).sort((i, j) => points[i][0] - points[j][0] || points[i][1] - points[j][1]);
  if (order.length < 3) return order;
  const half = (seq: number[]) => {
    const out: number[] = [];
    for (const i of seq) {
      while (out.length >= 2 && cross(points[out[out.length - 2]], points[out[out.length - 1]], points[i]) <= 0) out.pop();
      out.push(i);
    }
    out.pop();
    return out;
  };
  return [...half(order), ...half([...order].reverse())];
}

function polygonArea(poly: Vec[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) / 2;
}

/** 凸多角形 clip（反時計回り）で多角形 subject を切り取る（Sutherland–Hodgman） */
function clipByConvex(subject: Vec[], clip: Vec[]): Vec[] {
  let output = subject;
  for (let i = 0; i < clip.length && output.length; i++) {
    const a = clip[i];
    const b = clip[(i + 1) % clip.length];
    const input = output;
    output = [];
    for (let j = 0; j < input.length; j++) {
      const p = input[j];
      const q = input[(j + 1) % input.length];
      const pIn = cross(a, b, p) >= 0;
      const qIn = cross(a, b, q) >= 0;
      if (pIn) output.push(p);
      if (pIn !== qIn) {
        const dp = cross(a, b, p);
        const dq = cross(a, b, q);
        const t = dp / (dp - dq);
        output.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
  }
  return output;
}

/** compiled の添字（数・`"c"`・`"b{n}"`・`"e{n}"`）を紙の面の座標にする */
function forwOf(compiled: CompiledForReplaceable, id: number | string): Vec | undefined {
  let pair: [number[], number[]] | undefined;
  if (typeof id === 'number') pair = compiled.points?.[id];
  else if (id === 'c') pair = compiled.centroid_point;
  else if (id.startsWith('b')) pair = compiled.vertices_points?.[Number(id.slice(1))];
  else if (id.startsWith('e')) pair = compiled.edgeNodes?.[Number(id.slice(1))];
  return pair && Array.isArray(pair[0]) ? [pair[0][0], pair[0][1]] : undefined;
}

/**
 * 紙の面の食い込み（補助頂点を含む三角形が、対応点と内分点の凸包に入る面積 ÷ 凸包の面積）。
 * 三角網が無い・凸包が潰れているときは 0。
 */
export function intrusionFraction(compiled: CompiledForReplaceable): number {
  const supplementNodes = new Set((compiled.supplementPairs ?? []).map((record) => record.node));
  const inner: Vec[] = [
    ...(compiled.points ?? []).map(([forw]) => [forw[0], forw[1]] as Vec),
    ...(compiled.edgeNodes ?? [])
      .filter((_, index) => !supplementNodes.has(index))
      .map(([forw]) => [forw[0], forw[1]] as Vec),
  ];
  const hull = convexHullIndices(inner).map((i) => inner[i]);
  const hullArea = hull.length >= 3 ? polygonArea(hull) : 0;
  const triangles = compiled.tins_points?.[0];
  if (!hullArea || !Array.isArray(triangles)) return 0;
  let intruded = 0;
  for (const tri of triangles) {
    if (!tri.some((id) => typeof id === 'string' && id.startsWith('b'))) continue;
    const vertices = tri.map((id) => forwOf(compiled, id));
    if (vertices.some((v) => !v)) continue;
    let poly = vertices as Vec[];
    if (cross(poly[0], poly[1], poly[2]) < 0) poly = [...poly].reverse();
    intruded += polygonArea(clipByConvex(poly, hull));
  }
  return intruded / hullArea;
}

/** 必須エッジの端点（gcps の添字） */
function edgeEndpoints(edges: EdgeSet[]): Set<number> {
  const set = new Set<number>();
  for (const edge of edges) {
    const ends = edge?.[2];
    if (Array.isArray(ends)) for (const end of ends) if (typeof end === 'number') set.add(end);
  }
  return set;
}

/** 候補（紙の面の凸包の頂点で、必須エッジの端点でない対応点）と、その凸包の両隣 */
export function replaceableCandidates(gcps: PointSet[], edges: EdgeSet[] = []): { gcpIndex: number; prev: number; next: number }[] {
  const paper = gcps.map(([forw]) => [forw[0], forw[1]] as Vec);
  const hull = convexHullIndices(paper);
  if (hull.length < 4) return []; // 3 点の凸包から 1 点外すと三角網にならない
  const fixed = edgeEndpoints(edges);
  return hull
    .map((gcpIndex, k) => ({ gcpIndex, prev: hull[(k - 1 + hull.length) % hull.length], next: hull[(k + 1) % hull.length] }))
    .filter(({ gcpIndex }) => !fixed.has(gcpIndex));
}

/** gcps から 1 点外し、必須エッジの端点の番号を詰める */
export function withoutGcp(gcps: PointSet[], edges: EdgeSet[], index: number): { gcps: PointSet[]; edges: EdgeSet[] } {
  const shift = (n: number) => (n > index ? n - 1 : n);
  return {
    gcps: gcps.filter((_, i) => i !== index),
    edges: edges.map((edge) => [edge[0], edge[1], [shift(edge[2][0]), shift(edge[2][1])]] as EdgeSet),
  };
}

/**
 * 1 点を外して計算し直した結果から、代わりがきくかを判定する。
 * @param baseline 今の三角網の compiled
 * @param rebuilt 外して計算し直した compiled（外した後の番号）。失敗（文字列）なら代わりはきかない
 */
export function judgeReplaceable(
  gcps: PointSet[],
  candidate: { gcpIndex: number; prev: number; next: number },
  baseline: CompiledForReplaceable,
  rebuilt: CompiledForReplaceable | string,
): ReplaceableGcp | null {
  if (typeof rebuilt === 'string' || !rebuilt) return null;
  if ((rebuilt.strict_status ?? '') !== (baseline.strict_status ?? '')) return null;
  if (intrusionFraction(rebuilt) > intrusionFraction(baseline) + INTRUSION_TOLERANCE) return null;
  // 外した後の凸包で、両隣 a から b までの弧に乗る対応点（外す前の番号）
  const { gcpIndex, prev, next } = candidate;
  const toOld = (n: number) => (n >= gcpIndex ? n + 1 : n);
  const reduced = gcps.filter((_, i) => i !== gcpIndex).map(([forw]) => [forw[0], forw[1]] as Vec);
  const hull = convexHullIndices(reduced).map(toOld);
  const start = hull.indexOf(prev);
  const end = hull.indexOf(next);
  if (start < 0 || end < 0) return null;
  const arc = new Set<number>();
  for (let k = start; ; k = (k + 1) % hull.length) {
    arc.add(hull[k]);
    if (k === end) break;
  }
  for (const record of rebuilt.supplementPairs ?? []) {
    const [a, b] = record.edge;
    if (typeof a !== 'number' || typeof b !== 'number') continue;
    const oldA = toOld(a);
    const oldB = toOld(b);
    if (arc.has(oldA) && arc.has(oldB)) return { gcpIndex, edge: [oldA, oldB] };
  }
  return null;
}

/** 検査の進み具合 */
export interface ReplaceableProgress {
  done: number;
  total: number;
}

/**
 * 代わりがきく対応点を一覧にする。`rebuild` は、1 点を外した入力で三角網を作り直す（画面は worker の別の鍵）。
 * `isCurrent` が偽になったら途中でやめ、null を返す。
 */
export async function findReplaceableGcps(
  input: { gcps: PointSet[]; edges: EdgeSet[]; baseline: CompiledForReplaceable },
  rebuild: (gcps: PointSet[], edges: EdgeSet[]) => Promise<CompiledForReplaceable | string>,
  options: { isCurrent?: () => boolean; onProgress?: (progress: ReplaceableProgress) => void } = {},
): Promise<ReplaceableGcp[] | null> {
  const candidates = replaceableCandidates(input.gcps, input.edges);
  const found: ReplaceableGcp[] = [];
  options.onProgress?.({ done: 0, total: candidates.length });
  for (const [k, candidate] of candidates.entries()) {
    if (options.isCurrent && !options.isCurrent()) return null;
    const reduced = withoutGcp(input.gcps, input.edges, candidate.gcpIndex);
    let rebuilt: CompiledForReplaceable | string;
    try {
      rebuilt = await rebuild(reduced.gcps, reduced.edges);
    } catch (error) {
      rebuilt = String(error);
    }
    if (options.isCurrent && !options.isCurrent()) return null;
    const result = judgeReplaceable(input.gcps, candidate, input.baseline, rebuilt);
    if (result) found.push(result);
    options.onProgress?.({ done: k + 1, total: candidates.length });
  }
  return found.sort((x, y) => x.gcpIndex - y.gcpIndex);
}
