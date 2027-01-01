<template>
  <section class="app-about" data-testid="app-about">
    <h5 class="d-flex align-items-center gap-1">
      {{ t("appedit.about.title") }}
      <ContextHelp :text="t('appedit.about.note')" :ariaLabel="t('appedit.about.note')" />
    </h5>
    <div class="row g-3">
      <div class="col-lg-6">
        <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">
          <label :for="bodyId">{{ t("appedit.about.body") }}</label>
          <LangValueChips
            :model-value="modelValue.body" :active-lang="activeLang" :default-lang="defaultLang"
            :language-options="languageOptions" @select-language="emit('select-language', $event)"
          />
          <ContextHelp :text="t('appedit.about.body_note')" :ariaLabel="t('appedit.about.body_note')" />
        </div>
        <div class="btn-group btn-group-sm my-1" role="group" :aria-label="t('appedit.about.tools')">
          <button type="button" class="btn btn-outline-secondary" data-testid="app-about-heading" @click="insertLine('## ', t('appedit.about.sample_heading'))">{{ t("appedit.about.heading") }}</button>
          <button type="button" class="btn btn-outline-secondary" data-testid="app-about-list" @click="insertLine('- ', t('appedit.about.sample_item'))">{{ t("appedit.about.list") }}</button>
          <button type="button" class="btn btn-outline-secondary" data-testid="app-about-link" @click="insertLink">{{ t("appedit.about.link") }}</button>
          <button type="button" class="btn btn-outline-secondary" data-testid="app-about-image" @click="openPicker">{{ t("appedit.about.image") }}</button>
        </div>
        <textarea
          :id="bodyId" ref="bodyArea" class="form-control form-control-sm" rows="12" data-testid="app-about-body"
          :value="modelValue.body[activeLang] ?? ''" @input="setBody(($event.target as HTMLTextAreaElement).value)"
        />
        <DiagnosticFeedback v-if="imageNotAsset" scope="field" :items="[{ key: 'image', severity: 'danger', message: t('appedit.about.image_not_asset') }]" />
      </div>
      <div class="col-lg-6">
        <div class="form-label fw-bold small mb-0">{{ t("appedit.about.preview") }}</div>
        <!-- 本文の読み方は公開したアプリと同じ実装（@maplat/core/about）。読んだ結果を要素として組む（文字列の HTML は入れない）。
             リンクは見た目だけで、押しても開かない（編集の画面を離れさせない） -->
        <div
          v-if="previewAbout" class="app-about-preview border rounded" data-testid="app-about-preview" tabindex="0"
          role="region" :aria-label="t('appedit.about.preview')"
          @click.prevent @auxclick.prevent @keydown.enter.prevent
        >
          <AboutPreview />
        </div>
        <p v-else class="app-about-preview border rounded text-muted small" data-testid="app-about-empty">{{ t("appedit.about.empty") }}</p>
      </div>
      <div class="col-12">
        <div class="form-label fw-bold small mb-1 d-flex align-items-center gap-1">
          {{ t("appedit.about.links") }}
          <ContextHelp :text="t('appedit.about.links_note')" :ariaLabel="t('appedit.about.links_note')" />
        </div>
        <div v-for="(link, index) in modelValue.links" :key="index" class="mb-2" data-testid="app-about-link-row">
          <div class="d-flex flex-wrap gap-1 align-items-start">
            <div class="app-about-label">
              <input
                type="text" class="form-control form-control-sm" data-testid="app-about-link-label"
                :aria-label="t('appedit.about.link_label')" :placeholder="labelPlaceholder(link)"
                :value="link.label[activeLang] ?? ''" @input="setLabel(index, ($event.target as HTMLInputElement).value)"
              >
            </div>
            <LangValueChips
              :model-value="link.label" :active-lang="activeLang" :default-lang="defaultLang"
              :language-options="languageOptions" @select-language="emit('select-language', $event)"
            />
            <div class="app-about-url">
              <input
                type="text" inputmode="url" class="form-control form-control-sm" data-testid="app-about-link-url"
                :class="{ 'is-invalid': urlInvalid(link) }" :aria-label="t('appedit.about.link_url')"
                placeholder="https://example.com/" :disabled="structureDisabled"
                :value="link.url" @input="setUrl(index, ($event.target as HTMLInputElement).value)"
              >
            </div>
            <div class="btn-group btn-group-sm">
              <button type="button" class="btn btn-outline-secondary" :disabled="structureDisabled || index === 0" :title="t('poiref.move_up')" :aria-label="t('poiref.move_up')" @click="moveLink(index, -1)">↑</button>
              <button type="button" class="btn btn-outline-secondary" :disabled="structureDisabled || index === modelValue.links.length - 1" :title="t('poiref.move_down')" :aria-label="t('poiref.move_down')" @click="moveLink(index, 1)">↓</button>
              <button type="button" class="btn btn-outline-danger" :disabled="structureDisabled" :title="t('appedit.about.remove_link')" :aria-label="t('appedit.about.remove_link')" @click="removeLink(index)">×</button>
            </div>
          </div>
          <DiagnosticFeedback v-if="urlInvalid(link)" scope="field" :items="[{ key: 'url', severity: 'danger', message: t('appedit.about.link_url_invalid') }]" />
          <DiagnosticFeedback v-else-if="linkIncomplete(link)" scope="field" :items="[{ key: 'incomplete', severity: 'warning', message: t('appedit.about.link_incomplete') }]" />
        </div>
        <button type="button" class="btn btn-sm btn-outline-primary" data-testid="app-about-add-link" :disabled="structureDisabled" @click="addLink">{{ t("appedit.about.add_link") }}</button>
      </div>
    </div>
    <AssetPicker mode="image" :visible="pickerVisible" @select="insertImage" @close="pickerVisible = false" />
  </section>
