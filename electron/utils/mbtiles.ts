// MBTiles 1.3 の書き出し。Web メルカトルのタイル（merc/{ベースマップの uid}/{z}/{x}/{y}.png）を、
// タイルとメタデータを 1 つの SQLite ファイルにまとめる。
//
// 規格の要点（https://github.com/mapbox/mbtiles-spec/blob/master/1.3/spec.md）:
//   - metadata 表: name・format は必須。bounds・center・minzoom・maxzoom・attribution・description・type・version を入れる
//   - tiles 表: tile_row は TMS（原点が左下）。タイル座標 y（XYZ・原点が左上）とは Y が逆: tile_row = 2^z - 1 - y
//   - 索引: tiles の (zoom_level, tile_column, tile_row) に一意の索引
//   - application_id: 'MPBX'（MBTiles の印）
//
// 作り方:
//   - 入れるタイルは、置き場の tilejson.json（生成の最後に書く）の minzoom〜maxzoom と bounds の範囲にあるものだけ。
//     前の生成のタイルが置き場に残っていても混ぜない（生成は置き場を片付けない）。metadata の minzoom・maxzoom・bounds も tilejson.json と揃える
//   - 生成は範囲の全タイル（透明なものも）を書くので、範囲の中のタイルが 1 枚でも欠けていれば、
//     壊れた・途中のタイルとして書き出さずに止める（「作り直してください」）。bounds が無い tilejson.json では、ズームが丸ごと欠けているときだけ止める
//   - 書く先と同じ場所の作業用の名前（隠しファイル）に書き、完成したときだけ本来の名前へ差し替える。
//     途中で止めた・失敗したときは作業用のファイルを消し、何も残さない。置き場に前から同じ名前があっても、完成するまで触らない。
//     差し替えに失敗したとき（Windows で保存先が使用中など）は、少し待って数回やり直す。
//     異常終了で残った作業用のファイル（自分が作った名前の形だけ）は、次に同じ名前で書き出すときに片付ける
//   - 壊れたタイル（空のファイル・画像でない中身）は、先頭の byte を見て止める
//   - タイルは数百枚ごとの transaction で書く。全部を 1 つの transaction に溜めない。
//     タイルの中身は 1 枚ずつ読み、全部をメモリに載せない
//   - SQLite は node:sqlite（依存を足さない）
//
// electron に依存しない（main の処理と smoke の両方から読める）。
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { mercatorBboxToWgs84, type Bbox } from './webMercator';

/** 'MPBX'。MBTiles 1.3 が定めた application_id（MBTiles の印） */
export const MBTILES_APPLICATION_ID = 0x4d504258;
const MERC_MAX = 20037508.342789244;
/** 数百枚ごとに transaction を切る */
export const MBTILES_BATCH_SIZE = 200;

export type MbtilesFormat = 'png' | 'jpg' | 'webp';
const FORMAT_OF_EXTENSION: Record<string, MbtilesFormat> = { png: 'png', jpg: 'jpg', jpeg: 'jpg', webp: 'webp' };

export type MbtilesErrorCode =
  | 'no-tiles'
  | 'bad-tilejson'
  | 'incomplete-pyramid'
  | 'mixed-format'
  | 'bad-tile-path'
  | 'bad-tile'
  | 'attribution-missing'
  | 'count-mismatch'
  | 'target-busy';
export class MbtilesError extends Error {
  constructor(
    public readonly code: MbtilesErrorCode,
    message: string,
    /** 画面の文に入れる値（ズーム・タイルの座標など） */
    public readonly params: Record<string, string | number> = {},
  ) {
    super(message);
    this.name = 'MbtilesError';
  }
}

/** タイル座標 y（XYZ）→ tile_row（TMS）。逆変換も同じ式 */
export function tmsRow(z: number, y: number): number {
  return Math.pow(2, z) - 1 - y;
}

