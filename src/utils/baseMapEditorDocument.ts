import type { LangCode } from "./editorLanguages";
import {
  BASE_MAP_LANG_ATTRS,
  BASE_MAP_META_LANG_ATTRS,
  type BaseMapMetaLangKey,
  normalizeLangResource,
  type LangResource,
} from "./langResource";
// 帰属表記の必須判定は MapEdit.vue・バックエンド・一覧バッジと共通の attributionRequirement に揃える
// （usesGoogleAttribution を貸す側だが関数本体の中だけで使うので循環参照は安全）
import { lacksRequiredAttribution } from "./attributionRequirement";
// サムネイル置換の確定待ち状態の形（type のみ。実装は composables/thumbnailEditState.ts）
import type { ThumbnailEditPair } from "../composables/thumbnailEditState";

export interface BaseMapCatalogItemLike {
  uid: string;
  mapID: string;
  scope: "builtin" | "user";
  revision: number;
  data: Record<string, unknown>;
  // merc の実行時専用タイルURL。IPC 返却時にのみ item レベルへ付与され永続化されない。
  // BaseMapCatalogItem は本型を extends するため、宣言はここ1箇所で両者に効く。
  url_?: string;
}

export interface BaseMapCatalogItem extends BaseMapCatalogItemLike {
  thumbnailUrl?: string | null;
  alwaysVisible: boolean;
  alwaysLocked: boolean;
}

// 種別軸。ビューア（MaplatCore source_ex.ts）の maptype 語彙に対応するエディタ側識別子。
// "tms" は従来のタイルURL地図（既定）。provider（google/mapbox/maplibre）と merc はあとから加えた種別。
export type BaseMapKind = "tms" | "google" | "mapbox" | "maplibre" | "merc";

// Google プリセット値。kind === "google" のときのみ意味を持つ。
export type GoogleMapType = "google_roadmap" | "google_satellite" | "google_hybrid" | "google_terrain";

export interface BaseMapEditDocument extends Partial<Record<BaseMapMetaLangKey, Record<string, string>>> {
  uid: string;
  scope: "builtin" | "user";
  defaultLang: LangCode;
  slug: string;
  title: Record<string, string>;
  label: Record<string, string>;
  attr: Record<string, string>;
  // ベースマップの 2×2 (dataAttr / license / dataLicense) と自由記述2欄 (licenseNote / dataLicenseNote)。
  // license / dataLicense の既定は空文字。他は多言語オブジェクト (内部形)。
  dataAttr: Record<string, string>;
  license: string;
  dataLicense: string;
  licenseNote: Record<string, string>;
  dataLicenseNote: Record<string, string>;
  url: string;
  minZoom: number | null;
  maxZoom: number | null;
  thumbnail: string;
  // サムネイル置換の確定待ち状態（issue #83）。**編集セッション専用**で、保存 payload
  // （toBaseMapSavePayload）には載せない。履歴 1 段と下書きが運び、保存でのみ tmbs/ へ書き出す。
  // null / 欠落 = 置換なし（サムネイルは thumbnail の指すファイルの現物）。
  thumbEdit?: ThumbnailEditPair | null;
  coverageLngLats: [number, number][] | null;
  // TileJSON URL からの取り込みで埋まった場合の出自 URL。null = 未取り込み（手動作成/tiles編集）。
  // EDITOR_ONLY_KEYS 経由で viewer 出力からは除去される（appSourceModel.ts）。再取得機能は では作らない。
  tileJsonSourceUrl: string | null;
  // merc マスタが生成元とした地図の UID。参照整合性は課さない出自メモ。
  // EDITOR_ONLY_KEYS 経由で viewer 出力からは除去される（appSourceModel.ts）。
  sourceMapUid: string | null;
  // 種別軸。null = 未選択（新規作成直後のみ）。data に保持し AppSource.sourceType 軸は拡張しない。
  kind: BaseMapKind | null;
  // Google プリセット値。kind === "google" のときのみ非 null。
  maptype: GoogleMapType | null;
  // mapbox / maplibre の style URL（他 kind では null）
  style: string | null;
}

