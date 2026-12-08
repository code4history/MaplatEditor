<template>
  <!-- icon / image 参照の選択モーダル (picker は icon / image で共用)。
       emit する値は参照文法の文字列 (iconset → `{setId}:{iconId}` / asset → uid /
       URL → 入力値そのまま)。呼び出し側が既存の確定経路 (onIconChange / image 行) に流す -->
  <div data-testid="asset-picker-dialog" v-if="visible" class="modal show d-block asset-picker" tabindex="-1" @click.self="onCancel">
    <div class="modal-dialog modal-lg">
      <div class="modal-content">
        <div class="modal-header">
          <h5 class="modal-title">
            {{ mode === "icon" ? t("poiedit.picker.title_icon") : t("poiedit.picker.title_image") }}
          </h5>
          <button type="button" class="btn-close" @click="onCancel"></button>
        </div>
        <div class="modal-body">
          <!-- タブ: Icon set は mode:'icon' のみ (image は参照文法対象外、asset uid か URL) -->
          <ul class="nav nav-tabs mb-3">
            <li v-if="mode === 'icon'" class="nav-item">
              <button
                type="button"
                class="nav-link"
                :class="{ active: activeTab === 'iconset' }"
                @click="activeTab = 'iconset'"
              >
                {{ t("poiedit.picker.tab_iconset") }}
              </button>
            </li>
            <li class="nav-item">
              <button
                type="button"
                class="nav-link"
                :class="{ active: activeTab === 'assets' }"
                @click="activeTab = 'assets'"
              >
                {{ t("poiedit.picker.tab_assets") }}
              </button>
            </li>
            <!-- ホストが外の置き場を差し出したときだけ出るタブ。名前はホストが渡す -->
            <li v-if="externalSource" class="nav-item">
              <button
                type="button"
                class="nav-link"
                data-testid="asset-picker-external-tab"
                :class="{ active: activeTab === 'external' }"
                @click="activeTab = 'external'"
              >
                {{ externalSource.label }}
              </button>
            </li>
            <li class="nav-item">
              <button
                type="button"
                class="nav-link"
                :class="{ active: activeTab === 'url' }"
                @click="activeTab = 'url'"
              >
                {{ t("poiedit.picker.tab_url") }}
              </button>
            </li>
          </ul>

          <!-- Icon set タブ: registry (listIconSets) → previewUrl サムネグリッド -->
          <div v-if="activeTab === 'iconset'">
            <div v-for="set in iconSets" :key="set.setId" class="mb-2">
              <div class="fw-bold small mb-1">{{ t(set.titleKey) }}</div>
              <div class="d-flex flex-wrap gap-2">
                <button
                  v-for="iconId in set.iconIds"
                  :key="iconId"
                  type="button"
                  class="btn btn-light border pick-cell"
                  :title="`${set.setId}:${iconId}`"
                  @click="pickIconSet(set.setId, iconId)"
                >
                  <img :src="set.previewUrl(iconId)" class="pick-thumb" :alt="iconId" />
                  <span class="d-block small text-truncate">{{ iconId }}</span>
                </button>
              </div>
            </div>
          </div>

          <!-- Assets タブ: imageAssets.search + サムネグリッド (AssetList と共用 composable) -->
          <div v-else-if="activeTab === 'assets'">
            <input
              type="text"
              class="form-control mb-2"
              :placeholder="t('assetlist.search_placeholder')"
              v-model="assets.searchQuery.value"
              @input="assets.loadAssets()"
            />
            <div v-if="assets.loading.value" class="text-muted text-center py-3">
              {{ t("assetlist.loading") }}
            </div>
            <!-- alert 直書きから DF section へ -->
            <DiagnosticFeedback v-else-if="assets.error.value" scope="section" :items="[{ key: 'assets-load', severity: 'danger', message: assets.error.value }]" />
            <ResourceResultStatus v-else-if="assets.items.value.length === 0" state="empty" :total="0" :loaded="0" />
            <div v-else class="d-flex flex-wrap gap-2 asset-grid">
              <button
                v-for="asset in assets.items.value"
                :key="asset.uid"
                type="button"
                class="btn btn-light border pick-cell"
                :title="asset.slug"
                @click="pickAsset(asset.uid)"
              >
                <img
                  :src="assets.thumbUrls[asset.uid] || noImage"
                  loading="lazy"
                  class="pick-thumb"
                  :alt="localizeAssetTitle(asset)"
                  @error="assets.onThumbError(asset.uid)"
                />
                <span class="d-block small text-truncate">{{ localizeAssetTitle(asset) }}</span>
                <span class="d-block small text-muted text-truncate">{{ asset.slug }}</span>
              </button>
            </div>
          </div>

          <!-- URL タブ: テキスト入力 + 決定 (空は不可) -->
          <div v-else-if="activeTab === 'url'">
            <div class="d-flex gap-2">
              <input
                type="text"
                class="form-control"
                :placeholder="t('poiedit.picker.url_placeholder')"
                v-model="urlInput"
                @keydown.enter.prevent="pickUrl"
              />
              <button
                type="button"
                class="btn btn-primary"
                :disabled="urlInput.trim() === ''"
                @click="pickUrl"
              >
                {{ t("poiedit.picker.url_apply") }}
              </button>
            </div>
          </div>

          <!-- 外の置き場のタブ: 一覧は地図画像を選ぶ画面と共通の部品。選ぶとホストがアセットを作り、
               その uid を選んだことにする。一覧を持ち越すため v-show で隠す -->
          <div v-if="externalSource" v-show="activeTab === 'external'">
            <ExternalItemBrowser
              :key="session"
              :source="externalSource"
              :active="activeTab === 'external'"
              :search-placeholder="t('external_source.search_placeholder')"
              :load-failed-message="t('external_source.load_failed')"
              :disabled="externalPicking"
              @pick="pickExternal"
            />
            <DiagnosticFeedback
              v-if="externalError"
              scope="section"
              data-testid="asset-picker-external-error"
              :items="[{ key: 'assets-external-pick', severity: 'danger', message: externalError }]"
            />
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline-secondary" @click="onCancel">
            {{ t("assetlist.cancel") }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import ResourceResultStatus from "./resource-list/ResourceResultStatus.vue";
import { ref, shallowRef, watch, onMounted, onBeforeUnmount } from "vue";
import { useTranslation } from "i18next-vue";
import i18next from "i18next";
import noImage from "../assets/img/no_image.png";
import { localizeTitle as resolveLocalizedTitle } from "../utils/langResource";
import { listIconSets, formatIconRef } from "../utils/iconRefs";
import { useAssetThumbnails } from "../composables/useAssetThumbnails";
import type { ImageAssetExternalSource, ImageAssetRow } from "../electron";
import DiagnosticFeedback from "./editor-ui/DiagnosticFeedback.vue";
import ExternalItemBrowser from "./ExternalItemBrowser.vue";

const props = defineProps<{
  /** icon: Icon set / Assets / URL の3タブ。image: Assets / URL のみ (参照文法対象外) */
  mode: "icon" | "image";
  visible: boolean;
}>();

const emit = defineEmits<{
  (e: "select", ref: string): void;
  (e: "close"): void;
}>();

const { t } = useTranslation();

const iconSets = listIconSets();

const localizeAssetTitle = (row: ImageAssetRow): string =>
  resolveLocalizedTitle(row.title, i18next.language) || row.slug;

type PickerTab = "iconset" | "assets" | "external" | "url";
const activeTab = ref<PickerTab>("assets");
const urlInput = ref("");

// asset 一覧 + サムネイル (AssetList と共用の composable。token ガード込み)
const assets = useAssetThumbnails();

// 二重 emit 防止: クリック連打・Enter 連打でも select は開いてから 1 回のみ
let picked = false;

// ホストが差し出したときだけある「外の置き場から選ぶ」口。ホストが後から入れ替えることがあるので、
// 開くたびに読み直す。無いホスト（デスクトップ版）ではタブを出さない
const readExternalSource = (): ImageAssetExternalSource | undefined => window.imageAssets?.externalSource;
const externalSource = shallowRef<ImageAssetExternalSource | undefined>();
// 開くたびに一覧の部品を作り直す（前回の検索語・一覧を持ち越さない）
const session = ref(0);
const externalPicking = ref(false);
const externalError = ref("");
let externalToken = 0;

// 外の置き場から選んでいる最中の答えを捨てる（閉じた後に届いた uid で、やめたはずの欄を埋めない）
const abandonExternalPick = (): void => {
  externalToken += 1;
  externalPicking.value = false;
};

// 開くたびに状態をリセットして一覧を読み込む (前回の検索語 / URL 入力は持ち越さない)。
// 閉じたときは、外の置き場から選んでいる最中の答えを捨てる
watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      abandonExternalPick();
      return;
    }
    picked = false;
    externalSource.value = readExternalSource();
    session.value += 1;
    externalToken += 1;
    externalPicking.value = false;
    externalError.value = "";
    activeTab.value = props.mode === "icon" ? "iconset" : "assets";
    urlInput.value = "";
    assets.searchQuery.value = "";
    assets.loadAssets();
  },
  { immediate: true }
);

