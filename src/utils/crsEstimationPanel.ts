import type { EstimationResult, GcpPair, RecommendationReason, TransformSetup, WorldFile } from '@c4h/teiresias';
import { recommendTransformSetup, shouldRecommendCrsSwitch } from '@c4h/teiresias';
import type { CrsObject, EdgeSet, YaxisMode } from '@maplat/transform';
import { worldFileToCrs } from '@maplat/transform';
import type { CrsAdoptionSelection } from './crsAdoption.ts';
import type { CrsEstimationResponse, SelectedCrsCandidate } from '../types/crsEstimation';
import { compiledGeoJsonToMercator, reverseFollowEdgeAxis } from './compiledGeo.ts';
import { crsToLonLat, crsToMercator, geodesicDistanceMeters, reprojectLayerCoords } from './crsProjection.ts';

/** 変換の形の画面の並び。A〜C の記号は画面に出さず、ラベルキーだけを持つ。 */
export type TransformSetupKey = 'A' | 'B' | 'C';

/** 比較プレビューの切り替え（元の状態 / A / B / C）。 */
export type PreviewMode = 'original' | TransformSetupKey;

export const SETUP_LABEL_KEYS = {
  A: 'mapedit.crs_setup_a',
  B: 'mapedit.crs_setup_b',
  C: 'mapedit.crs_setup_c',
  legacyV2: 'mapedit.crs_setup_legacy',
} as const;

export function setupKeyOf(setup: TransformSetup): TransformSetupKey {
  if (setup === 'worldFileOnly') return 'A';
  if (setup === 'tinGlobal') return 'B';
  return 'C';
}

export function setupLabelKey(setup: TransformSetupKey | 'legacyV2' | string): string {
  if (setup === 'A' || setup === 'B' || setup === 'C' || setup === 'legacyV2') return SETUP_LABEL_KEYS[setup];
  return SETUP_LABEL_KEYS.legacyV2;
}

export type EstimationOkResponse = Extract<CrsEstimationResponse, { status: 'ok' | 'ok_with_warnings' | 'insufficient' }>;

/** 失敗（`status: 'failed'`・`selected` 無し）の結果は、部分順位があっても表示・選択・比較・採用に使わない。 */
export function usableEstimation(response: CrsEstimationResponse | null | undefined): EstimationOkResponse | null {
  if (!response || response.status === 'canceled' || response.status === 'failed') return null;
  if (!response.selected) return null;
  return response;
}

/**
 * 推定できなかった理由の文言のキー。使える結果・中止・推定前は null。
 * `insufficient` で候補が無い応答も、黙って空の画面にせず理由を出す。
 */
export function estimationFailureMessageKey(response: CrsEstimationResponse | null | undefined): string | null {
  if (!response || response.status === 'canceled') return null;
  if (response.status !== 'failed') return response.selected ? null : 'mapedit.crs_estimate_failed_insufficient';
  switch (response.failureReason) {
    case 'too_many_gcps': return 'mapedit.crs_estimate_failed_too_many';
    case 'invalid_world_file': return 'mapedit.crs_estimate_failed_mirrored';
    case 'timeout': return 'mapedit.crs_estimate_failed_timeout';
    default: return 'mapedit.crs_estimate_failed';
  }
}

/**
 * 推定結果が古いか（§4.8: 結果が古くなった後は「推奨のまま採用」を出さない）。
 * `editGeneration` が進んだら古い。推定前（`resultGeneration` 無し）は古くはないが、結果自体が無い。
 */
export function isEstimationStale(resultGeneration: number | null, editGeneration: number): boolean {
  return resultGeneration !== null && resultGeneration !== editGeneration;
}

/**
 * 推定の入力（§1(b) `geoBasis: LONLAT`）。層の座標系の GCP（`[pixel, geo, …]`）の
 * `gcp[1]` を WGS84 `[lon, lat]` へ写す。1 点でも写せなければ全体を出さない。
 */
