// 対応点編集の地図に描く印の色と形（地図の描画と凡例の見本の、ただ 1 つの出どころ）。
// 地図（MapEdit.vue の OpenLayers の Style）と凡例（MapLegend.vue の見本）は、ここの値と SVG だけを使う。
// 片方だけを変えると、凡例が地図と違う印を見せることになる。
import { HALO_OUTER, HALO_WIDTH } from './mapOverlayTools.ts';

/** GCP の吹き出しの地の色（人が置く・ドラッグで動かせる） */
export const GCP_MARKER_FILL = '#DEEFAE';
/** 対応線を引き始めた GCP の吹き出しの地の色 */
export const GCP_EDGE_START_FILL = '#FF0000';
/** 選ばれている GCP の吹き出しの地の色（切り取り・コピー・貼り付けの対象。Editor#86） */
export const GCP_SELECTED_FILL = '#FFD84D';
/** 置きかけの GCP の吹き出しの地の色 */
export const GCP_PENDING_FILL = '#FFCCCC';
/** GCP の番号の字の形（吹き出しの幅を測るのにも使う） */
export const GCP_LABEL_FONT = 'Normal 12px Arial';

/** 対応線（人が引く）。白の halo と濃い灰の細線を付けて描く */
export const CORRESPONDING_LINE_COLOR = 'red';
export const CORRESPONDING_LINE_WIDTH = 2;

/** 折れ点（人が置く・ドラッグで動かせる）。対応線と同じ色の不透明の点に、白の halo と濃い灰の細線を付ける */
export const BEND_POINT_COLOR = 'red';
export const BEND_POINT_RADIUS = 4;

/** 三角網の辺（システムが置く）。白の halo だけを付ける（参考の図形） */
export const TIN_EDGE_COLOR = 'blue';
export const TIN_EDGE_WIDTH = 1.5;
export const TIN_FACE_FILL = 'rgba(0, 0, 255, 0.05)';

/** 地図の外形（紙の面の地図画像の範囲の枠。用語集 map-outline）。対応線と見分けるため赤の破線にする */
export const MAP_OUTLINE_COLOR = 'red';
export const MAP_OUTLINE_WIDTH = 2;
export const MAP_OUTLINE_DASH = [8, 6];

/** 三角網の表示部品（外挿四辺形・補助頂点・内分点）の色 */
export const TIN_DECOR_COLOR = '#3454d1';
export const TIN_QUADRILATERAL_WIDTH = 2;
/** 外挿四辺形は三角網の辺（青の実線）と見分けるため破線にする */
export const TIN_QUADRILATERAL_DASH = [6, 4];
export const TIN_AUXILIARY_VERTEX_RADIUS = 5;
export const PROPORTIONAL_POINT_RADIUS = 5;
export const PROPORTIONAL_POINT_STROKE = 2;

/** 補完点（システムが置く）。菱形・ティール */
export const SUPPLEMENT_POINT_COLOR = '#0f9b8e';
export const SUPPLEMENT_POINT_RADIUS = 8;

/** 吹き出しの幅（番号の字の幅＋左右 5px） */
export function gcpMarkerWidth(label: string, measure: (text: string) => number): number {
  return measure(label) + 10;
}

/** GCP の吹き出しの輪郭（SVG と canvas で同じ形） */
function gcpMarkerOutline(labelWidth: number): [number, number][] {
  const center = labelWidth / 2;
  return [[0, 0], [labelWidth, 0], [labelWidth, 16], [center + 4, 16], [center, 20], [center - 4, 16], [0, 16]];
}

/** 画面の倍率が変わっても粗く見えないよう、印は少なくとも 2 倍の大きさで描いておく */
const GCP_MARKER_MIN_SCALE = 2;
const gcpMarkerImages = new Map<string, { image: HTMLCanvasElement; scale: number }>();

/**
 * 地図に置く GCP の吹き出し。形は `gcpMarkerSvg`（凡例）と同じで、canvas に描いて使い回す。
 * SVG の画像は 1 枚ごとにブラウザの内側で文書を持ち、GCP が千点を超えると、その数だけ画面の処理のたびに
 * 手間がかかって画面が固まる。
 */
