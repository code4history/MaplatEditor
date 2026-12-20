// 試験用の本文のビルド入口。固定 SDK に、Editor 側と同じ純粋な値検査を渡す
// （panelProtocol の受信検査そのもの。配信側の写しではない）。
// 親 origin と要素名は build.mjs の define で固定する。要素の定義は start まで実行しない
// ファクトリに包む。
import { startPanelSdk } from "../../../src/plugins/panelSdk";
import { checkEditorToPanel, parsePortMessage } from "../../../src/plugins/panelProtocol";
import { POINT_GUIDE_ELEMENT, pointGuideElementFactory } from "./pointGuide";

declare const PANEL_BODY_PARENT_ORIGIN: string;

startPanelSdk({
  parentOrigin: PANEL_BODY_PARENT_ORIGIN,
  element: POINT_GUIDE_ELEMENT,
  elementFactory: pointGuideElementFactory,
  checks: { parsePortMessage, checkEditorToPanel },
});

// SDK の起動を終えた印（試験が SDK 実行済みを確かめるための物）。例外が出た時は立たない
(window as unknown as { __panelBodyRan?: boolean }).__panelBodyRan = true;
