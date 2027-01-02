// 参考情報のベクトルデータを、提供元・種別・範囲から取る。宛先の URL はここだけで組む（画面からは受け取らない）。
import type { Feature } from 'geojson';
import { PMTiles, type RangeResponse, type Source } from 'pmtiles';
import {
  VECTOR_CATEGORIES, bboxSpanMeters, isLonLatBbox,
  type LonLatBbox, type VectorCategory, type VectorLoadFailure, type VectorLoadResult, type VectorProvider,
} from '../../../src/utils/referenceData';
import { guardedFetch, guardedFetchBytes, type GuardedFetchFailure } from '../remoteFetchGuard';
import { OVERPASS_URL, overpassFeatures, overpassQuery } from './osm';
import { tilesOfBbox, type TileAddress } from './tileClip';
import { GSI_RULES, OVERTURE_RULES, decodeVectorTile, type TileLayerRule } from './vectorTiles';

const MAX_SPAN_METERS = 3_000;
export const MAX_FEATURES = 50_000;
export const MAX_POINTS = 500_000;
const PARALLEL = 6;
const MAX_TILE_BYTES = 16 * 1024 * 1024;

export const VECTOR_PROVIDERS: readonly VectorProvider[] = [
  { id: 'overture', title: { en: 'Overture Maps' }, categories: [...VECTOR_CATEGORIES], attribution: '© OpenStreetMap contributors, Overture Maps Foundation', maxSpanMeters: MAX_SPAN_METERS },
  { id: 'gsi', title: { ja: '地理院地図', en: 'GSI Maps (Japan)' }, categories: [...VECTOR_CATEGORIES], attribution: '国土地理院最適化ベクトルタイル', maxSpanMeters: MAX_SPAN_METERS },
  { id: 'osm', title: { en: 'OpenStreetMap' }, categories: [...VECTOR_CATEGORIES], attribution: '© OpenStreetMap contributors (ODbL)', maxSpanMeters: MAX_SPAN_METERS },
];

class LoadError extends Error {
  constructor(readonly code: VectorLoadFailure) { super(code); }
}

function fail(failure: GuardedFetchFailure, signal: AbortSignal): never {
  if (signal.aborted) throw new LoadError('canceled');
  if (failure.code === 'too-large') throw new LoadError('too-many');
  if (failure.code === 'http-status') throw new LoadError([429, 502, 503, 504].includes(failure.status ?? 0) ? 'busy' : 'http-status');
  throw new LoadError('network');
}

async function inParallel<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) await run(items[next++]);
  }));
}

const toArrayBuffer = (bytes: Buffer): ArrayBuffer => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

/** 地物を数えながらためる。多すぎたら、全部を取り終える前に止める */
function collector() {
  const features: Feature[] = [];
  let points = 0;
  return {
    features,
    add(added: readonly Feature[]) {
      for (const feature of added) {
        const { type, coordinates } = feature.geometry as any;
        points += type === 'Point' ? 1 : type === 'LineString' ? coordinates.length : coordinates.reduce((sum: number, ring: unknown[]) => sum + ring.length, 0);
        features.push(feature);
      }
      if (features.length > MAX_FEATURES || points > MAX_POINTS) throw new LoadError('too-many');
    },
  };
}
type Collector = ReturnType<typeof collector>;
type Loader = (categories: VectorCategory[], bbox: LonLatBbox, signal: AbortSignal, out: Collector) => Promise<void>;

/** 混んでいるときの答え（429・504）は「10 秒待って」なので、1 回だけ待って取り直す */
const OVERPASS_WAIT_MS = 10_000;
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

const loadOsm: Loader = async (categories, bbox, signal, out) => {
  const url = `${OVERPASS_URL}?data=${encodeURIComponent(overpassQuery(categories, bbox))}`;
  let fetched = await guardedFetch(url, { timeoutMs: 60_000, signal });
  if (!fetched.ok && fetched.code === 'http-status' && (fetched.status === 429 || fetched.status === 504)) {
    await pause(OVERPASS_WAIT_MS, signal);
    fetched = await guardedFetch(url, { timeoutMs: 60_000, signal });
  }
  if (!fetched.ok) return fail(fetched, signal);
  let answer: unknown;
  try { answer = JSON.parse(fetched.text); } catch { throw new LoadError('parse'); }
  const features = overpassFeatures(answer, categories);
  if (features === 'busy') throw new LoadError('busy');
  if (!features) throw new LoadError('parse');
  out.add(features);
};

const rulesFor = (rules: readonly TileLayerRule[], categories: readonly VectorCategory[]) => rules.filter(({ category }) => categories.includes(category));

