// ベクトルタイルの地物を、タイルの中だけに切って、経緯度の GeoJSON にする。
//
// タイルの地物は、隣のタイルへ少しはみ出した所（余白）で切られている。そのまま使うと、同じ線が 2 重になり、
// 切り口に本物ではない頂点ができて、そこへ吸着してしまう。ここでは
//   - 余白を落とし、タイルの縁で切った端に印（cut）を付ける（端には吸着しない。線の途中への吸着は両側で続く）
//   - 面がタイルからはみ出すときは、輪郭の線にし、タイルの縁に沿う辺（切り口をふさいだだけの辺）を捨てる
import type { Feature, Position } from 'geojson';
import { CUT_END, CUT_START } from '../../../src/utils/referenceData';

export interface TileAddress { z: number; x: number; y: number }
interface Piece { points: Position[]; cut: number }

export function tileToLonLat({ z, x, y }: TileAddress, extent: number, [px, py]: Position): Position {
  const size = 2 ** z;
  const lon = ((x + px / extent) / size) * 360 - 180;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / extent)) / size))) * 180 / Math.PI;
  return [lon, lat];
}

export function tilesOfBbox([west, south, east, north]: readonly number[], z: number): TileAddress[] {
  const size = 2 ** z;
  const column = (lon: number) => Math.max(0, Math.min(size - 1, Math.floor((lon + 180) / 360 * size)));
  const row = (lat: number) => {
    const sin = Math.sin(lat * Math.PI / 180);
    return Math.max(0, Math.min(size - 1, Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size)));
  };
  const tiles: TileAddress[] = [];
  for (let y = row(north); y <= row(south); y++) for (let x = column(west); x <= column(east); x++) tiles.push({ z, x, y });
  return tiles;
}

/** 線分のうち [0, extent] の四角の中の部分（始点から終点までの割合）。無ければ null */
function clipSegment([x0, y0]: Position, [x1, y1]: Position, extent: number): [number, number] | null {
  let enter = 0;
  let leave = 1;
  for (const [delta, room] of [[x0 - x1, x0], [x1 - x0, extent - x0], [y0 - y1, y0], [y1 - y0, extent - y0]]) {
    if (delta === 0) { if (room < 0) return null; continue; }
    const ratio = room / delta;
    if (delta < 0) enter = Math.max(enter, ratio); else leave = Math.min(leave, ratio);
  }
  return enter < leave ? [enter, leave] : null;
}

const onBorder = ([x, y]: Position, extent: number) => x <= 0 || y <= 0 || x >= extent || y >= extent;
const alongBorder = (a: Position, b: Position, extent: number) =>
  [0, 1].some((axis) => a[axis] === b[axis] && (a[axis] === 0 || a[axis] === extent));

/** 点の並びを、タイルの中の部分だけに切り分ける。`ring` は面の輪（縁に沿う辺を捨てる） */
export function clipPath(points: readonly Position[], extent: number, ring: boolean): Piece[] {
  const pieces: Piece[] = [];
  let current: Piece | null = null;
  const close = (cutEnd: boolean) => {
    if (current && current.points.length > 1) pieces.push({ points: current.points, cut: current.cut | (cutEnd ? CUT_END : 0) });
    current = null;
  };
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1];
    const b = points[index];
    if (a[0] === b[0] && a[1] === b[1]) continue;
    const range = ring && alongBorder(a, b, extent) ? null : clipSegment(a, b, extent);
    if (!range) { close(true); continue; }
    const at = (ratio: number): Position => ratio === 0 ? a : ratio === 1 ? b : [a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio];
    const [enter, leave] = range;
    if (!current || enter > 0) {
      close(true);
      current = { points: [at(enter)], cut: onBorder(at(enter), extent) || enter > 0 ? CUT_START : 0 };
    }
    (current as Piece).points.push(at(leave));
    if (leave < 1) close(true);
  }
  const last = points[points.length - 1];
  close(onBorder(last, extent));
  // 輪が始点で切れていなければ、最後の切れ端と最初の切れ端は 1 本の続き
  if (ring && pieces.length > 1) {
    const first = pieces[0];
    const end = pieces[pieces.length - 1];
    const joint = end.points[end.points.length - 1];
    if (!(first.cut & CUT_START) && !(end.cut & CUT_END) && joint[0] === first.points[0][0] && joint[1] === first.points[0][1]) {
      pieces.pop();
      pieces[0] = { points: [...end.points, ...first.points.slice(1)], cut: (end.cut & CUT_START) | (first.cut & CUT_END) };
    }
  }
  return pieces;
}

/** タイルの中の座標の形を、経緯度の地物にする。点・線・面とその集まりを受ける */
export function tileGeometryToFeatures(type: string, coordinates: any, extent: number, tile: TileAddress, properties: Record<string, unknown>): Feature[] {
  const toLonLat = (point: Position) => tileToLonLat(tile, extent, point);
  const line = ({ points, cut }: Piece): Feature => ({
    type: 'Feature', properties: cut ? { ...properties, cut } : properties, geometry: { type: 'LineString', coordinates: points.map(toLonLat) },
  });
  switch (type) {
    case 'Point':
      return coordinates[0] >= 0 && coordinates[0] < extent && coordinates[1] >= 0 && coordinates[1] < extent
        ? [{ type: 'Feature', properties, geometry: { type: 'Point', coordinates: toLonLat(coordinates) } }] : [];
    case 'LineString': return clipPath(coordinates, extent, false).map(line);
    case 'Polygon': {
      const rings = coordinates as Position[][];
      if (rings.every((ring) => ring.every((point) => !onBorder(point, extent)))) {
        return [{ type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: rings.map((ring) => ring.map(toLonLat)) } }];
      }
      return rings.flatMap((ring) => clipPath(ring, extent, true)).map(line);
    }
    case 'MultiPoint': case 'MultiLineString': case 'MultiPolygon':
      return coordinates.flatMap((part: unknown) => tileGeometryToFeatures(type.slice(5), part, extent, tile, properties));
    default: return [];
  }
}
