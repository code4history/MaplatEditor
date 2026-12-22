// 試験用の本文のビルド入口。本文のための公開の入口（panelBody）をそのまま使う
// （Editor 側と同じ値の検査を組み込んだ物。配信側の写しではない）。
// 親 origin と要素名は build.mjs の define で固定する。要素の定義は start まで実行しない
// ファクトリに包む。
import { startPanelBody } from "../../../src/plugins/panelBody";
import { POINT_GUIDE_ELEMENT, pointGuideElementFactory } from "./pointGuide";

declare const PANEL_BODY_PARENT_ORIGIN: string;

startPanelBody({
  parentOrigin: PANEL_BODY_PARENT_ORIGIN,
  element: POINT_GUIDE_ELEMENT,
  elementFactory: pointGuideElementFactory,
});

// SDK の起動を終えた印（試験が SDK 実行済みを確かめるための物）。例外が出た時は立たない
(window as unknown as { __panelBodyRan?: boolean }).__panelBodyRan = true;
