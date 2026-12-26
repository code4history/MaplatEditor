// ファイルを書けなかった失敗を、利用者に理由と次の手を言える種類へ分ける（ZIP・MBTiles の書き出しで同じ分け方を使う）。
// electron に依存しない（smoke が node で直接読む）。
//   disk-full    ディスクの空きが足りない
//   not-writable 保存先に書き込めない（権限・読み取り専用・フォルダが無い）
//   target-busy  保存先のファイルを置き換えられない（ほかのアプリが開いている）
// 見分けられないものは null（呼び出し側が共通の失敗にする）。

export type WriteFailureKind = 'disk-full' | 'not-writable' | 'target-busy';

export function classifyWriteFailure(error: unknown): WriteFailureKind | null {
  const e = error as { code?: unknown; message?: unknown } | null;
  const message = typeof e?.message === 'string' ? e.message : String(error);
  const code = typeof e?.code === 'string' ? e.code : '';
  if (code === 'ENOSPC' || code === 'EDQUOT' || /database or disk is full|no space left|disk quota/i.test(message)) return 'disk-full';
  if (code === 'EBUSY') return 'target-busy';
  if (['EACCES', 'EPERM', 'EROFS', 'ENOTDIR'].includes(code) || /unable to open database file|readonly database|permission denied|read-only/i.test(message)) return 'not-writable';
  return null;
}
