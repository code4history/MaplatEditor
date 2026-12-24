<script setup lang="ts">
// 対応点（GCP）の CSV を取り込む前の確認の画面（Editor#78）。
// ファイルの文字コード・区切り・見出し・列の対応付け・地理の座標系を、先頭の数行の見本を見ながら確かめて直し、
// 取り込める行数と飛ばす行（行番号と理由）をその場で見せる。「取り込む」を押すまで文書は変わらない。
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useTranslation } from 'i18next-vue';
import type { CrsObject } from '@maplat/transform';
import DiagnosticFeedback from '../editor-ui/DiagnosticFeedback.vue';
import {
  GCP_CSV_FIELDS, GCP_CSV_PREVIEW_COLUMNS, GCP_CSV_PREVIEW_ROWS, GCP_CSV_SKIPPED_LISTED, buildGcpRows, columnCountOf, detectDelimiter,
  guessMapping, isUnclosedQuoteRecord, looksLikeHeader, resolveGcpProj, readGcpCsvTable, suggestReverseY,
  type GcpCsvDelimiter, type GcpCsvField, type GcpCsvMapping, type GcpCsvRow, type GcpCsvSkip, type GcpCsvTable,
} from '../../utils/gcpCsvImport';
import { skipLineText } from '../../utils/gcpCsvMessages';
import type { PoiCsvEncoding } from '../../utils/poiTableCodec';

export type GcpCsvImportMode = 'add' | 'replace';
export interface GcpCsvImportPayload {
  rows: GcpCsvRow[];
  skipped: GcpCsvSkip[];
  mode: GcpCsvImportMode;
}

const props = defineProps<{
  visible: boolean;
  fileName: string;
  text: string;
  encoding: PoiCsvEncoding;
  /** 取り込み先の層の CRS と、画像の大きさ */
  crs?: CrsObject;
  width?: number;
  height?: number;
  /** この層の今の対応点の数（追加か置き換えかを選ばせる） */
  existingCount: number;
}>();
const emit = defineEmits<{ import: [GcpCsvImportPayload]; cancel: [] }>();
const { t } = useTranslation();

const FIELD_LABEL: Record<GcpCsvField, string> = {
  pixX: 'gcpcsv.field_pix_x', pixY: 'gcpcsv.field_pix_y', geoX: 'gcpcsv.field_geo_x', geoY: 'gcpcsv.field_geo_y',
};

const delimiter = ref<GcpCsvDelimiter>(',');
const table = ref<GcpCsvTable | null>(null);
const hasHeader = ref(false);
const mapping = reactive<GcpCsvMapping>({ pixX: 0, pixY: 1, geoX: 2, geoY: 3 });
const mappingFromHeader = ref(false);
const reverseY = ref(false);
const reverseYSuggested = ref(false);
const preset = ref<'wgs84' | 'mercator' | 'other'>('wgs84');
const otherProjText = ref('');
const mode = ref<GcpCsvImportMode>('add');
const dialogRoot = ref<HTMLElement | null>(null);

const projText = computed(() => (preset.value === 'wgs84' ? 'EPSG:4326' : preset.value === 'mercator' ? 'EPSG:3857' : otherProjText.value.trim()));
const PROJ_PROBLEM_KEY = { invalid: 'gcpcsv.proj_text_invalid', 'epsg-unsupported': 'gcpcsv.proj_epsg_unsupported', 'grid-unsupported': 'gcpcsv.proj_grid_unsupported' } as const;
/** 「PROJ 文字列で指定」の中身が使えないときの理由（使えるなら null） */
const projProblem = computed(() => {
  if (preset.value !== 'other') return null;
  const resolved = resolveGcpProj(projText.value);
  return resolved.ok ? null : resolved.problem;
});
const projTextInvalid = computed(() => projProblem.value !== null);
const projProblemMessage = computed(() => (projProblem.value ? t(PROJ_PROBLEM_KEY[projProblem.value]) : ''));

