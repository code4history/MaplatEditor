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

          <ExternalItemBrowser
            v-show="activeTab === 'external'"
            :key="session"
            :source="source"
            :active="activeTab === 'external'"
            :search-placeholder="t('mapedit.picker.search_placeholder')"
            :load-failed-message="t('mapedit.picker.load_failed')"
            @pick="pickExternal"
          />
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
import type { MapImageExternalSource } from "../electron";
import ContextHelp from "./editor-ui/ContextHelp.vue";
import ExternalItemBrowser from "./ExternalItemBrowser.vue";

const props = defineProps<{ visible: boolean; source: MapImageExternalSource }>();
const emit = defineEmits<{
  (e: "local"): void;
  (e: "external", id: string): void;
  (e: "close"): void;
}>();
const { t } = useTranslation();

const activeTab = ref<"local" | "external">("local");
// 開くたびに一覧の部品を作り直す（前回の検索語・一覧を持ち越さない）
const session = ref(0);
let picked = false;

function openExternalTab(): void {
  activeTab.value = "external";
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
    session.value += 1;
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
});
</script>

<style scoped>
.map-image-picker {
  background: rgba(0, 0, 0, 0.4);
}
</style>
