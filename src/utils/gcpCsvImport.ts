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
//  - 地理の座標系: WGS84 経緯度・球面メルカトル（EPSG:3857）・PROJ 文字列。層の座標系へ変換して取り込む。
//    EPSG:xxxx を名前で書けるのは、EPSG:4326・4269・3857（と 900913・3785）・日本の経緯度（4612・6668）と
//    平面直角座標系 I〜XIX 系（JGD2000: 2443〜2461・JGD2011: 6669〜6687）。小文字の epsg: も読む。
//    それ以外の番号は「この番号は使えません」と断る（PROJ 文字列で書けば使える）。外部の格子（+nadgrids= など）を要するものも断る
// 不正な行は、その行だけを飛ばして理由（行番号つき）を返す。取り込み全体は失敗させない。
// 閉じていない引用符: その行だけを理由つきで飛ばし、ほかの行は読む（行を 1 行ずつ読み直す。引用符の中の改行は、この場合だけ読めない）。
// 上限: ファイル 5 MiB・データの行 10,000 行・列 64 列（超えたら取り込まない。途中で切って取り込むことはしない）。
import proj4 from 'proj4';
import type { CrsObject } from '@maplat/transform';
import { crsToLonLat, csvGeoCoordToTarget } from './crsProjection.ts';
import { isUsableLonLat, spotsOverlap, type GcpOverlapTolerance, type GcpSpot } from './gcpClipboard.ts';
import { parseCsvRecords, type PoiCsvEncoding, type PoiCsvRecord } from './poiTableCodec.ts';

export const GCP_CSV_MAX_BYTES = 5 * 1024 * 1024;
export const GCP_CSV_MAX_ROWS = 10_000;
/** 列の上限。対応点の CSV に 64 列を超える意味は無い（超えるファイルは別のものを選んだとみなして断る） */
export const GCP_CSV_MAX_COLUMNS = 64;
/** 確認の画面の見本の表に描く列の数（それより右は「ほか N 列」。対応付けた列は右でも描く） */
export const GCP_CSV_PREVIEW_COLUMNS = 8;
/** 画面に出す見本の行数 */
export const GCP_CSV_PREVIEW_ROWS = 5;
/** 見本の先頭より後ろにある、取り込めない行を例として足す行数（印と理由を見せるため） */
export const GCP_CSV_PREVIEW_SKIPPED_ROWS = 3;
/** 画面の一覧に出す飛ばした行の最大の件数（それより多いときは「ほか N 行」） */
export const GCP_CSV_SKIPPED_LISTED = 50;
/** 取り込んだ後の知らせに出す、飛ばした行の最大の件数 */
export const GCP_CSV_SKIPPED_IN_NOTICE = 5;

/** main のファイル選択（mapedit:pickGcpCsv）の結果。文字コードは main が判定して本文にしてある */
export type GcpCsvPickResult =
  | { result: 'Canceled' }
  | { result: 'Loaded'; fileName: string; text: string; encoding: PoiCsvEncoding; /** 読んだままのバイト列。文字コードを画面で選び直すときに読み直す */ bytes: Uint8Array }
  | { result: 'Error'; code: 'file-too-large' | 'read-failed' | 'not-text' | 'encoding-unsupported' };

export type GcpCsvDelimiter = ',' | '\t';

export interface GcpCsvTable {
  delimiter: GcpCsvDelimiter;
  /** 注釈の行（# で始まる）を除いた、空でない行 */
  records: PoiCsvRecord[];
  /** 閉じていない引用符のある行（ファイルの行番号）。その行は飛ばす */
  unclosedQuoteLines: number[];
}

export type GcpCsvTableResult =
  | { ok: true; table: GcpCsvTable }
  | { ok: false; code: 'csv-empty' }
  | { ok: false; code: 'csv-too-many-rows'; max: number }
  | { ok: false; code: 'csv-too-many-columns'; max: number };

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

/** 閉じていない引用符のある行の印（セルは持たない。取り込みでは理由つきで飛ばす） */
const UNCLOSED_QUOTE_CELL = '\u0000unclosed-quote';
export const isUnclosedQuoteRecord = (record: PoiCsvRecord): boolean => record.cells.length === 1 && record.cells[0] === UNCLOSED_QUOTE_CELL;

