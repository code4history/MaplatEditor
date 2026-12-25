// 小窓（EnvelopeEditorModal の多角形）が自分の取り消し・やり直しを持つ間、親の画面（アプリ編集）の
// 取り消しを止めるための札。小窓の下でアプリ編集の取り消しが働くと、小窓を開いたまま背後の文書が戻ってしまう。
let depth = 0;

/** 小窓が開いている間に呼ぶ。返す関数で閉じる */
export function enterModalUndoScope(): () => void {
  depth++;
  let left = false;
  return () => {
    if (left) return;
    left = true;
    depth--;
  };
}

/** 取り消しを持つ小窓が開いているか。親の画面は、開いている間は自分の取り消し・やり直しを処理しない */
export function isModalUndoScopeActive(): boolean {
  return depth > 0;
}
