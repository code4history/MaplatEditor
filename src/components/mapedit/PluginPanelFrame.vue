<template>
  <aside
    ref="rootRef"
    class="plugin-panel-frame d-flex flex-column bg-white border rounded overflow-hidden"
    data-testid="plugin-panel-frame"
    :data-state="state"
    :aria-label="title"
    @keydown="onKeydown"
    @focusin="focusInside = true"
    @focusout="onFocusOut"
  >
    <!-- パネル（v2）の枠。見出し・提供元・閉じる・失敗の理由と再試行は Editor 側。
         本文の iframe は通信部品（panelChannel）が作って容器に入れる。この部品は容器を
         用意して親に知らせるだけで、iframe を作りも消しもしない。非モーダルで、
         Escape で閉じ・キーボードで地図へ戻れる（ui-grammar の枠の規則【提案・未決】）。 -->
    <header class="plugin-panel-frame__header d-flex align-items-center gap-2 px-2 py-1 border-bottom flex-shrink-0">
      <strong class="plugin-panel-frame__title text-truncate">{{ title }}</strong>
      <span class="plugin-panel-frame__meta small text-body-secondary text-truncate text-nowrap">
        {{ t("plugin_panel.provider", { name: provider }) }}
      </span>
      <button
        ref="closeRef"
        type="button"
        class="btn btn-sm btn-outline-secondary ms-auto flex-shrink-0"
        data-editor-action="plugin-panel-close"
        data-testid="plugin-panel-close"
        @click="emit('close')"
      >
        {{ t("common.close") }}
      </button>
    </header>
    <div v-if="state === 'failed'" class="plugin-panel-frame__failure p-2" data-testid="plugin-panel-failure">
      <!-- 通信の失敗は operation の診断で出し、再試行を枠の中に残す（ui-grammar §3.1） -->
      <DiagnosticFeedback
        scope="operation"
        :items="[{ key: 'panel-failure', severity: 'danger', message: failureText }]"
      />
      <button
        ref="retryRef"
        type="button"
        class="btn btn-sm btn-outline-secondary mt-2"
        data-editor-action="plugin-panel-retry"
        data-testid="plugin-panel-retry"
        @click="emit('retry')"
      >
        {{ t("resource_list.retry") }}
      </button>
    </div>
    <div
      v-else
      ref="bodyRef"
      class="plugin-panel-frame__body d-flex flex-column flex-grow-1"
      :data-state="state"
    >
      <p
        v-if="state === 'preparing'"
        class="plugin-panel-frame__preparing small text-body-secondary px-2 py-1 mb-0 flex-shrink-0"
        data-testid="plugin-panel-preparing"
      >
        {{ t("plugin_panel.preparing") }}
      </p>
      <!-- 通信部品が iframe を入れる容器 -->
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import DiagnosticFeedback from "../editor-ui/DiagnosticFeedback.vue";
import { PANEL_FAILURE_DISPLAY_KEY, type PanelSessionFailure } from "../../plugins/panelSession";

const props = defineProps<{
  /** preparing（準備中）・shown（表示中）・failed（失敗） */
  state: "preparing" | "shown" | "failed";
  /** 題（宣言の title を今の言語で解決したもの） */
  title: string;
  /** 提供元（manifest.name を今の言語で解決したもの） */
  provider: string;
  /** 失敗時だけ固定の理由（符号。表示はこの部品が文言へ写す） */
  failure: PanelSessionFailure | null;
}>();

const emit = defineEmits<{
  close: [];
  retry: [];
  /** 枠が容器を用意した・片付けた */
  container: [element: HTMLElement | null];
}>();

const { t } = useTranslation();

/** 失敗の理由を既存の文言へ写す（写しは panelSession の表と共通。自由文は表示も記録もしない） */
const failureText = computed(() =>
  props.failure === null ? "" : t(`plugin_panel.${PANEL_FAILURE_DISPLAY_KEY[props.failure]}`),
);

