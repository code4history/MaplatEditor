<template>
  <!-- Resource List の #secondary slot 用 Import button。
       MapList / PoiSourceList の toolbar に配置する共通部品 -->
  <button
    v-if="kind"
    type="button"
    class="btn btn-outline-secondary btn-sm"
    data-resource-import
    :disabled="disabled"
    @click="emit('import')"
  >
    {{ t(labelKey) }}
  </button>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useTranslation } from "i18next-vue";
import type { ResourceListKind } from "./resourceListTypes";

const props = withDefaults(
  defineProps<{
    kind?: ResourceListKind;
    /** 調べている間などは押せない（二重に開かない） */
    disabled?: boolean;
  }>(),
  { kind: undefined, disabled: false },
);

const emit = defineEmits<{
  import: [];
}>();

const { t } = useTranslation();

const labelKey = computed(() => {
  if (props.kind === "poi-source") return "resource_list.import_poi";
  if (props.kind === "map") return "resource_list.import_map";
  if (props.kind === "app") return "resource_list.import_app";
  return "";
});
</script>