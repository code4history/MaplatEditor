/**
 * 視点の変換（MaplatEditor#335）。Editor の層を MaplatTransform の層のデータにして、
 * 視点の変換モードの推奨を行う。
 */
import {
  recommendViewpointMode, type CompiledTransformData, type LayerSurfaceData, type PointSet,
} from '@maplat/transform';
import type { TransformLayer } from '../composables/useLayerTransformState';
import { projectionEngineForCrs } from './compiledGeo.ts';
import type { ViewpointMode } from './viewpointMode.ts';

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
 * 層に推奨する視点の変換モード。GCP は編集中のもの（Plan A でも渡す）。
 * 推奨を計算できないときは、実行時の既定と同じグリッドにする。
 */
export function recommendedViewpointModeFor(layer: TransformLayer, tin: unknown): ViewpointMode {
  try {
    const data = viewpointLayerSurface(layer, tin);
    if (!data) return 'grid';
    return recommendViewpointMode(data, {
      projectionEngine: data.projectionEngine,
      gcps: layer.gcps.map(([pixel, geo]) => [pixel, geo] as PointSet),
    }).recommended;
  } catch (error) {
    console.warn('[viewpoint] 視点の変換モードの推奨を計算できないので、グリッドにする', error);
    return 'grid';
  }
}
