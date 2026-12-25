<template>
  <!-- プラグインの選び元から 1 件を選ぶ画面。一覧は ExternalItemBrowser と共通。
       題は、呼び出し側が渡す選び元の名前（宣言の題を今の言語にした文）をそのまま使う -->
  <div
    ref="dialogRoot"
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
import { ref } from "vue";
import { useTranslation } from "i18next-vue";
import type { SourceListPort } from "../composables/usePluginSources";
import ExternalItemBrowser from "./ExternalItemBrowser.vue";
import { useModalDialog } from "../composables/useModalDialog";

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

// キーボードに対してモーダル（フォーカス・Tab・Esc・閉じたら戻る）は共通の部品。
// 手前の窓だけに Esc が届くので、呼び出し元の IIIF から取り込む画面は、この画面を閉じるまで Esc に反応しない
const dialogRoot = ref<HTMLElement | null>(null);
useModalDialog({ root: dialogRoot, onEscape: onClose });
</script>

<style scoped>
.external-item-picker {
  background: rgba(0, 0, 0, 0.4);
}
</style>
