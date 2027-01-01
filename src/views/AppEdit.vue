<script setup lang="ts">
import OperationNotice from "../components/editor-ui/OperationNotice.vue";
import { useOperationNotice } from "../composables/useOperationNotice";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useTranslation } from "i18next-vue";
import isEqual from "lodash-es/isEqual";
import noImage from "../assets/img/no_image.png";
import osmThumb from "../assets/img/osm.png";
import gsiThumb from "../assets/img/gsi.png";
import gsiOrthoThumb from "../assets/img/gsi_ortho.png";
import { UndoStack } from "../services/editorUndoStack";
import AppSourceEditor from "../components/AppSourceEditor.vue";
import AppAboutEditor from "../components/AppAboutEditor.vue";
import { readAppAbout, type AppAbout } from "../utils/appAbout";
import PoiReferenceEditor from "../components/PoiReferenceEditor.vue";
import DraftConflictDialog from "../components/editor-ui/DraftConflictDialog.vue";
import EditorActionHeader from "../components/editor-ui/EditorActionHeader.vue";
import EditorBusyOverlay from "../components/editor-ui/EditorBusyOverlay.vue";
import LangValueChips from "../components/editor-ui/LangValueChips.vue";
import SlugField from "../components/editor-ui/SlugField.vue";
import DiagnosticFeedback from "../components/editor-ui/DiagnosticFeedback.vue";
import ContextHelp from "../components/editor-ui/ContextHelp.vue";
import EditorTabs from "../components/editor-ui/EditorTabs.vue";
import type { EditorSaveState } from "../components/editor-ui/editorUiTypes";
import { acceptDocumentPois, writeDocumentPois } from "../utils/appPoisFormat";
import { usePoisFormatGuard } from "../composables/usePoisFormatGuard";
import HomePositionEditorModal from "../components/HomePositionEditorModal.vue";
import EnvelopeEditorModal from "../components/EnvelopeEditorModal.vue";
import ExportKeyPromptModal from "../components/editor-ui/ExportKeyPromptModal.vue";
import { baseMapProviderKindOf, requiresProviderKey, resolveBaseMapRuntimeText } from "../utils/baseMapEditorDocument";
import ResourceSelector from "../components/ResourceSelector.vue";
import ResourceSelectorList from "../components/ResourceSelectorList.vue";
import ResourceMasterRow from "../components/resource-list/ResourceMasterRow.vue";
import ResourceEmptyState from "../components/resource-list/ResourceEmptyState.vue";
import { createMapListAdapter, type MapListRow } from "./resource-adapters/mapListAdapter";
import { baseMapSearchAdapter } from "./resource-adapters/baseMapSearchAdapter";
import { createBaseMapMasterLookup, resolveAppSource } from "../utils/appSourceModel";
import { findSourcesWithoutAttribution } from "../utils/attributionRequirement";
import type { BaseMapCatalogItem } from "../utils/baseMapEditorDocument";
import type { ResourceListItemViewModel } from "../components/resource-list/resourceListTypes";
import { useSelectorSpatialContext } from "../composables/useSelectorSpatialContext";
import type { SelectorSpatialContextView, Wgs84Bbox } from "../components/resource-list/resourceListTypes";
import {
  createAppSourceFromBaseMap,
  envelopeToBbox,
  normalizeAppSource,
  resolveBaseMapSelectorText,
  type AppSource as SharedAppSource,
} from "../utils/appSourceModel";
import { useRevisionedAssetSave } from "../composables/useRevisionedAssetSave";
import { useAssetDraftLifecycle } from "../composables/useAssetDraftLifecycle";
import { useInitialDraftPersist } from "../composables/useInitialDraftPersist";
import { useAppCoverageAutoCalc } from "../composables/useAppCoverageAutoCalc";
import {
  computeBboxAndCentroid,
  estimateZoomForBbox,
  expandBboxByRatio,
  bboxToEnvelope,
} from "../utils/geoEstimate";
import type { SlugFieldState } from "../composables/useSlugAvailability";
import { runEditorExportDecision } from "../composables/useEditorExportDecision";
import { useModalDialog } from "../composables/useModalDialog";
import { isEditableElement } from "../utils/nativeTextUndo";
import { isModalUndoScopeActive } from "../utils/modalUndoScope";
import { tinInputIssueMessage, tinInputIssuesFromError, tinInputLayerLabel } from "../utils/tinInputValidation";
import { isTranslationMode } from "../utils/editorLanguageMode";
import { navigateBackToList } from "../utils/listBackNavigation";
import type { AppSaveResult } from "../electron";
import { defaultAppHttpSettings, readAppHttpSettings, type AppHttpSettings } from "../utils/appHttpSettings";
import {
  formatMaplibreStyleReasons,
  type MaplibreStyleReasonKind,
  type MaplibreStyleSupportResult,
} from "../utils/maplibreStyleSupport";
import type { DiagnosticItem } from "../components/editor-ui/editorUiTypes";

import {
  LANGS_MAP,
  LANG_CODES,
  SUPPORTED_LANGUAGES,
  resolveEditorLanguage,
  type LangCode,
} from "../utils/editorLanguages";

interface AppSource extends SharedAppSource {
  thumbnail?: string;
}

// 読み込みの規則（旧い http・文書の最上位の読み方を含む）は src/utils/appHttpSettings.ts の純関数にある
type HttpSettings = AppHttpSettings;

interface AppRuntimeSettings {
  splash: string;
  homeLng: number | null;
  homeLat: number | null;
  defaultZoom: number;
}

interface ManifestSettings {
  name: Record<string, string>;
  shortName: Record<string, string>;
  backgroundColor: string;
  themeColor: string;
  display: string;
  startUrl: string;
  scope: string;
  iconSource: string;
}

interface AppDocument {
  appID: string; // slug編集欄の値 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり: 正本キーはappUid)
  appName: Record<string, string>;
  title: Record<string, string>;
  description: Record<string, string>;
  // 「この地図について」（本文と案内のリンク）。短い紹介文は description
  about: AppAbout;
  keywords: Record<string, string>;
  siteUrl: string;
  lang: LangCode;
  sources: AppSource[];
  // プレビューと書き出したアプリで使う MapLibre GL JS の系列（文書の最上位。既定 5）。
  // 6 へは確認の窓（confirmSwitchToMaplibre6）を通したときだけ変わる
  maplibreMajorVersion: 5 | 6;
  httpSettings: HttpSettings;
  appSettings: AppRuntimeSettings;
  manifestSettings: ManifestSettings;
  // POI データ: {poiUid, cachedTitle?, icon?, selectedIcon?} 参照要素と
  // 生要素 (URL 文字列 / FC 埋め込み) の混在配列。editor 正準形は配列のみ。
  // acceptDocumentPois が形式判定と受け入れ (温存を含む) を行い、保存形は pois 配列のみ。
  // 未対応形式時は生値 (非配列) を温存するため unknown へ広げる (黙って消えない原則)。
  // 表示用配列と read-only は共通 composable usePoisFormatGuard から取る (MapEdit と同一実装)
  pois: unknown;
  startFrom?: string;
  status?: string;
  extraInfo?: string;
  // アプリ対象範囲。Editor内でのみ使用し、Viewer出力には含めない
  coverageLngLats?: [number, number][] | null;
}

interface MapListItem {
  uid: string; // Asset UID: sources参照の正本キー (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
  mapID: string; // slug (表示用)
  title: string;
  image: string | null;
  previewDisabled?: boolean;
  previewDisabledReason?: string;
}

interface BaseMapItem {
  // 実行時には BaseMapCatalogItem 由来の値が既に渡ってきているが、型定義に uid が
  // 欠落していたため実態に合わせる（既存の型不一致。実害なし・merc の baseMapUid 導出に必要）
  uid: string;
  mapID: string;
  scope: "builtin" | "user";
  data: any;
  thumbnailUrl?: string | null;
}

const builtinThumbnails: Record<string, string> = {
  osm: osmThumb,
  gsi: gsiThumb,
  gsi_ortho: gsiOrthoThumb,
};

const { t, i18next } = useTranslation();
const { notifyOperation, clearOperationNotice } = useOperationNotice();
const route = useRoute();
const router = useRouter();

// 対応言語(ビューア対応言語と同一)は共有定義から導出。langコード → common.* i18nキー名
const langsMap: Record<LangCode, string> = LANGS_MAP;

const emptyLangRecord = (): Record<string, string> =>
  Object.fromEntries(LANG_CODES.map((code) => [code, ""]));

const defaultApp = (): AppDocument => ({
  appID: "",
  appName: emptyLangRecord(),
  title: emptyLangRecord(),
  description: emptyLangRecord(),
  about: { body: {}, links: [] },
  keywords: emptyLangRecord(),
  siteUrl: "",
  // 新規アプリのデフォルト言語は編集者のエディタUI言語(設定言語)に合わせる
  lang: resolveEditorLanguage(i18next.language),
  sources: [],
  maplibreMajorVersion: 5,
  // 値は src/utils/appHttpSettings.ts（読み込み時の欠落キーの補完と同じ既定）
  httpSettings: defaultAppHttpSettings(),
  appSettings: {
    splash: "",
    homeLng: null,
    homeLat: null,
    defaultZoom: 17,
  },
  manifestSettings: {
    name: emptyLangRecord(),
    shortName: emptyLangRecord(),
    backgroundColor: "#f6f0d3",
    themeColor: "#f6f0d3",
    display: "standalone",
    startUrl: "./",
    scope: "./",
    iconSource: "",
  },
  pois: [],
  status: "New",
  extraInfo: "",
  coverageLngLats: null,
});

// 【新規作成時のみ効く既定値】。
//   defaultApp() は「新規アプリの初期値」と「読み込み時の欠落キー補完」(httpSettings は
//   src/utils/appHttpSettings.ts の defaultAppHttpSettings() を両方が使う) の 2 つを兼ねている。∴ defaultApp() の値を
//   変えると既存アプリ・取り込みアプリの解釈まで変わる (:182-183 の既存コメントが述べる不変条件。
//   tests/e2e/editor-shell.spec.ts が httpSettings: {} で seed して依存している)。
//   1.0.0 データスキーマは凍結済みであり、既存データの値も解釈も書き換えない。
//   ∴ この表は「新規ドキュメントを組み立てる瞬間」にしか適用しない。
//   新既定は 3 箇所へ散らさずこの 1 表へ集約し、適用も newAppDocument() 1 関数に閉じる
//   (defaultApp() の中に if (isNew) のような分岐を作らない — 分岐は 2 つ目の規則を生む)。
const NEW_APP_HTTP_OVERRIDES = {
  pwaManifest: false, // 既定オフ
  enableCache: false, // 既定オフ (PWA 前提のため PWA と同時にオフ)
  enableMarkerList: true, // 既定オン
} as const satisfies Partial<HttpSettings>;

const newAppDocument = (): AppDocument => {
  const doc = defaultApp();
  Object.assign(doc.httpSettings, NEW_APP_HTTP_OVERRIDES);
  return doc;
};

