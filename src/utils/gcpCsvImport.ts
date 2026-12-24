// 対応点（GCP）の CSV の取り込みの、画面に依らない部分（Editor#78）。
// 地図の編集の画面は、ここの関数で「どの形式を読めるか」「列を何に当てるか」「どの行を飛ばすか」を決める。
//
// 読める形:
//  - 文字コード: UTF-8（BOM の有無を問わない）・Shift_JIS（Windows-31J。Excel の CSV の既定）。ファイルから自動で判定する
//  - 区切り: カンマ（,）かタブ。先頭の行から自動で判定する（画面で替えられる）
//  - 見出し: あってもなくてもよい。先頭の行に数が 1 つも無ければ見出しとみなす（画面で替えられる）
//  - 先頭が # の行は注釈の行（QGIS の「#CRS: …」など）として読み飛ばす
//  - 列: 紙の X・紙の Y・地理の X（経度）・地理の Y（緯度）の 4 つ。ほかの列（有効・残差・名前など）は読み飛ばす。
//    見出しから自動で当て（別名は guessMapping を見る）、画面で直せる。見出しが無ければ左から順に 4 つ
//  - 地理の座標系: WGS84 経緯度・球面メルカトル（EPSG:3857）・PROJ 文字列。層の座標系へ変換して取り込む
// 不正な行は、その行だけを飛ばして理由（行番号つき）を返す。取り込み全体は失敗させない。
// 上限: ファイル 5 MiB・データの行 10,000 行（超えたら取り込まない。途中で切って取り込むことはしない）。
import proj4 from 'proj4';
import type { CrsObject } from '@maplat/transform';
import { crsToLonLat, csvGeoCoordToTarget } from './crsProjection.ts';
import { isUsableLonLat } from './gcpClipboard.ts';
import { parseCsvRecords, type PoiCsvEncoding, type PoiCsvRecord } from './poiTableCodec.ts';

export const GCP_CSV_MAX_BYTES = 5 * 1024 * 1024;
export const GCP_CSV_MAX_ROWS = 10_000;
/** 画面に出す見本の行数 */
export const GCP_CSV_PREVIEW_ROWS = 5;
/** 画面の一覧に出す飛ばした行の最大の件数（それより多いときは「ほか N 行」） */
export const GCP_CSV_SKIPPED_LISTED = 50;
/** 取り込んだ後の知らせに出す、飛ばした行の最大の件数 */
export const GCP_CSV_SKIPPED_IN_NOTICE = 5;

/** main のファイル選択（mapedit:pickGcpCsv）の結果。文字コードは main が判定して本文にしてある */
export type GcpCsvPickResult =
  | { result: 'Canceled' }
  | { result: 'Loaded'; fileName: string; text: string; encoding: PoiCsvEncoding }
  | { result: 'Error'; code: 'file-too-large' | 'read-failed' | 'not-text' | 'encoding-unsupported' };

export type GcpCsvDelimiter = ',' | '\t';

export interface GcpCsvTable {
  delimiter: GcpCsvDelimiter;
  /** 注釈の行（# で始まる）を除いた、空でない行 */
  records: PoiCsvRecord[];
  /** 閉じていない引用符があったので、引用符を文字としてそのまま読んだ */
  quotesIgnored: boolean;
}

export type GcpCsvTableResult =
  | { ok: true; table: GcpCsvTable }
  | { ok: false; code: 'csv-empty' }
  | { ok: false; code: 'csv-too-many-rows'; max: number };

/** 先頭の数行で、引用符の外のカンマとタブを数え、多い方を区切りとする（同数・どちらも無ければカンマ） */
export function detectDelimiter(text: string): GcpCsvDelimiter {
  let commas = 0;
  let tabs = 0;
  let inQuotes = false;
  let lines = 0;
  for (let i = 0; i < text.length && lines < 5; i++) {
    const c = text[i];
    if (c === '"') inQuotes = !inQuotes;
    else if (inQuotes) continue;
    else if (c === ',') commas++;
    else if (c === '\t') tabs++;
    else if (c === '\n') lines++;
  }
  return tabs > commas ? '\t' : ',';
}