</template>

<script setup lang="ts">
// アプリの「この地図について」（紹介の本文と案内のリンク）の編集。
// 値は親の文書が持ち、ここは直した新しい値を emit するだけ（履歴は親が 1 件積む）。
// 本文・リンクの文字は言語ごと、リンクの数・並び・行き先は全言語で共通（翻訳中は変えられない）。
import { computed, h, nextTick, reactive, ref, useId, watch, type VNode } from "vue";
import { useTranslation } from "i18next-vue";
import { resolveAbout, safeAboutLink, type AboutInline } from "@maplat/core/about";
import AssetPicker from "./AssetPicker.vue";
import ContextHelp from "./editor-ui/ContextHelp.vue";
import DiagnosticFeedback from "./editor-ui/DiagnosticFeedback.vue";
import LangValueChips from "./editor-ui/LangValueChips.vue";
import { assetUidOfAboutImage, collectAboutAssetUids, type AppAbout, type AppAboutLink } from "../utils/appAbout";
import type { LangCode } from "../utils/editorLanguages";

const props = defineProps<{
  modelValue: AppAbout;
  appName: Record<string, string>;
  description: Record<string, string>;
  activeLang: LangCode;
  defaultLang: LangCode;
  languageOptions: readonly { code: LangCode; nativeName: string }[];
  /** 翻訳中（既定の言語でない言語を開いている間）は、全言語で共通の値を変えさせない */
  structureDisabled?: boolean;
}>();
const emit = defineEmits<{
  (e: "update:modelValue", value: AppAbout): void;
  (e: "select-language", code: LangCode): void;
}>();
const { t } = useTranslation();
const bodyId = useId();
const bodyArea = ref<HTMLTextAreaElement | null>(null);
const pickerVisible = ref(false);
const imageNotAsset = ref(false);
const openPicker = (): void => {
  imageNotAsset.value = false;
  pickerVisible.value = true;
};

const withLang = (record: Record<string, string>, text: string): Record<string, string> => {
  const next = { ...record };
  if (text.trim()) next[props.activeLang] = text;
  else delete next[props.activeLang];
  return next;
};
const update = (patch: Partial<AppAbout>): void => emit("update:modelValue", { ...props.modelValue, ...patch });
const setBody = (text: string): void => update({ body: withLang(props.modelValue.body, text) });

