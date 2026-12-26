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
      <template #secondary>
        <ImportSlot kind="app" :disabled="importBusy" @import="onImportApp" />
        <!-- プラグインの操作（登録があり、canRun が出すと答えたものだけ）。「インポート」の隣に出す。
             押せないときは、理由を 1 つ、ボタンの右の i に出す（理由が変わったら i を作り直す）。
             実行の間は、理由を出さずに押せなくする。登録が無い・出さないと答えた時は、何も足さない -->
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

    <!-- アプリの ZIP のインポート: 調べた結果の確認 → 進み具合（止められる）→ 結果は画面上部の通知 -->
    <AppImportDialog :visible="importDialog.visible" :plan="importDialog.plan" :file-name="importDialog.fileName" @submit="submitImport" @cancel="cancelImportDialog" />
    <ProgressModal
      :visible="importRun.visible"
      :text="importRun.committed ? 'appimport.progress_committed' : importRun.cancelPending ? 'mapedit.import_interrupting' : 'appimport.progress'"
      :percent="importRun.percent"
      :progress-text="importRun.progressText"
      :enable-close="false"
      :cancelable="true"
      :cancel-label="t('mapedit.import_cancel_button')"
      :cancel-enabled="!importRun.cancelPending && !importRun.committed"
      @cancel="cancelImportRun"
    />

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
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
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
import ImportSlot from "../components/resource-list/ImportSlot.vue";
import DeleteConfirmDialog from "../components/resource-list/DeleteConfirmDialog.vue";
import AppImportDialog from "../components/AppImportDialog.vue";
import ProgressModal from "../components/ProgressModal.vue";
import { useOperationNotice } from "../composables/useOperationNotice";
import type { AppImportDecisions, AppImportPlan, AppImportRunResult } from "../types/appImport";
import DiagnosticFeedback from "../components/editor-ui/DiagnosticFeedback.vue";
import ContextHelp from "../components/editor-ui/ContextHelp.vue";
import { usePluginActions } from "../composables/usePluginActions";
import { revealInScroller } from "../utils/revealInScroller";
import EnvelopeEditorModal from "../components/EnvelopeEditorModal.vue";
import { useBboxRangeFilter } from "../composables/useBboxRangeFilter";
import { createAppListAdapter, type AppListRow } from "./resource-adapters/appListAdapter";
import type { ResourceListItemViewModel } from "../components/resource-list/resourceListTypes";

const { t, i18next } = useTranslation();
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

