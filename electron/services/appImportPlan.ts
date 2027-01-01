// アプリの ZIP（アプリの書き出しが作る規定配置の ZIP）の取り込みで使う、electron に依存しない部品。
//
// - アプリ JSON（apps/<appID>.json。Viewer 向けの交換形）を読み、参照（地図・ベースマップ・POI・スプラッシュ）を取り出す
// - 参照の解決結果から、Editor のアプリ文書を組み立てる（書き出しの composeAppJson / composeViewerSource の逆向き）
//
// 書き出しは Viewer 向けの形なので、Editor だけが持つ値（API キー・PWA の細かい設定・キーワード・対象範囲など）は
// ZIP に入っていない。取り込みで復元するのは、ZIP に載っている値だけである（足りない値は Editor の既定）。
// index.html にだけ書かれる Viewer の設定・サイト URL・MapLibre の版は、書き出しの形を読み戻す（exportedViewerOption.ts）。
// このファイルは electron・DB を import しない（smoke が node から直接 import できる）。
import { readAppAbout, restoreAboutImages, type AppAbout } from '../../src/utils/appAbout';
import { normalizeLangResource, type LangResource } from '../../src/utils/langResource';
import { defaultAppHttpSettings } from '../../src/utils/appHttpSettings';
import { normalizeEnvelopeRing } from '../../src/utils/envelopeShape';
import { ZipImportError } from '../utils/zipImportGuard';
import type { ViewerSettingsReadback } from './exportedViewerOption';

/** Editor の slug に使える字種（assetIdentity の SLUG_PATTERN と同じ）。ZIP の中の名前をパスに使う前に必ず通す */
export const IMPORT_SLUG_PATTERN = /^[A-Za-z0-9_-]+$/;

/** 展開する entry の先頭。アプリの ZIP は Viewer 一式（index.html・JS など）も持つが、取り込みには使わない */
export const APP_ZIP_EXTRACT_PREFIXES = ['maps/', 'tiles/', 'tmbs/', 'merc/', 'img/'] as const;

const APP_JSON_ENTRY = /^apps\/([^/]+)\.json$/;

/** アプリ JSON の大きさの上限。書き出されるアプリ JSON は数 KB 〜 数百 KB（POI は外部ファイル）。実物の最大の数百倍 */
export const APP_JSON_MAX_BYTES = 32 * 1024 * 1024;

export interface AppZipMapRef {
  kind: 'map';
  /** ZIP の中の地図の名前（slug）。maps/<slug>.json・tiles/<slug>/ */
  slug: string;
  label?: unknown;
  iiifMetadata?: 'hidden' | 'all';
  noCache?: true;
}

export interface AppZipBaseMapRef {
  kind: 'basemap';
  slug: string;
  label?: unknown;
  noCache?: true;
  /** アプリ所有の上書き値（envelopeLngLats・mercatorXShift・mercatorYShift）だけ */
  overrides: Record<string, unknown>;
}

export type AppZipRef = AppZipMapRef | AppZipBaseMapRef;

export interface ParsedAppZip {
  /** apps/<appID>.json のファイル名から。Editor の slug 形式であること（検査済み） */
  appID: string;
  lang: string;
  appName: unknown;
  description: unknown;
  /** 「この地図について」。画像は ZIP の中の名前（imgs/…）のまま */
  about: AppAbout;
  refs: AppZipRef[];
  /** 利用範囲の輪が壊れていたため取り込まなかったソースの名前（slug）。取り込みの警告に出す */
  droppedEnvelopes: string[];
  /** Viewer 向けの地図の名前（slug）。ZIP の中の startFrom の値 */
  startFrom?: string;
  /** アプリ JSON の splash の値（img/ の中のファイル名）。img/ の外を指せない形のものだけ */
  splash?: string;
  homePosition?: [number, number];
  defaultZoom?: number;
  /** アプリ JSON の pois（外部参照 `{layer: 'pois/…geojson'}` を含む生の配列） */
  pois: unknown[];
}

function corrupt(reason: string): ZipImportError {
  return new ZipImportError('corrupt', `App package is malformed: ${reason}`);
}

