<template>
  <!-- ホストが差し出した外の置き場の一覧（検索・続きを読む・公開できない印）。
       地図画像を選ぶ画面・アセットを選ぶ画面・IIIF から取り込む画面で共通に使う。
       開いた直後には読まず、active になった最初の 1 回で読む -->
  <div data-testid="external-item-browser">
    <input
      v-model="searchQuery"
      type="text"
      class="form-control mb-2"
      :placeholder="searchPlaceholder"
      @input="scheduleSearch"
      @compositionstart="isComposing = true"
      @compositionend="onCompositionEnd"
    />
    <div v-if="truncated" class="small text-muted mb-2">
      {{ t("mapedit.picker.truncated") }}
    </div>
    <div v-if="loading && items.length === 0" class="text-muted text-center py-3">
      {{ t("assetlist.loading") }}
    </div>
    <ResourceResultStatus
      v-if="!loading && !error && items.length === 0"
      state="empty"
      :total="0"
      :loaded="0"
    />
    <div v-if="items.length > 0" class="d-flex flex-wrap gap-2 pick-grid">
      <button
        v-for="item in items"
        :key="item.id"
        type="button"
        class="btn btn-light border pick-cell"
        data-testid="external-item"
        :title="item.title"
        :disabled="disabled"
        @click="emit('pick', item.id)"
      >
        <img
          :src="item.thumbnailUrl || noImage"
          loading="lazy"
          class="pick-thumb"
          :alt="item.title"
          @error="onThumbnailError"
        />
        <span class="d-block small text-truncate">{{ item.title }}</span>
        <span v-if="item.publishable === false" class="d-block small text-warning-emphasis">
          {{ t("mapedit.picker.not_publishable") }}
        </span>
      </button>
    </div>
    <DiagnosticFeedback
      v-if="error"
      scope="section"
      :items="[{ key: 'external-items-load', severity: 'danger', message: error }]"
    />
    <div v-if="error" class="text-end mt-2">
      <button type="button" class="btn btn-outline-secondary btn-sm" @click="retry">
        {{ t("resource_list.retry") }}
      </button>
    </div>
    <div v-else-if="next" class="text-center mt-2">
      <button type="button" class="btn btn-outline-secondary btn-sm" :disabled="loading" @click="loadMore">
        {{ t("mapedit.picker.load_more") }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from "vue";
import { useTranslation } from "i18next-vue";
import type { EditorSourceItem, SourceListPort } from "../composables/usePluginSources";
import noImage from "../assets/img/no_image.png";
import DiagnosticFeedback from "./editor-ui/DiagnosticFeedback.vue";
import ResourceResultStatus from "./resource-list/ResourceResultStatus.vue";

const props = withDefaults(defineProps<{
  source: SourceListPort;
  /** 見えている間だけ true。最初に true になったときに一覧を読む */
  active: boolean;
  /** 検索欄の入力例（呼び出し側の言葉。翻訳済みの文） */
  searchPlaceholder: string;
  /** 一覧を読めなかったときの文（翻訳済みの文） */
  loadFailedMessage: string;
  /** 選んだ後の処理の間など、選ばせないとき */
  disabled?: boolean;
}>(), { disabled: false });
const emit = defineEmits<{ (e: "pick", id: string): void }>();
const { t } = useTranslation();

const searchQuery = ref("");
const items = ref<EditorSourceItem[]>([]);
const next = ref<string | undefined>();
const truncated = ref(false);
const loading = ref(false);
const error = ref("");
let requestToken = 0;
let loaded = false;
const isComposing = ref(false);
let searchTimer: ReturnType<typeof setTimeout> | undefined;

async function loadItems(options: { q?: string; cursor?: string; append?: boolean } = {}): Promise<void> {
  const token = ++requestToken;
  loading.value = true;
  error.value = "";
  if (!options.append) {
    items.value = [];
    next.value = undefined;
    truncated.value = false;
  }
  try {
    const result = await props.source.list({ q: options.q, cursor: options.cursor });
    if (token !== requestToken) return;
    items.value = options.append ? [...items.value, ...result.items] : result.items;
    next.value = result.next;
    truncated.value = result.truncated === true;
  } catch {
    if (token !== requestToken) return;
    error.value = props.loadFailedMessage;
  } finally {
    if (token === requestToken) loading.value = false;
  }
}

function loadMore(): void {
  if (next.value && !loading.value) {
    void loadItems({ q: searchQuery.value, cursor: next.value, append: true });
  }
}

function scheduleSearch(): void {
  if (isComposing.value) return;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    void loadItems({ q: searchQuery.value });
  }, 250);
}

function onCompositionEnd(): void {
  isComposing.value = false;
  scheduleSearch();
}

function onThumbnailError(event: Event): void {
  const image = event.currentTarget;
  if (image instanceof HTMLImageElement && image.dataset.fallback !== "true") {
    image.dataset.fallback = "true";
    image.src = noImage;
  }
}

function retry(): void {
  if (items.value.length > 0 && next.value) loadMore();
  else void loadItems({ q: searchQuery.value });
}

// 開いた直後には読まない。見えるようになった最初の 1 回だけ読む
watch(
  () => props.active,
  (active) => {
    if (!active || loaded) return;
    loaded = true;
    void loadItems({ q: "" });
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  requestToken += 1;
  if (searchTimer) clearTimeout(searchTimer);
});
</script>

<style scoped>
.pick-cell {
  width: 108px;
  padding: 4px;
  text-align: center;
}
.pick-thumb {
  max-width: 96px;
  max-height: 64px;
  width: auto;
  height: auto;
  object-fit: contain;
}
.pick-grid {
  max-height: 50vh;
  overflow-y: auto;
}
</style>