/** 区切りか見出しの有無が変わったとき、列の対応付けと紙の Y の反転を推定し直す */
function guess(): void {
  const records = table.value?.records ?? [];
  const guessed = guessMapping(hasHeader.value ? records[0]?.cells ?? [] : null);
  Object.assign(mapping, guessed.mapping);
  mappingFromHeader.value = hasHeader.value && guessed.fromHeader;
  reverseY.value = suggestReverseY(records, hasHeader.value, mapping.pixY);
  reverseYSuggested.value = reverseY.value;
}

function load(): void {
  const detected = detectDelimiter(props.text);
  delimiter.value = detected;
  const read = readGcpCsvTable(props.text, detected);
  table.value = read.ok ? read.table : null;
  hasHeader.value = table.value ? looksLikeHeader(table.value.records[0]?.cells) : false;
  preset.value = 'wgs84';
  otherProjText.value = '';
  mode.value = 'add';
  guess();
}

watch(() => [props.visible, props.text] as const, ([visible]) => {
  if (!visible) return;
  load();
  void nextTick(() => dialogRoot.value?.focus());
}, { immediate: true });

// キーボードに対してモーダル: Tab は画面の中で回り、フォーカスがどこにあっても Esc で閉じる
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
function onDocumentKeydown(event: KeyboardEvent): void {
  const root = dialogRoot.value;
  if (!root) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    emit('cancel');
    return;
  }
  if (event.key !== 'Tab') return;
  const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.offsetParent !== null);
  if (items.length === 0) { event.preventDefault(); return; }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (!root.contains(active) || active === root) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}
watch(() => props.visible, (visible) => {
  if (visible) document.addEventListener('keydown', onDocumentKeydown, true);
  else document.removeEventListener('keydown', onDocumentKeydown, true);
}, { immediate: true });
onBeforeUnmount(() => document.removeEventListener('keydown', onDocumentKeydown, true));

function changeDelimiter(value: GcpCsvDelimiter): void {
  delimiter.value = value;
  const read = readGcpCsvTable(props.text, value);
  if (!read.ok) return;
  table.value = read.table;
  hasHeader.value = looksLikeHeader(read.table.records[0]?.cells);
  guess();
}

function changeHasHeader(value: boolean): void {
  hasHeader.value = value;
  guess();
}

const records = computed(() => table.value?.records ?? []);
const columnCount = computed(() => Math.max(columnCountOf(records.value), 4));
// 見本の表に描く列: 先頭の 8 列と、対応付けた列（右にあっても描く）。残りは「ほか N 列」
const shownColumns = computed(() => {
  const shown = new Set<number>();
  for (let index = 0; index < Math.min(GCP_CSV_PREVIEW_COLUMNS, columnCount.value); index++) shown.add(index);
  for (const field of GCP_CSV_FIELDS) if (mapping[field] < columnCount.value) shown.add(mapping[field]);
  return [...shown].sort((a, b) => a - b);
});
const hiddenColumnCount = computed(() => columnCount.value - shownColumns.value.length);
const firstUnclosedQuoteLine = computed(() => table.value?.unclosedQuoteLines[0] ?? 0);
const headerCells = computed(() => (hasHeader.value ? records.value[0]?.cells ?? [] : []));
const columnLabel = (index: number): string => {
  const name = headerCells.value[index]?.trim();
  return name ? t('gcpcsv.column_named', { n: index + 1, name }) : t('gcpcsv.column_plain', { n: index + 1 });
};
const mappingDuplicate = computed(() => new Set(GCP_CSV_FIELDS.map((field) => mapping[field])).size < GCP_CSV_FIELDS.length);

