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
  /** 補完点の地図ごとの切り替え（MaplatEditor#321）。採用の側は層の buildOptions.supplementPairs を使う */
  supplementPairs?: boolean;
}

/**
 * 試し表示の層を素の値にする。画面の対応線・bounds・crs は Vue の reactive（proxy）で、
 * structuredClone（座標の付け替え）と worker への postMessage は proxy を複製できない（DataCloneError）。
 */
export function plainPreviewContext(context: PreviewLayerContext): PreviewLayerContext {
  const plain = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)) as T);
  return { ...context, edges: plain(context.edges), bounds: plain(context.bounds), crs: plain(context.crs) };
}

/** 試しの三角網を worker に置く鍵。 */
export function previewLayerKey(layerIndex: number): string {
  return `preview#${layerIndex}`;
}

/** 三角網を作るときの設定（試しの三角網・推奨に渡す層・採用の側の層の buildOptions と同じ項目）。 */
export function previewBuildOptions(context: PreviewLayerContext) {
  return {
    strictMode: context.strictMode, vertexMode: context.vertexMode,
    ...(context.supplementPairs === undefined ? {} : { supplementPairs: context.supplementPairs }),
  };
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
    buildOptions: previewBuildOptions(context),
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
  const tinOptions = resolveTinBuildOptions(layerDoc, previewBuildOptions(context), setup);
  if (!tinOptions) return { status: 'unavailable' };
  // updateTin は内部軸の対応線を期待する（editorComputeBackend.buildEditorLayerTin と同じ経路）
  const edgesNew = previewTinEdges(context.edges, context.crs, candidate.crs, tinOptions.yaxisMode);
  const [, compiled, diagnostics] = await updateTin({
    gcps: candidateGcps(candidate),
    edges: edgesNew,
    index: context.layerIndex,
    // 試しの三角網は、層の番号だけの鍵（"0"・"1"）ではなく専用の鍵で worker に置く（パネルを閉じるときに捨てる）
    layerKey: previewLayerKey(context.layerIndex),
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
  supplementPairs: boolean;
  layerIndex: number;
  edges: readonly EdgeSet[];
  /** 推定のやり直しで、同じ id の候補の中身が替わるのを見分ける番号 */
  estimateSession: number;
}

/** 推奨の覚え書きの鍵: 候補 id・形・編集の世代・strict/vertex・対応線（と層・推定の回）。 */
export function recommendationKey(candidate: { id: string }, setup: 'A' | 'B' | 'C', stamp: RecommendationStamp): string {
  return [
    candidate.id, setup, stamp.editGeneration, stamp.strictMode, stamp.vertexMode, stamp.supplementPairs, stamp.layerIndex,
    stamp.estimateSession, JSON.stringify(stamp.edges),
  ].join('|');
}

let markSerial = 0;
const markIds = new WeakMap<object, number>();
/**
 * ほかの層の「推奨に使ってよい三角網」の並びの印。三角網の参照が変わる（作り直し・清書）か、使えるかどうかが変わると、
 * 印が変わる。清書や三角網の完成は editGeneration を進めないので、世代とは別に見る（設計書 §5.3 4.）。
 */
export function otherLayersMarkKey(marks: readonly unknown[]): string {
  return marks.map((mark) => {
    if (mark === undefined || mark === null) return '-';
    if (typeof mark !== 'object') return `s:${String(mark)}`;
    let id = markIds.get(mark);
    if (id === undefined) { markSerial += 1; id = markSerial; markIds.set(mark, id); }
    return `o:${id}`;
  }).join(',');
}

/** 直近の 1 件だけ覚える。鍵が同じ間は計算し直さない。 */
export function createKeyMemo<T>() {
  let entry: { key: string; value: T } | undefined;
  return {
    get(key: string, compute: () => T): T {
      if (entry?.key === key) return entry.value;
      const value = compute();
      entry = { key, value };
      return value;
    },
  };
}

/** 覚え書きが上限を超えたら、今表示している対象（keep）以外の古いものから消す。 */
export function trimRecommendationCache(cache: Map<string, unknown>, keep: ReadonlySet<string>, max: number): void {
  for (const key of [...cache.keys()]) {
    if (cache.size <= max) return;
    if (!keep.has(key)) cache.delete(key);
  }
}