const loadGsi: Loader = async (categories, bbox, signal, out) => {
  const rules = rulesFor(GSI_RULES, categories);
  await inParallel(tilesOfBbox(bbox, 16), async (tile) => {
    const fetched = await guardedFetchBytes(`https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/${tile.z}/${tile.x}/${tile.y}.pbf`,
      { timeoutMs: 20_000, maxBytes: MAX_TILE_BYTES, signal });
    if (!fetched.ok) {
      // 何も無い所（沖・国外）にはタイルが無い
      if (fetched.code === 'http-status' && fetched.status === 404) return;
      fail(fetched, signal);
    }
    out.add(decodeVectorTile(toArrayBuffer(fetched.bytes), tile, 'gsi', rules));
  });
};

/** PMTiles の 1 ファイルを、必要な所だけ Range で読む */
class GuardedRangeSource implements Source {
  constructor(private readonly url: string, private readonly signal: AbortSignal) {}
  getKey() { return this.url; }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const fetched = await guardedFetchBytes(this.url, {
      headers: { Range: `bytes=${offset}-${offset + length - 1}` }, timeoutMs: 30_000, maxBytes: Math.max(length, 1), signal: this.signal,
    });
    if (!fetched.ok) return fail(fetched, this.signal);
    return { data: toArrayBuffer(fetched.bytes), etag: fetched.headers.get('etag') ?? undefined };
  }
}

const OVERTURE_RELEASE = /^\d{4}-\d{2}-\d{2}\.\d+$/;
const loadOverture: Loader = async (categories, bbox, signal, out) => {
  const catalog = await guardedFetch('https://stac.overturemaps.org/catalog.json', { signal });
  if (!catalog.ok) return fail(catalog, signal);
  let latest: unknown;
  try { latest = JSON.parse(catalog.text).latest; } catch { throw new LoadError('parse'); }
  if (typeof latest !== 'string' || !OVERTURE_RELEASE.test(latest)) throw new LoadError('parse');
  for (const [theme, themeRules] of Object.entries(OVERTURE_RULES)) {
    const rules = rulesFor(themeRules, categories);
    if (rules.length === 0) continue;
    const archive = new PMTiles(new GuardedRangeSource(`https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/${latest}/${theme}.pmtiles`, signal));
    const { maxZoom } = await archive.getHeader();
    await inParallel(tilesOfBbox(bbox, maxZoom), async (tile: TileAddress) => {
      const found = await archive.getZxy(tile.z, tile.x, tile.y);
      if (found) out.add(decodeVectorTile(found.data, tile, 'overture', rules));
    });
  }
};

const LOADERS: Record<string, Loader> = { osm: loadOsm, gsi: loadGsi, overture: loadOverture };

const overlaps = (feature: Feature, [west, south, east, north]: LonLatBbox): boolean => {
  const { type, coordinates } = feature.geometry as any;
  const path: number[][] = type === 'Point' ? [coordinates] : type === 'LineString' ? coordinates : coordinates[0];
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lon, lat] of path) { w = Math.min(w, lon); e = Math.max(e, lon); s = Math.min(s, lat); n = Math.max(n, lat); }
  return w <= east && e >= west && s <= north && n >= south;
};

export async function loadReferenceVector(input: unknown, signal: AbortSignal): Promise<VectorLoadResult> {
  const request = (input ?? {}) as { provider?: unknown; categories?: unknown; bbox?: unknown };
  const provider = VECTOR_PROVIDERS.find(({ id }) => id === request.provider);
  const wanted = Array.isArray(request.categories) ? request.categories : [];
  const categories = provider?.categories.filter((category) => wanted.includes(category)) ?? [];
  if (!provider || categories.length === 0 || !isLonLatBbox(request.bbox)) return { ok: false, code: 'invalid-request' };
  // 画面の側の丸めで断らないよう、少しだけ余裕を見る
  if (bboxSpanMeters(request.bbox) > provider.maxSpanMeters * 1.05) return { ok: false, code: 'too-wide' };
  const bbox = request.bbox;
  const out = collector();
  // 1 か所でも失敗したら、残りの取得も止める
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  signal.addEventListener('abort', onAbort);
  try {
    await LOADERS[provider.id](categories, bbox, stop.signal, out);
    if (signal.aborted) return { ok: false, code: 'canceled' };
    return {
      ok: true, attribution: provider.attribution, fetchedAt: new Date().toISOString(),
      collection: { type: 'FeatureCollection', features: out.features.filter((feature) => overlaps(feature, bbox)) },
    };
  } catch (error) {
    if (signal.aborted) return { ok: false, code: 'canceled' };
    if (error instanceof LoadError) return { ok: false, code: error.code };
    console.error('[referenceVector] failed:', error);
    return { ok: false, code: 'parse' };
  } finally {
    stop.abort();
    signal.removeEventListener('abort', onAbort);
  }
}