export function estimateGcpsFromLayer(
  gcps: readonly (readonly number[][])[],
  crs?: CrsObject,
): GcpPair[] | null {
  const out: GcpPair[] = [];
  for (const gcp of gcps) {
    const lonLat = crsToLonLat(gcp[1], crs);
    if (lonLat === false || !Number.isFinite(lonLat[0]) || !Number.isFinite(lonLat[1])) return null;
    out.push({ pixel: [gcp[0][0], gcp[0][1]], geo: [lonLat[0], lonLat[1]] });
  }
  return out;
}

export interface PipelineSummary {
  candidateCount: number;
  transformableCount: number;
  fittedCount: number;
  crsLabel: string | null;
  unitName: string | null;
  yScaleSign: -1 | 1 | null;
  currentSetupKey: string;
}

export function candidateCrsLabel(candidate: { authority: string; code: string } | null | undefined): string | null {
  return candidate ? `${candidate.authority}:${candidate.code}` : null;
}

export function buildPipelineSummary(response: EstimationOkResponse, currentSetup: string): PipelineSummary {
  const selected = response.selected!;
  return {
    candidateCount: response.candidateCount,
    transformableCount: response.transformableCount,
    fittedCount: response.ranked.length,
    crsLabel: candidateCrsLabel(selected),
    unitName: selected.unit?.name ?? null,
    yScaleSign: Number.isFinite(selected.worldFile?.yScale)
      ? ((selected.worldFile.yScale < 0 ? -1 : 1) as -1 | 1)
      : null,
    currentSetupKey: setupLabelKey(currentSetup),
  };
}

export type Comparison3857 =
  | { kind: 'switch'; percent: number; crsLabel: string }
  | { kind: 'keep'; percent: number; crsLabel: string }
  | { kind: 'unavailable' };

/** 3857 の基準スコアが欠損・0 以下・非有限のときは数値差を出さない。 */
export function compare3857(
  base3857Score: number | null | undefined,
  best: { score: number | null | undefined; authority: string; code: string },
): Comparison3857 {
  if (base3857Score === null || base3857Score === undefined
    || !Number.isFinite(base3857Score) || base3857Score <= 0) return { kind: 'unavailable' };
  const bestScore = best.score;
  if (bestScore === null || bestScore === undefined || !Number.isFinite(bestScore)) return { kind: 'unavailable' };
  const percent = ((base3857Score - bestScore) / base3857Score) * 100;
  const label = candidateCrsLabel(best)!;
  return shouldRecommendCrsSwitch(bestScore, base3857Score)
    ? { kind: 'switch', percent, crsLabel: label }
    : { kind: 'keep', percent, crsLabel: label };
}

/** 今の層の CRS の見せ方。識別子があれば「権威:番号」、proj4・WKT の定義だけなら形式の名前。CRS が無い層は EPSG:3857 */
export type CurrentCrsLabel = { kind: 'id'; label: string } | { kind: 'custom'; format: 'proj4' | 'WKT' };

export function currentCrsLabel(crs: CrsObject | undefined | null): CurrentCrsLabel {
  if (!crs) return { kind: 'id', label: 'EPSG:3857' };
  if (crs.authority && crs.code !== undefined && crs.code !== '') return { kind: 'id', label: `${crs.authority}:${crs.code}` };
  if (typeof crs.epsg === 'number') return { kind: 'id', label: `EPSG:${crs.epsg}` };
  if (crs.proj4) return { kind: 'custom', format: 'proj4' };
  if (crs.wkt) return { kind: 'custom', format: 'WKT' };
  return { kind: 'id', label: 'EPSG:3857' };
}

/**
 * 推奨の結論を、今の層の CRS と比べて出し分ける（人間の画面での指摘 2026-12-11）。
 * - keep-current: 推奨の CRS が今の CRS と同じ（このまま）
 * - back-to-3857: 推奨が EPSG:3857 で、今は別の CRS（EPSG:3857 へ戻す）
 * - switch: それ以外（〇〇 へ変更）
 * percent は最良候補の適合スコアが EPSG:3857 より何 % 小さいか（compare3857 と同じ）。bestLabel は最良候補。
 * reason は推奨の理由: 'improves'（最良候補が閾値を超えて良い → 最良候補を推す）／'below-threshold'（差が閾値未満 → 3857 を推す）。
 * 画面は reason で「EPSG:3857 より x% 小さい」か「最良候補 〇〇 との差 x%・閾値未満」かを書き分け、何と比べた値かを示す。
 */
