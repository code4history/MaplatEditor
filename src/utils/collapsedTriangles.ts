/**
 * 片方の面でつぶれた三角形（3 点が一直線に並ぶ三角形。MaplatTin#131）を、三角網から探す。
 *
 * MaplatTin は、つぶれた三角形が残る網を strict と報告しない（`strict_status: "strict_error"`、
 * `strictMode: "auto"` なら loose に組み直す）。しかし残ったつぶれた三角形の一覧は外へ出さない
 * （`kinks` は交差の点だけで、つぶれでは空。`supplementPairs` は消せた側の補完点だけを載せる）。
 * そこで画面は、三角網の三角形の座標から、Tin と同じ判定で探す。
 *
 * 判定は MaplatTin の `isCollapsedTriangle`（src/strict-overlap.ts）と同じ式。向きの行列式の
 * 絶対値が、丸めの幅 `64 × ε × 座標の大きさ × 広がり` 以下ならつぶれている。向きは float64 の
 * 行列式で足りる（Tin は robust-predicates の orient2d を使うが、幅が丸めの誤差の 64 倍あり、
 * 一直線な三角形は float64 の行列式でも幅の内側に収まる）。
 */
import type { TinDisplayMesh } from './tinDisplayMesh.ts';

/** 丸めの幅の倍数（MaplatTin の `COLLINEAR_ULPS` と同じ）。 */
const COLLINEAR_ULPS = 64;

/** つぶれた三角形 1 つ（地図の両面に示す）。 */
export interface CollapsedTriangleView {
  /** 紙の面の 3 頂点 */
  forw: [number[], number[], number[]];
  /** 地理の面の 3 頂点 */
  bakw: [number[], number[], number[]];
  /** どちらの面で 3 点が一直線に並ぶか（両面のこともある） */
  collapsedSides: Array<'forw' | 'bakw'>;
}

/** 3 点が一直線か（MaplatTin の `isCollapsedTriangle` と同じ式）。 */
export function isCollapsedTriangle(
  triangle: readonly (readonly number[])[],
): boolean {
  const a = triangle[0];
  const b = triangle[1];
  const c = triangle[2];
  if (!a || !b || !c) return false;
  const doubleArea = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
  let magnitude = 0;
  let spread = 0;
  for (const point of triangle) {
    if (!point || point.length < 2) return false;
    magnitude = Math.max(magnitude, Math.abs(point[0]), Math.abs(point[1]));
    spread = Math.max(spread, Math.hypot(point[0] - a[0], point[1] - a[1]));
  }
  return doubleArea <= COLLINEAR_ULPS * Number.EPSILON * magnitude * spread;
}

/** 両面の三角形から、片方の面でつぶれたものだけを返す。 */
export function collapsedTrianglesOf(
  triangles: readonly { forw: number[][]; bakw: number[][] }[],
): CollapsedTriangleView[] {
  const collapsed: CollapsedTriangleView[] = [];
  for (const triangle of triangles) {
    const forw = [triangle.forw[0], triangle.forw[1], triangle.forw[2]] as [number[], number[], number[]];
    const bakw = [triangle.bakw[0], triangle.bakw[1], triangle.bakw[2]] as [number[], number[], number[]];
    if (forw.some((point) => !point || point.length < 2)) continue;
    if (bakw.some((point) => !point || point.length < 2)) continue;
    const collapsedSides: Array<'forw' | 'bakw'> = [];
    if (isCollapsedTriangle(forw)) collapsedSides.push('forw');
    if (isCollapsedTriangle(bakw)) collapsedSides.push('bakw');
    if (collapsedSides.length > 0) collapsed.push({ forw, bakw, collapsedSides });
  }
  return collapsed;
}

/** 三角網のオブジェクト（`tins.forw` を持つもの）からつぶれた三角形を探す。 */
export function collapsedTrianglesFromTin(tin: unknown): CollapsedTriangleView[] {
  if (!tin || typeof tin !== 'object') return [];
  const tins = (tin as { tins?: { forw?: unknown } }).tins;
  const forw = tins?.forw as
    | { features?: Array<{ geometry?: { coordinates?: number[][][] }; properties?: Record<string, { geom?: number[] }> }> }
    | undefined;
  const features = Array.isArray(forw?.features) ? forw.features : [];
  const triangles = features.map((feature) => {
    const ring = feature.geometry?.coordinates?.[0] ?? [];
    const props = feature.properties ?? {};
    return {
      forw: [ring[0], ring[1], ring[2]],
      bakw: [props.a?.geom, props.b?.geom, props.c?.geom],
    };
  });
  return collapsedTrianglesOf(triangles as { forw: number[][]; bakw: number[][] }[]);
}

/** 表示用の網からつぶれた三角形を探す（局所更新が入っているとき）。 */
export function collapsedTrianglesFromDisplayMesh(mesh: TinDisplayMesh): CollapsedTriangleView[] {
  const forw = mesh.triangleCoordinates('forw');
  const bakw = mesh.triangleCoordinates('bakw');
  const triangles = forw.map((positions, index) => ({
    forw: positions as unknown as number[][],
    bakw: bakw[index] as unknown as number[][],
  }));
  return collapsedTrianglesOf(triangles);
}

/**
 * 表示用の網（あれば）か三角網のオブジェクトからつぶれた三角形を読む。
 * Plan A（ワールドファイルだけ）・エラーの層では空。
 */
export function collapsedTrianglesOfTin(tin: unknown, mesh?: TinDisplayMesh | null): CollapsedTriangleView[] {
  if (mesh && mesh.triangleCount > 0) return collapsedTrianglesFromDisplayMesh(mesh);
  return collapsedTrianglesFromTin(tin);
}

/** つぶれた三角形の印（エラーの場所。地図とメッセージで同じ名前を指す）。 */
export const COLLAPSED_TRIANGLE_COLOR = '#dc3545';
export const COLLAPSED_TRIANGLE_WIDTH = 3;
export const COLLAPSED_TRIANGLE_FILL = 'rgba(220, 53, 69, 0.25)';
