/**
 * 視点の変換モード（MaplatEditor#335）。地図全体（本図と全副層）で 1 つの値で、
 * 地図 JSON の最上位 `viewpointMode` に持つ。副層（`sub_maps[i]`）には持たない。
 * 省略した地図は、読み込む側（MaplatTransform）でグリッドとして動く。
 *
 * 型は Transform の `ViewpointMode` と同じ形。Main の保存の経路は Transform の版に頼らないので、ここに置く。
 */
export type ViewpointMode = 'constant' | 'grid';

export function isViewpointMode(value: unknown): value is ViewpointMode {
  return value === 'constant' || value === 'grid';
}

/** 画面で選ばれている値。省略・未知の値は、実行時の扱いと同じくグリッド。 */
export function effectiveViewpointMode(value: unknown): ViewpointMode {
  return value === 'constant' ? 'constant' : 'grid';
}
