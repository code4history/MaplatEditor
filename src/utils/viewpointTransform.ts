/**
 * 視点の変換（MaplatEditor#335）。Editor の層を MaplatTransform の層のデータにして、
 * 視点の変換モードの推奨と、ホーム位置の計算（層 0 を指定した視点の変換）を行う。
 */
import {
  MapTransform, mercs2MercViewpoint, mercViewpoint2Mercs, recommendViewpointMode,
  type CompiledTransformData, type CrsObject, type LayerSurfaceData, type PointSet, type StrictMode, type Viewpoint, type VertexMode, type WorldFile,
} from '@maplat/transform';
import type { TransformLayer } from '../composables/useLayerTransformState';
import { projectionEngineForCrs } from './compiledGeo.ts';
import type { ViewpointMode } from './viewpointMode.ts';
import { combineViewpointModes, type ViewpointRecommendation } from './viewpointRecommendation.ts';

/** 三角網の層で使うのは、保存する形（compiled）の取り出しだけ。 */
type CompiledSource = { getCompiled(): CompiledTransformData };

function isCompiledSource(tin: unknown): tin is CompiledSource {
  return typeof (tin as Partial<CompiledSource> | null | undefined)?.getCompiled === 'function';
}

/**
 * 層の変換の状態（意図と三角網）から、Transform の層のデータを作る。
 * 三角網の無い層（生成の失敗を表す文字列・未生成）は undefined。
 * 主図には bounds を渡さない（保存の経路・Core と同じく、主図の範囲は wh で決まる）。
 */
export function viewpointLayerSurface(layer: TransformLayer, tin: unknown): LayerSurfaceData | undefined {
  const isMain = layer.layerId === 'main';
  const { intent } = layer;
  if (intent.setup === 'A') {
    // 主図の bounds は [幅, 高さ]、副層の bounds は多角形の頂点
    const extent = isMain ? { wh: layer.bounds as number[] } : { bounds: layer.bounds as number[][] };
    return {
      kind: 'worldFile', crs: intent.crs, worldFile: intent.worldFile,
      projectionEngine: projectionEngineForCrs(intent.crs), ...extent,
    } as LayerSurfaceData;
  }
  if (!isCompiledSource(tin)) return undefined;
  const crs = intent.setup === 'legacyV2' ? undefined : intent.crs;
  return {
    kind: 'tin', compiled: tin.getCompiled(),
    ...(crs ? { crs, projectionEngine: projectionEngineForCrs(crs) } : {}),
    ...(!isMain && layer.bounds ? { bounds: layer.bounds as number[][] } : {}),
  };
}

/**
 * 層の推奨（モードと、判定に使った統計）。GCP は編集中のもの（Plan A でも渡す）。
 * 推奨を計算できないときは、実行時の既定と同じグリッド（`failed`）にする。
 */
export function viewpointRecommendationFor(layer: TransformLayer, tin: unknown): ViewpointRecommendation {
  try {
    const data = viewpointLayerSurface(layer, tin);
    if (!data) return { mode: 'grid', failed: true };
    const result = recommendViewpointMode(data, {
      projectionEngine: data.projectionEngine,
      gcps: layer.gcps.map(([pixel, geo]) => [pixel, geo] as PointSet),
    });
    return {
      mode: result.recommended,
      stats: {
        p95RotationDiffDeg: result.p95RotationDiffDeg,
        p95ScaleRatioDiff: result.p95ScaleRatioDiff,
        sampleCount: result.sampleCount,
      },
    };
  } catch (error) {
    console.warn('[viewpoint] 視点の変換モードの推奨を計算できないので、グリッドにする', error);
    return { mode: 'grid', failed: true };
  }
}

/** 推定パネルの試し表示（A / B / C）の候補を、推奨の計算に渡す層にする。GCP は候補の座標系の対応点。 */
export interface PreviewLayerInput {
  mode: 'A' | 'B' | 'C';
  layerIndex: number;
  crs: CrsObject;
  worldFile: WorldFile;
  gcps: PointSet[];
  /** 主図は [幅, 高さ]、副層は多角形の頂点 */
  bounds: number[] | number[][];
  buildOptions: { strictMode: StrictMode; vertexMode: VertexMode };
}

export function previewTransformLayer(input: PreviewLayerInput): TransformLayer {
  const { mode, crs, worldFile } = input;
  return {
    layerId: input.layerIndex === 0 ? 'main' : `preview-${input.layerIndex}`,
    intent: mode === 'C' ? { setup: 'C', crs } : { setup: mode, crs, worldFile },
    buildOptions: input.buildOptions,
    gcps: input.gcps,
    edges: [],
    bounds: input.bounds,
  };
}

