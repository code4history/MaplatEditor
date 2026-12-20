<template>
  <section class="asset-edit d-flex flex-column h-100 position-relative bg-white">
    <DraftConflictDialog
      :visible="!!draftLifecycle.conflictDraft.value"
      @discard="draftLifecycle.resolveConflict('discard')"
      @apply="draftLifecycle.resolveConflict('apply')"
    />
    <EditorActionHeader
      :title="displayTitle"
      :save-state="saveState"
      :active-lang="activeLang"
      :language-options="SUPPORTED_LANGUAGES"
      :can-undo="canUndo"
      :can-redo="canRedo"
      :save-disabled="!dirty || !validation.valid"
      :saving="saving"
      :actions-disabled="picking || conflictRevision !== null"
      :back-visible="backVisible"
      :discard-draft-visible="draftLifecycle.draftRestored.value || (isNew && dirty)"
      @back="goBack"
      @update:active-lang="activeLang = $event"
      @undo="undo"
      @redo="redo"
      @save="save"
      @discard-draft="discardDraft"
    />

    <!-- 全量サマリバナーは廃止し Map/App と同じ
         「field 診断 + バナーは操作エラーのみ」の文法へ統一 -->
    <DiagnosticFeedback
      v-if="error"
      scope="operation"
      :items="[{ key: 'save-error', severity: 'danger', message: error }]"
    />
    <div data-testid="asset-revision-conflict" v-if="conflictRevision !== null" class="alert alert-warning rounded-0 mb-0 py-2 d-flex align-items-center gap-2 flex-wrap">
      <span class="flex-grow-1">{{ t("common.revision_conflict") }}</span>
      <button type="button" class="btn btn-sm btn-outline-secondary" @click="reloadLatest">{{ t("common.reload") }}</button>
      <button type="button" class="btn btn-sm btn-warning" @click="keepCurrentEdit">{{ t("common.overwrite") }}</button>
    </div>

    <div class="flex-grow-1 overflow-auto p-3">
      <div class="row g-3">
        <div class="col-12 col-xl-7">
          <EditorField :label="t('assetlist.title_label')" :diagnostics="titleDiagnostics">
            <LangResourceInput
              input-testid="asset-title"
              :model-value="document.title"
              :active-lang="activeLang"
              :default-lang="document.defaultLang"
              :language-options="SUPPORTED_LANGUAGES"
              :disabled="saving || picking || sessionTransitionPending"
              :invalid="titleDiagnostics.length > 0"
              @update:model-value="updateTitle"
              @select-language="activeLang = $event"
            />
          </EditorField>
        </div>
        <!-- /・b決定2: 先頭は タイトル → スラッグ (ID) → デフォルト言語 -->
        <div class="col-12 col-xl-5">
          <!-- 共通 SlugField(内蔵 label/help/可用性診断+予約 lifecycle)。
               入力中は slugLive(live 可用性確認)、blur 確定(@change)で従来どおり履歴 commit -->
          <SlugField
            ref="slugField"
            :model-value="slugLive"
            asset-kind="image-asset"
            :asset-uid="document.uid"
            :draft-uid="document.uid"
            :original-slug="originalSlug"
            :required="true"
            :disabled="structuralDisabled"
            input-testid="asset-slug"
            @update:model-value="slugLive = $event"
            @change="updateDocument({ ...document, slug: $event.trim() })"
            @state-change="slugFieldState = $event"
          />
        </div>
        <div class="col-12 col-xl-5">
          <label class="form-label fw-semibold">{{ t("editor_ui.default_lang_label") }}</label>
          <select
            :value="document.defaultLang"
            class="form-select form-select-sm"
            :disabled="structuralDisabled"
            @change="changeDefaultLang(($event.target as HTMLSelectElement).value as LangCode)"
          >
            <option v-for="language in SUPPORTED_LANGUAGES" :key="language.code" :value="language.code">{{ language.nativeName }}</option>
          </select>
        </div>

        <div class="col-12"><hr class="my-1"></div>
        <div class="col-12">
          <label class="form-label fw-semibold">{{ t("assetlist.add_modal.file_label") }}</label>
          <div class="d-flex align-items-center gap-2 flex-wrap">
            <button v-if="isNew" type="button" class="btn btn-sm btn-outline-primary" data-testid="asset-pick-file" :disabled="structuralDisabled" @click="pickImageFile">
              {{ t("assetlist.master_detail.select_image") }}
            </button>
            <span class="small">{{ volatileSource?.sourceName || document.sourceName || t("assetlist.master_detail.no_source") }}</span>
          </div>
          <DiagnosticFeedback
            v-if="sourceDiagnostics.length"
            scope="field"
            :items="sourceDiagnostics"
            data-testid="asset-source-repick-warning"
          />
        </div>

        <div v-if="previewUrl" class="col-12 col-xl-5">
          <div class="asset-preview border rounded p-2">
            <img :src="previewUrl" :alt="displayTitle" data-testid="asset-source-preview" @error="onPreviewError">
          </div>
          <!-- feat2: 保存済み実体ではなく、指定したファイルの一次画像を見ていることを示す -->
          <span v-if="previewUnsaved" class="small text-muted d-block" data-testid="asset-preview-unsaved">{{ t("assetlist.master_detail.preview_unsaved") }}</span>
        </div>
        <!-- feat2: 表示できない理由（20 MB 超・読み取り不能）。保存は妨げない -->
        <div v-if="previewIssueMessage" class="col-12" data-testid="asset-preview-issue">
          <DiagnosticFeedback scope="field" :items="[{ key: 'preview', severity: 'danger', message: previewIssueMessage }]" />
        </div>
        <div class="col-12" :class="previewUrl ? 'col-xl-7' : ''">
          <dl class="row small mb-0">
            <dt class="col-4">{{ t("assetlist.master_detail.source_name") }}</dt><dd class="col-8 text-break">{{ document.sourceName || "-" }}</dd>
            <dt class="col-4">MIME</dt><dd class="col-8">{{ document.mime || "-" }}</dd>
            <dt class="col-4">{{ t("assetlist.master_detail.dimensions") }}</dt><dd class="col-8">{{ dimensions }}</dd>
            <dt class="col-4">{{ t("assetlist.master_detail.file_size") }}</dt><dd class="col-8">{{ fileSize }}</dd>
          </dl>
        </div>
      </div>
    </div>

    <EditorBusyOverlay :visible="saving || picking" :label="saving ? t('editor_ui.save_state.saving') : t('assetlist.master_detail.selecting')" />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute } from "vue-router";
