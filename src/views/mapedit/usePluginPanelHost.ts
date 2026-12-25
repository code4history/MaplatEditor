import { computed, nextTick, ref, watch, type Ref } from 'vue';
import type { i18n } from 'i18next';
import type EditorActionHeader from '../../components/editor-ui/EditorActionHeader.vue';
import type PluginPanelChooser from '../../components/mapedit/PluginPanelChooser.vue';
import type PluginPanelFrame from '../../components/mapedit/PluginPanelFrame.vue';
import { usePluginPanels } from '../../composables/usePluginPanels';

export interface PluginPanelHostDeps { layerTransformState: Ref<any>; currentEditingLayer: Ref<number>; crsPanelVisible: Ref<boolean>; i18next: i18n }

export function usePluginPanelHost({ layerTransformState, currentEditingLayer, crsPanelVisible, i18next }: PluginPanelHostDeps) {

    // --- パネル（v2）: 地図の編集に独自のパネルを重ねる ---
    // 読込世代は外部文書の受け入れ（setMapDocument）と下書きの復元でだけ進める。
    // 点の編集・取り消し・やり直し・層切替・保存成功では進めない
    const mapLoadGeneration = ref(0);
    // 初期の文書・下書きの読み込みが済むまで、パネルの候補を出さない
    const mapPanelInitialLoadDone = ref(false);
    const panels = usePluginPanels({
        // 親の実 origin（Electron では app://bundle、Web では http://localhost の別ポート）
        parentOrigin: () => window.location.origin,
        mapLoadGeneration: () => mapLoadGeneration.value,
        pointCount: () => {
            // 選択中の層の確定済み対応点の組の数（未確定の片側・ドラッグ途中・未採用の補完点は含まない）
            const layer = layerTransformState.value.layers.value[currentEditingLayer.value];
            return Array.isArray(layer?.gcps) ? layer.gcps.length : 0;
        },
        // UI の言語（文書編集用の currentLang とは別に従う）
        locale: () => i18next.language,
        initialLoadDone: () => mapPanelInitialLoadDone.value,
        crsVisible: () => crsPanelVisible.value,
    });
    const panelRows = computed(() => panels.rows.value);
    const panelSelectedName = computed(() => panels.selectedName.value);
    const panelFrame = computed(() => panels.frame.value);
    const pluginPanelChooserRef = ref<InstanceType<typeof PluginPanelChooser> | null>(null);
    const pluginPanelFrameRef = ref<InstanceType<typeof PluginPanelFrame> | null>(null);
    const editorActionHeaderRef = ref<InstanceType<typeof EditorActionHeader> | null>(null);

    // 行を選ぶ。開いたら枠の閉じるボタンへ、開けなければ（選択時に状態が変わっていれば）入口へ焦点を移す
    const onPluginPanelSelect = (name: string) => {
        if (!panels.select(name)) {
            pluginPanelChooserRef.value?.focusTrigger();
            return;
        }
        void nextTick(() => { pluginPanelFrameRef.value?.focusClose(); });
    };

    // 通常の終了は入口へ焦点を戻す（本文の中の Escape は SDK から close として届き、同じ道を通る）
    const onPluginPanelClose = () => {
        panels.close();
        pluginPanelChooserRef.value?.focusTrigger();
    };

    // 失敗した時の手動の再試行だけが新しい世代を開く
    const onPluginPanelRetry = () => { panels.retry(); };

    // 枠が容器を用意した・片付けた（iframe を入れるのは通信部品）
    const onPluginPanelContainer = (element: HTMLElement | null) => { panels.setContainer(element); };

    // パネルの枠が閉じたとき・入口が消えたときは、行き所を失った焦点を入口へ
    // （入口も消えたら画面の見出しへ）戻す。どの閉じ方（明示の閉じる・本文の中の Escape で
    // SDK から届く close・権利や解除での消滅）でも同じ道を通る。ほかに焦点があれば奪わない
    watch(
        () => [panels.frame.value !== null, panels.rows.value.length] as const,
        ([open, rowsNow], [wasOpen, rowsBefore]) => {
            const frameClosed = wasOpen && !open;
            const triggerGone = rowsBefore > 0 && rowsNow === 0;
            if (open || (!frameClosed && !triggerGone)) return;
            void nextTick(() => {
                if (document.activeElement !== document.body && document.activeElement !== null) return;
                if (rowsNow > 0) pluginPanelChooserRef.value?.focusTrigger();
                else editorActionHeaderRef.value?.focusTitle();
            });
        },
    );

    return {
        mapLoadGeneration, mapPanelInitialLoadDone, panels, panelRows, panelSelectedName, panelFrame,
        pluginPanelChooserRef, pluginPanelFrameRef, editorActionHeaderRef,
        onPluginPanelSelect, onPluginPanelClose, onPluginPanelRetry, onPluginPanelContainer,
    };
}
