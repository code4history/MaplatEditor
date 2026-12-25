import { computed, ref, type Ref } from 'vue';
import type { TFunction } from 'i18next';
import { Icon, Style } from 'ol/style';
import { baseMapProviderKindOf } from '../../utils/baseMapEditorDocument';
import { computeMercatorShift, applyShiftOverwrite, effectiveShiftOf, isZeroShift, type MercatorShift } from '../../utils/basemapAlign';
import type { MapEditRuntime } from './mapRuntime';

export interface BaseMapAlignDeps {
    rt: MapEditRuntime; t: TFunction; baseMapList: Ref<any[]>; currentBaseMapID: Ref<string>;
    baseMapVisibilityMapRef: () => string; applySwitchableBaseMapsForPhase: () => void;
}

export function useBaseMapAlign({ rt, t, baseMapList, currentBaseMapID, baseMapVisibilityMapRef, applySwitchableBaseMapsForPhase }: BaseMapAlignDeps) {
    // ベースマップ位置合わせモードの状態。
    // baseMapShifts（保持値）は編集環境ストア map_base_map_shift と同期する（
    // 以前の「非永続」の方針は人間の判断で逆転された）: 入場時に loadBaseMapShifts が読み込み、
    // 確定・リセットの 2 箇所だけが persistBaseMapShift 経由で即時書き込む（Save 不要）。
    // 相・対象・基準点・Ground Truth はセッション限りのメモリのまま。
    // MapEditHistoryState へは追加しない（undo。redo の対象にしない）。
    const baseMapShifts = ref<Record<string, MercatorShift>>({});     // 保持値。未計測は未登録＝ 0 扱い
    const alignPhase = ref<'P0' | 'P1' | 'P2'>('P0');                 // 相（P0 通常 / P1 基準点 / P2 Ground Truth）
    const alignTargetMapID = ref<string | null>(null);                // P1/P2 の対象ベースマップ
    const alignReferencePoint = ref<number[] | null>(null);           // EPSG:3857
    const alignGroundTruth = ref<number[] | null>(null);              // EPSG:3857

    // =========================================================
    // ベースマップ位置合わせモード（〜）
    // モード遷移・ボタン文言・バー表示値の正本はマイルストーン/
    // =========================================================

    // 地理面ベースマップ Group のレイヤ Collection を返す（group 指定時は未装着の Group を走査できる）
    const getBaseMapLayerCollection = (group?: any) => {
        const rootLayer = group ?? rt.mercMap?.getLayers?.()?.item?.(0);
        const layers = rootLayer?.get?.('layers') || rootLayer?.getLayers?.();
        return layers?.getArray ? layers : null;
    };

    // C-4: シフトのソースへの適用は単一実装へ集約する。呼び出し元は
    // (1) setupBaseMaps 末尾（レイヤ再生成後） (2) 確定時 (3) 相遷移時 のすべて。
    // P1/P2 では対象ベースマップの「実効値」だけを 0 にする。保持値 baseMapShifts は変えない
    const applyBaseMapShifts = (group?: any) => {
        const layers = getBaseMapLayerCollection(group);
        if (!layers) return;
        layers.getArray().forEach((layer: any) => {
            const mapID = layer.get?.('mapID');
            if (!mapID) return;
            // google-editor-basemap（設計レビュー 2026-10-21 MINOR b）: Google 源は
            // ol/source/Google がタイル URL を組む（カスタムタイル関数ではない）ため、
            // mercatorXShift を書いても位置は変わらない。11 月は「シフトが効かない」を受け入れ、
            // 保持値を源へ書き込まない（効かない値を載せて「効いている」と誤読させない）
            const baseMapTms = baseMapList.value.find((tms: any) => tms.mapID === mapID);
            if (baseMapTms && baseMapProviderKindOf(baseMapTms) === 'google') return;
            const source: any = layer.getSource?.();
            if (!source) return;
            const shift = effectiveShiftOf(baseMapShifts.value, mapID, alignPhase.value, alignTargetMapID.value);
            const curX = source.mercatorXShift || 0;
            const curY = source.mercatorYShift || 0;
            if (curX === shift.x && curY === shift.y) return;  // 変わっていなければ再取得しない
            source.mercatorXShift = shift.x;
            source.mercatorYShift = shift.y;
            // refresh() は revision を進めるだけで、タイル破棄は renderer 側の revision 比較で起きる
            // （マイルストーン4 段機構。MaplatCore は変更しない = C-7）
            source.refresh();
        });
    };

    // 編集環境ストア map_base_map_shift から保持値を読み込む（前例 loadBaseMapVisibility の相似形。
    // 呼び出し site も loadBaseMapVisibility と同じ 2 箇所に並置する）。行が無いベースマップは未登録 = 0 扱い
    const loadBaseMapShifts = async () => {
        if (!baseMapVisibilityMapRef() || !(window as any).mapedit?.getBaseMapShiftsOfMapID) return;
        try {
            const rows = await (window as any).mapedit.getBaseMapShiftsOfMapID(baseMapVisibilityMapRef());
            baseMapShifts.value = Object.fromEntries(
                (Array.isArray(rows) ? rows : []).map((r: any) => [String(r.mapID), { x: Number(r.x), y: Number(r.y) }]));
            applyBaseMapShifts();
        } catch (e) {
            // 逸脱宣言: エラー UI は足さない（メモリ値は失敗しても正しい。次回入場時に最後の成功値へ戻るだけ）
            console.error('[loadBaseMapShifts] Failed:', e);
        }
    };

    // 即時書込。書く side は「確定」と「リセット」の 2 箇所だけ。
    // メモリ更新（applyShiftOverwrite）が先・IPC は後の楽観更新で、0,0 は main 側が行 DELETE で表現する
    const persistBaseMapShift = (baseMapID: string, shift: MercatorShift) => {
        if (!baseMapVisibilityMapRef() || !(window as any).mapedit?.setBaseMapShiftForMapID) return;
        void (window as any).mapedit.setBaseMapShiftForMapID(baseMapVisibilityMapRef(), baseMapID, shift.x, shift.y)
            .catch((e: any) => console.error('[persistBaseMapShift] Failed:', e));
    };

    // 地図面の操作不可（要件の文字どおりの読み: パン・ズームも止める）。
    // 前例: PoiEditMap.vue の readOnly 処理（modify.setActive(false) + contextmenu.disable()）。
    // MapEdit.vue に setActive の既存呼び出しは無く illstMap の interaction はすべて既定 active
    // ∴ forEach(setActive(true)) で正しく戻る。
    // 呼び出し相（設計レビューで決めた形）: P0→P1 で無効化し、P2 でも解除せず、
    // P0 復帰（確定時）で再有効化する。要件の逐語「完了まで」と
    // マイルストーンモード表（P2 の地図面 = 操作不可）に整合させた
    const setIllstMapInteractive = (on: boolean) => {
        if (!rt.illstMap) return;
        rt.illstMap.getInteractions().forEach((i: any) => i.setActive(on));
        if (rt.illstContextMenu) {
            if (on) rt.illstContextMenu.enable(); else rt.illstContextMenu.disable();
        }
    };

    // 位置合わせマーカー。同じ alignKind の既存フィーチャを消してから置く
    // ∴ 常に最後の 1 点のみが残る
    const alignMarkerStyle = (kind: 'reference' | 'groundTruth') => {
        const color = kind === 'reference' ? '#1E64C8' : '#C81E1E';
        const svg = `<svg version="1.1" xmlns="http://www.w3.org/2000/svg" x="0px" y="0px" width="20px" height="24px" viewBox="0 0 20 24" xml:space="preserve">
    <line x1="10" y1="12" x2="10" y2="24" stroke="${color}" stroke-width="2"></line>
    <circle cx="10" cy="8" r="7" fill="${color}" stroke="#FFFFFF" stroke-width="2"></circle></svg>`;
        return new Style({
            image: new Icon({ src: `data:image/svg+xml,${encodeURIComponent(svg)}`, anchor: [0.5, 1] })
        });
    };

    const placeAlignMarker = (kind: 'reference' | 'groundTruth', coord: number[]) => {
        if (!rt.mercMap) return;
        const src = rt.mercMap.getSource('basemapAlign');
        if (!src) return;
        src.getFeatures()
            .filter((ft: any) => ft.get('alignKind') === kind)
            .forEach((ft: any) => src.removeFeature(ft));
        rt.mercMap.setMarker(coord, { alignKind: kind }, alignMarkerStyle(kind), 'basemapAlign');
    };

    const clearAlignMarkers = () => {
        if (!rt.mercMap) return;
        rt.mercMap.getSource('basemapAlign')?.clear();
    };

    // P1/P2 の地理面右クリックメニュー（1 項目のみ）から呼ばれる
    const selectAlignPoint = (coordinate: number[]) => {
        const point = [coordinate[0], coordinate[1]];
        if (alignPhase.value === 'P1') {
            alignReferencePoint.value = point;
            placeAlignMarker('reference', point);
        } else if (alignPhase.value === 'P2') {
            alignGroundTruth.value = point;
            placeAlignMarker('groundTruth', point);
        }
    };

    // ベースマップの可視レイヤをプログラム的に切り替える（OSM 強制と確定時の復帰に使う）。
    // setVisible は OL レイヤの change:visible 購読を発火させ currentBaseMapID が追随する
    const setVisibleBaseMapLayer = (mapID: string) => {
        const layers = getBaseMapLayerCollection();
        if (!layers) return;
        layers.getArray().forEach((layer: any) => {
            if (!layer.get?.('mapID')) return;
            layer.setVisible(layer.get('mapID') === mapID);
        });
    };

    // バー表示: 常に「対象ベースマップの保持値」を出す。実効値は出さない。
    // P0 では表示中のベースマップ、P1/P2 では対象ベースマップのもの
    const alignBarMapID = computed(() =>
        alignPhase.value === 'P0' ? currentBaseMapID.value : alignTargetMapID.value);
    const alignShiftDisplay = computed(() => {
        const id = alignBarMapID.value;
        const held = (id && baseMapShifts.value[id]) || { x: 0, y: 0 };
        // 表示は toFixed(2)（前例: アプリソース override の step="0.01"）。内部の保持値は丸めない
        return { x: held.x.toFixed(2), y: held.y.toFixed(2) };
    });
    const alignPhaseButtonLabel = computed(() =>
        alignPhase.value === 'P0' ? t('mapedit.basemap_align_start')
        : alignPhase.value === 'P1' ? t('mapedit.basemap_align_reference_done')
        : t('mapedit.basemap_align_ground_truth_done'));
    // Q1（人間回答）: 対象ベースマップが OSM 自身のときは編集開始を無効化する。
    // P1/P2 では基準点 / Ground Truth を置くまで完了ボタンを無効にする
    // （置かずに完了すると確定式 GT − 基準点 が成立しないため。最小の防御であり相は増やさない）
    const alignPhaseButtonDisabled = computed(() =>
        alignPhase.value === 'P0' ? currentBaseMapID.value === 'osm'
        : alignPhase.value === 'P1' ? alignReferencePoint.value === null
        : alignGroundTruth.value === null);

    const startBasemapAlign = () => {                       // P0 → P1
        if (currentBaseMapID.value === 'osm') return;       // Q1: ボタン disabled と二重の防御
        alignTargetMapID.value = currentBaseMapID.value;    // P0→P1 遷移で現在値を写す（「その時のベースマップ」）
        alignReferencePoint.value = null;
        alignGroundTruth.value = null;
        alignPhase.value = 'P1';
        setIllstMapInteractive(false);
        applySwitchableBaseMapsForPhase();
        applyBaseMapShifts();                               // 対象の実効値を 0 へ
    };

    const finishReferencePhase = () => {                    // P1 → P2
        if (alignReferencePoint.value === null) return;
        alignPhase.value = 'P2';
        setVisibleBaseMapLayer('osm');                      // osm は強制常時有効 ∴ 必ず存在する
        applySwitchableBaseMapsForPhase();                  // 対象以外へは切替可
        applyBaseMapShifts();                               // 非対象には保持値・対象は 0 のまま
    };

    // P1/P2 を離れて P0 へ戻る後始末の単一実装。
    // 確定（finishGroundTruthPhase）とキャンセル（cancelBasemapAlign）の両方がこの 1 本を呼ぶ。
    // 内容は位置合わせモード導入時の finishGroundTruthPhase 後半（P0 復帰 8 要素）をそのまま関数抽出したもの
    const leaveAlignEditPhases = (restoreMapID: string | null) => {
        alignPhase.value = 'P0';
        clearAlignMarkers();                                // 両マーカーを消す
        alignReferencePoint.value = null;
        alignGroundTruth.value = null;
        setIllstMapInteractive(true);                       // P0 復帰で再有効化
        applySwitchableBaseMapsForPhase();
        if (restoreMapID) setVisibleBaseMapLayer(restoreMapID);  // 対象ベースマップへ表示を戻す（P2 の OSM から）
        applyBaseMapShifts();                               // 保持値の実効値を反映
        alignTargetMapID.value = null;
    };

    const finishGroundTruthPhase = () => {                  // P2 → P0（確定）
        const reference = alignReferencePoint.value;
        const groundTruth = alignGroundTruth.value;
        const target = alignTargetMapID.value;
        if (!reference || !groundTruth || !target) return;
        // C-2: shift = P_groundTruth − P_reference。合成は上書きであり加算しない
        const shift = computeMercatorShift(reference, groundTruth);
        baseMapShifts.value = applyShiftOverwrite(baseMapShifts.value, target, shift);
        leaveAlignEditPhases(target);
        persistBaseMapShift(target, shift);                 // 確定で即時永続化（メモリが先・IPC は後）
    };

    // 編集中（P1/P2）のキャンセル。基準点指定作業を終了して P0 へ戻るだけで、
    // シフトの計算・上書き・永続化は一切行わない（保持値不変）
    const cancelBasemapAlign = () => {
        if (alignPhase.value === 'P0') return;
        leaveAlignEditPhases(alignTargetMapID.value);
    };

    // 非編集時（P0）のリセット。表示中ベースマップの保持値を 0,0 へ（メモリ上書き →
    // 単一適用 → 即時永続化。0,0 の永続化は main 側で行 DELETE になる = 再入場後も 0）
    const resetBaseMapShift = () => {
        const target = alignBarMapID.value;
        if (alignPhase.value !== 'P0' || !target) return;
        baseMapShifts.value = applyShiftOverwrite(baseMapShifts.value, target, { x: 0, y: 0 });
        applyBaseMapShifts();
        persistBaseMapShift(target, { x: 0, y: 0 });
    };

    const onAlignPhaseButton = () => {
        if (alignPhase.value === 'P0') startBasemapAlign();
        else if (alignPhase.value === 'P1') finishReferencePhase();
        else finishGroundTruthPhase();
    };

    // 第 2 ボタン（相ボタンの一つ左隣）。P0 = リセット / P1・P2 = キャンセル（表が正本）
    const alignSecondButtonLabel = computed(() =>
        alignPhase.value === 'P0' ? t('mapedit.basemap_align_reset') : t('mapedit.basemap_align_cancel'));
    // P0 では保持値 0,0（未登録含む）なら無効。P1/P2 のキャンセルは常に押せる
    // （相ボタンが disabled でも独立して効く）
    const alignSecondButtonDisabled = computed(() => {
        if (alignPhase.value !== 'P0') return false;
        const id = alignBarMapID.value;
        if (!id) return true;
        const held = baseMapShifts.value[id];
        return !held || isZeroShift(held);
    });
    const onAlignSecondButton = () => {
        if (alignPhase.value === 'P0') resetBaseMapShift();
        else cancelBasemapAlign();
    };

    return {
        alignPhase, alignTargetMapID, baseMapShifts, alignReferencePoint, alignGroundTruth,
        selectAlignPoint, loadBaseMapShifts, getBaseMapLayerCollection, applyBaseMapShifts,
        alignShiftDisplay, alignPhaseButtonLabel, alignPhaseButtonDisabled, onAlignPhaseButton,
        alignSecondButtonLabel, alignSecondButtonDisabled, onAlignSecondButton,
    };
}
