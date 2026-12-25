// 対応点（GCP）への切り取り・コピー・貼り付け・すべて選択の、画面に依らない判定（Editor#86）。
//
// 編集メニューの 4 項目は Electron の役割（role）のまま（macOS のファイル選択の画面などでも効くように）。
// 対応点へ振り分けるのは、地図の編集の画面の keydown（Cmd/Ctrl+X/C/V/A）・右クリックのメニューと、
// 編集メニューの項目を押したときにブラウザが画面へ出すイベント（cut・copy・paste・selectstart）。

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

/**
 * 編集メニューの項目（role）を押したときにブラウザが画面へ出すイベントから、命令を取り出す。
 * 「すべて選択」には専用のイベントが無く、文書の全体への selectstart が出る。マウスで文字を選び始めたときの
 * selectstart とは、ポインタを押していないことと、出る先が文書の全体（body・html）であることで見分ける。
 */
export function editCommandOfNativeEvent(
  type: string,
  opts: { targetIsDocument: boolean; pointerDown: boolean }
): EditCommand | undefined {
  if (type === 'cut' || type === 'copy' || type === 'paste') return type;
  if (type === 'selectstart' && opts.targetIsDocument && !opts.pointerDown) return 'selectAll';
  return undefined;
}
