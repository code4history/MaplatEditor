// 参考情報（地図の編集の地理の面に重ねる、読むだけのデータ）の IPC。
// 画面からは URL もファイルのパスも受け取らない（提供元・種別・範囲と、地図の uid だけ）。
import fs from 'node:fs/promises';
import path from 'node:path';
import { BrowserWindow, dialog } from 'electron';
import { ipc } from './registry';
import * as readFacade from '../mcp/readFacade';
import SqliteDataService from '../services/SqliteDataService';
import { VECTOR_PROVIDERS, loadReferenceVector } from '../services/referenceVector';
import { dialogDefaultPath, rememberDialogPath } from '../utils/dialogFolders';
import { runGuarded } from '../utils/inflightGuard';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_SNAPSHOT_LENGTH = 64 * 1024 * 1024;
const MAX_SPEC_LENGTH = 16 * 1024;

const isUid = (value: unknown): value is string => typeof value === 'string' && UUID_PATTERN.test(value);
const isRefId = (value: unknown): value is string => typeof value === 'string' && REF_ID_PATTERN.test(value);

export function registerReferenceDataHandlers() {
  const loading = new Map<string, AbortController>();

  ipc.handle('referenceData:vectorProviders', () => VECTOR_PROVIDERS);

  ipc.handle('referenceData:loadVector', async (_event, requestId: unknown, input: unknown) => {
    if (!isRefId(requestId)) return { ok: false, code: 'invalid-request' };
    loading.get(requestId)?.abort();
    const controller = new AbortController();
    loading.set(requestId, controller);
    try {
      return await runGuarded('referenceData:loadVector', () => loadReferenceVector(input, controller.signal));
    } finally {
      if (loading.get(requestId) === controller) loading.delete(requestId);
    }
  });
  ipc.handle('referenceData:cancelVector', (_event, requestId: unknown) => { loading.get(String(requestId))?.abort(); });

  ipc.handle('referenceData:mapPoints', async (_event, mapUid: unknown) => {
    if (!isUid(mapUid) || !(await SqliteDataService.findMap(mapUid))) return null;
    const map = await readFacade.readMapForEdit(mapUid);
    const layer = (source: any, labelPrefix: string) => ({ gcps: source?.gcps ?? [], edges: source?.edges ?? [], crs: source?.crs, labelPrefix });
    return {
      title: map.title ?? null,
      layers: [layer(map, ''), ...(map.sub_maps ?? []).map((sub: any, index: number) => layer(sub, `${index + 1}-`))],
    };
  });

  ipc.handle('referenceData:pickFile', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const options = {
      defaultPath: dialogDefaultPath('import'),
      properties: ['openFile' as const],
      filters: [{ name: 'GeoJSON', extensions: ['geojson', 'json'] }],
    };
    const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || picked.filePaths.length === 0) return null;
    const filePath = picked.filePaths[0];
    rememberDialogPath('import', filePath, 'file');
    let text: string;
    try {
      if ((await fs.stat(filePath)).size > MAX_FILE_BYTES) return { ok: false, code: 'too-large' };
      text = await fs.readFile(filePath, 'utf8');
    } catch (error) {
      console.error('[referenceData:pickFile] failed:', error);
      return { ok: false, code: 'read-failed' };
    }
    try {
      return { ok: true, fileName: path.basename(filePath), data: JSON.parse(text.replace(/^\uFEFF/, '')) };
    } catch {
      return { ok: false, code: 'parse' };
    }
  });

  ipc.handle('referenceData:list', (_event, mapUid: unknown) => (isUid(mapUid) ? SqliteDataService.listMapReferences(mapUid) : []));
  ipc.handle('referenceData:snapshot', (_event, mapUid: unknown, id: unknown) =>
    (isUid(mapUid) && isRefId(id) ? SqliteDataService.getMapReferenceSnapshot(mapUid, id) : null));
  ipc.handle('referenceData:put', async (_event, mapUid: unknown, spec: any, order: unknown, snapshot?: unknown) => {
    if (!isUid(mapUid) || !isRefId(spec?.id) || !Number.isInteger(order) || JSON.stringify(spec).length > MAX_SPEC_LENGTH) return false;
    const snapshotJson = snapshot === undefined ? undefined : JSON.stringify(snapshot);
    if (snapshotJson !== undefined && snapshotJson.length > MAX_SNAPSHOT_LENGTH) return false;
    return SqliteDataService.putMapReference(mapUid, spec, order as number, snapshotJson);
  });
  ipc.handle('referenceData:remove', async (_event, mapUid: unknown, id: unknown) => {
    if (isUid(mapUid) && isRefId(id)) await SqliteDataService.removeMapReference(mapUid, id);
  });
}
