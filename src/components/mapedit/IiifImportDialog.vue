<template>
  <div ref="dialogRoot" class="iiif-import-backdrop" data-testid="iiif-import-dialog" tabindex="-1">
    <div class="card shadow-sm p-3 iiif-import-dialog" role="dialog" aria-modal="true" aria-labelledby="iiif-import-title">
      <h2 id="iiif-import-title" class="h5 mb-2">{{ t("iiif_import.title") }}</h2>
      <label class="form-label" for="iiif-import-url">{{ t("iiif_import.url_label") }}</label>
      <div class="d-flex gap-2">
        <input
          id="iiif-import-url"
          v-model="url"
          class="form-control"
          type="url"
          :placeholder="t('iiif_import.url_placeholder')"
          data-testid="iiif-import-url"
          @keyup.enter="inspect"
        >
        <button
          type="button"
          class="btn btn-primary text-nowrap"
          data-testid="iiif-import-inspect"
          :disabled="locked || !url.trim()"
          @click="inspect"
        >{{ t("iiif_import.inspect") }}</button>
        <!-- プラグインの選び元（この置き場に登録されている時だけ出る）。選び元ごとにボタン 1 つで、名前は宣言の題 -->
        <button
          v-for="source in pluginSources.sources.value"
          :key="source.name"
          type="button"
          class="btn btn-outline-secondary text-nowrap"
          data-testid="iiif-import-external"
          :data-plugin-source="source.name"
          :disabled="locked"
          @click="openExternalPicker(source.name)"
        >{{ source.title }}</button>
      </div>

      <DiagnosticFeedback v-if="error" scope="section" :items="[{ key: 'iiif-import', severity: 'danger', message: t(error) }]" data-testid="iiif-import-error" />
      <DiagnosticFeedback v-if="externalError" scope="section" :items="[{ key: 'iiif-import-external', severity: 'danger', message: externalError }]" data-testid="iiif-import-external-error" />

      <div v-if="canvases.length > 0" class="mt-3">
        <p class="small text-muted mb-1">{{ t("iiif_import.canvas_heading") }}</p>
        <div class="d-flex flex-wrap gap-2">
          <button
            v-for="(canvas, index) in canvases"
            :key="canvas.id"
            type="button"
            class="btn btn-outline-secondary btn-sm"
            data-testid="iiif-canvas-option"
            :disabled="locked"
            @click="selectCanvas(index)"
          >{{ canvasLabel(canvas.label) }}</button>
        </div>
      </div>

      <div v-if="verdict" class="mt-3" data-testid="iiif-verdict">
        <p class="fw-bold mb-1" data-testid="iiif-verdict-kind">{{ t(verdictKindKey) }}</p>
        <template v-if="verdict.kind === 'deliverable'">
          <p class="small mb-1" data-testid="iiif-verdict-detail">
            {{ t("iiif_import.detail", { version: verdict.info.version, level: verdict.info.level, tiling: verdict.info.tiling }) }}
          </p>
          <p class="mb-2" data-testid="iiif-verdict-size">
            {{ t("iiif_import.size", { width: verdict.info.width, height: verdict.info.height }) }}
          </p>
        </template>
        <p v-else class="small mb-2" data-testid="iiif-verdict-reason">{{ t(verdict.message) }}</p>

        <div class="d-flex flex-wrap gap-2">
          <button
            v-if="verdict.kind === 'deliverable'"
            type="button"
            class="btn btn-primary btn-sm"
            data-testid="iiif-deliverable"
            :disabled="locked"
            @click="chooseDeliverable"
          >{{ t("iiif_import.verdict.deliverable") }}</button>
          <button
            type="button"
            class="btn btn-outline-primary btn-sm"
            data-testid="iiif-metadata-only"
            :disabled="locked"
            @click="chooseMetadataOnly"
          >{{ t("iiif_import.verdict.metadata_only") }}</button>
        </div>
      </div>

      <ExternalItemPickerDialog
        v-if="externalPickerVisible && pluginSources.listPort.value && pluginSources.selected.value"
        :key="pluginSources.browserKey.value"
        :title="pluginSources.selected.value.title"
        :source="pluginSources.listPort.value"
        :search-placeholder="t('plugin_source.search_placeholder')"
        :load-failed-message="t('plugin_source.load_failed')"
        @pick="applyExternalPick"
        @close="closeExternalPicker"
      />

      <div class="mt-3">
        <button
          type="button"
          class="btn btn-outline-secondary btn-sm"
          data-testid="iiif-cancel"
          :disabled="busy"
          @click="cancel"
        >{{ t("iiif_import.cancel") }}</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import DiagnosticFeedback from "../editor-ui/DiagnosticFeedback.vue";
