// 地図の編集画面の、地図のインスタンスと層の源の束。
// MapEdit.vue の最上位の `let` だった物を 1 つのオブジェクト（rt）に集める。反応させない（markRaw）。
// 別のファイルへ切り出した役が、`let` を共有できないので、この束を引数に取って同じ物を読み書きする。
import { markRaw } from 'vue';
import type { Vector as VectorSource } from 'ol/source';
import type { BaseMapSwitcher } from '../../utils/mapOverlayTools';

export interface MapEditRuntime {
    /** コンポーネントを破棄した後は true。await の後で見て、続きをしない */
    unmounted: boolean;
    illstMap: any;
    illstSource: any;
    mercMap: any;
    illstContextMenu: any;
    mercContextMenu: any;
    baseMapSwitcher: BaseMapSwitcher | null;
    illstJsonSource: VectorSource | null;
    illstBoundsSource: VectorSource | null;
    mercJsonSource: VectorSource | null;
    mercBoundsSource: VectorSource | null;
    illstSupplementSource: VectorSource | null;
    mercSupplementSource: VectorSource | null;
    illstTinDecorSource: VectorSource | null;
    mercTinDecorSource: VectorSource | null;
    illstBendPointSource: VectorSource | null;
    mercBendPointSource: VectorSource | null;
    supplementLeaveCleanups: Array<() => void>;
    illstCheckSource: VectorSource | null;
    mercCheckSource: VectorSource | null;
    crsResidualSource: VectorSource | null;
    crsPreviewSource: VectorSource | null;
    crsPreviewLayer: any;
    mercPreviewOverlayLayer: any;
}

export function createMapRuntime(): MapEditRuntime {
    return markRaw({
        unmounted: false,
        illstMap: null,
        illstSource: null,
        mercMap: null,
        illstContextMenu: null,
        mercContextMenu: null,
        baseMapSwitcher: null,
        illstJsonSource: null,
        illstBoundsSource: null,
        mercJsonSource: null,
        mercBoundsSource: null,
        illstSupplementSource: null,
        mercSupplementSource: null,
        illstTinDecorSource: null,
        mercTinDecorSource: null,
        illstBendPointSource: null,
        mercBendPointSource: null,
        supplementLeaveCleanups: [],
        illstCheckSource: null,
        mercCheckSource: null,
        crsResidualSource: null,
        crsPreviewSource: null,
        crsPreviewLayer: null,
        mercPreviewOverlayLayer: null,
    });
}