export interface BaseMapValidation {
  valid: boolean;
  errors: Array<
    | "kind-required" // 新設。kind 未選択（null）
    | "provider-incomplete" // 新設。後に google=maptype-required・mapbox/maplibre=style 系へ置換済み（型互換のため残置）
    | "maptype-required" // 新設。kind === "google" で maptype 未選択
    | "style-required" // mapbox/maplibre で style 空
    | "style-mapbox-scheme-forbidden" // maplibre で mapbox:
    | "style-url-invalid" // 許可外 URL
    | "slug-required"
    | "slug-invalid"
    | "title-required"
    | "attr-required"
    | "url-required"
    | "url-invalid"
    | "min-zoom-invalid"
    | "max-zoom-invalid"
    | "zoom-range"
  >;
}

export interface BaseMapSavePayload {
  uid?: string;
  slug: string;
  expectedRevision?: number;
  // 新規作成の明示合図。true=uid を事前採番 preset として採用
  create?: boolean;
  tms: Partial<Record<BaseMapMetaLangKey, Record<string, string>>> & {
    // 種別軸。保存時は document.kind ?? "tms" で必ず既知5値のいずれか。
    kind: BaseMapKind;
    lang: LangCode;
    title: Record<string, string>;
    label: Record<string, string>;
    attr: Record<string, string>;
    dataAttr: Record<string, string>;
    license: string;
    dataLicense: string;
    licenseNote: Record<string, string>;
    dataLicenseNote: Record<string, string>;
    url: string;
    minZoom: number | null;
    maxZoom: number | null;
    thumbnail: string;
    coverageLngLats: [number, number][] | null;
    // TileJSON 取り込み出自 URL。無条件出力（coverageLngLats と同型。EDITOR_ONLY_KEYS で strip）
    tileJsonSourceUrl: string | null;
    // merc 生成元地図の UID。無条件出力（tileJsonSourceUrl と同型。EDITOR_ONLY_KEYS で strip）
    sourceMapUid: string | null;
    // kind === "google" のときのみ出力 / mapbox/maplibre のとき viewer 向け maptype + style
    maptype?: string;
    style?: string;
  };
}

const nullableNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

// kind の読み込み時正規化（多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まりと同型）。既知5値のみ保持し、
// 欠落・未知値・型不一致は "tms" へ落とす（前方互換: 将来の kind を古いビルドが開いても壊れない）。
// BaseMapEdit の登録済み判定でも使うため export する。
export const normalizeKind = (value: unknown): BaseMapKind =>
  value === "tms" || value === "google" || value === "mapbox" || value === "maplibre" || value === "merc"
    ? value
    : "tms";

const GOOGLE_MAPTYPES: readonly GoogleMapType[] = [
  "google_roadmap",
  "google_satellite",
  "google_hybrid",
  "google_terrain",
];

export const normalizeGoogleMaptype = (
  value: unknown,
  kind: BaseMapKind | null,
): GoogleMapType | null => {
  if (kind !== "google") return null;
  return GOOGLE_MAPTYPES.includes(value as GoogleMapType) ? (value as GoogleMapType) : null;
};

// provider 種別の原子述語（google/mapbox/maplibre）。MapEdit 背景除外・
// appSourceModel の maptype 判定など、同一扱いは本述語へ一元化する（恒久指示）
export const PROVIDER_BASE_MAP_KINDS = ["google", "mapbox", "maplibre"] as const;
export function isProviderKind(value: unknown): boolean {
  return (PROVIDER_BASE_MAP_KINDS as readonly unknown[]).includes(value);
}

