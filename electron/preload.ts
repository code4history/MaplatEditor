import type { ThumbnailInheritance, ThumbnailWrite } from '../src/types/thumbnailWrite';
import { ipcRenderer, contextBridge } from 'electron'
import type { Options as TinOptions } from '@maplat/tin'
import type { CrsObject } from '@maplat/transform'
import type { CrsEstimationAPI } from '../src/types/crsEstimation'

// バックエンド(メインプロセス)から転送されたエラー/警告をDevToolsコンソールに出す (#18)
ipcRenderer.on('backend:log', (_event, payload: { level: 'error' | 'warn'; message: string; timestamp: string }) => {
  const line = `[Main process ${payload.timestamp}] ${payload.message}`
  if (payload.level === 'warn') console.warn(line)
  else console.error(line)
})

// --------- Expose some API to the Renderer process ---------

// 画面の文言を OS ごとに変えるため（例: 権限の直し方。macOS はシステム設定、Windows は
// Windows セキュリティ）、OS の種類だけを渡す
contextBridge.exposeInMainWorld('runtimeInfo', { platform: process.platform })

contextBridge.exposeInMainWorld('settings', {
  get: (key: string) => ipcRenderer.invoke('settings:get', key),
  set: (key: string, value: any) => ipcRenderer.invoke('settings:set', key, value),
  showSaveFolderDialog: () => ipcRenderer.invoke('settings:select-folder'),
})

contextBridge.exposeInMainWorld('maplist', {
  request: (query: string, page: number, pageSize?: number) => ipcRenderer.invoke('maplist:request', query, page, pageSize),
  delete: (mapID: string, condition: string, page: number) => ipcRenderer.invoke('maplist:delete', mapID, condition, page),
  // 地図データの ZIP のインポート（調べる → 取り込む。取り込みは止められる。進み具合は mapedit.onProgress）
  importZipInspect: () => ipcRenderer.invoke('maplist:import-zip-inspect'),
  importZipRun: (sessionId: string) => ipcRenderer.invoke('maplist:import-zip-run', sessionId),
  importZipCancel: () => ipcRenderer.invoke('maplist:import-zip-cancel'),
  importZipDiscard: (sessionId: string) => ipcRenderer.invoke('maplist:import-zip-discard', sessionId),
  onRefresh(listener: () => void): () => void {
    const wrapper = () => listener();
    ipcRenderer.on('maplist:refresh', wrapper);
    return () => {
      ipcRenderer.removeListener('maplist:refresh', wrapper);
    };
  },
})