// ---- 本文へ書き方を入れる（選んでいる文字があれば、それを使う） ----
function replaceSelection(make: (selected: string, before: string) => { text: string; select: [number, number] }): void {
  const area = bodyArea.value;
  if (!area) return;
  const { selectionStart: start, selectionEnd: end, value } = area;
  const made = make(value.slice(start, end), value.slice(0, start));
  setBody(value.slice(0, start) + made.text + value.slice(end));
  void nextTick(() => {
    area.focus();
    area.setSelectionRange(start + made.select[0], start + made.select[1]);
  });
}
function insertLine(mark: string, sample: string): void {
  replaceSelection((selected, before) => {
    const lead = before === "" || before.endsWith("\n") ? "" : "\n";
    const lines = (selected || sample).split("\n").map((line) => (line.trim() ? mark + line : line)).join("\n");
    const from = lead.length + (selected ? 0 : mark.length);
    return { text: lead + lines, select: [from, lead.length + lines.length] };
  });
}
function insertLink(): void {
  replaceSelection((selected) => {
    const label = (selected || t("appedit.about.sample_link")).replace(/\s*\n\s*/g, " ");
    const url = "https://example.com/";
    return { text: `[${label}](${url})`, select: [label.length + 3, label.length + 3 + url.length] };
  });
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function insertImage(value: string): void {
  pickerVisible.value = false;
  // 外の画像は公開したアプリで出ない（オフラインで読めず、読む人の情報も外へ渡る）ので、入れずに理由を出す
  imageNotAsset.value = !UUID_RE.test(value);
  if (imageNotAsset.value) return;
  const src = `maplat-asset:${value.toLowerCase()}`;
  replaceSelection((selected) => {
    const alt = (selected || t("appedit.about.sample_image")).replace(/\s*\n\s*/g, " ");
    return { text: `![${alt}](${src})`, select: [2, 2 + alt.length] };
  });
}

// ---- リンク ----
const replaceLink = (index: number, patch: Partial<AppAboutLink>): void =>
  update({ links: props.modelValue.links.map((link, i) => (i === index ? { ...link, ...patch } : link)) });
const setLabel = (index: number, text: string): void =>
  replaceLink(index, { label: withLang(props.modelValue.links[index].label, text) });
const setUrl = (index: number, url: string): void => replaceLink(index, { url });
const addLink = (): void => update({ links: [...props.modelValue.links, { label: {}, url: "" }] });
const removeLink = (index: number): void => update({ links: props.modelValue.links.filter((_, i) => i !== index) });
function moveLink(index: number, step: -1 | 1): void {
  const links = [...props.modelValue.links];
  const [link] = links.splice(index, 1);
  links.splice(index + step, 0, link);
  update({ links });
}
const hasLabel = (link: AppAboutLink): boolean => Object.values(link.label).some((text) => text.trim() !== "");
const urlInvalid = (link: AppAboutLink): boolean => link.url.trim() !== "" && safeAboutLink(link.url) === undefined;
const linkIncomplete = (link: AppAboutLink): boolean => hasLabel(link) !== (link.url.trim() !== "");
const labelPlaceholder = (link: AppAboutLink): string => link.label[props.defaultLang] || t("appedit.about.link_label");

// ---- 見え方 ----
const imageUrls = reactive<Record<string, string>>({});
watch(
  () => collectAboutAssetUids(props.modelValue.body),
  async (uids) => {
    for (const uid of uids) {
      if (imageUrls[uid]) continue;
      const url = await window.imageAssets.getFilePath(uid).catch(() => null);
      if (url) imageUrls[uid] = url;
    }
  },
  { immediate: true },
);
const previewAbout = computed(() => resolveAbout(
  { appName: props.appName, description: props.description, lang: props.defaultLang, about: props.modelValue },
  { lang: props.activeLang, resolveImage: (src) => imageUrls[assetUidOfAboutImage(src) ?? ""] },
));
const inline = (parts: AboutInline[]): (VNode | string)[] => parts.map((part) => {
  if (part.type === "text") return part.text;
  if (part.type === "break") return h("br");
  if (part.type === "link") return h("a", { href: part.href }, part.text);
  return h("img", { src: part.src, alt: part.alt });
});
const AboutPreview = (): VNode[] => {
  const about = previewAbout.value;
  if (!about) return [];
  return [
    ...(about.title ? [h("h6", { class: "about-title" }, about.title)] : []),
    ...(about.description ? [h("p", { class: "about-description" }, about.description)] : []),
    ...about.body.map((block) => {
      if (block.type === "heading") return h("h6", inline(block.children));
      if (block.type === "list") return h("ul", block.items.map((item) => h("li", inline(item))));
      return h("p", inline(block.children));
    }),
    ...(about.links.length ? [h("ul", { class: "about-links" }, about.links.map((link) => h("li", [h("a", { href: link.href }, link.label)])))] : []),
  ];
};
</script>

<style scoped>
.app-about { border: 1px solid var(--bs-border-color); border-radius: 4px; padding: 12px; }
.app-about h5 { font-size: 1rem; margin-bottom: 10px; }
.app-about-label { flex: 1 1 12rem; min-width: 0; }
.app-about-url { flex: 2 1 16rem; min-width: 0; }
.app-about-preview { max-height: 22rem; overflow-y: auto; margin: 0; padding: .75rem; overflow-wrap: anywhere; }
.app-about-preview :deep(h6) { margin: 1em 0 .3em; font-size: 1rem; font-weight: bold; }
.app-about-preview :deep(h6.about-title) { margin-top: 0; font-size: 1.15rem; }
.app-about-preview :deep(.about-description) { white-space: pre-line; }
.app-about-preview :deep(img) { display: block; max-width: 100%; max-height: 14rem; margin: .3em auto; }
.app-about-preview :deep(.about-links) { list-style: none; padding: 0; margin: 1em 0 0; border-top: 1px solid var(--bs-border-color); }
.app-about-preview :deep(.about-links li) { padding: .4em 0; border-bottom: 1px solid var(--bs-border-color); }
</style>
