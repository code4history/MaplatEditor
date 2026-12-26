<template>
  <div class="map-list h-100 d-flex flex-column">
    <ResourceListShell
      ref="shellRef"
      kind="map"
      kind-name-key="resource_list.kind_map"
      variant="grid"
      :query="query"
      :state="state"
      :total="total"
      :loaded="loaded"
      :failure="failure"
      :new-draft="newDrafts.length > 0"
      :recent-searches="recentItems"
      :recent-active-query="query"
      :recent-error="recentError"
      @create="createNewMap"
      @update:query="updateQuery"
      @commit:query="recordRecentNow"
      @composition-start="beginRecentComposition"
      @composition-end="endRecentComposition"
      @apply-recent="onApplyRecent"
      @remove-recent="onRemoveRecent"
      @retry="retry"
      @load-more="loadMore"
    >
      <template #secondary>
        <div class="d-flex gap-2">
          <ImportSlot kind="map" :disabled="mapZipImport.busy.value || mapZipImport.run.visible" @import="mapZipImport.start" />
          <button
            type="button"
            class="btn btn-outline-secondary btn-sm"
            data-testid="map-import-iiif"
            @click="iiifDialogOpen = true"
          >{{ t("iiif_import.open") }}</button>
        </div>
      </template>
      <template #range>
        <button type="button" class="btn btn-outline-secondary btn-sm" data-testid="map-range-filter" @click="modalOpen = true">
          <i class="bi bi-bounding-box me-1" aria-hidden="true"></i>{{ t("range_filter.button") }}
        </button>
        <button v-if="bbox" type="button" class="btn btn-outline-secondary btn-sm" data-testid="map-range-clear" :title="t('range_filter.clear')" @click="clear">
          <i class="bi bi-x-lg" aria-hidden="true"></i>
        </button>
      </template>

      <div class="d-flex flex-wrap justify-content-start align-items-start gap-4 p-3">
        <ResourceGridCard
          v-for="vm in viewModels"
          :key="vm.uid"
          :item="vm"
          kind="map"
          :to="`/mapedit?uid=${vm.uid}`"
          :fallback-image="noImage"
          :draft-label="t('editor_ui.draft_badge')"
          :extra-actions="pluginRowActions[vm.uid] ?? NO_ROW_ACTIONS"
          @action="onAction"
        />
        <ResourceDraftCard
          v-for="draft in newDrafts"
          :key="draft.assetUid"
          :draft="draft"
          :to="`/mapedit?draftUid=${draft.assetUid}`"
          :fallback-image="noImage"
          :draft-label="t('editor_ui.draft_badge')"
          @delete-draft="removeNewDraft"
        />
      </div>
    </ResourceListShell>
    <EnvelopeEditorModal v-if="modalOpen" :model-value="envelopeForModal" title-key="range_filter.modal_title" help-key="range_filter.modal_help" range-label-key="range_filter.filter_area" @update:model-value="apply" @close="modalOpen = false" />

    <!-- プラグインの操作の進み具合。終わるまで閉じられず、済んだら閉じる。応答が無いときだけ閉じられる -->
    <ProgressModal
      :visible="mapActions.running.value"
      :text="mapActions.unresponsive.value ? 'plugin_action.unresponsive' : 'plugin_action.progress'"
      :percent="mapActions.progress.value.percent ?? 100"
      progress-text=""
      :message="mapActions.progress.value.message"
      :enable-close="mapActions.unresponsive.value"
      :close-label="t('common.close')"
      @close="mapActions.closeUnresponsive()"
    />
    <!-- 地図データの ZIP のインポートの進み具合（止められる。結果は画面上部の通知。成功したときだけ編集画面へ移る） -->
    <ProgressModal
      :visible="mapZipImport.run.visible"
      :text="mapZipImport.run.committed ? 'dataupload.progress_committed' : mapZipImport.run.cancelPending ? 'mapedit.import_interrupting' : 'dataupload.progress'"
      :percent="mapZipImport.run.percent"
      :progress-text="mapZipImport.run.progressText"
      :enable-close="false"
      :cancelable="true"
      :cancel-label="t('mapedit.import_cancel_button')"
      :cancel-enabled="!mapZipImport.run.cancelPending && !mapZipImport.run.committed"
      @cancel="mapZipImport.cancel"
    />
    <IiifImportDialog v-if="iiifDialogOpen" @close="iiifDialogOpen = false" />
    <DeleteConfirmDialog
      :visible="deletion.dialog.visible" :title="deletion.dialog.title"
      :deleting="deletion.deleting.value" @confirm="deletion.confirm" @cancel="deletion.cancel"
    />
    <div v-if="deletion.error.value" class="position-fixed bottom-0 start-0 end-0 p-2" style="z-index: 1055;">
      <DiagnosticFeedback scope="operation" dismissible
        :items="[{ key: 'list-op-error', severity: 'danger', message: deletion.error.value }]"
        @dismiss="deletion.error.value = null" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { onBeforeRouteLeave, useRoute, useRouter } from "vue-router";