import { useTranslation } from "i18next-vue";
import i18next from "i18next";
import { editScreenIdentity, type EditScreenIdentity } from "../../utils/masterDetailRouteState";
import LangResourceInput from "../LangResourceInput.vue";
import DraftConflictDialog from "../editor-ui/DraftConflictDialog.vue";
import EditorActionHeader from "../editor-ui/EditorActionHeader.vue";
import EditorBusyOverlay from "../editor-ui/EditorBusyOverlay.vue";
import EditorField from "../editor-ui/EditorField.vue";
import DiagnosticFeedback from "../editor-ui/DiagnosticFeedback.vue";
import SlugField from "../editor-ui/SlugField.vue";
import type { DiagnosticItem, EditorSaveState } from "../editor-ui/editorUiTypes";
import { validationFieldDiagnostics } from "../editor-ui/validationDiagnostics";
import { useAssetDraftLifecycle } from "../../composables/useAssetDraftLifecycle";
import { useInitialDraftPersist } from "../../composables/useInitialDraftPersist";
import type { SlugFieldState } from "../../composables/useSlugAvailability";
import { UndoStack } from "../../services/editorUndoStack";
import type { ImageAssetRow, ImageAssetSaveResult } from "../../electron";
import {
  applyImageAssetDraft,
  fromImageAssetRow,
  newImageAssetDocument,
  toImageAssetDraft,
  validateImageAssetDocument,
  type ImageAssetEditDocument,
} from "../../utils/imageAssetEditorDocument";
import { isTranslationMode } from "../../utils/editorLanguageMode";
import { SUPPORTED_LANGUAGES, resolveEditorLanguage, type LangCode } from "../../utils/editorLanguages";
import { localizeTitle } from "../../utils/langResource";
import { isEditableElement } from "../../utils/nativeTextUndo";
import { suggestSlug as sharedSuggestSlug } from "../../utils/poiSourceSlug";
import { bytesToDataUrl } from "../../utils/previewDataUrl";