const appData = ref<AppDocument>(newAppDocument());
const originalAppData = ref<AppDocument>(newAppDocument());
// PWA に従属する UI の唯一の判定点。マニフェスト設定欄の表示 (v-if) と
//   キャッシュの可否 (:disabled) が同じ 1 つの式を見る (恒久指示: 同一扱いは共通実装へ寄せる)。
const pwaEnabled = computed(() => appData.value.httpSettings.pwaManifest);
// #85: 地図ごとの「オフライン表示から外す」が効くかの唯一の判定点。Viewer は PWA がオフなら
//   Service Worker を登録しないので、キャッシュの値だけでなく PWA も見る。
const cacheUsable = computed(() => pwaEnabled.value && Boolean(appData.value.httpSettings.enableCache));
const appCoverageAuto = useAppCoverageAutoCalc({ appDoc: appData as any });
const appSpatialSource = computed<Wgs84Bbox | null>(() => envelopeToBbox(appData.value.coverageLngLats ?? appCoverageAuto.autoCoverage.value) as Wgs84Bbox | null);
const appSourceSpatialContext = useSelectorSpatialContext(appSpatialSource);
const appPoiSpatialContext = useSelectorSpatialContext(appSpatialSource);
const appSourceSpatialView = computed<SelectorSpatialContextView>(() => ({ bbox: appSourceSpatialContext.bbox.value, enabled: appSourceSpatialContext.enabled.value, labelKey: "resource_selector.context_app_coverage" }));
const appPoiSpatialView = computed<SelectorSpatialContextView>(() => ({ bbox: appPoiSpatialContext.bbox.value, enabled: appPoiSpatialContext.enabled.value, labelKey: "resource_selector.context_app_coverage" }));
const mapSourceAdapter = createMapListAdapter({ hasDraft: () => false, selectedUid: () => null });
const activeTab = ref<"metadata" | "sources" | "pois" | "preview">("metadata");
const sourceListMode = ref<"maps" | "baseMaps">("maps");
const currentLang = ref<LangCode>("ja");
const selectEditorLanguage = (language: LangCode) => {
  currentLang.value = language;
};
// 保存フロー (revision 楽観ロック) は useRevisionedAssetSave に共通化 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。
// 以下の3値の正本は handle の ref に一本化する:
//   uid(=appUid): 不変の正本キー。undefined = 未保存の新規アプリ
//   revision: 楽観ロック用。保存時に expectedRevision として送り、保存結果で更新する
//   confirmedSlug: 現在DBに永続化されているslug。appID欄がこの値に戻ったら再チェック不要
// saveApp が組み立てた送信内容を send クロージャへ渡す一時変数
let pendingSave: { document: AppDocument } | null = null;
let appSaveSucceeded = false;
const saveHandle = useRevisionedAssetSave<AppSaveResult>({
  // 保存を始めるときに前の通知を消す（前の成功と今回の失敗が並ばないように。ui-grammar §5.3）
  onStart: clearOperationNotice,
  send: async ({ uid, expectedRevision }) => {
    const { document } = pendingSave!;
    // 新規は事前採番 uid + create 明示合図(b)で create 経路へ dispatch する
    // (予約帰属 asset_uid と行 uid を一致させ promote を成立させる)
    const result = await window.appedit.save({
      document: JSON.parse(JSON.stringify(document)),
      uid: uid ?? (newAppUid || undefined),
      slug: document.appID.trim(),
      expectedRevision,
      ...(uid == null && newAppUid ? { create: true } : {}),
    });
    if (!result) {
      // IPC が結果を返さなかった: 旧実装の最終elseと同じ処理(表示のみ、console.error/dialog無し)
      saveOperationError.value = t("appedit.error_saving");
      return null;
    }
    return result;
  },
  applySuccess: async (result) => {
    appSaveSucceeded = true;
    // uid/revision/confirmedSlug は composable が保存結果から反映済み。以下は画面固有処理
    appData.value = normalizeAppDocument({ ...pendingSave!.document, appID: result.slug });
    // 保存の入口で UUID 名へ寄せた画像の参照を画面の文書へ反映する。
    // 反映しないと画面が旧名を持ち続け、次の保存のたびに新しい複製ができる（2 回保存したとき）
    if (result.imageRefs?.splash) appData.value.appSettings.splash = result.imageRefs.splash;
    if (result.imageRefs?.iconSource) appData.value.manifestSettings.iconSource = result.imageRefs.iconSource;
    await hydrateSourceThumbnails();
    markHistorySaved();
    await draftLifecycle.markSaved();
    // 複製・新規作成で result.uid が事前採番 draftUid と異なるとき、identity を
    // 保存済み行の (uid, revision) へ再構成する（PoiEdit.vue と同パターン）。
    // これを怠ると旧 draftUid でドラフトが取り残され、正式データと同一 slug のドラフトが並ぶ。
    draftLifecycle.rebase(result.uid, result.revision);
    await draftLifecycle.flush();
    // 新規作成でuidが確定した場合、リロード時に正しいアプリを再オープンできるよう
    // URLのクエリを追随させる (履歴は汚さない)
    if (route.query.uid !== result.uid) {
      router.replace({ query: { ...route.query, uid: result.uid } });
    }
    notifyOperation({ type: "success", message: t("appedit.success_save") });
  },
  reloadFromStore: () => reloadFromStore(),
  isDirty: () => isDirty.value,
  onFailure: async (result) => {
    if (result.result === "Exist") {
      // 保存レースで slug を先取りされた: 重複を operation 診断へ(field 表示は SlugField が担う)
      saveOperationError.value = t("appedit.duplicate_appid");
    } else {
      saveOperationError.value = t("appedit.error_saving");
    }
  },
  // ダイアログ表示時点の言語で t() されるよう getter で渡す (旧実装と同じタイミングで翻訳)
  messages: {
    get conflict() { return t("common.revision_conflict"); },
    get discard() { return t("appedit.confirm_no_save"); },
    get reload() { return t("common.reload"); },
    get overwrite() { return t("common.overwrite"); },
  },
});
const { uid: appUid, revision, confirmedSlug, performSave, saving } = saveHandle;
// appID 欄は共通 SlugField(可用性・予約 lifecycle 内蔵)。旧 onlyOne/appIDError の
// 手動一意性確認機構は撤去し、保存時 confirmForSave(予約再確認)へ機構置換した。
const slugField = ref<InstanceType<typeof SlugField> | null>(null);
const slugFieldState = ref<SlugFieldState>("idle");
// 新規アプリの事前採番 uid : draft キーと保存 create uid を兼ねる。既存 draftUid が
// route にあれば引き継ぐ(hot exit 復元で予約 claim も同じ帰属になる)
const newAppUid = (typeof route.query.uid === "string" && route.query.uid)
  ? ""
  : (typeof route.query.draftUid === "string" ? route.query.draftUid : crypto.randomUUID());
const saveOperationError = ref<string | null>(null);
// 保存前バリデーション(MapEdit の saveError computed と同型、全エディタ統一 2026-07-16):
// スラッグ未入力の間は保存ボタンを常時 disabled にする(形式・一意性は SlugField/バックエンドが担保)
// アプリ名も必須。空のまま保存できると一覧のタイトルが slug 代用になる
const appTitleMissing = computed(() => {
  const hasValue = (record: Record<string, string> | undefined) =>
    Object.values(record ?? {}).some((value) => value && value.trim());
  return !hasValue(appData.value.title) && !hasValue(appData.value.appName);
});
const saveValidationError = computed<string | null>(() => {
  if (appTitleMissing.value) return t("appedit.no_app_name");
  const id = appData.value.appID;
  if (!id || !id.trim()) return t("appedit.no_appid");
  return null;
});
// pois がエディタ正準形式 (配列) でないかどうか (復元ではなく形式判定)。
// true のまま保存しても data_json の生値は温存されるが (黙って消えない原則)、
// このタブでの編集は無効化され preview/export には反映されないため、POIデータタブに警告を出す。
// 判定は MapEdit と共通の usePoisFormatGuard へ寄せた。computed なので
// 受け入れ関所を通らない履歴 undo/redo (performUndo/performRedo) でも実態に追随する
const poisGuard = usePoisFormatGuard(() => appData.value);
const { unsupported: poisUnsupported, pois: poisForEditor } = poisGuard;
const mapSearchQuery = ref("");
const baseMapSearchQuery = ref("");
const previewError = ref<string | null>(null);
const previewUrl = ref("");
const historyStack = ref<UndoStack<AppDocument> | null>(null);
const historyApplying = ref(false);

// タイトル空のフォールバックは EditorActionHeader 共通(editor_ui.untitled)。slug(appID) 代用はしない
const displayTitle = computed(() => localized(appData.value.title) || localized(appData.value.appName));
const translationMode = computed(() =>
  isTranslationMode(currentLang.value, appData.value.lang),
);
const isDirty = computed(() => historyStack.value?.isDirty() ?? false);
const canUndo = computed(() => historyStack.value?.canUndo() ?? false);
const canRedo = computed(() => historyStack.value?.canRedo() ?? false);
const draftLifecycle = useAssetDraftLifecycle<AppDocument>({
  kind: "app",
  serialize: () => cloneDocument(appData.value),
  shouldPersist: () => isDirty.value,
  apply: (payload) => {
    appData.value = normalizeAppDocument(payload);
    currentLang.value = appData.value.lang;
  },
  onRestored: async () => {
    resetHistoryBase();
    historyStack.value?.markDirty();
    await Promise.all([hydrateSourceThumbnails(), hydrateAssetPreviews()]);
  },
});

// 新規 asset の slug 予約成功時に初期 draft を即時保存し、予約のGC保護を確立する。
useInitialDraftPersist({
  slugState: slugFieldState,
  isNewAsset: () => !appUid.value,
  flushDraft: () => draftLifecycle.flush(),
});

const exporting = ref(false);
const saveState = computed<EditorSaveState>(() => {
  if (saving.value) return "saving";
  if (draftLifecycle.draftRestored.value) return "draft-restored";
  return isDirty.value ? "dirty" : "saved";
});
const setDocumentLanguage = (language: LangCode) => {
  if (appData.value.lang === language) return;
  appData.value.lang = language;
  recordHistory();
};
const titleText = computed({
  get: () => appData.value.title[currentLang.value] || "",
  set: (value: string) => {
    appData.value.title[currentLang.value] = value;
    appData.value.appName[currentLang.value] = value;
  },
});
const descriptionText = computed({
  get: () => appData.value.description[currentLang.value] || "",
  set: (value: string) => {
    appData.value.description[currentLang.value] = value;
  },
});
function updateAbout(about: AppAbout): void {
  appData.value.about = about;
  recordHistory();
}
function setLangValue(record: Record<string, string>, value: string): void {
  if (value.trim()) record[currentLang.value] = value;
  else delete record[currentLang.value];
}
function createAppLangComputed(key: "keywords") {
  return computed({
    get: () => appData.value[key][currentLang.value] || "",
    set: (value: string) => setLangValue(appData.value[key], value),
  });
}
function createManifestLangComputed(key: "name" | "shortName") {
  return computed({
    get: () => appData.value.manifestSettings[key][currentLang.value] || "",
    set: (value: string) => setLangValue(appData.value.manifestSettings[key], value),
  });
}
const keywordsText = createAppLangComputed("keywords");
const manifestNameText = createManifestLangComputed("name");
const manifestShortNameText = createManifestLangComputed("shortName");

// ベースマップマスタの解決器。差分保持モデルでは、フォームの
// プレースホルダ（上書きしなかった場合に効く値）も一覧の表示名もマスタ側から引く。
// main プロセスと同一の構築実装（createBaseMapMasterLookup）を共有する。
const baseMapMasters = ref<Array<{ uid: string; mapID: string; data: any }>>([]);
const baseMapLookup = computed(() => createBaseMapMasterLookup(baseMapMasters.value));

async function refreshBaseMapMasters() {
  try {
    baseMapMasters.value = await window.baseMaps.list();
  } catch {
    baseMapMasters.value = [];
  }
}

// ---- MapLibre GL JS の版とスタイルの判定 ----
// アプリの MapLibre のベースマップの style が 5 系で動くかを、main の IPC で判定する（取得は main）。
// 結果は URL ごとに、この画面を開いている間だけ覚える。判定の結果は警告と勧めにだけ使い、版の値は変えない
// （6 系へ変えるのは confirmSwitchToMaplibre6 だけ）。
type MaplibreBaseMapRef = { name: string; style: string };
const maplibreStyleChecks = ref<Record<string, MaplibreStyleSupportResult | "pending">>({});

function collectMaplibreBaseMaps(sources: AppSource[], lang: string): MaplibreBaseMapRef[] {
  const out: MaplibreBaseMapRef[] = [];
  for (const source of sources) {
    if (source.sourceType === "maplat") continue;
    const resolved = resolveAppSource(source as any, baseMapLookup.value);
    if (!resolved.ok) continue;
    const data = resolved.master.data ?? {};
    if ((data.kind ?? data.maptype) !== "maplibre" || typeof data.style !== "string" || !data.style) continue;
    out.push({ name: localizedWithLang(data.title, lang) || resolved.master.mapID, style: data.style });
  }
  return out;
}

const appMaplibreBaseMaps = computed(() => collectMaplibreBaseMaps(appData.value.sources, appData.value.lang));

async function refreshMaplibreStyleChecks(urls: string[], force = false): Promise<void> {
  await Promise.all([...new Set(urls)].map(async (url) => {
    if (!force && maplibreStyleChecks.value[url]) return;
    maplibreStyleChecks.value = { ...maplibreStyleChecks.value, [url]: "pending" };
    let result: MaplibreStyleSupportResult;
    try {
      result = await window.baseMaps.checkMaplibreStyle(url);
    } catch {
      result = { result: "unknown", reasons: [{ kind: "network" }] };
    }
    maplibreStyleChecks.value = { ...maplibreStyleChecks.value, [url]: result };
  }));
}

watch(
  () => appMaplibreBaseMaps.value.map((item) => item.style).join("\n"),
  () => { void refreshMaplibreStyleChecks(appMaplibreBaseMaps.value.map((item) => item.style)); },
  { immediate: true },
);

const translateStyleReason = (kind: MaplibreStyleReasonKind) => t(`basemap.style_gl_check_reason_${kind}`);

/** 5 系のアプリで、6 系が要るベースマップ（warning）と判定できないベースマップ（info）を並べる */
function maplibreVersionFindings(items: MaplibreBaseMapRef[], major: 5 | 6): { needs: DiagnosticItem[]; unknown: DiagnosticItem[] } {
  const needs: DiagnosticItem[] = [];
  const unknown: DiagnosticItem[] = [];
  if (major === 6) return { needs, unknown };
  items.forEach((item, index) => {
    const check = maplibreStyleChecks.value[item.style];
    if (!check || check === "pending") return;
    const reasons = formatMaplibreStyleReasons(check.reasons, translateStyleReason);
    if (check.result === "needs-v6") {
      needs.push({ key: `needs-${index}`, severity: "warning", message: t("appedit.maplibre_version_warning", { name: item.name, reasons }) });
    } else if (check.result === "unknown") {
      unknown.push({ key: `unknown-${index}`, severity: "info", message: t("appedit.maplibre_version_warning_unknown", { name: item.name, reasons }) });
    }
  });
  return { needs, unknown };
}

const appMaplibreFindings = computed(() => maplibreVersionFindings(appMaplibreBaseMaps.value, appData.value.maplibreMajorVersion));

/** 6 系へ切り替える唯一の関数。判断の材料を出す確認の窓を通し、承諾したときだけ書く */
async function confirmSwitchToMaplibre6(): Promise<void> {
  if (translationMode.value || appData.value.maplibreMajorVersion === 6) return;
  const { response } = await (window as any).dialog.showMessageBox({
    type: "question",
    buttons: [t("appedit.maplibre_version_6_confirm_ok"), t("appedit.maplibre_version_6_confirm_cancel")],
    defaultId: 0,
    cancelId: 1,
    message: t("appedit.maplibre_version_6_confirm_message"),
    detail: t("appedit.maplibre_version_6_confirm_detail"),
  });
  if (response !== 0) return;
  appData.value.maplibreMajorVersion = 6;
  recordHistory();
  if (activeTab.value === "preview") await renderPreview();
}

/** 5 系（既定）へ戻すのは確認しない */
async function selectMaplibre5(): Promise<void> {
  if (translationMode.value || appData.value.maplibreMajorVersion === 5) return;
  appData.value.maplibreMajorVersion = 5;
  recordHistory();
  if (activeTab.value === "preview") await renderPreview();
}

