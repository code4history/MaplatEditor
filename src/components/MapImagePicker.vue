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
                @click="activeTab = 'external'"
              >
                {{ source.label }}
              </button>
            </li>
          </ul>

          <div v-if="activeTab === 'local'" class="text-center py-3">
            <p>{{ t("mapedit.picker.local_description") }}</p>
            <button type="button" class="btn btn-primary" @click="pickLocal">
              {{ t("mapedit.picker.local_button") }}
            </button>
          </div>

          <div v-else>
            <input
              v-model="searchQuery"
              type="search"
              class="form-control mb-2"
              :placeholder="t('assetlist.search_placeholder')"
              @input="loadItems({ q: searchQuery })"
            />
            <div v-if="truncated" class="small text-muted mb-2">
              {{ t("mapedit.picker.truncated") }}
            </div>
            <div v-if="loading && items.length === 0" class="text-muted text-center py-3">
              {{ t("assetlist.loading") }}
            </div>
            <DiagnosticFeedback
              v-else-if="error"
              scope="section"
              :items="[{ key: 'map-images-load', severity: 'danger', message: error }]"
            />
            <ResourceResultStatus
              v-else-if="items.length === 0"
              state="empty"
              :total="0"
              :loaded="0"
            />
            <div v-else class="d-flex flex-wrap gap-2 pick-grid">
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
                />
                <span class="d-block small text-truncate">{{ item.title }}</span>
                <span v-if="item.publishable === false" class="d-block small text-warning-emphasis">
                  {{ t("mapedit.picker.not_publishable") }}
                </span>
              </button>
            </div>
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
    picked = false;
    activeTab.value = "local";
    searchQuery.value = "";
    void loadItems({ q: "" });
  },
  { immediate: true },
);

function onKeyDown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape" && props.visible) onClose();
}

onMounted(() => window.addEventListener("keydown", onKeyDown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeyDown));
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