// feat2: 未保存の画像（volatileSource）は 2 種類ある。
//   'picked'    … 今回選んだファイル。token で main から一次画像（バイト列）を読む
//   'duplicate' … 複製元アセット。元の uid から実体の URL（app://）を引く
// どちらも「まだこのアセットとして保存されていない画像」であり、保存時は main が token か複製元の uid から
// 実体を読んで複製する（renderer はパスを持たない）。
interface VolatileSource {
  previewKind: "picked" | "duplicate";
  sourceName: string;
  /** 'picked' のとき: main が選択ダイアログで発行した一次画像の token */
  token?: string;
  /** 'duplicate' のとき: 複製元アセットの uid */
  duplicateFromUid?: string;
}
interface AssetEditHistoryState { document: ImageAssetEditDocument; volatileSource: VolatileSource | null }

const props = withDefaults(defineProps<{
  uid: string;
  isNew: boolean;
  item: ImageAssetRow | null;
  backVisible?: boolean;
  /** 複製(案A): 新規モードで複製元の row を受け取り、エディタ側で複製浄化して初期化する */
  duplicateSourceItem?: ImageAssetRow | null;
  /** 複製: 一覧側で予約済みの slug（複製浄化で元slugを上書きする） */
  presetSlug?: string;
}>(), {
  backVisible: true,
  duplicateSourceItem: null,
  presetSlug: "",
});
const emit = defineEmits<{ back: []; saved: [uid: string, startedOn: EditScreenIdentity]; changed: []; reload: [uid: string]; "draft-state": [uid: string, hasDraft: boolean]; flushed: [] }>();
const route = useRoute();
const { t } = useTranslation();
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const initialDocument = props.item
  ? fromImageAssetRow(props.item)
  : props.isNew && props.duplicateSourceItem
    ? duplicateInitialDoc(props.duplicateSourceItem, props.uid)
    : newImageAssetDocument(props.uid, resolveEditorLanguage(i18next.language));
const document = ref<ImageAssetEditDocument>(clone(initialDocument));
const volatileSource = shallowRef<VolatileSource | null>(null);
let history = new UndoStack<AssetEditHistoryState>({ document: clone(initialDocument), volatileSource: null });
const historyVersion = ref(0);
const revision = ref<number | null>(props.item?.revision ?? null);
// SlugField 連携。slugLive=入力中の live 値(可用性確認用)、originalSlug=保存済み slug
// (未変更判定・元 slug 復帰 release 用。保存成功まで更新しない)。
const slugField = ref<InstanceType<typeof SlugField> | null>(null);
const slugLive = ref(initialDocument.slug);
const originalSlug = ref<string | undefined>(props.item?.slug);
const slugFieldState = ref<SlugFieldState>("idle");
const activeLang = ref<LangCode>(document.value.defaultLang);
const saving = ref(false);
const picking = ref(false);
const error = ref("");
const previewUrl = ref<string | null>(null);
// feat2: プレビュー解決の世代番号（resetSession でも進めて、旧セッションの結果を捨てる）
let previewGeneration = 0;
// feat2: 表示中の画像が「保存前のプレビュー」か、表示できない理由（null = 問題なし）
const previewUnsaved = ref(false);
type PreviewIssue = "too-large" | "unavailable" | null;
const previewIssue = ref<PreviewIssue>(null);
const previewIssueMessage = computed<string | null>(() => {
  if (previewIssue.value === "too-large") return t("assetlist.master_detail.preview_too_large");
  if (previewIssue.value === "unavailable") return t("assetlist.master_detail.preview_unavailable");
  return null;
});
const conflictRevision = ref<number | null>(null);
const overwritePending = ref(false);

