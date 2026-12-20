// Editor の画面と合成部品が登録の表を読むための、内側の口（契約の外）。
// 表の実体はモジュールに 1 つで、この関数か入口を置く関数が初めて呼ばれた時に作る。
// 入口を置かないホストでは登録する道がどこにも出ないので、取り出した表はいつも空で、
// 「置かれていないとき」と「表が空のとき」が同じ動きになる（場合分けは要らない）。
import type { EditorPluginEntry, EditorPluginImpl, EditorPluginRegistry } from "./contract";
import { EDITOR_HOST_VERSION } from "./hostVersion";
import { createEditorPluginRegistry } from "./registry";

/** 実行の受け口に届く進み具合。message は形を見ずに渡すので、出す側が resolveLocalized を通す */
export interface EditorPluginProgress {
  message: unknown;
  /** 有限の数のときだけ残り、0〜100 に収めてある */
  percent?: number;
}

export interface EditorPluginHostPort {
  list(): EditorPluginEntry[];
  subscribe(listener: () => void): () => void;
  /** その key の項目が active のときだけ、実装の組を返す */
  implOf(key: string): EditorPluginImpl | null;
  /**
   * 実行 1 回の受け口を開く。close() までの間だけ、host.reportProgress(invocationId, …) が onProgress に届く。
   * 登録を外しても閉じない（実行は最後まで受けるため）。
   */
  openInvocation(onProgress: (progress: EditorPluginProgress) => void): {
    invocationId: string;
    close(): void;
  };
}

let table: { registry: EditorPluginRegistry; port: EditorPluginHostPort } | null = null;

/** 表の実体（install.ts だけが読む） */
export function getEditorPluginTable(): { registry: EditorPluginRegistry; port: EditorPluginHostPort } {
  table ??= createEditorPluginRegistry({ hostVersion: EDITOR_HOST_VERSION });
  return table;
}

export function getEditorPluginHostPort(): EditorPluginHostPort {
  return getEditorPluginTable().port;
}
