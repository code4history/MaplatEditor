// 地図の方角と縮尺を、試験から取り出して期待値と比べる道具（Editor#97）。
//
// 用語（この道具の中で固定する）
//  - 紙の向き（paperBearing）  : 紙の画像で「上（y の負の向き）」から時計回りに測った、2 点を結ぶ向き（度）。
//  - 地理の向き（geoBearing）  : 北から時計回りに測った、地上の 2 点を結ぶ向き（度）。
//  - 方角（rotation）          : 地理の向き − 紙の向き。紙の上が北から時計回りに何度ずれているか。
//                                紙の上が真北なら 0 度、紙の上が東を向くなら +90 度。
//  - 縮尺（groundPerPaperPx）  : 紙の 1 px あたりの地上距離（メートル）。Web メルカトルの長さは cos(緯度) を掛けて地上の長さにする。
//  - 画面の縮尺（groundPerScreenPx）: 画面の 1 px あたりの地上距離（メートル）。
//  - 画面の上の方位（mercScreenUpBearingDeg）: 地理の面の画面の上が、北から時計回りに何度の向きか（度）。北が上なら 0。
//                                方角（rotation）と同じ向きの量で、OpenLayers の view の回転とは符号が逆。
//
// 前半は純粋な計算（playwright も画面も要らない。scripts/bearing-scale-smoke.mjs が単体で確かめる）。
// 後半は、起動した Electron の編集画面から値を読む口。読むのは window.testDebug（e2e のときだけ置かれる口。製品では出ない）の
// tinObjects / mercMapInfo / illstMapInfo だけで、本体のコードには何も足していない。
import type { Page } from '@playwright/test';

export type Point = readonly [number, number];

const RAD = Math.PI / 180;

/** 角度を (-180, 180] に畳む */
export function normalizeDeg(deg: number): number {
  let value = ((deg % 360) + 360) % 360;
  if (value > 180) value -= 360;
  return value;
}

/** 2 つの角度の差（a − b）を (-180, 180] で返す（359 度と 1 度の差は -2 度） */
export function angleDiffDeg(a: number, b: number): number {
  return normalizeDeg(a - b);
}

/** 紙の座標（x 右・y 下）の 2 点を結ぶ向き。上が 0 度・右が 90 度（時計回り） */
export function paperBearingDeg(from: Point, to: Point): number {
  return normalizeDeg(Math.atan2(to[0] - from[0], -(to[1] - from[1])) / RAD);
}

/** Web メルカトルの座標（x 東・y 北）の 2 点を結ぶ向き。北が 0 度・東が 90 度（時計回り） */
export function mercBearingDeg(from: Point, to: Point): number {
  return normalizeDeg(Math.atan2(to[0] - from[0], to[1] - from[1]) / RAD);
}

/** Web メルカトルの y から緯度（度）を求める */
export function mercYToLatDeg(y: number): number {
  return (2 * Math.atan(Math.exp(y / 6378137)) - Math.PI / 2) / RAD;
}

/** Web メルカトルの長さ 1 が、その緯度で地上の何メートルか（cos 緯度） */
export function groundPerMercUnit(mercY: number): number {
  return Math.cos(mercYToLatDeg(mercY) * RAD);
}

/** Web メルカトル上の 2 点の地上距離（メートル）。2 点の中間の緯度で補正する近似なので、近い 2 点（数 km まで）向け */
export function groundDistance(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]) * groundPerMercUnit((a[1] + b[1]) / 2);
}

/** 紙の座標の 2 点と、それに対応する Web メルカトルの 2 点から、方角と縮尺を求める */
export function rotationAndScale(
  paper: readonly [Point, Point], merc: readonly [Point, Point],
): { rotationDeg: number; groundPerPaperPx: number } {
  const paperLength = Math.hypot(paper[1][0] - paper[0][0], paper[1][1] - paper[0][1]);
  return {
    rotationDeg: angleDiffDeg(mercBearingDeg(merc[0], merc[1]), paperBearingDeg(paper[0], paper[1])),
    groundPerPaperPx: groundDistance(merc[0], merc[1]) / paperLength,
  };
}

/** 角度の許し（度）。差が許し以内なら true（360 度の折り返しを越えて比べる） */
export function angleWithin(actualDeg: number, expectedDeg: number, toleranceDeg: number): boolean {
  return Math.abs(angleDiffDeg(actualDeg, expectedDeg)) <= toleranceDeg;
}

/** 縮尺の許し（比）。|実測/期待 − 1| が許し以内なら true（0.01 なら 1 %） */
export function scaleWithin(actual: number, expected: number, ratioTolerance: number): boolean {
  return expected > 0 && Math.abs(actual / expected - 1) <= ratioTolerance;
}