const result = computed(() => {
  if (!table.value || mappingDuplicate.value) return null;
  const built = buildGcpRows(table.value, {
    hasHeader: hasHeader.value, mapping: { ...mapping }, reverseY: reverseY.value, projText: projText.value || 'EPSG:4326',
  }, { crs: props.crs, width: props.width, height: props.height });
  return built.ok ? built : null;
});
const accepted = computed(() => result.value?.rows.length ?? 0);
const skippedAll = computed(() => result.value?.skipped ?? []);
const skippedListed = computed(() => skippedAll.value.slice(0, GCP_CSV_SKIPPED_LISTED));
const skippedLines = computed(() => skippedListed.value.map((skip) => skipLineText(skip, t as never)));

// 見本: 見出し（あれば）に続く先頭の数行。表示する列は先頭の 8 列と対応付けた列まで
const previewRows = computed(() => records.value.slice(hasHeader.value ? 1 : 0).filter((record) => !isUnclosedQuoteRecord(record)).slice(0, GCP_CSV_PREVIEW_ROWS));
const roleOfColumn = (index: number): string => {
  const field = GCP_CSV_FIELDS.find((candidate) => mapping[candidate] === index);
  return field ? t(FIELD_LABEL[field]) : '';
};

const canImport = computed(() => accepted.value > 0 && !projTextInvalid.value && !mappingDuplicate.value);

function submit(): void {
  if (!canImport.value || !result.value) return;
  emit('import', { rows: result.value.rows, skipped: result.value.skipped, mode: props.existingCount > 0 ? mode.value : 'add' });
}
const encodingLabel = computed(() => t(props.encoding === 'shift_jis' ? 'gcpcsv.enc_shift_jis' : props.encoding === 'utf-8-bom' ? 'gcpcsv.enc_utf8_bom' : 'gcpcsv.enc_utf8'));
</script>

