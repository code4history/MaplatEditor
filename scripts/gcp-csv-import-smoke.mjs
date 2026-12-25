// 対応点（GCP）の CSV の取り込みの、画面に依らない部分の固定（Editor#78）。
//   1. 文字コード（UTF-8・BOM 付き・Shift_JIS）と区切り（カンマ・タブ）の判定
//   2. 見出しの別名（pixel_x・sourceX・画像X・経度・mapX など）と、列の入れ替え・見出し無しからの列の対応付けの推定
//   3. 不正な行は、その行だけを飛ばして行番号と理由を返す（取り込み全体は失敗しない）
//   4. 上限（行数）・空・閉じていない引用符・注釈の行
import assert from 'node:assert/strict';
import { test } from 'node:test';

const csv = await import('../src/utils/gcpCsvImport.ts');
const { decodePoiCsvBytes } = await import('../src/utils/poiTableCodec.ts');

const TAB = String.fromCharCode(9);
const tsv = (...rows) => rows.map((row) => row.join(TAB)).join('\n') + '\n';
const tableOf = (text, delimiter) => {
  const read = csv.readGcpCsvTable(text, delimiter);
  assert.equal(read.ok, true, JSON.stringify(read));
  return read.table;
};
const settings = (table, extra = {}) => {
  const hasHeader = csv.looksLikeHeader(table.records[0].cells);
  const guessed = csv.guessMapping(hasHeader ? table.records[0].cells : null);
  return { hasHeader, mapping: guessed.mapping, reverseY: false, projText: 'EPSG:4326', ...extra };
};
const build = (table, s, target = { width: 1000, height: 800 }) => {
  const built = csv.buildGcpRows(table, s, target);
  assert.equal(built.ok, true);
  return built;
};

test('文字コード: UTF-8・BOM 付き・Shift_JIS を読む。UTF-16 とバイナリは読まない', () => {
  const utf8 = Buffer.from('経度,緯度,x,y\n139.7,35.6,10,20\n');
  assert.deepEqual(decodePoiCsvBytes(new Uint8Array(utf8)), { ok: true, text: utf8.toString('utf8'), encoding: 'utf-8' });
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8]);
  const decodedBom = decodePoiCsvBytes(new Uint8Array(bom));
  assert.equal(decodedBom.ok && decodedBom.encoding, 'utf-8-bom');
  assert.equal(decodedBom.ok && decodedBom.text, utf8.toString('utf8'));
  // 「経度,緯度」の Shift_JIS
  const sjis = Buffer.concat([Buffer.from('8c6f93782c88dc9378', 'hex'), Buffer.from(',x,y\n139.7,35.6,10,20\n')]);
  const decodedSjis = decodePoiCsvBytes(new Uint8Array(sjis));
  assert.equal(decodedSjis.ok && decodedSjis.encoding, 'shift_jis');
  assert.equal(decodedSjis.ok && decodedSjis.text.startsWith('経度,緯度,x,y'), true);
  assert.equal(decodePoiCsvBytes(Uint8Array.of(0xff, 0xfe, 0x41, 0x00)).ok, false);
  assert.equal(decodePoiCsvBytes(Uint8Array.of(0x41, 0x00, 0x42)).ok, false);
});

test('区切り: タブとカンマを先頭の数行で判定する。引用符の中の区切りは数えない', () => {
  assert.equal(csv.detectDelimiter(tsv(['a', 'b', 'c'], ['1', '2', '3'])), TAB);
  assert.equal(csv.detectDelimiter('a,b,c\n1,2,3\n'), ',');
  assert.equal(csv.detectDelimiter(tsv(['"a,b,c,d"', 'x'], ['"1,2,3"', 'y'])), TAB);
  assert.equal(csv.detectDelimiter('12345\n'), ',');
  const table = tableOf(tsv(['x', 'y', 'lng', 'lat'], ['10', '20', '139.7', '35.6']));
  assert.equal(table.delimiter, TAB);
  assert.deepEqual(table.records[1].cells, ['10', '20', '139.7', '35.6']);
});