/** 本文を行と列に分ける。注釈の行は除く。行数の上限を超えたら読まない */
export function readGcpCsvTable(text: string, delimiter?: GcpCsvDelimiter): GcpCsvTableResult {
  const chosen = delimiter ?? detectDelimiter(text);
  let quotesIgnored = false;
  let read = parseCsvRecords(text, { delimiter: chosen });
  if (!read.ok) {
    // 閉じていない引用符は、後ろの行が全部 1 つのセルに飲まれる。引用符を文字として読み直し、読めた行だけでも取り込む
    quotesIgnored = true;
    read = parseCsvRecords(text, { delimiter: chosen, literalQuotes: true });
  }
  if (!read.ok) return { ok: false, code: 'csv-empty' };
  const records = read.records.filter((record) => !record.cells[0]?.trimStart().startsWith('#'));
  if (records.length === 0) return { ok: false, code: 'csv-empty' };
  // 見出しの 1 行ぶんを許す
  if (records.length > GCP_CSV_MAX_ROWS + 1) return { ok: false, code: 'csv-too-many-rows', max: GCP_CSV_MAX_ROWS };
  return { ok: true, table: { delimiter: chosen, records, quotesIgnored } };
}

/** 数として読めるセルだけ数にする（空・文字・NaN・Infinity は null）。全角の数字・符号も読む */
export function parseGcpNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const text = raw.normalize('NFKC').replace(/\u2212/g, '-').trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** 先頭の行に数が 1 つも無ければ見出し */
export function looksLikeHeader(first: readonly string[] | undefined): boolean {
  if (!first || first.length === 0) return false;
  return first.every((cell) => parseGcpNumber(cell) === null);
}

export interface GcpCsvMapping {
  /** 0 起点の列の番号 */
  pixX: number;
  pixY: number;
  geoX: number;
  geoY: number;
}
export type GcpCsvField = keyof GcpCsvMapping;
export const GCP_CSV_FIELDS: readonly GcpCsvField[] = ['pixX', 'pixY', 'geoX', 'geoY'];

const PIXEL_WORD = /pixel|source|src|image|img|画像|紙|ピクセル|画素/;
const PIXEL_WORD_ALL = new RegExp(PIXEL_WORD.source, 'g');

/** 見出し 1 つを、列の役割に分ける。bareX・bareY は「x」「y」だけの見出し（紙か地理かは、ほかの列から決める） */
export function classifyHeader(name: string): GcpCsvField | 'bareX' | 'bareY' | null {
  const n = name.normalize('NFKC').toLowerCase().replace(/[\s_\-.()[\]（）]/g, '');
  if (!n) return null;
  if (PIXEL_WORD.test(n)) {
    const rest = n.replace(PIXEL_WORD_ALL, '');
    if (/x|横|列|col/.test(rest)) return 'pixX';
    if (/y|縦|行|row/.test(rest)) return 'pixY';
    return null;
  }
  if (/lng|lon|経度|easting|east|mapx|geox|東経/.test(n)) return 'geoX';
  if (/lat|緯度|northing|north|mapy|geoy|北緯/.test(n)) return 'geoY';
  if (n === 'x') return 'bareX';
  if (n === 'y') return 'bareY';
  return null;
}

export interface GcpCsvMappingGuess {
  mapping: GcpCsvMapping;
  /** 4 つとも見出しから決まった（false なら、足りない列を左から順に仮に当てた） */
  fromHeader: boolean;
}

/**
 * 列の対応付けの推定。見出しがあれば見出しから（pixel_x・sourceX・画像X・lng・経度・mapX など）、
 * 決まらない列と、見出しが無いときは左から順に当てる（紙の X・紙の Y・地理の X・地理の Y の順）。
 * 「x」「y」だけの見出しは、紙と地理の片方が決まっていればもう片方に当てる。どちらも決まっていなければ紙に当てる
 */