export function gcpMarkerImage(
  label: string, fillColor: string, measure: (text: string) => number,
): { image: HTMLCanvasElement; scale: number } {
  const ratio = Math.max(GCP_MARKER_MIN_SCALE, Math.ceil(window.devicePixelRatio || 1));
  const key = `${ratio}|${fillColor}|${label}`;
  const saved = gcpMarkerImages.get(key);
  if (saved) return saved;
  const labelWidth = gcpMarkerWidth(label, measure);
  const image = document.createElement('canvas');
  image.width = Math.ceil(labelWidth * ratio);
  image.height = 20 * ratio;
  const context = image.getContext('2d')!;
  context.scale(ratio, ratio);
  context.beginPath();
  gcpMarkerOutline(labelWidth).forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
  context.closePath();
  context.fillStyle = fillColor;
  context.fill();
  context.strokeStyle = '#000000';
  context.lineWidth = 2;
  context.stroke();
  context.fillStyle = '#000000';
  context.font = GCP_LABEL_FONT;
  context.fillText(label, 5, 13);
  const result = { image, scale: 1 / ratio };
  gcpMarkerImages.set(key, result);
  return result;
}

/** GCP の吹き出しの SVG（凡例の見本） */
export function gcpMarkerSvg(label: string, labelWidth: number, fillColor: string = GCP_MARKER_FILL): string {
  return `<svg version="1.1" xmlns="http://www.w3.org/2000/svg" x="0px" y="0px" width="${labelWidth}px" height="20px"
viewBox="0 0 ${labelWidth} 20" enable-background="new 0 0 ${labelWidth} 20" xml:space="preserve">
<polygon x="0" y="0" points="${gcpMarkerOutline(labelWidth).map((point) => point.join(',')).join(' ')}" stroke="#000000" fill="${fillColor}" stroke-width="2"></polygon>
<text x="5" y="13" fill="#000000" font-family="Arial" font-size="12" font-weight="normal">${label}</text></svg>`;
}

/** ホーム位置の印（赤い家）の SVG */
export const HOME_MARKER_SVG = `<svg version="1.1" xmlns="http://www.w3.org/2000/svg" x="0px" y="0px" width="20px" height="20px" viewBox="0 0 20 20" enable-background="new 0 0 20 20" xml:space="preserve">
<polygon x="0" y="0" points="10,0 20,10 17,10 17,20 3,20 3,10 0,10 10,0" stroke="#FF0000" fill="#FF0000" stroke-width="2"></polygon></svg>`;

/** 変換テストの点（黄の菱形のピン・赤の枠）の SVG */
export const TRANSFORM_TEST_PIN_SVG = `<svg version="1.1" xmlns="http://www.w3.org/2000/svg" x="0px" y="0px" width="10px" height="15px" viewBox="0 0 10 15" enable-background="new 0 0 10 15" xml:space="preserve">
<polygon x="0" y="0" points="5,1 9,5 5,14 1,5 5,1" stroke="#FF0000" fill="#FFFF00" stroke-width="2"></polygon></svg>`;

/** SVG を img・OL の Icon に渡す data URL にする */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** 凡例の見本の線の重ね（外から: 濃い灰の細線・白の halo・色の線）。haloLineStyles と同じ太さ */
export function haloLineLayers(
  color: string, width: number, outline = true, dash?: number[],
): Array<{ color: string; width: number; dash?: string }> {
  const dashArray = dash ? dash.join(' ') : undefined;
  return [
    ...(outline ? [{ color: HALO_OUTER, width: width + HALO_WIDTH * 2 + 2, dash: dashArray }] : []),
    { color: '#ffffff', width: width + HALO_WIDTH * 2, dash: dashArray },
    { color, width, dash: dashArray },
  ];
}

/** 凡例の見本の点の重ね（haloPointStyles と同じ半径）。外の円は白地・濃い灰の 1px の縁 */
export function haloPointLayers(radius: number): { outerRadius: number; outerStroke: string } {
  return { outerRadius: radius + HALO_WIDTH + 0.5, outerStroke: HALO_OUTER };
}