const closeRef = ref<HTMLButtonElement | null>(null);
const retryRef = ref<HTMLButtonElement | null>(null);
const rootRef = ref<HTMLElement | null>(null);
const bodyRef = ref<HTMLDivElement | null>(null);
let observer: MutationObserver | null = null;
/** 焦点が枠の中にあるか。地図など別の場所にある焦点は奪わない */
const focusInside = ref(false);

const insideRoot = (node: Node | null): boolean => {
  const root = rootRef.value;
  return root !== null && node !== null && root.contains(node);
};

const onFocusOut = (event: FocusEvent): void => {
  const next = event.relatedTarget;
  if (next === null) {
    // 移り先が決まらない（文書の再読込・枠内の要素の削除・blur）でも、枠が担っていたと
    // 決めつけない。今の焦点を見て決める: body に落ちただけなら枠が持っていた可能性が
    // 残るので保ち、枠の外の要素が焦点を持っていれば手放す
    const active = document.activeElement;
    if (active !== document.body && !insideRoot(active)) {
      focusInside.value = false;
    }
    return;
  }
  if (next instanceof Node && rootRef.value?.contains(next)) return;
  focusInside.value = false;
};

// 枠内の要素が消えて焦点を失したときの行き先（設計 §3.2）。失敗時は再試行へ、
// 再試行・再準備の時は閉じるへ移す。焦点が枠の外の要素にあるときは何もしない
watch(
  () => props.state,
  (state) => {
    if (!focusInside.value) return;
    // 移す前に今の焦点を確かめる: 枠の外の要素が持っているときは奪わない
    //（body に落ちているとき・枠の中のときだけ移す）
    const active = document.activeElement;
    if (active !== document.body && !insideRoot(active)) return;
    if (state === "failed") {
      retryRef.value?.focus();
    } else if (state === "preparing") {
      closeRef.value?.focus();
    }
  },
  { flush: "post" },
);

/** 通信部品が入れた iframe に題を付ける（本文の lang は SDK が init に従わせる） */
function decorate(frame: Element): void {
  frame.setAttribute("title", props.title);
}

watch(
  bodyRef,
  (body, previous) => {
    observer?.disconnect();
    observer = null;
    if (previous !== null) emit("container", null);
    if (body === null) return;
    for (const child of Array.from(body.children)) {
      if (child instanceof HTMLIFrameElement) decorate(child);
    }
    observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const added of record.addedNodes) {
          if (added instanceof HTMLIFrameElement) decorate(added);
        }
      }
    });
    observer.observe(body, { childList: true });
    emit("container", body);
  },
  { flush: "post" },
);

// 題が替わったら（言語の変更・登録の交代）付いた iframe の題も引き直す
watch(
  () => props.title,
  () => {
    const body = bodyRef.value;
    if (!body) return;
    for (const child of Array.from(body.children)) {
      if (child instanceof HTMLIFrameElement) decorate(child);
    }
  },
);

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
});

/** 枠の中での Escape は閉じ（本文の中の Escape は本文 SDK が close を知らせる） */
function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    emit("close");
  }
}

function focusClose(): void {
  closeRef.value?.focus();
}

defineExpose({ focusClose });
</script>

<style scoped>
.plugin-panel-frame {
  min-width: 0;
  min-height: 0;
}

.plugin-panel-frame__title {
  flex: 1 1 auto;
  min-width: 0;
}

.plugin-panel-frame__meta {
  flex: 0 1 auto;
}

.plugin-panel-frame__body {
  min-width: 0;
  min-height: 0;
}

/* 本文の iframe は通信部品（panelChannel）が document.createElement で作って容器に
   入れるため、この部品の掃引属性（data-v-*）を持たない。:deep() で届かせる */
.plugin-panel-frame__body > :deep(iframe) {
  flex: 1 1 0;
  width: 100%;
  min-height: 0;
  border: 0;
  display: block;
}

/* mounted までは寸法を保ったまま隠し、焦点も当てられないようにする */
.plugin-panel-frame__body[data-state="preparing"] > :deep(iframe) {
  visibility: hidden;
}
</style>
