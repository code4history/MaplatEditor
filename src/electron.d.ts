import type { ThumbnailInheritance, ThumbnailWrite, ThumbnailWriteResult } from './types/thumbnailWrite';
import type { ThumbnailCommitRecord } from './composables/thumbnailEditState';
import type { Options as TinOptions } from '@maplat/tin';
import type { CrsObject } from '@maplat/transform';
import type { PoiImportParseResult } from './utils/poiImportRows';
import type { CrsEstimationAPI } from './types/crsEstimation';
import type { LoadFailureReason } from './components/resource-list/loadFailure';

export interface SettingsAPI {
  get(key: string): Promise<any>;
  set(key: string, value: any): Promise<void>;
  showSaveFolderDialog(): Promise<string | null>;
}

export interface MapListAPI {
    request(query?: string, page?: number, pageSize?: number): Promise<any>;
    onRefresh(listener: () => void): () => void;
    // 地図データの ZIP のインポート: 調べる（ZIP を選ぶ。何も書かない）→ 取り込む（止められる。進み具合は mapedit.onProgress）
    importZipInspect(): Promise<import('./types/mapZipImport').MapZipImportInspectResult>;
    importZipRun(sessionId: string): Promise<import('./types/mapZipImport').MapZipImportRunResult>;
    importZipCancel(): Promise<{ ok: boolean; reason: 'accepted' | 'already_finished' | 'idle' }>;
    importZipDiscard(sessionId: string): Promise<void>;
}

export interface AssetDraftsAPI {
    put(draft: import('./types/assetDraft').AssetDraftEnvelope): Promise<void>;
    get(kind: import('./types/assetDraft').AssetDraftKind, assetUid: string): Promise<import('./types/assetDraft').AssetDraftEnvelope | null>;
    // keepStaging=true は envelope のみ削除し staging 物理削除を行わない
    // (dirty→clean 遷移専用。残渣は起動時孤児 GC が回収)
    remove(kind: import('./types/assetDraft').AssetDraftKind, assetUid: string, opts?: { keepStaging?: boolean }): Promise<void>;
    list(kind?: import('./types/assetDraft').AssetDraftKind): Promise<import('./types/assetDraft').AssetDraftSummary[]>;
    flushSync(draft: import('./types/assetDraft').AssetDraftEnvelope): { ok: boolean; error?: string };
}

export interface AppListAPI {
    request(query?: string, page?: number, pageSize?: number): Promise<any>;
    delete(uid: string, condition: string, page: number): Promise<any>;
    onRefresh(listener: () => void): () => void;
    // アプリの ZIP のインポート: 調べる（ZIP を選ぶ。何も書かない）→ 取り込む（止められる）
    importZipInspect(): Promise<import('./types/appImport').AppImportInspectResult>;
    importZipRun(sessionId: string, decisions: import('./types/appImport').AppImportDecisions): Promise<import('./types/appImport').AppImportRunResult>;
    importZipCancel(): Promise<{ ok: boolean; reason: 'accepted' | 'already_finished' | 'idle' }>;
    importZipDiscard(sessionId: string): Promise<void>;
    onImportZipProgress(listener: (arg: { text: string; percent: number; progress: string }) => void): () => void;
}

// uid正準のアプリ保存要求/結果 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。uid無指定は新規作成
export interface AppSavePayload {
    document: any;
    uid?: string;
    slug: string;
    expectedRevision?: number;
    // 新規作成の明示合図。true=create経路(uid採用)
    create?: boolean;
}

// imageRefs は保存の入口で UUID 名へ寄せた画像の参照（寄せたキーだけ）。画面は文書へ反映する
export type AppSaveResult =
    | { result: 'Success'; uid: string; slug: string; revision: number; imageRefs?: { splash?: string; iconSource?: string } }
    | { result: 'Exist' }
    | { result: 'Error' }
    | { error: 'revision-conflict'; current: number };

export interface AppEditAPI {
    request(uid: string): Promise<any>;
    save(payload: AppSavePayload): Promise<AppSaveResult>;
    preparePreview(document: any): Promise<{ url: string; port: number; warnings: string[] }>;
    stopPreview(): Promise<void>;
    // overrideKeys はオンザフライ入力（保存しない）。省略時は現行どおり
    // #113: 第 3 引数 options.includeTiles（省略時は含める）
    export(document: any, overrideKeys?: { googleApiKey?: string; mapboxToken?: string }, options?: Partial<import('./utils/exportOptions').AppExportOptions>): Promise<{ result: "Success" | "Canceled" | "Error"; outDir?: string; warnings: string[]; message?: string }>;
}

