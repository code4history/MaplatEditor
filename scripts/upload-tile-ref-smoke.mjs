// スモーク: 新規アップロード地図のタイル化直後にタイルが表示されない回帰の修正。
// originals-resolver-smoke・originals-lifecycle-smoke と同じ sandbox 方式 (vite SSR ビルド + electron/electron-store スタブ + saveFolder=一時dir) で
// MapEditService.save() の tmpCheck 分岐が返す MapSaveResult.url を behavioral に検証する。
// シナリオ:
//   Part A: MapSaveResult 型定義 (StorageAdapter.ts / src/electron.d.ts) に url?: string が
//           同期して追加されていること (恒久回帰防止)
//   Part B: tmpCheck 分岐 (新規原本アップロード) は恒久タイルURLを url として返し、
//           {z}/{x}/{y}.ext サフィックスが保持される (main process 側根拠)
//   Part C: 置換文字列 $ 特殊シーケンスハザード回帰 —
//           saveFolder パスに $& が含まれても恒久 URL が破損しない
//   Part D: 既存地図の通常更新 (tmpCheck=false) は url を含まない (無回帰)
//   Part E: clone は url を含むようになった  — 複製先タイルパスを指す恒久URLを返す
//   Part F: rename (改名、tmpCheck=false) は url を含まない (無回帰)
import { rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'vite';
import assert from 'node:assert/strict';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);

// ============================================================
// Part A: MapSaveResult 型定義の同期確認 (ビルド不要、ソース直接読取り)
// ============================================================
{
  const adapterSource = await readFile(
    path.join(projectRoot, 'electron/adapters/StorageAdapter.ts'),
    'utf8'
  );
  const rendererMirrorSource = await readFile(
    path.join(projectRoot, 'src/electron.d.ts'),
    'utf8'
  );
  assert.match(
    adapterSource,
    /\{ result: 'Success'; uid: string; slug: string; revision: number; url\?: string; previousTiles\?: \{ url: string; historyUrl: string; thumbnailCommit: ThumbnailCommitRecord \}; previousTileBackupFailed\?: boolean \}/,
    'StorageAdapter.ts の MapSaveResult.Success に url?: string が追加されているはず'
  );
  assert.match(
    rendererMirrorSource,
    /\{ result: 'Success'; uid: string; slug: string; revision: number; url\?: string; previousTiles\?: \{ url: string; historyUrl: string; thumbnailCommit: ThumbnailCommitRecord \}; previousTileBackupFailed\?: boolean \}/,
    'src/electron.d.ts (レンダラー側ミラー) の MapSaveResult.Success にも url?: string が同期追加されているはず'
  );
  console.log('ok: (Part A) MapSaveResult.Success.url?: string is defined in both StorageAdapter.ts and src/electron.d.ts');
}

const scratchRoot = path.join(projectRoot, '.tmp-smoke');
await mkdir(scratchRoot, { recursive: true });
// 注意: workDir 自体は vite のエイリアス解決 (electron/electron-store スタブの replacement パス) にも
// 使われるため、$ 特殊シーケンスを含めてはいけない(vite/rollup 内部の文字列置換処理が誤爆し、
// ビルド自体が壊れることを実測確認した)。Part C 用の $& 断片は、workDir 配下の
// 「実行時にのみ MapEditService.save() が扱う」サブディレクトリ名にのみ含める(下記 Part C 参照)。
const workDir = await makeSmokeScratch('upload-tile-ref-');
const entryFile = path.join(workDir, 'upload-tile-ref-smoke.ts');
const electronStubFile = path.join(workDir, 'electron-stub.ts');
const electronStoreStubFile = path.join(workDir, 'electron-store-stub.ts');
const outDir = path.join(workDir, 'dist');
const bundledFile = path.join(outDir, 'upload-tile-ref-smoke.mjs');

