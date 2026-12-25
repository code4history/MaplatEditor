import { GOOGLE_PROVIDED_ATTRIBUTION_KEYS, baseMapProviderKindOf, resolveBaseMapRuntimeText, usesGoogleAttribution } from "./baseMapEditorDocument";
import { BASE_MAP_LANG_ATTRS, BASE_MAP_META_LANG_ATTRS, normalizeLangResource } from "./langResource";
import { normalizeEnvelopeRing } from "./envelopeShape";
import type { LangResource } from "./langResource";
// 書誌の表の出し方の語彙は Core が持つ（Editor に同じ union を書き写さない）。
// 型だけの import なので実行時には消える。
// @ts-ignore
import type { IiifMetadataDisplay } from '@maplat/core/src/iiif/manifest';

// アプリ設定のソース(sources)モデル共有ロジック。
// renderer(AppEdit)とelectron main(AppPreviewService/AppExportService)の両方から使う。
// Viewer(@maplat/core)仕様: sources要素が文字列 "osm"|"gsi"|"gsi_ortho" のときだけ
// ビルトイン定義が解決されるため、ビルトインは必ず素の文字列で出力する。

export type SourceRole = "maplat" | "base" | "overlay";
export type SourceKind = "maplat" | "builtin" | "tms";

export const VIEWER_BUILTIN_IDS = ["osm", "gsi", "gsi_ortho"] as const;

export function isViewerBuiltin(mapID: string): boolean {
  return (VIEWER_BUILTIN_IDS as readonly string[]).includes(mapID);
}

export function isViewerBasemapSource(source: AppSource): boolean {
  return source.sourceType === "builtin" || (source.sourceType === "tms" && source.role !== "overlay");
}

export function hasViewerBasemapSource(sources: readonly AppSource[]): boolean {
  return sources.some((source) => isViewerBasemapSource(source));
}

// Editor管理用キー: Viewer向け出力(アプリJSON/プレビュー)に含めてはならない
const EDITOR_ONLY_KEYS = new Set([
  "always",
  "scope",
  "sortOrder",
  "sort_order",
  "sourceType",
  "role",
  "startFrom",
  "previewDisabled",
  "previewDisabledReason",
  "_id",
  "status",
  // uid正準の内部参照/表示用slugはEditor管理 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。Viewer出力のmapIDは
  // composeViewerSourceが解決済みslug(または埋め込みid)で明示的に出力する
  "mapUid",
  "mapSlug",
  // 種別軸。エディタ識別子であり viewer が読むのは maptype。
  // 出力からの除去は compose 境界の単一責任（normalize は内部形として data.kind を保持する）。
  "kind",
  // TileJSON 取り込み出自 URL。エディタ専用メタデータ（出自の記録のみ。再取得機能は では作らない）。
  "tileJsonSourceUrl",
  // merc 選択時に付与するベースマップ UID。書き出し時の merc/{uid} 解決専用。
  // normalizeAppSource/composeViewerSource いずれの分岐にも影響しないため kind のような退避は不要。
  "baseMapUid",
]);

// core側 normalizeArg はsnake_case等の旧キーを例外送出で拒否するため、
// Viewerへ渡す前に必ずcamelCaseへ正規化する。
export const runtimeKeyMap: Record<string, string> = {
  max_zoom: "maxZoom",
  min_zoom: "minZoom",
  envelope_lnglats: "envelopeLngLats",
  envelopLngLats: "envelopeLngLats",
  coverage_lnglats: "coverageLngLats",
  image_extention: "imageExtension",
  image_extension: "imageExtension",
  imageExtention: "imageExtension",
  map_id: "mapID",
  sourceID: "mapID",
  source_id: "mapID",
  merc_max_zoom: "mercMaxZoom",
  merc_min_zoom: "mercMinZoom",
  zoom_restriction: "zoomRestriction",
  enable_cache: "enableCache",
  default_zoom: "defaultZoom",
  start_from: "startFrom",
  home_position: "homePosition",
  fake_radius: "fakeRadius",
  fake_center: "fakeCenter",
  fake_gps: "fakeGps",
  app_name: "appName",
  setting_file: "settingFile",
  merc_zoom: "mercZoom",
  mapbox_token: "mapboxToken",
  translate_ui: "translateUI",
  restore_session: "restoreSession",
  no_rotate: "noRotate",
  poi_template: "poiTemplate",
  poi_style: "poiStyle",
  icon_template: "iconTemplate",
  default_center: "defaultCenter",
  default_rotation: "defaultRotation",
  selected_icon: "selectedIcon",
  namespace_id: "namespaceID",
  mercator_x_shift: "mercatorXShift",
  mercator_y_shift: "mercatorYShift",
  state_url: "stateUrl",
  enable_share: "enableShare",
  mobile_if: "mobileIF",
  pwa_manifest: "pwaManifest",
  pwa_worker: "pwaWorker",
  pwa_scope: "pwaScope",
  presentation_mode: "presentationMode",
};