contextBridge.exposeInMainWorld('mapedit', {
  request: (mapID: string) => ipcRenderer.invoke('mapedit:request', mapID),
  previewSource: (mapID: string) => ipcRenderer.invoke('mapedit:preview-source', mapID),
  // ベースマップ表示設定はuid正準 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。mapRefは保存済み地図=uid、未保存地図=slug
  getTmsListOfMapID: (mapRef: string) => ipcRenderer.invoke('mapedit:get-tms-list', mapRef),
  getBaseMapVisibilityOfMapID: (mapRef: string) => ipcRenderer.invoke('mapedit:get-base-map-visibility', mapRef),
  setBaseMapVisibilityForMapID: (mapRef: string, baseMapUid: string, enabled: boolean) =>
    ipcRenderer.invoke('mapedit:set-base-map-visibility', mapRef, baseMapUid, enabled),
  // 位置合わせシフト値の編集環境永続化（visibility と同じ uid 正準。baseMapRef は slug も可）
  getBaseMapShiftsOfMapID: (mapRef: string) => ipcRenderer.invoke('mapedit:get-base-map-shifts', mapRef),
  setBaseMapShiftForMapID: (mapRef: string, baseMapRef: string, x: number, y: number) =>
    ipcRenderer.invoke('mapedit:set-base-map-shift', mapRef, baseMapRef, x, y),
  updateTin: (gcps: any[], edges: any[], index: number, bounds: any, strict: any, vertex: any, tinOptions?: TinOptions) =>
    ipcRenderer.invoke('mapedit:updateTin', gcps, edges, index, bounds, strict, vertex, tinOptions),
  // payload: { mapObject, tins, uid?, slug?, expectedRevision?, copyFromUid? } (the rule that an immutable UUID is the canonical ID and the slug is a user-facing name unique across all asset kinds)
  save: (payload: any) =>
    ipcRenderer.invoke('mapedit:save', payload),
  checkExtentMap: (extent: number[]) =>
    ipcRenderer.invoke('mapedit:checkExtentMap', extent),
  download: (mapObject: any, tins: any[]) =>
    ipcRenderer.invoke('mapedit:download', mapObject, tins),
  // 保存済み地図専用のstrict-free搬出。mapRefはuid優先、slugも受理
  // #113: options は書き出す中身（省略時は既定＝現行と同じ中身）
  downloadSaved: (mapRef: string, options?: { tiles?: boolean; json?: boolean; originals?: boolean }) =>
    ipcRenderer.invoke('mapedit:download-saved', mapRef, options),
  // 対応点の CSV を選んで読む（Editor#78）。文字コードの判定までを main が行い、本文を返す
  pickGcpCsv: (filterName: string) => ipcRenderer.invoke('mapedit:pickGcpCsv', filterName),
  setTileHistoryActive: (url: string, active: boolean) => ipcRenderer.invoke('mapedit:setTileHistoryActive', url, active),
  // 復元時ガード用の staging 実在照会
  stagingStatus: (url_: string, uid?: string) =>
    ipcRenderer.invoke('mapedit:stagingStatus', url_, uid),
  // url（交換形）から url_（ランタイム専用）を導出する。導出は main の
  // deriveRuntimeTileUrl（URL の導出の正本）に閉じており renderer では複製しない
  deriveRuntimeTileUrl: (url: string, mapRef?: string): Promise<string | undefined> =>
    ipcRenderer.invoke('mapedit:deriveRuntimeTileUrl', url, mapRef),
  getWmtsFolder: () =>
    ipcRenderer.invoke('mapedit:getWmtsFolder'),
  onProgress(listener: (progress: any) => void): () => void {
    const wrapper = (_event: any, arg: any) => listener(arg);
    ipcRenderer.on('mapedit:taskProgress', wrapper);
    return () => {
      ipcRenderer.removeListener('mapedit:taskProgress', wrapper);
    };
  },
})

contextBridge.exposeInMainWorld('dataupload', {
  showDataSelectDialog: () => ipcRenderer.invoke('dataupload:showDataSelectDialog'),
})

// MapEdit.vueの新規「メルカトルタイル」タブから到達可能になった
contextBridge.exposeInMainWorld('wmtsGen', {
  // uid 追加。runtime read の canonical-first 解決に必要
  // targetBaseMapUid を末尾に追加（出力先ベースマップの UID。メルカトルタイルは元の地図ではなく出力先のベースマップ自身の uid が持つ決まり）
  generate: (uid: string, mapID: string, width: number, height: number, tinSerial: any, extKey: string, hash: string, targetBaseMapUid: string, crs?: CrsObject) =>
    ipcRenderer.invoke('wmtsGen:generate', uid, mapID, width, height, tinSerial, extKey, hash, targetBaseMapUid, crs),
  cancel: () => ipcRenderer.invoke('wmtsGen:cancel'),
})

// メルカトルタイルの MBTiles 書き出し（Editor#95）
contextBridge.exposeInMainWorld('mbtiles', {
  listSources: (mapRef: string) => ipcRenderer.invoke('mbtiles:list-sources', mapRef),
  exportFile: (mapRef: string, baseMapUid: string, attributionHtml: string) => ipcRenderer.invoke('mbtiles:export', mapRef, baseMapUid, attributionHtml),
  cancel: () => ipcRenderer.invoke('mbtiles:cancel'),
})

