<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useTranslation } from 'i18next-vue';
import DiagnosticFeedback from './editor-ui/DiagnosticFeedback.vue';
import ContextHelp from './editor-ui/ContextHelp.vue';
import { useModalDialog } from '../composables/useModalDialog';
import { summarizeAppImportPlan } from '../utils/appImportPlanView';
import type { AppImportChoice, AppImportDecisions, AppImportMissing, AppImportPlan, ImportChoice } from '../types/appImport';

// アプリの ZIP のインポートの確認。ZIP を調べた結果（アプリ・地図・ベースマップ・POI）と、
// 同じ ID が手元にあるものの扱い・欠けている参照を一覧にして、取り込むかどうかを選ばせる。
// 確定は親へ decisions を渡すだけ（取り込み・進み具合・中断・結果は親の AppList が受け持つ）。
const props = defineProps<{
  visible: boolean;
  plan: AppImportPlan | null;
  fileName: string;
}>();
const emit = defineEmits<{ submit: [AppImportDecisions]; cancel: [] }>();
const { t } = useTranslation();

const dialogRoot = ref<HTMLElement | null>(null);
const appChoice = ref<AppImportChoice>('alias');
const itemChoices = reactive<Record<string, ImportChoice>>({});
const allowMissing = ref(false);

watch(() => [props.visible, props.plan] as const, ([visible, plan]) => {
  if (!visible || !plan) return;
  appChoice.value = plan.app.defaultChoice;
  for (const key of Object.keys(itemChoices)) delete itemChoices[key];
  for (const item of plan.items) if (item.defaultChoice) itemChoices[item.key] = item.defaultChoice;
  allowMissing.value = false;
}, { immediate: true });
// キーボードに対してモーダル（開いたら中へフォーカス・Tab は中で回る・どこにいても Esc で閉じる・閉じたら押した所へ戻る）は共通の部品
useModalDialog({ root: dialogRoot, open: () => props.visible && !!props.plan, onEscape: () => emit('cancel') });
// 欠けと POI の件数は、選んだ扱いで数える（「既存のものを使う」を選んだ地図の POI は取り込まない）
const summary = computed(() => (props.plan ? summarizeAppImportPlan(props.plan, itemChoices) : { documents: 0, missing: [] as AppImportMissing[] }));
const missing = computed<AppImportMissing[]>(() => summary.value.missing);
const hasPoiMissing = computed(() => missing.value.some((entry) => entry.kind === 'poi'));
const canSubmit = computed(() => missing.value.length === 0 || allowMissing.value);

function kindLabel(kind: AppImportMissing['kind']): string {
  if (kind === 'map') return t('appimport.kind_map');
  if (kind === 'basemap') return t('appimport.kind_basemap');
  if (kind === 'poi') return t('appimport.missing_kind_poi');
  return t('appimport.missing_kind_image');
}
function choiceLabel(choice: ImportChoice): string {
  if (choice === 'alias') return t('appimport.choice_alias');
  if (choice === 'overwrite') return t('appimport.choice_overwrite');
  return t('appimport.choice_existing');
}

function submit(): void {
  if (!props.plan || !canSubmit.value) return;
  emit('submit', {
    ...(props.plan.app.status === 'conflict' ? { app: appChoice.value } : {}),
    items: { ...itemChoices },
    allowMissing: allowMissing.value,
  });
}
</script>

