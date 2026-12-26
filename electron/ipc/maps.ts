import { BrowserWindow } from 'electron';
import { ipc } from './registry';
import { runGuarded } from '../utils/inflightGuard';
import MapZipImportService from '../services/MapZipImportService';
import StorageAdapter from '../adapters/ElectronStorageAdapter';
import * as readFacade from '../mcp/readFacade';

export function registerMapHandlers() {
  // 読み取りは MCP のツールと同じ窓口を通す（読む経路を 1 つにする）
  ipc.handle('maplist:request', async (_event, query, page, pageSize) => {
    return await readFacade.listMaps({ query, page, pageSize });
  });

  // uid正準の削除 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
  ipc.handle('maplist:delete', async (_event, uid: string, condition: string, page: number) => {
    await StorageAdapter.deleteMap(uid);
    return await StorageAdapter.listMaps({ query: condition, page });
  });

  // 地図データの ZIP のインポート。調べる（何も書かない）→ 取り込む（止められる）の 2 段（アプリの ZIP と同じ形）
  ipc.handle('maplist:import-zip-inspect', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)!;
    return await runGuarded('maplist:import-zip-inspect', () => MapZipImportService.inspectWithDialog(win));
  });
  ipc.handle('maplist:import-zip-run', async (event, sessionId: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)!;
    return await runGuarded('maplist:import-zip-run',
      () => MapZipImportService.run(win, event.sender.id, String(sessionId)));
  });
  // 戻り値は受理の可否だけ。受理されたら、走っている import-zip-run の応答が { result: 'Canceled' } になる
  ipc.handle('maplist:import-zip-cancel', (event) => MapZipImportService.cancel(event.sender.id));
  ipc.handle('maplist:import-zip-discard', (_event, sessionId: string) => {
    MapZipImportService.discard(String(sessionId));
  });
}
