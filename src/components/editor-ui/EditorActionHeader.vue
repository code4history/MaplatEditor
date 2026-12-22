<template>
  <header class="editor-action-header bg-white border-bottom px-3 py-2">
    <div class="editor-action-header__identity">
      <button
        v-if="backVisible"
        type="button"
        class="btn btn-sm btn-link text-decoration-none px-0"
        data-editor-action="back"
        data-testid="editor-back"
        @click="emit('back')"
      >
        <i class="bi bi-chevron-left" aria-hidden="true"></i>
        {{ t("editor_ui.back") }}
      </button>
      <!-- タイトル空のフォールバックは全エディタ共通でここに一元化(slug 代用はしない) -->
      <!-- 題は通常は Tab の停止を持たない。パネルの入口が消えた時だけ、MapEdit から -->
      <!-- focusTitle() を呼ばれて一時的に tabindex="-1" を受け持ち、blur で戻す。 -->
      <strong ref="titleRef" class="text-truncate">{{ title || t("editor_ui.untitled") }}</strong>
      <span
        class="small text-nowrap"
        :class="saveStateMeta.className"
        data-testid="editor-save-state"
        role="status"
      >
        {{ t(saveStateMeta.key) }}
      </span>
      <button
        v-if="discardDraftVisible"
        type="button"
        class="btn btn-sm btn-link text-danger text-decoration-none p-0"
        data-editor-action="discard-draft"
        data-testid="editor-discard-draft"
        :disabled="saving || actionsDisabled"
        @click="emit('discard-draft')"
      >
        {{ t("editor_ui.discard_draft") }}
      </button>
    </div>

    <div class="editor-action-header__actions">
      <select
        :value="activeLang"
        class="form-select form-select-sm editor-action-header__language"
        data-editor-action="language"
        data-testid="editor-language"
        :aria-label="t('common.language')"
        :disabled="saving || actionsDisabled"
        @change="emit('update:activeLang', ($event.target as HTMLSelectElement).value as LangCode)"
      >
        <option v-for="language in languageOptions" :key="language.code" :value="language.code">
          {{ language.nativeName }}
        </option>
      </select>
      <button
        type="button"
        class="btn btn-sm btn-outline-secondary"
        data-editor-action="undo"
        data-testid="editor-undo"
        :disabled="saving || actionsDisabled || !canUndo"
        :title="t('menu.undo')"
        @click="emit('undo')"
      >
        <i class="bi bi-arrow-counterclockwise" aria-hidden="true"></i>
        <span class="visually-hidden">{{ t("menu.undo") }}</span>
      </button>
      <button
        type="button"
        class="btn btn-sm btn-outline-secondary"
        data-editor-action="redo"
        data-testid="editor-redo"
        :disabled="saving || actionsDisabled || !canRedo"
        :title="t('menu.redo')"
        @click="emit('redo')"
      >
        <i class="bi bi-arrow-clockwise" aria-hidden="true"></i>
        <span class="visually-hidden">{{ t("menu.redo") }}</span>
      </button>
      <slot name="actions" :disabled="saving || actionsDisabled"></slot>
      <button
        v-if="saveVisible"
        type="button"
        class="btn btn-sm btn-primary"
        data-editor-action="save"
        data-testid="editor-save"
        :disabled="saving || actionsDisabled || saveDisabled"
        @click="emit('save')"
      >
        <span v-if="saving" class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>
        {{ t("common.save") }}
      </button>
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useTranslation } from "i18next-vue";
import type { LangCode } from "../../utils/editorLanguages";
import {
  EDITOR_SAVE_STATE_META,
  type EditorSaveState,
} from "./editorUiTypes";

interface LanguageOption {
  code: LangCode;
  nativeName: string;
}

const props = withDefaults(defineProps<{
  title: string;
  saveState: EditorSaveState;
  activeLang: LangCode;
  languageOptions: readonly LanguageOption[];
  canUndo: boolean;
  canRedo: boolean;
  saveDisabled?: boolean;
  saving?: boolean;
  actionsDisabled?: boolean;
  saveVisible?: boolean;
  backVisible?: boolean;
  discardDraftVisible?: boolean;
}>(), {
  saveDisabled: false,
  saving: false,
  actionsDisabled: false,
  saveVisible: true,
  backVisible: true,
  discardDraftVisible: false,
});

const emit = defineEmits<{
  "back": [];
  "update:activeLang": [value: LangCode];
  "undo": [];
  "redo": [];
  "save": [];
  "discard-draft": [];
}>();

const { t } = useTranslation();
const saveStateMeta = computed(() => EDITOR_SAVE_STATE_META[props.saveState]);

// 題（通常は Tab の停止を持たない）。呼ばれたときだけ一時的に tabindex を付ける
const titleRef = ref<HTMLElement | null>(null);

/**
 * 画面の見出しへの移動。 tabIndex を付けて (Esc や Tab で抜けられる)
 * 移動先に据える。blur で tabindex は外す（通常時に Tab の停止に据えない・ほかの画面に付けない）。
 * この呼び出しを許すのは MapEdit だけ（パネルの入口が消えた時の移動先として）。
 */
function focusTitle(): void {
  const el = titleRef.value;
  if (!el) return;
  el.tabIndex = -1;
  el.focus();
  const restore = () => {
    el.removeAttribute("tabindex");
    el.removeEventListener("blur", restore);
  };
  el.addEventListener("blur", restore);
}

defineExpose({ focusTitle });
</script>

<style scoped>
.editor-action-header {
  position: sticky;
  top: 0;
  z-index: var(--editor-ui-z-action-header);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  min-width: 0;
}

.editor-action-header__identity,
.editor-action-header__actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}

.editor-action-header__identity {
  flex: 1 1 auto;
}

.editor-action-header__actions {
  flex: 0 0 auto;
}

.editor-action-header__language {
  width: auto;
  min-width: 7.5rem;
}
</style>