import { useTranslation } from "i18next-vue";
import noImage from "../assets/img/no_image.png";
import ProgressModal from "../components/ProgressModal.vue";
import { usePluginActions } from "../composables/usePluginActions";
import { useMapZipImport } from "../composables/useMapZipImport";
import { useAssetDraftBadges } from "../composables/useAssetDraftBadges";
import { useInfiniteResourceList } from "../composables/useInfiniteResourceList";
import { useResourceDelete } from "../composables/useResourceDelete";
import { duplicateEditorPath, reserveCopySlug } from "../composables/useResourceDuplicate";
import { useResourceListBackCache } from "../composables/useResourceListBackCache";
import { revealInScroller } from "../utils/revealInScroller";
import { consumeScreenReturn } from "../utils/screenNavigation";
import { useRecentSearches } from "../composables/useRecentSearches";
import ResourceListShell from "../components/resource-list/ResourceListShell.vue";
import ResourceGridCard from "../components/resource-list/ResourceGridCard.vue";
import ResourceDraftCard from "../components/resource-list/ResourceDraftCard.vue";
import ImportSlot from "../components/resource-list/ImportSlot.vue";
import DeleteConfirmDialog from "../components/resource-list/DeleteConfirmDialog.vue";
import DiagnosticFeedback from "../components/editor-ui/DiagnosticFeedback.vue";
import EnvelopeEditorModal from "../components/EnvelopeEditorModal.vue";
import IiifImportDialog from "../components/mapedit/IiifImportDialog.vue";
import { useBboxRangeFilter } from "../composables/useBboxRangeFilter";
import { createMapListAdapter, type MapListRow } from "./resource-adapters/mapListAdapter";
import type { ResourceListAction, ResourceListItemViewModel } from "../components/resource-list/resourceListTypes";

const { t } = useTranslation();
const route = useRoute();
const router = useRouter();
const { bbox, modalOpen, envelopeForModal, apply, clear } = useBboxRangeFilter({ route, router });
const { hasDraft, newDrafts, latestNewDraft, refreshDrafts, removeNewDraft } = useAssetDraftBadges("map");
const iiifDialogOpen = ref(false);

const query = computed(() => (typeof route.query.q === "string" ? route.query.q : ""));
const bboxQuery = computed(() => (typeof route.query.bbox === "string" ? route.query.bbox : null));
const selectedUidRef = { value: null as string | null };
const adapter = createMapListAdapter({
  hasDraft,
  selectedUid: () => selectedUidRef.value,
  diagnosticsLabels: {
    strictError: t("resource_list.badge_strict_error"),
    mapRefError: t("resource_list.badge_map_ref_error"),
    missingBaseMap: t("resource_list.badge_missing_base_map"),
    missingPoi: t("resource_list.badge_missing_poi"),
    missingAsset: t("resource_list.badge_missing_asset"),
    poisFormat: t("resource_list.badge_pois_format"),
    missingAttribution: t("resource_list.badge_missing_attribution"),
  },
});
const { items, total, loaded, state, failure, batchesLoaded, loadFirst, loadMore, retry, restore, applyDeletion } = useInfiniteResourceList<MapListRow, number>(
  adapter,
  { filter: () => ({ q: query.value, bbox: bbox.value }), activeLang: () => "" },
  { limit: 20 },
);
const shellRef = ref<InstanceType<typeof ResourceListShell> | null>(null);
const backCache = useResourceListBackCache("map");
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
} = useRecentSearches("map");