export function normalizeRuntimeKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map(item => normalizeRuntimeKeys(item)) as T;
  if (!value || typeof value !== "object") return value;
  return Object.entries(value as Record<string, any>).reduce((acc, [key, item]) => {
    const normalizedKey = runtimeKeyMap[key] || key;
    acc[normalizedKey] = normalizeRuntimeKeys(item);
    return acc;
  }, {} as Record<string, any>) as T;
}

export function stripEditorKeys(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).filter(([key]) => !EDITOR_ONLY_KEYS.has(key)));
}

// ---------------------------------------------------------------------------
// 差分保持ストレージモデル（ベースマップのマスタを正本とし、アプリのソースは上書き差分だけを保存する決まり）と出力文法（地図の定義を maps/<slug>.json の設定ファイルに置き、アプリの sources にはその参照と上書きする値だけを書くという決まり）
// ---------------------------------------------------------------------------

// 上書き可能フィールドの宣言テーブル（1.0.0 まで凍結）。
// 規則: 「アプリソース編集フォームに操作子があるとき、かつそのときに限り上書き可能」(ベースマップのマスタを正本とし、アプリのソースは上書き差分だけを保存する決まり)。
// AppSourceEditor.vue の data-testid="app-source-override-<key>" と smoke で機械照合する。
//
// title / attr / dataAttr / license / dataLicense / licenseNote / dataLicenseNote /
// minZoom / maxZoom / thumbnail の 10 個を廃止した。いずれもベースマップマスタが正本であり、
// アプリごとに持たせるとマスタ側の訂正（とくにライセンス表記）が既存アプリへ届かなくなる。
export const APP_SOURCE_OVERRIDABLE_KEYS = ["label"] as const;

// マスタに対応物が無く、常にアプリ所有のもの（マスタとの比較を行わない点だけが異なる）。
// envelopeLngLats は 存在範囲はエディタ専用のメタデータとし、利用範囲は明示したときだけ viewer へ渡す決まりの利用範囲、mercator シフトは overlay 専用の位置合わせ。
export const APP_SOURCE_OWNED_KEYS = [
  "envelopeLngLats",
  "mercatorXShift",
  "mercatorYShift",
] as const;

// MaplatCore の sourcesLoader が全ソースへ Object.assign する commonOptions のキー
// （index.ts:364-374）。オブジェクトリテラルのため値が undefined でも own key として
// 実体化し、settingFile 経路（source_ex.ts:188）で設定ファイル側の同名キーを潰す。
// ∴ 設定ファイルへは出力しない。
export const COMMON_OPTION_KEYS = [
  "homePos",
  "defZoom",
  "zoomRestriction",
  "mercMinZoom",
  "mercMaxZoom",
  "enableCache",
  "key",
  "mapboxMap",
  "maplibreMap",
] as const;

// 言語別フィールド（交換形を保つ。多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まり）。BASE_MAP_LANG_ATTRS は label を含まないため足す。
const LANG_OBJECT_KEYS: readonly string[] = [...BASE_MAP_LANG_ATTRS, ...BASE_MAP_META_LANG_ATTRS, "label"];

const OVERRIDABLE_KEY_SET = new Set<string>(APP_SOURCE_OVERRIDABLE_KEYS);

const OWNED_KEY_SET = new Set<string>(APP_SOURCE_OWNED_KEYS);

// 差分保持形（overrides）として**保存済み**の値のうち、読み込み時に受け入れるキー。
// label は歴史的にトップレベルへ保存するためoverrides 側からは除く。
// **列挙を手で書かない**: 宣言テーブルから導出することで、テーブルと濾過が乖離しない（ベースマップのマスタを正本とし、アプリのソースは上書き差分だけを保存する決まり）。
//
// 宣言テーブルの縮小は migrateLegacyData（旧「data 全コピー」形の移行）にしか効かず、
// 期に差分保持形として保存された廃止キーは丸ごとコピーされて viewer まで届いてしまう。
// ∴ 読み込み経路（normalizeAppSource は製品の 6 経路すべてが通る）で 1 枚濾す。
// これは「捨てる」濾過であり、廃止キーを別キーへ移す・既定値を合成する・マスタ値で埋める
// といった「救う」分岐は 1 つも持たない。
const PERSISTED_OVERRIDE_KEY_SET = new Set<string>(
  [...APP_SOURCE_OVERRIDABLE_KEYS, ...APP_SOURCE_OWNED_KEYS].filter(key => key !== "label"),
);