// 旧実装: window.mapupload 相当
contextBridge.exposeInMainWorld('mapupload', {
  // 旧実装: window.mapupload.showMapSelectDialog(mapImageLabel)
  // → ipcRenderer.invoke で結果を Promise として受け取る
  // draftAssetUid を追加。main 側で staging dir
  // (<draftTileRoot>/<draftAssetUid>) を共通バリデータ経由で解決する
  // confirmed を追加。取り込み前確認の OK 後に**同じチャネルへ再送**すると、
  // main は保持済みの選択で続行する（ファイル選択ダイアログは再表示されない）。
  // 新規チャネルは作らない（useRevisionedAssetSave の revision 衝突と同形）
  showMapSelectDialog: (mapImageLabel: string, draftAssetUid: string, confirmed?: boolean) =>
    ipcRenderer.invoke('mapupload:showMapSelectDialog', mapImageLabel, draftAssetUid, confirmed),
  // 走っている取り込みの中断。受理の可否だけが返り、中断した結果は
  // showMapSelectDialog の応答（{ err: 'Interrupted' }）で届く。
  // どの取り込みかは渡さない（main 側が webContents 単位で持っている札を 1 つだけ叩く）
  cancelMapImport: () =>
    ipcRenderer.invoke('mapupload:cancelMapImport'),
})

contextBridge.exposeInMainWorld('versions', {
  node: process.versions.node,
  chrome: process.versions.chrome,
  electron: process.versions.electron,
  v8: process.versions.v8
})

contextBridge.exposeInMainWorld('assetDrafts', {
  put: (draft: any) => ipcRenderer.invoke('asset-drafts:put', draft),
  get: (kind: string, assetUid: string) => ipcRenderer.invoke('asset-drafts:get', kind, assetUid),
  // opts.keepStaging は dirty→clean 遷移専用（envelope のみ削除）
  remove: (kind: string, assetUid: string, opts?: { keepStaging?: boolean }) =>
    ipcRenderer.invoke('asset-drafts:remove', kind, assetUid, opts),
  list: (kind?: string) => ipcRenderer.invoke('asset-drafts:list', kind),
  flushSync: (draft: any) => ipcRenderer.sendSync('asset-drafts:flush-sync', draft),
})

contextBridge.exposeInMainWorld('applist', {
  request: (query: string, page: number, pageSize?: number) => ipcRenderer.invoke('applist:request', query, page, pageSize),
  // 削除はuid正準 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
  delete: (uid: string, condition: string, page: number) => ipcRenderer.invoke('applist:delete', uid, condition, page),
  // アプリの ZIP のインポート（調べる → 取り込む。取り込みは止められる）
  importZipInspect: () => ipcRenderer.invoke('applist:import-zip-inspect'),
  importZipRun: (sessionId: string, decisions: unknown) => ipcRenderer.invoke('applist:import-zip-run', sessionId, decisions),
  importZipCancel: () => ipcRenderer.invoke('applist:import-zip-cancel'),
  importZipDiscard: (sessionId: string) => ipcRenderer.invoke('applist:import-zip-discard', sessionId),
  onImportZipProgress(listener: (arg: { text: string; percent: number; progress: string }) => void): () => void {
    const wrapper = (_event: unknown, arg: { text: string; percent: number; progress: string }) => listener(arg);
    ipcRenderer.on('appimport:progress', wrapper);
    return () => {
      ipcRenderer.removeListener('appimport:progress', wrapper);
    };
  },
  onRefresh(listener: () => void): () => void {
    const wrapper = () => listener();
    ipcRenderer.on('applist:refresh', wrapper);
    return () => {
      ipcRenderer.removeListener('applist:refresh', wrapper);
    };
  },
})

