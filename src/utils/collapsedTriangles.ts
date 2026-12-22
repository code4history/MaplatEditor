/**
 * 残ったつぶれた三角形（片方の面で 3 点が一直線に並ぶ三角形。MaplatTin#131）を、三角網の診断から読む。
 *
 * つぶれているかの判定は MaplatTin が持つ（`Tin#collapsedTriangles`。strict の最終判定と同じ関数）。
 * ここでは判定しない。判定の式を Editor の側に写さないこと（Tin の判定が変わったときに、
 * 「strict_error なのに印が出ない」「印が出るのに strict」という食い違いになる）。
 */
import type { CollapsedTriangle } from '@maplat/tin';

export type { CollapsedTriangle };

/**
 * 三角網のオブジェクトから、残ったつぶれた三角形の一覧を読む。座標は内部の座標（compiled と同じ）。
 * Plan A（ワールドファイルだけ）・エラーの層・一覧を出さない版の Tin では空。
 */
export function collapsedTrianglesOfTin(tin: unknown): CollapsedTriangle[] {
  if (!tin || typeof tin !== 'object') return [];
  const list = (tin as { collapsedTriangles?: unknown }).collapsedTriangles;
  return Array.isArray(list) ? list as CollapsedTriangle[] : [];
}

/** つぶれた三角形の印（エラーの場所。地図とメッセージで同じものを指す）。 */
export const COLLAPSED_TRIANGLE_COLOR = '#dc3545';
export const COLLAPSED_TRIANGLE_WIDTH = 3;
export const COLLAPSED_TRIANGLE_FILL = 'rgba(220, 53, 69, 0.25)';
