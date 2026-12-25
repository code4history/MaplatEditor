// 画面の差し込み口が登録の表から読むときの、共通の小さな関数。
import type {
  EditorActionDeclaration,
  EditorActionPlace,
  EditorPanelDeclaration,
  EditorPanelPlace,
  EditorPluginEntry,
  EditorSourceDeclaration,
  EditorSourcePlace,
} from "./contract";
import { panelDeclarationsOf } from "./panelDeclaration";

/** この版の Editor が知っている置き場の名前。ここに無い名前の宣言は、どの画面にも出ない */
const KNOWN_PLACES: {
  readonly actions: readonly EditorActionPlace[];
  readonly sources: readonly EditorSourcePlace[];
  readonly panels: readonly EditorPanelPlace[];
} = {
  actions: ["mapEdit.header", "assetList.row", "mapList.row", "appList.header"],
  sources: ["mapImage", "asset", "iiifImport"],
  panels: ["mapEdit.header"],
};

/** プラグインの id を比べるときの畳み方（大文字小文字を区別しない。id の字種は ASCII に限られている） */
export function foldPluginId(id: string): string {
  return id.toLowerCase();
}

/** 値として等しいか。組はキーの順に依らず、配列は順を見る */
function valueEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => valueEquals(item, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.hasOwn(right, key) && valueEquals(left[key], right[key]));
}

export interface ContributionIdentity {
  pluginId: string;
  version: string;
  declaration: unknown;
}

/**
 * 「同じ宣言」か。登録し直しで key が変わっても、プラグインの id（畳んで比べる）・version・宣言が
 * 同じなら、画面は同じ操作・同じ選び元として扱う。
 */
export function sameContribution(a: ContributionIdentity, b: ContributionIdentity): boolean {
  return (
    foldPluginId(a.pluginId) === foldPluginId(b.pluginId) &&
    a.version === b.version &&
    valueEquals(a.declaration, b.declaration)
  );
}

type DeclarationOf<Kind extends "actions" | "sources" | "panels"> = Kind extends "actions"
  ? EditorActionDeclaration
  : Kind extends "sources"
    ? EditorSourceDeclaration
    : EditorPanelDeclaration;

export interface ActiveContribution<Declaration> {
  key: string;
  pluginId: string;
  version: string;
  declaration: Declaration;
}

/**
 * active の項目から、その置き場を宣言した操作（"actions"）・選び元（"sources"）・パネル（"panels"）を
 * 取り出す。並びは、畳んだプラグインの id の符号単位の順、次に宣言の並びの順（登録の順に依らない）。
 * パネルは検証済みの panels だけを読む（印が 1 以外の unknown を配列として扱わない）。
 */
export function activeContributions<Kind extends "actions" | "sources" | "panels">(
  entries: readonly EditorPluginEntry[],
  kind: Kind,
  place: string,
): ActiveContribution<DeclarationOf<Kind>>[] {
  if (!(KNOWN_PLACES[kind] as readonly string[]).includes(place)) return [];
  const active = entries
    .filter((entry) => entry.state === "active")
    .map((entry, index) => ({ entry, index, folded: foldPluginId(entry.id) }))
    .sort((a, b) => (a.folded < b.folded ? -1 : a.folded > b.folded ? 1 : a.index - b.index));
  const found: ActiveContribution<DeclarationOf<Kind>>[] = [];
  for (const { entry } of active) {
    const editor = entry.manifest.contributes?.editor;
    const declarations: Array<EditorActionDeclaration | EditorSourceDeclaration | EditorPanelDeclaration> =
      kind === "actions" ? editor?.actions ?? [] : kind === "sources" ? editor?.sources ?? [] : panelDeclarationsOf(editor);
    for (const declaration of declarations) {
      const offered =
        kind === "actions"
          ? (declaration as EditorActionDeclaration).places.includes(place)
          : (declaration as EditorSourceDeclaration | EditorPanelDeclaration).place === place;
      if (offered) {
        found.push({
          key: entry.key,
          pluginId: entry.id,
          version: entry.manifest.version,
          declaration: declaration as DeclarationOf<Kind>,
        });
      }
    }
  }
  return found;
}
