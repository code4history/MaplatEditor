// smoke: resourceImageResolver / AppAssetService.fileUrlFor のパス封じ込め防御多層化。
// smoke と同型の harness（electron/electron-store stub + vite ssr build）で
// resolver 関数を直接起動し、以下を検証する:
//   case 1: resolveMapListImage は '..' を含む fileKey で saveFolder 外の app://bundle/__local を返さず null
//        （tmbs 経路・tiles fallback 経路の両方）
//   case 2: resolveBaseMapListImage は兄弟ディレクトリ ({saveFolder}-x/...) への thumbnail で null
//        （startsWith(saveFolder) は通るが startsWith(saveFolder + sep) で除外される）
//   case 3: resolveBaseMapListImage の legacyPath も外なら null（多層化）
//   case 4: AppAssetService.fileUrlFor は兄弟ディレクトリ ({saveFolder}-x) への relPath で null
//   case 5: 正常系（tmbs/tiles/saveFolder 内の thumbnail/legacy/img）は表示用 URL を返す（非退行）
//        ※#105・（renderer と同一 origin 化）で表示用 URL は file:// から app://bundle/__local へ移った。正常系は app://bundle/__local で、
//          かつ復号した実パスが期待のファイルと一致することを断言する
//
// 以下を追加で検査する:
//   case 4(t7): アプリ一覧の startFrom 地図（resolveAppListImage を実経路で駆動）で
//            uid が saveFolder 外へ脱出する場合に app://bundle/__local を返さず null
//   case 5(t7): 共通ヘルパ resolveTileZeroFileUrl が素性 fileKey で app://bundle/__local を返し、脱出 fileKey で null
//   case 6(t7): startFrom 地図のタイル解決の写し（resolveMapTileByRef）が削除され、
//            tiles/0/0/0 の組み立てが resolveTileZeroFileUrl に1つだけ残っている（ソース検査）
//   case 7(t7): 実体の無い AppDataService.getMapTile への stale 参照が解消されている（ソース検査）
//   case 8: 残す旧識別子フォールバック（uid 欠落時の _id / mapID / slug、ベースマップの slug）と
//            アプリの旧形読み込み（httpSettings.iconSource / トップレベル splash / start_from /
//            ソース旗の startFrom / mapSlug 参照）が到達できること（残す判断根拠の実測）
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { rm, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const scratchRoot = path.join(projectRoot, '.tmp-smoke');
await mkdir(scratchRoot, { recursive: true });
const workDir = await makeSmokeScratch('resolver-containment-');
const entryFile = path.join(workDir, 'resolver-containment-smoke.ts');
const electronStubFile = path.join(workDir, 'electron-stub.ts');
const electronStoreStubFile = path.join(workDir, 'electron-store-stub.ts');
const outDir = path.join(workDir, 'dist');
const bundledFile = path.join(outDir, 'resolver-containment-smoke.mjs');

// ---- case 7: ソース検査（バンドル前に実施する） -------------------
{
  const resolverSrc = await readFile(
    path.join(projectRoot, 'electron/services/resourceImageResolver.ts'),
    'utf8',
  );

  // 到達不能だった startFrom 地図タイルの写し（resolveMapTileByRef）は削除済み。
  // 戻ると同一解決の二重実装になるため、定義が復活していないことを確認する。
  // 定義と呼び出しの両方を検査する。コメント本文（後から省みての説明）は名前だけを書きうるため、
  // 定義は `function <name>`、呼び出しは `<name>(` の形でそれぞれ探す。
  assert.doesNotMatch(
    resolverSrc,
    /function\s+resolveMapTileByRef/u,
    'case 6(t7): 到達不能だった resolveMapTileByRef の定義を残さないこと（同一解決の写しの再発）',
  );
  assert.doesNotMatch(
    resolverSrc,
    /resolveMapTileByRef\s*\(/u,
    'case 6(t7): 到達不能だった resolveMapTileByRef への呼び出しを残さないこと',
  );
  console.log('ok: case 6(t7) unreachable resolveMapTileByRef stays deleted');

  // アプリ一覧の画像解決は resolveMapListImage512 の単一チェーンに委譲しており、
  // tiles/0/0/0 の組み立て（path.join(saveFolder, 'tiles', ...) 相当）を自分で持たないこと
  const appImageMatch = resolverSrc.match(
    /export async function resolveAppListImage\(doc:[\s\S]*?\n\}\n/u,
  );
  assert.ok(appImageMatch, 'case 6(t7): resolveAppListImage の定義が見つからない');
  assert.match(
    appImageMatch[0],
    /resolveMapListImage512\(/u,
    'case 6(t7): resolveAppListImage は resolveMapListImage512 のチェーンへ委譲すること',
  );
  assert.doesNotMatch(
    appImageMatch[0],
    /path\.join\([^)]*tiles/u,
    'case 6(t7): resolveAppListImage が tiles パスを自前に組み立ててはならない（写しの再発）',
  );
  console.log('ok: case 6(t7) resolveAppListImage delegates to the single chain');

  // 共通ヘルパは resolveMapListImage の tiles fallback から使われること（写しが1つに畳まれている）
  const listImageMatch = resolverSrc.match(
    /export async function resolveMapListImage\(doc:[\s\S]*?\n\}\n/u,
  );
  assert.ok(listImageMatch, 'case 6(t7): resolveMapListImage の定義が見つからない');
  assert.match(
    listImageMatch[0],
    /resolveTileZeroFileUrl\(/u,
    'case 6(t7): resolveMapListImage の tiles fallback も共通ヘルパを通ること',
  );
  console.log('ok: case 6(t7) resolveMapListImage tiles fallback shares the same helper');

  assert.doesNotMatch(
    resolverSrc,
    /AppDataService\.getMapTile/u,
    'case 7(t7): 実体の無い AppDataService.getMapTile への stale 参照を残さないこと',
  );
  console.log('ok: case 7(t7) stale reference to AppDataService.getMapTile removed');
}

try {
  const dataDir = path.join(workDir, 'data');
  await mkdir(dataDir, { recursive: true });
  await writeFile(
    electronStubFile,
    `
      const handlers = new Map();
      export const __handlers = handlers;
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
      export const ipcMain = {
        handle(channel: string, fn: any) { handlers.set(channel, fn); },
        removeHandler() {},
      };
      export const BrowserWindow = class {
        static getAllWindows() { return []; }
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
      import { mkdir as fsMkdir, writeFile as fsWriteFile } from 'node:fs/promises';
      import nodePath from 'node:path';

      const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
      const dataDir = ${JSON.stringify(dataDir)};
      const workDir = ${JSON.stringify(workDir)};

      const { __handlers } = await import(${JSON.stringify(electronStubFile)});
      const { appUrlToLocalPath } = await import(${JSON.stringify(path.join(projectRoot, 'electron/utils/appScheme.ts'))});
      // #105 の契約 — saveFolder 配下の表示用 URL は app://bundle/__local で、復号すると実パスに戻る
      const isLocalUrlFor = (url, expectedPath) =>
        typeof url === 'string' && url.startsWith('app://bundle/__local/') && appUrlToLocalPath(url) === expectedPath;
      const { default: SettingsService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/SettingsService.ts'))});
      SettingsService.set('saveFolder', dataDir);
      SettingsService.set('lang', 'ja');

      const { resolveMapListImage, resolveBaseMapListImage } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/resourceImageResolver.ts'))});
      const { isUnderFolder } = await import(${JSON.stringify(path.join(projectRoot, 'electron/utils/resourceAssets.ts'))});
      const { default: AppAssetService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/AppAssetService.ts'))});

      // ---- case 1: resolveMapListImage の fileKey 封じ込め ----
      // (1-a) tmbs 経路: fileKey = '../../escape-tmbs' → saveFolder 外へ脱出
      //   path.join(saveFolder/tmbs, '../../escape-tmbs.jpg') = parent(saveFolder)/escape-tmbs.jpg
      //   ※ '../' 一つだけでは saveFolder に戻ってしまうため、外へ出るには二つ上が必要
      await fsWriteFile(nodePath.join(workDir, 'escape-tmbs.jpg'), PNG);
      const ac1Tmbs = await resolveMapListImage({ uid: '../../escape-tmbs' });
      assert.equal(ac1Tmbs, null,
        'case 1: fileKey が saveFolder 外へ脱出する tmbs パスは null（app://bundle/__local を返さない）: ' + ac1Tmbs);
      console.log('ok: case 1 (tmbs) fileKey escaping saveFolder returns null');

      // (1-b) tiles fallback 経路: tmbs を空にして tiles 側に脱出ファイルを置く
      //   fileKey = '../../escape-tiles' → path.join(saveFolder/tiles, '../../escape-tiles/0/0')
      //   = parent(saveFolder)/escape-tiles/0/0
      const escapeTilesDir = nodePath.join(workDir, 'escape-tiles', '0', '0');
      await fsMkdir(escapeTilesDir, { recursive: true });
      await fsWriteFile(nodePath.join(escapeTilesDir, '0.png'), PNG);
      const ac1Tiles = await resolveMapListImage({ uid: '../../escape-tiles' });
      assert.equal(ac1Tiles, null,
        'case 1: tiles fallback も fileKey が脱出すれば null: ' + ac1Tiles);
      console.log('ok: case 1 (tiles fallback) fileKey escaping saveFolder returns null');

      // (1-c) 正常系（uid が UUID を想定した素性もので tmbs に実体がある）は app://bundle/__local を返す
      const okUid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
      const tmbsDir = nodePath.join(dataDir, 'tmbs');
      await fsMkdir(tmbsDir, { recursive: true });
      await fsWriteFile(nodePath.join(tmbsDir, okUid + '.jpg'), PNG);
      const ac1Ok = await resolveMapListImage({ uid: okUid });
      assert.ok(isLocalUrlFor(ac1Ok, nodePath.join(tmbsDir, okUid + '.jpg')),
        'case 1 正常系: 素性 fileKey の tmbs は app://bundle/__local を返す (#105): ' + ac1Ok);
      console.log('ok: case 1 (non-regression) regular tmbs returns app://bundle/__local');

      // ---- case 2: resolveBaseMapListImage の兄弟ディレクトリ排除 ----
      // saveFolder の兄弟として {saveFolder}-x ディレクトリを作り、thumbnail を '../{basename}-x/...' で指定
      const baseName = nodePath.basename(dataDir); // 'data'
      const siblingDir = nodePath.join(nodePath.dirname(dataDir), baseName + '-x');
      await fsMkdir(siblingDir, { recursive: true });
      await fsWriteFile(nodePath.join(siblingDir, 'thumb.png'), PNG);
      // thumbnail を '../data-x/thumb.png' とすると
      //   path.resolve(path.join(saveFolder, '../data-x/thumb.png'))
      //   = path.resolve(parent + '/data-x/thumb.png')
      //   = siblingDir/thumb.png （saveFolder 外の兄弟ディレクトリ）
      const ac2Thumb = resolveBaseMapListImage({ data: { thumbnail: '../' + baseName + '-x/thumb.png' } });
      assert.equal(ac2Thumb, null,
        'case 2: 兄弟ディレクトリ ({saveFolder}-x) への thumbnail は null: ' + ac2Thumb);
      console.log('ok: case 2 sibling directory thumbnail returns null');

      // (2-b) 正常系: saveFolder 内の thumbnail は app://bundle/__local を返す（非退行）
      const insideThumbDir = nodePath.join(dataDir, 'thumbnails');
      await fsMkdir(insideThumbDir, { recursive: true });
      await fsWriteFile(nodePath.join(insideThumbDir, 'ok.png'), PNG);
      const ac2Ok = resolveBaseMapListImage({ data: { thumbnail: 'thumbnails/ok.png' } });
      assert.ok(isLocalUrlFor(ac2Ok, nodePath.join(insideThumbDir, 'ok.png')),
        'case 2 正常系: saveFolder 内 thumbnail は app://bundle/__local を返す (#105): ' + ac2Ok);
      console.log('ok: case 2 (non-regression) saveFolder-inside thumbnail returns app://bundle/__local');

      // ---- case 3: legacyPath 多層化 ----
      // mapID に '../../' を含めて saveFolder 外の legacy ファイルを指す
      // legacyPath = path.join(saveFolder, 'tmbs', '../../escape-legacy_menu.jpg')
      //            = parent(saveFolder)/escape-legacy_menu.jpg （tmbs と saveFolder の二階層を脱出）
      //   ※ '../' 一つだけでは saveFolder に戻ってしまうため、外へ出るには二つ上が必要
      await fsWriteFile(nodePath.join(workDir, 'escape-legacy_menu.jpg'), PNG);
      const ac3Legacy = resolveBaseMapListImage({ mapID: '../../escape-legacy', data: {} });
      assert.equal(ac3Legacy, null,
        'case 3: legacyPath が saveFolder 外へ脱出する mapID は null: ' + ac3Legacy);
      console.log('ok: case 3 legacyPath escaping saveFolder returns null');

      // (3-b) 正常系: 素性 mapID の legacy も現行どおり app://bundle/__local を返す（非退行）
      const okMapID = 'regularmap';
      await fsWriteFile(nodePath.join(tmbsDir, okMapID + '_menu.jpg'), PNG);
      const ac3Ok = resolveBaseMapListImage({ mapID: okMapID, data: {} });
      assert.ok(isLocalUrlFor(ac3Ok, nodePath.join(tmbsDir, okMapID + '_menu.jpg')),
        'case 3 正常系: 素性 mapID の legacy は app://bundle/__local を返す (#105): ' + ac3Ok);
      console.log('ok: case 3 (non-regression) regular legacy path returns app://bundle/__local');

      // ---- case 4: AppAssetService.fileUrlFor の兄弟ディレクトリ排除 ----
      // relPath = '../{basename}-x/thumb.png' → sibling ディレクトリへ脱出
      await fsWriteFile(nodePath.join(siblingDir, 'appicon.png'), PNG);
      const ac4 = AppAssetService.fileUrlFor('../' + baseName + '-x/appicon.png');
      assert.equal(ac4, null,
        'case 4: 兄弟ディレクトリ ({saveFolder}-x) への relPath は null: ' + ac4);
      console.log('ok: case 4 fileUrlFor sibling directory relPath returns null');

      // (4-b) 正常系: saveFolder 内の iconSource は app://bundle/__local を返す（非退行）
      const appImgDir = nodePath.join(dataDir, 'img');
      await fsMkdir(appImgDir, { recursive: true });
      await fsWriteFile(nodePath.join(appImgDir, 'appicon.png'), PNG);
      const ac4Ok = AppAssetService.fileUrlFor('img/appicon.png');
      assert.ok(isLocalUrlFor(ac4Ok, nodePath.join(appImgDir, 'appicon.png')),
        'case 4 正常系: saveFolder 内 iconSource は app://bundle/__local を返す (#105): ' + ac4Ok);
      console.log('ok: case 4 (non-regression) saveFolder-inside iconSource returns app://bundle/__local');

      // (4-c) basemap_icons/ 経路は resourceAssetFileUrl 経由で非退行
      const ac4Builtin = AppAssetService.fileUrlFor('basemap_icons/does-not-exist.png');
      assert.equal(ac4Builtin, null,
        'case 4: 存在しない basemap_icons は null（非退行; 経路が生きていることの確認）');
      console.log('ok: case 4 (non-regression) basemap_icons/ route preserved');

      // ---- isUnderFolder 共有 util 自体の基本契約（ドキュメント化） ----
      assert.equal(isUnderFolder(nodePath.join(dataDir, 'foo'), dataDir), true,
        'isUnderFolder: saveFolder 直下は true');
      assert.equal(isUnderFolder(nodePath.join(dataDir, 'sub', 'foo'), dataDir), true,
        'isUnderFolder: saveFolder 配下は true');
      assert.equal(isUnderFolder(nodePath.join(nodePath.dirname(dataDir), baseName + '-x', 'foo'), dataDir), false,
        'isUnderFolder: 兄弟ディレクトリ ({saveFolder}-x) は false');
      // ※ base ちょうど（folder 自身）は startsWith(base + sep) で false となる設計（iconSetFilePath と同形式。
      //   対象は常に配下ファイルのため実害なし = 設計 Info1）
      assert.equal(isUnderFolder(dataDir, dataDir), false,
        'isUnderFolder: base ちょうどは false（対象は常に配下ファイルのため実害なし）');
      console.log('ok: isUnderFolder util contract');

      // ================= アプリ一覧の startFrom 地図解決の封じ込め =================
      // resolveAppListImage を実経路で駆動する（テスト内でロジックを再現しない）。
      // SqliteDataService は default export の singleton なので findMapByRef を差し替えれば
      // DB なしで動く。
      const { resolveAppListImage, resolveTileZeroFileUrl } =
        await import(${JSON.stringify(path.join(projectRoot, 'electron/services/resourceImageResolver.ts'))});
      const { default: SqliteDataService } =
        await import(${JSON.stringify(path.join(projectRoot, 'electron/services/SqliteDataService.ts'))});

      const maplatAppDoc = (mapRef) => ({
        lang: 'ja',
        startFrom: mapRef,
        sources: [{ sourceType: 'maplat', mapUid: mapRef, startFrom: true }],
      });

      // ---- case 4(t7): uid が saveFolder 外へ脱出するなら null ----
      // parent(saveFolder)/escape-apptile/0/0/0.png を用意し、uid = '../../escape-apptile' で指す
      const escapeAppTileDir = nodePath.join(workDir, 'escape-apptile', '0', '0');
      await fsMkdir(escapeAppTileDir, { recursive: true });
      await fsWriteFile(nodePath.join(escapeAppTileDir, '0.png'), PNG);
      SqliteDataService.findMapByRef = async () => ({ uid: '../../escape-apptile' });
      const ac4t7 = await resolveAppListImage(maplatAppDoc('../../escape-apptile'));
      assert.equal(ac4t7, null,
        'case 4(t7): startFrom 地図の uid が saveFolder 外へ脱出しても app://bundle/__local を返さない: ' + ac4t7);
      console.log('ok: case 4(t7) app-list startFrom map path returns null for escaping uid');

      // ---- case 5(t7): 共通ヘルパの両極性（素性 fileKey は app://bundle/__local、脱出 fileKey は null）----
      const tileUid = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
      await fsMkdir(nodePath.join(dataDir, 'tiles', tileUid, '0', '0'), { recursive: true });
      await fsWriteFile(nodePath.join(dataDir, 'tiles', tileUid, '0', '0', '0.png'), PNG);
      const helperOk = await resolveTileZeroFileUrl(dataDir, tileUid);
      assert.ok(isLocalUrlFor(helperOk, nodePath.join(dataDir, 'tiles', tileUid, '0', '0', '0.png')),
        'case 5(t7): 素性 fileKey では tiles の app://bundle/__local を返す (#105): ' + helperOk);
      const helperEscape = await resolveTileZeroFileUrl(dataDir, '../../escape-apptile');
      assert.equal(helperEscape, null,
        'case 5(t7): 脱出 fileKey では null: ' + helperEscape);
      const helperMissing = await resolveTileZeroFileUrl(dataDir, 'no-such-uid');
      assert.equal(helperMissing, null,
        'case 5(t7): タイル未存在（ENOENT）では null: ' + helperMissing);
      console.log('ok: case 5(t7) resolveTileZeroFileUrl both polarities + ENOENT');

      // ---- case 5(t7)-b: アプリ一覧の観測可能な非退行 ----
      // 素性 uid では resolveAppListImage が従来どおり tiles の app://bundle/__local を返す。
      // 画像解決は resolveMapListImage512 → resolveMapListImage → resolveTileZeroFileUrl の
      // 単一チェーンだけが担う（512px → 52px → 0/0/0 タイルの順）。
      SqliteDataService.findMapByRef = async () => ({ uid: tileUid });
      const ac5t7b = await resolveAppListImage(maplatAppDoc(tileUid));
      assert.ok(isLocalUrlFor(ac5t7b, nodePath.join(dataDir, 'tiles', tileUid, '0', '0', '0.png')),
        'case 5(t7)-b: 素性 uid のアプリ一覧画像は tiles の app://bundle/__local を返す（非退行・#105）: ' + ac5t7b);
      console.log('ok: case 5(t7)-b resolveAppListImage non-regression for regular uid');

      // ================= 残す旧識別子・旧形読み込みの到達確認 =================
      // 到達不能と誤判定しがちな旧形式の読み込み経路を、あえて到達させる。
      // 削除せず残す判断根拠（古い保存形の文書が通る）の実測担保にする。

      // ---- case 8-a: uid 欠落時の識別子キー名の揺れ（_id / mapID / slug） ----
      const legacyKey = 'legacy-id-map';
      await fsWriteFile(nodePath.join(tmbsDir, legacyKey + '.jpg'), PNG);
      const byOldId = await resolveMapListImage({ _id: legacyKey });
      assert.ok(isLocalUrlFor(byOldId, nodePath.join(tmbsDir, legacyKey + '.jpg')),
        'case 8-a: _id だけの文書も tmbs を解決する（旧識別子の読み込み）: ' + byOldId);
      const byLegacyMapID = await resolveMapListImage({ mapID: legacyKey });
      assert.ok(isLocalUrlFor(byLegacyMapID, nodePath.join(tmbsDir, legacyKey + '.jpg')),
        'case 8-a: mapID だけの文書も tmbs を解決する（旧識別子の読み込み）: ' + byLegacyMapID);
      const bySlugKey = await resolveMapListImage({ slug: legacyKey });
      assert.ok(isLocalUrlFor(bySlugKey, nodePath.join(tmbsDir, legacyKey + '.jpg')),
        'case 8-a: slug だけの文書も tmbs を解決する（識別子キー名の揺れ）: ' + bySlugKey);
      console.log('ok: case 8-a legacy identifier keys resolve');

      // ---- case 8-b: ベースマップの legacyPath を slug キーでも解決 ----
      await fsWriteFile(nodePath.join(tmbsDir, 'legacy-bm_menu.jpg'), PNG);
      const bmBySlug = resolveBaseMapListImage({ slug: 'legacy-bm', data: {} });
      assert.ok(isLocalUrlFor(bmBySlug, nodePath.join(tmbsDir, 'legacy-bm_menu.jpg')),
        'case 8-b: item.slug の legacyPath 補完が生きている: ' + bmBySlug);
      console.log('ok: case 8-b basemap legacy path resolves by slug key');

      // ---- case 8-c: アプリの旧形フィールド（httpSettings.iconSource / トップレベル splash） ----
      await fsMkdir(nodePath.join(dataDir, 'img'), { recursive: true });
      await fsWriteFile(nodePath.join(dataDir, 'img', 'legacy-icon.png'), PNG);
      await fsWriteFile(nodePath.join(dataDir, 'img', 'legacy-splash.png'), PNG);
      const legacyIcon = await resolveAppListImage({ httpSettings: { iconSource: 'img/legacy-icon.png' } });
      assert.ok(isLocalUrlFor(legacyIcon, nodePath.join(dataDir, 'img', 'legacy-icon.png')),
        'case 8-c: 旧配置 httpSettings.iconSource が解決できる: ' + legacyIcon);
      const legacySplash = await resolveAppListImage({ splash: 'legacy-splash.png' });
      assert.ok(isLocalUrlFor(legacySplash, nodePath.join(dataDir, 'img', 'legacy-splash.png')),
        'case 8-c: 旧トップレベル splash が解決できる（img/ 付きで見る）: ' + legacySplash);
      console.log('ok: case 8-c legacy app image fields resolve');

      // ---- case 8-d: startFrom の旧形（start_from / ソース旗 / mapSlug 参照） ----
      // start_from（snake_case）だけをトップレベルに持つ旧保存形。
      // ソースは新形(mapUid=uid)だが表示用 slug を持ち、startFrom はその slug を指す。
      SqliteDataService.findMapByRef = async () => ({ uid: tileUid });
      const legacyStartFromDoc = {
        lang: 'ja',
        start_from: 'legacy-start-slug',
        sources: [{
          sourceType: 'maplat', mapUid: tileUid, mapSlug: 'legacy-start-slug', role: 'maplat',
        }],
      };
      const legacyStartFrom = await resolveAppListImage(legacyStartFromDoc);
      assert.ok(isLocalUrlFor(legacyStartFrom, nodePath.join(dataDir, 'tiles', tileUid, '0', '0', '0.png')),
        'case 8-d: start_from（旧 snake_case）と mapSlug 参照で startFrom 地図へ到達できる: ' + legacyStartFrom);

      // トップレベル startFrom を持たず、ソース旗だけが立つ旧保存形。
      // 旗の無い地図を先頭に置き、参照ごとに別の地図を返す。旗を読まずに先頭のソースを
      // 選ぶ実装では先頭の地図のタイルが返るので、旗の段が効いていることを区別できる。
      const otherUid = 'cccccccc-dddd-eeee-ffff-000000000000';
      await fsMkdir(nodePath.join(dataDir, 'tiles', otherUid, '0', '0'), { recursive: true });
      await fsWriteFile(nodePath.join(dataDir, 'tiles', otherUid, '0', '0', '0.png'), PNG);
      SqliteDataService.findMapByRef = async (ref) => ({ uid: ref });
      const flagStartFromDoc = {
        lang: 'ja',
        sources: [
          { sourceType: 'maplat', mapUid: otherUid, role: 'maplat' },
          { sourceType: 'maplat', mapUid: tileUid, role: 'maplat', startFrom: true },
        ],
      };
      const flagStartFrom = await resolveAppListImage(flagStartFromDoc);
      assert.ok(isLocalUrlFor(flagStartFrom, nodePath.join(dataDir, 'tiles', tileUid, '0', '0', '0.png')),
        'case 8-d: ソース旗の startFrom だけでも、旗の立つ地図へ到達できる: ' + flagStartFrom);
      console.log('ok: case 8-d legacy startFrom shapes resolve');

      console.log('smoke: ALL PASS');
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
        external: ['jimp'],
        output: {
          entryFileNames: 'resolver-containment-smoke.mjs',
          format: 'es',
        },
      },
    },
  });

  const { stdout, stderr } = await execFileAsync(process.execPath, [bundledFile], {
    cwd: projectRoot,
    timeout: 120000,
    maxBuffer: 1024 * 1024 * 8,
  });
  process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
} finally {
  await rm(workDir, { recursive: true, force: true });
}