function pickPersistedOverrides(raw: unknown): Record<string, any> {
  if (!raw || typeof raw !== "object") return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, any>).filter(([key]) => PERSISTED_OVERRIDE_KEY_SET.has(key)),
  );
}

// 設定ファイル（maps/<slug>.json）へ出してはならないキー。
const SETTING_FILE_EXCLUDED_KEYS = new Set<string>([
  ...EDITOR_ONLY_KEYS,
  ...COMMON_OPTION_KEYS,
  // 存在範囲はエディタ専用のメタデータとし、利用範囲は明示したときだけ viewer へ渡す決まり: 存在範囲はエディタ専用メタデータ。Viewer へ渡すと Weiwudi の対象範囲が暴発する
  "coverageLngLats",
  // 生成元地図の出自メモ（エディタ専用）
  "sourceMapUid",
  // エディタ内部の builtin 識別子
  "builtinId",
]);

export interface AppSource {
  sourceType: SourceKind;
  // 地図参照 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり):
  // - maplat: 登録地図の Asset UID (旧保存形は slug。読込時に main 側で uid へ解決される)
  // - builtin/tms: ベースマップの slug。表示・startFrom 照合に使う
  mapUid: string;
  // ベースマップマスタへの安定参照（ベースマップのマスタを正本とし、アプリのソースは上書き差分だけを保存する決まり）。slug 改名に耐える。
  // 旧保存形は持たないため、resolveAppSource が slug 経由で解決して補う。
  baseMapUid?: string;
  role: SourceRole;
  startFrom?: boolean;
  // 上書き分のみ。未上書きならキーごと不在（歴史的にトップレベルにあるため位置は動かさない）
  label?: Record<string, string>;
  // アプリ側の上書き差分のみ。マスタ値は持たない（ベースマップのマスタを正本とし、アプリのソースは上書き差分だけを保存する決まり）
  overrides?: Record<string, any>;
  // 書誌の表の出し方。マスタ（地図）に対応物が無いアプリ所有の設定なのでトップレベルに置く
  // （overrides の差分の器には入れない）。未設定は Viewer の既定（"hidden"）を意味する。
  // maplat のソースだけが持つ。
  iiifMetadata?: IiifMetadataDisplay;
  // #85: この地図をオフライン表示（Viewer のタイルキャッシュ）の対象から外す。
  // アプリ所有の値。マスタに対応物が無いのでトップレベルに置く（overrides の器には入れない）。
  // true だけを持ち、外すとキーごと消す（false は保存しない ＝ 既定の出力を変えない）。
  noCache?: true;
  title?: string; // Editor表示専用(出力しない)
  mapSlug?: string; // maplatのみ: Editor表示用slug(読込時に解決。Viewer出力しない)
  // 旧保存形（data にマスタ全コピー）を読んだときの生値。resolveAppSource が
  // マスタと突き合わせて overrides へ翻訳する。保存時には残さない。
  legacyData?: Record<string, any>;
}

// ---------------------------------------------------------------------------
// マスタ解決
// ---------------------------------------------------------------------------

export interface BaseMapMasterLike {
  uid: string;
  mapID: string;
  data: Record<string, any>;
}

export interface BaseMapMasterLookup {
  byUid(uid: string): BaseMapMasterLike | undefined;
  bySlug(slug: string): BaseMapMasterLike | undefined;
}

// ベースマップ一覧（renderer: window.baseMaps.list() / main: SettingsService.listBaseMaps()）
// から lookup を作る。両プロセスが同一実装を使う（恒久指示: 同一扱い処理は共通実装へ徹底）。
export function createBaseMapMasterLookup(
  items: readonly { uid: string; mapID: string; data: any }[],
): BaseMapMasterLookup {
  const byUid = new Map<string, BaseMapMasterLike>();
  const bySlug = new Map<string, BaseMapMasterLike>();
  for (const item of items) {
    if (!item || typeof item.uid !== "string") continue;
    const master: BaseMapMasterLike = {
      uid: item.uid,
      mapID: String(item.mapID || ""),
      data: (item.data && typeof item.data === "object" ? item.data : {}) as Record<string, any>,
    };
    byUid.set(master.uid, master);
    if (master.mapID) bySlug.set(master.mapID, master);
  }
  return {
    byUid: (uid: string) => byUid.get(uid),
    bySlug: (slug: string) => bySlug.get(slug),
  };
}

export type ResolvedAppSource =
  | { ok: true; source: AppSource; master: BaseMapMasterLike; merged: Record<string, any> }
  | { ok: false; source: AppSource; reason: "master-missing" };

