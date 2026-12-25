<template>
  <!-- 外側は、自分の幅を測る入れ物（container query）。狭い幅では、左右の 2 列を縦の 1 列にする -->
  <div class="resource-selector-host">
  <div class="resource-selector">
    <div class="source-pane">
      <slot name="list" />
    </div>
    <div class="selected-pane">
      <slot name="selected" :items="selected" :move="emitMove" :remove="emitRemove">
        <h5>{{ selectedHeading }}</h5>
        <ResourceEmptyState v-if="selected.length === 0" icon-class="bi bi-list" :message="emptyText" />
        <div v-else class="selected-list">
          <div
            v-for="(item, index) in selected"
            :key="selectedKey(item, index)"
            class="selected-source border rounded p-2 mb-2"
          >
            <div class="d-flex align-items-center justify-content-between gap-2">
              <div class="min-width-0">
                <slot name="selected-title" :item="item" :index="index">
                  <div class="fw-bold">{{ itemLabel(item) }}</div>
                </slot>
              </div>
              <div class="btn-group btn-group-sm">
                <button type="button" class="btn btn-outline-secondary" :disabled="index === 0" @click="emitMove(index, -1)">↑</button>
                <button type="button" class="btn btn-outline-secondary" :disabled="index === selected.length - 1" @click="emitMove(index, 1)">↓</button>
                <button type="button" class="btn btn-outline-secondary" @click="emitRemove(index)">×</button>
              </div>
            </div>
            <slot name="selected-detail" :item="item" :index="index" />
          </div>
        </div>
      </slot>
    </div>
  </div>
  </div>
</template>

<script setup lang="ts">
import ResourceEmptyState from "./resource-list/ResourceEmptyState.vue";
withDefaults(defineProps<{
  selected?: any[]
  selectedHeading?: string
  emptyText?: string
  selectedKey?: (item: any, index: number) => string | number
  itemLabel?: (item: any) => string
}>(), {
  selected: () => [],
  selectedHeading: '',
  emptyText: 'No items selected',
  selectedKey: (_item: any, index: number) => index,
  itemLabel: (item: any) => item.title ?? item.name ?? item.slug ?? item.mapID ?? '',
})

const emit = defineEmits<{
  move: [payload: { index: number; delta: number }]
  remove: [index: number]
}>()

function emitMove(index: number, delta: number): void {
  emit('move', { index, delta })
}

function emitRemove(index: number): void {
  emit('remove', index)
}
</script>

<style scoped>
.resource-selector-host {
  container-type: inline-size;
  height: 100%;
}
.resource-selector {
  display: grid;
  grid-template-columns: minmax(280px, 36%) 1fr;
  gap: 0;
  overflow: hidden;
  height: 100%;
}
.source-pane,
.selected-pane {
  min-height: 0;
  overflow: auto;
}
.source-pane {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--bs-border-color);
  padding-right: 1rem;
}
.selected-pane {
  padding-left: 1rem;
}
.min-width-0 {
  min-width: 0;
}
/* 狭い幅（左の一覧に 280 px を取ると、右のカードが 100 px ほどに潰れて縦に伸びる幅）では、縦の 1 列にする。
   上に追加の一覧（高さを抑えて中で送る）、下に選んだものを幅いっぱいで並べ、全体を 1 つの送りで読む */
@container (max-width: 719px) {
  .resource-selector-host {
    overflow-y: auto;
  }
  .resource-selector {
    grid-template-columns: minmax(0, 1fr);
    height: auto;
    overflow: visible;
  }
  .source-pane {
    max-height: min(45vh, 22rem);
    border-right: 0;
    border-bottom: 1px solid var(--bs-border-color);
    padding-right: 0;
    padding-bottom: 0.75rem;
    margin-bottom: 0.75rem;
  }
  .selected-pane {
    padding-left: 0;
    overflow: visible;
  }
}
</style>
