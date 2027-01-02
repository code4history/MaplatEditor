// 参考情報（地図の編集の地理の面に重ねる、読むだけのベクトルデータ）の形と変換。
// 画面にも Electron にも寄りかからない（地図の部品の型も使わない）。
//
// 1 つの地物は、元の座標系のままの座標（native）と、その座標系（crs）を持つ。画面に出す位置はそこから求める。
// こうしておくと、点に吸着した対応点へ、元とまったく同じ値を書ける（座標系の往復で値が変わらない）。
import type { CrsObject } from '@maplat/transform';
import type { FeatureCollection, Position } from 'geojson';
import { crsToLonLat, crsToMercator, lonLatToCrs } from './crsProjection.ts';

export const REFERENCE_KINDS = ['layers', 'map', 'poi', 'vector', 'file'] as const;
export type ReferenceKind = typeof REFERENCE_KINDS[number];
export const VECTOR_CATEGORIES = ['road', 'rail', 'building', 'water', 'boundary'] as const;
export type VectorCategory = typeof VECTOR_CATEGORIES[number];
/** 西・南・東・北（経緯度） */
export type LonLatBbox = [number, number, number, number];

/** 線の端が、タイルの継ぎ目で切った所か。切った端は本物の頂点ではないので、頂点として吸着しない */
export const CUT_START = 1;
export const CUT_END = 2;

export type ReferenceGeometry =
  | { type: 'Point'; coordinates: Position }
  | { type: 'LineString'; coordinates: Position[] }
  | { type: 'Polygon'; coordinates: Position[][] };

export interface ReferenceFeature {
  geometry: ReferenceGeometry;
  /** 座標の座標系。省くと Web メルカトル */
  crs?: CrsObject;
  label?: string;
  cut?: number;
}

/** 編集環境に覚える、参考情報 1 件の中身 */
export interface ReferenceSpec {
  id: string;
  kind: ReferenceKind;
  title: string;
  visible: boolean;
  /** 色の番号（REFERENCE_COLORS の添字） */
  color: number;
  /** map・poi の参照先 */
  uid?: string;
  /** vector の取り方 */
  provider?: string;
  categories?: VectorCategory[];
  bbox?: LonLatBbox;
  /** vector・file の写しを取った時刻（ISO 8601） */
  fetchedAt?: string;
  attribution?: string;
}

export interface VectorProvider {
  id: string;
  /** 言語ごとの名前 */
  title: Record<string, string>;
  categories: VectorCategory[];
  /** 地図の帰属表示に出す文（平文） */
  attribution: string;
  /** 1 回に読み込める範囲の、一辺の上限（m） */
  maxSpanMeters: number;
}

export type VectorLoadFailure = 'invalid-request' | 'too-wide' | 'too-many' | 'network' | 'http-status' | 'busy' | 'parse' | 'canceled';
export type VectorLoadResult =
  | { ok: true; collection: FeatureCollection; attribution: string; fetchedAt: string }
  | { ok: false; code: VectorLoadFailure };

/** 参考情報にする地図の、1 つのレイヤーの対応点と対応線 */
export interface ReferenceLayerInput {
  gcps: ReadonlyArray<readonly unknown[]>;
  edges: ReadonlyArray<readonly unknown[]>;
  crs?: CrsObject;
  /** 番号の前に付ける印（メインは空、サブは「2-」など） */
  labelPrefix?: string;
}

/** 赤（対応点・対応線）と青（三角網）と灰（外形）を避けた、参考情報の色 */
export const REFERENCE_COLORS = ['#00796b', '#7b1fa2', '#a04000', '#4b6f00', '#ad1457'] as const;
export const referenceColorOf = (index: number): string => REFERENCE_COLORS[Math.abs(Math.trunc(index) || 0) % REFERENCE_COLORS.length];

export const WGS84: CrsObject = { epsg: 4326 };

const isPosition = (value: unknown): value is Position =>
  Array.isArray(value) && value.length >= 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);

/** 2 つの座標系が同じ定義か（省いたものは Web メルカトル） */
export function sameCrs(a: CrsObject | undefined, b: CrsObject | undefined): boolean {
  const key = (crs: CrsObject | undefined) => {
    const entries = Object.entries(crs ?? { epsg: 3857 }).filter(([, value]) => value !== undefined);
    return JSON.stringify(entries.sort(([x], [y]) => (x < y ? -1 : 1)));
  };
  return a === b || key(a) === key(b);
}

/** 地物の 1 点を、別の座標系の値にする。座標系が同じなら元の値そのもの */
export function referencePointInCrs(native: Position, from: CrsObject | undefined, to: CrsObject | undefined): [number, number] | false {
  if (sameCrs(from, to)) return [native[0], native[1]];
  if (sameCrs(to, undefined)) return crsToMercator(native, from);
  const lonLat = crsToLonLat(native, from);
  return lonLat === false ? false : lonLatToCrs(lonLat, to);
}