import ExternalItemPickerDialog from "../ExternalItemPickerDialog.vue";
import { computed, ref, watch } from 'vue';
import { usePluginSources } from '../../composables/usePluginSources';
import { useModalDialog } from '../../composables/useModalDialog';
import { useRouter } from 'vue-router';
import { useTranslation } from 'i18next-vue';
import i18next from 'i18next';
// @ts-ignore
import { listIiifCanvases } from '@maplat/core/src/iiif/manifest';
import { verdictOf, type IiifFetchFacts, type IiifImportVerdict } from '../../utils/iiifImportVerdict';
import { iiifThumbnailUrls } from '../../utils/iiifThumbnailUrl';
import { copyIiifMetadata } from '../../utils/iiifMetadataCopy';
import { resolveEditorLanguage } from '../../utils/editorLanguages';

const emit = defineEmits<{ close: [] }>();

// サムネイルを作れなかったことを預かりに載せる印（編集画面の側で文にして 1 回だけ出す）
const IIIF_THUMBNAIL_WARNING = 'thumbnail-unavailable';

const { t } = useTranslation();
const router = useRouter();

const url = ref('');
const busy = ref(false);
const error = ref<string | null>(null);
const canvases = ref<Array<{ id: string; label: unknown; width: number; height: number; imageService?: string }>>([]);
const verdict = ref<IiifImportVerdict | null>(null);
const facts = ref<IiifFetchFacts | null>(null);
const selectedIndex = ref<number | null>(null);
const directInfo = ref(false);
const stagedDraftId = ref<string | null>(null);
// Manifest として読めた JSON（info.json を直接入れた道では持たない）
const manifestJson = ref<unknown | null>(null);

const verdictKindKey = computed(() =>
  verdict.value?.kind === 'deliverable'
    ? 'iiif_import.verdict.deliverable'
    : 'iiif_import.verdict.metadata_only',
);

/** 理由の語を i18n の鍵にする。 */
function reasonKey(reason: string): string {
  return 'iiif_import.reason.' + reason;
}

/** canvas の label（文字列か言語ごとの表）から、画面の言語に合わせて 1 つ選ぶ。 */
function canvasLabel(label: unknown): string {
  if (typeof label === 'string') return label;
  if (label && typeof label === 'object') {
    const table = label as Record<string, string>;
    const lang = resolveEditorLanguage(i18next.language);
    return table[lang] ?? table.ja ?? table.en ?? Object.values(table)[0] ?? '';
  }
  return '';
}

/** 入力と判定の状態を戻す（URL は残す）。 */
function resetResult(): void {
  error.value = null;
  canvases.value = [];
  verdict.value = null;
  facts.value = null;
  selectedIndex.value = null;
  directInfo.value = false;
  manifestJson.value = null;
}

/** 取得の結果から、判定に渡す事実だけを取り出す。 */
function factsOf(result: { requestedUrl: string; finalUrl: string; accessControlAllowOrigin?: string; json: unknown }): IiifFetchFacts {
  return {
    requestedUrl: result.requestedUrl,
    finalUrl: result.finalUrl,
    accessControlAllowOrigin: result.accessControlAllowOrigin,
    infoJson: result.json,
  };
}

/** URL を読む。Manifest なら canvas の一覧、info.json なら判定を出す。 */
async function inspect(): Promise<void> {
  const entered = url.value.trim();
  if (!entered || locked.value) return;
  resetResult();
  externalError.value = '';
  busy.value = true;
  try {
    const result = await window.iiifImport.inspect({ manifestUrl: entered });
    if (!result.ok) {
      // 取得そのものが失敗したときは、理由をここ（赤い行）に 1 回だけ出す。
      // 判定は作らない ∴ 読めていない Manifest の「書誌だけ」は選べない。
      error.value = reasonKey(result.reason);
      return;
    }
    const nextFacts = factsOf(result);
    let listed: ReturnType<typeof listIiifCanvases>;
    try {
      listed = listIiifCanvases(result.json);
    } catch (_error) {
      listed = { ok: false, reason: 'not-manifest' };
    }
    if (listed.ok) {
      canvases.value = listed.canvases;
      manifestJson.value = result.json;
      return;
    }
    // Manifest として読めないときは、同じ応答を info.json として判定する。
    directInfo.value = true;
    facts.value = nextFacts;
    verdict.value = verdictOf({ facts: nextFacts });
  } catch (_error) {
    error.value = 'iiif_import.error.inspect_failed';
  } finally {
    busy.value = false;
  }
}

