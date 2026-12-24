// 登録のときの検査（表だけが呼ぶ。純粋な関数）。
// 順: JSON の値だけか・深さ → 大きさ → manifestVersion → JSON Schema と license の括弧
//     → kind → このホストの版 → contributes.editor の宣言 → 宣言した id ごとの実装の関数。
// 重複と権利は表の側（registry.ts）が見る。
import { parse, satisfies, validRange } from "semver";
import type { EditorPanelDeclaration, PluginManifest } from "./contract";
import { EDITOR_HOST_NAME } from "./hostVersion";
import { validateJsonSchemaSubset } from "./jsonSchemaSubset";
import type { PluginLimits } from "./limits";
import { isLocalizedValue } from "./localize";
import { pluginManifestSchema } from "./manifestSchema";
import { EDITOR_DECLARATION_ID, readPanelDeclarations } from "./panelDeclaration";

export type RegistrationCheckResult =
  | { ok: true; id: string; manifest: PluginManifest }
  | { ok: false; code: "invalid-manifest" | "host-version"; id: string; manifest: PluginManifest };

export interface RegistrationCheckOptions {
  hostVersion: string;
  limits: Pick<PluginLimits, "manifestMaxBytes" | "manifestMaxDepth">;
}

const DECLARATION_ID = EDITOR_DECLARATION_ID;

/** JSON の値でないもの・深すぎるものに当たったときに投げる印 */
class NotJsonValue extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * JSON の値だけを通しながら写す（歩きながら写すので、検査した値と持つ値は必ず同じになる。
 * 各プロパティを読むのは 1 回だけ）。通すのは、素の組・配列・文字列・有限の数・真偽・null。
 * depthLeft は、この値が入れ物のときに使える残りの深さ。循環する値は深さ超えとして落ちる。
 */
