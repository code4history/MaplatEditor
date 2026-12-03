<template>
  <div
    v-if="visible"
    data-testid="map-image-picker-dialog"
    class="modal show d-block map-image-picker"
    tabindex="-1"
    @click.self="onClose"
  >
    <div class="modal-dialog modal-lg">
      <div class="modal-content">
        <div class="modal-header">
          <h5 class="modal-title">{{ t("mapedit.picker.title") }}</h5>
          <button type="button" class="btn-close" :aria-label="t('assetlist.cancel')" @click="onClose"></button>
        </div>
        <div class="modal-body">
          <ul class="nav nav-tabs mb-3">
            <li class="nav-item">
              <button
                type="button"
                class="nav-link"
                :class="{ active: activeTab === 'local' }"
                @click="activeTab = 'local'"
              >
                {{ t("mapedit.picker.tab_local") }}
              </button>
            </li>
            <li class="nav-item">
              <button
                type="button"
                class="nav-link"
                :class="{ active: activeTab === 'external' }"
                @click="openExternalTab"
              >
                {{ source.label }}
              </button>
            </li>
          </ul>

          <div v-if="activeTab === 'local'" class="text-center py-3">
            <div class="d-flex justify-content-center align-items-center gap-2">
              <button type="button" class="btn btn-primary" @click="pickLocal">
                {{ t("mapedit.picker.local_button") }}
              </button>
              <ContextHelp
                :text="t('mapedit.picker.local_description')"
                :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.picker.tab_local') })"
              />
            </div>
          </div>

          <div v-else>
            <input
              v-model="searchQuery"
              type="text"
              class="form-control mb-2"
              :placeholder="t('mapedit.picker.search_placeholder')"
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
                :title="item.title"
                @click="pickExternal(item.id)"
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
              :items="[{ key: 'map-images-load', severity: 'danger', message: error }]"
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
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline-secondary" @click="onClose">
            {{ t("assetlist.cancel") }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount } from "vue";
import { useTranslation } from "i18next-vue";
import type { MapImageExternalItem, MapImageExternalSource } from "../electron";
import noImage from "../assets/img/no_image.png";
import ContextHelp from "./editor-ui/ContextHelp.vue";
import DiagnosticFeedback from "./editor-ui/DiagnosticFeedback.vue";
import ResourceResultStatus from "./resource-list/ResourceResultStatus.vue";

const props = defineProps<{ visible: boolean; source: MapImageExternalSource }>();
const emit = defineEmits<{
  (e: "local"): void;
  (e: "external", id: string): void;
  (e: "close"): void;
}>();
const { t } = useTranslation();

const activeTab = ref<"local" | "external">("local");
const searchQuery = ref("");
const items = ref<MapImageExternalItem[]>([]);
const next = ref<string | undefined>();
const truncated = ref(false);
const loading = ref(false);
const error = ref("");
let requestToken = 0;
let picked = false;
const externalLoaded = ref(false);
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
    error.value = t("mapedit.picker.load_failed");
  } finally {
    if (token === requestToken) loading.value = false;
  }
}

function loadMore(): void {
  if (next.value && !loading.value) {
    void loadItems({ q: searchQuery.value, cursor: next.value, append: true });
  }
}

function openExternalTab(): void {
  activeTab.value = "external";
  if (!externalLoaded.value) {
    externalLoaded.value = true;
    void loadItems({ q: "" });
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

function closeOnce(): void {
  if (picked) return;
  picked = true;
  emit("close");
}

function onClose(): void {
  closeOnce();
}

function pickLocal(): void {
  if (picked) return;
  picked = true;
  emit("local");
  emit("close");
}

function pickExternal(id: string): void {
  if (picked) return;
  picked = true;
  emit("external", id);
  emit("close");
}

watch(
  () => props.visible,
  (visible) => {
    if (!visible) return;
    requestToken += 1;
    picked = false;
    activeTab.value = "local";
    searchQuery.value = "";
    items.value = [];
    next.value = undefined;
    truncated.value = false;
    loading.value = false;
    error.value = "";
    externalLoaded.value = false;
    isComposing.value = false;
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = undefined;
  },
  { immediate: true },
);

function onKeyDown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape" && props.visible) onClose();
}

onMounted(() => window.addEventListener("keydown", onKeyDown));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeyDown);
  if (searchTimer) clearTimeout(searchTimer);
});
</script>

<style scoped>
.map-image-picker {
  background: rgba(0, 0, 0, 0.4);
}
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