contextBridge.exposeInMainWorld('appedit', {
  // uid正準の読み出し/保存 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。saveのpayload: { document, uid?, slug, expectedRevision? }
  request: (uid: string) => ipcRenderer.invoke('appedit:request', uid),
  save: (payload: any) => ipcRenderer.invoke('appedit:save', payload),
  preparePreview: (document: any) => ipcRenderer.invoke('appedit:prepare-preview', document),
  stopPreview: () => ipcRenderer.invoke('appedit:stop-preview'),
  // overrideKeys はオンザフライ入力（保存しない）。省略時は現行どおり
  // #113: 第 3 引数 options.includeTiles（省略時は含める）
  export: (document: any, overrideKeys?: { googleApiKey?: string; mapboxToken?: string }, options?: { includeTiles?: boolean }) =>
    ipcRenderer.invoke('appedit:export', document, overrideKeys, options),
})

// 対応点の運搬に使う OS のクリップボード（文字列）。編集メニューの 4 項目は Electron の role のまま。
contextBridge.exposeInMainWorld('editCommands', {
  readClipboardText: (): Promise<string> => ipcRenderer.invoke('edit:clipboard-read-text'),
  writeClipboardText: (text: string): Promise<void> => ipcRenderer.invoke('edit:clipboard-write-text', text),
})

contextBridge.exposeInMainWorld('dialog', {
  showMessageBox: (options: any) => ipcRenderer.invoke('dialog:showMessageBox', options),
})

contextBridge.exposeInMainWorld('appEvents', {
  onMainProcessMessage(listener: (message: string) => void): () => void {
    const wrapper = (_event: any, message: string) => listener(message);
    ipcRenderer.on('main-process-message', wrapper);
    return () => {
      ipcRenderer.removeListener('main-process-message', wrapper);
    };
  },
  onTaskProgress(listener: (progress: any) => void): () => void {
    const wrapper = (_event: any, progress: any) => listener(progress);
    ipcRenderer.on('app:taskProgress', wrapper);
    return () => {
      ipcRenderer.removeListener('app:taskProgress', wrapper);
    };
  },
  // レガシー移行が実行された起動でmainプロセスから届く移行レポート (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
  onMigrationReport(listener: (report: any) => void): () => void {
    const wrapper = (_event: any, report: any) => listener(report);
    ipcRenderer.on('app:migrationReport', wrapper);
    return () => {
      ipcRenderer.removeListener('app:migrationReport', wrapper);
    };
  },
})

// The local MCP server. The token never comes here: status has only its last four characters, and the
// registration command goes from the main process to the clipboard after a native confirmation.
contextBridge.exposeInMainWorld('mcp', {
  getStatus: () => ipcRenderer.invoke('mcp:get-status'),
  setEnabled: (enabled: boolean) => ipcRenderer.invoke('mcp:set-enabled', enabled),
  setPort: (port: number) => ipcRenderer.invoke('mcp:set-port', port),
  regenerateToken: () => ipcRenderer.invoke('mcp:regenerate-token'),
  copyConnectionCommand: (client: 'claude-code' | 'mcp-remote') => ipcRenderer.invoke('mcp:copy-connection-command', client),
  onStatus(listener: (status: any) => void): () => void {
    const wrapper = (_event: any, status: any) => listener(status);
    ipcRenderer.on('mcp:status', wrapper);
    return () => {
      ipcRenderer.removeListener('mcp:status', wrapper);
    };
  },
})