test('見出しの別名から列を当てる', () => {
  const guess = (header) => csv.guessMapping(header.split(','));
  assert.deepEqual(guess('pixel_x,pixel_y,lng,lat'), { mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, fromHeader: true });
  // 列の入れ替え
  assert.deepEqual(guess('latitude,longitude,Pixel Y,Pixel X'), { mapping: { pixX: 3, pixY: 2, geoX: 1, geoY: 0 }, fromHeader: true });
  // QGIS 3 の GCP 点ファイル。余分な列は使わない
  assert.deepEqual(guess('mapX,mapY,sourceX,sourceY,enable,dX,dY,residual'), { mapping: { pixX: 2, pixY: 3, geoX: 0, geoY: 1 }, fromHeader: true });
  assert.deepEqual(guess('名前,画像X,画像Y,経度,緯度'), { mapping: { pixX: 1, pixY: 2, geoX: 3, geoY: 4 }, fromHeader: true });
  // 「x」「y」だけの見出しは、紙と地理の片方が決まっていればもう片方
  assert.deepEqual(guess('x,y,lng,lat'), { mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, fromHeader: true });
  assert.deepEqual(guess('lng,lat,x,y'), { mapping: { pixX: 2, pixY: 3, geoX: 0, geoY: 1 }, fromHeader: true });
  assert.deepEqual(guess('pixel_x,pixel_y,x,y'), { mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, fromHeader: true });
  // 決まらなければ左から順に仮に当てる（fromHeader は false）
  assert.deepEqual(csv.guessMapping(['a', 'b', 'c', 'd']), { mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, fromHeader: false });
  assert.deepEqual(csv.guessMapping(null), { mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, fromHeader: false });
  // 一部だけ決まるときは、決まった列を避けて当てる
  assert.deepEqual(csv.guessMapping(['緯度', 'a', 'b', 'c']).mapping, { pixX: 1, pixY: 2, geoX: 3, geoY: 0 });
});

test('見出しの有無は、先頭の行に数があるかで決める', () => {
  assert.equal(csv.looksLikeHeader(['x', 'y', 'lng', 'lat']), true);
  assert.equal(csv.looksLikeHeader(['10', '20', '139.7', '35.6']), false);
  assert.equal(csv.looksLikeHeader(['x', '20', '139.7', '35.6']), false);
});

test('正しい行は取り込み、紙の Y の反転・メルカトルの座標・全角の数字を読む', () => {
  const table = tableOf('pixel_x,pixel_y,lng,lat\n100,200,139.7,35.6\n300.5,400.25,139.75,35.65\n');
  const built = build(table, settings(table));
  assert.equal(built.rows.length, 2);
  assert.deepEqual(built.skipped, []);
  assert.deepEqual(built.rows[0].pixel, [100, 200]);
  assert.equal(built.rows[1].line, 3);
  // 経緯度（EPSG:4326）と球面メルカトル（EPSG:3857）の同じ点は、同じ座標になる
  const merc = tableOf('100,200,15551332.863820316,4245720.660441585\n');
  const fromMerc = build(merc, settings(merc, { projText: 'EPSG:3857' }));
  assert.ok(Math.abs(fromMerc.rows[0].native[0] - built.rows[0].native[0]) < 1e-6);
  assert.ok(Math.abs(fromMerc.rows[0].native[1] - built.rows[0].native[1]) < 1e-6);
  // QGIS の形式（紙の Y が負）
  const qgis = tableOf('mapX,mapY,sourceX,sourceY,enable\n139.7,35.6,100,-200,1\n');
  assert.equal(csv.suggestReverseY(qgis.records, true, 3), true);
  assert.equal(csv.suggestReverseY(table.records, true, 1), false);
  const flipped = build(qgis, settings(qgis, { reverseY: true }));
  assert.deepEqual(flipped.rows[0].pixel, [100, 200]);
  // 全角の数字・負号
  assert.equal(csv.parseGcpNumber('１２３．５'), 123.5);
  assert.equal(csv.parseGcpNumber('－7'), -7);
  assert.equal(csv.parseGcpNumber('12abc'), null);
  assert.equal(csv.parseGcpNumber(''), null);
  assert.equal(csv.parseGcpNumber('NaN'), null);
  assert.equal(csv.parseGcpNumber('Infinity'), null);
});

