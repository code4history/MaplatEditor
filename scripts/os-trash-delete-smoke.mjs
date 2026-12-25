// スモーク: 地図削除の originals 退避先を OS ゴミ箱 (shell.trashItem) へ移行した
// 新契約の分岐網羅 + 独自 trash 撤去の構造 assert。
// originals-lifecycle-smoke と同じ sandbox 方式 (vite SSR ビルド + electron/electron-store スタブ + saveFolder=一時dir)。
// スタブ shell.trashItem は呼び出しを記録し、指示に応じて reject できる (テストハーネス側の
// 既存様式であり、製品コードへの差し替え機構ではない。製品は素の `import { shell } from 'electron'`)。
// シナリオ:
//   Part A: 順序契約 — DB delete 強制失敗時は rethrow / trashItem 呼び出し 0件 / originals 無傷
//   Part B: 成功系 — canonical 全 variant + 一意 legacy の絶対パスで trashItem が呼ばれ、
//           tiles/tmbs/512 は従来どおり直接削除される（呼び出し集合の検査）
//   Part C: trashItem 失敗の継続 — reject でも削除全体は完遂し対象は live 残置 + warning
//   Part D: ambiguous legacy (2件) は trashItem 対象にせず live 残置 + warning
//   Part E: 構造 assert (撤去の恒久ガード、Part C の確立様式) —
//           MapTrashReconcileService.ts 不在 / reconcileDeletedMapsTrash 参照 0件 /
//           'trash' literal（stage: の値を除く）0件 / moveToTrash・rollbackMoves 残存 0件
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { rm, mkdir, writeFile, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const scratchRoot = path.join(projectRoot, '.tmp-smoke');
await mkdir(scratchRoot, { recursive: true });
const workDir = await makeSmokeScratch('os-trash-delete-');
const entryFile = path.join(workDir, 'os-trash-delete-smoke.ts');
const electronStubFile = path.join(workDir, 'electron-stub.ts');
const electronStoreStubFile = path.join(workDir, 'electron-store-stub.ts');
const outDir = path.join(workDir, 'dist');
const bundledFile = path.join(outDir, 'os-trash-delete-smoke.mjs');

// ---- Part E 補助: ディレクトリを再帰走査して .ts ファイル中の文字列出現を数える ----
async function walkFiles(dir, exts) {
  const out = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.tmp-smoke' || entry.name === 'dist') continue;
      out.push(...(await walkFiles(full, exts)));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

// needle は文字列（部分一致）・RegExp・述語関数のいずれか。
function matchesNeedle(content, needle) {
  if (typeof needle === 'string') return content.includes(needle);
  if (typeof needle === 'function') return needle(content);
  return needle.test(content);
}

// 撤去した独自 trash 機構の残骸（bd3be75 で消えた `path.join(saveFolder, 'trash', 'maps')` 等）を検出する
// needle: `'trash'`／`"trash"` の literal のうち、`stage:` の値（型の `stage?: 'trash'` を含む）でないもの。
// 旧 needle `'trash'` は ImageAssetService の `stage: 'trash'`（画像アセット
// 削除の警告の段階名・取り込みの補償の別機構）に当たる偽陽性だったため、その形だけを除いた。
// パス構築の式に限る形（`path.join(…)` の正規表現）は、第 1 引数に入れ子の呼び出しを持つ形
// （`path.join(SettingsService.get('saveFolder') as string, 'trash')`）や名前付き import の
// `join(…, 'trash')` を取りこぼすため採らない。
const TRASH_PATH_NEEDLE = (content) => {
  for (const m of content.matchAll(/['"]trash['"]/g)) {
    const before = content.slice(Math.max(0, m.index - 40), m.index);
    const after = content.slice(m.index + m[0].length);
    if (/\bstage\??\s*:\s*$/.test(before)) continue;
    // Linux の OS ゴミ箱 fallback は gio のコマンド名にこの literal を使う。
    // path API の literal 検査には該当しないため許容し、独自 trash path の検出は維持する。
    if (/\bexecFileAsync\(\s*['"]gio['"]\s*,\s*\[\s*$/.test(before) && /^\s*[,\]]/.test(after)) continue;
    return true;
  }
  return false;
};

async function countOccurrences(dirs, exts, needle) {
  let count = 0;
  const hits = [];
  for (const dir of dirs) {
    const files = await walkFiles(dir, exts);
    for (const file of files) {
      const content = await readFile(file, 'utf8');
      if (matchesNeedle(content, needle)) {
        count += 1;
        hits.push(file);
      }
    }
  }
  return { count, hits };
}

try {
  const settingsPath = path.join(projectRoot, 'electron/services/SettingsService.ts');
  const sqlitePath = path.join(projectRoot, 'electron/services/SqliteDataService.ts');
  const mapDataServicePath = path.join(projectRoot, 'electron/services/MapDataService.ts');
  const mapDeleteTrashServicePath = path.join(projectRoot, 'electron/services/MapDeleteTrashService.ts');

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
      // shell.trashItem スタブ — 呼び出しを記録し、指示に応じて reject する。
      // 成功時はファイルシステムに一切触れない (record-only)。live 消滅の実証は
      // 本物の trashItem を呼ぶ E2E (tests/e2e/os-trash-delete.spec.ts) が担う
      export const shell = {
        trashCalls: [] as string[],
        rejectAll: false,
        async trashItem(p: string): Promise<void> {
          shell.trashCalls.push(p);
          if (shell.rejectAll) throw new Error('stub-trashitem-rejected: ' + p);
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
      const { default: MapDataService } = await import(${JSON.stringify(mapDataServicePath)});
      const { deleteMapWithTrash } = await import(${JSON.stringify(mapDeleteTrashServicePath)});
      // 製品コードと同一モジュール instance のスタブ (alias 'electron' と同じファイルに解決される)
      const { shell } = await import(${JSON.stringify(electronStubFile)});

      function setSaveFolder(dir: string) {
        SettingsService.set('saveFolder', dir);
        return {
          dataDir: dir,
          originalsDir: path.join(dir, 'originals'),
          tilesDir: path.join(dir, 'tiles'),
          thumbsDir: path.join(dir, 'tmbs'),
        };
      }

      async function seedMapFiles(dirs: any, uid: string, exts: string[], legacyNames: string[]) {
        for (const ext of exts) {
          await fs.writeFile(path.join(dirs.originalsDir, uid + '.' + ext), 'canonical-bytes-' + ext);
        }
        for (const name of legacyNames) {
          await fs.writeFile(path.join(dirs.originalsDir, name), 'legacy-bytes-' + name);
        }
        await fs.ensureDir(path.join(dirs.tilesDir, uid, '0'));
        await fs.writeFile(path.join(dirs.tilesDir, uid, '0', '0.jpg'), 'tile-bytes');
        await fs.ensureDir(dirs.thumbsDir);
        await fs.writeFile(path.join(dirs.thumbsDir, uid + '.jpg'), 'thumb-bytes');
        await fs.writeFile(path.join(dirs.thumbsDir, uid + '_512.webp'), 'thumb-512-bytes');
      }

      async function readWarn(fn: () => Promise<any>): Promise<{ result: any; warnings: string[] }> {
        const warnings: string[] = [];
        const originalWarn = console.warn;
        console.warn = (...args: any[]) => { warnings.push(args.join(' ')); };
        try {
          const result = await fn();
          return { result, warnings };
        } finally {
          console.warn = originalWarn;
        }
      }

      // ============================================================
      // Part A: 順序契約 — DB delete 強制失敗時は rethrow / trashItem 0件 / originals 無傷
      // ============================================================
      {
        const dirs = setSaveFolder(${JSON.stringify(path.join(workDir, 'data-part-a'))});
        await fs.ensureDir(dirs.originalsDir);
        await SqliteDataService.getDb();

        const UID_A = 'a1111111-1111-4111-8111-111111111111';
        const SLUG_A = 'a1-order-contract';
        await SqliteDataService.createMap(SLUG_A, { imageExtension: 'jpg', gcps: [], edges: [], sub_maps: [] }, UID_A);
        await seedMapFiles(dirs, UID_A, ['jpg'], [SLUG_A + '.jpg']);

        shell.trashCalls.length = 0;
        const originalDeleteMap = SqliteDataService.deleteMap.bind(SqliteDataService);
        SqliteDataService.deleteMap = async () => { throw new Error('forced-db-delete-failure'); };
        let threw = false;
        try {
          await deleteMapWithTrash(UID_A);
        } catch (e: any) {
          threw = true;
          assert.equal(e.message, 'forced-db-delete-failure');
        } finally {
          SqliteDataService.deleteMap = originalDeleteMap;
        }
        assert.ok(threw, 'DB delete 失敗時は例外が伝播するはず ');
        assert.equal(shell.trashCalls.length, 0, 'DB delete 失敗時は trashItem が一切呼ばれないはず (順序契約): ' + JSON.stringify(shell.trashCalls));
        assert.ok(await SqliteDataService.findMap(UID_A), 'DB delete 失敗時は DB row が残っているはず');
        const canonicalA = path.join(dirs.originalsDir, UID_A + '.jpg');
        const legacyA = path.join(dirs.originalsDir, SLUG_A + '.jpg');
        assert.ok(await fs.pathExists(canonicalA), 'canonical は live に無傷で残るはず (移動ゼロ)');
        assert.equal(await fs.readFile(canonicalA, 'utf8'), 'canonical-bytes-jpg');
        assert.ok(await fs.pathExists(legacyA), 'legacy も live に無傷で残るはず (移動ゼロ)');
        assert.equal(await fs.readFile(legacyA, 'utf8'), 'legacy-bytes-' + SLUG_A + '.jpg');
        assert.ok(await fs.pathExists(path.join(dirs.tilesDir, UID_A)), 'DB delete 失敗時は tiles も削除されないはず');
        assert.ok(await fs.pathExists(path.join(dirs.thumbsDir, UID_A + '.jpg')), 'DB delete 失敗時は thumbnail も削除されないはず');
        assert.ok(!(await fs.pathExists(path.join(dirs.dataDir, 'trash'))), '独自 trash/ ディレクトリは一切生成されないはず ');
        console.log('ok: (Part A) DB delete failure rethrows with zero trashItem calls and originals untouched ');
      }

      // ============================================================
      // Part B: 成功系 — canonical 全 variant + 一意 legacy の絶対パスで trashItem / tiles・tmbs 直接削除
      // ============================================================
      {
        const dirs = setSaveFolder(${JSON.stringify(path.join(workDir, 'data-part-b'))});
        await fs.ensureDir(dirs.originalsDir);

        const UID_B = 'b1111111-1111-4111-8111-111111111111';
        const SLUG_B = 'b1-success-set';
        await SqliteDataService.createMap(SLUG_B, { imageExtension: 'jpg', gcps: [], edges: [], sub_maps: [] }, UID_B);
        // canonical 2 variant (jpg/png) + 一意 legacy 1件
        await seedMapFiles(dirs, UID_B, ['jpg', 'png'], [SLUG_B + '.jpg']);

        shell.trashCalls.length = 0;
        await MapDataService.deleteMap(UID_B);

        assert.equal(await SqliteDataService.findMap(UID_B), null, 'DB row は削除されているはず');
        const expected = [
          path.join(dirs.originalsDir, UID_B + '.jpg'),
          path.join(dirs.originalsDir, UID_B + '.png'),
          path.join(dirs.originalsDir, SLUG_B + '.jpg'),
        ].sort();
        assert.deepEqual([...shell.trashCalls].sort(), expected,
          'canonical 全 variant + 一意 legacy が trashItem に渡るはず : ' + JSON.stringify(shell.trashCalls));
        for (const p of shell.trashCalls) {
          assert.ok(path.isAbsolute(p), 'trashItem へは絶対パスのみを渡すはず (相対パス禁止): ' + p);
        }
        assert.ok(!(await fs.pathExists(path.join(dirs.tilesDir, UID_B))), 'tiles はゴミ箱でなく従来どおり直接削除されるはず ()');
        assert.ok(!(await fs.pathExists(path.join(dirs.thumbsDir, UID_B + '.jpg'))), 'thumbnail は直接削除されるはず');
        assert.ok(!(await fs.pathExists(path.join(dirs.thumbsDir, UID_B + '_512.webp'))), '512 thumbnail は直接削除されるはず');
        assert.ok(!(await fs.pathExists(path.join(dirs.dataDir, 'trash'))), '独自 trash/ ディレクトリは生成されないはず ');
        console.log('ok: (Part B) successful delete passes canonical variants + unique legacy to trashItem and removes tiles/tmbs directly ');
      }

      // ============================================================
      // Part C: trashItem 失敗の継続 — reject でも削除完遂・対象 live 残置 + warning
      // ============================================================
      {
        const dirs = setSaveFolder(${JSON.stringify(path.join(workDir, 'data-part-c'))});
        await fs.ensureDir(dirs.originalsDir);

        const UID_C = 'c1111111-1111-4111-8111-111111111111';
        const SLUG_C = 'c1-trash-reject';
        await SqliteDataService.createMap(SLUG_C, { imageExtension: 'jpg', gcps: [], edges: [], sub_maps: [] }, UID_C);
        await seedMapFiles(dirs, UID_C, ['jpg'], []);

        shell.trashCalls.length = 0;
        shell.rejectAll = true;
        let warnings: string[] = [];
        try {
          ({ warnings } = await readWarn(() => MapDataService.deleteMap(UID_C)));
        } finally {
          shell.rejectAll = false;
        }

        assert.equal(await SqliteDataService.findMap(UID_C), null, 'trashItem 失敗でも DB row は削除されるはず (削除全体は成功)');
        assert.equal(shell.trashCalls.length, 1, 'canonical 1件に対して trashItem が呼ばれた記録があるはず');
        const canonicalC = path.join(dirs.originalsDir, UID_C + '.jpg');
        assert.ok(await fs.pathExists(canonicalC), 'trashItem 失敗した対象は live 残置のままのはず (非破壊)');
        assert.equal(await fs.readFile(canonicalC, 'utf8'), 'canonical-bytes-jpg', '残置ファイルの内容も無傷のはず');
        assert.ok(!(await fs.pathExists(path.join(dirs.tilesDir, UID_C))), 'trashItem 失敗でも tiles 削除は継続されるはず ');
        assert.ok(!(await fs.pathExists(path.join(dirs.thumbsDir, UID_C + '.jpg'))), 'trashItem 失敗でも thumbnail 削除は継続されるはず');
        assert.ok(
          warnings.some((w) => w.includes('OS trash') && w.includes(canonicalC)),
          'trashItem 失敗時は対象パスを含む console.warn が出るはず : ' + JSON.stringify(warnings)
        );
        console.log('ok: (Part C) trashItem rejection is per-file warned, target left live, delete completes ');
      }

      // ============================================================
      // Part D: ambiguous legacy (2件) は trashItem 対象にせず live 残置 + warning
      // ============================================================
      {
        const dirs = setSaveFolder(${JSON.stringify(path.join(workDir, 'data-part-d'))});
        await fs.ensureDir(dirs.originalsDir);

        const UID_D = 'd1111111-1111-4111-8111-111111111111';
        const SLUG_D = 'd1-ambiguous-legacy';
        await SqliteDataService.createMap(SLUG_D, { imageExtension: 'jpg', gcps: [], edges: [], sub_maps: [] }, UID_D);
        // canonical 1件 + 同 slug の legacy 2件 (ambiguous)
        await seedMapFiles(dirs, UID_D, ['jpg'], [SLUG_D + '.jpg', SLUG_D + '.png']);

        shell.trashCalls.length = 0;
        const { warnings } = await readWarn(() => MapDataService.deleteMap(UID_D));

        assert.equal(await SqliteDataService.findMap(UID_D), null, 'ambiguous legacy があっても DB row は削除されるはず');
        assert.deepEqual(
          shell.trashCalls,
          [path.join(dirs.originalsDir, UID_D + '.jpg')],
          'trashItem 対象は canonical のみのはず (ambiguous legacy は対象外): ' + JSON.stringify(shell.trashCalls)
        );
        assert.ok(await fs.pathExists(path.join(dirs.originalsDir, SLUG_D + '.jpg')), 'ambiguous legacy(jpg) は live 残置のはず ');
        assert.ok(await fs.pathExists(path.join(dirs.originalsDir, SLUG_D + '.png')), 'ambiguous legacy(png) も live 残置のはず');
        assert.ok(
          warnings.some((w) => w.includes('ambiguous legacy') && w.includes('candidates=2') && w.includes(UID_D) && w.includes(SLUG_D)),
          'legacyCandidateCount を含む console.warn が出るはず : ' + JSON.stringify(warnings)
        );
        console.log('ok: (Part D) ambiguous legacy files stay live with a warning; only canonical goes to trashItem ');
      }

      console.log('os-trash delete smoke (Part A-D) passed');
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
          entryFileNames: 'os-trash-delete-smoke.mjs',
          format: 'es',
        },
      },
    },
  });

  // Linux の退避先（gio trash）が本物のゴミ箱へ動かすと、「失敗した対象は残る」の検査ができない。
  // 必ず失敗する gio を PATH の先頭に置き、gio の有る機械でも無い機械でも同じ結果にする
  const fakeBin = path.join(workDir, 'fake-bin');
  await mkdir(fakeBin, { recursive: true });
  await writeFile(path.join(fakeBin, 'gio'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const { stdout } = await execFileAsync(process.execPath, [bundledFile], {
    env: { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}` },
    cwd: projectRoot,
    timeout: 180000,
    maxBuffer: 1024 * 1024 * 8,
  });
  process.stdout.write(stdout);

  // ============================================================
  // Part E: 構造 assert (撤去の恒久ガード。Part C の確立様式)
  // ============================================================
  const reconcileServicePath = path.join(projectRoot, 'electron/services/MapTrashReconcileService.ts');
  assert.equal(
    existsSync(reconcileServicePath),
    false,
    'electron/services/MapTrashReconcileService.ts が撤去されていない (起動時 reconcile は OS のゴミ箱への委譲で廃止)'
  );

  // 自己検査 (T1-1): 狭めた needle が撤去対象の復活には今も当たり、別機構には当たらないこと
  {
    const revived = "const dir = path.join(saveFolder, 'trash', 'maps');";
    const revivedResolve = 'const dir = path.resolve(dataDir, "trash");';
    const revivedNested = "const dir = path.join(SettingsService.get('saveFolder') as string, 'trash');";
    const revivedNamedImport = "import { join } from 'node:path';\nconst dir = join(saveFolder, 'trash', 'maps');";
    const osTrashCommand = "await execFileAsync('gio', ['trash', '--', target]);";
    const otherMechanism = [
      "  warning?: { stage: 'trash'; message: string };",
      "    const trashDir = path.join(this.assetsDir, '_trash');",
      "        warning: { stage: 'trash', message: 'x' },",
    ].join('\n');
    assert.equal(matchesNeedle(revived, TRASH_PATH_NEEDLE), true, 'T1-1: path.join(…, \'trash\') の復活を検出できない');
    assert.equal(matchesNeedle(revivedResolve, TRASH_PATH_NEEDLE), true, 'T1-1: path.resolve(…, "trash") の復活を検出できない');
    assert.equal(matchesNeedle(revivedNested, TRASH_PATH_NEEDLE), true, 'T1-1: 入れ子の呼び出しを第 1 引数に持つ path.join(…, \'trash\') の復活を検出できない');
    assert.equal(matchesNeedle(revivedNamedImport, TRASH_PATH_NEEDLE), true, 'T1-1: 名前付き import の join(…, \'trash\') の復活を検出できない');
    assert.equal(matchesNeedle(osTrashCommand, TRASH_PATH_NEEDLE), false, 'T1-1: Linux の gio OS ゴミ箱呼び出しを独自 trash path と誤検出する');
    assert.equal(matchesNeedle(otherMechanism, TRASH_PATH_NEEDLE), false, 'T1-1: 別機構 (stage: \'trash\' / \'_trash\') を誤検出する');
    console.log('ok: (Part E self-check T1-1) trash needle hits revived path.join/resolve/join(…\'trash\') incl. nested first arg and ignores stage:\'trash\' / \'_trash\'');
  }

  const productDirs = [path.join(projectRoot, 'electron')];
  for (const needle of ['reconcileDeletedMapsTrash', 'moveToTrash', 'rollbackMoves', TRASH_PATH_NEEDLE]) {
    const { count, hits } = await countOccurrences(productDirs, ['.ts'], needle);
    assert.equal(
      count,
      0,
      `製品コード (electron/) に ${needle} が残存している (独自 trash 機構の残骸): ${JSON.stringify(hits)}`
    );
  }
  console.log('ok: (Part E) MapTrashReconcileService absent; no reconcile/moveToTrash/rollbackMoves/\'trash\' (non-stage) remnants in electron/ ');

  console.log('os-trash delete smoke passed');
} finally {
  await rm(workDir, { recursive: true, force: true });
}