export function copyJsonValue(value: unknown, depthLeft: number): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new NotJsonValue();
    return value;
  }
  if (typeof value !== "object") throw new NotJsonValue();
  if (depthLeft <= 0) throw new NotJsonValue();
  const prototype = Object.getPrototypeOf(value);
  if (Array.isArray(value)) {
    if (prototype !== Array.prototype) throw new NotJsonValue();
    const length = value.length;
    const copy: unknown[] = [];
    for (let index = 0; index < length; index += 1) copy.push(copyJsonValue(value[index], depthLeft - 1));
    return copy;
  }
  if (prototype !== Object.prototype && prototype !== null) throw new NotJsonValue();
  if (Object.getOwnPropertySymbols(value).length > 0) throw new NotJsonValue();
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    // 代入でなく定義にする（"__proto__" というキーでも、写しの prototype を動かさない）
    Object.defineProperty(copy, key, {
      value: copyJsonValue((value as Record<string, unknown>)[key], depthLeft - 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

/** 写せなかった manifest から、見せるための id だけを読む */
function readRawId(manifest: unknown): string {
  try {
    const id = (manifest as { id?: unknown } | null | undefined)?.id;
    return typeof id === "string" ? id : "";
  } catch {
    return "";
  }
}

/** SPDX の式の括弧が対応しているか（Schema の正規表現は対応までは見ない） */
function parenthesesBalanced(text: string): boolean {
  let open = 0;
  for (const char of text) {
    if (char === "(") open += 1;
    if (char === ")") {
      open -= 1;
      if (open < 0) return false;
    }
  }
  return open === 0;
}

/** requires.host の、このホストの行を満たすか。行が無ければ条件なし */
function hostVersionSatisfied(manifest: PluginManifest, hostVersion: string): boolean {
  const hosts = manifest.requires?.host;
  if (!hosts || !Object.hasOwn(hosts, EDITOR_HOST_NAME)) return true;
  const range = hosts[EDITOR_HOST_NAME];
  if (validRange(range) === null) return false;
  const host = parse(hostVersion);
  if (host === null) return false;
  // 先行版の印を外して照らす（リリース候補の間に、正式版に向けて書かれたプラグインが読めるように）
  return satisfies(`${host.major}.${host.minor}.${host.patch}`, range);
}

function hasDuplicate(ids: string[]): boolean {
  return new Set(ids).size !== ids.length;
}

function actionDeclarationValid(action: unknown): boolean {
  if (!isRecord(action)) return false;
  if (typeof action.id !== "string" || !DECLARATION_ID.test(action.id)) return false;
  if (!isLocalizedValue(action.title)) return false;
  // どこにも出ない操作は宣言の誤りなので、置き場は 1 件以上を求める
  if (!Array.isArray(action.places) || action.places.length < 1) return false;
  if (!action.places.every((place) => typeof place === "string")) return false;
  if (action.requireClean !== undefined && typeof action.requireClean !== "boolean") return false;
  if (action.refreshAfter !== undefined && action.refreshAfter !== "none") return false;
  // 保存していない変更があるまま読み直すと編集が消えるので、requireClean: false は読み直さない操作だけ
  if (action.requireClean === false && action.refreshAfter !== "none") return false;
  if (action.confirm !== undefined) {
    if (!isRecord(action.confirm) || !isLocalizedValue(action.confirm.message)) return false;
    if (action.confirm.destructive !== undefined && typeof action.confirm.destructive !== "boolean") return false;
  }
  return true;
}

function sourceDeclarationValid(source: unknown): boolean {
  if (!isRecord(source)) return false;
  if (typeof source.id !== "string" || !DECLARATION_ID.test(source.id)) return false;
  return isLocalizedValue(source.title) && typeof source.place === "string";
}

interface DeclaredIds {
  actions: string[];
  sources: string[];
  exportHooks: boolean;
  /** 検証済みのパネルの宣言（印が 1 のときだけ非空） */
  panels: EditorPanelDeclaration[];
}

/**
 * contributes.editor の宣言を見る。合っていれば宣言された id を返し、誤りがあれば null を返す。
 * 予約の storage は読まない。panels は印（panelVersion）を見てから読む。
 */
function readEditorDeclarations(editor: unknown): DeclaredIds | null {
  const declared: DeclaredIds = { actions: [], sources: [], exportHooks: false, panels: [] };
  if (editor === undefined) return declared;
  if (!isRecord(editor)) return null;
  if (editor.actions !== undefined) {
    if (!Array.isArray(editor.actions) || !editor.actions.every(actionDeclarationValid)) return null;
    declared.actions = editor.actions.map((action) => action.id as string);
    if (hasDuplicate(declared.actions)) return null;
  }
  if (editor.sources !== undefined) {
    if (!Array.isArray(editor.sources) || !editor.sources.every(sourceDeclarationValid)) return null;
    declared.sources = editor.sources.map((source) => source.id as string);
    if (hasDuplicate(declared.sources)) return null;
  }
  if (editor.exportHooks !== undefined) {
    const targets = isRecord(editor.exportHooks) ? editor.exportHooks.targets : undefined;
    if (!Array.isArray(targets) || targets.length < 1) return null;
    if (!targets.every((target) => target === "map" || target === "app")) return null;
    declared.exportHooks = true;
  }
  const panels = readPanelDeclarations(editor);
  if (panels === null) return null;
  declared.panels = panels;
  return declared;
}

/** 宣言した id ごとに、実装の関数があるか。宣言に無い実装のキーは見ない */
function implementationMatches(impl: unknown, declared: DeclaredIds): boolean {
  if (impl === null || typeof impl !== "object") return false;
  const hasFunctions = (holder: unknown, id: string, names: string[]): boolean => {
    if (holder === null || typeof holder !== "object") return false;
    const item = (holder as Record<string, unknown>)[id];
    if (item === null || typeof item !== "object") return false;
    return names.every((name) => typeof (item as Record<string, unknown>)[name] === "function");
  };
  const held = impl as Record<string, unknown>;
  if (declared.actions.length > 0) {
    const actions = held.actions;
    if (!declared.actions.every((id) => hasFunctions(actions, id, ["canRun", "run"]))) return false;
  }
  if (declared.sources.length > 0) {
    const sources = held.sources;
    if (!declared.sources.every((id) => hasFunctions(sources, id, ["list", "pick"]))) return false;
  }
  if (declared.exportHooks && !hasFunctions(held, "exportHooks", ["options", "validate"])) return false;
  return true;
}

/**
 * manifest と実装を検査する。通れば凍結した manifest の写しを、落ちれば符号を返す。例外は投げない。
 * 写せなかったときの manifest は空の組で、id は元の値から読めたときだけ入る。
 */
export function checkPluginRegistration(
  manifest: unknown,
  impl: unknown,
  options: RegistrationCheckOptions,
): RegistrationCheckResult {
  let copy: PluginManifest;
  try {
    if (!isRecord(manifest)) throw new NotJsonValue();
    copy = deepFreeze(copyJsonValue(manifest, options.limits.manifestMaxDepth)) as PluginManifest;
  } catch {
    return { ok: false, code: "invalid-manifest", id: readRawId(manifest), manifest: Object.freeze({}) as PluginManifest };
  }
  const id = typeof copy.id === "string" ? copy.id : "";
  const failed = (code: "invalid-manifest" | "host-version"): RegistrationCheckResult => ({
    ok: false,
    code,
    id,
    manifest: copy,
  });
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(copy)).length;
    if (bytes > options.limits.manifestMaxBytes) return failed("invalid-manifest");
    if (copy.manifestVersion !== 1) return failed("invalid-manifest");
    if (!validateJsonSchemaSubset(pluginManifestSchema, copy)) return failed("invalid-manifest");
    if (!parenthesesBalanced(copy.license)) return failed("invalid-manifest");
    if (copy.kind !== "editor") return failed("invalid-manifest");
    if (!hostVersionSatisfied(copy, options.hostVersion)) return failed("host-version");

    const declared = readEditorDeclarations(copy.contributes?.editor);
    if (declared === null) return failed("invalid-manifest");
    // 読む口が 1 つも無い contributes.editor は宣言に数えない（検証済みの panels は数える）。
    // ほかの宣言も entry も無ければ拒む
    const declaresEditor =
      declared.actions.length > 0 ||
      declared.sources.length > 0 ||
      declared.exportHooks ||
      declared.panels.length > 0;
    const contributes = copy.contributes ?? {};
    const declaresOther =
      contributes.iconSets !== undefined || contributes.baseMaps !== undefined || contributes.importers !== undefined;
    if (!declaresEditor && !declaresOther && copy.entry === undefined) return failed("invalid-manifest");

    if (!implementationMatches(impl, declared)) return failed("invalid-manifest");
    return { ok: true, id, manifest: copy };
  } catch {
    // 実装を読む途中の例外（getter・Proxy）もここに来る
    return failed("invalid-manifest");
  }
}