export type CrsVerdict =
  | { kind: 'keep-current' | 'back-to-3857' | 'switch'; crsLabel: string; bestLabel: string; percent: number; reason: 'improves' | 'below-threshold' }
  | { kind: 'unavailable' };

export function crsVerdict(state: Comparison3857, current: CurrentCrsLabel): CrsVerdict {
  if (state.kind === 'unavailable') return { kind: 'unavailable' };
  const target = state.kind === 'switch' ? state.crsLabel : 'EPSG:3857';
  const reason = state.kind === 'switch' ? 'improves' as const : 'below-threshold' as const;
  const base = { crsLabel: target, bestLabel: state.crsLabel, percent: state.percent, reason };
  if (current.kind === 'id' && current.label === target) return { kind: 'keep-current', ...base };
  return { kind: state.kind === 'keep' ? 'back-to-3857' : 'switch', ...base };
}

export interface CandidateRow {
  rank: number;
  id: string;
  authority: string;
  code: string;
  name: string;
  score: number | null;
  rmsMeters: number;
  unitName: string;
  diff3857Percent: number | null;
  coreCompatible: boolean;
  coreIncompatibilityReason?: string;
}

/** `ranked` は診断一覧専用。選択・比較・採用には選択候補の `selected` だけを使う。 */
export function candidateRows(
  ranked: readonly (EstimationResult['ranked'][number] & {
    id: string; name: string; coreCompatible: boolean; coreIncompatibilityReason?: string;
  })[],
  base3857Score: number | null | undefined,
): CandidateRow[] {
  const base = base3857Score !== null && base3857Score !== undefined && Number.isFinite(base3857Score) && base3857Score > 0
    ? base3857Score
    : null;
  return ranked.map((row, index) => ({
    rank: index + 1,
    id: row.id,
    authority: row.authority,
    code: row.code,
    name: row.name,
    score: row.score,
    rmsMeters: row.rmsMeters,
    unitName: row.unit?.name ?? '',
    diff3857Percent: base !== null && row.score !== null && Number.isFinite(row.score)
      ? ((base - row.score) / base) * 100
      : null,
    coreCompatible: row.coreCompatible,
    ...(row.coreIncompatibilityReason !== undefined ? { coreIncompatibilityReason: row.coreIncompatibilityReason } : {}),
  }));
}

export interface ResidualRow {
  index: number;
  measuredMerc: [number, number];
  predictedMerc: [number, number];
  distanceMeters: number;
}

/**
 * 残差（選択候補の `gcpsNew` と換算済み `worldFile` の同一変換済み点列で計算する。再換算しない）。
 * 予測 = `worldFileToCrs(worldFile, pixel)`、実測 = `gcpsNew[i].geo`、距離 = Karney 法の測地線距離。
 */
export function residualRows(
  selected: Pick<SelectedCrsCandidate, 'crs' | 'worldFile' | 'gcpsNew'>,
  gcps: readonly GcpPair[],
): ResidualRow[] {
  const rows: ResidualRow[] = [];
  for (let index = 0; index < gcps.length; index += 1) {
    const gcp = gcps[index];
    const reference = selected.gcpsNew[index];
    if (!gcp || !reference) continue;
    const predicted = worldFileToCrs(selected.worldFile as WorldFile, [gcp.pixel[0], gcp.pixel[1]]);
    const measured = reference.geo;
    const predictedLonLat = Array.isArray(predicted) ? crsToLonLat(predicted, selected.crs) : false;
    const measuredLonLat = crsToLonLat(measured, selected.crs);
    const predictedMerc = Array.isArray(predicted) ? crsToMercator(predicted, selected.crs) : false;
    const measuredMerc = crsToMercator(measured, selected.crs);
    if (predictedLonLat === false || measuredLonLat === false
      || predictedMerc === false || measuredMerc === false) continue;
    rows.push({
      index: index + 1,
      measuredMerc: [measuredMerc[0], measuredMerc[1]],
      predictedMerc: [predictedMerc[0], predictedMerc[1]],
      distanceMeters: geodesicDistanceMeters(predictedLonLat, measuredLonLat),
    });
  }
  return rows;
}

