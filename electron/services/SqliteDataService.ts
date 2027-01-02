// Write Store (書き込みは SQLite の Write Store に集め、検索は別の層で行う決まり): 全ての書き込みと単一レコード読みはSQLite(maplat.sqlite)が担う。
// WALモード+busy_timeoutにより、ロック保持は書き込みトランザクション中のみとなり、
// 複数エディタインスタンスの同時利用が可能。一覧/全文/位置情報検索は
// SearchDataService(インメモリDuckDBのsqlite ATTACH)が担当する。
//
// schema v2 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): 全アセット(map/app/base_map)の正本キーは不変の uid (UUIDv4)。
// ユーザー編集可能な slug は asset_registry がグローバル一意性を強制する
// (全ての slug 書込は registerAsset/renameAssetSlug を経由し、アセット表と同一Txで二重書きする)。
// 全 upsert は revision による楽観ロック。旧schema(v1) の DB ファイルは起動時に
// _maplat-v1.sqlite へ退避され、レガシー入力(nedb.db/settings)から再取込される。
import { DatabaseSync } from 'node:sqlite';
import Datastore from '@seald-io/nedb';
import { BrowserWindow } from 'electron';
import fs from 'fs-extra';
import path from 'path';
import builtinBaseMaps from '../builtin_base_maps.json';
import SettingsService from './SettingsService';
import { normalizeRuntimeKeys } from './MaplatRuntimeKeys';
import { normalizeLangResource, normalizeMapLangFields, type LangResource } from '../../src/utils/langResource';
import { lacksRequiredAttribution } from '../../src/utils/attributionRequirement';
import { adoptDeprecatedMapNames } from '../../src/utils/mapNameUnification';
import { compiledPointToMercator } from '../../src/utils/compiledGeo';
import { hasLayerTransformDeclaration, imageCorners, readWorldFileSurface, validateCompiledGeo } from '../utils/store_handler';
// 512px パスの派生は単一関数へ集約する（マイルストーン）
import { thumb512PathFor, thumb52PathFor } from '../../src/utils/thumbnailPaths';
// 512px の符号化・復号は宛先/入力の拡張子だけで決まる唯一の実装へ委譲する
import { readImageMeta } from '../utils/thumbnail512Codec';
import {
  isTileFile,
  readNumericDirs,
  selectThumbnail512Level,
  stitchThumbnail512,
} from '../utils/thumbnail512Stitch';
import {
  createSlugReservationService,
  slugCheckResultIsAvailable,
  type SlugReservationService,
} from './SlugReservationService';
import { toDraftKind } from './slugReservationKind';
import AssetDraftService from './AssetDraftService';
import { generateUid, isValidSlug, resolveSlugCollision, type AssetKind } from './assetIdentity';
import { UUID_PATTERN } from '../adapters/StorageAdapter';
import { createResettableSingleFlight } from './ResettableSingleFlight';
import { toDbOpenError } from '../utils/dbOpenFailure';
import { mercatorBboxToWgs84, type Bbox } from '../utils/webMercator';
import { runColdBoot } from './OriginalsMigrationService';
// 画像の内部名を UUID に統一する一回限りの移行（取込の中間段ではない。migrate() の注記を参照）
import { runAssetUuidNamesColdBoot } from './AssetUuidNamesMigrationService';
import { runMaplibreVersionColdBoot } from './MaplibreVersionMigrationService';
import { copyVerified, sameContent } from './assetImageRefs';
import { writeLegacyMigrationReport, appendMigrationWarnings } from './MigrationReportService';

type BaseMapScope = 'builtin' | 'user';

export interface MapListResult {
  docs: any[];
  prev: boolean;
  next: boolean;
  pageUpdate?: number;
  /** 条件一致の総件数。一覧の「全N件」表示に使う(2026-07-16 件数表示統一) */
  total?: number;
}

export interface AppListResult {
  docs: any[];
  prev: boolean;
  next: boolean;
  pageUpdate?: number;
  /** 条件一致の総件数。一覧の「全N件」表示に使う(2026-07-16 件数表示統一) */
  total?: number;
}

export interface BaseMapVisibilityItem {
  uid: string;
  mapID: string;
  scope: BaseMapScope;
  enabled: boolean;
  locked: boolean;
  data: any;
  // IPC 返却時に resolveBaseMapListImage で付与される表示用フィールド（永続カラムではない）
  thumbnailUrl?: string | null;
  // IPC 返却時に resolveBaseMapRuntimeTileUrl で付与される実行時専用フィールド
  // （永続カラムではない）。merc かつ導出可能なときのみ own key として存在する。
  url_?: string;
}

export interface BaseMapCatalogItem {
  uid: string;
  mapID: string;
  scope: BaseMapScope;
  data: any;
  alwaysVisible: boolean;
  alwaysLocked: boolean;
  // BaseMapVisibilityItem.url_ と同じ（IPC 返却時のみ・非永続）
  url_?: string;
}

// 楽観ロック(資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): expectedRevision 指定時に他の書き込みが先行していた場合に投げる
export class RevisionConflictError extends Error {
  readonly kind = 'revision-conflict';
  readonly current: number;
  constructor(current: number) {
    super(`Revision conflict: current revision is ${current}`);
    this.name = 'RevisionConflictError';
    this.current = current;
  }
}

// slug 予約の promote 検証が他 asset_uid の有効予約を検出した場合に投げる。
// save の withTransaction 内で throw することで本体書込を rollback し、asset を作らない。
export class SlugReservationConflictError extends Error {
  readonly kind = 'slug-reservation-conflict';
  constructor(slug: string) {
    super(`Slug reserved by another instance: ${slug}`);
    this.name = 'SlugReservationConflictError';
  }
}

// upsertPoiSource が対象行を見つけられなかった (並行 delete に負けた) 場合に投げる。
// upsert-as-insert で削除済みソースを復活させないためのガード (delete-race resurrection 防止)
export class PoiSourceNotFoundError extends Error {
  readonly kind = 'poi-source-not-found';
  constructor(uid: string) {
    super(`POI source not found: ${uid}`);
    this.name = 'PoiSourceNotFoundError';
  }
}

// upsertAssetMeta の同型ガード: ImageAssetService.rename の事前チェックと書込の間に並行 delete が
// 挟まった場合、INSERT で復活 (revision=1 + registry slug 再占有) させず not-found として失敗させる
export class AssetNotFoundError extends Error {
  readonly kind = 'asset-not-found';
  constructor(uid: string) {
    super(`Asset not found: ${uid}`);
    this.name = 'AssetNotFoundError';
  }
}

interface Folders {
  saveFolder: string;
  settingsDir: string;
  retiredSettingsDir: string;
  sqliteFile: string;
  nedbFile: string;
  retiredNedbFile: string;
}

interface InitializedDb {
  db: DatabaseSync;
  slugReservations: SlugReservationService;
}

// レガシー移行の実行結果(slugサフィックス改名・ファイルリネーム・警告)。
// {saveFolder}/migration-report-v2.json に書かれ、後続タスクでレンダラに一覧表示される
export interface MigrationReport {
  renamedSlugs: Array<{ kind: AssetKind; from: string; to: string }>;
  renamedFiles: Array<{ from: string; to: string }>;
  warnings: string[];
}

// 0.7.0 → 1.0.0 は **一気通貫** で移行する(中間スキーマを通らない)。
// ∴ 起動時の marker は 2 つだけである。0.7.0 の入力から到達しない段(SQLite ストアは
// 未公開であり、その内部の世代差を埋める段は公開版に同梱する意味がない)は撤去した。
// 撤去した marker ID は既存の開発用 DB の schema_migrations に残るが無害である
// (孤児 marker はこのリポジトリで前例がある。掃除は書き込みを増やすだけなので行わない)。
const LEGACY_MIGRATION_ID = '2026-07-04-sqlite-write-store-legacy-import';

// 常時表示から外せないベースマップ(ビューア/エディタの最終フォールバック基盤)。slug で判定
const FORCED_ALWAYS_BASE_MAP_IDS = new Set(['osm']);

// 未保存地図の暫定表示設定キーの接頭辞 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。
// map_base_map_visibility.map_uid は保存済み地図では uid(UUID) だが、未保存の地図には
// uid が無いため slug を仮キーとして使う。仮キーには必ずこの接頭辞を付け、uid と
// 形状衝突し得ない sentinel にする(slug は英数+ハイフンを許すため UUID 形状になり得る)。
// 初回保存時に adoptProvisionalVisibility が uid キーへ引き継ぎ、放棄された行は
// sweepStaleProvisionalVisibility が起動時に削除する
const PROVISIONAL_MAP_KEY_PREFIX = 'slug:';
// 512px サムネイル起動時マイニングの v2 マーカー。レガシー移行後に1回だけ実行する。
// v1（'2026-07-20-thumbnail-512-mining'）は crop 前提が実データで成立しない場合に壊れた 512px を
// 恒久化したため v2 で自己修復する（v1 の marker 行は既存 DB に残るが無害）。
// これは「スキーマの移行」ではなくタイルからの **導出** なので移行の一気通貫化の後も残る
const THUMBNAIL_512_MINING_V2_ID = '2026-07-21-thumbnail-512-mining-v2';
// 512px サムネイル起動時マイニングの v3 マーカー。v2 はズーム2タイルが無い小さい地図（長辺 512px 以下）を
// 飛ばしていたため、その地図にだけ最大ズームの段から 512px を作る。v2 とは別に 1 回だけ実行する
const THUMBNAIL_512_MINING_V3_ID = '2026-11-14-thumbnail-512-mining-v3';
// 画像の内部名を UUID（ベースマップは uid）へ複製で移す一回限りの移行の印。
// 取込の段ではない（0.7.0 の取込行に限らず 1.0.0〜1.1.x のすべての行が対象で、到達先は 1.2.0 の命名の契約）。
// 印の定数はこのファイルの行頭に集める規約に従い、AssetUuidNamesMigrationService へは引数で渡す
const ASSET_UUID_NAMES_V1_ID = '2026-10-11-asset-uuid-names-v1';
// アプリの MapLibre GL JS の版（文書の最上位の maplibreMajorVersion）を、値の無い既存のアプリに 5 で書き込む
// 一回限りの移行の印。MaplibreVersionMigrationService へは引数で渡す（印の定数はこのファイルの行頭に集める）
const MAPLIBRE_VERSION_V1_ID = '2026-12-maplibre-version-v1';

// ベースマップ保存要求 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): uid あり=既存ユーザーベースマップの更新(slug変更=同一uidの付け替え)、
// uid なし=新規作成(uid採番)。tms.mapID は保存時に slug で上書きされる。
// create=true は新規作成の明示合図: uid を事前採番 preset として採用する
// (slug 予約の帰属 asset_uid と行 uid を一致させ promote を成立させる)。
// create なし/false の uid 有無 dispatch は従来どおり(update 経路の NotFound throw=復活防止不変)
export interface BaseMapSavePayload {
  uid?: string;
  slug: string;
  // 種別軸。renderer 側の tms.kind を素通しで data_json に書く。
  // 平行型（src/electron.d.ts と同一）: kind 明示の最小差分（574 の 400 文字窓を維持）。
  tms: { kind?: string } & Record<string, unknown>;
  expectedRevision?: number;
  create?: boolean;
}

// POI ソース (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): FeatureCollection の blob(editor内部形: _maplatUid 入り)を data_json に持つ。
export type PoiSourceMode = 'local' | 'remote';

export interface PoiSourceInput {
  title: LangResource;
  mode: PoiSourceMode;
  url?: string;
  dataJson: string;
  featureCount: number;
}

export interface PoiSourceRecord {
  uid: string;
  slug: string;
  title: LangResource;
  mode: PoiSourceMode;
  url: string | null;
  dataJson: string;
  featureCount: number;
  revision: number;
  updatedAt: string;
}

// 一覧軽量化 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): data blob(dataJson)を含まない
export interface PoiSourceSummary {
  uid: string;
  slug: string;
  title: LangResource;
  mode: PoiSourceMode;
  url: string | null;
  featureCount: number;
  revision: number;
  updatedAt: string;
}

// 画像等アセット (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): バイト実体は別管理(tiles/tmbs同様のファイル)で、本テーブルはメタデータのみ持つ。
/** 素材を参照している資産（POI ソース・アプリ） */
export interface AssetReferenceRow {
  uid: string;
  slug: string;
  title: Record<string, string>;
}

export interface AssetInput {
  lang: string;
  sourceName?: string | null;
  title: LangResource;
  mime: string;
  ext: string;
  width?: number;
  height?: number;
  byteSize: number;
}

export interface AssetRecord {
  uid: string;
  slug: string;
  lang: string;
  sourceName: string | null;
  title: LangResource;
  mime: string;
  ext: string;
  width: number | null;
  height: number | null;
  byteSize: number;
  revision: number;
  updatedAt: string;
}

const ASSET_TABLES: Partial<Record<AssetKind, string>> = {
  map: 'maps',
  app: 'apps',
  base_map: 'base_maps',
  poi_source: 'poi_sources',
  asset: 'assets',
};

// --- 全文検索(FTS5)/位置情報検索(R-Tree)用ヘルパー ---
// トークナイザはICU(Intl.Segmenter)の日本語単語分割。追加依存なしで全プラットフォーム同一動作。
const jaSegmenter = new Intl.Segmenter('ja', { granularity: 'word' });

export function tokenizeForSearch(text: string): string {
  if (!text) return '';
  return [...jaSegmenter.segment(text)]
    .filter((seg) => seg.isWordLike)
    .map((seg) => seg.segment)
    .join(' ');
}

// 文字列またはロケール別オブジェクト({ja:...,en:...})から検索対象文字列を集める
function collectSearchStrings(value: any): string[] {
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.values(value).filter((v): v is string => typeof v === 'string' && v.trim() !== '');
  }
  return [];
}

function ftsRawFromJson(dataJson: string, fields: string[]): string {
  try {
    const doc = JSON.parse(dataJson);
    return fields
      .flatMap((field) => {
        const value = field.split('.').reduce((current, key) => current?.[key], doc);
        return collectSearchStrings(value);
      })
      .join('\n');
  } catch {
    return '';
  }
}

// POIソースのFTS raw: slug + title 全言語 + 各 feature の 表示ID/name/desc テキスト。
// name/desc は LangResource(内部形 object / 交換形 string)双方を受容する。
// 引数は接続毎登録のSQL関数 maplat_poi_fts_raw(data_json, title_json, slug) から渡る。
function poiFtsRawFromJson(dataJson: string, titleJson: string, slug: string): string {
  const parts: string[] = [];
  if (slug) parts.push(slug);
  try {
    parts.push(...collectSearchStrings(JSON.parse(titleJson)));
  } catch {
    // title_json 不正時は slug/feature のみで索引化する
  }
  try {
    const fc = JSON.parse(dataJson);
    const features = Array.isArray(fc?.features) ? fc.features : [];
    for (const feature of features) {
      if (feature?.id != null && feature.id !== '') parts.push(String(feature.id));
      const props = feature?.properties;
      if (props && typeof props === 'object') {
        parts.push(...collectSearchStrings(props.name));
        parts.push(...collectSearchStrings(props.desc));
      }
    }
  } catch {
    // data_json 不正時は slug/title のみで索引化する
  }
  return parts.join('\n');
}

// 変換の宣言がある地図では、副層を含むメルカトル範囲を索引に入れる。
function mapBboxFromJson(dataJson: string): string | null {
  try {
    const doc = JSON.parse(dataJson);
    const subMaps: typeof doc[] = Array.isArray(doc.sub_maps) ? doc.sub_maps : [];
    const layers = [doc, ...subMaps];
    const hasDeclaredTransform = layers.some(hasLayerTransformDeclaration);
    const indexedLayers = hasDeclaredTransform ? layers : [doc];
    let bbox: number[] | null = null;
    const include = ([x, y]: number[]) => {
      bbox = bbox
        ? [Math.min(bbox[0], x), Math.min(bbox[1], y), Math.max(bbox[2], x), Math.max(bbox[3], y)]
        : [x, y, x, y];
    };

    for (const [index, layer] of indexedLayers.entries()) {
      if (layer.tinEnabled === false) {
        const surface = readWorldFileSurface(layer, index > 0);
        for (const pixel of imageCorners(layer) ?? surface.bounds!) {
          const merc = surface.transform(pixel);
          if (merc === false) return null;
          include(merc);
        }
        continue;
      }

      if (hasLayerTransformDeclaration(layer)) validateCompiledGeo(layer);
      const vertices = layer.compiled?.vertices_points;
      if (!Array.isArray(vertices)) continue;
      for (const vertex of vertices) {
        const point = vertex?.[1];
        if (!Array.isArray(point) || typeof point[0] !== 'number' || typeof point[1] !== 'number') {
          if (hasDeclaredTransform) return null;
          continue;
        }
        const merc = compiledPointToMercator(point, layer.compiled.yaxisMode, layer.crs);
        if (merc === false) return null;
        include(merc);
      }
    }
    return bbox ? JSON.stringify(bbox) : null;
  } catch {
    return null;
  }
}

function poiBboxFromJson(dataJson: string): string | null {
  try {
    const fc = JSON.parse(dataJson);
    const features = Array.isArray(fc?.features) ? fc.features : [];
    if (features.length === 0) return null;

    function collectCoords(geom: any): [number, number][] {
      if (!geom || !geom.type || !geom.coordinates) return [];
      const type = geom.type;
      const coords = geom.coordinates;
      if (type === 'Point') return [[coords[0], coords[1]]];
      if (type === 'MultiPoint' || type === 'LineString') return coords;
      if (type === 'MultiLineString' || type === 'Polygon') {
        const result: [number, number][] = [];
        for (const ring of coords) { for (const c of ring) result.push([c[0], c[1]]); }
        return result;
      }
      if (type === 'MultiPolygon') {
        const result: [number, number][] = [];
        for (const polygon of coords) { for (const ring of polygon) { for (const c of ring) result.push([c[0], c[1]]); } }
        return result;
      }
      if (type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
        const result: [number, number][] = [];
        for (const g of geom.geometries) result.push(...collectCoords(g));
        return result;
      }
      return [];
    }

    let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
    let found = false;
    for (const feature of features) {
      const pts = collectCoords(feature?.geometry);
      for (const [lng, lat] of pts) {
        if (typeof lng !== 'number' || typeof lat !== 'number') continue;
        if (!isFinite(lng) || !isFinite(lat)) continue;
        minLng = Math.min(minLng, lng); minLat = Math.min(minLat, lat);
        maxLng = Math.max(maxLng, lng); maxLat = Math.max(maxLat, lat);
        found = true;
      }
    }
    if (!found) return null;
    const mercX = (lng: number) => lng * 20037508.34 / 180;
    const mercY = (lat: number) => Math.log(Math.tan((90 + lat) * Math.PI / 360)) * 20037508.34 / Math.PI;
    return JSON.stringify([mercX(minLng), mercY(minLat), mercX(maxLng), mercY(maxLat)]);
  } catch {
    return null;
  }
}

