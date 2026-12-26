// icon の参照（icon set・asset・URL）から、画像の URL と実際の大きさ（px）を調べる。
// コマ送りの並べ方が画像と合うかの判定と、動きの見本に使う。
import { ref, watch, type Ref } from "vue";
import { parseIconRef, isRegisteredIconSet, listIconSets } from "../utils/iconRefs";
import type { ImageSize } from "../utils/iconAnimationEdit";

export type IconImageState = "none" | "loading" | "ok" | "error";

export interface IconImageInfo {
  src: Ref<string | null>;
  size: Ref<ImageSize | null>;
  state: Ref<IconImageState>;
}

async function resolveSrc(raw: string): Promise<string | null> {
  const parsed = parseIconRef(raw.trim());
  if (parsed.kind === "iconset") {
    if (!isRegisteredIconSet(parsed.setId)) return null;
    const set = listIconSets().find((s) => s.setId === parsed.setId);
    if (!set || !set.iconIds.includes(parsed.iconId)) return null;
    return set.previewUrl(parsed.iconId);
  }
  if (parsed.kind === "url") return parsed.url;
  try {
    const url = await window.imageAssets.getFilePath(parsed.uid);
    return typeof url === "string" && url ? url : null;
  } catch {
    return null;
  }
}

/** icon の参照（空なら画像なし）を見張って、画像の大きさを返す。後から来た答えだけを採る。 */
export function useIconImage(iconRef: () => string): IconImageInfo {
  const src = ref<string | null>(null);
  const size = ref<ImageSize | null>(null);
  const state = ref<IconImageState>("none");
  let token = 0;

  watch(
    iconRef,
    async (raw) => {
      const mine = ++token;
      if (!raw || raw.trim() === "") {
        src.value = null;
        size.value = null;
        state.value = "none";
        return;
      }
      state.value = "loading";
      size.value = null;
      const url = await resolveSrc(raw);
      if (mine !== token) return;
      if (!url) {
        src.value = null;
        state.value = "error";
        return;
      }
      src.value = url;
      const probe = new Image();
      probe.onload = () => {
        if (mine !== token) return;
        if (probe.naturalWidth > 0 && probe.naturalHeight > 0) {
          size.value = { width: probe.naturalWidth, height: probe.naturalHeight };
          state.value = "ok";
        } else {
          state.value = "error";
        }
      };
      probe.onerror = () => {
        if (mine !== token) return;
        state.value = "error";
      };
      probe.src = url;
    },
    { immediate: true },
  );

  return { src, size, state };
}
