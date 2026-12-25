<template>
  <!-- パネル（v2）の選択部品。地図の編集の画面の常設ヘッダーの #actions の末尾に置く。
       候補の開閉とキーボード移動はこの部品の中で済ませ、有効な行だけ select(name) を出す。
       公開する focusTrigger() は通常の終了の後に起動ボタンへ戻すための口。 -->
  <div ref="rootRef" class="plugin-panel-chooser" @focusout="onFocusOut">
    <button
      ref="triggerRef"
      type="button"
      class="btn btn-sm btn-outline-primary plugin-panel-chooser__trigger"
      data-editor-action="plugin-panel"
      data-testid="plugin-panel-trigger"
      :disabled="disabled"
      :aria-expanded="open"
      aria-haspopup="menu"
      @click="onTriggerClick"
      @keydown="onKeydown"
    >
      {{ t("plugin_panel.choose") }}
    </button>
    <ul
      v-if="open"
      ref="menuRef"
      class="plugin-panel-chooser__menu"
      role="menu"
      data-testid="plugin-panel-menu"
      @keydown="onKeydown"
    >
      <li
        v-for="row in rows"
        :key="row.name"
        role="none"
        class="plugin-panel-chooser__item"
      >
        <button
          type="button"
          role="menuitem"
          class="plugin-panel-chooser__option"
          data-testid="plugin-panel-row"
          :disabled="row.disabledReason !== null"
          @click="onRowSelect(row)"
        >
          <span class="plugin-panel-chooser__title text-truncate d-block">{{ row.title }}</span>
          <span class="plugin-panel-chooser__meta small text-body-secondary text-truncate d-block">
            {{ t("plugin_panel.provider", { name: row.provider }) }}
          </span>
          <span
            v-if="row.identity !== null"
            class="plugin-panel-chooser__meta small text-body-secondary text-truncate d-block"
          >
            {{ row.identity }}
          </span>
        </button>
        <!-- 押せない理由は右の i で読める（赤字にしない。ui-grammar §2.1・§8 U4） -->
        <ContextHelp
          v-if="row.disabledReason !== null"
          class="plugin-panel-chooser__reason"
          data-testid="plugin-panel-row-reason"
          :text="reasonText(row)"
          :ariaLabel="reasonLabel(row)"
        />
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { useTranslation } from "i18next-vue";
import ContextHelp from "../editor-ui/ContextHelp.vue";
import type { PluginPanelRowView } from "../../composables/usePluginPanels";

withDefaults(
  defineProps<{
    /** 表示する行（同期列挙。非表示の行は含まない） */
    rows: readonly PluginPanelRowView[];
    /** 選択中の安定名。閉じていれば null */
    selectedName: string | null;
    /** ヘッダーの操作と同じ停止条件（保存中など） */
    disabled?: boolean;
  }>(),
  { disabled: false },
);

const emit = defineEmits<{ select: [name: string] }>();

const { t } = useTranslation();

/** 押せない理由の文。理由だけを書く（行の表示名で包むのは読み上げの名前の側） */
function reasonText(row: PluginPanelRowView): string {
  if (row.disabledReason === "invalid_asset") return t("plugin_panel.invalid_asset");
  if (row.disabledReason === "point_count_denied") return t("plugin_panel.point_count_denied");
  return "";
}

/** 読み上げの名前。何の押せない理由かを行の表示名で示す（ui-grammar §2.1） */
function reasonLabel(row: PluginPanelRowView): string {
  return t("editor_ui.unavailable_reason", { name: row.title });
}

const open = ref(false);
const rootRef = ref<HTMLDivElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);
const menuRef = ref<HTMLUListElement | null>(null);

function selectableButtons(): HTMLButtonElement[] {
  return Array.from(menuRef.value?.querySelectorAll<HTMLButtonElement>('[data-testid="plugin-panel-row"]') ?? [])
    .filter((button) => !button.disabled);
}

function closeMenu(focusTrigger: boolean): void {
  open.value = false;
  if (focusTrigger) triggerRef.value?.focus();
}

function openMenu(): void {
  open.value = true;
  // 開いたら押せる行の先頭へ焦点を移す（押せる行が無いときは入口に留まる）
  void nextTick(() => {
    if (!open.value) return;
    selectableButtons()[0]?.focus();
  });
}

function onTriggerClick(): void {
  if (open.value) closeMenu(false);
  else openMenu();
}

function onRowSelect(row: PluginPanelRowView): void {
  if (row.disabledReason !== null) return;
  closeMenu(false);
  emit("select", row.name);
}

function onKeydown(event: KeyboardEvent): void {
  // IME の変換中の Enter は開き直しも選びもしない（keyCode 229 の既定の作動も止める）
  if (event.isComposing || event.keyCode === 229) {
    if (event.key === "Enter") event.preventDefault();
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    closeMenu(true);
    return;
  }
  if (!open.value || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
  event.preventDefault();
  const buttons = selectableButtons();
  if (buttons.length === 0) return;
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const delta = event.key === "ArrowDown" ? 1 : -1;
  buttons[(index + delta + buttons.length) % buttons.length].focus();
}

function onFocusOut(event: FocusEvent): void {
  if (!open.value) return;
  // 焦点がこの部品の外へ出たら候補は閉じる（Tab や iframe への移動を妨げない）
  const root = rootRef.value;
  const related = event.relatedTarget;
  if (related === null || !root?.contains(related as Node)) closeMenu(false);
}

/** 候補の外側を押したときも閉じる（capture で先に受ける。押した所が焦点を
    受け取らない種類の要素でも閉じるように、focusout だけには頼らない） */
function onDocumentPointerDown(event: PointerEvent): void {
  if (!open.value) return;
  const root = rootRef.value;
  const target = event.target;
  if (root !== null && target instanceof Node && !root.contains(target)) closeMenu(false);
}

onMounted(() => {
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
});

function focusTrigger(): void {
  triggerRef.value?.focus();
}

defineExpose({ focusTrigger });
</script>

<style scoped>
.plugin-panel-chooser {
  position: relative;
  display: inline-flex;
  min-width: 0;
}

.plugin-panel-chooser__trigger {
  white-space: normal;
  text-align: start;
}

.plugin-panel-chooser__menu {
  position: absolute;
  top: 100%;
  right: 0;
  z-index: var(--editor-ui-z-plugin-panel-menu, 1030);
  display: block;
  min-width: 16rem;
  max-height: 15rem;
  overflow-y: auto;
  margin: 0.25rem 0 0;
  padding: 0.25rem 0;
  list-style: none;
  background: #fff;
  border: 1px solid var(--bs-border-color);
  border-radius: var(--bs-border-radius, 0.375rem);
  box-shadow: 0 0.5rem 1rem rgba(0, 0, 0, 0.15);
}

.plugin-panel-chooser__item {
  display: flex;
  align-items: center;
  gap: 0.125rem;
  padding: 0 0.5rem;
}

.plugin-panel-chooser__option {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  padding: 0.375rem 0.5rem;
  text-align: start;
  background: none;
  border: 0;
}

.plugin-panel-chooser__title {
  font-weight: 600;
}

.plugin-panel-chooser__meta {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.plugin-panel-chooser__reason {
  flex: 0 0 auto;
}
</style>