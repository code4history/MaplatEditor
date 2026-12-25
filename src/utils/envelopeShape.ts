// 利用範囲（envelopeLngLats）の形の純関数。矩形（4 隅）と、矩形以外の多角形（頂点 3〜256）を同じ輪で扱う。
//
// - 輪は閉じない（最初の点を末尾に繰り返さない）。MaplatCore が読むときに閉じる
// - renderer と main の両方から import する（依存を足さず自前で書く。electron・DB・Vue を import しない）
// - 値は [経度, 緯度]。小数 6 桁に丸める（矩形の入力と同じ）
export type EnvelopePoint = [number, number];
export type EnvelopeRing = EnvelopePoint[];
export type EnvelopeBbox = [number, number, number, number];

/** 頂点の数の範囲 */
export const ENVELOPE_MIN_VERTICES = 3;
export const ENVELOPE_MAX_VERTICES = 256;

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

const samePoint = (a: readonly number[], b: readonly number[]): boolean => a[0] === b[0] && a[1] === b[1];

/**
 * 保存・書き出し・取り込みで受ける輪を、出力してよい形に整える。出力してよくない値は null。
 * 配列でない・点が [数, 数] でない・経度が ±180 の外・緯度が ±90 の外・頂点が 3 未満・256 超は null。
 * 末尾が先頭と同じ点なら 1 つ落とし、連続する同じ点を 1 つにし、6 桁に丸める。
 */
export function normalizeEnvelopeRing(raw: unknown): EnvelopeRing | null {
  if (!Array.isArray(raw)) return null;
  const points: EnvelopeRing = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length !== 2) return null;
    const [lng, lat] = item;
    if (typeof lng !== "number" || typeof lat !== "number" || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return null;
    const point: EnvelopePoint = [round6(lng), round6(lat)];
    if (points.length > 0 && samePoint(points[points.length - 1], point)) continue;
    points.push(point);
  }
  while (points.length > 1 && samePoint(points[0], points[points.length - 1])) points.pop();
  if (points.length < ENVELOPE_MIN_VERTICES || points.length > ENVELOPE_MAX_VERTICES) return null;
  return points;
}

/** 輪の外接の矩形 [西, 南, 東, 北]。空なら null */
export function ringBbox(ring: readonly EnvelopePoint[]): EnvelopeBbox | null {
  if (ring.length === 0) return null;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lng, lat] of ring) {
    if (lng < west) west = lng;
    if (lng > east) east = lng;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return [west, south, east, north];
}

/**
 * 軸に平行な矩形か。4 隅（西南・東南・東北・西北）の集合と一致するときだけ true。並びと向きは問わない。
 * 保存の形に「形の種類」は持たず、この関数で見分ける（同じ値に 2 つの表し方を作らない）。
 */
export function isAxisAlignedRect(ring: readonly EnvelopePoint[]): boolean {
  if (!Array.isArray(ring) || ring.length !== 4) return false;
  const bbox = ringBbox(ring);
  if (!bbox) return false;
  const [west, south, east, north] = bbox;
  if (!(west < east && south < north)) return false;
  const corners: EnvelopePoint[] = [[west, south], [east, south], [east, north], [west, north]];
  return corners.every((corner) => ring.some((point) => samePoint(point, corner)));
}

// 点 c が、a→b の左（正）・右（負）・線上（0）のどちらか
function cross(a: readonly number[], b: readonly number[], c: readonly number[]): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(a: readonly number[], b: readonly number[], p: readonly number[]): boolean {
  return (
    Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) &&
    Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1])
  );
}

// 2 つの線分が（端点で触れる場合も含めて）共有点を持つか
function segmentsTouch(a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[]): boolean {
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  if (d1 === 0 && onSegment(a, b, c)) return true;
  if (d2 === 0 && onSegment(a, b, d)) return true;
  if (d3 === 0 && onSegment(c, d, a)) return true;
  if (d4 === 0 && onSegment(c, d, b)) return true;
  return false;
}

/**
 * 辺が交わるか。隣り合わない辺どうしが共有点を持つ（触れる・重なる）、または隣り合う辺が折り返して重なるとき true。
 * 頂点が 3 未満なら false（形として扱わない）。
 */
export function ringSelfIntersects(ring: readonly EnvelopePoint[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      const c = ring[j];
      const d = ring[(j + 1) % n];
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (adjacent) {
        // 共有する頂点以外で、2 辺が一直線上で重なっていないか（折り返し）
        const shared = j === i + 1 ? b : a;
        const other1 = j === i + 1 ? a : b;
        const other2 = j === i + 1 ? d : c;
        if (cross(other1, shared, other2) === 0) {
          const dot = (other1[0] - shared[0]) * (other2[0] - shared[0]) + (other1[1] - shared[1]) * (other2[1] - shared[1]);
          if (dot > 0) return true;
        }
        continue;
      }
      if (segmentsTouch(a, b, c, d)) return true;
    }
  }
  return false;
}

/** 符号付きの面積（反時計回りが正。単位は度の 2 乗）。0 なら形が無い */
export function ringArea(ring: readonly EnvelopePoint[]): number {
  const n = ring.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

/** 点が輪の中か。輪の上（辺・頂点）も中とする（MaplatCore の booleanPointInPolygon と同じ） */
export function pointInRing(point: readonly number[], ring: readonly EnvelopePoint[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (cross(a, b, point) === 0 && onSegment(a, b, point)) return true;
    if (a[1] > point[1] !== b[1] > point[1]) {
      const x = ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0];
      if (point[0] < x) inside = !inside;
    }
  }
  return inside;
}