const translationMode = computed(() => isTranslationMode(activeLang.value, document.value.defaultLang));
const structuralDisabled = computed(() => translationMode.value || saving.value || picking.value || sessionTransitionPending.value);
const dirty = computed(() => (historyVersion.value, history.isDirty()));
const canUndo = computed(() => (historyVersion.value, history.canUndo()));
const canRedo = computed(() => (historyVersion.value, history.canRedo()));
const validation = computed(() => validateImageAssetDocument(document.value, volatileSource.value !== null));
// 既存 validation の error code → i18n キー（黄色バナー再利用の文言）。
const VALIDATION_MESSAGE_KEYS: Record<string, string> = {
  "slug-required": "assetlist.errors.slug_required",
  "slug-invalid": "assetlist.errors.slug_charset",
  "title-required": "assetlist.errors.title_required",
  "source-required": "assetlist.master_detail.reselect_required",
};
// field 診断（danger）への変換は共通 validationFieldDiagnostics。全項目を即時表示（dirtyゲートなし）。
// slug-required/slug-invalid は SlugField(required + 形式診断内蔵)が field 側で表示する。
const diagnosticsFor = (codes: readonly string[]): DiagnosticItem[] =>
  validationFieldDiagnostics(validation.value.errors, VALIDATION_MESSAGE_KEYS, t, codes);
const titleDiagnostics = computed<DiagnosticItem[]>(() => diagnosticsFor(["title-required"]));
const sourceDiagnostics = computed<DiagnosticItem[]>(() => diagnosticsFor(["source-required"]));
// タイトル空のフォールバックは EditorActionHeader 共通(editor_ui.untitled)。slug 代用はしない
const displayTitle = computed(() => localizeTitle(document.value.title, activeLang.value));
const saveState = computed<EditorSaveState>(() => saving.value ? "saving" : draftLifecycle.draftRestored.value ? "draft-restored" : dirty.value ? "dirty" : "saved");
const dimensions = computed(() => document.value.width !== null && document.value.height !== null ? `${document.value.width}×${document.value.height}` : "-");
const fileSize = computed(() => document.value.byteSize === null ? "-" : `${Math.max(1, Math.round(document.value.byteSize / 1024))} KB`);

const draftLifecycle = useAssetDraftLifecycle<ReturnType<typeof toImageAssetDraft>>({
  kind: "image-asset",
  serialize: () => toImageAssetDraft(document.value),
  apply: (payload) => { document.value = applyImageAssetDraft(document.value, payload); },
  onRestored: () => {
    activeLang.value = document.value.defaultLang;
    history = new UndoStack({ document: clone(document.value), volatileSource: null });
    history.markDirty();
    historyVersion.value++;
  },
  shouldPersist: () => dirty.value,
});

// 複製浄化: uid は新規採番値へ、slug は予約値へ上書き
function duplicateInitialDoc(source: ImageAssetRow, uid: string): ImageAssetEditDocument {
  const doc = fromImageAssetRow(source);
  return { ...doc, uid, slug: props.presetSlug || `${doc.slug}-copy` };
}

// 複製: 元アセットの実体ファイルを volatileSource として流し込む
// (新規保存(add)は複製元の uid を main へ渡し、main が実体を引いて複製する。ここでは実体の有無だけを確かめる)
async function prefillDuplicateSource(source: ImageAssetRow): Promise<void> {
  try {
    const fileUrl = await window.imageAssets.getFilePath(source.uid);
    if (!fileUrl) throw new Error("source file not found");
    volatileSource.value = {
      previewKind: "duplicate",
      duplicateFromUid: source.uid,
      sourceName: source.sourceName || `${source.slug}.${source.ext ?? "png"}`,
    };
    pushCurrent();
    // 表示は refreshPreview の優先順（duplicate → 元 uid の実体）に任せる
    void refreshPreview();
  } catch (cause) {
    console.error("Failed to prefill duplicate source", cause);
    error.value = t("assetlist.master_detail.reselect_required");
  }
}

function resetSession(item: ImageAssetRow | null, uid: string): void {
  const next = item
    ? fromImageAssetRow(item)
    : props.isNew && props.duplicateSourceItem
      ? duplicateInitialDoc(props.duplicateSourceItem, uid)
      : newImageAssetDocument(uid, resolveEditorLanguage(i18next.language));
  document.value = clone(next);
  volatileSource.value = null;
  if (!item && props.isNew && props.duplicateSourceItem) void prefillDuplicateSource(props.duplicateSourceItem);
  history = new UndoStack({ document: clone(next), volatileSource: null });
  // 複製内容はどこにも永続化されていないため dirty 扱いにする(即保存可能)
  if (!item && props.isNew && props.duplicateSourceItem) history.markDirty();
  historyVersion.value++;
  revision.value = item?.revision ?? null;
  originalSlug.value = item?.slug;
  activeLang.value = next.defaultLang;
  error.value = "";
  conflictRevision.value = null;
  overwritePending.value = false;
  // feat2: 進行中のプレビュー解決（旧セッションの token など）を無効化してから空にする
  previewGeneration++;
  previewUrl.value = null;
  previewUnsaved.value = false;
  previewIssue.value = null;
}