/** 書き出しの前: 保存済みの文書が 5 系で、6 系が要るベースマップがあれば確認の窓を出す。続けるなら true */
async function confirmMaplibreExport(saved: any): Promise<boolean> {
  if (!saved || saved.maplibreMajorVersion === 6) return true;
  const lang = saved.lang || "ja";
  const sources = (Array.isArray(saved.sources) ? saved.sources : []).map((source: any) => normalizeSource(source, lang));
  const items = collectMaplibreBaseMaps(sources, lang);
  await refreshMaplibreStyleChecks(items.map((item) => item.style));
  const { needs } = maplibreVersionFindings(items, 5);
  if (needs.length === 0) return true;
  const reasons = needs.map((item) => item.message).join("\n");
  const { response } = await (window as any).dialog.showMessageBox({
    type: "warning",
    buttons: [t("appedit.maplibre_export_warning_continue"), t("appedit.maplibre_export_warning_cancel")],
    defaultId: 0,
    cancelId: 1,
    message: t("appedit.maplibre_export_warning_message"),
    detail: t("appedit.maplibre_export_warning_detail", { reasons }),
  });
  return response === 0;
}

// #108: Maplat 地図のソースのラベル欄のプレースホルダ用に、地図の文書から
// 言語別の label と lang だけを引いておく（viewer はアプリの label が無ければ地図の設定の label を
// 使う）。引けなかった地図は入れない（resolveMaplatFallbackCenter と同じくベストエフォート）。
// 読み込み・下書きの復帰・Undo/Redo・地図の追加のどれでソースが変わっても拾えるよう、
// maplat ソースの mapUid の並びを監視して未取得のものだけ引く。
// attr / attrKnown は帰属表記警告、iiifDelivery は IIIF 配信時のキャッシュ設定を制御する。
const maplatMapDocs = ref<Record<string, { lang?: string; label?: unknown; attr?: unknown; attrKnown?: true; iiifDelivery?: boolean }>>({});
const maplatMapDocsRequested = new Set<string>();

async function fetchMaplatMapDoc(mapUid: string) {
  if (!mapUid || maplatMapDocsRequested.has(mapUid)) return;
  maplatMapDocsRequested.add(mapUid);
  try {
    const mapDoc = await window.mapedit.request(mapUid);
    if (mapDoc) {
      maplatMapDocs.value = {
        ...maplatMapDocs.value,
        [mapUid]: { lang: mapDoc.lang, label: mapDoc.label, attr: mapDoc.attr, attrKnown: true, iiifDelivery: typeof mapDoc.delivery?.url === "string" },
      };
    }
  } catch {
    // noop: プレースホルダが空になるだけ
  }
}

watch(
  () => appData.value.sources.filter((source) => source.sourceType === "maplat").map((source) => source.mapUid),
  (mapUids) => {
    for (const mapUid of mapUids) void fetchMaplatMapDoc(mapUid);
  },
  { immediate: true },
);

// ソースのマスタ生 data。null = マスタ欠落（AppSourceEditor が欠落表示にする）。
// maplat は地図の文書（label / lang だけ）を返す。引けていなければ {}（プレースホルダが空になる
// だけで、maplat の分岐は v-if が先なので欠落表示には行かない）
function masterDataOf(source: AppSource): Record<string, any> | null {
  if (source.sourceType === "maplat") return maplatMapDocs.value[source.mapUid] ?? {};
  const resolved = resolveAppSource(source, baseMapLookup.value);
  return resolved.ok ? resolved.master.data : null;
}

// ソースのマスタ（ベースマップ）の uid。マスタ欠落・maplat は undefined
function masterUidOf(source: AppSource): string | undefined {
  if (source.sourceType === "maplat") return undefined;
  const resolved = resolveAppSource(source, baseMapLookup.value);
  return resolved.ok ? resolved.master.uid : undefined;
}

onMounted(async () => {
  await refreshBaseMapMasters();
  // アプリ編集はuid正準で開く (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): /appedit?uid=<uid>。uid未指定は新規作成
  const uid = typeof route.query.uid === "string" ? route.query.uid : "";
  if (uid) {
    const loaded = await window.appedit.request(uid);
    if (loaded) {
      appData.value = normalizeAppDocument(loaded);
      saveHandle.adoptLoaded({ uid: loaded.uid ?? uid, slug: appData.value.appID, revision: loaded.revision });
      appCoverageAuto.refresh();
    }
  } else {
    // duplicateFrom がある場合は元アプリから内容を複製（エディタ側ロード）。
    // 複製浄化: normalizeAppDocument は uid/revision を写さない。slug(appID) は予約値で上書き
    const dupFrom = typeof route.query.duplicateFrom === "string" ? route.query.duplicateFrom : "";
    if (dupFrom) {
      try {
        const source = await window.appedit.request(dupFrom);
        if (source) {
          const normalized = normalizeAppDocument(source);
          if (typeof route.query.slug === "string" && route.query.slug) normalized.appID = route.query.slug;
          appData.value = normalized;
          appCoverageAuto.refresh();
        }
      } catch (e) {
        console.error("Failed to duplicate app", e);
      }
    }
  }
  currentLang.value = appData.value.lang;
  // 開いた直後は 1 枚目のカードだけ開く
  openSourceKeys.value = new Set(appData.value.sources.slice(0, 1).map(sourceCardKey));
  await Promise.all([hydrateSourceThumbnails(), hydrateAssetPreviews()]);
  resetHistoryBase();
  // 複製内容はどこにも永続化されていないため dirty 扱いにする
  // (即保存可能・放棄時は hot-exit で下書き化され、slug 予約が draft に紐付いて可視化される)
  if (!uid && typeof route.query.duplicateFrom === "string" && route.query.duplicateFrom) {
    historyStack.value?.markDirty();
  }
  // 新規の draft キー = 事前採番 uid(newAppUid)。予約帰属・create uid と一致させる
  const draftUid = uid || newAppUid;
  if (!uid && route.query.draftUid !== draftUid) {
    await router.replace({ query: { ...route.query, draftUid } });
  }
  await draftLifecycle.open(draftUid, revision.value ?? null);
  window.addEventListener("keydown", onEditorKeydown);
  removeMainProcessListener = window.appEvents.onMainProcessMessage(onMainProcessMessage);
});

watch(
  appData,
  () => nextTick(() => draftLifecycle.schedule(isDirty.value)),
  { deep: true, flush: "post" },
);

const splashPreviewUrl = ref<string | null>(null);
const iconPreviewUrl = ref<string | null>(null);
const assetUploadError = ref<string | null>(null);

if (typeof window !== 'undefined' && (window as any).isE2E) {
  (window as any).testDebug = {
    appData,
    applyAppCoverage,
    appCoverageAuto,
    estimateHomeFromSources,
    // undo の履歴の位置（書き込みで履歴が増えたかを e2e で確かめる）
    historyPointer: () => historyStack.value?.snapshot().pointer ?? null,
  };
}

// splash/PWAアイコンのプレビュー画像URLを解決する。
// feat2: Undo/Redo のたびに呼ぶため、解決中に文書が差し替わると（連打）古い結果が後着して
// 新しい表示を上書きする。世代番号を進め、末尾で食い違う結果を捨てる。
let previewGeneration = 0;
async function hydrateAssetPreviews() {
  const generation = ++previewGeneration;
  // パスは await より前に読む（待っている間に文書が差し替わっても、この世代の対象を固定する）
  const splashPath = appData.value.appSettings.splash;
  const iconPath = appData.value.manifestSettings.iconSource;
  const splashUrl = splashPath ? await window.appAssets.fileUrl(`img/${splashPath}`) : null;
  const iconUrl = iconPath ? await window.appAssets.fileUrl(iconPath) : null;
  if (generation !== previewGeneration) return;
  splashPreviewUrl.value = splashUrl;
  iconPreviewUrl.value = iconUrl;
}

async function uploadSplash() {
  assetUploadError.value = null;
  // undo/redo の後着の hydrate が、いま選ぶ画像の表示を上書きしないよう世代を進める
  previewGeneration++;
  const result = await window.appAssets.uploadSplash();
  if (result.err === "Canceled") return;
  if (result.err) {
    assetUploadError.value = t("appedit.error_invalid_image");
    return;
  }
  appData.value.appSettings.splash = result.splash || "";
  splashPreviewUrl.value = result.fileUrl || null;
  recordHistory();
}

async function uploadPwaIcon() {
  assetUploadError.value = null;
  // undo/redo の後着の hydrate が、いま選ぶ画像の表示を上書きしないよう世代を進める
  previewGeneration++;
  if (!appData.value.appID.trim()) {
    assetUploadError.value = t("appedit.no_appid");
    return;
  }
  const result = await window.appAssets.uploadPwaIcon(appData.value.appID.trim());
  if (result.err === "Canceled") return;
  if (result.err === "NotSquare") {
    assetUploadError.value = t("appedit.error_not_square");
    return;
  }
  if (result.err === "TooSmall") {
    assetUploadError.value = t("appedit.error_too_small");
    return;
  }
  if (result.err) {
    assetUploadError.value = t("appedit.error_invalid_image");
    return;
  }
  appData.value.manifestSettings.iconSource = result.path || "";
  iconPreviewUrl.value = result.fileUrl || null;
  recordHistory();
}

const homePosition = computed<[number, number] | null>(() => {
  const { homeLng, homeLat } = appData.value.appSettings;
  return homeLng !== null && homeLat !== null ? [homeLng, homeLat] : null;
});
const homeModalVisible = ref(false);
const homeModalFallback = ref<[number, number] | undefined>(undefined);
const appCoverageModalVisible = ref(false);

function applyAppCoverage(value: [number, number][] | null) {
  appData.value.coverageLngLats = value;
  recordHistory();
}

function bboxLabel(lngLats?: [number, number][] | null): string {
  const bbox = envelopeToBbox(lngLats ?? null);
  if (!bbox) return "-";
  return `W${bbox[0]} S${bbox[1]} E${bbox[2]} N${bbox[3]}`;
}

async function openHomePositionModal() {
  // 未設定時のみ、登録済みMaplat地図の代表点(homePosition)を初期表示の目安にする
  homeModalFallback.value = homePosition.value ? undefined : await resolveMaplatFallbackCenter();
  homeModalVisible.value = true;
}

// 代表点はあくまで目安なので、取得失敗は無視してベストエフォートで返す
async function resolveMaplatFallbackCenter(): Promise<[number, number] | undefined> {
  const maplatSources = appData.value.sources
    .filter((source) => source.sourceType === "maplat")
    .sort((a, b) => Number(b.startFrom || false) - Number(a.startFrom || false));
  for (const source of maplatSources) {
    try {
      const mapDoc = await window.mapedit.request(source.mapUid);
      const home = mapDoc?.homePosition;
      if (Array.isArray(home) && Number.isFinite(home[0]) && Number.isFinite(home[1])) {
        return [home[0], home[1]];
      }
    } catch {
      // noop
    }
  }
  return undefined;
}

function applyHomePosition(value: [number, number] | null) {
  appData.value.appSettings.homeLng = value ? value[0] : null;
  appData.value.appSettings.homeLat = value ? value[1] : null;
  recordHistory();
}

// 選択済み source 群の合成 coverage から home position / defaultZoom を推定する
function estimateHomeFromSources() {
  const coverage = appData.value.coverageLngLats ?? appCoverageAuto.autoCoverage.value;
  const bbox = envelopeToBbox(coverage);
  if (!bbox) return;
  const expanded = expandBboxByRatio(bbox, 0.05);
  const result = computeBboxAndCentroid(bboxToEnvelope(expanded));
  if (!result) return;
  appData.value.appSettings.homeLng = result.centroid[0];
  appData.value.appSettings.homeLat = result.centroid[1];
  appData.value.appSettings.defaultZoom = estimateZoomForBbox(result.bbox);
  recordHistory();
}

// 保存済みアプリのソースにUI表示用サムネイルURLを補完する。
// maplatのサムネイル実体はuidパス tmbs/{uid}.jpg (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
async function hydrateSourceThumbnails() {
  for (const source of appData.value.sources) {
    if (source.thumbnail) continue;
    // マスタ由来値はアプリ文書に無いためマスタから引く。
    // サムネイルの上書きは廃止したためマスタ（と命名規約）だけを見る
    const rel = source.sourceType === "maplat"
      ? `tmbs/${source.mapUid}.jpg`
      : String(masterDataOf(source)?.thumbnail || `tmbs/${source.mapUid}_menu.jpg`);
    const url = await window.appAssets.fileUrl(rel);
    if (url) source.thumbnail = url;
  }
}

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onEditorKeydown);
  removeMainProcessListener?.();
  removeMainProcessListener = undefined;
  destroyPreview();
  // 画面離脱時にプレビューサーバを解放する。
  // onBeforeUnmount は同期なので await できない。順序は main 側の operation queue が保証する
  void window.appedit.stopPreview();
});

watch(activeTab, async (tab) => {
  if (tab === "preview") {
    await renderPreview();
  } else {
    destroyPreview();
    // プレビュータブから離れたらサーバを止める。
    // renderPreview 冒頭の destroyPreview() からは呼ばない（描画のたびに close→listen の
    // 往復が起きるため）。旧セッションの失効は prepare() 側の sessions.clear() が担う
    await window.appedit.stopPreview();
  }
});

function cloneDocument(value: AppDocument): AppDocument {
  return JSON.parse(JSON.stringify(value));
}