// 言語別フィールドの同値判定（多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まりの交換形のゆれを吸収する）。
// プレーン文字列と {lang: text} を同じ土俵へ載せてから比較する。
function langEquals(a: unknown, b: unknown, defaultLang: string): boolean {
  const na = normalizeLangResource(a as LangResource | undefined, defaultLang);
  const nb = normalizeLangResource(b as LangResource | undefined, defaultLang);
  const keys = new Set([...Object.keys(na), ...Object.keys(nb)]);
  for (const key of keys) {
    if ((na[key] ?? "") !== (nb[key] ?? "")) return false;
  }
  return true;
}

function valueEquals(key: string, a: unknown, b: unknown, defaultLang: string): boolean {
  if (LANG_OBJECT_KEYS.includes(key)) return langEquals(a, b, defaultLang);
  return JSON.stringify(a) === JSON.stringify(b);
}

// 旧保存形（data にマスタ全コピー）→ 新形（overrides + label）への翻訳。
// - 操作子の無いキーは捨てる（以後マスタから読む）
// - 操作子のあるキーはマスタの現在値と比較し、異なるときだけ上書きとして温存する
// - アプリ所有キーは無条件で温存する
//
// 宣言テーブルが `label` 1 個へ縮んだ結果、本関数の実効的な意味は
// 「アプリ所有 3 キーだけを温存し、他はすべて捨てる」になった。判定は宣言テーブルから
// 導かれるものであり、キー列挙を手で書き直してはならない（ベースマップのマスタを正本とし、アプリのソースは上書き差分だけを保存する決まりの規則の実装）。
function migrateLegacyData(
  source: AppSource,
  master: BaseMapMasterLike,
): { overrides: Record<string, any>; label?: Record<string, string> } {
  const legacy = source.legacyData ?? {};
  const defaultLang = String(master.data.lang || master.data.defaultLang || "en");
  const overrides: Record<string, any> = { ...(source.overrides || {}) };

  for (const [key, value] of Object.entries(legacy)) {
    if (OWNED_KEY_SET.has(key)) {
      overrides[key] = value;
      continue;
    }
    if (!OVERRIDABLE_KEY_SET.has(key) || key === "label") continue;
    if (value === undefined || value === null || value === "") continue;
    if (valueEquals(key, value, master.data[key], defaultLang)) continue;
    overrides[key] = value;
  }

  // label は歴史的にトップレベルにあるため別扱い（保存位置は動かさない）
  let label: typeof source.label;
  const legacyLabel = source.label ?? legacy.label;
  if (legacyLabel === undefined || langEquals(legacyLabel, master.data.label, defaultLang)) {
    label = undefined;
  } else {
    label = legacyLabel as Record<string, string>;
  }
  return { overrides, label };
}

// AppSource + マスタ → 解決済み（マスタ土台 + アプリ上書き）。
// マージ順は MaplatCore の Object.assign(resp, options)（source_ex.ts:188）と同一に揃える。
export function resolveAppSource(
  source: AppSource,
  lookup: BaseMapMasterLookup,
): ResolvedAppSource {
  const master =
    (source.baseMapUid ? lookup.byUid(source.baseMapUid) : undefined) ??
    lookup.bySlug(source.mapUid);
  if (!master) return { ok: false, source, reason: "master-missing" };

  const resolved: AppSource = { ...source, baseMapUid: master.uid };
  if (resolved.legacyData) {
    const { overrides, label } = migrateLegacyData(resolved, master);
    resolved.overrides = overrides;
    if (label === undefined) delete resolved.label;
    else resolved.label = label;
    delete resolved.legacyData;
  }
  resolved.overrides = resolved.overrides ?? {};

  const { mapID: _mapID, ...masterRest } = master.data;
  const effective: Record<string, any> = { ...resolved.overrides };
  if (resolved.label !== undefined) effective.label = resolved.label;
  const merged = { ...masterRest, ...effective };
  return { ok: true, source: resolved, master, merged };
}

export interface MercSourceRef {
  source: AppSource;
  baseMapUid: string;
  dirName: string;
}

// merc ソースの抽出。ディスク上のタイルは merc/{baseMapUid} にある(メルカトルタイルは元の地図ではなく出力先のベースマップ自身の uid が持つ決まり)ため、
// 書き出し(AppExportService)とプレビュー配信(AppPreviewService)の両方が
// dirName→baseMapUid の対応を必要とする。同一ロジックを重複させないよう一箇所へ共有する。
// 差分保持モデルでは kind も url もアプリ側に無いため、マスタから引く。
// dirName はマスタの現在 slug（旧形の「選択時点 slug」との乖離が構造的に消える）。
export function extractMercSourceRefs(
  sources: readonly AppSource[],
  lookup: BaseMapMasterLookup,
): MercSourceRef[] {
  const entries: MercSourceRef[] = [];
  for (const source of sources) {
    if (source.sourceType === "maplat") continue;
    const resolved = resolveAppSource(source, lookup);
    if (!resolved.ok) continue;
    if (resolved.master.data.kind !== "merc") continue;
    entries.push({
      source: resolved.source,
      baseMapUid: resolved.master.uid,
      dirName: resolved.master.mapID,
    });
  }
  return entries;
}