<template>
  <div v-if="visible && plan" ref="dialogRoot" class="modal show d-block" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="appImportTitle"
       data-testid="app-import-dialog">
    <div class="modal-dialog modal-dialog-centered modal-dialog-scrollable modal-lg">
      <div class="modal-content">
        <div class="modal-header">
          <h2 id="appImportTitle" class="modal-title fs-5">{{ t('appimport.title') }}</h2>
        </div>
        <div class="modal-body">
          <p class="small mb-3 text-break"><span class="fw-bold">{{ t('appimport.file_label') }}:</span> <span data-testid="app-import-file">{{ fileName }}</span></p>

          <!-- 欠けている参照（ZIP にも手元にも無いもの）。取り込む前に、ここで見せて選ばせる。
               「インポート」が押せない理由と、押せるようにする欄なので、一覧より上（ファイル名のすぐ下）に置く -->
          <div v-if="missing.length > 0" class="mb-3" data-testid="app-import-missing">
            <DiagnosticFeedback scope="section" :items="[{ key: 'missing', severity: 'warning', message: t('appimport.missing_summary', { count: missing.length }) }]" />
            <p class="small mt-1 mb-1" data-testid="app-import-missing-hint">{{ t(hasPoiMissing ? 'appimport.missing_hint_poi' : 'appimport.missing_hint') }}</p>
            <ul class="small mt-1 mb-2 app-import-missing-list">
              <li v-for="(entry, index) in missing" :key="index" class="text-break">{{ kindLabel(entry.kind) }}: {{ entry.name }}</li>
            </ul>
            <div class="form-check">
              <input id="appImportAllowMissing" v-model="allowMissing" class="form-check-input" type="checkbox" data-testid="app-import-allow-missing">
              <label class="form-check-label" for="appImportAllowMissing">{{ t('appimport.allow_missing') }}</label>
            </div>
          </div>

          <!-- アプリ -->
          <div class="fw-bold small mb-1">{{ t('appimport.app_heading') }}</div>
          <div class="d-flex flex-wrap align-items-center gap-2 mb-3" data-testid="app-import-app">
            <span class="text-break"><span class="fw-bold">{{ plan.app.title }}</span> <span class="text-muted">({{ plan.app.appID }})</span></span>
            <span v-if="plan.app.status === 'new'" class="badge text-bg-light border" data-testid="app-import-app-status">{{ t('appimport.status_new') }}</span>
            <template v-else>
              <span class="small" data-testid="app-import-app-conflict">{{ t('appimport.conflict_found') }}</span>
              <select v-model="appChoice" class="form-select form-select-sm w-auto" data-testid="app-import-app-choice" :aria-label="t('appimport.app_heading')">
                <option v-for="choice in plan.app.choices" :key="choice" :value="choice">{{ choiceLabel(choice) }}</option>
              </select>
            </template>
          </div>
          <!-- 上書きで失われるもの（ⓘ ではなく本文で。選んだ行のすぐ下に出す） -->
          <DiagnosticFeedback v-if="plan.app.status === 'conflict' && appChoice === 'overwrite'" class="mb-3" scope="field" :items="[{ key: 'overwrite', severity: 'warning', message: t('appimport.warn_overwrite_app') }]" data-testid="app-import-overwrite-warning-app" />

          <!-- 地図とベースマップ -->
          <template v-if="plan.items.length > 0">
            <div class="fw-bold small mb-1">{{ t('appimport.items_heading') }}</div>
            <!-- 1 件 1 行。狭い幅では、名前の下に扱いが回り込む（表にすると、名前が 1 字ずつ折れて選択が切れる） -->
            <ul class="list-unstyled mb-3 small app-import-items" data-testid="app-import-items">
              <li v-for="item in plan.items" :key="item.key" class="app-import-row" :data-testid="`app-import-item-${item.key}`" :data-status="item.status">
                <div class="app-import-row__name">
                  <span class="fw-bold me-1">{{ t(item.kind === 'map' ? 'appimport.kind_map' : 'appimport.kind_basemap') }}</span>
                  <span>{{ item.slug }}</span><span v-if="item.title" class="text-muted"> ({{ item.title }})</span>
                  <!-- 選ぶ理由 -->
                  <div v-if="item.status === 'conflict'" class="text-muted" data-testid="app-import-reason">{{ t('appimport.reason_conflict') }}</div>
                  <div v-else-if="item.status === 'local'" class="text-muted" data-testid="app-import-reason">{{ t(item.builtin ? 'appimport.reason_builtin' : 'appimport.reason_local') }}</div>
                </div>
                <div class="app-import-row__action">
                  <span v-if="item.status === 'new'">{{ t('appimport.status_new') }}</span>
                  <span v-else-if="item.status === 'local'">{{ t('appimport.status_local') }}</span>
                  <span v-else-if="item.status === 'missing'" class="badge text-bg-warning">{{ t('appimport.status_missing') }}</span>
                  <select v-else v-model="itemChoices[item.key]" class="form-select form-select-sm" :data-testid="`app-import-choice-${item.key}`" :aria-label="item.slug">
                    <option v-for="choice in item.choices" :key="choice" :value="choice">{{ choiceLabel(choice) }}</option>
                  </select>
                  <div v-if="item.notes.includes('tiles-missing')" class="text-muted">{{ t('appimport.note_tiles_missing') }}</div>
                  <div v-if="item.notes.includes('thumbnail-missing')" class="text-muted" data-testid="app-import-note-thumbnail">{{ t('appimport.note_thumbnail_missing') }}</div>
                </div>
                <DiagnosticFeedback v-if="item.notes.includes('envelope-dropped')" class="app-import-row__warning" scope="field" :items="[{ key: 'envelope-dropped', severity: 'warning', message: t('appimport.note_envelope_dropped') }]" :data-testid="`app-import-note-envelope-dropped-${item.key}`" />
                <DiagnosticFeedback v-if="itemChoices[item.key] === 'overwrite'" class="app-import-row__warning" scope="field" :items="[{ key: 'overwrite', severity: 'warning', message: t(item.kind === 'map' ? 'appimport.warn_overwrite_map' : 'appimport.warn_overwrite_basemap') }]" :data-testid="`app-import-overwrite-warning-${item.key}`" />
              </li>
            </ul>
          </template>

          <p v-if="summary.documents > 0" class="small mb-3" data-testid="app-import-poi">{{ t('appimport.poi_summary', { count: summary.documents }) }}</p>

        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline-secondary" data-testid="app-import-cancel" @click="emit('cancel')">{{ t('common.cancel') }}</button>
          <ContextHelp v-if="!canSubmit" :text="t('appimport.submit_blocked_missing')" :ariaLabel="t('editor_ui.help_about', { name: t('appimport.submit') })" data-testid="app-import-blocked" />
          <button type="button" class="btn btn-primary" data-testid="app-import-submit" :disabled="!canSubmit" @click="submit">{{ t('appimport.submit') }}</button>
        </div>
      </div>
    </div>
  </div>
  <div v-if="visible && plan" class="modal-backdrop show"></div>
</template>

<style scoped>
.app-import-missing-list { max-height: 7rem; overflow: auto; }
.app-import-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 1rem; padding: 0.4rem 0; border-bottom: 1px solid var(--bs-border-color); }
.app-import-row__name { flex: 1 1 16rem; min-width: 0; overflow-wrap: anywhere; }
.app-import-row__warning { flex: 1 1 100%; }
.app-import-row__action { flex: 0 1 auto; max-width: 100%; }
.app-import-row__action .form-select { max-width: 100%; width: auto; }
</style>