let sessionOpened = false;
let sessionTransition = Promise.resolve();
const sessionTransitionPending = ref(false);
let pendingSavedIdentity: { uid: string; revision: number } | null = null;
// 同じ状態への再通知（watch のソースが配列なので、要素が同じでも再発火する）では
// セッションを作り直さない。作り直すと保存前の Undo 履歴が消える
let handledSessionKey: string | null = null;
const sessionKeyOf = (uid: string, itemRevision: number | undefined, isNew: boolean): string =>
  `${String(uid)}|${String(itemRevision)}|${String(isNew)}`;
watch(
  () => [props.uid, props.item?.revision, props.isNew] as const,
  ([uid, itemRevision, isNew]) => {
    sessionTransitionPending.value = true;
    sessionTransition = sessionTransition.then(async () => {
      if (sessionOpened) {
        await draftLifecycle.flush();
        // F8 flush で store が確定した後に List のバッジ再照会契機を作る。
        emit("flushed");
      }
      if (uid !== props.uid || itemRevision !== props.item?.revision || isNew !== props.isNew) return;
      const sessionKey = sessionKeyOf(uid, itemRevision, isNew);
      if (sessionKey === handledSessionKey) return;
      if (
        pendingSavedIdentity &&
        props.item &&
        !isNew &&
        uid === pendingSavedIdentity.uid &&
        itemRevision === pendingSavedIdentity.revision
      ) {
        handledSessionKey = sessionKey;
        pendingSavedIdentity = null;
        const persisted = fromImageAssetRow(props.item);
        const snapshot = history.snapshot();
        history = UndoStack.fromSnapshot({
          ...snapshot,
          // feat2: 保存できたので、履歴の各段からも一次画像（未保存の volatileSource）を落とす。
          // 保存を跨いだ Undo で「保存前のプレビュー」が復活しないようにする（保存が境界という
          // 既存の意味論は変えない）。
          history: snapshot.history.map((entry) => ({
            ...entry,
            volatileSource: null,
            document: {
              ...entry.document,
              uid,
              sourceName: persisted.sourceName,
              mime: persisted.mime,
              ext: persisted.ext,
              width: persisted.width,
              height: persisted.height,
              byteSize: persisted.byteSize,
            },
          })),
        });
        document.value = clone(history.current().document);
        volatileSource.value = null;
        // 表示は保存済み実体（app://）へ切り替える（「保存前のプレビュー」を消す）
        await refreshPreview();
        historyVersion.value++;
        await draftLifecycle.open(uid, itemRevision);
        sessionOpened = true;
        establishDraftState(uid);
        return;
      }
      // 保存後の URL 直しと一覧の読み直しは独立に動く。片方だけが先に来る合間は
      // reset せず、両方が揃うのを待つ（reset すると保存前の Undo 履歴が消える）
      if (pendingSavedIdentity && uid === pendingSavedIdentity.uid && (isNew || props.item == null)) return;
      handledSessionKey = sessionKey;
      resetSession(props.item, uid);
      void refreshPreview();
      await draftLifecycle.open(uid, itemRevision ?? null);
      sessionOpened = true;
      establishDraftState(uid);
    }).catch((cause) => {
      console.error("Failed to change image asset editor session", cause);
      error.value = t("assetlist.errors.internal");
    }).finally(() => {
      sessionTransitionPending.value = false;
    });
  },
  { immediate: true },
);

// 新規 asset の slug 予約成功時に初期 draft を即時保存し、予約のGC保護を確立する。
useInitialDraftPersist({
  slugState: slugFieldState,
  isNewAsset: () => revision.value === null,
  flushDraft: () => draftLifecycle.flush(),
});

// document.slug の外部変化(Undo/Redo/draft 復元/セッション切替/自動提案)を SlugField の live 値へ
// 同期する。元 slug へ復帰した場合は SlugField 内部の予約 release が発火する。
watch(() => document.value.slug, (slug) => {
  if (slugLive.value.trim() !== slug) slugLive.value = slug;
});

