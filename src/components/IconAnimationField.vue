<template>
  <fieldset
    class="icon-anim-field mb-3"
    :data-testid="`icon-animation-${mode}`"
    :disabled="readOnly"
  >
    <legend class="form-label fw-bold small mb-1 float-none w-auto">
      {{ t("poiedit.icon_anim_label") }}
      <ContextHelp
        :text="t('poiedit.icon_anim_help')"
        :ariaLabel="t('editor_ui.help_about', { name: t('poiedit.icon_anim_label') })"
      />
    </legend>

    <!-- レイヤの欄は、最初は閉じておく（地図の高さを取りすぎない）。いまの値は見出しの行に出す -->
    <component
      :is="mode === 'layer' ? 'details' : 'div'"
      class="icon-anim-body"
      :open="mode === 'layer' ? layerOpen : undefined"
      @toggle="onToggle"
    >
    <summary v-if="mode === 'layer'" class="small mb-1" data-testid="icon-animation-summary">{{ describe(modelValue) }}</summary>
    <!-- 閉じている間は中身を作らない（見えない見本のために時計を回さない） -->
    <div v-if="mode !== 'layer' || layerOpen" :class="{ 'icon-anim-scroll': mode === 'layer' }">
    <div class="icon-anim-options" role="radiogroup" :aria-label="t('poiedit.icon_anim_label')">
      <label
        v-for="option in options"
        :key="option.value"
        class="icon-anim-option"
        :class="{ active: selected === option.value, disabled: option.disabled }"
        :data-testid="`icon-animation-option-${option.value}`"
      >
        <input
          type="radio"
          class="visually-hidden"
          :name="groupName"
          :value="option.value"
          :checked="selected === option.value"
          :disabled="readOnly || option.disabled"
          :aria-describedby="option.value === 'sprite' && spriteBlockedReason ? `${groupName}-sprite-reason` : undefined"
          @change="onSelect(option.value)"
        />
        <IconAnimationPreview
          :value="option.sample"
          :abstract-sprite="option.value === 'sprite'"
          :src="iconImage.src.value"
          :image-size="iconImage.size.value"
          :box="40"
        />
        <span class="icon-anim-option-text small">{{ option.label }}</span>
        <i v-if="selected === option.value" class="bi bi-check-circle-fill icon-anim-check" aria-hidden="true"></i>
      </label>
    </div>

    <p
      v-if="spriteBlockedReason"
      :id="`${groupName}-sprite-reason`"
      class="small text-muted mt-1 mb-0"
      data-testid="icon-animation-sprite-reason"
    >{{ spriteBlockedReason }}</p>

    <!-- このエディタで編集できない値（知らない種類・手で書いた値）。触らなければそのまま保存する -->
    <DiagnosticFeedback
      v-if="reading.state === 'foreign'"
      scope="field"
      class="mt-2"
      :items="[{ key: 'icon-animation-foreign', severity: 'info', message: foreignMessage }]"
      data-testid="icon-animation-foreign"
    />

    <!-- 選んだ種類の詳しい欄 -->
    <div v-if="detailKind" class="icon-anim-detail mt-2" :data-testid="`icon-animation-detail-${detailKind}`">
      <div class="d-flex align-items-start gap-3 flex-wrap">
        <div class="icon-anim-big" data-testid="icon-animation-preview">
          <IconAnimationPreview
            :value="currentValue"
            :src="iconImage.src.value"
            :image-size="iconImage.size.value"
            :box="88"
          />
          <div class="small text-muted mt-1">{{ t("poiedit.icon_anim_preview_caption") }}</div>
          <div v-if="still" class="small text-muted" data-testid="icon-animation-still">{{ t("poiedit.icon_anim_still") }}</div>
        </div>

        <div class="flex-grow-1 icon-anim-controls">
          <div class="mb-2">
            <label class="form-label small mb-0" :for="`${groupName}-when`">{{ t("poiedit.icon_anim_when") }}</label>
            <select
              :id="`${groupName}-when`"
              class="form-select form-select-sm"
              :value="when"
              data-testid="icon-animation-when"
              @change="onWhenChange(($event.target as HTMLSelectElement).value as IconAnimationWhen)"
            >
              <option value="always">{{ t("poiedit.icon_anim_when_always") }}</option>
              <option value="selected">{{ t("poiedit.icon_anim_when_selected") }}</option>
            </select>
          </div>

          <div v-if="detailKind === 'ripple'" class="mb-2">
            <label class="form-label small mb-0" :for="`${groupName}-color`">{{ t("poiedit.icon_anim_color") }}</label>
            <div class="d-flex align-items-center gap-2">
              <input
                :id="`${groupName}-color`"
                type="color"
                class="form-control form-control-color form-control-sm"
                :value="colorForInput"
                data-testid="icon-animation-color"
                @change="onColorChange(($event.target as HTMLInputElement).value)"
              />
              <button
                type="button"
                class="btn btn-sm btn-outline-secondary"
                :disabled="!hasCustomColor"
                data-testid="icon-animation-color-reset"
                @click="onColorReset"
              >{{ t("poiedit.icon_anim_color_reset") }}</button>
            </div>
          </div>

          <template v-if="detailKind === 'sprite'">
            <div class="row g-2">
              <div v-for="name in SPRITE_FIELD_ORDER" :key="name" class="col-6">
                <label class="form-label small mb-0" :for="`${groupName}-${name}`">{{ t(`poiedit.icon_anim_${name}`) }}</label>
                <input
                  :id="`${groupName}-${name}`"
                  v-model="fields[name]"
                  type="text"
                  inputmode="numeric"
                  class="form-control form-control-sm"
                  :class="{ 'is-invalid': !!fieldErrors[name] }"
                  :aria-invalid="fieldErrors[name] ? 'true' : undefined"
                  :aria-describedby="fieldErrors[name] ? `${groupName}-${name}-error` : undefined"
                  :placeholder="placeholderFor(name)"
                  :data-testid="`icon-animation-${name}`"
                  @input="onFieldInput(name)"
                  @change="onFieldChange(name)"
                />
                <div v-if="fieldErrors[name]" :id="`${groupName}-${name}-error`" class="invalid-feedback d-block">
                  {{ fieldErrorText(name) }}
                </div>
              </div>
            </div>
            <div class="mt-2">
              <button
                type="button"
                class="btn btn-sm btn-outline-secondary"
                :disabled="!canFitToImage"
                data-testid="icon-animation-fit"
                @click="onFitToImage"
              >{{ t("poiedit.icon_anim_fit_button") }}</button>
            </div>
            <DiagnosticFeedback
              v-if="spriteDiagnostics.length"
              scope="field"
              class="mt-2"
              :items="spriteDiagnostics"
              data-testid="icon-animation-sprite-check"
            />
          </template>
        </div>
      </div>
    </div>
    </div>
    </component>
  </fieldset>