function normalizeAppDocument(value: any): AppDocument {
  const normalized = defaultApp();
  // appID欄はslug編集欄 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
  normalized.appID = value.appID || value.slug || value._id || "";
  normalized.lang = value.lang || "ja";
  normalized.appName = normalizeLangObject(value.appName || value.title, normalized.lang);
  normalized.title = normalizeLangObject(value.title || value.appName, normalized.lang);
  normalized.description = normalizeLangObject(value.description, normalized.lang);
  normalized.about = readAppAbout(value.about, normalized.lang);
  normalized.keywords = normalizeLangObject(value.keywords, normalized.lang);
  normalized.siteUrl = typeof value.siteUrl === "string" ? value.siteUrl : "";
  normalized.sources = Array.isArray(value.sources)
    ? value.sources.map((source: any) => normalizeSource(source, normalized.lang))
    : [];
  normalized.httpSettings = readAppHttpSettings(value);
  // 5・6 以外（無い・不正な値）は既定の 5（保存の入口の補完と同じ規則）
  normalized.maplibreMajorVersion = value.maplibreMajorVersion === 6 ? 6 : 5;
  normalized.appSettings = normalizeAppSettings(value.appSettings || value);
  normalized.manifestSettings = normalizeManifestSettings(
    value.manifestSettings || value.manifest || {},
    normalized.lang,
  );
  // 旧配置(httpSettings.iconSource)からの移行
  if (!normalized.manifestSettings.iconSource && typeof value.httpSettings?.iconSource === "string") {
    normalized.manifestSettings.iconSource = value.httpSettings.iconSource;
  }
  // pois (配列) のみが editor 正準形式 (復元は行わず形式判定のみ)。
  // (H-5(d)): 未対応形式の場合は pois: [] を document へ書き込まず、
  // 元の生値を温存する (保存しても data_json から消えない — 黙って消えない原則)。
  // 受け入れ (温存を含む) は MapEdit と共通の acceptDocumentPois が唯一の実装であり、
  // MapEdit は setMapDocument から同じ関数を呼ぶ。判定表示は poisGuard (computed) が担う。
  // 温存生値は preview/export では readAppDocumentPois により従来どおり空扱い
  // (回帰ではない — 警告文言にも明記)。
  acceptDocumentPois(normalized, value);
  normalized.startFrom = value.startFrom || value.start_from;
  normalized.extraInfo = typeof value.extraInfo === "string" ? value.extraInfo : "";
  normalized.coverageLngLats = Array.isArray(value.coverageLngLats) ? value.coverageLngLats : null;
  normalized.status = "Update";
  return normalized;
}

// 対応全言語のキーを持つレコードへ正規化する。プレーン文字列は
// デフォルト言語の値として受容する(多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まりの交換形)
function normalizeLangObject(value: any, defaultLang?: string): Record<string, string> {
  const record = emptyLangRecord();
  if (typeof value === "string") {
    if (value) record[defaultLang || appData.value.lang || "ja"] = value;
    return record;
  }
  for (const code of LANG_CODES) {
    record[code] = value?.[code] || "";
  }
  return record;
}

function normalizeSource(value: any, defaultLang?: string): AppSource {
  const source = normalizeAppSource(value, defaultLang) as AppSource;
  if (!source.title) {
    const fallbackID = source.mapSlug || source.mapUid;
    // title の上書きは廃止したため、表示名は label か fallback だけを見る
    const title = source.label || fallbackID;
    source.title = typeof title === "string"
      ? title
      : localizedWithLang(title, defaultLang || "ja") || fallbackID;
  }
  // hotfix (2026-08-07): 旧「label/title 強制補完」はここに残っていた最後の1箇所。
  // 差分保持モデルでは label は「上書き分のみ・未上書いならキー不在」であり、title からの
  // 補完はロードのたびに title 由来の値を上書きとして実体化させる（保存→再読込で復活する
  // 見かけ上のバグの原因）。保存済み label は normalizeAppSource(pickLabel) が保持するため、
  // ここで補完してはならない（設計 P2 の廃止対象）。
  source.thumbnail = typeof value === "object" && value !== null ? value.thumbnail : undefined;
  // #147: 旧形（legacyData）は開いた時点でマスタと突き合わせて overrides へ翻訳する。
  // 欄は overrides だけを読むので、翻訳しないと値があるのに空に見え、保存しても旧形のまま残る。
  // マスタが引けないときは legacyData のまま返す（値を捨てない。次に開いたときに翻訳する）。
  // title の補完の後に置くのは、翻訳で label が落ちても title を変えないため。
  if (source.legacyData && source.sourceType !== "maplat") {
    const resolved = resolveAppSource(source, baseMapLookup.value);
    if (resolved.ok) return resolved.source;
  }
  return source;
}

function normalizeAppSettings(value: any): AppRuntimeSettings {
  const defaults = defaultApp().appSettings;
  const home = value.home_position || value.homePosition;
  return {
    splash: value.splash || defaults.splash,
    homeLng: finiteOrNull(value.homeLng ?? home?.[0]),
    homeLat: finiteOrNull(value.homeLat ?? home?.[1]),
    defaultZoom: Number(value.defaultZoom ?? value.default_zoom ?? defaults.defaultZoom),
  };
}

// v-model.numberの空入力("")や不正値はnull(未設定)として扱う
function finiteOrNull(value: any): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function normalizeManifestSettings(value: any, defaultLang: string): ManifestSettings {
  const defaults = defaultApp().manifestSettings;
  return {
    ...defaults,
    name: normalizeLangObject(value.name, defaultLang),
    shortName: normalizeLangObject(value.shortName || value.short_name, defaultLang),
    backgroundColor: value.backgroundColor || value.background_color || defaults.backgroundColor,
    themeColor: value.themeColor || value.theme_color || defaults.themeColor,
    display: value.display || defaults.display,
    startUrl: value.startUrl || value.start_url || defaults.startUrl,
    scope: value.scope || defaults.scope,
    iconSource: typeof value.iconSource === "string" ? value.iconSource : "",
  };
}

function localized(value: any): string {
  if (typeof value === "string") return value;
  return value?.[currentLang.value] || value?.[appData.value.lang] || value?.ja || value?.en || "";
}

function localizedWithLang(value: any, lang: string): string {
  if (typeof value === "string") return value;
  return value?.[lang] || value?.ja || value?.en || "";
}

async function goBack() {
  await draftLifecycle.flush();
  // 一覧への遷移は navigateBackToList（router.push 一本）に統一する
  // （preview iframe 内の Maplat viewer が joint session history を汚染するため）。
  await navigateBackToList(router, "/applist");
}

function resetHistoryBase() {
  const snapshot = cloneDocument(appData.value);
  originalAppData.value = cloneDocument(snapshot);
  historyStack.value = new UndoStack(snapshot);
}

function recordHistory() {
  if (historyApplying.value) return;
  // F4 同型(MapEdit): 文書の変更で保存時 operation 診断を解消する
  // (旧実装は slug 入力時のみ解消され、他フィールド編集では保存ボタンが disabled のまま固まった)
  if (saveOperationError.value) saveOperationError.value = null;
  const next = cloneDocument(appData.value);
  if (!historyStack.value || isEqual(historyStack.value.current(), next)) return;
  historyStack.value.push(next);
}

// PWA と、それに従属するキャッシュの変更を 1 つの履歴レコードへ畳む。
//   v-model (vModelCheckbox ディレクティブ) の change リスナは created フックで登録されるため
//   テンプレートの @change より先に走る。∴ ここに来た時点で pwaManifest は更新済みである
//   (既存の @change="recordHistory" が変更後の値を記録しているのと同じ前提)。
//
//   watch(pwaEnabled) を使わない理由 :
//     1. @change は同期 push・watch の既定 flush は 'pre' ∴ 履歴が 2 レコードに割れる
//     2. ∴ Undo 1 回で禁止中間状態 (PWA オフ・キャッシュオン = disabled なのに checked) へ戻る
//     3. performUndo/performRedo は historyApplying を同期ブロック内で true→false へ戻すため、
//        watch 発火時には既に false。recordHistory() が新レコードを push して redo を壊す
//     4. draftLifecycle.apply の文書差し替えで、復帰した下書きの値が黙って強制される
//   ∴ 利用者がチェックボックスを操作したときにだけ強制する。読み込み・複製・下書き復帰・
//   Undo/Redo は appData を丸ごと差し替えるだけなのでこのハンドラを通らない。
//   PWA を再びオンにしてもキャッシュは自動で戻さない (片方向。復元規則は 2 つ目の規則になる)。
function onPwaToggle() {
  const http = appData.value.httpSettings;
  if (!http.pwaManifest) http.enableCache = false; // キャッシュは PWA 前提
  recordHistory(); // 2 つの変化をまとめて 1 レコードで push
}

function markHistorySaved() {
  recordHistory();
  historyStack.value?.save();
  originalAppData.value = cloneDocument(appData.value);
}

// 取り消しを持つ小窓（利用範囲の多角形）が開いている間は、小窓の取り消しに任せる。
// キー・メニュー・ヘッダーのボタンのどこから来ても止まるよう、入口の 2 つの関数で見る
function performUndo() {
  if (isModalUndoScopeActive()) return;
  if (!historyStack.value?.canUndo()) return;
  historyApplying.value = true;
  historyStack.value.undo();
  appData.value = cloneDocument(historyStack.value.current());
  historyApplying.value = false;
  // feat2: 文書だけ戻すと画像は新しいまま残る。戻したパスのプレビューを解決し直す
  void hydrateAssetPreviews();
}

function performRedo() {
  if (isModalUndoScopeActive()) return;
  if (!historyStack.value?.canRedo()) return;
  historyApplying.value = true;
  historyStack.value.redo();
  appData.value = cloneDocument(historyStack.value.current());
  historyApplying.value = false;
  // feat2: performUndo と同じ（Redo でも画像を追随させる）
  void hydrateAssetPreviews();
}

function onEditorKeydown(event: KeyboardEvent) {
  if (!(event.metaKey || event.ctrlKey)) return;
  const key = event.key.toLowerCase();
  if (key === "s") {
    event.preventDefault();
    if (!saving.value && !exporting.value && isDirty.value && !saveOperationError.value && !saveValidationError.value) void saveApp();
    return;
  }
  if (isEditableElement(event.target as Element | null)) return;
  if (saving.value || exporting.value) return;
  if (key === "z" && event.shiftKey) {
    event.preventDefault();
    performRedo();
  } else if (key === "z") {
    event.preventDefault();
    performUndo();
  } else if (key === "y") {
    event.preventDefault();
    performRedo();
  }
}

let removeMainProcessListener: (() => void) | undefined;
function onMainProcessMessage(message: string) {
  if (isEditableElement(document.activeElement)) return;
  if (saving.value || exporting.value) return;
  if (message === "menu:undo") performUndo();
  else if (message === "menu:redo") performRedo();
}

// slug(appID欄) の live 入力。可用性確認・予約 lifecycle は SlugField 内蔵
// (excludeUid=自 uid で自分の現 slug は「空き」判定 = 資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まりの継承)。
// 旧実装の @input 毎 recordHistory と同じ履歴文法を保つ。
function onAppIDLiveInput(value: string): void {
  saveOperationError.value = null;
  appData.value.appID = value;
  recordHistory();
}

/**
 * 保存 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり: uid正準 + revision楽観ロック)
 * 既存アプリは uid 宛の upsert、新規は uid なしの create。
 * conflict(読み直す/上書き)・成功反映・Exist等の共通処理は
 * useRevisionedAssetSave (saveHandle) が担う
 */
async function saveApp(): Promise<boolean> {
  appSaveSucceeded = false;
  saveOperationError.value = null;
  if (!appData.value.appID.trim()) {
    saveOperationError.value = t("appedit.no_appid");
    return false;
  }
  // 保存直前の予約再確認(confirmForSave)。他者予約なら保存中断。
  // registry 重複は backend の unique 制約(Exist)が最終防衛
  const slugOk = await slugField.value?.confirmForSave() ?? true;
  if (!slugOk) {
    saveOperationError.value = t("appedit.duplicate_appid");
    return false;
  }
  // pois は配列のまま永続化する（正準形式でない場合は生値をそのまま温存する。
  // 旧 Editor 内部表現は型からも撤去済み）
  const document = cloneDocument(appData.value);
  // sources参照はuid (maplat)なので startFrom もuidで永続化する
  document.startFrom = appData.value.sources.find((source) => source.startFrom)?.mapUid || appData.value.startFrom;
  document.status = "Update";
  // 表示専用のサムネイルURL(file://)は保存しない
  document.sources.forEach((source) => {
    delete (source as any).thumbnail;
  });
  // conflict/成功反映/Exist等の共通処理は useRevisionedAssetSave (saveHandle) が担う
  pendingSave = { document };
  await performSave();
  return appSaveSucceeded;
}

/**
 * revision-conflict 後の「読み直す」: 最新の保存済み状態をuidで再取得して編集状態を置き換える
 */
async function reloadFromStore() {
  if (!appUid.value) return;
  try {
    const loaded = await window.appedit.request(appUid.value);
    if (!loaded) return;
    appData.value = normalizeAppDocument(loaded);
    saveHandle.adoptLoaded({ uid: loaded.uid ?? appUid.value, slug: appData.value.appID, revision: loaded.revision });
    currentLang.value = appData.value.lang;
    resetHistoryBase();
    await Promise.all([hydrateSourceThumbnails(), hydrateAssetPreviews()]);
  } catch (e) {
    console.error("[reloadFromStore] Failed to reload app data:", e);
  }
}

async function discardRestoredDraft() {
  if (!draftLifecycle.draftRestored.value) return;
  // 新規(未保存)アプリの下書き: 破棄=完全削除でセーブポイントが存在しないため、
  // 削除後は編集対象が無くなり一覧へ戻る(このとき hot-exit flush を通すと
  // 下書きが再保存されるため goBack ではなく直接遷移する)
  if (!appUid.value) {
    const name = localized(appData.value.appName) || appData.value.appID || t("editor_ui.draft_badge");
    const result = await (window as any).dialog.showMessageBox({
      type: "warning",
      buttons: [t("editor_ui.delete_draft"), t("common.cancel")],
      defaultId: 1,
      cancelId: 1,
      message: t("editor_ui.delete_draft_confirm", { name }),
    });
    if (result.response !== 0) return;
    // endSession: 遷移で unmount するまでの間の文書の変化で下書きを書き戻さない（#117 E3）
    await draftLifecycle.discard({ endSession: true });
    await router.push("/applist");
    return;
  }
  const result = await (window as any).dialog.showMessageBox({
    type: "warning",
    buttons: [t("editor_ui.discard_draft"), t("common.cancel")],
    defaultId: 1,
    cancelId: 1,
    message: t("editor_ui.discard_draft_confirm"),
  });
  if (result.response !== 0) return;
  await draftLifecycle.discard();
  await reloadFromStore();
  // 保存版を読み直し履歴の基点を戻し終えたので、破棄済みの印を解く（以後の最初の 1 回の編集も
  // 下書きに残す）
  draftLifecycle.endDiscardGuard();
}

