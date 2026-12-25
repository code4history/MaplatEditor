<script setup lang="ts">
// 対応点（GCP）の CSV を取り込む前の確認の画面（Editor#78）。
// ファイルの文字コード・区切り・見出し・列の対応付け・地理の座標系を、先頭の数行の見本を見ながら確かめて直し、
// 取り込める行数と飛ばす行（行番号と理由）をその場で見せる。「取り込む」を押すまで文書は変わらない。
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useTranslation } from 'i18next-vue';
import type { CrsObject } from '@maplat/transform';
import ContextHelp from '../editor-ui/ContextHelp.vue';
import DiagnosticFeedback from '../editor-ui/DiagnosticFeedback.vue';
import {
  GCP_CSV_FIELDS, GCP_CSV_PREVIEW_COLUMNS, GCP_CSV_PREVIEW_ROWS, GCP_CSV_PREVIEW_SKIPPED_ROWS, GCP_CSV_SAME_POSITION_TOLERANCE, GCP_CSV_SKIPPED_LISTED, buildGcpRows, columnCountOf, detectDelimiter,
  dropOverlappingRows, findOverlappingRows, gcpCsvEpsgListText, guessMapping, isUnclosedQuoteRecord, looksLikeHeader, resolveGcpProj, readGcpCsvTable, suggestReverseY,
  type GcpCsvDelimiter, type GcpCsvField, type GcpCsvMapping, type GcpCsvRow, type GcpCsvSkip, type GcpCsvTable,
} from '../../utils/gcpCsvImport';
import type { GcpSpot } from '../../utils/gcpClipboard';
import { crsToMercator } from '../../utils/crsProjection';
import { skipLineText, skipReasonText } from '../../utils/gcpCsvMessages';
import { decodePoiCsvBytesAs, type PoiCsvEncoding } from '../../utils/poiTableCodec';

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
  /** 読んだままのバイト列。文字コードを選び直したときに読み直す（無ければ選び直せない） */
  bytes?: Uint8Array;
  /** この層の今の対応点の位置（番号の順）。同じ位置の行を見つけるのに使う */
  existingSpots?: readonly GcpSpot[];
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
/** 同じ位置の行（今の対応点・ファイルの中）を飛ばす。既定は飛ばす（同じ CSV を 2 回取り込んでも増えない） */
const skipSamePosition = ref(true);
/** 文字コードを選び直したときの本文（無ければ props.text） */
const decodedText = ref<string | null>(null);
const encodingChoice = ref<'utf-8' | 'shift_jis'>('utf-8');
const encodingUnreadable = ref(false);
const sourceText = computed(() => decodedText.value ?? props.text);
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
// 番号が使えないときは、使える番号を理由に添える（一覧は ⓘ と同じ表から作る）
const projProblemMessage = computed(() => (projProblem.value ? t(PROJ_PROBLEM_KEY[projProblem.value], gcpCsvEpsgListText()) : ''));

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
  decodedText.value = null;
  encodingChoice.value = props.encoding === 'shift_jis' ? 'shift_jis' : 'utf-8';
  encodingUnreadable.value = false;
  skipSamePosition.value = true;
  const detected = detectDelimiter(sourceText.value);
  delimiter.value = detected;
  const read = readGcpCsvTable(sourceText.value, detected);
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
  const read = readGcpCsvTable(sourceText.value, value);
  if (!read.ok) return;
  table.value = read.table;
  hasHeader.value = looksLikeHeader(read.table.records[0]?.cells);
  guess();
}

