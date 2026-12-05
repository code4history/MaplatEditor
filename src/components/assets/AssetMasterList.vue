<template>
  <section class="asset-master-list d-flex flex-column h-100 bg-white">
    <div class="p-3 border-bottom">
      <button type="button" class="btn btn-outline-primary btn-sm w-100 mb-2" data-testid="asset-new" @click="emit('create')">
        <i class="bi bi-plus-lg me-1" aria-hidden="true"></i>{{ t("resource_list.new_item") }}
        <span v-if="newDrafts.length" class="badge bg-warning text-dark ms-1">{{ t("editor_ui.draft_badge") }}</span>
      </button>
      <input
        :value="query"
        type="search"
        class="form-control form-control-sm"
        :placeholder="t('resource_list.search_placeholder', { name: t('resource_list.kind_asset') })"
        @input="emit('update:query', ($event.target as HTMLInputElement).value)"
        @change="emit('commit:query', ($event.target as HTMLInputElement).value)"
        @compositionstart="emit('composition-start')"
        @compositionend="emit('composition-end')"
      >
      <!-- recent-search-chips : チップ行は検索入力の直下 -->
      <RecentSearchChips
        :entries="recentSearches ?? []"
        :active-query="recentActiveQuery"
        :error="recentError"
        @apply="(q) => emit('apply-recent', q)"
        @remove="(q) => emit('remove-recent', q)"
      />
      <small class="text-muted d-block mt-1">{{ t("assetlist.count_label", { num: items.length }) }}</small>
    </div>

    <div ref="scrollElement" class="resource-list__rows flex-grow-1 overflow-auto" data-testid="asset-list-scroll" @scroll.passive="emit('scroll', scrollElement)">
      <div v-if="loading" class="text-muted text-center py-4">{{ t("assetlist.loading") }}</div>
      <!-- alert 直書きから DF section へ -->
      <DiagnosticFeedback v-else-if="error" scope="section" :items="[{ key: 'assets-load', severity: 'danger', message: error }]" />
      <ResourceResultStatus v-else-if="items.length === 0 && newDrafts.length === 0" state="empty" :total="0" :loaded="0" />
      <template v-else>
        <ResourceMasterRow
          v-for="draft in newDrafts"
          :key="draft.assetUid"
          :item="draftViewModel(draft)"
          kind="image-asset"
          :draft-label="t('editor_ui.draft_badge')"
          draft-badge-test-id="asset-draft-badge"
          @select="emit('select-draft', draft.assetUid)"
        />

        <ResourceMasterRow
          v-for="asset in items"
          :key="asset.uid"
          :item="vmOf(asset)"
          kind="image-asset"
          :draft-label="t('editor_ui.draft_badge')"
          draft-badge-test-id="asset-draft-badge"
          :data-testid="`asset-row-${asset.slug}`"
          :extra-actions="moveActionsOf(asset)"
          @select="(uid) => emit('select', uid)"
          @action="(key) => onRowAction(key, asset)"
        />
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
import ResourceResultStatus from "../resource-list/ResourceResultStatus.vue";
import { computed, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import { useAssetThumbnails } from "../../composables/useAssetThumbnails";
import type { AssetDraftSummary } from "../../types/assetDraft";
import type { ImageAssetRow } from "../../electron";
import ResourceMasterRow from "../resource-list/ResourceMasterRow.vue";
import RecentSearchChips from "../resource-list/RecentSearchChips.vue";
import DiagnosticFeedback from "../editor-ui/DiagnosticFeedback.vue";
import { createAssetListAdapter } from "./assetListAdapter";
import type { ResourceListAction } from "../resource-list/resourceListTypes";

const props = defineProps<{
  selectedUid: string | null;
  query: string;
  activeLang: string;
  draftUids: Set<string>;
  draftSummaries: AssetDraftSummary[];
  // recent-search-chips: 直近の検索条件（新しい順）と現在の検索語
  recentSearches?: ReadonlyArray<{ q: string }>;
  recentActiveQuery?: string;
  recentError?: string | null;
  // ホストが「外の置き場へ移す」口を差し出したときだけ渡る。label はホストの言葉、movable は
  // 表示中の行をまとめて聞いた canMove の答え（true の行にだけ操作を出す）
  // busy は確かめの答えを待つ間から移し終えるまで true（その間は操作を出さない）
  moveAction?: { label: string; movable: Record<string, true | string>; busy: boolean } | null;
}>();
const emit = defineEmits<{
  "update:query": [value: string];
  // レビュー指示 1/2: 検索入力の確定（Enter と blur）と変換区間
  "commit:query": [value: string];
  "composition-start": [];
  "composition-end": [];
  // recent-search-chips: チップの適用・削除
  "apply-recent": [q: string];
  "remove-recent": [q: string];
  "loaded": [items: ImageAssetRow[]];
  "select": [uid: string];
  "select-draft": [uid: string];
  "create": [];
  "delete": [row: ImageAssetRow];
  "duplicate": [row: ImageAssetRow];
  "move": [row: ImageAssetRow];
  "scroll": [element: HTMLElement | null];
}>();

const { t } = useTranslation();
const { items, loading, error, searchQuery, thumbUrls, loadAssets } = useAssetThumbnails();
const scrollElement = ref<HTMLElement | null>(null);
const newDrafts = computed(() => props.draftSummaries.filter((draft) => draft.baseRevision === null));

// item→view model 写像は共通 adapter へ集約。thumbnail の file:// URL は useAssetThumbnails が解決し、
// deps.thumbUrl 経由で参照する。個別失敗の placeholder フォールバックは ResourceMasterRow の <img> が担う。
const adapter = createAssetListAdapter({
  hasDraft: (uid) => props.draftUids.has(uid),
  selectedUid: () => props.selectedUid,
  thumbUrl: (uid) => thumbUrls[uid] ?? null,
});
const vmOf = (asset: ImageAssetRow) => adapter.toViewModel(asset, props.activeLang);

// draft 行も ResourceMasterRow で描画（個別行要素の撲滅、C1 対応）。
// draft は hasDraft=true・badges で draft ラベルを表示。title は新規ドラフトのラベル。
function draftViewModel(draft: AssetDraftSummary) {
  return {
    uid: draft.assetUid,
    slug: draft.slug ?? "",
    title: t("assetlist.master_detail.new_draft"),
    thumbnailUrl: null,
    metadata: [],
    badges: [],
    selected: props.selectedUid === draft.assetUid,
    hasDraft: true,
    actions: [],
  };
}

// 「外の置き場へ移す」は、口があり canMove が true の行にだけ足す。保存していない変更（下書き）が
// ある行は押せない形で出し、理由を項目の右の ? に出す（ResourceActionMenu。ui-grammar §2.1・§8 U4）。
// 移す操作は破壊的な色にしない（地図の編集の画面のボタンと同じ中立の色。確かめは危険の確かめで出す）。
// 1 件を移している間（確かめの答えを待つ間も）は、どの行にも出さない（二重に走らせない）
function moveActionsOf(asset: ImageAssetRow): ResourceListAction[] {
  const move = props.moveAction;
  if (!move || move.busy || move.movable[asset.uid] !== true) return [];
  const hasDraft = props.draftUids.has(asset.uid);
  return [{
    key: "move-external",
    labelKey: "",
    label: move.label,
    destructive: false,
    enabled: !hasDraft,
    reasonKey: hasDraft ? "move_external.save_first" : undefined,
  }];
}

// 削除は ResourceActionMenu の `削除` から host へ委譲（参照チェック・draft 削除は host が担う）
function onRowAction(key: string, asset: ImageAssetRow): void {
  if (key === "delete") emit("delete", asset);
  if (key === "duplicate") emit("duplicate", asset);
  if (key === "move-external") emit("move", asset);
}

async function reload(): Promise<void> {
  await loadAssets();
  emit("loaded", items.value);
}

watch(() => props.query, (value) => {
  searchQuery.value = value;
  void reload();
});
defineExpose({ reload, scrollElement });
</script>

<style scoped>
.asset-master-list { min-width: 18rem; }
.min-w-0 { min-width: 0; }
</style>