const MERCATOR_MAX_LAT = 89.999999;
const MERCATOR_R = 20037508.342789244;
function toMercator([lng, lat]: readonly number[]): EnvelopePoint {
  const clamped = Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, lat));
  const x = (lng * MERCATOR_R) / 180;
  const y = Math.log(Math.tan(((90 + clamped) * Math.PI) / 360)) * (MERCATOR_R / Math.PI);
  return [x, y];
}
function fromMercator([x, y]: readonly number[]): EnvelopePoint {
  const lng = (x / MERCATOR_R) * 180;
  const lat = (Math.atan(Math.exp((y / MERCATOR_R) * Math.PI)) * 360) / Math.PI - 90;
  return [lng, lat];
}

/** 経緯度の 2 点の中点（EPSG:3857 での中点。MaplatCore が辺を結ぶ座標系と同じ）。小数 6 桁に丸める */
export function midpointMercator(a: readonly number[], b: readonly number[]): EnvelopePoint {
  const [ax, ay] = toMercator(a);
  const [bx, by] = toMercator(b);
  const [lng, lat] = fromMercator([(ax + bx) / 2, (ay + by) / 2]);
  return [round6(lng), round6(lat)];
}

/**
 * 頂点の平均の点が形の中か。MaplatCore は中心が範囲の外へ出たとき、中心と「頂点の平均の点」を結ぶ線が輪と交わる点へ引き戻す
 * （EPSG:3857 での頂点の平均）。平均の点が形の外（コの字など）だと、引き戻しが効かない向きがある。同じ座標系で判定する
 */
export function meanVertexInside(ring: readonly EnvelopePoint[]): boolean {
  if (ring.length < 3) return false;
  const merc = ring.map(toMercator);
  const mean: EnvelopePoint = [
    merc.reduce((sum, p) => sum + p[0], 0) / merc.length,
    merc.reduce((sum, p) => sum + p[1], 0) / merc.length,
  ];
  return pointInRing(mean, merc);
}

/**
 * 外接の矩形で切り取る（Sutherland–Hodgman）。結果が輪にならない（重ならない・面積 0）ときは null。
 * へこんだ形では、切り口に沿った重なる辺ができることがある（ringSelfIntersects が検出する）
 */
export function clipRingToBbox(ring: readonly EnvelopePoint[], bbox: EnvelopeBbox): EnvelopeRing | null {
  // MaplatCore は輪の辺を EPSG:3857 で直線として扱う。切り口もそこで求める（経緯度で直線のまま切ると、南北に長い辺で位置がずれる）。
  // 矩形の辺（経度線・緯度線）は EPSG:3857 でも軸に平行なので、そのまま切り取りの枠にできる
  const [west, south, east, north] = bbox;
  const [minX, minY] = toMercator([west, south]);
  const [maxX, maxY] = toMercator([east, north]);
  type Edge = { inside: (p: EnvelopePoint) => boolean; cut: (a: EnvelopePoint, b: EnvelopePoint) => EnvelopePoint };
  const edges: Edge[] = [
    { inside: (p) => p[0] >= minX, cut: (a, b) => [minX, a[1] + ((b[1] - a[1]) * (minX - a[0])) / (b[0] - a[0])] },
    { inside: (p) => p[0] <= maxX, cut: (a, b) => [maxX, a[1] + ((b[1] - a[1]) * (maxX - a[0])) / (b[0] - a[0])] },
    { inside: (p) => p[1] >= minY, cut: (a, b) => [a[0] + ((b[0] - a[0]) * (minY - a[1])) / (b[1] - a[1]), minY] },
    { inside: (p) => p[1] <= maxY, cut: (a, b) => [a[0] + ((b[0] - a[0]) * (maxY - a[1])) / (b[1] - a[1]), maxY] },
  ];
  let output: EnvelopeRing = ring.map(toMercator);
  for (const edge of edges) {
    const input = output;
    output = [];
    for (let i = 0; i < input.length; i++) {
      const current = input[i];
      const previous = input[(i + input.length - 1) % input.length];
      const currentIn = edge.inside(current);
      const previousIn = edge.inside(previous);
      if (currentIn) {
        if (!previousIn) output.push(edge.cut(previous, current));
        output.push(current);
      } else if (previousIn) {
        output.push(edge.cut(previous, current));
      }
    }
    if (output.length === 0) return null;
  }
  const rounded: EnvelopeRing = [];
  for (const merc of output) {
    const [lng, lat] = fromMercator(merc);
    // 枠の上にある点は、戻した値の誤差で枠を出ないよう、枠の値へ寄せる
    const point: EnvelopePoint = [
      round6(Math.min(Math.max(lng, west), east)),
      round6(Math.min(Math.max(lat, south), north)),
    ];
    if (rounded.length > 0 && samePoint(rounded[rounded.length - 1], point)) continue;
    rounded.push(point);
  }
  while (rounded.length > 1 && samePoint(rounded[0], rounded[rounded.length - 1])) rounded.pop();
  if (rounded.length < ENVELOPE_MIN_VERTICES || ringArea(rounded) === 0) return null;
  return rounded;
}
