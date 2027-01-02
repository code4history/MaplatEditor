// ベクトルタイル（MVT）を読み、種別ごとの決まり（どの層のどの地物か）で地物にする。
import type { Feature } from 'geojson';
import OlFeature from 'ol/Feature';
import MVT from 'ol/format/MVT';
import type { VectorCategory } from '../../../src/utils/referenceData';
import { tileGeometryToFeatures, type TileAddress } from './tileClip';

type Attributes = Record<string, any>;
export interface TileLayerRule {
  layer: string;
  category: VectorCategory;
  match?: (attributes: Attributes) => boolean;
  /** 残す属性（元の id・名前・種類・橋か） */
  describe?: (attributes: Attributes) => Record<string, unknown>;
}

export function decodeVectorTile(bytes: ArrayBuffer, tile: TileAddress, source: string, rules: readonly TileLayerRule[]): Feature[] {
  const features: Feature[] = [];
  for (const name of new Set(rules.map(({ layer }) => layer))) {
    // 座標の刻み（extent）は層ごとに違ってよいので、1 層ずつ読む
    const format = new MVT<OlFeature>({ featureClass: OlFeature, layers: [name] });
    const read = format.readFeatures(bytes) as OlFeature[];
    if (read.length === 0) continue;
    const extent = format.readProjection(bytes as any)?.getExtent()?.[2] || 4096;
    for (const feature of read) {
      const attributes = feature.getProperties();
      const rule = rules.find((candidate) => candidate.layer === name && (candidate.match?.(attributes) ?? true));
      const geometry = feature.getGeometry() as any;
      if (!rule || !geometry) continue;
      const described = Object.entries(rule.describe?.(attributes) ?? {}).filter(([, value]) => value !== undefined && value !== null && value !== '');
      features.push(...tileGeometryToFeatures(geometry.getType(), geometry.getCoordinates(), extent, tile,
        { source, category: rule.category, ...Object.fromEntries(described) }));
    }
  }
  return features;
}

const gsi = (attributes: Attributes) => ({ class: attributes.vt_code === undefined ? undefined : String(attributes.vt_code), label: attributes.vt_text });
// 地図記号の番号（最適化ベクトルタイルの vt_code）: 2703・2713・2723・2733 が橋・高架の道路
const GSI_BRIDGE_ROADS = [2703, 2713, 2723, 2733];

/** 国土地理院 最適化ベクトルタイル */
export const GSI_RULES: readonly TileLayerRule[] = [
  { layer: 'RdCL', category: 'road', describe: (a) => ({ ...gsi(a), bridge: GSI_BRIDGE_ROADS.includes(a.vt_code) || undefined }) },
  { layer: 'RdEdg', category: 'road', describe: gsi },
  { layer: 'RailCL', category: 'rail', describe: gsi },
  { layer: 'BldA', category: 'building', describe: gsi },
  { layer: 'WA', category: 'water', describe: gsi },
  { layer: 'WL', category: 'water', describe: gsi },
  { layer: 'WStrL', category: 'water', describe: gsi },
  { layer: 'Cstline', category: 'water', describe: gsi },
  { layer: 'RvrMgtBdry', category: 'water', describe: gsi },
  { layer: 'AdmBdry', category: 'boundary', describe: gsi },
];

const overture = (a: Attributes) => ({
  sourceId: a.id, label: a['@name'], class: a.class ?? a.subtype,
  bridge: (typeof a.road_flags === 'string' && a.road_flags.includes('is_bridge')) || undefined,
});

/** Overture Maps の公式タイル。テーマごとにファイルが分かれている */
export const OVERTURE_RULES: Readonly<Record<string, readonly TileLayerRule[]>> = {
  transportation: [
    { layer: 'segment', category: 'road', match: (a) => a.subtype === 'road', describe: overture },
    { layer: 'segment', category: 'rail', match: (a) => a.subtype === 'rail', describe: overture },
  ],
  buildings: [{ layer: 'building', category: 'building', describe: overture }],
  base: [{ layer: 'water', category: 'water', describe: overture }],
  divisions: [{ layer: 'division_boundary', category: 'boundary', describe: overture }],
};
