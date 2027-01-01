// 対応点の印・対応線・折れ点の印を、文書の今の形に合わせる（地図の編集の画面）。
//
// 前は、呼ばれるたびに全部を消して置き直していた。1 回の編集で何度も呼ばれるので、点が千を超えると、その数だけの
// 図形の作り直しと、両面の地図の描き直しが重なって、画面が止まる。ここでは、描いてある物と比べて、違う物だけを直す。
// 何も違わなければ地図に何も伝えないので、描き直しも起きない。
import OlFeature from 'ol/Feature';
import type { Coordinate } from 'ol/coordinate';
import { LineString, Point } from 'ol/geom';
import type VectorSource from 'ol/source/Vector';
import type { Style } from 'ol/style';
import { getUid } from 'ol/util';

export interface GcpMark { gcpIndex: number | 'new' | 'home'; coordinate: Coordinate; style: Style }
export interface GcpLine { startEnd: number[]; coordinates: Coordinate[] }

const samePosition = (a: Coordinate, b: Coordinate) => a[0] === b[0] && a[1] === b[1];

/**
 * 印を `marks` の並びに合わせる。重なりの上下は作った順で決まるので、途中に新しい印が入ったら、その後ろは作り直す。
 * `held` は、利用者がつかんで動かしている最中の印。離すまで文書に映らないので、位置を戻さない。
 */
export function syncGcpMarks(source: VectorSource, marks: readonly GcpMark[], held: ReadonlySet<unknown>): void {
  const drawn = new Map<unknown, OlFeature>();
  const surplus: OlFeature[] = [];
  for (const feature of source.getFeatures() as OlFeature[]) {
    const index = feature.get('gcpIndex');
    if (drawn.has(index)) surplus.push(feature); else drawn.set(index, feature);
  }
  const added: OlFeature[] = [];
  for (const { gcpIndex, coordinate, style } of marks) {
    const feature = drawn.get(gcpIndex);
    if (feature && added.length === 0) {
      drawn.delete(gcpIndex);
      if (feature.getStyle() !== style) feature.setStyle(style);
      const point = feature.getGeometry() as Point;
      if (!held.has(feature) && !samePosition(point.getCoordinates(), coordinate)) point.setCoordinates(coordinate);
      continue;
    }
    const created = new OlFeature({ geometry: new Point(coordinate), gcpIndex });
    created.setStyle(style);
    added.push(created);
  }
  surplus.push(...drawn.values());
  replaceFeatures(source, surplus, added);
}

const inDrawnOrder = (source: VectorSource) =>
  (source.getFeatures() as OlFeature[]).sort((a, b) => Number(getUid(a)) - Number(getUid(b)));

/** 対応線を `lines` に合わせる。1 本でも違えば全部を置き直す */
export function syncGcpLines(source: VectorSource, lines: readonly GcpLine[], style: Style[]): void {
  const drawn = inDrawnOrder(source);
  const same = drawn.length === lines.length && lines.every(({ startEnd, coordinates }, index) => {
    const [start, end] = drawn[index].get('startEnd');
    const shape = (drawn[index].getGeometry() as LineString).getCoordinates();
    return start === startEnd[0] && end === startEnd[1]
      && shape.length === coordinates.length && shape.every((point, i) => samePosition(point, coordinates[i]));
  });
  if (same) return;
  replaceFeatures(source, drawn, lines.map(({ startEnd, coordinates }) => {
    const feature = new OlFeature({ geometry: new LineString(coordinates), startEnd });
    feature.setStyle(style);
    return feature;
  }));
}

/**
 * 点の印（折れ点）を `coordinates` に合わせる。1 つでも違えば全部を置き直す。
 * 対応線とは別に比べる（線は利用者が直に変形するので、線だけが先に文書と同じ形になっていることがある）。
 */
export function syncPoints(source: VectorSource, coordinates: readonly Coordinate[], style: Style | Style[]): void {
  const drawn = inDrawnOrder(source);
  if (drawn.length === coordinates.length
    && drawn.every((feature, i) => samePosition((feature.getGeometry() as Point).getCoordinates(), coordinates[i]))) return;
  replaceFeatures(source, drawn, coordinates.map((coordinate) => {
    const feature = new OlFeature({ geometry: new Point(coordinate) });
    feature.setStyle(style);
    return feature;
  }));
}

/** 全部が替わるときは 1 回で消す。1 つずつ外すより速い */
function replaceFeatures(source: VectorSource, removed: readonly OlFeature[], added: OlFeature[]): void {
  if (removed.length > 0) {
    if (removed.length === source.getFeatures().length) source.clear();
    else for (const feature of removed) source.removeFeature(feature);
  }
  if (added.length > 0) source.addFeatures(added);
}
