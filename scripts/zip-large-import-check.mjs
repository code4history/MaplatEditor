/* global console, process, URL */
// #119: 2 GiB を超える地図 ZIP の書き出し → 取り込みの往復を、本物の大きさで 1 回流して、時間・記憶域・ディスクの最大を測る。
//
// これは smoke ではない（package.json の smoke:* に入れない。CI では流さない）。手元で必要なときだけ流す。
// 毎回の試験は scripts/zip-streaming-read-smoke.mjs（疎なファイルで ZIP64 の形を確かめる）が受け持つ。
//
// 流れ:
//   1. 圧縮で縮まない乱数のタイルを TILES 枚（1 枚 TILE_MIB MiB）作り、地図の書き出しと同じ部品（writeZipStreaming）で
//      1 つの ZIP にする。元のファイルは ZIP を作ったら消す
//   2. DataUploadService.extractZip（本物の取り込み）で ZIP を取り込む
//   3. 取り込み後のタイルの合計が一致することを確かめる
//   4. 小さなタイルが多い ZIP（SMALL_TILES 枚・既定 12,000 = 正当な地図 ZIP の理論上の最大件数に近い）を、
//      新しい展開（ZipArchive.extractAll）と旧実装（adm-zip の extractAllTo）で展開して時間を比べる。終わったら作ったものをすべて消す
//
// 測るもの: 書き出し・取り込みの時間、取り込み中の RSS の最大（開始時との差）、
//   作業に使ったディスクの最大（作業場所の空き容量の最小値との差）。
//
// 実行方法: node scripts/zip-large-import-check.mjs
//   環境変数: TILES（既定 24）・TILE_MIB（既定 96。24 × 96 MiB ≒ 2.25 GiB）。ディスクは ZIP（約 2.3 GiB）＋
//   取り込み後のタイル（約 2.3 GiB）＋元のタイル（ZIP を作る間だけ約 2.3 GiB）の最大で約 5 GiB
import { rm, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
await mkdir(path.join(projectRoot, '.tmp-smoke'), { recursive: true });
const workDir = await makeSmokeScratch('zip-large-import-');
const entryFile = path.join(workDir, 'entry.ts');
const electronStub = path.join(workDir, 'electron-stub.ts');
const storeStub = path.join(workDir, 'electron-store-stub.ts');
const outDir = path.join(workDir, 'dist');
const bundled = path.join(outDir, 'entry.mjs');
const TILES = Number(process.env.TILES ?? 24);
const TILE_MIB = Number(process.env.TILE_MIB ?? 96);

try {
  const dataDir = path.join(workDir, 'data');
  const tmpDir = path.join(workDir, 'tmp');
  await mkdir(dataDir, { recursive: true });
  await mkdir(tmpDir, { recursive: true });

  await writeFile(electronStub, `
    export const app = { getPath() { return ${JSON.stringify(workDir)}; }, getName() { return 'MaplatEditor'; },
      whenReady() { return Promise.resolve(); }, exit() {} };
    export const dialog = { showOpenDialog() { return Promise.resolve({ canceled: true, filePaths: [] }); },
      showMessageBox() { return Promise.resolve({ response: 0 }); } };
    export const ipcMain = { handle() {} };
    export const shell = { trashItem() { return Promise.resolve(); } };
    export const BrowserWindow = class { static getAllWindows() { return []; } };
  `);
  await writeFile(storeStub, `
    export default class Store<T extends Record<string, any>> {
      store: T;
      constructor(o: { defaults?: T } = {}) { this.store = { ...(o.defaults || {}) } as T; }
      get(k: string) { return this.store[k]; }
      set(k: string, v: any) { this.store[k as keyof T] = v; }
      has(k: string) { return Object.prototype.hasOwnProperty.call(this.store, k); }
    }
  `);

  await writeFile(entryFile, `
    import assert from 'node:assert/strict';
    import fsp from 'node:fs/promises';
    import fs from 'node:fs';
    import nodePath from 'node:path';
    import { randomBytes } from 'node:crypto';

    const workDir = ${JSON.stringify(workDir)};
    const TILES = ${TILES};
    const TILE_MIB = ${TILE_MIB};
    const MiB = 1024 * 1024;

    const { writeZipStreaming } = await import(${JSON.stringify(path.join(projectRoot, 'electron/utils/zipWriter.ts'))});
    const { default: SettingsService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/SettingsService.ts'))});
    SettingsService.set('saveFolder', ${JSON.stringify(dataDir)});
    SettingsService.set('tmpFolder', ${JSON.stringify(tmpDir)});
    const { default: SqliteDataService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/SqliteDataService.ts'))});
    const { default: dataUploadService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/DataUploadService.ts'))});
    await SqliteDataService.getDb();

    const freeBytes = async () => { const s = await fsp.statfs(workDir); return s.bavail * s.bsize; };
    const startFree = await freeBytes();
    let minFree = startFree;
    let peakRss = 0;
    const rssBase = process.memoryUsage().rss;
    const sampler = setInterval(async () => {
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
      minFree = Math.min(minFree, await freeBytes());
    }, 200);
    const sec = (startedAt0) => ((Date.now() - startedAt0) / 1000).toFixed(1);

    // 1. 元のタイルと ZIP
    const slug = 'large-check';
    const srcDir = nodePath.join(workDir, 'src');
    await fsp.mkdir(srcDir, { recursive: true });
    const entries = [];
    const mapJson = nodePath.join(srcDir, 'map.json');
    await fsp.writeFile(mapJson, JSON.stringify({ mapID: slug, title: 'large ' + slug, attr: 'test', lang: 'ja', width: 400, height: 300, gcps: [], edges: [] }));
    entries.push({ entryName: 'maps/' + slug + '.json', localPath: mapJson });
    const thumb = nodePath.join(srcDir, 'thumb.jpg');
    await fsp.writeFile(thumb, 'THUMB');
    entries.push({ entryName: 'tmbs/' + slug + '.jpg', localPath: thumb });
    let tileBytes = 0;
    const startedAt0 = Date.now();
    for (let i = 0; i < TILES; i++) {
      const p = nodePath.join(srcDir, 'tile-' + i + '.jpg');
      const fh = await fsp.open(p, 'w');
      for (let m = 0; m < TILE_MIB; m++) await fh.write(randomBytes(MiB));
      await fh.close();
      tileBytes += TILE_MIB * MiB;
      entries.push({ entryName: 'tiles/' + slug + '/0/0/' + i + '.jpg', localPath: p });
    }
    console.log('タイル ' + TILES + ' 枚 × ' + TILE_MIB + ' MiB（計 ' + (tileBytes / 1024 ** 3).toFixed(2) + ' GiB）を作成: ' + sec(startedAt0) + ' 秒');
    const zipPath = nodePath.join(workDir, 'large.zip');
    const startedAt1 = Date.now();
    await writeZipStreaming(zipPath, entries);
    const zipBytes = (await fsp.stat(zipPath)).size;
    console.log('ZIP の書き出し（writeZipStreaming）: ' + sec(startedAt1) + ' 秒・ZIP ' + (zipBytes / 1024 ** 3).toFixed(3) + ' GiB（2 GiB 超: ' + (zipBytes > 2 * 1024 ** 3) + '）');
    await fsp.rm(srcDir, { recursive: true, force: true });

    // 2. 取り込み
    const rssBeforeImport = process.memoryUsage().rss;
    peakRss = 0;
    const startedAt2 = Date.now();
    const result = await dataUploadService.extractZip(zipPath);
    const importSec = sec(startedAt2);
    assert.ok(result.mapData, 'extractZip が失敗: ' + JSON.stringify(result).slice(0, 300));
    const importPeakRss = peakRss;
    console.log('取り込み（extractZip）: ' + importSec + ' 秒');

    // 3. 取り込まれた内容
    const tilesDir = nodePath.join(${JSON.stringify(dataDir)}, 'tiles');
    let importedBytes = 0;
    let importedFiles = 0;
    const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = nodePath.join(dir, e.name); if (e.isDirectory()) walk(p); else { importedBytes += fs.statSync(p).size; importedFiles++; } } };
    walk(tilesDir);
    assert.equal(importedBytes, tileBytes, '取り込まれたタイルの合計が元と一致する');
    assert.equal(importedFiles, TILES);
    console.log(JSON.stringify({
      zipGiB: Number((zipBytes / 1024 ** 3).toFixed(3)),
      tilesGiB: Number((tileBytes / 1024 ** 3).toFixed(3)),
      importSeconds: Number(importSec),
      importPeakRssMiB: Math.round(importPeakRss / MiB),
      importRssGrowthMiB: Math.round((importPeakRss - rssBeforeImport) / MiB),
      baselineRssMiB: Math.round(rssBase / MiB),
      peakDiskUsedGiB: Number(((startFree - minFree) / 1024 ** 3).toFixed(2)),
    }));

    // 4. 小さなタイルが多い ZIP（1 ファイルあたりの費用）。同じ ZIP を adm-zip の extractAllTo（旧実装）でも展開して比べる
    const SMALL = Number(process.env.SMALL_TILES ?? 12000);
    if (SMALL > 0) {
      const { default: AdmZip } = await import('adm-zip');
      const { openZipArchive } = await import(${JSON.stringify(path.join(projectRoot, 'electron/utils/zipArchive.ts'))});
      const smallDir = nodePath.join(workDir, 'small-src');
      await fsp.mkdir(smallDir, { recursive: true });
      const smallEntries = [];
      const payload = randomBytes(20 * 1024);
      for (let i = 0; i < SMALL; i++) {
        const p = nodePath.join(smallDir, i + '.jpg');
        await fsp.writeFile(p, payload);
        smallEntries.push({ entryName: 'tiles/small/' + (i >> 7) + '/' + (i & 127) + '.jpg', localPath: p });
      }
      const smallZip = nodePath.join(workDir, 'small.zip');
      await writeZipStreaming(smallZip, smallEntries);
      await fsp.rm(smallDir, { recursive: true, force: true });
      const outNew = nodePath.join(workDir, 'small-new');
      const startedAt4 = Date.now();
      const archive = await openZipArchive(smallZip, 'Map package');
      await archive.extractAll(outNew);
      await archive.close();
      const newSec = sec(startedAt4);
      const outOld = nodePath.join(workDir, 'small-old');
      const startedAt5 = Date.now();
      new AdmZip(smallZip).extractAllTo(outOld, true);
      const oldSec = sec(startedAt5);
      console.log(JSON.stringify({ smallTiles: SMALL, smallTileKiB: 20, streamingExtractAllSeconds: Number(newSec), admZipExtractAllToSeconds: Number(oldSec) }));
    }
    clearInterval(sampler);
    console.log('zip large import check passed');
    process.exit(0);
  `);

  await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: [
      { find: 'electron', replacement: electronStub },
      { find: 'electron-store', replacement: storeStub },
    ]},
    build: {
      emptyOutDir: true, outDir, ssr: entryFile, target: 'node22',
      rollupOptions: {
        external: ['jimp', 'adm-zip'],
        output: { entryFileNames: 'entry.mjs', format: 'es' },
      },
    },
  });

  let stdout;
  try {
    ({ stdout } = await execFileAsync(process.execPath, [bundled], {
      cwd: projectRoot, timeout: 3 * 3600 * 1000, maxBuffer: 1024 * 1024 * 16,
    }));
  } catch (e) {
    if (e && e.stdout) process.stdout.write(e.stdout);
    if (e && e.stderr) process.stderr.write(String(e.stderr).slice(-4000));
    throw e;
  }
  process.stdout.write(stdout);
  if (!stdout.includes('zip large import check passed')) throw new Error('成功マーカーが出力されていない');
} finally {
  await rm(workDir, { recursive: true, force: true });
}
