<template>
  <main class="base-map-master-detail d-flex h-100 overflow-hidden" data-master-detail="base-map">
    <div class="base-map-master-detail__master border-end">
      <BaseMapMasterList
        ref="masterList"
        :items="filteredItems"
        :selected-uid="selectedUid"
        :active-lang="activeLang"
        :query="searchQuery"
        :range-filter-active="!!filterBbox"
        :draft-uids="effectiveDraftUids"
        :draft-summaries="draftSummaries"
        :loading="loading"
        :error="error"
        :recent-searches="recentItems"
        :recent-active-query="searchQuery"
        :recent-error="recentError"
        @select="selectExisting"
        @select-draft="selectDraft"
        @update:query="updateSearchQuery"
        @commit:query="recordRecentNow"
        @composition-start="beginRecentComposition"
        @composition-end="endRecentComposition"
        @apply-recent="onApplyRecent"
        @remove-recent="onRemoveRecent"
        @open-range-filter="rangeFilterOpen = true"
        @clear-range-filter="clearRangeFilter"
        @create="createBaseMap"
        @delete="requestDeleteBaseMap"
        @duplicate="duplicateBaseMap"
        @toggle-always="toggleAlways"
      />
    </div>
    <div class="base-map-master-detail__detail flex-grow-1 min-w-0">
      <BaseMapEdit
        ref="editor"
        v-if="selectedUid && (selectedItem || isNew || postSaveRefreshing)"
        :uid="selectedUid"
        :is-new="isNew"
        :item="selectedItem"
        :duplicate-source-item="duplicateSourceItem"
        :preset-slug="presetSlug"
        :back-visible="false"
        @back="closeEditor"
        @saved="saved"
        @reload="reloadEditor"
        @changed="refreshDraftsSoon"
        @flushed="refreshDraftsNow"
        @draft-state="onDraftState"
      />
      <div v-else-if="notFound" class="h-100">
        <!-- alert から ResourceEmptyState 寄せ（アイコン+文言+戻るボタン） -->
        <ResourceEmptyState icon-class="bi bi-map" :message="t('basemap.master_detail.not_found')">
          <template #actions>
            <button type="button" class="btn btn-sm btn-outline-secondary" @click="closeEditor">{{ t("editor_ui.back") }}</button>
          </template>
        </ResourceEmptyState>
      </div>
      <div v-else class="h-100">
        <ResourceEmptyState
          icon-class="bi bi-map"
          :message="t('basemap.master_detail.select_prompt')"
        />
      </div>
    </div>
    <EnvelopeEditorModal
      v-if="rangeFilterOpen"
      :model-value="filterEnvelope"
      title-key="range_filter.modal_title"
      help-key="range_filter.modal_help_basemap"
      range-label-key="range_filter.filter_area"
      @update:model-value="applyRangeFilter"
      @close="rangeFilterOpen = false"
    />

    <!-- 共通削除確認 dialog -->
    <DeleteConfirmDialog
      :visible="deletion.dialog.visible" :title="deletion.dialog.title"
      :deleting="deletion.deleting.value" @confirm="deletion.confirm" @cancel="deletion.cancel"
    />
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useTranslation } from "i18next-vue";
import i18next from "i18next";
import DeleteConfirmDialog from "../components/resource-list/DeleteConfirmDialog.vue";
import ResourceEmptyState from "../components/resource-list/ResourceEmptyState.vue";
import BaseMapEdit from "../components/basemap/BaseMapEdit.vue";
import BaseMapMasterList from "../components/basemap/BaseMapMasterList.vue";
import EnvelopeEditorModal from "../components/EnvelopeEditorModal.vue";
import { useAssetDraftBadges } from "../composables/useAssetDraftBadges";
import { useMasterDetailRouteState } from "../composables/useMasterDetailRouteState";
import { useResourceDelete } from "../composables/useResourceDelete";
import { useRecentSearches } from "../composables/useRecentSearches";
import { reserveCopySlug } from "../composables/useResourceDuplicate";
import { resolveEditorLanguage } from "../utils/editorLanguages";
import type { BaseMapCatalogItem } from "../utils/baseMapEditorDocument";
import { useBboxRangeFilter } from "../composables/useBboxRangeFilter";
import { baseMapSearchAdapter } from "./resource-adapters/baseMapSearchAdapter";
import { localizeTitle } from "../utils/langResource";
import { enqueueRouteWrite, mergeMasterDetailFilters, type EditScreenIdentity } from "../utils/masterDetailRouteState";