/** タイル範囲（最大ズームの x / y の最小・最大）から経緯度の bounds [西, 南, 東, 北] を導く（webMercator.ts の逆変換をそのまま使う） */
export function tileRangeToBounds(z: number, minX: number, maxX: number, minY: number, maxY: number): Bbox {
  const unit = (2 * MERC_MAX) / Math.pow(2, z);
  return mercatorBboxToWgs84([
    minX * unit - MERC_MAX,
    MERC_MAX - (maxY + 1) * unit,
    (maxX + 1) * unit - MERC_MAX,
    MERC_MAX - minY * unit,
  ]);
}

export interface TileRect { minX: number; maxX: number; minY: number; maxY: number }

/** 経緯度の bounds が、ズーム z で覆うタイルの範囲（tileRangeToBounds の逆）。生成と同じく、端のタイルを含める */
export function boundsToTileRect(bounds: Bbox, z: number): TileRect {
  const n = Math.pow(2, z);
  const eps = 1e-6; // 往復の丸め（タイル 1 枚の百万分の 1）
  const toX = (lon: number) => ((lon + 180) / 360) * n;
  const toY = (lat: number) => {
    const rad = (lat * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  };
  const clamp = (value: number) => Math.min(n - 1, Math.max(0, value));
  return {
    minX: clamp(Math.floor(toX(bounds[0]) + eps)),
    maxX: clamp(Math.ceil(toX(bounds[2]) - eps) - 1),
    minY: clamp(Math.floor(toY(bounds[3]) + eps)),
    maxY: clamp(Math.ceil(toY(bounds[1]) - eps) - 1),
  };
}

export interface ScannedTile { z: number; x: number; y: number; file: string }
export interface ScannedPyramid {
  tiles: ScannedTile[];
  format: MbtilesFormat;
  minZoom: number;
  maxZoom: number;
  /** tilejson.json の bounds（無ければ最大ズームのタイル範囲から導いたもの）[西, 南, 東, 北] */
  bounds: Bbox;
}

interface TileJsonRange { minZoom: number; maxZoom: number; bounds: Bbox | null }

function isNonNegativeInteger(text: string): boolean {
  return /^(0|[1-9][0-9]*)$/.test(text);
}

/** 置き場の tilejson.json（生成の最後に書く）から、入れるタイルの範囲を読む。読めない・形が違うときは作り直しを求める */
async function readTileJsonRange(tileRoot: string): Promise<TileJsonRange> {
  let doc: any;
  try {
    doc = JSON.parse(await fs.promises.readFile(path.join(tileRoot, 'tilejson.json'), 'utf8'));
  } catch (error: any) {
    if (error?.code === 'ENOENT') throw new MbtilesError('no-tiles', 'tilejson.json is missing');
    throw new MbtilesError('bad-tilejson', 'tilejson.json cannot be read');
  }
  const isZoom = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 30;
  if (!doc || typeof doc !== 'object' || !isZoom(doc.minzoom) || !isZoom(doc.maxzoom) || doc.minzoom > doc.maxzoom) {
    throw new MbtilesError('bad-tilejson', 'tilejson.json has no valid minzoom / maxzoom');
  }
  let bounds: Bbox | null = null;
  if (doc.bounds !== undefined) {
    const b = doc.bounds;
    if (!Array.isArray(b) || b.length !== 4 || !b.every((v: unknown) => typeof v === 'number' && Number.isFinite(v)) || b[0] >= b[2] || b[1] >= b[3]) {
      throw new MbtilesError('bad-tilejson', 'tilejson.json has invalid bounds');
    }
    bounds = [b[0], b[1], b[2], b[3]];
  }
  return { minZoom: doc.minzoom, maxZoom: doc.maxzoom, bounds };
}

/**
 * タイルの置き場（{z}/{x}/{y}.{拡張子}）を走査して、書くタイルの一覧とズームの範囲・形式・範囲を返す。
 *   - 範囲は置き場の tilejson.json（minzoom〜maxzoom・bounds）が決める。その外にある前の生成のタイルは入れない
 *   - 範囲の中でタイルが欠けていれば（bounds があるときは 1 枚でも、無いときはズームが丸ごと）止める
 *   - 形式の混在・タイルの重複は、規格どおりのファイルを作れないので止める
 * 置き場の直下の tilejson.json など、{z}/{x}/{y} の形でないものは無視する。
 */
export async function scanTilePyramid(tileRoot: string): Promise<ScannedPyramid> {
  const range = await readTileJsonRange(tileRoot);
  const rectOf = (z: number): TileRect | null => {
    if (!range.bounds) return null;
    const top = boundsToTileRect(range.bounds, range.maxZoom);
    const shift = Math.pow(2, range.maxZoom - z);
    return {
      minX: Math.floor(top.minX / shift), maxX: Math.floor(top.maxX / shift),
      minY: Math.floor(top.minY / shift), maxY: Math.floor(top.maxY / shift),
    };
  };
  const tiles: ScannedTile[] = [];
  const formats = new Set<MbtilesFormat>();
  const seen = new Set<string>();
  for (let z = range.minZoom; z <= range.maxZoom; z++) {
    const rect = rectOf(z);
    const limit = Math.pow(2, z);
    const zPath = path.join(tileRoot, String(z));
    let xDirs: fs.Dirent[] = [];
    try {
      xDirs = await fs.promises.readdir(zPath, { withFileTypes: true });
    } catch { /* このズームの置き場が無い。下の欠けの判定で止める */ }
    let atZoom = 0;
    for (const xDir of xDirs) {
      if (!xDir.isDirectory() || !isNonNegativeInteger(xDir.name)) continue;
      const x = Number(xDir.name);
      if (rect ? x < rect.minX || x > rect.maxX : x >= limit) {
        if (rect) continue; // 範囲の外（前の生成の残り）は入れない
        throw new MbtilesError('bad-tile-path', `tile x out of range: ${z}/${x}`);
      }
      const xPath = path.join(zPath, xDir.name);
      for (const entry of await fs.promises.readdir(xPath, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const match = /^(0|[1-9][0-9]*)\.([A-Za-z0-9]+)$/.exec(entry.name);
        if (!match) continue;
        const format = FORMAT_OF_EXTENSION[match[2].toLowerCase()];
        if (!format) continue;
        const y = Number(match[1]);
        if (rect ? y < rect.minY || y > rect.maxY : y >= limit) {
          if (rect) continue;
          throw new MbtilesError('bad-tile-path', `tile y out of range: ${z}/${x}/${y}`);
        }
        const key = `${z}/${x}/${y}`;
        if (seen.has(key)) throw new MbtilesError('bad-tile-path', `duplicate tile: ${key}`);
        seen.add(key);
        formats.add(format);
        tiles.push({ z, x, y, file: path.join(xPath, entry.name) });
        atZoom++;
      }
    }
    const expected = rect ? (rect.maxX - rect.minX + 1) * (rect.maxY - rect.minY + 1) : 1;
    if (atZoom < expected) {
      throw new MbtilesError('incomplete-pyramid', `zoom ${z} has ${atZoom} of ${rect ? expected : 'at least 1'} tiles`, { zoom: z, found: atZoom, expected });
    }
  }
  if (tiles.length === 0) throw new MbtilesError('no-tiles', 'no tiles found');
  if (formats.size > 1) throw new MbtilesError('mixed-format', `tiles of different formats: ${[...formats].join(', ')}`);
  // 書く順は z → x → y（同じ並びなら同じ内容のファイルができる）
  tiles.sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y);
  let bounds = range.bounds;
  if (!bounds) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const tile of tiles) {
      if (tile.z !== range.maxZoom) continue;
      minX = Math.min(minX, tile.x); maxX = Math.max(maxX, tile.x);
      minY = Math.min(minY, tile.y); maxY = Math.max(maxY, tile.y);
    }
    bounds = tileRangeToBounds(range.maxZoom, minX, maxX, minY, maxY);
  }
  return { tiles, format: [...formats][0], minZoom: range.minZoom, maxZoom: range.maxZoom, bounds };
}