test('不正な行は飛ばし、行番号と理由を返す。取り込み全体は失敗しない', () => {
  const table = tableOf([
    'pixel_x,pixel_y,lng,lat,name',
    '100,200,139.70,35.60,a', // 2: 正しい
    '100,200,139.70', // 3: 列が足りない
    'abc,200,139.70,35.60,b', // 4: 紙の X が数でない
    '100,200,,35.60,c', // 5: 空のセル
    '100,200,239.70,35.60,d', // 6: 経度が範囲外
    '5000,200,139.70,35.60,e', // 7: 画像（幅 1000）の外
    '100,200,139.80,35.70,f', // 8: 正しい
    '', // 空行は読み飛ばす（行番号は進む）
    '100,200,139.80,95,g', // 10: 緯度が範囲外
  ].join('\n'));
  const built = build(table, settings(table));
  assert.deepEqual(built.rows.map((row) => row.line), [2, 8]);
  assert.deepEqual(built.skipped.map((skip) => [skip.line, skip.code]), [
    [3, 'too-few-columns'], [4, 'not-a-number'], [5, 'not-a-number'], [6, 'lnglat-range'], [7, 'outside-image'], [10, 'lnglat-range'],
  ]);
  assert.equal(built.skipped[0].column, 4);
  assert.equal(built.skipped[1].column, 1);
  assert.equal(built.skipped[1].value, 'abc');
  assert.equal(built.skipped[2].column, 3);
  assert.equal(built.dataRows, 8);
  // 見出しなしで読ませると、見出しの行も「数でない行」として飛ぶ
  const noHeader = build(table, { ...settings(table), hasHeader: false });
  assert.equal(noHeader.skipped[0].line, 1);
  assert.equal(noHeader.skipped[0].code, 'not-a-number');
  // 画像の大きさが分からなければ、画像の外の検査はしない
  const unknown = build(table, settings(table), {});
  assert.ok(unknown.rows.some((row) => row.line === 7));
});

test('座標系: 読めない PROJ 文字列は理由つきで断る。メルカトルの範囲外の緯度は飛ぶ', () => {
  const table = tableOf('100,200,139.7,35.6\n');
  assert.deepEqual(csv.buildGcpRows(table, settings(table, { projText: 'not a projection' }), {}), { ok: false, code: 'proj-text-invalid' });
  assert.deepEqual(csv.buildGcpRows(table, settings(table, { projText: '' }), {}), { ok: false, code: 'proj-text-invalid' });
  assert.equal(csv.isValidProjText('+proj=tmerc +lat_0=36 +lon_0=139.8333333333333 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs'), true);
  assert.equal(csv.isValidProjText('EPSG:3857'), true);
  const polar = tableOf('100,200,139.7,89.9\n');
  const built = build(polar, settings(polar));
  assert.equal(built.rows.length, 0);
  // 球面メルカトルの範囲（約 85.05 度）の外の緯度は、「変換できない」ではなく「範囲外」
  assert.equal(built.skipped[0].code, 'lat-mercator-range');
});