// 「キー(API キー/アクセストークン)が要る」種別の原子述語（google/mapbox の2種）。
// isProviderKind（3種・provider 判定）とも providerGlCdn.ts の sourceKind（GL CDN 要否・
// mapbox/maplibre の2種）とも異なる第3の述語であり、意図的に別定義とする（maplibre は
// スタイル自体にキーを含められるため GL は要るがエディタ管理のキーは要らない）
export const PROVIDER_KEY_REQUIRED_KINDS = ["google", "mapbox"] as const;
export function requiresProviderKey(value: unknown): boolean {
  return (PROVIDER_KEY_REQUIRED_KINDS as readonly unknown[]).includes(value);
}

// MapEdit 背景選択から除外する判定。kind（editor 軸）を優先し、
// 欠落時は maptype（viewer 軸）を見る（旧保存形の保険）
export function isProviderBaseMapData(
  data: { kind?: unknown; maptype?: unknown } | null | undefined,
): boolean {
  return isProviderKind(data?.kind ?? data?.maptype);
}

// google-editor-basemap: provider 種別を 1 値として切り出す。エディタ背景へ通すのは google だけ
// （mapbox/maplibre は従来どおり除外）という条件分岐を、文字列比較の散在ではなく本述語へ寄せる。
// 判定規則は isProviderBaseMapData と同一（kind 優先・maptype フォールバック）
export type ProviderBaseMapKind = "google" | "mapbox" | "maplibre";
export function baseMapProviderKindOf(
  data: { kind?: unknown; maptype?: unknown } | null | undefined,
): ProviderBaseMapKind | null {
  const kind = data?.kind;
  if (isProviderKind(kind)) return kind as ProviderBaseMapKind;
  // 明示 kind が provider 以外なら maptype を見ない（isProviderBaseMapData と同じ kind 優先）
  if (kind !== undefined && kind !== null && kind !== "") return null;
  const maptype = data?.maptype;
  if (isProviderKind(maptype)) return maptype as ProviderBaseMapKind;
  // google の maptype は viewer 軸の `google_roadmap` 等であり `google` と一致しない。
  // 旧保存形（kind を持たず maptype が google_*）を取りこぼさないため接頭辞で受ける
  // （設計レビュー 2026-10-21 MINOR a。mapbox/maplibre の maptype は種別名そのもの）
  if (typeof maptype === "string" && maptype.startsWith("google")) return "google";
  return null;
}

// Google の地図の帰属表記（attr）とデータの帰属表記（dataAttr）は、利用者が入力しない。
// どちらも Google Maps が返す著作権の表示を使う（第三者が提供するデータの帰属表示を含む。
// https://developers.google.com/maps/documentation/tile/policies#display_third-party_data_attributions）。
// Viewer（MaplatCore）はその表示を全文で出し、Google Maps のロゴも出す（Google の利用条件）。
// attr があるとその後に添えて出すので、
// Google の表示と紛らわしい勝手な文を出させないよう、エディタは次のどこでもこの 2 つを持たない。
//   - 読み込み（fromBaseMapCatalogItem）: 保存済みの値を読まない。旧保存形は kind を google にそろえる
//   - 画面（BaseMapEdit）: 入力できない形で出し、理由を i に書く
//   - 保存（toBaseMapSavePayload）: 空で書く（以前の版の値は次の保存で消える）
//   - 書き出し・プレビュー（composeBaseMapSettingFile）: 出さない（マスタに値が残っていても）
// 判定はこの関数 1 つで行う。baseMapProviderKindOf と同じく kind を優先し、kind の無い旧保存形は
// maptype の google_* で受ける（読み込みで kind を google にそろえるので、画面と保存もこれで判定する）
export const GOOGLE_PROVIDED_ATTRIBUTION_KEYS = ["attr", "dataAttr"] as const;

export function usesGoogleAttribution(
  data: { kind?: unknown; maptype?: unknown } | null | undefined,
): boolean {
  return baseMapProviderKindOf(data) === "google";
}