/** 先頭の byte で、タイルの中身が宣言した形式の画像かを見る（空のファイル・画像でない中身を止める） */
export function tileDataLooksValid(format: MbtilesFormat, data: Uint8Array): boolean {
  const startsWith = (offset: number, bytes: number[]) => bytes.every((b, i) => data[offset + i] === b);
  if (data.length === 0) return false;
  if (format === 'png') return startsWith(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (format === 'jpg') return startsWith(0, [0xff, 0xd8, 0xff]);
  // webp: "RIFF" + 4 byte の大きさ + "WEBP"
  return startsWith(0, [0x52, 0x49, 0x46, 0x46]) && startsWith(8, [0x57, 0x45, 0x42, 0x50]);
}

/** 規格の metadata の bounds・center の数の書き方（小数 7 桁。約 1 cm） */
function num(value: number): string {
  return String(parseFloat(value.toFixed(7)));
}

export interface MbtilesDescriptor {
  /** 必須。地図の名前 */
  name: string;
  /** 必須。出典とライセンスの文（HTML の文字列。洗い済み）。空は許さない（帰属表記を落とさない） */
  attribution: string;
  description?: string;
  /** 規格は baselayer / overlay。古地図は下の地図が透けて見える重ね地図として使うので既定は overlay */
  type?: 'baselayer' | 'overlay';
  /** タイルセットの版（整数） */
  version?: number;
}

/** metadata 表の行（規格の並び）。bounds は「西,南,東,北」、center は「経度,緯度,ズーム」 */
export function buildMetadataRows(pyramid: ScannedPyramid, descriptor: MbtilesDescriptor): Array<[string, string]> {
  const [west, south, east, north] = pyramid.bounds;
  const centerZoom = Math.floor((pyramid.minZoom + pyramid.maxZoom) / 2);
  const rows: Array<[string, string]> = [
    ['name', descriptor.name],
    ['format', pyramid.format],
    ['bounds', [west, south, east, north].map(num).join(',')],
    ['center', [num((west + east) / 2), num((south + north) / 2), String(centerZoom)].join(',')],
    ['minzoom', String(pyramid.minZoom)],
    ['maxzoom', String(pyramid.maxZoom)],
    ['attribution', descriptor.attribution],
    // 説明が無いときは行を作らない（空の説明を書かない）
    ...((descriptor.description ?? '').trim() ? [['description', descriptor.description!.trim()] as [string, string]] : []),
    ['type', descriptor.type ?? 'overlay'],
    ['version', String(descriptor.version ?? 1)],
  ];
  return rows;
}

/** 中断の札（importCancelToken と同じ形）。省略したときは中断しない */
export interface MbtilesCancel {
  readonly interrupted: boolean;
  tryCommit(): boolean;
}

export type MbtilesWriteResult =
  | { result: 'Success'; tileCount: number; minZoom: number; maxZoom: number; format: MbtilesFormat }
  | { result: 'Interrupted' };

export interface WriteMbtilesOptions {
  tileRoot: string;
  outPath: string;
  descriptor: MbtilesDescriptor;
  cancel?: MbtilesCancel;
  /** 書いたタイルの数（transaction ごと）。total は全タイル数 */
  onProgress?: (done: number, total: number) => void;
  batchSize?: number;
  /** 差し替えの失敗（保存先が使用中）のやり直しの待ち時間（ミリ秒）。既定は合計 3.5 秒ほど。試験で短くする */
  renameRetryDelaysMs?: readonly number[];
}

async function removeQuietly(file: string): Promise<void> {
  await fs.promises.rm(file, { force: true }).catch(() => undefined);
}

const DEFAULT_RENAME_RETRY_DELAYS_MS: readonly number[] = [150, 300, 600, 1000, 1500];
/** Windows では、保存先を別のアプリが開いていると差し替えが EPERM・EBUSY・EACCES で失敗する */
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

async function renameWithRetry(from: string, to: string, delays: readonly number[]): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (error: any) {
      if (!BUSY_CODES.has(error?.code)) throw error;
      if (attempt >= delays.length) throw new MbtilesError('target-busy', `cannot replace the output file: ${error.code}`);
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 異常終了で残った作業用のファイル（この書き出しが作る名前の形 `.{名前}.{12 桁の 16 進}.part`・`-journal`）を片付ける。
 * 同じフォルダの別の名前のファイルは触らない
 */
export async function removeStaleWorkFiles(outPath: string): Promise<void> {
  const pattern = new RegExp(`^\\.${escapeRegExp(path.basename(outPath))}\\.[0-9a-f]{12}\\.part(-journal)?$`);
  let names: string[];
  try {
    names = await fs.promises.readdir(path.dirname(outPath));
  } catch { return; }
  for (const name of names) {
    if (pattern.test(name)) await removeQuietly(path.join(path.dirname(outPath), name));
  }
}

export async function writeMbtiles(options: WriteMbtilesOptions): Promise<MbtilesWriteResult> {
  const { tileRoot, outPath, descriptor, cancel, onProgress } = options;
  const batchSize = Math.max(1, options.batchSize ?? MBTILES_BATCH_SIZE);
  if (!descriptor.attribution.trim()) {
    throw new MbtilesError('attribution-missing', 'attribution is required');
  }
  const pyramid = await scanTilePyramid(tileRoot);
  // 作業用の名前は書く先と同じ場所に置く（同じ記憶域の中で差し替えるので、名前の付け替えが一瞬で終わる）
  const workPath = path.join(path.dirname(outPath), `.${path.basename(outPath)}.${randomBytes(6).toString('hex')}.part`);
  await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
  await removeStaleWorkFiles(outPath);

  let db: DatabaseSync | null = null;
  const closeDb = () => { try { db?.close(); } catch { /* 閉じ済み */ } db = null; };
  const cleanUp = async () => {
    closeDb();
    await removeQuietly(workPath);
    await removeQuietly(`${workPath}-journal`);
  };

  try {
    db = new DatabaseSync(workPath);
    db.exec(`PRAGMA application_id = ${MBTILES_APPLICATION_ID}`);
    db.exec(`
      CREATE TABLE metadata (name text, value text);
      CREATE UNIQUE INDEX name ON metadata (name);
      CREATE TABLE tiles (zoom_level integer, tile_column integer, tile_row integer, tile_data blob);
      CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);
    `);
    const insert = db.prepare('INSERT INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)');
    const total = pyramid.tiles.length;
    let done = 0;
    onProgress?.(0, total);
    for (let start = 0; start < total; start += batchSize) {
      if (cancel?.interrupted) { await cleanUp(); return { result: 'Interrupted' }; }
      const batch = pyramid.tiles.slice(start, start + batchSize);
      // まとまりごとに読んでから書く（読みの await を transaction の中に入れない）
      const loaded: Array<[number, number, number, Buffer]> = [];
      for (const tile of batch) {
        const data = await fs.promises.readFile(tile.file);
        if (!tileDataLooksValid(pyramid.format, data)) {
          const coordinate = `${tile.z}/${tile.x}/${tile.y}`;
          throw new MbtilesError('bad-tile', `broken tile (${data.length === 0 ? 'empty file' : 'not a ' + pyramid.format + ' image'}): ${coordinate}`, { tile: coordinate });
        }
        loaded.push([tile.z, tile.x, tmsRow(tile.z, tile.y), data]);
      }
      db.exec('BEGIN');
      try {
        for (const [z, x, row, data] of loaded) insert.run(z, x, row, data);
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* 失敗時の後始末 */ }
        throw error;
      }
      done += batch.length;
      onProgress?.(done, total);
      // 長い書き出しの間も main の他の処理を止めない
      await new Promise((resolve) => setImmediate(resolve));
    }
    const counted = Number((db.prepare('SELECT count(*) AS n FROM tiles').get() as { n: number | bigint }).n);
    if (counted !== total) throw new MbtilesError('count-mismatch', `wrote ${counted} of ${total} tiles`);

    db.exec('BEGIN');
    try {
      const insertMeta = db.prepare('INSERT INTO metadata (name, value) VALUES (?, ?)');
      for (const [name, value] of buildMetadataRows(pyramid, descriptor)) insertMeta.run(name, value);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* 失敗時の後始末 */ }
      throw error;
    }
    closeDb();

    // 確定。中断が先に受理されていたら差し替えず、作業用のファイルを消して終わる
    if (cancel && !cancel.tryCommit()) { await cleanUp(); return { result: 'Interrupted' }; }
    await renameWithRetry(workPath, outPath, options.renameRetryDelaysMs ?? DEFAULT_RENAME_RETRY_DELAYS_MS);
    return { result: 'Success', tileCount: total, minZoom: pyramid.minZoom, maxZoom: pyramid.maxZoom, format: pyramid.format };
  } catch (error) {
    await cleanUp();
    throw error;
  }
}

