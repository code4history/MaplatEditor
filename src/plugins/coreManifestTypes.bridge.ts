// プラグインの manifest の宣言の型の、一時の写し。
//
// 正本は @maplat/core の src/element_contract.ts（code4history/MaplatCore#212）で、下の 8 つの型は
// その字面のままである。型を持つ @maplat/core が公開されたら、このファイルを消して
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

export interface EditorContributions {
  actions?: EditorActionDeclaration[];
  sources?: EditorSourceDeclaration[];
  /** 書き出しの前に呼んでほしい対象 */
  exportHooks?: { targets: Array<"map" | "app"> };
  /** 予約。v1 は中身を読まない */
  storage?: unknown;
  /** 予約（v2）。v1 は中身を読まない */
  panels?: unknown;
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