export function guessMapping(header: readonly string[] | null): GcpCsvMappingGuess {
  const found: Partial<GcpCsvMapping> = {};
  let bareX: number | undefined;
  let bareY: number | undefined;
  header?.forEach((name, index) => {
    const role = classifyHeader(name);
    if (role === 'bareX') bareX ??= index;
    else if (role === 'bareY') bareY ??= index;
    else if (role && found[role] === undefined) found[role] = index;
  });
  if (bareX !== undefined && bareY !== undefined) {
    // 紙と地理の片方だけが決まっていれば、もう片方へ。どちらも決まっていなければ（または両方決まっていれば）紙へ
    const geoKnown = found.geoX !== undefined || found.geoY !== undefined;
    const pixelKnown = found.pixX !== undefined || found.pixY !== undefined;
    const target: [GcpCsvField, GcpCsvField] = pixelKnown && !geoKnown ? ['geoX', 'geoY'] : ['pixX', 'pixY'];
    if (found[target[0]] === undefined && found[target[1]] === undefined) {
      found[target[0]] = bareX;
      found[target[1]] = bareY;
    }
  }
  const fromHeader = GCP_CSV_FIELDS.every((field) => found[field] !== undefined);
  const used = new Set(GCP_CSV_FIELDS.flatMap((field) => (found[field] === undefined ? [] : [found[field]!])));
  const mapping = {} as GcpCsvMapping;
  let next = 0;
  for (const field of GCP_CSV_FIELDS) {
    if (found[field] !== undefined) {
      mapping[field] = found[field]!;
      continue;
    }
    while (used.has(next)) next++;
    mapping[field] = next;
    used.add(next);
  }
  return { mapping, fromHeader };
}

/** 列の数（先頭の 200 行の最大。短い行・長い行が混ざっても、画面で選べる列を決めるため） */
export function columnCountOf(records: readonly PoiCsvRecord[]): number {
  let max = 0;
  for (let i = 0; i < records.length && i < 200; i++) max = Math.max(max, records[i].cells.length);
  return max;
}

/** 紙の Y が全部 0 以下（1 つは負）なら、QGIS の形式（紙の Y を負にする）とみなして反転を勧める */
export function suggestReverseY(records: readonly PoiCsvRecord[], hasHeader: boolean, pixY: number): boolean {
  let negative = false;
  for (const record of records.slice(hasHeader ? 1 : 0)) {
    const value = parseGcpNumber(record.cells[pixY]);
    if (value === null) continue;
    if (value > 0) return false;
    if (value < 0) negative = true;
  }
  return negative;
}

/** PROJ 文字列（EPSG:xxxx を含む）として読めるか */
export function isValidProjText(projText: string): boolean {
  if (!projText.trim()) return false;
  try {
    proj4(projText);
    return true;
  } catch {
    return false;
  }
}

export interface GcpCsvSettings {
  hasHeader: boolean;
  mapping: GcpCsvMapping;
  /** 紙の Y の符号を反転する（QGIS の形式は負） */
  reverseY: boolean;
  /** 地理の座標系。経緯度は 'EPSG:4326'、球面メルカトルは 'EPSG:3857' */
  projText: string;
}

export interface GcpCsvTarget {
  /** 取り込み先の層の CRS */
  crs?: CrsObject;
  /** 取り込み先の画像の大きさ。分かっていれば、画像の外の点は飛ばす */
  width?: number;
  height?: number;
}

export type GcpCsvSkipCode = 'too-few-columns' | 'not-a-number' | 'lnglat-range' | 'convert-failed' | 'outside-image';