const { t } = useTranslation();
const route = useRoute();
const router = useRouter();
const {
  bbox: filterBbox,
  modalOpen: rangeFilterOpen,
  envelopeForModal: filterEnvelope,
  apply: applyRangeFilter,
  clear: clearRangeFilter,
} = useBboxRangeFilter({ route, router });
// 背景地図の uid は保存しても大小が変わらないので、保存結果の照合は完全一致（既定）
const { select, selectDuplicate, clearSelection, selectSavedAfterReload } = useMasterDetailRouteState();
const { draftUids, draftSummaries, latestNewDraft, refreshDrafts } = useAssetDraftBadges("base-map");
// recent-search-chips: 直近の検索条件（electron-store の `recentSearches` を画面ごとに記憶）
const {
  items: recentItems,
  error: recentError,
  record: recordRecent,
  recordNow: recordRecentNow,
  beginComposition: beginRecentComposition,
  endComposition: endRecentComposition,
  apply: applyRecent,
  remove: removeRecent,
  flush: flushRecent,
} = useRecentSearches("base-map");

const items = ref<BaseMapCatalogItem[]>([]);
const loading = ref(true);
const error = ref("");
const masterList = ref<InstanceType<typeof BaseMapMasterList> | null>(null);
const editor = ref<InstanceType<typeof BaseMapEdit> | null>(null);
const activeLang = computed(() => resolveEditorLanguage(i18next.language));
const searchQuery = computed(() => typeof route.query.q === "string" ? route.query.q : "");
const filteredItems = computed(() => items.value);
const selectedUid = computed(() => typeof route.query.uid === "string" ? route.query.uid : null);
const isNew = computed(() => route.query.new === "1");
const selectedItem = computed(() => items.value.find((item) => item.uid === selectedUid.value) ?? null);
const notFound = computed(() => !!selectedUid.value && !isNew.value && !loading.value && !selectedItem.value);

// F8: Edit 側の live な下書き状態を List バッジへ即時反映する（store の永続化遅延を待たない）。
// 行切替を跨いでも uid ごとの override を保持し、store と一致した項目だけ回収する。
// store 未反映の live 状態（persist throttle 中の編集など）は回収せず優先し続ける。
const liveDraftOverrides = ref<Map<string, boolean>>(new Map());
const effectiveDraftUids = computed(() => {
  const set = new Set(draftUids.value);
  for (const [uid, hasDraft] of liveDraftOverrides.value) {
    if (hasDraft) set.add(uid);
    else set.delete(uid);
  }
  return set;
});
function onDraftState(uid: string, hasDraft: boolean): void {
  const next = new Map(liveDraftOverrides.value);
  next.set(uid, hasDraft);
  liveDraftOverrides.value = next;
}
function reconcileDraftOverrides(): void {
  const store = new Set(draftUids.value);
  const next = new Map(liveDraftOverrides.value);
  for (const [uid, hasDraft] of next) {
    if (store.has(uid) === hasDraft) next.delete(uid);
  }
  liveDraftOverrides.value = next;
}
async function refreshDraftsNow(): Promise<void> {
  await refreshDrafts();
  reconcileDraftOverrides();
}

// 絞り込みの書き換えは保存後の URL 直しと同じ列で直列化し、実行時の query を組み立てる
// （古い写しで重なると検索語が消える・new の印が戻る）
async function updateFilters(filters: { q?: string | null; bbox?: string | null }): Promise<void> {
  await enqueueRouteWrite(router, () => router.replace({ query: mergeMasterDetailFilters(router.currentRoute.value.query, filters) }));
}

function updateSearchQuery(value: string): void {
  // 入力のたびに呼ぶ（記録は 800 ms 停止後。変換中は予約しない）
  recordRecent(value);
  void updateFilters({ q: value.trim() ? value : null });
}
// チップの適用: 選択中の uid を保ったまま q だけ書き換える
function onApplyRecent(q: string): void {
  void applyRecent(q);
  void updateFilters({ q });
}
// チップの ×: 履歴から 1 件だけ消す（入力欄の値と現在の検索結果は変えない）
function onRemoveRecent(q: string): void {
  void removeRecent(q);
}

async function loadBaseMaps(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const batch = await baseMapSearchAdapter.load({
      filter: { q: searchQuery.value, bbox: filterBbox.value },
      cursor: null,
      limit: 0,
      signal: new AbortController().signal,
    });
    items.value = batch.items;
    await refreshDraftsNow();
  } catch (cause) {
    console.error("Failed to load base maps", cause);
    error.value = t("basemap.errors.load_failed");
  } finally {
    loading.value = false;
  }
}

async function selectExisting(uid: string): Promise<void> { await select(uid, false); }
async function selectDraft(uid: string): Promise<void> { await select(uid, true); }

async function createBaseMap(): Promise<void> {
  await select(latestNewDraft.value?.assetUid ?? crypto.randomUUID(), true);
}

