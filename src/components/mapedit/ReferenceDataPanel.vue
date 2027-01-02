<template>
  <!-- 参考情報（読むだけのデータ）の並びと、強調・吸着の入り切り。地理の面の右下の道具の上に開く -->
  <section class="reference-panel" data-testid="reference-panel" :aria-label="t('reference.title')" @keydown.esc.stop="panelOpen = false">
    <div class="reference-panel__row">
      <strong>{{ t('reference.title') }}</strong>
      <ContextHelp :text="t('reference.help')" :ariaLabel="t('editor_ui.help_about', { name: t('reference.title') })" />
      <button type="button" class="btn-close ms-auto" style="font-size: .65rem" data-testid="reference-panel-close" :aria-label="t('reference.close')" :title="t('reference.close')" @click="panelOpen = false"></button>
    </div>
    <div v-if="entries.length" class="reference-panel__row">
      <div class="form-check form-switch mb-0">
        <input id="referenceSnap" v-model="snapping" type="checkbox" role="switch" class="form-check-input" data-testid="reference-snap">
        <label class="form-check-label" for="referenceSnap">{{ t('reference.snap') }}</label>
      </div>
      <ContextHelp :text="t('reference.snap_help')" :ariaLabel="t('editor_ui.help_about', { name: t('reference.snap') })" />
      <div class="form-check form-switch mb-0 ms-2">
        <input id="referenceEmphasis" v-model="emphasized" type="checkbox" role="switch" class="form-check-input" data-testid="reference-emphasis">
        <label class="form-check-label" for="referenceEmphasis">{{ t('reference.emphasis') }}</label>
      </div>
    </div>
    <div v-for="entry in entries" :key="entry.spec.id" class="reference-panel__row" data-testid="reference-row" :data-reference-kind="entry.spec.kind" :data-reference-status="entry.status">
      <input type="checkbox" class="form-check-input mt-0 flex-shrink-0" data-testid="reference-visible" :checked="entry.spec.visible"
             :aria-label="t('reference.show', { name: data.titleOf(entry) })" @change="data.setVisible(entry, ($event.target as HTMLInputElement).checked)">
      <span class="reference-panel__swatch" :style="{ backgroundColor: referenceColorOf(entry.spec.color) }" aria-hidden="true"></span>
      <button type="button" class="reference-panel__name" data-testid="reference-zoom" :title="t('reference.zoom_to', { name: data.titleOf(entry) })" @click="data.zoomTo(entry)">{{ data.titleOf(entry) }}</button>
      <span v-if="entry.status !== 'ready'" :class="entry.status === 'loading' ? 'text-muted' : 'text-warning-emphasis'" role="status">{{ t(`reference.status_${entry.status}`) }}</span>
      <span v-if="entry.count > 0" class="text-muted" data-testid="reference-count">{{ entry.count }}</span>
      <template v-if="entry.spec.kind !== 'layers'">
        <button v-if="entry.spec.kind !== 'file'" type="button" class="btn btn-sm btn-outline-secondary reference-panel__icon" data-testid="reference-reload" :disabled="entry.status === 'loading'"
                :aria-label="t('reference.reload', { name: data.titleOf(entry) })" :title="t('reference.reload', { name: data.titleOf(entry) })" @click="data.reload(entry)">
          <i class="bi bi-arrow-clockwise" aria-hidden="true"></i>
        </button>
        <button type="button" class="btn btn-sm btn-outline-secondary reference-panel__icon" data-testid="reference-remove"
                :aria-label="t('reference.remove', { name: data.titleOf(entry) })" :title="t('reference.remove', { name: data.titleOf(entry) })" @click="data.remove(entry)">
          <i class="bi bi-x-lg" aria-hidden="true"></i>
        </button>
      </template>
    </div>
    <div class="reference-panel__row">
      <button type="button" class="btn btn-sm btn-outline-primary" data-testid="reference-add" :disabled="full" @click="dialogOpen = true">{{ t('reference.add') }}</button>
      <ContextHelp v-if="full" :text="t('reference.full', { max: MAX_REFERENCES })" :ariaLabel="t('editor_ui.unavailable_reason', { name: t('reference.add') })" />
    </div>
  </section>
</template>

<script setup lang="ts">
import { useTranslation } from 'i18next-vue';
import ContextHelp from '../editor-ui/ContextHelp.vue';
import { referenceColorOf } from '../../utils/referenceData';
import { MAX_REFERENCES, type ReferenceData } from '../../views/mapedit/useReferenceData';

const props = defineProps<{ data: ReferenceData }>();
const { t } = useTranslation();
const { entries, emphasized, snapping, full, panelOpen, dialogOpen } = props.data;
</script>