/** Status of the local MCP server. The token itself is never part of it. */
export interface McpStatus {
  featureEnabled: boolean;
  enabled: boolean;
  listening: boolean;
  port: number;
  lastRequestAt: string | null;
  tokenTail: string;
  lastError: null | 'port-in-use' | 'listen-failed';
}

interface McpAPI {
  getStatus(): Promise<McpStatus>;
  /** Turning it on asks for confirmation in a native dialog; cancelling leaves it off. */
  setEnabled(enabled: boolean): Promise<McpStatus>;
  setPort(port: number): Promise<McpStatus>;
  regenerateToken(): Promise<McpStatus>;
  /** Puts the registration command on the clipboard after a native confirmation. */
  copyConnectionCommand(client: 'claude-code' | 'mcp-remote'): Promise<{ copied: boolean }>;
  onStatus(listener: (status: McpStatus) => void): () => void;
}

export interface EditCommandsAPI {
    readClipboardText(): Promise<string>;
    writeClipboardText(text: string): Promise<void>;
}

export interface AppEventsAPI {
    onMainProcessMessage(listener: (message: string) => void): () => void;
    onTaskProgress(listener: (progress: any) => void): () => void;
    onMigrationReport(listener: (report: any) => void): () => void;
}

// uid正準の保存要求/結果 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
export interface MapSavePayload {
    mapObject: any;
    tins: any[];
    uid?: string;
    slug?: string;
    expectedRevision?: number;
    copyFromUid?: string;
    // 新規作成の明示合図。true=create経路(uid採用)
    create?: boolean;
    // UID維持改名の残作業引き継ぎ。Map専用
    renameFromSlug?: string;
    // 画像を交換した後も画面の undo / redo 用に旧版を保持する。
    keepPreviousTiles?: boolean;
}

// slug 予約 API
export type SlugReservationResult =
    | { result: 'ok' }
    | { result: 'conflict' }
    | { result: 'error'; message: string };

export interface SlugReservationApi {
    reserve(payload: { slug: string; assetUid: string; assetKind: string; draftUid: string }): Promise<SlugReservationResult>;
    move(payload: { fromSlug: string | null; toSlug: string; assetUid: string; assetKind: string; draftUid: string }): Promise<SlugReservationResult>;
    release(payload: { slug: string; assetUid: string }): Promise<void>;
    check(payload: { slug: string; excludeUid?: string }): Promise<'available' | 'reserved-by-other' | 'taken'>;
}

export type MapSaveResult =
    // 画像の登録・複製で恒久 URL に変わったときは url を返す。旧版を残した場合は、
    // 旧版の恒久 URL と、以後の履歴から参照する退避先との対応も返す。
    // thumbnailCommit は保存前後の 52px/512px の実体を対にした記録。renderer は replaced/missing を
    // 旧画像の履歴段へ、committed を保存した段へ適用し、別の画像の段からの再保存でも現物を取り違えない。
    | { result: 'Success'; uid: string; slug: string; revision: number; url?: string; previousTiles?: { url: string; historyUrl: string; thumbnailCommit: ThumbnailCommitRecord }; previousTileBackupFailed?: boolean }
    | { result: 'Exist' }
    // uid/slug/revision付きのErrorは「DBコミット済み・ファイル操作のみ失敗」。
    // レンダラはrevision等を補正してから再試行する(偽のrevision-conflict防止)。
    // errorKey は additive: DBに未到達の reject (例: originals 未対応拡張子)
    // では uid/slug/revision を伴わず errorKey のみを返す
    | { result: 'Error'; uid?: string; slug?: string; revision?: number; errorKey?: string }
    | { error: 'revision-conflict'; current: number };

export interface AssetsAPI {
    checkSlug(payload: { slug: string; excludeUid?: string }): Promise<boolean>;
}

// POI ソース (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): uid正準 + slug契約。title は LangResource (内部形/交換形どちらも受容し
// main 側で内部形へ正規化される)。fc は editor 内部形 FeatureCollection (_maplatUid 入り)
export interface PoiSourceListRow {
    uid: string;
    slug: string;
    title: Record<string, string>;
    mode: 'local' | 'remote';
    url: string | null;
    featureCount: number;
    revision: number;
    updatedAt: string;
    resourceDiagnostics?: import('./utils/resourceDiagnosticsBadges').ResourceDiagnostics;
}

