<template>
  <main class="asset-master-detail d-flex h-100 overflow-hidden" data-master-detail="image-asset">
    <div class="asset-master-detail__master border-end">
      <AssetMasterList
        ref="masterList"
        :selected-uid="selectedUid"
        :query="query"
        :active-lang="activeLang"
        :draft-uids="effectiveDraftUids"
        :draft-summaries="draftSummaries"
        :recent-searches="recentItems"
        :recent-active-query="query"
        :recent-error="recentError"
        @update:query="updateQuery"
        @commit:query="recordRecentNow"
        @composition-start="beginRecentComposition"
        @composition-end="endRecentComposition"
        @apply-recent="onApplyRecent"
        @remove-recent="onRemoveRecent"
        @loaded="onLoaded"
        @select="selectExisting"
        @select-draft="selectDraft"
        @create="createAsset"
        @delete="requestDeleteAsset"
        @duplicate="duplicateAsset"
        :plugin-row-actions="pluginRowActions"
        @plugin-action="runAssetAction"
      />
    </div>
    <div class="asset-master-detail__detail flex-grow-1 min-w-0">
      <AssetEdit
        v-if="selectedUid && (selectedItem || isNew || postSaveRefreshing)"
        ref="editor"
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
        <ResourceEmptyState icon-class="bi bi-images" :message="t('assetlist.master_detail.not_found')">
          <template #actions>
            <button type="button" class="btn btn-sm btn-outline-secondary" @click="closeEditor">{{ t("editor_ui.back") }}</button>
          </template>
        </ResourceEmptyState>
      </div>
      <div v-else class="h-100">
        <ResourceEmptyState
          icon-class="bi bi-images"
          :message="t('assetlist.master_detail.select_prompt')"
        />
      </div>
    </div>

    <!-- プラグインの操作の進み具合。終わるまで閉じられず、済んだら閉じる。応答が無いときだけ閉じられる -->
    <ProgressModal
      :visible="assetActions.running.value"
      :text="assetActions.unresponsive.value ? 'plugin_action.unresponsive' : 'plugin_action.progress'"
      :percent="assetActions.progress.value.percent ?? 100"
      progress-text=""
      :message="assetActions.progress.value.message"
      :enable-close="assetActions.unresponsive.value"
      :close-label="t('common.close')"
      @close="assetActions.closeUnresponsive()"
    />
    <!-- 共通削除確認 dialog（参照情報つき） -->
    <DeleteConfirmDialog
      :visible="deletion.dialog.visible" :title="deletion.dialog.title"
      :references="deletion.dialog.references" :references-unavailable="deletion.dialog.refsUnavailable"
      :deleting="deletion.deleting.value" @confirm="deletion.confirm" @cancel="deletion.cancel"
    />
    <!-- 削除/複製失敗は DF operation フローティングバナーで表示（他一覧と同文法） -->
    <div v-if="deletion.error.value" class="position-fixed bottom-0 start-0 end-0 p-2" style="z-index: 1055;">
      <DiagnosticFeedback scope="operation" dismissible
        :items="[{ key: 'list-op-error', severity: 'danger', message: deletion.error.value }]"
        @dismiss="deletion.error.value = null" />
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import DeleteConfirmDialog from "../components/resource-list/DeleteConfirmDialog.vue";
import ProgressModal from "../components/ProgressModal.vue";
import { usePluginActions } from "../composables/usePluginActions";
import DiagnosticFeedback from "../components/editor-ui/DiagnosticFeedback.vue";
import ResourceEmptyState from "../components/resource-list/ResourceEmptyState.vue";
import { useTranslation } from "i18next-vue";
import i18next from "i18next";
import AssetEdit from "../components/assets/AssetEdit.vue";
import AssetMasterList from "../components/assets/AssetMasterList.vue";
import { useAssetDraftBadges } from "../composables/useAssetDraftBadges";
import { useMasterDetailRouteState } from "../composables/useMasterDetailRouteState";
import { useResourceDelete } from "../composables/useResourceDelete";
import { useRecentSearches } from "../composables/useRecentSearches";
import { reserveCopySlug } from "../composables/useResourceDuplicate";
import type { ImageAssetReference, ImageAssetRow } from "../electron";
import type { ResourceListAction } from "../components/resource-list/resourceListTypes";
import { resolveEditorLanguage } from "../utils/editorLanguages";
import { localizeTitle } from "../utils/langResource";
import { enqueueRouteWrite, mergeMasterDetailFilters, type EditScreenIdentity } from "../utils/masterDetailRouteState";
import { revealInScroller } from "../utils/revealInScroller";

const { t } = useTranslation();
const route = useRoute();
const router = useRouter();
// 画像アセットの uid は保存時に小文字へ揃う（SqliteDataService.createAssetRow）ので、
// 保存結果の照合は大小を区別しない
const { select, selectDuplicate, clearSelection, selectSavedAfterReload } = useMasterDetailRouteState({ uidCaseInsensitive: true });
const { draftUids, draftSummaries, latestNewDraft, refreshDrafts } = useAssetDraftBadges("image-asset");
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
} = useRecentSearches("image-asset");

