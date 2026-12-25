<script setup lang="ts">
// 経緯度範囲(利用範囲/存在範囲)を地図上の矩形描画で指定するモーダル。
// 既定は矩形(bbox)のみ扱い、非矩形の既存値はbboxに近似して表示する。
// allowPolygon を渡した呼び出し（アプリのソースの利用範囲だけ）は、矩形と多角形（頂点 3〜256）を切り替えて指定でき、
// 小窓の中に取り消し・やり直しを持つ（確定でアプリ文書の履歴に 1 件だけ積む）。
// coverageLngLats(地図の存在範囲)は薄青、appCoverageLngLats(アプリ対象範囲)は薄緑で表示。
// 描画はどちらの境界にもスナップし、確定値は存在範囲の内側に自動クロップされる
// (アプリ対象範囲は目安であり、はみ出し可)(存在範囲はエディタ専用のメタデータとし、利用範囲は明示したときだけ viewer へ渡す決まり)。
import { nextTick, onBeforeUnmount, onMounted, ref, watch, computed } from "vue";
import { useTranslation } from "i18next-vue";
import Map from "ol/Map";
import View from "ol/View";
import Feature from "ol/Feature";
import { Tile as TileLayer, Vector as VectorLayer } from "ol/layer";
import { XYZ, Vector as VectorSource } from "ol/source";
import { Draw, Modify, Snap } from "ol/interaction";
import { never } from "ol/events/condition";
import MultiPoint from "ol/geom/MultiPoint";
import type Interaction from "ol/interaction/Interaction";
import { createBox } from "ol/interaction/Draw";
import Polygon, { fromExtent } from "ol/geom/Polygon";
import Point from "ol/geom/Point";
import LineString from "ol/geom/LineString";
import Overlay from "ol/Overlay";
import { Circle as CircleStyle, Fill, Stroke, Style } from "ol/style";
import type { StyleFunction } from "ol/style/Style";
import i18next from "i18next";
import { fromLonLat, toLonLat, transformExtent } from "ol/proj";
import { containsExtent } from "ol/extent";
// @ts-ignore ジオコーディングコントロール(MapEditベースマップ側と同一のバンドル同梱ライブラリ)
import Geocoder from "../libs/ol-geocoder/base";
import { bboxToEnvelope, envelopeToBbox } from "../utils/appSourceModel";
import {
  bboxEquals,
  COORD_FIELDS,
  cropToCoverage,
  evaluateCoordInputs,
  evaluateVertexInput,
  NO_COORD_INVALID,
  round6,
  type CoordField,
} from "../utils/envelopeCoordInput";
import {
  clipRingToBbox,
  isAxisAlignedRect,
  meanVertexInside,
  midpointMercator,
  normalizeEnvelopeRing,
  ringArea,
  ringBbox,
  ringSelfIntersects,
  ENVELOPE_MAX_VERTICES,
  ENVELOPE_MIN_VERTICES,
  type EnvelopePoint,
  type EnvelopeRing,
} from "../utils/envelopeShape";
import { UndoStack } from "../services/editorUndoStack";
import { isEditableElement } from "../utils/nativeTextUndo";
import { enterModalUndoScope } from "../utils/modalUndoScope";
import { layoutMapOverlayControls, mapOverlayControlDefaults, createBaseMapSwitcher, editSketchStyleFunction, handleStyles, haloLineStyles, haloPointStyles } from "../utils/mapOverlayTools";
import type { BaseMapSwitcher } from "../utils/mapOverlayTools";
import { createOverlayBaseMaps } from "../utils/overlayBaseMaps";
import type { OverlayBaseMapItem } from "../utils/overlayBaseMaps";
import ContextHelp from "./editor-ui/ContextHelp.vue";
import DiagnosticFeedback from "./editor-ui/DiagnosticFeedback.vue";
import type { DiagnosticItem } from "./editor-ui/editorUiTypes";

const props = defineProps<{
  modelValue: [number, number][] | null;
  // 初期表示中心（範囲未設定時に使用）
  fallbackCenter?: [number, number];
  // 存在範囲(薄青表示 + スナップ + 描画クロップの境界)。未指定なら自由描画
  coverageLngLats?: [number, number][] | null;
  // アプリ対象範囲(薄緑表示 + スナップのみ。クロップはしない)
  appCoverageLngLats?: [number, number][] | null;
  // モーダルの文言(翻訳キー)。未指定なら利用範囲(envelope)用の既定文言
  titleKey?: string;
  helpKey?: string;
  // 凡例で赤の線（ここで指定する範囲）に付ける名前（翻訳キー）。呼び出し元ごとに中身が違う
  // （利用範囲・存在範囲・アプリ対象範囲・絞り込み範囲）。未指定なら利用範囲
  rangeLabelKey?: string;
  // 対象ベースマップのタイルをOSMの上に重ねて表示する(URLテンプレート定義済みの場合)。
  // タイルが実在する範囲を目視しながら正確に範囲指定できるようにするため
  overlayTms?: { url: string; minZoom?: number; maxZoom?: number } | null;
  // modelValue が未設定の場合に表示する「現在の有効範囲」ガイド(auto 値等)。
  // 描画は guideSource へ、確定しても modelValue は変更しない。
  fallbackBbox?: [number, number, number, number] | null;
  // 矩形に加えて多角形（頂点 3〜256）を指定できるようにする。アプリのソースの利用範囲の呼び出しだけが渡す。
  // 渡さない呼び出しは、画面も振る舞いも今までと同じ
  allowPolygon?: boolean;
}>();
const emit = defineEmits<{
  (e: "update:modelValue", value: [number, number][] | null): void;
  (e: "close"): void;
}>();

const { t } = useTranslation();

// モーダル冒頭のヘルプ p.small.text-muted は廃止し、
// タイトル横の ContextHelp (i) ボタン Popover へ文言を移す。動的切替ロジックは従来どおり
const helpText = computed(() => {
  const hasCoverage = Boolean(props.coverageLngLats || props.appCoverageLngLats);
  // 多角形を選んでいるときは、矩形の描き方の代わりに、描き方・直し方・頂点の消し方を出す（凡例の色の説明は続ける）
  if (props.allowPolygon && shape.value === "polygon") {
    return hasCoverage ? `${t("appedit.envelope_modal_help_polygon")} ${t("appedit.envelope_modal_help_with_coverage")}` : t("appedit.envelope_modal_help_polygon");
  }
  return t(props.helpKey || (hasCoverage ? "appedit.envelope_modal_help_with_coverage" : "appedit.envelope_modal_help"));
});
const mapElement = ref<HTMLDivElement | null>(null);
let map: Map | null = null;
let draw: Draw | null = null;
let modify: Modify | null = null;
let installed: Interaction[] = [];
// onMounted の await の間に小窓が閉じられたら、閉じた後に Map を作らない
let disposed = false;
// ui-map-overlay-proposal §5-5: 小窓にもベースマップの切り替えを置く（明るい OSM だけでは古地図の範囲を合わせにくい場合に備える）
const baseMapList = ref<OverlayBaseMapItem[]>([]);
const currentBaseMapID = ref("osm");
let baseMapSwitcher: BaseMapSwitcher | null = null;
const currentBaseMapLabel = (): string =>
  baseMapList.value.find((item) => item.mapID === currentBaseMapID.value)?.label ?? "";
const vectorSource = new VectorSource();
const coverageSource = new VectorSource();
const appCoverageSource = new VectorSource();
const currentBbox = ref<[number, number, number, number] | null>(null);

// 経緯度の直接入力欄（西・南・東・北）。地図で描いた矩形と双方向に同期する。
// 入力途中の文字列を失わないよう、反映は Enter か欄から離れたときだけに限る
const coordTexts = ref<Record<CoordField, string>>({ west: "", south: "", east: "", north: "" });
// 入力の検証エラー（矩形は変えず理由だけ出す）と、存在範囲へ切り詰めた事実の通知
const coordDiagnostics = ref<DiagnosticItem[]>([]);
const coordInvalid = ref<Record<CoordField, boolean>>({ west: false, south: false, east: false, north: false });
const cropNotice = ref(false);