export interface PoiSourceListResult {
    items: PoiSourceListRow[];
    page: number;
    hasPrev: boolean;
    hasNext: boolean;
    total: number;
}

export interface PoiSourceDetailResult extends PoiSourceListRow {
    lang: string;
    readOnly: boolean;
    fc: any;
}

export interface PoiValidationIssue {
    level: 'error' | 'warning';
    code: string;
    featureId?: string;
    message?: string;
    // CSV の取り込みの行ごとの報告 (任意)。row = データ行の通し番号・line = 物理行
    row?: number;
    line?: number | null;
    column?: string;
    value?: string;
    swapped?: boolean;
}

// Error 結果の機械可読コード: 'network' = fetch 到達不能/timeout (degraded 表示の対象)、
// 'http-status' = HTTP 非 2xx (remote-gone 等)、'parse' = 応答/ファイルが JSON でない、
// 'not-found' = 対象ソース不在 (並行 delete 含む)、'invalid-request' = 引数不正、'internal' = 内部エラー
export type PoiSourceErrorCode =
    | 'network'
    | 'http-status'
    | 'parse'
    | 'not-found'
    | 'invalid-request'
    | 'internal'
    // ZIP の取り込み（大きさの上限超・壊れた ZIP）。message を持たない
    | 'zip-too-large'
    | 'zip-corrupt'
    // 件数か中央ディレクトリの大きさが上限を超えた ZIP。message を持たない
    | 'zip-too-many-entries';

// maps/apps の保存結果 union と同形 (ファイルフェーズが無いため Error{uid,slug,revision} 拡張なし)。
// 'Invalid' = 検証エラーで拒否 (issues 参照)、'ReadOnly' = remote ソースへの save 拒否
export type PoiSourceSaveResult =
    | { result: 'Success'; uid: string; slug: string; revision: number; issues: PoiValidationIssue[] }
    | { result: 'Exist' }
    | { result: 'Invalid'; issues: PoiValidationIssue[] }
    | { result: 'ReadOnly' }
    | { result: 'Error'; code: PoiSourceErrorCode; message?: string }
    | { error: 'revision-conflict'; current: number };

export type PoiSourceExportResult =
    | { result: 'Success'; filePath: string }
    | { result: 'Canceled' }
    | { result: 'Error'; message?: string };

// CSV・JSON の書き出しで、その表に含まれない項目を持つ POI の件数
export interface PoiExportOmitted {
    html: number; url: number; directgo: number; icon: number; selectedIcon: number; iconAnimation: number;
    otherProperties: number; imageAssetRefs: number; imageUnrepresentable: number; iconAssetRefs: number;
}

export type PoiPickAndParseMergeResult =
    | { result: 'Canceled' }
    | { result: 'Parsed'; fileName: string; parse: PoiImportParseResult }
    | {
        result: 'Error';
        code: 'file-too-large' | 'unsupported-extension' | 'kmz-unsupported' | 'read-failed' | 'invalid-request' | 'internal';
        message?: string;
    };

export type PoiExportTableResult =
    | { result: 'Success'; filePath: string; omitted: PoiExportOmitted }
    | { result: 'Canceled' }
    | { result: 'Error'; message?: string };

export interface PoiSourceReference {
    kind: 'map' | 'app';
    uid: string;
    slug: string;
}