test('座標系: EPSG の名前（大文字小文字を問わない）・日本の平面直角・格子を要するものの断り', () => {
  const table = tableOf('100,200,139.7,35.6\n');
  const resolve = (text) => csv.resolveGcpProj(text);
  assert.deepEqual(resolve('EPSG:4326'), { ok: true, def: 'EPSG:4326', lonLat: true });
  assert.deepEqual(resolve(' epsg:4326 '), { ok: true, def: 'EPSG:4326', lonLat: true });
  assert.equal(resolve('epsg:3857').lonLat, false);
  assert.equal(resolve('EPSG:9').ok, false);
  assert.equal(resolve('EPSG:9').problem, 'epsg-unsupported');
  assert.equal(resolve('EPSG:32654').problem, 'epsg-unsupported');
  assert.equal(resolve('+proj=utm +zone=54 +datum=WGS84 +nadgrids=ntv2.gsb').problem, 'grid-unsupported');
  assert.equal(resolve('+proj=longlat +datum=WGS84 +nadgrids=@null').ok, true);
  assert.equal(resolve('+proj=longlat +datum=WGS84').lonLat, true);
  assert.equal(resolve('+proj=tmerc +lat_0=36 +lon_0=139.8333333333333 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs').lonLat, false);
  // 日本の平面直角座標系: 全部の番号が定義として読め、IX 系（2451・6677）の原点（36°N・139°50′E）は 0,0
  for (const code of [...Array.from({ length: 19 }, (_, i) => 2443 + i), ...Array.from({ length: 19 }, (_, i) => 6669 + i)]) {
    assert.equal(resolve(`EPSG:${code}`).ok, true, `EPSG:${code}`);
  }
  for (const code of [2451, 6677]) {
    const built = build(tableOf('100,200,0,0\n'), settings(table, { projText: `EPSG:${code}` }), {});
    const lonLat = built.rows[0].native;
    assert.equal(built.rows.length, 1);
    assert.ok(Math.abs(lonLat[0] - (139 + 50 / 60) * 20037508.342789244 / 180) < 1, `lon ${lonLat[0]}`); // 139°50′E の球面メルカトル X
  }
  // 受けない番号・格子つきは、行の取り込みへ進まず理由つきで断る
  assert.deepEqual(csv.buildGcpRows(table, settings(table, { projText: 'EPSG:9' }), {}), { ok: false, code: 'proj-epsg-unsupported' });
  assert.deepEqual(csv.buildGcpRows(table, settings(table, { projText: '+proj=longlat +nadgrids=a.gsb' }), {}), { ok: false, code: 'proj-grid-unsupported' });
  // 経緯度の範囲の検査は、EPSG:4326 に限らず経緯度の座標系にかかる。逆に入っていればその理由を出す
  const lonLatTable = tableOf('1,2,35.6,139.7\n3,4,239.7,35.6\n5,6,139.7,95\n');
  const built = build(lonLatTable, settings(lonLatTable, { projText: '+proj=longlat +datum=WGS84' }));
  assert.deepEqual(built.skipped.map((skip) => skip.code), ['lnglat-swapped', 'lnglat-range', 'lnglat-range']);
  assert.equal(build(lonLatTable, settings(lonLatTable, { projText: 'epsg:4326' })).skipped[0].code, 'lnglat-swapped');
});

test('見出しの別名: x_pixel・px・col,row・pixel,line・X座標・x_map', () => {
  const guess = (header) => csv.guessMapping(header.split(','));
  assert.deepEqual(guess('x_pixel,y_pixel,x_map,y_map'), { mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, fromHeader: true });
  assert.deepEqual(guess('px,py,lon,lat'), { mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, fromHeader: true });
  assert.deepEqual(guess('col,row,lon,lat'), { mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, fromHeader: true });
  assert.deepEqual(guess('pixel,line,easting,northing'), { mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, fromHeader: true });
  assert.deepEqual(guess('X座標,Y座標,経度,緯度'), { mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, fromHeader: true });
  // 「line」だけ（pixel が無い）は紙の Y にしない（行番号の列かもしれない）
  assert.equal(guess('name,line,lng,lat').fromHeader, false);
  // x,y だけで紙も地理も名前が無い: x,y を紙に当て、地理は残りの列を左から順に仮に当てる（fromHeader は false）
  assert.deepEqual(guess('x,y,a,b'), { mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, fromHeader: false });
  assert.deepEqual(guess('a,b,x,y'), { mapping: { pixX: 2, pixY: 3, geoX: 0, geoY: 1 }, fromHeader: false });
});

