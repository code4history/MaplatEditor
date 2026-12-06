<template>
  <div
    role="button"
    tabindex="0"
    class="resource-master-row"
    :class="rowClass"
    :data-resource-uid="item.uid"
    :aria-current="item.selected ? 'true' : undefined"
    :aria-disabled="isDisabled ? 'true' : undefined"
    :title="isDisabled && item.disabledReason ? item.disabledReason : undefined"
    @click="onActivate"
    @keydown.enter.prevent="onActivate"
    @keydown.space.prevent="onActivate"
    @contextmenu.prevent="onContextMenu"
  >
    <span class="resource-master-row__thumb">
      <img v-if="item.thumbnailUrl && !thumbBroken" :src="item.thumbnailUrl" loading="lazy" :alt="item.title" @error="thumbBroken = true">
      <span v-else class="resource-master-row__placeholder"><i class="bi bi-image" aria-hidden="true"></i></span>
    </span>
    <span class="min-w-0 flex-grow-1">
      <span class="resource-item__title d-block text-truncate">{{ item.title }}</span>
      <small v-if="item.slug" class="resource-item__slug d-block text-truncate">{{ item.slug }}</small>
      <small v-for="meta in item.metadata" :key="meta" class="resource-item__meta d-block text-truncate">{{ meta }}</small>
      <ContextHelp v-if="isDisabled && item.disabledReason" :text="item.disabledReason" :ariaLabel="helpAriaLabel" data-testid="resource-disabled-reason" @click.stop @keydown.stop />
    </span>
    <span v-if="item.hasDraft && draftLabel" class="badge bg-warning text-dark" data-resource-draft-badge :data-testid="draftBadgeTestId">{{ draftLabel }}</span>
    <span v-for="badge in item.badges" :key="badge.key" class="badge" :class="resourceBadgeClass(badge.tone)" :data-testid="`resource-badge-${badge.key}`">{{ badge.label }}</span>
    <slot name="extra"></slot>
    <ResourceActionMenu v-if="showActionMenu" ref="menuRef" :actions="actions" @select="(key) => emit('action', key, item)" />
  </div>
</template>

<script setup lang="ts">
import ContextHelp from "../editor-ui/ContextHelp.vue";
import { computed, ref } from "vue";
import { useTranslation } from "i18next-vue";
import ResourceActionMenu from "./ResourceActionMenu.vue";
import { buildResourceListActions } from "./buildResourceListActions";
import { resourceBadgeClass, type ResourceListAction, type ResourceListItemViewModel, type ResourceListKind } from "./resourceListTypes";

const props = withDefaults(defineProps<{
  item: ResourceListItemViewModel;
  kind: ResourceListKind;
  // selector variant では使用しないため optional。master variant では必須
  draftLabel?: string;
  draftBadgeTestId?: string;
  // variant: 'master' (default) = master-detail 用。action menu 表示、.selected で選択中表示
  //          'selector' = Master-Selection 用。action menu 非表示、disabled で追加不可表示
  variant?: "master" | "selector";
  // selector variant 専用: 行がクリック不可（previewDisabled 等）の場合 true
  disabled?: boolean;
  // view model の capability の後ろに足す操作（ホストが差し出したときだけ出る操作など）
  extraActions?: ResourceListAction[];
}>(), { variant: "master", disabled: false, draftLabel: "", draftBadgeTestId: undefined, extraActions: () => [] });
const emit = defineEmits<{ select: [uid: string]; action: [key: string, item: ResourceListItemViewModel] }>();

const { t } = useTranslation();
const menuRef = ref<InstanceType<typeof ResourceActionMenu> | null>(null);
const thumbBroken = ref(false); // 壊れた thumbnail(file:// 欠損等)は placeholder へフォールバック
const isDisabled = computed(() => props.variant === "selector" && props.disabled);
const showActionMenu = computed(() => props.variant === "master");
// 使えない理由の ? の読み上げ名。title が空でも「」のような空の括弧にしないため、
// 行に出ている識別子（slug）で名乗る。識別子も無ければ括弧ごと出さない文にする
const helpAriaLabel = computed(() => {
  const name = props.item.title.trim() || props.item.slug.trim();
  return name ? t("editor_ui.unavailable_reason", { name }) : t("editor_ui.unavailable_reason_unnamed");
});
const actions = computed(() => [...buildResourceListActions(props.kind, props.item), ...props.extraActions]);
// .active → .selected rename（Bootstrap 競合回避）。
// selector variant では added（selected=true）を青で表示。disabled は追加不可。
// 優先順位: selected（added）が最優先（追加済みかつ previewDisabled の場合、追加済みが意味を持つ）
const rowClass = computed(() => {
  const classes: Record<string, boolean> = {};
  if (props.item.selected) classes["selected"] = true;
  if (isDisabled.value && !props.item.selected) classes["disabled"] = true;
  return classes;
});
function onActivate(): void {
  if (isDisabled.value || props.item.selected) return;
  emit("select", props.item.uid);
}
function onContextMenu(event: MouseEvent): void {
  if (isDisabled.value) return;
  menuRef.value?.openAt(event.clientX, event.clientY);
}
</script>

<style scoped>
/* 行の見た目は resource-list.scss（global 正本）へ集約。scoped CSS は全廃（C1 対応） */
.min-w-0 { min-width: 0; }
</style>