export interface GcpCsvSkip {
  /** ファイルの行（1 始まり。見出しの行も数える） */
  line: number;
  code: GcpCsvSkipCode;
  /** 問題の列（1 始まり） */
  column?: number;
  /** 問題のセルの文字（長いときは切る） */
  value?: string;
  /** 範囲外の座標を見せるための値（紙の座標・経緯度） */
  x?: number;
  y?: number;
}

export interface GcpCsvRow {
  pixel: [number, number];
  native: [number, number];
  /** 元のファイルの行 */
  line: number;
}

export type GcpCsvRowsResult =
  | { ok: true; rows: GcpCsvRow[]; skipped: GcpCsvSkip[]; dataRows: number }
  | { ok: false; code: 'proj-text-invalid' };

const clip = (text: string): string => (text.length > 20 ? `${text.slice(0, 20)}…` : text);

/**
 * 表の各行を、取り込み先の層の座標の対応点にする。不正な行は飛ばして理由を返す（途中で止めない）。
 * 理由は 1 行に 1 つ（先に見つけたもの）: 列が足りない → 数でない → 経緯度の範囲外 → 変換できない → 画像の外
 */
export function buildGcpRows(table: GcpCsvTable, settings: GcpCsvSettings, target: GcpCsvTarget): GcpCsvRowsResult {
  if (!isValidProjText(settings.projText)) return { ok: false, code: 'proj-text-invalid' };
  const isLonLat = settings.projText.trim().toUpperCase() === 'EPSG:4326';
  const projectToLonLat = (raw: readonly number[]): number[] => proj4(settings.projText, 'EPSG:4326', [raw[0], raw[1]]);
  const { mapping } = settings;
  const rows: GcpCsvRow[] = [];
  const skipped: GcpCsvSkip[] = [];
  const dataRecords = table.records.slice(settings.hasHeader ? 1 : 0);
  const width = Number(target.width);
  const height = Number(target.height);
  for (const record of dataRecords) {
    const skip = (entry: Omit<GcpCsvSkip, 'line'>): void => { skipped.push({ line: record.line, ...entry }); };
    const lastNeeded = Math.max(mapping.pixX, mapping.pixY, mapping.geoX, mapping.geoY);
    if (record.cells.length <= lastNeeded) {
      skip({ code: 'too-few-columns', column: lastNeeded + 1 });
      continue;
    }
    const values: Partial<Record<GcpCsvField, number>> = {};
    let bad: GcpCsvField | null = null;
    for (const field of GCP_CSV_FIELDS) {
      const value = parseGcpNumber(record.cells[mapping[field]]);
      if (value === null) { bad = field; break; }
      values[field] = value;
    }
    if (bad) {
      skip({ code: 'not-a-number', column: mapping[bad] + 1, value: clip(record.cells[mapping[bad]]?.trim() ?? '') });
      continue;
    }
    const pixel: [number, number] = [values.pixX!, settings.reverseY ? -values.pixY! : values.pixY!];
    const raw: [number, number] = [values.geoX!, values.geoY!];
    if (isLonLat && (Math.abs(raw[0]) > 180 || Math.abs(raw[1]) > 90)) {
      skip({ code: 'lnglat-range', x: raw[0], y: raw[1] });
      continue;
    }
    let native: [number, number];
    try {
      native = csvGeoCoordToTarget(raw, target.crs, projectToLonLat);
      if (!isUsableLonLat(crsToLonLat(native, target.crs))) throw new Error('unusable');
    } catch {
      skip({ code: 'convert-failed', x: raw[0], y: raw[1] });
      continue;
    }
    if ((Number.isFinite(width) && width > 0 && (pixel[0] < 0 || pixel[0] > width))
      || (Number.isFinite(height) && height > 0 && (pixel[1] < 0 || pixel[1] > height))) {
      skip({ code: 'outside-image', x: pixel[0], y: pixel[1] });
      continue;
    }
    rows.push({ pixel, native, line: record.line });
  }
  return { ok: true, rows, skipped, dataRows: dataRecords.length };
}