/** 角度が許しの外なら、実測・期待・許しを書いた Error を投げる（expect と違い playwright に依存しない） */
export function assertAngle(label: string, actualDeg: number, expectedDeg: number, toleranceDeg: number): void {
  if (!angleWithin(actualDeg, expectedDeg, toleranceDeg)) {
    throw new Error(`${label}: 方角 ${actualDeg.toFixed(4)}° が期待 ${expectedDeg}° ±${toleranceDeg}° の外`);
  }
}

/** 縮尺が許しの外なら、実測・期待・許し（比）を書いた Error を投げる */
export function assertScale(label: string, actual: number, expected: number, ratioTolerance: number): void {
  if (!scaleWithin(actual, expected, ratioTolerance)) {
    throw new Error(`${label}: 縮尺 ${actual} が期待 ${expected} の ±${+(ratioTolerance * 100).toFixed(6)}% の外（比 ${(actual / expected).toFixed(5)}）`);
  }
}

// ---------------------------------------------------------------------------
// ここから先は画面（編集画面の testDebug）から読む口。page.evaluate の中で動く。

/** 紙の座標の 2 点が、いまの変換で地理のどこに当たるか。それと方角・縮尺 */
export interface PaperToGeo {
  /** 2 点の Web メルカトルの座標 */
  merc: [Point, Point];
  rotationDeg: number;
  groundPerPaperPx: number;
}

/**
 * 紙の座標の 2 点を、編集画面が持つ主図の三角網（testDebug.tinObjects[0]。画面の変換そのもの）に通し、
 * 紙の上と北のずれ（方角）と紙の 1 px あたりの地上距離（縮尺）を返す。
 * 変換が一様でない地図（歪みのある対応点）では、2 点の間の平均になる。測る 2 点は期待を決めた 2 点に合わせること。
 */
export async function measurePaperToGeo(page: Page, a: Point, b: Point): Promise<PaperToGeo> {
  const merc = await page.evaluate(async ([pa, pb]) => {
    const tin = (window as any).testDebug.tinObjects.value[0];
    if (!tin || typeof tin === 'string') throw new Error('主図の三角網がまだ無い（世界ファイルの層は未対応）');
    // 第 2 引数 false は「紙 → 地理」の向き（画面が輪郭を描くときの surface.transform(xy, false) と同じ）
    const to = async (xy: readonly number[]) => {
      const merc = await tin.transform([...xy], false);
      if (!Array.isArray(merc)) throw new Error('紙の座標が変換できない（三角網の外）');
      return merc as number[];
    };
    return [await to(pa), await to(pb)] as [number[], number[]];
  }, [a, b] as const);
  const mercPoints: [Point, Point] = [[merc[0][0], merc[0][1]], [merc[1][0], merc[1][1]]];
  return { merc: mercPoints, ...rotationAndScale([a, b], mercPoints) };
}

/** いまの画面の表示 */
export interface DisplayMeasure {
  /** 地理の面（mercMap）。画面の上が、北から時計回りに何度の向きか（画面の上の方位） */
  mercScreenUpBearingDeg: number;
  /** 地理の面の、画面 1 px あたりの地上距離（メートル） */
  mercGroundPerScreenPx: number;
  /** 紙の面（illstMap）。画面の上が、紙の上から時計回りに何度の向きか */
  illstScreenUpDeg: number;
  /** 紙の面の、画面 1 px あたりの紙の画像の px 数 */
  illstPaperPxPerScreenPx: number;
}

/**
 * 画面に出ている両方の地図の、方角と縮尺。OpenLayers の view の回転と解像度から求める。
 * OpenLayers の回転は正が時計回りで、回転 r のとき北は画面の上から時計回りに r の向きに出る。
 * ここで返すのは「画面の上の方位」（北から見た画面の上の向き）なので、回転と符号が逆になる。
 */
export async function readDisplay(page: Page): Promise<DisplayMeasure> {
  return page.evaluate(() => {
    const dbg = (window as any).testDebug;
    const merc = dbg.mercMapInfo();
    const illst = dbg.illstMapInfo();
    if (!merc?.map) throw new Error('mercMap がまだ無い');
    const mercView = merc.map.getView();
    const center: number[] = mercView.getCenter();
    const lat = (2 * Math.atan(Math.exp(center[1] / 6378137)) - Math.PI / 2);
    const out: any = {
      mercScreenUpBearingDeg: (-mercView.getRotation() * 180) / Math.PI,
      mercGroundPerScreenPx: mercView.getResolution() * Math.cos(lat),
    };
    if (illst?.map && illst?.source) {
      const illstView = illst.map.getView();
      const o = illst.source.xy2SysCoord([0, 0]);
      const e = illst.source.xy2SysCoord([100, 0]);
      const sysPerPaperPx = Math.hypot(e[0] - o[0], e[1] - o[1]) / 100;
      out.illstScreenUpDeg = (-illstView.getRotation() * 180) / Math.PI;
      out.illstPaperPxPerScreenPx = illstView.getResolution() / sysPerPaperPx;
    }
    return out;
  }) as Promise<DisplayMeasure>;
}