export type ResidualScaleMode = '1x' | '5x' | 'auto';

export interface ResidualArrow {
  index: number;
  distanceMeters: number;
  from: [number, number];
  to: [number, number];
}

/** 残差矢印（`#mercMap` は 3857）。倍率は 1x / 5x / 自動拡大（最大 40 画素程度）。 */
export function residualArrows(
  rows: readonly ResidualRow[],
  mode: ResidualScaleMode,
  resolution: number,
): ResidualArrow[] {
  const drawable = rows.filter((row) => Number.isFinite(row.distanceMeters));
  let factor = mode === '5x' ? 5 : 1;
  if (mode === 'auto') {
    const maxVector = Math.max(0, ...drawable.map((row) => Math.hypot(
      row.predictedMerc[0] - row.measuredMerc[0],
      row.predictedMerc[1] - row.measuredMerc[1],
    )));
    factor = maxVector > 0 && Number.isFinite(resolution) && resolution > 0
      ? (40 * resolution) / maxVector
      : 1;
  }
  return drawable.map((row) => ({
    index: row.index,
    distanceMeters: row.distanceMeters,
    from: [row.measuredMerc[0], row.measuredMerc[1]],
    to: [
      row.measuredMerc[0] + (row.predictedMerc[0] - row.measuredMerc[0]) * factor,
      row.measuredMerc[1] + (row.predictedMerc[1] - row.measuredMerc[1]) * factor,
    ],
  }));
}

export interface SetupCard {
  key: TransformSetupKey;
  recommended: boolean;
  disabled: boolean;
}

export interface SetupAdvice {
  reason: RecommendationReason;
  score: number | null;
  cards: SetupCard[];
  /** `borderline` のとき 2 案の先頭（より近い側）。 */
  borderlineSetupKey: TransformSetupKey | null;
}

/**
 * CRS とワールドファイルだけで「ほぼ誤差がない」と見なす、GCP の残差の上限（古地図の画素）。
 * 手元の地図では、測量図を下敷きにした現代の地図が平均 2.5〜3.1・最大 4.2〜4.3 で、古地図や絵図は
 * 平均 8 以上か、どこかに 15 以上の外れを持つ。地図の大きさに対する割合では、広い地図の大きな誤差を見落とす。
 */
export const WORLD_FILE_ONLY_MAX_RMS_PIXELS = 5;
export const WORLD_FILE_ONLY_MAX_PIXELS = 10;

/** 候補の CRS とワールドファイルだけで変換したときの、GCP ごとの残差（古地図の画素）の平均（RMS）と最大。 */
export function worldFilePixelResiduals(
  candidate: Pick<SelectedCrsCandidate, 'worldFile' | 'gcpsNew'>,
): { rms: number; max: number } | null {
  const { xScale, xSkew, ySkew, yScale } = candidate.worldFile as WorldFile;
  const determinant = xScale * yScale - xSkew * ySkew;
  if (!candidate.gcpsNew.length || !Number.isFinite(determinant) || determinant === 0) return null;
  let sum = 0;
  let max = 0;
  for (const { pixel, geo } of candidate.gcpsNew) {
    const predicted = worldFileToCrs(candidate.worldFile as WorldFile, [pixel[0], pixel[1]]);
    if (!Array.isArray(predicted)) return null;
    const dx = geo[0] - predicted[0];
    const dy = geo[1] - predicted[1];
    const squared = ((yScale * dx - xSkew * dy) / determinant) ** 2 + ((xScale * dy - ySkew * dx) / determinant) ** 2;
    if (!Number.isFinite(squared)) return null;
    sum += squared;
    max = Math.max(max, Math.sqrt(squared));
  }
  return { rms: Math.sqrt(sum / candidate.gcpsNew.length), max };
}

