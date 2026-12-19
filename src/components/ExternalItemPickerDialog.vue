<template>
  <!-- プラグインの選び元から 1 件を選ぶ画面。一覧は ExternalItemBrowser と共通。
       題は、呼び出し側が渡す選び元の名前（宣言の題を今の言語にした文）をそのまま使う -->
  <div
    data-testid="external-item-picker-dialog"
    class="modal show d-block external-item-picker"
    tabindex="-1"
    @click.self="onClose"
  >
    <div class="modal-dialog modal-lg">
      <div class="modal-content">
        <div class="modal-header">
          <h5 class="modal-title">{{ title }}</h5>
          <button type="button" class="btn-close" :aria-label="t('assetlist.cancel')" @click="onClose"></button>
        </div>
        <div class="modal-body">
          <ExternalItemBrowser
            :source="source"
            :active="true"
            :search-placeholder="searchPlaceholder"
            :load-failed-message="loadFailedMessage"
            @pick="onPick"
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
import { onBeforeUnmount, onMounted } from "vue";
import { useTranslation } from "i18next-vue";
import type { SourceListPort } from "../composables/usePluginSources";
import ExternalItemBrowser from "./ExternalItemBrowser.vue";

defineProps<{
  title: string;
  source: SourceListPort;
  searchPlaceholder: string;
  loadFailedMessage: string;
}>();
const emit = defineEmits<{
  (e: "pick", id: string): void;
  (e: "close"): void;
}>();
const { t } = useTranslation();

// 連打で 2 回選ばない。選ぶか閉じるかのどちらか 1 回だけ
let done = false;

function onPick(id: string): void {
  if (done) return;
  done = true;
  emit("pick", id);
}

function onClose(): void {
  if (done) return;
  done = true;
  emit("close");
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  // window の listener なので、伝播を止めても他の window の listener には効かない（止めない）。呼び出し元の IIIF から取り込む画面は
  // Escape で閉じないので、ここで閉じるのは選ぶ画面だけ
  if (event.key === "Escape") onClose();
}

onMounted(() => window.addEventListener("keydown", onKeyDown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeyDown));
</script>

<style scoped>
.external-item-picker {
  background: rgba(0, 0, 0, 0.4);
}
</style>
