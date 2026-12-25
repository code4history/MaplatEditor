// MBTiles の書き出し（Editor#95）の書き手（electron/utils/mbtiles.ts）と、attribution の組み立て（src/utils/mbtilesAttribution.ts）。
//
// 検証する受け入れ条件:
//   case 1  タイルの Y が TMS に反転して入る（tile_row = 2^z - 1 - y）。MBTiles を読む側の視点（z/x/y で引く）で、
//           元のタイルのファイルと byte で一致する
//   case 2  metadata: name・format・bounds・center・minzoom・maxzoom・attribution・description・type・version。
//           bounds は最大ズームのタイル範囲から、独立の式（標準のタイル座標→経緯度）で求めた値と一致する。
//           minzoom / maxzoom は実在するタイルのズームの範囲。format はタイルの実際の形式（png / jpg）
//   case 3  規格の構造: tiles 表・metadata 表・tiles の一意の索引・application_id = 'MPBX'
//   case 4  置き場の tilejson.json など {z}/{x}/{y} でないものは入らない。同じ入力は同じ内容になる（並びが決まっている）
//   case 5  タイルが無い・形式が混在・範囲外の x・帰属表記が空は、作らずに止める。止めたときは何も残らない
//   case 6  途中で中断すると何も残らない（作業用のファイルも）。置き場に前からあった同名のファイルは触らない
//   case 7  確定の直前に中断が受理されても何も残らず、前からあった同名のファイルは触らない
//   case 8  成功すると作業用のファイルは残らず、前からあった同名のファイルは差し替わる
//   case 9  まとまりごとの transaction で書く（進捗がまとまりごとに進む）
//   case 10 attribution は出典とライセンスから作る。出典が空なら空（書き出しを止める側が使う）。画像とデータを区別する。
//           ライセンス・補足は文字として escape する。ライセンスだけのデータの組も何のライセンスか分かる
//   case 11 置き場に前の生成のタイルが残っていても、tilejson.json の範囲（minzoom〜maxzoom・bounds）のタイルだけを入れる。
//           metadata の minzoom・maxzoom・bounds・center も tilejson.json と揃う
//   case 12 範囲の中でタイルが欠けていたら止める（ズームが丸ごと欠けた・bounds があって 1 枚欠けた）。tilejson.json が読めない・形が違うときも止める
//   case 13 壊れたタイル（0 byte・画像でない中身）は、座標を出して止める。何も残らない
//   case 14 異常終了で残った作業用のファイル（自分が作る名前の形）は、次の書き出しで片付く。別の名前・別の形のファイルは触らない
//   case 15 差し替えの失敗（使用中）は、やり直して通る。やり直してもだめなら理由つきで止め、作業用のファイルを残さない
//   case 16 失敗の種類の分類（ディスク不足・書けない・使用中・壊れたタイル・不完全）。見分けられないものは詳細を残す
//   case 17 description が空なら metadata に書かない
//   case 18 attribution の検査（main 側）: 細工した文字列（img onerror・script・javascript: のリンク・閉じていないタグ）は、働く形で入らない
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const scratchRoot = path.join(projectRoot, '.tmp-smoke');
await mkdir(scratchRoot, { recursive: true });
const workDir = await makeSmokeScratch('mbtiles-');
const entryFile = path.join(workDir, 'entry.ts');
const outDir = path.join(workDir, 'dist');
const bundled = path.join(outDir, 'mbtiles-smoke-run.mjs');
const p = (rel) => JSON.stringify(path.join(projectRoot, rel));