// マスタの全コピーをやめ、参照＋空 overrides を返す（ベースマップのマスタを正本とし、アプリのソースは上書き差分だけを保存する決まり）。
// 第2引数の appDefaultLang は Editor 表示用 title の解決にのみ使う（保存値には入らない）。
export function createAppSourceFromBaseMap(
  master: BaseMapMasterLike,
  appDefaultLang: string,
): AppSource {
  const mapID = String(master.mapID || "");
  const data = master.data || {};
  return {
    sourceType: isViewerBuiltin(mapID) ? "builtin" : "tms",
    mapUid: mapID,
    baseMapUid: master.uid,
    role: data.maptype === "overlay" ? "overlay" : "base",
    overrides: {},
    title: resolveBaseMapRuntimeText(data.title, appDefaultLang, data.lang || "en"),
  };
}

export function resolveBaseMapSelectorText(
  master: Record<string, any>,
  activeLang: string,
): string {
  const defaultLang = master.defaultLang || master.lang || "en";
  return (
    resolveBaseMapRuntimeText(master.label, activeLang, defaultLang) ||
    resolveBaseMapRuntimeText(master.title, activeLang, defaultLang) ||
    String(master.mapID || "")
  );
}

export function compactLangObject(
  value?: Record<string, string> | string,
  defaultLang?: string,
): Record<string, string> | string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value.trim() ? value : undefined;
  const entries = Object.entries(value).filter(([, text]) => typeof text === "string" && text.trim() !== "");
  if (entries.length === 0) return undefined;
  // デフォルト言語のみの場合はプレーン文字列に畳み込む(交換形、多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まり)
  if (defaultLang && entries.length === 1 && entries[0][0] === defaultLang) {
    return entries[0][1];
  }
  return Object.fromEntries(entries);
}

// #85: オフライン表示から外す印は、保存形を問わず**トップレベル**の値だけを拾う。
// Viewer（MaplatCore）と同じく真偽値の true だけを受け入れる（文字列の "true" 等は捨てる）。
function pickNoCache(raw: any): { noCache?: true } {
  return raw && typeof raw === "object" && raw.noCache === true ? { noCache: true } : {};
}

function isBaseLikeMaptype(maptype: unknown): boolean {
  return maptype === undefined || maptype === null || maptype === "" || maptype === "base";
}

function pickLabel(
  raw: any,
  data: Record<string, any>,
  defaultLang: string,
): Record<string, string> | undefined {
  const candidate = raw?.label ?? data?.label;
  if (candidate === undefined || candidate === null) return undefined;
  if (typeof candidate === "string") return { [defaultLang]: candidate };
  return { ...candidate };
}

