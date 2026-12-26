<template>
  <!-- 絵は 72 × 72 px の枠に描き、box の大きさへ拡縮して見せる（輪・ピン・跳ねの高さが枠に収まる） -->
  <div class="icon-anim-preview" :style="{ width: `${box}px`, height: `${box}px` }" aria-hidden="true">
    <div class="icon-anim-stage" :style="{ transform: `scale(${box / STAGE})` }">
      <svg v-if="ring" class="icon-anim-ring" :width="STAGE" :height="STAGE" :viewBox="`0 0 ${STAGE} ${STAGE}`">
        <circle :cx="ANCHOR_X" :cy="ANCHOR_Y" :r="ring.radius" fill="none" :stroke="casingColor" :stroke-width="casingWidth" :opacity="ring.opacity" />
        <circle :cx="ANCHOR_X" :cy="ANCHOR_Y" :r="ring.radius" fill="none" :stroke="ringColor" :stroke-width="ringWidth" :opacity="ring.opacity" />
      </svg>
      <div v-if="frames" class="icon-anim-frames" :style="framesStyle">
        <span
          v-for="n in frames.count"
          :key="n"
          class="icon-anim-frame"
          :class="{ on: n - 1 === frames.current }"
        />
      </div>
      <div v-else class="icon-anim-pin" :style="pinStyle" />
    </div>
  </div>
</template>

<script setup lang="ts">
// 動きの見本（見た目だけ。読み上げには出さない）。動きの式は Core の iconAnimationPose、コマの四角は iconSpriteRect、
// 色・太さの定数は ICON_ANIMATION を使う。「動きを減らす」設定のときは止まった姿を出す。
import { computed } from "vue";
import {
  ICON_ANIMATION,
  iconAnimationPose,
  iconSpriteFits,
  iconSpriteRect,
  normalizeIconAnimation,
} from "@maplat/core/common";
import { useIconAnimationStep } from "../composables/useIconAnimationStep";
import type { ImageSize } from "../utils/iconAnimationEdit";

const props = withDefaults(
  defineProps<{
    /** 書く形の値（"pulse" や { type: "sprite", … }）。false・未指定は止まった絵 */
    value?: unknown;
    /** 動かす画像。無ければ既定のピン */
    src?: string | null;
    /** 画像の実際の大きさ（コマ送りで 1 コマを切り出すのに使う） */
    imageSize?: ImageSize | null;
    /** 並べ方の例だけを見せる（コマ送りの見出し用。画像を使わない） */
    abstractSprite?: boolean;
    box?: number;
  }>(),
  { value: undefined, src: null, imageSize: null, abstractSprite: false, box: 72 },
);

const { step, still } = useIconAnimationStep();

const DEFAULT_PIN = "icons/builtin/defaultpin.png";
const STAGE = 72;
const ANCHOR_X = STAGE / 2;
const ANCHOR_Y = 46;

const spec = computed(() => (props.value === undefined || props.value === false ? undefined : normalizeIconAnimation(props.value)));

const pose = computed(() => (spec.value ? iconAnimationPose(spec.value, step.value, still.value) : null));

const ring = computed(() => pose.value?.ring ?? null);
const ringColor = computed(() => (spec.value && spec.value.type === "ripple" ? spec.value.color : ICON_ANIMATION.ripple.defaultColor));
const ringWidth = ICON_ANIMATION.ripple.strokeWidth;
const casingColor = ICON_ANIMATION.ripple.casingColor;
const casingWidth = ICON_ANIMATION.ripple.casingWidth;

// コマの並べ方だけを示す見出し用（4 コマのうち、いま出ているコマを濃くする）
const SAMPLE_SPRITE = { type: "sprite", width: 1, height: 1, frames: 4, fps: 6 };
const frames = computed(() => {
  if (!props.abstractSprite) return null;
  const sample = normalizeIconAnimation(SAMPLE_SPRITE);
  if (!sample) return null;
  const sprite = iconAnimationPose(sample, step.value, still.value);
  return { count: 4, current: sprite.frame ?? 0 };
});
const framesStyle = { left: `${ANCHOR_X}px`, top: `${ANCHOR_Y}px` };

const MAX_PIN = 32;

const pinStyle = computed(() => {
  const s = spec.value;
  const p = pose.value;
  const scale = p ? p.scale : 1;
  const lift = p ? p.lift : 0;
  const url = props.src ?? DEFAULT_PIN;
  const base: Record<string, string> = {
    left: `${ANCHOR_X}px`,
    top: `${ANCHOR_Y}px`,
  };
  if (s && s.type === "sprite" && props.src && props.imageSize && iconSpriteFits(s, props.imageSize.width, props.imageSize.height)) {
    const rect = iconSpriteRect(s, p?.frame ?? 0);
    const fit = Math.min(1, MAX_PIN / Math.max(rect.width, rect.height));
    return {
      ...base,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      backgroundImage: `url("${url}")`,
      backgroundSize: `${props.imageSize.width}px ${props.imageSize.height}px`,
      backgroundPosition: `${-rect.x}px ${-rect.y}px`,
      transform: `translate(-50%, -100%) translateY(${-lift * fit}px) scale(${fit * scale})`,
    };
  }
  // ふつうの画像（合わないコマ送りも、Core と同じく 1 枚の画像として出す）
  const size = props.imageSize;
  const fit = size ? Math.min(1, MAX_PIN / Math.max(size.width, size.height)) : 1;
  return {
    ...base,
    width: `${size ? size.width : 24}px`,
    height: `${size ? size.height : 48}px`,
    backgroundImage: `url("${url}")`,
    backgroundSize: "100% 100%",
    transform: `translate(-50%, -100%) translateY(${-lift * fit}px) scale(${(size ? fit : MAX_PIN / 48) * scale})`,
  };
});
</script>

<style scoped>
.icon-anim-preview {
  position: relative;
  overflow: hidden;
  border-radius: 0.375rem;
  background: var(--bs-tertiary-bg, #f1f3f5);
  flex: none;
}
.icon-anim-stage {
  position: absolute;
  left: 0;
  top: 0;
  width: 72px;
  height: 72px;
  transform-origin: 0 0;
}
.icon-anim-ring {
  position: absolute;
  inset: 0;
}
.icon-anim-pin {
  position: absolute;
  background-repeat: no-repeat;
  transform-origin: 50% 100%;
}
.icon-anim-frames {
  position: absolute;
  display: flex;
  gap: 3px;
  transform: translate(-50%, -100%);
}
.icon-anim-frame {
  width: 10px;
  height: 22px;
  border-radius: 2px;
  border: 1px solid var(--bs-secondary-color, #6c757d);
  background: transparent;
}
.icon-anim-frame.on {
  background: var(--bs-primary, #0d6efd);
  border-color: var(--bs-primary, #0d6efd);
}
</style>