function pushCurrent(): void {
  // F4: 文書の変更で保存時 operation 診断（slug重複等）を解消する。
  error.value = "";
  history.push({ document: clone(document.value), volatileSource: clone(volatileSource.value) });
  historyVersion.value++;
  draftLifecycle.schedule(true);
  emit("changed");
}

function updateDocument(next: ImageAssetEditDocument): void {
  document.value = clone(next);
  pushCurrent();
}

function updateTitle(value: string | Record<string, string> | undefined): void {
  const title = typeof value === "object" && value ? value : value ? { [document.value.defaultLang]: value } : {};
  updateDocument({ ...document.value, title });
}

function changeDefaultLang(lang: LangCode): void {
  updateDocument({ ...document.value, defaultLang: lang });
  activeLang.value = lang;
}

function applyHistory(): void {
  // F4: Undo/Redo でも保存時 operation 診断を解消する。
  error.value = "";
  const current = history.current();
  document.value = clone(current.document);
  volatileSource.value = clone(current.volatileSource);
  historyVersion.value++;
  draftLifecycle.schedule(dirty.value);
  // feat2: 復元した状態の画像へ表示を追随させる（指定 1 回 = Undo 1 段）
  void refreshPreview();
}
function undo(): void { history.undo(); applyHistory(); }
function redo(): void { history.redo(); applyHistory(); }

// (方針(i)): 局所実装を共有 suggestSlug へ統合。前処理 (NFKD + 不許可文字ラン →
// ハイフン置換) で記号 → ハイフンの局所挙動 (map(1).png → map-1) を保存する。残余差分は
// ハイフン連続圧縮 (a-@b → 旧 a--b / 新 a-b) と 100 切詰めの追加のみ (安全側容認)
const suggestSlug = (name: string) => sharedSuggestSlug(name.normalize("NFKD").replace(/[^A-Za-z0-9._\s-]+/g, "-"), "");

// feat2: いま表示すべき画像を優先順で決める。
//   1. picked    … 今回選んだファイル。token で main から一次画像を読み data: URL にする
//   2. duplicate … 複製元アセット。元 uid の実体（app://）
//   3. 保存済み   … 自分の uid の実体（app://）
//   4. どれも無い … null（枠を出さない）
// 連番（世代番号）で古い非同期の結果を捨てる（undo/redo の連打・再選択で後着が上書きしない）。
// データは 1 枚だけ保持し、置き換え時に前の data URL は参照を切って捨てる。
async function refreshPreview(): Promise<void> {
  const generation = ++previewGeneration;
  const source = volatileSource.value;
  let next: string | null = null;
  let unsaved = false;
  let issue: PreviewIssue = null;
  if (source?.previewKind === "picked" && source.token) {
    const result = await window.imageAssets.readPickedSource(source.token).catch(() => null);
    if (generation !== previewGeneration) return;
    if (result?.ok) {
      next = bytesToDataUrl(result.bytes, result.mime);
      unsaved = true;
    } else {
      // too-large は「大きすぎて表示できない」、それ以外は「表示できない」。
      // どちらも**保存は妨げない**（保存時に main が token から読み直す）
      issue = result?.code === "too-large" ? "too-large" : "unavailable";
    }
  } else if (source?.previewKind === "duplicate" && source.duplicateFromUid) {
    next = await window.imageAssets.getFilePath(source.duplicateFromUid).catch(() => null);
    if (generation !== previewGeneration) return;
    unsaved = next !== null;
    if (!next) issue = "unavailable";
  } else if (revision.value !== null) {
    next = await window.imageAssets.getFilePath(document.value.uid).catch(() => null);
    if (generation !== previewGeneration) return;
  }
  previewUrl.value = next;
  previewUnsaved.value = unsaved;
  previewIssue.value = issue;
}

// <img> のデコード失敗は静かに落とさず理由文へ倒す（画像は隠す）
function onPreviewError(): void {
  previewGeneration++;
  previewUrl.value = null;
  previewUnsaved.value = false;
  previewIssue.value = "unavailable";
}