// 任意の保存形(レガシー文字列 / 旧AppEdit形(mapID) / 差分保持形) → AppSource
//
// 差分保持形（`overrides` を持つ）は無変換で受け、旧形（`data` にマスタ全コピー）は
// `legacyData` として温存する。マスタとの突き合わせによる翻訳は resolveAppSource が行う
// （本関数は純粋関数のままとし。マスタ比較は行わない）。
export function normalizeAppSource(raw: any, defaultLang = "ja"): AppSource {
  if (typeof raw === "string") {
    if (isViewerBuiltin(raw)) {
      return { sourceType: "builtin", mapUid: raw, role: "base", overrides: {} };
    }
    return { sourceType: "tms", mapUid: raw, role: "base", overrides: {} };
  }

  // 差分保持形の判定は `overrides` の有無で行う。createAppSourceFromBaseMap も
  // 移行後の保存も必ず overrides を持つため、旧形と一意に区別できる。
  if (raw && typeof raw === "object" && raw.overrides !== undefined) {
    const kind: SourceKind =
      raw.sourceType === "maplat" || raw.sourceType === "builtin" || raw.sourceType === "tms"
        ? raw.sourceType
        : isViewerBuiltin(String(raw.mapUid || ""))
          ? "builtin"
          : "tms";
    const out: AppSource = {
      sourceType: kind,
      mapUid: String(raw.mapUid || raw.mapID || ""),
      role: raw.role === "overlay" ? "overlay" : kind === "maplat" ? "maplat" : "base",
      startFrom: Boolean(raw.startFrom),
      // 廃止した上書きキーの残存値はここで捨てる
      overrides: pickPersistedOverrides(raw.overrides),
    };
    if (typeof raw.baseMapUid === "string") out.baseMapUid = raw.baseMapUid;
    if (raw.label && typeof raw.label === "object") out.label = { ...raw.label };
    // 書誌の表の出し方はアプリ所有の値なので、知っている 2 語だけをトップレベルで拾う。
    // それ以外（未設定・知らない文字列）は捨てる ＝ Viewer の既定（"hidden"）に委ねる。
    // maplat 以外のソースはこの設定を持たない。
    if (kind === "maplat" && (raw.iiifMetadata === "hidden" || raw.iiifMetadata === "all")) {
      out.iiifMetadata = raw.iiifMetadata;
    }
    if (typeof raw.title === "string") out.title = raw.title;
    if (typeof raw.mapSlug === "string") out.mapSlug = raw.mapSlug;
    Object.assign(out, pickNoCache(raw));
    return out;
  }

  let rawData = raw?.data && typeof raw.data === "object" ? raw.data : raw;
  // 旧形のまま保存された文書は legacyData が入れ子で残る。最も内側を data として読む（#147）
  let nested = false;
  while (rawData?.legacyData && typeof rawData.legacyData === "object" && !Array.isArray(rawData.legacyData)) {
    rawData = rawData.legacyData;
    nested = true;
  }
  // kind の「strip 前退避 → data へ再付着」は不要になった。
  // 差分保持モデルでは kind は overrides に入らず、必要な箇所はマスタから引く。
  // baseMapUid は EDITOR_ONLY_KEYS に入るため strip 後には存在しない。トップレベルの
  // 正規キーへ昇格させるため、ここで strip 前に退避する。
  const rawBaseMapUid = raw?.baseMapUid ?? rawData?.baseMapUid;
  const data = stripEditorKeys(normalizeRuntimeKeys({ ...(rawData || {}) })) as Record<string, any>;
  // #85: トップレベルの noCache は pickNoCache で拾う。data の無い旧形では rawData が raw 自身なので、
  // legacyData に残すとトップレベルの値が翻訳の入力（上書きの候補）に混ざる。
  delete data.noCache;
  // 新形は mapUid、旧保存形は mapID(slug) を参照キーとして受容する (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
  const mapRef = raw?.mapUid || raw?.mapID || data.mapID || "";
  const builtinRef = typeof data.builtinId === "string" ? data.builtinId : "";
  // 入れ子を降りたときだけ、レイヤの区分は最上位に保存された role を先に効かせる
  // （画面で overlay→base に直して保存した文書が、内側の maptype で overlay に戻らないように）
  const maptype = raw?.maptype ??
    (nested && (raw?.role === "overlay" || raw?.role === "base") ? raw.role : data.maptype);

  const isMaplat =
    raw?.sourceType === "maplat" ||
    maptype === "maplat" ||
    Boolean(raw?.noload) ||
    Boolean(data.noload);

  if (isMaplat) {
    const source: AppSource = {
      sourceType: "maplat",
      mapUid: mapRef,
      role: "maplat",
      startFrom: Boolean(raw?.startFrom),
      label: pickLabel(raw, data, defaultLang),
      title: typeof raw?.title === "string" ? raw.title : undefined,
      mapSlug: typeof raw?.mapSlug === "string" ? raw.mapSlug : undefined,
    };
    // maplat のソースは overrides を持たない（差分の器を使わない）ため、保存済みの文書は
    // 上の差分保持形ではなくこの道を通る。書誌の表の出し方もここで拾わないと、
    // 読み込み・プレビュー・書き出しのたびに値が消える。知っている 2 語だけを受け入れる。
    if (raw?.iiifMetadata === "hidden" || raw?.iiifMetadata === "all") {
      source.iiifMetadata = raw.iiifMetadata;
    }
    Object.assign(source, pickNoCache(raw));
    return source;
  }

  if (isBaseLikeMaptype(maptype) && isViewerBuiltin(builtinRef || mapRef)) {
    return {
      sourceType: "builtin",
      // asset_registry のグローバルslug衝突で builtin slug が suffix されても、
      // Viewer には既知の builtin ID (osm/gsi/gsi_ortho) を渡す。
      mapUid: builtinRef || mapRef,
      role: "base",
      startFrom: Boolean(raw?.startFrom),
      label: pickLabel(raw, data, defaultLang),
      // 旧形の全コピーは legacyData として温存し、resolveAppSource が翻訳する
      legacyData: data,
      ...(typeof rawBaseMapUid === "string" ? { baseMapUid: rawBaseMapUid } : {}),
      title: typeof raw?.title === "string" ? raw.title : undefined,
      ...pickNoCache(raw),
    };
  }

  const role: SourceRole =
    raw?.role === "overlay" || maptype === "overlay" ? "overlay" : "base";
  const label = pickLabel(raw, data, defaultLang);
  delete data.label;
  delete data.mapID;
  return {
    sourceType: "tms",
    mapUid: mapRef,
    role,
    startFrom: Boolean(raw?.startFrom),
    label,
    // 旧形の全コピーは legacyData として温存し、resolveAppSource が
    // マスタと突き合わせて overrides へ翻訳する。
    // 旧来ここで行っていた kind / baseMapUid の「strip 前退避 → data へ再付着」は
    // 不要になった（overrides に kind は入らず、baseMapUid はトップレベルへ昇格する）。
    legacyData: data,
    ...(typeof rawBaseMapUid === "string" ? { baseMapUid: rawBaseMapUid } : {}),
    title: typeof raw?.title === "string" ? raw.title : undefined,
    ...pickNoCache(raw),
  };
}

