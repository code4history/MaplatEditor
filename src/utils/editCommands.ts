// 対応点（GCP）への切り取り・コピー・貼り付け・すべて選択の、画面に依らない判定（Editor#86）。
//
// 編集メニューの 4 項目は Electron の役割（role）のままで、メニューからの操作は常にネイティブの編集になる。
// 対応点へ振り分けるのは、地図の編集の画面の keydown（Cmd/Ctrl+X/C/V/A）と、右クリックのメニューだけ。

export type EditCommand = 'cut' | 'copy' | 'paste' | 'selectAll';

/** Cmd/Ctrl と一緒に押された文字キーから命令を取り出す（命令でないキーは undefined） */
export function editCommandOfKey(key: string): EditCommand | undefined {
  switch (key.toLowerCase()) {
    case 'x': return 'cut';
    case 'c': return 'copy';
    case 'v': return 'paste';
    case 'a': return 'selectAll';
    default: return undefined;
  }
}

/** window.getSelection() の最小の形（試験で差し替えられるように） */
export interface SelectionLike {
  isCollapsed: boolean;
  toString(): string;
}

/** 画面の文字が選ばれているか（ラベル・説明文などを選んで Cmd/Ctrl+C するとき）。空の選択・キャレットだけは「選ばれていない」 */
export function hasSelectedText(selection: SelectionLike | null | undefined): boolean {
  return Boolean(selection && !selection.isCollapsed && selection.toString().length > 0);
}

/**
 * 命令を対応点で受けず、ネイティブの編集（文字のコピー・切り取り）に回すか。
 * 画面の文字が選ばれているあいだの copy・cut は、画面の文字のものとして扱う。
 * （貼り付け・すべて選択は、文字が選ばれていても対応点の操作のまま）
 */
export function leavesToNative(command: EditCommand, selection: SelectionLike | null | undefined): boolean {
  return (command === 'copy' || command === 'cut') && hasSelectedText(selection);
}