// P6: viewport 先頭の item uid を anchor として返す
function firstVisibleUid(): string | null {
  const root = shellRef.value?.contentRef ?? null;
  if (!root) return null;
  const top = root.getBoundingClientRect().top;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-resource-uid]"))) {
    if (el.getBoundingClientRect().bottom >= top) return el.dataset.resourceUid ?? null;
  }
  return null;
}
onBeforeRouteLeave(() => {
  // recent-search-chips: 離れる直前に未記録の q を確定させる（既存ハンドラの中から呼ぶ）
  flushRecent();
  const root = shellRef.value?.contentRef ?? null;
  backCache.save({ q: query.value, bbox: bboxQuery.value, batches: batchesLoaded.value, anchorUid: firstVisibleUid(), scrollTop: root?.scrollTop ?? 0 });
});
async function restoreOrLoad(): Promise<void> {
  // 戻るボタンでの帰還のときだけ、離れる前の条件と位置へ戻す。それ以外の画面移動では
  // 新しい画面を先頭から表示する（前のスクロール位置を持ち越さない）
  const returning = consumeScreenReturn();
  const cached = backCache.load();
  if (returning && cached && cached.q === query.value && cached.bbox === bboxQuery.value && cached.batches >= 1) {
    await restore(cached.batches);
    await nextTick();
    const root = shellRef.value?.contentRef ?? null;
    if (root) {
      const anchor = cached.anchorUid
        ? root.querySelector<HTMLElement>(`[data-resource-uid="${CSS.escape(cached.anchorUid)}"]`)
        : null;
      // scrollIntoView は overflow:hidden の body まで祖先ごとスクロールさせ、fixed ヘッダー下に
      // コンテンツ全体が潜り込む(ステート依存被りの真因)ため、root コンテナのみをスクロールする
      if (anchor) root.scrollTop += anchor.getBoundingClientRect().top - root.getBoundingClientRect().top;
      else root.scrollTop = cached.scrollTop;
    }
  } else {
    await loadFirst();
  }
}
const viewModels = computed<ResourceListItemViewModel[]>(() => items.value.map((item) => adapter.toViewModel(item, "")));

// プラグインが登録の表に載せた、行のメニューの操作（登録があるときだけ出る。登録の出入りは表の知らせで届く）
let isUnmounted = false;
const mapActions = usePluginActions({
  place: "mapList.row",
  targetKind: "map",
  // 下書きがある行は、実行で失わせない（確かめの間に下書きができたときも止まる）
  isClean: (uid) => !hasDraft(uid),
  isSameTarget: () => true,
  refresh: async (uid) => {
    // 実行の間に画面を離れたら、離れた先で読み直さない
    if (isUnmounted) return "reloaded";
    // 読み込み済みの範囲と送り量を覚えておき、読み直した後に戻す
    const root = shellRef.value?.contentRef ?? null;
    const top = root?.scrollTop ?? 0;
    await restore(Math.max(1, batchesLoaded.value));
    if (state.value === "error") throw new Error("reload after the action failed");
    await refreshDrafts();
    await nextTick();
    if (isUnmounted || !root) return "reloaded";
    root.scrollTop = top;
    // 押した行が見える範囲に無ければ（並びが変わった・行が増減した）、見える所へ送る
    const row = [...root.querySelectorAll<HTMLElement>("[data-resource-uid]")].find((el) => el.dataset.resourceUid === uid);
    if (row) revealInScroller(row);
    return "reloaded";
  },
  // 行の題を、確かめと知らせの 2 行目に出す（「削除」の確かめと同じ作り方）
  targetLabel: (uid) => {
    const vm = viewModels.value.find((item) => item.uid === uid);
    return vm ? vm.title || vm.slug : undefined;
  },
});
// 表示中の行の uid を告げる（増えた分だけ聞き、消えた分の答えを捨てる）
watch(() => items.value.map((item) => item.uid), (uids) => mapActions.setVisible(uids), { immediate: true });
// プラグインの操作が無い行に渡す、空の並び（行ごとに新しい配列を作らない）
const NO_ROW_ACTIONS: ResourceListAction[] = [];
// 行ごとの、メニューに足す操作。1 件を実行している間（確かめの答えを待つ間も）は、どの行にも出さない
// （二重に走らせない）。プラグインの操作は破壊的な色にしない（確かめは危険の確かめで出す）
const pluginRowActions = computed(() => {
  const byRow: Record<string, ResourceListAction[]> = {};
  if (mapActions.busy.value) return byRow;
  const actions = mapActions.actions.value;
  if (actions.length === 0) return byRow;
  for (const item of items.value) {
    const list: ResourceListAction[] = [];
    for (const action of actions) {
      const answer = mapActions.stateOf(action.name, item.uid);
      if (!answer.shown) continue;
      list.push({
        key: `plugin:${action.name}`,
        labelKey: "",
        label: action.title,
        destructive: false,
        enabled: answer.enabled,
        reason: answer.enabled ? undefined : answer.reason,
      });
    }
    if (list.length > 0) byRow[item.uid] = list;
  }
  return byRow;
});

