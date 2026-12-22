// 登録の表の入口（window.maplatEditor.plugins）を置く関数。
// 読んだだけでは何も置かない。ホストが renderer の起動の最初に、同期で 1 回呼ぶ。
// パネル（v2）の配信機能は、最初の設置が成功した時にだけ設定に固定される。
import type { EditorPluginRegistry, PanelHost } from "./contract";
import { fixEditorPluginPanelsHost, getEditorPluginTable } from "./hostPort";

// ホストが panels を実装するための型を、入口と同じ所から出す。
export type { PanelAsset, PanelHost, PanelRef } from "./contract";

declare global {
  interface Window {
    maplatEditor?: { plugins: EditorPluginRegistry };
  }
}

/**
 * 入口を置き、登録の表を返す。何度呼んでも表は 1 つで、同じ物を返す。
 * options.panels は最初の設置が成功した時に固定され、あとからの付け替え（後付けを含む）は例外になる。
 * window.maplatEditor が既にあれば、その組に plugins を足す。plugins に自分が置いた物でない値が
 * 既にあれば、上書きせずに例外を投げる（起動のコードの誤りなので、黙って 2 つ目の表を作らない）。
 * その衝突で例外が出たとき、配信機能の設定は残さない。
 */
export function installEditorPluginRegistry(options?: { panels: PanelHost }): EditorPluginRegistry {
  const { registry } = getEditorPluginTable();
  const holder: unknown = window.maplatEditor;
  if (holder === undefined || holder === null) {
    window.maplatEditor = { plugins: registry };
    fixEditorPluginPanelsHost(options?.panels ?? null);
    return registry;
  }
  if (typeof holder !== "object") {
    throw new Error("window.maplatEditor is already set to a value that cannot hold the plugin registry");
  }
  const existing = (holder as { plugins?: unknown }).plugins;
  if (existing === registry) {
    fixEditorPluginPanelsHost(options?.panels ?? null);
    return registry;
  }
  if (existing !== undefined && existing !== null) {
    throw new Error("window.maplatEditor.plugins is already set by other code");
  }
  (holder as { plugins?: unknown }).plugins = registry;
  fixEditorPluginPanelsHost(options?.panels ?? null);
  return registry;
}
