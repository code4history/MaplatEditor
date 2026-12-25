<template>
  <div class="app-list h-100 d-flex flex-column">
    <ResourceListShell
      ref="shellRef"
      kind="app"
      kind-name-key="resource_list.kind_app"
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
      @create="createNewApp"
      @update:query="updateQuery"
      @commit:query="recordRecentNow"
      @composition-start="beginRecentComposition"
      @composition-end="endRecentComposition"
      @apply-recent="onApplyRecent"
      @remove-recent="onRemoveRecent"
      @retry="retry"
      @load-more="loadMore"
    >
      <!-- プラグインの操作（登録があり、canRun が出すと答えたものだけ）。新規作成の隣に出す。
           押せないときは、理由を 1 つ、ボタンの右の i に出す（理由が変わったら i を作り直す）。
           実行の間は、理由を出さずに押せなくする。登録が無い・出さないと答えた時は、何も足さない -->
      <template v-if="appHeaderActions.length > 0" #secondary>
        <div
          v-for="action in appHeaderActions" :key="action.name"
          class="app-list__plugin-action" data-testid="plugin-action-group"
        >
          <button
            type="button" class="btn btn-outline-secondary btn-sm"
            data-testid="plugin-action" :data-plugin-action="action.name"
            :disabled="!action.state.enabled || appActions.busy.value"
            @click="runAppAction(action.name)"
          >{{ action.title }}</button>
          <ContextHelp
            v-if="!action.state.enabled"
            :key="action.state.reason"
            data-testid="plugin-action-reason"
            :text="action.state.reason"
            :ariaLabel="t('editor_ui.unavailable_reason', { name: action.title })"
          />
        </div>
      </template>
      <template #range>
        <button type="button" class="btn btn-outline-secondary btn-sm" data-testid="app-range-filter" @click="modalOpen = true">
          <i class="bi bi-bounding-box me-1" aria-hidden="true"></i>{{ t("range_filter.button") }}
        </button>
        <button v-if="bbox" type="button" class="btn btn-outline-secondary btn-sm" data-testid="app-range-clear" :title="t('range_filter.clear')" @click="clear">
          <i class="bi bi-x-lg" aria-hidden="true"></i>
        </button>
      </template>

      <div class="d-flex flex-wrap justify-content-start align-items-start gap-4 p-3">
        <ResourceGridCard
          v-for="vm in viewModels" :key="vm.uid" :item="vm" kind="app"
          :to="`/appedit?uid=${vm.uid}`" :fallback-image="noImage" :draft-label="t('editor_ui.draft_badge')"
          @action="onAction"
        />
        <ResourceDraftCard
          v-for="draft in newDrafts" :key="draft.assetUid" :draft="draft"
          :to="`/appedit?draftUid=${draft.assetUid}`" :fallback-image="noImage" :draft-label="t('editor_ui.draft_badge')"
          @delete-draft="removeNewDraft"
        />
      </div>
    </ResourceListShell>
    <!-- プラグインの操作の進み具合。終わるまで閉じられず、済んだら閉じる。応答が無いときだけ閉じられる -->
    <ProgressModal
      :visible="appActions.running.value"
      :text="appActions.unresponsive.value ? 'plugin_action.unresponsive' : 'plugin_action.progress'"
      :percent="appActions.progress.value.percent ?? 100"
      progress-text=""
      :message="appActions.progress.value.message"
      :enable-close="appActions.unresponsive.value"
      :close-label="t('common.close')"
      @close="appActions.closeUnresponsive()"
    />
    <EnvelopeEditorModal v-if="modalOpen" :model-value="envelopeForModal" title-key="range_filter.modal_title" help-key="range_filter.modal_help" range-label-key="range_filter.filter_area" @update:model-value="apply" @close="modalOpen = false" />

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
import { useAssetDraftBadges } from "../composables/useAssetDraftBadges";
import { useInfiniteResourceList } from "../composables/useInfiniteResourceList";
import { useResourceDelete } from "../composables/useResourceDelete";
import { duplicateEditorPath, reserveCopySlug } from "../composables/useResourceDuplicate";
import { useResourceListBackCache } from "../composables/useResourceListBackCache";
import { consumeScreenReturn } from "../utils/screenNavigation";
import { useRecentSearches } from "../composables/useRecentSearches";
import ResourceListShell from "../components/resource-list/ResourceListShell.vue";
import ResourceGridCard from "../components/resource-list/ResourceGridCard.vue";
import ResourceDraftCard from "../components/resource-list/ResourceDraftCard.vue";
import DeleteConfirmDialog from "../components/resource-list/DeleteConfirmDialog.vue";
import DiagnosticFeedback from "../components/editor-ui/DiagnosticFeedback.vue";
import ProgressModal from "../components/ProgressModal.vue";
import ContextHelp from "../components/editor-ui/ContextHelp.vue";
import { usePluginActions } from "../composables/usePluginActions";
import { revealInScroller } from "../utils/revealInScroller";
import EnvelopeEditorModal from "../components/EnvelopeEditorModal.vue";
import { useBboxRangeFilter } from "../composables/useBboxRangeFilter";
import { createAppListAdapter, type AppListRow } from "./resource-adapters/appListAdapter";
import type { ResourceListItemViewModel } from "../components/resource-list/resourceListTypes";

