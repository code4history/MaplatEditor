// パネルの本文（配信元が配る側）のための入口。
// 本文は SDK と、Editor と同じ値の検査を、この 1 か所から読み込む。
import { startPanelSdk } from "./panelSdk";
import { checkEditorToPanel, parsePortMessage } from "./panelProtocol";

export type { PanelDisplayValue, PanelElementLike } from "./panelSdk";

/**
 * 本文の起動を始める。Editor と同じ値の検査を組み込んだ startPanelSdk。
 * parentOrigin は配信の時に埋め込む、許可した親の origin 1 つ（https の origin など）。
 */
export function startPanelBody(options: {
  parentOrigin: string;
  element: string;
  elementFactory(): CustomElementConstructor;
}): void {
  startPanelSdk({ ...options, checks: { parsePortMessage, checkEditorToPanel } });
}