await writeFile(entryFile, `
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import fs from 'node:fs';
import {
  MBTILES_APPLICATION_ID, MbtilesError, boundsToTileRect, describeMbtilesFailure, scanTilePyramid, tileRangeToBounds, tmsRow, writeMbtiles,
} from ${p('electron/utils/mbtiles.ts')};
import {
  composeMbtilesAttribution, escapeHtmlText, finalizeMbtilesAttribution, hasMbtilesAttribution, isNarrowAttributionHtml,
  mbtilesDescription, mbtilesName, resolveMbtilesAttributionParts, visibleText,
} from ${p('src/utils/mbtilesAttribution.ts')};

const work = ${JSON.stringify(workDir)};

// 本物の PNG（色と大きさが違えば中身も違う）
function crc32(buf) {
  let c, crc = ~0;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return ~crc >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(seed) {
  const w = 4, h = 4;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * (w * 4 + 1) + 1 + x * 4;
    raw[o] = (seed * 37 + x * 11) & 255; raw[o + 1] = (seed * 91 + y * 17) & 255; raw[o + 2] = (seed * 13) & 255; raw[o + 3] = 255;
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// JPEG の先頭の byte（SOI + APP0）を持つ中身（色と大きさが違えば中身も違う）
function jpg(seed) {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0]), Buffer.from(String(seed).repeat(8))]);
}

// tilejson は、省略すると tiles のズームの範囲だけ（bounds なし）。false なら書かない
async function makePyramid(root, ext, tiles, tilejson) {
  await rm(root, { recursive: true, force: true });
  let seed = 1;
  const written = [];
  for (const [z, x, y] of tiles) {
    const file = path.join(root, String(z), String(x), y + '.' + ext);
    await mkdir(path.dirname(file), { recursive: true });
    const data = ext === 'jpg' ? jpg(seed++) : png(seed++);
    await writeFile(file, data);
    written.push({ z, x, y, data });
  }
  if (tilejson !== false) {
    const zooms = tiles.map((t) => t[0]);
    await writeFile(path.join(root, 'tilejson.json'), JSON.stringify(tilejson ?? { tilejson: '3.0.0', minzoom: Math.min(...zooms), maxzoom: Math.max(...zooms) }));
  }
  return written;
}

// 標準のタイル座標 → 経緯度（実装とは別に、この式で期待値を作る）
const tile2lon = (x, z) => x / Math.pow(2, z) * 360 - 180;
const tile2lat = (y, z) => {
  const n = Math.PI - 2 * Math.PI * y / Math.pow(2, z);
  return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
};
const near = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-6, label + ': ' + a + ' vs ' + b);

// MBTiles を読む側の視点: z / x / y（XYZ）で引く。規格どおり tile_row は TMS
function readTile(db, z, x, y) {
  const row = db.prepare('SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?').get(z, x, Math.pow(2, z) - 1 - y);
  return row ? Buffer.from(row.tile_data) : null;
}

const descriptor = { name: '見本の地図', attribution: '見本博物館 (CC BY 4.0)', description: '見本の説明', type: 'overlay', version: 3 };
const listDir = async (dir) => (await readdir(dir)).sort();

// ---- case 1〜4: 成功する書き出し ----
const root = path.join(work, 'tiles-a');
// Y が非対称になるよう、z = 14 で x 4 〜 5・y 3 〜 4 の端と、上のズームの親も入れる
const wanted = [
  [12, 1, 1], [13, 2, 1], [13, 2, 2], [13, 3, 1],
  [14, 4, 3], [14, 4, 4], [14, 5, 3], [14, 5, 4],
];
const src = await makePyramid(root, 'png', wanted);
// 置き場の直下の tilejson.json や、タイルでないファイルは入らない
await writeFile(path.join(root, '14', 'memo.txt'), 'x');
await writeFile(path.join(root, '14', '4', 'not-a-tile.txt'), 'x');

assert.equal(tmsRow(2, 0), 3, 'case 1: z=2 の y=0 は tile_row=3');
assert.equal(tmsRow(0, 0), 0, 'case 1: z=0');
assert.equal(tmsRow(14, 4), Math.pow(2, 14) - 1 - 4, 'case 1: z=14');

const scanned = await scanTilePyramid(root);
assert.equal(scanned.tiles.length, wanted.length, 'case 4: タイル以外は数えない');
assert.deepEqual(scanned.tiles.map((t) => [t.z, t.x, t.y]), [...wanted].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]), 'case 4: z → x → y の順');

const out = path.join(work, 'out-a', 'a.mbtiles');
const progress = [];
const result = await writeMbtiles({ tileRoot: root, outPath: out, descriptor, batchSize: 3, onProgress: (done, total) => progress.push([done, total]) });
assert.equal(result.result, 'Success');
assert.equal(result.tileCount, wanted.length);
assert.deepEqual(await listDir(path.dirname(out)), ['a.mbtiles'], 'case 8: 作業用のファイルは残らない');
// case 9: 8 枚を 3 枚ずつ → 0, 3, 6, 8
assert.deepEqual(progress, [[0, 8], [3, 8], [6, 8], [8, 8]], 'case 9: まとまりごとに進む');

const db = new DatabaseSync(out, { readOnly: true });
// case 3: 規格の構造
const objects = db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((r) => r.type + ':' + r.name);
assert.deepEqual(objects, ['index:name', 'index:tile_index', 'table:metadata', 'table:tiles'], 'case 3: 表と索引');
const tileColumns = db.prepare('PRAGMA table_info(tiles)').all().map((r) => r.name + ':' + r.type.toLowerCase());
assert.deepEqual(tileColumns, ['zoom_level:integer', 'tile_column:integer', 'tile_row:integer', 'tile_data:blob'], 'case 3: tiles の列');
const unique = db.prepare("PRAGMA index_list(tiles)").all().find((r) => r.name === 'tile_index');
assert.equal(unique.unique, 1, 'case 3: tile_index は一意');
assert.deepEqual(db.prepare("PRAGMA index_info(tile_index)").all().map((r) => r.name), ['zoom_level', 'tile_column', 'tile_row'], 'case 3: 索引の列');
assert.equal(db.prepare('PRAGMA application_id').get().application_id, MBTILES_APPLICATION_ID, 'case 3: application_id');
assert.equal(MBTILES_APPLICATION_ID, 0x4d504258, "case 3: 'MPBX'");
assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');

// case 1: 読む側の視点（z/x/y で引く）で、元のファイルと byte で一致する
for (const t of src) {
  const got = readTile(db, t.z, t.x, t.y);
  assert.ok(got, 'case 1: ' + t.z + '/' + t.x + '/' + t.y + ' が引ける');
  assert.ok(got.equals(t.data), 'case 1: ' + t.z + '/' + t.x + '/' + t.y + ' は元のファイルと byte で一致');
}
assert.equal(readTile(db, 14, 4, 5), null, 'case 1: 無いタイルは引けない');
// Y を反転せずに引いても同じ画像は出ない（反転が効いている）
const unflipped = db.prepare('SELECT tile_data FROM tiles WHERE zoom_level = 14 AND tile_column = 4 AND tile_row = 3').get();
assert.equal(unflipped, undefined, 'case 1: 反転前の y では引けない');
const rowsAt14 = db.prepare('SELECT tile_row FROM tiles WHERE zoom_level = 14 AND tile_column = 4 ORDER BY tile_row').all().map((r) => r.tile_row);
assert.deepEqual(rowsAt14, [Math.pow(2, 14) - 1 - 4, Math.pow(2, 14) - 1 - 3], 'case 1: tile_row は TMS');

// case 2: metadata
const meta = Object.fromEntries(db.prepare('SELECT name, value FROM metadata').all().map((r) => [r.name, r.value]));
assert.deepEqual(Object.keys(meta).sort(), ['attribution', 'bounds', 'center', 'description', 'format', 'maxzoom', 'minzoom', 'name', 'type', 'version'], 'case 2: 項目');
assert.equal(meta.name, '見本の地図');
assert.equal(meta.format, 'png');
assert.equal(meta.minzoom, '12');
assert.equal(meta.maxzoom, '14');
assert.equal(meta.attribution, '見本博物館 (CC BY 4.0)');
assert.equal(meta.description, '見本の説明');
assert.equal(meta.type, 'overlay');
assert.equal(meta.version, '3');
const [west, south, east, north] = meta.bounds.split(',').map(Number);
// 最大ズーム 14 のタイル範囲 x 4〜5・y 3〜4
near(west, tile2lon(4, 14), 'bounds 西'); near(east, tile2lon(6, 14), 'bounds 東');
near(north, tile2lat(3, 14), 'bounds 北'); near(south, tile2lat(5, 14), 'bounds 南');
const [cLon, cLat, cZoom] = meta.center.split(',').map(Number);
near(cLon, (west + east) / 2, 'center 経度'); near(cLat, (south + north) / 2, 'center 緯度');
assert.equal(cZoom, 13, 'center のズームは範囲の中ほど');
assert.ok(cZoom >= Number(meta.minzoom) && cZoom <= Number(meta.maxzoom));
db.close();

// case 4: 同じ入力は同じ内容（tiles 表の中身）
const out2 = path.join(work, 'out-a', 'a2.mbtiles');
await writeMbtiles({ tileRoot: root, outPath: out2, descriptor });
const dump = (file) => { const d = new DatabaseSync(file, { readOnly: true }); const r = d.prepare('SELECT zoom_level, tile_column, tile_row, hex(tile_data) AS h FROM tiles ORDER BY zoom_level, tile_column, tile_row').all().map((x) => JSON.stringify(x)); d.close(); return r.join('\\n'); };
assert.equal(dump(out2), dump(out), 'case 4: 同じ入力は同じタイル');

// jpg の形式
const rootJpg = path.join(work, 'tiles-jpg');
const srcJpg = await makePyramid(rootJpg, 'jpg', [[3, 2, 1], [3, 2, 2]]);
const outJpg = path.join(work, 'out-jpg', 'j.mbtiles');
await writeMbtiles({ tileRoot: rootJpg, outPath: outJpg, descriptor });
const dj = new DatabaseSync(outJpg, { readOnly: true });
assert.equal(dj.prepare("SELECT value FROM metadata WHERE name = 'format'").get().value, 'jpg', 'case 2: format はタイルの実際の形式');
assert.ok(readTile(dj, 3, 2, 2).equals(srcJpg[1].data));
dj.close();

// ---- case 5: 作らずに止める ----
async function expectStop(label, root_, code, desc = descriptor) {
  const dir = path.join(work, 'out-stop-' + label);
  await mkdir(dir, { recursive: true });
  const dest = path.join(dir, 's.mbtiles');
  await assert.rejects(() => writeMbtiles({ tileRoot: root_, outPath: dest, descriptor: desc }), (e) => e instanceof MbtilesError && e.code === code, 'case 5: ' + label);
  assert.deepEqual(await listDir(dir), [], 'case 5: ' + label + ' は何も残さない');
}
await expectStop('missing', path.join(work, 'no-such-folder'), 'no-tiles');
const emptyRoot = path.join(work, 'tiles-empty'); await mkdir(emptyRoot, { recursive: true });
await writeFile(path.join(emptyRoot, 'tilejson.json'), '{"minzoom":1,"maxzoom":2}');
await expectStop('empty', emptyRoot, 'incomplete-pyramid');
const mixedRoot = path.join(work, 'tiles-mixed');
await makePyramid(mixedRoot, 'png', [[2, 1, 1]]);
await writeFile(path.join(mixedRoot, '2', '1', '2.jpg'), png(9));
await expectStop('mixed', mixedRoot, 'mixed-format');
const badRoot = path.join(work, 'tiles-bad');
await makePyramid(badRoot, 'png', [[2, 1, 1]]);
await mkdir(path.join(badRoot, '2', '9'), { recursive: true }); await writeFile(path.join(badRoot, '2', '9', '0.png'), png(2));
await expectStop('range', badRoot, 'bad-tile-path');
await expectStop('attribution', root, 'attribution-missing', { ...descriptor, attribution: '   ' });

// ---- case 6: 途中で中断 ----
const cancelDir = path.join(work, 'out-cancel');
await mkdir(cancelDir, { recursive: true });
const existing = path.join(cancelDir, 'keep.mbtiles');
await writeFile(existing, 'before');
{
  let interrupted = false;
  const cancel = { get interrupted() { return interrupted; }, tryCommit() { return !interrupted; } };
  const r = await writeMbtiles({
    tileRoot: root, outPath: existing, descriptor, cancel, batchSize: 2,
    onProgress: (done) => { if (done >= 2) interrupted = true; },
  });
  assert.deepEqual(r, { result: 'Interrupted' }, 'case 6');
  assert.deepEqual(await listDir(cancelDir), ['keep.mbtiles'], 'case 6: 作業用のファイルは残らない');
  assert.equal(await readFile(existing, 'utf8'), 'before', 'case 6: 前からあった同名のファイルは触らない');
}
// ---- case 7: 確定の直前に中断が受理される ----
{
  let interrupted = false;
  const cancel = {
    get interrupted() { return interrupted; },
    tryCommit() { interrupted = true; return false; },
  };
  const r = await writeMbtiles({ tileRoot: root, outPath: existing, descriptor, cancel });
  assert.deepEqual(r, { result: 'Interrupted' }, 'case 7');
  assert.deepEqual(await listDir(cancelDir), ['keep.mbtiles'], 'case 7: 何も残らない');
  assert.equal(await readFile(existing, 'utf8'), 'before', 'case 7: 前からあった同名のファイルは触らない');
}
// ---- case 8: 成功すると同名のファイルは差し替わる ----
{
  const cancel = { interrupted: false, tryCommit() { return true; } };
  const r = await writeMbtiles({ tileRoot: root, outPath: existing, descriptor, cancel });
  assert.equal(r.result, 'Success');
  assert.deepEqual(await listDir(cancelDir), ['keep.mbtiles'], 'case 8');
  const d = new DatabaseSync(existing, { readOnly: true });
  assert.equal(d.prepare('SELECT count(*) AS n FROM tiles').get().n, wanted.length, 'case 8: 差し替わった');
  d.close();
}

// ---- case 10: attribution ----
// 洗う関数と画面のライセンス名は呼び出し側が渡す。ここでは素通し（洗い方は e2e が実際の画面で固定する）
const deps = {
  sanitize: (html) => html,
  licenseName: (value) => ({ 'CC BY': 'クリエイティブ・コモンズ 表示', 'CC BY-SA': 'クリエイティブ・コモンズ 表示-継承', PD: 'パブリックドメイン' })[value] ?? value,
  dataPrefix: 'データ:',
};
const attr = (doc) => composeMbtilesAttribution(resolveMbtilesAttributionParts(doc), deps);
assert.equal(attr({ lang: 'ja', attr: { ja: '見本博物館' }, license: 'CC BY' }), '見本博物館 (クリエイティブ・コモンズ 表示)');
assert.equal(attr({ lang: 'ja', attr: '見本博物館', license: 'CC BY', licenseNote: { ja: '館蔵' }, dataAttr: '見本研究会', dataLicense: 'CC BY-SA', dataLicenseNote: '' }),
  '見本博物館 (クリエイティブ・コモンズ 表示 館蔵) / データ: 見本研究会 (クリエイティブ・コモンズ 表示-継承)', '画像とデータを区別する');
assert.equal(attr({ lang: 'ja', attr: '見本博物館', license: 'PD', dataLicense: 'CC BY-SA' }),
  '見本博物館 (パブリックドメイン) / データ: クリエイティブ・コモンズ 表示-継承', 'データのライセンスだけでも、何のライセンスか分かる');
assert.equal(attr({ lang: 'ja', attr: { ja: '見本博物館', en: 'Sample Museum' } }), '見本博物館', 'ライセンスが無ければ出典だけ');
assert.equal(attr({ lang: 'en', attr: { ja: '見本博物館', en: 'Sample Museum' } }), 'Sample Museum', '既定言語を先に引く');
assert.equal(attr({ lang: 'ja', attr: '', license: 'CC BY' }), '', '出典が空なら空（ライセンスだけで埋めない）');
assert.equal(attr({ lang: 'ja', attr: { ja: '  ' }, dataAttr: 'x' }), '');
assert.equal(attr({ lang: 'ja', attr: { ja: '  ' }, dataAttr: 'x' }), '');
// 判定は 1 か所: 既定言語の欄が空白だけなら、ほかの言語に文字があっても「無い」（画面も書き出しも同じ関数）
assert.equal(hasMbtilesAttribution(resolveMbtilesAttributionParts({ lang: 'ja', attr: { ja: '   ', en: 'Sample Museum' } })), false);
assert.equal(hasMbtilesAttribution(resolveMbtilesAttributionParts({ lang: 'ja', attr: { ja: '見本博物館' } })), true);
// ライセンス・補足は文字として escape する（出典だけが HTML）
assert.equal(attr({ lang: 'ja', attr: '見本', license: '<img src=x onerror=alert(1)>', licenseNote: '<script>alert(1)</script>' }),
  '見本 (&lt;img src=x onerror=alert(1)&gt; &lt;script&gt;alert(1)&lt;/script&gt;)', 'ライセンス・補足は escape');
// 出典は洗う関数に通る。洗って何も見えなくなる値は、無いものとして扱う
const washed = composeMbtilesAttribution(resolveMbtilesAttributionParts({ lang: 'ja', attr: '<img src=x>', dataAttr: '見本研究会' }), { ...deps, sanitize: (h) => h.replace(/<img[^>]*>/g, '') });
assert.equal(washed, '', '洗うと空になる画像の出典は、データの出典だけでは埋めない');
assert.equal(mbtilesName({ lang: 'ja', title: { ja: '見本の地図' } }, 'sample-merc'), '見本の地図');
assert.equal(mbtilesName({ lang: 'ja', title: {} }, 'sample-merc'), 'sample-merc');
assert.equal(mbtilesDescription({ lang: 'ja', description: { ja: '  ' } }), '', '空白だけの説明は空');

// ---- case 18: main 側の検査 ----
const parts = resolveMbtilesAttributionParts({ lang: 'ja', attr: '見本博物館', license: 'PD' });
const legit = ['見本博物館 (PD)', '<a>href を落とされたリンクの残り</a>', '<a href="https://example.org/a?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">見本</a> <b>太字</b><br><span><i>x</i></span>'];
for (const html of legit) {
  assert.equal(isNarrowAttributionHtml(html), true, '正しい出力は通る: ' + html);
  assert.equal(finalizeMbtilesAttribution(html, parts), html, '正しい出力はそのまま');
}
const hostile = [
  '見本<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>見本',
  '<a href="javascript:alert(1)" target="_blank" rel="noopener noreferrer">見本</a>',
  '<a href="https://example.org" onclick="alert(1)" target="_blank" rel="noopener noreferrer">見本</a>',
  '<a href="https://example.org" target="_blank" rel="noopener noreferrer">閉じていない',
  '<b>閉じていない',
  '見本</b>',
  '<b onmouseover=alert(1)>見本</b>',
  '<svg onload=alert(1)>',
  '見本 <',
  '<!-- x --> 見本',
  '<p><b></p></b>',
];
for (const html of hostile) {
  assert.equal(isNarrowAttributionHtml(html), false, '細工した文字列は通らない: ' + html);
  const out = finalizeMbtilesAttribution(html, parts);
  assert.ok(!out.includes('<') && !out.includes('>'), '働く形（生の山括弧）で入らない: ' + html + ' -> ' + out);
  assert.equal(isNarrowAttributionHtml(out), true, '出力は常に狭い形: ' + html + ' -> ' + out);
  assert.ok(out.includes('&lt;') || out === '', '文字として escape される: ' + html);
}
// 何も渡されないとき（古い呼び出し・文字列でない値）は、素材を文字として escape して組み立てる
const fallback = finalizeMbtilesAttribution(undefined, resolveMbtilesAttributionParts({ lang: 'ja', attr: '<img src=x onerror=alert(1)>見本', license: 'PD' }));
assert.equal(fallback, '&lt;img src=x onerror=alert(1)&gt;見本 (PD)', '素材は文字として入る');
assert.equal(finalizeMbtilesAttribution('<b></b>', parts), '', '見える文字が無ければ空（書き出しを止める）');
assert.equal(finalizeMbtilesAttribution('見本', resolveMbtilesAttributionParts({ lang: 'ja', attr: '  ' })), '', '出典が無ければ、渡された文字列があっても空');
assert.equal(visibleText('<b>a</b> &nbsp;'), 'a');
assert.equal(escapeHtmlText('<a href="x">' + "'&"), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');

// ---- case 11: 前の生成のタイルが残っている置き場 ----
// z=3〜4 の完全な置き場（z=4 の x 8〜9・y 5〜6 の 4 枚と、その親 z=3 の x 4・y 2〜3 の 2 枚。bounds は z=4 の範囲）
const b4 = tileRangeToBounds(4, 8, 9, 5, 6);
const rect4 = boundsToTileRect(b4, 4);
assert.deepEqual(rect4, { minX: 8, maxX: 9, minY: 5, maxY: 6 }, 'bounds → タイル範囲（tileRangeToBounds の逆）');
const full = [[3, 4, 2], [3, 4, 3], [4, 8, 5], [4, 8, 6], [4, 9, 5], [4, 9, 6]];
const staleRoot = path.join(work, 'tiles-stale');
const fullSrc = await makePyramid(staleRoot, 'png', full, { tilejson: '3.0.0', minzoom: 3, maxzoom: 4, bounds: b4 });
// 前の生成の残り: z=5 と z=2 が 1 枚ずつ、z=4 の範囲の外に 1 枚
for (const [z, x, y] of [[5, 1, 1], [2, 0, 0], [4, 12, 12]]) {
  const f = path.join(staleRoot, String(z), String(x), y + '.png');
  await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, png(50 + z));
}
const staleScan = await scanTilePyramid(staleRoot);
assert.equal(staleScan.tiles.length, 6, 'case 11: 範囲の外のタイルは入れない');
assert.equal(staleScan.minZoom, 3); assert.equal(staleScan.maxZoom, 4);
const staleOut = path.join(work, 'out-stale', 's.mbtiles');
const staleRes = await writeMbtiles({ tileRoot: staleRoot, outPath: staleOut, descriptor });
assert.equal(staleRes.tileCount, 6); assert.equal(staleRes.minZoom, 3); assert.equal(staleRes.maxZoom, 4);
{
  const d = new DatabaseSync(staleOut, { readOnly: true });
  assert.equal(d.prepare('SELECT count(*) AS n FROM tiles').get().n, 6, 'case 11: タイルは 6 枚');
  assert.equal(d.prepare('SELECT min(zoom_level) AS a, max(zoom_level) AS b FROM tiles').get().a, 3);
  const m = Object.fromEntries(d.prepare('SELECT name, value FROM metadata').all().map((r) => [r.name, r.value]));
  assert.equal(m.minzoom, '3'); assert.equal(m.maxzoom, '4');
  const [w, so, e, n] = m.bounds.split(',').map(Number);
  near(w, b4[0], 'bounds 西が tilejson と同じ'); near(so, b4[1], 'bounds 南'); near(e, b4[2], 'bounds 東'); near(n, b4[3], 'bounds 北');
  assert.equal(Number(m.center.split(',')[2]), 3, 'center のズームは tilejson の範囲の中ほど');
  for (const t of fullSrc) assert.ok(readTile(d, t.z, t.x, t.y)?.equals(t.data), 'case 11: ' + t.z + '/' + t.x + '/' + t.y);
  d.close();
}

// ---- case 12: 範囲の中の欠け・tilejson.json の不備 ----
async function expectScanStop(label, root_, code) {
  await assert.rejects(() => scanTilePyramid(root_), (e) => e instanceof MbtilesError && e.code === code, 'case 12: ' + label);
}
{
  // ズームが丸ごと欠けた（z=3 と z=6 だけ。tilejson は 3〜6）
  const r = path.join(work, 'tiles-gap-zoom');
  await makePyramid(r, 'png', [[3, 0, 0], [6, 0, 0]], { tilejson: '3.0.0', minzoom: 3, maxzoom: 6 });
  await assert.rejects(() => scanTilePyramid(r), (e) => e instanceof MbtilesError && e.code === 'incomplete-pyramid' && e.params.zoom === 4, 'case 12: 欠けたズームを知らせる');
  // bounds があるとき、範囲の中の 1 枚が欠けても止める（生成は範囲の全タイルを書く）
  const r2 = path.join(work, 'tiles-gap-tile');
  await makePyramid(r2, 'png', full.slice(0, -1), { tilejson: '3.0.0', minzoom: 3, maxzoom: 4, bounds: b4 });
  await assert.rejects(() => scanTilePyramid(r2), (e) => e instanceof MbtilesError && e.code === 'incomplete-pyramid' && e.params.zoom === 4 && e.params.found === 3 && e.params.expected === 4, 'case 12: 1 枚の欠け');
  // tilejson.json が無い・壊れている・形が違う
  const r3 = path.join(work, 'tiles-nojson');
  await makePyramid(r3, 'png', [[2, 1, 1]], false);
  await expectScanStop('tilejson が無い', r3, 'no-tiles');
  for (const [label, body] of [['壊れた JSON', '{oops'], ['minzoom が無い', '{"maxzoom":2}'], ['min > max', '{"minzoom":5,"maxzoom":2}'], ['bounds の形', '{"minzoom":2,"maxzoom":2,"bounds":[1,2,3]}']]) {
    await writeFile(path.join(r3, 'tilejson.json'), body);
    await expectScanStop(label, r3, 'bad-tilejson');
  }
}

// ---- case 13: 壊れたタイル ----
for (const [label, content, ext] of [['0 byte', Buffer.alloc(0), 'png'], ['画像でない中身', Buffer.from('<html>not an image</html>'), 'png'], ['png の印が無い', jpg(1), 'png'], ['jpg の印が無い', png(1), 'jpg']]) {
  const r = path.join(work, 'tiles-broken-' + label.length + ext);
  await makePyramid(r, ext, [[3, 1, 1], [3, 1, 2]]);
  await writeFile(path.join(r, '3', '1', '2.' + ext), content);
  const dir = path.join(work, 'out-broken-' + label.length + ext); await mkdir(dir, { recursive: true });
  await assert.rejects(() => writeMbtiles({ tileRoot: r, outPath: path.join(dir, 'b.mbtiles'), descriptor }),
    (e) => e instanceof MbtilesError && e.code === 'bad-tile' && e.params.tile === '3/1/2', 'case 13: ' + label);
  assert.deepEqual(await listDir(dir), [], 'case 13: ' + label + ' は何も残さない');
}
{
  const r = path.join(work, 'tiles-webp');
  await makePyramid(r, 'webp', [[1, 0, 0]]);
  await writeFile(path.join(r, '1', '0', '0.webp'), Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]));
  const dir = path.join(work, 'out-webp'); await mkdir(dir, { recursive: true });
  assert.equal((await writeMbtiles({ tileRoot: r, outPath: path.join(dir, 'w.mbtiles'), descriptor })).format, 'webp', 'webp は RIFF…WEBP で通る');
}

// ---- case 14: 残った作業用のファイルの片付け ----
{
  const dir = path.join(work, 'out-part'); await mkdir(dir, { recursive: true });
  const stale = ['.a.mbtiles.0123456789ab.part', '.a.mbtiles.0123456789ab.part-journal'];
  const keep = ['.b.mbtiles.0123456789ab.part', 'a.mbtiles.0123456789ab.part', '.a.mbtiles.xyz.part', '.a.mbtiles.0123456789ab.part.bak', 'notes.txt'];
  for (const name of [...stale, ...keep]) await writeFile(path.join(dir, name), 'x');
  await writeMbtiles({ tileRoot: root, outPath: path.join(dir, 'a.mbtiles'), descriptor });
  assert.deepEqual(await listDir(dir), [...keep, 'a.mbtiles'].sort(), 'case 14: 自分の名前の形だけ片付く');
}

// ---- case 15: 差し替えの失敗 ----
{
  const dir = path.join(work, 'out-busy'); await mkdir(dir, { recursive: true });
  const dest = path.join(dir, 'busy.mbtiles');
  await writeFile(dest, 'before');
  const realRename = fs.promises.rename;
  let calls = 0;
  const busy = (times) => async (from, to) => {
    if (String(to) === dest && calls++ < times) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
    return realRename(from, to);
  };
  try {
    fs.promises.rename = busy(2);
    const r = await writeMbtiles({ tileRoot: root, outPath: dest, descriptor, renameRetryDelaysMs: [1, 1, 1] });
    assert.equal(r.result, 'Success', 'case 15: 2 回の失敗のあとで通る');
    assert.equal(calls, 3, 'case 15: 3 回目で通った');
    await writeFile(dest, 'before'); calls = 0;
    fs.promises.rename = busy(99);
    await assert.rejects(() => writeMbtiles({ tileRoot: root, outPath: dest, descriptor, renameRetryDelaysMs: [1, 1, 1] }),
      (e) => e instanceof MbtilesError && e.code === 'target-busy', 'case 15: やり直してもだめなら使用中として止まる');
    assert.equal(calls, 4, 'case 15: 最初 + やり直し 3 回');
    assert.deepEqual(await listDir(dir), ['busy.mbtiles'], 'case 15: 作業用のファイルは残らない');
    assert.equal(await readFile(dest, 'utf8'), 'before', 'case 15: 前のファイルはそのまま');
    // 使用中でない失敗はやり直さない
    calls = 0;
    fs.promises.rename = async () => { calls++; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
    await assert.rejects(() => writeMbtiles({ tileRoot: root, outPath: dest, descriptor, renameRetryDelaysMs: [1, 1, 1] }), (e) => e.code === 'ENOENT');
    assert.equal(calls, 1, 'case 15: 使用中でない失敗はやり直さない');
  } finally {
    fs.promises.rename = realRename;
  }
}

// ---- case 16: 失敗の分類 ----
{
  const kind = (e) => describeMbtilesFailure(e).kind;
  assert.equal(kind(new MbtilesError('incomplete-pyramid', 'x', { zoom: 4, found: 1, expected: 4 })), 'tiles-incomplete');
  assert.deepEqual(describeMbtilesFailure(new MbtilesError('incomplete-pyramid', 'x', { zoom: 4, found: 1, expected: 4 })).params, { zoom: 4, found: 1, expected: 4 });
  assert.equal(kind(new MbtilesError('bad-tilejson', 'x')), 'tiles-bad-tilejson');
  assert.equal(kind(new MbtilesError('bad-tile', 'x', { tile: '3/1/2' })), 'tile-broken');
  assert.equal(kind(new MbtilesError('mixed-format', 'x')), 'tiles-invalid');
  assert.equal(kind(new MbtilesError('target-busy', 'x')), 'target-busy');
  assert.equal(kind(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })), 'disk-full');
  assert.equal(kind(new Error('database or disk is full')), 'disk-full');
  assert.equal(kind(Object.assign(new Error('EACCES: permission denied, open'), { code: 'EACCES' })), 'not-writable');
  assert.equal(kind(new Error('unable to open database file')), 'not-writable');
  const unknown = describeMbtilesFailure(new Error('something odd'));
  assert.equal(unknown.kind, 'unknown'); assert.equal(unknown.params.detail, 'something odd', '分からないものは詳細を残す');
  // 実際に書けないフォルダ（親がファイル）で書くと、書けない理由として分類される
  const fileAsDir = path.join(work, 'a-file'); await writeFile(fileAsDir, 'x');
  let caught;
  try { await writeMbtiles({ tileRoot: root, outPath: path.join(fileAsDir, 'sub', 'x.mbtiles'), descriptor }); } catch (e) { caught = e; }
  assert.ok(caught, 'case 16: 書けないフォルダで失敗する');
  assert.equal(kind(caught), 'not-writable', 'case 16: 実際の失敗も分類される (' + caught?.code + ')');
}

// ---- case 17: description が空なら書かない ----
{
  const dir = path.join(work, 'out-nodesc'); await mkdir(dir, { recursive: true });
  for (const description of [undefined, '', '   ']) {
    const dest = path.join(dir, 'n.mbtiles');
    await writeMbtiles({ tileRoot: root, outPath: dest, descriptor: { ...descriptor, description } });
    const d = new DatabaseSync(dest, { readOnly: true });
    assert.equal(d.prepare("SELECT count(*) AS n FROM metadata WHERE name = 'description'").get().n, 0, 'case 17: ' + JSON.stringify(description));
    d.close();
  }
}
console.log('mbtiles smoke: OK (case 1-18)');
`);

await build({
  configFile: false,
  logLevel: 'silent',
  build: {
    emptyOutDir: true,
    outDir,
    ssr: entryFile,
    target: 'node22',
    rollupOptions: { output: { entryFileNames: 'mbtiles-smoke-run.mjs', format: 'es' } },
  },
});

const { stdout, stderr } = await execFileAsync(process.execPath, [bundled], { cwd: projectRoot, timeout: 300000, maxBuffer: 1024 * 1024 * 8 });
process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