contextBridge.exposeInMainWorld('baseMaps', {
  list: () => ipcRenderer.invoke('basemaps:list'),
  // uid正準の保存 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): payload = { uid?, slug, tms }(uidなし=新規作成)。
  // create=true は新規作成の明示合図(uid=事前採番preset)
  saveUser: (payload: { uid?: string; slug: string; tms: any; expectedRevision?: number; create?: boolean }, thumbnail?: ThumbnailWrite) =>
    ipcRenderer.invoke('basemaps:save-user', payload, thumbnail),
  deleteUser: (baseMapUid: string) => ipcRenderer.invoke('basemaps:delete-user', baseMapUid),
  setAlways: (baseMapUid: string, always: boolean) => ipcRenderer.invoke('basemaps:set-always', baseMapUid, always),
  // tms 編集画面の「TileJSON から読み込む」ボタン用
  importTileJson: (url: string) => ipcRenderer.invoke('basemaps:import-tilejson', url),
  // MapLibre のベースマップの style が MapLibre GL JS の 5 系で動くかの判定
  checkMaplibreStyle: (url: string) => ipcRenderer.invoke('basemaps:check-maplibre-style', url),
})

contextBridge.exposeInMainWorld('appAssets', {
  // Maplat地図サムネイル置換（512px/52px 独立 + 512px→52px 流用）
  // ext は省略可能（既定 'jpg'）。ベースマップは document.thumbnail の実拡張子を渡す。
  // 描画（確定待ちペア）と保存時の確定（writeMapThumbnailPair）に分かれる（#83）
  pickMapThumbnailPair: (mapUid: string, kind: '512' | '52', derive52: boolean, ext?: string, inherit512?: ThumbnailInheritance) =>
    ipcRenderer.invoke('appassets:pick-map-thumbnail-pair', mapUid, kind, derive52, ext, inherit512),
  writeMapThumbnailPair: (args: ThumbnailWrite) =>
    ipcRenderer.invoke('appassets:write-map-thumbnail-pair', args),
  generateTmsThumbnail: (mapID: string, tms: any, coverageLngLats: [number, number][]) =>
    ipcRenderer.invoke('appassets:generate-tms-thumbnail', mapID, tms, coverageLngLats),
  uploadSplash: () => ipcRenderer.invoke('appassets:upload-splash'),
  uploadPwaIcon: (appID: string) => ipcRenderer.invoke('appassets:upload-pwa-icon', appID),
  fileUrl: (relPath: string) => ipcRenderer.invoke('appassets:file-url', relPath),
})

// POI ソース (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): uid正準 + slug契約。get は uid-or-slug 参照を受ける。
// save の payload: { slug, title, fc, expectedRevision? }(結果 union は maps/apps と同形)
contextBridge.exposeInMainWorld('poiSources', {
  list: (request: any) => ipcRenderer.invoke('poisource:list', request),
  get: (uid: string) => ipcRenderer.invoke('poisource:get', uid),
  createLocal: (input: any) => ipcRenderer.invoke('poisource:createLocal', input),
  save: (uid: string, payload: any) => ipcRenderer.invoke('poisource:save', uid, payload),
  importFile: (input: any) => ipcRenderer.invoke('poisource:importFile', input),
  // 取り込むファイルは pickImportFile が返した token で指す（パスは渡さない）
  detectImportLanguage: (token: string, fallbackLang?: string) =>
    ipcRenderer.invoke('poisource:detectImportLanguage', token, fallbackLang),
  registerRemote: (input: any) => ipcRenderer.invoke('poisource:registerRemote', input),
  refreshRemote: (uid: string) => ipcRenderer.invoke('poisource:refreshRemote', uid),
  cloneToLocal: (uid: string, input: any) => ipcRenderer.invoke('poisource:cloneToLocal', uid, input),
  findReferences: (uid: string) => ipcRenderer.invoke('poisource:findReferences', uid),
  delete: (uid: string) => ipcRenderer.invoke('poisource:delete', uid),
  // GeoJSON・zip の書き出し。options.includeImages を省くと画像を含める
  exportFile: (uid: string, options?: { includeImages?: boolean }) => ipcRenderer.invoke('poisource:exportFile', uid, options),
  // CSV・JSON の書き出し。保存先は main の保存ダイアログで決まる (パスを渡さない)
  exportTable: (uid: string, format: 'csv' | 'json') => ipcRenderer.invoke('poisource:exportTable', uid, format),
  // 開いているソースへの取り込み。選択と解析を main で 1 回で行い、パスは渡さない・返さない
  pickAndParseMerge: (input: { lang: string }) => ipcRenderer.invoke('poisource:pickAndParseMerge', input),
  // インポート用ネイティブファイル選択。{ token, fileName } を返し、パスは返さない。キャンセル時は null
  pickImportFile: () => ipcRenderer.invoke('poisource:pickImportFile'),
})