async function pickImageFile(): Promise<void> {
  if (!props.isNew || structuralDisabled.value) return;
  picking.value = true;
  error.value = "";
  try {
    const picked = await window.imageAssets.pickImageFile();
    if (!picked) return;
    volatileSource.value = {
      previewKind: "picked",
      sourceName: picked.fileName,
      token: picked.token,
    };
    const stem = picked.fileName.replace(/\.[^.]+$/, "");
    const title = Object.keys(document.value.title).length ? document.value.title : { [document.value.defaultLang]: stem };
    document.value = {
      ...document.value,
      sourceName: picked.fileName,
      slug: document.value.slug || suggestSlug(picked.fileName),
      title,
    };
    pushCurrent();
    // feat2: 保存前でも中身が見えるよう、選んだファイルの一次画像を読む
    void refreshPreview();
  } catch (cause) {
    console.error("Failed to pick image file", cause);
    error.value = t("assetlist.errors.pick_failed");
  } finally {
    picking.value = false;
  }
}

async function goBack(): Promise<void> {
  await sessionTransition;
  await draftLifecycle.flush();
  emit("flushed");
  emit("back");
}

async function discardDraft(): Promise<void> {
  const result = await (window as any).dialog.showMessageBox({
    type: "warning",
    buttons: [t("editor_ui.discard_draft"), t("common.cancel")],
    defaultId: 1,
    cancelId: 1,
    message: t("editor_ui.discard_draft_confirm"),
  });
  if (result.response !== 0) return;
  if (props.isNew) {
    try {
      await slugField.value?.release();
    } catch (cause) {
      console.error("Failed to release image asset slug reservation", cause);
      error.value = t("assetlist.errors.internal");
      return;
    }
  }
  await draftLifecycle.discard();
  // F5: 新規 draft の破棄は draft store から削除して選択解除（新規作成前の空状態）へ戻す。
  // F8 discard は store を即時変更するため、List のバッジ再照会も即時に行う。
  emit("flushed");
  if (props.item) resetSession(props.item, props.uid);
  else emit("back");
  emit("changed");
}

function saveFailure(result: ImageAssetSaveResult): string {
  if ("error" in result) return t("common.revision_conflict");
  if (result.result === "Exist") return t("assetlist.errors.slug_taken");
  if (result.result === "Error") {
    if (result.message === "payload-too-large") return t("assetlist.errors.payload_too_large");
    const message = result.code === "not-found"
      ? t("assetlist.errors.not_found")
      : result.code === "invalid-request"
        ? t("assetlist.errors.invalid")
        : t("assetlist.errors.internal");
    return props.isNew ? `${message}\n${t("assetlist.errors.add_failed_hint")}` : message;
  }
  return t("assetlist.errors.internal");
}