const items = ref<ImageAssetRow[]>([]);
const selectedCache = ref<ImageAssetRow | null>(null);
const listReady = ref(false);
const selectedResolved = ref(false);
const masterList = ref<InstanceType<typeof AssetMasterList> | null>(null);
const editor = ref<InstanceType<typeof AssetEdit> | null>(null);
const activeLang = computed(() => resolveEditorLanguage(i18next.language));
const selectedUid = computed(() => typeof route.query.uid === "string" ? route.query.uid : null);
const isNew = computed(() => route.query.new === "1");
const query = computed(() => typeof route.query.q === "string" ? route.query.q : "");
const selectedItem = computed(() =>
  items.value.find((item) => item.uid === selectedUid.value) ??
  (selectedCache.value?.uid === selectedUid.value ? selectedCache.value : null),
);
const notFound = computed(() => !!selectedUid.value && !isNew.value && listReady.value && selectedResolved.value && !selectedItem.value);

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

let selectionToken = 0;
async function resolveSelected(): Promise<void> {
  const token = ++selectionToken;
  selectedResolved.value = false;
  const uid = selectedUid.value;
  if (!uid || isNew.value) {
    selectedCache.value = null;
    selectedResolved.value = true;
    return;
  }
  const listed = items.value.find((item) => item.uid === uid);
  if (listed) {
    selectedCache.value = listed;
    selectedResolved.value = true;
    return;
  }
  const row = await window.imageAssets.get(uid).catch(() => null);
  if (token !== selectionToken) return;
  selectedCache.value = row;
  selectedResolved.value = true;
}

function onLoaded(rows: ImageAssetRow[]): void {
  items.value = rows;
  listReady.value = true;
  void resolveSelected();
  // 一覧を取り直したので、表示中の行の uid をまとめて聞き直す（行ごとに呼ばない）
  assetActions.requery(rows.map((row) => row.uid));
}

// プラグインが登録の表に載せた、行のメニューの操作（登録があるときだけ出る）。登録の出入りは表の知らせで
// 届くので、ここでは読み直さない
let isUnmounted = false;
const assetActions = usePluginActions({
  place: "assetList.row",
  targetKind: "asset",
  // 保存していない変更（下書き）がある行は、実行で失わせない（確かめの間に下書きができたときも止まる）
  isClean: (uid) => !effectiveDraftUids.value.has(uid),
  isSameTarget: () => true,
  refresh: async (uid) => {
    // 実行の間に画面を離れたら、離れた先で読み直さない
    if (isUnmounted) return 'reloaded';
    // 一覧は読み直しで先頭へ戻る。送り量を覚えておき、読み直した後に戻す
    const scroller = masterList.value?.scrollElement ?? null;
    const top = scroller?.scrollTop ?? 0;
    await masterList.value?.reload();
    await refreshDraftsNow();
    await nextTick();
    if (isUnmounted || !scroller) return 'reloaded';
    scroller.scrollTop = top;
    // 押した行が見える範囲に無ければ（並びが変わった・行が増減した）、見える所へ送る
    const row = [...scroller.querySelectorAll<HTMLElement>('[data-resource-uid]')].find((el) => el.dataset.resourceUid === uid);
    if (row) revealInScroller(row);
    return 'reloaded';
  },
  // 行の題を、確かめと知らせの 2 行目に出す（「削除」の確かめと同じ作り方）
  targetLabel: (uid) => {
    const row = items.value.find((item) => item.uid === uid);
    return row ? localizeTitle(row.title, activeLang.value) || row.slug : undefined;
  },
});
// 行ごとの、メニューに足す操作。1 件を実行している間（確かめの答えを待つ間も）は、どの行にも出さない
// （二重に走らせない）。プラグインの操作は破壊的な色にしない（確かめは危険の確かめで出す）
const pluginRowActions = computed(() => {
  const byRow: Record<string, ResourceListAction[]> = {};
  if (assetActions.busy.value) return byRow;
  const actions = assetActions.actions.value;
  for (const row of items.value) {
    const list: ResourceListAction[] = [];
    for (const action of actions) {
      const state = assetActions.stateOf(action.name, row.uid);
      if (!state.shown) continue;
      list.push({
        key: `plugin:${action.name}`,
        labelKey: "",
        label: action.title,
        destructive: false,
        enabled: state.enabled,
        reason: state.enabled ? undefined : state.reason,
      });
    }
    if (list.length > 0) byRow[row.uid] = list;
  }
  return byRow;
});
async function runAssetAction(name: string, row: ImageAssetRow): Promise<void> {
  await assetActions.run(name, row.uid);
}