// 参考情報（地図の編集の地理の面に重ねる、読むだけのデータ）
contextBridge.exposeInMainWorld('referenceData', {
  vectorProviders: () => ipcRenderer.invoke('referenceData:vectorProviders'),
  loadVector: (requestId: string, input: any) => ipcRenderer.invoke('referenceData:loadVector', requestId, input),
  cancelVector: (requestId: string) => ipcRenderer.invoke('referenceData:cancelVector', requestId),
  mapPoints: (mapUid: string) => ipcRenderer.invoke('referenceData:mapPoints', mapUid),
  pickFile: () => ipcRenderer.invoke('referenceData:pickFile'),
  list: (mapUid: string) => ipcRenderer.invoke('referenceData:list', mapUid),
  snapshot: (mapUid: string, id: string) => ipcRenderer.invoke('referenceData:snapshot', mapUid, id),
  put: (mapUid: string, spec: any, order: number, snapshot?: any) => ipcRenderer.invoke('referenceData:put', mapUid, spec, order, snapshot),
  remove: (mapUid: string, id: string) => ipcRenderer.invoke('referenceData:remove', mapUid, id),
})

contextBridge.exposeInMainWorld('assets', {
  checkSlug: (payload: { slug: string; excludeUid?: string }) =>
    ipcRenderer.invoke('asset:checkSlug', payload),
})

// 画像アセット (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): uid正準 + slug契約。get/getFilePath は uid-or-slug 参照を受ける。
// channel prefix は imageassets:* (asset:checkSlug とは別名前空間)
contextBridge.exposeInMainWorld('imageAssets', {
  // uid = renderer 事前採番 preset: slug 予約の帰属と行 uid を一致させる
  // 読み元は token（pickImageFile が返したもの）か duplicateFrom（複製元アセットの uid）。パスは渡さない
  add: (input: { slug: string; title: any; lang: string; sourceName: string; token?: string; duplicateFrom?: string; uid?: string }) =>
    ipcRenderer.invoke('imageassets:add', input),
  list: () => ipcRenderer.invoke('imageassets:list'),
  search: (query: string) => ipcRenderer.invoke('imageassets:search', query),
  get: (ref: string) => ipcRenderer.invoke('imageassets:get', ref),
  updateMetadata: (uid: string, input: { slug: string; title: any; lang: string; expectedRevision: number }) =>
    ipcRenderer.invoke('imageassets:update-metadata', uid, input),
  delete: (uid: string) => ipcRenderer.invoke('imageassets:delete', uid),
  getFilePath: (ref: string) => ipcRenderer.invoke('imageassets:getFilePath', ref),
  findReferences: (ref: string) => ipcRenderer.invoke('imageassets:findReferences', ref),
  // インポート用ネイティブファイル選択。キャンセル時は null
  // feat2: token は「このセッションで利用者が選んだファイル」を指す一次表示用の鍵
  // （renderer からパスを渡す口は作らない）
  pickImageFile: () => ipcRenderer.invoke('imageassets:pickImageFile'),
  // feat2: 指定直後の一次画像（保存前のプレビュー）。token でしか引けない
  readPickedSource: (token: string) => ipcRenderer.invoke('imageassets:readPickedSource', token),
})