// ---- アプリの ZIP のインポート ----
// ZIP を選ぶ → 調べた結果を確認して扱いを選ぶ（AppImportDialog）→ 取り込む（進み具合と中断）→ 結果を通知に出す
const { notifyOperation, clearOperationNotice } = useOperationNotice();
const importBusy = ref(false);
const importDialog = reactive<{ visible: boolean; sessionId: string; plan: AppImportPlan | null; fileName: string }>({ visible: false, sessionId: "", plan: null, fileName: "" });
const importRun = reactive({ visible: false, percent: 0, progressText: "", cancelPending: false, committed: false });
function importErrorMessage(code: string, entry?: string, space?: { required: string; free: string }): string {
  const key = `appimport.error.${code}`;
  return i18next.exists(key) ? t(key, { entry: entry ?? "", required: space?.required ?? "", free: space?.free ?? "" }) : t("appimport.error.Unknown");
}
async function onImportApp(): Promise<void> {
  // 調べている間・確認の画面が出ている間・取り込み中（進み具合の窓が出ている間）は、2 つ目を始めない（入口でも守る）
  if (importBusy.value || importDialog.visible || importRun.visible) return;
  clearOperationNotice();
  importBusy.value = true;
  try {
    const inspected = await window.applist.importZipInspect();
    if (inspected.result === "Canceled") return;
    if (inspected.result === "Error") {
      notifyOperation({ type: "error", message: importErrorMessage(inspected.err, inspected.errEntry, inspected.errSpace) });
      return;
    }
    importDialog.sessionId = inspected.sessionId;
    importDialog.plan = inspected.plan;
    importDialog.fileName = inspected.fileName;
    importDialog.visible = true;
  } finally {
    importBusy.value = false;
  }
}
function cancelImportDialog(): void {
  importDialog.visible = false;
  void window.applist.importZipDiscard(importDialog.sessionId);
}
function importResultNotice(result: AppImportRunResult): void {
  if (result.result === "Canceled") {
    notifyOperation({ type: result.residue?.length ? "warning" : "info", message: t("appimport.result_canceled"), detail: result.residue?.length ? t("appimport.result_residue") : undefined });
    return;
  }
  if (result.result === "Error") {
    notifyOperation({ type: "error", message: importErrorMessage(result.err, result.errEntry, result.errSpace), detail: result.residue?.length ? t("appimport.result_residue") : undefined });
    return;
  }
  // 成功は ✓ の 1 行。続く行は、登録したもの・ID を変えたもの・上書きしたもの・手元のものを使ったもの（どれも 1 行に畳む）と、
  // 手を入れるべきこと（欠け・外した POI・ビューアの設定）だけを ⚠ で出す。変わった値（ID）そのものを書く
  const plan = importDialog.plan;
  const items: Array<{ type: 'info' | 'warning'; message: string }> = [];
  const count = (kind: "map" | "basemap") => result.items.filter((item) => item.kind === kind && item.action !== "existing").length;
  // 何も登録していない（すべて手元のものを使った）ときは、0 件の行を出さない
  if (count("map") + count("basemap") + result.poiSources > 0) {
    items.push({ type: 'info', message: t("appimport.result_counts", { maps: count("map"), baseMaps: count("basemap"), pois: result.poiSources }) });
  }
  const kindOf = (kind: "map" | "basemap") => t(kind === "map" ? "appimport.kind_map" : "appimport.kind_basemap");
  const renamed: string[] = [];
  const overwritten: string[] = [];
  const existing: string[] = [];
  if (result.app.action === "overwritten") overwritten.push(`${t("appimport.kind_app")} ${result.app.slug}`);
  else if (result.app.slug !== result.app.requestedSlug) renamed.push(`${t("appimport.kind_app")} ${result.app.requestedSlug} → ${result.app.slug}`);
  for (const item of result.items) {
    if (item.action === "overwritten") overwritten.push(`${kindOf(item.kind)} ${item.savedSlug}`);
    else if (item.action === "existing") { if (!item.builtin) existing.push(`${kindOf(item.kind)} ${item.savedSlug}`); }
    else if (item.savedSlug !== item.slug) renamed.push(`${kindOf(item.kind)} ${item.slug} → ${item.savedSlug}`);
  }
  const join = (list: string[]) => list.join(t("appimport.list_separator"));
  if (renamed.length > 0) items.push({ type: 'info', message: t("appimport.result_renamed_list", { items: join(renamed) }) });
  if (overwritten.length > 0) items.push({ type: 'info', message: t("appimport.result_overwritten_list", { items: join(overwritten) }) });
  if (existing.length > 0) items.push({ type: 'info', message: t("appimport.result_existing_list", { items: join(existing) }) });
  // 欠けたまま取り込んだもの（名前）と、POI の文書は外して取り込んだこと
  if (result.missing.length > 0) {
    items.push({ type: 'warning', message: t("appimport.result_missing_names", { names: join(result.missing.map((entry) => `${missingKindLabel(entry.kind)}: ${entry.name}`)) }) });
    const dropped = result.missing.filter((entry) => entry.kind === "poi").length;
    if (dropped > 0) items.push({ type: 'warning', message: t("appimport.result_poi_dropped", { count: dropped }) });
  }
  if (result.viewerSettings === "defaulted") items.push({ type: 'warning', message: t("appimport.result_viewer_defaulted") });
  notifyOperation({
    type: "success",
    message: t("appimport.result_success", { title: plan?.app.title ?? result.app.slug, slug: result.app.slug }),
    lines: items,
  });
}
function missingKindLabel(kind: "map" | "basemap" | "poi" | "image"): string {
  if (kind === "map") return t("appimport.kind_map");
  if (kind === "basemap") return t("appimport.kind_basemap");
  if (kind === "poi") return t("appimport.missing_kind_poi");
  return t("appimport.missing_kind_image");
}
async function submitImport(decisions: AppImportDecisions): Promise<void> {
  if (importRun.visible) return; // 取り込み中は、2 つ目を始めない
  const sessionId = importDialog.sessionId;
  importDialog.visible = false;
  clearOperationNotice();
  Object.assign(importRun, { visible: true, percent: 0, progressText: "", cancelPending: false, committed: false });
  const off = window.applist.onImportZipProgress((arg) => { importRun.percent = arg.percent; importRun.progressText = arg.progress; });
  try {
    importResultNotice(await window.applist.importZipRun(sessionId, decisions));
  } catch (error) {
    console.error("App import failed", error);
    notifyOperation({ type: "error", message: t("appimport.error.Unknown") });
  } finally {
    off();
    importRun.visible = false;
    importDialog.plan = null;
    void loadFirst();
  }
}
async function cancelImportRun(): Promise<void> {
  importRun.cancelPending = true;
  const answer = await window.applist.importZipCancel();
  if (answer.ok) return; // 受理された。結果（中断した）が届くまで「中断しています…」
  // 確定した後で届いた中断は受理されない（取り込んだ結果が残る）。中断できないことを示し、結果が届くまで押せないままにする
  importRun.cancelPending = false;
  if (answer.reason === "already_finished") importRun.committed = true;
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