/** 自動で判定した文字コードが違っていたときに、選び直して読み直す。その文字コードで読めなければ元のまま */
function changeEncoding(select: HTMLSelectElement): void {
  if (!props.bytes) return;
  const value = select.value as 'utf-8' | 'shift_jis';
  const text = decodePoiCsvBytesAs(props.bytes, value);
  encodingUnreadable.value = text === null;
  if (text === null) { select.value = encodingChoice.value; return; } // 読めない文字コードは選べない（選択欄を元に戻す）
  encodingChoice.value = value;
  decodedText.value = text;
  const detected = detectDelimiter(text);
  const read = readGcpCsvTable(text, detected);
  if (!read.ok) { table.value = null; return; }
  delimiter.value = detected;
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
// 見本の表に描く列: 対応付けた 4 列を左に（横に送らなくても見える）、続けて先頭の列を 8 列になるまで。残りは「ほか N 列」
const shownColumns = computed(() => {
  const shown: number[] = [];
  for (const field of GCP_CSV_FIELDS) if (mapping[field] < columnCount.value && !shown.includes(mapping[field])) shown.push(mapping[field]);
  for (let index = 0; index < columnCount.value && shown.length < GCP_CSV_PREVIEW_COLUMNS; index++) if (!shown.includes(index)) shown.push(index);
  return shown;
});
const hiddenColumnCount = computed(() => columnCount.value - shownColumns.value.length);
const firstUnclosedQuoteLine = computed(() => table.value?.unclosedQuoteLines[0] ?? 0);
const headerCells = computed(() => (hasHeader.value ? records.value[0]?.cells ?? [] : []));
const columnLabel = (index: number): string => {
  const name = headerCells.value[index]?.trim();
  return name ? t('gcpcsv.column_named', { n: index + 1, name }) : t('gcpcsv.column_plain', { n: index + 1 });
};
const mappingDuplicate = computed(() => new Set(GCP_CSV_FIELDS.map((field) => mapping[field])).size < GCP_CSV_FIELDS.length);

const effectiveMode = computed<GcpCsvImportMode>(() => (props.existingCount > 0 ? mode.value : 'add'));
/** 列と座標の読み方から作った行（同じ位置の行を除く前） */
const built = computed(() => {
  if (!table.value || mappingDuplicate.value) return null;
  const rows = buildGcpRows(table.value, {
    hasHeader: hasHeader.value, mapping: { ...mapping }, reverseY: reverseY.value, projText: projText.value || 'EPSG:4326',
  }, { crs: props.crs, width: props.width, height: props.height });
  return rows.ok ? rows : null;
});
// 同じ位置の行。貼り付けの重なりの判定（spotsOverlap）と同じ実装。置き換えるときは今の対応点は消えるので、ファイルの中の重なりだけを見る
const overlaps = computed(() => {
  if (!built.value) return [];
  return findOverlappingRows(built.value.rows, {
    existing: effectiveMode.value === 'add' ? props.existingSpots ?? [] : [],
    tolerance: GCP_CSV_SAME_POSITION_TOLERANCE,
    toGeo: (native) => {
      const geo = crsToMercator(native, props.crs);
      return geo === false ? null : [geo[0], geo[1]];
    },
  });
});
const overlapExistingCount = computed(() => overlaps.value.filter((overlap) => overlap.kind === 'existing').length);
const overlapFileCount = computed(() => overlaps.value.filter((overlap) => overlap.kind === 'file').length);
const result = computed(() => {
  if (!built.value) return null;
  if (!skipSamePosition.value || overlaps.value.length === 0) return built.value;
  const dropped = dropOverlappingRows(built.value.rows, overlaps.value);
  return {
    ...built.value,
    rows: dropped.rows,
    skipped: [...built.value.skipped, ...dropped.skipped].sort((a, b) => a.line - b.line),
  };
});
const accepted = computed(() => result.value?.rows.length ?? 0);
const skippedAll = computed(() => result.value?.skipped ?? []);
const skippedListed = computed(() => skippedAll.value.slice(0, GCP_CSV_SKIPPED_LISTED));
const skippedLines = computed(() => skippedListed.value.map((skip) => skipLineText(skip, t as never)));
const skippedList = ref<HTMLElement | null>(null);
/** 件数の横の「理由を見る」: 飛ばす行の一覧へ送り、そこへフォーカスを移す */
function showSkippedReasons(): void {
  skippedList.value?.scrollIntoView({ block: 'nearest' });
  skippedList.value?.focus();
}

// 見本: 見出し（あれば）に続く先頭の数行と、それより後ろにある取り込めない行の例。取り込めない行には印と短い理由を付ける
interface PreviewEntry { key: string; line: number; cells: string[]; skip: GcpCsvSkip | null; reason: string }
const previewEntries = computed(() => {
  const skipByLine = new Map(skippedAll.value.map((skip) => [skip.line, skip]));
  const data = records.value.slice(hasHeader.value ? 1 : 0);
  const entry = (record: (typeof data)[number]): PreviewEntry => {
    const skip = skipByLine.get(record.line) ?? null;
    return {
      key: `${record.line}`, line: record.line, cells: isUnclosedQuoteRecord(record) ? [] : record.cells, skip,
      reason: skip ? skipReasonText(skip, t as never) : '',
    };
  };
  const head = data.slice(0, GCP_CSV_PREVIEW_ROWS);
  const headLines = new Set(head.map((record) => record.line));
  const later = data.filter((record) => skipByLine.has(record.line) && !headLines.has(record.line)).slice(0, GCP_CSV_PREVIEW_SKIPPED_ROWS);
  return { head: head.map(entry), later: later.map(entry) };
});
const roleOfColumn = (index: number): string => {
  const field = GCP_CSV_FIELDS.find((candidate) => mapping[candidate] === index);
  return field ? t(FIELD_LABEL[field]) : '';
};

const canImport = computed(() => accepted.value > 0 && !projTextInvalid.value && !mappingDuplicate.value);

function submit(): void {
  if (!canImport.value || !result.value) return;
  emit('import', { rows: result.value.rows, skipped: result.value.skipped, mode: effectiveMode.value });
}
// 文字コードの選択肢。自動の判定が BOM 付きの UTF-8 だったときは、その名前で出す
const utf8Label = computed(() => t(props.encoding === 'utf-8-bom' ? 'gcpcsv.enc_utf8_bom' : 'gcpcsv.enc_utf8'));
const epsgList = computed(() => gcpCsvEpsgListText());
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
            <label class="d-flex align-items-center gap-1 mb-0">
              <span class="fw-bold">{{ t('gcpcsv.encoding_label') }}:</span>
              <select class="form-select form-select-sm w-auto" data-testid="gcp-csv-encoding" :value="encodingChoice" :disabled="!bytes"
                      @change="changeEncoding($event.target as HTMLSelectElement)">
                <option value="utf-8">{{ utf8Label }}</option>
                <option value="shift_jis">{{ t('gcpcsv.enc_shift_jis') }}</option>
              </select>
            </label>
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
          <DiagnosticFeedback v-if="encodingUnreadable" scope="field" :items="[{ key: 'encoding', severity: 'danger', message: t('gcpcsv.encoding_unreadable') }]" data-testid="gcp-csv-encoding-unreadable" />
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
                <!-- 使える番号の一覧は、実際に受ける番号の表（gcpCsvImport.ts）から作る -->
                <ContextHelp :text="t('gcpcsv.crs_other_help', { named: epsgList.named, plane: epsgList.plane })" :ariaLabel="t('editor_ui.help_about', { name: t('gcpcsv.crs_other') })" data-testid="gcp-csv-crs-other-help" />
              </div>
              <input v-if="preset === 'other'" type="text" class="form-control form-control-sm mt-1" data-testid="gcp-csv-proj-text"
                     :aria-label="t('gcpcsv.crs_other')" placeholder="EPSG:6674" v-model="otherProjText">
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
          <!-- 同じ位置の行（今の対応点・ファイルの中）。既定は飛ばす -->
          <div v-if="overlaps.length > 0 || !skipSamePosition" class="mb-2 small" data-testid="gcp-csv-overlap">
            <div class="form-check form-check-inline mb-0">
              <input id="gcpCsvSkipSame" class="form-check-input" type="checkbox" v-model="skipSamePosition" data-testid="gcp-csv-skip-same">
              <label class="form-check-label" for="gcpCsvSkipSame">{{ t('gcpcsv.skip_same') }}</label>
            </div>
            <span class="text-muted" data-testid="gcp-csv-overlap-counts">
              <template v-if="overlapExistingCount > 0">{{ t('gcpcsv.same_existing', { n: overlapExistingCount }) }}</template>
              <template v-if="overlapFileCount > 0"> {{ t('gcpcsv.same_in_file', { n: overlapFileCount }) }}</template>
            </span>
          </div>
          <!-- 見本（先頭の数行）。どの列を何に使うかを列の上に出す -->
          <div class="fw-bold small mb-1">{{ t('gcpcsv.preview_title') }}</div>
          <div class="table-responsive mb-3" data-testid="gcp-csv-preview">
            <table class="table table-sm table-bordered mb-0 small gcp-csv-preview">
              <thead>
                <tr>
                  <th scope="col" class="text-nowrap">{{ t('gcpcsv.preview_line') }}</th>
                  <th v-for="index in shownColumns.map((n) => n + 1)" :key="index" scope="col" :class="{ 'table-primary': roleOfColumn(index - 1) }"
                      :data-role-column="index">{{ roleOfColumn(index - 1) || t('gcpcsv.role_unused') }}</th>
                </tr>
                <tr v-if="hasHeader">
                  <th scope="col"></th>
                  <th v-for="index in shownColumns.map((n) => n + 1)" :key="index" scope="col" class="fw-normal text-muted">{{ headerCells[index - 1] ?? '' }}</th>
                </tr>
              </thead>
              <tbody>
                <template v-for="entry in previewEntries.head" :key="entry.key">
                  <tr :class="{ 'table-danger': entry.skip }" :data-skipped-row="entry.skip ? entry.line : undefined">
                    <td class="text-nowrap text-muted">{{ entry.line }}</td>
                    <td v-for="index in shownColumns.map((n) => n + 1)" :key="index" class="text-nowrap" :class="{ 'table-primary': roleOfColumn(index - 1) && !entry.skip }">{{ entry.cells[index - 1] ?? '' }}</td>
                  </tr>
                  <tr v-if="entry.skip" class="table-danger" data-testid="gcp-csv-preview-reason">
                    <td colspan="99" class="text-danger-emphasis"><i class="bi bi-exclamation-triangle me-1" aria-hidden="true"></i>{{ entry.reason }}</td>
                  </tr>
                </template>
                <template v-if="previewEntries.later.length > 0">
                  <tr class="table-light"><td colspan="99" class="fw-semibold">{{ t('gcpcsv.preview_bad_rows') }}</td></tr>
                  <template v-for="entry in previewEntries.later" :key="entry.key">
                    <tr class="table-danger" :data-skipped-row="entry.line">
                      <td class="text-nowrap text-muted">{{ entry.line }}</td>
                      <td v-for="index in shownColumns.map((n) => n + 1)" :key="index" class="text-nowrap">{{ entry.cells[index - 1] ?? '' }}</td>
                    </tr>
                    <tr class="table-danger" data-testid="gcp-csv-preview-reason">
                      <td colspan="99" class="text-danger-emphasis"><i class="bi bi-exclamation-triangle me-1" aria-hidden="true"></i>{{ entry.reason }}</td>
                    </tr>
                  </template>
                </template>
              </tbody>
            </table>
          </div>
          <p v-if="hiddenColumnCount > 0" class="small text-muted" data-testid="gcp-csv-hidden-columns">{{ t('gcpcsv.columns_more', { count: hiddenColumnCount }) }}</p>

          <!-- 取り込めない行（行番号と理由）。見本の直下に出し、列の対応付けを直しながら減るのを見られるようにする -->
          <div v-if="skippedAll.length > 0" class="mb-3">
            <div class="fw-bold small">{{ t('gcpcsv.skipped_title') }}</div>
            <ul ref="skippedList" tabindex="-1" class="small mb-0 gcp-csv-skipped" data-testid="gcp-csv-skipped">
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
              <template v-if="skippedAll.length > 0"> {{ t('gcpcsv.summary_skipped', { count: skippedAll.length }) }}
                <button type="button" class="btn btn-link p-0 gcp-csv-see-reasons" data-testid="gcp-csv-see-reasons" @click="showSkippedReasons">{{ t('gcpcsv.see_reasons') }}</button>
              </template>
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
.gcp-csv-see-reasons { font-size: inherit; vertical-align: baseline; }
.gcp-csv-preview td, .gcp-csv-preview th { max-width: 9rem; overflow: hidden; text-overflow: ellipsis; }
/* 列の役割の見出しは、省略せず折り返す（対応付けた 4 列が横に送らなくても読める） */
.gcp-csv-preview thead th { white-space: normal; }
.gcp-csv-preview td[colspan] { max-width: none; white-space: normal; }
</style>