async function chooseAppExport(hasSaved: boolean) {
  const buttons = hasSaved
    ? [
        t("editor_ui.export_save_and_run"),
        t("editor_ui.export_saved_only"),
        t("common.cancel"),
      ]
    : [t("editor_ui.export_save_and_run"), t("common.cancel")];
  const result = await (window as any).dialog.showMessageBox({
    type: "info",
    buttons,
    cancelId: buttons.length - 1,
    message: t("editor_ui.export_dirty_prompt"),
  });
  if (result.response === 0) return "save" as const;
  if (hasSaved && result.response === 1) return "saved" as const;
  return "cancel" as const;
}

// 書き出し前チェック。アプリの sources から鍵が要る provider（google/mapbox）を
// 集め、各 kind についてアプリ単位キー・設定ページ既定公開用キーの両方が空かを判定する
// （renderer は既にどちらの値も参照可能 — 新規 IPC 不要）。
// 戻り値: undefined = プロンプト不要 / null = ユーザーがキャンセル / object = 入力値（空欄可）
const exportKeyPromptVisible = ref(false);
const exportKeyPromptMissingKinds = ref<Array<"google" | "mapbox">>([]);
let exportKeyPromptResolve: ((value: { googleApiKey?: string; mapboxToken?: string } | null) => void) | null = null;

function onExportKeyPromptSubmit(value: { googleApiKey?: string; mapboxToken?: string } | null) {
  exportKeyPromptVisible.value = false;
  exportKeyPromptResolve?.(value);
  exportKeyPromptResolve = null;
}

async function resolveExportOverrideKeys(
  document: any,
): Promise<{ googleApiKey?: string; mapboxToken?: string } | null | undefined> {
  const kinds = new Set<"google" | "mapbox">();
  for (const raw of document.sources || []) {
    // kind は差分保持モデルではアプリ側に無いためマスタから引く。
    // usesGoogleAttribution と同じ「kind 優先・maptype フォールバック」で引き、
    // 旧保存形（kind が無く maptype が google_*）の API キー判定も再保存後と同じにする
    const source = normalizeSource(raw, document.lang);
    if (source.sourceType === "maplat") continue;
    const resolved = resolveAppSource(source, baseMapLookup.value);
    const kind = resolved.ok ? baseMapProviderKindOf(resolved.master.data) : null;
    if (requiresProviderKey(kind)) kinds.add(kind as "google" | "mapbox");
  }
  const missing: Array<"google" | "mapbox"> = [];
  for (const kind of kinds) {
    const appKey =
      kind === "google" ? document.httpSettings?.googleApiKey : document.httpSettings?.mapboxToken;
    if (appKey) continue;
    const defaultKey = await window.settings.get(
      kind === "google" ? "defaultPublishGoogleApiKey" : "defaultPublishMapboxToken",
    );
    if (defaultKey) continue;
    missing.push(kind);
  }
  if (missing.length === 0) return undefined;
  exportKeyPromptMissingKinds.value = missing;
  exportKeyPromptVisible.value = true;
  return await new Promise((resolve) => {
    exportKeyPromptResolve = resolve;
  });
}

// editor-appexport-dialog（人間決定「ボタン => 確認ダイアログ => 実施、と、地図のエクスポートと
// 揃えてもらえないですか？」）: アプリの書き出しも地図の書き出しと同じく小窓で中身を選んでから実施する。
// 開くたびに既定（タイルを含める）へ戻し、選んだ内容を覚えない（地図の書き出しの選択肢と同じ扱い）。
// 地図側の askMapExportOptions / mapExportOptions / closeMapExportOptions（src/views/MapEdit.vue）と同型。
const appExportOptionsVisible = ref(false);
const appExportOptions = ref<{ includeTiles: boolean }>({ includeTiles: true });
let appExportOptionsResolve: ((value: { includeTiles: boolean } | null) => void) | null = null;

const askAppExportOptions = (): Promise<{ includeTiles: boolean } | null> => {
  appExportOptions.value = { includeTiles: true };
  appExportOptionsVisible.value = true;
  return new Promise((resolve) => {
    appExportOptionsResolve = resolve;
  });
};
const closeAppExportOptions = (value: { includeTiles: boolean } | null) => {
  appExportOptionsVisible.value = false;
  const resolve = appExportOptionsResolve;
  appExportOptionsResolve = null;
  resolve?.(value ? { ...value } : null);
};
// キーボードに対してモーダル（フォーカス・Tab・Esc・閉じたら戻る）は共通の部品
const appExportDialogRoot = ref<HTMLElement | null>(null);
useModalDialog({ root: appExportDialogRoot, open: () => appExportOptionsVisible.value, onEscape: () => closeAppExportOptions(null) });

// 帰属表記が要るのに無い地図・ベースマップをソースに持つアプリは書き出さない。
// Viewer は帰属表記を既定値で埋めないので、そのまま書き出すと帰属表記の無い地図が公開される。
// 止めた理由は操作のエラーとして出し、どの地図かを detail に並べる（ソースの欄にも同じ警告が出ている）。
// 判定は一覧の印（ResourceDiagnosticsService）と同じ関数で行う。マスタは書き出しの直前に引き直す
async function sourcesWithoutAttribution(saved: { sources?: unknown; lang?: string } | null | undefined): Promise<string[]> {
  if (!saved) return [];
  const lang = saved.lang || "ja";
  const rawSources: unknown[] = Array.isArray(saved.sources) ? saved.sources : [];
  const sources = rawSources.map((source) => normalizeSource(source, lang));
  await refreshBaseMapMasters();
  const mapDocs = new Map<string, { attr?: unknown; mapID?: unknown; slug?: unknown } | null>();
  for (const source of sources) {
    if (source.sourceType !== "maplat" || mapDocs.has(source.mapUid)) continue;
    mapDocs.set(source.mapUid, await window.mapedit.request(source.mapUid).catch(() => null));
  }
  return findSourcesWithoutAttribution(sources, baseMapLookup.value, (uid) => mapDocs.get(uid))
    .map((found) => found.name);
}

