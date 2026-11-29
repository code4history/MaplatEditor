/**
 * 視点の変換モードの推奨の、画面に出す側の純粋な部分（MaplatEditor#335・設計書 §5.3 / §10.3 / §11.3）。
 * Transform から読むのは判定の基準の定数だけ（推奨の計算そのものは viewpointTransform.ts）。
 */
import {
  VIEWPOINT_ROTATION_THRESHOLD_DEG as TRANSFORM_ROTATION_THRESHOLD_DEG,
  VIEWPOINT_SCALE_RATIO_THRESHOLD as TRANSFORM_SCALE_RATIO_THRESHOLD,
} from '@maplat/transform';
import type { ViewpointMode } from './viewpointMode.ts';

/**
 * 推奨の判定の基準（設計書 §10.2: p95 の向きのずれ 1.0°・縮尺のずれ 3%）。値は Transform の定数をそのまま使い、
 * 画面では縮尺を百分率で出す。
 */
export const VIEWPOINT_ROTATION_THRESHOLD_DEG = TRANSFORM_ROTATION_THRESHOLD_DEG;
export const VIEWPOINT_SCALE_THRESHOLD_PERCENT = Math.round(TRANSFORM_SCALE_RATIO_THRESHOLD * 1000) / 10;

/** 1 層の推奨。`stats` は判定に使った統計（95 パーセンタイル）。計算できなかったときは `failed`（モードはグリッド）。 */
export interface ViewpointRecommendation {
  mode: ViewpointMode;
  stats?: { p95RotationDiffDeg: number; p95ScaleRatioDiff: number; sampleCount: number };
  failed?: boolean;
}

/**
 * 全層の推奨を地図に 1 つのモードへまとめる規則（§10.3）。全層が固定のときだけ固定、
 * 1 層でもグリッド（推奨を計算できない層を含む）ならグリッド。層が 0 件ならグリッド。
 */
export function combineViewpointModes(modes: readonly ViewpointMode[]): ViewpointMode {
  return modes.length > 0 && modes.every((mode) => mode === 'constant') ? 'constant' : 'grid';
}

/** 推定パネルで、試し表示の層の推奨と地図全体の推奨。 */
export interface PanelViewpointRecommendation {
  /** 地図全体の推奨（採用すると viewpointMode がこの値で上書きされる） */
  mode: ViewpointMode;
  /** 試し表示の層だけの推奨 */
  own: ViewpointRecommendation;
  /** この層は固定でも、ほかの層がグリッドのせいで地図全体がグリッドになる */
  blockedByOthers: boolean;
}

/**
 * 試し表示の層の推奨 `own` と、ほかの層の推奨 `others`（今の構成）から、地図全体の推奨を出す。
 * `own` が無い（元のまま・三角網を作れなかった）ときは何も出さない。
 */
export function panelViewpointRecommendation(
  own: ViewpointRecommendation | undefined, others: readonly ViewpointMode[],
): PanelViewpointRecommendation | undefined {
  if (!own) return undefined;
  const mode = combineViewpointModes([own.mode, ...others]);
  return { mode, own, blockedByOthers: own.mode === 'constant' && mode === 'grid' };
}

/** 画面の 1〜2 行の元。文言は t() で組む（キーと値だけを返す）。 */
export interface ViewpointRecommendationView {
  modeKey: 'mapedit.viewpoint_mode_constant' | 'mapedit.viewpoint_mode_grid';
  /** 向きの差（度）と縮尺の差（%）。95 パーセンタイル。計算できなかったときは無い */
  detail?: { rotationDeg: string; scalePercent: string; maxRotationDeg: string; maxScalePercent: string };
  /** 補足の文言のキー（計算できなかった・ほかの層のせい） */
  noteKey?: 'mapedit.crs_viewpoint_recommend_failed' | 'mapedit.crs_viewpoint_recommend_blocked';
}

export function viewpointRecommendationView(rec: PanelViewpointRecommendation): ViewpointRecommendationView {
  const view: ViewpointRecommendationView = {
    modeKey: rec.mode === 'constant' ? 'mapedit.viewpoint_mode_constant' : 'mapedit.viewpoint_mode_grid',
  };
  const stats = rec.own.stats;
  if (stats && !rec.own.failed) {
    view.detail = {
      rotationDeg: stats.p95RotationDiffDeg.toFixed(1),
      scalePercent: (stats.p95ScaleRatioDiff * 100).toFixed(1),
      maxRotationDeg: String(VIEWPOINT_ROTATION_THRESHOLD_DEG),
      maxScalePercent: String(VIEWPOINT_SCALE_THRESHOLD_PERCENT),
    };
  }
  if (rec.own.failed) view.noteKey = 'mapedit.crs_viewpoint_recommend_failed';
  else if (rec.blockedByOthers) view.noteKey = 'mapedit.crs_viewpoint_recommend_blocked';
  return view;
}
