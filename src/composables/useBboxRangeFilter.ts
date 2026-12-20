import { computed, ref } from "vue";
import type { RouteLocationNormalizedLoaded, Router } from "vue-router";
import { bboxToEnvelope, envelopeToBbox } from "../utils/appSourceModel";
import { parseBaseMapBboxQuery, serializeBaseMapBboxQuery, type Wgs84Bbox } from "../utils/baseMapCatalogFilter";
import { enqueueRouteWrite } from "../utils/masterDetailRouteState";

export function useBboxRangeFilter({ route, router }: { route: RouteLocationNormalizedLoaded; router: Router }) {
  const modalOpen = ref(false);
  const bbox = computed(() => parseBaseMapBboxQuery(route.query.bbox));
  const envelopeForModal = computed(() => bbox.value ? bboxToEnvelope(bbox.value) : null);

  // 絞り込みの書き換えは保存後の URL 直しと同じ列で直列化し、実行時の query を組み立てる
  // （古い写しで重なると検索語が消える・new の印が戻る）
  async function replaceBbox(value: Wgs84Bbox | null): Promise<void> {
    const serialized = serializeBaseMapBboxQuery(value);
    await enqueueRouteWrite(router, () => {
      const query = { ...router.currentRoute.value.query };
      if (serialized) query.bbox = serialized;
      else delete query.bbox;
      return router.replace({ query });
    });
  }

  async function apply(envelope: [number, number][] | null): Promise<void> {
    await replaceBbox(envelopeToBbox(envelope) as Wgs84Bbox | null);
    modalOpen.value = false;
  }

  const clear = () => replaceBbox(null);
  return { bbox, modalOpen, envelopeForModal, apply, clear };
}
