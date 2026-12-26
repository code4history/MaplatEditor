// 地図データの ZIP のインポート（地図の一覧から）。アプリの ZIP のインポート（AppImportService）と同じ形にする:
//   選ぶ・調べる（何も書かない。選び違い・壊れた ZIP はここで止まる）→ 取り込む（進み具合・中断できる）→ 結果
//
// 取り込みの本体は DataUploadService.extractZip（地図の編集画面の中のインポートも同じ関数）。ここは
//   - 選ぶ窓（種類の名前は画面の言語）
//   - 中断の札（ImportCancelToken。登録の直前に確定し、確定した後の中断は受理せず取り込んだ地図を残す）
//   - 結果の形（成功・中断・失敗）
// だけを持つ。中断・失敗のときは、extractZip の補償が作ったものを全部戻す（地図の行・タイル・サムネイル・POI・作業フォルダ）。
import path from 'node:path';
import { dialog, type BrowserWindow } from 'electron';
import { dialogDefaultPath, rememberDialogPath } from '../utils/dialogFolders';
import { fileDialogLabel } from '../utils/fileDialogLabels';
import { randomUUID } from 'node:crypto';
import SettingsService from './SettingsService';
import dataUploadService, { MAP_IMPORT_APP_ZIP, describeImportError } from './DataUploadService';
import { ImportCancelToken } from './importCancelToken';
import { appIdOfEntry } from './appImportPlan';
import type { MapZipImportFailure, MapZipImportInspectResult, MapZipImportRunResult } from '../../src/types/mapZipImport';

export type { MapZipImportInspectResult, MapZipImportRunResult, MapZipImportFailure };

/** 地図の題（多言語のときは日本語・英語・最初にある言語の順）。無ければ空 */
function titleOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of ['ja', 'en']) if (typeof record[key] === 'string' && record[key]) return record[key] as string;
    const first = Object.values(record).find((text) => typeof text === 'string' && text);
    if (typeof first === 'string') return first;
  }
  return '';
}

class MapZipImportService {
  private readonly sessions = new Map<string, { zipPath: string }>();
  private readonly running = new Map<number, ImportCancelToken>();

  /** ZIP を選ぶ窓を出し、選ばれたら調べる。何も書かない */
  async inspectWithDialog(win: BrowserWindow): Promise<MapZipImportInspectResult> {
    const picked = await dialog.showOpenDialog(win, {
      defaultPath: dialogDefaultPath('import'),
      properties: ['openFile'],
      filters: [{ name: fileDialogLabel(SettingsService.get('lang') as string | undefined, 'mapZip'), extensions: ['zip'] }],
    });
    if (picked.canceled || picked.filePaths.length === 0) return { result: 'Canceled' };
    rememberDialogPath('import', picked.filePaths[0], 'file');
    return this.inspect(picked.filePaths[0]);
  }

  async inspect(zipPath: string): Promise<MapZipImportInspectResult> {
    try {
      // 大きさ・末尾の記録・構造・安全・件数の検査は、取り込みと同じ入口を通す（20 GiB までの ZIP も、中身は読まずに調べる）
      const { zip } = await dataUploadService.openImportableZip(zipPath);
      try {
        if (zip.entries.some((entry) => !entry.isDirectory && appIdOfEntry(entry.name) !== null)) throw MAP_IMPORT_APP_ZIP;
      } finally {
        await zip.close();
      }
      const sessionId = randomUUID();
      // 古い調べ中の物を溜めない（窓ごとに 1 つで足りる。念のため上限を持つ）
      if (this.sessions.size >= 8) this.sessions.delete(this.sessions.keys().next().value as string);
      this.sessions.set(sessionId, { zipPath });
      return { result: 'Ready', sessionId, fileName: path.basename(zipPath) };
    } catch (err) {
      console.error('[MapZipImportService] inspect error', err);
      return { result: 'Error', ...describeFailure(err) };
    }
  }

  discard(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** 走っている取り込みの中断の要求。受理できたら ok（確定した後は受理しない＝取り込んだ地図が残る） */
  cancel(senderId: number): { ok: boolean; reason: 'accepted' | 'already_finished' | 'idle' } {
    const token = this.running.get(senderId);
    if (!token) return { ok: false, reason: 'idle' };
    const accepted = token.cancel();
    return { ok: accepted, reason: accepted ? 'accepted' : 'already_finished' };
  }

  async run(win: BrowserWindow, senderId: number, sessionId: string): Promise<MapZipImportRunResult> {
    const session = this.sessions.get(sessionId);
    if (!session) return { result: 'Error', err: 'Changed' };
    if (this.running.has(senderId)) return { result: 'Error', err: 'Busy' };
    const token = new ImportCancelToken();
    this.running.set(senderId, token);
    try {
      const outcome = await dataUploadService.extractZip(session.zipPath, { win, token });
      if (!('err' in outcome)) {
        const { mapData, requestedSlug } = outcome as { mapData: { uid: string; mapID: string; title?: unknown }; requestedSlug: string };
        return {
          result: 'Success',
          uid: mapData.uid,
          slug: mapData.mapID,
          requestedSlug,
          title: titleOf(mapData.title),
        };
      }
      const residue = Array.isArray(outcome.residue) && outcome.residue.length > 0 ? { residue: outcome.residue } : {};
      if (outcome.err === 'Interrupted') return { result: 'Canceled', ...residue };
      const { err, errEntry, errIssue, errSpace } = outcome as MapZipImportFailure;
      return {
        result: 'Error',
        err,
        ...(errEntry !== undefined ? { errEntry } : {}),
        ...(errIssue !== undefined ? { errIssue } : {}),
        ...(errSpace !== undefined ? { errSpace } : {}),
        ...residue,
      };
    } catch (err) {
      // extractZip は失敗を { err } で返す。ここへ来るのは、その外の想定外だけ
      console.error('[MapZipImportService] run error', err);
      return { result: 'Error', ...describeFailure(err) };
    } finally {
      // 取り込みを 1 回走らせたら、調べた結果は使い切り（やり直すときは ZIP を選び直す）
      this.sessions.delete(sessionId);
      if (this.running.get(senderId) === token) this.running.delete(senderId);
    }
  }
}

function describeFailure(err: unknown): Omit<MapZipImportFailure, 'result'> {
  const { message, errEntry, errIssue, errSpace } = describeImportError(err);
  return {
    err: message,
    ...(errEntry !== undefined ? { errEntry } : {}),
    ...(errIssue !== undefined ? { errIssue } : {}),
    ...(errSpace !== undefined ? { errSpace } : {}),
  };
}

export default new MapZipImportService();