// ---- 多角形（allowPolygon のときだけ使う） ----
type Shape = "rect" | "polygon";
type Bbox4 = [number, number, number, number];
interface EnvelopeState { shape: Shape; bbox: Bbox4 | null; ring: EnvelopeRing | null }
// 開いたときの形: 値が無い・矩形 → 矩形。それ以外（頂点 3 以上の矩形でない輪）→ 多角形。
// setup で決める（開いた直後に形の切り替えの色が動かないように）
const initialRing = props.allowPolygon ? normalizeEnvelopeRing(props.modelValue) : null;
const startsAsPolygon = Boolean(initialRing && !isAxisAlignedRect(initialRing));
const shape = ref<Shape>(startsAsPolygon ? "polygon" : "rect");
// 多角形の輪（頂点 3 つ以上そろったときだけ持つ。そろうまでは rows の下書きだけ）
const polygonRing = ref<EnvelopeRing | null>(startsAsPolygon ? initialRing : null);
// 頂点の表。輪があるときは輪の写し、無いときは入力途中の下書き
interface VertexRow { lng: string; lat: string }
const rows = ref<VertexRow[]>(startsAsPolygon && initialRing ? initialRing.map((p) => ({ lng: String(p[0]), lat: String(p[1]) })) : []);
const rowInvalid = ref<Array<{ lng: boolean; lat: boolean }>>(rows.value.map(() => ({ lng: false, lat: false })));
const vertexDiagnostics = ref<DiagnosticItem[]>([]);
const toRectNotice = ref(false);
const selectedRow = ref<number | null>(null);
const canUndo = ref(false);
const canRedo = ref(false);
const rowsElement = ref<HTMLDivElement | null>(null);
// 右クリックの頂点のメニュー（地図の上の位置と、消す頂点の番号）
const vertexMenu = ref<{ x: number; y: number; index: number } | null>(null);
let history: UndoStack<EnvelopeState> | null = null;
let leaveUndoScope: (() => void) | null = null;
const dialogRoot = ref<HTMLDivElement | null>(null);
const titleId = `envelope-modal-title-${Math.random().toString(36).slice(2, 8)}`;
const drawingActive = ref(false);
// 描いている途中に置いた頂点の数（3 つ未満の間は「確定」を押せない）
const sketchCount = ref(0);
let openerElement: HTMLElement | null = null;
const shapeFirstButton = ref<HTMLButtonElement | null>(null);
let removeMainMessageListener: (() => void) | undefined;
// 頂点の取っ手を、ポインタが近づく前から見えるようにする（Modify は近くへ寄るまで取っ手を出さない）。
// 多角形の輪の頂点（閉じる点は除く）に、取っ手と同じ様式の小さな点を打つ
const vertexDotStyles = handleStyles("#dc3545").map((style) => {
  const dot = style.clone();
  dot.setGeometry((feature) => {
    const geometry = feature.getGeometry();
    if (!(geometry instanceof Polygon)) return undefined;
    return new MultiPoint((geometry.getCoordinates()[0] ?? []).slice(0, -1));
  });
  return dot;
});
const vertexDotStyle = (feature: any) => (polygonMode.value && feature.getGeometry() instanceof Polygon ? vertexDotStyles : []);
const highlightSource = new VectorSource();
const highlightStyle = haloPointStyles("#dc3545", 9, { strokeColor: "#dc3545", strokeWidth: 2 });
const polygonMode = computed(() => Boolean(props.allowPolygon) && shape.value === "polygon");

const isGuide = ref(false);
// ui-map-overlay-proposal §5-6: 4 色の線はいずれも縁取りを付ける（§4.2）。編集中の図形（赤の範囲）は白 1.5px の halo と
// 濃い灰の細線、参考の図形（絞り込み範囲（自動）・存在範囲・アプリ対象範囲）は白の halo だけ
const boxStyle = haloLineStyles("#dc3545", 2, { fill: "rgba(220, 53, 69, 0.08)", dash: [6, 6] });

// fallbackBbox 用のガイド矩形（オレンジ点線）
const guideSource = new VectorSource();
const guideStyle = haloLineStyles("#fd7e14", 2, { fill: "rgba(253, 126, 20, 0.08)", dash: [6, 6], outline: false });

// 存在範囲: 薄い青のポリゴン
const coverageStyle = haloLineStyles("#0d6efd", 1.5, { fill: "rgba(13, 110, 253, 0.08)", outline: false });

// アプリ対象範囲: 薄い緑のポリゴン
const appCoverageStyle = haloLineStyles("#198754", 1.5, { fill: "rgba(25, 135, 84, 0.08)", outline: false });

function coverageBbox(): [number, number, number, number] | null {
  return envelopeToBbox(props.coverageLngLats ?? null);
}

function appCoverageBbox(): [number, number, number, number] | null {
  return envelopeToBbox(props.appCoverageLngLats ?? null);
}

function renderBbox(bbox: [number, number, number, number] | null, guide = false) {
  const target = guide ? guideSource : vectorSource;
  target.clear();
  if (!bbox) return;
  const extent = transformExtent(bbox, "EPSG:4326", "EPSG:3857");
  target.addFeature(new Feature({ geometry: fromExtent(extent) }));
}

onMounted(async () => {
  currentBbox.value = envelopeToBbox(props.modelValue);
  isGuide.value = false;
  if (props.allowPolygon) {
    if (startsAsPolygon) currentBbox.value = null;
    history = new UndoStack<EnvelopeState>(currentState());
    refreshHistoryFlags();
    leaveUndoScope = enterModalUndoScope();
    // キーボードだけで使えるよう、開いたら小窓の中（形の切り替え）へフォーカスを移し、閉じたら開いた所へ戻す
    openerElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    shapeFirstButton.value?.focus();
    document.addEventListener("keydown", onDocumentKeydown);
    document.addEventListener("pointerdown", onDocumentPointerDown, true);
    removeMainMessageListener = window.appEvents?.onMainProcessMessage?.(onMainProcessMessage);
  }
  // modelValue が未設定かつ fallbackBbox があれば、現在有効範囲をガイド表示する
  if (!currentBbox.value && props.fallbackBbox) {
    currentBbox.value = props.fallbackBbox;
    isGuide.value = true;
  }
  // 対象タイルのオーバーレイ(OSMの上、ガイド/描画レイヤの下)。
  // タイルが無い場所は404で透過し、下のOSMが見える=タイル実在範囲がそのまま視認できる。
  // 注意: XYZソースのminZoom(タイルグリッド最小ズーム)は絶対に設定しないこと。
  // 広域表示時にそのズームのタイルで全域を敷き詰めようとして(例: z15なら約10億枚)
  // レンダラーがフリーズ→クラッシュする。低ズームは404の透過に任せ、
  // 無駄なリクエストはレイヤ側のminZoom(表示ズーム閾値)で抑える。
  // 定義不備で失敗してもモーダル自体は使えるように、失敗時はオーバーレイなしで続行する
  let overlayLayers: TileLayer<XYZ>[] = [];
  try {
    if (props.overlayTms?.url) {
      const tmsMinZoom = props.overlayTms.minZoom ?? 0;
      // 提供域全域を一望して囲めるよう、minZoomの4段下のズームからオーバーレイを表示する
      // (それより下ではz=minZoomタイルの列挙がviewport比256倍を超えて危険なため描画しない)
      const overlayGateZoom = Math.max(0, tmsMinZoom - 4);
      overlayLayers = [
        new TileLayer({
          // レイヤminZoom(「viewズーム > minZoom で表示」の排他的閾値)で描画をゲートする。
          // このゲートがあることで、下のグリッドminZoomは高々4段階のアップスケール
          // (タイル列挙はviewport比≤256倍、実フェッチは提供域内+キャッシュされる404のみ)に収まる
          ...(overlayGateZoom > 0 ? { minZoom: overlayGateZoom } : {}),
          source: new XYZ({
            url: props.overlayTms.url,
            maxZoom: props.overlayTms.maxZoom ?? 18,
            // グリッドminZoom: minZoom未満のviewでもz=minZoomのタイルを拡大表示する。
            // レイヤゲートなしで設定すると広域表示時に全域分のタイル列挙
            // (z15なら約10億枚)でレンダラーがクラッシュするため、必ず上のゲートとセットで使う
            ...(tmsMinZoom > 0 ? { minZoom: tmsMinZoom } : {}),
          }),
        }),
      ];
    }
  } catch (e) {
    console.error("Failed to create overlay tile layer:", e);
  }
  const baseMaps = await createOverlayBaseMaps(
    i18next.language,
    currentBaseMapID.value,
    t("mapedit.control_basemap"),
  );
  if (disposed || !mapElement.value) return;
  baseMapList.value = baseMaps.items;
  if (!baseMaps.items.some((item) => item.mapID === currentBaseMapID.value)) {
    currentBaseMapID.value = baseMaps.items[0]?.mapID || "osm";
  }
  baseMaps.group.getLayers?.().forEach((layer: any) => {
    layer.setVisible(layer.get("mapID") === currentBaseMapID.value);
    layer.on("change:visible", () => {
      if (layer.getVisible()) {
        currentBaseMapID.value = layer.get("mapID");
        baseMapSwitcher?.refreshLabel();
      }
    });
  });

  map = new Map({
    target: mapElement.value!,
    layers: [
      baseMaps.group,
      ...overlayLayers,
      new VectorLayer({ source: appCoverageSource, style: appCoverageStyle }),
      new VectorLayer({ source: coverageSource, style: coverageStyle }),
      new VectorLayer({ source: guideSource, style: guideStyle }),
      new VectorLayer({ source: vectorSource, style: boxStyle }),
      new VectorLayer({ source: vectorSource, style: vertexDotStyle as any }),
      new VectorLayer({ source: highlightSource, style: highlightStyle }),
    ],
    view: new View({ center: [0, 0], zoom: 2 }),
    // ui-map-overlay-proposal §5-3: 小窓も MapEdit・POI と同じ部品の名前を使う
    controls: mapOverlayControlDefaults({
      zoomIn: t("mapedit.control_zoom_in"),
      zoomOut: t("mapedit.control_zoom_out"),
      resetRotation: t("mapedit.control_reset_rotation"),
    }),
  });

  // ui-map-overlay-proposal §5-4: ベースマップの切り替え（右上。今の選択の名前を札に出し、クリックで開く）
  baseMapSwitcher = createBaseMapSwitcher({
    tipLabel: t("mapedit.control_basemap"),
    labelOf: currentBaseMapLabel,
  });
  map.addControl(baseMapSwitcher.control);
  const coverage = coverageBbox();
  if (coverage) {
    const extent = transformExtent(coverage, "EPSG:4326", "EPSG:3857");
    coverageSource.addFeature(new Feature({ geometry: fromExtent(extent) }));
  }
  const appCoverage = appCoverageBbox();
  if (appCoverage) {
    const extent = transformExtent(appCoverage, "EPSG:4326", "EPSG:3857");
    appCoverageSource.addFeature(new Feature({ geometry: fromExtent(extent) }));
  }
  if (polygonMode.value) renderRing(polygonRing.value);
  else renderBbox(currentBbox.value, isGuide.value);
  // 既存データが退化した範囲(空/一点)でもモーダルの初期化を止めない
  try {
    const fitTarget = currentBbox.value || (polygonRing.value ? ringBbox(polygonRing.value) : null) || coverage || appCoverage;
    if (fitTarget) {
      const extent = transformExtent(fitTarget, "EPSG:4326", "EPSG:3857");
      map.getView().fit(extent, { padding: [40, 40, 40, 40], maxZoom: 16 });
    } else if (props.fallbackCenter) {
      const extent = transformExtent(
        [props.fallbackCenter[0] - 0.05, props.fallbackCenter[1] - 0.05, props.fallbackCenter[0] + 0.05, props.fallbackCenter[1] + 0.05],
        "EPSG:4326",
        "EPSG:3857",
      );
      map.getView().fit(extent, { maxZoom: 14 });
    }
  } catch (e) {
    console.error("Failed to fit initial extent:", e);
  }
  installInteractions();
  mapElement.value.addEventListener("contextmenu", onMapContextMenu);
  // 地図を動かしたら、右クリックのメニューは閉じる（頂点の位置から離れるため）
  map.on("movestart", () => { vertexMenu.value = null; });

  // 住所検索(ジオコーディング)で希望地域へ一気に移動できるようにする。
  // MapEditのベースマップ側と同じ設定・挙動(選択時にビューをfit、ピンは表示しない)
  const geocoder = new Geocoder("nominatim", {
    provider: "osm",
    lang: "en-US",
    placeholder: t("mapedit.control_put_address"),
    limit: 5,
    keepOpen: false,
  });
  geocoder.on("addresschosen", () => {
    if (geocoder.getLayer && geocoder.getLayer()) {
      geocoder.getLayer().getSource().clear();
    }
  });
  map.addControl(geocoder);

  // 地図の上に重ねる部品を 配置へ並べる（左上の一列・右下の帰属表示）
  layoutMapOverlayControls(mapElement.value, mapElement.value?.querySelector('.map-overlay-tools'), { searchAddress: t("mapedit.control_search_address") });

  // モーダル挿入直後はレイアウト確定前でOpenLayersがサイズ0を掴むことがあるため、
  // 描画フレーム後にサイズを再計測する(モーダル内地図の定番対策)
  requestAnimationFrame(() => map?.updateSize());
});