/**
 * 候補の変換の形の推奨。CRS とワールドファイルだけの形は、GCP の所で誤差がほぼ無いときだけ推奨し、
 * 局地の誤差が残る地図には三角網での補完を推奨する（三角網は作らずに、GCP の残差だけで決める）。
 * 地図の大きさに対する割合（score）と画素の残差の、両方が小さいことを求める。
 */
export function candidateSetupAdvice(
  candidate: SelectedCrsCandidate,
  vertexMode: 'plain' | 'birdeye',
  demotedSetup: TransformSetupKey | null = null,
): SetupAdvice {
  const advice = setupAdvice(estimationResultFor(candidate), vertexMode, demotedSetup);
  if (demotedSetup || (advice.reason !== 'clear' && advice.reason !== 'borderline')) return advice;
  const residuals = worldFilePixelResiduals(candidate);
  if (!residuals || !advice.cards.some((card) => card.key === 'A' && card.recommended)) return advice;
  if (residuals.rms <= WORLD_FILE_ONLY_MAX_RMS_PIXELS && residuals.max <= WORLD_FILE_ONLY_MAX_PIXELS) return advice;
  return {
    ...advice, reason: 'clear', borderlineSetupKey: null,
    cards: advice.cards.map((card) => ({ ...card, recommended: card.key === 'B' })),
  };
}

/** `recommendTransformSetup` を画面のカードへ写す。A〜C を必ず並べ、推奨バッジと無効を付ける。 */
export function setupAdvice(
  result: EstimationResult,
  vertexMode: 'plain' | 'birdeye',
  demotedSetup: TransformSetupKey | null = null,
): SetupAdvice {
  const recommendation = recommendTransformSetup(result, { vertexMode });
  const keys: TransformSetupKey[] = ['A', 'B', 'C'];
  const birdeye = recommendation.reason === 'birdeye';
  return {
    reason: recommendation.reason,
    score: recommendation.score,
    cards: keys.map((key) => ({
      key,
      recommended: demotedSetup
        ? key === demotedSetup
        : recommendation.reason === 'borderline'
          ? recommendation.setups.some((setup) => setupKeyOf(setup) === key)
          : recommendation.setups.length > 0 && setupKeyOf(recommendation.setups[0]) === key,
      disabled: birdeye && key !== 'C',
    })),
    borderlineSetupKey: recommendation.reason === 'borderline' && recommendation.setups.length
      ? setupKeyOf(recommendation.setups[0])
      : null,
  };
}

/** 「この変換の形を採用」へ渡す選択。比較と採用は同じ選択（`selected`）を使う。 */
export function manualSelection(selected: SelectedCrsCandidate, setup: TransformSetupKey): CrsAdoptionSelection {
  return { selected, setup };
}

/** 選択候補 1 件から `recommendTransformSetup` の入力（`EstimationResult`）を作る。 */
export function estimationResultFor(candidate: SelectedCrsCandidate): EstimationResult {
  return {
    status: 'ok',
    selected: {
      identity: { authority: candidate.authority, code: candidate.code },
      worldFile: candidate.worldFile as WorldFile,
      unit: candidate.unit,
      score: candidate.score,
      rmsMeters: candidate.rmsMeters,
      qualityGate: candidate.qualityGate,
    },
    ranked: [],
    warnings: [],
    untransformableIds: [],
    failure: null,
  };
}

export type AdoptRecommendedDisabledReason =
  | 'estimation-failed'
  | 'no-base-score'
  | 'unavailable'
  | 'core-incompatible';

export interface RecommendedPlan {
  crsChoice: 'best' | 'base3857';
  setup: TransformSetupKey;
  reason: RecommendationReason;
  selection: CrsAdoptionSelection;
  /** `borderline` のとき採る形のラベルキー（ボタン脇の案内で使う）。 */
  borderlineSetupLabelKey: string | null;
}

const isBase3857 = (candidate: { authority: string; code: string }): boolean =>
  candidate.authority === 'EPSG' && candidate.code === '3857';

