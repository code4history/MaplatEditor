// パネル（v2）の宣言の検証と絞り込み。純粋な関数だけ（表も通信も持たない）。
// 登録への組み込みは registrationChecks.ts、列挙は contributions.ts が行う。
import type { EditorContributions, EditorPanelDeclaration } from "./contract";
import { isLocalizedValue } from "./localize";

/** 宣言の id の正規表現（actions・sources と同じ） */
export const EDITOR_DECLARATION_ID = /^[a-z][a-z0-9-]*$/;

/** 独自要素名。小文字英字始まりの英数字を単一のハイフンで区切る（ハイフン必須） */
export const PANEL_ELEMENT_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/;

/** HTML 標準と Maplat の既存の要素名。形が合っていても拒む */
const RESERVED_ELEMENT_NAMES: ReadonlySet<string> = new Set([
  "maplat-app",
  "maplat-ui",
  "annotation-xml",
  "color-profile",
  "font-face",
  "font-face-src",
  "font-face-uri",
  "font-face-format",
  "font-face-name",
  "missing-glyph",
]);

/** パネルの宣言 1 つの形。未知の欄は保存するが、ここでは読まない */
export function panelDeclarationValid(value: unknown): value is EditorPanelDeclaration {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const panel = value as Record<string, unknown>;
  if (typeof panel.id !== "string" || !EDITOR_DECLARATION_ID.test(panel.id)) return false;
  if (!isLocalizedValue(panel.title)) return false;
  if (typeof panel.place !== "string") return false;
  if (typeof panel.element !== "string" || !PANEL_ELEMENT_PATTERN.test(panel.element)) return false;
  if (RESERVED_ELEMENT_NAMES.has(panel.element)) return false;
  if (panel.context !== undefined && panel.context !== "none" && panel.context !== "point-count") return false;
  return true;
}

/**
 * 印（panelVersion）を見て panels を読む。表の検査から呼ぶ純粋な関数。
 * - 印が無い: panels を読まない（空の配列。v1 と同じ）
 * - 正整数だが 1 ではない: 欄を無視する（空の配列。非対応の診断は凍結した manifest の印から導く）
 * - 1: 検証済みの非空配列を返す
 * - 正整数でない、または 1 で配列が無い・空・重複・不正な値: null（invalid-manifest）
 */
export function readPanelDeclarations(editor: Record<string, unknown>): EditorPanelDeclaration[] | null {
  const mark = editor.panelVersion;
  if (mark === undefined) return [];
  if (typeof mark !== "number" || !Number.isInteger(mark) || mark <= 0) return null;
  if (mark !== 1) return [];
  const panels = editor.panels;
  if (!Array.isArray(panels) || panels.length < 1) return null;
  if (!panels.every(panelDeclarationValid)) return null;
  const ids = panels.map((panel) => (panel as EditorPanelDeclaration).id);
  if (new Set(ids).size !== ids.length) return null;
  return panels as EditorPanelDeclaration[];
}

/**
 * 検証済みの panels だけを配列として返す（列挙用の絞り込み）。
 * 印が 1 でない限り unknown のまま触らない（検証していない値を配列として扱わない）。
 */
export function panelDeclarationsOf(editor: EditorContributions | undefined): EditorPanelDeclaration[] {
  if (!editor || editor.panelVersion !== 1 || !Array.isArray(editor.panels)) return [];
  return editor.panels as EditorPanelDeclaration[];
}