onBeforeUnmount(() => {
  // 取り消しの札は先に外す（後ろの処理が失敗しても、背後のアプリ編集の取り消しが止まったままにならない）
  leaveUndoScope?.();
  leaveUndoScope = null;
  disposed = true;
  document.removeEventListener("keydown", onDocumentKeydown);
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  removeMainMessageListener?.();
  if (openerElement?.isConnected) openerElement.focus();
  openerElement = null;
  mapElement.value?.removeEventListener("contextmenu", onMapContextMenu);
  map?.setTarget(undefined);
  map = null;
  baseMapSwitcher = null;
  if (typeof window !== "undefined" && (window as any).envelopeModalDebug) {
    delete (window as any).envelopeModalDebug;
  }
});

// 形の切り替えで地図の高さが変わる（多角形は頂点の表のぶん低い）ので、レイアウトが決まってから地図の大きさを測り直す。
// 測り直す前は画面の位置と座標がずれ、描き始めの点と閉じる点が合わなくなる
watch(polygonMode, () => {
  void nextTick(() => {
    map?.updateSize();
    requestAnimationFrame(() => map?.updateSize());
  });
});

watch(currentBbox, (bbox) => {
  // drawend後のfeatureはそのまま表示に使うため、クリア時のみ再描画
  if (!bbox && !polygonMode.value) {
    vectorSource.clear();
    guideSource.clear();
  }
  // 矩形の変化を入力欄へ反映する（描き直し・クリア・手入力の反映すべて）
  syncFieldsFromBbox(bbox);
});

function syncFieldsFromBbox(bbox: [number, number, number, number] | null) {
  for (const field of COORD_FIELDS) {
    const index = field === "west" ? 0 : field === "south" ? 1 : field === "east" ? 2 : 3;
    coordTexts.value[field] = bbox ? String(round6(bbox[index])) : "";
  }
}

// ---- 取り消し・やり直し（allowPolygon のときだけ。小窓の中の履歴で、確定でアプリ文書へ 1 件だけ積む） ----
function cloneRing(ring: EnvelopeRing | null): EnvelopeRing | null {
  return ring ? ring.map((p) => [p[0], p[1]] as EnvelopePoint) : null;
}

function currentState(): EnvelopeState {
  return {
    shape: shape.value,
    bbox: currentBbox.value ? ([...currentBbox.value] as Bbox4) : null,
    ring: cloneRing(polygonRing.value),
  };
}

function refreshHistoryFlags() {
  canUndo.value = history?.canUndo() ?? false;
  canRedo.value = history?.canRedo() ?? false;
}

// 1 件になる単位: 描き終わり・頂点の移動の終わり・頂点の追加と削除・表の欄の反映・形の切り替え・クリア・切り詰め
function pushHistory() {
  if (!props.allowPolygon || !history) return;
  const next = currentState();
  if (JSON.stringify(next) === JSON.stringify(history.current())) return;
  history.push(next);
  refreshHistoryFlags();
}

function applyState(state: EnvelopeState) {
  shape.value = state.shape;
  currentBbox.value = state.bbox ? ([...state.bbox] as Bbox4) : null;
  polygonRing.value = cloneRing(state.ring);
  isGuide.value = false;
  cropNotice.value = false;
  toRectNotice.value = false;
  vertexDiagnostics.value = [];
  setCoordFeedback([], NO_COORD_INVALID);
  guideSource.clear();
  highlightSource.clear();
  if (state.shape === "polygon") {
    renderRing(state.ring);
    syncRowsFromRing(state.ring);
  } else {
    rows.value = [];
    renderBbox(state.bbox);
    syncFieldsFromBbox(state.bbox);
  }
  installInteractions();
}

function undo() {
  if (!history?.canUndo()) return;
  history.undo();
  applyState(history.current());
  refreshHistoryFlags();
}

function redo() {
  if (!history?.canRedo()) return;
  history.redo();
  applyState(history.current());
  refreshHistoryFlags();
}