/**
 * 「推奨のまま採用」のために `EPSG:3857` の単体再推定が要るときの候補 ID。要らない（最良候補が 3857）か、
 * 順位に 3857 が無いときは null。画面と fixture の生成器が同じ判定を使う。
 */
export function base3857CandidateId(response: EstimationOkResponse): string | null {
  const best = response.selected;
  if (!best || isBase3857(best)) return null;
  return response.ranked.find(isBase3857)?.id ?? null;
}

/** 「推奨のまま採用」に渡す 3857 の `selected`。単体再推定の結果が無ければ、最良候補が 3857 のときだけそれを使う。 */
export function resolveBase3857Selected(
  response: EstimationOkResponse,
  reestimated: SelectedCrsCandidate | null,
): SelectedCrsCandidate | null {
  if (reestimated) return reestimated;
  return response.selected && isBase3857(response.selected) ? response.selected : null;
}

export interface AdoptRecommendedInput {
  /** 全体推定の結果（`selected` が最良候補）。 */
  response: CrsEstimationResponse | null;
  /** `EPSG:3857` 単体再推定の完全な `selected`（無いときは呼び出し側で取得してから渡す）。 */
  base3857Selected: SelectedCrsCandidate | null;
  vertexMode: 'plain' | 'birdeye';
}

export interface AdoptRecommendedVerdict {
  plan: RecommendedPlan | null;
  disabled: AdoptRecommendedDisabledReason | null;
}

/**
 * 「推奨のまま採用」の採る内容（§4.8）。画面が「推奨」と示すものと 1 ビットも違わないよう、
 * 乗り換え判定（`shouldRecommendCrsSwitch`）と `recommendTransformSetup` だけから組み立てる。
 */
export function adoptRecommendedPlan(input: AdoptRecommendedInput): AdoptRecommendedVerdict {
  const usable = usableEstimation(input.response);
  if (!usable || !usable.selected) return { plan: null, disabled: 'estimation-failed' };
  const baseScore = usable.base3857Score;
  if (baseScore === null || baseScore === undefined || !Number.isFinite(baseScore) || baseScore <= 0) {
    return { plan: null, disabled: 'no-base-score' };
  }
  const best = usable.selected;
  // 画面が「推奨」と示せない（`unavailable`）ときは押せない（§4.8 押せない条件 1）
  if (candidateSetupAdvice(best, input.vertexMode).reason === 'unavailable') {
    return { plan: null, disabled: 'unavailable' };
  }
  const crsChoice: 'best' | 'base3857' = shouldRecommendCrsSwitch(best.score, baseScore) ? 'best' : 'base3857';
  const target = crsChoice === 'best' ? best : input.base3857Selected;
  if (!target) return { plan: null, disabled: 'no-base-score' };
  const advice = candidateSetupAdvice(target, input.vertexMode);
  if (advice.reason === 'unavailable' || advice.cards.every((card) => !card.recommended)) {
    return { plan: null, disabled: 'unavailable' };
  }
  if (!target.coreCompatible) return { plan: null, disabled: 'core-incompatible' };
  const setup: TransformSetupKey = advice.reason === 'birdeye'
    ? 'C'
    : (advice.borderlineSetupKey ?? advice.cards.find((card) => card.recommended)?.key ?? 'A');
  return {
    plan: {
      crsChoice,
      setup,
      reason: advice.reason,
      selection: manualSelection(target, setup),
      borderlineSetupLabelKey: advice.reason === 'borderline' ? setupLabelKey(setup) : null,
    },
    disabled: null,
  };
}

/** 「推奨のまま採用」で実際に入る CRS と変換の形。採用の処理へ渡す `plan.selection` だけから作る。 */
export function recommendedAdoptionTarget(plan: RecommendedPlan): { crsLabel: string; setupLabelKey: string } {
  return {
    crsLabel: candidateCrsLabel(plan.selection.selected)!,
    setupLabelKey: setupLabelKey(plan.selection.setup),
  };
}