/** ZIP の entry の名前（`apps/<appID>.json`）から appID を取り出す。形に合わなければ null */
export function appIdOfEntry(entryName: string): string | null {
  const match = APP_JSON_ENTRY.exec(entryName);
  return match ? match[1] : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * ベースマップの設定ファイル（maps/<slug>.json）から、マスタへ写してよい鍵。書き出し（composeBaseMapSettingFile）が出す鍵だけで、
 * 出さない鍵（sourceMapUid・coverageLngLats・builtinId・tileJsonSourceUrl など）は含まない。mapID は slug から入れ直す
 */
export const BASE_MAP_SETTING_FILE_KEYS: readonly string[] = [
  'lang', 'defaultLang', 'title', 'label', 'attr', 'dataAttr', 'licenseNote', 'dataLicenseNote',
  'createdAt', 'era', 'contributor', 'mapper', 'reference', 'description',
  'license', 'dataLicense', 'url', 'minZoom', 'maxZoom', 'thumbnail', 'maptype', 'style',
];

const BASE_MAP_OWNED_KEYS = ['envelopeLngLats', 'mercatorXShift', 'mercatorYShift'] as const;

/**
 * アプリ JSON を読む。形が合わなければ ZipImportError('corrupt')。
 * 名前（slug）はパスに使うので、Editor の slug 形式でないものは受け付けない。
 */
export function parseAppZipJson(json: unknown, appID: string): ParsedAppZip {
  if (!IMPORT_SLUG_PATTERN.test(appID)) throw corrupt('app ID is not a valid slug');
  if (!isRecord(json)) throw corrupt('app JSON is not an object');
  if (!Array.isArray(json.sources)) throw corrupt('app JSON has no sources');

  const refs: AppZipRef[] = [];
  const droppedEnvelopes: string[] = [];
  for (const raw of json.sources) {
    // 文字列の source は Viewer の組み込み（osm・gsi・gsi_ortho）。ベースマップの参照として扱う
    if (typeof raw === 'string') {
      if (!IMPORT_SLUG_PATTERN.test(raw)) throw corrupt('source name is not a valid slug');
      refs.push({ kind: 'basemap', slug: raw, overrides: {} });
      continue;
    }
    if (!isRecord(raw)) throw corrupt('source is neither a string nor an object');
    const mapID = raw.mapID;
    if (typeof mapID !== 'string' || !IMPORT_SLUG_PATTERN.test(mapID)) throw corrupt('source mapID is not a valid slug');
    const noCache = raw.noCache === true ? ({ noCache: true } as const) : {};
    // settingFile を持つものがベースマップ（書き出しは、ベースマップの定義を maps/<slug>.json に置き、参照だけを書く）。
    // 持たないものが Maplat の地図
    if (typeof raw.settingFile === 'string' && raw.maptype !== 'maplat') {
      const overrides: Record<string, unknown> = {};
      for (const key of BASE_MAP_OWNED_KEYS) {
        if (raw[key] === undefined) continue;
        if (key === 'envelopeLngLats') {
          // ZIP は信用できない入力。輪の形（頂点 3〜256・範囲内・閉じた輪は開く）を通ったものだけを取り込む
          const ring = normalizeEnvelopeRing(raw[key]);
          if (ring) overrides[key] = ring;
          else droppedEnvelopes.push(mapID);
          continue;
        }
        overrides[key] = raw[key];
      }
      refs.push({ kind: 'basemap', slug: mapID, overrides, ...(raw.label !== undefined ? { label: raw.label } : {}), ...noCache });
    } else {
      const iiifMetadata = raw.iiifMetadata === 'hidden' || raw.iiifMetadata === 'all' ? raw.iiifMetadata : undefined;
      refs.push({
        kind: 'map',
        slug: mapID,
        ...(raw.label !== undefined ? { label: raw.label } : {}),
        ...(iiifMetadata ? { iiifMetadata } : {}),
        ...noCache,
      });
    }
  }
  // 同じ名前の参照を 2 つ持つアプリは書き出しが作らない（名前が一意なため）。別物として扱うと取り込みが曖昧になる
  const seen = new Set<string>();
  for (const ref of refs) {
    const key = `${ref.kind}:${ref.slug}`;
    if (seen.has(key)) throw corrupt('the same source appears twice');
    seen.add(key);
  }

  const lang = typeof json.lang === 'string' && json.lang ? json.lang : 'ja';
  const splash = typeof json.splash === 'string' && json.splash
    // ファイル名だけを受け付けて、img/ の外を指せないようにする（書き出しの resolveSplashSource と同じ基準）
    // eslint-disable-next-line no-control-regex -- 制御文字を拒否する検査そのもの
    && !/[\\/\u0000-\u001f]/.test(json.splash) && json.splash !== '.' && json.splash !== '..'
    ? json.splash
    : undefined;
  const home = json.homePosition;
  const homePosition = Array.isArray(home) && home.length === 2 && isFiniteNumber(home[0]) && isFiniteNumber(home[1])
    ? ([home[0], home[1]] as [number, number])
    : undefined;
  return {
    appID,
    lang,
    appName: json.appName,
    description: json.description,
    about: readAppAbout(json.about, lang),
    refs,
    droppedEnvelopes,
    ...(typeof json.startFrom === 'string' ? { startFrom: json.startFrom } : {}),
    ...(splash ? { splash } : {}),
    ...(homePosition ? { homePosition } : {}),
    ...(isFiniteNumber(json.defaultZoom) ? { defaultZoom: json.defaultZoom } : {}),
    pois: Array.isArray(json.pois) ? json.pois : [],
  };
}

/** 参照の解決結果。map は地図の uid・slug、basemap はマスタの uid・slug・役割。null は解決できない（欠けている） */
export type ResolvedRef =
  | { kind: 'map'; uid: string; slug: string }
  | { kind: 'basemap'; uid: string; slug: string; role: 'base' | 'overlay'; builtin: boolean }
  | null;

function langRecord(value: unknown, lang: string): Record<string, string> {
  return normalizeLangResource(value as LangResource | undefined, lang);
}

/**
 * Editor のアプリ文書を組み立てる（アプリ JSON の逆向き）。
 *
 * - 解決できた参照は uid で持つ（Editor の保存形）。解決できなかった参照は、名前（slug）のまま残す。
 *   Editor は slug の参照を読み込み時に解くので、あとでその地図・ベースマップを足せば参照が元に戻る
 * - pois は呼び出し側が管理下の参照へ直した配列を渡す
 * - スプラッシュは、置き場に置いた新しい名前（UUID）を渡す
 */
export function composeImportedAppDocument(input: {
  parsed: ParsedAppZip;
  slug: string;
  resolved: readonly ResolvedRef[];
  pois: unknown[];
  splashName?: string;
  /** 本文の画像（imgs/…）→ 取り込んだ素材の UID */
  aboutImages?: ReadonlyMap<string, string>;
  pwaManifest: boolean;
  /** index.html から読み戻した Viewer の設定。読めなかったとき（null・省略）は Editor の既定にする */
  viewer?: ViewerSettingsReadback | null;
}): Record<string, unknown> {
  const { parsed, resolved } = input;
  const lang = parsed.lang;
  const sources = parsed.refs.map((ref, index) => {
    const target = resolved[index];
    const startFrom = parsed.startFrom === ref.slug;
    if (ref.kind === 'map') {
      const source: Record<string, unknown> = {
        sourceType: 'maplat',
        mapUid: target && target.kind === 'map' ? target.uid : ref.slug,
        mapSlug: ref.slug,
        role: 'maplat',
        startFrom,
      };
      if (target && target.kind === 'map') source.mapSlug = target.slug;
      if (ref.label !== undefined) source.label = langRecord(ref.label, lang);
      if (ref.iiifMetadata) source.iiifMetadata = ref.iiifMetadata;
      if (ref.noCache) source.noCache = true;
      return source;
    }
    const master = target && target.kind === 'basemap' ? target : null;
    const slug = master ? master.slug : ref.slug;
    const source: Record<string, unknown> = {
      sourceType: master ? (master.builtin ? 'builtin' : 'tms') : (['osm', 'gsi', 'gsi_ortho'].includes(ref.slug) ? 'builtin' : 'tms'),
      mapUid: slug,
      role: master?.role ?? 'base',
      startFrom,
      overrides: { ...ref.overrides },
    };
    if (master) source.baseMapUid = master.uid;
    if (ref.label !== undefined) source.label = langRecord(ref.label, lang);
    if (ref.noCache) source.noCache = true;
    return source;
  });

  const startRefIndex = parsed.startFrom === undefined ? -1 : parsed.refs.findIndex((ref) => ref.slug === parsed.startFrom);
  const startTarget = startRefIndex >= 0 ? resolved[startRefIndex] : null;
  const appName = langRecord(parsed.appName, lang);
  const description = langRecord(parsed.description, lang);
  const http = defaultAppHttpSettings();
  const doc: Record<string, unknown> = {
    appID: input.slug,
    appName,
    title: { ...appName },
    description,
    about: restoreAboutImages(parsed.about, input.aboutImages ?? new Map()),
    keywords: {},
    siteUrl: input.viewer?.siteUrl ?? '',
    lang,
    sources,
    // PWA の有無は、ZIP に pwa/<appID>_manifest.json が入っているかで分かる。そのほかの Viewer の設定は、
    // 書き出しが index.html に書いた形を読み戻したもの（読めなければ、オフライン用のキャッシュは PWA が前提として既定）
    httpSettings: { ...http, enableCache: input.pwaManifest, ...(input.viewer?.flags ?? {}), pwaManifest: input.pwaManifest },
    appSettings: {
      splash: input.splashName ?? '',
      homeLng: parsed.homePosition ? parsed.homePosition[0] : null,
      homeLat: parsed.homePosition ? parsed.homePosition[1] : null,
      defaultZoom: parsed.defaultZoom ?? 17,
    },
    manifestSettings: {},
    pois: input.pois,
    status: 'Update',
    extraInfo: '',
    coverageLngLats: null,
  };
  if (input.viewer?.maplibreMajorVersion) doc.maplibreMajorVersion = input.viewer.maplibreMajorVersion;
  if (startTarget) doc.startFrom = startTarget.kind === 'map' ? startTarget.uid : startTarget.slug;
  else if (parsed.startFrom !== undefined) doc.startFrom = parsed.startFrom;
  return doc;
}

/**
 * 地図・ベースマップの JSON から、ベースマップのマスタ（user）へ入れる定義を組み立てる（composeBaseMapSettingFile の逆向き）。
 * 書き出しは、種別（kind）・存在範囲（coverageLngLats）・生成元（sourceMapUid）を設定ファイルへ出さない。
 * 種別は設定ファイルの maptype と url から読み戻す。
 */
export function baseMapDataFromSettingFile(
  setting: Record<string, unknown>,
  slug: string,
  langKeys: readonly string[],
): { data: Record<string, unknown>; role: 'base' | 'overlay' } {
  const lang = typeof setting.lang === 'string' && setting.lang ? setting.lang : 'en';
  // 書き出しが出す鍵だけを写す。ZIP は信用できない入力なので、書き出しが出さない鍵（sourceMapUid・coverageLngLats・
  // builtinId など SETTING_FILE_EXCLUDED_KEYS に当たるもの）は、ZIP に書かれていてもマスタへ入れない
  const data: Record<string, unknown> = {};
  for (const key of BASE_MAP_SETTING_FILE_KEYS) if (setting[key] !== undefined) data[key] = setting[key];
  const maptype = typeof setting.maptype === 'string' ? setting.maptype : 'base';
  const url = typeof setting.url === 'string' ? setting.url : '';
  const role: 'base' | 'overlay' = maptype === 'overlay' ? 'overlay' : 'base';
  let kind: 'tms' | 'merc' | 'google' | 'mapbox' | 'maplibre' = 'tms';
  if (maptype.startsWith('google_')) kind = 'google';
  else if (maptype === 'mapbox' || maptype === 'maplibre') kind = maptype;
  else if (url.startsWith('merc/')) kind = 'merc';
  data.kind = kind;
  // Editor はベースマップの役割（base・overlay）を、アプリのソースの role で持つ。マスタには provider の maptype だけを残す
  if (kind === 'tms' || kind === 'merc') delete data.maptype;
  // merc のマスタは url を持たない（タイルは merc/<マスタの uid>/ にある）
  if (kind === 'merc') data.url = '';
  for (const key of langKeys) {
    if (data[key] !== undefined) data[key] = normalizeLangResource(data[key] as LangResource, lang);
  }
  data.lang = lang;
  data.mapID = slug;
  return { data, role };
}