export interface PoiSourcesAPI {
    list(request: { query: string; page: number; pageSize: number }): Promise<PoiSourceListResult>;
    get(uid: string): Promise<PoiSourceDetailResult | null>;
    // uid = renderer 事前採番 preset: slug 予約の帰属と行 uid を一致させる。
    // fc 指定時は内容入りの単一作成 (遅延作成の保存経路)。prepare 検証で error あれば Invalid 拒否
    createLocal(input: { slug: string; title: any; lang?: string; uid?: string; fc?: unknown }): Promise<PoiSourceSaveResult>;
    save(uid: string, payload: { slug: string; title: any; fc: any; expectedRevision?: number }): Promise<PoiSourceSaveResult>;
    // token は pickImportFile が返したもの。選んでいない・期限切れの token は Error{code:'invalid-request'}
    importFile(input: { slug: string; title: any; token: string; lang?: string; langOverride?: boolean; uid?: string }): Promise<PoiSourceSaveResult>;
    detectImportLanguage(token: string, fallbackLang?: string): Promise<string>;
    registerRemote(input: { slug: string; title: any; url: string; lang?: string; langOverride?: boolean; uid?: string }): Promise<PoiSourceSaveResult>;
    refreshRemote(uid: string): Promise<PoiSourceSaveResult>;
    cloneToLocal(uid: string, input: { slug: string; title?: any }): Promise<PoiSourceSaveResult>;
    findReferences(uid: string): Promise<PoiSourceReference[]>;
    delete(uid: string): Promise<{ ok: true; references: PoiSourceReference[] }>;
    // GeoJSON・zip の書き出し。options.includeImages を省くと画像を含める
    exportFile(uid: string, options?: { includeImages?: boolean }): Promise<PoiSourceExportResult>;
    // CSV・JSON の書き出し。保存先は main の保存ダイアログで決まる
    exportTable(uid: string, format: 'csv' | 'json'): Promise<PoiExportTableResult>;
    // 開いているソースへの取り込み。選択と解析を main で 1 回で行い、パスは渡さない・返さない
    pickAndParseMerge(input: { lang: string }): Promise<PoiPickAndParseMergeResult>;
    // インポート用ネイティブファイル選択。キャンセル時は null
    pickImportFile(): Promise<{ token: string; fileName: string } | null>;
}

/** 参考情報（地図の編集の地理の面に重ねる、読むだけのデータ）の口。取得の中身は、器ごとに替えてよい */
export interface ReferenceDataAPI {
    vectorProviders(): Promise<import('./utils/referenceData').VectorProvider[]>;
    loadVector(requestId: string, input: {
        provider: string;
        categories: import('./utils/referenceData').VectorCategory[];
        bbox: import('./utils/referenceData').LonLatBbox;
    }): Promise<import('./utils/referenceData').VectorLoadResult>;
    cancelVector(requestId: string): Promise<void>;
    /** 保存済みの地図の、全レイヤーの対応点と対応線。無ければ null */
    mapPoints(mapUid: string): Promise<{ title: unknown; layers: import('./utils/referenceData').ReferenceLayerInput[] } | null>;
    /** GeoJSON のファイルを選んで読む。やめたら null */
    pickFile(): Promise<{ ok: true; fileName: string; data: unknown } | { ok: false; code: 'too-large' | 'parse' | 'read-failed' } | null>;
    list(mapUid: string): Promise<import('./utils/referenceData').ReferenceSpec[]>;
    snapshot(mapUid: string, id: string): Promise<unknown | null>;
    /** 保存済みの地図にだけ書く。書いたら true */
    put(mapUid: string, spec: import('./utils/referenceData').ReferenceSpec, order: number, snapshot?: unknown): Promise<boolean>;
    remove(mapUid: string, id: string): Promise<void>;
}

// 画像アセット (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): uid正準 + slug契約。title は LangResource (内部形/交換形どちらも受容し
// main 側で内部形へ正規化される)。バイト実体は main 側の {saveFolder}/assets/{uid}.{ext} に持ち、
// renderer には file:// URL (getFilePath) またはメタデータ行のみが渡る
export interface ImageAssetRow {
    uid: string;
    slug: string;
    lang: string;
    sourceName: string | null;
    title: Record<string, string>;
    mime: string;
    ext: string;
    width: number | null;
    height: number | null;
    byteSize: number;
    revision: number;
    updatedAt: string;
}

export type ImageAssetErrorCode = 'not-found' | 'invalid-request' | 'internal';

export type ImageAssetSaveResult =
    | { result: 'Success'; uid: string; slug: string; revision: number; mime: string; ext: string; width: number | null; height: number | null }
    | { result: 'Exist' }
    | { result: 'Error'; code: ImageAssetErrorCode; message?: string; uid?: string; slug?: string; revision?: number }
    | { error: 'revision-conflict'; current: number };

// 逆参照 (poi_sources の icon/selectedIcon/image 参照)。削除確認フローが使う
export interface ImageAssetReference {
    uid: string;
    slug: string;
    title: Record<string, string>;
}

export interface ImageAssetReferencesResult {
    poiSources: ImageAssetReference[];
    /** 「この地図について」の本文の画像に使っているアプリ */
    apps: ImageAssetReference[];
}

