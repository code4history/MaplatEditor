// strict にならない理由（交差・つぶれた三角形）の場所の案内（地図の編集の画面）。
// 数（「3 / 13」の 13）・「次のエラー表示」で両方の地図をその場所へ寄せること・今の 1 つの強調を、
// 交差とつぶれた三角形で同じ部品・同じ形にする。判定そのものは Tin が持ち、ここでは読むだけ（交差の一覧 `kinks`・`collapsedTriangles`）。
//
// 交差（kinks）は、点そのものが片方の面（forw＝紙・bakw＝地理）にしか無い。もう片方の面の場所は、その点を辺の上に持つ
// 三角形（三角網の同じ番号の三角形が、両面で対応している）から求める。点を通る 2 本の辺を含む三角形を両面で強調し、その範囲へ寄せる。
// 倍率は固定にせず（固定にすると、近くを見ていたのに逆に引き、13 個の点が 1 か所に重なって見えた）、その範囲に合わせる。
import { computed, type Ref } from 'vue';
import { GeoJSON } from 'ol/format';
import { Point } from 'ol/geom';
import { boundingExtent, extend as extendExtent, type Extent } from 'ol/extent';
import OlFeature from 'ol/Feature';
import { Circle as CircleStyle, Fill, Stroke, Style } from 'ol/style';
import type { CrsObject } from '@maplat/transform';
import { compiledGeoJsonToMercator } from '../../utils/compiledGeo';
import { COLLAPSED_TRIANGLE_COLOR, COLLAPSED_TRIANGLE_WIDTH } from '../../utils/collapsedTriangles';
import { strictErrorTotal, trianglesTouchingPoint } from '../../utils/strictErrorSpots';
import type { MapEditRuntime } from './mapRuntime';

type Position = readonly number[];
type Ring = readonly Position[];

/** 今の 1 つの強調（つぶれた三角形の印と同じ赤。線を太くし、白の縁を付ける） */
const currentStyles = [
  new Style({ stroke: new Stroke({ color: '#ffffff', width: COLLAPSED_TRIANGLE_WIDTH + 4 }), zIndex: 20 }),
  new Style({ stroke: new Stroke({ color: COLLAPSED_TRIANGLE_COLOR, width: COLLAPSED_TRIANGLE_WIDTH + 1 }), fill: new Fill({ color: 'rgba(220, 53, 69, 0.45)' }), zIndex: 21 }),
];

export interface CollapsedMark { forw?: any; bakw?: any }

export interface StrictErrorGuideDeps {
  rt: MapEditRuntime;
  tin: () => any;
  crs: () => CrsObject | undefined;
  /** 今見ている番号（0 起点。まだ押していなければ null）。三角網が変わるたびに画面の側で null に戻す */
  errorNumber: Ref<number | null>;
  /** 描いてある、つぶれた三角形の印（両面） */
  collapsedMarks: () => CollapsedMark[];
  /** つぶれた三角形の印の、ふだんの見た目（強調を外したときに戻す） */
  collapsedStyle: Style;
}

/**
 * 「次のエラー表示」と「3 / 13」。交差とつぶれた三角形を、同じ手順で扱う
 * （押すたびに次へ進み、最後の次は最初へ戻る。両方の地図をその場所へ寄せ、今の 1 つを強調する）。
 */
