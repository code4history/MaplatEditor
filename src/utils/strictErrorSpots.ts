// strict にならない理由（交差・つぶれた三角形）の場所を読む、画面に依らない部分。
// 判定そのものは Tin が持ち、ここでは読むだけ（交差の一覧 `kinks`・`collapsedTriangles`）。
import { collapsedTrianglesOfTin } from './collapsedTriangles.ts';

export type Position = readonly number[];
export type Ring = readonly Position[];

/** 点から線分までの距離 */
function distanceToSegment(p: Position, a: Position, b: Position): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * 点が辺の上にある（許容の内側）三角形の番号。許容は、三角形の大きさに対する比（交差の点は辺どうしの交点なので、
 * 計算の丸めの分だけ辺からずれる）。見つかった順に max 個まで。
 */
export function trianglesTouchingPoint(rings: ReadonlyArray<Ring | undefined>, point: Position, max = 6): number[] {
  const found: number[] = [];
  for (let index = 0; index < rings.length && found.length < max; index++) {
    const ring = rings[index];
    if (!ring || ring.length < 3) continue;
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const eps = Math.max(size, 1e-12) * 1e-6;
    if (point[0] < Math.min(...xs) - eps || point[0] > Math.max(...xs) + eps || point[1] < Math.min(...ys) - eps || point[1] > Math.max(...ys) + eps) continue;
    for (let k = 0; k < ring.length - 1; k++) {
      if (distanceToSegment(point, ring[k], ring[k + 1]) <= eps) { found.push(index); break; }
    }
  }
  return found;
}

/**
 * 交差の件数。交差があればその数、無ければつぶれた三角形の数。
 * 画面の三角網は保存された compiled から読むので、交差の一覧は地理の面（bakw）のものだけが読める
 * （compiled の `kinks_points` が持つのは地理の面の交差だけ）。
 */
export function strictErrorTotal(tin: unknown): number {
  const crossings = (tin as { kinks?: { bakw?: { features?: unknown[] } } } | undefined)?.kinks?.bakw?.features?.length ?? 0;
  return crossings > 0 ? crossings : collapsedTrianglesOfTin(tin).length;
}