// feat2: 指定直後の一次画像（保存前のプレビュー）。
// **token 方式**: token は main が選択ダイアログで選ばれたファイルにだけ発行する。
// renderer はパスを渡せない（任意ファイル読み出しの口を作らない）。
export type PickedSourceErrorCode =
    | 'unknown-token' | 'expired' | 'unsupported' | 'too-large' | 'not-found' | 'internal';

export type ReadPickedSourceResult =
    | { ok: true; mime: string; byteSize: number; bytes: Uint8Array }
    | { ok: false; code: PickedSourceErrorCode; byteSize?: number };

export interface ImageAssetsAPI {
    // uid = renderer 事前採番 preset: slug 予約の帰属と行 uid を一致させる
    // 読み元は token（pickImageFile が返したもの）か duplicateFrom（複製元アセットの uid）。
    // 選んでいない・期限切れの token は Error{code:'invalid-request'}、実体の無い複製元は Error{code:'not-found'}
    add(input: { slug: string; title: any; lang: string; sourceName: string; token?: string; duplicateFrom?: string; uid?: string }): Promise<ImageAssetSaveResult>;
    list(): Promise<ImageAssetRow[]>;
    search(query: string): Promise<ImageAssetRow[]>;
    get(ref: string): Promise<ImageAssetRow | null>;
    updateMetadata(uid: string, input: { slug: string; title: any; lang: string; expectedRevision: number }): Promise<ImageAssetSaveResult>;
    delete(uid: string): Promise<{ ok: true }>;
    getFilePath(ref: string): Promise<string | null>;
    findReferences(ref: string): Promise<ImageAssetReferencesResult>;
    // インポート用ネイティブファイル選択。キャンセル時は null
    // token は一次表示用の鍵（main が選ばれたファイルにだけ発行する）
    pickImageFile(): Promise<{ fileName: string; token: string } | null>;
    // 一次画像（保存前のプレビュー）。token でしか引けない
    readPickedSource(token: string): Promise<ReadPickedSourceResult>;
}

export interface AppAssetsAPI {
    // サムネイル置換の描画（確定待ちペア）。ファイルへは書かず、data URL で返す（#83）。
    // ext は省略可能（既定 'jpg' = 地図の uid 規約）。
    // target52: 保存時の 52px 書き込み先（saveFolder 相対。thumb52PathFor から導く）。
    // dataUrl52 / dataUrl512 は「その側を用意したとき」だけ載る（用意しない側を
    // 反対側で代用してはならない＝規則 U）。
    pickMapThumbnailPair(
        mapUid: string,
        kind: '512' | '52',
        derive52: boolean,
        ext?: string,
        inherit512?: ThumbnailInheritance
    ): Promise<{ target52?: string; dataUrl52?: string; dataUrl512?: string; err?: string }>;
    // 保存時の確定。確定待ちペアを target52 / thumb512PathFor(target52) へ書き出す。
    // replaced52 / replaced512: 書き換えた前の実体（data URL）。ファイルが無かったら載らない
    // （履歴の埋め戻しに使う）。
    writeMapThumbnailPair(args: ThumbnailWrite): Promise<ThumbnailWriteResult>;
    generateTmsThumbnail(
        mapID: string,
        tms: { url?: string; minZoom?: number; maxZoom?: number },
        coverageLngLats: [number, number][]
    ): Promise<{ err?: string; path?: string; fileUrl?: string }>;
    uploadSplash(): Promise<{ err?: string; splash?: string; fileUrl?: string }>;
    uploadPwaIcon(appID: string): Promise<{ err?: string; path?: string; fileUrl?: string }>;
    fileUrl(relPath: string): Promise<string | null>;
}

// uid正準のベースマップ保存要求 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。uid無指定は新規作成。
// create=true は新規作成の明示合図(uid=事前採番preset)
export interface BaseMapSavePayload {
    uid?: string;
    slug: string;
    // 種別軸。renderer 側は src/utils/baseMapEditorDocument.ts の BaseMapSavePayload で
    // tms.kind: BaseMapKind を保持。main は素通しで data_json に書くため、ここは kind 明示の最小差分
    // （{ kind?: string } & Record<string, unknown>）で契約を文書化する（574 の 400 文字窓を維持）。
    tms: { kind?: string } & Record<string, unknown>;
    expectedRevision?: number;
    create?: boolean;
}

