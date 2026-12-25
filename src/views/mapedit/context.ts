// 地図の編集画面の文脈。タブの子コンポーネントが、props を数十本通さずに、器（MapEdit.vue）が作った
// 役ごとの composable の戻り値を inject で受けるための入れ物。型と InjectionKey をここに 1 つ置く。
import { inject, provide, type InjectionKey, type Ref } from 'vue';
import type { TFunction } from 'i18next';
import type { useMapEditBaseMaps } from './useMapEditBaseMaps';

export interface MapEditContext {
    t: TFunction;
    activeTab: Ref<string>;
    baseMaps: ReturnType<typeof useMapEditBaseMaps>;
}

const mapEditContextKey: InjectionKey<MapEditContext> = Symbol('mapEditContext');

export const provideMapEdit = (context: MapEditContext): void => provide(mapEditContextKey, context);

export function useMapEdit(): MapEditContext {
    const context = inject(mapEditContextKey);
    if (!context) throw new Error('MapEdit の文脈が provide されていない');
    return context;
}