function pruneEmpty(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined && value !== null && value !== ""),
  );
}

// AppSource → Viewer出力(アプリJSON sources要素)
//
// エディタの正式出力は全ソース共通で
//   { mapID, settingFile: "maps/<slug>.json", …上書き分のみ }
// になった。builtin の文字列出力とインライン全定義は廃止した（Viewer は後方互換で読む）。
// maplat だけは従来どおり（もともと settingFile 参照であり本タスクの対象外）。
//
// maplatMapID: maplatソースのViewer向けmapID(=slug)。uid参照の呼び出し側が
// uid→slug解決して渡す (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり: viewer互換)。未指定時はmapUid値をそのまま使う
// lookup: ベースマップマスタの解決器。ベースマップ由来ソースでは必須
export function composeViewerSource(
  source: AppSource,
  options: {
    settingFilePrefix?: string;
    lang?: string;
    maplatMapID?: string;
    lookup?: BaseMapMasterLookup;
  } = {},
): string | Record<string, unknown> {
  if (source.sourceType === "maplat") {
    const viewerMapID = options.maplatMapID ?? source.mapUid;
    const out: Record<string, unknown> = { mapID: viewerMapID };
    const label = compactLangObject(source.label, options.lang);
    if (label) out.label = label;
    // 書誌の表の出し方は、値があるときだけ出す。未設定ならキーを出さない
    // （Viewer の既定は "hidden"）。
    if (source.iiifMetadata) out.iiifMetadata = source.iiifMetadata;
    // #85: 外した地図だけキーを出す（MaplatCore は noCache === true の地図を Weiwudi へ登録しない）
    if (source.noCache === true) out.noCache = true;
    if (options.settingFilePrefix !== undefined) {
      out.maptype = "maplat";
      out.settingFile = `${options.settingFilePrefix}${viewerMapID}.json`;
    }
    return out;
  }

  // ベースマップ由来ソース（builtin / tms）: ID 参照 + 上書き分のみ（地図の定義を maps/<slug>.json の設定ファイルに置き、アプリの sources にはその参照と上書きする値だけを書くという決まり）。
  // **maptype は出さない**。出すと MaplatCore の source_ex.ts:126 が先に成立し、
  // settingFile が読まれずインライン経路へ落ちる。
  const resolved = options.lookup ? resolveAppSource(source, options.lookup) : null;
  if (options.lookup && (!resolved || !resolved.ok)) {
    // マスタ欠落。呼び出し側（Export / Preview）が事前に除外する契約だが、
    // 万一到達した場合は参照だけを出して壊れた出力を作らない。
    return { mapID: source.mapUid };
  }
  const master = resolved && resolved.ok ? resolved.master : null;
  const viewerMapID = master ? master.mapID : source.mapUid;
  const masterData = master ? master.data : {};
  const masterLang = String(masterData.lang || masterData.defaultLang || "en");
  const prefix = options.settingFilePrefix ?? "maps/";

  const out: Record<string, unknown> = {
    mapID: viewerMapID,
    settingFile: `${prefix}${viewerMapID}.json`,
  };

  // 上書き分を載せる。言語別フィールドは MaplatCore のマージがキー単位の全置換であるため、
  // マスタ値とマージした完全な言語オブジェクトを出す。
  const overrides: Record<string, any> = { ...(source.overrides || {}) };
  if (source.label !== undefined) overrides.label = source.label;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined || value === null || value === "") continue;
    if (key === "envelopeLngLats") {
      // 壊れた輪（頂点 3 未満・数でない・範囲外・257 以上）は鍵ごと出さない。出せば Viewer が地図を作れない
      const ring = normalizeEnvelopeRing(value);
      if (ring) out[key] = ring;
      continue;
    }
    if (LANG_OBJECT_KEYS.includes(key)) {
      const merged = {
        ...normalizeLangResource(masterData[key] as LangResource | undefined, masterLang),
        ...normalizeLangResource(value as LangResource, masterLang),
      };
      // 畳み込みの基準は**アプリ文書の既定言語**（options.lang）である。
      // マスタの lang へフォールバックしてはならない — アプリ JSON の交換形の平文は
      // 「アプリ文書の既定言語の値」を意味するため（設定ファイル側の基準とは別物）。
      const compact = compactLangObject(merged, options.lang);
      if (compact !== undefined) out[key] = compact;
      continue;
    }
    out[key] = value;
  }
  // #85: 外した地図だけキーを出す（既定の出力は変えない）
  if (source.noCache === true) out.noCache = true;
  return out;
}

