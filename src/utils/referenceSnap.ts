// 参考情報への吸着の計算。地図の部品に寄りかからず、近くの地物だけを受け取る。
import type { CrsObject } from '@maplat/transform';
import type { Position } from 'geojson';
import { CUT_END, CUT_START, type ReferenceFeature } from './referenceData.ts';

/** 吸着する近さ（画面の px） */
export const REFERENCE_SNAP_PX = 12;
/** 線がこれだけ（px）近ければ、頂点があっても線を選ぶ。線に沿って動かすとき、遠い角へ引き戻されないように */
const LINE_ADVANTAGE_PX = 4;

/** 画面の座標（Web メルカトル）に直した地物。`paths` は元の地物の線・輪ごとの点の並び（点の地物は 1 点の並び） */
export interface SnapCandidate {
  feature: ReferenceFeature;
  paths: readonly (readonly Position[])[];
  /** どの参考情報の地物か */
  referenceId?: string;
}

export interface ReferenceSnap {
  /** 吸着した位置（Web メルカトル） */
  coordinate: [number, number];
  /** 頂点に吸着したときの、元の座標系での値。線の途中なら無い */
  vertex?: { native: Position; crs: CrsObject | undefined };
  referenceId?: string;
}

export const nativePaths = ({ geometry }: ReferenceFeature): Position[][] =>
  geometry.type === 'Point' ? [[geometry.coordinates]] : geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates;

interface Best { distance: number; snap: ReferenceSnap }

/**
 * `position` から REFERENCE_SNAP_PX 以内で、吸着する先を選ぶ。
 * 点の地物（別の地図の対応点・POI）→ 線と面の頂点 → 線の上のいちばん近い点、の順に優先する。
 * `resolution` は画面 1 px あたりの地図の単位。`refused` が true を返す位置へは吸着しない。
 */
export function snapToReference(
  position: Position, candidates: Iterable<SnapCandidate>, resolution: number, refused: (coordinate: Position) => boolean = () => false,
): ReferenceSnap | null {
  const [x, y] = position;
  const limit = REFERENCE_SNAP_PX * resolution;
  const best: { point?: Best; vertex?: Best; line?: Best } = {};
  const offer = (rank: keyof typeof best, coordinate: Position, make: () => ReferenceSnap) => {
    const distance = Math.hypot(coordinate[0] - x, coordinate[1] - y);
    if (distance > limit || distance >= (best[rank]?.distance ?? Infinity) || refused(coordinate)) return;
    best[rank] = { distance, snap: make() };
  };
  for (const { feature, paths, referenceId } of candidates) {
    const cut = feature.cut ?? 0;
    const rank = feature.geometry.type === 'Point' ? 'point' : 'vertex';
    paths.forEach((path, pathIndex) => path.forEach((point, index) => {
      const sliced = (index === 0 && cut & CUT_START) || (index === path.length - 1 && cut & CUT_END);
      if (!sliced) {
        offer(rank, point, () => ({
          coordinate: [point[0], point[1]], vertex: { native: nativePaths(feature)[pathIndex][index], crs: feature.crs }, referenceId,
        }));
      }
      if (index === 0) return;
      const from = path[index - 1];
      const dx = point[0] - from[0];
      const dy = point[1] - from[1];
      const length = dx * dx + dy * dy;
      if (length === 0) return;
      const ratio = Math.max(0, Math.min(1, ((x - from[0]) * dx + (y - from[1]) * dy) / length));
      const nearest: [number, number] = [from[0] + dx * ratio, from[1] + dy * ratio];
      offer('line', nearest, () => ({ coordinate: nearest, referenceId }));
    }));
  }
  if (best.point) return best.point.snap;
  if (best.vertex && best.line && best.line.distance + LINE_ADVANTAGE_PX * resolution < best.vertex.distance) return best.line.snap;
  return (best.vertex ?? best.line)?.snap ?? null;
}