const emitSelect = (value: string): void => {
  if (picked) return;
  picked = true;
  emit("select", value);
  emit("close");
};

const pickIconSet = (setId: string, iconId: string): void => {
  emitSelect(formatIconRef({ kind: "iconset", setId, iconId }));
};

const pickAsset = (uid: string): void => {
  emitSelect(formatIconRef({ kind: "asset", uid }));
};

// 外の置き場の資料を選んだ: ホストがアセットを作って uid を返す。その uid を選んだことにする。
// 呼び出し側は uid から imageAssets.get で引き直すので、一覧の読み直しは要らない
const pickExternal = async (id: string): Promise<void> => {
  const source = externalSource.value;
  if (!source || picked || externalPicking.value) return;
  const token = ++externalToken;
  externalPicking.value = true;
  externalError.value = "";
  try {
    const result = await source.pick(id);
    // 閉じた・開き直した後に届いた答えは使わない
    if (token !== externalToken || !props.visible) return;
    if ("err" in result) {
      externalError.value = typeof result.err === "string" && result.err.trim()
        ? result.err
        : t("external_source.pick_failed");
      return;
    }
    if (typeof result.uid !== "string" || !result.uid) {
      externalError.value = t("external_source.pick_failed");
      return;
    }
    pickAsset(result.uid);
  } catch {
    if (token !== externalToken) return;
    externalError.value = t("external_source.pick_failed");
  } finally {
    if (token === externalToken) externalPicking.value = false;
  }
};

const pickUrl = (): void => {
  const url = urlInput.value.trim();
  if (url === "") return; // 空は不可
  emitSelect(url);
};

const onCancel = (): void => {
  abandonExternalPick();
  emit("close");
};

// Escape で閉じる (選択せず close のみ)
const onKeyDown = (e: KeyboardEvent): void => {
  if (e.isComposing) return; // IME 変換取り消しの Escape でモーダルが閉じないようにする
  if (e.key !== "Escape" || !props.visible) return;
  onCancel();
};

onMounted(() => window.addEventListener("keydown", onKeyDown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeyDown));
</script>

<style scoped>
.asset-picker {
  background: rgba(0, 0, 0, 0.4);
}
.pick-cell {
  width: 108px;
  padding: 4px;
  text-align: center;
}
.pick-thumb {
  max-width: 96px;
  max-height: 64px;
  width: auto;
  height: auto;
  object-fit: contain;
}
.asset-grid {
  max-height: 50vh;
  overflow-y: auto;
}
</style>