// google-editor-basemap: 編集用ベースマップの選択肢に google を出してよいか。
// 条件は「種別 google」かつ「エディタ用 Google Maps API キーが解決できる」の AND。
// キーが無いときは出さない（呼び出し側が理由を注記する）。
// maptype は ol/source/Google が解釈できる google_* のみ通す。旧保存形（kind が無く
// maptype が google_*）も normalizeGoogleMaptype の kind フォールバックで受ける
// （設計レビュー 2026-10-21 MINOR a）
export function isGoogleEditorBasemap(
  data: { kind?: unknown; maptype?: unknown } | null | undefined,
  keyAvailable: boolean,
): boolean {
  if (!keyAvailable) return false;
  if (baseMapProviderKindOf(data) !== "google") return false;
  return normalizeGoogleMaptype(data?.maptype, "google") !== null;
}

// google-editor-basemap（設計レビュー 2026-10-21 MINOR c）: ol/source/Google の language / region の
// 既定値は en-US / US。エディタの表示言語（currentLang）を渡す。region は CLDR の地域識別子で
// あり言語コードだけからは決まらないため、Intl.Locale.maximize()（likely subtags）で導く。
// 表を手で持たないのは、対応言語が増えたときに表だけが取り残されるのを避けるため。
// 導けない場合は region を空で返し、ol 側の既定に委ねる（推測した地域を書き込まない）
export function googleTileLocaleOf(lang: unknown): { language: string; region: string } {
  const language = typeof lang === "string" && lang.trim() ? lang.trim() : "en";
  let region: string;
  try {
    const maximized = new Intl.Locale(language).maximize();
    region = typeof maximized.region === "string" ? maximized.region : "";
  } catch {
    region = "";
  }
  return { language, region };
}

// ベースマップ IPC の item から、レイヤ生成に使う data 複製を作る。
//
// なぜ必要か: 実行時専用の url_ は item レベルに来る（永続層 data_json も
// IPC が返す item.data も持たない）が、renderer はレイヤ生成のとき item を捨てて data の
// 配列を組む。∴ 載せ替えが要る。同型の2箇所（MapEdit.vue の enabledBaseMapData /
// PoiEditMap.vue の baseMapList 構築）を本ヘルパーへ寄せる（挙動を似せるのではなく同一実装）。
//
// 引数は最小構造型で受ける。2つの呼び出し元が渡す item の型が異なるためである
// （MapEdit は BaseMapVisibilityItem で revision を持たず、PoiEditMap は
// BaseMapsAPI.list() の item 型で revision を持つ）∴ BaseMapCatalogItemLike で受けると
// MapEdit 側が型エラーになる。
//
// 行うのは**キーの移し替えだけ**であり、URL の組み立てではない（導出ロジックは main の
// 単一関数に閉じる。URL の導出の統一で排したのは「同じ導出が複数箇所に散る」ことである）。
// url_ が無ければ返り値にも載せない（IPC 側と同じ own key 規律。(3)）。
// 返り値は新しいオブジェクトであり、引数の item.data を破壊しない。
export function toBaseMapLayerData(
  item: { data?: any; url_?: string },
): Record<string, any> {
  return { ...(item?.data ?? {}), ...(item?.url_ ? { url_: item.url_ } : {}) };
}

/** mapbox:// または mapbox: スキーム */
export function isMapboxScheme(style: string): boolean {
  const s = style.trim().toLowerCase();
  return s.startsWith("mapbox://") || s.startsWith("mapbox:");
}