export type BaseMapSaveResult =
    // thumbnail は永続化された実効値。新規作成では backend が 52px/512px を
    // uid 名へ付け替えるため payload の値と異なりうる（renderer は返値側を採ること）
    | { result: 'Success'; uid: string; revision: number; thumbnail?: string; thumbnailWrite?: ThumbnailWriteResult }
    | { result: 'Exist' }
    | { result: 'Error'; code: 'not-found' | 'invalid-request' | 'internal'; message?: string }
    | { error: 'revision-conflict'; current: number };

// TileJsonImportService.ts の型を electron.d.ts 側で複製する（既存の BaseMapsAPI 等と
// 同じく main プロセス側の型を import せず独自定義する慣例に合わせる）
export type TileJsonImportResult =
    | { ok: true; fields: TileJsonMappedFields; sourceUrl: string }
    | {
          ok: false;
          code:
              | 'unsupported-scheme'
              | 'network'
              | 'http-status'
              | 'too-large'
              | 'invalid-json'
              | 'missing-tiles'
              | 'vector-tileset';
          message?: string;
      };

export interface TileJsonMappedFields {
    url: string;
    minZoom: number;
    maxZoom: number;
    attr?: string;
    title?: string;
    coverageLngLats?: [number, number][];
}

export interface BaseMapsAPI {
    // url_ は merc の実行時専用タイルURL。IPC 返却時にのみ item レベルへ付与され、
    // 永続化されない（merc かつ導出可能なときのみ own key として存在する）
    list(): Promise<Array<{ uid: string; mapID: string; scope: "builtin" | "user"; data: any; revision: number; thumbnailUrl?: string | null; url_?: string; alwaysVisible: boolean; alwaysLocked: boolean }>>;
    saveUser(payload: BaseMapSavePayload, thumbnail?: ThumbnailWrite): Promise<BaseMapSaveResult>;
    deleteUser(baseMapUid: string): Promise<void>;
    setAlways(baseMapUid: string, always: boolean): Promise<void>;
    // tms 編集画面の「TileJSON から読み込む」ボタン用
    importTileJson(url: string): Promise<TileJsonImportResult>;
    // MapLibre のベースマップの style が MapLibre GL JS の 5 系で動くかの判定（取得は main）
    checkMaplibreStyle(url: string): Promise<import("./utils/maplibreStyleSupport").MaplibreStyleSupportResult>;
}

export interface MapEditAPI {
    request(uidOrMapID: string): Promise<any>;
    previewSource(uidOrMapID: string): Promise<any>;
    // ベースマップ表示設定はuid正準 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。mapRefは保存済み地図=uid、未保存地図=slug
    getTmsListOfMapID(mapRef: string): Promise<any>;
    getBaseMapVisibilityOfMapID(mapRef: string): Promise<any>;
    setBaseMapVisibilityForMapID(mapRef: string, baseMapUid: string, enabled: boolean): Promise<void>;
    // 位置合わせシフト値の編集環境永続化（visibility と同じ uid 正準）
    getBaseMapShiftsOfMapID(mapRef: string): Promise<Array<{ baseMapUid: string; mapID: string; x: number; y: number }>>;
    setBaseMapShiftForMapID(mapRef: string, baseMapRef: string, x: number, y: number): Promise<void>;
    updateTin(gcps: any[], edges: any[], index: number, bounds: any, strict: any, vertex: any, tinOptions?: TinOptions): Promise<any>;
    save(payload: MapSavePayload): Promise<MapSaveResult>;
    checkExtentMap(extent: number[]): Promise<any>;
    download(mapObject: any, tins: any[]): Promise<any>;
    // 保存済み地図専用のstrict-free搬出
    // #113: options は書き出す中身（省略時は既定＝現行と同じ中身）
    downloadSaved(mapRef: string, options?: Partial<import('./utils/exportOptions').MapExportOptions>): Promise<'Success' | 'Canceled' | 'Error' | 'DiskFull' | 'NotWritable' | 'TargetBusy'>;
    // 対応点の CSV を選んで読む（Editor#78）。文字コードの判定までを main が行い、本文を返す
    pickGcpCsv(filterName: string): Promise<import('./utils/gcpCsvImport').GcpCsvPickResult>;
    setTileHistoryActive(url: string, active: boolean): Promise<void>;
    // 復元時ガード用の staging 実在照会
    stagingStatus(url_: string, uid?: string): Promise<{ alive: boolean; savedTilesExist: boolean }>;
    getWmtsFolder(): Promise<any>;
    onProgress(listener: (progress: any) => void): () => void;
}