/** 画面が文を選ぶための、失敗の種類 */
export type MbtilesFailureKind =
  | 'tiles-incomplete'
  | 'tiles-bad-tilejson'
  | 'tiles-invalid'
  | 'tile-broken'
  | 'disk-full'
  | 'not-writable'
  | 'target-busy'
  | 'unknown';

export interface MbtilesFailure {
  kind: MbtilesFailureKind;
  /** 画面の文に入れる値（ズーム・タイルの座標など）。unknown のときは detail に元のメッセージ */
  params: Record<string, string | number>;
  detail: string;
}

/**
 * 書き出しの失敗を、画面が種類ごとの文を出せる形にする。
 * 書けないフォルダ・ディスク不足・保存先が使用中は、OS のエラー（errno）と SQLite のメッセージから見分ける。
 * 見分けられないものは unknown にして、元のメッセージを detail に残す
 */
export function describeMbtilesFailure(error: unknown): MbtilesFailure {
  const e = error as { code?: unknown; message?: unknown; params?: Record<string, string | number> } | null;
  const message = typeof e?.message === 'string' ? e.message : String(error);
  if (error instanceof MbtilesError) {
    switch (error.code) {
      case 'incomplete-pyramid': return { kind: 'tiles-incomplete', params: error.params, detail: message };
      case 'bad-tilejson': return { kind: 'tiles-bad-tilejson', params: {}, detail: message };
      case 'bad-tile': return { kind: 'tile-broken', params: error.params, detail: message };
      case 'mixed-format':
      case 'bad-tile-path':
      case 'count-mismatch': return { kind: 'tiles-invalid', params: { detail: message }, detail: message };
      case 'target-busy': return { kind: 'target-busy', params: {}, detail: message };
      default: break;
    }
  }
  const code = typeof e?.code === 'string' ? e.code : '';
  if (code === 'ENOSPC' || code === 'EDQUOT' || /database or disk is full|no space left|disk quota/i.test(message)) {
    return { kind: 'disk-full', params: {}, detail: message };
  }
  if (code === 'EBUSY') return { kind: 'target-busy', params: {}, detail: message };
  if (['EACCES', 'EPERM', 'EROFS', 'ENOTDIR'].includes(code) || /unable to open database file|readonly database|permission denied|read-only/i.test(message)) {
    return { kind: 'not-writable', params: {}, detail: message };
  }
  return { kind: 'unknown', params: { detail: message }, detail: message };
}
