import { BrowserWindow } from 'electron';
import { ipc } from './registry';
import MbtilesExportService from '../services/MbtilesExportService';
import { ImportCancelToken } from '../services/importCancelToken';
import { runGuarded } from '../utils/inflightGuard';

/**
 * 走っている MBTiles の書き出しの中断の札（webContents 単位）。
 * 中断の口は「走っているもの」だけを指す（どの書き出しかを renderer から指定させない）。終わったら必ず消す。
 */
const runningExports = new Map<number, ImportCancelToken>();

export function registerMbtilesHandlers() {
  // 地図のメルカトルタイルのセットを並べる（書き出す前に、あるか・書けるかを画面が見せるため）
  ipc.handle('mbtiles:list-sources', async (_event, mapRef: string) => {
    if (typeof mapRef !== 'string' || !mapRef) return [];
    return await MbtilesExportService.listSources(mapRef);
  });

  ipc.handle('mbtiles:export', async (event, mapRef: string, baseMapUid: string, attributionHtml?: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)!;
    const senderId = event.sender.id;
    if (typeof mapRef !== 'string' || typeof baseMapUid !== 'string' || runningExports.has(senderId)) {
      return { result: 'Error', message: 'invalid request' };
    }
    const cancel = new ImportCancelToken();
    runningExports.set(senderId, cancel);
    try {
      return await runGuarded('mbtiles:export', () => MbtilesExportService.export(win, mapRef, baseMapUid, attributionHtml, cancel));
    } catch (e: any) {
      console.error('Failed to handle mbtiles:export', e);
      return { result: 'Error', message: e?.message || String(e) };
    } finally {
      if (runningExports.get(senderId) === cancel) runningExports.delete(senderId);
    }
  });

  ipc.handle('mbtiles:cancel', (event) => {
    const token = runningExports.get(event.sender.id);
    if (!token) return { ok: false, reason: 'idle' };
    const accepted = token.cancel();
    return { ok: accepted, reason: accepted ? 'accepted' : 'already_finished' };
  });
}