// 生成される TileJSON 3.0.0 文書の renderer 側型
export interface MercTileJsonDocument {
    tilejson: '3.0.0';
    tiles: [string];
    minzoom: number;
    maxzoom: number;
    bounds: [number, number, number, number];
}

// メルカトルタイル生成。従来 (window as any).wmtsGen として呼ばれていたが型付けする
export interface WmtsGenAPI {
    generate(
        uid: string,
        mapID: string,
        width: number,
        height: number,
        tinSerial: any,
        extKey: string,
        hash: string,
        targetBaseMapUid: string,
        crs?: CrsObject,
    ): Promise<{
        hash: string;
        tileJson?: MercTileJsonDocument;
        /** 作ったタイルの枚数（全ズームの合計） */
        tileCount?: number;
        /** 利用者の中断で止めた（途中のタイルは残さず、今あるタイルも変えていない） */
        interrupted?: true;
        err?: any;
        // 実装レビューの指摘: JPEG デコード予算超過の構造化エラー（MapUploadResult と同型）
        errorCode?: 'jpeg_machine_limit' | 'jpeg_memory_limit' | 'jpeg_resolution_limit';
        configuredMB?: number;
        configuredMP?: number;
        prediction?: { requiredMemoryMB: number; recommendedMemoryMB: number } | { megapixels: number; recommendedResolutionMP: number };
        machine?: { requiredHeapMB: number; availableHeapMB: number; megapixels: number };
    }>;
    /** 走っている生成の中断を頼む。受理されると、走っている generate の応答が { interrupted: true } になる */
    cancel(): Promise<{ ok: boolean; reason?: string }>;
}

// メルカトルタイルの MBTiles 書き出し（Editor#95）
export interface MbtilesSourceInfo {
    uid: string;
    slug: string;
    title: string;
    /** 変換したタイルの実体がある */
    hasTiles: boolean;
    /** 帰属表記（出典）が無く、書き出せない */
    attributionMissing: boolean;
    /** 帰属表記の素材（マスタの既定言語で引いた生の値）。renderer が洗って組み立て、書き出しのときに渡す */
    attributionParts: {
        image: string; imageLicense: string; imageNote: string;
        data: string; dataLicense: string; dataNote: string;
    };
    /** タイルの置き場の問題（不完全・壊れた tilejson.json など）。保存先を選ぶ前に分かる。無ければ null */
    tilesProblem: MbtilesFailureInfo | null;
    /** タイルを作り終えた日時（ミリ秒）。タイルが無いときは無い */
    createdAt?: number;
}
export type MbtilesFailureKind =
    | 'tiles-incomplete' | 'tiles-bad-tilejson' | 'tiles-invalid' | 'tile-broken'
    | 'disk-full' | 'not-writable' | 'target-busy' | 'unknown';
export interface MbtilesFailureInfo {
    kind: MbtilesFailureKind;
    /** 画面の文に入れる値（zoom・found・expected・tile・detail） */
    params: Record<string, string | number>;
    detail: string;
}
export type MbtilesExportResult =
    | { result: 'Success'; tileCount: number; filePath: string }
    | { result: 'Canceled' }
    | { result: 'Interrupted' }
    | { result: 'NoTiles' }
    | { result: 'NoAttribution' }
    | { result: 'Error'; message?: string; failure?: MbtilesFailureInfo };
export interface MbtilesAPI {
    listSources(mapRef: string): Promise<MbtilesSourceInfo[]>;
    exportFile(mapRef: string, baseMapUid: string, attributionHtml: string): Promise<MbtilesExportResult>;
    cancel(): Promise<{ ok: boolean; reason?: string }>;
}

// IIIF の取り込み: main は取得の事実と検査を通した JSON だけを返す（判定は renderer）。
export type IiifImportInspectArgs = { manifestUrl: string } | { serviceUrl: string };

export type IiifImportInspectResult =
    | { ok: true; json: unknown; requestedUrl: string; finalUrl: string; accessControlAllowOrigin?: string }
    | { ok: false; reason: string; detail?: string };

export type IiifImportThumbnailsArgs = { draftId: string; url52: string; url512: string };

export type IiifImportThumbnailsResult =
    | { ok: true; warnings: Array<{ errorCode: string; err: string }> }
    | { ok: false; reason: string; detail?: string };