/** canvas を選んで、その画像サービスの info.json を判定する。 */
async function selectCanvas(index: number): Promise<void> {
  if (locked.value) return;
  const canvas = canvases.value[index];
  if (!canvas) return;
  if (!canvas.imageService) {
    error.value = 'iiif_import.error.no_image_service';
    return;
  }
  selectedIndex.value = index;
  verdict.value = null;
  error.value = null;
  busy.value = true;
  try {
    const result = await window.iiifImport.inspect({ serviceUrl: canvas.imageService });
    if (!result.ok) {
      error.value = reasonKey(result.reason);
      return;
    }
    const nextFacts = factsOf(result);
    facts.value = nextFacts;
    verdict.value = verdictOf({ facts: nextFacts });
  } catch (_error) {
    error.value = 'iiif_import.error.inspect_failed';
  } finally {
    busy.value = false;
  }
}

/** 選んだ canvas の Manifest の URL（直接 info.json を入れたときは無い）。 */
function manifestUrl(): string | null {
  return directInfo.value ? null : url.value.trim();
}

/** 画像サービスの URL（判定の結果があればそれを、無ければ取ってきた URL から）。 */
function serviceUrlOf(): string | null {
  if (verdict.value?.kind === 'deliverable') return verdict.value.info.serviceUrl;
  const finalUrl = facts.value?.finalUrl;
  if (typeof finalUrl === 'string') return finalUrl.replace(/\/info\.json$/, '');
  return null;
}

/** 結び付きの記録（取れた範囲だけ）。 */
function iiifOf(): Record<string, unknown> {
  const iiif: Record<string, unknown> = {};
  const manifest = manifestUrl();
  const canvas = selectedIndex.value === null ? null : canvases.value[selectedIndex.value];
  if (manifest) iiif.manifest = manifest;
  if (canvas) iiif.canvas = canvas.id;
  const image = serviceUrlOf();
  if (image) iiif.image = image;
  return iiif;
}

/**
 * 選んだ canvas の書誌を写し、結び付きの記録に残す。
 * Manifest から来たときだけ写し、info.json を直接入れた道では写さない。
 * 写せなかったときは取り込みを止めず、警告を 1 行だけ残す。
 */
function copyMetadataInto(iiif: Record<string, unknown>): Record<string, unknown> {
  const manifest = manifestJson.value;
  const canvas = selectedIndex.value === null ? null : canvases.value[selectedIndex.value];
  if (!manifest || !canvas) return {};
  const copied = copyIiifMetadata(
    manifest,
    canvas.id,
    resolveEditorLanguage(i18next.language),
  );
  if (!copied.ok) {
    console.warn('[IIIF import] metadata copy skipped:', copied.reason);
    return {};
  }
  if (copied.warnings.length > 0) {
    console.warn('[IIIF import] metadata copy warnings:', copied.warnings.join(' / '));
  }
  iiif.bindings = copied.bindings;
  iiif.copiedValues = copied.copiedValues;
  iiif.copiedMetadata = copied.copiedMetadata;
  iiif.copiedAt = copied.copiedAt;
  return copied.values;
}

/** 「IIIF から配信」を選んだ。預けて、サムネイルを取って、編集画面へ。 */
async function chooseDeliverable(): Promise<void> {
  const current = verdict.value;
  if (!current || current.kind !== 'deliverable' || locked.value) return;
  busy.value = true;
  error.value = null;
  try {
    const iiif = iiifOf();
    const metadata = copyMetadataInto(iiif);
    // サムネイルの URL は預ける前に分かる。作れないときの警告は、預かりの中身に載せて
    // 編集画面の側で 1 回だけ出す（この画面はすぐ閉じるので、ここに出すと読まれない）。
    const thumbnailUrls = facts.value ? iiifThumbnailUrls(facts.value.infoJson) : null;
    const warnings = thumbnailUrls ? [] : [IIIF_THUMBNAIL_WARNING];
    const draftId = await window.iiifImport.stageDraft({
      delivery: { type: 'iiifImage', url: current.info.serviceUrl },
      iiif,
      width: current.info.width,
      height: current.info.height,
      metadata,
      warnings,
    });
    if (!draftId) {
      error.value = 'iiif_import.error.stage_failed';
      return;
    }
    stagedDraftId.value = draftId;

    if (thumbnailUrls) {
      const saved = await window.iiifImport.thumbnails({ draftId, ...thumbnailUrls });
      if (!saved.ok) {
        await window.iiifImport.discardDraft(draftId);
        stagedDraftId.value = null;
        error.value = 'iiif_import.error.thumbnail_failed';
        return;
      }
    }
    await router.push(`/mapedit?new=1&import=iiif&draft=${encodeURIComponent(draftId)}`);
  } catch (_error) {
    error.value = 'iiif_import.error.stage_failed';
  } finally {
    busy.value = false;
  }
}