async function exportSavedApp(): Promise<boolean> {
  if (!appUid.value) return false;
  // 操作を始めるときに前の通知を消す（成功と後の失敗が並ばないように。ui-grammar §5.3）
  clearOperationNotice();
  const missingAttribution = await sourcesWithoutAttribution(await window.appedit.request(appUid.value));
  if (missingAttribution.length > 0) {
    notifyOperation({
      type: "error",
      message: t("appedit.export_blocked_missing_attribution"),
      detail: missingAttribution.join("\n"),
    });
    return false;
  }
  // 地図と同じ順序: 未保存のときの選択（runEditorExportDecision）→ この小窓 → 実施。
  // 小窓で取り消したら何もしない
  // MapLibre の版: 5 系のままで 6 系が要るベースマップがあれば、書き出しの小窓より前に確かめる（ここでは切り替えない）
  if (!(await confirmMaplibreExport(await window.appedit.request(appUid.value)))) return false;
  const exportOptions = await askAppExportOptions();
  if (!exportOptions) return false;
  try {
    const document = cloneDocument(await window.appedit.request(appUid.value));
    const overrideKeys = await resolveExportOverrideKeys(document);
    if (overrideKeys === null) return false; // ユーザーがオンザフライ入力をキャンセル
    const result = await window.appedit.export(document, overrideKeys ?? undefined, {
      includeTiles: exportOptions.includeTiles,
    });
    if (result.result === "Canceled") return false;
    if (result.result === "Error") {
      notifyOperation({
        type: "error",
        message: t("appedit.export_failed"),
        detail: result.message || "",
      });
      return false;
    }
    const warnings = (result.warnings || []).map((key) => t(key)).join("\n");
    notifyOperation({
      type: warnings ? "warning" : "success",
      message: t("appedit.export_success", { outDir: result.outDir }),
      detail: warnings,
    });
    return true;
  } catch (error) {
    notifyOperation({
      type: "error",
      message: t("appedit.export_failed"),
      detail: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

async function exportApp() {
  if (exporting.value || saving.value) return;
  exporting.value = true;
  try {
    await runEditorExportDecision({
      dirty: isDirty.value,
      hasSaved: !!appUid.value,
      choose: chooseAppExport,
      save: saveApp,
      exportSaved: exportSavedApp,
    });
  } finally {
    exporting.value = false;
  }
}

async function addMapSource(item: MapListItem) {
  if (item.previewDisabled) {
    previewError.value = t(item.previewDisabledReason || "appedit.preview.unavailable");
    return;
  }
  // sources参照はuid正準 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。表示用にslug(mapSlug)/titleを併せて保持する
  if (appData.value.sources.some((source) => source.mapUid === item.uid && source.sourceType === "maplat")) return;
  appData.value.sources.push({
    sourceType: "maplat",
    mapUid: item.uid,
    mapSlug: item.mapID,
    title: item.title,
    label: { ...normalizeLangObject(item.title) },
    role: "maplat",
    startFrom: appData.value.sources.length === 0,
    thumbnail: item.image || undefined,
  });
  ensureSingleStartFrom();
  openLastSourceCard();
  recordHistory();
}

function addBaseMapSource(item: BaseMapItem) {
  if (appData.value.sources.some((source) => source.mapUid === item.mapID && source.sourceType !== "maplat")) return;
  // マスタの全コピーはやめ、参照（baseMapUid）＋空の上書きだけを持つ。
  // マスタ由来値（url / zoom / 帰属 / ライセンス / サムネイル）は書き出し・プレビュー時に
  // マスタから読む。∴ merc の url 導出も選択時点ではなく composeBaseMapSettingFile が行い、
  // 旧形にあった「選択時点 slug が取り残される」乖離が構造的に消える。
  const source = createAppSourceFromBaseMap(
    { uid: item.uid, mapID: item.mapID, data: item.data || {} },
    appData.value.lang,
  ) as AppSource;
  source.thumbnail = item.thumbnailUrl || undefined;
  appData.value.sources.push(source);
  ensureSingleStartFrom();
  openLastSourceCard();
  recordHistory();
}

function removeSource(index: number) {
  appData.value.sources.splice(index, 1);
  ensureSingleStartFrom();
  recordHistory();
}

function moveSource(index: number, delta: number) {
  const target = index + delta;
  if (target < 0 || target >= appData.value.sources.length) return;
  const [item] = appData.value.sources.splice(index, 1);
  appData.value.sources.splice(target, 0, item);
  recordHistory();
}

function setStartFrom(source: AppSource) {
  appData.value.sources.forEach((item) => {
    item.startFrom = item === source;
  });
  appData.value.startFrom = source.mapUid;
  recordHistory();
}

function ensureSingleStartFrom() {
  const selected = appData.value.sources.find((source) => source.startFrom);
  if (!selected && appData.value.sources[0]) appData.value.sources[0].startFrom = true;
  appData.value.startFrom = appData.value.sources.find((source) => source.startFrom)?.mapUid;
}

// 題は、アプリで上書きした表示ラベル → ベースマップのマスタの題 → 追加したときに控えた題 → ID の順。
// 控えた題（source.title）は保存されないので、開き直したあとはマスタから引く（引かないと ID が出る）
function sourceTitle(source: AppSource): string {
  const label = localized(source.label);
  if (label) return label;
  if (source.sourceType !== "maplat") {
    const resolved = resolveAppSource(source, baseMapLookup.value);
    if (resolved.ok) {
      // 足したときに控える題と同じ（マスタの題）を先に。題が無いマスタだけ、一覧の行と同じ表示名（ラベル → ID）
      const data = resolved.master.data as Record<string, any>;
      const title = resolveBaseMapRuntimeText(data.title, currentLang.value, data.lang || appData.value.lang || "en");
      const text = title || resolveBaseMapSelectorText({ defaultLang: appData.value.lang, ...data }, currentLang.value);
      if (text) return text;
    }
  }
  return source.title || sourceIdLabel(source);
}

// ソースのカードの開閉（見た目だけ。保存しない）。開いた直後は 1 枚目だけ開き、足したカードは開く。
// 5 枚あるとき、1 枚が 300 px を超えるカードを全部開いたままだと、3 枚目から画面の外になる
const openSourceKeys = ref<Set<string>>(new Set());
const sourceCardKey = (source: AppSource): string => `${source.sourceType}:${source.mapUid}`;
const isSourceCardOpen = (source: AppSource): boolean => openSourceKeys.value.has(sourceCardKey(source));
// カードの中の誤り・注意（AppSourceEditor が知らせる）。畳んでいる間は、見出しの下に同じ文を出す
const sourceCardProblems = ref<Record<string, DiagnosticItem[]>>({});
function setSourceCardProblems(source: AppSource, items: DiagnosticItem[]): void {
  sourceCardProblems.value = { ...sourceCardProblems.value, [sourceCardKey(source)]: items };
}
function toggleSourceCard(source: AppSource): void {
  const next = new Set(openSourceKeys.value);
  const key = sourceCardKey(source);
  if (!next.delete(key)) next.add(key);
  openSourceKeys.value = next;
}
function setAllSourceCards(open: boolean): void {
  openSourceKeys.value = new Set(open ? appData.value.sources.map(sourceCardKey) : []);
}
function openLastSourceCard(): void {
  const last = appData.value.sources[appData.value.sources.length - 1];
  if (last) openSourceKeys.value = new Set([...openSourceKeys.value, sourceCardKey(last)]);
}

// 選択済みソースのID表示: maplatはuidではなく表示用slugを出す (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
function sourceIdLabel(source: AppSource): string {
  return source.sourceType === "maplat" ? source.mapSlug || source.mapUid : source.mapUid;
}

// selector 左ペインの行を ResourceMasterRow へ統一。
// added 判定（追加済み=青=selected=true）・disabledReason（previewDisabled 理由表示）・
// スラッグ重複除去（metadata から mapID を除外、slug 行が表示するため）を反映。
function isMapSourceAdded(uid: string): boolean {
  return appData.value.sources.some((source) => source.mapUid === uid && source.sourceType === "maplat");
}
function isBaseMapSourceAdded(mapID: string): boolean {
  return appData.value.sources.some((source) => source.mapUid === mapID && source.sourceType !== "maplat");
}
function asResourceListRowFromMap(item: MapListRow): ResourceListItemViewModel {
  const added = isMapSourceAdded(item.uid);
  const previewDisabled = !!item.previewDisabled;
  return {
    uid: item.uid,
    slug: item.mapID,
    title: item.title || item.mapID,
    thumbnailUrl: item.image ?? null,
    metadata: [],
    badges: [],
    // 追加済み=selected=true（青）。disabled より selected を優先
    selected: added,
    hasDraft: false,
    actions: [],
    // previewDisabled 理由を常時表示（added でない場合のみ）
    disabledReason: !added && previewDisabled ? t(item.previewDisabledReason || "appedit.preview.unavailable") : undefined,
  };
}

function asResourceListRowFromBaseMap(item: BaseMapCatalogItem): ResourceListItemViewModel {
  // resolveBaseMapSelectorText で label → title → mapID の順に解決（AppEdit.vue:1035-1040 と同形式）
  const title = resolveBaseMapSelectorText(
    { mapID: item.mapID, defaultLang: appData.value.lang, ...(item.data || {}) },
    appData.value.lang,
  );
  const added = isBaseMapSourceAdded(item.mapID);
  return {
    uid: item.uid,
    slug: String(item.mapID),
    title,
    thumbnailUrl: item.thumbnailUrl ?? null,
    // スラッグ重複除去。slug 行が mapID を表示するため scope のみ残す（存在する場合）
    metadata: item.scope ? [item.scope] : [],
    badges: [],
    // 追加済み=selected=true（青）
    selected: added,
    hasDraft: false,
    actions: [],
  };
}

function sourceThumbnail(source: AppSource): string {
  if (source.sourceType === "builtin") return builtinThumbnails[source.mapUid] || noImage;
  return source.thumbnail || noImage;
}

function translatePreviewError(e: unknown): string {
  // 対応点・必須エッジが三角網に合わない地図（MaplatEditor#375）。どの層のどの対応点・どの必須エッジかを出す
  const issues = tinInputIssuesFromError(e);
  if (issues) {
    const message = tinInputIssueMessage(issues[0], tinInputLayerLabel(t, issues[0].layerIndex));
    return t(message.key, message.params);
  }
  const message = e instanceof Error ? e.message : String(e);
  return message.startsWith("appedit.") ? t(message) : message;
}

// プレビュー表示言語(空=アプリ既定)。切替時はセッションを作り直す
const previewLang = ref<"" | LangCode>("");

async function changePreviewLang(lang: string) {
  previewLang.value = lang as "" | LangCode;
  await renderPreview();
}

async function renderPreview() {
  // 描き直すたびに前のプレビューの警告だけを消す（警告の無い描き直しで古い警告が残らないように。
  // 書き出しの結果は消さない）
  clearOperationNotice("preview");
  destroyPreview();
  previewError.value = null;
  if (appData.value.sources.length === 0) {
    previewError.value = t("appedit.preview.no_sources");
    return;
  }
  await nextTick();
  try {
    const result = await window.appedit.preparePreview(createPreviewDocument());
    previewUrl.value = result.url;
    // main 解決層からの警告 (missing/duplicate POI 参照等) を export と同じ形式で表示する
    const warnings = (result.warnings || []).map((key) => t(key)).join("\n");
    if (warnings) {
      notifyOperation({ origin: "preview",
        type: "warning",
        message: t("appedit.preview_warnings"),
        detail: warnings,
      });
    }
  } catch (e) {
    console.error("[AppEdit] Preview failed:", e);
    previewError.value = translatePreviewError(e);
    destroyPreview();
  }
}

function destroyPreview() {
  previewUrl.value = "";
}

function createPreviewDocument(): AppDocument {
  const document = cloneDocument(appData.value);
  if (previewLang.value) document.lang = previewLang.value;
  // sourcesはAppSource形のままmainプロセスへ渡し、composeViewerSourceで正規化する
  return document;
}

// --- POIデータタブ配線  ---
// 真実の器は appData.pois 配列 1 つ。順番変更/上書き/解除/追加は PoiReferenceEditor が
// 配列ごと差し替えの update:pois で返すので、ここでは反映 + 履歴記録だけを行う。
// 冒頭のガードは MapEdit と同一形。read-only は UI の入口を閉じるだけなので、
// 書き込みの唯一の出口であるここでも未対応形式を弾く (二重防御)。
// 保存形の決定 (空ならキー削除 / 単独形の維持 / 素ラッパーの退化) は両画面で
// 完全に同一なので、書き込み側の関所 writeDocumentPois へ寄せた (恒久指示: 同一扱い処理は
// 共通実装へ徹底)。読み込み側の acceptDocumentPois と対称の位置づけ。
// 履歴記録の方式 (AppEdit は明示 recordHistory / MapEdit は deep-watch) は所属先の差。
function onPoisChange(next: unknown[]) {
  if (!poisGuard.acceptsWrite()) return;
  writeDocumentPois(appData.value, next, appData.value.pois);
  recordHistory();
}
</script>

<template>
  <div class="d-flex flex-column h-100 text-start">
    <DraftConflictDialog
      :visible="!!draftLifecycle.conflictDraft.value"
      @discard="draftLifecycle.resolveConflict('discard')"
      @apply="draftLifecycle.resolveConflict('apply')"
    />
    <EditorBusyOverlay
      :visible="saving || exporting"
      :label="saving ? t('editor_ui.save_state.saving') : t('editor_ui.busy_exporting')"
    />
    <EditorActionHeader
      :title="displayTitle"
      :save-state="saveState"
      :active-lang="currentLang"
      :language-options="SUPPORTED_LANGUAGES"
      :can-undo="canUndo"
      :can-redo="canRedo"
      :save-disabled="!!saveValidationError || !!saveOperationError || !isDirty"
      :saving="saving"
      :actions-disabled="exporting"
      :discard-draft-visible="saveState === 'draft-restored'"
      @back="goBack"
      @update:active-lang="currentLang = $event"
      @undo="performUndo"
      @redo="performRedo"
      @save="saveApp"
      @discard-draft="discardRestoredDraft"
    >
      <template #actions="{ disabled }">
        <button
          type="button"
          class="btn btn-sm btn-outline-primary"
          data-editor-action="export"
          :disabled="disabled || exporting"
          @click="exportApp"
        >
          {{ t("editor_ui.export_button") }}
        </button>
      </template>
    </EditorActionHeader>
    <OperationNotice />

    <!-- 同型(MapEdit): 保存 operation エラーはアクションヘッダ直下に常時可視で表示する。
         旧配置(メタデータフォーム最下部)ではスクロールしないと見えず、保存失敗が伝わらなかった -->
    <DiagnosticFeedback
      v-if="saveOperationError"
      scope="operation"
      dismissible
      :items="[{ key: 'save-error', severity: 'danger', message: saveOperationError }]"
      @dismiss="saveOperationError = null"
    />

    <!-- EditorTabs primitive + 語彙(メタデータ編集/地図選択/POI選択/プレビュー) -->
    <div class="px-4 mt-2">
      <EditorTabs
        :model-value="activeTab"
        :tabs="[
          { key: 'metadata', labelKey: 'editor_ui.tabs.metadata' },
          { key: 'sources', labelKey: 'editor_ui.tabs.maps', testid: 'app-sources-tab' },
          { key: 'pois', labelKey: 'editor_ui.tabs.pois' },
          { key: 'preview', labelKey: 'editor_ui.tabs.preview' },
        ]"
        @update:model-value="activeTab = $event as typeof activeTab"
      />
    </div>

    <!-- タブ直下の 1 行メニューバー。地図領域（iframe）の外に置く操作 UI の置き場。
         現在の住人はプレビュー言語切替のみだが、将来の追加操作 UI もここへ足す。
         旧実装は .preview-lang の絶対配置で iframe に重なり、viewer のコンパス UI と
         同じ場所を奪い合っていた。
         バーはプレビュータブでのみ表示する（他タブで空のバーが縦幅を食うのを避ける）。
         #previewLang は tests/e2e/preview-restart.spec.ts が使うため必ず維持する -->
    <!-- NOTE: d-flex は使わない。Bootstrap の .d-flex は display:flex !important であり、
         v-show が付けるインライン display:none に勝ってしまう（他タブでバーが消えなくなる）。
         ∴ flex 化は下の scoped style（.editor-tabbar-actions）で行う -->
    <div v-show="activeTab === 'preview'"
         class="editor-tabbar-actions px-4 py-1 border-bottom align-items-center justify-content-end gap-2"
         data-testid="app-preview-toolbar">
      <label class="small fw-bold mb-0" for="previewLang">{{ t("appedit.preview_lang") }}</label>
      <select
        id="previewLang"
        class="form-select form-select-sm w-auto"
        :value="previewLang"
        @change="changePreviewLang(($event.target as HTMLSelectElement).value)"
      >
        <option value="">{{ t("appedit.preview_lang_default") }}</option>
        <option v-for="(v, k) in langsMap" :key="k" :value="k">{{ t("common." + v) }}</option>
      </select>
    </div>

    <div class="flex-grow-1 position-relative overflow-hidden bg-white border-top">
      <div v-show="activeTab === 'metadata'" class="h-100 overflow-auto p-3">
        <form class="container-fluid" @submit.prevent>
          <!-- Row 1 (b決定2): 先頭は タイトル → スラッグ (ID) → デフォルト言語 -->
          <div class="row g-1 mb-2">
            <div class="col-md-4">
              <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("appedit.app_name") }} <LangValueChips :model-value="appData.title" :active-lang="currentLang" :default-lang="appData.lang" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /></div>
              <input data-testid="app-title" v-model="titleText" type="text" class="form-control form-control-sm" :class="appTitleMissing ? 'is-invalid' : ''" @input="recordHistory">
              <DiagnosticFeedback v-if="appTitleMissing" scope="field" :items="[{ key: 'title-required', severity: 'danger', message: t('appedit.no_app_name') }]" />
            </div>
            <!-- App ID フィールド : 共通 SlugField(可用性診断+予約 lifecycle 内蔵)。
                 手動一意性確認ボタンは撤去(debounce 自動確認 + 保存時 confirmForSave へ機構置換) -->
            <div class="col-md-5">
              <SlugField
                ref="slugField"
                :model-value="appData.appID"
                asset-kind="app"
                :asset-uid="appUid || newAppUid"
                :draft-uid="appUid || newAppUid"
                :original-slug="confirmedSlug"
                :required="true"
                :disabled="translationMode"
                input-testid="app-id"
                @update:model-value="onAppIDLiveInput"
                @state-change="slugFieldState = $event"
              />
            </div>
            <div class="col-md-3">
              <label class="form-label fw-bold small mb-0" for="appDocumentLanguage">
                {{ t("editor_ui.default_lang_label") }}
              </label>
              <select
                id="appDocumentLanguage"
                class="form-select form-select-sm"
                data-editor-document-language
                :value="appData.lang"
                :disabled="translationMode"
                @change="setDocumentLanguage(($event.target as HTMLSelectElement).value as LangCode)"
              >
                <option
                  v-for="language in SUPPORTED_LANGUAGES"
                  :key="language.code"
                  :value="language.code"
                >
                  {{ language.nativeName }}
                </option>
              </select>
            </div>
          </div>
          <div class="row g-1 mb-2">
            <div class="col-12">
              <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("appedit.description") }} <LangValueChips :model-value="appData.description" :active-lang="currentLang" :default-lang="appData.lang" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('appedit.description_note')" :ariaLabel="t('appedit.description_note')" /></div>
              <textarea v-model="descriptionText" class="form-control form-control-sm" rows="5" @input="recordHistory" />
            </div>
          </div>
          <div class="row g-1 mb-2">
            <div class="col-md-7">
              <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("appedit.keywords") }} <LangValueChips :model-value="appData.keywords" :active-lang="currentLang" :default-lang="appData.lang" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /></div>
              <input data-testid="app-keywords" v-model="keywordsText" type="text" class="form-control form-control-sm" @input="recordHistory">
            </div>
            <div class="col-md-5">
              <label class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("appedit.site_url") }} <ContextHelp :text="t('appedit.site_url_note')" :ariaLabel="t('appedit.site_url_note')" /></label>
              <input v-model="appData.siteUrl" type="url" class="form-control form-control-sm" placeholder="https://example.com/myapp/" :disabled="translationMode" @input="recordHistory">
            </div>
          </div>
          <AppAboutEditor
            class="my-3"
            :model-value="appData.about"
            :app-name="appData.appName"
            :description="appData.description"
            :active-lang="currentLang"
            :default-lang="appData.lang"
            :language-options="SUPPORTED_LANGUAGES"
            :structure-disabled="translationMode"
            @select-language="selectEditorLanguage"
            @update:model-value="updateAbout"
          />
          <div class="row g-1">
            <div class="col-12">
              <label class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("appedit.extra_info") }} <ContextHelp :text="t('appedit.extra_info_note')" :ariaLabel="t('appedit.extra_info_note')" /></label>
              <textarea v-model="appData.extraInfo" class="form-control form-control-sm font-monospace" rows="8" :disabled="translationMode" @input="recordHistory" />
            </div>
          </div>
          <div class="row g-1 mb-2">
            <div class="col-12">
              <label class="form-label fw-bold small mb-0 d-flex align-items-center gap-1" data-testid="app-coverage-label">{{ t("appedit.app_coverage") }} <ContextHelp :text="t('appedit.app_coverage_note')" :ariaLabel="t('appedit.app_coverage_note')" /></label>
              <div class="d-flex align-items-center gap-2 flex-wrap">
                <span class="small font-monospace">{{ bboxLabel(appData.coverageLngLats ?? appCoverageAuto.autoCoverage.value) }}</span>
                <button
                  type="button"
                  class="btn btn-sm btn-outline-primary"
                  data-testid="app-coverage-pick-button"
                  :disabled="translationMode"
                  @click="appCoverageModalVisible = true"
                >
                  {{ t("appedit.envelope_pick") }}
                </button>
                <button
                  v-if="appData.coverageLngLats"
                  type="button"
                  class="btn btn-sm btn-outline-danger"
                  :disabled="translationMode"
                  @click="applyAppCoverage(null)"
                >
                  {{ t("appedit.envelope_clear") }}
                </button>
              </div>
            </div>
          </div>
          <section class="settings-section mt-3">
            <h5>{{ t("appedit.http_settings") }}</h5>
            <div class="row g-2">
              <div class="col-md-2">
                <label class="form-label small fw-bold">{{ t("appedit.preview_port") }}</label>
                <input v-model.number="appData.httpSettings.previewPort" type="number" min="1" max="65535" class="form-control form-control-sm" :disabled="translationMode" @change="recordHistory">
              </div>
              <div class="col-md-10">
                <label class="form-label small fw-bold">{{ t("appedit.http_toggles") }}</label>
                <div class="toggle-grid">
                  <!-- 8 トグルへ ContextHelp を追加。PWA は @change="onPwaToggle" で
                       キャッシュの強制を 1 履歴レコードへ畳む。
                       キャッシュは PWA 従属（判定点は pwaEnabled computed 1 つ） -->
                  <label class="form-check"><input v-model="appData.httpSettings.pwaManifest" type="checkbox" class="form-check-input" data-testid="app-pwa-toggle" :disabled="translationMode" @change="onPwaToggle"> {{ t("appedit.pwa_manifest") }} <ContextHelp :text="t('appedit.pwa_manifest_note')" :ariaLabel="t('appedit.pwa_manifest_note')" /></label>
                  <label class="form-check"><input v-model="appData.httpSettings.overlay" type="checkbox" class="form-check-input" :disabled="translationMode" @change="recordHistory"> {{ t("appedit.overlay_ui") }} <ContextHelp :text="t('appedit.overlay_ui_note')" :ariaLabel="t('appedit.overlay_ui_note')" /></label>
                  <label class="form-check"><input v-model="appData.httpSettings.enableHideMarker" type="checkbox" class="form-check-input" :disabled="translationMode" @change="recordHistory"> {{ t("appedit.hide_marker_ui") }} <ContextHelp :text="t('appedit.hide_marker_ui_note')" :ariaLabel="t('appedit.hide_marker_ui_note')" /></label>
                  <label class="form-check"><input v-model="appData.httpSettings.enableMarkerList" type="checkbox" class="form-check-input" :disabled="translationMode" @change="recordHistory"> {{ t("appedit.marker_list_ui") }} <ContextHelp :text="t('appedit.marker_list_ui_note')" :ariaLabel="t('appedit.marker_list_ui_note')" /></label>
                  <label class="form-check"><input v-model="appData.httpSettings.enableBorder" type="checkbox" class="form-check-input" :disabled="translationMode" @change="recordHistory"> {{ t("appedit.border_ui") }} <ContextHelp :text="t('appedit.border_ui_note')" :ariaLabel="t('appedit.border_ui_note')" /></label>
                  <label class="form-check"><input v-model="appData.httpSettings.enableCache" type="checkbox" class="form-check-input" :disabled="translationMode || !pwaEnabled" @change="recordHistory"> {{ t("appedit.cache_ui") }} <ContextHelp :text="t('appedit.cache_ui_note')" :ariaLabel="t('appedit.cache_ui_note')" /></label>
                  <label class="form-check"><input v-model="appData.httpSettings.stateUrl" type="checkbox" class="form-check-input" :disabled="translationMode" @change="recordHistory"> {{ t("appedit.state_url") }} <ContextHelp :text="t('appedit.state_url_note')" :ariaLabel="t('appedit.state_url_note')" /></label>
                  <label class="form-check"><input v-model="appData.httpSettings.enableShare" type="checkbox" class="form-check-input" :disabled="translationMode" @change="recordHistory"> {{ t("appedit.share_ui") }} <ContextHelp :text="t('appedit.share_ui_note')" :ariaLabel="t('appedit.share_ui_note')" /></label>
                </div>
              </div>
              <!-- MapLibre GL JS の版。ラジオは v-model を使わない: 6 は確認の窓（confirmSwitchToMaplibre6）を通したときだけ書く。
                   6 のラジオは @click.prevent で、確認の前に表示が 6 に変わらないようにする -->
              <div class="col-12" data-testid="app-maplibre-version">
                <label class="form-label small fw-bold">{{ t("appedit.maplibre_version") }} <ContextHelp :text="t('appedit.maplibre_version_note')" :ariaLabel="t('appedit.maplibre_version_note')" /></label>
                <div class="d-flex gap-3">
                  <label class="form-check"><input type="radio" class="form-check-input" name="app-maplibre-version" data-testid="app-maplibre-version-5" :checked="appData.maplibreMajorVersion === 5" :disabled="translationMode" @change="selectMaplibre5"> {{ t("appedit.maplibre_version_5") }}</label>
                  <label class="form-check"><input type="radio" class="form-check-input" name="app-maplibre-version" data-testid="app-maplibre-version-6" :checked="appData.maplibreMajorVersion === 6" :disabled="translationMode" @click.prevent="confirmSwitchToMaplibre6"> {{ t("appedit.maplibre_version_6") }}</label>
                </div>
                <div v-if="appMaplibreFindings.needs.length" class="mt-1" data-testid="app-maplibre-version-warning">
                  <DiagnosticFeedback scope="section" :items="appMaplibreFindings.needs" />
                  <button type="button" class="btn btn-sm btn-outline-primary mt-1" data-testid="app-maplibre-version-switch-6" :disabled="translationMode" @click="confirmSwitchToMaplibre6">{{ t("appedit.maplibre_version_switch_6") }}</button>
                </div>
                <DiagnosticFeedback v-if="appMaplibreFindings.unknown.length" class="mt-1" scope="section" data-testid="app-maplibre-version-info" :items="appMaplibreFindings.unknown" />
              </div>
              <div class="col-md-4">
                <label class="form-label small fw-bold">{{ t("appedit.mapbox_token") }}</label>
                <input v-model="appData.httpSettings.mapboxToken" type="text" class="form-control form-control-sm" :disabled="translationMode" @input="recordHistory">
              </div>
              <div class="col-md-4">
                <label class="form-label small fw-bold">{{ t("appedit.google_api_key") }}</label>
                <input v-model="appData.httpSettings.googleApiKey" type="text" class="form-control form-control-sm" :disabled="translationMode" @input="recordHistory">
              </div>
            </div>
          </section>

          <section class="settings-section mt-3">
            <h5>{{ t("appedit.app_settings") }}</h5>
            <div class="row g-2">
              <div class="col-md-4">
                <label class="form-label small fw-bold">{{ t("appedit.splash") }}</label>
                <div class="d-flex align-items-center gap-2">
                  <input v-model="appData.appSettings.splash" type="text" class="form-control form-control-sm" readonly data-testid="appedit-splash-name">
                  <button type="button" class="btn btn-sm btn-outline-secondary text-nowrap" data-testid="appedit-splash-upload" :disabled="translationMode" @click="uploadSplash">{{ t("appedit.upload") }}</button>
                </div>
                <img v-if="splashPreviewUrl" :src="splashPreviewUrl" class="asset-preview mt-1" data-testid="appedit-splash-preview" alt="splash">
              </div>
              <div class="col-md-2">
                <label class="form-label small fw-bold">{{ t("appedit.home_lng") }}</label>
                <input :value="appData.appSettings.homeLng ?? ''" type="number" step="0.000001" class="form-control form-control-sm" :disabled="translationMode" @change="appData.appSettings.homeLng = finiteOrNull(($event.target as HTMLInputElement).value); recordHistory()">
              </div>
              <div class="col-md-2">
                <label class="form-label small fw-bold">{{ t("appedit.home_lat") }}</label>
                <input :value="appData.appSettings.homeLat ?? ''" type="number" step="0.000001" class="form-control form-control-sm" :disabled="translationMode" @change="appData.appSettings.homeLat = finiteOrNull(($event.target as HTMLInputElement).value); recordHistory()">
              </div>
              <div class="col-md-2 d-flex align-items-end">
                <!-- 推定は入力欄の横の副次の操作なので、隣のボタンと同じ class にする（btn-light は地図に重ねる道具用） -->
                <button type="button" class="btn btn-sm btn-outline-secondary text-nowrap mb-1" data-testid="app-edit-estimate-home" :disabled="translationMode || !(appData.coverageLngLats ?? appCoverageAuto.autoCoverage.value)" @click="estimateHomeFromSources">
                  {{ t("common.estimate") }}
                </button>
                <button type="button" class="btn btn-sm btn-outline-secondary text-nowrap mb-1 ms-1" data-testid="app-home-pick" :disabled="translationMode" @click="openHomePositionModal">{{ t("appedit.home_pick") }}</button>
              </div>
              <div class="col-md-2">
                <label class="form-label small fw-bold">{{ t("appedit.default_zoom") }}</label>
                <input v-model.number="appData.appSettings.defaultZoom" type="number" min="0" max="28" class="form-control form-control-sm" :disabled="translationMode" @change="recordHistory">
              </div>
            </div>
          </section>

          <!-- PWA 従属 UI の判定点は pwaEnabled computed 1 つ（キャッシュの :disabled と共有） -->
          <section v-if="pwaEnabled" class="settings-section mt-3">
            <h5>{{ t("appedit.manifest_settings") }}</h5>
            <div class="row g-2">
              <div class="col-md-4">
                <div class="form-label small fw-bold d-flex align-items-center gap-1">{{ t("appedit.manifest_name") }} <LangValueChips :model-value="appData.manifestSettings.name" :active-lang="currentLang" :default-lang="appData.lang" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /></div>
                <input data-testid="app-manifest-name" v-model="manifestNameText" type="text" class="form-control form-control-sm" @input="recordHistory">
              </div>
              <div class="col-md-3">
                <div class="form-label small fw-bold d-flex align-items-center gap-1">{{ t("appedit.manifest_short_name") }} <LangValueChips :model-value="appData.manifestSettings.shortName" :active-lang="currentLang" :default-lang="appData.lang" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /></div>
                <input data-testid="app-manifest-short-name" v-model="manifestShortNameText" type="text" class="form-control form-control-sm" @input="recordHistory">
              </div>
              <div class="col-md-2">
                <label class="form-label small fw-bold">{{ t("appedit.manifest_background_color") }}</label>
                <input v-model="appData.manifestSettings.backgroundColor" type="color" class="form-control form-control-sm form-control-color" :disabled="translationMode" @input="recordHistory">
              </div>
              <div class="col-md-2">
                <label class="form-label small fw-bold">{{ t("appedit.manifest_theme_color") }}</label>
                <input v-model="appData.manifestSettings.themeColor" type="color" class="form-control form-control-sm form-control-color" :disabled="translationMode" @input="recordHistory">
              </div>
              <div class="col-md-3">
                <label class="form-label small fw-bold">{{ t("appedit.manifest_display") }}</label>
                <select v-model="appData.manifestSettings.display" class="form-select form-select-sm" :disabled="translationMode" @change="recordHistory">
                  <option value="standalone">standalone</option>
                  <option value="fullscreen">fullscreen</option>
                  <option value="minimal-ui">minimal-ui</option>
                  <option value="browser">browser</option>
                </select>
              </div>
              <div class="col-md-4">
                <label class="form-label small fw-bold">{{ t("appedit.manifest_start_url") }}</label>
                <input v-model="appData.manifestSettings.startUrl" type="text" class="form-control form-control-sm" :disabled="translationMode" @input="recordHistory">
              </div>
              <div class="col-md-4">
                <label class="form-label small fw-bold">{{ t("appedit.manifest_scope") }}</label>
                <input v-model="appData.manifestSettings.scope" type="text" class="form-control form-control-sm" :disabled="translationMode" @input="recordHistory">
              </div>
              <div class="col-md-6">
                <label class="form-label small fw-bold d-flex align-items-center gap-1">{{ t("appedit.manifest_icon_source") }} <ContextHelp :text="t('appedit.manifest_icon_note')" :ariaLabel="t('appedit.manifest_icon_note')" /></label>
                <div class="d-flex align-items-center gap-2">
                  <input v-model="appData.manifestSettings.iconSource" data-testid="appedit-icon-source" type="text" class="form-control form-control-sm" :class="{ 'is-invalid': !!assetUploadError }" readonly>
                  <button type="button" class="btn btn-sm btn-outline-secondary text-nowrap" data-testid="appedit-icon-upload" :disabled="translationMode" @click="uploadPwaIcon">{{ t("appedit.upload") }}</button>
                </div>
                <!-- inline text-danger から DF field へ -->
                <DiagnosticFeedback v-if="assetUploadError" scope="field" :items="[{ key: 'pwa-icon', severity: 'danger', message: assetUploadError }]" />
                <img v-if="iconPreviewUrl" :src="iconPreviewUrl" class="asset-preview mt-1" data-testid="appedit-icon-preview" alt="icon">
              </div>
            </div>
          </section>
        </form>
      </div>

      <ResourceSelector v-show="activeTab === 'sources'" class="p-3">
        <template #list>
          <div class="source-pane-toolbar pb-2">
            <div class="btn-group w-100 mb-2" role="group">
              <button class="btn btn-sm" :class="sourceListMode === 'maps' ? 'btn-primary' : 'btn-outline-primary'" @click="sourceListMode = 'maps'">
                {{ t("appedit.map_list") }}
              </button>
              <button data-testid="app-basemap-mode" class="btn btn-sm" :class="sourceListMode === 'baseMaps' ? 'btn-primary' : 'btn-outline-primary'" @click="sourceListMode = 'baseMaps'">
                {{ t("appedit.base_map_list") }}
              </button>
            </div>

          </div>
          <ResourceSelectorList
            :key="sourceListMode"
            :query="sourceListMode === 'maps' ? mapSearchQuery : baseMapSearchQuery"
            :adapter="sourceListMode === 'maps' ? mapSourceAdapter : baseMapSearchAdapter"
            :placeholder="sourceListMode === 'maps' ? t('appedit.search_maps_placeholder') : t('appedit.search_base_maps')"
            :input-testid="sourceListMode === 'baseMaps' ? 'app-basemap-search' : undefined"
            :spatial-context="appSourceSpatialView"
            @update:query="sourceListMode === 'maps' ? (mapSearchQuery = $event) : (baseMapSearchQuery = $event)"
            @toggle-spatial-context="appSourceSpatialContext.toggle"
          >
            <template #item="{ item }">
              <ResourceMasterRow
                v-if="sourceListMode === 'maps'"
                :item="asResourceListRowFromMap(item)"
                kind="map"
                variant="selector"
                :disabled="!isMapSourceAdded(item.uid) && !!item.previewDisabled"
                :data-testid="`app-map-row-${item.mapID}`"
                @select="addMapSource(item)"
              />
              <ResourceMasterRow
                v-else
                :item="asResourceListRowFromBaseMap(item)"
                kind="base-map"
                variant="selector"
                :disabled="false"
                :data-testid="`app-basemap-row-${item.mapID}`"
                @select="addBaseMapSource(item)"
              />
            </template>
          </ResourceSelectorList>
        </template>

        <template #selected>
          <div class="d-flex align-items-center justify-content-between gap-2 flex-wrap">
            <h5 class="mb-0">{{ t("appedit.selected_sources") }}</h5>
            <div v-if="appData.sources.length > 1" class="btn-group btn-group-sm" role="group" data-testid="app-source-cards-all">
              <button type="button" class="btn btn-outline-secondary" data-testid="app-source-cards-expand" @click="setAllSourceCards(true)">{{ t("appedit.cards_expand_all") }}</button>
              <button type="button" class="btn btn-outline-secondary" data-testid="app-source-cards-collapse" @click="setAllSourceCards(false)">{{ t("appedit.cards_collapse_all") }}</button>
            </div>
          </div>
          <ResourceEmptyState
            v-if="appData.sources.length === 0"
            icon-class="bi bi-map"
            :message="t('appedit.no_selected_sources')"
          />
          <div v-else class="selected-list">
            <div v-for="(source, index) in appData.sources" :key="`${source.sourceType}:${source.mapUid}`" class="selected-source border rounded p-2 mb-2" :data-testid="`app-selected-source-${source.mapUid}`">
              <div class="d-flex align-items-center justify-content-between gap-2 selected-source-head">
                <div class="d-flex align-items-center gap-2 min-w-0">
                  <button
                    type="button"
                    class="btn btn-sm btn-outline-secondary selected-source-toggle"
                    :aria-expanded="isSourceCardOpen(source)"
                    :aria-controls="`app-source-body-${index}`"
                    :aria-label="t(isSourceCardOpen(source) ? 'appedit.card_details_hide' : 'appedit.card_details_show')"
                    :title="t(isSourceCardOpen(source) ? 'appedit.card_details_hide' : 'appedit.card_details_show')"
                    :data-testid="`app-source-toggle-${source.mapUid}`"
                    @click="toggleSourceCard(source)"
                  ><i :class="['bi', isSourceCardOpen(source) ? 'bi-chevron-down' : 'bi-chevron-right']" aria-hidden="true"></i></button>
                  <img :src="sourceThumbnail(source)" :alt="sourceTitle(source)" class="selected-source-thumb">
                  <div class="min-w-0">
                    <div class="fw-bold text-break" :data-testid="`app-source-title-${source.mapUid}`">{{ sourceTitle(source) }}</div>
                    <small class="text-muted text-break">{{ sourceIdLabel(source) }} / {{ t(`appedit.roles.${source.role}`) }}<template v-if="source.startFrom"> / {{ t("appedit.start_from") }}</template></small>
                  </div>
                </div>
                <div class="btn-group btn-group-sm">
                  <button class="btn btn-outline-secondary" :disabled="index === 0" @click="moveSource(index, -1)">↑</button>
                  <button class="btn btn-outline-secondary" :disabled="index === appData.sources.length - 1" @click="moveSource(index, 1)">↓</button>
                  <button class="btn btn-outline-danger" @click="removeSource(index)">×</button>
                </div>
              </div>
              <DiagnosticFeedback
                v-if="!isSourceCardOpen(source) && sourceCardProblems[sourceCardKey(source)]?.length"
                scope="field"
                :data-testid="`app-source-problems-${source.mapUid}`"
                :items="sourceCardProblems[sourceCardKey(source)]"
              />
              <div v-show="isSourceCardOpen(source)" :id="`app-source-body-${index}`" :data-testid="`app-source-body-${source.mapUid}`">
                <div class="row g-2 mt-2 align-items-center">
                  <!-- label の操作子は AppSourceEditor.vue へ移設した。
                       旧実装の v-if="… && source.label" は「上書きが無い＝キー不在」を正とする
                       差分保持モデルでは操作子ごと消えてしまう。加えて label はプレースホルダ
                       （マスタ値の提示）と解除ボタンの対象であり、それらを実装する masterData の
                       配線は AppSourceEditor にしかない。上書き可能フィールドの扱いを1箇所へ集める -->
                  <div class="col-auto">
                    <div class="form-check">
                      <input :id="`start-${index}`" class="form-check-input" type="radio" name="startFrom" :checked="source.startFrom" :disabled="translationMode" @change="setStartFrom(source)">
                      <label class="form-check-label" :for="`start-${index}`">{{ t("appedit.start_from") }}</label>
                    </div>
                  </div>
                  <div v-if="source.sourceType === 'tms'" class="col-auto">
                    <select v-model="source.role" class="form-select form-select-sm" :disabled="translationMode" @change="recordHistory">
                      <option value="base">{{ t("appedit.roles.base") }}</option>
                      <option value="overlay">{{ t("appedit.roles.overlay") }}</option>
                    </select>
                  </div>
                </div>
                <AppSourceEditor
                  :source="source"
                  :current-lang="currentLang"
                  :default-lang="appData.lang"
                  :language-options="SUPPORTED_LANGUAGES"
                  :translation-mode="translationMode"
                  :fallback-center="homePosition ?? undefined"
                  :app-coverage-lng-lats="appData.coverageLngLats ?? null"
                  :master-data="masterDataOf(source)"
                  :master-uid="masterUidOf(source)"
                  :cache-enabled="cacheUsable"
                  @update:source="appData.sources[index] = $event"
                  @select-language="selectEditorLanguage"
                  @change="recordHistory"
                  @problems="setSourceCardProblems(source, $event)"
                />
              </div>
            </div>
          </div>
        </template>
      </ResourceSelector>

      <!-- Tab: POIデータ。器は appData.pois 配列、履歴は onPoisChange の
           recordHistory 明示 (AppEdit の既存方式) -->
      <!-- NOTE: v-show を d-flex と同じ div に置くと Bootstrap の display:flex!important に負けて
           v-show が効かず、後続タブ(プレビュー)を覆い隠す (MapEdit settings と同じ罠、2026-07-12)。
           v-show 専用ラッパーを挟む -->
      <div v-show="activeTab === 'pois'" class="h-100" data-testid="app-pois-tab-pane">
      <div class="h-100 overflow-hidden p-3 d-flex flex-column">
        <DiagnosticFeedback v-if="poisUnsupported" :items="[{ key: 'h', severity: 'warning', message: t('appedit.poi_format_unsupported') }]" scope="section" class="flex-shrink-0" />
        <!-- 未対応形式中は表示ガード (poisForEditor — MapEdit と同一の
             共通 composable) + read-only で、生値温存を空配列表示の編集が上書きする経路を塞ぐ。
             hostSlug/hostTitle は変換 slug/title 基底 -->
        <PoiReferenceEditor class="flex-grow-1" heading-key="poiref.selected_list_app" :pois="poisForEditor" :read-only="poisUnsupported" :host-slug="appData.appID" :host-title="appData.appName" :active-lang="currentLang" :default-lang="appData.lang" :language-options="SUPPORTED_LANGUAGES" :spatial-context="appPoiSpatialView" @toggle-spatial-context="appPoiSpatialContext.toggle" @select-language="selectEditorLanguage" @update:pois="onPoisChange" />
      </div>
      </div>

      <!-- 地図領域。言語切替バーがこの矩形と重ならないことを E2E が見る -->
      <div v-show="activeTab === 'preview'" class="h-100 position-relative" data-testid="app-preview-pane">
        <iframe v-if="previewUrl" class="preview-map" :src="previewUrl" />
        <!-- 5 系のアプリで 6 系が要るベースマップがあるとき。プレビューは止めない（5 系で表示する） -->
        <div v-if="appMaplibreFindings.needs.length" class="preview-maplibre-warning" data-testid="app-preview-maplibre-version-warning">
          <DiagnosticFeedback scope="section" :items="appMaplibreFindings.needs" />
          <button type="button" class="btn btn-sm btn-primary mt-1" data-testid="app-maplibre-version-switch-6" :disabled="translationMode" @click="confirmSwitchToMaplibre6">{{ t("appedit.maplibre_version_switch_6") }}</button>
        </div>
        <!-- 言語切替はタブ直下の 1 行メニューバーへ移した -->
        <!-- section 診断(警告)へ移行(絶対配置の overlay 位置は .preview-error が担う) -->
        <DiagnosticFeedback
          v-if="previewError"
          class="preview-error"
          scope="section"
          :items="[{ key: 'preview-error', severity: 'warning', message: previewError }]"
        />
      </div>
    </div>

    <HomePositionEditorModal
      v-if="homeModalVisible"
      :model-value="homePosition"
      :fallback-center="homeModalFallback"
      @update:model-value="applyHomePosition"
      @close="homeModalVisible = false"
    />

    <EnvelopeEditorModal
      v-if="appCoverageModalVisible"
      :model-value="appData.coverageLngLats ?? appCoverageAuto.autoCoverage.value"
      :fallback-center="homePosition ?? undefined"
      title-key="appedit.app_coverage_modal_title"
      help-key="appedit.app_coverage_modal_help"
      range-label-key="appedit.app_coverage"
      @update:model-value="applyAppCoverage"
      @close="appCoverageModalVisible = false"
    />

    <ExportKeyPromptModal
      :visible="exportKeyPromptVisible"
      :missing-kinds="exportKeyPromptMissingKinds"
      @submit="onExportKeyPromptSubmit"
    />

    <!-- editor-appexport-dialog: 書き出す中身の選択。地図の書き出し（MapEdit.vue の
         mapExportOptions）と同じマークアップ・同じ書き方。ビジー表示（z-index 1040）より前面の .modal（1055） -->
    <div v-if="appExportOptionsVisible" ref="appExportDialogRoot" class="modal show d-block" tabindex="-1" role="dialog" aria-modal="true"
         data-testid="app-export-options">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content">
          <div class="modal-header">
            <h2 class="modal-title fs-5">{{ t("mapedit.export_options_title") }}</h2>
          </div>
          <div class="modal-body">
            <div class="form-check">
              <input id="appExportOptionTiles" type="checkbox" class="form-check-input"
                     data-testid="app-export-option-tiles" v-model="appExportOptions.includeTiles" />
              <label class="form-check-label" for="appExportOptionTiles">{{ t("mapedit.export_option_tiles") }}</label>
              <!-- 地図と同じ「タイルとは何か」の i ヘルプ -->
              <ContextHelp
                :text="t('mapedit.export_option_tiles_help')"
                :ariaLabel="t('mapedit.export_option_tiles_help')"
                data-testid="app-export-option-tiles-help"
              />
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-outline-secondary" data-testid="app-export-options-cancel"
                    @click="closeAppExportOptions(null)">{{ t("common.cancel") }}</button>
            <button type="button" class="btn btn-primary" data-testid="app-export-options-confirm"
                    @click="closeAppExportOptions(appExportOptions)">{{ t("editor_ui.export_button") }}</button>
          </div>
        </div>
      </div>
    </div>
    <div v-if="appExportOptionsVisible" class="modal-backdrop show"></div>
  </div>