async function updateQuery(value: string): Promise<void> {
  // 入力のたびに呼ぶ（記録は 800 ms 停止後。変換中は予約しない）
  recordRecent(value);
  // 絞り込みの書き換えは保存後の URL 直しと同じ列で直列化し、実行時の query を組み立てる
  // （古い写しで重なると検索語が消える・new の印が戻る）
  await enqueueRouteWrite(router, () => router.replace({ query: mergeMasterDetailFilters(router.currentRoute.value.query, { q: value || null }) }));
}
// チップの適用: 選択中の uid を保ったまま q だけ書き換える
function onApplyRecent(q: string): void {
  void applyRecent(q);
  void updateQuery(q);
}
// チップの ×: 履歴から 1 件だけ消す（入力欄の値と現在の検索結果は変えない）
function onRemoveRecent(q: string): void {
  void removeRecent(q);
}
async function selectExisting(uid: string): Promise<void> { await select(uid, false); }
async function selectDraft(uid: string): Promise<void> { await select(uid, true); }

async function createAsset(): Promise<void> {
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
    await selectSavedAfterReload(uid, startedOn, async () => {
      await masterList.value?.reload();
      await refreshDraftsNow();
    });
  } finally {
    postSaveRefreshing.value = false;
  }
}
async function reloadEditor(): Promise<void> { await masterList.value?.reload(); }

let draftRefreshTimer: ReturnType<typeof setTimeout> | null = null;
function refreshDraftsSoon(): void {
  if (draftRefreshTimer) clearTimeout(draftRefreshTimer);
  draftRefreshTimer = setTimeout(() => { void refreshDraftsNow(); }, 2300);
}

// 共通確認 dialog（native confirm 全廃、useResourceDelete へ委譲）+ 参照情報表示
const deletion = useResourceDelete({
  confirmTitle: (title) => t("resource_list.delete_confirm_title", { title }),
  references: async (uid) => {
    const found = await window.imageAssets.findReferences(uid);
    const rows = (kind: "poi-source" | "app", references: ImageAssetReference[]) => references.map((reference) => ({
      kind, slug: reference.slug, title: localizeTitle(reference.title, activeLang.value) || reference.slug,
    }));
    return [...rows("poi-source", found.poiSources), ...rows("app", found.apps)];
  },
  onDelete: async (uid) => {
    if (selectedUid.value === uid) await editor.value?.prepareForDelete();
    await window.imageAssets.delete(uid);
    await window.assetDrafts.remove("image-asset", uid);
  },
  onDeleted: async (uid) => {
    if (selectedUid.value === uid) await clearSelection();
    await masterList.value?.reload();
    await refreshDraftsNow();
  },
  // native alert() を廃止。error ref は DF operation バナーで表示（他一覧と同文法）
});
async function requestDeleteAsset(row: ImageAssetRow): Promise<void> {
  await deletion.request({ uid: row.uid, title: localizeTitle(row.title, activeLang.value) || row.slug });
}

// 複製（案A）: reserveCopySlug（check前置+新規UID採番）→ duplicateFrom/slug クエリ付きで new モードを開く
const duplicateFrom = computed(() => (typeof route.query.duplicateFrom === "string" ? route.query.duplicateFrom : ""));
const presetSlug = computed(() => (typeof route.query.slug === "string" ? route.query.slug : ""));
const duplicateSourceItem = computed(() =>
  duplicateFrom.value ? items.value.find((row) => row.uid === duplicateFrom.value) ?? null : null,
);
async function duplicateAsset(row: ImageAssetRow): Promise<void> {
  const reserved = await reserveCopySlug(row.slug, "image-asset", "asset");
  if (!reserved) { deletion.error.value = t("resource_list.duplicate_failed"); return; }  // native alert() 廃止
  await selectDuplicate(row.uid, reserved);
}

// 一覧は画面を移るたびに先頭から表示する。離れる前のスクロール位置は復元しない
// （戻るボタンで戻る先は地図・アプリ・POI の一覧だけで、この一覧へは戻らない）
onMounted(async () => {
  await Promise.all([masterList.value?.reload(), refreshDrafts()]);
});

watch([selectedUid, isNew], () => { void resolveSelected(); });
// レビュー指示 3: 左右ペインには onBeforeRouteLeave が無い。行を選んだとき（uid が変わるとき）に
// 未記録の q を確定させる（選択の直前に打った検索語を取りこぼさない）
watch(selectedUid, () => { flushRecent(); });
onBeforeUnmount(() => {
  isUnmounted = true;
  flushRecent();
  if (draftRefreshTimer) clearTimeout(draftRefreshTimer);
});
</script>

<style scoped>
.asset-master-detail { min-height: 0; }
.asset-master-detail__master { width: clamp(18rem, 34vw, 30rem); flex: 0 0 clamp(18rem, 34vw, 30rem); min-height: 0; }
.asset-master-detail__detail { min-height: 0; }
.min-w-0 { min-width: 0; }
.d-grid.place-items-center { place-items: center; }
@media (max-width: 800px) {
  .asset-master-detail { flex-direction: column; overflow: auto !important; }
  .asset-master-detail__master { width: 100%; flex: 0 0 42vh; min-height: 18rem; }
  .asset-master-detail__detail { flex: 0 0 auto; min-height: 32rem; }
}
</style>