// マスタ → 設定ファイル `maps/<slug>.json` の中身。
// パッケージごとに生成する導出物であり、アプリ間で共有されない。∴ role を焼き込んでよい。
// 第3引数は**意図的に未使用**である。設定ファイルの内容はアプリの表示言語に依存してはならない
// （同じマスタを別言語のアプリから参照しても設定ファイルの意味が変わらないこと）。
// 呼び出し側が誤って lang を効かせようとしないよう、受け取ったうえで使わないことを型で示す。
export function composeBaseMapSettingFile(
  master: BaseMapMasterLike,
  role: SourceRole,
  _options: { lang?: string } = {},
): Record<string, unknown> {
  const masterData = master.data || {};
  const kind = masterData.kind;
  // 種別・URL の判定も usesGoogleAttribution と同じ「kind 優先・maptype フォールバック」で行う。
  // 旧保存形（kind が無く maptype が google_*）も、再保存の前でも Google として出す
  const providerKind = baseMapProviderKindOf(masterData);
  const masterLang = String(masterData.lang || masterData.defaultLang || "en");
  const data = normalizeRuntimeKeys({ ...masterData }) as Record<string, any>;

  for (const key of Object.keys(data)) {
    if (SETTING_FILE_EXCLUDED_KEYS.has(key)) delete data[key];
  }
  delete data.mapID;
  // Google の地図は attr・dataAttr を出さない。Viewer は Google が返す著作権の表示を必ず出し、attr があると
  // その後に添えてしまう。以前の版で入力できた値がマスタに残っていても、ここで落とす
  if (usesGoogleAttribution(masterData)) {
    for (const key of GOOGLE_PROVIDED_ATTRIBUTION_KEYS) delete data[key];
  }

  // 言語別フィールドは 多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まりの交換形へ畳む（言語の解決は viewer 側 ui.translate が行う）。
  // 畳み込みの基準は**この設定ファイル自身の既定言語**（= マスタの lang。data.lang として同梱される）
  // であり、アプリの表示言語ではない。options.lang は将来の拡張用に受けるが基準には使わない。
  for (const key of LANG_OBJECT_KEYS) {
    if (data[key] === undefined) continue;
    const compact = compactLangObject(
      normalizeLangResource(data[key] as LangResource, masterLang),
      masterLang,
    );
    if (compact === undefined) delete data[key];
    else data[key] = compact;
  }

  // 上から順に評価し、最初に成立した行を採る（provider は role より優先）
  const maptype = providerKind
    ? String(masterData.maptype ?? "base")
    : role === "overlay"
      ? "overlay"
      : "base";

  // kind 別の url。merc はマスタが url を持たない（空文字）ため現在 slug から導出し、
  // provider は url を出さない（source_ex.ts:221-224 が削除するため）。
  if (providerKind) {
    delete data.url;
    delete data.urls;
  } else if (kind === "merc") {
    data.url = `merc/${master.mapID}/{z}/{x}/{y}.png`;
  }

  return pruneEmpty({ ...data, mapID: master.mapID, maptype });
}

// bbox [w,s,e,n] → envelopeLngLats 4隅 [[w,s],[e,s],[e,n],[w,n]]
export function bboxToEnvelope(bbox: [number, number, number, number]): [number, number][] {
  const [west, south, east, north] = bbox;
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
  ];
}

// envelopeLngLats(非矩形含む) → bbox [w,s,e,n]（近似）
export function envelopeToBbox(
  lngLats?: [number, number][] | null,
): [number, number, number, number] | null {
  if (!Array.isArray(lngLats) || lngLats.length === 0) return null;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const point of lngLats) {
    if (!Array.isArray(point) || point.length < 2) return null;
    const [lng, lat] = point;
    if (typeof lng !== "number" || typeof lat !== "number" || Number.isNaN(lng) || Number.isNaN(lat)) return null;
    west = Math.min(west, lng);
    east = Math.max(east, lng);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return [west, south, east, north];
}
