// 登録の表の入口（window.maplatEditor.plugins）を置く関数。
// 読んだだけでは何も置かない。ホストが renderer の起動の最初に、同期で 1 回呼ぶ。
import type { EditorPluginRegistry } from "./contract";
import { getEditorPluginTable } from "./hostPort";

declare global {
  interface Window {
    maplatEditor?: { plugins: EditorPluginRegistry };
  }
}

/**
 * 入口を置き、登録の表を返す。何度呼んでも表は 1 つで、同じ物を返す。
 * window.maplatEditor が既にあれば、その組に plugins を足す。plugins に自分が置いた物でない値が
 * 既にあれば、上書きせずに例外を投げる（起動のコードの誤りなので、黙って 2 つ目の表を作らない）。
 */
export function installEditorPluginRegistry(): EditorPluginRegistry {
  const { registry } = getEditorPluginTable();
  const holder: unknown = window.maplatEditor;
  if (holder === undefined || holder === null) {
    window.maplatEditor = { plugins: registry };
    return registry;
  }
  if (typeof holder !== "object") {
    throw new Error("window.maplatEditor is already set to a value that cannot hold the plugin registry");
  }
  const existing = (holder as { plugins?: unknown }).plugins;
  if (existing === registry) return registry;
  if (existing !== undefined && existing !== null) {
    throw new Error("window.maplatEditor.plugins is already set by other code");
  }
  (holder as { plugins?: unknown }).plugins = registry;
  return registry;
}
