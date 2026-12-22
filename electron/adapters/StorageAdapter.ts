import type { ThumbnailCommitRecord } from '../../src/composables/thumbnailEditState';

export interface MapListRequest {
  query?: string;
  page?: number;
  pageSize?: number;
}

// 一覧の行に足す情報の指定。renderer の一覧は使わない
export interface MapListOptions {
  /** 各行に元の値を足す: 原寸の幅高（sourceWidth/sourceHeight）と、言語ごとの題名と地図の言語（sourceTitle/sourceLang） */
  sourceFields?: boolean;
}

export interface MapListResult {
  docs: any[];
  prev: boolean;
  next: boolean;
  pageUpdate?: number;
}

// uid正準の保存要求 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。uid無指定は新規作成、copyFromUid指定は複製。
// expectedRevision は楽観ロック(不一致で revision-conflict を返す)
export interface MapSaveRequest {
  mapObject: any;
  tins: any[];
  uid?: string | null;
  slug?: string;
  expectedRevision?: number | null;
  copyFromUid?: string | null;
  // 新規作成の明示合図。true=create経路(uid採用)、なし/false=従来のuid有無dispatch
  create?: boolean;
  // UID維持改名の残作業引き継ぎ。Map専用: originals(slugキー)改名の再試行救済
  renameFromSlug?: string;
  // 画像を交換した後も画面の undo / redo 用に旧版を保持する。
  keepPreviousTiles?: boolean;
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

// Asset UID (UUIDv4) の形状 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。slugは英数+ハイフンを許すためUUID形状と
// 重なり得る — uid引数の検証と uid優先解決の分岐に使う。
// (本モジュールは smoke が単一ファイルでtranspileするため、importせずここに定義する)
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface StorageAdapter {
  listMaps(request: MapListRequest, options?: MapListOptions): Promise<MapListResult>;
  deleteMap(uidOrMapID: string): Promise<void>;
  readMapForEdit(uidOrMapID: string): Promise<any>;
  readMapForPreview(uidOrMapID: string): Promise<any>;
  saveMapForEdit(request: MapSaveRequest): Promise<MapSaveResult>;
  isSlugAvailable(slug: string, excludeUid?: string): Promise<boolean>;
}

export interface StorageAdapterDependencies {
  listMaps(query: string, page: number, pageSize: number, options?: MapListOptions): Promise<MapListResult>;
  deleteMap(uidOrMapID: string): Promise<void>;
  readMapForEdit(uidOrMapID: string): Promise<any>;
  readMapForPreview?(uidOrMapID: string): Promise<any>;
  saveMapForEdit(request: MapSaveRequest): Promise<MapSaveResult>;
  isSlugAvailable(slug: string, excludeUid?: string): Promise<boolean>;
}

export class ServiceBackedStorageAdapter implements StorageAdapter {
  constructor(private readonly dependencies: StorageAdapterDependencies) {}

  async listMaps(request: MapListRequest, options?: MapListOptions): Promise<MapListResult> {
    const { query, page, pageSize } = normalizeMapListRequest(request);
    return options
      ? await this.dependencies.listMaps(query, page, pageSize, options)
      : await this.dependencies.listMaps(query, page, pageSize);
  }

  async deleteMap(uidOrMapID: string): Promise<void> {
    assertMapID(uidOrMapID);
    await this.dependencies.deleteMap(uidOrMapID);
  }

  async readMapForEdit(uidOrMapID: string): Promise<any> {
    assertMapID(uidOrMapID);
    const result = await this.dependencies.readMapForEdit(uidOrMapID);
    assertJsonSerializable(result, 'map edit read result');
    return result;
  }

  async readMapForPreview(uidOrMapID: string): Promise<any> {
    assertMapID(uidOrMapID);
    const reader = this.dependencies.readMapForPreview ?? this.dependencies.readMapForEdit;
    const result = await reader(uidOrMapID);
    assertJsonSerializable(result, 'map preview read result');
    return result;
  }

  async saveMapForEdit(request: MapSaveRequest): Promise<MapSaveResult> {
    const { mapObject, tins } = request;
    assertJsonSerializable(mapObject, 'mapObject');
    assertJsonSerializable(tins, 'tins');
    if (!Array.isArray(tins)) {
      throw new TypeError('tins must be an array');
    }
    // uid正準フィールドの境界検証 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
    if (request.slug != null) assertMapID(request.slug);
    if (request.uid != null) assertUid(request.uid, 'uid');
    if (request.copyFromUid != null) assertUid(request.copyFromUid, 'copyFromUid');
    if (request.renameFromSlug != null) assertMapID(request.renameFromSlug);
    if (request.create != null && typeof request.create !== 'boolean') {
      throw new TypeError('create must be a boolean');
    }
    if (request.expectedRevision != null &&
        (!Number.isInteger(request.expectedRevision) || request.expectedRevision < 1)) {
      throw new TypeError('expectedRevision must be a positive integer');
    }

    const result = await this.dependencies.saveMapForEdit(request);
    if (
      result && typeof result === 'object' &&
      (('result' in result && ['Success', 'Exist', 'Error'].includes((result as any).result)) ||
        ('error' in result && (result as any).error === 'revision-conflict'))
    ) {
      return result;
    }
    throw new TypeError(`unexpected map save result: ${JSON.stringify(result)}`);
  }

  async isSlugAvailable(slug: string, excludeUid?: string): Promise<boolean> {
    assertMapID(slug);
    if (excludeUid != null) assertUid(excludeUid, 'excludeUid');
    return await this.dependencies.isSlugAvailable(slug, excludeUid);
  }
}

export function assertMapID(mapID: unknown): asserts mapID is string {
  if (typeof mapID !== 'string' || mapID.trim().length === 0) {
    throw new TypeError('mapID must be a non-empty string');
  }
}

export function assertUid(uid: unknown, label: string): asserts uid is string {
  if (typeof uid !== 'string' || !UUID_PATTERN.test(uid)) {
    throw new TypeError(`${label} must be a UUID`);
  }
}

export function normalizeMapListRequest(request: MapListRequest): Required<MapListRequest> {
  const query = typeof request.query === 'string' ? request.query : '';
  const page = normalizePositiveInteger(request.page, 1, 'page');
  // pageSize=0 は全件取得(ページネーションなし)
  const pageSize = normalizeNonNegativeInteger(request.pageSize, 20, 'pageSize');
  return { query, page, pageSize };
}

export function assertJsonSerializable(value: unknown, label: string): void {
  try {
    JSON.parse(JSON.stringify(value));
  } catch {
    throw new TypeError(`${label} must be JSON serializable`);
  }
}

function normalizePositiveInteger(value: unknown, fallback: number, label: string): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new TypeError(`${label} must be a positive integer`);
  }
  return value;
}

function normalizeNonNegativeInteger(value: unknown, fallback: number, label: string): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative integer`);
  }
  return value;
}