/** 比べている候補が最良候補と違うときの、2 つの CRS。同じなら null。 */
export function comparedCandidateNotice(
  best: { authority: string; code: string } | null | undefined,
  compared: { authority: string; code: string } | null | undefined,
): { bestCrs: string; comparedCrs: string } | null {
  const bestCrs = candidateCrsLabel(best);
  const comparedCrs = candidateCrsLabel(compared);
  return bestCrs && comparedCrs && bestCrs !== comparedCrs ? { bestCrs, comparedCrs } : null;
}

/** 推定の警告（`DiagnosticFeedback` で結果の上に出す）。 */
export function warningMessageKeys(response: CrsEstimationResponse, gcpCount: number): string[] {
  const keys: string[] = [];
  const warnings = 'warnings' in response ? response.warnings : [];
  const codes = new Set(warnings.map((warning) => warning.code));
  if (gcpCount === 3 || codes.has('insufficientPointCount')) keys.push('mapedit.crs_warning_three_gcps');
  if (codes.has('affineSkippedInsufficientDof')) keys.push('mapedit.crs_warning_affine_skipped');
  if (codes.has('nearCollinearSource') || codes.has('affineSkippedCollinear')) {
    keys.push('mapedit.crs_warning_near_collinear');
  }
  return keys;
}

export interface PreviewMeshInput {
  /** Tin の `tins.bakw`（内部の地理座標）。 */
  bakw: unknown;
  yaxisMode?: 'invert' | 'follow';
  crs?: CrsObject;
}

/**
 * B/C ベクタ比較のメッシュを 3857 へ写す。`compiledGeo.ts` の共用 helper 経由で
 * `yaxisMode === 'follow'` の y 反転を戻す（主図・副層とも同じ経路）。
 */
export function previewMeshMercator(input: PreviewMeshInput): unknown | false {
  return compiledGeoJsonToMercator(input.bakw, input.yaxisMode, input.crs);
}

/**
 * B/C プレビューの対応線。`editorComputeBackend.updateTin` は `edges` に内部軸を期待するので、
 * 再投影した結果を `yaxisMode === 'follow'` のとき `reverseFollowEdgeAxis` で反転して渡す。
 */
export function previewTinEdges(
  edges: readonly EdgeSet[],
  fromCrs: CrsObject | undefined,
  toCrs: CrsObject | undefined,
  yaxisMode: YaxisMode | undefined,
): EdgeSet[] {
  const reprojected = reprojectLayerCoords([], edges, fromCrs, toCrs).edges;
  return yaxisMode === 'follow' ? reverseFollowEdgeAxis(reprojected) : reprojected;
}

export interface PreviewCornersInput {
  worldFile: WorldFile;
  crs: CrsObject;
  /** 画像側の外枠（主図は四隅、副層は `bounds` の輪）。 */
  pixelCorners: readonly (readonly number[])[];
}

/** A（ワールドファイルだけ）の比較: 画像側の外枠ポリゴンを 3857 へ写す。 */
export function previewCornerPolygonMercator(input: PreviewCornersInput): {
  type: 'Feature';
  geometry: { type: 'Polygon'; coordinates: number[][][] };
  properties: Record<string, never>;
} | null {
  const corners: number[][] = [];
  for (const pixel of input.pixelCorners) {
    const inCrs = worldFileToCrs(input.worldFile, [pixel[0], pixel[1]]);
    const merc = crsToMercator(inCrs, input.crs);
    if (merc === false) return null;
    corners.push([merc[0], merc[1]]);
  }
  if (corners.length < 3) return null;
  corners.push([...corners[0]]);
  return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [corners] }, properties: {} };
}

/** 画像側の外枠（主図は `[0,0]-[w,h]`、副層は `bounds` の輪）。 */
export function pixelCornersForLayer(width: number, height: number, bounds?: readonly (readonly number[])[]): number[][] {
  if (bounds && bounds.length >= 3) return bounds.map((point) => [point[0], point[1]]);
  return [[0, 0], [width, 0], [width, height], [0, height]];
}

/** 比較プレビューの入力（選択候補の `gcpsNew`・再投影した `edges_new`・換算済み `worldFile` のみ）。 */
export interface PreviewInputs {
  gcpsNew: GcpPair[];
  edgesNew: unknown[];
  worldFile: WorldFile;
}
