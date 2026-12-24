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
//   case 10 attribution は出典とライセンスから作る。出典が空なら空（書き出しを止める側が使う）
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
import {
  MBTILES_APPLICATION_ID, MbtilesError, scanTilePyramid, tmsRow, writeMbtiles,
} from ${p('electron/utils/mbtiles.ts')};
import { composeMbtilesAttribution, mbtilesName } from ${p('src/utils/mbtilesAttribution.ts')};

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

async function makePyramid(root, ext, tiles) {
  await rm(root, { recursive: true, force: true });
  let seed = 1;
  const written = [];
  for (const [z, x, y] of tiles) {
    const file = path.join(root, String(z), String(x), y + '.' + ext);
    await mkdir(path.dirname(file), { recursive: true });
    const data = png(seed++);
    await writeFile(file, data);
    written.push({ z, x, y, data });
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
await writeFile(path.join(root, 'tilejson.json'), '{"tilejson":"3.0.0"}');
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
await writeFile(path.join(emptyRoot, 'tilejson.json'), '{}');
await expectStop('empty', emptyRoot, 'no-tiles');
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
assert.equal(composeMbtilesAttribution({ lang: 'ja', attr: { ja: '見本博物館' }, license: 'CC-BY-4.0' }), '見本博物館 (CC-BY-4.0)');
assert.equal(composeMbtilesAttribution({ lang: 'ja', attr: '見本博物館', license: 'CC-BY-4.0', licenseNote: { ja: '館蔵' }, dataAttr: '見本研究会', dataLicense: 'CC0-1.0', dataLicenseNote: '' }),
  '見本博物館 (CC-BY-4.0 館蔵) / 見本研究会 (CC0-1.0)');
assert.equal(composeMbtilesAttribution({ lang: 'ja', attr: { ja: '見本博物館', en: 'Sample Museum' } }), '見本博物館', 'ライセンスが無ければ出典だけ');
assert.equal(composeMbtilesAttribution({ lang: 'en', attr: { ja: '見本博物館', en: 'Sample Museum' } }), 'Sample Museum', '既定言語を先に引く');
assert.equal(composeMbtilesAttribution({ lang: 'ja', attr: '', license: 'CC-BY-4.0' }), '', '出典が空なら空（ライセンスだけで埋めない）');
assert.equal(composeMbtilesAttribution({ lang: 'ja', attr: { ja: '  ' }, dataAttr: 'x' }), '');
assert.equal(mbtilesName({ lang: 'ja', title: { ja: '見本の地図' } }, 'sample-merc'), '見本の地図');
assert.equal(mbtilesName({ lang: 'ja', title: {} }, 'sample-merc'), 'sample-merc');
console.log('mbtiles smoke: OK (case 1-10)');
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