<template>
  <div v-if="visible" class="modal show d-block" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="gcpCsvTitle"
       data-testid="gcp-csv-dialog" ref="dialogRoot">
    <div class="modal-dialog modal-dialog-centered modal-dialog-scrollable modal-lg">
      <div class="modal-content">
        <div class="modal-header">
          <h2 id="gcpCsvTitle" class="modal-title fs-5">{{ t('gcpcsv.title') }}</h2>
        </div>
        <div class="modal-body">
          <!-- ファイルと読み方（自動で判定した値。違えば直す） -->
          <div class="d-flex flex-wrap align-items-center gap-3 mb-3 small">
            <span class="text-break"><span class="fw-bold">{{ t('gcpcsv.file_label') }}:</span> <span data-testid="gcp-csv-file">{{ fileName }}</span></span>
            <span><span class="fw-bold">{{ t('gcpcsv.encoding_label') }}:</span> <span data-testid="gcp-csv-encoding">{{ encodingLabel }}</span></span>
            <label class="d-flex align-items-center gap-1 mb-0">
              <span class="fw-bold">{{ t('gcpcsv.delimiter_label') }}:</span>
              <select class="form-select form-select-sm w-auto" data-testid="gcp-csv-delimiter" :value="delimiter"
                      @change="changeDelimiter(($event.target as HTMLSelectElement).value as GcpCsvDelimiter)">
                <option value=",">{{ t('gcpcsv.delim_comma') }}</option>
                <option value="&#9;">{{ t('gcpcsv.delim_tab') }}</option>
              </select>
            </label>
            <div class="form-check mb-0">
              <input id="gcpCsvHeader" class="form-check-input" type="checkbox" data-testid="gcp-csv-has-header" :checked="hasHeader"
                     @change="changeHasHeader(($event.target as HTMLInputElement).checked)">
              <label class="form-check-label" for="gcpCsvHeader">{{ t('gcpcsv.header_row') }}</label>
            </div>
          </div>
          <DiagnosticFeedback v-if="(table?.unclosedQuoteLines.length ?? 0) > 0" scope="field" :items="[{ key: 'quotes', severity: 'warning', message: t('gcpcsv.quotes_ignored', { line: firstUnclosedQuoteLine }) }]" />

          <!-- 列の対応付け -->
          <div class="fw-bold small mb-1">{{ t('gcpcsv.mapping_title') }}</div>
          <div class="row g-2 mb-1">
            <div v-for="field in GCP_CSV_FIELDS" :key="field" class="col-6 col-md-3">
              <label class="form-label small mb-0" :for="`gcpCsvCol-${field}`">{{ t(FIELD_LABEL[field]) }}</label>
              <select :id="`gcpCsvCol-${field}`" class="form-select form-select-sm" :data-testid="`gcp-csv-col-${field}`" v-model.number="mapping[field]">
                <option v-for="index in columnCount" :key="index" :value="index - 1">{{ columnLabel(index - 1) }}</option>
              </select>
            </div>
          </div>
          <p class="small text-muted mb-2" data-testid="gcp-csv-mapping-note">{{ t(mappingFromHeader ? 'gcpcsv.mapping_from_header' : 'gcpcsv.mapping_from_position') }}</p>
          <DiagnosticFeedback v-if="mappingDuplicate" scope="field" :items="[{ key: 'dup', severity: 'danger', message: t('gcpcsv.mapping_duplicate') }]" data-testid="gcp-csv-mapping-duplicate" />

          <!-- 座標の読み方 -->
          <div class="row g-2 mb-2">
            <div class="col-md-8">
              <div class="fw-bold small mb-1">{{ t('gcpcsv.crs_label') }}</div>
              <div class="form-check form-check-inline">
                <input id="gcpCsvCrsWgs" class="form-check-input" type="radio" value="wgs84" v-model="preset" data-testid="gcp-csv-crs-wgs84">
                <label class="form-check-label small" for="gcpCsvCrsWgs">{{ t('gcpcsv.crs_wgs84') }}</label>
              </div>
              <div class="form-check form-check-inline">
                <input id="gcpCsvCrsMerc" class="form-check-input" type="radio" value="mercator" v-model="preset" data-testid="gcp-csv-crs-mercator">
                <label class="form-check-label small" for="gcpCsvCrsMerc">{{ t('gcpcsv.crs_mercator') }}</label>
              </div>
              <div class="form-check form-check-inline">
                <input id="gcpCsvCrsOther" class="form-check-input" type="radio" value="other" v-model="preset" data-testid="gcp-csv-crs-other">
                <label class="form-check-label small" for="gcpCsvCrsOther">{{ t('gcpcsv.crs_other') }}</label>
              </div>
              <input v-if="preset === 'other'" type="text" class="form-control form-control-sm mt-1" data-testid="gcp-csv-proj-text"
                     :aria-label="t('gcpcsv.crs_other')" placeholder="+proj=tmerc +lat_0=36 +lon_0=139.8333333333333 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs" v-model="otherProjText">
              <DiagnosticFeedback v-if="projTextInvalid" scope="field" :items="[{ key: 'proj', severity: 'danger', message: projProblemMessage }]" data-testid="gcp-csv-proj-invalid" />
            </div>
            <div class="col-md-4">
              <div class="form-check form-check-inline">
                <input id="gcpCsvReverseY" class="form-check-input" type="checkbox" v-model="reverseY" data-testid="gcp-csv-reverse-y">
                <label class="form-check-label small" for="gcpCsvReverseY">{{ t('gcpcsv.reverse_y') }}</label>
              </div>
              <p v-if="reverseYSuggested" class="small text-muted mb-0">{{ t('gcpcsv.reverse_y_suggested') }}</p>
            </div>
          </div>

          <!-- 既存の対応点があるとき: 追加か置き換えか -->
          <div v-if="existingCount > 0" class="mb-2" role="radiogroup" :aria-label="t('gcpcsv.mode_label')">
            <span class="fw-bold small me-2">{{ t('gcpcsv.mode_label') }}</span>
            <div class="form-check form-check-inline">
              <input id="gcpCsvModeAdd" class="form-check-input" type="radio" value="add" v-model="mode" data-testid="gcp-csv-mode-add">
              <label class="form-check-label small" for="gcpCsvModeAdd">{{ t("gcpcsv.mode_add") }}</label>
            </div>
            <div class="form-check form-check-inline">
              <input id="gcpCsvModeReplace" class="form-check-input" type="radio" value="replace" v-model="mode" data-testid="gcp-csv-mode-replace">
              <label class="form-check-label small" for="gcpCsvModeReplace">{{ t('gcpcsv.mode_replace', { count: existingCount }) }}</label>
            </div>
          </div>
          <!-- 見本（先頭の数行）。どの列を何に使うかを列の上に出す -->
          <div class="fw-bold small mb-1">{{ t('gcpcsv.preview_title') }}</div>
          <div class="table-responsive mb-3" data-testid="gcp-csv-preview">
            <table class="table table-sm table-bordered mb-0 small gcp-csv-preview">
              <thead>
                <tr>
                  <th v-for="index in shownColumns.map((n) => n + 1)" :key="index" scope="col" class="text-nowrap" :class="{ 'table-primary': roleOfColumn(index - 1) }"
                      :data-role-column="index">{{ roleOfColumn(index - 1) || t('gcpcsv.role_unused') }}</th>
                </tr>
                <tr v-if="hasHeader">
                  <th v-for="index in shownColumns.map((n) => n + 1)" :key="index" scope="col" class="text-nowrap fw-normal text-muted">{{ headerCells[index - 1] ?? '' }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="record in previewRows" :key="record.line">
                  <td v-for="index in shownColumns.map((n) => n + 1)" :key="index" class="text-nowrap" :class="{ 'table-primary': roleOfColumn(index - 1) }">{{ record.cells[index - 1] ?? '' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-if="hiddenColumnCount > 0" class="small text-muted" data-testid="gcp-csv-hidden-columns">{{ t('gcpcsv.columns_more', { count: hiddenColumnCount }) }}</p>

          <!-- 取り込めない行（行番号と理由）。見本の直下に出し、列の対応付けを直しながら減るのを見られるようにする -->
          <div v-if="skippedAll.length > 0" class="mb-3">
            <div class="fw-bold small">{{ t('gcpcsv.skipped_title') }}</div>
            <ul class="small mb-0 gcp-csv-skipped" data-testid="gcp-csv-skipped">
              <li v-for="(line, index) in skippedLines" :key="index">{{ line }}</li>
              <li v-if="skippedAll.length > skippedListed.length">{{ t('gcpcsv.skipped_more', { count: skippedAll.length - skippedListed.length }) }}</li>
            </ul>
          </div>

        </div>
        <div class="modal-footer">
          <!-- 取り込める行数と飛ばす行数。ページを送らなくても、取り込むボタンのそばで見える -->
          <div class="w-100 small" role="status" aria-live="polite" data-testid="gcp-csv-summary"
               :class="accepted === 0 ? 'text-danger' : skippedAll.length > 0 ? 'text-warning-emphasis' : 'text-success'">
            <template v-if="result">
              {{ accepted > 0 ? t('gcpcsv.summary_ok', { count: accepted }) : t('gcpcsv.summary_none') }}
              <template v-if="skippedAll.length > 0"> {{ t('gcpcsv.summary_skipped', { count: skippedAll.length }) }}</template>
            </template>
            <template v-else-if="mappingDuplicate || projTextInvalid">{{ t('gcpcsv.summary_none') }}</template>
          </div>
          <button type="button" class="btn btn-outline-secondary" data-testid="gcp-csv-cancel" @click="emit('cancel')">{{ t('common.cancel') }}</button>
          <button type="button" class="btn btn-primary" data-testid="gcp-csv-submit" :disabled="!canImport" @click="submit">
            {{ t('gcpcsv.submit', { count: accepted }) }}
          </button>
        </div>
      </div>
    </div>
  </div>
  <div v-if="visible" class="modal-backdrop show"></div>
</template>

<style scoped>
.gcp-csv-skipped { max-height: 7rem; overflow: auto; }
.gcp-csv-preview td, .gcp-csv-preview th { max-width: 14rem; overflow: hidden; text-overflow: ellipsis; }
</style>
