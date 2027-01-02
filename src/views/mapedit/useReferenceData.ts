// 参考情報（地理の面に重ねる、読むだけのベクトルデータ）の、地図の編集の画面側。
//  - 状態: 参考情報の並び・表示・強調・吸着の入り切り。編集環境の持ち物で、文書・履歴・書き出しには入らない
//  - 表示: 参考情報 1 件 = 1 枚の層。対応点・対応線・三角網の下に薄く描き、当たり判定の対象にしない
//  - 吸着: 対応点を動かす・置くときと、対応線の折れ点を動かすときに、画面 12 px 以内の点・線へ寄せる
import { computed, markRaw, reactive, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue';
import type { TFunction } from 'i18next';
import { isEqual } from 'lodash-es';
import type { CrsObject } from '@maplat/transform';
import type { Position } from 'geojson';
import OlFeature from 'ol/Feature';
import type MapBrowserEvent from 'ol/MapBrowserEvent';
import { LineString, Point, Polygon } from 'ol/geom';
import Interaction from 'ol/interaction/Interaction';
import LayerGroup from 'ol/layer/Group';
import VectorLayer from 'ol/layer/Vector';
import VectorImageLayer from 'ol/layer/VectorImage';
import VectorSource from 'ol/source/Vector';
import { Circle, Fill, Stroke, Style, Text } from 'ol/style';
import { crsToLonLat, crsToMercator, mercatorToCrs } from '../../utils/crsProjection';
import { escapeHtmlText } from '../../utils/mapOverlayTools';
import { localizeTitle } from '../../utils/langResource';
import {
    gcpReferenceFeatures, geoJsonReferenceFeatures, referenceColorOf, referencePointInCrs,
    type LonLatBbox, type ReferenceFeature, type ReferenceLayerInput, type ReferenceSpec,
} from '../../utils/referenceData';
import { REFERENCE_SNAP_PX, nativePaths, snapToReference, type ReferenceSnap, type SnapCandidate } from '../../utils/referenceSnap';
import type { MapEditRuntime } from './mapRuntime';

export const OWN_LAYERS_ID = 'layers';
/** 1 枚の地図に足せる参考情報の数 */
export const MAX_REFERENCES = 20;
/** ふだんの薄さ。外から取ったデータは密なので、より薄くする */
const FAINT_OPACITY = { dense: 0.35, sparse: 0.5 };

export type ReferenceStatus = 'loading' | 'ready' | 'missing' | 'failed';
export interface ReferenceEntry { spec: ReferenceSpec; status: ReferenceStatus; count: number }

export interface ReferenceDataDeps {
    rt: MapEditRuntime;
    t: TFunction;
    lang: () => string;
    /** 保存済みの地図の uid。未保存なら空 */
    mapUid: Ref<string | undefined>;
    /** 編集中でないレイヤーの対応点と対応線 */
    otherLayers: ComputedRef<ReferenceLayerInput[]>;
    /** 編集中のレイヤーの対応点の、地理の面の位置（同じ所へ 2 つ重ねない） */
    gcpPositions: () => Array<readonly number[] | false>;
    /** 吸着を止める間（ベースマップの位置合わせなど） */
    suspended: () => boolean;
}

const sizeOf = (layers: readonly ReferenceLayerInput[]) => layers.reduce((sum, { gcps, edges }) => sum + gcps.length + edges.length, 0);
const spotKey = ([x, y]: readonly number[]) => `${x.toFixed(4)},${y.toFixed(4)}`;

export function useReferenceData({ rt, t, lang, mapUid, otherLayers, gcpPositions, suspended }: ReferenceDataDeps) {
    const entries = ref<ReferenceEntry[]>([]);
    const emphasized = ref(false);
    const snapping = ref(true);
    const panelOpen = ref(false);
    const dialogOpen = ref(false);
    /** 右クリックのメニューを開いている間は、パネルを引っ込める（メニューの項目に重なるため） */
    const menuOpen = ref(false);
    const group = shallowRef<LayerGroup | null>(null);
    /** まだ書けていない（未保存の地図の）写し。最初の保存の後に書く */
    const pendingSnapshots = new Map<string, unknown>();
    const ringSource = new VectorSource({ wrapX: false });

    const usable = computed(() => entries.value.some(({ spec, count }) => spec.visible && count > 0));

    // ---- 表示 ----
    const layerOf = (id: string) => group.value?.getLayers().getArray().find((layer) => layer.get('referenceId') === id) as VectorImageLayer<VectorSource> | undefined;

    function styleFor(color: string, strong: boolean) {
        const fill = new Fill({ color: `${color}1f` });
        const line = strong
            ? [new Style({ stroke: new Stroke({ color: '#fff', width: 6 }), fill }), new Style({ stroke: new Stroke({ color, width: 3 }) })]
            : [new Style({ stroke: new Stroke({ color, width: 1.5 }), fill })];
        const image = new Circle({ declutterMode: 'none', radius: strong ? 7 : 5, fill: new Fill({ color }), stroke: new Stroke({ color: '#fff', width: 1.5 }) });
        const point = new Style({ image });
        return (feature: any) => {
            if (feature.getGeometry().getType() !== 'Point') return line;
            const label = (feature.get('candidate') as SnapCandidate).feature.label;
            if (!strong || !label) return point;
            return new Style({ image, text: new Text({
                text: label, font: 'bold 12px sans-serif', offsetY: -16, fill: new Fill({ color }), stroke: new Stroke({ color: '#fff', width: 3 }),
            }) });
        };
    }

    function applyLook(entry: ReferenceEntry): void {
        const layer = layerOf(entry.spec.id);
        if (!layer) return;
        layer.setStyle(styleFor(referenceColorOf(entry.spec.color), emphasized.value));
        layer.setOpacity(emphasized.value ? 1 : FAINT_OPACITY[entry.spec.kind === 'vector' ? 'dense' : 'sparse']);
        layer.setVisible(entry.spec.visible);
    }

    function draw(entry: ReferenceEntry, features: readonly ReferenceFeature[]): void {
        const drawn: OlFeature[] = [];
        for (const feature of features) {
            const paths = nativePaths(feature).map((path) => path.map((point) => crsToMercator(point, feature.crs)));
            if (paths.some((path) => path.some((point) => point === false))) continue;
            const merc = paths as [number, number][][];
            const { type } = feature.geometry;
            const geometry = type === 'Point' ? new Point(merc[0][0]) : type === 'LineString' ? new LineString(merc[0]) : new Polygon(merc);
            const candidate: SnapCandidate = { feature: markRaw(feature), paths: merc, referenceId: entry.spec.id };
            drawn.push(new OlFeature({ geometry, candidate }));
        }
        entry.count = drawn.length;
        let layer = layerOf(entry.spec.id);
        if (!layer) {
            layer = new VectorImageLayer({ source: new VectorSource({ wrapX: false }), declutter: true });
            layer.set('name', 'reference');
            layer.set('referenceId', entry.spec.id);
            group.value?.getLayers().push(layer);
        }
        const source = layer.getSource()!;
        source.clear(true);
        source.addFeatures(drawn);
        source.setAttributions(entry.spec.attribution ? [escapeHtmlText(entry.spec.attribution)] : []);
        applyLook(entry);
    }

    /** 地図を作った後に 1 回呼ぶ。`overlay` は対応線などの層の集まり */
    function attach(overlay: any): void {
        group.value = new LayerGroup({ layers: [] });
        group.value.set('name', 'references');
        overlay.getLayers().insertAt(0, group.value);
        const ring = new VectorLayer({ source: ringSource, style: [
            new Style({ image: new Circle({ radius: 10, stroke: new Stroke({ color: '#fff', width: 5 }) }) }),
            new Style({ image: new Circle({ radius: 10, stroke: new Stroke({ color: '#212529', width: 2 }) }) }),
        ] });
        ring.set('name', 'referenceSnap');
        overlay.getLayers().push(ring);
    }

    // ---- 中身の読み込み ----
    async function readFeatures(spec: ReferenceSpec): Promise<ReferenceFeature[] | null> {
        if (spec.kind === 'layers') return gcpReferenceFeatures(otherLayers.value);
        if (spec.kind === 'map') {
            const map = await window.referenceData.mapPoints(spec.uid!);
            return map && gcpReferenceFeatures(map.layers);
        }
        if (spec.kind === 'poi') {
            const source = await window.poiSources.get(spec.uid!);
            return source && geoJsonReferenceFeatures(source.fc, lang());
        }
        const snapshot = pendingSnapshots.get(spec.id) ?? (mapUid.value ? await window.referenceData.snapshot(mapUid.value, spec.id) : null);
        return snapshot ? geoJsonReferenceFeatures(snapshot, lang(), spec.kind === 'vector') : null;
    }

    async function refresh(entry: ReferenceEntry): Promise<void> {
        entry.status = 'loading';
        try {
            const features = await readFeatures(entry.spec);
            if (rt.unmounted || !entries.value.includes(entry)) return;
            draw(entry, features ?? []);
            entry.status = features ? 'ready' : 'missing';
        } catch (error) {
            console.error('[referenceData] failed to read:', error);
            entry.status = 'failed';
        }
    }

    // ---- 保存（編集環境。保存済みの地図だけ） ----
    async function persist(entry: ReferenceEntry): Promise<void> {
        if (!mapUid.value || !entries.value.includes(entry)) return;
        const { id } = entry.spec;
        const snapshot = pendingSnapshots.get(id);
        try {
            const written = await window.referenceData.put(mapUid.value, JSON.parse(JSON.stringify(entry.spec)), entries.value.indexOf(entry), snapshot);
            if (written && pendingSnapshots.get(id) === snapshot) pendingSnapshots.delete(id);
        } catch (error) {
            console.error('[referenceData] failed to store:', error);
        }
    }
    const persistAll = () => { for (const entry of entries.value) void persist(entry); };

    async function load(): Promise<void> {
        const stored = mapUid.value ? await window.referenceData.list(mapUid.value) : [];
        if (rt.unmounted) return;
        entries.value = stored.map((spec) => reactive({ spec, status: 'loading', count: 0 }));
        syncOwnLayers();
        await Promise.all(entries.value.filter(({ spec }) => spec.kind !== 'layers').map(refresh));
    }
    // 未保存の地図を初めて保存したら、それまでに足した分を書く
    watch(mapUid, (uid, before) => { if (uid && !before && group.value) persistAll(); });

    // ---- この地図の他のレイヤー ----
    function syncOwnLayers(): void {
        if (!group.value) return;
        let entry = entries.value.find(({ spec }) => spec.kind === 'layers');
        if (otherLayers.value.length === 0) {
            if (entry) removeEntry(entry, false);
            return;
        }
        if (!entry) {
            entries.value.unshift(reactive({
                spec: { id: OWN_LAYERS_ID, kind: 'layers', title: '', visible: false, color: 0 }, status: 'ready', count: 0,
            }));
            entry = entries.value[0];
        }
        // 出していない間は作らない（編集のたびに呼ばれる）。出すときに作る
        if (entry.spec.visible) draw(entry, gcpReferenceFeatures(otherLayers.value));
        else entry.count = sizeOf(otherLayers.value);
        entry.status = 'ready';
    }
    // 編集のたびに全レイヤーの入れ物が替わるので、出している間だけ、中身を比べる
    watch(otherLayers, (now, before) => {
        const shown = entries.value.some(({ spec }) => spec.kind === 'layers' && spec.visible);
        if (shown ? !isEqual(now, before) : sizeOf(now) !== sizeOf(before) || now.length !== before.length) syncOwnLayers();
    });

    // ---- 操作 ----
    const full = computed(() => entries.value.length >= MAX_REFERENCES);

    function nextColor(): number {
        const used = entries.value.map(({ spec }) => spec.color);
        let color = 0;
        while (used.includes(color)) color++;
        return color;
    }

    async function add(spec: Omit<ReferenceSpec, 'id' | 'visible' | 'color'>, snapshot?: unknown): Promise<void> {
        const same = spec.uid && entries.value.find((entry) => entry.spec.kind === spec.kind && entry.spec.uid === spec.uid);
        if (same) { setVisible(same, true); await refresh(same); return; }
        if (full.value) return;
        const entry = reactive<ReferenceEntry>({ spec: { ...spec, id: crypto.randomUUID(), visible: true, color: nextColor() }, status: 'loading', count: 0 });
        if (snapshot !== undefined) pendingSnapshots.set(entry.spec.id, markRaw(snapshot as object));
        entries.value.push(entry);
        await refresh(entry);
        await persist(entry);
    }

    function setVisible(entry: ReferenceEntry, visible: boolean): void {
        entry.spec.visible = visible;
        if (entry.spec.kind === 'layers') syncOwnLayers();
        applyLook(entry);
        void persist(entry);
    }

    function removeEntry(entry: ReferenceEntry, stored = true): void {
        const layer = layerOf(entry.spec.id);
        if (layer) group.value?.getLayers().remove(layer);
        entries.value = entries.value.filter((other) => other !== entry);
        pendingSnapshots.delete(entry.spec.id);
        if (entry.status === 'loading' && entry.spec.kind === 'vector') void window.referenceData.cancelVector(entry.spec.id);
        if (!stored || !mapUid.value) return;
        void window.referenceData.remove(mapUid.value, entry.spec.id);
        // 並びの番号を詰める
        persistAll();
    }

    /** 参照先を読み直す。外から取ったものは、同じ範囲を取り直す（失敗したら今の中身のまま） */
    async function reload(entry: ReferenceEntry): Promise<void> {
        const { spec } = entry;
        if (spec.kind !== 'vector') { await refresh(entry); return; }
        entry.status = 'loading';
        const result = await window.referenceData.loadVector(spec.id, {
            provider: spec.provider!, categories: [...spec.categories!], bbox: [...spec.bbox!] as LonLatBbox,
        }).catch(() => null);
        if (rt.unmounted || !entries.value.includes(entry)) return;
        if (!result?.ok) { entry.status = 'failed'; return; }
        pendingSnapshots.set(spec.id, markRaw(result.collection));
        Object.assign(spec, { fetchedAt: result.fetchedAt, attribution: result.attribution });
        await refresh(entry);
        await persist(entry);
    }

    function zoomTo(entry: ReferenceEntry): void {
        if (!layerOf(entry.spec.id) && entry.spec.kind === 'layers') draw(entry, gcpReferenceFeatures(otherLayers.value));
        const extent = layerOf(entry.spec.id)?.getSource()?.getExtent();
        if (extent && Number.isFinite(extent[0])) rt.mercMap?.getView().fit(extent, { padding: [60, 60, 60, 60], maxZoom: 18 });
    }

    watch(emphasized, () => entries.value.forEach(applyLook));

    const titleOf = ({ spec }: ReferenceEntry): string => spec.kind === 'layers' ? t('reference.own_layers') : spec.title;
    const titleText = (title: unknown, fallback: string): string => localizeTitle(title as any, lang()) || fallback;

    /** 右の地図に今見えている範囲（経緯度） */
    function viewBbox(): LonLatBbox | null {
        const view = rt.mercMap?.getView();
        const size = rt.mercMap?.getSize();
        if (!view || !size) return null;
        const [west, south, east, north] = view.calculateExtent(size);
        const from = crsToLonLat([west, south]);
        const to = crsToLonLat([east, north]);
        return from && to ? [from[0], from[1], to[0], to[1]] : null;
    }

    // ---- 吸着 ----
    /** 地理の面の位置（Web メルカトル）から、吸着する先を探す。`except` は動かしている対応点の番号 */
    function findSnap(position: Position, except?: number): ReferenceSnap | null {
        const resolution = rt.mercMap?.getView().getResolution();
        if (!snapping.value || !usable.value || !resolution || suspended()) return null;
        const reach = REFERENCE_SNAP_PX * resolution;
        const extent = [position[0] - reach, position[1] - reach, position[0] + reach, position[1] + reach];
        const near: SnapCandidate[] = [];
        for (const layer of group.value?.getLayers().getArray() ?? []) {
            if (!layer.getVisible()) continue;
            (layer as VectorImageLayer<VectorSource>).getSource()?.forEachFeatureIntersectingExtent(extent, (feature) => { near.push(feature.get('candidate')); });
        }
        if (near.length === 0) return null;
        const taken = new Set(gcpPositions().flatMap((spot, index) => (spot && index !== except ? [spotKey(spot)] : [])));
        return snapToReference(position, near, resolution, (coordinate) => taken.has(spotKey(coordinate)));
    }

    /** 吸着する先に輪を出す。null で消す */
    function showRing(snap: ReferenceSnap | null): void {
        ringSource.clear();
        if (snap) ringSource.addFeature(new OlFeature(new Point(snap.coordinate)));
    }

    /** 吸着した位置を、レイヤーの座標系の値にする。頂点なら丸めない（座標系が同じなら、元とまったく同じ値） */
    function nativeOf(snap: ReferenceSnap, crs: CrsObject | undefined): [number, number] | false {
        if (snap.vertex) return referencePointInCrs(snap.vertex.native, snap.vertex.crs, crs);
        return mercatorToCrs(snap.coordinate.map((value) => Math.round(value * 1e6) / 1e6), crs);
    }

    let bend: ReferenceSnap | null = null;
    /**
     * 対応線の折れ点を動かしている間、参考情報へ寄せる部品。
     * 線の変形（Modify）より後に地図へ足す（後に足した部品が先に動くので、変形が受け取る位置を書き換えられる）。
     */
    function bendSnapInteraction(dragging: () => boolean): Interaction {
        return new Interaction({
            handleEvent(event: MapBrowserEvent<any>) {
                if (event.type === 'pointerdown') bend = null;
                if (event.type === 'pointerdrag' && dragging()) {
                    bend = event.originalEvent.shiftKey ? null : findSnap(event.map.getCoordinateFromPixel(event.pixel));
                    if (bend) event.coordinate = [...bend.coordinate];
                    showRing(bend);
                }
                if (event.type === 'pointerup') showRing(null);
                return true;
            },
        });
    }
    /** 折れ点の位置が、今の吸着の先そのものなら、レイヤーの座標系での値を返す */
    const bendNative = (point: readonly number[], crs: CrsObject | undefined): [number, number] | false =>
        bend && bend.coordinate[0] === point[0] && bend.coordinate[1] === point[1] ? nativeOf(bend, crs) : false;

    const bendSnap = () => bend;

    /** 吸着した先が外から取ったデータなら、その帰属表記 */
    const attributionOf = (snap: ReferenceSnap | null): string | undefined =>
        entries.value.find(({ spec }) => spec.id === snap?.referenceId && spec.kind === 'vector')?.spec.attribution;

    return {
        entries, emphasized, snapping, panelOpen, dialogOpen, menuOpen, full, usable,
        attach, load, add, setVisible, remove: removeEntry, reload, zoomTo, titleOf, titleText, viewBbox,
        findSnap, showRing, nativeOf, bendSnapInteraction, bendNative, bendSnap, attributionOf,
    };
}
export type ReferenceData = ReturnType<typeof useReferenceData>;