/** 地図の対応点と対応線（折れ点込み）を、参考情報の地物にする */
export function gcpReferenceFeatures(layers: readonly ReferenceLayerInput[]): ReferenceFeature[] {
  const features: ReferenceFeature[] = [];
  for (const { gcps, edges, crs, labelPrefix = '' } of layers) {
    for (const edge of edges) {
      const ends = edge[2] as [number, number] | undefined;
      const from = ends && gcps[ends[0]]?.[1];
      const to = ends && gcps[ends[1]]?.[1];
      const coordinates = [from, ...(Array.isArray(edge[1]) ? edge[1] : []), to];
      if (!coordinates.every(isPosition)) continue;
      features.push({ geometry: { type: 'LineString', coordinates }, crs });
    }
    gcps.forEach((gcp, index) => {
      if (!isPosition(gcp[1])) return;
      features.push({ geometry: { type: 'Point', coordinates: gcp[1] }, crs, label: `${labelPrefix}${index + 1}` });
    });
  }
  return features;
}

/** 名前の値（文字列か、言語ごとの値）から、画面に出す 1 つを選ぶ */
function labelText(value: unknown, lang: string): string | undefined {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value.trim() || undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const texts = value as Record<string, unknown>;
  const picked = [texts[lang], texts.ja, texts.en, ...Object.values(texts)].find((text) => typeof text === 'string' && text.trim());
  return picked as string | undefined;
}

const splitGeometry = (geometry: any): ReferenceGeometry[] => {
  const points = (value: unknown) => Array.isArray(value) && value.every(isPosition);
  switch (geometry?.type) {
    case 'Point': return isPosition(geometry.coordinates) ? [geometry] : [];
    case 'LineString': return points(geometry.coordinates) && geometry.coordinates.length > 1 ? [geometry] : [];
    case 'Polygon': return Array.isArray(geometry.coordinates) && geometry.coordinates.length > 0
      && geometry.coordinates.every((ring: unknown) => points(ring) && (ring as unknown[]).length > 3) ? [geometry] : [];
    case 'MultiPoint': case 'MultiLineString': case 'MultiPolygon':
      return Array.isArray(geometry.coordinates)
        ? geometry.coordinates.flatMap((coordinates: unknown) => splitGeometry({ type: geometry.type.slice(5), coordinates })) : [];
    case 'GeometryCollection': return Array.isArray(geometry.geometries) ? geometry.geometries.flatMap(splitGeometry) : [];
    default: return [];
  }
};

const inLonLatRange = (geometry: ReferenceGeometry): boolean => {
  const ok = ([lon, lat]: Position) => Math.abs(lon) <= 360 && Math.abs(lat) < 90;
  if (geometry.type === 'Point') return ok(geometry.coordinates);
  return geometry.type === 'LineString' ? geometry.coordinates.every(ok) : geometry.coordinates.every((ring) => ring.every(ok));
};

/**
 * 経緯度の GeoJSON（FeatureCollection・Feature・形だけ）を参考情報の地物にする。
 * 読めない形・経緯度でない座標の地物は飛ばす。GeoJSON でなければ null。
 * `fromTiles` は、切り口の印（cut）を読むか。よそのデータの同じ名前の属性は、印ではない。
 */
export function geoJsonReferenceFeatures(input: unknown, lang = 'ja', fromTiles = false): ReferenceFeature[] | null {
  const source = input as any;
  if (!source || typeof source !== 'object') return null;
  const items = source.type === 'FeatureCollection' ? source.features : source.type === 'Feature' ? [source] : [{ geometry: source, properties: null }];
  if (!Array.isArray(items)) return null;
  if (!['FeatureCollection', 'Feature', 'Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection'].includes(source.type)) return null;
  const features: ReferenceFeature[] = [];
  for (const item of items) {
    const properties = item?.properties ?? {};
    const label = labelText(properties.label ?? properties.name ?? properties.title, lang);
    const cut = fromTiles ? Number(properties.cut) || undefined : undefined;
    for (const geometry of splitGeometry(item?.geometry)) {
      if (inLonLatRange(geometry)) features.push({ geometry, crs: WGS84, ...(label ? { label } : {}), ...(cut ? { cut } : {}) });
    }
  }
  return features;
}

/** 範囲の一辺（長い方）の、地上の長さ（m。だいたい） */
export function bboxSpanMeters([west, south, east, north]: LonLatBbox): number {
  const perDegree = 111_320;
  return Math.max((east - west) * perDegree * Math.cos(((south + north) / 2) * Math.PI / 180), (north - south) * perDegree);
}

export function isLonLatBbox(value: unknown): value is LonLatBbox {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((n) => Number.isFinite(n))) return false;
  const [west, south, east, north] = value as number[];
  return west < east && south < north && west >= -180 && east <= 180 && south > -85.06 && north < 85.06;
}
