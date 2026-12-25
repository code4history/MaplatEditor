// 地図データの ZIP のインポート（地図の一覧から）の、画面と main が交わす値。
// 形はアプリの ZIP のインポート（appImport.ts）と同じ: 選ぶ・調べる → 取り込む（中断できる）→ 結果。

/** 取り込めなかった理由。code は画面が固定文へ写す（dataupload.error_*・AppZip など） */
export interface MapZipImportFailure {
  result: 'Error';
  err: string;
  errEntry?: string;
  errIssue?: unknown;
  errSpace?: { required: string; free: string };
  /** 取り消しに到達できなかった残り（あれば画面が「残りがある」と知らせる） */
  residue?: unknown[];
}

export type MapZipImportInspectResult =
  | { result: 'Canceled' }
  | { result: 'Ready'; sessionId: string; fileName: string }
  | MapZipImportFailure;

export type MapZipImportRunResult =
  | { result: 'Success'; uid: string; slug: string; requestedSlug: string; title: string }
  | { result: 'Canceled'; residue?: unknown[] }
  | MapZipImportFailure;
