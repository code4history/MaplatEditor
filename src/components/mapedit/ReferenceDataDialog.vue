<template>
  <!-- 参考情報を足す小窓。地図・POI は一覧から、ベクトルデータは今見えている範囲を、GeoJSON はファイルから -->
  <div ref="root" class="modal show d-block" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="referenceDialogTitle" data-testid="reference-dialog">
    <div class="modal-dialog modal-dialog-centered modal-dialog-scrollable">
      <div class="modal-content">
        <div class="modal-header">
          <h2 id="referenceDialogTitle" class="modal-title fs-5">{{ t('reference.add') }}</h2>
        </div>
        <div class="modal-body">
          <div class="btn-group btn-group-sm w-100 mb-3" role="group" :aria-label="t('reference.kind')">
            <template v-for="item in KINDS" :key="item">
              <input :id="`referenceKind-${item}`" v-model="kind" type="radio" class="btn-check" name="referenceKind" :value="item" :disabled="loading" :data-testid="`reference-kind-${item}`">
              <label class="btn btn-outline-secondary" :for="`referenceKind-${item}`">{{ t(`reference.kind_${item}`) }}</label>
            </template>
          </div>

          <div v-if="kind === 'map' || kind === 'poi'" :key="kind" class="reference-dialog__list">
            <div class="form-check mb-2">
              <input id="referenceNearOnly" v-model="nearOnly" type="checkbox" class="form-check-input" data-testid="reference-near-only">
              <label class="form-check-label" for="referenceNearOnly">{{ t('reference.near_only') }}</label>
            </div>
            <ResourceSelectorList v-model:query="query" :adapter="kind === 'map' ? mapAdapter : poiAdapter" input-testid="reference-search"
                                  :placeholder="t(kind === 'map' ? 'reference.search_map' : 'poiref.search_placeholder')" :spatial-context="{ bbox: nearOnly ? bbox : null, enabled: nearOnly }">
              <template #item="{ item }">
                <ResourceMasterRow v-if="item.uid !== currentMapUid" :item="rowOf(item)" :kind="kind === 'map' ? 'map' : 'poi-source'" variant="selector" @select="pick(item)" />
              </template>
            </ResourceSelectorList>
          </div>

          <form v-else-if="kind === 'vector'" @submit.prevent="loadVector">
            <label class="form-label" for="referenceProvider">{{ t('reference.provider') }}</label>
            <select id="referenceProvider" v-model="providerId" class="form-select form-select-sm mb-3" data-testid="reference-provider" :disabled="loading">
              <option v-for="item in providers" :key="item.id" :value="item.id">{{ nameOf(item) }}</option>
            </select>
            <fieldset class="mb-3" :disabled="loading">
              <legend class="form-label fs-6">{{ t('reference.categories') }}</legend>
              <div v-for="item in provider?.categories ?? []" :key="item" class="form-check form-check-inline">
                <input :id="`referenceCategory-${item}`" v-model="categories" type="checkbox" class="form-check-input" :value="item" :data-testid="`reference-category-${item}`">
                <label class="form-check-label" :for="`referenceCategory-${item}`">{{ t(`reference.category_${item}`) }}</label>
              </div>
            </fieldset>
            <DiagnosticFeedback scope="field" :items="[{ key: 'reference-terms', severity: 'warning', message: t('reference.terms_warning') }]" />
            <div class="d-flex align-items-center gap-2 mt-3">
              <button type="submit" class="btn btn-sm btn-primary" data-testid="reference-load" :disabled="loading || !!vectorBlocked">
                <span v-if="loading" class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>{{ t(loading ? 'reference.status_loading' : 'reference.load') }}
              </button>
              <ContextHelp v-if="vectorBlocked && !loading" :key="vectorBlocked" :text="vectorBlocked" :ariaLabel="t('editor_ui.unavailable_reason', { name: t('reference.load') })" data-testid="reference-load-blocked" />
            </div>
          </form>

          <div v-else>
            <button type="button" class="btn btn-sm btn-primary" data-testid="reference-pick-file" @click="pickFile">{{ t('reference.pick_file') }}</button>
            <ContextHelp class="ms-1" :text="t('reference.file_help')" :ariaLabel="t('editor_ui.help_about', { name: t('reference.kind_file') })" />
          </div>

          <DiagnosticFeedback v-if="error" class="mt-3" scope="section" :items="[{ key: 'reference-error', severity: 'danger', message: t(`reference.error_${error}`) }]" data-testid="reference-error" />
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline-secondary" data-testid="reference-cancel" @click="close">{{ t('common.cancel') }}</button>
        </div>
      </div>
    </div>
  </div>
  <div class="modal-backdrop show"></div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useTranslation } from 'i18next-vue';
