<template>
  <div class="crs-estimation-panel d-flex flex-column h-100 bg-white" data-testid="crs-estimation-panel">
    <div class="d-flex align-items-center gap-2 p-2 border-bottom flex-shrink-0">
      <strong class="me-auto">{{ t('mapedit.crs_panel_heading') }}</strong>
      <button
        type="button"
        class="btn-close"
        data-testid="crs-panel-close"
        :aria-label="t('common.close')"
        @click="emit('close')"
      ></button>
    </div>

    <div class="crs-estimation-panel__scroll d-flex flex-column">
    <div class="crs-estimation-panel__content-scroll">
    <div v-if="stale" class="crs-estimation-panel__stale px-2 py-1 flex-shrink-0" data-testid="crs-panel-stale">
      <DiagnosticFeedback scope="section" :items="staleItems" />
      <button ref="staleButtonRef" type="button" class="btn btn-sm btn-outline-secondary" data-testid="crs-stale-reestimate"
        :disabled="estimating" @click="onStaleReestimate()">
        {{ t('mapedit.crs_reestimate_button') }}
      </button>
    </div>

    <div class="crs-estimation-panel__body p-2 d-flex flex-column gap-2">
      <div class="d-flex align-items-center gap-2">
        <!-- 推定の途中は、副機能選択の行に関係なく、ここで中止できる（行の「推定を中止」は CRS の推定の行を選んだときだけ見える）。
             「再推定」と「推定を中止」は 1 つのボタンで文言と動作を切り替え、押した後もフォーカスを保つ -->
        <button v-if="estimating || !stale"
          ref="primaryButtonRef"
          type="button"
          class="btn btn-sm btn-outline-secondary"
          :data-testid="estimating ? 'crs-panel-cancel-estimate' : 'crs-reestimate-button'"
          @click="onPrimaryButton()"
        >
          {{ estimating ? t('mapedit.crs_cancel_estimate_button') : t('mapedit.crs_reestimate_button') }}
        </button>
        <label class="small d-flex align-items-center gap-1">
          <input
            v-model="onshoreOnly"
            type="checkbox"
            class="form-check-input"
            data-testid="crs-onshore-only"
          />
          {{ t('mapedit.crs_onshore_only') }}
        </label>
        <span v-if="onshoreFilterChanged" class="small">{{ onshoreReestimateNote }}</span>
        <ContextHelp
          :text="t('mapedit.crs_onshore_only_help')"
          :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.crs_onshore_only') })"
        />
      </div>

      <!-- 推定の警告・失敗は DiagnosticFeedback（文言の t() は script 側の計算に置く） -->
      <DiagnosticFeedback
        v-if="warningItems.length"
        scope="section"
        :items="warningItems"
        data-testid="crs-panel-warnings"
      />
      <DiagnosticFeedback
        v-if="failureItems.length"
        scope="operation"
        :items="failureItems"
        data-testid="crs-panel-failure"
      />

      <template v-if="summary">
        <!-- 結論（推奨の CRS・変えるか維持か・改善率）だけを 1 行で出し、診断の内訳（件数の流れ・単位・y の向き・
             今の変換の形・比較の全文）は i に入れる（ui-operation-review U5） -->
        <div class="d-flex align-items-center gap-1" data-testid="crs-panel-verdict">
          <span v-if="!stale" class="small fw-bold" data-testid="crs-panel-comparison">{{ verdictMessage }}</span>
          <ContextHelp
            data-testid="crs-panel-details-help"
            :title="t('mapedit.crs_details_heading')"
            :text="detailsText"
            :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.crs_details_heading') })"
          />
        </div>

        <div>
          <div class="small fw-bold">{{ t('mapedit.crs_candidates_heading') }}</div>
          <div v-if="comparedNotice" class="small d-flex flex-wrap gap-2" data-testid="crs-panel-compared-candidate">
            <span>{{ t('mapedit.crs_best_candidate', { crs: comparedNotice.bestCrs }) }}</span>
            <span class="fw-bold">{{ t('mapedit.crs_compared_candidate', { crs: comparedNotice.comparedCrs }) }}</span>
          </div>
          <button v-if="candidateTable.length > 5" type="button" class="btn btn-sm btn-link p-0"
            data-testid="crs-candidates-toggle" :aria-expanded="showAllCandidates" @click="showAllCandidates = !showAllCandidates">
            {{ t(showAllCandidates ? 'mapedit.crs_candidates_show_top' : 'mapedit.crs_candidates_show_all') }}
          </button>
          <div class="crs-estimation-panel__table-scroll">
          <table class="table table-sm small crs-estimation-panel__candidates" data-testid="crs-panel-candidates">
            <thead>
              <tr>
                <th>{{ t('mapedit.crs_col_rank') }}</th>
                <th>{{ t('mapedit.crs_col_id') }}</th>
                <th>{{ t('mapedit.crs_col_name') }}</th>
                <th class="text-nowrap">
                  {{ t('mapedit.crs_col_score') }}
                  <ContextHelp class="ms-1"
                    :text="t('mapedit.crs_col_score_help')"
                    :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.crs_col_score') })"
                  />
                </th>
                <th class="text-nowrap">
                  {{ t('mapedit.crs_col_rms_short') }}
                  <ContextHelp class="ms-1"
                    :title="t('mapedit.crs_col_rms')"
                    :text="t('mapedit.crs_col_rms_help')"
                    :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.crs_col_rms') })"
                  />
                </th>
                <th class="text-nowrap">
                  {{ t('mapedit.crs_col_diff_short') }}
                  <ContextHelp class="ms-1"
                    :title="t('mapedit.crs_col_diff')"
                    :text="t('mapedit.crs_col_diff_help')"
                    :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.crs_col_diff') })"
                  />
                </th>
                <th>{{ t('mapedit.crs_col_unit') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in visibleCandidateTable"
                :key="row.id"
                :data-testid="`crs-panel-candidate-row-${row.id}`"
                :class="{ 'table-primary': row.id === selectedId }"
                role="button"
                tabindex="0"
                @click="selectCandidate(row.id)"
                @keydown.enter.prevent="selectCandidate(row.id)"
                @keydown.space.prevent="selectCandidate(row.id)"
              >
                <td>{{ row.rank }}</td>
                <td>{{ row.id }}</td>
                <td class="crs-estimation-panel__name" :title="row.name">{{ row.name }}</td>
                <td>{{ row.score === null ? '—' : row.score.toFixed(6) }}</td>
                <td>{{ row.rmsMeters.toFixed(2) }}</td>
                <td>{{ row.diff3857Percent === null ? '—' : `${row.diff3857Percent.toFixed(1)}%` }}</td>
                <td>{{ row.unitName }}</td>
              </tr>
            </tbody>
          </table>
          </div>
          <DiagnosticFeedback v-if="candidateSelectionError" scope="operation" :items="candidateSelectionErrorItems" data-testid="crs-candidate-error" />
        </div>

        <!-- 推奨（§4.8「推奨のまま採用」は比較切替なしでも押せる） -->
        <div class="d-flex flex-column gap-2" data-testid="crs-panel-recommendation">
          <div v-if="recommendedRecommendationText" class="small" data-testid="crs-recommended-viewpoint-recommendation">
            <div>{{ recommendedRecommendationText.headline }}</div>
            <div v-if="recommendedRecommendationText.note">{{ recommendedRecommendationText.note }}</div>
            <div v-if="!recommendedRecommendationText.calculating && viewpointOverwriteText(recommendedRecommendationText)" class="text-muted">{{ viewpointOverwriteText(recommendedRecommendationText) }}</div>
          </div>

          <DiagnosticFeedback
            v-if="advice && advice.reason === 'unavailable'"
            scope="section"
            :items="setupUnavailableItems"
            data-testid="crs-panel-setup-unavailable"
          />

          <div class="d-flex flex-wrap gap-2">
            <button
              v-for="card in setupCards"
              :key="card.key"
              type="button"
              class="btn"
              :class="selectedSetup === card.key ? 'btn-primary' : 'btn-outline-secondary'"
              :data-testid="`crs-setup-card-${card.key}`"
              :disabled="card.disabled"
              @click="chooseSetup(card.key)"
            >
              {{ t(setupLabelKey(card.key)) }}
              <span v-if="card.recommended" class="badge text-bg-success" data-testid="crs-setup-recommended">
                {{ t('mapedit.crs_setup_recommended_badge') }}
              </span>
            </button>
          </div>
          <ContextHelp
            v-if="advice && advice.reason === 'birdeye'"
            :text="birdeyeHelp"
            :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.crs_setup_recommended_badge') })"
          />

          <div v-if="manualRecommendationText" class="small" data-testid="crs-manual-viewpoint-recommendation">
            <div>{{ manualRecommendationText.headline }}</div>
            <div v-if="manualRecommendationText.note">{{ manualRecommendationText.note }}</div>
            <div v-if="!manualRecommendationText.calculating && viewpointOverwriteText(manualRecommendationText)" class="text-muted">{{ viewpointOverwriteText(manualRecommendationText) }}</div>
          </div>
        </div>
      </template>

      <!-- 見た目の比較（ベクタ＋ワープ済みラスター重ね合わせ） -->
      <div class="d-flex flex-column gap-2" data-testid="crs-panel-preview">
        <div class="small fw-bold">{{ t('mapedit.crs_preview_heading') }}</div>
        <div class="btn-group btn-group-sm" role="group">
          <button
            v-for="mode in previewModes"
            :key="mode"
            type="button"
            class="btn"
            :class="previewMode === mode ? 'btn-primary' : 'btn-outline-secondary'"
            :data-testid="`crs-preview-mode-${mode}`"
            @click="previewMode = mode"
          >
            {{ t(previewModeLabelKey(mode)) }}
          </button>
        </div>
        <label class="small d-flex align-items-center gap-2">
          {{ t('mapedit.crs_preview_opacity') }}
          <input
            type="range"
            min="0"
            max="100"
            step="5"
            :value="Math.round(previewOpacity * 100)"
            data-testid="crs-preview-opacity"
            @input="onOpacityInput"
          />
        </label>
        <DiagnosticFeedback
          v-if="previewFallbackNotice"
          scope="section"
          :items="previewFallbackItems"
          data-testid="crs-panel-preview-fallback"
        />
      </div>

      <!-- 残差（矢印・表） -->
      <div class="d-flex flex-column gap-2" data-testid="crs-panel-residuals">
        <div class="d-flex align-items-center gap-2">
          <span class="small fw-bold me-auto">
            {{ t('mapedit.crs_residuals_heading') }}
            <ContextHelp
              :text="t('mapedit.crs_residuals_help')"
              :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.crs_residuals_heading') })"
            />
          </span>
          <label class="small d-flex align-items-center gap-1">
            {{ t('mapedit.crs_residual_scale') }}
            <select v-model="residualScale" class="form-select form-select-sm w-auto" data-testid="crs-residual-scale">
              <option value="1x">{{ t('mapedit.crs_residual_scale_1x') }}</option>
              <option value="5x">{{ t('mapedit.crs_residual_scale_5x') }}</option>
              <option value="auto">{{ t('mapedit.crs_residual_scale_auto') }}</option>
            </select>
          </label>
          <ContextHelp
            :text="t('mapedit.crs_residual_scale_help')"
            :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.crs_residual_scale') })"
          />
        </div>
        <table class="table table-sm small" data-testid="crs-panel-residual-table">
          <thead>
            <tr>
              <th>{{ t('mapedit.crs_residual_table_gcp') }}</th>
              <th>{{ t('mapedit.crs_residual_table_distance') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in residualTable"
              :key="row.index"
              :data-testid="`crs-panel-residual-row-${row.index}`"
              role="button"
              @click="emit('pan-residual', row.measuredMerc)"
            >
              <td>{{ row.index }}</td>
              <td>{{ row.distanceMeters.toFixed(1) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    </div>

    <div v-if="summary" ref="actionRegion" class="crs-estimation-panel__actions border-top bg-white px-2 py-1 d-flex flex-column gap-1" data-testid="crs-panel-actions">
      <div v-if="adoptionFailed" ref="adoptionFeedbackTarget" class="crs-estimation-panel__feedback crs-estimation-panel__feedback--failure" tabindex="-1" data-testid="crs-adoption-feedback-local"
        :title="adoptionFeedbackLineItems.map((item) => item.message).join('\n')">
        <DiagnosticFeedback scope="operation" :items="adoptionFeedbackLineItems" />
      </div>
      <div v-if="stale && !adoptionSucceeded" class="small text-truncate" data-testid="crs-adoption-disabled-reason">{{ adoptionStaleHelp }}</div>
      <div v-if="!adoptionSucceeded" class="d-flex flex-nowrap align-items-center gap-2">
        <!-- 長い言語（fr など）でボタンが折り返して上の見出し（候補の表）に重ならないよう、1 行に収めて
             収まらなければ文言を省略し、全文は title に出す（#369）。推奨の採用は主道筋なので縮めない -->
        <button type="button" class="btn btn-sm btn-primary text-nowrap flex-shrink-0" data-testid="crs-adopt-recommended"
          :title="t('mapedit.crs_adopt_recommended_button')"
          :disabled="stale || !recommendedPlan" @click="recommendedPlan && emit('adopt', recommendedPlan.selection)">
          {{ t('mapedit.crs_adopt_recommended_button') }}
        </button>
        <button type="button" class="btn btn-sm btn-primary text-truncate" style="flex: 0 1 auto; min-width: 0;" data-testid="crs-adopt-button"
          :title="t('mapedit.crs_adopt_button')"
          :disabled="stale || adoptDisabled || !manual" @click="manual && emit('adopt', manual)">
          {{ t('mapedit.crs_adopt_button') }}
        </button>
        <ContextHelp
          v-if="advice && advice.reason === 'borderline' && advice.score !== null && !adoptionFallback"
          :text="t('mapedit.crs_setup_borderline_note', { score: advice.score.toFixed(6) })"
          :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.crs_setup_borderline_note') })"
        />
        <ContextHelp v-else-if="!recommendedPlan && recommendedDisabledReason" :text="recommendedDisabledHelp"
          :ariaLabel="t('editor_ui.unavailable_reason', { name: t('mapedit.crs_adopt_recommended_button') })" />
        <ContextHelp v-if="adoptDisabledReasonKey" :text="t(adoptDisabledReasonKey)"
          :ariaLabel="t('editor_ui.unavailable_reason', { name: t('mapedit.crs_adopt_button') })" />
      </div>
      <div v-if="!adoptionSucceeded && !adoptionFailed" class="d-flex flex-nowrap align-items-center gap-2 small">
        <span v-if="recommendedTarget" class="small text-truncate" style="flex: 1 1 0; min-width: 0;" data-testid="crs-adopt-recommended-target"
          :title="t('mapedit.crs_adopt_recommended_target', { crs: recommendedTarget.crsLabel, setup: t(recommendedTarget.setupLabelKey) })">
          {{ t('mapedit.crs_adopt_recommended_target', { crs: recommendedTarget.crsLabel, setup: t(recommendedTarget.setupLabelKey) }) }}
        </span>
        <span v-if="manualTarget && !adoptionTargetsMatch" class="small text-truncate" style="flex: 1 1 0; min-width: 0;" data-testid="crs-adopt-manual-target"
          :title="t('mapedit.crs_adopt_selected_target', { crs: manualTarget.crsLabel, setup: t(manualTarget.setupLabelKey) })">
          {{ t('mapedit.crs_adopt_selected_target', { crs: manualTarget.crsLabel, setup: t(manualTarget.setupLabelKey) }) }}
        </span>
      </div>
      <div v-if="adoptionFeedbackItems.length && adoptionSucceeded" ref="adoptionFeedbackTarget" class="crs-estimation-panel__feedback" tabindex="-1" data-testid="crs-adoption-feedback-local">
        <DiagnosticFeedback scope="operation" :items="adoptionFeedbackLineItems" />
      </div>
    </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, toRaw, watch } from 'vue';
import { useTranslation } from 'i18next-vue';
import type { Compiled, CrsObject, EdgeSet, WorldFile } from '@maplat/transform';
import type { CrsPreviewEventPayload, CrsRasterPreviewSpec } from '../../utils/crsRasterOverlay';
import type { GcpPair } from '@c4h/teiresias';
import ContextHelp from '../editor-ui/ContextHelp.vue';
import DiagnosticFeedback from '../editor-ui/DiagnosticFeedback.vue';
import type { DiagnosticItem } from '../editor-ui/editorUiTypes';
import type { CrsAdoptionSelection } from '../../utils/crsAdoption';
import { MAX_ESTIMATION_GCPS, type CrsEstimationAPI, type CrsEstimationResponse, type SelectedCrsCandidate } from '../../types/crsEstimation';
import { editorComputeBackend } from '../../services/editorComputeBackend';
import type { ViewpointMode } from '../../utils/viewpointMode';
import {
  panelViewpointRecommendation, viewpointRecommendationView, type ViewpointRecommendation,
} from '../../utils/viewpointRecommendation';
import {
  buildPreviewTin, createKeyMemo, createLatestGuard, otherLayersMarkKey, plainPreviewContext, previewLayerKey, recommendationForPreviewTin, recommendationKey,
  trimRecommendationCache,
  viewpointRecommendationForCandidate, type PreviewLayerContext,
} from '../../utils/crsPreviewTin';
import {
  estimationFailureMessageKey,
  adoptRecommendedPlan,
  base3857CandidateId,
  buildPipelineSummary,
  crsVerdict,
  currentCrsLabel,
  candidateRows,
  compare3857,
  comparedCandidateNotice,
  estimationResultFor,
  isEstimationStale,
  manualSelection,
  previewCornerPolygonMercator,
  previewMeshMercator,
  recommendedAdoptionTarget,
  residualRows,
  resolveBase3857Selected,
  setupAdvice,
  setupLabelKey,
  usableEstimation,
  warningMessageKeys,
  type AdoptRecommendedDisabledReason,
  type AdoptRecommendedVerdict,
  type PreviewMode,
  type ResidualRow,
  type ResidualScaleMode,
  type TransformSetupKey,
} from '../../utils/crsEstimationPanel';

const props = defineProps<{
  gcps: GcpPair[];
  edges: EdgeSet[];
  crs?: CrsObject;
  vertexMode: 'plain' | 'birdeye';
  strictMode: 'strict' | 'auto' | 'loose';
  editGeneration: number;
  layerIndex: number;
  width: number;
  height: number;
  bounds?: number[][];
  currentSetup: string;
  viewpointMode: ViewpointMode;
  adoptionFeedbackItems: DiagnosticItem[];
  adoptionSucceeded: boolean;
  adoptionFallback: boolean;
  adoptionFallbackCrs: string | null;
  adoptionNoticePresent: boolean;
  /** ほかの層の、今の構成での視点の変換モードの推奨（地図全体の推奨を決めるため。推奨を計算するときだけ呼ぶ。MaplatEditor#335） */
  computeOtherLayerModes: () => ViewpointMode[];
  /** ほかの層の「推奨に使ってよい三角網」の並び。清書・三角網の完成で変わる（編集の世代は進まない）。MaplatEditor#335 */
  otherLayersMark: readonly unknown[];
  /** 補完点の地図ごとの切り替え（採用の側の層の buildOptions.supplementPairs と同じ値） */
  supplementPairs: boolean;
}>();

const adoptionFailed = computed(() => !props.adoptionSucceeded
  && props.adoptionFeedbackItems.some((item) => item.severity === 'danger'));

const emit = defineEmits<{
  close: [];
  estimating: [boolean];
  'estimate-start': [];
  adopt: [CrsAdoptionSelection];
  /** 採用の対象（候補・変換の形）を選び直した。前の対象での採用の失敗の理由を、親が消す */
  'selection-change': [];
  residuals: [payload: { rows: ResidualRow[]; scaleMode: ResidualScaleMode }];
  preview: [payload: CrsPreviewEventPayload];
  'pan-residual': [merc: number[]];
  /** 推定の途中で中止した（試験と記録のため。推定が終わった後の押下では出さない） */
  cancelled: [];
}>();

const { t } = useTranslation();
const crsApi: CrsEstimationAPI | undefined = typeof window !== 'undefined' ? window.crs : undefined;

const estimating = ref(false);
/** 推定セッション単位（`runEstimate` / `cancelEstimate` で更新）。古い応答の棄却に使う。 */
const estimateSessionToken = ref(0);
/** `estimating` / `emit('estimating', …)` の解放判定用。進行中操作の解放が新操作を巻き込まない。 */
const uiBusyToken = ref(0);
/** 進行中のワーカーリクエスト。次を始める前に cancel して `active` の終了を待つ。 */
let inFlightRequest: Promise<unknown> | null = null;
/** 推定開始時点の GCP（推定後に編集されても、同じ推定の残差・再推定と混ぜない）。 */
const estimatedGcps = ref<GcpPair[] | null>(null);
const estimatedOnshoreOnly = ref<boolean | null>(null);
const response = ref<CrsEstimationResponse | null>(null);
const resultGeneration = ref<number | null>(null);
const onshoreOnly = ref(true);
const selectedCandidate = ref<SelectedCrsCandidate | null>(null);
const candidateCache = new Map<string, SelectedCrsCandidate>();
const base3857Selected = ref<SelectedCrsCandidate | null>(null);
const adoptionFeedbackTarget = ref<HTMLElement | null>(null);
const actionRegion = ref<HTMLElement | null>(null);
const previewMode = ref<PreviewMode>('original');
const previewOpacity = ref(0.7);
const previewFallbackNotice = ref(false);
const residualScale = ref<ResidualScaleMode>('1x');
const selectedSetup = ref<TransformSetupKey>('A');
const previewModes: PreviewMode[] = ['original', 'A', 'B', 'C'];

const usable = computed(() => usableEstimation(response.value));
const summary = computed(() => (usable.value ? buildPipelineSummary(usable.value, props.currentSetup) : null));
const failureItems = computed<DiagnosticItem[]>(() => {
  const messageKey = estimationFailureMessageKey(response.value);
  return messageKey
    ? [{ key: 'crs-failed', severity: 'danger', message: t(messageKey, { max: MAX_ESTIMATION_GCPS }) }]
    : [];
});
const staleItems = computed<DiagnosticItem[]>(() => [{
  key: props.adoptionNoticePresent ? 'crs-result-stale-after-adoption' : 'crs-result-stale',
  severity: 'warning',
  message: t(props.adoptionNoticePresent ? 'mapedit.crs_result_stale_after_adoption' : 'mapedit.crs_result_stale'),
}]);
const candidateSelectionErrorItems = computed<DiagnosticItem[]>(() => [
  { key: 'crs-candidate-selection-failed', severity: 'danger', message: t('mapedit.crs_candidate_select_failed') },
]);
const onshoreReestimateNote = computed(() => t('mapedit.crs_onshore_reestimate_note'));
const onshoreFilterChanged = computed(() => estimatedOnshoreOnly.value !== null
  && onshoreOnly.value !== estimatedOnshoreOnly.value);
const adoptionStaleHelp = computed(() => t('mapedit.crs_adoption_stale_help'));
const warningItems = computed<DiagnosticItem[]>(() => {
  if (!usable.value) return [];
  return warningMessageKeys(usable.value, props.gcps.length)
    .map((key) => ({ key, severity: 'warning' as const, message: t(key) }));
});
const setupUnavailableItems = computed<DiagnosticItem[]>(() => [
  { key: 'crs-setup-unavailable', severity: 'warning', message: t('mapedit.crs_setup_unavailable') },
]);
const adoptionFeedbackLineItems = computed<DiagnosticItem[]>(() => {
  if (!props.adoptionFeedbackItems.length) return [];
  const severityRank = { info: 0, success: 1, warning: 2, danger: 3 } as const;
  const severity = props.adoptionFeedbackItems.reduce<DiagnosticItem['severity']>(
    (top, item) => severityRank[item.severity] > severityRank[top] ? item.severity : top,
    'info',
  );
  return [{
    key: 'crs-adoption-feedback-line',
    severity,
    message: props.adoptionFeedbackItems.map((item) => item.message).join(' '),
  }];
});
const previewFallbackItems = computed<DiagnosticItem[]>(() => [
  { key: 'crs-preview-fallback', severity: 'warning', message: t('mapedit.crs_preview_fallback_notice') },
]);
const birdeyeHelp = computed(() => t('mapedit.crs_birdeye_note'));
const comparisonMessage = computed(() => {
  if (stale.value) return '';
  if (!usable.value) return t('mapedit.crs_compare_unavailable');
  const best = usable.value.selected!;
  const state = compare3857(usable.value.base3857Score, best);
  if (state.kind === 'switch') {
    return t('mapedit.crs_switch_recommended', { crs: state.crsLabel, percent: state.percent.toFixed(1) });
  }
  if (state.kind === 'keep') {
    return t('mapedit.crs_keep_3857_recommended', { percent: state.percent.toFixed(1) });
  }
  return t('mapedit.crs_compare_unavailable');
});
// 結論の 1 行。今の層の CRS と比べて「このまま」「EPSG:3857 へ戻す」「〇〇 へ変更」を出し分け、括弧の中に何と比べた値かを書く。
// 比べられないときは理由の文をそのまま出す
const verdict = computed(() => (stale.value || !usable.value
  ? null
  : crsVerdict(compare3857(usable.value.base3857Score, usable.value.selected!), currentCrsLabel(props.crs))));
const verdictMessage = computed(() => {
  const v = verdict.value;
  if (!v || v.kind === 'unavailable') return comparisonMessage.value;
  const basis = v.reason === 'improves'
    ? t('mapedit.crs_verdict_basis_improves', { percent: v.percent.toFixed(1) })
    : t('mapedit.crs_verdict_basis_below_threshold', { best: v.bestLabel, percent: v.percent.toFixed(1) });
  const key = v.kind === 'keep-current' ? 'mapedit.crs_verdict_keep_current'
    : v.kind === 'back-to-3857' ? 'mapedit.crs_verdict_back_to_3857' : 'mapedit.crs_verdict_switch';
  return t(key, { crs: v.crsLabel, basis });
});
// 内訳の最後の行は、結論と食い違わないよう判断を書かず事実だけにする（最良候補と EPSG:3857 の適合スコアの差）
const comparisonFact = computed(() => {
  if (!usable.value) return null;
  const state = compare3857(usable.value.base3857Score, usable.value.selected!);
  if (state.kind === 'unavailable') return t('mapedit.crs_compare_unavailable');
  return t('mapedit.crs_detail_best_vs_3857', { best: state.crsLabel, percent: state.percent.toFixed(1) });
});
// i の中の内訳（推定ごとに変わる値。件数の流れ・最良候補の CRS・単位・y の向き・今の変換の形・比較の全文）
const detailsText = computed(() => {
  const s = summary.value;
  if (!s) return '';
  return [
    t('mapedit.crs_pipeline_summary', {
      candidates: s.candidateCount, transformable: s.transformableCount, fitted: s.fittedCount,
    }),
    t('mapedit.crs_result_crs', { crs: s.crsLabel }),
    ...(s.unitName ? [t('mapedit.crs_result_unit', { unit: s.unitName })] : []),
    s.yScaleSign === -1 ? t('mapedit.crs_result_yaxis_down') : t('mapedit.crs_result_yaxis_up'),
    t('mapedit.crs_result_current_setup', { setup: t(s.currentSetupKey) }),
    ...(stale.value || !comparisonFact.value ? [] : [comparisonFact.value]),
  ].map((line) => `・${line}`).join('\n');
});
const candidateTable = computed(() => (usable.value
  ? candidateRows(usable.value.ranked, usable.value.base3857Score)
  : []));
const visibleCandidateTable = computed(() => showAllCandidates.value ? candidateTable.value : candidateTable.value.slice(0, 5));
const selectedId = computed(() => selectedCandidate.value?.id ?? usable.value?.selected?.id ?? null);
const showAllCandidates = ref(false);
const candidateSelectionError = ref(false);

const advice = computed(() => {
  const candidate = selectedCandidate.value ?? usable.value?.selected ?? null;
  if (!candidate) return null;
  const isFallbackCandidate = props.adoptionFallback && props.adoptionFallbackCrs === `${candidate.authority}:${candidate.code}`;
  return setupAdvice(estimationResultFor(candidate), props.vertexMode, isFallbackCandidate ? 'C' : null);
});
const setupCards = computed(() => advice.value?.cards ?? []);
const stale = computed(() => isEstimationStale(resultGeneration.value, props.editGeneration));

const manual = computed<CrsAdoptionSelection | null>(() => {
  const candidate = selectedCandidate.value ?? usable.value?.selected ?? null;
  return candidate ? manualSelection(candidate, selectedSetup.value) : null;
});
const manualTarget = computed(() => (manual.value
  ? { crsLabel: `${manual.value.selected.authority}:${manual.value.selected.code}`, setupLabelKey: setupLabelKey(manual.value.setup) }
  : null));
const adoptDisabled = computed(() => {
  if (!manual.value) return true;
  if (!manual.value.selected.coreCompatible) return true;
  return advice.value?.cards.find((card) => card.key === selectedSetup.value)?.disabled ?? false;
});
const adoptDisabledReasonKey = computed(() => {
  if (manual.value && !manual.value.selected.coreCompatible) return 'mapedit.crs_core_incompatible';
  return null;
});

// 「推奨のまま採用」の判定は 1 つにまとめ、plan と disabled が同じ base3857Selected の
// フォールバック（全体推定の selected が 3857 のときはそれ）を参照する。
const recommendedVerdict = computed<AdoptRecommendedVerdict | null>(() => {
  if (stale.value || !usable.value) return null;
  return adoptRecommendedPlan({
    response: response.value,
    base3857Selected: resolveBase3857Selected(usable.value, base3857Selected.value),
    vertexMode: props.vertexMode,
  });
});
const recommendedPlan = computed(() => recommendedVerdict.value?.plan ?? null);
const recommendedTarget = computed(() => (recommendedPlan.value
  ? recommendedAdoptionTarget(recommendedPlan.value)
  : null));
const adoptionTargetsMatch = computed(() => !!recommendedTarget.value && !!manualTarget.value
  && recommendedTarget.value.crsLabel === manualTarget.value.crsLabel
  && recommendedTarget.value.setupLabelKey === manualTarget.value.setupLabelKey);
// 視点の変換モードの推奨（MaplatEditor#335・設計書 §5.3）。採用ボタンの対象（選んだ候補×形、推奨のまま採用の選択）ごとに、
// 見た目の比較の切り替えとは別に求める。2 つの対象が同じなら、計算も表示も 1 つ。
// 覚えるのはこの層の推奨（null は三角網を作れなかった）だけ。ほかの層の推奨は、印（otherLayersMark）と世代が変わったときだけ求め直す
const recommendationCache = reactive(new Map<string, ViewpointRecommendation | null>());
const recommendationPending = reactive(new Set<string>());
/** 推定の結果を反映するたびに進める。同じ候補 id でも中身が違う前の推定の推奨を、鍵から外す */
const responseEpoch = ref(0);
const othersMemo = createKeyMemo<ViewpointMode[]>();
function otherModes(): ViewpointMode[] {
  return othersMemo.get(`${props.editGeneration}|${otherLayersMarkKey(props.otherLayersMark)}`, props.computeOtherLayerModes);
}

/** 試しの三角網を作った層の番号（パネルを閉じるときに worker から捨てる） */
const previewLayerIndexes = new Set<number>();
function previewContext(): PreviewLayerContext {
  previewLayerIndexes.add(props.layerIndex);
  // props の対応線・bounds・crs は reactive の proxy。そのままでは structuredClone と worker への受け渡しが失敗する
  return plainPreviewContext({
    layerIndex: props.layerIndex, width: props.width, height: props.height, bounds: props.bounds,
    edges: props.edges, crs: props.crs, strictMode: props.strictMode, vertexMode: props.vertexMode,
    supplementPairs: props.supplementPairs,
  });
}
function recommendationKeyFor(candidate: SelectedCrsCandidate, setup: TransformSetupKey): string {
  return recommendationKey(candidate, setup, {
    editGeneration: props.editGeneration, strictMode: props.strictMode, vertexMode: props.vertexMode,
    supplementPairs: props.supplementPairs, layerIndex: props.layerIndex, edges: props.edges,
    estimateSession: responseEpoch.value,
  });
}
function storeRecommendation(key: string, own: ViewpointRecommendation | undefined) {
  // 結果が古い間・推定中は、覚え書きに書かない（推定のやり直しの前の結果を新しい鍵に入れない）
  if (stale.value || estimating.value) return;
  recommendationCache.set(key, own ?? null);
  trimRecommendationCache(recommendationCache, new Set(recommendationTargets.value.map(
    (target) => recommendationKeyFor(target.candidate, target.setup))), 32);
}
async function ensureRecommendation(candidate: SelectedCrsCandidate, setup: TransformSetupKey) {
  const key = recommendationKeyFor(candidate, setup);
  if (recommendationCache.has(key) || recommendationPending.has(key)) return;
  recommendationPending.add(key);
  try {
    storeRecommendation(key, await viewpointRecommendationForCandidate(
      setup, candidate, previewContext(), (request, isCurrent) => editorComputeBackend.updateTin(request, isCurrent)));
  } catch {
    storeRecommendation(key, undefined);
  } finally {
    recommendationPending.delete(key);
  }
}
const recommendationTargets = computed(() => {
  if (stale.value) return [];
  const targets: { candidate: SelectedCrsCandidate; setup: TransformSetupKey }[] = [];
  if (manual.value && !adoptDisabled.value) targets.push({ candidate: manual.value.selected, setup: manual.value.setup });
  const plan = recommendedPlan.value;
  if (plan) targets.push({ candidate: plan.selection.selected, setup: plan.selection.setup });
  return targets;
});
watch([recommendationTargets, estimating, () => props.editGeneration, () => props.strictMode, () => props.vertexMode,
  () => props.supplementPairs, () => props.edges],
  () => {
    if (estimating.value) return;
    for (const target of recommendationTargets.value) void ensureRecommendation(target.candidate, target.setup);
  },
  { immediate: true, deep: true });

function recommendationTextFor(target: { candidate: SelectedCrsCandidate; setup: TransformSetupKey } | null) {
  if (!target || stale.value || estimating.value) return null;
  const key = recommendationKeyFor(target.candidate, target.setup);
  if (!recommendationCache.has(key)) {
    return recommendationPending.has(key)
      ? { headline: t('mapedit.crs_viewpoint_recommend_calculating'), note: null, calculating: true, modeKey: null }
      : null;
  }
  const rec = panelViewpointRecommendation(recommendationCache.get(key) ?? undefined, otherModes());
  if (!rec) return null;
  const view = viewpointRecommendationView(rec);
  const names = { mode: t(view.modeKey), constantMode: t('mapedit.viewpoint_mode_constant'), gridMode: t('mapedit.viewpoint_mode_grid') };
  return {
    headline: view.detail
      ? t('mapedit.crs_viewpoint_recommend', { ...names, ...view.detail })
      : t('mapedit.crs_viewpoint_recommend_no_stats', names),
    note: view.noteKey ? t(view.noteKey, names) : null,
    calculating: false,
    modeKey: view.modeKey,
  };
}

function viewpointOverwriteText(recommendation: { modeKey: string | null }) {
  if (!recommendation.modeKey) return '';
  const current = t(`mapedit.viewpoint_mode_${props.viewpointMode}`);
  const replacement = t(recommendation.modeKey);
  if (current === replacement) return '';
  return t('mapedit.crs_viewpoint_recommend_overwrite', { current, replacement });
}
const sameRecommendationTarget = computed(() => {
  const plan = recommendedPlan.value;
  return !!plan && !!manual.value && plan.selection.setup === manual.value.setup
    && plan.selection.selected.id === manual.value.selected.id;
});
const recommendedRecommendationText = computed(() => recommendationTextFor(
  recommendedPlan.value ? { candidate: recommendedPlan.value.selection.selected, setup: recommendedPlan.value.selection.setup } : null));
const manualRecommendationText = computed(() => (sameRecommendationTarget.value || !manual.value || adoptDisabled.value
  ? null
  : recommendationTextFor({ candidate: manual.value.selected, setup: manual.value.setup })));

const comparedNotice = computed(() => (usable.value
  ? comparedCandidateNotice(usable.value.selected, selectedCandidate.value)
  : null));
const recommendedDisabledReason = computed<AdoptRecommendedDisabledReason | null>(
  () => recommendedVerdict.value?.disabled ?? null);
const recommendedDisabledHelp = computed(() => {
  switch (recommendedDisabledReason.value) {
    case 'no-base-score': return t('mapedit.crs_compare_unavailable');
    case 'core-incompatible': return t('mapedit.crs_core_incompatible');
    case 'unavailable': return t('mapedit.crs_setup_unavailable');
    default: return t('mapedit.crs_estimate_failed');
  }
});

const residualTable = computed<ResidualRow[]>(() => {
  const candidate = selectedCandidate.value ?? usable.value?.selected ?? null;
  if (!candidate) return [];
  // 同一推定の gcpsNew（画素・実測の組）だけで残差を出す（推定後に編集した GCP と混ぜない）
  return residualRows(candidate, candidate.gcpsNew);
});

function previewModeLabelKey(mode: PreviewMode): string {
  if (mode === 'original') return 'mapedit.crs_compare_original';
  return setupLabelKey(mode);
}

function cloneGcpsForIpc(gcps: GcpPair[]): GcpPair[] {
  // toRaw は最上位しか剥がさないため、JSON 化で nested Proxy も IPC 用の素の値にする。
  return JSON.parse(JSON.stringify(toRaw(gcps))) as GcpPair[];
}

function onOpacityInput(event: Event) {
  const value = Number((event.target as HTMLInputElement).value);
  if (Number.isFinite(value)) previewOpacity.value = value / 100;
}

let focusPrimaryOnStart = false;

function beginBusy(): number {
  uiBusyToken.value += 1;
  estimating.value = true;
  emit('estimating', true);
  if (focusPrimaryOnStart) {
    focusPrimaryOnStart = false;
    void nextTick(() => primaryButtonRef.value?.focus());
  }
  return uiBusyToken.value;
}

function endBusy(token: number) {
  if (token !== uiBusyToken.value) return;
  estimating.value = false;
  emit('estimating', false);
}

function trackRequest<T>(request: Promise<T>): Promise<T> {
  inFlightRequest = request;
  const clear = () => { if (inFlightRequest === request) inFlightRequest = null; };
  request.then(clear, clear);
  return request;
}

/** 進行中リクエストがあれば cancel し、ワーカーの `active` 終了（応答の到着）を待ってから次を始める。 */
async function settleInFlight() {
  if (!inFlightRequest) return;
  await crsApi?.cancel();
  await inFlightRequest.catch(() => {});
}

async function runEstimate() {
  if (!crsApi) return;
  emit('estimate-start');
  await settleInFlight();
  estimateSessionToken.value += 1;
  const session = estimateSessionToken.value;
  const busy = beginBusy();
  // 推定開始時点の入力を凍結する（推定後の GCP 編集を同じ推定の残差・再推定に混ぜない）。
  // 世代も同じ時点で控える（応答の到着時に読むと、推定の途中の編集が「古い」にならない）
  const generationSnapshot = props.editGeneration;
  const gcpsSnapshot = cloneGcpsForIpc(props.gcps);
  const onshoreSnapshot = onshoreOnly.value;
  estimatedGcps.value = gcpsSnapshot;
  estimatedOnshoreOnly.value = onshoreSnapshot;
  candidateSelectionError.value = false;
  try {
    const result = await trackRequest(crsApi.estimate({ gcps: gcpsSnapshot, onshoreOnly: onshoreSnapshot }));
    if (session !== estimateSessionToken.value || result.status === 'canceled') return;
    applyResponse(result, generationSnapshot);
    const usableResult = usableEstimation(result);
    if (usableResult && base3857CandidateId(usableResult)) {
      // 同じ推定セッション内で直列に済ませる（`watch` からの別発火と競合させない）
      await ensureBase3857Selected(session);
    }
  } finally {
    endBusy(busy);
  }
}

async function cancelEstimate() {
  if (!crsApi || !estimating.value) return;
  emit('cancelled');
  estimateSessionToken.value += 1;
  uiBusyToken.value += 1;
  estimating.value = false;
  emit('estimating', false);
  await crsApi.cancel();
}

const primaryButtonRef = ref<HTMLButtonElement | null>(null);
const staleButtonRef = ref<HTMLButtonElement | null>(null);

/** 古い結果の「再推定」: 推定を始めたら、押したボタン（押せなくなる）からパネルの「推定を中止」へフォーカスを移す */
function onStaleReestimate() {
  // ボタンは推定が始まった（estimating が真になった）後に現れるので、beginBusy の後で移す
  focusPrimaryOnStart = true;
  void runEstimate();
}

/** 「再推定」／「推定を中止」: 中止した後に結果が古いままなら、このボタンは消えるので、古い結果の「再推定」へフォーカスを移す */
function onPrimaryButton() {
  if (estimating.value) {
    void cancelEstimate();
    void nextTick(() => { if (!primaryButtonRef.value) staleButtonRef.value?.focus(); });
    return;
  }
  void runEstimate();
}

function applyResponse(result: CrsEstimationResponse, generationAtStart: number) {
  response.value = result;
  resultGeneration.value = generationAtStart;
  responseEpoch.value += 1;
  recommendationCache.clear();
  candidateCache.clear();
  base3857Selected.value = null;
  const usableResult = usableEstimation(result);
  selectedCandidate.value = usableResult?.selected ?? null;
  if (usableResult?.selected) {
    candidateCache.set(usableResult.selected.id, usableResult.selected);
    const cards = setupAdvice(estimationResultFor(usableResult.selected), props.vertexMode)?.cards ?? [];
    selectedSetup.value = cards.find((card) => card.recommended)?.key ?? 'A';
  }
}

/** 候補行の選択（単体再推定。同一入力はキャッシュし、推定開始時点の GCP で再推定する）。 */
async function selectCandidate(candidateId: string) {
  if (!crsApi || !usable.value || !estimatedGcps.value) return;
  candidateSelectionError.value = false;
  if (candidateId !== selectedId.value) emit('selection-change');
  const cached = candidateCache.get(candidateId);
  if (cached) {
    selectedCandidate.value = cached;
    return;
  }
  await settleInFlight();
  const session = estimateSessionToken.value;
  const busy = beginBusy();
  try {
    const result = await trackRequest(crsApi.estimateCandidate({
      gcps: cloneGcpsForIpc(estimatedGcps.value), onshoreOnly: estimatedOnshoreOnly.value ?? undefined, candidateId,
    }));
    if (session !== estimateSessionToken.value || result.status === 'canceled') return;
    const single = usableEstimation(result);
    if (single?.selected) {
      candidateCache.set(candidateId, single.selected);
      selectedCandidate.value = single.selected;
    } else {
      candidateSelectionError.value = true;
    }
  } catch {
    candidateSelectionError.value = true;
  } finally {
    endBusy(busy);
  }
}

/** 「推奨のまま採用」が 3857 を採るとき、完全な `selected` を先に単体再推定で用意する。 */
async function ensureBase3857Selected(session: number) {
  if (!crsApi || !estimatedGcps.value || base3857Selected.value || session !== estimateSessionToken.value) return;
  const usableResult = usable.value;
  if (!usableResult) return;
  const candidateId = base3857CandidateId(usableResult);
  if (!candidateId) {
    base3857Selected.value = resolveBase3857Selected(usableResult, null);
    return;
  }
  const cached = candidateCache.get(candidateId);
  if (cached) {
    base3857Selected.value = cached;
    return;
  }
  const result = await trackRequest(crsApi.estimateCandidate({
    gcps: cloneGcpsForIpc(estimatedGcps.value), onshoreOnly: estimatedOnshoreOnly.value ?? undefined, candidateId,
  }));
  if (session !== estimateSessionToken.value || result.status === 'canceled') return;
  const single = usableEstimation(result);
  if (single?.selected) {
    candidateCache.set(candidateId, single.selected);
    base3857Selected.value = single.selected;
  }
}

function chooseSetup(key: TransformSetupKey) {
  if (key !== selectedSetup.value) emit('selection-change');
  selectedSetup.value = key;
  if (key === 'A' || key === 'B' || key === 'C') previewMode.value = key;
}

watch([residualTable, residualScale], () => {
  emit('residuals', { rows: residualTable.value, scaleMode: residualScale.value });
}, { deep: true, immediate: true });

// 比較プレビュー（A: 四隅ポリゴン / B・C: 一時ワーカーの三角網。表示専用で文書を一切変えない）。
// 三角網の作り方は、採用ボタンのそばの推奨と同じ buildPreviewTin。依頼の新旧は最新の番号だけを採る
const previewGuard = createLatestGuard();
let lastPreviewGeojson: unknown = null;
let lastPreviewRasterSpec: CrsRasterPreviewSpec | null = null;
watch([previewMode, selectedCandidate, () => props.vertexMode, () => props.strictMode, () => props.supplementPairs,
  () => props.edges, () => props.crs], async () => {
  // 新しい依頼を数えるのが最初。「元のまま」へ戻したときも、走っていた B・C の結果を捨てる
  const token = previewGuard.next();
  const mode = previewMode.value;
  const candidate = selectedCandidate.value;
  lastPreviewGeojson = null;
  lastPreviewRasterSpec = null;
  emit('preview', { mode, opacity: previewOpacity.value, geojson: null, rasterSpec: null });
  if (mode === 'original' || !candidate) {
    previewFallbackNotice.value = false;
    return;
  }
  if (mode === 'A') {
    const corners = props.layerIndex === 0
      ? [[0, 0], [props.width, 0], [props.width, props.height], [0, props.height]]
      : (props.bounds ?? []).map((point) => [point[0], point[1]]);
    const geojson = previewCornerPolygonMercator({
      worldFile: candidate.worldFile as WorldFile, crs: candidate.crs, pixelCorners: corners,
    });
    if (!previewGuard.isCurrent(token)) return;
    previewFallbackNotice.value = false;
    const rasterSpec: CrsRasterPreviewSpec = {
      mode: 'A',
      layerIndex: props.layerIndex,
      crs: candidate.crs,
      worldFile: candidate.worldFile as WorldFile,
      bounds: props.bounds,
    };
    lastPreviewGeojson = geojson;
    lastPreviewRasterSpec = rasterSpec;
    emit('preview', { mode, opacity: previewOpacity.value, geojson, rasterSpec });
    return;
  }
  try {
    const context = previewContext();
    const recommendationKeyAtStart = recommendationKeyFor(candidate, mode);
    const built = await buildPreviewTin(
      mode, candidate, context, (request, isCurrent) => editorComputeBackend.updateTin(request, isCurrent));
    if (!previewGuard.isCurrent(token)) return;
    if (built.status === 'unavailable') {
      previewFallbackNotice.value = false;
      return;
    }
    const { tin, compiled, diagnostics } = built;
    const geojson = previewMeshMercator({ bakw: tin.tins?.bakw, yaxisMode: tin.yaxisMode, crs: candidate.crs });
    if (!previewGuard.isCurrent(token)) return;
    // 同じ対象（候補×形）の推奨がまだ無ければ、この三角網から出す（作り直さない）
    if (!recommendationCache.has(recommendationKeyAtStart)) {
      storeRecommendation(recommendationKeyAtStart, recommendationForPreviewTin(mode, candidate, context, tin));
    }
    previewFallbackNotice.value = mode === 'B'
      && diagnostics?.requestedOuterTransform === 'worldFile'
      && diagnostics?.outerTransform === 'extrapolate';
    const rasterSpec: CrsRasterPreviewSpec = {
      mode,
      layerIndex: props.layerIndex,
      crs: candidate.crs,
      compiled: compiled as Compiled,
      bounds: context.bounds,
    };
    lastPreviewGeojson = geojson || null;
    lastPreviewRasterSpec = rasterSpec;
    emit('preview', { mode, opacity: previewOpacity.value, geojson: geojson || null, rasterSpec });
  } catch {
    if (!previewGuard.isCurrent(token)) return;
    previewFallbackNotice.value = false;
    lastPreviewGeojson = null;
    lastPreviewRasterSpec = null;
    emit('preview', { mode, opacity: previewOpacity.value, geojson: null, rasterSpec: null });
  }
}, { deep: true, immediate: true });

// 不透明度だけの変更では幾何を作り直さない（geojson の null 初期化や TIN 再計算で点滅させない）
watch(previewOpacity, () => {
  emit('preview', {
    mode: previewMode.value,
    opacity: previewOpacity.value,
    geojson: lastPreviewGeojson,
    rasterSpec: lastPreviewRasterSpec,
  });
});

onBeforeUnmount(() => {
  estimateSessionToken.value += 1;
  uiBusyToken.value += 1;
  // 推定中に閉じたら、親の `crsPanelEstimating` を true 残りにせずワーカーも止める
  if (estimating.value) {
    estimating.value = false;
    emit('estimating', false);
    void crsApi?.cancel();
  }
  emit('residuals', { rows: [], scaleMode: residualScale.value });
  emit('preview', { mode: 'original', opacity: previewOpacity.value, geojson: null, rasterSpec: null });
  // 試しの三角網を worker に残さない
  for (const index of previewLayerIndexes) void editorComputeBackend.disposeLayer(previewLayerKey(index)).catch(() => {});
});

async function focusAdoptionFeedback() {
  await nextTick();
  if (!props.adoptionFeedbackItems.length) return;
  const target = adoptionFeedbackTarget.value;
  const region = actionRegion.value;
  if (adoptionFailed.value) {
    if (region) region.scrollTop = 0;
    const recoverAction = region?.querySelector<HTMLButtonElement>('[data-testid="crs-adopt-recommended"]:not(:disabled)')
      ?? region?.querySelector<HTMLButtonElement>('[data-testid="crs-adopt-button"]:not(:disabled)');
    recoverAction?.focus({ preventScroll: true });
    return;
  }
  target?.focus({ preventScroll: true });
  if (!target || !region) return;
  const regionRect = region.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  if (targetRect.top < regionRect.top) {
    region.scrollTop -= regionRect.top - targetRect.top;
  } else if (targetRect.bottom > regionRect.bottom) {
    region.scrollTop += targetRect.bottom - regionRect.bottom;
  }
}

defineExpose({ runEstimate, cancelEstimate, focusAdoptionFeedback });
</script>

<style scoped>
.crs-estimation-panel {
  border-right: 1px solid var(--bs-border-color, #dee2e6);
  min-height: 0;
  overflow: hidden;
}

.crs-estimation-panel__scroll {
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
}

.crs-estimation-panel__content-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
}

.crs-estimation-panel__body {
  flex: 0 0 auto;
}

.crs-estimation-panel__stale {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex: 0 0 auto;
  min-width: 0;
}

.crs-estimation-panel__stale :deep(.editor-diagnostic) {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
}

.crs-estimation-panel__stale :deep(.editor-diagnostic__item),
.crs-estimation-panel__stale :deep(.editor-diagnostic__message) {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.crs-estimation-panel__stale > button {
  flex: 0 0 auto;
}

.crs-estimation-panel__actions {
  /* 帯は中身の高さを取り、縮むのは上の本体だけにする（上限を付けると、低い窓で失敗の理由とボタンが帯の中で切れる） */
  flex: 0 0 auto;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  background: var(--bs-body-bg, #fff);
  box-shadow: 0 -0.25rem 0.5rem rgb(0 0 0 / 8%);
}

.crs-estimation-panel__feedback {
  min-width: 0;
  max-height: none;
  overflow: visible;
}

.crs-estimation-panel__feedback :deep(.editor-diagnostic),
.crs-estimation-panel__feedback :deep(.editor-diagnostic__item),
.crs-estimation-panel__feedback :deep(.editor-diagnostic__message) {
  margin: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}

.crs-estimation-panel__feedback--failure :deep(.editor-diagnostic) {
  display: block;
  height: 1.5rem;
  padding: 0 0.375rem;
  overflow: hidden;
  white-space: nowrap;
}

.crs-estimation-panel__feedback--failure :deep(.editor-diagnostic__body),
.crs-estimation-panel__feedback--failure :deep(.editor-diagnostic__list),
.crs-estimation-panel__feedback--failure :deep(.editor-diagnostic__item),
.crs-estimation-panel__feedback--failure :deep(.editor-diagnostic__message) {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.crs-estimation-panel table {
  width: 100%;
  table-layout: fixed;
  margin-bottom: 0;
}

.crs-estimation-panel th,
.crs-estimation-panel td {
  padding: 0.2rem 0.25rem;
  overflow-wrap: anywhere;
}

/* 候補の表は列の幅を中身（見出しの名前と i）から決め、見出しを折り返さない。名称だけを縮めて省略し、全文は title に出す。
   窓が狭くて収まらないときは表だけを横に送る（見出しの i が隣の列に重ならない） */
.crs-estimation-panel__table-scroll {
  overflow-x: auto;
}

.crs-estimation-panel table.crs-estimation-panel__candidates {
  table-layout: auto;
}

.crs-estimation-panel__candidates th {
  white-space: nowrap;
  overflow-wrap: normal;
}

.crs-estimation-panel__candidates td {
  white-space: nowrap;
  overflow-wrap: normal;
}

.crs-estimation-panel__candidates td.crs-estimation-panel__name {
  width: 100%;
  min-width: 5rem;
  max-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.crs-estimation-panel th:first-child,
.crs-estimation-panel td:first-child {
  width: 2.5rem;
}
</style>