async function closeEditor(): Promise<void> {
  await clearSelection();
  await refreshDraftsNow();
}

// 保存後の URL 直しが一覧の読み直しより先に来るため、読み直しが終わるまで編集画面を消さない
// （new の印が先に外れると保存済み行が一覧に着くまで編集画面が閉じる）
const postSaveRefreshing = ref(false);

async function saved(uid: string, startedOn: EditScreenIdentity): Promise<void> {
  postSaveRefreshing.value = true;
  try {
    await selectSavedAfterReload(uid, startedOn, loadBaseMaps);
  } finally {
    postSaveRefreshing.value = false;
  }
}

async function reloadEditor(): Promise<void> {
  await loadBaseMaps();
}

let draftRefreshTimer: ReturnType<typeof setTimeout> | null = null;
function refreshDraftsSoon(): void {
  if (draftRefreshTimer) clearTimeout(draftRefreshTimer);
  // persist 遅延(2000ms)より後に読む。900ms では store 反映前に空振りする。
  draftRefreshTimer = setTimeout(() => { void refreshDraftsNow(); }, 2300);
}

// 共通確認 dialog（native confirm 全廃、useResourceDelete へ委譲）
const deletion = useResourceDelete({
  confirmTitle: (title) => t("resource_list.delete_confirm_title", { title }),
  onDelete: async (uid) => {
    if (selectedUid.value === uid) await editor.value?.prepareForDelete();
    await window.baseMaps.deleteUser(uid);
    await window.assetDrafts.remove("base-map", uid);
  },
  onDeleted: async (uid) => {
    if (selectedUid.value === uid) await clearSelection();
    await loadBaseMaps();
  },
  onError: () => { error.value = t("basemap.errors.delete_failed"); },
});
async function requestDeleteBaseMap(item: BaseMapCatalogItem): Promise<void> {
  await deletion.request({ uid: item.uid, title: localizeTitle(item.data.title as any, activeLang.value) || item.mapID });
}

// 複製（案A）: reserveCopySlug（check前置+新規UID採番）→ duplicateFrom/slug クエリ付きで new モードを開く
const duplicateFrom = computed(() => (typeof route.query.duplicateFrom === "string" ? route.query.duplicateFrom : ""));
const presetSlug = computed(() => (typeof route.query.slug === "string" ? route.query.slug : ""));
const duplicateSourceItem = computed(() =>
  duplicateFrom.value ? items.value.find((item) => item.uid === duplicateFrom.value) ?? null : null,
);
async function duplicateBaseMap(item: BaseMapCatalogItem): Promise<void> {
  const reserved = await reserveCopySlug(item.mapID, "base-map", "base-map");
  if (!reserved) { error.value = t("resource_list.duplicate_failed"); return; }
  await selectDuplicate(item.uid, reserved);
}

async function toggleAlways(item: BaseMapCatalogItem, always: boolean): Promise<void> {
  try {
    await window.baseMaps.setAlways(item.uid, always);
    item.alwaysVisible = always;
  } catch (cause) {
    console.error("Failed to update always-visible setting", cause);
    error.value = t("basemap.errors.always_failed");
    await loadBaseMaps();
  }
}

// 一覧は画面を移るたびに先頭から表示する。離れる前のスクロール位置は復元しない
// （戻るボタンで戻る先は地図・アプリ・POI の一覧だけで、この一覧へは戻らない）
onMounted(async () => {
  await loadBaseMaps();
});

watch([searchQuery, filterBbox], () => { void loadBaseMaps(); });
// レビュー指示 3: 左右ペインには onBeforeRouteLeave が無い。行を選んだとき（uid が変わるとき）に
// 未記録の q を確定させる（選択の直前に打った検索語を取りこぼさない）
watch(selectedUid, () => { flushRecent(); });
onBeforeUnmount(() => {
  flushRecent();
  if (draftRefreshTimer) clearTimeout(draftRefreshTimer);
});

</script>

<style scoped>
.base-map-master-detail { min-height: 0; }
.base-map-master-detail__master { width: clamp(18rem, 34vw, 30rem); flex: 0 0 clamp(18rem, 34vw, 30rem); min-height: 0; }
.base-map-master-detail__detail { min-height: 0; }
.min-w-0 { min-width: 0; }
.d-grid.place-items-center { place-items: center; }
@media (max-width: 800px) {
  .base-map-master-detail { flex-direction: column; overflow: auto !important; }
  .base-map-master-detail__master { width: 100%; flex: 0 0 42vh; min-height: 18rem; }
  .base-map-master-detail__detail { flex: 0 0 auto; min-height: 32rem; }
}
</style>