/** 層に推奨する視点の変換モード。 */
export function recommendedViewpointModeFor(layer: TransformLayer, tin: unknown): ViewpointMode {
  return viewpointRecommendationFor(layer, tin).mode;
}

/**
 * 地図全体に推奨する視点の変換モード（設計書 §10.3）。モードは地図に 1 つで全層に効くので、全層の推奨を出し、
 * まとめる規則（全層が固定のときだけ固定）は combineViewpointModes。
 */
export function recommendedViewpointModeForMap(
  layers: readonly { layer: TransformLayer; tin: unknown }[],
): ViewpointMode {
  return combineViewpointModes(layers.map(({ layer, tin }) => recommendedViewpointModeFor(layer, tin)));
}

/**
 * ホーム位置の計算に使う、主図（層 0）だけを持つ視点の変換。作れないときは undefined。
 * `maxxy` は古地図の表示の座標（sysCoord）の基準で、表示しているタイルの源の値にそろえる。
 */
export function createHomeViewpointTransform(
  layer: TransformLayer, tin: unknown, viewpointMode: ViewpointMode, maxxy?: number,
): MapTransform | undefined {
  try {
    const main = viewpointLayerSurface(layer, tin);
    if (!main) return undefined;
    const map = new MapTransform();
    map.setLayeredMapData({ main, viewpointMode, ...(maxxy ? { maxZoom: Math.log2(maxxy / 256) } : {}) });
    return map;
  } catch (error) {
    console.warn('[viewpoint] ホーム位置の計算に使う視点の変換を作れない', error);
    return undefined;
  }
}

/** 中継する 5 点の大きさ。画面がまだ大きさを持たないとき（非表示）は、決まった大きさを使う（結果は大きさによらない）。 */
function relaySize(size: readonly number[] | undefined): [number, number] {
  return size && Math.min(size[0], size[1]) >= 4 ? [size[0], size[1]] : [1024, 1024];
}

/** 古地図の表示（中心と zoom。回転は 0）から、ホームの値（Web メルカトルの中心と zoom）を求める。 */
export function homeFromImageView(
  map: MapTransform, view: { center: number[]; zoom: number }, imageSize?: readonly number[],
): { center: number[]; zoom: number } | undefined {
  const size = relaySize(imageSize);
  try {
    const mercs = map.viewpoint2Mercs({ center: view.center, zoom: view.zoom, rotation: 0 }, size, 0);
    const { center, zoom } = mercs2MercViewpoint(mercs, size);
    return Number.isFinite(zoom) && center.every(Number.isFinite) ? { center, zoom } : undefined;
  } catch {
    return undefined;
  }
}

/** ホームの値（Web メルカトルの中心と zoom。北が上）に当たる、古地図の視点を求める。 */
export function imageViewFromHome(
  map: MapTransform, home: { center: number[]; zoom: number }, mercSize?: readonly number[],
): Viewpoint | undefined {
  const size = relaySize(mercSize);
  try {
    const view = map.mercs2Viewpoint(mercViewpoint2Mercs(home.center, home.zoom, 0, size), size, 0);
    return [...view.center, view.zoom, view.rotation].every(Number.isFinite) ? view : undefined;
  } catch {
    return undefined;
  }
}

/** 作り置いた視点の変換が、今の文書のものかを決める組。 */
export interface ViewpointFreshness {
  /** 層の変換の状態そのもの（地図を開き直すと替わり、世代は 0 から数え直す） */
  model: object;
  /** 全層で 1 つの編集の世代 */
  editGeneration: number;
  /** 層ごとの清書の済み（清書は世代を進めないので、別に見る） */
  finalized: readonly boolean[];
  viewpointMode: ViewpointMode;
  /** 主図の三角網（同じ世代でも、作り直しの完了で替わる） */
  tin: unknown;
  maxxy: number | undefined;
}

/** 視点の変換の作り置き。組がすべて同じ間だけ使い回し、作れなかった結果は持たない。 */
export function createViewpointTransformCache<T = MapTransform>() {
  let entry: { key: unknown[]; value: T } | undefined;
  return {
    get(fresh: ViewpointFreshness, create: () => T | undefined): T | undefined {
      const key = [
        fresh.model, fresh.editGeneration, fresh.finalized.join(), fresh.viewpointMode, fresh.tin, fresh.maxxy,
      ];
      if (entry && entry.key.every((part, index) => Object.is(part, key[index]))) return entry.value;
      const value = create();
      entry = value === undefined ? undefined : { key, value };
      return value;
    },
    clear() { entry = undefined; },
  };
}