test('上限・空・注釈・閉じていない引用符', () => {
  assert.deepEqual(csv.readGcpCsvTable(''), { ok: false, code: 'csv-empty' });
  assert.deepEqual(csv.readGcpCsvTable('\n\n  \n'.replace(/ /g, '')), { ok: false, code: 'csv-empty' });
  assert.deepEqual(csv.readGcpCsvTable('#CRS: EPSG:4326\n'), { ok: false, code: 'csv-empty' });
  const rows = (n) => Array.from({ length: n }, (_, i) => `${i},${i},139.7,35.6`).join('\n');
  assert.equal(csv.readGcpCsvTable(rows(csv.GCP_CSV_MAX_ROWS)).ok, true);
  assert.deepEqual(csv.readGcpCsvTable(rows(csv.GCP_CSV_MAX_ROWS + 2)), { ok: false, code: 'csv-too-many-rows', max: csv.GCP_CSV_MAX_ROWS });
  // 見出しの 1 行ぶんは上限に数えない
  assert.equal(csv.readGcpCsvTable(`x,y,lng,lat\n${rows(csv.GCP_CSV_MAX_ROWS)}`).ok, true);
  // 注釈の行は読み飛ばす
  const commented = tableOf('#CRS: EPSG:4326\nmapX,mapY,sourceX,sourceY\n139.7,35.6,10,-20\n');
  assert.equal(commented.records.length, 2);
  assert.equal(commented.records[0].line, 2);
  // 引用符: 閉じていなくても、フィールドの先頭でない引用符（5" など）はふつうの文字
  const quoted = csv.readGcpCsvTable('10,20,139.7,35.6\n30,40,139.8,35.7,5" note\n50,60,139.9,35.8\n');
  assert.equal(quoted.ok, true);
  assert.deepEqual(quoted.table.unclosedQuoteLines, []);
  // 閉じていない引用符: その行だけを理由つきで飛ばし、ほかの行は読む（全行が落ちない）
  const broken = csv.readGcpCsvTable('"a,b",5,139.85,35.75\n10,20,139.7,35.6,"memo\n30,40,139.8,35.7\n50,60,139.9,35.8\n');
  assert.equal(broken.ok, true);
  assert.deepEqual(broken.table.unclosedQuoteLines, [2]);
  assert.equal(broken.table.records.length, 4);
  const brokenBuilt = build(broken.table, { hasHeader: false, mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, reverseY: false, projText: 'EPSG:4326' });
  assert.deepEqual(brokenBuilt.rows.map((row) => row.line), [3, 4]);
  assert.deepEqual(brokenBuilt.skipped.map((skip) => [skip.line, skip.code]), [[1, 'not-a-number'], [2, 'unclosed-quote']]);
  assert.equal(csv.suggestReverseY(broken.table.records, false, 1), false);
});

