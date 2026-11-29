/**
 * CRS 推定パネルの「試しの三角網」と、そこから出す視点の変換モードの推奨（MaplatEditor#335・設計書 §5.3 4.）。
 * 「見た目の比較」の表示と、採用ボタンのそばの推奨は、同じ手順（resolveTinBuildOptions → previewTinEdges → updateTin）を通す。
 * 三角網の計算は updateTin を引数で受ける（画面は editorComputeBackend.updateTin、試験は worker の updateTin）。
 */
import Tin from '@maplat/tin';
import type { Compiled, CrsObject, EdgeSet, PointSet, WorldFile } from '@maplat/transform';
import type { GcpPair } from '@c4h/teiresias';
import type { EditorComputeBackend } from '../services/editorComputeBackend';
import type { SelectedCrsCandidate } from '../types/crsEstimation';
import { previewTinEdges } from './crsEstimationPanel.ts';
import { resolveTinBuildOptions } from './tinOptions.ts';
import { previewTransformLayer, viewpointRecommendationFor } from './viewpointTransform.ts';
import type { ViewpointRecommendation } from './viewpointRecommendation.ts';

type UpdateTin = EditorComputeBackend['updateTin'];
type StrictMode = 'strict' | 'auto' | 'loose';
type VertexMode = 'plain' | 'birdeye';

/** 試し表示の層（パネルの props）のうち、三角網と推奨に要るもの。 */
export interface PreviewLayerContext {
  layerIndex: number;
  width: number;
  height: number;
  bounds?: number[][];
  /** 層の今の対応線と座標系 */
  edges: EdgeSet[];
  crs?: CrsObject;
  strictMode: StrictMode;
  vertexMode: VertexMode;
}

/** 候補の座標系の対応点（画素と候補の座標の組） */
export function candidateGcps(candidate: SelectedCrsCandidate): PointSet[] {
  return candidate.gcpsNew.map((gcp: GcpPair) => [[gcp.pixel[0], gcp.pixel[1]], [gcp.geo[0], gcp.geo[1]]]);
}

/** 候補と形から、推奨の計算に渡す層を作る。 */
export function candidatePreviewLayer(setup: 'A' | 'B' | 'C', candidate: SelectedCrsCandidate, context: PreviewLayerContext) {
  return previewTransformLayer({
    mode: setup, layerIndex: context.layerIndex, crs: candidate.crs, worldFile: candidate.worldFile as WorldFile,
    gcps: candidateGcps(candidate),
    bounds: (context.layerIndex === 0 ? [context.width, context.height] : context.bounds ?? []) as number[] | number[][],
    buildOptions: { strictMode: context.strictMode, vertexMode: context.vertexMode },
  });
}

export type PreviewTinOutcome =
  | { status: 'ok'; tin: Tin; compiled: Compiled; diagnostics: Awaited<ReturnType<UpdateTin>>[2] }
  | { status: 'unavailable' };

/** B・C の試しの三角網（compiled）を作る。作れなかった（生成の設定が無い・失敗を表す文字列）ときは unavailable。 */
export async function buildPreviewTin(
  setup: 'B' | 'C', candidate: SelectedCrsCandidate, context: PreviewLayerContext, updateTin: UpdateTin,
): Promise<PreviewTinOutcome> {
  const layerDoc = {
    crs: candidate.crs,
    worldFile: candidate.worldFile as WorldFile,
    ...(context.layerIndex === 0
      ? { width: context.width, height: context.height }
      : { bounds: context.bounds }),
  };
  const tinOptions = resolveTinBuildOptions(layerDoc, {
    strictMode: context.strictMode, vertexMode: context.vertexMode,
  }, setup);
  if (!tinOptions) return { status: 'unavailable' };
  // updateTin は内部軸の対応線を期待する（editorComputeBackend.buildEditorLayerTin と同じ経路）
  const edgesNew = previewTinEdges(context.edges, context.crs, candidate.crs, tinOptions.yaxisMode);
  const [, compiled, diagnostics] = await updateTin({
    gcps: candidateGcps(candidate),
    edges: edgesNew,
    index: context.layerIndex,
    bounds: (context.layerIndex === 0 ? [context.width, context.height] : context.bounds) as never,
    strict: context.strictMode,
    vertex: context.vertexMode,
    tinOptions,
  });
  if (typeof compiled === 'string') return { status: 'unavailable' };
  const tin = new Tin(tinOptions);
  tin.setCompiled(compiled);
  return { status: 'ok', tin, compiled: compiled as Compiled, diagnostics };
}

/** B・C の試しの三角網から出す推奨。 */
export function recommendationForPreviewTin(
  setup: 'B' | 'C', candidate: SelectedCrsCandidate, context: PreviewLayerContext, tin: unknown,
): ViewpointRecommendation {
  return viewpointRecommendationFor(candidatePreviewLayer(setup, candidate, context), tin);
}

/**
 * 候補×形で採用したときの、その層の視点の変換モードの推奨。A は三角網を作らない。
 * 三角網を作れなかったときは undefined（何も出さない）。
 */
export async function viewpointRecommendationForCandidate(
  setup: 'A' | 'B' | 'C', candidate: SelectedCrsCandidate, context: PreviewLayerContext, updateTin: UpdateTin,
): Promise<ViewpointRecommendation | undefined> {
  if (setup === 'A') return viewpointRecommendationFor(candidatePreviewLayer('A', candidate, context), undefined);
  const built = await buildPreviewTin(setup, candidate, context, updateTin);
  return built.status === 'ok' ? recommendationForPreviewTin(setup, candidate, context, built.tin) : undefined;
}

/** 最新の依頼だけを採るための番号。古い依頼の結果は `isCurrent` が偽になる。 */
export function createLatestGuard() {
  let latest = 0;
  return {
    next(): number { latest += 1; return latest; },
    isCurrent(token: number): boolean { return token === latest; },
  };
}

/** 推奨の覚え書きの鍵の、層の構成の側。 */
export interface RecommendationStamp {
  editGeneration: number;
  strictMode: StrictMode;
  vertexMode: VertexMode;
  layerIndex: number;
  edges: readonly EdgeSet[];
  /** 推定のやり直しで、同じ id の候補の中身が替わるのを見分ける番号 */
  estimateSession: number;
}

/** 推奨の覚え書きの鍵: 候補 id・形・編集の世代・strict/vertex・対応線（と層・推定の回）。 */
export function recommendationKey(candidate: { id: string }, setup: 'A' | 'B' | 'C', stamp: RecommendationStamp): string {
  return [
    candidate.id, setup, stamp.editGeneration, stamp.strictMode, stamp.vertexMode, stamp.layerIndex,
    stamp.estimateSession, JSON.stringify(stamp.edges),
  ].join('|');
}
