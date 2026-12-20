// プラグインの manifest の宣言の型の、一時の写し。
//
// 正本は @maplat/core の src/element_contract.ts（code4history/MaplatCore#212）で、下の 10 の型の
// うち 7 つはその字面のままである。EditorContributions は panelVersion を足した版、
// パネルの 2 つ（EditorPanelDeclaration・EditorPanelContributions）は Editor 側の提案で、
// Core への追加が公開されるまでの写しである。
// 型を持つ @maplat/core が公開されたら、このファイルを消して
// contract.ts の再輸出を @maplat/core/common に向ける。
// このファイルを直に読むのは contract.ts だけにする（ほかは contract.ts から読む）。
import type { Localized } from "@maplat/core/common";

export type PluginKind = "core" | "ui" | "editor";
export type PluginSlotName = "panel" | "overlay";
export type PluginCommandPlace = "menu" | "toolbar";

export interface PluginCommand {
  id: string;
  title: Localized;
  icon?: string;
  places?: PluginCommandPlace[];
  action: "panel" | "call";
  toggle?: boolean;
}

export interface EditorActionDeclaration {
  /** ^[a-z][a-z0-9-]*$（contributes.commands の id と同じ） */
  id: string;
  /** ボタン・メニューの行に出す名前 */
  title: Localized;
  /** 置き場の名前。一覧は Editor の側。未知の名前は読み飛ばす */
  places: string[];
  /** 既定 true */
  requireClean?: boolean;
  confirm?: { message: Localized; destructive?: boolean };
  /** 明示できるのは "none" だけ。省くと置き場から決まる */
  refreshAfter?: "none";
}

export interface EditorSourceDeclaration {
  id: string;
  /** 選び元の名前 */
  title: Localized;
  /** 置き場の名前（1 つ）。返り値の形が置き場で決まるため */
  place: string;
}

export interface EditorPanelDeclaration {
  /** ^[a-z][a-z0-9-]*$（actions の id と同じ）。重複は同一プラグインの panels 内だけで拒む */
  id: string;
  /** 枠・候補に出す名前 */
  title: Localized;
  /** 置き場の名前（1 つ）。一覧は Editor の側。未知の名前はその項目だけ読み飛ばす */
  place: string;
  /** 小文字英字始まりの英数字を単一ハイフンで区切った独自要素名（ハイフン必須）。予約名は Editor が拒む */
  element: string;
  /** 省略時 none。ほかに書けるのは point-count だけ */
  context?: "none" | "point-count";
}

export interface EditorContributions {
  actions?: EditorActionDeclaration[];
  sources?: EditorSourceDeclaration[];
  /** 書き出しの前に呼んでほしい対象 */
  exportHooks?: { targets: Array<"map" | "app"> };
  /** 予約。v1 は中身を読まない */
  storage?: unknown;
  /** v2 の印。印が無い時は panels を読まない。印があって正の整数でない時は invalid-manifest */
  panelVersion?: number;
  /** 予約（v2 の本文）。印が無ければ従来どおり中身を読まない */
  panels?: unknown;
}

/** 検証の後の contributes.editor。絞り込み後だけ panelVersion は 1、panels は空でない配列 */
export interface EditorPanelContributions extends EditorContributions {
  panelVersion: 1;
  panels: [EditorPanelDeclaration, ...EditorPanelDeclaration[]];
}

export interface PluginManifest {
  manifestVersion: 1;
  id: string;
  version: string;
  name: Localized;
  kind: PluginKind;
  license: string;
  entry?: string;
  requires?: { host?: Record<string, string>; supports?: string[] };
  permissions?: string[];
  capabilities?: unknown;
  contributes?: {
    element?: string;
    slots?: PluginSlotName[];
    commands?: PluginCommand[];
    iconSets?: Array<{
      setId: string;
      title?: Localized;
      icons: Array<{ id: string; ext: "png" | "svg" }>;
    }>;
    baseMaps?: Array<Record<string, unknown>>;
    importers?: Array<Record<string, unknown>>;
    editor?: EditorContributions;
  };
  entitlement?: { productId: string; requiredEntitlement: string };
  integrity?: { entry?: string; files?: Record<string, string> };
  [unknownField: string]: unknown;
}