test('壊れた中身で固まらない: 巨大なセル・大量の列・列の上限', () => {
  const started = Date.now();
  const huge = `${'9'.repeat(2_000_000)},1,139.7,35.6\n`;
  const read = csv.readGcpCsvTable(huge);
  assert.equal(read.ok, true);
  const built = build(read.table, { hasHeader: false, mapping: { pixX: 0, pixY: 1, geoX: 2, geoY: 3 }, reverseY: false, projText: 'EPSG:4326' }, {});
  // 桁が巨大で数にならないので、その行は飛ぶ
  assert.equal(built.rows.length, 0);
  assert.equal(built.skipped.length, 1);
  // 列の上限（64 列）: ちょうどは読め、1 列でも超えたら全体を断る。5 MiB のカンマだけのファイルも、画面を描く前に断る
  const cols = (n) => `${'1,'.repeat(n - 1)}1\n`;
  assert.equal(csv.GCP_CSV_MAX_COLUMNS, 64);
  const exact = csv.readGcpCsvTable(cols(64));
  assert.equal(exact.ok, true);
  assert.equal(csv.columnCountOf(exact.table.records), 64);
  assert.deepEqual(csv.readGcpCsvTable(cols(65)), { ok: false, code: 'csv-too-many-columns', max: 64 });
  assert.deepEqual(csv.readGcpCsvTable(`x,y,lng,lat\n${cols(65)}`), { ok: false, code: 'csv-too-many-columns', max: 64 });
  assert.deepEqual(csv.readGcpCsvTable(cols(50_001)), { ok: false, code: 'csv-too-many-columns', max: 64 });
  assert.deepEqual(csv.readGcpCsvTable(','.repeat(csv.GCP_CSV_MAX_BYTES - 1)), { ok: false, code: 'csv-too-many-columns', max: 64 });
  assert.ok(Date.now() - started < 5000, '壊れた中身の読みに時間がかかりすぎる');
});

// ---- 同じ位置の行（今の対応点・ファイルの中） ----
const { spotsOverlap } = await import('../src/utils/gcpClipboard.ts');
const rowAt = (line, pixel, native) => ({ line, pixel, native });
// 地理の座標は、取り込む層の座標をそのままウェブメルカトルとみなす（層の CRS が無い地図と同じ）
const overlapContext = (existing, tolerance = csv.GCP_CSV_SAME_POSITION_TOLERANCE) => ({ existing, tolerance, toGeo: (native) => native });

test('同じ位置: 今の対応点と重なる行・ファイルの中で重なる行を、行の順に数える（紙か地理のどちらかが許容に入れば同じ位置）', () => {
  const existing = [{ pixel: [100, 100], geo: [1000, 1000] }, { pixel: [500, 500], geo: [5000, 5000] }];
  const rows = [
    rowAt(2, [100.5, 100.5], [9000, 9000]), // 紙が今の 1 番と重なる
    rowAt(3, [300, 300], [5000.4, 5000.4]), // 地理が今の 2 番と重なる
    rowAt(4, [700, 700], [7000, 7000]), // どこにも重ならない
    rowAt(5, [700.4, 700.4], [8000, 8000]), // 4 行目と紙が重なる（ファイルの中）
    rowAt(6, [900, 900], [7000.5, 7000.5]), // 4 行目と地理が重なる
    rowAt(7, [710, 710], [7100, 7100]), // 重ならない
  ];
  const overlaps = csv.findOverlappingRows(rows, overlapContext(existing));
  assert.deepEqual(overlaps, [
    { line: 2, kind: 'existing', with: 1 },
    { line: 3, kind: 'existing', with: 2 },
    { line: 5, kind: 'file', with: 4 },
    { line: 6, kind: 'file', with: 4 },
  ]);
  // 今の対応点を見ない（置き換え）ときは、ファイルの中の重なりだけ
  assert.deepEqual(csv.findOverlappingRows(rows, overlapContext([])).map((o) => o.line), [5, 6]);
  // 判定は貼り付けと同じ spotsOverlap と一致する（格子で絞っても、結果は総当たりと同じ）
  const brute = rows.filter((row) => existing.some((spot) => spotsOverlap({ pixel: row.pixel, geo: row.native }, spot, csv.GCP_CSV_SAME_POSITION_TOLERANCE))).map((row) => row.line);
  assert.deepEqual(brute, [2, 3]);
});

test('同じ位置: 許容は画面の拡大に依らず、間隔の近い別々の点（約 100 m・8 px）は同じ位置にならない', () => {
  const rows = Array.from({ length: 28 }, (_, i) => rowAt(i + 2, [100 + i * 8, 200 + i * 5], [15551351 + i * 111, 4249117 + i * 111]));
  assert.deepEqual(csv.findOverlappingRows(rows, overlapContext([])), []);
});

