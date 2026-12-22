// 地図画像の取り込みを中断したあとの後始末（MaplatEditor#92）
//
// 検証する受け入れ条件:
//   case 1  札（ImportCancelToken）の勝敗は 1 点で決まる。
//         - 完了が先に確定したら中断は却下され、取り込んだ結果が残る
//         - 中断が先に受理されたら確定は行わない
//   case 2  タイル生成の途中で中断したら、結果は { err: 'Interrupted' }。
//         生成途中のタイル・一時ファイル（作業フォルダ）は残らない
//   case 3  中断のあいだも **取り込み前の outFolder は壊さない**（取り込み前の状態に戻る）。
//         取り込み前の下書きタイルはバイト単位でそのまま残る
//   case 4  確定の直前（最後の確認点）で受理された中断でも、確定は行わず
//         取り込み前の状態へ戻る
//   case 5  確定より後に届いた中断は却下され、成功の結果（生成物）が残る
//   case 6  失敗（デコード不能）でも取り込み前の outFolder は壊さない
//   case 7  成功したときだけ outFolder に生成物が揃い、作業フォルダは残らない
//         （従来の「取り込みが進めば outFolder は作り直される」の非回帰）
//   case 8  IPC 経路（mapupload:showMapSelectDialog / mapupload:cancelMapImport）でも
//         同じ後始末になる（renderer から届く中断の口）
//   case 9  確定（差し替え）が失敗しても取り込み前の outFolder は壊さない
//         （置き場が使用中で退けられない / 作業フォルダを据えられない、のどちらでも）
//   case 10 確定の途中で落ちて残った退避フォルダは、起動時の回収が置き場へ戻す
//         （置き場が健在なとき・下書きが無いときは戻さない＝残骸として消される側）
//
// サンドボックス方式は / auto-decode-limits smoke と同じ（vite SSR + electron / electron-store スタブ）。
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const scratchRoot = path.join(projectRoot, '.tmp-smoke');
await mkdir(scratchRoot, { recursive: true });
const workDir = await makeSmokeScratch('map-import-cancel-');
const entryFile = path.join(workDir, 'map-import-cancel-smoke.ts');
const electronStubFile = path.join(workDir, 'electron-stub.ts');
const electronStoreStubFile = path.join(workDir, 'electron-store-stub.ts');
const outDir = path.join(workDir, 'dist');
const bundledFile = path.join(outDir, 'map-import-cancel-smoke.mjs');

const dataDir = path.join(workDir, 'data');
await mkdir(dataDir, { recursive: true });

await writeFile(
  electronStubFile,
  `
    const handlers = new Map();
    export const __handlers = handlers;
    globalThis.__nextImagePath = null;
    export const app = {
      getPath(name) {
        if (name === 'documents') return ${JSON.stringify(path.join(workDir, 'documents'))};
        if (name === 'temp') return ${JSON.stringify(path.join(workDir, 'temp'))};
        return ${JSON.stringify(workDir)};
      },
      getName() { return 'MaplatEditorSmoke'; },
    };
    export const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) };
    export const dialog = {
      async showOpenDialog() {
        const p = globalThis.__nextImagePath;
        if (!p) return { canceled: true, filePaths: [] };
        return { canceled: false, filePaths: [p] };
      },
    };
    export const BrowserWindow = class {
      constructor() { this.webContents = { id: 1, send() {} }; }
      static fromWebContents(sender) {
        const w = new BrowserWindow();
        if (sender && typeof sender.id === 'number') w.webContents.id = sender.id;
        return w;
      }
    };
    export const session = { defaultSession: { webRequest: { onBeforeRequest: () => {} } } };
  `,
);
await writeFile(
  electronStoreStubFile,
  `
    export default class Store {
      constructor(options = {}) { this.store = { ...(options.defaults || {}) }; }
      get(key) { return this.store[key]; }
      set(key, value) { this.store[key] = value; }
      has(key) { return Object.prototype.hasOwnProperty.call(this.store, key); }
    }
  `,
);