function updateQuery(value: string): void {
  // 入力のたびに呼ぶ（記録は 800 ms 停止後。変換中は予約しない）
  recordRecent(value);
  void router.replace({ query: { ...route.query, q: value.trim() ? value : undefined } });
}
// チップの適用: その q で検索し、使った条件を先頭へ移動する（bbox は変えない）
function onApplyRecent(q: string): void {
  void applyRecent(q);
  updateQuery(q);
}
// チップの ×: 履歴から 1 件だけ消す（入力欄の値と現在の検索結果は変えない）
function onRemoveRecent(q: string): void {
  void removeRecent(q);
}
// 既存の新規下書きがあれば引き継いで開く(master-detail と同じ文法)
function createNewMap(): void {
  const pending = latestNewDraft.value;
  void router.push(pending ? `/mapedit?draftUid=${pending.assetUid}` : "/mapedit");
}
// 地図データの ZIP のインポート: 一覧の上で選び、進み具合と「中断」を出し、成功したときだけ編集画面へ移る
// （取り消し・失敗・中断のあとは、この一覧に残る。アプリの ZIP のインポートと同じ形）
const mapZipImport = useMapZipImport({ onSuccess: (uid) => { void router.push(`/mapedit?uid=${uid}`); } });

async function onAction(key: string, vm: ResourceListItemViewModel): Promise<void> {
  // プラグインの操作は、key の「plugin:」の後ろが操作の名前
  if (key.startsWith("plugin:")) { await mapActions.run(key.slice("plugin:".length), vm.uid); return; }
  if (key === "duplicate") { await duplicateByVm(vm); return; }
  if (key !== "delete") return;
  await deletion.request(vm);
}

// 削除 (useResourceDelete) + 複製 (reserveCopySlug) — 共通 composable に委譲
const deletion = useResourceDelete({
  confirmTitle: (title) => t("resource_list.delete_confirm_title", { title }),
  onDelete: async (uid) => {
    await (window as any).maplist.delete(uid, query.value, 1);
    await window.assetDrafts.remove("map", uid);
  },
  onDeleted: async (uid) => { applyDeletion(uid); await refreshDrafts(); },
});
async function duplicateByVm(vm: ResourceListItemViewModel) {
  const reserved = await reserveCopySlug(vm.slug, "map", "map");
  if (!reserved) { deletion.error.value = t("resource_list.duplicate_failed"); return; }
  void router.push(duplicateEditorPath("/mapedit", vm.uid, reserved));
}

let unsubscribe: (() => void) | null = null;
onMounted(() => {
  // refresh イベントは restoreOrLoad() 中に発行される可能性があるため、
  // リスナー登録を先に行い、イベントを取りこぼさないようにする。
  unsubscribe = window.maplist.onRefresh(() => { void loadFirst(); void refreshDrafts(); });
  void (async () => {
    await restoreOrLoad();
    await refreshDrafts();
  })();
});
onBeforeUnmount(() => { isUnmounted = true; unsubscribe?.(); });
// route.q 変更で再取得（filter generation）
watch([query, bbox], () => { void loadFirst(); });
</script>
