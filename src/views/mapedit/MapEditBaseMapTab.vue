<script setup lang="ts">
import EnvelopeEditorModal from '../../components/EnvelopeEditorModal.vue';
import ResourceSelector from '../../components/ResourceSelector.vue';
import ResourceSelectorList from '../../components/ResourceSelectorList.vue';
import ResourceMasterRow from '../../components/resource-list/ResourceMasterRow.vue';
import ResourceRangeFilterButton from '../../components/resource-list/ResourceRangeFilterButton.vue';
import ResourceEmptyState from '../../components/resource-list/ResourceEmptyState.vue';
import DiagnosticFeedback from '../../components/editor-ui/DiagnosticFeedback.vue';
import ContextHelp from '../../components/editor-ui/ContextHelp.vue';
import { useMapEdit } from './context';

const { t, activeTab, baseMaps } = useMapEdit();
const {
    baseMapSelectorListRef, baseMapSearchText, baseMapVisibilityListAdapter, baseMapSpatialContext, baseMapRangeState,
    showBaseMapRegionModal, baseMapFilterRegion, asResourceListRowFromVisibility, setBaseMapEnabled,
    baseMapVisibilityLoading, baseMapVisibilityError, googleHiddenByMissingKey, googleBaseMapFailure,
    enabledBaseMaps, baseMapThumbnail, baseMapTitleForSelected, baseMapRegionFallbackBbox,
} = baseMaps;
</script>

<template>
            <!-- Tab: Base map settings -->
            <!-- NOTE: v-show を d-flex と同じ div に置くと Bootstrap の display:flex!important に負けて
                 v-show が効かない (gcps タブと同じ罠。実害: settings ペインが常時表示になり、後続の
                 POIデータタブを覆い隠していた — 2026-07-12 実機バグ)。v-show 専用ラッパーを挟む -->
            <div v-show="activeTab === 'settings'" class="h-100">
            <div class="h-100 p-4 d-flex flex-column">
                <ResourceSelector class="flex-grow-1 min-h-0" data-testid="map-base-map-selector">
                  <template #list>
                    <ResourceSelectorList
                      ref="baseMapSelectorListRef"
                      v-model:query="baseMapSearchText"
                      :adapter="baseMapVisibilityListAdapter"
                      :placeholder="t('mapedit.base_map_search_placeholder')"
                      :spatial-context="baseMapSpatialContext"
                    >
                      <template #range-filter>
                        <ResourceRangeFilterButton
                          :state="baseMapRangeState"
                          :auto-label="t('range_filter.active_auto')"
                          :manual-label="t('range_filter.active_manual')"
                          :none-label="t('range_filter.button')"
                          test-id="map-base-map-region-button"
                          clear-test-id="map-base-map-region-clear"
                          :clear-title="t('range_filter.clear')"
                          @open="showBaseMapRegionModal = true"
                          @clear="baseMapFilterRegion = null"
                        />
                      </template>
                      <template #item="{ item }">
                        <ResourceMasterRow
                          :item="asResourceListRowFromVisibility(item)"
                          kind="base-map"
                          variant="selector"
                          :disabled="item.locked"
                          @select="setBaseMapEnabled(item, true)"
                        />
                      </template>
                    </ResourceSelectorList>
                    <div v-if="baseMapVisibilityLoading" class="small text-muted">
                        {{ t("applist.loading") }}
                    </div>
                    <!-- section 診断へ移行 -->
                    <DiagnosticFeedback
                        v-else-if="baseMapVisibilityError"
                        scope="section"
                        :items="[{ key: 'basemap-visibility', severity: 'danger', message: baseMapVisibilityError }]"
                    />
                    <!-- google-editor-basemap : キーが無いために出していない google があるとき、
                         出さない理由を添える（「出すが選べない」形へは戻さない） -->
                    <DiagnosticFeedback
                        v-else-if="googleHiddenByMissingKey"
                        data-testid="base-map-google-key-missing"
                        scope="section"
                        :items="[{ key: 'basemap-google-key-missing', severity: 'info', message: t('mapedit.base_map_google_key_missing') }]"
                    />
                    <!-- google-editor-basemap 指示2: Google 源の読込失敗（createSession の非同期失敗）。
                         getError() の文言は載せるが、キーと URL は sanitizeGoogleError で伏せている -->
                    <DiagnosticFeedback
                        v-if="googleBaseMapFailure"
                        data-testid="base-map-google-failed"
                        scope="section"
                        :items="[{ key: 'basemap-google-failed', severity: 'danger', message: googleBaseMapFailure }]"
                    />
                  </template>

                  <template #selected>
                    <h5 class="d-flex align-items-center gap-1">{{ t("mapedit.base_map_visibility") }} <ContextHelp :text="t('mapedit.basemap_settings_note')" :ariaLabel="t('mapedit.basemap_settings_note')" /></h5>
                    <ResourceEmptyState
                      v-if="enabledBaseMaps.length === 0"
                      icon-class="bi bi-layers"
                      :message="t('mapedit.no_selected_base_maps')"
                    />
                    <div v-else class="selected-list">
                        <div
                            v-for="item in enabledBaseMaps"
                            :key="`${item.scope}:${item.mapID}`"
                            class="selected-source border rounded p-2 mb-2"
                            :data-testid="`map-selected-basemap-${item.mapID}`"
                        >
                            <div class="d-flex align-items-center justify-content-between gap-2">
                                <div class="d-flex align-items-center gap-2">
                                    <img :src="baseMapThumbnail(item)" :alt="baseMapTitleForSelected(item)" class="selected-source-thumb" style="width: 48px; height: 48px; object-fit: contain; background: #f8f9fa; border: 1px solid var(--bs-border-color);">
                                    <div class="min-width-0">
                                        <div class="fw-bold text-truncate">
                                            {{ baseMapTitleForSelected(item) }}
                                        </div>
                                        <small class="text-muted text-truncate">{{ item.mapID }} / {{ item.scope }}</small>
                                    </div>
                                </div>
                                <div class="btn-group btn-group-sm">
                                    <!-- locked は × ではなく lock アイコン -->
                                    <span v-if="item.locked" class="text-secondary d-flex align-items-center px-2" :title="t('mapedit.base_map_always_visible')">
                                        <i class="bi bi-lock-fill" aria-hidden="true"></i>
                                    </span>
                                    <button
                                        v-else
                                        type="button"
                                        class="btn btn-outline-danger"
                                        :data-testid="`map-remove-basemap-${item.mapID}`"
                                        @click="setBaseMapEnabled(item, false)"
                                    >×</button>
                                </div>
                            </div>
                        </div>
                    </div>
                  </template>
                </ResourceSelector>
                <!-- 絞り込み範囲の指定モーダル(Geocoder内蔵)。指定した範囲と存在範囲が重なるベースマップに絞り込む -->
                <EnvelopeEditorModal
                    v-if="showBaseMapRegionModal"
                    :model-value="baseMapFilterRegion"
                    title-key="range_filter.modal_title"
                    help-key="range_filter.modal_help_basemap"
                    range-label-key="range_filter.filter_area"
                    :fallback-bbox="baseMapRegionFallbackBbox"
                    @update:model-value="baseMapFilterRegion = $event"
                    @close="showBaseMapRegionModal = false"
                />
            </div>
            </div>
</template>