import ContextHelp from '../editor-ui/ContextHelp.vue';
import DiagnosticFeedback from '../editor-ui/DiagnosticFeedback.vue';
import ResourceSelectorList from '../ResourceSelectorList.vue';
import ResourceMasterRow from '../resource-list/ResourceMasterRow.vue';
import type { ResourceListItemViewModel } from '../resource-list/resourceListTypes';
import { useModalDialog } from '../../composables/useModalDialog';
import { bboxSpanMeters, geoJsonReferenceFeatures, isLonLatBbox, type VectorCategory, type VectorProvider } from '../../utils/referenceData';
import { createMapListAdapter } from '../../views/resource-adapters/mapListAdapter';
import { createPoiSourceListAdapter } from '../../views/resource-adapters/poiSourceListAdapter';
import type { ReferenceData } from '../../views/mapedit/useReferenceData';

const KINDS = ['map', 'poi', 'vector', 'file'] as const;

const props = defineProps<{ data: ReferenceData; currentMapUid?: string }>();
const { t, i18next } = useTranslation();
const { dialogOpen } = props.data;

const root = ref<HTMLElement | null>(null);
const kind = ref<typeof KINDS[number]>('map');
const query = ref('');
const nearOnly = ref(true);
const error = ref<string | null>(null);
const loading = ref(false);
const providers = ref<VectorProvider[]>([]);
const providerId = ref('');
const categories = ref<VectorCategory[]>(['road', 'water']);
const bbox = props.data.viewBbox();
const requestId = crypto.randomUUID();
let closed = false;

const nameOf = ({ title }: VectorProvider): string => title[i18next.language] ?? title.en;
const provider = computed(() => providers.value.find(({ id }) => id === providerId.value));
const usableBbox = isLonLatBbox(bbox) ? bbox : null;
const wanted = computed(() => categories.value.filter((category) => provider.value?.categories.includes(category)));
/** 読み込めない理由（読み込めるなら空） */
const vectorBlocked = computed(() => {
  if (!provider.value) return t('reference.error_network');
  if (!usableBbox || bboxSpanMeters(usableBbox) > provider.value.maxSpanMeters) return t('reference.too_wide', { km: provider.value.maxSpanMeters / 1000 });
  return wanted.value.length === 0 ? t('reference.no_category') : '';
});

const common = { hasDraft: () => false, selectedUid: () => null };
const mapAdapter = createMapListAdapter(common);
const poiAdapter = createPoiSourceListAdapter({
  ...common, featuresLabel: (count) => `${count} ${t('poisource.features')}`, localLabel: t('poisource.local'), remoteLabel: t('poisource.remote'),
});
const added = (uid: string) => props.data.entries.value.some(({ spec }) => spec.kind === kind.value && spec.uid === uid);
const rowOf = (item: any): ResourceListItemViewModel => ({
  ...(kind.value === 'map' ? mapAdapter.toViewModel(item, '') : poiAdapter.toViewModel(item, '')), selected: added(item.uid), actions: [],
});

watch([kind, providerId, categories], () => { error.value = null; });

function close(): void {
  closed = true;
  if (loading.value) void window.referenceData.cancelVector(requestId);
  dialogOpen.value = false;
}

function pick(item: any): void {
  void props.data.add({ kind: kind.value as 'map' | 'poi', uid: item.uid, title: rowOf(item).title });
  close();
}

async function loadVector(): Promise<void> {
  if (loading.value || vectorBlocked.value || !provider.value || !usableBbox) return;
  error.value = null;
  loading.value = true;
  const { id } = provider.value;
  const name = nameOf(provider.value);
  const chosen = [...wanted.value];
  const result = await window.referenceData.loadVector(requestId, { provider: id, categories: chosen, bbox: [...usableBbox] }).catch(() => null);
  loading.value = false;
  if (closed) return;
  if (!result?.ok) {
    const code = result?.code ?? 'network';
    // 断られた（http-status）ときも、つながってはいるので、別の提供元を勧める
    error.value = ({ 'too-many': 'too_many', busy: 'busy', parse: 'parse', 'http-status': 'parse' } as Record<string, string>)[code] ?? 'network';
    return;
  }
  if (result.collection.features.length === 0) { error.value = 'empty'; return; }
  void props.data.add({
    kind: 'vector', title: `${name}: ${chosen.map((category) => t(`reference.category_${category}`)).join(', ')}`,
    provider: id, categories: chosen, bbox: usableBbox, fetchedAt: result.fetchedAt, attribution: result.attribution,
  }, result.collection);
  close();
}

async function pickFile(): Promise<void> {
  error.value = null;
  const picked = await window.referenceData.pickFile();
  if (!picked || closed) return;
  if (!picked.ok) { error.value = picked.code === 'too-large' ? 'file_too_large' : 'file_invalid'; return; }
  if (!geoJsonReferenceFeatures(picked.data)?.length) { error.value = 'file_invalid'; return; }
  void props.data.add({ kind: 'file', title: picked.fileName, fetchedAt: new Date().toISOString() }, picked.data);
  close();
}

useModalDialog({ root, onEscape: close });
onMounted(async () => {
  providers.value = await window.referenceData.vectorProviders();
  providerId.value = providers.value[0]?.id ?? '';
});
onBeforeUnmount(() => { if (loading.value) void window.referenceData.cancelVector(requestId); });
</script>

<style scoped>
.reference-dialog__list { display: flex; flex-direction: column; height: 50vh; min-height: 0; }
</style>