/** 行を 1 行ずつ読む。引用符が閉じていない行だけを印にして、ほかの行は読む */
function parseLineByLine(text: string, delimiter: GcpCsvDelimiter): { records: PoiCsvRecord[]; unclosedQuoteLines: number[] } {
  const records: PoiCsvRecord[] = [];
  const unclosedQuoteLines: number[] = [];
  text.split(/\r\n|\r|\n/).forEach((lineText, index) => {
    const line = index + 1;
    const read = parseCsvRecords(lineText, { delimiter });
    if (!read.ok) {
      unclosedQuoteLines.push(line);
      records.push({ cells: [UNCLOSED_QUOTE_CELL], line });
      return;
    }
    for (const record of read.records) records.push({ cells: record.cells, line });
  });
  return { records, unclosedQuoteLines };
}

/** 本文を行と列に分ける。注釈の行は除く。行数・列数の上限を超えたら読まない */
export function readGcpCsvTable(text: string, delimiter?: GcpCsvDelimiter): GcpCsvTableResult {
  const chosen = delimiter ?? detectDelimiter(text);
  let unclosedQuoteLines: number[] = [];
  let parsed: PoiCsvRecord[];
  const read = parseCsvRecords(text, { delimiter: chosen });
  if (read.ok) {
    parsed = read.records;
  } else {
    // 閉じていない引用符は、後ろの行が全部 1 つのセルに飲まれる。行ごとに読み直し、閉じていない行だけを飛ばす
    const lines = parseLineByLine(text, chosen);
    parsed = lines.records;
    unclosedQuoteLines = lines.unclosedQuoteLines;
  }
  const records = parsed.filter((record) => !record.cells[0]?.trimStart().startsWith('#'));
  if (records.length === 0) return { ok: false, code: 'csv-empty' };
  // 見出しの 1 行ぶんを許す
  if (records.length > GCP_CSV_MAX_ROWS + 1) return { ok: false, code: 'csv-too-many-rows', max: GCP_CSV_MAX_ROWS };
  for (const record of records) {
    if (record.cells.length > GCP_CSV_MAX_COLUMNS) return { ok: false, code: 'csv-too-many-columns', max: GCP_CSV_MAX_COLUMNS };
  }
  return { ok: true, table: { delimiter: chosen, records, unclosedQuoteLines } };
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
export function classifyHeader(name: string): GcpCsvField | 'bareX' | 'bareY' | 'bareLine' | null {
  const n = name.normalize('NFKC').toLowerCase().replace(/[\s_\-.()[\]（）]/g, '');
  if (!n) return null;
  // 短い名前（GDAL の pixel,line・表計算の col,row・px,py）。「line」は pixel の相棒のときだけ使う（guessMapping）
  if (n === 'pixel' || n === 'px' || n === 'col' || n === 'column') return 'pixX';
  if (n === 'py' || n === 'row') return 'pixY';
  if (n === 'line') return 'bareLine';
  if (n === 'x座標' || n === 'xcoord' || n === 'xcoordinate') return 'bareX';
  if (n === 'y座標' || n === 'ycoord' || n === 'ycoordinate') return 'bareY';
  if (PIXEL_WORD.test(n)) {
    const rest = n.replace(PIXEL_WORD_ALL, '');
    if (/x|横|列|col/.test(rest)) return 'pixX';
    if (/y|縦|行|row/.test(rest)) return 'pixY';
    return null;
  }
  if (/lng|lon|経度|easting|east|mapx|xmap|geox|xgeo|東経/.test(n)) return 'geoX';
  if (/lat|緯度|northing|north|mapy|ymap|geoy|ygeo|北緯/.test(n)) return 'geoY';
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
 * 「x」「y」だけの見出し（X座標・Y座標 も）は、紙と地理の片方が決まっていればもう片方に当てる。どちらも決まっていなければ紙に当て、
 * 地理は残りの列を左から順に仮に当てる
 */
export function guessMapping(header: readonly string[] | null): GcpCsvMappingGuess {
  const found: Partial<GcpCsvMapping> = {};
  let bareX: number | undefined;
  let bareY: number | undefined;
  let bareLine: number | undefined;
  header?.forEach((name, index) => {
    const role = classifyHeader(name);
    if (role === 'bareX') bareX ??= index;
    else if (role === 'bareY') bareY ??= index;
    else if (role === 'bareLine') bareLine ??= index;
    else if (role && found[role] === undefined) found[role] = index;
  });
  // GDAL の「pixel,line」: line は pixel（紙の X）と一緒にあるときだけ紙の Y
  if (found.pixX !== undefined && found.pixY === undefined && bareLine !== undefined) found.pixY = bareLine;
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

/** 列の数（先頭の 200 行の最大。短い行・長い行が混ざっても、画面で選べる列を決めるため。列の上限を超えない） */
export function columnCountOf(records: readonly PoiCsvRecord[]): number {
  let max = 0;
  for (let i = 0; i < records.length && i < 200; i++) max = Math.max(max, records[i].cells.length);
  return Math.min(max, GCP_CSV_MAX_COLUMNS);
}

/** 紙の Y が全部 0 以下（1 つは負）なら、QGIS の形式（紙の Y を負にする）とみなして反転を勧める */
export function suggestReverseY(records: readonly PoiCsvRecord[], hasHeader: boolean, pixY: number): boolean {
  let negative = false;
  for (const record of records.slice(hasHeader ? 1 : 0)) {
    if (isUnclosedQuoteRecord(record)) continue;
    const value = parseGcpNumber(record.cells[pixY]);
    if (value === null) continue;
    if (value > 0) return false;
    if (value < 0) negative = true;
  }
  return negative;
}

/** 日本の平面直角座標系 I〜XIX 系の原点（緯度・経度）。k=0.9999・GRS80 */
const JP_PLANE_ORIGIN: ReadonlyArray<readonly [number, number]> = [
  [33, 129.5], [33, 131], [36, 132 + 10 / 60], [33, 133.5], [36, 134 + 20 / 60], [36, 136], [36, 137 + 10 / 60],
  [36, 138.5], [36, 139 + 50 / 60], [40, 140 + 50 / 60], [44, 140.25], [44, 142.25], [44, 144.25], [26, 142], [26, 127.5],
  [26, 124], [26, 131], [20, 136], [26, 154],
];
const LONGLAT_GRS80 = '+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs';
/**
 * 名前（EPSG:xxxx）で書ける番号の表。resolveGcpProj が受ける番号と、画面の「使える番号」の一覧は、この表から作る
 * （一覧を手書きで二重に持たない）。
 */
/** WGS84・NAD83 の経緯度（proj4 が名前のまま読める） */
export const GCP_CSV_EPSG_LONLAT_CODES: readonly number[] = [4326, 4269];
/** 球面メルカトル（900913・3785 は 3857 の古い呼び名） */
export const GCP_CSV_EPSG_MERCATOR_CODES: readonly number[] = [3857, 900913, 3785];
/** 日本の経緯度（JGD2000・JGD2011） */
export const GCP_CSV_EPSG_JP_LONLAT_CODES: readonly number[] = [4612, 6668];
/** 日本の平面直角座標系 I〜XIX 系の番号の範囲（JGD2000・JGD2011）。範囲の中で最初の番号が I 系 */
export const GCP_CSV_EPSG_JP_PLANE_RANGES: ReadonlyArray<readonly [number, number]> = [[2443, 2461], [6669, 6687]];

/** 画面に出す「使える番号」。named は 1 つずつ、plane は範囲（2443–2461 の形） */
export function gcpCsvEpsgListText(): { named: string; plane: string } {
  return {
    named: [...GCP_CSV_EPSG_LONLAT_CODES, ...GCP_CSV_EPSG_MERCATOR_CODES, ...GCP_CSV_EPSG_JP_LONLAT_CODES].join(', '),
    plane: GCP_CSV_EPSG_JP_PLANE_RANGES.map(([from, to]) => `${from}–${to}`).join(', '),
  };
}

/** 名前で受ける EPSG の番号 → proj4 が読める定義（名前のままで読めるものは名前、ほかは PROJ 文字列）と、経緯度か */
function epsgDefinition(code: number): { def: string; lonLat: boolean } | null {
  if (GCP_CSV_EPSG_LONLAT_CODES.includes(code)) return { def: `EPSG:${code}`, lonLat: true };
  if (GCP_CSV_EPSG_MERCATOR_CODES.includes(code)) return { def: 'EPSG:3857', lonLat: false };
  if (GCP_CSV_EPSG_JP_LONLAT_CODES.includes(code)) return { def: LONGLAT_GRS80, lonLat: true };
  const range = GCP_CSV_EPSG_JP_PLANE_RANGES.find(([from, to]) => code >= from && code <= to);
  if (!range) return null;
  const [lat0, lon0] = JP_PLANE_ORIGIN[code - range[0]];
  return { def: `+proj=tmerc +lat_0=${lat0} +lon_0=${lon0} +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs`, lonLat: false };
}

export type GcpCsvProjProblem = 'invalid' | 'epsg-unsupported' | 'grid-unsupported';
export type GcpCsvProjResult = { ok: true; def: string; lonLat: boolean } | { ok: false; problem: GcpCsvProjProblem };

/** 地理の座標系の文字を、proj4 で使える定義にする。EPSG:xxxx は上の番号だけ。外部の格子を要するものは断る */
export function resolveGcpProj(projText: string): GcpCsvProjResult {
  const text = projText.trim();
  if (!text) return { ok: false, problem: 'invalid' };
  const epsg = /^epsg\s*:\s*(\d+)$/i.exec(text);
  if (epsg) {
    const found = epsgDefinition(Number(epsg[1]));
    return found ? { ok: true, ...found } : { ok: false, problem: 'epsg-unsupported' };
  }
  const grid = /\+(?:nadgrids|geoidgrids)\s*=\s*(\S*)/i.exec(text);
  if (grid && grid[1].replace(/^@/, '').toLowerCase() !== 'null') return { ok: false, problem: 'grid-unsupported' };
  try {
    proj4(text);
  } catch {
    return { ok: false, problem: 'invalid' };
  }
  const lonLat = /\+proj\s*=\s*longlat\b/i.test(text) || /^(wgs\s*84|wgs\s*1984)$/i.test(text);
  return { ok: true, def: text, lonLat };
}

/** PROJ 文字列（名前で書ける EPSG:xxxx を含む）として使えるか */
export function isValidProjText(projText: string): boolean {
  return resolveGcpProj(projText).ok;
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

export type GcpCsvSkipCode = 'too-few-columns' | 'not-a-number' | 'lnglat-range' | 'lnglat-swapped' | 'lat-mercator-range' | 'convert-failed' | 'outside-image' | 'unclosed-quote'
  | 'same-as-existing' | 'same-in-file';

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
  /** 同じ位置の相手。same-as-existing は今の対応点の番号（1 始まり）、same-in-file は先にある行（ファイルの行） */
  sameAs?: number;
}

export interface GcpCsvRow {
  pixel: [number, number];
  native: [number, number];
  /** 元のファイルの行 */
  line: number;
}

export type GcpCsvRowsResult =
  | { ok: true; rows: GcpCsvRow[]; skipped: GcpCsvSkip[]; dataRows: number }
  | { ok: false; code: 'proj-text-invalid' | 'proj-epsg-unsupported' | 'proj-grid-unsupported' };

/** 球面メルカトルで表せる緯度（約 85.05 度）。isUsableLonLat と同じ値 */
const MERCATOR_MAX_LAT = 85.0511288;
const clip = (text: string): string => (text.length > 20 ? `${text.slice(0, 20)}…` : text);

/**
 * 表の各行を、取り込み先の層の座標の対応点にする。不正な行は飛ばして理由を返す（途中で止めない）。
 * 理由は 1 行に 1 つ（先に見つけたもの）: 引用符が閉じていない → 列が足りない → 数でない → 経緯度の範囲外（経度と緯度が逆のようなら、その理由）
 * → 緯度が球面メルカトルの範囲外 → 変換できない → 画像の外
 */
export function buildGcpRows(table: GcpCsvTable, settings: GcpCsvSettings, target: GcpCsvTarget): GcpCsvRowsResult {
  const proj = resolveGcpProj(settings.projText);
  if (!proj.ok) return { ok: false, code: proj.problem === 'epsg-unsupported' ? 'proj-epsg-unsupported' : proj.problem === 'grid-unsupported' ? 'proj-grid-unsupported' : 'proj-text-invalid' };
  const isLonLat = proj.lonLat;
  const projectToLonLat = (raw: readonly number[]): number[] => proj4(proj.def, 'EPSG:4326', [raw[0], raw[1]]);
  const { mapping } = settings;
  const rows: GcpCsvRow[] = [];
  const skipped: GcpCsvSkip[] = [];
  const dataRecords = table.records.slice(settings.hasHeader ? 1 : 0);
  const width = Number(target.width);
  const height = Number(target.height);
  for (const record of dataRecords) {
    const skip = (entry: Omit<GcpCsvSkip, 'line'>): void => { skipped.push({ line: record.line, ...entry }); };
    if (isUnclosedQuoteRecord(record)) {
      skip({ code: 'unclosed-quote' });
      continue;
    }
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
      // 経度と緯度を入れ替えれば範囲に入る（緯度の列に経度が入っている）ときは、その理由を出す
      const swapped = Math.abs(raw[0]) <= 90 && Math.abs(raw[1]) <= 180;
      skip({ code: swapped ? 'lnglat-swapped' : 'lnglat-range', x: raw[0], y: raw[1] });
      continue;
    }
    let native: [number, number];
    try {
      const lonLat = projectToLonLat(raw);
      if (Number.isFinite(lonLat[0]) && Number.isFinite(lonLat[1]) && Math.abs(lonLat[0]) <= 180 && Math.abs(lonLat[1]) > MERCATOR_MAX_LAT && Math.abs(lonLat[1]) <= 90) {
        skip({ code: 'lat-mercator-range', x: raw[0], y: raw[1] });
        continue;
      }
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

// ---------------------------------------------------------------------------
// 同じ位置の行（今の対応点・ファイルの中）
// ---------------------------------------------------------------------------
// 判定は、貼り付けの重なりの判定（gcpClipboard.ts の spotsOverlap）と同じ実装を使う（紙の座標が重なる、または地理の座標が重なる）。
// 許容は貼り付けと違い、画面の拡大に依らない決まった値（GCP_CSV_SAME_POSITION_TOLERANCE）にする。貼り付けは「画面で重なって見えない」ことが
// 目的なので画面の 2px を許容にするが、CSV では、遠くから眺めた地図（日本全体など）で、間隔の近い別々の点を「同じ位置」と数えてしまい、
// 既定で飛ばしてしまうため。
// ファイルの中で同じ位置が重なる行は、先にある行を残し、後ろの行を重なりとする（今の対応点との重なりを先に見る）。
// 重なりは「行の数」で数える。飛ばすかどうかは画面の選択（既定は飛ばす）。

/** CSV の行が「同じ位置」とみなす許容。紙は画像の 0.5px（貼り付けの許容の下限と同じ）、地理はウェブメルカトルの 0.5 m（小数 6 桁の経緯度の丸めより細かい） */
export const GCP_CSV_SAME_POSITION_TOLERANCE: GcpOverlapTolerance = { pixel: 0.5, geo: 0.5 };

export interface GcpCsvOverlapContext {
  /** 今の対応点（番号の順。今の対応点との重なりを見ないときは空） */
  existing: readonly GcpSpot[];
  tolerance: GcpOverlapTolerance;
  /** 層の座標 → 地理の座標（ウェブメルカトル）。求められなければ null（その行は紙の座標だけで見る） */
  toGeo: (native: readonly [number, number]) => readonly [number, number] | null;
}

export interface GcpCsvOverlap {
  /** 重なる行（ファイルの行） */
  line: number;
  kind: 'existing' | 'file';
  /** existing: 今の対応点の番号（1 始まり）。file: 先にある同じ位置の行（ファイルの行） */
  with: number;
}

/** 近い点の探索を速くするための格子（紙と地理の座標ごと）。重なりの最終判定は spotsOverlap */
class SpotGrid {
  private readonly pixel = new Map<string, number[]>();
  private readonly geo = new Map<string, number[]>();
  private readonly spots: GcpSpot[] = [];
  private readonly tolerance: GcpOverlapTolerance;
  constructor(tolerance: GcpOverlapTolerance) {
    this.tolerance = tolerance;
  }
  private static cell(value: number, size: number): number {
    return Math.floor(value / size);
  }
  private static size(tolerance: number): number {
    return Math.max(tolerance, 1e-9);
  }
  private key(table: 'pixel' | 'geo', point: readonly [number, number]): string {
    const size = SpotGrid.size(table === 'pixel' ? this.tolerance.pixel : this.tolerance.geo);
    return `${SpotGrid.cell(point[0], size)},${SpotGrid.cell(point[1], size)}`;
  }
  /** 点のある格子と、その周りの 8 つ（許容の範囲に届く格子） */
  private keys(table: 'pixel' | 'geo', point: readonly [number, number]): string[] {
    const size = SpotGrid.size(table === 'pixel' ? this.tolerance.pixel : this.tolerance.geo);
    const cx = SpotGrid.cell(point[0], size);
    const cy = SpotGrid.cell(point[1], size);
    const keys: string[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) keys.push(`${cx + dx},${cy + dy}`);
    return keys;
  }
  private static push(table: Map<string, number[]>, key: string, id: number): void {
    const list = table.get(key);
    if (list) list.push(id);
    else table.set(key, [id]);
  }
  add(spot: GcpSpot): number {
    const id = this.spots.length;
    this.spots.push(spot);
    const pixelKey = this.key('pixel', spot.pixel);
    SpotGrid.push(this.pixel, pixelKey, id);
    if (spot.geo) SpotGrid.push(this.geo, this.key('geo', spot.geo), id);
    return id;
  }
  /** spot と同じ位置の、いちばん先に入れた点の番号（無ければ -1） */
  find(spot: GcpSpot): number {
    let best = -1;
    const consider = (ids: number[] | undefined) => {
      for (const id of ids ?? []) {
        if (best !== -1 && id >= best) break; // 番号の昇順に入っているので、これより後ろは先の点より遅い
        if (spotsOverlap(spot, this.spots[id], this.tolerance)) { best = id; break; }
      }
    };
    for (const key of this.keys('pixel', spot.pixel)) consider(this.pixel.get(key));
    if (spot.geo) for (const key of this.keys('geo', spot.geo)) consider(this.geo.get(key));
    return best;
  }
}

/** 取り込める行のうち、今の対応点か、先にある行と同じ位置のもの（行の順） */
export function findOverlappingRows(rows: readonly GcpCsvRow[], context: GcpCsvOverlapContext): GcpCsvOverlap[] {
  const existing = new SpotGrid(context.tolerance);
  for (const spot of context.existing) existing.add(spot);
  const earlier = new SpotGrid(context.tolerance);
  const lines: number[] = [];
  const overlaps: GcpCsvOverlap[] = [];
  for (const row of rows) {
    const geo = context.toGeo(row.native);
    const spot: GcpSpot = { pixel: row.pixel, geo: geo ? [geo[0], geo[1]] : null };
    const inExisting = existing.find(spot);
    if (inExisting >= 0) {
      overlaps.push({ line: row.line, kind: 'existing', with: inExisting + 1 });
    } else {
      const inFile = earlier.find(spot);
      if (inFile >= 0) overlaps.push({ line: row.line, kind: 'file', with: lines[inFile] });
    }
    earlier.add(spot);
    lines.push(row.line);
  }
  return overlaps;
}

/** 重なる行を取り除いた行と、その理由（飛ばした行として一覧・知らせに出す形）を返す */
export function dropOverlappingRows(rows: readonly GcpCsvRow[], overlaps: readonly GcpCsvOverlap[]): { rows: GcpCsvRow[]; skipped: GcpCsvSkip[] } {
  const dropped = new Map(overlaps.map((overlap) => [overlap.line, overlap]));
  return {
    rows: rows.filter((row) => !dropped.has(row.line)),
    skipped: overlaps.map((overlap): GcpCsvSkip => ({
      line: overlap.line,
      code: overlap.kind === 'existing' ? 'same-as-existing' : 'same-in-file',
      sameAs: overlap.with,
    })),
  };
}
