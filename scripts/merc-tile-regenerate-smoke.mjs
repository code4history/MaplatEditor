// スモーク: メルカトルタイルの作り直し（MaplatEditor#434）。
// 作り直しで範囲・ズームが狭まっても前の版のタイルが残らないこと、失敗したら前のタイルセットが
// そのまま使えること、異常終了で残った作業用の置き場が起動時に片付くことを検証する。
import { rm, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const scratchRoot = path.join(projectRoot, '.tmp-smoke');
await mkdir(scratchRoot, { recursive: true });
const workDir = await makeSmokeScratch('merc-tile-regenerate-');
const entryFile = path.join(workDir, 'merc-tile-regenerate-smoke.ts');
const electronStubFile = path.join(workDir, 'electron-stub.ts');
const electronStoreStubFile = path.join(workDir, 'electron-store-stub.ts');
const outDir = path.join(workDir, 'dist');
const bundledFile = path.join(outDir, 'merc-tile-regenerate-smoke.mjs');

try {
  const dataDir = path.join(workDir, 'data');
  const exportDir = path.join(workDir, 'export-out');
  await mkdir(dataDir, { recursive: true });
  await mkdir(exportDir, { recursive: true });

  const settingsPath = path.join(projectRoot, 'electron/services/SettingsService.ts');
  const sqlitePath = path.join(projectRoot, 'electron/services/SqliteDataService.ts');
  const wmtsServicePath = path.join(projectRoot, 'electron/services/WmtsGeneratorService.ts');
  const appExportServicePath = path.join(projectRoot, 'electron/services/AppExportService.ts');
  const appPreviewServicePath = path.join(projectRoot, 'electron/services/AppPreviewService.ts');

  await writeFile(
    electronStubFile,
    `
      export const app = {
        getPath(name: string) {
          if (name === 'documents') return ${JSON.stringify(path.join(workDir, 'documents'))};
          if (name === 'temp') return ${JSON.stringify(path.join(workDir, 'temp'))};
          if (name === 'appData') return ${JSON.stringify(path.join(workDir, 'appData'))};
          return ${JSON.stringify(workDir)};
        },
        getName() { return 'MaplatEditorSmoke'; },
        whenReady() { return Promise.resolve(); },
        exit() {},
      };
      export const ipcMain = { handle() {}, removeHandler() {} };
      export const dialog = {
        async showSaveDialog(_win: any, _opts: any) {
          return (globalThis as any).__nextDialogResult || { canceled: true, filePath: undefined };
        },
        async showMessageBox() { return { response: 0 }; },
        async showOpenDialog() { return { canceled: true, filePaths: [] }; },
      };
      export const BrowserWindow = class {
        static fromWebContents() { return { webContents: { send() {} } }; }
        static getAllWindows() { return []; }
      };
      export const session = { defaultSession: { clearStorageData() { return Promise.resolve(); } } };
      export const shell = { trashItem(_path: string) { return Promise.resolve(); } };
    `,
  );
  await writeFile(
    electronStoreStubFile,
    `
      export default class Store<T extends Record<string, any>> {
        store: T;
        constructor(options: { defaults?: T } = {}) { this.store = { ...(options.defaults || {}) } as T; }
        get(key: string) { return this.store[key]; }
        set(key: string, value: any) { this.store[key as keyof T] = value; }
        has(key: string) { return Object.prototype.hasOwnProperty.call(this.store, key); }
      }
    `,
  );

  await writeFile(
    entryFile,
    `
      import assert from 'node:assert/strict';
      import path from 'node:path';
      import fs from 'node:fs/promises';
      import fse from 'fs-extra';
      // @ts-ignore
      import Tin from '@maplat/tin';
      import { Jimp } from 'jimp';

      const { default: SettingsService } = await import(${JSON.stringify(settingsPath)});
      SettingsService.set('saveFolder', ${JSON.stringify(dataDir)});
      const wmts = await import(${JSON.stringify(wmtsServicePath)});
      const WmtsGeneratorService = wmts.default;

      async function makeTin(gcps) {
        const tin = new Tin({ useV2Algorithm: true });
        tin.setWh([400, 300]);
        tin.setStrictMode('strict');
        tin.setVertexMode('plain');
        tin.setPoints(gcps);
        tin.setEdges([]);
        await tin.updateTinAsync();
        return tin.getCompiled();
      }
      // 広い範囲（前の版）と、離れた場所の狭い範囲（直した後の版）
      const wide = await makeTin([
        [[0, 0], [15550000, 4160000]], [[400, 0], [15560000, 4160000]], [[400, 300], [15560000, 4150000]],
      ]);
      const narrow = await makeTin([
        [[0, 0], [15500000, 4100000]], [[400, 0], [15502000, 4100000]], [[400, 300], [15502000, 4098500]],
      ]);

      const mercRoot = path.join(${JSON.stringify(dataDir)}, 'merc');
      const originalsDir = path.join(${JSON.stringify(dataDir)}, 'originals');
      await fse.ensureDir(originalsDir);
      const SRC = 'aaaaaaaa-1111-4111-8111-111111111111';
      await fs.writeFile(path.join(originalsDir, SRC + '.jpg'), await new Jimp({ width: 400, height: 300, color: 0xff0000ff }).getBuffer('image/jpeg'));

      const gen = (tin, target) => WmtsGeneratorService.generate(undefined, SRC, SRC + '-slug', 400, 300, tin, 'jpg', 'h', target);
      async function listFiles(dir) {
        const out = [];
        async function walk(d, rel) {
          for (const e of await fs.readdir(d, { withFileTypes: true })) {
            if (e.isDirectory()) await walk(path.join(d, e.name), rel + e.name + '/');
            else out.push(rel + e.name);
          }
        }
        await walk(dir, '');
        return out.sort();
      }

      const T = 'bbbbbbbb-1111-4111-8111-111111111111';
      const REF = 'cccccccc-2222-4222-8222-222222222222';

      // (1) 範囲が変わる作り直し: 結果は、初めてその版で作った置き場と同じ（前の版のタイルが 1 枚も残らない）
      assert.equal((await gen(wide, T)).err, undefined);
      const wideFiles = await listFiles(path.join(mercRoot, T));
      assert.ok(wideFiles.length > 2, 'wide のタイルが出来るはず');
      assert.equal((await gen(narrow, REF)).err, undefined);
      const r = await gen(narrow, T);
      assert.equal(r.err, undefined, String(r.err));
      const regenerated = await listFiles(path.join(mercRoot, T));
      const fresh = await listFiles(path.join(mercRoot, REF));
      assert.deepEqual(regenerated, fresh, '(1) 作り直し後の置き場は、新しい版だけのタイルであるはず（前の版の分が残らない）');
      assert.ok(!regenerated.some((f) => wideFiles.includes(f) && f !== 'tilejson.json'), '(1) 前の版にだけあったタイルが無いはず');
      const tj = await fse.readJson(path.join(mercRoot, T, 'tilejson.json'));
      assert.deepEqual(tj, r.tileJson, '(1) tilejson.json は新しい版');
      const leftovers = (await fs.readdir(mercRoot)).filter((n) => n.startsWith('.'));
      assert.deepEqual(leftovers, [], '(1) 作業用の置き場・退避は残らない: ' + leftovers);
      console.log('ok: (1) 範囲が狭まる作り直しで前の版のタイルが残らない');

      // (2) 失敗: 完成の直前（tilejson.json の書き込み）で失敗しても、前のタイルセットと tilejson.json はそのまま
      const before = new Map();
      for (const f of await listFiles(path.join(mercRoot, T))) before.set(f, await fs.readFile(path.join(mercRoot, T, f)));
      const origOutputJson = fse.outputJson;
      fse.outputJson = async () => { throw new Error('injected failure'); };
      let failed;
      try { failed = await gen(wide, T); } finally { fse.outputJson = origOutputJson; }
      assert.ok(failed.err, '(2) 失敗が返るはず');
      const after = await listFiles(path.join(mercRoot, T));
      assert.deepEqual(after, [...before.keys()], '(2) 失敗しても前のタイルセットのファイル一覧は変わらない');
      for (const [f, buf] of before) assert.ok(buf.equals(await fs.readFile(path.join(mercRoot, T, f))), '(2) 中身も変わらない: ' + f);
      assert.deepEqual((await fs.readdir(mercRoot)).filter((n) => n.startsWith('.')), [], '(2) 失敗した作業用の置き場は片付く');
      // 失敗の途中経過（作業用の置き場の残骸）が次の作り直しの邪魔をしない
      await fse.ensureDir(path.join(mercRoot, '.' + T + '.importwork', '99', '9'));
      await fs.writeFile(path.join(mercRoot, '.' + T + '.importwork', '99', '9', '9.png'), 'stale');
      assert.equal((await gen(narrow, T)).err, undefined);
      assert.deepEqual(await listFiles(path.join(mercRoot, T)), fresh, '(2) 古い作業用の置き場の中身は混ざらない');
      console.log('ok: (2) 失敗しても前のタイルセットが使え、残骸は混ざらない');

      // (3) 初回の生成の失敗は、置き場を作らない
      const NEW = 'dddddddd-3333-4333-8333-333333333333';
      fse.outputJson = async () => { throw new Error('injected failure'); };
      try { assert.ok((await gen(wide, NEW)).err); } finally { fse.outputJson = origOutputJson; }
      assert.ok(!(await fse.pathExists(path.join(mercRoot, NEW))), '(3) 失敗した初回生成は置き場を残さない');
      assert.deepEqual((await fs.readdir(mercRoot)).filter((n) => n.startsWith('.')), [], '(3) 作業用の置き場も残らない');
      console.log('ok: (3) 初回の失敗は置き場を残さない');

      // (4) 起動時の回収: 異常終了で残った作業用の置き場を片付け、置き場が無い退避は戻す
      assert.equal(typeof wmts.cleanupMercWorkFolders, 'function', 'cleanupMercWorkFolders が export されているはず');
      await fse.ensureDir(path.join(mercRoot, '.orphan.importwork', '1'));
      await fse.ensureDir(path.join(mercRoot, '.gone.importwork.retired', '1'));
      await fs.writeFile(path.join(mercRoot, '.gone.importwork.retired', '1', 'a.png'), 'old');
      await fse.ensureDir(path.join(mercRoot, '.' + T + '.importwork.retired'));
      await wmts.cleanupMercWorkFolders(mercRoot);
      assert.ok(!(await fse.pathExists(path.join(mercRoot, '.orphan.importwork'))), '(4) 作業用の置き場は消える');
      assert.ok(!(await fse.pathExists(path.join(mercRoot, '.' + T + '.importwork.retired'))), '(4) 置き場が健在なら退避は消える');
      assert.equal(await fs.readFile(path.join(mercRoot, 'gone', '1', 'a.png'), 'utf8'), 'old', '(4) 置き場が無い退避は置き場へ戻る');
      assert.deepEqual(await listFiles(path.join(mercRoot, T)), fresh, '(4) 健在な置き場には触れない');
      console.log('ok: (4) 起動時の回収');

      // (5) 中断: 中断の札を途中で立てると、途中のタイルは残らず、今あるタイルセットもそのまま。
      //     タイルを 1 枚作るごとに札を見るので、3 回目の確認で立てる
      const genWith = (tin, target, token) => WmtsGeneratorService.generate(undefined, SRC, SRC + '-slug', 400, 300, tin, 'jpg', 'h', target, undefined, token);
      const countingToken = (stopAt, commits = true) => {
        let looks = 0;
        return { get interrupted() { return ++looks >= stopAt; }, tryCommit() { return commits; } };
      };
      const beforeCancel = new Map();
      for (const f of await listFiles(path.join(mercRoot, T))) beforeCancel.set(f, await fs.readFile(path.join(mercRoot, T, f)));
      const interrupted = await genWith(wide, T, countingToken(3));
      assert.equal(interrupted.interrupted, true, '(5) 中断を返すはず: ' + JSON.stringify(interrupted.err));
      assert.equal(interrupted.err, undefined, '(5) 中断は失敗ではない');
      assert.equal(interrupted.tileJson, undefined, '(5) 中断なら tileJson は無い');
      assert.deepEqual(await listFiles(path.join(mercRoot, T)), [...beforeCancel.keys()], '(5) 中断しても今のタイルセットのファイル一覧は変わらない');
      for (const [f, buf] of beforeCancel) assert.ok(buf.equals(await fs.readFile(path.join(mercRoot, T, f))), '(5) 中身も変わらない: ' + f);
      assert.deepEqual((await fs.readdir(mercRoot)).filter((n) => n.startsWith('.')), [], '(5) 途中の作業用の置き場は片付く');
      // 初回の生成の中断は、置き場を作らない
      const FIRST = 'eeeeeeee-4444-4444-8444-444444444444';
      const interruptedFirst = await genWith(wide, FIRST, countingToken(2));
      assert.equal(interruptedFirst.interrupted, true);
      assert.ok(!(await fse.pathExists(path.join(mercRoot, FIRST))), '(5) 中断した初回生成は置き場を残さない');
      assert.deepEqual((await fs.readdir(mercRoot)).filter((n) => n.startsWith('.')), [], '(5) 作業用の置き場も残らない');
      // 全部作り終えたあとで中断が先に届いていたら（確定できない）、差し替えずに中断になる
      const lateCancel = await genWith(wide, T, countingToken(Number.MAX_SAFE_INTEGER, false));
      assert.equal(lateCancel.interrupted, true, '(5) 確定の前に中断が届いたら中断');
      assert.deepEqual(await listFiles(path.join(mercRoot, T)), [...beforeCancel.keys()], '(5) 差し替えていない');
      // 中断が来なければ、枚数を返して通常どおり終わる
      const done = await genWith(narrow, T, countingToken(Number.MAX_SAFE_INTEGER));
      assert.equal(done.err, undefined);
      assert.equal(done.interrupted, undefined);
      assert.ok(done.tileCount > 0, '(5) 作った枚数を返す');
      assert.equal(done.tileCount, (await listFiles(path.join(mercRoot, T))).filter((f) => f.endsWith('.png')).length, '(5) 枚数は置き場の PNG の数と同じ');
      console.log('ok: (5) 中断は途中のタイルを残さず、今のタイルセットも変えない');
    `,
  );

  await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: [
        { find: 'electron', replacement: electronStubFile },
        { find: 'electron-store', replacement: electronStoreStubFile },
      ],
    },
    build: {
      emptyOutDir: true,
      outDir,
      ssr: entryFile,
      target: 'node22',
      rollupOptions: {
        external: [
          'jimp',
          'adm-zip',
          'pwa-asset-generator',
          '@maplat/tin',
          '@maplat/transform',
        ],
        output: { entryFileNames: 'merc-tile-regenerate-smoke.mjs', format: 'es' },
      },
    },
  });

  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const { stdout } = await execFileAsync(process.execPath, [bundledFile], {
    cwd: projectRoot,
    timeout: 180000,
    maxBuffer: 1024 * 1024 * 8,
  });
  console.log(stdout);
  console.log('merc tile regenerate smoke: process exited cleanly');
} finally {
  await rm(workDir, { recursive: true, force: true });
}
