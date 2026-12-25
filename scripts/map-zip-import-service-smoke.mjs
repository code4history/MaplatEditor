// 地図データの ZIP のインポート（地図の一覧から。MapZipImportService）の、4 つの道を固定する。
//   成功   … 登録した ID が返る。同じ ID があれば別の ID（-2）で登録し、元の ID も返す
//   中断   … 展開の途中で中断を頼むと Canceled。地図の行・タイル・サムネイル・作業フォルダが何も残らない
//   失敗   … 壊れた・欠けた ZIP は Error（理由のコード）。何も残らない
//   選び違い … アプリの ZIP は、調べる段で AppZip として止める（何も展開しない・何も登録しない）
// アプリの ZIP のインポートと同じ形（調べる → 取り込む。中断の札は webContents ごと）。
import assert from 'node:assert/strict';
import { rm, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
await mkdir(path.join(projectRoot, '.tmp-smoke'), { recursive: true });
const workDir = await makeSmokeScratch('map-zip-import-service-');
const entryFile = path.join(workDir, 'entry.ts');
const electronStub = path.join(workDir, 'electron-stub.ts');
const storeStub = path.join(workDir, 'electron-store-stub.ts');
const outDir = path.join(workDir, 'dist');
const bundled = path.join(outDir, 'entry.mjs');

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
    import nodePath from 'node:path';
    import nodeFs from 'node:fs';
    import AdmZip from 'adm-zip';

    const workDir = ${JSON.stringify(workDir)};
    const dataDir = ${JSON.stringify(dataDir)};
    const tmpDir = ${JSON.stringify(tmpDir)};

    const { default: SettingsService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/SettingsService.ts'))});
    SettingsService.set('saveFolder', dataDir);
    SettingsService.set('tmpFolder', tmpDir);
    const { default: SqliteDataService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/SqliteDataService.ts'))});
    const { default: service } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/MapZipImportService.ts'))});

    const SENDER = 7;
    let onProgress: (() => void) | null = null;
    const win = { webContents: { send() { onProgress?.(); } }, isDestroyed() { return false; } } as any;

    const makeMapZip = (slug: string, opts: { noTiles?: boolean; app?: boolean } = {}) => {
      const zip = new AdmZip();
      if (opts.app) {
        zip.addFile('apps/' + slug + '.json', Buffer.from(JSON.stringify({ appID: slug })));
      } else {
        zip.addFile('maps/' + slug + '.json', Buffer.from(JSON.stringify({
          mapID: slug, title: '見本の地図 ' + slug, attr: 'test', lang: 'ja', width: 400, height: 300, gcps: [], edges: [],
        })));
        zip.addFile('tmbs/' + slug + '.jpg', Buffer.from('THUMB:' + slug));
        if (!opts.noTiles) {
          // 展開の途中で中断を頼めるよう、複数の entry を入れる
          for (let i = 0; i < 6; i++) zip.addFile('tiles/' + slug + '/0/0/' + i + '.jpg', Buffer.alloc(64 * 1024, i));
        }
      }
      const p = nodePath.join(workDir, slug + '-' + Math.random().toString(36).slice(2) + '.zip');
      zip.writeZip(p);
      return p;
    };

    const mapCount = async () => ((await SqliteDataService.getDb()).prepare('SELECT COUNT(*) AS n FROM maps').get() as any).n as number;
    const listDir = (dir: string) => (nodeFs.existsSync(dir) ? nodeFs.readdirSync(dir).sort() : []);
    // 何も残っていない: 地図の行・タイルとサムネイルの置き場・展開の作業フォルダ
    const snapshot = async () => ({
      maps: await mapCount(),
      tiles: listDir(nodePath.join(dataDir, 'tiles')),
      tmbs: listDir(nodePath.join(dataDir, 'tmbs')),
      work: listDir(nodePath.join(tmpDir, 'zip')),
    });

    // ---- 選び違い: アプリの ZIP は調べる段で止める ----
    {
      const before = await snapshot();
      const inspected = await service.inspect(makeMapZip('some-app', { app: true }));
      assert.equal(inspected.result, 'Error');
      assert.equal(inspected.err, 'AppZip', 'アプリの ZIP は AppZip（アプリの一覧のインポートで開くよう案内する）');
      assert.deepEqual(await snapshot(), before, 'アプリの ZIP を渡しても何も残さない');
      console.log('ok: an app ZIP is stopped at inspect (AppZip) and nothing is written');
    }

    // ---- 成功 ----
    let firstUid = '';
    {
      const inspected = await service.inspect(makeMapZip('sample-map'));
      assert.equal(inspected.result, 'Ready');
      assert.ok(inspected.sessionId && inspected.fileName.endsWith('.zip'));
      const result = await service.run(win, SENDER, inspected.sessionId);
      assert.equal(result.result, 'Success', JSON.stringify(result));
      assert.equal(result.slug, 'sample-map');
      assert.equal(result.requestedSlug, 'sample-map');
      assert.equal(result.title, '見本の地図 sample-map');
      assert.ok(result.uid);
      firstUid = result.uid;
      assert.equal(await mapCount(), 1);
      // 調べた結果は使い切り（もう一度走らせても取り込まない）
      const again = await service.run(win, SENDER, inspected.sessionId);
      assert.equal(again.result, 'Error');
      assert.equal(again.err, 'Changed');
      assert.equal(await mapCount(), 1);
      console.log('ok: success returns the registered id, and a session is single-use');
    }

    // ---- 同じ ID: 別の ID で登録し、元の ID も返す（既存の地図は変えない） ----
    {
      const inspected = await service.inspect(makeMapZip('sample-map'));
      const result = await service.run(win, SENDER, inspected.sessionId);
      assert.equal(result.result, 'Success', JSON.stringify(result));
      assert.equal(result.requestedSlug, 'sample-map', '元の ID を返す（画面が「同じ ID があったため」と書く）');
      assert.equal(result.slug, 'sample-map-2', '別の ID で登録する');
      assert.notEqual(result.uid, firstUid);
      assert.equal(await mapCount(), 2);
      const existing = await SqliteDataService.findMapBySlug('sample-map');
      assert.equal(existing?.uid, firstUid, '既存の地図はそのまま');
      console.log('ok: a same-id map is registered under a new id and reports both ids');
    }

    // ---- 中断（展開の途中）: 何も残さない ----
    {
      const before = await snapshot();
      const inspected = await service.inspect(makeMapZip('to-cancel'));
      assert.equal(inspected.result, 'Ready');
      // 展開の進み具合が届いた時点（登録の前）で、中断を頼む
      onProgress = () => { onProgress = null; assert.equal(service.cancel(SENDER).ok, true, '走っている間の中断は受理される'); };
      const result = await service.run(win, SENDER, inspected.sessionId);
      onProgress = null;
      assert.equal(result.result, 'Canceled', JSON.stringify(result));
      assert.equal(result.residue, undefined, '残りは無い');
      assert.deepEqual(await snapshot(), before, '中断したら、地図の行・タイル・サムネイル・作業フォルダが何も残らない');
      assert.equal(await SqliteDataService.findMapBySlug('to-cancel'), null);
      console.log('ok: interrupting during extraction leaves no map row, tiles, thumbnails or work folder');
    }

    // ---- 中断の口は、走っているものだけを指す ----
    {
      assert.deepEqual(service.cancel(SENDER), { ok: false, reason: 'idle' });
      console.log('ok: cancel with nothing running is idle');
    }

    // ---- 失敗（タイルの無い ZIP）: 理由のコードを返し、何も残さない ----
    {
      const before = await snapshot();
      const inspected = await service.inspect(makeMapZip('no-tiles', { noTiles: true }));
      assert.equal(inspected.result, 'Ready');
      const result = await service.run(win, SENDER, inspected.sessionId);
      assert.equal(result.result, 'Error');
      assert.equal(result.err, 'NoTile');
      assert.deepEqual(await snapshot(), before, '失敗したら、何も残らない');
      console.log('ok: a broken zip reports its reason and leaves nothing');
    }

    // ---- 壊れたファイル: 調べる段で理由を返す ----
    {
      const broken = nodePath.join(workDir, 'broken.zip');
      nodeFs.writeFileSync(broken, 'this is not a zip');
      const before = await snapshot();
      const inspected = await service.inspect(broken);
      assert.equal(inspected.result, 'Error');
      assert.equal(inspected.err, 'Corrupt');
      assert.deepEqual(await snapshot(), before);
      console.log('ok: a corrupt file is reported at inspect');
    }
    console.log('map zip import service OK');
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

  const { stdout } = await execFileAsync(process.execPath, [bundled], {
    cwd: projectRoot, timeout: 180000, maxBuffer: 1024 * 1024 * 8,
  });
  process.stdout.write(stdout);
  console.log('map zip import service smoke passed');
} finally {
  await rm(workDir, { recursive: true, force: true });
}