const { t } = useTranslation();
const route = useRoute();
const router = useRouter();
const { hasDraft, newDrafts, latestNewDraft, refreshDrafts, removeNewDraft } = useAssetDraftBadges("app");
const { bbox, modalOpen, envelopeForModal, apply, clear } = useBboxRangeFilter({ route, router });
const query = computed(() => (typeof route.query.q === "string" ? route.query.q : ""));
const bboxQuery = computed(() => (typeof route.query.bbox === "string" ? route.query.bbox : null));
const selectedUidRef = { value: null as string | null };
const adapter = createAppListAdapter({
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
const { items, total, loaded, state, failure, batchesLoaded, loadFirst, loadMore, retry, restore, applyDeletion } = useInfiniteResourceList<AppListRow, number>(adapter, { filter: () => ({ q: query.value, bbox: bbox.value }), activeLang: () => "" });
const shellRef = ref<InstanceType<typeof ResourceListShell> | null>(null);
const backCache = useResourceListBackCache("app");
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
} = useRecentSearches("app");
function firstVisibleUid() { const r = shellRef.value?.contentRef; if (!r) return null; const t = r.getBoundingClientRect().top; for (const e of Array.from(r.querySelectorAll<HTMLElement>("[data-resource-uid]"))) { if (e.getBoundingClientRect().bottom >= t) return e.dataset.resourceUid ?? null; } return null; }
onBeforeRouteLeave(() => { flushRecent(); const r = shellRef.value?.contentRef; backCache.save({ q: query.value, bbox: bboxQuery.value, batches: batchesLoaded.value, anchorUid: firstVisibleUid(), scrollTop: r?.scrollTop ?? 0 }); });
// 戻るボタンでの帰還のときだけ、離れる前の条件と位置へ戻す。それ以外の画面移動では新しい画面を先頭から表示する
async function restoreOrLoad() { const returning = consumeScreenReturn(); const c = backCache.load(); if (returning && c && c.q === query.value && c.bbox === bboxQuery.value && c.batches >= 1) { await restore(c.batches); await nextTick(); const r = shellRef.value?.contentRef; if (r) { const a = c.anchorUid ? r.querySelector<HTMLElement>(`[data-resource-uid="${CSS.escape(c.anchorUid)}"]`) : null; if (a) r.scrollTop += a.getBoundingClientRect().top - r.getBoundingClientRect().top; else r.scrollTop = c.scrollTop; } } else { await loadFirst(); } }
const viewModels = computed<ResourceListItemViewModel[]>(() => items.value.map((item) => adapter.toViewModel(item, "")));
// プラグインが登録の表に載せた、この画面のヘッダーの操作。対象は、アプリの件数・検索の有無に依らず、
// いつも決まった 1 件（アプリの一覧そのもの）。下書きに当たる物は無い（isClean はいつも true）
const APP_LIST_TARGET_UID = "appList";
let isUnmounted = false;
// 読み直しの後、新しい読み込み（applist:refresh の loadFirst など）が走っている間は、それが落ち着くまで待つ
async function settleLoad(): Promise<void> {
  for (let waited = 0; waited < 10_000 && (state.value === "loading" || state.value === "appending"); waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const appActions = usePluginActions({
  place: "appList.header",
  targetKind: "appList",
  isClean: () => true,
  isSameTarget: (uid) => uid === APP_LIST_TARGET_UID,
  refresh: async () => {
    // 実行の間に画面を離れたら、離れた先で読み直さない
    if (isUnmounted) return "reloaded";
    // 検索の語と範囲の絞り込みは、そのまま（filter が今の値を読む）。読み込み済みの範囲と送り量を覚えておき、戻す
    const root = shellRef.value?.contentRef ?? null;
    const top = root?.scrollTop ?? 0;
    const before = new Set(items.value.map((item) => item.uid));
    await restore(Math.max(1, batchesLoaded.value));
    await settleLoad();
    if (state.value === "error") throw new Error("reload after the action failed");
    await refreshDrafts();
    await nextTick();
    if (isUnmounted || !root) return "reloaded";
    // 一覧は slug 順で、新しいアプリが先頭に来るとは限らない。送り量は保ち、取り込まれて増えた最初の 1 件が
    // 見える範囲に無ければ、そこへ送る（読み込み済みの範囲の外なら、件数の表示が増える）
    root.scrollTop = top;
    const added = items.value.find((item) => !before.has(item.uid));
    const row = added ? root.querySelector<HTMLElement>(`[data-resource-uid="${CSS.escape(added.uid)}"]`) : null;
    if (row) revealInScroller(row);
    return "reloaded";
  },
});
appActions.setVisible([APP_LIST_TARGET_UID]);
const appHeaderActions = computed(() =>
  appActions.actions.value.flatMap((action) => {
    const answer = appActions.stateOf(action.name, APP_LIST_TARGET_UID);
    return answer.shown ? [{ ...action, state: answer }] : [];
  }),
);
async function runAppAction(name: string): Promise<void> {
  await appActions.run(name, APP_LIST_TARGET_UID);
}

function updateQuery(value: string): void { recordRecent(value); void router.replace({ query: { ...route.query, q: value.trim() ? value : undefined } }); }
// チップの適用: その q で検索し、使った条件を先頭へ移動する（bbox は変えない）
function onApplyRecent(q: string): void { void applyRecent(q); updateQuery(q); }
// チップの ×: 履歴から 1 件だけ消す（入力欄の値と現在の検索結果は変えない）
function onRemoveRecent(q: string): void { void removeRecent(q); }
// 既存の新規下書きがあれば引き継いで開く(master-detail と同じ文法)
function createNewApp(): void {
  const pending = latestNewDraft.value;
  void router.push(pending ? `/appedit?draftUid=${pending.assetUid}` : "/appedit");
}

async function onAction(key: string, vm: ResourceListItemViewModel): Promise<void> {
  if (key === "duplicate") { await duplicateByVm(vm); return; }
  if (key !== "delete") return;
  await deletion.request(vm);
}

// 削除 (useResourceDelete) + 複製 (reserveCopySlug) — 共通 composable に委譲
const deletion = useResourceDelete({
  confirmTitle: (title) => t("resource_list.delete_confirm_title", { title }),
  onDelete: async (uid) => {
    await window.applist.delete(uid, query.value, 1);
    await window.assetDrafts.remove("app", uid);
  },
  onDeleted: async (uid) => { applyDeletion(uid); await refreshDrafts(); },
});
async function duplicateByVm(vm: ResourceListItemViewModel) {
  const reserved = await reserveCopySlug(vm.slug, "app", "app");
  if (!reserved) { deletion.error.value = t("resource_list.duplicate_failed"); return; }
  void router.push(duplicateEditorPath("/appedit", vm.uid, reserved));
}

let unsubscribe: (() => void) | null = null;
onMounted(() => {
  unsubscribe = window.applist.onRefresh(() => { void loadFirst(); void refreshDrafts(); });
  void (async () => {
    await restoreOrLoad();
    await refreshDrafts();
  })();
});
onBeforeUnmount(() => { isUnmounted = true; unsubscribe?.(); });
watch([query, bbox], () => { void loadFirst(); });
</script>

<style scoped>
/* 操作のボタンと、押せない理由の i を 1 組にする。長い題は折り返して、ツールバーの幅からはみ出さない */
.app-list__plugin-action {
  display: inline-flex;
  align-items: center;
  gap: var(--editor-ui-space-1);
  min-width: 0;
  max-width: 100%;
}
.app-list__plugin-action > .btn {
  min-width: 0;
  white-space: normal;
  text-align: start;
  overflow-wrap: anywhere;
}
</style>