export function useStrictErrorGuide(deps: StrictErrorGuideDeps) {
  const { rt, errorNumber } = deps;
  /** 今の強調として足した図形（次へ進むとき・三角網が作り直されるときに外す） */
  let added: Array<{ source: any; feature: any }> = [];

  const total = computed(() => strictErrorTotal(deps.tin()));
  /** 「3 / 13」（まだ押していないときは「– / 13」）。1 件も無いときは空 */
  const counterText = computed(() => (total.value === 0 ? '' : `${errorNumber.value === null ? '–' : errorNumber.value + 1} / ${total.value}`));

  function clearHighlight(): void {
    for (const { source, feature } of added) source.removeFeature(feature);
    added = [];
    for (const mark of deps.collapsedMarks()) {
      mark.forw?.setStyle(deps.collapsedStyle);
      mark.bakw?.setStyle(deps.collapsedStyle);
    }
  }

  const fit = (map: any, extent: Extent | null, maxZoom: number, fallbackCenter?: number[]) => {
    if (!map) return;
    if (extent) {
      map.getView().fit(extent, { padding: [80, 80, 80, 80], duration: 0, maxZoom });
    } else if (fallbackCenter) {
      map.getView().setCenter(fallbackCenter);
      map.getView().setZoom(maxZoom);
    }
  };
  const illstMaxZoom = () => (rt.illstSource ? rt.illstSource.maxZoom - 1 : 17);

  function focusCollapsed(index: number): void {
    const marks = deps.collapsedMarks();
    const mark = marks[index];
    if (!mark) return;
    mark.forw?.setStyle(currentStyles);
    mark.bakw?.setStyle(currentStyles);
    fit(rt.illstMap, mark.forw ? mark.forw.getGeometry().getExtent() : null, illstMaxZoom());
    fit(rt.mercMap, mark.bakw ? mark.bakw.getGeometry().getExtent() : null, 19);
  }

  /** 交差 1 件（direction の面の点 point）を、両面で強調して寄せる */
  function focusCrossing(direction: 'forw' | 'bakw', point: Position): void {
    const tin = deps.tin();
    const crs = deps.crs();
    const forProj = `ZOOM:${rt.illstSource.maxZoom}`;
    const reader = new GeoJSON();
    const polygons = (side: 'forw' | 'bakw', indices: number[]) => ({
      type: 'FeatureCollection' as const,
      features: indices.map((index) => ({ type: 'Feature' as const, properties: {}, geometry: tin.tins[side].features[index].geometry })),
    });
    /** 面ごとの座標（コンパイル後の内部の座標）を、地図の座標の図形にする */
    const toMap = (side: 'forw' | 'bakw', collection: any): any[] => {
      if (side === 'forw') return reader.readFeatures(collection, { dataProjection: forProj, featureProjection: 'EPSG:3857' });
      const mercator = compiledGeoJsonToMercator(collection, tin.yaxisMode, crs);
      return mercator === false ? [] : reader.readFeatures(mercator, { dataProjection: 'EPSG:3857' });
    };
    const rings = (side: 'forw' | 'bakw') => (tin.tins?.[side]?.features ?? []).map((tri: any) => tri?.geometry?.coordinates?.[0] as Ring | undefined);
    const indices = trianglesTouchingPoint(rings(direction), point);
    const other = direction === 'forw' ? 'bakw' : 'forw';
    const sources = { forw: rt.illstJsonSource, bakw: rt.mercJsonSource };
    const extents: { forw: Extent | null; bakw: Extent | null } = { forw: null, bakw: null };
    for (const side of [direction, other] as const) {
      const features = indices.length > 0 ? toMap(side, polygons(side, indices)) : [];
      for (const feature of features) {
        feature.setStyle(currentStyles);
        sources[side]?.addFeature(feature);
        added.push({ source: sources[side], feature });
        const extent = feature.getGeometry().getExtent();
        extents[side] = extents[side] ? extendExtent(extents[side]!, extent) : [...extent] as Extent;
      }
    }
    // 交差の点そのもの（点のある面）に、輪を重ねる
    const pointMap = toMap(direction, { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [point[0], point[1]] } });
    const mapPoint: number[] | null = pointMap[0]?.getGeometry().getCoordinates() ?? null;
    if (mapPoint) {
      const ring = new OlFeature(new Point(mapPoint));
      ring.setStyle(new Style({ image: new CircleStyle({ radius: 10, stroke: new Stroke({ color: COLLAPSED_TRIANGLE_COLOR, width: 3 }), fill: new Fill({ color: 'rgba(255, 255, 0, 0.5)' }) }), zIndex: 30 }));
      sources[direction]?.addFeature(ring);
      added.push({ source: sources[direction], feature: ring });
      if (!extents[direction]) extents[direction] = boundingExtent([mapPoint]);
    }
    fit(rt.illstMap, extents.forw, illstMaxZoom(), direction === 'forw' && mapPoint ? mapPoint : undefined);
    fit(rt.mercMap, extents.bakw, 19, direction === 'bakw' && mapPoint ? mapPoint : undefined);
  }

  /** 次のエラーへ。件数が 0 なら何もしない */
  function next(): void {
    const tin = deps.tin();
    const count = strictErrorTotal(tin);
    if (!tin || typeof tin !== 'object' || count === 0 || !rt.illstMap || !rt.mercMap || !rt.illstSource) return;
    errorNumber.value = errorNumber.value === null ? 0 : (errorNumber.value + 1) % count;
    const index = errorNumber.value;
    clearHighlight();
    const bakw: any[] = tin.kinks?.bakw?.features ?? [];
    const forw: any[] = tin.kinks?.forw?.features ?? [];
    if (bakw.length + forw.length === 0) { focusCollapsed(index); return; }
    if (index < bakw.length) focusCrossing('bakw', bakw[index].geometry.coordinates);
    else focusCrossing('forw', forw[index - bakw.length].geometry.coordinates);
  }

  return { total, counterText, next, clearHighlight };
}