</template>

<style scoped>
/* 2カラムグリッドは ResourceSelector が提供 */
.source-pane-toolbar {
  position: sticky;
  top: 0;
  z-index: 2;
  background: #fff;
}
.source-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
}
/* .source-row の基底スタイルは ResourceSelectorList の :slotted に集約  */
.selected-source-thumb {
  width: 40px;
  height: 40px;
  object-fit: contain;
  background: #f8f9fa;
  border: 1px solid var(--bs-border-color);
  flex: 0 0 auto;
}
/* カードの見出し: 開閉の ▸ と、題・ID・役割。狭い幅で題が長くても折り返し、操作（↑↓×）を押し出さない */
.min-w-0 { min-width: 0; }
.selected-source-toggle { flex: 0 0 auto; }
.selected-source-head > .btn-group { flex: 0 0 auto; }
.opacity-input {
  width: 6rem;
}
.settings-section {
  border: 1px solid var(--bs-border-color);
  border-radius: 4px;
  padding: 12px;
}
.settings-section h5 {
  font-size: 1rem;
  margin-bottom: 10px;
}
.toggle-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 4px 12px;
}
.toggle-grid > label {
  word-break: keep-all;
}
.asset-preview {
  max-width: 120px;
  max-height: 120px;
  border: 1px solid var(--bs-border-color);
  background: #f8f9fa;
  object-fit: contain;
}
.preview-map {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
}
/* viewer の左右の操作ボタン（幅 40px ほど）を覆わないように、左右を空ける */
.preview-maplibre-warning {
  position: absolute;
  top: 12px;
  left: 56px;
  right: 56px;
  z-index: 6;
}
.preview-error {
  position: absolute;
  top: 12px;
  left: 12px;
  right: 12px;
  z-index: 5;
}
/* タブ直下の 1 行メニューバー。display は !important を持たない宣言で与える
   （Bootstrap の .d-flex を使うと v-show のインライン display:none に勝ってしまう） */
.editor-tabbar-actions {
  display: flex;
}
</style>