</template>

<script setup lang="ts">
// ピンの動き（iconAnimation）の欄。POI 1 件（mode="feature"）と POI のレイヤ（mode="layer"）の両方で使う。
// 値の読み方・上限・動きの式・画像の大きさの判定は @maplat/core/common のものを使い、ここには写しを作らない。
// 確定の粒度は呼び出し側の責務: 選び直す・入力を確定するたびに update:modelValue を 1 回出す
// （呼び出し側が session の 1 commit にして、Undo 1 回で 1 つの変更にする）。undefined は「書かない」。
import { computed, reactive, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import { ICON_ANIMATION } from "@maplat/core/common";
import { iconAnimationStill as still } from "../composables/useIconAnimationStep";
import { useIconImage } from "../composables/useIconImage";
import ContextHelp from "./editor-ui/ContextHelp.vue";
import DiagnosticFeedback from "./editor-ui/DiagnosticFeedback.vue";
import type { DiagnosticItem } from "./editor-ui/editorUiTypes";
import IconAnimationPreview from "./IconAnimationPreview.vue";
import {
  ICON_ANIMATION_PIN_KINDS,
  RIPPLE_DEFAULT_COLOR,
  buildPinAnimation,
  buildSpriteAnimation,
  checkSprite,
  initialSpriteFor,
  parseSpriteFields,
  readIconAnimation,
  sameAnimationValue,
  spriteFieldLimits,
  spriteFieldsFromNumbers,
  suggestSpriteSize,
  type IconAnimationWhen,
  type SpriteFieldError,
  type SpriteFieldName,
  type SpriteFields,
} from "../utils/iconAnimationEdit";

type OptionValue = "inherit" | "off" | "pulse" | "ripple" | "bounce" | "sprite";

const props = withDefaults(
  defineProps<{
    /** いま保存されている値（無ければ undefined） */
    modelValue?: unknown;
    mode: "feature" | "layer";
    /** 動かす画像の参照。POI 1 件では、その POI が実際に使う画像（自分の icon が無ければレイヤの icon） */
    iconRef?: string;
    /** POI 1 件の欄だけ: レイヤの値（「レイヤの設定に従う（いまは〇〇）」の〇〇に使う） */
    inherited?: unknown;
    readOnly?: boolean;
    /** 同じ画面に複数の欄があるときの区別（id・name に使う） */
    idBase?: string;
  }>(),
  { modelValue: undefined, iconRef: "", inherited: undefined, readOnly: false, idBase: "" },
);

const emit = defineEmits<{ "update:modelValue": [value: unknown] }>();

const { t } = useTranslation();
const iconImage = useIconImage(() => props.iconRef);

const groupName = computed(() => `icon-anim-${props.idBase || props.mode}`);
const SPRITE_FIELD_ORDER: SpriteFieldName[] = ["width", "height", "frames", "columns", "fps"];

const reading = computed(() => readIconAnimation(props.modelValue));

// レイヤの欄の開閉。最初は閉じて、いまの値だけを 1 行で見せる（地図の高さを取りすぎない）。開いたら、利用者が閉じるまで開けておく
const layerOpen = ref(false);
function onToggle(event: Event): void {
  if (props.mode === "layer") layerOpen.value = (event.target as HTMLDetailsElement).open;
}

// --- 選択肢 -------------------------------------------------------------
function describe(value: unknown): string {
  const r = readIconAnimation(value);
  switch (r.state) {
    case "unset":
    case "off":
      return t("poiedit.icon_anim_off");
    case "pin":
      return t(`poiedit.icon_anim_${r.kind}`);
    case "sprite":
      return t("poiedit.icon_anim_sprite");
    default:
      return t("poiedit.icon_anim_current_foreign");
  }
}

const SAMPLE: Record<string, unknown> = {
  pulse: "pulse",
  ripple: "ripple",
  bounce: "bounce",
};

const options = computed(() => {
  const list: { value: OptionValue; label: string; sample: unknown; disabled: boolean }[] = [];
  if (props.mode === "feature") {
    list.push({
      value: "inherit",
      label: t("poiedit.icon_anim_inherit", { current: describe(props.inherited) }),
      sample: props.inherited,
      disabled: false,
    });
  }
  list.push({ value: "off", label: t("poiedit.icon_anim_off"), sample: undefined, disabled: false });
  for (const kind of ICON_ANIMATION_PIN_KINDS) {
    list.push({ value: kind, label: t(`poiedit.icon_anim_${kind}`), sample: SAMPLE[kind], disabled: false });
  }
  list.push({ value: "sprite", label: t("poiedit.icon_anim_sprite"), sample: undefined, disabled: !spriteSelectable.value });
  return list;
});

const selected = computed<OptionValue | null>(() => {
  const r = reading.value;
  if (r.state === "foreign") return null;
  if (r.state === "unset") return props.mode === "feature" ? "inherit" : "off";
  if (r.state === "off") return "off";
  if (r.state === "pin") return r.kind;
  return "sprite";
});

const detailKind = computed<"pulse" | "ripple" | "bounce" | "sprite" | null>(() => {
  const r = reading.value;
  if (r.state === "pin") return r.kind;
  if (r.state === "sprite") return "sprite";
  return null;
});

// コマ送りを選べるのは、画像の大きさが分かるときだけ。すでにコマ送りの値のときは外さない
const hasIcon = computed(() => props.iconRef.trim() !== "");
const spriteSelectable = computed(() => reading.value.state === "sprite" || (hasIcon.value && iconImage.state.value === "ok"));
const spriteBlockedReason = computed(() => {
  if (spriteSelectable.value) return "";
  if (!hasIcon.value) {
    return t(props.mode === "feature" ? "poiedit.icon_anim_sprite_needs_icon" : "poiedit.icon_anim_sprite_needs_layer_icon");
  }
  if (iconImage.state.value === "loading") return t("poiedit.icon_anim_sprite_image_loading");
  return t("poiedit.icon_anim_sprite_image_error");
});

const foreignMessage = computed(
  () => `${t("poiedit.icon_anim_foreign_title")}: ${foreignText.value} ${t("poiedit.icon_anim_foreign_body")}`,
);
const foreignText = computed(() => {
  try {
    return JSON.stringify(props.modelValue) ?? String(props.modelValue);
  } catch {
    return String(props.modelValue);
  }
});

// --- 選んだ種類の下書き ----------------------------------------------------
const when = ref<IconAnimationWhen>("always");
const color = ref<string | undefined>(undefined);
const fields = reactive<SpriteFields>({ width: "", height: "", frames: "", columns: "", fps: "" });
const fieldErrors = reactive<Partial<Record<SpriteFieldName, SpriteFieldError>>>({});
let sizeTouched = false;

function syncFromValue(): void {
  const r = reading.value;
  if (r.state === "pin") {
    when.value = r.when;
    color.value = r.color;
  } else if (r.state === "sprite") {
    when.value = r.when;
    const next = spriteFieldsFromNumbers(r.sprite);
    // 入力の途中（まだ確定していない欄）を、同じ値の再読み込みで壊さない
    for (const name of SPRITE_FIELD_ORDER) {
      if (!fieldErrors[name] || fields[name] === next[name]) fields[name] = next[name];
    }
  }
}
watch(
  () => JSON.stringify(props.modelValue ?? null),
  () => {
    syncFromValue();
    // 外から値が替わった（元に戻す・別の POI）ときは、直し中の表示を捨てる
    for (const name of SPRITE_FIELD_ORDER) delete fieldErrors[name];
  },
  { immediate: true },
);

const currentValue = computed(() => props.modelValue);

function put(value: unknown): void {
  if (props.readOnly) return;
  if (sameAnimationValue(value, props.modelValue)) return;
  emit("update:modelValue", value);
}

function onSelect(value: OptionValue): void {
  if (props.readOnly) return;
  const carryWhen: IconAnimationWhen = reading.value.state === "pin" || reading.value.state === "sprite" ? reading.value.when : "always";
  if (value === "inherit") {
    put(undefined);
  } else if (value === "off") {
    put(props.mode === "feature" ? false : undefined);
  } else if (value === "sprite") {
    const size = iconImage.size.value;
    if (!size) return;
    const initial = initialSpriteFor(size);
    sizeTouched = false;
    for (const name of SPRITE_FIELD_ORDER) delete fieldErrors[name];
    Object.assign(fields, spriteFieldsFromNumbers(initial));
    put(buildSpriteAnimation(initial, carryWhen));
  } else {
    put(buildPinAnimation(value, carryWhen, value === "ripple" ? color.value : undefined));
  }
}

function onWhenChange(next: IconAnimationWhen): void {
  when.value = next;
  const r = reading.value;
  if (r.state === "pin") put(buildPinAnimation(r.kind, next, r.color));
  else if (r.state === "sprite") put(buildSpriteAnimation(r.sprite, next));
}

// --- 輪の色 -----------------------------------------------------------------
const hasCustomColor = computed(() => {
  const r = reading.value;
  return r.state === "pin" && r.color !== undefined && r.color.toLowerCase() !== RIPPLE_DEFAULT_COLOR.toLowerCase();
});
// <input type="color"> は #rrggbb だけを受ける
function expandHex(value: string): string {
  const v = value.toLowerCase();
  return /^#[0-9a-f]{3}$/.test(v) ? `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}` : v;
}
const colorForInput = computed(() => expandHex(color.value ?? RIPPLE_DEFAULT_COLOR));

function onColorChange(value: string): void {
  const r = reading.value;
  if (r.state !== "pin" || r.kind !== "ripple") return;
  color.value = value;
  put(buildPinAnimation("ripple", r.when, value));
}
function onColorReset(): void {
  const r = reading.value;
  if (r.state !== "pin" || r.kind !== "ripple") return;
  color.value = undefined;
  put(buildPinAnimation("ripple", r.when, undefined));
}

// --- コマ送りの欄 ------------------------------------------------------------
const limits = spriteFieldLimits();

// 空にすると既定になる欄（1 行の数＝コマの数・速さ＝10）は、既定の値を薄く見せる
function placeholderFor(name: SpriteFieldName): string {
  if (name === "columns") return fields.frames.trim();
  if (name === "fps") return String(ICON_ANIMATION.sprite.defaultFps);
  return "";
}

function fieldErrorText(name: SpriteFieldName): string {
  const code = fieldErrors[name];
  if (code === "required") return t("poiedit.icon_anim_error_required");
  if (code === "integer") return t("poiedit.icon_anim_error_integer");
  const [min, max] = limits[name];
  return t("poiedit.icon_anim_error_range", { min, max });
}

function onFieldInput(name: SpriteFieldName): void {
  if (name === "width" || name === "height") sizeTouched = true;
}

function commitFields(): void {
  const parsed = parseSpriteFields(fields);
  for (const name of SPRITE_FIELD_ORDER) delete fieldErrors[name];
  if (!parsed.ok) {
    Object.assign(fieldErrors, parsed.errors);
    return;
  }
  put(buildSpriteAnimation(parsed.value, when.value));
}

function onFieldChange(name: SpriteFieldName): void {
  // 幅・高さをまだ自分で直していなければ、コマの数・1 行の数の変更に合わせて画像から割り直す
  if ((name === "frames" || name === "columns") && !sizeTouched && iconImage.size.value) {
    const frames = Number(fields.frames.trim());
    const columns = fields.columns.trim() === "" ? frames : Number(fields.columns.trim());
    if (Number.isInteger(frames) && frames >= 1 && Number.isInteger(columns) && columns >= 1) {
      const size = suggestSpriteSize(iconImage.size.value, frames, columns);
      if (size) {
        fields.width = String(size.width);
        fields.height = String(size.height);
      }
    }
  }
  commitFields();
}

const fitSuggestion = computed(() => {
  const size = iconImage.size.value;
  const r = reading.value;
  if (!size || r.state !== "sprite") return null;
  return checkSprite(r.sprite, size);
});
const canFitToImage = computed(() => !!fitSuggestion.value?.suggestion && !fitSuggestion.value.fits);

function onFitToImage(): void {
  const suggestion = fitSuggestion.value?.suggestion;
  if (!suggestion) return;
  sizeTouched = false;
  fields.width = String(suggestion.width);
  fields.height = String(suggestion.height);
  commitFields();
}

const spriteDiagnostics = computed<DiagnosticItem[]>(() => {
  const check = fitSuggestion.value;
  const size = iconImage.size.value;
  if (!check || !size) return [];
  if (check.fits) {
    return [{ key: "sprite-fits", severity: "success", message: t("poiedit.icon_anim_fits", { iw: size.width, ih: size.height }) }];
  }
  const params = {
    iw: size.width,
    ih: size.height,
    columns: check.columns,
    rows: check.rows,
    ew: check.expected.width,
    eh: check.expected.height,
  };
  const reason = t("poiedit.icon_anim_mismatch", params);
  const fix = check.suggestion
    ? t("poiedit.icon_anim_mismatch_fix", { w: check.suggestion.width, h: check.suggestion.height })
    : t("poiedit.icon_anim_mismatch_fix_none", params);
  return [{ key: "sprite-mismatch", severity: "warning", message: `${reason} ${fix}` }];
});

defineExpose({ iconImage });
</script>

<style scoped>
.icon-anim-field {
  min-width: 0;
  border: 0;
  padding: 0;
}
/* レイヤの欄は、開いても下の地図と POI の欄を押し下げず、地図の上に重ねる（低い画面で POI の欄がつぶれて押せなくなるため）。
   右の POI の欄（.poi-side-pane）は隠さない幅にする。狭い画面では幅いっぱいに重なり、見出しを押せば閉じる */
details.icon-anim-body {
  position: relative;
}
.icon-anim-scroll {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 20;
  width: min(44rem, 100vw - 26rem);
  max-height: min(24rem, 50vh);
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--bs-border-color);
  border-radius: 0.375rem;
  background: var(--bs-body-bg, #fff);
  box-shadow: 0 0.5rem 1rem rgb(0 0 0 / 15%);
}
@media (max-width: 800px) {
  .icon-anim-scroll {
    width: calc(100vw - 3rem);
  }
}
.icon-anim-options {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
  gap: 0.25rem;
}
.icon-anim-option {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.125rem 0.5rem;
  border: 1px solid var(--bs-border-color, #dee2e6);
  border-radius: 0.375rem;
  cursor: pointer;
  min-width: 0;
}
.icon-anim-option.active {
  border-color: var(--bs-primary, #0d6efd);
  background: var(--bs-primary-bg-subtle, #e7f1ff);
}
.icon-anim-option.disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.icon-anim-option:focus-within {
  outline: 2px solid var(--bs-primary, #0d6efd);
  outline-offset: 1px;
}
.icon-anim-option-text {
  min-width: 0;
  overflow-wrap: anywhere;
}
.icon-anim-check {
  position: absolute;
  top: 2px;
  right: 4px;
  font-size: 0.75rem;
  color: var(--bs-primary, #0d6efd);
}
.icon-anim-controls {
  min-width: 12rem;
}
.icon-anim-big {
  flex: none;
  max-width: 88px;
}
</style>