// slug 予約: 複数 instance 間の slug 予約・移動・解放・確認。
// payload-only の invoke のみ(安全な API 境界: raw ipcRenderer を渡さない)。
contextBridge.exposeInMainWorld('search', {
  // bbox filter は WGS84。main process の search handler が EPSG:3857 へ変換する。
  maps: (filter: { q?: string; bbox?: [number, number, number, number]; page: number; pageSize: number }) =>
    ipcRenderer.invoke('search:maps', filter),
  apps: (filter: { q?: string; bbox?: [number, number, number, number]; page: number; pageSize: number }) =>
    ipcRenderer.invoke('search:apps', filter),
  poiSources: (filter: { q?: string; bbox?: [number, number, number, number]; page: number; pageSize: number }) =>
    ipcRenderer.invoke('search:poiSources', filter),
  baseMaps: (filter: { q?: string; bbox?: [number, number, number, number]; page: number; pageSize: number }) =>
    ipcRenderer.invoke('search:baseMaps', filter),
  imageAssets: (filter: { q?: string; page: number; pageSize: number }) =>
    ipcRenderer.invoke('search:imageAssets', filter),
  searchExtent: (kind: 'map' | 'poi-source' | 'app', bbox: [number, number, number, number]) =>
    ipcRenderer.invoke('search:extent', kind, bbox),
  // raw searchExtent は既存互換の EPSG:3857。UI は上記 search:* filter を使う。
  resourceBbox: (kind: 'map', uid: string) =>
    ipcRenderer.invoke('search:resourceBbox', kind, uid),
  appCoverage: (appUid: string, mapUids?: string[]) =>
    ipcRenderer.invoke('search:appCoverage', appUid, mapUids),
})

contextBridge.exposeInMainWorld('isE2E', Boolean(process.env.MAPLAT_E2E_ROOT))

contextBridge.exposeInMainWorld('externalLinks', {
  openHttps: (url: string) => ipcRenderer.invoke('external-links:open-https', url),
})

// IIIF の取り込み: 取得と下書きの預かりは main が持ち、判定は renderer が行う。
// 出すのは IPC の 6 本と同じ名前だけ（ipcRenderer は直接出さない）。
contextBridge.exposeInMainWorld('iiifImport', {
  inspect: (args: { manifestUrl?: string; serviceUrl?: string }) => ipcRenderer.invoke('iiifImport:inspect', args),
  thumbnails: (args: { draftId: string; url52: string; url512: string }) => ipcRenderer.invoke('iiifImport:thumbnails', args),
  stageDraft: (payload: Record<string, unknown>) => ipcRenderer.invoke('iiifImport:stageDraft', payload),
  takeDraft: (draftId: string, mapUid?: string) => ipcRenderer.invoke('iiifImport:takeDraft', draftId, mapUid),
  discardDraft: (draftId: string) => ipcRenderer.invoke('iiifImport:discardDraft', draftId),
  recopy: (args: { manifestUrl: string }) => ipcRenderer.invoke('iiifImport:recopy', args),
})

contextBridge.exposeInMainWorld('slugReservations', {
  reserve: (payload: { slug: string; assetUid: string; assetKind: string; draftUid: string }) =>
    ipcRenderer.invoke('slug-reservations:reserve', payload),
  move: (payload: { fromSlug: string | null; toSlug: string; assetUid: string; assetKind: string; draftUid: string }) =>
    ipcRenderer.invoke('slug-reservations:move', payload),
  release: (payload: { slug: string; assetUid: string }) =>
    ipcRenderer.invoke('slug-reservations:release', payload),
  check: (payload: { slug: string; excludeUid?: string }) =>
    ipcRenderer.invoke('slug-reservations:check', payload),
})

const crs: CrsEstimationAPI = {
  estimate: input => ipcRenderer.invoke('crs:estimate', input),
  estimateCandidate: input => ipcRenderer.invoke('crs:estimateCandidate', input),
  cancel: requestId => ipcRenderer.invoke('crs:cancel', requestId),
};
contextBridge.exposeInMainWorld('crs', crs);
