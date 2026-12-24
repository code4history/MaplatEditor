// 編集メニュー・ショートカットの 4 命令（切り取り・コピー・貼り付け・すべてを選択）の振り分け（Editor#86）。
//
// main は命令を main-process-message の 'menu:cut' などで本体の画面へ送る（Undo/Redo と同じ入口）。
// 受けた画面は次の順で扱う:
//  1. テキスト欄にフォーカスがあれば、今までどおりネイティブの編集（文字の操作）。
//  2. 画面の編集の対象（地図の編集の対応点など）が登録した受け手が、受けたら終わり。
//  3. どの受け手も受けなければ、ネイティブの編集（今までのメニューの役割と同じ）。
import { isEditableElement } from './nativeTextUndo';

export type EditCommand = 'cut' | 'copy' | 'paste' | 'selectAll';

/** 受け手。命令を扱ったら true（以降へ渡さない）、扱わなければ false */
export type EditCommandHandler = (command: EditCommand) => boolean | Promise<boolean>;

const handlers: EditCommandHandler[] = [];

/** main-process-message の文字列から命令を取り出す（命令でなければ null） */
export function editCommandOfMessage(message: string): EditCommand | null {
  switch (message) {
    case 'menu:cut': return 'cut';
    case 'menu:copy': return 'copy';
    case 'menu:paste': return 'paste';
    case 'menu:selectAll': return 'selectAll';
    default: return null;
  }
}

/** 画面の編集の対象が命令を受ける。新しく登録した受け手ほど先に聞かれる。返す関数で外す */
export function registerEditCommandHandler(handler: EditCommandHandler): () => void {
  handlers.push(handler);
  return () => {
    const index = handlers.lastIndexOf(handler);
    if (index >= 0) handlers.splice(index, 1);
  };
}

/** 命令を振り分ける。どこにも受けられなければネイティブの編集へ戻す */
export async function dispatchEditCommand(command: EditCommand): Promise<void> {
  if (!isEditableElement(document.activeElement)) {
    for (let i = handlers.length - 1; i >= 0; i--) {
      if (await handlers[i](command)) return;
    }
  }
  await window.editCommands.native(command);
}