// 小窓の取り消し: キーボード（Ctrl／Cmd＋Z・Shift 付きでやり直し・Ctrl＋Y）と、メニューの取り消し。
// 入力欄の中では効かせない（欄の文字の取り消しに任せる）。描いている最中は Esc・Backspace を描画の中止・1 点戻しに使う
function onDocumentKeydown(event: KeyboardEvent) {
  if (!props.allowPolygon) return;
  const target = event.target as Element | null;
  if (event.metaKey || event.ctrlKey) {
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    if (isEditableElement(target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "z" && !event.shiftKey) undo();
    else redo();
    return;
  }
  if (event.key === "Escape" && vertexMenu.value) {
    vertexMenu.value = null;
    event.stopPropagation();
    return;
  }
  if (drawingActive.value && draw && !isEditableElement(target)) {
    if (event.key === "Escape") {
      draw.abortDrawing();
      event.stopPropagation();
    } else if (event.key === "Backspace") {
      draw.removeLastPoint();
      event.preventDefault();
    }
  }
}

// 小窓の中で Tab が回る（最後の次は最初、最初の前は最後）。背後のカードへ出ない
function onDialogKeydown(event: KeyboardEvent) {
  if (!props.allowPolygon || event.key !== "Tab") return;
  const root = dialogRoot.value;
  if (!root) return;
  const focusable = Array.from(
    root.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'),
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (!(active instanceof Element) || !root.contains(active)) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

// メニューの外を押したら閉じる
function onDocumentPointerDown(event: PointerEvent) {
  if (!vertexMenu.value) return;
  if ((event.target as Element | null)?.closest?.(".envelope-vertex-menu")) return;
  vertexMenu.value = null;
}

function onMainProcessMessage(message: string) {
  if (message !== "menu:undo" && message !== "menu:redo") return;
  if (isEditableElement(document.activeElement)) return;
  if (message === "menu:undo") undo();
  else redo();
}

// ---- 多角形の描画・表示 ----
function ringToCoordinates(ring: EnvelopeRing): number[][][] {
  return [[...ring, ring[0]].map((p) => fromLonLat(p))];
}

function renderRing(ring: EnvelopeRing | null) {
  if (!ring) {
    vectorSource.clear();
    return;
  }
  const features = vectorSource.getFeatures();
  const geometry = features.length === 1 ? features[0].getGeometry() : null;
  if (geometry instanceof Polygon) {
    geometry.setCoordinates(ringToCoordinates(ring));
    return;
  }
  vectorSource.clear();
  vectorSource.addFeature(new Feature({ geometry: new Polygon(ringToCoordinates(ring)) }));
}

function ringFromGeometry(geometry: unknown): EnvelopeRing | null {
  if (!(geometry instanceof Polygon)) return null;
  const outer = geometry.getCoordinates()[0] ?? [];
  return normalizeEnvelopeRing(outer.map((c) => toLonLat(c)));
}

function syncRowsFromRing(ring: EnvelopeRing | null) {
  rows.value = ring ? ring.map((p) => ({ lng: String(p[0]), lat: String(p[1]) })) : [];
  rowInvalid.value = rows.value.map(() => ({ lng: false, lat: false }));
}

function sameRing(a: EnvelopeRing | null, b: EnvelopeRing | null): boolean {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1]);
}

// 変えた頂点の番号（表の見える所へ送る行）。最初に違う頂点。増減したときは増減の位置
function changedIndex(prev: EnvelopeRing | null, next: EnvelopeRing): number {
  if (!prev) return 0;
  const n = Math.min(prev.length, next.length);
  for (let i = 0; i < n; i++) if (prev[i][0] !== next[i][0] || prev[i][1] !== next[i][1]) return i;
  return Math.max(0, n - (next.length < prev.length ? 1 : 0)) % next.length;
}

function scrollRowIntoView(index: number) {
  void nextTick(() => {
    rowsElement.value?.querySelector<HTMLElement>(`[data-vertex-row="${index}"]`)?.scrollIntoView({ block: "nearest" });
  });
}

// 頂点の強調（地図の丸）: 表の行にフォーカスがあるときだけ、その頂点の今の位置に置く。無ければ消す
function updateHighlight() {
  highlightSource.clear();
  const ring = polygonRing.value;
  const index = selectedRow.value;
  const active = document.activeElement;
  if (!ring || index === null || index >= ring.length) return;
  if (!(active instanceof Element) || !rowsElement.value?.contains(active)) return;
  highlightSource.addFeature(new Feature({ geometry: new Point(fromLonLat(ring[index])) }));
}

interface CommitOptions {
  /** 表の欄から入れた値。使えないときは入れた文字を消さず、その行に赤を付けて理由を出す */
  rowIndex?: number;
  /** 頂点が 256 を超えたための失敗（理由の文を替える） */
  tooMany?: boolean;
  /** 入れた頂点が画面の外なら、地図を寄せる */
  fit?: boolean;
}

// 輪を使えないときの扱い: 前の輪へ戻し、理由を出す。表の欄から入れたときは、入れた文字を残して赤にする
function failCommit(prev: EnvelopeRing | null, messageKey: string, key: string, options: CommitOptions): false {
  vertexDiagnostics.value = [{ key, severity: "danger", message: t(messageKey) }];
  renderRing(prev);
  if (options.rowIndex !== undefined && rowInvalid.value[options.rowIndex]) {
    rowInvalid.value[options.rowIndex] = { lng: true, lat: true };
  } else {
    syncRowsFromRing(prev);
  }
  return false;
}

/**
 * 多角形の輪を確定する。存在範囲があれば外接の矩形で切り取り（矩形の切り詰めと同じ規則・同じ知らせ）、
 * 描き直す・表を写す・履歴へ積む。入れた輪が使えないとき（頂点が 256 を超える・存在範囲と重ならない）は前の輪へ戻して理由を出す
 */
function commitRing(entered: EnvelopeRing | null, prev: EnvelopeRing | null, options: CommitOptions = {}): boolean {
  if (!entered) {
    return options.tooMany
      ? failCommit(prev, "appedit.envelope_polygon_error_too_many", "polygon-too-many", options)
      : failCommit(prev, "appedit.envelope_polygon_error_incomplete", "polygon-incomplete", options);
  }
  let result = entered;
  let cropped = false;
  const coverage = coverageBbox();
  if (coverage) {
    const clipped = clipRingToBbox(entered, coverage);
    if (!clipped) return failCommit(prev, "appedit.envelope_coord_no_overlap", "no-overlap", options);
    // 切り取りで頂点が増えて上限（256）を超えたら、切り取り後の値は持てない。前の輪へ戻す
    const limited = normalizeEnvelopeRing(clipped);
    if (!limited) return failCommit(prev, "appedit.envelope_polygon_error_too_many", "polygon-too-many", options);
    cropped = !sameRing(limited, entered);
    result = limited;
  }
  polygonRing.value = result;
  isGuide.value = false;
  cropNotice.value = cropped;
  toRectNotice.value = false;
  vertexDiagnostics.value = [];
  renderRing(result);
  syncRowsFromRing(result);
  updateHighlight();
  pushHistory();
  scrollRowIntoView(changedIndex(prev, result));
  if (options.fit) {
    const bbox = ringBbox(result);
    if (bbox) fitViewToBboxIfNeeded(bbox);
  }
  return true;
}

// ---- 閉じる所（最初の頂点）の目印 ----
// 描いている間、最初に置いた頂点を、ほかの頂点（小さい点）より大きい丸で描く。3 つ置いたら、その丸のそばに閉じ方を出す
const firstVertexStyle = new Style({
  image: new CircleStyle({
    radius: 12,
    fill: new Fill({ color: "rgba(255, 255, 255, 0.75)" }),
    stroke: new Stroke({ color: "#dc3545", width: 3 }),
  }),
  geometry: (feature) => {
    const geometry = feature.getGeometry();
    const first = geometry instanceof Polygon ? geometry.getCoordinates()[0]?.[0] : geometry instanceof LineString ? geometry.getCoordinates()[0] : undefined;
    return first ? new Point(first) : undefined;
  },
});
function drawStyleWithFirstVertex(base: StyleFunction): StyleFunction {
  return (feature, resolution) => {
    const styles = base(feature, resolution);
    const type = feature.getGeometry()?.getType();
    if (type !== "Polygon" && type !== "LineString") return styles;
    return [...(Array.isArray(styles) ? styles : styles ? [styles] : []), firstVertexStyle];
  };
}
let closeHint: Overlay | null = null;
function showCloseHint(coordinate: number[]) {
  if (!map) return;
  if (!closeHint) {
    const element = document.createElement("div");
    element.className = "envelope-close-hint";
    element.setAttribute("data-testid", "envelope-polygon-close-hint");
    element.setAttribute("role", "note");
    closeHint = new Overlay({ element, positioning: "bottom-center", offset: [0, -18], stopEvent: false });
    map.addOverlay(closeHint);
  }
  closeHint.getElement()!.textContent = t("appedit.envelope_polygon_close_here");
  closeHint.setPosition(coordinate);
}
function hideCloseHint() {
  closeHint?.setPosition(undefined);
}

// ---- 地図の操作（描く・直す・吸いつく） ----
function installInteractions() {
  if (!map) return;
  for (const interaction of installed) {
    map.removeInteraction(interaction);
    interaction.dispose();
  }
  installed = [];
  draw = null;
  modify = null;
  drawingActive.value = false;
  sketchCount.value = 0;
  const style = editSketchStyleFunction("#dc3545");
  hideCloseHint();
  if (polygonMode.value && polygonRing.value) {
    // 形を持っているときは Draw を止めて Modify だけを働かせる（「クリア」で Draw に戻る）。辺をドラッグすると頂点が増え、Alt＋クリックで頂点を消す
    modify = new Modify({ source: vectorSource, style });
    modify.on("modifyend", (event) => {
      const prev = polygonRing.value;
      const geometry = event.features.item(0)?.getGeometry();
      const entered = ringFromGeometry(geometry);
      const count = geometry instanceof Polygon ? (geometry.getCoordinates()[0]?.length ?? 1) - 1 : 0;
      commitRing(entered, prev, { tooMany: count > ENVELOPE_MAX_VERTICES });
    });
    installed.push(modify);
  } else if (polygonMode.value) {
    // Shift＋ドラッグの手描き（freehand）は使わない。頂点は 1 つずつ置く
    draw = new Draw({ source: vectorSource, type: "Polygon", style: drawStyleWithFirstVertex(style), freehandCondition: never });
    draw.on("drawstart", (event) => {
      drawingActive.value = true;
      sketchCount.value = 0;
      // 置いた頂点の数: 描いている輪は [頂点…, 動いている点, 先頭] なので 2 を引く
      const sketch = event.feature.getGeometry();
      if (sketch instanceof Polygon) {
        sketch.on("change", () => {
          sketchCount.value = Math.max(0, (sketch.getCoordinates()[0]?.length ?? 0) - 2);
          // 3 つ置いたら、閉じる所（最初の頂点）のそばに「ここを押すと閉じます」を出す
          const first = sketch.getCoordinates()[0]?.[0];
          if (sketchCount.value >= ENVELOPE_MIN_VERTICES && first) showCloseHint(first);
          else hideCloseHint();
        });
      }
      vectorSource.clear();
      guideSource.clear();
      rows.value = [];
      vertexDiagnostics.value = [];
      cropNotice.value = false;
      toRectNotice.value = false;
    });
    draw.on("drawabort", () => { drawingActive.value = false; sketchCount.value = 0; hideCloseHint(); });
    draw.on("drawend", (event) => {
      drawingActive.value = false;
      sketchCount.value = 0;
      hideCloseHint();
      const entered = ringFromGeometry(event.feature.getGeometry());
      const sketchGeometry = event.feature.getGeometry();
      const count = sketchGeometry instanceof Polygon ? (sketchGeometry.getCoordinates()[0]?.length ?? 1) - 1 : 0;
      // Draw は drawend の後に自分の feature を source へ足すので、描き直しは次の tick に回す
      void Promise.resolve().then(() => {
        commitRing(entered, null, { tooMany: count > ENVELOPE_MAX_VERTICES });
        installInteractions();
      });
    });
    installed.push(draw);
  } else {
    draw = new Draw({
      source: vectorSource,
      type: "Circle",
      geometryFunction: createBox(),
      // 描画中の線を編集中の図形の色にそろえ、縁取りを付ける
      style,
    });
    draw.on("drawstart", () => {
      vectorSource.clear();
      guideSource.clear();
      isGuide.value = false;
      cropNotice.value = false;
      setCoordFeedback([], { west: false, south: false, east: false, north: false });
    });
    draw.on("drawend", (event) => {
      const geometry = event.feature.getGeometry();
      if (!geometry) return;
      const extent = transformExtent(geometry.getExtent(), "EPSG:3857", "EPSG:4326");
      const entered: [number, number, number, number] = [
        round6(extent[0]),
        round6(extent[1]),
        round6(extent[2]),
        round6(extent[3]),
      ];
      const cropped = cropToCoverage(entered, coverageBbox());
      currentBbox.value = cropped;
      isGuide.value = false;
      // 描いた範囲も存在範囲へ切り詰めたときは、そのことを短く知らせる
      cropNotice.value = Boolean(cropped && !bboxEquals(cropped, entered));
      // クロップ結果を正として矩形を描き直す
      renderBbox(cropped);
      pushHistory();
    });
    installed.push(draw);
  }
  for (const interaction of installed) map.addInteraction(interaction);
  // 存在範囲/アプリ対象範囲の辺・頂点へポインタをスナップさせる(Drawより後に追加)。多角形は自分の頂点どうしにも吸いつく
  const snaps: Snap[] = [];
  if (coverageBbox()) snaps.push(new Snap({ source: coverageSource }));
  if (appCoverageBbox()) snaps.push(new Snap({ source: appCoverageSource }));
  if (modify) snaps.push(new Snap({ source: vectorSource }));
  for (const snap of snaps) {
    map.addInteraction(snap);
    installed.push(snap);
  }
}

// ---- 右クリックの頂点のメニュー ----
function nearestVertex(pixel: number[]): number | null {
  const ring = polygonRing.value;
  if (!map || !ring) return null;
  let best: number | null = null;
  let bestDistance = 14;
  ring.forEach((point, index) => {
    const vertexPixel = map!.getPixelFromCoordinate(fromLonLat(point));
    if (!vertexPixel) return;
    const distance = Math.hypot(vertexPixel[0] - pixel[0], vertexPixel[1] - pixel[1]);
    if (distance <= bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

function onMapContextMenu(event: MouseEvent) {
  if (!map || !polygonMode.value || !polygonRing.value) return;
  const rect = mapElement.value!.getBoundingClientRect();
  const pixel = [event.clientX - rect.left, event.clientY - rect.top];
  const index = nearestVertex(pixel);
  if (index === null) {
    vertexMenu.value = null;
    return;
  }
  event.preventDefault();
  vertexMenu.value = { x: pixel[0], y: pixel[1], index };
}

function removeVertexFromMenu() {
  const menu = vertexMenu.value;
  vertexMenu.value = null;
  if (menu) removeVertex(menu.index);
}

// ---- 頂点の表 ----
const vertexLimitReached = computed(() => Boolean(polygonRing.value && polygonRing.value.length >= ENVELOPE_MAX_VERTICES));
const canRemoveVertex = computed(() => !polygonRing.value || polygonRing.value.length > ENVELOPE_MIN_VERTICES);

function removeVertex(index: number) {
  const ring = polygonRing.value;
  if (!ring) {
    rows.value = rows.value.filter((_, i) => i !== index);
    rowInvalid.value = rowInvalid.value.filter((_, i) => i !== index);
    vertexDiagnostics.value = [];
    return;
  }
  if (ring.length <= ENVELOPE_MIN_VERTICES) return;
  // 消した後は行の番号がずれるので、選んでいる行を先に外す（地図の丸が古い位置に残らない）
  selectedRow.value = null;
  commitRing(ring.filter((_, i) => i !== index), ring);
}

function addVertex() {
  const ring = polygonRing.value;
  if (!ring) {
    // 3 つそろうまでは下書きの行を足す
    rows.value = [...rows.value, { lng: "", lat: "" }];
    rowInvalid.value = [...rowInvalid.value, { lng: false, lat: false }];
    focusRowInput(rows.value.length - 1);
    return;
  }
  if (ring.length >= ENVELOPE_MAX_VERTICES) return;
  // 選んでいる行（無ければ最後）の次の辺の中点に 1 つ足す
  const from = selectedRow.value !== null && selectedRow.value < ring.length ? selectedRow.value : ring.length - 1;
  const a = ring[from];
  const b = ring[(from + 1) % ring.length];
  const mid = midpointMercator(a, b);
  const next = [...ring.slice(0, from + 1), mid, ...ring.slice(from + 1)];
  commitRing(normalizeEnvelopeRing(next), ring);
  selectedRow.value = from + 1;
  focusRowInput(from + 1);
}

function focusRowInput(index: number) {
  void nextTick(() => {
    const input = rowsElement.value?.querySelector<HTMLInputElement>(`[data-vertex-row="${index}"] input`);
    input?.focus();
    input?.scrollIntoView({ block: "nearest" });
  });
}

// 行の欄の反映（Enter か欄から離れたとき。検査は 4 欄と同じ段取り）
function applyRow(index: number) {
  const row = rows.value[index];
  if (!row) return;
  const outcome = evaluateVertexInput(row.lng, row.lat, t);
  const ring = polygonRing.value;
  if (outcome.kind === "blank") {
    // 2 欄とも空: 輪があるときは前の値へ戻す。下書きは空のまま待つ
    if (ring) {
      rows.value[index] = { lng: String(ring[index][0]), lat: String(ring[index][1]) };
      rowInvalid.value[index] = { lng: false, lat: false };
    }
    if (!ring) tryCreateRingFromRows();
    return;
  }
  if (outcome.kind === "invalid") {
    rowInvalid.value[index] = outcome.invalid;
    vertexDiagnostics.value = outcome.diagnostics;
    return;
  }
  rowInvalid.value[index] = { lng: false, lat: false };
  vertexDiagnostics.value = [];
  if (!ring) {
    rows.value[index] = { lng: String(outcome.point[0]), lat: String(outcome.point[1]) };
    tryCreateRingFromRows();
    return;
  }
  if (ring[index][0] === outcome.point[0] && ring[index][1] === outcome.point[1]) {
    // 同じ値を入れ直しただけ（Enter 直後の change も含む）。欄の表記だけ整える
    rows.value[index] = { lng: String(outcome.point[0]), lat: String(outcome.point[1]) };
    return;
  }
  const next = ring.map((p, i) => (i === index ? outcome.point : p) as EnvelopePoint);
  commitRing(normalizeEnvelopeRing(next), ring, { rowIndex: index, fit: true });
}

// 下書きの行がすべて正しい値で 3 つ以上そろったら、輪を作る
function tryCreateRingFromRows() {
  if (polygonRing.value || rows.value.length < ENVELOPE_MIN_VERTICES) return;
  const points: EnvelopePoint[] = [];
  for (const row of rows.value) {
    const outcome = evaluateVertexInput(row.lng, row.lat, t);
    if (outcome.kind !== "apply") return;
    points.push(outcome.point);
  }
  const ring = normalizeEnvelopeRing(points);
  if (!ring) return;
  // 使えないとき（存在範囲と重ならない）は、入れた行を消さずに赤にして理由を出す
  if (commitRing(ring, null, { rowIndex: rows.value.length - 1, fit: true })) installInteractions();
}

function onRowFocus(index: number) {
  selectedRow.value = index;
  updateHighlight();
}

function onRowBlur() {
  highlightSource.clear();
}

// ---- 形の切り替え ----
function setShape(next: Shape) {
  if (!props.allowPolygon || shape.value === next) return;
  isGuide.value = false;
  cropNotice.value = false;
  toRectNotice.value = false;
  vertexDiagnostics.value = [];
  setCoordFeedback([], NO_COORD_INVALID);
  guideSource.clear();
  highlightSource.clear();
  if (next === "polygon") {
    // 矩形 → 多角形: 4 隅がそのまま 4 頂点になる（減るものは無い）
    const ring = currentBbox.value ? (bboxToEnvelope(currentBbox.value) as EnvelopeRing) : null;
    shape.value = "polygon";
    polygonRing.value = ring;
    currentBbox.value = null;
    syncRowsFromRing(ring);
    renderRing(ring);
  } else {
    // 多角形 → 矩形: 外接の矩形に置き換える（「元に戻す」で戻せる）
    const ring = polygonRing.value;
    const bbox = ring ? ringBbox(ring) : null;
    const wasShape = ring ? !isAxisAlignedRect(ring) : false;
    shape.value = "rect";
    polygonRing.value = null;
    rows.value = [];
    currentBbox.value = bbox ? ([round6(bbox[0]), round6(bbox[1]), round6(bbox[2]), round6(bbox[3])] as Bbox4) : null;
    renderBbox(currentBbox.value);
    syncFieldsFromBbox(currentBbox.value);
    toRectNotice.value = wasShape;
  }
  installInteractions();
  pushHistory();
}

// 多角形の形の診断: 頂点がそろわない・辺が交わる・面積が無い（赤。確定させない）と、
// 頂点の平均の点が形の外にある（黄。Core の引き戻しが効かない向きがある）
const polygonIssues = computed<DiagnosticItem[]>(() => {
  if (!polygonMode.value) return [];
  const items: DiagnosticItem[] = [];
  const ring = polygonRing.value;
  if (!ring) {
    // 描いている途中で頂点が 3 つに足りない間、または表の下書きがそろわない間は、確定させない
    const drawingShort = drawingActive.value && sketchCount.value > 0 && sketchCount.value < ENVELOPE_MIN_VERTICES;
    if (drawingShort || rows.value.length > 0) items.push({ key: "polygon-incomplete", severity: "danger", message: t("appedit.envelope_polygon_error_incomplete") });
    return items;
  }
  // 面積の検査を先にする（一直線の形は辺が重なって「交わる」とも判定されるが、言うべきは「広さが無い」こと）
  if (Math.abs(ringArea(ring)) < 1e-12) items.push({ key: "polygon-area", severity: "danger", message: t("appedit.envelope_polygon_error_area") });
  else if (ringSelfIntersects(ring)) items.push({ key: "polygon-crossing", severity: "danger", message: t("appedit.envelope_polygon_error_crossing") });
  else if (!meanVertexInside(ring)) items.push({ key: "polygon-pullback", severity: "warning", message: t("appedit.envelope_polygon_warn_pullback") });
  return items;
});

function setCoordFeedback(items: DiagnosticItem[], invalid: Record<CoordField, boolean>) {
  coordDiagnostics.value = items;
  coordInvalid.value = { ...invalid };
}

// 入れた値が今の画面の外にあるときは、地図をその矩形へ合わせる
function fitViewToBboxIfNeeded(bbox: [number, number, number, number]) {
  if (!map) return;
  try {
    const view = map.getView();
    const size = map.getSize();
    if (!size) return;
    const extent = transformExtent(bbox, "EPSG:4326", "EPSG:3857");
    if (!containsExtent(view.calculateExtent(size), extent)) {
      view.fit(extent, { padding: [40, 40, 40, 40], maxZoom: 16 });
    }
  } catch (e) {
    console.error("Failed to fit view to entered extent:", e);
  }
}

// 経緯度の入力を矩形へ反映する（Enter か欄から離れたとき）。
// 検査の段取り・理由の文言は envelopeCoordInput の共通関数（小窓と AppSourceEditor で同じ）
function applyFieldInputs() {
  const outcome = evaluateCoordInputs(coordTexts.value, coverageBbox(), t);
  if (outcome.kind === "clear") {
    // 欄が空 = 範囲なし。「範囲をクリア」と同じ扱いにする
    clearBox();
    return;
  }
  if (outcome.kind === "invalid") {
    // 4つ揃うまで矩形は作らない（途中の入力も消さない）。正しくない値があるときも
    // 矩形を変えずに理由だけ出す
    setCoordFeedback(outcome.diagnostics, outcome.invalid);
    return;
  }
  // Enter 直後に change が来ても二度反映しない（切り詰めた通知も消さない）。
  // ガイド表示中に値を変えずに Enter したときも、自動のまま（手動の範囲にしない）
  if (currentBbox.value && bboxEquals(currentBbox.value, outcome.cropped)) {
    syncFieldsFromBbox(currentBbox.value);
    setCoordFeedback([], NO_COORD_INVALID);
    return;
  }
  isGuide.value = false;
  currentBbox.value = outcome.cropped;
  guideSource.clear();
  renderBbox(outcome.cropped);
  fitViewToBboxIfNeeded(outcome.cropped);
  // 描いたときと同じく存在範囲の内側へ切り詰めたときは、そのことを短く知らせる
  cropNotice.value = outcome.wasCropped;
  setCoordFeedback([], NO_COORD_INVALID);
  pushHistory();
}

// 欄に正しくない値が残っている間は確定させない（古い矩形を黙って保存しない）
const diagnosticItems = computed<DiagnosticItem[]>(() => [
  ...coordDiagnostics.value,
  ...vertexDiagnostics.value,
  ...polygonIssues.value,
  ...(cropNotice.value ? [{ key: "cropped", severity: "warning" as const, message: t("appedit.envelope_coord_cropped") }] : []),
  ...(toRectNotice.value ? [{ key: "to-rect", severity: "warning" as const, message: t("appedit.envelope_polygon_to_rect_notice") }] : []),
]);
const hasCoordError = computed(() => diagnosticItems.value.some((item) => item.severity === "danger"));

function clearBox() {
  currentBbox.value = null;
  isGuide.value = false;
  cropNotice.value = false;
  toRectNotice.value = false;
  setCoordFeedback([], { west: false, south: false, east: false, north: false });
  vectorSource.clear();
  guideSource.clear();
  if (props.allowPolygon) {
    // 多角形は輪も下書きの表も空にして、描く道具（Draw）へ戻す
    polygonRing.value = null;
    rows.value = [];
    rowInvalid.value = [];
    vertexDiagnostics.value = [];
    highlightSource.clear();
    vertexMenu.value = null;
    installInteractions();
    pushHistory();
  }
}

async function confirm() {
  // 描いている途中で押したとき: 頂点が 3 つ以上なら形を閉じてから確定する（3 つ未満の間は押せない）
  if (polygonMode.value && drawingActive.value && draw) {
    if (sketchCount.value < ENVELOPE_MIN_VERTICES) return;
    draw.finishDrawing();
    // drawend の後の輪の確定（次の tick）が済むのを待つ
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (!polygonRing.value || hasCoordError.value) return;
  }
  // 何も変えずに確定したときは、閉じるだけにする（7 桁以上の値・閉じた輪も、保存済みの値を書き換えない）
  if (props.allowPolygon && history && !history.canUndo() && !isGuide.value) {
    emit("close");
    return;
  }
  // ガイド表示中に確定しても modelValue は変更しない(手動確定なし = auto のまま)
  if (!isGuide.value) {
    if (polygonMode.value) emit("update:modelValue", polygonRing.value ? cloneRing(polygonRing.value) : null);
    else emit("update:modelValue", currentBbox.value ? bboxToEnvelope(currentBbox.value) : null);
  }
  emit("close");
}

// e2e の口（testDebug と同じ window.isE2E の条件。製品では置かない）。
// 矩形そのものを確かめるため、描画レイヤの feature の extent を EPSG:4326 へ戻して渡す
if (typeof window !== "undefined" && (window as any).isE2E) {
  (window as any).envelopeModalDebug = {
    featureExtents4326: () =>
      vectorSource.getFeatures().map((feature) => {
        const geometry = feature.getGeometry();
        return geometry ? transformExtent(geometry.getExtent(), "EPSG:3857", "EPSG:4326") : [];
      }),
    bbox: () => currentBbox.value,
    // 頂点の強調（地図の丸）の位置（経緯度）
    highlight: () => highlightSource.getFeatures().map((feature) => {
      const geometry = feature.getGeometry();
      return geometry instanceof Point ? toLonLat(geometry.getCoordinates()).map((v) => Math.round(v * 1e6) / 1e6) : [];
    }),
    shape: () => shape.value,
    ring: () => cloneRing(polygonRing.value),
    featureCount: () => vectorSource.getFeatures().length,
    // 頂点（経緯度）の画面上の位置。地図の上の操作（ドラッグ・右クリック）の座標に使う
    vertexScreenPoints: () => {
      if (!map || !mapElement.value || !polygonRing.value) return [];
      map.renderSync();
      const rect = mapElement.value.getBoundingClientRect();
      return polygonRing.value.map((point) => {
        const pixel = map!.getPixelFromCoordinate(fromLonLat(point)) ?? [0, 0];
        return [rect.left + pixel[0], rect.top + pixel[1]];
      });
    },
    lngLatToScreen: (lng: number, lat: number) => {
      if (!map || !mapElement.value) return null;
      // 大きさを測り直した直後は、描画の枠（frameState）が古いまま位置を返すので、描いてから測る
      map.updateSize();
      map.renderSync();
      const rect = mapElement.value.getBoundingClientRect();
      const pixel = map.getPixelFromCoordinate(fromLonLat([lng, lat]));
      return pixel ? [rect.left + pixel[0], rect.top + pixel[1]] : null;
    },
    isGuide: () => isGuide.value,
    // 対象のタイルを重ねる地図（オーバーレイ）の URL（無ければ null）
    overlayUrl: () => props.overlayTms?.url ?? null,
    fieldTexts: () => ({ ...coordTexts.value }),
    viewExtent4326: () =>
      map ? transformExtent(map.getView().calculateExtent(map.getSize()), "EPSG:3857", "EPSG:4326") : null,
  };
}
</script>

<template>
  <!-- 親がモーダル(ベースマップ編集等)でも確実に前面へ出るよう、body直下へテレポートし
       z-indexをBootstrapモーダル既定(1055)より上げる。親のスタッキング文脈の影響も受けない -->
  <Teleport to="body">
  <div
    ref="dialogRoot"
    data-testid="envelope-editor-dialog"
    class="modal show d-block envelope-modal"
    tabindex="-1"
    :role="allowPolygon ? 'dialog' : undefined"
    :aria-modal="allowPolygon ? 'true' : undefined"
    :aria-labelledby="allowPolygon ? titleId : undefined"
    @keydown="onDialogKeydown"
  >
    <div class="modal-dialog modal-xl">
      <div class="modal-content">
        <div class="modal-header">
          <h5 :id="allowPolygon ? titleId : undefined" class="modal-title d-flex align-items-center gap-1" data-testid="envelope-modal-title">{{ t(titleKey || "appedit.envelope_modal_title") }} <ContextHelp :text="helpText" :ariaLabel="helpText" /></h5>
          <button type="button" class="btn-close" @click="emit('close')"></button>
        </div>
        <div class="modal-body">
          <!-- 形の切り替えと取り消し・やり直し（多角形を使える呼び出しだけ）。取り消しは地図の操作と交互に使うので、地図のすぐ上の右に置く -->
          <div v-if="allowPolygon" class="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-2" data-testid="envelope-shape-bar">
            <div class="d-flex align-items-center gap-2">
              <span class="small">{{ t("appedit.envelope_shape") }}</span>
              <div class="btn-group btn-group-sm" role="group" :aria-label="t('appedit.envelope_shape')">
                <button
                  ref="shapeFirstButton"
                  type="button"
                  class="btn"
                  :class="shape === 'rect' ? 'btn-primary' : 'btn-outline-secondary'"
                  :aria-pressed="shape === 'rect'"
                  data-testid="envelope-shape-rect"
                  @click="setShape('rect')"
                >{{ t("appedit.envelope_shape_rect") }}</button>
                <button
                  type="button"
                  class="btn"
                  :class="shape === 'polygon' ? 'btn-primary' : 'btn-outline-secondary'"
                  :aria-pressed="shape === 'polygon'"
                  data-testid="envelope-shape-polygon"
                  @click="setShape('polygon')"
                >{{ t("appedit.envelope_shape_polygon") }}</button>
              </div>
            </div>
            <div class="btn-group btn-group-sm" role="group">
              <button type="button" class="btn btn-outline-secondary" :disabled="!canUndo" data-testid="envelope-undo" @click="undo">
                <i class="bi bi-arrow-counterclockwise" aria-hidden="true"></i> {{ t("menu.undo") }}
              </button>
              <button type="button" class="btn btn-outline-secondary" :disabled="!canRedo" data-testid="envelope-redo" @click="redo">
                <i class="bi bi-arrow-clockwise" aria-hidden="true"></i> {{ t("menu.redo") }}
              </button>
            </div>
          </div>
          <div ref="mapElement" class="envelope-map" :class="{ 'envelope-map--polygon': polygonMode }">
            <!-- 頂点の右クリックのメニュー（頂点を消す。Alt＋クリック・表の × と同じ操作） -->
            <div
              v-if="vertexMenu"
              class="envelope-vertex-menu"
              role="menu"
              data-testid="envelope-vertex-menu"
              :style="{ left: `${vertexMenu.x}px`, top: `${vertexMenu.y}px` }"
              @click.stop
            >
              <button
                type="button"
                class="dropdown-item"
                role="menuitem"
                :disabled="!canRemoveVertex"
                data-testid="envelope-vertex-menu-remove"
                @click="removeVertexFromMenu"
              >{{ t("appedit.envelope_vertex_menu_remove") }}</button>
              <div v-if="!canRemoveVertex" class="px-3 small text-muted d-flex align-items-center gap-1" data-testid="envelope-vertex-menu-reason">
                <ContextHelp :text="t('appedit.envelope_vertex_remove_min_reason')" :ariaLabel="t('appedit.envelope_vertex_remove_min_reason')" />
                <span>{{ t("appedit.envelope_vertex_remove_min_reason") }}</span>
              </div>
            </div>
            <!-- 地図の上の道具の余白（帰属表示は layoutMapOverlayControls がここへ置く） -->
            <div class="map-overlay-tools" data-testid="map-overlay-tools-envelope"></div>
            <!-- ui-map-overlay-proposal §5-6: 凡例（左下）。地図に出ている色の見本と名前だけを並べる。
                 名前は画面の他の場所の語にそろえる（赤は呼び出し元が渡す・橙は絞り込み範囲（自動）の札と同じ・
                 青は存在範囲・緑はアプリ対象範囲） -->
            <div class="map-overlay-legend" data-testid="envelope-map-legend">
              <div class="map-overlay-legend__title">{{ t("range_filter.legend_title") }}</div>
              <div class="map-overlay-legend__item">
                <span class="map-overlay-legend__swatch" style="border-top-color: #dc3545; border-top-style: dashed"></span>{{ t(rangeLabelKey || "appedit.envelope") }}
              </div>
              <div v-if="fallbackBbox" class="map-overlay-legend__item">
                <span class="map-overlay-legend__swatch" style="border-top-color: #fd7e14; border-top-style: dashed"></span>{{ t("range_filter.guide_badge") }}
              </div>
              <div v-if="coverageLngLats" class="map-overlay-legend__item">
                <span class="map-overlay-legend__swatch" style="border-top-color: #0d6efd"></span>{{ t("basemap.coverage") }}
              </div>
              <div v-if="appCoverageLngLats" class="map-overlay-legend__item">
                <span class="map-overlay-legend__swatch" style="border-top-color: #198754"></span>{{ t("appedit.app_coverage") }}
              </div>
            </div>
          </div>
          <!-- 経緯度の直接入力（西・南・東・北）。地図の下・白背景の上の普通のフォーム部品。
               描いた矩形の値を出し、入力した値は Enter か欄から離れたとき矩形へ反映する -->
          <div v-if="!polygonMode" class="mt-2" data-testid="envelope-coord-fields">
            <div class="d-flex flex-wrap align-items-end gap-3">
              <div>
                <div class="form-label small mb-1">{{ t("mapedit.longitude") }}</div>
                <div class="d-flex gap-2">
                  <div class="envelope-coord-field">
                    <label class="small text-muted mb-0" for="envelope-coord-west">{{ t("appedit.envelope_west") }}</label>
                    <input
                      id="envelope-coord-west"
                      v-model="coordTexts.west"
                      type="text"
                      inputmode="decimal"
                      class="form-control form-control-sm"
                      :class="{ 'is-invalid': coordInvalid.west }"
                      data-testid="envelope-coord-west"
                      @change="applyFieldInputs"
                      @keydown.enter="applyFieldInputs"
                    >
                  </div>
                  <div class="envelope-coord-field">
                    <label class="small text-muted mb-0" for="envelope-coord-east">{{ t("appedit.envelope_east") }}</label>
                    <input
                      id="envelope-coord-east"
                      v-model="coordTexts.east"
                      type="text"
                      inputmode="decimal"
                      class="form-control form-control-sm"
                      :class="{ 'is-invalid': coordInvalid.east }"
                      data-testid="envelope-coord-east"
                      @change="applyFieldInputs"
                      @keydown.enter="applyFieldInputs"
                    >
                  </div>
                </div>
              </div>
              <div>
                <div class="form-label small mb-1">{{ t("mapedit.latitude") }}</div>
                <div class="d-flex gap-2">
                  <div class="envelope-coord-field">
                    <label class="small text-muted mb-0" for="envelope-coord-south">{{ t("appedit.envelope_south") }}</label>
                    <input
                      id="envelope-coord-south"
                      v-model="coordTexts.south"
                      type="text"
                      inputmode="decimal"
                      class="form-control form-control-sm"
                      :class="{ 'is-invalid': coordInvalid.south }"
                      data-testid="envelope-coord-south"
                      @change="applyFieldInputs"
                      @keydown.enter="applyFieldInputs"
                    >
                  </div>
                  <div class="envelope-coord-field">
                    <label class="small text-muted mb-0" for="envelope-coord-north">{{ t("appedit.envelope_north") }}</label>
                    <input
                      id="envelope-coord-north"
                      v-model="coordTexts.north"
                      type="text"
                      inputmode="decimal"
                      class="form-control form-control-sm"
                      :class="{ 'is-invalid': coordInvalid.north }"
                      data-testid="envelope-coord-north"
                      @change="applyFieldInputs"
                      @keydown.enter="applyFieldInputs"
                    >
                  </div>
                </div>
              </div>
              <span v-if="isGuide" class="badge text-bg-warning mb-1" data-testid="envelope-guide-badge">{{ t("range_filter.guide_badge") }}</span>
            </div>
            <DiagnosticFeedback v-if="diagnosticItems.length" scope="field" :items="diagnosticItems" data-testid="envelope-coord-diagnostics" />
          </div>
          <!-- 多角形: 頂点の表（経度・緯度の欄・追加・削除）。キーボードだけで頂点を作る・直す道。
               反映は Enter か欄から離れたとき。高さは 10rem で、中だけ送る -->
          <div v-else class="mt-2" data-testid="envelope-vertex-table">
            <!-- 「頂点を追加」は、頂点の欄（表）のすぐ上の見出しの隣に置く（続けて足すとき、欄とボタンを往復しない） -->
            <div class="d-flex align-items-center gap-2 mb-1">
              <div class="form-label small mb-0">{{ t("appedit.envelope_vertices") }}</div>
              <button
                type="button"
                class="btn btn-sm btn-outline-primary"
                :disabled="vertexLimitReached"
                data-testid="envelope-vertex-add"
                @click="addVertex"
              >
                <i class="bi bi-plus-lg" aria-hidden="true"></i> {{ t("appedit.envelope_vertex_add") }}
              </button>
              <ContextHelp
                v-if="vertexLimitReached"
                data-testid="envelope-vertex-add-reason"
                :text="t('appedit.envelope_polygon_error_too_many')"
                :ariaLabel="t('appedit.envelope_polygon_error_too_many')"
              />
            </div>
            <!-- 形が無い間の案内（1 行）。置いた頂点が増えたら、形を閉じる方法を思い出せるよう描いている間も出す -->
            <DiagnosticFeedback
              v-if="!polygonRing && rows.length === 0"
              scope="field"
              :items="[{ key: 'polygon-empty', severity: 'info', message: t('appedit.envelope_polygon_empty') }]"
              data-testid="envelope-polygon-draw-hint"
            />
            <!-- 経度・緯度の見出しは表の上に 1 行だけ置く（狭い画面でも、値が入ると列の見分けが付く） -->
            <div v-if="rows.length" class="envelope-vertex-row envelope-vertex-head small text-muted" aria-hidden="true">
              <span></span>
              <span>{{ t("mapedit.longitude") }}</span>
              <span>{{ t("mapedit.latitude") }}</span>
              <span></span>
              <span></span>
            </div>
            <div ref="rowsElement" class="envelope-vertex-rows" data-testid="envelope-vertex-rows">
              <div
                v-for="(row, index) in rows"
                :key="index"
                class="envelope-vertex-row"
                :class="{ 'is-selected': selectedRow === index }"
                :data-vertex-row="index"
                @focusin="onRowFocus(index)"
                @focusout="onRowBlur"
              >
                <span class="envelope-vertex-index small text-muted">{{ index + 1 }}</span>
                <input
                  :id="`envelope-vertex-lng-${index}`"
                  v-model="row.lng"
                  type="text"
                  inputmode="decimal"
                  class="form-control form-control-sm"
                  :aria-label="`${index + 1} ${t('mapedit.longitude')}`"
                  :class="{ 'is-invalid': rowInvalid[index]?.lng }"
                  :data-testid="`envelope-vertex-lng-${index}`"
                  @change="applyRow(index)"
                  @keydown.enter="applyRow(index)"
                >
                <input
                  :id="`envelope-vertex-lat-${index}`"
                  v-model="row.lat"
                  type="text"
                  inputmode="decimal"
                  class="form-control form-control-sm"
                  :aria-label="`${index + 1} ${t('mapedit.latitude')}`"
                  :class="{ 'is-invalid': rowInvalid[index]?.lat }"
                  :data-testid="`envelope-vertex-lat-${index}`"
                  @change="applyRow(index)"
                  @keydown.enter="applyRow(index)"
                >
                <button
                  type="button"
                  class="btn btn-outline-secondary btn-sm"
                  :disabled="!canRemoveVertex"
                  :aria-label="t('appedit.envelope_vertex_remove', { index: index + 1 })"
                  :title="t('appedit.envelope_vertex_remove', { index: index + 1 })"
                  :data-testid="`envelope-vertex-remove-${index}`"
                  @click="removeVertex(index)"
                >
                  <i class="bi bi-x-lg" aria-hidden="true"></i>
                </button>
                <span>
                  <ContextHelp
                    v-if="!canRemoveVertex"
                    :text="t('appedit.envelope_vertex_remove_min_reason')"
                    :ariaLabel="t('appedit.envelope_vertex_remove_min_reason')"
                  />
                </span>
              </div>
            </div>
            <DiagnosticFeedback v-if="diagnosticItems.length" scope="field" :items="diagnosticItems" data-testid="envelope-coord-diagnostics" />
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline-danger me-auto" @click="clearBox">
            {{ t("appedit.envelope_clear") }}
          </button>
          <button type="button" class="btn btn-outline-secondary" @click="emit('close')">
            {{ t("basemap.modal.cancel") }}
          </button>
          <button type="button" class="btn btn-primary" :disabled="hasCoordError" data-testid="envelope-confirm" @click="confirm">
            {{ t("appedit.confirm") }}
          </button>
        </div>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
.envelope-modal {
  background: rgba(0, 0, 0, 0.4);
  z-index: 1080;
}
/* 小窓は画面の高さを超えない。中身が高いときは、見出しと「確定」の帯を残して、中だけ送る */
.envelope-modal .modal-content {
  max-height: calc(100vh - 3.5rem);
}
.envelope-modal .modal-body {
  min-height: 0;
  overflow-y: auto;
}
/* 地図の高さは、画面の高さから、見出し・欄・「確定」の帯の分を引いた残りで決める（最小の窓では低くなり、広い窓では 55vh） */
.envelope-map {
  position: relative;
  width: 100%;
  height: max(11rem, min(55vh, calc(100vh - 24rem)));
  border: 1px solid var(--bs-border-color);
}
/* 多角形のときは、頂点の表のぶん地図を低くして、「確定」と頂点の欄がページを送らずに届くようにする */
.envelope-map--polygon {
  height: max(9rem, min(38vh, calc(100vh - 31rem)));
}
/* 凡例は見るだけの部品。狭い画面で地図の隅の上に重なっても、その下の頂点を置く・動かす操作を邪魔しない */
.envelope-map--polygon :deep(.map-overlay-legend) {
  pointer-events: none;
}
/* 閉じる所（最初の頂点）のそばの案内。OpenLayers が地図の中へ移す要素なので :global で当てる */
:global(.envelope-close-hint) {
  padding: 0.125rem 0.5rem;
  font-size: 0.8125rem;
  color: #fff;
  background: #dc3545;
  border-radius: 0.25rem;
  white-space: nowrap;
  pointer-events: none;
}
/* 矩形の 4 欄（西・東・南・北）は、最小の窓でも 1 行に並ぶ幅にする（ソースのカードの欄と同じ 8.5rem） */
.envelope-coord-field {
  width: 8.5rem;
}
.envelope-vertex-menu {
  position: absolute;
  z-index: 10;
  min-width: 9rem;
  padding: 0.25rem 0;
  background: var(--bs-body-bg);
  border: 1px solid var(--bs-border-color);
  border-radius: 0.375rem;
  box-shadow: 0 0.25rem 0.75rem rgba(0, 0, 0, 0.15);
}
.envelope-vertex-rows {
  max-height: 9rem;
  overflow-y: auto;
  /* 送りの棒の分をいつも空ける（見出しの行と列をそろえる） */
  scrollbar-gutter: stable;
}
.envelope-vertex-row {
  position: relative;
  display: grid;
  /* 削除のボタンと押せない理由の欄は幅を決める（auto だと余った幅へ伸び、見出しの行と列もずれる） */
  grid-template-columns: 2rem minmax(0, 8.5rem) minmax(0, 8.5rem) 2rem 1.5rem;
  align-items: center;
  gap: 0.5rem;
  padding: 0.125rem 0.25rem;
}
.envelope-vertex-head {
  overflow: hidden;
  scrollbar-gutter: stable;
  padding-top: 0;
  padding-bottom: 0;
}
.envelope-vertex-row.is-selected {
  background: var(--bs-tertiary-bg);
}
.envelope-vertex-index {
  width: 2rem;
  text-align: right;
}
</style>