// Appのbbox(メルカトル座標)。手動の coverageLngLats があればそれを、
// なければ関連する maps の maps_rtree を SELECT クエリして自動計算
function appBboxFromJson(dataJson: string, db: DatabaseSync): string | null {
  try {
    const doc = JSON.parse(dataJson);
    const coverage = doc?.coverageLngLats ?? doc?.coverage;
    if (Array.isArray(coverage) && coverage.length > 0) {
      const mercX = (lng: number) => lng * 20037508.34 / 180;
      const mercY = (lat: number) => Math.log(Math.tan((90 + lat) * Math.PI / 360)) * 20037508.34 / Math.PI;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      let found = false;
      for (const pt of coverage) {
        const lng = pt[0], lat = pt[1];
        if (typeof lng !== 'number' || typeof lat !== 'number') continue;
        if (!isFinite(lng) || !isFinite(lat)) continue;
        const x = mercX(lng), y = mercY(lat);
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
        found = true;
      }
      return found ? JSON.stringify([minX, minY, maxX, maxY]) : null;
    }

    // 手動指定がない場合は、アプリに設定された地図の境界から自動計算
    const rawSources = doc?.sources ?? doc?.dataSources ?? [];
    const mapUids: string[] = [];
    for (const src of rawSources) {
      if (src?.sourceType !== 'maplat') continue;
      const uid = src.mapUid || src.mapID || src.map_id;
      if (uid) mapUids.push(String(uid));
    }
    if (mapUids.length === 0) return null;

    // maps_rtree から同期的に座標を取得
    const stmt = db.prepare(`
      SELECT r.min_x, r.min_y, r.max_x, r.max_y
      FROM maps_rtree r
      JOIN maps_rtree_key k ON k.rid = r.id
      WHERE k.uid IN (${mapUids.map(() => '?').join(',')})
    `);
    const rows = stmt.all(...mapUids) as any[];
    if (rows.length === 0) return null;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const row of rows) {
      minX = Math.min(minX, Number(row.min_x));
      minY = Math.min(minY, Number(row.min_y));
      maxX = Math.max(maxX, Number(row.max_x));
      maxY = Math.max(maxY, Number(row.max_y));
    }
    if (!isFinite(minX)) return null;

    const bufX = (maxX - minX) * 0.05;
    const bufY = (maxY - minY) * 0.05;
    return JSON.stringify([minX - bufX, minY - bufY, maxX + bufX, maxY + bufY]);
  } catch {
    return null;
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

// FTS5 MATCH式: 各トークンをダブルクォートで包んだ暗黙AND
function ftsMatchExpression(term: string): string | null {
  const tokens = tokenizeForSearch(term).split(' ').filter(Boolean);
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(' ');
}

export function mapRowToDocument(row: any): any {
  // 正規化導入(多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まり)前に保存された行はプレーン文字列の言語別フィールドを
  // 含みうるため、読み出し時にもオブジェクト形へ正規化する(再マイグレーション不要。
  // 次回保存時にupsertMap経由で正規化済みの形が永続化される)
  const data = normalizeMapLangFields(JSON.parse(row.data_json));
  // _id は旧API互換(slug)。uid/slug/revision は v2 の正本メタデータ
  data._id = row.slug;
  data.uid = row.uid;
  data.slug = row.slug;
  data.revision = Number(row.revision);
  return data;
}

export function appRowToDocument(row: any): any {
  const data = JSON.parse(row.data_json);
  data._id = row.slug;
  data.appID = row.slug;
  data.uid = row.uid;
  data.slug = row.slug;
  data.revision = Number(row.revision);
  return data;
}

function poiSourceRowToRecord(row: any): PoiSourceRecord {
  return {
    uid: String(row.uid),
    slug: String(row.slug),
    title: JSON.parse(row.title_json),
    mode: row.mode as PoiSourceMode,
    url: row.url == null ? null : String(row.url),
    dataJson: String(row.data_json),
    featureCount: Number(row.feature_count),
    revision: Number(row.revision),
    updatedAt: String(row.updated_at ?? ''),
  };
}

function poiSourceRowToSummary(row: any): PoiSourceSummary {
  return {
    uid: String(row.uid),
    slug: String(row.slug),
    title: JSON.parse(row.title_json),
    mode: row.mode as PoiSourceMode,
    url: row.url == null ? null : String(row.url),
    featureCount: Number(row.feature_count),
    revision: Number(row.revision),
    updatedAt: String(row.updated_at ?? ''),
  };
}

function assetRowToRecord(row: any): AssetRecord {
  return {
    uid: String(row.uid),
    slug: String(row.slug),
    lang: String(row.lang || 'ja'),
    sourceName: row.source_name == null ? null : String(row.source_name),
    title: JSON.parse(row.title_json),
    mime: String(row.mime),
    ext: String(row.ext),
    width: row.width == null ? null : Number(row.width),
    height: row.height == null ? null : Number(row.height),
    byteSize: Number(row.byte_size),
    revision: Number(row.revision),
    updatedAt: String(row.updated_at ?? ''),
  };
}

// 地図文書の書き込み側の唯一の正規化点。**レガシー取込もここを通る**。
function normalizeMapDocument(document: any): any {
  // 言語別フィールドはDB内では常にオブジェクト形 (多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まり)。
  // nedb移行やインポート由来のプレーン文字列(=デフォルト言語の値)もここで正規化される
  const normalized = normalizeMapLangFields({ ...document });
  delete normalized._id;
  delete normalized.mapID;
  // 行レベルのメタデータは data_json に持たせない (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
  delete normalized.uid;
  delete normalized.slug;
  delete normalized.revision;
  // 0.7.0 の交換形(廃止された名称属性を持つ map.json)を 1.0.0 の語彙へ写す。
  // キー在時のみ発火し完全に冪等であるため常設経路に置いてよい。1.0.0 のエディタが
  // 書く文書にキーは存在しないので、v2 の保存経路では一切発火しない。
  //
  // 0.7.0 の neDB 取込もこの既定経路を通る。以前は取込だけがここを素通りし、
  // 同一 migrate() 実行内の後段 applyMapNameUnificationMigration が marker 保護下で
  // 写像していたが、その後段を撤去した。∴ 写像の呼び出し点は本行 1 箇所だけになり、
  // 「取込直後に中間形の行が DB に残る」窓も無くなった。
  // 廃止属性のキーを持たない文書は写像の対象外である(移すものが無いので label を
  // 補充しない)。0.7.0 の MapEdit はキーを必ず初期化するため実データでは 0 件である
  return adoptDeprecatedMapNames(normalized);
}

// 0.7.0 のユーザーベースマップ(settings/tmsList.json のエントリ)を 1.0.0 の形へ写す。
// 撤去した起動時 migration applyBaseMapLanguageMigration の写像をそのまま移設したものであり、
// **挙動は等価に保つ**(BASE_MAP_LANG_ATTRS の 5 属性へ広げない。広げると 0.7.0 に存在しない
// dataAttr 等の空オブジェクトが新たに生えて文書の形が変わる。0.7.0 の実データに当該キーは 0 件)。
//
// 呼び出し元はレガシー取込の insert / update の 2 経路だけである(正規化は書き込み側へ。
// 読み込み側 baseMapRowToDocument には分岐を一切足さない)。
//
// ビルトインは対象外: シードが書く builtin_base_maps.json は全件が lang / label / 辞書形 title を
// 既に持つ(実測 329/329)ため本関数は no-op であり、かつシードは毎起動で data_json を書き直すので
// 撤去した段の効果は元々一時的だった。前提は移行の一気通貫化の smoke が機械固定する
function normalizeLegacyBaseMapDocument(document: any, options: { scope: 'user' | 'builtin' }): any {
  const data = { ...document };
  const lang = typeof data.lang === 'string' && data.lang ? data.lang : options.scope === 'builtin' ? 'en' : 'ja';
  const title = normalizeLangResource(data.title, lang);
  const label = normalizeLangResource(data.label, lang);
  return {
    ...data,
    lang,
    title,
    label: Object.keys(label).length > 0 ? label : { ...title },
    attr: normalizeLangResource(data.attr, lang),
  };
}

function normalizeAppDocument(document: any): any {
  const normalized = normalizeRuntimeKeys(document);
  delete normalized._id;
  delete normalized.appID;
  delete normalized.uid;
  delete normalized.slug;
  delete normalized.revision;
  // アプリの MapLibre GL JS の版（文書の最上位）。保存の入口（createApp・upsertApp）で必ず値を持たせる。
  // 5・6 以外（無い・不正な値）は既定の 5。httpSettings には置かない（入れ物を作ると旧い行の読み方が変わる）
  if (normalized.maplibreMajorVersion !== 5 && normalized.maplibreMajorVersion !== 6) {
    normalized.maplibreMajorVersion = 5;
  }
  return normalized;
}

function maybeJsonArray(value: any): any[] {
  return Array.isArray(value) ? value : [];
}

function safeMapIDFromSpecificFile(fileName: string): string | null {
  const dotMatch = fileName.match(/^tmsList\.(.+)\.json$/);
  if (dotMatch) return dotMatch[1];
  const underscoreMatch = fileName.match(/^tmsList_(.+)\.json$/);
  if (underscoreMatch) return underscoreMatch[1];
  return null;
}

function sendMigrationProgress(text: string, percent: number, progress: string = ''): void {
  BrowserWindow.getAllWindows().forEach((win) => {
    win.webContents.send('app:taskProgress', { text, percent, progress });
  });
}

class SqliteDataService {
  private db: DatabaseSync | null = null;
  // slug 予約: instance_id は起動ごとに一度だけ採番。
  private readonly instanceId = globalThis.crypto.randomUUID();
  private slugReservations: SlugReservationService | null = null;
  private slugTimers: { renew?: NodeJS.Timeout; gc?: NodeJS.Timeout } = {};
  // getDb/resetは単一のgeneration境界で直列化する。同一sqliteFileはsingle-flight、
  // resetで無効化された初期化結果はpublish前にcloseされる。
  private readonly dbLifecycle = createResettableSingleFlight<string, InitializedDb>({
    initialize: (sqliteFile) => this.initializeDb(path.dirname(sqliteFile), sqliteFile),
    publish: (initialized) => {
      this.db = initialized.db;
      this.slugReservations = initialized.slugReservations;
      this.runSlugGc();
      this.slugTimers.renew = setInterval(() => this.slugReservations?.renewOwn(), 30_000).unref();
      this.slugTimers.gc = setInterval(() => this.runSlugGc(), 10 * 60_000).unref();
    },
    dispose: (initialized, published) => {
      if (published) {
        if (this.slugTimers.renew) clearInterval(this.slugTimers.renew);
        if (this.slugTimers.gc) clearInterval(this.slugTimers.gc);
        this.slugTimers = {};
        if (this.slugReservations === initialized.slugReservations) this.slugReservations = null;
        if (this.db === initialized.db) {
          this.db = null;
        }
      }
      try {
        initialized.db.close();
      } catch {
        // 既にclose済みの場合はnoop。
      }
    },
  });

  private get folders(): Folders {
    const saveFolder = SettingsService.get('saveFolder') as string;
    return {
      saveFolder,
      settingsDir: path.join(saveFolder, 'settings'),
      retiredSettingsDir: path.join(saveFolder, '_settings'),
      sqliteFile: path.join(saveFolder, 'maplat.sqlite'),
      nedbFile: path.join(saveFolder, 'nedb.db'),
      retiredNedbFile: path.join(saveFolder, '_nedb.db'),
    };
  }

  get databaseFile(): string {
    return this.folders.sqliteFile;
  }

  async reset(): Promise<void> {
    await this.dbLifecycle.reset();
  }

  // slug 予約 GC: lease 失効かつ draft 保護なし・24h 経過の予約を掃除する。
  // draft 存在判定は asset_kind→draft kind 写像で AssetDraftService を照会する。
  private slugReservationDraftExists(kind: string, draftUid: string | null): boolean {
    if (draftUid == null) return false;
    return AssetDraftService.get(toDraftKind(kind as AssetKind), draftUid) != null;
  }

  private runSlugGc(): void {
    this.slugReservations?.gc({
      draftExists: (kind, draftUid) => this.slugReservationDraftExists(kind, draftUid),
    });
  }

  async getDb(): Promise<DatabaseSync> {
    const { sqliteFile } = this.folders;
    const initialized = await this.dbLifecycle.get(sqliteFile);
    return initialized.db;
  }

  /**
   * DB に書けることを、何も残さずに確かめる。user_version を同じ値で書き、取り消す。
   * 書けなければ SQLite が errcode 8（SQLITE_READONLY）を投げる。
   * 取り消すので WAL へのフレームも本体の更新時刻も残らない（同じ値を確定させる方法は
   * 毎回 WAL を 1 頁伸ばし、閉じたときの checkpoint で本体の更新時刻を変える）。
   * journal_mode の戻り値は見ない: WAL を使えないが書ける場所（delete のまま）を
   * 失敗にしてしまい、また 444 のファイルは wal を返すので見分けられないため。
   */
  private probeWritable(db: DatabaseSync): void {
    const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
    const version = Number(row?.user_version ?? 0);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`PRAGMA user_version=${Number.isSafeInteger(version) ? version : 0}`);
    } finally {
      // 書き込みの失敗で SQLite が取引を閉じていることがある。開いているときだけ取り消す
      // 取り消しの失敗で元の書き込みの失敗を上書きしない（閉じるときに取り消される）
      if (db.isTransaction) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* 元の失敗を残す */
        }
      }
    }
  }

  private async initializeDb(saveFolder: string, sqliteFile: string): Promise<InitializedDb> {
    let db: DatabaseSync | null = null;
    try {
      try {
        await fs.ensureDir(saveFolder);
        db = new DatabaseSync(sqliteFile);
        // 旧schema(v1: maps.uid 列なし)のDBは書き換えずに退避し、新規v2 DBを作って
        // レガシー入力から再取込する(DBは未公開のため in-place migration は行わない)
        if (this.hasV1Schema(db)) {
          db.close();
          await this.retireV1Database(sqliteFile);
          db = new DatabaseSync(sqliteFile);
        }
        // 読み取り専用のフォルダ（chmod 555 等）や読み取り専用の DB ファイル（chmod 444）では
        // 開封は成功し、WAL 化で初めて失敗する（errcode 1544 = SQLITE_READONLY_DIRECTORY 等）。
        // 「開けない」失敗として包む範囲に入れる
        // 書けることの確かめ（BEGIN IMMEDIATE）が他の接続の書き込み中に即 BUSY で落ちないよう、
        // 待ち時間は WAL 化より前に入れる（書き込みではないので開封の失敗の分類に影響しない）
        db.exec('PRAGMA busy_timeout=5000');
        db.exec('PRAGMA journal_mode=WAL');
        // WAL 化が失敗せずに通っても書けないことがある: WAL 化済みの DB ファイルだけが
        // 読み取り専用（chmod 444。journal_mode は wal を返す）、読み取り専用のディスク
        // イメージ上の未 WAL の DB（journal_mode は delete を返し例外を出さない）。
        // どちらも最初の書き込み（migrate）で初めて失敗するため、ここで書けることを確かめる
        this.probeWritable(db);
      } catch (e) {
        // 保存先フォルダの DB を開けない失敗は、理由（権限が無い／場所が無い／その他）と code
        // だけを renderer へ渡せる形へ写像する。原文（パス入り）は main のログにだけ残す
        console.error('[SqliteDataService] failed to open the write store:', e);
        throw await toDbOpenError(e, saveFolder);
      }
      // WAL時の標準設定: コミット毎のfsyncを削減(電源断で直近コミットが巻き戻る可能性はあるがDB破損はしない)
      db.exec('PRAGMA synchronous=NORMAL');
      // INSERT OR REPLACE時の内部DELETEでもトリガを発火させる(検索索引の同期漏れ防止)
      db.exec('PRAGMA recursive_triggers=ON');
      this.registerSearchFunctions(db);
      await this.migrate(db);
      // slug 予約 service を同一 DatabaseSync 接続注入で生成し、起動時 GC +
      // 30 秒 lease renew + 10 分 GC timer を開始する。
      // NOTE: const activeDb を closure 用に確保する(db は let なので finally の null 代入が
      //       後で registryOwner closure 内で null 参照を引き起こすため)
      const activeDb = db;
      const slugReservations = createSlugReservationService({
        db: activeDb,
        instanceId: this.instanceId,
        now: () => new Date().toISOString(),
        draftExists: (kind, draftUid) => this.slugReservationDraftExists(kind, draftUid),
        registryOwner: (slug) => {
          const row = activeDb.prepare('SELECT uid, kind FROM asset_registry WHERE slug = ?').get(slug) as any;
          return row == null ? null : { uid: String(row.uid), kind: String(row.kind) };
        },
      });
      db = null; // 成功: finally での close を抑制
      return { db: activeDb, slugReservations };
    } finally {
      if (db) {
        try { db.close(); } catch { /* 初期化失敗: 生成した connection を閉じる */ }
      }
    }
  }

  private hasV1Schema(db: DatabaseSync): boolean {
    const mapsTable = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'maps'")
      .get();
    if (!mapsTable) return false;
    const uidColumn = db
      .prepare("SELECT 1 FROM pragma_table_info('maps') WHERE name = 'uid'")
      .get();
    return uidColumn == null;
  }

  private async retireV1Database(sqliteFile: string): Promise<void> {
    const dir = path.dirname(sqliteFile);
    let to = path.join(dir, '_maplat-v1.sqlite');
    let suffix = 2;
    while (await fs.pathExists(to)) {
      to = path.join(dir, `_maplat-v1.${suffix}.sqlite`);
      suffix++;
    }
    await fs.move(sqliteFile, to, { overwrite: false });
    // WAL/SHM は退避先のDBとは無関係になるため削除する(retire後に本体だけ読む分には不要)
    await fs.remove(`${sqliteFile}-wal`);
    await fs.remove(`${sqliteFile}-shm`);
    console.log(`[SqliteDataService] Retired v1-schema database to ${to}`);
  }

  // 複数書き込みを1コミットに束ねる。node:sqliteは同期実行のため、コミット(fsync)を
  // 行数分繰り返すとメインプロセスのイベントループ(=プレビューHTTPサーバ等)が長時間停止する。
  // BEGIN IMMEDIATE で書き込みロックを先頭で取得する: 遅延BEGINだと read→write 昇格
  // (registerAssetの事前SELECT→INSERT等)が複数インスタンス並走時にリトライ不能な
  // SQLITE_BUSY_SNAPSHOT になりうるが、先頭取得なら busy_timeout=5000 で直列化できる
  private withTransaction<T>(db: DatabaseSync, fn: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // noop
      }
      throw e;
    }
  }

  // 検索索引トリガから呼ぶSQL関数(JS実装)を登録する。
  // 注意: SQL関数は接続ごとの登録のため、この関数を登録しない外部ツールで
  // maps/appsに書き込むとトリガが失敗する(=索引が黙って古くなることはない)。
  private registerSearchFunctions(db: DatabaseSync): void {
    db.function('maplat_tokenize', { deterministic: true }, (text: unknown) =>
      tokenizeForSearch(String(text ?? ''))
    );
    db.function('maplat_map_fts_raw', { deterministic: true }, (dataJson: unknown) =>
      // 名称語彙の統一にあわせ、ベースマップ側(下記 maplat_base_map_fts_raw)と
      // 同型の列構成へ。検索語の集合は保存される(同じ文字列が別の列から入るだけ)
      ftsRawFromJson(String(dataJson ?? ''), ['title', 'label', 'description'])
    );
    db.function('maplat_app_fts_raw', { deterministic: true }, (dataJson: unknown) =>
      ftsRawFromJson(String(dataJson ?? ''), [
        'title',
        'appName',
        'description',
        'keywords',
        'manifestSettings.name',
        'manifestSettings.shortName',
      ])
    );
    db.function('maplat_poi_fts_raw', { deterministic: true }, (dataJson: unknown, titleJson: unknown, slug: unknown) =>
      poiFtsRawFromJson(String(dataJson ?? ''), String(titleJson ?? ''), String(slug ?? ''))
    );
    db.function('maplat_base_map_fts_raw', { deterministic: true }, (dataJson: unknown) =>
      ftsRawFromJson(String(dataJson ?? ''), ['title', 'label', 'attribution'])
    );
    db.function('maplat_asset_fts_raw', { deterministic: true }, (slug: unknown, titleJson: unknown, sourceName: unknown) =>
      [slug, titleJson, sourceName].map(v => String(v ?? '')).filter(Boolean).join('\n')
    );
    db.function('maplat_map_bbox', { deterministic: true }, (dataJson: unknown) =>
      mapBboxFromJson(String(dataJson ?? ''))
    );
    db.function('maplat_poi_bbox', { deterministic: true }, (dataJson: unknown) =>
      poiBboxFromJson(String(dataJson ?? ''))
    );
    db.function('maplat_app_bbox', (dataJson: unknown) =>
      appBboxFromJson(String(dataJson ?? ''), db)
    );
  }

  private async migrate(db: DatabaseSync): Promise<void> {

    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS asset_registry (
        uid  TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS maps (
        uid TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        data_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS apps (
        uid TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        data_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS base_maps (
        uid TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        scope TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        data_json TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS map_base_map_visibility (
        map_uid TEXT NOT NULL,
        base_map_uid TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        updated_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (map_uid, base_map_uid)
      );
      CREATE TABLE IF NOT EXISTS map_base_map_shift (
        map_uid TEXT NOT NULL,
        base_map_uid TEXT NOT NULL,
        shift_x REAL NOT NULL,
        shift_y REAL NOT NULL,
        updated_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (map_uid, base_map_uid)
      );
      CREATE TABLE IF NOT EXISTS map_reference_data (
        map_uid TEXT NOT NULL,
        ref_id TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        spec_json TEXT NOT NULL,
        PRIMARY KEY (map_uid, ref_id)
      );
      CREATE TABLE IF NOT EXISTS map_reference_snapshots (
        map_uid TEXT NOT NULL,
        ref_id TEXT NOT NULL,
        data_json TEXT NOT NULL,
        PRIMARY KEY (map_uid, ref_id)
      );
      CREATE TABLE IF NOT EXISTS base_map_always (
        base_map_uid TEXT PRIMARY KEY,
        always_visible INTEGER NOT NULL,
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS poi_sources (
        uid TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        title_json TEXT NOT NULL,
        mode TEXT NOT NULL,
        url TEXT,
        data_json TEXT NOT NULL,
        feature_count INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS assets (
        uid TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        lang TEXT NOT NULL DEFAULT 'ja',
        source_name TEXT,
        title_json TEXT NOT NULL,
        mime TEXT NOT NULL,
        ext TEXT NOT NULL,
        width INTEGER,
        height INTEGER,
        byte_size INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS slug_reservations (
        slug TEXT PRIMARY KEY,
        asset_uid TEXT NOT NULL,
        asset_kind TEXT NOT NULL,
        instance_id TEXT NOT NULL,
        draft_uid TEXT,
        lease_expires_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const assetColumns = new Set(
      (db.prepare('PRAGMA table_info(assets)').all() as any[]).map((column) => String(column.name)),
    );
    if (!assetColumns.has('lang')) db.exec("ALTER TABLE assets ADD COLUMN lang TEXT");
    if (!assetColumns.has('source_name')) db.exec('ALTER TABLE assets ADD COLUMN source_name TEXT');
    db.exec("UPDATE assets SET lang = 'ja' WHERE lang IS NULL OR trim(lang) = ''");
    this.applySearchIndexSchema(db);
    // builtin base maps を最初に登録し、レガシー取込より先に clean slug を確保する (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
    this.applyBuiltinBaseMapSeed(db);

    // 起動時 migration パイプライン3段階の依存関係・失敗ポリシー
    // (旧段階3 trash reconcile は独自 trash の廃止 = OS ゴミ箱委譲に
    // 伴い撤去した — 新しい削除順序 (DB delete 先行) では reconcile が対象とした
    // 「退避済みだが DB 未削除」状態が構造的に発生しない。4段階 → 3段階):
    //   段階1 legacy migration (runLegacyMigrationIfNeeded, 下記)
    //     foundational・fail-closed: 呼び出し元(ここ)に try/catch なし。地図の DB 行そのものを
    //     作る段階であり、失敗を隠して起動を続けるより早期に失敗を可視化する方が安全という
    //     意図的な設計選択。migrate() を抜けて getDb() の Promise を reject する
    //   段階2 thumbnail-512 mining (runThumbnail512MiningIfNeeded, 下記)
    //     best-effort enhancement: 個別地図の失敗は内部の per-map try/catch で吸収し
    //     warnings として記録・継続する。ただし呼び出し元(ここ)にも try/catch がないため、
    //     段階レベルの予期しない例外は理論上 migrate()/getDb() を失敗させ得る
    //     (既知の限界。対応案(a)=保証水準の明記を採用し、
    //     (b)=外側 try/catch 追加は不採用と決定済み。本タスクでは変更しない)。
    //     段階1完了後に実行する(maps テーブルへの行投入が段階1完了を前提とするため)
    //   段階3 originals UUID migration (runColdBoot, 下記)
    //     best-effort enhancement: 呼び出し元(ここ)で try/catch 済み(二重防御)。
    //     migrate() はいかなる場合も本段階の失敗によって失敗してはならない契約
    // 0.7.0 の取込は **1 回で凍結形へ到達する**。取込行を後から書き直す段は
    // すべて撤去した(スキーマの写像は取込側 = 書き込み側の 1 点に集約した)。
    // ∴ ここから下に「取込済みの行を 1.0.0 の形へ直す」段は存在しない。増やさないこと。
    await this.runLegacyMigrationIfNeeded(db);
    // 放棄された暫定表示設定の掃除。marker を持たない**毎起動の掃除**であって migration ではない
    this.sweepStaleProvisionalVisibility(db);
    // 512px サムネイル起動時マイニング。レガシー移行完了後に1回だけ実行。
    // スキーマ移行ではなくタイルからの導出であり、出力は最初から正規形（THUMB_512_EXT）
    await this.runThumbnail512MiningIfNeeded(db);

    // 既存: originals UUID migration
    // slug originals -> UUID originals の one-shot migration/report。
    // runColdBoot(db) 呼び出し全体を try/catch で防御する。
    // OriginalsMigrationService.runInternal() は per-map I/O 失敗を 'copy_failed' entry として
    // 記録し継続する設計だが、それでも予期しない例外(db.prepare() 自体の失敗等、DB破損に
    // 近い異常系)が漏れ出す可能性をゼロにはできないため、ここでも二重に防御する。
    // migrate() はいかなる場合も originals migration の失敗によって失敗してはならない
    // (= getDb() のアプリ起動をブロックしてはならない)契約とする。
    try {
      await runColdBoot(db); // OriginalsMigrationService からimport。db を直接渡す(getDb()再入は禁止)
    } catch (e) {
      console.error('[SqliteDataService] originals UUID migration failed unexpectedly; continuing DB initialization without it', e);
    }

    // 画像の内部名を UUID（ベースマップは uid）へ複製で移す一回限りの移行。
    // 本段は 0.7.0 の取込行を 1.0.0 の形へ直す段ではない（取込の中間段ではない）。
    // 原本の移行と同じく、失敗しても migrate() を失敗させない（印が付かず次の起動でやり直す）。
    try {
      await runAssetUuidNamesColdBoot(db, this.folders.saveFolder, ASSET_UUID_NAMES_V1_ID);
    } catch (e) {
      console.error('[SqliteDataService] asset UUID names migration failed unexpectedly; continuing DB initialization without it', e);
    }

    // アプリの MapLibre GL JS の版を、値の無い既存のアプリに 5（既定）で書き込む一回限りの移行。
    // 失敗しても migrate() を失敗させない（印が付かず次の起動でやり直す。書き出しは値が無ければ 5 で読む）
    try {
      await runMaplibreVersionColdBoot(db, MAPLIBRE_VERSION_V1_ID);
    } catch (e) {
      console.error('[SqliteDataService] MapLibre version migration failed unexpectedly; continuing DB initialization without it', e);
    }
  }

  private async runLegacyMigrationIfNeeded(db: DatabaseSync): Promise<void> {
    // レガシー移行は初回のみ。退避アーカイブ(_nedb.db/_settings)は残り続けるため、
    // 「入力ファイルの有無」ではなく schema_migrations の marker で移行済みを判定する
    const alreadyMigrated = db
      .prepare('SELECT 1 FROM schema_migrations WHERE id = ?')
      .get(LEGACY_MIGRATION_ID);
    if (alreadyMigrated) return;

    // レガシー入力(nedb.db/_nedb.db・settings/_settings)が存在しない
    // 新規データフォルダでは取り込みを実行しない(資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり: レガシー移行の入力は nedb.db / settings/)。
    // marker は記録する: 従来どおり「このフォルダではレガシー移行済み」として扱い、
    // 起動ごとの再スキャンを防ぐ(挙動は従来と同一)。
    const hasInputs = await this.hasLegacyMigrationInputs();
    if (!hasInputs) {
      this.withTransaction(db, () => {
        db.prepare('INSERT OR REPLACE INTO schema_migrations (id) VALUES (?)').run(LEGACY_MIGRATION_ID);
      });
      return;
    }

    // --- 以下、レガシー入力が実在する場合のみ到達(従来どおり)---
    // 従来 notifyProgress は常に true となるため、恒真分岐は除去して常時通知に簡素化した。
    const report: MigrationReport = { renamedSlugs: [], renamedFiles: [], warnings: [] };
    try {
      sendMigrationProgress('database.migrating', 0);
      sendMigrationProgress('database.migrating_legacy_maps', 25, '(1/3)');
      const nedbDocs = await this.loadLegacyMapDocs();
      sendMigrationProgress('database.migrating_legacy_basemaps', 50, '(2/3)');
      const baseMapInputs = await this.loadLegacyBaseMapInputs();
      // DB書き込みは marker まで含めて1トランザクション(途中失敗時の部分取込を防ぐ)
      const mapIdToUid = this.withTransaction(db, () => {
        const imported = this.importLegacyMaps(db, nedbDocs, report);
        this.importLegacyBaseMaps(db, baseMapInputs, imported, report);
        db.prepare('INSERT OR REPLACE INTO schema_migrations (id) VALUES (?)').run(LEGACY_MIGRATION_ID);
        return imported;
      });
      // 以降のファイル操作はDBコミット後のベストエフォート: marker はコミット済みのため、
      // ここで throw すると一時的な失敗(OneDriveのファイルロック等)により退避もreportも
      // 以後の起動で永久にスキップされてしまう。失敗は warning として report に残す
      await this.renameLegacyMapFiles(mapIdToUid, report);
      sendMigrationProgress('database.archiving_legacy_files', 75, '(3/3)');
      try {
        await this.retireLegacyDataFiles();
      } catch (e: any) {
        const warning = `legacy input retirement failed: ${e?.message ?? e}`;
        report.warnings.push(warning);
        console.warn(`[SqliteDataService] ${warning}`);
      }
      // report は移行を実際に実行した時のみ書く(退避アーカイブだけが残る2回目以降の起動では書かない)。
      // report 自体の書き込み失敗も migrate() を失敗させない(移行本体はコミット済みのため)
      // atomic write(temp+fsync+rename)primitive へ差し替え。既存の
      // fs.writeJson() 直接呼び出しを廃止(公開契約・失敗時に migrate() を失敗させない
      // 方針は無変更。非対称ポリシーに従い、既存 report が壊れていても上書き回復する)
      await writeLegacyMigrationReport(this.folders.saveFolder, report);
      // 移行を実際に実行した起動でのみレンダラへ通知する(App.vue の一覧モーダル)。
      // ウィンドウ未生成なら送られないが、report ファイルが正本として残る
      BrowserWindow.getAllWindows().forEach((win) => {
        win.webContents.send('app:migrationReport', report);
      });
      sendMigrationProgress('database.migrated', 100, '(3/3)');
    } catch (e) {
      sendMigrationProgress('database.migration_failed', 100);
      throw e;
    }
  }

  // 放棄された暫定表示設定の掃除(毎起動)。未保存の地図が保存されないまま放棄されると
  // 暫定行(slug:キー)が残留し、slug は再利用可能なため同名の将来の地図に設定が
  // 継承されてしまう。編集セッションを跨ぐには十分な猶予として7日より古い行を削除する
  private sweepStaleProvisionalVisibility(db: DatabaseSync): void {
    db.prepare(
      `DELETE FROM map_base_map_visibility
       WHERE map_uid LIKE '${PROVISIONAL_MAP_KEY_PREFIX}%'
         AND updated_at < datetime('now', '-7 days')`
    ).run();
    // シフト値の編集環境ストア map_base_map_shift も同じライフサイクルで掃除する
    // （挙動を似せた並行関数は作らず、同一関数の中に両テーブルの処理を並べる = 恒久指示）
    db.prepare(
      `DELETE FROM map_base_map_shift
       WHERE map_uid LIKE '${PROVISIONAL_MAP_KEY_PREFIX}%'
         AND updated_at < datetime('now', '-7 days')`
    ).run();
  }

  // 512px サムネイル起動時マイニング（migrate() から見て 1 段）。
  // v2: ズーム2タイルを持つ地図（壊れた 512px の作り直しも含む）。v3: 512px が無い地図すべて。
  // 印は別々で、それぞれ 1 回だけ走る。v2 の印は既に出荷した版で付いているため、v2 の条件を
  // 後から広げても既存の利用者のフォルダでは走らない。v3 はその取りこぼしをまとめて拾う。
  private async runThumbnail512MiningIfNeeded(db: DatabaseSync): Promise<void> {
    await this.mineThumbnail512FromZoom2(db);
    await this.mineThumbnail512ForSmallMaps(db);
  }

  // v2: 「ズーム2タイルは存在するが 512px サムネイルがない地図」を対象に、
  // ズーム2 stitch で 512px サムネイルを生成する。schema_migrations で1回限り実行を保証。
  // 個別地図の失敗は warnings へ記録し、バッチ全体は止めない（個別失敗時継続）。
  private async mineThumbnail512FromZoom2(db: DatabaseSync): Promise<void> {
    const alreadyMined = db
      .prepare('SELECT 1 FROM schema_migrations WHERE id = ?')
      .get(THUMBNAIL_512_MINING_V2_ID);
    if (alreadyMined) return;

    const saveFolder = SettingsService.get('saveFolder') as string;
    const tileFolder = path.join(saveFolder, 'tiles');

    // 全地図の uid を取得（により data_json の width/height は使わないため uid のみでよい）
    const maps = db.prepare('SELECT uid FROM maps').all() as any[];
    if (maps.length === 0) {
      db.prepare('INSERT OR REPLACE INTO schema_migrations (id) VALUES (?)').run(THUMBNAIL_512_MINING_V2_ID);
      return;
    }

    // マイニング対象を抽出。
    //   (a) 512px サムネイルが存在しない地図（新規）
    //   (b) 壊れた 512px（crop 未実行で全グリッドキャンバスを縮小したもの）を持つ地図（自己修復）
    // ユーザーが置換した 512px は破損シグネチャと寸法が異なるため巻き込まない。
    const targets: string[] = [];
    const skipped: string[] = [];
    for (const map of maps) {
      const uid = String(map.uid);
      const thumb512Path = path.join(saveFolder, thumb512PathFor(thumb52PathFor(uid, 'jpg'))!);
      const zoom2Dir = path.join(tileFolder, uid, '2');
      if (!await fs.pathExists(zoom2Dir)) {
        // §ズーム2タイルが存在しない（小地図等）はスキップ
        skipped.push(uid);
        continue;
      }
      // zoom2/0/0.* ファイルの存在チェック。拡張子は取り込んだ画像の形式に従うので限らない
      // （タイルのファイルかどうかは縫い合わせと同じ isTileFile で見る）
      try {
        const files = await fs.readdir(path.join(zoom2Dir, '0'));
        if (!files.some((f) => isTileFile(f) && parseInt(f, 10) === 0)) {
          skipped.push(uid);
          continue;
        }
      } catch {
        skipped.push(uid);
        continue;
      }
      if (await fs.pathExists(thumb512Path)) {
        // 既存 512px が破損シグネチャ（全グリッドキャンバスを縮小した寸法）なら再生成対象
        const broken = await this.isBrokenThumbnail512(thumb512Path, zoom2Dir);
        if (broken) {
          targets.push(uid);
        }
        // 破損でなければ（正規生成・ユーザー置換）はスキップ
        continue;
      }
      targets.push(uid);
    }

    await this.generateThumbnail512Batch(db, THUMBNAIL_512_MINING_V2_ID, targets.map((uid) => ({ uid, level: 2 })), skipped.length);
  }

  // v3: 512px が無い地図すべてに 512px を作る。v2 の印が付いたフォルダで残っていた次の地図を拾う。
  //   - 小さい地図（長辺 512px 以下）: ズーム2タイルを持たないため v2 が飛ばしていた
  //   - jpg・png 以外（tif など）のタイルの地図: v2 がタイルとみなさず飛ばしていた
  // 512px を持つ地図（利用者が置き換えたものも含む）には触れない。段は取り込みと同じ
  // selectThumbnail512Level で選ぶ（タイルのファイルが 1 枚以上ある段のうち 2 以下で最大のもの）。
  // 最大の段が空でも下の段を使う。タイルの無い地図は飛ばす。
  private async mineThumbnail512ForSmallMaps(db: DatabaseSync): Promise<void> {
    const alreadyMined = db
      .prepare('SELECT 1 FROM schema_migrations WHERE id = ?')
      .get(THUMBNAIL_512_MINING_V3_ID);
    if (alreadyMined) return;

    const saveFolder = SettingsService.get('saveFolder') as string;
    const tileFolder = path.join(saveFolder, 'tiles');
    const maps = db.prepare('SELECT uid FROM maps').all() as any[];
    const targets: Array<{ uid: string; level: number }> = [];
    let skippedCount = 0;
    for (const map of maps) {
      const uid = String(map.uid);
      const thumb512Path = path.join(saveFolder, thumb512PathFor(thumb52PathFor(uid, 'jpg'))!);
      if (await fs.pathExists(thumb512Path)) {
        skippedCount++;
        continue;
      }
      // タイルの無い地図（画像未登録など）は null
      const level = await selectThumbnail512Level(path.join(tileFolder, uid));
      if (level === null) {
        skippedCount++;
        continue;
      }
      targets.push({ uid, level });
    }
    await this.generateThumbnail512Batch(db, THUMBNAIL_512_MINING_V3_ID, targets, skippedCount);
  }

  // v2 / v3 の共通の後段: 各地図の 512px を生成し、進捗を知らせ、失敗は warnings へ残し、印を書く。
  private async generateThumbnail512Batch(
    db: DatabaseSync,
    markerId: string,
    targets: Array<{ uid: string; level: number }>,
    skippedCount: number,
  ): Promise<void> {
    const saveFolder = SettingsService.get('saveFolder') as string;
    const tileFolder = path.join(saveFolder, 'tiles');

    if (targets.length === 0) {
      db.prepare('INSERT OR REPLACE INTO schema_migrations (id) VALUES (?)').run(markerId);
      console.log(`[Thumbnail512Mining] ${markerId}: no targets, skipped:`, skippedCount);
      return;
    }

    // 進捗通知（sendMigrationProgress と同一パターン）
    sendMigrationProgress('database.migrating_thumbnails_512', 0, '(512px)');

    const warnings: string[] = [];
    let success = 0;
    let failed = 0;

    for (let i = 0; i < targets.length; i++) {
      const { uid, level } = targets[i];
      try {
        // その段のタイルを縫い合わせて 512px を作る（取り込みと同じ関数。大きさはタイルの実寸から出す）
        await stitchThumbnail512(
          path.join(tileFolder, uid, `${level}`),
          path.join(saveFolder, thumb512PathFor(thumb52PathFor(uid, 'jpg'))!),
        );
        success++;
      } catch (e: any) {
        const msg = `512px mining failed for ${uid}: ${e?.message ?? e}`;
        warnings.push(msg);
        console.warn(`[Thumbnail512Mining] ${msg}`);
        failed++;
      }
      const percent = Math.round(((i + 1) / targets.length) * 100);
      sendMigrationProgress('database.migrating_thumbnails_512', percent, '(512px)');
    }

    // マーカーを記録（失敗があっても記録して再実行を防止。warnings に残る）
    db.prepare('INSERT OR REPLACE INTO schema_migrations (id) VALUES (?)').run(markerId);

    // migration-report-v2.json へ warnings を追記（既存レポートがあれば読み込んで追記）。
    // atomic write（temp+fsync+rename）primitive へ差し替え。既存の
    // readJson+writeJson 直接呼び出しを廃止（marker 記録・warnings.length>0 の判定条件・
    // 個別失敗の継続方針は無変更。壊れた report を直さない方針に従い、既存 report が壊れて
    // いれば追記自体を諦める）
    if (warnings.length > 0) {
      await appendMigrationWarnings(saveFolder, warnings);
    }

    console.log(`[Thumbnail512Mining] ${markerId}: ${success} success, ${skippedCount} skipped, ${failed} failed`);
    sendMigrationProgress('database.migrating_thumbnails_512_done', 100, '(512px)');
  }

  // 既存の 512px サムネイルが破損シグネチャ（crop 未実行で全グリッドキャンバスを長辺512に縮小した寸法）かを判定する。
  // 512px の復号は readImageMeta を通す。Jimp は webp を decode できないため、
  // ここを Jimp.read のままにすると必ず catch へ落ちて常に false を返し、自己修復が黙って死ぬ。
  // （zoom2 タイルは縫い合わせと同じく Jimp.read で読む。拡張子は isTileFile で限らない。
  //   Jimp が読めない形式のタイルなら catch へ落ちて false＝作り直さない）
  // グリッド寸法（(maxX+1)*256 x (maxY+1)*256）とタイル実寸（コンテンツ境界）を比較し、
  // 端タイルがある（コンテンツ < グリッド）のに、実ファイルがグリッド全体を縮小した寸法と一致する場合に破損とみなす。
  // 正規生成（コンテンツ境界で crop 済み）やユーザー置換（寸法が破損シグネチャと異なる）は false を返す。
  private async isBrokenThumbnail512(thumbPath: string, zoom2Dir: string): Promise<boolean> {
    try {
      // @ts-ignore - Jimp は ESM 動的 import
      const { Jimp } = await import('jimp');
      const maxX = Math.max(...await readNumericDirs(zoom2Dir));
      let maxY = 0;
      let contentW = 0;
      let contentH = 0;
      for (let tx = 0; tx <= maxX; tx++) {
        const txDir = path.join(zoom2Dir, `${tx}`);
        if (!await fs.pathExists(txDir)) continue;
        const yFiles = (await fs.readdir(txDir)).filter(isTileFile);
        for (const f of yFiles) {
          const ty = parseInt(f, 10);
          maxY = Math.max(maxY, ty);
          const img = await Jimp.read(path.join(txDir, f));
          contentW = Math.max(contentW, tx * 256 + img.width);
          contentH = Math.max(contentH, ty * 256 + img.height);
        }
      }
      const gridW = (maxX + 1) * 256;
      const gridH = (maxY + 1) * 256;
      // 端タイルがない（コンテンツ = グリッド）なら破損シグネチャと正規生成の区別がつかないため false
      if (contentW >= gridW && contentH >= gridH) return false;
      // 破損シグネチャ: グリッド全体を長辺512に縮小した寸法
      const gridLong = Math.max(gridW, gridH);
      const brokenW = Math.round((gridW * 512) / gridLong);
      const brokenH = Math.round((gridH * 512) / gridLong);
      const meta = await readImageMeta(thumbPath);
      if (!meta) return false;
      return Math.abs(meta.width - brokenW) <= 1 && Math.abs(meta.height - brokenH) <= 1;
    } catch {
      return false;
    }
  }

  // maps/appsへの書き込み(経路を問わず)でトリガが発火し、JSトークナイザで
  // 分かち書きした全文索引とbbox索引が同一トランザクション内で更新される。
  // raw には slug も含める(slug rename は行UPDATEなのでトリガで索引が追随する)。
  private applySearchIndexSchema(db: DatabaseSync): void {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS maps_fts USING fts5(uid UNINDEXED, raw UNINDEXED, words);
      CREATE VIRTUAL TABLE IF NOT EXISTS apps_fts USING fts5(uid UNINDEXED, raw UNINDEXED, words);
      CREATE VIRTUAL TABLE IF NOT EXISTS poi_sources_fts USING fts5(uid UNINDEXED, raw UNINDEXED, words);
      CREATE VIRTUAL TABLE IF NOT EXISTS base_maps_fts USING fts5(uid UNINDEXED, raw UNINDEXED, words);
      CREATE VIRTUAL TABLE IF NOT EXISTS assets_fts USING fts5(uid UNINDEXED, raw UNINDEXED, words);
      CREATE VIRTUAL TABLE IF NOT EXISTS maps_rtree USING rtree(id, min_x, max_x, min_y, max_y);
      CREATE TABLE IF NOT EXISTS maps_rtree_key (
        uid TEXT PRIMARY KEY,
        rid INTEGER NOT NULL UNIQUE
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS apps_rtree USING rtree(id, min_x, max_x, min_y, max_y);
      CREATE TABLE IF NOT EXISTS apps_rtree_key (
        uid TEXT PRIMARY KEY,
        rid INTEGER NOT NULL UNIQUE
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS poi_sources_rtree USING rtree(id, min_x, max_x, min_y, max_y);
      CREATE TABLE IF NOT EXISTS poi_sources_rtree_key (
        uid TEXT PRIMARY KEY,
        rid INTEGER NOT NULL UNIQUE
      );
    `);
    // トリガ本体は将来変更しうるため、毎回DROP&CREATEで最新定義に揃える
    db.exec(`
      DROP TRIGGER IF EXISTS maps_search_ai;
      DROP TRIGGER IF EXISTS maps_search_au;
      DROP TRIGGER IF EXISTS maps_search_ad;
      DROP TRIGGER IF EXISTS apps_rtree_ai;
      DROP TRIGGER IF EXISTS apps_rtree_au;
      DROP TRIGGER IF EXISTS apps_rtree_ad;
      DROP TRIGGER IF EXISTS poi_sources_rtree_ai;
      DROP TRIGGER IF EXISTS poi_sources_rtree_au;
      DROP TRIGGER IF EXISTS poi_sources_rtree_ad;
      DROP TRIGGER IF EXISTS apps_search_ai;
      DROP TRIGGER IF EXISTS apps_search_au;
      DROP TRIGGER IF EXISTS apps_search_ad;
      DROP TRIGGER IF EXISTS poi_sources_search_ai;
      DROP TRIGGER IF EXISTS poi_sources_search_au;
      DROP TRIGGER IF EXISTS poi_sources_search_ad;
      DROP TRIGGER IF EXISTS base_maps_search_ai;
      DROP TRIGGER IF EXISTS base_maps_search_au;
      DROP TRIGGER IF EXISTS base_maps_search_ad;
      DROP TRIGGER IF EXISTS assets_search_ai;
      DROP TRIGGER IF EXISTS assets_search_au;
      DROP TRIGGER IF EXISTS assets_search_ad;

      CREATE TRIGGER maps_search_ai AFTER INSERT ON maps BEGIN
        DELETE FROM maps_fts WHERE uid = new.uid;
        INSERT INTO maps_fts(uid, raw, words)
          VALUES (new.uid,
                  new.slug || char(10) || maplat_map_fts_raw(new.data_json),
                  maplat_tokenize(new.slug || ' ' || maplat_map_fts_raw(new.data_json)));
        DELETE FROM maps_rtree WHERE id IN (SELECT rid FROM maps_rtree_key WHERE uid = new.uid);
        DELETE FROM maps_rtree_key WHERE uid = new.uid;
        INSERT INTO maps_rtree_key(uid, rid)
          SELECT new.uid, new.rowid WHERE maplat_map_bbox(new.data_json) IS NOT NULL;
        INSERT INTO maps_rtree(id, min_x, max_x, min_y, max_y)
          SELECT new.rowid,
                 json_extract(maplat_map_bbox(new.data_json), '$[0]'),
                 json_extract(maplat_map_bbox(new.data_json), '$[2]'),
                 json_extract(maplat_map_bbox(new.data_json), '$[1]'),
                 json_extract(maplat_map_bbox(new.data_json), '$[3]')
          WHERE maplat_map_bbox(new.data_json) IS NOT NULL;
      END;

      CREATE TRIGGER maps_search_au AFTER UPDATE ON maps BEGIN
        DELETE FROM maps_fts WHERE uid IN (old.uid, new.uid);
        INSERT INTO maps_fts(uid, raw, words)
          VALUES (new.uid,
                  new.slug || char(10) || maplat_map_fts_raw(new.data_json),
                  maplat_tokenize(new.slug || ' ' || maplat_map_fts_raw(new.data_json)));
        DELETE FROM maps_rtree WHERE id IN (SELECT rid FROM maps_rtree_key WHERE uid IN (old.uid, new.uid));
        DELETE FROM maps_rtree_key WHERE uid IN (old.uid, new.uid);
        INSERT INTO maps_rtree_key(uid, rid)
          SELECT new.uid, new.rowid WHERE maplat_map_bbox(new.data_json) IS NOT NULL;
        INSERT INTO maps_rtree(id, min_x, max_x, min_y, max_y)
          SELECT new.rowid,
                 json_extract(maplat_map_bbox(new.data_json), '$[0]'),
                 json_extract(maplat_map_bbox(new.data_json), '$[2]'),
                 json_extract(maplat_map_bbox(new.data_json), '$[1]'),
                 json_extract(maplat_map_bbox(new.data_json), '$[3]')
          WHERE maplat_map_bbox(new.data_json) IS NOT NULL;
      END;

      CREATE TRIGGER maps_search_ad AFTER DELETE ON maps BEGIN
        DELETE FROM maps_fts WHERE uid = old.uid;
        DELETE FROM maps_rtree WHERE id IN (SELECT rid FROM maps_rtree_key WHERE uid = old.uid);
        DELETE FROM maps_rtree_key WHERE uid = old.uid;
      END;

      CREATE TRIGGER apps_search_ai AFTER INSERT ON apps BEGIN
        DELETE FROM apps_fts WHERE uid = new.uid;
        INSERT INTO apps_fts(uid, raw, words)
          VALUES (new.uid,
                  new.slug || char(10) || maplat_app_fts_raw(new.data_json),
                  maplat_tokenize(new.slug || ' ' || maplat_app_fts_raw(new.data_json)));
      END;

      CREATE TRIGGER apps_search_au AFTER UPDATE ON apps BEGIN
        DELETE FROM apps_fts WHERE uid IN (old.uid, new.uid);
        INSERT INTO apps_fts(uid, raw, words)
          VALUES (new.uid,
                  new.slug || char(10) || maplat_app_fts_raw(new.data_json),
                  maplat_tokenize(new.slug || ' ' || maplat_app_fts_raw(new.data_json)));
      END;

      CREATE TRIGGER apps_search_ad AFTER DELETE ON apps BEGIN
        DELETE FROM apps_fts WHERE uid = old.uid;
      END;

      CREATE TRIGGER poi_sources_search_ai AFTER INSERT ON poi_sources BEGIN
        DELETE FROM poi_sources_fts WHERE uid = new.uid;
        INSERT INTO poi_sources_fts(uid, raw, words)
          VALUES (new.uid,
                  maplat_poi_fts_raw(new.data_json, new.title_json, new.slug),
                  maplat_tokenize(maplat_poi_fts_raw(new.data_json, new.title_json, new.slug)));
      END;

      CREATE TRIGGER poi_sources_search_au AFTER UPDATE ON poi_sources BEGIN
        DELETE FROM poi_sources_fts WHERE uid IN (old.uid, new.uid);
        INSERT INTO poi_sources_fts(uid, raw, words)
          VALUES (new.uid,
                  maplat_poi_fts_raw(new.data_json, new.title_json, new.slug),
                  maplat_tokenize(maplat_poi_fts_raw(new.data_json, new.title_json, new.slug)));
      END;

      CREATE TRIGGER poi_sources_search_ad AFTER DELETE ON poi_sources BEGIN
        DELETE FROM poi_sources_fts WHERE uid = old.uid;
      END;

      CREATE TRIGGER apps_rtree_ai AFTER INSERT ON apps BEGIN
        DELETE FROM apps_rtree WHERE id IN (SELECT rid FROM apps_rtree_key WHERE uid = new.uid);
        DELETE FROM apps_rtree_key WHERE uid = new.uid;
        INSERT INTO apps_rtree_key(uid, rid)
          SELECT new.uid, new.rowid WHERE maplat_app_bbox(new.data_json) IS NOT NULL;
        INSERT INTO apps_rtree(id, min_x, max_x, min_y, max_y)
          SELECT new.rowid,
                 json_extract(maplat_app_bbox(new.data_json), '$[0]'),
                 json_extract(maplat_app_bbox(new.data_json), '$[2]'),
                 json_extract(maplat_app_bbox(new.data_json), '$[1]'),
                 json_extract(maplat_app_bbox(new.data_json), '$[3]')
          WHERE maplat_app_bbox(new.data_json) IS NOT NULL;
      END;

      CREATE TRIGGER apps_rtree_au AFTER UPDATE ON apps BEGIN
        DELETE FROM apps_rtree WHERE id IN (SELECT rid FROM apps_rtree_key WHERE uid IN (old.uid, new.uid));
        DELETE FROM apps_rtree_key WHERE uid IN (old.uid, new.uid);
        INSERT INTO apps_rtree_key(uid, rid)
          SELECT new.uid, new.rowid WHERE maplat_app_bbox(new.data_json) IS NOT NULL;
        INSERT INTO apps_rtree(id, min_x, max_x, min_y, max_y)
          SELECT new.rowid,
                 json_extract(maplat_app_bbox(new.data_json), '$[0]'),
                 json_extract(maplat_app_bbox(new.data_json), '$[2]'),
                 json_extract(maplat_app_bbox(new.data_json), '$[1]'),
                 json_extract(maplat_app_bbox(new.data_json), '$[3]')
          WHERE maplat_app_bbox(new.data_json) IS NOT NULL;
      END;

      CREATE TRIGGER apps_rtree_ad AFTER DELETE ON apps BEGIN
        DELETE FROM apps_rtree WHERE id IN (SELECT rid FROM apps_rtree_key WHERE uid = old.uid);
        DELETE FROM apps_rtree_key WHERE uid = old.uid;
      END;

      CREATE TRIGGER poi_sources_rtree_ai AFTER INSERT ON poi_sources BEGIN
        DELETE FROM poi_sources_rtree WHERE id IN (SELECT rid FROM poi_sources_rtree_key WHERE uid = new.uid);
        DELETE FROM poi_sources_rtree_key WHERE uid = new.uid;
        INSERT INTO poi_sources_rtree_key(uid, rid)
          SELECT new.uid, new.rowid WHERE maplat_poi_bbox(new.data_json) IS NOT NULL;
        INSERT INTO poi_sources_rtree(id, min_x, max_x, min_y, max_y)
          SELECT new.rowid,
                 json_extract(maplat_poi_bbox(new.data_json), '$[0]'),
                 json_extract(maplat_poi_bbox(new.data_json), '$[2]'),
                 json_extract(maplat_poi_bbox(new.data_json), '$[1]'),
                 json_extract(maplat_poi_bbox(new.data_json), '$[3]')
          WHERE maplat_poi_bbox(new.data_json) IS NOT NULL;
      END;

      CREATE TRIGGER poi_sources_rtree_au AFTER UPDATE ON poi_sources BEGIN
        DELETE FROM poi_sources_rtree WHERE id IN (SELECT rid FROM poi_sources_rtree_key WHERE uid IN (old.uid, new.uid));
        DELETE FROM poi_sources_rtree_key WHERE uid IN (old.uid, new.uid);
        INSERT INTO poi_sources_rtree_key(uid, rid)
          SELECT new.uid, new.rowid WHERE maplat_poi_bbox(new.data_json) IS NOT NULL;
        INSERT INTO poi_sources_rtree(id, min_x, max_x, min_y, max_y)
          SELECT new.rowid,
                 json_extract(maplat_poi_bbox(new.data_json), '$[0]'),
                 json_extract(maplat_poi_bbox(new.data_json), '$[2]'),
                 json_extract(maplat_poi_bbox(new.data_json), '$[1]'),
                 json_extract(maplat_poi_bbox(new.data_json), '$[3]')
          WHERE maplat_poi_bbox(new.data_json) IS NOT NULL;
      END;

      CREATE TRIGGER poi_sources_rtree_ad AFTER DELETE ON poi_sources BEGIN
        DELETE FROM poi_sources_rtree WHERE id IN (SELECT rid FROM poi_sources_rtree_key WHERE uid = old.uid);
        DELETE FROM poi_sources_rtree_key WHERE uid = old.uid;
      END;

      CREATE TRIGGER base_maps_search_ai AFTER INSERT ON base_maps BEGIN
        DELETE FROM base_maps_fts WHERE uid = new.uid;
        INSERT INTO base_maps_fts(uid, raw, words)
          VALUES (new.uid,
                  new.slug || char(10) || maplat_base_map_fts_raw(new.data_json),
                  maplat_tokenize(new.slug || ' ' || maplat_base_map_fts_raw(new.data_json)));
      END;

      CREATE TRIGGER base_maps_search_au AFTER UPDATE ON base_maps BEGIN
        DELETE FROM base_maps_fts WHERE uid IN (old.uid, new.uid);
        INSERT INTO base_maps_fts(uid, raw, words)
          VALUES (new.uid,
                  new.slug || char(10) || maplat_base_map_fts_raw(new.data_json),
                  maplat_tokenize(new.slug || ' ' || maplat_base_map_fts_raw(new.data_json)));
      END;

      CREATE TRIGGER base_maps_search_ad AFTER DELETE ON base_maps BEGIN
        DELETE FROM base_maps_fts WHERE uid = old.uid;
      END;

      CREATE TRIGGER assets_search_ai AFTER INSERT ON assets BEGIN
        DELETE FROM assets_fts WHERE uid = new.uid;
        INSERT INTO assets_fts(uid, raw, words)
          VALUES (new.uid,
                  maplat_asset_fts_raw(new.slug, new.title_json, new.source_name),
                  maplat_tokenize(maplat_asset_fts_raw(new.slug, new.title_json, new.source_name)));
      END;

      CREATE TRIGGER assets_search_au AFTER UPDATE ON assets BEGIN
        DELETE FROM assets_fts WHERE uid IN (old.uid, new.uid);
        INSERT INTO assets_fts(uid, raw, words)
          VALUES (new.uid,
                  maplat_asset_fts_raw(new.slug, new.title_json, new.source_name),
                  maplat_tokenize(maplat_asset_fts_raw(new.slug, new.title_json, new.source_name)));
      END;

      CREATE TRIGGER assets_search_ad AFTER DELETE ON assets BEGIN
        DELETE FROM assets_fts WHERE uid = old.uid;
      END;
    `);

    // トリガ導入以前に書き込まれた既存行の索引を一度だけ再構築する backfill は撤去した。
    // 上のトリガ定義は**毎起動で DROP & CREATE される**ため索引の器は常に最新であり、
    // 行の索引化は投入時にトリガが行う。0.7.0 からの初回起動では backfill が走る時点で
    // まだ 1 行も無い(取込は後段)ので構造的に 0 件であり、公開版に同梱する意味がない。
    // 索引の張り直しが必要になったら、marker で 1 回きりにするのではなく毎起動の再構築として
    // 書くこと(器と中身の生成タイミングを分けたことが「0 件で走る段」を生んだ)。
  }

  // --- asset registry (the rule that an immutable UUID is the canonical ID and the slug is a user-facing name unique across all asset kinds) ---
  // 全ての slug 書込はこの2つを経由し、アセット表側の書込と同一トランザクションで行う

  private registerAsset(db: DatabaseSync, kind: AssetKind, uid: string, slug: string): void {
    if (!isValidSlug(slug)) throw new Error(`Invalid slug: ${slug}`);
    const taken = db.prepare('SELECT uid FROM asset_registry WHERE slug = ?').get(slug) as any;
    if (taken) throw new Error(`Slug already in use: ${slug}`);
    db.prepare('INSERT INTO asset_registry (uid, kind, slug) VALUES (?, ?, ?)').run(uid, kind, slug);
  }

  private renameAssetSlug(db: DatabaseSync, kind: AssetKind, uid: string, slug: string): void {
    if (!isValidSlug(slug)) throw new Error(`Invalid slug: ${slug}`);
    const taken = db.prepare('SELECT uid FROM asset_registry WHERE slug = ?').get(slug) as any;
    if (taken && taken.uid !== uid) throw new Error(`Slug already in use: ${slug}`);
    const updated = db.prepare('UPDATE asset_registry SET slug = ? WHERE uid = ? AND kind = ?').run(slug, uid, kind);
    // registry行が無い/kind不一致はアセット表とregistryのドリフト。黙って進めず失敗させる
    if (Number(updated.changes) !== 1) {
      throw new Error(`Asset registry drift: no ${kind} registry row for uid ${uid} (renaming to "${slug}")`);
    }
    const table = ASSET_TABLES[kind];
    if (table) {
      db.prepare(`UPDATE ${table} SET slug = ?, updated_at = datetime('now') WHERE uid = ?`).run(slug, uid);
    }
  }

  // save 6経路のwithTransaction内から呼ぶslug予約promote検証。
  // 同一DatabaseSync接続を共有するSlugReservationService.promoteWithinへ委譲し、
  // 他asset_uidの有効予約があればthrowしてtransaction全体をrollbackする。
  // 予約が無いslugでは常に成立するため、既存save回帰(予約未使用)を壊さない。
  private promoteSlugWithin(db: DatabaseSync, slug: string, uid: string): void {
    const svc = this.slugReservations;
    if (!svc) return; // 接続確定前は予約機構なし(理論上到達しない: getDbで生成済み)
    const promote = svc.promoteWithin(db, { slug, assetUid: uid });
    if (!promote.ok) throw new SlugReservationConflictError(slug);
  }

  private slugTaken(db: DatabaseSync, slug: string): boolean {
    return db.prepare('SELECT 1 FROM asset_registry WHERE slug = ?').get(slug) != null;
  }

  private registryUid(db: DatabaseSync, kind: AssetKind, slug: string): string | null {
    const row = db.prepare('SELECT uid FROM asset_registry WHERE slug = ? AND kind = ?').get(slug, kind) as any;
    return row ? String(row.uid) : null;
  }

  async isSlugAvailable(slug: string, excludeUid?: string): Promise<boolean> {
    // 旧boolean契約は公開三値checkの互換wrapper。判定ロジックを重複させない。
    return slugCheckResultIsAvailable(await this.checkSlugReservation({ slug, excludeUid }));
  }

  // --- slug 予約 IPC 薄wrapper。getDbで接続確定後にserviceへ委譲する。
  //     promote/renewOwn/gc はrenderer非公開(save経路とmain timerのみが使う)。
  async reserveSlug(p: { slug: string; assetUid: string; assetKind: string; draftUid: string }) {
    await this.getDb();
    return this.slugReservations!.reserve(p);
  }

  async moveSlug(p: { fromSlug: string | null; toSlug: string; assetUid: string; assetKind: string; draftUid: string }) {
    await this.getDb();
    return this.slugReservations!.move(p);
  }

  async releaseSlug(p: { slug: string; assetUid: string }): Promise<void> {
    await this.getDb();
    this.slugReservations!.release(p);
  }

  async checkSlugReservation(p: { slug: string; excludeUid?: string }) {
    await this.getDb();
    return this.slugReservations!.check(p);
  }

  // --- maps / apps 共通CRUD内部実装 ---

  private createDocRow(db: DatabaseSync, kind: 'map' | 'app', slug: string, dataJson: string, presetUid?: string): string {
    const table = ASSET_TABLES[kind]!;
    const uid = presetUid ?? generateUid(); // 指定があれば事前採番uidを採用(後方互換)
    this.withTransaction(db, () => {
      this.promoteSlugWithin(db, slug, uid); // 他者予約はconflictでrollback
      this.registerAsset(db, kind, uid, slug);
      db.prepare(
        `INSERT INTO ${table} (uid, slug, data_json, revision, updated_at)
         VALUES (?, ?, ?, 1, datetime('now'))`
      ).run(uid, slug, dataJson);
      if (kind === 'map') this.adoptProvisionalVisibility(db, uid, slug);
    });
    return uid;
  }

  private upsertDocRow(
    db: DatabaseSync,
    kind: 'map' | 'app',
    uid: string,
    slug: string,
    dataJson: string,
    expectedRevision?: number,
  ): number {
    const table = ASSET_TABLES[kind]!;
    return this.withTransaction(db, () => {
      const existing = db.prepare(`SELECT slug, revision FROM ${table} WHERE uid = ?`).get(uid) as any;
      if (!existing) {
        this.promoteSlugWithin(db, slug, uid);
        this.registerAsset(db, kind, uid, slug);
        db.prepare(
          `INSERT INTO ${table} (uid, slug, data_json, revision, updated_at)
           VALUES (?, ?, ?, 1, datetime('now'))`
        ).run(uid, slug, dataJson);
        if (kind === 'map') this.adoptProvisionalVisibility(db, uid, slug);
        return 1;
      }
      const currentRevision = Number(existing.revision);
      if (expectedRevision != null && currentRevision !== expectedRevision) {
        throw new RevisionConflictError(currentRevision);
      }
      if (String(existing.slug) !== slug) {
        this.promoteSlugWithin(db, slug, uid); // 改名先slugのpromote
        this.renameAssetSlug(db, kind, uid, slug);
      }
      const where = expectedRevision != null ? 'WHERE uid = ? AND revision = ?' : 'WHERE uid = ?';
      const params: any[] = expectedRevision != null ? [slug, dataJson, uid, expectedRevision] : [slug, dataJson, uid];
      const result = db.prepare(
        `UPDATE ${table}
         SET slug = ?, data_json = ?, revision = revision + 1, updated_at = datetime('now')
         ${where}`
      ).run(...params);
      if (Number(result.changes) === 0) {
        const now = db.prepare(`SELECT revision FROM ${table} WHERE uid = ?`).get(uid) as any;
        throw new RevisionConflictError(Number(now?.revision ?? 0));
      }
      return currentRevision + 1;
    });
  }

  // 未保存の地図slug宛に置かれた暫定表示設定(map_uid='slug:{slug}')を、地図作成時に
  // uidキーへ引き継ぐ(引き継ぎはUPDATEによる移動なので暫定行は残らない)
  private adoptProvisionalVisibility(db: DatabaseSync, uid: string, slug: string): void {
    const provisionalKey = `${PROVISIONAL_MAP_KEY_PREFIX}${slug}`;
    db.prepare(
      `DELETE FROM map_base_map_visibility
       WHERE map_uid = ? AND base_map_uid IN
         (SELECT base_map_uid FROM map_base_map_visibility WHERE map_uid = ?)`
    ).run(provisionalKey, uid);
    db.prepare('UPDATE map_base_map_visibility SET map_uid = ? WHERE map_uid = ?').run(uid, provisionalKey);
    // シフト値の暫定行も同じ DELETE-dup + UPDATE で uid キーへ引き継ぐ（恒久指示: 同一関数へ並置）
    db.prepare(
      `DELETE FROM map_base_map_shift
       WHERE map_uid = ? AND base_map_uid IN
         (SELECT base_map_uid FROM map_base_map_shift WHERE map_uid = ?)`
    ).run(provisionalKey, uid);
    db.prepare('UPDATE map_base_map_shift SET map_uid = ? WHERE map_uid = ?').run(uid, provisionalKey);
  }

  // --- maps ---

  async findMap(uid: string): Promise<any | null> {
    const db = await this.getDb();
    const row = db
      .prepare('SELECT uid, slug, data_json, revision FROM maps WHERE uid = ?')
      .get(uid) as any;
    return row ? mapRowToDocument(row) : null;
  }

  async findMapBySlug(slug: string): Promise<any | null> {
    const db = await this.getDb();
    const row = db
      .prepare('SELECT uid, slug, data_json, revision FROM maps WHERE slug = ?')
      .get(slug) as any;
    return row ? mapRowToDocument(row) : null;
  }

  // uid正準の参照解決 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。旧保存形のslug参照にはslugフォールバックで応える。
  // uid検索はUUID形状の引数に限定し、UUID形状のslug(英数+ハイフンのため同形状に
  // なり得る)が他アセットのuidを誤って参照しないようにする
  async findMapByRef(ref: string): Promise<any | null> {
    if (UUID_PATTERN.test(ref)) {
      const byUid = await this.findMap(ref);
      if (byUid) return byUid;
    }
    return await this.findMapBySlug(ref);
  }

  async createMap(slug: string, document: any, presetUid?: string): Promise<{ uid: string }> {
    const db = await this.getDb();
    const uid = this.createDocRow(db, 'map', slug, JSON.stringify(normalizeMapDocument(document)), presetUid);
    return { uid };
  }

  async upsertMap(uid: string, slug: string, document: any, expectedRevision?: number): Promise<{ revision: number }> {
    const db = await this.getDb();
    const revision = this.upsertDocRow(
      db, 'map', uid, slug, JSON.stringify(normalizeMapDocument(document)), expectedRevision
    );
    return { revision };
  }

  async deleteMap(uid: string): Promise<void> {
    const db = await this.getDb();
    this.withTransaction(db, () => {
      db.prepare('DELETE FROM maps WHERE uid = ?').run(uid);
      db.prepare('DELETE FROM asset_registry WHERE uid = ?').run(uid);
      db.prepare('DELETE FROM map_base_map_visibility WHERE map_uid = ?').run(uid);
      // シフト値の編集環境行も随伴削除する（恒久指示: 同一関数へ並置）
      db.prepare('DELETE FROM map_base_map_shift WHERE map_uid = ?').run(uid);
      db.prepare('DELETE FROM map_reference_data WHERE map_uid = ?').run(uid);
      db.prepare('DELETE FROM map_reference_snapshots WHERE map_uid = ?').run(uid);
    });
  }

  async readAllMaps(): Promise<any[]> {
    const db = await this.getDb();
    const rows = db
      .prepare('SELECT uid, slug, data_json, revision FROM maps ORDER BY slug')
      .all() as any[];
    return rows.map(mapRowToDocument);
  }

  // --- apps ---

  async findApp(uid: string): Promise<any | null> {
    const db = await this.getDb();
    const row = db
      .prepare('SELECT uid, slug, data_json, revision FROM apps WHERE uid = ?')
      .get(uid) as any;
    return row ? appRowToDocument(row) : null;
  }

  async findAppBySlug(slug: string): Promise<any | null> {
    const db = await this.getDb();
    const row = db
      .prepare('SELECT uid, slug, data_json, revision FROM apps WHERE slug = ?')
      .get(slug) as any;
    return row ? appRowToDocument(row) : null;
  }

  // uid正準の参照解決 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。findMapByRef と同じ解決規則のapp版
  async findAppByRef(ref: string): Promise<any | null> {
    if (UUID_PATTERN.test(ref)) {
      const byUid = await this.findApp(ref);
      if (byUid) return byUid;
    }
    return await this.findAppBySlug(ref);
  }

  async createApp(slug: string, document: any, presetUid?: string): Promise<{ uid: string }> {
    const db = await this.getDb();
    const uid = this.createDocRow(db, 'app', slug, JSON.stringify(normalizeAppDocument(document)), presetUid);
    return { uid };
  }

  async upsertApp(uid: string, slug: string, document: any, expectedRevision?: number): Promise<{ revision: number }> {
    const db = await this.getDb();
    const revision = this.upsertDocRow(
      db, 'app', uid, slug, JSON.stringify(normalizeAppDocument(document)), expectedRevision
    );
    return { revision };
  }

  async deleteApp(uid: string): Promise<void> {
    const db = await this.getDb();
    this.withTransaction(db, () => {
      db.prepare('DELETE FROM apps WHERE uid = ?').run(uid);
      db.prepare('DELETE FROM asset_registry WHERE uid = ?').run(uid);
    });
  }

  async readAllApps(): Promise<any[]> {
    const db = await this.getDb();
    const rows = db
      .prepare('SELECT uid, slug, data_json, revision FROM apps ORDER BY slug')
      .all() as any[];
    return rows.map(appRowToDocument);
  }

  // --- poi sources (the rule that an immutable UUID is the canonical ID and the slug is a user-facing name unique across all asset kinds) ---
  // maps/apps と対称: uid正準 + asset_registry によるグローバルslug一意性 + revision楽観ロック。
  // 追加列(title_json/mode/url/data_json/feature_count)を持つため createDocRow/upsertDocRow の
  // 汎用形ではなく、saveUserBaseMap と同じく registerAsset/renameAssetSlug/withTransaction を再利用した
  // 専用の内部ヘルパーで実装する。

  private createPoiSourceRow(db: DatabaseSync, slug: string, input: PoiSourceInput, presetUid?: string): string {
    const uid = presetUid ?? generateUid(); // 事前採番uid受け入れ(後方互換)
    this.withTransaction(db, () => {
      this.promoteSlugWithin(db, slug, uid);
      this.registerAsset(db, 'poi_source', uid, slug);
      db.prepare(
        `INSERT INTO poi_sources (uid, slug, title_json, mode, url, data_json, feature_count, revision, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))`
      ).run(uid, slug, JSON.stringify(input.title), input.mode, input.url ?? null, input.dataJson, input.featureCount);
    });
    return uid;
  }

  private upsertPoiSourceRow(
    db: DatabaseSync,
    uid: string,
    slug: string,
    input: PoiSourceInput,
    expectedRevision?: number,
  ): number {
    return this.withTransaction(db, () => {
      const existing = db.prepare('SELECT slug, revision FROM poi_sources WHERE uid = ?').get(uid) as any;
      if (!existing) {
        // POI ソースの新規作成は createPoiSource 経由のみ。ここに来るのは read-then-write の間に
        // 並行 delete が挟まった race だけなので、INSERT で復活させず not-found として失敗させる
        // (refreshRemote は fetch を跨いで existing を保持するため、復活を許すと削除済みソースが
        // revision=1 で再登場し registry slug も再占有される)
        throw new PoiSourceNotFoundError(uid);
      }
      const currentRevision = Number(existing.revision);
      if (expectedRevision != null && currentRevision !== expectedRevision) {
        throw new RevisionConflictError(currentRevision);
      }
      if (String(existing.slug) !== slug) {
        this.promoteSlugWithin(db, slug, uid); // 改名先slugのpromote
        this.renameAssetSlug(db, 'poi_source', uid, slug);
      }
      const where = expectedRevision != null ? 'WHERE uid = ? AND revision = ?' : 'WHERE uid = ?';
      const tail: any[] = expectedRevision != null ? [uid, expectedRevision] : [uid];
      const result = db.prepare(
        `UPDATE poi_sources
         SET slug = ?, title_json = ?, mode = ?, url = ?, data_json = ?, feature_count = ?,
             revision = revision + 1, updated_at = datetime('now')
         ${where}`
      ).run(
        slug, JSON.stringify(input.title), input.mode, input.url ?? null, input.dataJson, input.featureCount, ...tail,
      );
      if (Number(result.changes) === 0) {
        const now = db.prepare('SELECT revision FROM poi_sources WHERE uid = ?').get(uid) as any;
        throw new RevisionConflictError(Number(now?.revision ?? 0));
      }
      return currentRevision + 1;
    });
  }

  async createPoiSource(slug: string, input: PoiSourceInput, presetUid?: string): Promise<{ uid: string }> {
    const db = await this.getDb();
    return { uid: this.createPoiSourceRow(db, slug, input, presetUid) };
  }

  async findPoiSource(uid: string): Promise<PoiSourceRecord | null> {
    const db = await this.getDb();
    const row = db
      .prepare('SELECT uid, slug, title_json, mode, url, data_json, feature_count, revision, updated_at FROM poi_sources WHERE uid = ?')
      .get(uid) as any;
    return row ? poiSourceRowToRecord(row) : null;
  }

  async findPoiSourceBySlug(slug: string): Promise<PoiSourceRecord | null> {
    const db = await this.getDb();
    const row = db
      .prepare('SELECT uid, slug, title_json, mode, url, data_json, feature_count, revision, updated_at FROM poi_sources WHERE slug = ?')
      .get(slug) as any;
    return row ? poiSourceRowToRecord(row) : null;
  }

  // uid正準の参照解決 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。findMapByRef と同じ解決規則の poi_source 版:
  // UUID形状のみuid検索を許し(UUID形状のslugによる誤参照防止)、無ければslugフォールバック
  async findPoiSourceByRef(ref: string): Promise<PoiSourceRecord | null> {
    if (UUID_PATTERN.test(ref)) {
      const byUid = await this.findPoiSource(ref);
      if (byUid) return byUid;
    }
    return await this.findPoiSourceBySlug(ref);
  }

  // apps/maps の data_json 中の POI ソース参照 ("poiUid":"<uid>") を走査する (削除確認フローの参照走査の器)。
  // 参照がまだ書かれていなければ空配列。削除confirmフローが参照有無の
  // 提示に使う(削除自体はブロックしない)
  async findPoiSourceReferences(uid: string): Promise<Array<{ kind: 'map' | 'app'; uid: string; slug: string }>> {
    // UUID 形状のみ許可: %/_ 等の LIKE メタ文字混入で偽参照を作らないためのガード
    if (!UUID_PATTERN.test(uid)) return [];
    const db = await this.getDb();
    const needle = `%"poiUid":"${uid}"%`;
    const refs: Array<{ kind: 'map' | 'app'; uid: string; slug: string }> = [];
    for (const [kind, table] of [['app', 'apps'], ['map', 'maps']] as const) {
      const rows = db.prepare(`SELECT uid, slug FROM ${table} WHERE data_json LIKE ?`).all(needle) as any[];
      for (const row of rows) {
        refs.push({ kind, uid: String(row.uid), slug: String(row.slug) });
      }
    }
    return refs;
  }

  // poi_sources の data_json 中の画像アセット参照 (`"<uid>"` — icon/selectedIcon/image 配列の
  // どこに現れても文字列一致で拾える。参照文法は uid をそのまま値に持つため
  // "poiUid":"<uid>" のようなキー限定は不要) を走査する (43 削除確認フローが使う)。
  // 参照ありでも削除自体はブロックしない(未解決 asset は picker の解釈表示側で警告する)
  async findAssetReferences(uid: string): Promise<{ poiSources: AssetReferenceRow[]; apps: AssetReferenceRow[] }> {
    // UUID 形状のみ許可: %/_ 等の LIKE メタ文字混入で偽参照を作らないためのガード
    // (findPoiSourceReferences と同じ規律)
    if (!UUID_PATTERN.test(uid)) return { poiSources: [], apps: [] };
    const db = await this.getDb();
    const needle = `%"${uid}"%`;
    // アプリは「この地図について」の本文（about.body）の maplat-asset:<UID> で素材を参照する
    const appRows = db
      .prepare('SELECT uid, slug, data_json FROM apps WHERE data_json LIKE ? ORDER BY slug')
      .all(`%maplat-asset:${uid}%`) as any[];
    const rows = db
      .prepare('SELECT uid, slug, title_json FROM poi_sources WHERE data_json LIKE ?')
      .all(needle) as any[];
    return {
      poiSources: rows.map((row) => ({
        uid: String(row.uid),
        slug: String(row.slug),
        title: JSON.parse(row.title_json),
      })),
      apps: appRows.map((row) => {
        const doc = JSON.parse(String(row.data_json));
        return {
          uid: String(row.uid),
          slug: String(row.slug),
          title: normalizeLangResource(doc.title ?? doc.appName, doc.lang || 'ja'),
        };
      }),
    };
  }

  async upsertPoiSource(
    uid: string,
    slug: string,
    input: PoiSourceInput,
    expectedRevision?: number,
  ): Promise<{ revision: number }> {
    const db = await this.getDb();
    return { revision: this.upsertPoiSourceRow(db, uid, slug, input, expectedRevision) };
  }

  async deletePoiSource(uid: string): Promise<void> {
    const db = await this.getDb();
    this.withTransaction(db, () => {
      db.prepare('DELETE FROM poi_sources WHERE uid = ?').run(uid);
      db.prepare('DELETE FROM asset_registry WHERE uid = ?').run(uid);
    });
  }

  async listPoiSources(): Promise<PoiSourceSummary[]> {
    const db = await this.getDb();
    const rows = db
      .prepare('SELECT uid, slug, title_json, mode, url, feature_count, revision, updated_at FROM poi_sources ORDER BY slug')
      .all() as any[];
    return rows.map(poiSourceRowToSummary);
  }

  async searchPoiSources(query: string): Promise<PoiSourceSummary[]> {
    const db = await this.getDb();
    const uids = this.searchUids(db, 'poi_sources_fts', query);
    if (uids === null) return this.listPoiSources();
    if (uids.length === 0) return [];
    const summaries: PoiSourceSummary[] = [];
    for (let i = 0; i < uids.length; i += 500) {
      const chunk = uids.slice(i, i + 500);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT uid, slug, title_json, mode, url, feature_count, revision, updated_at
           FROM poi_sources WHERE uid IN (${placeholders}) ORDER BY slug`
        )
        .all(...chunk) as any[];
      summaries.push(...rows.map(poiSourceRowToSummary));
    }
    return summaries;
  }

  // --- assets (the rule that an immutable UUID is the canonical ID and the slug is a user-facing name unique across all asset kinds) ---
  // poi_sources と同型。バイト実体は別管理でメタデータのみ持つため FTS 専用表は設けず、
  // searchAssets は slug/title の LIKE 一致で足りる(maps/apps の raw LIKE フォールバックと同機構)。

  private createAssetRow(db: DatabaseSync, slug: string, input: AssetInput, presetUid?: string): string {
    // 事前採番uid受け入れ(後方互換)。アセットの UID は小文字で保存する（findAsset は
    // 小文字に揃えて引くので、大文字のまま保存すると二度と見つからない）。行の uid・registry・
    // 呼び出し側が実体のファイル名に使う戻り値を、ここで同じ小文字に揃える
    const uid = (presetUid ?? generateUid()).toLowerCase();
    this.withTransaction(db, () => {
      this.promoteSlugWithin(db, slug, uid);
      this.registerAsset(db, 'asset', uid, slug);
      db.prepare(
        `INSERT INTO assets (uid, slug, lang, source_name, title_json, mime, ext, width, height, byte_size, revision, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))`
      ).run(uid, slug, input.lang, input.sourceName ?? null, JSON.stringify(input.title), input.mime, input.ext, input.width ?? null, input.height ?? null, input.byteSize);
    });
    return uid;
  }

  private upsertAssetRow(
    db: DatabaseSync,
    uid: string,
    slug: string,
    input: AssetInput,
    expectedRevision?: number,
  ): number {
    return this.withTransaction(db, () => {
      const existing = db.prepare('SELECT slug, revision FROM assets WHERE uid = ?').get(uid) as any;
      if (!existing) {
        // アセットの新規作成は createAsset 経由のみ。ここに来るのは read-then-write の間に
        // 並行 delete が挟まった race だけなので、INSERT で復活させず not-found として失敗させる
        // (upsertPoiSourceRow と同じガード: 復活を許すと削除済みアセットが revision=1 で再登場し
        // registry slug も再占有される)
        throw new AssetNotFoundError(uid);
      }
      const currentRevision = Number(existing.revision);
      if (expectedRevision != null && currentRevision !== expectedRevision) {
        throw new RevisionConflictError(currentRevision);
      }
      if (String(existing.slug) !== slug) {
        this.promoteSlugWithin(db, slug, uid); // 改名先slugのpromote
        this.renameAssetSlug(db, 'asset', uid, slug);
      }
      const where = expectedRevision != null ? 'WHERE uid = ? AND revision = ?' : 'WHERE uid = ?';
      const tail: any[] = expectedRevision != null ? [uid, expectedRevision] : [uid];
      const result = db.prepare(
        `UPDATE assets
         SET slug = ?, lang = ?, source_name = ?, title_json = ?, mime = ?, ext = ?, width = ?, height = ?, byte_size = ?,
             revision = revision + 1, updated_at = datetime('now')
         ${where}`
      ).run(
        slug, input.lang, input.sourceName ?? null, JSON.stringify(input.title), input.mime, input.ext, input.width ?? null, input.height ?? null, input.byteSize, ...tail,
      );
      if (Number(result.changes) === 0) {
        const now = db.prepare('SELECT revision FROM assets WHERE uid = ?').get(uid) as any;
        throw new RevisionConflictError(Number(now?.revision ?? 0));
      }
      return currentRevision + 1;
    });
  }

  async createAsset(slug: string, input: AssetInput, presetUid?: string): Promise<{ uid: string }> {
    const db = await this.getDb();
    return { uid: this.createAssetRow(db, slug, input, presetUid) };
  }

  // アセットの UID は小文字で保存する。参照側（icon・image・html 本文の maplat-asset:<UID>）に
  // 大文字で書かれていても見つかるよう、引く前に小文字へ揃える。エディタの診断
  // （src/utils/iconRefs.ts・src/utils/poiContentMode.ts）も小文字に直して数えるので、
  // 書き出し・プレビュー・診断の判定が揃う。UID でアセットを引く処理はすべてここを通す
  async findAsset(uid: string): Promise<AssetRecord | null> {
    const db = await this.getDb();
    const row = db
      .prepare('SELECT uid, slug, lang, source_name, title_json, mime, ext, width, height, byte_size, revision, updated_at FROM assets WHERE uid = ?')
      .get(uid.toLowerCase()) as any;
    return row ? assetRowToRecord(row) : null;
  }

  async findAssetBySlug(slug: string): Promise<AssetRecord | null> {
    const db = await this.getDb();
    const row = db
      .prepare('SELECT uid, slug, lang, source_name, title_json, mime, ext, width, height, byte_size, revision, updated_at FROM assets WHERE slug = ?')
      .get(slug) as any;
    return row ? assetRowToRecord(row) : null;
  }

  // uid正準の参照解決 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。findMapByRef/findPoiSourceByRef と同じ解決規則の asset 版:
  // UUID形状のみuid検索を許し(UUID形状のslugによる誤参照防止)、無ければslugフォールバック
  async findAssetByRef(ref: string): Promise<AssetRecord | null> {
    if (UUID_PATTERN.test(ref)) {
      const byUid = await this.findAsset(ref);
      if (byUid) return byUid;
    }
    return await this.findAssetBySlug(ref);
  }

  async upsertAssetMeta(
    uid: string,
    slug: string,
    input: AssetInput,
    expectedRevision?: number,
  ): Promise<{ revision: number }> {
    const db = await this.getDb();
    return { revision: this.upsertAssetRow(db, uid, slug, input, expectedRevision) };
  }

  async deleteAsset(uid: string): Promise<void> {
    const db = await this.getDb();
    this.withTransaction(db, () => {
      db.prepare('DELETE FROM assets WHERE uid = ?').run(uid);
      db.prepare('DELETE FROM asset_registry WHERE uid = ?').run(uid);
    });
  }

  async listAssets(): Promise<AssetRecord[]> {
    const db = await this.getDb();
    const rows = db
      .prepare('SELECT uid, slug, lang, source_name, title_json, mime, ext, width, height, byte_size, revision, updated_at FROM assets ORDER BY slug')
      .all() as any[];
    return rows.map(assetRowToRecord);
  }

  // FTS5 経由のアセット検索。旧 LIKE 実装から FTS5 に移行
  async searchAssets(query: string): Promise<AssetRecord[]> {
    return this.searchFtsAssets(query);
  }

  // --- search (FTS5 / R-Tree) ---

  // 各検索語: FTS5トークン一致(分かち書き後の単語AND) ∪ raw部分一致(従来の部分文字列検索の互換)。
  // 複数語はAND(積集合)。戻り値 null は「検索語なし=絞り込みなし」。
  private searchUids(
    db: DatabaseSync,
    table: 'maps_fts' | 'apps_fts' | 'poi_sources_fts' | 'base_maps_fts' | 'assets_fts',
    query: string,
  ): string[] | null {
    const terms = query.trim().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return null;
    let result: Set<string> | null = null;
    for (const term of terms) {
      const uids = new Set<string>();
      const match = ftsMatchExpression(term);
      if (match) {
        const rows = db.prepare(`SELECT uid AS id FROM ${table} WHERE ${table} MATCH ?`).all(match) as any[];
        for (const row of rows) uids.add(String(row.id));
      }
      const rows = db
        .prepare(`SELECT uid AS id FROM ${table} WHERE raw LIKE ? ESCAPE '\\'`)
        .all(`%${escapeLike(term)}%`) as any[];
      for (const row of rows) uids.add(String(row.id));
      if (result === null) {
        result = uids;
      } else {
        const previous: Set<string> = result;
        result = new Set([...previous].filter((id) => uids.has(id)));
      }
      if (result.size === 0) return [];
    }
    return [...(result as Set<string>)].sort();
  }

  private readDocsByUids(
    db: DatabaseSync,
    table: 'maps' | 'apps' | 'base_maps',
    uids: string[],
    rowToDocument: (row: any) => any,
  ): any[] {
    const docs: any[] = [];
    const columns = table === 'base_maps' ? 'uid, slug, scope, sort_order, data_json, revision' : 'uid, slug, data_json, revision';
    for (let i = 0; i < uids.length; i += 500) {
      const chunk = uids.slice(i, i + 500);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(`SELECT ${columns} FROM ${table} WHERE uid IN (${placeholders}) ORDER BY slug`)
        .all(...chunk) as any[];
      docs.push(...rows.map(rowToDocument));
    }
    return docs;
  }

  async searchMaps(query: string): Promise<any[]> {
    const db = await this.getDb();
    const uids = this.searchUids(db, 'maps_fts', query);
    if (uids === null) return this.readAllMaps();
    if (uids.length === 0) return [];
    return this.readDocsByUids(db, 'maps', uids, mapRowToDocument);
  }

  async searchApps(query: string): Promise<any[]> {
    const db = await this.getDb();
    const uids = this.searchUids(db, 'apps_fts', query);
    if (uids === null) return this.readAllApps();
    if (uids.length === 0) return [];
    return this.readDocsByUids(db, 'apps', uids, appRowToDocument);
  }

  async searchBaseMaps(query: string): Promise<BaseMapCatalogItem[]> {
    const db = await this.getDb();
    const uids = this.searchUids(db, 'base_maps_fts', query);
    if (uids === null) return this.listBaseMaps();
    if (uids.length === 0) return [];
    const overrides = this.alwaysOverrides(db);
    const placeholders = uids.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT uid, slug, scope, data_json, revision FROM base_maps WHERE uid IN (${placeholders}) ORDER BY slug`)
      .all(...uids) as any[];
    return rows.map((row: any) => {
      const data = JSON.parse(row.data_json);
      return {
        uid: String(row.uid),
        mapID: String(row.slug),
        scope: row.scope,
        data,
        revision: Number(row.revision),
        alwaysVisible: this.effectiveAlways(String(row.slug), String(row.uid), data, overrides),
        alwaysLocked: FORCED_ALWAYS_BASE_MAP_IDS.has(String(row.slug)),
      };
    });
  }

  async searchFtsAssets(query: string): Promise<AssetRecord[]> {
    const db = await this.getDb();
    const uids = this.searchUids(db, 'assets_fts', query);
    if (uids === null) return this.listAssets();
    if (uids.length === 0) return [];
    const placeholders = uids.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT uid, slug, lang, source_name, title_json, mime, ext, width, height, byte_size, revision, updated_at
         FROM assets WHERE uid IN (${placeholders}) ORDER BY slug`
      )
      .all(...uids) as any[];
    return rows.map(assetRowToRecord);
  }

  // extent = [minX, minY, maxX, maxY](メルカトル座標)。bbox交差する地図のslugを返す
  // (レンダラ互換: 呼び出し元(mapedit:extentMapList)は現状slug列で消費するため未uid化)
  async searchExtent(extent: number[], kind: 'map' | 'poi-source' | 'app' = 'map'): Promise<string[]> {
    const db = await this.getDb();
    const rtree = kind === 'map' ? 'maps_rtree' : kind === 'poi-source' ? 'poi_sources_rtree' : 'apps_rtree';
    const table = kind === 'map' ? 'maps' : kind === 'poi-source' ? 'poi_sources' : 'apps';
    const rows = db
      .prepare(`
        SELECT m.slug AS id
        FROM ${rtree} r
        JOIN ${rtree}_key k ON k.rid = r.id
        JOIN ${table} m ON m.uid = k.uid
        WHERE r.max_x >= ? AND r.min_x <= ? AND r.max_y >= ? AND r.min_y <= ?
        ORDER BY m.slug
      `)
      .all(extent[0], extent[2], extent[1], extent[3]) as any[];
    return rows.map((row) => String(row.id));
  }

  async resourceBbox(kind: 'map', uid: string): Promise<Bbox | null> {
    const db = await this.getDb();
    if (kind !== 'map' || !uid) return null;
    const row = db.prepare(`
      SELECT r.min_x, r.min_y, r.max_x, r.max_y
      FROM maps_rtree r
      JOIN maps_rtree_key k ON k.rid = r.id
      WHERE k.uid = ?
    `).get(uid) as { min_x: number; min_y: number; max_x: number; max_y: number } | undefined;
    if (!row) return null;
    return mercatorBboxToWgs84([row.min_x, row.min_y, row.max_x, row.max_y]);
  }

  async appCoverage(appUid: string, passedMapUids?: string[]): Promise<{ coverageLngLats: [number, number][]; maps: number } | null> {
    const db = await this.getDb();
    let mapUids: string[] = [];
    if (Array.isArray(passedMapUids)) {
      mapUids = passedMapUids.map(String);
    } else {
      const app = db.prepare('SELECT data_json FROM apps WHERE uid = ?').get(appUid) as any;
      if (!app) return null;
      const data = JSON.parse(app.data_json);
      const rawSources = data?.sources ?? data?.dataSources ?? [];
      for (const src of rawSources) {
        if (src?.sourceType !== 'maplat') continue;
        const uid = src.mapUid || src.mapID || src.map_id;
        if (uid) mapUids.push(String(uid));
      }
    }
    if (mapUids.length === 0) return null;
    const rows = db
      .prepare(`
        SELECT r.min_x, r.min_y, r.max_x, r.max_y
        FROM maps_rtree r
        JOIN maps_rtree_key k ON k.rid = r.id
        WHERE k.uid IN (${mapUids.map(() => '?').join(',')})
      `)
      .all(...mapUids) as any[];
    if (rows.length === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const row of rows) {
      minX = Math.min(minX, Number(row.min_x));
      minY = Math.min(minY, Number(row.min_y));
      maxX = Math.max(maxX, Number(row.max_x));
      maxY = Math.max(maxY, Number(row.max_y));
    }
    if (!isFinite(minX)) return null;
    const bufX = (maxX - minX) * 0.05, bufY = (maxY - minY) * 0.05;
    const bMinX = minX - bufX, bMinY = minY! - bufY, bMaxX = maxX! + bufX, bMaxY = maxY! + bufY;
    const lng = (x: number) => x * 180 / 20037508.34;
    const lat = (y: number) => 180 / Math.PI * (2 * Math.atan(Math.exp(y * Math.PI / 20037508.34)) - Math.PI / 2);
    const coverageLngLats: [number, number][] = [
      [lng(bMinX), lat(bMinY)],
      [lng(bMaxX), lat(bMinY)],
      [lng(bMaxX), lat(bMaxY)],
      [lng(bMinX), lat(bMaxY)],
    ];
    return { coverageLngLats, maps: rows.length };
  }

  // --- base maps ---
  // 内部キーも公開APIもuid正準 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。
  // 参照引数(mapRef/baseMapRef)は findMapByRef と同じ解決規則: UUID形状はuid優先、
  // それ以外はslugフォールバック(旧呼び出し形・smoke互換)。
  // 未保存の地図(uid未採番)はslugが暫定キー('slug:'接頭辞)として使われる

  async getTmsListOfMapID(mapRef: string): Promise<any[]> {
    const items = await this.getBaseMapVisibilityOfMapID(mapRef);
    return items.filter((item) => item.enabled).map((item) => item.data);
  }

  // 常時表示のユーザー上書き(base_map_always)。ビルトイン再シードの影響を受けない
  private alwaysOverrides(db: DatabaseSync): Map<string, boolean> {
    const rows = db.prepare('SELECT base_map_uid, always_visible FROM base_map_always').all() as any[];
    return new Map(rows.map((row) => [String(row.base_map_uid), Boolean(row.always_visible)]));
  }

  // 実効の常時表示: OSM(slug判定)は強制true、他は上書き(uidキー)があればそれ、なければ定義のalways
  // (ビルトインではgsi/gsi_orthoのみtrue)
  private effectiveAlways(slug: string, uid: string, tms: any, overrides: Map<string, boolean>): boolean {
    if (FORCED_ALWAYS_BASE_MAP_IDS.has(slug)) return true;
    const override = overrides.get(uid);
    return override != null ? override : Boolean(tms?.always);
  }

  private findBaseMapBySlug(db: DatabaseSync, slug: string, scope?: BaseMapScope): any | null {
    if (scope) {
      return db
        .prepare('SELECT uid, slug, scope, sort_order, data_json FROM base_maps WHERE slug = ? AND scope = ?')
        .get(slug, scope) as any;
    }
    return db
      .prepare('SELECT uid, slug, scope, sort_order, data_json FROM base_maps WHERE slug = ?')
      .get(slug) as any;
  }

  // uid正準のベースマップ参照解決 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。findMapByRef と同じ規則:
  // UUID形状はuid優先、それ以外(旧呼び出し形)はslugフォールバック
  private findBaseMapByRef(db: DatabaseSync, ref: string, scope?: BaseMapScope): any | null {
    if (UUID_PATTERN.test(ref)) {
      const row = db
        .prepare('SELECT uid, slug, scope, sort_order, data_json FROM base_maps WHERE uid = ?')
        .get(ref) as any;
      if (row && (!scope || row.scope === scope)) return row;
      if (row) return null;
    }
    return this.findBaseMapBySlug(db, ref, scope);
  }

  // 地図の表示設定キー解決 (findMapByRef と同じ規則): UUID形状は実在する地図のuidに
  // 限って採用し、実在しなければslug解決へフォールバックする。UUID形状のslugを持つ
  // 未保存地図が偽uidキー(採用も掃除もされない行)を作らないようにするため。
  // 未登録slugは未保存地図の暫定キー'slug:{slug}'(初回保存時にuidキーへ引き継がれる)
  private resolveVisibilityMapKey(db: DatabaseSync, mapRef: string): string {
    if (UUID_PATTERN.test(mapRef)) {
      const exists = db.prepare('SELECT 1 FROM maps WHERE uid = ?').get(mapRef);
      if (exists) return mapRef;
    }
    const mapUid = this.registryUid(db, 'map', mapRef);
    return mapUid ?? `${PROVISIONAL_MAP_KEY_PREFIX}${mapRef}`;
  }

  private visibilityRowsForMapKey(db: DatabaseSync, mapKey: string): Map<string, boolean> {
    const rows = db
      .prepare('SELECT base_map_uid, enabled FROM map_base_map_visibility WHERE map_uid = ?')
      .all(mapKey) as any[];
    return new Map(rows.map((row) => [String(row.base_map_uid), Boolean(row.enabled)]));
  }

  async getBaseMapVisibilityOfMapID(mapRef: string): Promise<BaseMapVisibilityItem[]> {
    const db = await this.getDb();
    const baseMapRows = db
      .prepare(`
        SELECT uid, slug, scope, sort_order, data_json
        FROM base_maps
        ORDER BY CASE scope WHEN 'builtin' THEN 0 ELSE 1 END, sort_order, slug
      `)
      .all() as any[];
    const visibility = this.visibilityRowsForMapKey(db, this.resolveVisibilityMapKey(db, mapRef));
    const overrides = this.alwaysOverrides(db);

    // オプトイン方式(ベースマップの表示は明示的に選んだものだけにする決まり): 明示的に選択したものだけ表示(未設定=非表示)。
    // 常時表示のベースマップは選択に依らず表示され、地図単位では外せない
    const items: BaseMapVisibilityItem[] = [];
    for (const row of baseMapRows) {
      const tms = JSON.parse(row.data_json);
      const locked = this.effectiveAlways(String(row.slug), String(row.uid), tms, overrides);
      items.push({
        uid: String(row.uid),
        mapID: String(row.slug),
        scope: row.scope,
        enabled: locked ? true : Boolean(visibility.get(String(row.uid)) ?? false),
        locked,
        data: tms,
      });
    }
    return items;
  }

  async setBaseMapVisibilityForMapID(mapRef: string, baseMapRef: string, enabled: boolean): Promise<void> {
    const db = await this.getDb();
    const base = this.findBaseMapByRef(db, baseMapRef);
    if (!base) {
      console.warn(`[SqliteDataService] setBaseMapVisibilityForMapID: unknown base map ${baseMapRef}`);
      return;
    }
    const tms = JSON.parse(base.data_json);
    if (this.effectiveAlways(String(base.slug), String(base.uid), tms, this.alwaysOverrides(db))) return;
    // 未保存の地図は'slug:{slug}'を仮キーに置く(初回保存時にuidキーへ引き継がれる)
    const mapKey = this.resolveVisibilityMapKey(db, mapRef);
    db.prepare(
      `INSERT OR REPLACE INTO map_base_map_visibility (map_uid, base_map_uid, enabled, updated_at)
       VALUES (?, ?, ?, datetime('now'))`
    ).run(mapKey, base.uid, enabled ? 1 : 0);
  }

  // ベースマップ位置合わせのシフト値の編集環境永続化。
  // map_base_map_visibility の完全相似形（粒度 (map_uid, base_map_uid)・即時書込・Save/undo 非対象・
  // uid 正準・暫定キー slug:{slug}・adopt/sweep/削除随伴）。行が無いベースマップは「未計測 = 0 扱い」で、
  // 0,0 は行 DELETE で表現する（メモリ側 effectiveShiftOf の「未登録 = 0」と表現を一致させる）
  async getBaseMapShiftsOfMapID(
    mapRef: string,
  ): Promise<Array<{ baseMapUid: string; mapID: string; x: number; y: number }>> {
    const db = await this.getDb();
    const mapKey = this.resolveVisibilityMapKey(db, mapRef);
    const rows = db
      .prepare(
        `SELECT s.base_map_uid, b.slug, s.shift_x, s.shift_y
         FROM map_base_map_shift s
         JOIN base_maps b ON b.uid = s.base_map_uid
         WHERE s.map_uid = ?`
      )
      .all(mapKey) as any[];
    return rows.map((row) => ({
      baseMapUid: String(row.base_map_uid),
      mapID: String(row.slug),
      x: Number(row.shift_x),
      y: Number(row.shift_y),
    }));
  }

  async setBaseMapShiftForMapID(mapRef: string, baseMapRef: string, x: number, y: number): Promise<void> {
    const db = await this.getDb();
    const base = this.findBaseMapByRef(db, baseMapRef);
    if (!base) {
      console.warn(`[SqliteDataService] setBaseMapShiftForMapID: unknown base map ${baseMapRef}`);
      return;
    }
    // 未保存の地図は'slug:{slug}'を仮キーに置く(初回保存時にuidキーへ引き継がれる)
    const mapKey = this.resolveVisibilityMapKey(db, mapRef);
    if (x === 0 && y === 0) {
      db.prepare('DELETE FROM map_base_map_shift WHERE map_uid = ? AND base_map_uid = ?').run(mapKey, base.uid);
      return;
    }
    db.prepare(
      `INSERT OR REPLACE INTO map_base_map_shift (map_uid, base_map_uid, shift_x, shift_y, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))`
    ).run(mapKey, base.uid, x, y);
  }

  // 参考情報（地図の編集の地理の面に重ねる、読むだけのデータ）。編集環境の持ち物で、地図の文書・履歴・書き出しには入らない。
  // 保存済みの地図にだけ書く（未保存の地図の分は画面が持ち、最初の保存の後に書く）。写しの本体は重いので表を分ける
  async listMapReferences(mapUid: string): Promise<any[]> {
    const db = await this.getDb();
    return (db.prepare('SELECT spec_json FROM map_reference_data WHERE map_uid = ? ORDER BY sort_order').all(mapUid) as any[])
      .map((row) => JSON.parse(row.spec_json));
  }

  async getMapReferenceSnapshot(mapUid: string, refId: string): Promise<any | null> {
    const db = await this.getDb();
    const row = db.prepare('SELECT data_json FROM map_reference_snapshots WHERE map_uid = ? AND ref_id = ?').get(mapUid, refId) as any;
    return row ? JSON.parse(row.data_json) : null;
  }

  /** 1 件を書く。`snapshotJson` を省くと、写しは今のまま。保存済みの地図でなければ書かない */
  async putMapReference(mapUid: string, spec: { id: string }, sortOrder: number, snapshotJson?: string): Promise<boolean> {
    const db = await this.getDb();
    if (!db.prepare('SELECT 1 FROM maps WHERE uid = ?').get(mapUid)) return false;
    this.withTransaction(db, () => {
      db.prepare('INSERT OR REPLACE INTO map_reference_data (map_uid, ref_id, sort_order, spec_json) VALUES (?, ?, ?, ?)')
        .run(mapUid, spec.id, sortOrder, JSON.stringify(spec));
      if (snapshotJson !== undefined) {
        db.prepare('INSERT OR REPLACE INTO map_reference_snapshots (map_uid, ref_id, data_json) VALUES (?, ?, ?)').run(mapUid, spec.id, snapshotJson);
      }
    });
    return true;
  }

  async removeMapReference(mapUid: string, refId: string): Promise<void> {
    const db = await this.getDb();
    this.withTransaction(db, () => {
      db.prepare('DELETE FROM map_reference_data WHERE map_uid = ? AND ref_id = ?').run(mapUid, refId);
      db.prepare('DELETE FROM map_reference_snapshots WHERE map_uid = ? AND ref_id = ?').run(mapUid, refId);
    });
  }

  async listBaseMaps(): Promise<BaseMapCatalogItem[]> {
    const db = await this.getDb();
    const overrides = this.alwaysOverrides(db);
    const rows = db
      .prepare(`
        SELECT uid, slug, scope, data_json, revision
        FROM base_maps
        ORDER BY CASE scope WHEN 'builtin' THEN 0 ELSE 1 END, sort_order, slug
      `)
      .all() as any[];
    return rows.map((row: any) => {
      const data = JSON.parse(row.data_json);
      return {
        uid: String(row.uid),
        mapID: String(row.slug),
        scope: row.scope,
        data,
        revision: Number(row.revision),
        alwaysVisible: this.effectiveAlways(String(row.slug), String(row.uid), data, overrides),
        alwaysLocked: FORCED_ALWAYS_BASE_MAP_IDS.has(String(row.slug)),
      };
    });
  }

  // アプリのエクスポート等でuid→slugを解決するための単一読み (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
  async findBaseMapByUid(uid: string): Promise<{ uid: string; slug: string; scope: BaseMapScope; data: any } | null> {
    const db = await this.getDb();
    const row = db
      .prepare('SELECT uid, slug, scope, data_json FROM base_maps WHERE uid = ?')
      .get(uid) as any;
    if (!row) return null;
    return { uid: String(row.uid), slug: String(row.slug), scope: row.scope, data: JSON.parse(row.data_json) };
  }

  async setBaseMapAlways(baseMapRef: string, always: boolean): Promise<void> {
    const db = await this.getDb();
    const base = this.findBaseMapByRef(db, baseMapRef);
    if (!base) throw new Error(`Unknown base map: ${baseMapRef}`);
    if (FORCED_ALWAYS_BASE_MAP_IDS.has(String(base.slug))) {
      throw new Error(`Base map cannot be removed from always-visible: ${String(base.slug)}`);
    }
    db.prepare(
      `INSERT OR REPLACE INTO base_map_always (base_map_uid, always_visible, updated_at)
       VALUES (?, ?, datetime('now'))`
    ).run(base.uid, always ? 1 : 0);
  }

  // uid正準のベースマップ保存 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり):
  // payload.uid あり=既存ユーザーベースマップの更新。slug変更は同一uidのslug付け替えで、
  // 表示設定(map_base_map_visibility)/常時表示設定(base_map_always)はuidキーのため付け替え不要。
  // payload.uid なし=新規作成(uid採番)。slug衝突(ビルトイン/Maplat地図/アプリ含む
  // グローバルnamespace)はregisterAsset/renameAssetSlugが拒否する。
  // 楽観ロック(expectedRevision)は導入しない: ベースマップは小さな設定オブジェクトで
  // 編集UIも単一モーダルのため last-write-wins で足りる(revisionカウンタ自体は更新毎に
  // 進めており、必要になれば maps/apps と同じ方式を後付けできる)
  // 戻り値へ thumbnail（永続化された実効値）を含める。新規作成では下の
  // relocateBaseMapIcon / inheritMercThumbnail が thumbnail を uid 名へ書き換えるため、
  // 呼び出し元（renderer）が payload の値を持ち続けると、そこから導く 512px パスが実体を失う。
  async saveUserBaseMap(payload: BaseMapSavePayload): Promise<{ uid: string; revision: number; thumbnail?: string }> {
    const slug = String(payload?.slug ?? '').trim();
    if (!slug) throw new Error('slug is required');
    const tms = payload?.tms ?? {};
    const db = await this.getDb();
    // create=true は新規作成の明示合図(b): uid を preset として新規経路へ回す。
    // create なし/false は従来の uid 有無 dispatch(update 経路の NotFound throw 不変)
    const requestedCreate = payload?.create === true;
    if (!requestedCreate && payload?.uid != null && String(payload.uid).trim() !== '') {
      const uid = String(payload.uid);
      // (a′): 旧名の thumbnail を、内容が同じ uid 名の対へ付け替える（複製・移動はしない）。
      // fs の確認とハッシュはトランザクション（同期のコールバック）の外で、その前に行う
      const effectiveThumbnail = await this.resolveBaseMapThumbnailRepoint(uid, tms?.thumbnail);
      // 現在値の読み取りも同一トランザクション内で行う(BEGIN IMMEDIATEで書き込みロックを
      // 先頭取得するため、並走する書き込みと交錯して返却revisionがずれることがない)
      return this.withTransaction(db, () => {
        const existing = db
          .prepare(`SELECT uid, slug, revision, data_json FROM base_maps WHERE uid = ? AND scope = 'user'`)
          .get(uid) as any;
        if (!existing) throw new Error(`Unknown user base map: ${uid}`);
        const existingData = JSON.parse(existing.data_json);
        if (lacksRequiredAttribution(tms) && !lacksRequiredAttribution(existingData)) {
          throw new Error('mapmodel.image_copyright');
        }
        const currentRevision = Number(existing.revision);
        if (payload.expectedRevision != null && currentRevision !== payload.expectedRevision) {
          throw new RevisionConflictError(currentRevision);
        }
        if (String(existing.slug) !== slug) {
          this.promoteSlugWithin(db, slug, uid); // 改名先slugのpromote
          this.renameAssetSlug(db, 'base_map', uid, slug);
        }
        db.prepare(
          `UPDATE base_maps SET slug = ?, data_json = ?, revision = revision + 1, updated_at = datetime('now') WHERE uid = ?`
        ).run(slug, JSON.stringify({ ...tms, thumbnail: effectiveThumbnail, mapID: slug }), uid);
        // 付け替えた値を返す（画面が旧名を持ち続けると、そこから導く 512px パスがずれる。上のコメントと同じ理由）
        return {
          uid,
          revision: currentRevision + 1,
          thumbnail: typeof effectiveThumbnail === 'string' ? effectiveThumbnail : undefined,
        };
      });
    }

    const next = db
      .prepare(`SELECT COALESCE(MAX(sort_order) + 1, 0) AS next_order FROM base_maps WHERE scope = 'user'`)
      .get() as any;
    const sortOrder = Number(next.next_order);
    // preset uid: create=true で uid 指定があれば事前採番 uid を採用(UUID 形状のみ)
    const presetUid = requestedCreate && payload?.uid != null && String(payload.uid).trim() !== ''
      ? String(payload.uid)
      : undefined;
    if (presetUid != null && !UUID_PATTERN.test(presetUid)) throw new Error('uid must be a UUID');
    const uid = presetUid ?? generateUid();
    const data: any = { ...tms, mapID: slug };
    if (lacksRequiredAttribution(data)) throw new Error('mapmodel.image_copyright');
    this.withTransaction(db, () => {
      this.promoteSlugWithin(db, slug, uid);
      this.registerAsset(db, 'base_map', uid, slug);
      db.prepare(
        `INSERT INTO base_maps (uid, slug, scope, sort_order, data_json, revision, updated_at)
         VALUES (?, ?, 'user', ?, ?, 1, datetime('now'))`
      ).run(uid, slug, sortOrder, JSON.stringify(data));
    });
    // 新規作成時、別名のアイコン（複製元・旧暫定名）を uid 名へコピーする。
    // 行コミット後に行い、作成失敗時の不要なコピーを避ける。
    // コピー失敗時は元参照を維持する。元ファイルは成功時も削除しない（#148）。
    const relocated = await this.relocateBaseMapIcon(uid, typeof tms?.thumbnail === 'string' ? tms.thumbnail : '');
    // 実装レビュー round3 M-6: merc マスタ新規作成でサムネイル未指定なら、元地図
    // (sourceMapUid) のサムネイルを own uid 名へ複製し既定値とする。relocate と同じ理由
    // (作成失敗時の参照切れ防止) で行コミット後に行う。ユーザーは BaseMapEdit.vue の
    // 既存編集フォームで差し替え可能
    const hasExplicitThumbnail = typeof tms?.thumbnail === 'string' && tms.thumbnail !== '';
    const inheritedThumb = (!hasExplicitThumbnail && data.kind === 'merc' && typeof data.sourceMapUid === 'string')
      ? await this.inheritMercThumbnail(uid, data.sourceMapUid)
      : null;
    const thumbUpdate = relocated ?? inheritedThumb;
    let revision = 1;
    if (thumbUpdate) {
      data.thumbnail = thumbUpdate;
      // revisionカウンタは更新毎に進める、の不変条件を保つ(付け替え/継承も1回の内容更新)
      db.prepare(`UPDATE base_maps SET data_json = ?, revision = revision + 1, updated_at = datetime('now') WHERE uid = ?`)
        .run(JSON.stringify(data), uid);
      revision = 2;
    }
    return { uid, revision, thumbnail: typeof data.thumbnail === 'string' ? data.thumbnail : undefined };
  }

  // 取り込みの取り消し用: ユーザーのベースマップの定義を、保存の検査（帰属表記・サムネイルの付け替えなど）を通さずに書き戻す。
  // 上書きの前に読んだ定義をそのまま戻すだけの経路で、利用者の入力の保存には使わない。revision は進める（更新毎に進める不変条件）
  async restoreUserBaseMapData(uid: string, data: unknown): Promise<void> {
    const db = await this.getDb();
    this.withTransaction(db, () => {
      db.prepare(
        `UPDATE base_maps SET data_json = ?, revision = revision + 1, updated_at = datetime('now') WHERE uid = ? AND scope = 'user'`
      ).run(JSON.stringify(data), uid);
    });
  }

  // (a′)・更新経路で、渡された thumbnail が旧名（tmbs/{uid でないキー}.{ext}）のとき、
  // 次のすべてを満たせば uid 名（thumb52PathFor(uid, 同じ拡張子)）へ付け替える。ファイルの複製・移動はしない。
  //   1. uid 名の 52px が実在する
  //   2. 旧名の 52px が実在するなら、内容（SHA-256）が uid 名と一致する（移行前の下書きで置換した
  //      利用者の新しい画像を、移行が作った古い複製で置き換えない。旧名が無い＝参照が既に切れているなら 1 だけでよい）
  //   3. 旧名の 512px が実在するなら uid 名の 512px も実在し、内容が一致する
  // 1 つでも満たさなければ渡された値のまま（失われるものは無い）。512px のパスは thumb512PathFor で導く。
  private async resolveBaseMapThumbnailRepoint(uid: string, thumbnail: unknown): Promise<unknown> {
    if (typeof thumbnail !== 'string') return thumbnail;
    const match = thumbnail.match(/^tmbs\/([^/]+)\.([A-Za-z0-9]+)$/);
    if (!match || match[1] === uid) return thumbnail;
    const { saveFolder } = this.folders;
    if (!saveFolder) return thumbnail;
    const new52 = thumb52PathFor(uid, match[2]);
    const at = (rel: string) => path.join(saveFolder, rel);
    try {
      if (!(await fs.pathExists(at(new52)))) return thumbnail;
      if ((await fs.pathExists(at(thumbnail))) && !(await sameContent(at(thumbnail), at(new52)))) return thumbnail;
      const old512 = thumb512PathFor(thumbnail);
      const new512 = thumb512PathFor(new52);
      if (old512 && (await fs.pathExists(at(old512)))) {
        if (!new512 || !(await fs.pathExists(at(new512)))) return thumbnail;
        if (!(await sameContent(at(old512), at(new512)))) return thumbnail;
      }
      return new52;
    } catch (e: any) {
      console.warn(`[SqliteDataService] base map thumbnail repoint check failed: ${thumbnail} (${e?.message ?? e})`);
      return thumbnail;
    }
  }

  // #148: thumbnail は複製元の保存済み画像も指すため、暫定名と仮定して移動しない。
  // 元の対を残し、存在する両サイズのコピーを確認した後だけ参照を切り替える。
  // 途中失敗時は元参照を維持する。部分コピーは消さず、同一内容なら再試行で再利用する。
  // DB の参照更新失敗・プロセス中断でも元参照は有効（未参照コピーの掃除は別責務）。
  private async relocateBaseMapIcon(uid: string, thumbnail: string): Promise<string | null> {
    const match = thumbnail.match(/^tmbs\/([^/]+)\.([A-Za-z0-9]+)$/);
    if (!match || match[1] === uid) return null;
    const { saveFolder } = this.folders;
    const newRel = thumb52PathFor(uid, match[2]);
    const at = (rel: string) => path.join(saveFolder, rel);
    try {
      if (!(await fs.pathExists(at(thumbnail)))) return null;
      const oldLarge = thumb512PathFor(thumbnail);
      const newLarge = thumb512PathFor(newRel);
      const pairs: [string, string][] = [];
      if (oldLarge && newLarge) {
        if (await fs.pathExists(at(oldLarge))) {
          pairs.push([oldLarge, newLarge]);
        } else if (await fs.pathExists(at(newLarge))) {
          // 元に無い 512px と、宛先に残る別の画像を組み合わせない。
          return null;
        }
      }
      pairs.push([thumbnail, newRel]);
      for (const [from, to] of pairs) {
        const copied = await copyVerified(at(from), at(to));
        if (!copied.ok) throw new Error(copied.detail);
      }
      // 新規コピーも SHA-256 で確認する（copyVerified 自体の新規検証はサイズのみ）。
      for (const [from, to] of pairs) {
        if (!(await sameContent(at(from), at(to)))) throw new Error(`content mismatch: ${from} -> ${to}`);
      }
      return newRel;
    } catch (e: any) {
      console.warn(`[SqliteDataService] base map icon copy failed: ${thumbnail} -> ${newRel} (${e?.message ?? e})`);
      return null;
    }
  }

  // 実装レビュー round3 M-6: merc マスタの既定サムネイル継承。
  // 元地図の 52px/512px サムネイルを own uid 名へ複製する
  // (複製元＝元地図のファイルは残す必要があるため copy)。
  // 52px 実体が無ければ null(呼出元は payload の thumbnail をそのまま使う)。512px は任意(無くても52pxのみ複製する)
  private async inheritMercThumbnail(uid: string, sourceMapUid: string): Promise<string | null> {
    const { saveFolder } = this.folders;
    // sourceMapUid は ZIP の取り込みなど外から来る値になり得る。uid の形（英数・-・_）でなければ、保存フォルダの外を読まないよう何もしない
    if (!/^[A-Za-z0-9_-]+$/.test(sourceMapUid)) return null;
    const src52 = path.join(saveFolder, 'tmbs', `${sourceMapUid}.jpg`);
    if (!(await fs.pathExists(src52))) return null;
    try {
      const dest52 = path.join(saveFolder, 'tmbs', `${uid}.jpg`);
      await fs.copy(src52, dest52, { overwrite: false });
      const rel512From = thumb512PathFor(thumb52PathFor(sourceMapUid, 'jpg'));
      const rel512To = thumb512PathFor(thumb52PathFor(uid, 'jpg'));
      if (rel512From && rel512To) {
        const src512 = path.join(saveFolder, rel512From);
        if (await fs.pathExists(src512)) {
          await fs.copy(src512, path.join(saveFolder, rel512To), { overwrite: false });
        }
      }
      return `tmbs/${uid}.jpg`;
    } catch (e: any) {
      console.warn(`[SqliteDataService] merc thumbnail inheritance failed: ${sourceMapUid} -> ${uid} (${e?.message ?? e})`);
      return null;
    }
  }

  async deleteUserBaseMap(baseMapRef: string): Promise<void> {
    const db = await this.getDb();
    const existing = this.findBaseMapByRef(db, baseMapRef, 'user');
    if (!existing) return;
    this.withTransaction(db, () => {
      this.deleteBaseMapRow(db, String(existing.uid));
    });
    // (メルカトルタイルは元の地図ではなく出力先のベースマップ自身の uid が持つ決まり): DB delete 成功後、merc タイルを best-effort 削除する。
    // MapDeleteTrashService と同型のパターン（rollback しない・個別 try/catch + console.warn）。
    // 元地図（sourceMapUid の参照先）の削除ではこのステップは発火しない（ベースマップ削除専用）。
    let data: any;
    try {
      data = existing.data_json ? JSON.parse(String(existing.data_json)) : null;
    } catch {
      data = null;
    }
    if (data && data.kind === 'merc') {
      const mercDir = path.join(this.folders.saveFolder, 'merc', String(existing.uid));
      try {
        if (await fs.pathExists(mercDir)) await fs.remove(mercDir);
      } catch (e: any) {
        console.warn(`[SqliteDataService] failed to remove merc tile dir: ${mercDir}`, e);
      }
    }
  }

  private deleteBaseMapRow(db: DatabaseSync, uid: string): void {
    db.prepare('DELETE FROM base_maps WHERE uid = ?').run(uid);
    db.prepare('DELETE FROM asset_registry WHERE uid = ?').run(uid);
    db.prepare('DELETE FROM map_base_map_visibility WHERE base_map_uid = ?').run(uid);
    db.prepare('DELETE FROM base_map_always WHERE base_map_uid = ?').run(uid);
    // シフト値の編集環境行も随伴削除する（恒久指示: 同一関数へ並置）
    db.prepare('DELETE FROM map_base_map_shift WHERE base_map_uid = ?').run(uid);
  }

  // --- migration internals ---

  // ビルトインベースマップは起動ごとに builtin_base_maps.json(正本: KTGISカタログ)から再シードする。
  // カタログとの同一性は data_json.builtinId(カタログID、slugとは独立)で判定して uid を維持し、
  // 新規のみuid採番+registry登録する(シードはレガシー取込より先に走るため、
  // ビルトインは常にclean slugを確保する)。data_json.mapID は常に slug と一致させる。
  // slugがサフィックスされた行(カタログIDをユーザー資産が先取りしていた場合)も
  // builtinId で再マッチできるため、再起動で uid/slug が揺れない
  private applyBuiltinBaseMapSeed(db: DatabaseSync): void {
    this.withTransaction(db, () => {
      const list = maybeJsonArray(builtinBaseMaps);
      // 後方互換: builtinId キー導入前に書かれた行(mapID=カタログIDのまま)にもフォールバックで
      // マッチさせる。マッチ後の update で builtinId が付与され、以後は正規経路になる
      const findByBuiltinId = db.prepare(
        `SELECT uid, slug FROM base_maps
         WHERE scope = 'builtin'
           AND (json_extract(data_json, '$.builtinId') = ?
                OR (json_extract(data_json, '$.builtinId') IS NULL
                    AND json_extract(data_json, '$.mapID') = ?))`
      );
      const update = db.prepare(
        `UPDATE base_maps SET sort_order = ?, data_json = ?, updated_at = datetime('now') WHERE uid = ?`
      );
      const insert = db.prepare(
        `INSERT INTO base_maps (uid, slug, scope, sort_order, data_json, revision, updated_at)
         VALUES (?, ?, 'builtin', ?, ?, 1, datetime('now'))`
      );
      // 今回のシードで維持/作成した行のuid。カタログから外れた行の判定に使う
      const seededUids = new Set<string>();
      for (let index = 0; index < list.length; index++) {
        const tms = list[index];
        const builtinId = String(tms?.mapID ?? '');
        if (!builtinId) continue;
        const existing = findByBuiltinId.get(builtinId, builtinId) as any;
        if (existing) {
          // 既存行は data_json.mapID = slug / builtinId = カタログID の不変条件を保って内容を更新する
          update.run(index, JSON.stringify({ ...tms, mapID: String(existing.slug), builtinId }), existing.uid);
          seededUids.add(String(existing.uid));
          continue;
        }
        const uid = generateUid();
        // 通常はclean slug=ビルトインID。万一先取りされていた場合のみサフィックスで回避する
        // (その場合も builtinId により次回以降の再シードで同一行に再マッチする)
        const slug = resolveSlugCollision(builtinId, (s) => this.slugTaken(db, s));
        this.registerAsset(db, 'base_map', uid, slug);
        insert.run(uid, slug, index, JSON.stringify({ ...tms, mapID: slug, builtinId }));
        seededUids.add(uid);
      }
      // カタログから外れたビルトインは行・registry・関連設定ごと削除する
      const staleRows = db
        .prepare(`SELECT uid FROM base_maps WHERE scope = 'builtin'`)
        .all() as any[];
      for (const row of staleRows) {
        if (!seededUids.has(String(row.uid))) {
          this.deleteBaseMapRow(db, String(row.uid));
        }
      }
    });
  }

  // nedb.db(または退避済み _nedb.db)のMaplat地図ドキュメントを読み込む
  private async loadLegacyMapDocs(): Promise<any[]> {
    const nedbFile = await this.resolveLegacyPath(this.folders.nedbFile, this.folders.retiredNedbFile);
    if (!nedbFile) return [];
    const store = new Datastore({ filename: nedbFile, autoload: true });
    return await new Promise<any[]>((resolve, reject) => {
      store.find({}).sort({ _id: 1 }).exec((err: any, documents: any[]) => {
        if (err) reject(err);
        else resolve(documents);
      });
    });
  }

  // レガシー地図の取込(資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): uid採番 + slug=旧_id(衝突時サフィックス→report記録)。
  // 戻り値は 旧ID→uid の対応(表示設定の解決とtiles/tmbsリネームに使う)
  private importLegacyMaps(db: DatabaseSync, docs: any[], report: MigrationReport): Map<string, string> {
    const mapIdToUid = new Map<string, string>();
    const insert = db.prepare(
      `INSERT INTO maps (uid, slug, data_json, revision, updated_at)
       VALUES (?, ?, ?, 1, datetime('now'))`
    );
    for (const doc of docs) {
      if (!doc?._id) continue;
      const oldId = String(doc._id);
      if (mapIdToUid.has(oldId)) continue;
      const slug = resolveSlugCollision(oldId, (s) => this.slugTaken(db, s));
      if (slug !== oldId) report.renamedSlugs.push({ kind: 'map', from: oldId, to: slug });
      const uid = generateUid();
      this.registerAsset(db, 'map', uid, slug);
      // 取込は他のすべての書き込みと同じ唯一の正規化点 normalizeMapDocument を通る。
      // ∴ 行は **insert の瞬間から** 1.0.0 の凍結形であり、中間形は DB に一度も現れない
      // (取込側に写像を二重実装するのではなく、既存の 1 点を素通りするのをやめただけである)
      insert.run(uid, slug, JSON.stringify(normalizeMapDocument(doc)));
      mapIdToUid.set(oldId, uid);
    }
    return mapIdToUid;
  }

  // tiles/tmbs の内部ファイル名を uid へ揃える(資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。DBコミット後に実行し、
  // 個々の失敗は移行を止めず report.warnings に記録する
  private async renameLegacyMapFiles(mapIdToUid: Map<string, string>, report: MigrationReport): Promise<void> {
    const { saveFolder } = this.folders;
    const moveIfExists = async (fromRel: string, toRel: string) => {
      const from = path.join(saveFolder, fromRel);
      const to = path.join(saveFolder, toRel);
      try {
        if (!(await fs.pathExists(from))) return;
        if (await fs.pathExists(to)) {
          report.warnings.push(`rename skipped (destination exists): ${fromRel} -> ${toRel}`);
          return;
        }
        await fs.move(from, to, { overwrite: false });
        report.renamedFiles.push({ from: fromRel, to: toRel });
      } catch (e: any) {
        report.warnings.push(`rename failed: ${fromRel} -> ${toRel} (${e?.message ?? e})`);
      }
    };
    for (const [oldId, uid] of mapIdToUid) {
      // サムネイル正本は tmbs/{id}.jpg だが、取り込み元によっては png/jpeg もありうる
      for (const ext of ['jpg', 'jpeg', 'png']) {
        await moveIfExists(`tmbs/${oldId}.${ext}`, `tmbs/${uid}.${ext}`);
      }
      await moveIfExists(`tiles/${oldId}`, `tiles/${uid}`);
    }
  }

  // settings(または退避済み _settings)配下のユーザーベースマップ/個別地図の表示設定を読み込む
  // electron-store tmsList（conf 自動書き込みの残骸）の読み込みは撤去。
  // ユーザーデータは {saveFolder}/settings/tmsList.json のみが正規経路（正規データ 3 層）
  private async loadLegacyBaseMapInputs(): Promise<{
    userLists: any[][];
    visibilityEntries: Array<{ mapID: string; baseMapId: string; enabled: boolean }>;
  }> {
    const settingsDir = await this.resolveLegacyPath(this.folders.settingsDir, this.folders.retiredSettingsDir);

    const userLists: any[][] = [];
    const visibilityEntries: Array<{ mapID: string; baseMapId: string; enabled: boolean }> = [];
    if (settingsDir) {
      const userTmsListPath = path.join(settingsDir, 'tmsList.json');
      if (await fs.pathExists(userTmsListPath)) {
        userLists.push(maybeJsonArray(await fs.readJson(userTmsListPath)));
      }
      const files = await fs.readdir(settingsDir);
      for (const file of files) {
        const mapID = safeMapIDFromSpecificFile(file);
        if (!mapID) continue;
        const fileData = await fs.readJson(path.join(settingsDir, file));
        if (!fileData || typeof fileData !== 'object' || Array.isArray(fileData)) continue;
        for (const [baseMapId, enabled] of Object.entries(fileData)) {
          visibilityEntries.push({ mapID, baseMapId, enabled: Boolean(enabled) });
        }
      }
    }
    return { userLists, visibilityEntries };
  }

  // レガシーのユーザーベースマップ/表示設定の取込(資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり):
  // ベースマップはuid採番 + slug=旧ID(衝突時サフィックス→report記録)。
  // 表示設定は旧IDを地図uid/ベースマップuidへ解決し、どちらかが不明なら警告して読み飛ばす
  private importLegacyBaseMaps(
    db: DatabaseSync,
    inputs: { userLists: any[][]; visibilityEntries: Array<{ mapID: string; baseMapId: string; enabled: boolean }> },
    mapIdToUid: Map<string, string>,
    report: MigrationReport,
  ): void {
    const { userLists, visibilityEntries } = inputs;
    if (userLists.length === 0 && visibilityEntries.length === 0) return;

    const baseIdToUid = new Map<string, string>();
    const next = db
      .prepare(`SELECT COALESCE(MAX(sort_order) + 1, 0) AS next_order FROM base_maps WHERE scope = 'user'`)
      .get() as any;
    let sortOrder = Number(next.next_order);
    const insert = db.prepare(
      `INSERT INTO base_maps (uid, slug, scope, sort_order, data_json, revision, updated_at)
       VALUES (?, ?, 'user', ?, ?, 1, datetime('now'))`
    );
    const update = db.prepare(
      `UPDATE base_maps SET data_json = ?, updated_at = datetime('now') WHERE uid = ?`
    );
    for (const list of userLists) {
      for (const tms of list) {
        const oldId = String(tms?.mapID ?? '');
        if (!oldId) continue;
        const known = baseIdToUid.get(oldId);
        if (known) {
          // 複数入力(settings/tmsList.json 内の重複等)に同一IDがある場合は後勝ちで内容更新。
          // update 経路も insert と同じ正規化を通す(片方だけ通すと重複入力のときだけ
          // 1.0.0 の形でない行が残る)
          const knownSlug = (db.prepare('SELECT slug FROM base_maps WHERE uid = ?').get(known) as any)?.slug;
          update.run(
            JSON.stringify(normalizeLegacyBaseMapDocument({ ...tms, mapID: knownSlug }, { scope: 'user' })),
            known,
          );
          continue;
        }
        const slug = resolveSlugCollision(oldId, (s) => this.slugTaken(db, s));
        if (slug !== oldId) report.renamedSlugs.push({ kind: 'base_map', from: oldId, to: slug });
        const uid = generateUid();
        this.registerAsset(db, 'base_map', uid, slug);
        // 0.7.0 の生の tms オブジェクトではなく、1.0.0 の形(lang / label を持つ)で insert する。
        // 以前は raw のまま書き、後段 applyBaseMapLanguageMigration が書き直していた
        insert.run(
          uid,
          slug,
          sortOrder++,
          JSON.stringify(normalizeLegacyBaseMapDocument({ ...tms, mapID: slug }, { scope: 'user' })),
        );
        baseIdToUid.set(oldId, uid);
      }
    }

    const insertVisibility = db.prepare(
      `INSERT OR REPLACE INTO map_base_map_visibility (map_uid, base_map_uid, enabled, updated_at)
       VALUES (?, ?, ?, datetime('now'))`
    );
    for (const entry of visibilityEntries) {
      const mapUid = mapIdToUid.get(entry.mapID)
        ?? (db.prepare('SELECT uid FROM maps WHERE slug = ?').get(entry.mapID) as any)?.uid;
      // ベースマップは旧ID優先(取込時サフィックスの影響を受けない)、次にslug(ビルトイン等)
      const baseUid = baseIdToUid.get(entry.baseMapId)
        ?? (this.findBaseMapBySlug(db, entry.baseMapId)?.uid as string | undefined);
      if (!mapUid || !baseUid) {
        const warning =
          `legacy visibility skipped (unknown ${!mapUid ? 'map' : 'base map'}): ` +
          `${entry.mapID} / ${entry.baseMapId}`;
        report.warnings.push(warning);
        console.warn(`[SqliteDataService] ${warning}`);
        continue;
      }
      insertVisibility.run(String(mapUid), String(baseUid), entry.enabled ? 1 : 0);
    }
  }

  // 先行のDuckDB移行が退避名(_nedb.db/_settings)へリネーム済みの場合があるため両方を受け付ける
  private async resolveLegacyPath(livePath: string, retiredPath: string): Promise<string | null> {
    if (await fs.pathExists(livePath)) return livePath;
    if (await fs.pathExists(retiredPath)) return retiredPath;
    return null;
  }

  private async hasLegacyMigrationInputs(): Promise<boolean> {
    const { nedbFile, retiredNedbFile, settingsDir, retiredSettingsDir } = this.folders;
    if (await fs.pathExists(nedbFile)) return true;
    if (await fs.pathExists(retiredNedbFile)) return true;
    const dir = (await fs.pathExists(settingsDir))
      ? settingsDir
      : (await fs.pathExists(retiredSettingsDir))
        ? retiredSettingsDir
        : null;
    if (!dir) return false;
    const files = await fs.readdir(dir);
    return files.some((file) => file === 'tmsList.json' || safeMapIDFromSpecificFile(file) != null);
  }

  // Legacy Data Retirement: 消費済み入力を _ 接頭辞名へリネーム退避する(削除はしない)
  private async retireLegacyDataFiles(): Promise<void> {
    const { nedbFile, retiredNedbFile, settingsDir, retiredSettingsDir } = this.folders;
    await this.renameIfExists(nedbFile, retiredNedbFile);
    await this.renameIfExists(settingsDir, retiredSettingsDir);
  }

  private async renameIfExists(from: string, preferredTo: string): Promise<void> {
    if (!(await fs.pathExists(from))) return;
    let to = preferredTo;
    let suffix = 1;
    while (await fs.pathExists(to)) {
      const parsed = path.parse(preferredTo);
      to = path.join(parsed.dir, `${parsed.name}.${suffix}${parsed.ext}`);
      suffix++;
    }
    await fs.move(from, to, { overwrite: false });
  }
}

export default new SqliteDataService();