await writeFile(
  entryFile,
  `
    import nodeFs from 'node:fs';
    import fs from 'node:fs/promises';
    import nodePath from 'node:path';
    import assert from 'node:assert/strict';
    import { Jimp } from 'jimp';

    const workDir = ${JSON.stringify(workDir)};
    const dataDir = ${JSON.stringify(dataDir)};
    const projectRoot = ${JSON.stringify(projectRoot)};

    const { default: SettingsService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/SettingsService.ts'))});
    SettingsService.set('saveFolder', dataDir);
    SettingsService.set('lang', 'ja');

    const { imageCutter } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/MapUploadService.ts'))});
    const { commitWorkFolder, recoverRetiredFolder, resolveWorkFolder } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/importWorkFolder.ts'))});
    const { resolveDraftTileDir } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/draftTilePaths.ts'))});
    const { ImportCancelToken } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/importCancelToken.ts'))});
    const { tileMaxZoom, tileLevelSize } = await import(${JSON.stringify(path.join(projectRoot, 'electron/utils/tilePyramid.ts'))});
    const { registerMapUploadHandlers } = await import(${JSON.stringify(path.join(projectRoot, 'electron/ipc/mapupload.ts'))});
    const { __handlers } = await import('electron');

    const failures = [];
    const check = async (label, fn) => {
      try { await fn(); console.log('ok: ' + label); }
      catch (e) { failures.push(label + ' — ' + (e.message ?? String(e))); console.log('NG: ' + label + ' — ' + (e.message ?? String(e))); }
    };
    const exists = (p) => fs.stat(p).then(() => true).catch(() => false);

    // ============================================================
    // case 1  札の勝敗は 1 点で決まる
    // ============================================================
    await check('case 1a 完了が先に確定したら、後から届いた中断は受理されない', () => {
      const t = new ImportCancelToken();
      assert.equal(t.tryCommit(), true);
      assert.equal(t.cancel(), false, '確定後の cancel は却下');
      assert.equal(t.interrupted, false);
      assert.equal(t.finished, true);
    });
    await check('case 1b 中断が先に受理されたら確定しない', () => {
      const t = new ImportCancelToken();
      assert.equal(t.cancel(), true);
      assert.equal(t.interrupted, true);
      assert.equal(t.tryCommit(), false, '受理済みの中断のあいだは確定できない');
      assert.equal(t.finished, false);
    });
    await check('case 1c 中断の二度押しは受理のまま（却下にはならない）', () => {
      const t = new ImportCancelToken();
      assert.equal(t.cancel(), true);
      assert.equal(t.cancel(), true);
      assert.equal(t.interrupted, true);
    });

    // ============================================================
    // 共通の見立て
    // ============================================================
    const SRC_W = 1200, SRC_H = 900;
    const maxZoom = tileMaxZoom(SRC_W, SRC_H);
    let tileCount = 0;
    for (let z = maxZoom; z >= 0; z--) {
      const { pw, ph } = tileLevelSize(SRC_W, SRC_H, maxZoom, z);
      for (let tx = 0; tx * 256 < pw; tx++) {
        for (let ty = 0; ty * 256 < ph; ty++) tileCount += 1;
      }
    }
    console.log('fixture: ' + SRC_W + 'x' + SRC_H + ' maxZoom=' + maxZoom + ' tiles=' + tileCount);

    const srcFile = nodePath.join(workDir, 'source.jpg');
    await new Jimp({ width: SRC_W, height: SRC_H, color: 0x3366ccff }).write(srcFile);
    const brokenFile = nodePath.join(workDir, 'broken.jpg');
    {
      const good = await fs.readFile(srcFile);
      const broken = Buffer.from(good);
      broken.fill(0x00, Math.floor(broken.length * 0.6));
      await fs.writeFile(brokenFile, broken);
    }

    /**
     * 取り込み前の outFolder を、既知の中身で用意する。
     * 「取り込み前の状態に戻る」はこの中身がバイト単位で残ることで見る。
     */
    const PRE_SENTINEL = 'do-not-delete.txt';
    const PRE_SENTINEL_BODY = 'case 3: 取り込み前にあった下書きの番人';
    const PRE_TILE_DIR = nodePath.join('0', '0');
    const PRE_TILE = '0.jpg';
    const PRE_TILE_BODY = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    async function seedPreImport(outFolder) {
      await fs.mkdir(nodePath.join(outFolder, PRE_TILE_DIR), { recursive: true });
      await fs.writeFile(nodePath.join(outFolder, PRE_SENTINEL), PRE_SENTINEL_BODY);
      await fs.writeFile(nodePath.join(outFolder, PRE_TILE_DIR, PRE_TILE), PRE_TILE_BODY);
    }
    async function assertPreImportKept(outFolder, label) {
      assert.equal(await exists(outFolder), true, label + ': outFolder 自体が残る');
      const sentinel = await fs.readFile(nodePath.join(outFolder, PRE_SENTINEL), 'utf8');
      assert.equal(sentinel, PRE_SENTINEL_BODY, label + ': 番人の中身が不変');
      const tile = await fs.readFile(nodePath.join(outFolder, PRE_TILE_DIR, PRE_TILE));
      assert.equal(Buffer.compare(tile, PRE_TILE_BODY), 0, label + ': 取り込み前のタイルがバイト単位で不変');
      const names = (await fs.readdir(outFolder)).sort();
      assert.deepEqual(names, [PRE_SENTINEL, '0'].sort(),
        label + ': 取り込み前の 2 件以外が増えていない（=' + names.join(',') + '）');
    }
    async function assertNoWorkLeft(outFolder, label) {
      const base = nodePath.basename(outFolder);
      const workFolder = nodePath.join(nodePath.dirname(outFolder), '.' + base + '.importwork');
      assert.equal(await exists(workFolder), false, label + ': 作業フォルダ（一時ファイル）が残らない ' + workFolder);
      const parent = await fs.readdir(nodePath.dirname(outFolder));
      const leftovers = parent.filter((n) => n.includes('importwork') || n.includes('.retired'));
      assert.deepEqual(leftovers, [], label + ': 親に作業用の残骸が残らない（=' + leftovers.join(',') + '）');
    }

    /**
     * 確認点で自分を中断する札。imageCutter は確認点ごとに interrupted を 1 回だけ読むので、
     * 読んだ回数で「どの段で中断したか」を決める（待ち時間では判定しない＝再現が崩れない）。
     *
     * 確認点の並び: (1) 作業フォルダの前 (2) 作業フォルダ作成の後 (3) デコードの後
     *   (4) タスク表の後 (5 .. 4+tileCount) タイル生成ループの先頭ごと
     *   (5+tileCount) 原本コピーの前 (6+tileCount) サムネイルの前 (7+tileCount) 512px の前
     */
    class CancelAtRead {
      constructor(real, cancelAt) { this.real = real; this.cancelAt = cancelAt; this.reads = 0; }
      get interrupted() {
        this.reads += 1;
        if (this.reads === this.cancelAt) this.real.cancel();
        return this.real.interrupted;
      }
      get finished() { return this.real.finished; }
      cancel() { return this.real.cancel(); }
      tryCommit() { return this.real.tryCommit(); }
    }
    /** 確定の瞬間に中断を差し込む札（競合の再現）。order でどちらが先に決まるかを変える */
    class RaceAtCommit {
      constructor(real, order) { this.real = real; this.order = order; }
      get interrupted() { return this.real.interrupted; }
      get finished() { return this.real.finished; }
      cancel() { return this.real.cancel(); }
      tryCommit() {
        if (this.order === 'interrupt-first') this.real.cancel();
        const ok = this.real.tryCommit();
        if (this.order === 'finish-first') this.real.cancel();
        return ok;
      }
    }

    // ============================================================
    // case 2/3  タイル生成の途中で中断 → 生成物が残らず取り込み前の状態に戻る
    // ============================================================
    {
      const outFolder = nodePath.join(workDir, 'case2-out');
      await seedPreImport(outFolder);
      const real = new ImportCancelToken();
      const token = new CancelAtRead(real, 5 + Math.floor(tileCount / 2));
      const r = await imageCutter(null, srcFile, outFolder, { confirmed: true, cancel: token });
      await check('case 2 タイル生成の途中の中断は { err: Interrupted }（errorCode は付かない）', () => {
        assert.equal(r.err, 'Interrupted', JSON.stringify(r));
        assert.equal(r.errorCode, undefined, '中断に errorCode は付かない');
        assert.equal(r.prediction, undefined);
        assert.equal(r.width, undefined);
      });
      await check('case 2 生成途中のタイル・一時ファイルが残らない', () => assertNoWorkLeft(outFolder, 'case 2'));
      await check('case 3 中断のあいだも取り込み前の下書きタイルを壊さない（バイト単位で不変）',
        () => assertPreImportKept(outFolder, 'case 3'));
    }

    // ============================================================
    // case 4  確定の直前（最後の確認点）で受理された中断でも取り込み前の状態へ戻る
    // ============================================================
    {
      const outFolder = nodePath.join(workDir, 'case4-out');
      await seedPreImport(outFolder);
      const real = new ImportCancelToken();
      // ループの先頭が 4+tileCount 回目まで読まれたあと、残りの確認点は 3 つ
      const token = new CancelAtRead(real, 4 + tileCount + 3);
      const r = await imageCutter(null, srcFile, outFolder, { confirmed: true, cancel: token });
      await check('case 4 確定の直前の中断も受理され、取り込み前の状態へ戻る', async () => {
        assert.equal(r.err, 'Interrupted', JSON.stringify(r));
        await assertNoWorkLeft(outFolder, 'case 4');
        await assertPreImportKept(outFolder, 'case 4');
      });
    }

    // ============================================================
    // case 5  確定の競合。完了が先に確定したら中断は却下され、生成物が残る
    // ============================================================
    {
      const outFolder = nodePath.join(workDir, 'case5-out');
      await seedPreImport(outFolder);
      const token = new RaceAtCommit(new ImportCancelToken(), 'finish-first');
      const r = await imageCutter(null, srcFile, outFolder, { confirmed: true, cancel: token });
      await check('case 5a 確定より後に届いた中断は却下され、取り込みの結果が残る', async () => {
        assert.ok(!r.err, '成功する: ' + JSON.stringify(r));
        assert.equal(r.width, SRC_W);
        assert.equal(r.height, SRC_H);
        await assertNoWorkLeft(outFolder, 'case 5a');
        // 取り込み前の番人は、成功した取り込みが outFolder を作り直したので残らない
        assert.equal(await exists(nodePath.join(outFolder, PRE_SENTINEL)), false,
          '成功した取り込みは outFolder を作り直す（従来どおり）');
        assert.equal(await exists(nodePath.join(outFolder, '0', '0', '0.jpg')), true, '生成物のタイルがある');
        assert.equal(await exists(nodePath.join(outFolder, 'original.jpg')), true, '原本の写しがある');
        assert.equal(await exists(nodePath.join(outFolder, 'thumbnail.jpg')), true, '52px サムネイルがある');
      });
      await check('case 5b url は置き場（outFolder）を指し、作業フォルダを指さない', () => {
        assert.ok(r.url.includes(nodePath.basename(outFolder)) && !r.url.includes('importwork'),
          'url=' + r.url);
      });
    }

    // ============================================================
    // case 5c  中断の競合。中断が先に受理されたら確定しない
    // ============================================================
    {
      const outFolder = nodePath.join(workDir, 'case5c-out');
      await seedPreImport(outFolder);
      const token = new RaceAtCommit(new ImportCancelToken(), 'interrupt-first');
      const r = await imageCutter(null, srcFile, outFolder, { confirmed: true, cancel: token });
      await check('case 5c 確定の瞬間に受理された中断は、確定を止めて取り込み前の状態へ戻る', async () => {
        assert.equal(r.err, 'Interrupted', JSON.stringify(r));
        await assertNoWorkLeft(outFolder, 'case 5c');
        await assertPreImportKept(outFolder, 'case 5c');
      });
    }

    // ============================================================
    // case 6  失敗（デコード不能）でも取り込み前の outFolder は壊さない
    // ============================================================
    {
      const outFolder = nodePath.join(workDir, 'case6-out');
      await seedPreImport(outFolder);
      const r = await imageCutter(null, brokenFile, outFolder, { confirmed: true });
      await check('case 6 デコード不能の失敗でも取り込み前の下書きタイルが残る', async () => {
        assert.ok(r.err && r.err !== 'Interrupted', '失敗する: ' + JSON.stringify(r));
        await assertNoWorkLeft(outFolder, 'case 6');
        await assertPreImportKept(outFolder, 'case 6');
      });
    }

    // ============================================================
    // case 7  成功したときだけ outFolder に生成物が揃う（従来経路の非回帰）
    // ============================================================
    {
      const outFolder = nodePath.join(workDir, 'case7-out');
      await fs.mkdir(outFolder, { recursive: true });
      await fs.writeFile(nodePath.join(outFolder, PRE_SENTINEL), PRE_SENTINEL_BODY);
      const r = await imageCutter(null, srcFile, outFolder, { confirmed: true });
      await check('case 7 成功すると outFolder に生成物が揃い、作業フォルダは残らない', async () => {
        assert.ok(!r.err, '成功する: ' + JSON.stringify(r));
        assert.equal(await exists(nodePath.join(outFolder, '0', '0', '0.jpg')), true);
        assert.equal(await exists(nodePath.join(outFolder, String(maxZoom), '0', '0.jpg')), true);
        assert.equal(await exists(nodePath.join(outFolder, 'original.jpg')), true);
        assert.equal(await exists(nodePath.join(outFolder, 'thumbnail.jpg')), true);
        assert.equal(await exists(nodePath.join(outFolder, PRE_SENTINEL)), false,
          '成功した取り込みは outFolder を作り直す（番兵が消える）');
        await assertNoWorkLeft(outFolder, 'case 7');
        assert.equal(r.imageExtension, 'jpg');
      });
    }

    // ============================================================
    // case 8  IPC 経路（renderer から届く中断の口）
    // ============================================================
    {
      registerMapUploadHandlers();
      const showHandler = __handlers.get('mapupload:showMapSelectDialog');
      const cancelHandler = __handlers.get('mapupload:cancelMapImport');
      await check('case 8a 中断の IPC が登録されている', () => {
        assert.equal(typeof showHandler, 'function');
        assert.equal(typeof cancelHandler, 'function');
      });

      const outFolder = nodePath.join(workDir, 'case8-out');
      await seedPreImport(outFolder);
      // 下書きタイル staging の置き場は electron stub の userData（= workDir）配下に
      // 作られる。そこを共通バリデータが解決するので、IPC 経路はそこを使う
      const draftRoot = nodePath.join(workDir, 'draft-tiles');
      const uid = 'cancel-import-smoke-uid';
      const stagingDir = nodePath.join(draftRoot, uid);
      await fs.mkdir(stagingDir, { recursive: true });
      await fs.writeFile(nodePath.join(stagingDir, PRE_SENTINEL), PRE_SENTINEL_BODY);

      const fakeWin = { webContents: { id: 4242, send() {} } };
      // registry の信頼できる送り元の判定を通す形（既存 smoke と同じ）
      const fakeEvent = { sender: fakeWin.webContents, senderFrame: { url: 'app://bundle/index.html', parent: null } };
      globalThis.__nextImagePath = srcFile;

      // 生成が始まった（作業フォルダにタイルの場所ができた）のを見届けてから中断する。
      // 速いマシンでも遅いマシンでも同じ段で止まる
      const started = showHandler(fakeEvent, 'map image', uid);
      const workOf = nodePath.join(draftRoot, '.' + uid + '.importwork');
      for (let i = 0; i < 400; i++) {
        await new Promise((r) => setTimeout(r, 5));
        if (nodeFs.existsSync(nodePath.join(workOf, '0'))) break;
      }
      const cancelReply = await cancelHandler(fakeEvent);
      const r = await started;

      await check('case 8b IPC 経路の中断は受理され { err: Interrupted } が renderer へ届く', () => {
        assert.equal(r.err, 'Interrupted', JSON.stringify(r));
        assert.ok(cancelReply && cancelReply.ok === true, '中断は受理される: ' + JSON.stringify(cancelReply));
      });
      await check('case 8c IPC 経路でも生成物は残らず、取り込み前の staging は不変', async () => {
        await assertNoWorkLeft(stagingDir, 'case 8c');
        const sentinel = await fs.readFile(nodePath.join(stagingDir, PRE_SENTINEL), 'utf8');
        assert.equal(sentinel, PRE_SENTINEL_BODY, 'staging の番人が不変');
        const names = (await fs.readdir(stagingDir)).sort();
        assert.deepEqual(names, [PRE_SENTINEL], 'staging に中断の生成物が増えていない（=' + names.join(',') + '）');
      });

      // 走っていないときに届く中断は受理されない（取り込みを取り違えない）
      const idle = await cancelHandler(fakeEvent);
      await check('case 8d 走っていない取り込みへの中断は受理されない', () => {
        assert.equal(idle.ok, false);
        assert.equal(idle.reason, 'idle');
      });

      // 確定済みの取り込みへの中断は却下され、結果は通常どおり残る
      globalThis.__nextImagePath = srcFile;
      const started2 = showHandler(fakeEvent, 'map image', uid);
      const r2 = await started2;
      const late = await cancelHandler(fakeEvent);
      await check('case 8e 完了後の中断は却下され、取り込んだ結果が残る', async () => {
        assert.ok(!r2.err, '成功する: ' + JSON.stringify(r2));
        assert.equal(late.ok, false);
        assert.equal(late.reason, 'idle', '完了後に札は外れている');
        await assertNoWorkLeft(stagingDir, 'case 8e');
        assert.equal(await exists(nodePath.join(stagingDir, '0', '0', '0.jpg')), true, 'staging に生成物が揃う');
      });
    }

    // ============================================================
    // case 9  確定（差し替え）の失敗でも取り込み前の outFolder は壊さない
    // ============================================================
    {
      const realOps = {
        pathExists: (t) => exists(t),
        rename: (a, b) => fs.rename(a, b),
        move: (a, b) => fs.rename(a, b),
        remove: (t) => fs.rm(t, { recursive: true, force: true }),
      };
      const busy = () => Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      const prepare = async (name) => {
        const outFolder = nodePath.join(workDir, 'commit-' + name, name);
        await seedPreImport(outFolder);
        const work = resolveWorkFolder(outFolder);
        await fs.mkdir(nodePath.join(work, '0', '0'), { recursive: true });
        await fs.writeFile(nodePath.join(work, '0', '0', '0.jpg'), 'new');
        return { outFolder, work };
      };
      await check('case 9a 置き場が使用中で退けられないとき、置き場は取り込み前のまま', async () => {
        const { outFolder, work } = await prepare('busy-out');
        await assert.rejects(commitWorkFolder(work, outFolder, {
          ...realOps,
          rename: (a, b) => (a === outFolder ? Promise.reject(busy()) : fs.rename(a, b)),
        }), /EPERM/);
        await assertPreImportKept(outFolder, 'case 9a');
      });
      await check('case 9b 作業フォルダを据えられないとき、退けた置き場を戻す', async () => {
        const { outFolder, work } = await prepare('busy-work');
        await assert.rejects(commitWorkFolder(work, outFolder, {
          ...realOps,
          move: () => Promise.reject(busy()),
        }), /EPERM/);
        await assertPreImportKept(outFolder, 'case 9b');
        const parent = await fs.readdir(nodePath.dirname(outFolder));
        assert.equal(parent.some((n) => n.includes('busy-work') && n.endsWith('.retired')), false, '退避フォルダが残らない');
      });
      await check('case 9c 成功したら置き場は新しい中身になり、退避フォルダは残らない', async () => {
        const { outFolder, work } = await prepare('ok');
        await commitWorkFolder(work, outFolder);
        assert.equal(await fs.readFile(nodePath.join(outFolder, '0', '0', '0.jpg'), 'utf8'), 'new');
        assert.equal(await exists(nodePath.join(outFolder, PRE_SENTINEL)), false, '取り込み前の中身は入れ替わる');
        await assertNoWorkLeft(outFolder, 'case 9c');
      });
    }

    // ============================================================
    // case 10  確定の途中で落ちたあとの起動時の回収
    // ============================================================
    {
      const root = nodePath.join(workDir, 'recover');
      const retiredName = (uid) => '.' + uid + '.importwork.retired';
      await check('case 10a 置き場が無く下書きが生きていれば、退避フォルダを置き場へ戻す', async () => {
        await seedPreImport(nodePath.join(root, retiredName('map-a')));
        const restored = await recoverRetiredFolder(root, retiredName('map-a'), resolveDraftTileDir, (o) => o === 'map-a');
        assert.equal(restored, true);
        await assertPreImportKept(nodePath.join(root, 'map-a'), 'case 10a');
        assert.equal(await exists(nodePath.join(root, retiredName('map-a'))), false);
      });
      await check('case 10b 置き場が健在なら戻さない（退避フォルダは古い中身）', async () => {
        await seedPreImport(nodePath.join(root, retiredName('map-b')));
        await fs.mkdir(nodePath.join(root, 'map-b'), { recursive: true });
        assert.equal(await recoverRetiredFolder(root, retiredName('map-b'), resolveDraftTileDir, () => true), false);
        assert.deepEqual(await fs.readdir(nodePath.join(root, 'map-b')), [], '健在な置き場に触れない');
      });
      await check('case 10c 下書きが無ければ戻さない・退避フォルダでない名前には触れない', async () => {
        await seedPreImport(nodePath.join(root, retiredName('map-c')));
        assert.equal(await recoverRetiredFolder(root, retiredName('map-c'), resolveDraftTileDir, () => false), false);
        assert.equal(await exists(nodePath.join(root, 'map-c')), false);
        assert.equal(await recoverRetiredFolder(root, '.map-c.importwork', resolveDraftTileDir, () => true), false);
        assert.equal(await recoverRetiredFolder(root, 'map-a', resolveDraftTileDir, () => true), false);
      });
    }

    if (failures.length > 0) {
      throw new Error('smoke: ' + failures.length + ' 件の受け入れ条件が失敗 / ' + failures.join(' / '));
    }
    console.log('map import cancel smoke: ALL PASS');
  `,
);

await build({
  configFile: false,
  logLevel: 'silent',
  resolve: {
    alias: [
      { find: /^electron$/, replacement: electronStubFile },
      { find: /^electron-store$/, replacement: electronStoreStubFile },
    ],
  },
  build: {
    emptyOutDir: true,
    outDir,
    ssr: entryFile,
    target: 'node22',
    rollupOptions: {
      external: ['@jsquash/jpeg'],
      output: { entryFileNames: 'map-import-cancel-smoke.mjs', format: 'es' },
    },
  },
});

const { stdout, stderr } = await execFileAsync(process.execPath, [bundledFile], {
  cwd: projectRoot,
  timeout: 600000,
  maxBuffer: 1024 * 1024 * 8,
});
process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
