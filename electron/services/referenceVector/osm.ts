// OpenStreetMap から、範囲の中の線と面を取る（Overpass API）。位置は元の値のまま。
import type { Feature, Position } from 'geojson';
import type { LonLatBbox, VectorCategory } from '../../../src/utils/referenceData';

/**
 * overpass-api.de は使わない。編集者向けの公開サーバーで、配布するアプリが裏側として頼ることを断っている。
 * ここは、どのプロジェクトのアプリからも直に使ってよいと明記している（https://overpass.private.coffee/）。
 */
export const OVERPASS_URL = 'https://overpass.private.coffee/api/interpreter';

// 道路は、車の通れない道（歩道・歩行者専用の橋など）も含めて全部取る
const SELECTORS: Record<VectorCategory, string[]> = {
  road: ['way["highway"]'],
  rail: ['way["railway"]["railway"!~"^(abandoned|razed|proposed)$"]'],
  building: ['way["building"]', 'way(r.building)'],
  water: ['way["waterway"]', 'way["natural"~"^(water|coastline)$"]', 'way(r.water)'],
  boundary: ['way["boundary"="administrative"]'],
};
/** 穴のある建物・水面は関係（relation）なので、先に集めて、その構成員の線を取る */
const RELATIONS: Partial<Record<VectorCategory, string>> = {
  building: 'rel["building"]->.building;',
  water: 'rel["natural"="water"]->.water;',
};

export function overpassQuery(categories: readonly VectorCategory[], [west, south, east, north]: LonLatBbox): string {
  const before = categories.map((category) => RELATIONS[category] ?? '').join('');
  const wanted = categories.flatMap((category) => SELECTORS[category]).map((selector) => `${selector};`).join('');
  return `[out:json][timeout:50][maxsize:134217728][bbox:${south},${west},${north},${east}];${before}(${wanted});out geom;`;
}

const AREA_TAGS = ['building', 'natural'];

function categoryOf(tags: Record<string, string>, requested: readonly VectorCategory[]): VectorCategory {
  const found: VectorCategory | undefined = tags.highway ? 'road' : tags.railway ? 'rail' : tags.building ? 'building'
    : tags.waterway || tags.natural ? 'water' : tags.boundary ? 'boundary' : undefined;
  if (found && requested.includes(found)) return found;
  // 関係の構成員の線は、自分には印が無いことがある
  return requested.find((category) => category === 'building' || category === 'water') ?? found ?? requested[0];
}

/** Overpass の答えを地物にする。答えの形でなければ null、処理しきれなかった答えは 'busy' */
export function overpassFeatures(answer: any, requested: readonly VectorCategory[]): Feature[] | null | 'busy' {
  if (!Array.isArray(answer?.elements)) return null;
  // 時間や大きさの上限で止まると、途中までの中身に remark が付いて 200 で返る
  if (typeof answer.remark === 'string' && /error/i.test(answer.remark)) return 'busy';
  const features: Feature[] = [];
  for (const element of answer.elements) {
    if (element?.type !== 'way' || !Array.isArray(element.geometry)) continue;
    const coordinates: Position[] = [];
    const nodes: unknown[] = [];
    element.geometry.forEach((point: any, index: number) => {
      if (!Number.isFinite(point?.lon) || !Number.isFinite(point?.lat)) return;
      coordinates.push([point.lon, point.lat]);
      nodes.push(element.nodes?.[index]);
    });
    if (coordinates.length < 2) continue;
    const tags: Record<string, string> = element.tags ?? {};
    const category = categoryOf(tags, requested);
    const closed = coordinates.length > 3 && coordinates[0][0] === coordinates[coordinates.length - 1][0]
      && coordinates[0][1] === coordinates[coordinates.length - 1][1];
    const area = closed && AREA_TAGS.some((key) => tags[key]) && tags.natural !== 'coastline';
    const kind = tags.highway ?? tags.railway ?? tags.building ?? tags.waterway ?? tags.natural ?? tags.boundary;
    features.push({
      type: 'Feature',
      properties: {
        source: 'osm', sourceId: `way/${element.id}`, category, nodes,
        ...(kind ? { class: kind } : {}), ...(tags.name ? { label: tags.name } : {}), ...(tags.bridge && tags.bridge !== 'no' ? { bridge: true } : {}),
      },
      geometry: area ? { type: 'Polygon', coordinates: [coordinates] } : { type: 'LineString', coordinates },
    });
  }
  return features;
}
