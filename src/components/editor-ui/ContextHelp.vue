<template>
  <button
    ref="triggerRef"
    type="button"
    class="btn btn-link p-0 context-help"
    data-editor-help
    :aria-label="ariaLabel"
    :title="fallbackTitle"
    @keydown.esc="onEscape"
  >
    <i class="bi bi-info-circle" aria-hidden="true"></i>
  </button>
</template>

<script setup lang="ts">
// v3: 同じ i アイコンは同じ挙動（人間決定 2026-07-14。形は 2026-12-05 の決定で ? から i へ）。
// Bootstrap Popover を trigger 'hover focus' で単一化し、title 有無で見た目の階層だけ変える。
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Popover } from "bootstrap";

const props = withDefaults(defineProps<{
  text: string;
  title?: string;
  placement?: "top" | "bottom" | "left" | "right";
  ariaLabel: string;
}>(), {
  placement: "top",
});

const triggerRef = ref<HTMLButtonElement | null>(null);
const fallbackTitle = ref<string>("");
let instance: Popover | null = null;
let popoverVisible = false;
// Escape は吹き出しが表示中のときだけ消費し、未表示なら親のモーダルへ通す。
const onEscape = (event: KeyboardEvent) => {
  if (!instance || !popoverVisible) return;
  event.stopPropagation();
  event.preventDefault();
  instance.hide();
};
const setPopoverContent = (content: { ".popover-body": string; ".popover-header": string }) => {
  // Bootstrap implements setContent at runtime, but its public Popover declaration omits the method.
  (instance as (Popover & { setContent: (content: Record<string, string>) => void }) | null)?.setContent(content);
};

onMounted(() => {
  const el = triggerRef.value;
  if (!el) return;
  try {
    instance = new Popover(el, {
      content: props.text,
      title: props.title ?? "",
      placement: props.placement,
      trigger: "hover focus",
      // フェードを使わない。フェード中の表示・非表示は完了処理を遷移の後へ回すが、dispose() はその
      // 予約を取り消さない。フェード中に画面が切り替わってこの部品が外れると、完了処理が dispose 済みの
      // インスタンス（_activeTrigger が null）で走り、Object.values(null) の例外がページに出る
      // （"Cannot convert undefined or null to object"）。animation: false なら完了処理は
      // show()/hide() の中で同期的に終わり、外れた後に走るものが残らない
      animation: false,
      // customClass は Bootstrap の型定義に未収録だが実行時に有効なオプション。
      customClass: "editor-ui-help-popover",
    } as ConstructorParameters<typeof Popover>[1]);
    el.addEventListener("shown.bs.popover", () => { popoverVisible = true; });
    el.addEventListener("hidden.bs.popover", () => { popoverVisible = false; });
  } catch (cause) {
    // 初期化失敗時は title 属性へフォールバック（表示欠落で操作を止めない）
    console.warn("ContextHelp init failed; falling back to title attribute", cause);
    fallbackTitle.value = props.text;
  }
});

watch(
  () => [props.text, props.title] as const,
  ([text, title]) => {
    if (!instance) fallbackTitle.value = text;
    setPopoverContent({ ".popover-body": text, ".popover-header": title ?? "" });
  },
);

onBeforeUnmount(() => {
  instance?.dispose();
  instance = null;
});
</script>

<style scoped>
.context-help {
  line-height: 1;
  vertical-align: baseline;
}
</style>