/** kind に応じた style URL 許可 */
export function isAllowedStyleUrl(style: string, kind: "mapbox" | "maplibre"): boolean {
  const s = style.trim();
  if (!s) return false;
  if (kind === "mapbox") {
    if (isMapboxScheme(s)) return true;
    try {
      const u = new URL(s);
      return u.protocol === "https:";
    } catch {
      return false;
    }
  }
  // maplibre: https only
  try {
    const u = new URL(s);
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

const normalizeStyle = (value: unknown, kind: BaseMapKind | null): string | null => {
  if (kind !== "mapbox" && kind !== "maplibre") return null;
  return typeof value === "string" ? value : null;
};

const coverage = (value: unknown): [number, number][] | null => {
  if (!Array.isArray(value)) return null;
  const points = value.filter(
    (point): point is [number, number] =>
      Array.isArray(point) &&
      point.length >= 2 &&
      Number.isFinite(point[0]) &&
      Number.isFinite(point[1]),
  );
  return points.length === value.length ? points.map(([lng, lat]) => [lng, lat]) : null;
};

export function fromBaseMapCatalogItem(item: BaseMapCatalogItemLike): BaseMapEditDocument {
  const data = item.data ?? {};
  const defaultLang = (typeof data.lang === "string" && data.lang ? data.lang : item.scope === "builtin" ? "en" : "ja") as LangCode;
  const title = normalizeLangResource(data.title as LangResource | undefined, defaultLang);
  const label = normalizeLangResource(data.label as LangResource | undefined, defaultLang);
  // BASE_MAP_LANG_ATTRS のうち title を除く4件 (attr/dataAttr/licenseNote/dataLicenseNote) を
  // 共通ループで内部形へ正規化する。label は上で特別扱い済み。
  const lang: Record<string, Record<string, string>> = {};
  for (const attr of BASE_MAP_LANG_ATTRS) {
    if (attr === "title") continue;
    lang[attr] = normalizeLangResource(data[attr] as LangResource | undefined, defaultLang);
  }
  const metadata: Partial<Record<BaseMapMetaLangKey, Record<string, string>>> = {};
  for (const key of BASE_MAP_META_LANG_ATTRS) {
    const value = normalizeLangResource(data[key] as LangResource | undefined, defaultLang);
    if (Object.keys(value).length) metadata[key] = value;
  }
  // license / dataLicense は ASCII 語彙の単一文字列。非文字列は空文字へ落とす
  const license = typeof data.license === "string" ? data.license : "";
  const dataLicense = typeof data.dataLicense === "string" ? data.dataLicense : "";
  // 旧保存形の Google の地図（kind が無く maptype が google_*）も Google として開く（usesGoogleAttribution の注記）
  const google = usesGoogleAttribution(data);
  const kind = google ? "google" : normalizeKind(data.kind);
  return {
    ...metadata,
    uid: item.uid,
    scope: item.scope,
    defaultLang,
    slug: item.mapID,
    title,
    label: Object.keys(label).length > 0 ? label : { ...title },
    // Google の地図に保存済みの attr・dataAttr（以前の版で入力できた値）は読まない。次に保存すると消える
    attr: google ? {} : lang.attr ?? {},
    dataAttr: google ? {} : lang.dataAttr ?? {},
    licenseNote: lang.licenseNote ?? {},
    dataLicenseNote: lang.dataLicenseNote ?? {},
    license,
    dataLicense,
    url: typeof data.url === "string" ? data.url : "",
    minZoom: nullableNumber(data.minZoom),
    maxZoom: nullableNumber(data.maxZoom),
    thumbnail: typeof data.thumbnail === "string" ? data.thumbnail : "",
    coverageLngLats: coverage(data.coverageLngLats),
    tileJsonSourceUrl: typeof data.tileJsonSourceUrl === "string" ? data.tileJsonSourceUrl : null,
    sourceMapUid: typeof data.sourceMapUid === "string" ? data.sourceMapUid : null,
    kind,
    maptype: normalizeGoogleMaptype(data.maptype, kind),
    style: normalizeStyle(data.style, kind),
  };
}

export function newBaseMapDocument(uid: string, lang: LangCode): BaseMapEditDocument {
  return {
    uid,
    scope: "user",
    defaultLang: lang,
    slug: "",
    title: {},
    label: {},
    attr: {},
    dataAttr: {},
    // license / dataLicense の既定は空文字。All right reserved を既定にしない。
    license: "",
    dataLicense: "",
    licenseNote: {},
    dataLicenseNote: {},
    url: "",
    minZoom: null,
    maxZoom: null,
    thumbnail: "",
    coverageLngLats: null,
    tileJsonSourceUrl: null,
    sourceMapUid: null,
    kind: null,
    maptype: null,
    style: null,
  };
}

export function validateBaseMapDocument(document: BaseMapEditDocument): BaseMapValidation {
  const errors: BaseMapValidation["errors"] = [];
  const kind = document.kind;
  // kind 未選択 → kind-required（フォーム本体は出ない）
  if (kind === null) {
    errors.push("kind-required");
  } else if (kind === "google") {
    // Google の必須項目は maptype（4プリセットから選択）。
    if (!document.maptype) errors.push("maptype-required");
  } else if (kind === "mapbox" || kind === "maplibre") {
    // style 必須。maplibre は mapbox:// 禁止・https のみ。
    const style = (document.style ?? "").trim();
    if (!style) {
      errors.push("style-required");
    } else if (kind === "maplibre" && isMapboxScheme(style)) {
      errors.push("style-mapbox-scheme-forbidden");
    } else if (!isAllowedStyleUrl(style, kind)) {
      errors.push("style-url-invalid");
    }
  }
  if (!document.slug.trim()) errors.push("slug-required");
  else if (!/^[A-Za-z0-9_-]+$/.test(document.slug.trim())) errors.push("slug-invalid");
  if (!document.title[document.defaultLang]?.trim()) errors.push("title-required");
  // 地図画像帰属 (attr) を必須化。MapEdit.vue・バックエンド・一覧バッジと同じ判定に揃え、
  // 全言語が空なら error（どれかの言語に空でない文があれば足りる）。
  // Google の地図だけは入力させない（帰属表記は Google が返す。usesGoogleAttribution の注記）
  if (lacksRequiredAttribution(document)) errors.push("attr-required");
  // url 必須は kind === "tms" のみ（merc はメルカトルタイルの生成が導出、provider は不要。現行の tms 挙動と完全一致）
  if (kind === "tms") {
    if (!document.url.trim()) errors.push("url-required");
    else if (!hasTileUrlPlaceholders(document.url)) {
      errors.push("url-invalid");
    }
  }
  if (document.minZoom !== null && (!Number.isInteger(document.minZoom) || document.minZoom < 0 || document.minZoom > 25)) {
    errors.push("min-zoom-invalid");
  }
  if (document.maxZoom !== null && (!Number.isInteger(document.maxZoom) || document.maxZoom < 1 || document.maxZoom > 25)) {
    errors.push("max-zoom-invalid");
  }
  if (document.minZoom !== null && document.maxZoom !== null && document.minZoom > document.maxZoom) {
    errors.push("zoom-range");
  }
  return { valid: errors.length === 0, errors };
}

// tms の URL テンプレートが持つべき置き換え（{z}・{x}・{y} か {-y}）。保存の検査と、アプリの ZIP の取り込みが同じ基準を使う
export function hasTileUrlPlaceholders(url: string): boolean {
  return url.includes("{z}") && url.includes("{x}") && (url.includes("{y}") || url.includes("{-y}"));
}

export function toBaseMapSavePayload(
  document: BaseMapEditDocument,
  revision: number | null,
): BaseMapSavePayload {
  const metadata: Partial<Record<BaseMapMetaLangKey, Record<string, string>>> = {};
  for (const key of BASE_MAP_META_LANG_ATTRS) {
    const value = normalizeLangResource(document[key], document.defaultLang);
    if (Object.keys(value).length) metadata[key] = value;
  }
  const hasExplicitLabel = Object.values(document.label).some((value) => value.trim() !== "");
  return {
    ...(revision !== null && document.scope === "user" && document.uid ? { uid: document.uid } : {}),
    slug: document.slug,
    ...(revision === null ? {} : { expectedRevision: revision }),
    tms: {
      ...metadata,
      // 種別軸。null は保存時 "tms" へ正規化（save は kind-required で null 到達を阻止済み）。
      // saveUserBaseMap が { ...tms, mapID: slug } を data_json に書くため、ここに載せれば永続化される。
      kind: document.kind ?? "tms",
      lang: document.defaultLang,
      title: { ...document.title },
      label: hasExplicitLabel ? { ...document.label } : { ...document.title },
      // Google の地図は attr・dataAttr を持たない（usesGoogleAttribution の注記）
      attr: usesGoogleAttribution(document) ? {} : { ...document.attr },
      // 5フィールドを常に出力する (空でも出す。attr と同じ形)
      dataAttr: usesGoogleAttribution(document) ? {} : { ...document.dataAttr },
      license: document.license,
      dataLicense: document.dataLicense,
      licenseNote: { ...document.licenseNote },
      dataLicenseNote: { ...document.dataLicenseNote },
      url: document.url,
      minZoom: document.minZoom,
      maxZoom: document.maxZoom,
      thumbnail: document.thumbnail,
      coverageLngLats: document.coverageLngLats?.map(([lng, lat]) => [lng, lat]) ?? null,
      tileJsonSourceUrl: document.tileJsonSourceUrl,
      sourceMapUid: document.sourceMapUid,
      // kind === "google" のときのみ maptype を出力
      ...(document.kind === "google" && document.maptype ? { maptype: document.maptype } : {}),
      // mapbox/maplibre は viewer 向け maptype + style を data に載せる（-b: 単一 spread）
      ...(document.kind === "mapbox" || document.kind === "maplibre"
        ? { maptype: document.kind, style: document.style ?? "" }
        : {}),
    },
  };
}

export function resolveBaseMapRuntimeText(
  value: LangResource | null | undefined,
  activeLang: string,
  defaultLang: string,
): string {
  if (typeof value === "string") return value;
  if (!value) return "";
  return (
    value[activeLang] ||
    value[activeLang.split("-")[0]] ||
    value[defaultLang] ||
    value[defaultLang.split("-")[0]] ||
    value.ja ||
    value.en ||
    Object.values(value).find((text) => typeof text === "string" && text !== "") ||
    ""
  );
}

// ベースマップ文書の言語別フィールドを、言語解決済みのテキスト値へ展開する汎用関数。
// BASE_MAP_LANG_ATTRS の各キーを resolveBaseMapRuntimeText で解決して返す。
export function resolveBaseMapLangTexts(
  data: Record<string, unknown>,
  activeLang: string,
): Record<(typeof BASE_MAP_LANG_ATTRS)[number], string> {
  const defaultLang = (data.defaultLang as string) || (data.lang as string) || "en";
  const out = {} as Record<(typeof BASE_MAP_LANG_ATTRS)[number], string>;
  for (const key of BASE_MAP_LANG_ATTRS) {
    out[key] = resolveBaseMapRuntimeText(data[key] as LangResource | undefined, activeLang, defaultLang);
  }
  return out;
}

// resolveBaseMapLayerMetadata は resolveBaseMapLangTexts の薄いラッパー。
// 戻り値は従来どおり { title: string; attr: string } の2キーちょうど
// (master-detail-smoke.mjs:280 の deepEqual がこの形を見張る)。
export function resolveBaseMapLayerMetadata(
  data: { title?: LangResource; attr?: LangResource; lang?: string; defaultLang?: string },
  activeLang: string,
): { title: string; attr: string } {
  const { title, attr } = resolveBaseMapLangTexts(data as Record<string, unknown>, activeLang);
  return { title, attr };
}