async function save(): Promise<void> {
  // 保存を始めた時の編集画面を控える。保存の応答で URL を書き換える直前に、
  // いまの route がまだこの画面かを照合するため（一覧へ戻る等と競合しないため）
  const startedOn = editScreenIdentity(route);
  await sessionTransition;
  if (!dirty.value || !validation.value.valid) return;
  if (overwritePending.value) {
    const confirmation = await (window as any).dialog.showMessageBox({
      type: "warning",
      buttons: [t("common.overwrite"), t("common.cancel")],
      defaultId: 1,
      cancelId: 1,
      message: t("assetlist.master_detail.overwrite_confirm"),
    });
    if (confirmation.response !== 0) return;
    overwritePending.value = false;
  }
  error.value = "";
  saving.value = true;
  try {
    // 保存直前の予約再確認(confirmForSave)。他者予約なら保存中断。
    // registry 重複は backend の unique 制約(Exist)が最終防衛。
    const slugOk = await slugField.value?.confirmForSave() ?? true;
    if (!slugOk) { error.value = t("assetlist.errors.slug_taken"); return; }
    const capturedVersion = historyVersion.value;
    let result: ImageAssetSaveResult;
    if (props.isNew) {
      if (!volatileSource.value) { error.value = t("assetlist.master_detail.reselect_required"); return; }
      result = await window.imageAssets.add({
        slug: document.value.slug,
        title: clone(document.value.title),
        lang: document.value.defaultLang,
        sourceName: volatileSource.value.sourceName,
        // 読み元は token（選んだファイル）か複製元の uid。パスは渡さない
        ...(volatileSource.value.previewKind === "picked"
          ? { token: volatileSource.value.token }
          : { duplicateFrom: volatileSource.value.duplicateFromUid }),
        // 新規 = 事前採番 uid(予約帰属 asset_uid と行 uid を一致させる)
        uid: document.value.uid,
      });
    } else {
      result = await window.imageAssets.updateMetadata(document.value.uid, {
        slug: document.value.slug,
        title: clone(document.value.title),
        lang: document.value.defaultLang,
        expectedRevision: revision.value as number,
      });
    }
    if (!("result" in result)) { conflictRevision.value = result.current; return; }
    if (result.result !== "Success") { error.value = saveFailure(result); return; }
    revision.value = result.revision;
    // 保存成功(saved)で初めて originalSlug を確定 slug へ更新する
    originalSlug.value = result.slug;
    const snapshot = history.snapshot();
    history = UndoStack.fromSnapshot({
      ...snapshot,
      history: snapshot.history.map((entry) => ({ ...entry, document: { ...entry.document, uid: result.uid } })),
    });
    document.value = clone(history.current().document);
    if (capturedVersion === historyVersion.value) {
      history.save();
      historyVersion.value++;
    }
    // draftLifecycle cleanup は保存成功時常に実行（capturedVersion に関わらず）。
    // 旧 draftUid のドラフト削除（markSaved）→ 新 (uid, revision) へ identity 再構成（rebase）
    // → flush。保存中に別編集が入った場合 shouldPersist が true なので新 uid で persist される。
    // PoiEdit.vue と同じ markSaved → rebase → flush パターン。
    await draftLifecycle.markSaved();
    draftLifecycle.rebase(result.uid, result.revision);
    await draftLifecycle.flush();
    pendingSavedIdentity = { uid: result.uid, revision: result.revision };
    emit("saved", result.uid, startedOn);
  } catch (cause) {
    console.error("Failed to save image asset", cause);
    error.value = t("assetlist.errors.internal");
  } finally {
    saving.value = false;
  }
}

async function reloadLatest(): Promise<void> {
  await draftLifecycle.discard();
  sessionOpened = false;
  conflictRevision.value = null;
  emit("reload", document.value.uid);
}
function keepCurrentEdit(): void {
  if (conflictRevision.value === null) return;
  revision.value = conflictRevision.value;
  conflictRevision.value = null;
  overwritePending.value = true;
}
async function prepareForDelete(): Promise<void> {
  await sessionTransition;
  if (sessionOpened) await draftLifecycle.discard();
  sessionOpened = false;
}

function onEditorKeydown(event: KeyboardEvent): void {
  if (!(event.metaKey || event.ctrlKey)) return;
  const key = event.key.toLowerCase();
  if (key === "s") {
    event.preventDefault();
    if (!saving.value && !picking.value && conflictRevision.value === null && dirty.value && validation.value.valid) void save();
    return;
  }
  if (isEditableElement(event.target as Element | null) || saving.value || picking.value || conflictRevision.value !== null) return;
  if (key === "z" && event.shiftKey) { event.preventDefault(); redo(); }
  else if (key === "z") { event.preventDefault(); undo(); }
  else if (key === "y") { event.preventDefault(); redo(); }
}
onMounted(() => window.addEventListener("keydown", onEditorKeydown));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onEditorKeydown);
  // feat2: 進行中のプレビュー解決を無効化し、data URL への参照を切る（object URL は使わないので revoke 不要）
  previewGeneration++;
  previewUrl.value = null;
});

// F8: dirty（下書きが存在する状態）の変化を「セッション確立済みの uid」に対してのみ通知する。
// Undo で checkpoint clean に戻れば dirty=false となりバッジが即時に消える。
// uid 切替中は旧 session の dirty を新 uid へ流さない（transient誤バッジ防止）。
let draftStateUid: string | null = null;
watch(dirty, (hasDraft) => {
  if (draftStateUid !== null) emit("draft-state", draftStateUid, hasDraft);
});
watch(() => props.uid, () => { draftStateUid = null; });
function establishDraftState(uid: string): void {
  draftStateUid = uid;
  emit("draft-state", uid, dirty.value);
}

defineExpose({ prepareForDelete });
</script>

<style scoped>
.asset-edit { min-width: 0; }
.asset-preview { height: 16rem; display: grid; place-items: center; background: #f8f9fa; }
.asset-preview img { max-width: 100%; max-height: 100%; object-fit: contain; }
</style>