test('同じ位置: 取り除いた行は、飛ばした行（理由つき）として返る', () => {
  const rows = [rowAt(2, [10, 10], [10, 10]), rowAt(3, [10, 10], [500, 500]), rowAt(4, [50, 50], [50, 50])];
  const overlaps = csv.findOverlappingRows(rows, overlapContext([{ pixel: [50, 50], geo: [50, 50] }]));
  const dropped = csv.dropOverlappingRows(rows, overlaps);
  assert.deepEqual(dropped.rows.map((row) => row.line), [2]);
  assert.deepEqual(dropped.skipped, [{ line: 3, code: 'same-in-file', sameAs: 2 }, { line: 4, code: 'same-as-existing', sameAs: 1 }]);
});

test('同じ位置: 同じ CSV をもう一度読むと全行が重なる。1 万行でも速い', () => {
  const text = 'x,y,lng,lat\n' + Array.from({ length: 40 }, (_, i) => `${100 + i * 10},${200 + i * 5},${139 + i * 0.001},${35 + i * 0.001}`).join('\n');
  const table = tableOf(text);
  const first = build(table, settings(table));
  const existing = first.rows.map((row) => ({ pixel: row.pixel, geo: row.native }));
  const second = csv.findOverlappingRows(first.rows, overlapContext(existing, { pixel: 1, geo: 0.0001 }));
  assert.equal(second.length, 40);
  assert.ok(second.every((overlap) => overlap.kind === 'existing' && overlap.with === overlap.line - 1));
  const many = Array.from({ length: 10_000 }, (_, i) => rowAt(i + 2, [i % 100, Math.floor(i / 100)], [i % 100, Math.floor(i / 100)]));
  const started = Date.now();
  const all = csv.findOverlappingRows(many, overlapContext(many.map((row) => ({ pixel: row.pixel, geo: row.native }))));
  assert.equal(all.length, 10_000);
  assert.ok(Date.now() - started < 3000, `1 万行の重なりの判定が遅い: ${Date.now() - started}ms`);
});

test('使える EPSG の番号の一覧は、実際に受ける番号の表から作る（手書きと食い違わない）', () => {
  const { named, plane } = csv.gcpCsvEpsgListText();
  const accepted = [];
  for (let code = 1; code < 1_000_000; code++) if (csv.resolveGcpProj(`EPSG:${code}`).ok) accepted.push(code);
  const listed = [...named.split(', ').map(Number), ...plane.split(', ').flatMap((range) => {
    const [from, to] = range.split('–').map(Number);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  })].sort((a, b) => a - b);
  assert.deepEqual(listed, accepted);
  assert.equal(named, '4326, 4269, 3857, 900913, 3785, 4612, 6668');
  assert.equal(plane, '2443–2461, 6669–6687');
  assert.equal(csv.resolveGcpProj('EPSG:6674').ok, true);
  assert.deepEqual(csv.resolveGcpProj('EPSG:6688'), { ok: false, problem: 'epsg-unsupported' });
});

test('文字コードの選び直し: UTF-8 と Shift_JIS で読み直す。読めない文字コードは null（文字化けを見せない）', async () => {
  const { decodePoiCsvBytesAs } = await import('../src/utils/poiTableCodec.ts');
  const sjis = Buffer.concat([Buffer.from('8c6f93782c88dc9378', 'hex'), Buffer.from(',x,y\n1,2,3,4\n')]);
  assert.equal(decodePoiCsvBytesAs(new Uint8Array(sjis), 'shift_jis')?.startsWith('経度,緯度'), true);
  assert.equal(decodePoiCsvBytesAs(new Uint8Array(sjis), 'utf-8'), null);
  const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('経度,緯度\n')]);
  assert.equal(decodePoiCsvBytesAs(new Uint8Array(utf8Bom), 'utf-8'), '経度,緯度\n');
  assert.equal(decodePoiCsvBytesAs(Uint8Array.of(0x41, 0x00), 'utf-8'), null);
});