// 下書きに預ける中身（renderer が作る）。中身の意味づけは renderer が持つ。
// warnings は編集画面の側で 1 回だけ出す警告の印。
export type IiifImportDraftPayload = {
    /** 配信先（IIIF の画像サービス）。書誌だけの道では持たない。 */
    delivery?: { type: 'iiifImage'; url: string };
    /** 地図データの iiif 節（結び付きと写した書誌）。 */
    iiif?: Record<string, unknown>;
    width?: number;
    height?: number;
    /** 写した地図の書誌（鍵 → 値）。 */
    metadata?: Record<string, unknown>;
    /** 編集画面の側で 1 回だけ出す警告の印。 */
    warnings?: string[];
};

export interface IiifImportAPI {
    inspect(args: IiifImportInspectArgs): Promise<IiifImportInspectResult>;
    thumbnails(args: IiifImportThumbnailsArgs): Promise<IiifImportThumbnailsResult>;
    stageDraft(payload: IiifImportDraftPayload): Promise<string | null>;
    takeDraft(draftId: string, mapUid?: string): Promise<IiifImportDraftPayload | null>;
    discardDraft(draftId: string): Promise<boolean>;
    recopy(args: { manifestUrl: string }): Promise<IiifImportInspectResult>;
}

export interface MapUploadAPI {
    showMapSelectDialog(label: string, mapUid: string, confirmed?: boolean): Promise<any>;
    /** 走っている取り込みの中断。受理できたら ok:true。結果は showMapSelectDialog の応答で届く */
    cancelMapImport(): Promise<{ ok: boolean; reason?: string }>;
}

declare global {
  interface Window {
    crs: CrsEstimationAPI;
    /** preload が渡す OS の種類（process.platform）。Electron の外（ブラウザだけの試験等）では無い */
    runtimeInfo?: { platform: string };
    externalLinks?: { openHttps(url: string): Promise<boolean> };
    settings: SettingsAPI;
    maplist: MapListAPI;
    mapedit: MapEditAPI;
    assetDrafts: AssetDraftsAPI;
    applist: AppListAPI;
    appedit: AppEditAPI;
    appEvents: AppEventsAPI;
    editCommands: EditCommandsAPI;
    mcp: McpAPI;
    poiSources: PoiSourcesAPI;
    referenceData: ReferenceDataAPI;
    baseMaps: BaseMapsAPI;
    appAssets: AppAssetsAPI;
    assets: AssetsAPI;
    imageAssets: ImageAssetsAPI;
    slugReservations: SlugReservationApi;
    search: SearchAPI;
    wmtsGen: WmtsGenAPI;
    mbtiles: MbtilesAPI;
    iiifImport: IiifImportAPI;
    mapupload?: MapUploadAPI;
    isE2E: boolean;
    testDebug?: any;
  }
}

/** 保存先フォルダの DB を開けない失敗の応答。理由と code だけを持ち、パスは含めない */
interface SearchFailureReply {
  failure: { reason: LoadFailureReason; code: string };
}

interface SearchListResult {
  docs: any[];
  total: number;
  prev?: number;
  next?: number;
}

interface SearchAPI {
  /** bboxはWGS84。main processでEPSG:3857へ変換される。 */
  maps(filter: { q?: string; bbox?: [number, number, number, number]; page: number; pageSize: number }): Promise<SearchListResult | SearchFailureReply>;
  apps(filter: { q?: string; bbox?: [number, number, number, number]; page: number; pageSize: number }): Promise<SearchListResult | SearchFailureReply>;
  poiSources(filter: { q?: string; bbox?: [number, number, number, number]; page: number; pageSize: number }): Promise<SearchListResult | SearchFailureReply>;
  baseMaps(filter: { q?: string; bbox?: [number, number, number, number]; page: number; pageSize: number }): Promise<SearchListResult | SearchFailureReply>;
  imageAssets(filter: { q?: string; page: number; pageSize: number }): Promise<SearchListResult | SearchFailureReply>;
  /** 既存互換のraw API。bboxはEPSG:3857。UIは各search APIを使用する。 */
  searchExtent(kind: 'map' | 'poi-source' | 'app', bbox: [number, number, number, number]): Promise<string[]>;
  resourceBbox(kind: 'map', uid: string): Promise<[number, number, number, number] | null>;
  appCoverage(appUid: string, mapUids?: string[]): Promise<{ coverageLngLats: [number, number][]; maps: number } | null>;
}