try {
  const settingsPath = path.join(projectRoot, 'electron/services/SettingsService.ts');
  const appSchemePath = path.join(projectRoot, 'electron/utils/appScheme.ts');
  const sqlitePath = path.join(projectRoot, 'electron/services/SqliteDataService.ts');
  const mapEditServicePath = path.join(projectRoot, 'electron/services/MapEditService.ts');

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
        getName() { return 'MaplatEditor'; },
        whenReady() { return Promise.resolve(); },
        exit(code?: number) { if (code && code !== 0) process.exitCode = code; },
      };
      export const dialog = {
        showOpenDialog() { return Promise.resolve({ canceled: true, filePaths: [] }); },
        showMessageBox() { return Promise.resolve({ response: 0 }); },
      };
      export const ipcMain = { handle() {} };
      export const BrowserWindow = class {
        static getAllWindows() { return []; }
        static fromWebContents() { return null; }
      };
      export const session = {
        defaultSession: {
          clearStorageData() { return Promise.resolve(); },
        },
      };
    `
  );
  await writeFile(
    electronStoreStubFile,
    `
      export default class Store<T extends Record<string, any>> {
        store: T;
        constructor(options: { defaults?: T } = {}) {
          this.store = { ...(options.defaults || {}) } as T;
        }
        get(key: string) { return this.store[key]; }
        set(key: string, value: any) { this.store[key as keyof T] = value; }
        has(key: string) { return Object.prototype.hasOwnProperty.call(this.store, key); }
      }
    `
  );

  await writeFile(
    entryFile,
    `
      import assert from 'node:assert/strict';
      import fs from 'fs-extra';
      import path from 'node:path';

      const { default: SettingsService } = await import(${JSON.stringify(settingsPath)});
      const { default: SqliteDataService } = await import(${JSON.stringify(sqlitePath)});
      const { default: MapEditService } = await import(${JSON.stringify(mapEditServicePath)});

      function setSaveFolder(dir: string) {
        SettingsService.set('saveFolder', dir);
        return { dataDir: dir, tileFolder: path.join(dir, 'tiles'), originalsDir: path.join(dir, 'originals') };
      }

      async function prepareTmpUpload(ext: string) {
        const tmpFolder = SettingsService.get('tmpFolder');
        const tmpTileFolder = path.join(tmpFolder, 'tiles');
        await fs.remove(tmpTileFolder);
        await fs.ensureDir(tmpTileFolder);
        await fs.writeFile(path.join(tmpTileFolder, 'original.' + ext), 'uploaded-original-bytes-' + ext);
        await fs.writeFile(path.join(tmpTileFolder, 'thumbnail.jpg'), 'thumb-bytes');
        return tmpTileFolder;
      }

      // #105・（同一 origin 化）でローカルタイル URL の契約は file:// から app://bundle/__local へ移った。
      // 実運用で url_ を作る MapUploadService.imageCutter と同じビルダー（electron/utils/appScheme.ts）で fixture を組む
      const { localFileUrl, appUrlToLocalPath } = await import(${JSON.stringify(appSchemePath)});

      // ============================================================
      // Part B: tmpCheck 分岐は恒久タイルURLを url として返し、
      // {z}/{x}/{y}.ext サフィックスが保持される
      // ============================================================
      {
        const { dataDir, tileFolder } = setSaveFolder(${JSON.stringify(path.join(workDir, 'data-part-b'))});
        await fs.ensureDir(dataDir);
        const tmpTileFolder = await prepareTmpUpload('png');
        // 実運用の url_ フォーマット (MapUploadService.imageCutter): tmpタイルURL + テンプレサフィックス
        const uploadedUrl = localFileUrl(tmpTileFolder) + '/{z}/{x}/{y}.png';

        const UID_B1 = 'b1111111-1111-4111-8111-111111111111';
        const saveB1 = await MapEditService.save({
          mapObject: {
            mapID: 'b1-new-upload', attr: { ja: '© Example' }, imageExtension: 'png', url_: uploadedUrl,
            gcps: [], edges: [], sub_maps: [],
          },
          tins: [],
          slug: 'b1-new-upload',
          uid: UID_B1,
          create: true,
        });
        assert.equal(saveB1.result, 'Success', 'tmpCheck 新規保存は Success のはず: ' + JSON.stringify(saveB1));
        assert.ok(typeof saveB1.url === 'string', 'tmpCheck 分岐は url を返すはず: ' + JSON.stringify(saveB1));

        const expectedPermanentPrefix = localFileUrl(path.join(tileFolder, UID_B1));
        assert.ok(
          saveB1.url.startsWith(expectedPermanentPrefix),
          'url は恒久タイルフォルダ(tiles/' + UID_B1 + ')を指すはず: ' + saveB1.url
        );
        assert.ok(
          saveB1.url.endsWith('/{z}/{x}/{y}.png'),
          'url は {z}/{x}/{y}.ext サフィックスを保持するはず: ' + saveB1.url
        );
        assert.ok(!saveB1.url.includes(tmpTileFolder), 'url は旧tmpパスを含まないはず: ' + saveB1.url);
        // #105 の契約 — 恒久 url は app://bundle/__local で、復号すると恒久タイルフォルダの実パスになる
        assert.ok(saveB1.url.startsWith('app://bundle/__local/'), 'url は app://bundle/__local の契約に従うはず (#105): ' + saveB1.url);
        assert.equal(
          appUrlToLocalPath(saveB1.url.slice(0, -'/{z}/{x}/{y}.png'.length)),
          path.join(tileFolder, UID_B1),
          'url の実パス部分は恒久タイルフォルダ(tiles/' + UID_B1 + ')へ復号されるはず: ' + saveB1.url
        );

        // バックエンドのファイル移動自体も既存どおり正しく完了していること (回帰確認)
        assert.ok(!(await fs.pathExists(tmpTileFolder)), 'tmpタイルフォルダは移動後に消えているはず');
        assert.ok(await fs.pathExists(path.join(tileFolder, UID_B1)), '恒久タイルフォルダが作られているはず');

        console.log('ok: (Part B) tmpCheck branch returns permanent tile url with {z}/{x}/{y}.ext suffix preserved ');
      }

      // ============================================================
      // Part C: 置換文字列 $ 特殊シーケンスハザード回帰
      // ============================================================
      {
        // workDir 自体が '$&' を含む (スクリプト冒頭で意図的に混入済み)。
        // saveFolder もその配下に作る。
        const { dataDir, tileFolder } = setSaveFolder(${JSON.stringify(path.join(workDir, 'data-part-c-$&-in-path'))});
        await fs.ensureDir(dataDir);
        const tmpTileFolder = await prepareTmpUpload('jpg');
        const uploadedUrl = localFileUrl(tmpTileFolder) + '/{z}/{x}/{y}.jpg';

        const UID_C1 = 'c1111111-1111-4111-8111-111111111111';
        const saveC1 = await MapEditService.save({
          mapObject: {
            mapID: 'c1-dollar-hazard', attr: { ja: '© Example' }, imageExtension: 'jpg', url_: uploadedUrl,
            gcps: [], edges: [], sub_maps: [],
          },
          tins: [],
          slug: 'c1-dollar-hazard',
          uid: UID_C1,
          create: true,
        });
        assert.equal(saveC1.result, 'Success');
        assert.ok(typeof saveC1.url === 'string');

        const expectedPermanentPrefix = localFileUrl(path.join(tileFolder, UID_C1));
        // $ 特殊シーケンスハザードが起きていれば、期待するプレフィックスと一致せず
        // 旧tmpパス断片 ($&) や欠落 ($1 等) が紛れ込む。文字列比較で直接検出する。
        assert.equal(
          saveC1.url,
          expectedPermanentPrefix + '/{z}/{x}/{y}.jpg',
          '$ を含む saveFolder パスでも置換文字列の特殊シーケンスとして解釈されず、' +
            '恒久URLがそのまま構築されるはず (置換は関数形式で行うこと): ' + saveC1.url
        );
        assert.ok(
          !saveC1.url.includes(tmpTileFolder),
          '$& ハザードで旧tmpパスが結果に紛れ込んでいないはず: ' + saveC1.url
        );
        // app://bundle/__local はセグメントを encodeURIComponent するため '$&' は '%24%26' として載る。
        // 復号すると '$&' を含む実パスへ正しく戻ること（置換ハザードの有無を実パスで確かめる）
        assert.ok(saveC1.url.includes('%24%26') && !saveC1.url.includes('$&'), 'app://bundle/__local では $& が符号化されるはず: ' + saveC1.url);
        assert.equal(
          appUrlToLocalPath(saveC1.url.slice(0, -'/{z}/{x}/{y}.jpg'.length)),
          path.join(tileFolder, UID_C1),
          '$ を含む saveFolder でも url は恒久タイルフォルダの実パスへ復号されるはず: ' + saveC1.url
        );
        console.log('ok: (Part C) $ characters in saveFolder path do not corrupt the permanent tile url (regex replacement hazard)');
      }

      // ============================================================
      // Part D: 既存地図の通常更新 (tmpCheck=false) は url を含まない (無回帰)
      // ============================================================
      {
        setSaveFolder(${JSON.stringify(path.join(workDir, 'data-part-d'))});
        const UID_D1 = 'd1111111-1111-4111-8111-111111111111';
        const createD1 = await MapEditService.save({
          mapObject: { mapID: 'd1-normal-map', attr: { ja: '© Example' }, imageExtension: 'jpg', gcps: [], edges: [], sub_maps: [] },
          tins: [],
          slug: 'd1-normal-map',
          uid: UID_D1,
          create: true,
        });
        assert.equal(createD1.result, 'Success');
        assert.equal(createD1.url, undefined, '新規作成でも url_(tmpCheck対象)が無ければ url は含まれないはず');

        const updateD1 = await MapEditService.save({
          mapObject: { mapID: 'd1-normal-map', attr: { ja: '© Example' }, imageExtension: 'jpg', gcps: [[[1, 1], [2, 2]]], edges: [], sub_maps: [] },
          tins: ['tooLessGcps'],
          slug: 'd1-normal-map',
          uid: UID_D1,
        });
        assert.equal(updateD1.result, 'Success', '通常更新は成功するはず: ' + JSON.stringify(updateD1));
        assert.equal(updateD1.url, undefined, '画像差し替えを伴わない通常更新は url を含まないはず ');
        console.log('ok: (Part D) normal update without a fresh upload omits url (no-regression)');
      }

      // ============================================================
      // Part E: clone は url を含むようになった。以前は「clone は
      // url を含まない」が正しい前提だったが、複製のタイル参照の変更が「複製保存後もレンダラーが
      // 複製元uidのタイルURLを保持し続ける」潜在不整合を修正した結果、clone 分岐も
      // (tmpCheck 分岐と同様に) 複製先タイルパスを指す恒久URLを返すようになった。
      // これは意図した仕様変更であり、旧アサーション(url===undefined)は本タスクの
      // 目的そのものと矛盾するため更新した。
      // ============================================================
      {
        const { tileFolder } = setSaveFolder(${JSON.stringify(path.join(workDir, 'data-part-e'))});
        const UID_E_SRC = 'e1111111-1111-4111-8111-111111111111';
        const tmpTileFolder = await prepareTmpUpload('jpg');
        const saveESrc = await MapEditService.save({
          mapObject: {
            mapID: 'e1-clone-src', attr: { ja: '© Example' }, imageExtension: 'jpg', url_: localFileUrl(tmpTileFolder) + '/{z}/{x}/{y}.jpg',
            gcps: [], edges: [], sub_maps: [],
          },
          tins: [],
          slug: 'e1-clone-src',
          uid: UID_E_SRC,
          create: true,
        });
        assert.equal(saveESrc.result, 'Success');
        assert.ok(typeof saveESrc.url === 'string', '複製元自体の新規保存は url を含むはず(前提確認)');

        const UID_E_DEST = 'e2222222-2222-4222-8222-222222222222';
        // 実際の MapEdit.vue の挙動 (duplicateFrom 経由で複製元の request 結果を
        // 丸ごと受け継ぐ) を模し、複製先の mapObject.url_ に複製元の恒久タイルURL(saveESrc.url)
        // を設定する。これが無いと clone 分岐の newTileUrl 構築ガード(url_ && url_.startsWith(...))
        // が発火せず、この smoke は url を含む新仕様を検証できない(designer が実測で
        // 発見した、旧 Part E 自体のカバレッジの欠落)。
        const saveEDest = await MapEditService.save({
          mapObject: { mapID: 'e1-clone-dest', attr: { ja: '© Example' }, imageExtension: 'jpg', url_: saveESrc.url, gcps: [], edges: [], sub_maps: [] },
          tins: [],
          slug: 'e1-clone-dest',
          uid: UID_E_DEST,
          copyFromUid: UID_E_SRC,
          create: true,
        });
        assert.equal(saveEDest.result, 'Success');
        assert.ok(typeof saveEDest.url === 'string', 'clone は url を含むようになったはず : ' + JSON.stringify(saveEDest));
        const expectedDestPrefix = localFileUrl(path.join(tileFolder, UID_E_DEST));
        assert.ok(
          saveEDest.url.startsWith(expectedDestPrefix),
          'url は複製先(' + UID_E_DEST + ')のタイルパスを指すはず(複製元ではない): ' + saveEDest.url
        );
        assert.ok(!saveEDest.url.includes(UID_E_SRC), 'url は複製元(' + UID_E_SRC + ')のパスを含まないはず: ' + saveEDest.url);
        assert.ok(await fs.pathExists(path.join(tileFolder, UID_E_DEST)), '複製先タイルフォルダ自体は作られているはず(既存動作)');
        console.log('ok: (Part E) clone now returns a permanent url pointing to the destination tile path ');
      }

      // ============================================================
      // Part F: rename (改名、tmpCheck=false) は url を含まない (無回帰)
      // ============================================================
      {
        setSaveFolder(${JSON.stringify(path.join(workDir, 'data-part-f'))});
        const UID_F1 = 'f1111111-1111-4111-8111-111111111111';
        const tmpTileFolder = await prepareTmpUpload('jpg');
        const createF1 = await MapEditService.save({
          mapObject: {
            mapID: 'f1-rename-src', attr: { ja: '© Example' }, imageExtension: 'jpg', url_: localFileUrl(tmpTileFolder) + '/{z}/{x}/{y}.jpg',
            gcps: [], edges: [], sub_maps: [],
          },
          tins: [],
          slug: 'f1-rename-src',
          uid: UID_F1,
          create: true,
        });
        assert.equal(createF1.result, 'Success');

        const renameF1 = await MapEditService.save({
          mapObject: { mapID: 'f1-renamed', attr: { ja: '© Example' }, imageExtension: 'jpg', gcps: [], edges: [], sub_maps: [] },
          tins: [],
          slug: 'f1-renamed',
          uid: UID_F1,
        });
        assert.equal(renameF1.result, 'Success', 'rename は成功するはず: ' + JSON.stringify(renameF1));
        assert.equal(renameF1.url, undefined, 'rename (tmpCheck=false) は url を含まないはず ');
        console.log('ok: (Part F) rename omits url (no-regression)');
      }

      // ファイル交換途中の失敗・DB の競合はどちらも保存前の内容と再試行用の画像を保持する。
      {
        const { tileFolder, originalsDir } = setSaveFolder(${JSON.stringify(path.join(workDir, 'data-rollback'))});
        const uid = 'f2222222-2222-4222-8222-222222222222';
        const tmp = await prepareTmpUpload('png');
        const request = {
          uid, slug: 'rollback', tins: [],
          mapObject: { mapID: 'rollback', attr: 'test', width: 400, height: 300, imageExtension: 'png',
            url_: localFileUrl(tmp) + '/{z}/{x}/{y}.png', gcps: [], edges: [], sub_maps: [] },
        };
        await fs.outputFile(path.join(tmp, '0/0/0.png'), 'A');
        assert.equal((await MapEditService.save({ ...request, create: true })).result, 'Success');
        await prepareTmpUpload('png');
        await fs.outputFile(path.join(tmp, '0/0/0.png'), 'B');
        request.mapObject.width = 600;
        const move = fs.move;
        let failed = false;
        fs.move = async (from, to, ...args) => {
          if (!failed && to === path.join(originalsDir, uid + '.png')) {
            failed = true;
            throw new Error('simulated original move failure');
          }
          return move(from, to, ...args);
        };
        try {
          assert.equal((await MapEditService.save(request)).result, 'Error');
          assert.ok(failed);
        } finally {
          fs.move = move;
        }
        const unchanged = async () => {
          const saved = await SqliteDataService.findMap(uid);
          assert.equal(saved.width, 400);
          assert.equal(saved.revision, 1);
          assert.equal(await fs.readFile(path.join(tileFolder, uid, '0/0/0.png'), 'utf8'), 'A');
          assert.equal(await fs.readFile(path.join(tmp, '0/0/0.png'), 'utf8'), 'B');
        };
        await unchanged();
        assert.equal((await MapEditService.save({ ...request, expectedRevision: 0 })).error, 'revision-conflict');
        await unchanged();
        // 別ドライブでも旧版の退避コピーに失敗した場合は警告し、新しい画像の保存を確定する。
        const { stat, copy } = fs;
        const warn = console.warn;
        let partial;
        let warned = false;
        fs.stat = async file => file === tmp ? { dev: -1 } : stat(file);
        fs.copy = async (from, to, ...args) => {
          if (path.basename(from) === 'outgoing') {
            partial = to;
            await fs.outputFile(path.join(to, 'partial'), 'incomplete');
            throw new Error('simulated copy failure');
          }
          return copy(from, to, ...args);
        };
        console.warn = (...args) => {
          if (args[0] === '[mapImageSave] previous tile backup failed') warned = true;
        };
        try {
          const saved = await MapEditService.save({ ...request, keepPreviousTiles: true });
          assert.equal(saved.result, 'Success');
          assert.equal(saved.previousTiles, undefined);
          assert.ok(partial);
          assert.equal(await fs.pathExists(partial), false);
          assert.ok(warned);
          assert.deepEqual(await fs.readdir(tileFolder), [uid]);
          const current = await SqliteDataService.findMap(uid);
          assert.equal(current.width, 600);
          assert.equal(current.revision, 2);
          assert.equal(await fs.readFile(path.join(tileFolder, uid, '0/0/0.png'), 'utf8'), 'B');
          assert.equal(await fs.pathExists(tmp), false);
        } finally {
          fs.stat = stat;
          fs.copy = copy;
          console.warn = warn;
        }
        console.log('ok: image save rolls back on file failure and revision conflict');
      }

      console.log('upload tile ref smoke passed');
      process.exit(0);
    `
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
          'pwa-asset-generator',
          '@maplat/tin',
          '@maplat/transform',
        ],
        output: {
          entryFileNames: 'upload-tile-ref-smoke.mjs',
          format: 'es',
        },
      },
    },
  });

  const { stdout } = await execFileAsync(process.execPath, [bundledFile], {
    cwd: projectRoot,
    timeout: 180000,
    maxBuffer: 1024 * 1024 * 8,
  });
  console.log(stdout);
  console.log('upload tile ref smoke passed');
} finally {
  await rm(workDir, { recursive: true, force: true });
}
