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
//   - 書く先と同じ場所の作業用の名前（隠しファイル）に書き、完成したときだけ本来の名前へ差し替える。
//     途中で止めた・失敗したときは作業用のファイルを消し、何も残さない。置き場に前から同じ名前があっても、完成するまで触らない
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

/** 'MPBX'。MBTiles 1.4 が定めた application_id（1.3 のファイルにも付けてよい） */
export const MBTILES_APPLICATION_ID = 0x4d504258;
const MERC_MAX = 20037508.342789244;
/** 数百枚ごとに transaction を切る */
export const MBTILES_BATCH_SIZE = 200;

export type MbtilesFormat = 'png' | 'jpg' | 'webp';
const FORMAT_OF_EXTENSION: Record<string, MbtilesFormat> = { png: 'png', jpg: 'jpg', jpeg: 'jpg', webp: 'webp' };

export type MbtilesErrorCode = 'no-tiles' | 'mixed-format' | 'bad-tile-path' | 'attribution-missing' | 'count-mismatch';
export class MbtilesError extends Error {
  constructor(public readonly code: MbtilesErrorCode, message: string) {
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

export interface ScannedTile { z: number; x: number; y: number; file: string }
export interface ScannedPyramid {
  tiles: ScannedTile[];
  format: MbtilesFormat;
  minZoom: number;
  maxZoom: number;
  /** 最大ズームのタイル範囲から導いた bounds [西, 南, 東, 北] */
  bounds: Bbox;
}

function isNonNegativeInteger(text: string): boolean {
  return /^(0|[1-9][0-9]*)$/.test(text);
}

/**
 * タイルの置き場（{z}/{x}/{y}.{拡張子}）を走査して、タイルの一覧とズームの範囲・形式・範囲を返す。
 * 置き場の直下の tilejson.json など、{z}/{x}/{y} の形でないものは無視する。
 * 範囲外の x / y・形式の混在は、規格どおりのファイルを作れないので止める。
 */
export async function scanTilePyramid(tileRoot: string): Promise<ScannedPyramid> {
  const tiles: ScannedTile[] = [];
  const formats = new Set<MbtilesFormat>();
  let zDirs: fs.Dirent[];
  try {
    zDirs = await fs.promises.readdir(tileRoot, { withFileTypes: true });
  } catch {
    throw new MbtilesError('no-tiles', 'tile folder is missing');
  }
  for (const zDir of zDirs) {
    if (!zDir.isDirectory() || !isNonNegativeInteger(zDir.name)) continue;
    const z = Number(zDir.name);
    if (z > 30) throw new MbtilesError('bad-tile-path', `zoom level out of range: ${z}`);
    const limit = Math.pow(2, z);
    const zPath = path.join(tileRoot, zDir.name);
    for (const xDir of await fs.promises.readdir(zPath, { withFileTypes: true })) {
      if (!xDir.isDirectory() || !isNonNegativeInteger(xDir.name)) continue;
      const x = Number(xDir.name);
      if (x >= limit) throw new MbtilesError('bad-tile-path', `tile x out of range: ${z}/${x}`);
      const xPath = path.join(zPath, xDir.name);
      for (const entry of await fs.promises.readdir(xPath, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const match = /^(0|[1-9][0-9]*)\.([A-Za-z0-9]+)$/.exec(entry.name);
        if (!match) continue;
        const format = FORMAT_OF_EXTENSION[match[2].toLowerCase()];
        if (!format) continue;
        const y = Number(match[1]);
        if (y >= limit) throw new MbtilesError('bad-tile-path', `tile y out of range: ${z}/${x}/${y}`);
        formats.add(format);
        tiles.push({ z, x, y, file: path.join(xPath, entry.name) });
      }
    }
  }
  if (tiles.length === 0) throw new MbtilesError('no-tiles', 'no tiles found');
  if (formats.size > 1) throw new MbtilesError('mixed-format', `tiles of different formats: ${[...formats].join(', ')}`);
  // 書く順は z → x → y（同じ並びなら同じ内容のファイルができる）
  tiles.sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y);
  const minZoom = tiles[0].z;
  const maxZoom = tiles[tiles.length - 1].z;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const tile of tiles) {
    if (tile.z !== maxZoom) continue;
    minX = Math.min(minX, tile.x); maxX = Math.max(maxX, tile.x);
    minY = Math.min(minY, tile.y); maxY = Math.max(maxY, tile.y);
  }
  return { tiles, format: [...formats][0], minZoom, maxZoom, bounds: tileRangeToBounds(maxZoom, minX, maxX, minY, maxY) };
}

/** 規格の metadata の bounds・center の数の書き方（小数 7 桁。約 1 cm） */
function num(value: number): string {
  return String(parseFloat(value.toFixed(7)));
}

export interface MbtilesDescriptor {
  /** 必須。地図の名前 */
  name: string;
  /** 必須。出典とライセンスの文。空は許さない（帰属表記を落とさない） */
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
    ['description', descriptor.description ?? ''],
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
}

async function removeQuietly(file: string): Promise<void> {
  await fs.promises.rm(file, { force: true }).catch(() => undefined);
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
        loaded.push([tile.z, tile.x, tmsRow(tile.z, tile.y), await fs.promises.readFile(tile.file)]);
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
    await fs.promises.rename(workPath, outPath);
    return { result: 'Success', tileCount: total, minZoom: pyramid.minZoom, maxZoom: pyramid.maxZoom, format: pyramid.format };
  } catch (error) {
    await cleanUp();
    throw error;
  }
}