/** 「書誌だけ IIIF から」を選んだ。iiif だけを預けて、画像の選択を自動で開く編集画面へ。 */
async function chooseMetadataOnly(): Promise<void> {
  if (locked.value) return;
  busy.value = true;
  error.value = null;
  try {
    const iiif = iiifOf();
    const metadata = copyMetadataInto(iiif);
    const draftId = await window.iiifImport.stageDraft({ iiif, metadata });
    if (!draftId) {
      error.value = 'iiif_import.error.stage_failed';
      return;
    }
    stagedDraftId.value = draftId;
    // 地図データの ZIP の取り込み（import=1）とは別の道。編集画面が画像の選択を開く。
    await router.push(`/mapedit?new=1&import=iiif-image&draft=${encodeURIComponent(draftId)}`);
  } catch (_error) {
    error.value = 'iiif_import.error.stage_failed';
  } finally {
    busy.value = false;
  }
}

// プラグインの選び元（登録の表の、この置き場の分）。選ぶ側の順の番人は合成部品が持つ。
// 登録の出入りは表の知らせで届くので、窓に戻ったとき・ポインタが乗ったときの読み直しは要らない
const pluginSources = usePluginSources({ place: 'iiifImport' });
const externalPickerVisible = ref(false);
const externalError = ref('');
// 動かせない間: 「調べる」などが走っている間と、選び元の答えを待っている間。ボタンの :disabled と、
// 関数の頭の見張りの両方が、この値を見る（URL の欄の Enter は :disabled を通らない）。
// 「やめる」だけは busy を見る（選び元の答えを待つ間も、やめて閉じられる）
const locked = computed(() => busy.value || pluginSources.picking.value);

function openExternalPicker(name: string): void {
  if (locked.value) return;
  externalError.value = '';
  if (pluginSources.open(name)) externalPickerVisible.value = true;
}

function closeExternalPicker(): void {
  externalPickerVisible.value = false;
  pluginSources.close();
}

// 開いている選び元が無くなった（登録が外れた）: 選ぶ画面を閉じる
watch(
  () => pluginSources.selected.value,
  (selected) => {
    if (!selected) externalPickerVisible.value = false;
  },
);

/** 選んだ資料の URL を欄に入れて、今の「調べる」をそのまま走らせる。 */
async function applyExternalPick(id: string): Promise<void> {
  externalPickerVisible.value = false;
  if (busy.value) {
    pluginSources.close();
    return;
  }
  // 前の「調べる」の失敗を残さない（選んだ資料の結果だけを出す）
  error.value = null;
  externalError.value = '';
  const outcome = await pluginSources.pick(id);
  if (outcome.kind === 'failed') {
    externalError.value = outcome.message;
    return;
  }
  // 答えを待つ間に選び元が無くなった: 押した結果が黙って消えないように、標準の文言を出す
  if (outcome.kind === 'gone') {
    externalError.value = t('plugin_source.pick_failed');
    return;
  }
  if (outcome.kind !== 'picked') return;
  // ここから先は、失敗の表示の外（欄に入れて調べる所の失敗は、「調べる」が自分で出す）
  pluginSources.close();
  url.value = outcome.value;
  await inspect();
}

/** やめる。預けたものがあれば捨てる。 */
// キーボードに対してモーダル（フォーカス・Tab・Esc・閉じたら戻る）は共通の部品。調べている間は、Esc でも閉じない（「やめる」と同じ）
const dialogRoot = ref<HTMLElement | null>(null);
useModalDialog({ root: dialogRoot, onEscape: () => { if (!busy.value) void cancel(); } });

async function cancel(): Promise<void> {
  pluginSources.close();
  externalPickerVisible.value = false;
  if (stagedDraftId.value) {
    const draftId = stagedDraftId.value;
    stagedDraftId.value = null;
    await window.iiifImport.discardDraft(draftId);
  }
  emit('close');
}
</script>

<style scoped>
.iiif-import-backdrop {
  outline: 0;
  position: fixed;
  inset: 0;
  z-index: 1050;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.35);
}

.iiif-import-dialog {
  width: min(640px, calc(100vw - 2rem));
  max-height: calc(100vh - 2rem);
  overflow-y: auto;
}
</style>
