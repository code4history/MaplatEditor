// 地図 ZIP の安全検証の**実行時点**。
//
// 固定する受け入れ条件:
//   case 3(a)     tiles/ 位置の危険 entry（.. / 先頭スラッシュ / symlink / 重複名）が拒否される
//   case 3(a-1)   **展開・ファイル書き込みの前に**拒否される（一時展開先に危険 entry が出現しない）
//   case 3(a-2)   **pois/ を1件も含まない地図 ZIP でも**拒否される（dests が空でも検証が走る）
//   case 3(a-3)   完全ロールバックとして residue を持たない { err } が返る
//
// 【なぜ「範囲」だけでなく「時点」を固定するのか】
// DataUploadService.extractZip は ZIP を開いた（openImportableZip）直後に
// `zip.extractAll(dataTmpFolder)` で **全 entry を名前のままファイルシステムへ展開**し、
// その **後** で maps/ を読む。∴ map JSON から dests を決めた後にしか呼べない API の内側に
// 検証を置くと、危険 entry の書き込みに構造的に間に合わない。さらに外部 POI 参照を持たない
// 地図では dests が空になり、検証ごと省略され得る。
//
// 読み取りの部品（yauzl・zipArchive.ts）の名前の検査には依存しない（部品は名前を検査せずに返す）。
// ライブラリ更新で暗黙に安全性が変わることを避けるため、呼び出し側で明示的に検証する。
import { rm, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { crc32 } from 'node:zlib';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

// --- 生 ZIP ビルダ -----------------------------------------------------------
// adm-zip の addFile は **パスを正規化する**（'tiles/../../escape.jpg' → 'escape.jpg'、
// バックスラッシュ → スラッシュ、重複名は上書き）。∴ adm-zip で悪意ある ZIP は組めず、
// それで書いた fixture は「ライブラリが正規化してくれること」しか証明しない。
// 実際の攻撃者は adm-zip を使わないので、ここでは **local file header と central directory を
// 直接組んで**、生の entry 名をそのまま格納する。
function rawZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.from(e.data ?? '', 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);          // version needed
    lh.writeUInt16LE(0, 6);           // flags
    lh.writeUInt16LE(0, 8);           // method = stored
    lh.writeUInt16LE(0, 10);          // modtime
    lh.writeUInt16LE(0, 12);          // moddate
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);          // extra len
    locals.push(lh, name, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(0x031e, 4);      // version made by: unix
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);          // extra
    ch.writeUInt16LE(0, 32);          // comment
    ch.writeUInt16LE(0, 34);          // disk start
    ch.writeUInt16LE(0, 36);          // internal attrs
    // external attrs: unix mode を上位16bitへ。symlink は 0o120000
    ch.writeUInt32LE(((e.mode ?? 0o100644) << 16) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += lh.length + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(locals), cd, eocd]);
}

// 正常な地図 ZIP の骨格。**pois/ を1件も含まない**（case 3(a-2)）
const MAP_SKELETON = [
  { name: 'maps/himeji.json', data: JSON.stringify({ title: 'himeji' }) },
  { name: 'tmbs/himeji.jpg', data: 'thumb' },
  { name: 'tiles/himeji/0/0/0.jpg', data: 'tile' },
];

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const scratchRoot = path.join(projectRoot, '.tmp-smoke');
await mkdir(scratchRoot, { recursive: true });
const workDir = await makeSmokeScratch('archive-safety-timing-archive-safety-');
const entryFile = path.join(workDir, 'archive-safety-smoke.ts');
const electronStubFile = path.join(workDir, 'electron-stub.ts');
const electronStoreStubFile = path.join(workDir, 'electron-store-stub.ts');
const outDir = path.join(workDir, 'dist');
const bundledFile = path.join(outDir, 'archive-safety-smoke.mjs');

try {
  const dataDir = path.join(workDir, 'data');
  const tmpDir = path.join(workDir, 'tmp');
  const settingsPath = path.join(projectRoot, 'electron/services/SettingsService.ts');
  const uploadPath = path.join(projectRoot, 'electron/services/DataUploadService.ts');
  const packageServicePath = path.join(projectRoot, 'electron/services/PoiPackageService.ts');

  await mkdir(dataDir, { recursive: true });
  await mkdir(tmpDir, { recursive: true });
  await writeFile(electronStubFile, `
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
    export const BrowserWindow = class { static getAllWindows() { return []; } };
  `);
  await writeFile(electronStoreStubFile, `
    export default class Store<T extends Record<string, any>> {
      store: T;
      constructor(options: { defaults?: T } = {}) { this.store = { ...(options.defaults || {}) } as T; }
      get(key: string) { return this.store[key]; }
      set(key: string, value: any) { this.store[key as keyof T] = value; }
      has(key: string) { return Object.prototype.hasOwnProperty.call(this.store, key); }
    }
  `);

  // --- fixture: 生 ZIP で組む（adm-zip の正規化を回避）---------------------
  const fixtureDirOuter = path.join(workDir, 'fixtures');
  await mkdir(fixtureDirOuter, { recursive: true });
  const CASES = [
    { label: '.. セグメント（tiles 位置）', file: 'evil-dotdot.zip',
      entries: [...MAP_SKELETON, { name: 'tiles/../../escape.jpg', data: 'x' }],
      expect: 'Unsafe map package entry' },
    { label: '先頭スラッシュ（絶対パス）', file: 'evil-absolute.zip',
      entries: [...MAP_SKELETON, { name: '/etc/evil.jpg', data: 'x' }],
      expect: 'Unsafe map package entry' },
    { label: 'バックスラッシュ混入', file: 'evil-backslash.zip',
      entries: [...MAP_SKELETON, { name: 'tiles\\evil\\0.jpg', data: 'x' }],
      expect: 'Unsafe map package entry' },
    { label: 'symlink', file: 'evil-symlink.zip',
      entries: [...MAP_SKELETON, { name: 'tiles/himeji/link.jpg', data: '/etc/passwd', mode: 0o120777 }],
      expect: 'Unsafe map package entry' },
    { label: '重複名', file: 'evil-duplicate.zip',
      entries: [...MAP_SKELETON,
        { name: 'tiles/himeji/0/0/1.jpg', data: 'a' },
        { name: 'tiles/himeji/0/0/1.jpg', data: 'b' }],
      expect: 'Duplicate map package entry' },
  ];
  for (const c of CASES) {
    await writeFile(path.join(fixtureDirOuter, c.file), rawZip(c.entries));
  }
  await writeFile(path.join(fixtureDirOuter, 'safe.zip'), rawZip(MAP_SKELETON));
  // 重複名の拒否が ZIP を開いた後の entry 一覧の検査（zipEntryInfos）にあることに対する追加 fixture
  //   evil-duplicate-2.zip   同じプロセスで読む 2 件目の重複名（0.6.1 の例外文言は entry 名が古くなる）
  //   evil-poi-duplicate.zip POI パッケージ側の重複名
  //   bad-cen.zip            central directory の署名を壊した ZIP（重複名以外の読み取りの例外）
  await writeFile(path.join(fixtureDirOuter, 'evil-duplicate-2.zip'), rawZip([
    ...MAP_SKELETON,
    { name: 'tiles/himeji/0/0/2.jpg', data: 'a' },
    { name: 'tiles/himeji/0/0/2.jpg', data: 'b' },
  ]));
  await writeFile(path.join(fixtureDirOuter, 'evil-poi-duplicate.zip'), rawZip([
    { name: 'pois/a.geojson', data: '{}' },
    { name: 'pois/a.geojson', data: '{}' },
  ]));
  {
    const buf = rawZip(MAP_SKELETON);
    // EOCD（末尾 22 byte）の offset 16 が central directory の開始位置。そこの署名を 0 にする
    buf.writeUInt32LE(0, buf.readUInt32LE(buf.length - 22 + 16));
    await writeFile(path.join(fixtureDirOuter, 'bad-cen.zip'), buf);
  }

  await writeFile(entryFile, `
    import assert from 'node:assert/strict';
    import { mkdir as fsMkdir, writeFile as fsWriteFile, readdir as fsReaddir } from 'node:fs/promises';
    import { existsSync } from 'node:fs';
    import nodePath from 'node:path';
    import { openZipArchive } from ${JSON.stringify(path.join(projectRoot, 'electron/utils/zipArchive.ts'))};

    const workDir = ${JSON.stringify(workDir)};
    const dataDir = ${JSON.stringify(dataDir)};
    const tmpDir = ${JSON.stringify(tmpDir)};

    const { default: SettingsService } = await import(${JSON.stringify(settingsPath)});
    SettingsService.set('saveFolder', dataDir);
    SettingsService.set('tmpFolder', tmpDir);
    const { default: dataUploadService } = await import(${JSON.stringify(uploadPath)});
    const { zipEntryInfos } = await import(${JSON.stringify(packageServicePath)});

    const fixtureDir = nodePath.join(workDir, 'fixtures');
    await fsMkdir(fixtureDir, { recursive: true });
    const zipTmpFolder = nodePath.join(tmpDir, 'zip');

    // 一時展開先に何が出現したかを数える（case 3(a-1) の観察手段）
    const extractedNames = async (): Promise<string[]> => {
      if (!existsSync(zipTmpFolder)) return [];
      const out: string[] = [];
      const walk = async (dir: string, prefix: string) => {
        for (const e of await fsReaddir(dir, { withFileTypes: true })) {
          const rel = prefix ? prefix + '/' + e.name : e.name;
          if (e.isDirectory()) await walk(nodePath.join(dir, e.name), rel);
          else out.push(rel);
        }
      };
      await walk(zipTmpFolder, '');
      return out;
    };

    // hasPois は fixture の生成入力から判定する（adm-zip 0.6.1 は重複名の ZIP の
    // getEntries() で投げるため、前提検査を adm-zip の読み取りに依存させない）
    const CASES = ${JSON.stringify(CASES.map((c) => ({
      label: c.label,
      file: c.file,
      expect: c.expect,
      hasPois: c.entries.some((e) => e.name.startsWith('pois/')),
    })))};

    for (const c of CASES) {
      const zipPath = nodePath.join(${JSON.stringify(fixtureDirOuter)}, c.file);

      // 前提: 危険 entry が **生のまま** ZIP に入っていること（fixture が無効化されていない）
      assert.equal(
        c.hasPois, false,
        c.label + ': case 3(a-2) fixture は pois/ を1件も含まないこと',
      );

      const result = await dataUploadService.extractZip(zipPath);

      // (a) 拒否されること
      assert.ok(result && typeof result.err === 'string',
        c.label + ': case 3(a) { err } で拒否されること（実際: ' + JSON.stringify(result) + '）');
      assert.ok(result.err.includes(c.expect),
        c.label + ': case 3(a) 安全検証のメッセージであること（実際: ' + result.err + '）');

      // (a-3) 完全ロールバック（展開前の失敗なので残留が原理的に存在しない）
      assert.equal('residue' in result, false,
        c.label + ': case 3(a-3) 展開前の失敗は残留を持たないため residue を付けないこと');

      // (a-1) 展開・ファイル書き込みの前に拒否されること
      const written = await extractedNames();
      assert.deepEqual(written, [],
        c.label + ': case 3(a-1) 一時展開先に entry が1件も出現しないこと（実際に出た: ' + JSON.stringify(written) + '）');
      console.log('ok: case 3(a) ' + c.label);
    }

    // -----------------------------------------------------------------------
    // 安全な地図 ZIP は安全検証を素通りする（検証が過剰に拒否していないことの確認）。
    // ここから先は既存の検証（slug 可用性など）に委ねられるため、
    // 安全検証由来のメッセージで落ちていないことだけを固定する。
    // -----------------------------------------------------------------------
    {
      const zipPath = nodePath.join(${JSON.stringify(fixtureDirOuter)}, 'safe.zip');
      const result = await dataUploadService.extractZip(zipPath);
      if (result && typeof result.err === 'string') {
        assert.doesNotMatch(
          result.err, /Unsafe map package entry|Duplicate map package entry/,
          '安全な地図 ZIP が安全検証で拒否されないこと（実際の err: ' + result.err + '）',
        );
      }
      console.log('ok: 安全な地図 ZIP は安全検証を通る');
    }

    // -----------------------------------------------------------------------
    // zipEntryInfos の共有: symlink 判定を二重実装しないための共通変換
    // -----------------------------------------------------------------------
    {
      const zipPath = nodePath.join(${JSON.stringify(fixtureDirOuter)}, 'safe.zip');
      const archive = await openZipArchive(zipPath, 'map package');
      const infos = zipEntryInfos(archive);
      await archive.close();
      for (const i of infos) {
        assert.equal(typeof i.name, 'string');
        assert.equal(Number.isSafeInteger(i.size), true, 'size は安全整数であること: ' + i.name);
        assert.equal(typeof i.isSymlink, 'boolean', 'isSymlink を必ず埋めること: ' + i.name);
      }
      assert.ok(infos.some((i: any) => i.name === 'maps/himeji.json'));
      console.log('ok: zipEntryInfos が PoiPackageEntryInfo を組む');
    }

    // -----------------------------------------------------------------------
    // 重複名のメッセージを adm-zip の版に依らず保つ。
    // 0.6.1 は重複名を getEntries() の中で拒否し、その例外文言の entry 名は同一プロセスの
    // 2 件目以降で古くなる（上流の不具合）。また例外の後に同じインスタンスを読み直すと
    // 部分的な entry 一覧で黙って進む。製品は重複名だけを製品のメッセージへ写す。
    // -----------------------------------------------------------------------
    {
      const { importPoiZip } = await import(${JSON.stringify(packageServicePath)});

      // (i) 2 件目の重複名 ZIP（同じプロセス）
      const dup2 = nodePath.join(${JSON.stringify(fixtureDirOuter)}, 'evil-duplicate-2.zip');
      const r2 = await dataUploadService.extractZip(dup2);
      assert.ok(r2 && typeof r2.err === 'string',
        '2 件目の重複名: { err } で拒否されること（実際: ' + JSON.stringify(r2) + '）');
      assert.ok(r2.err.startsWith('Duplicate map package entry'),
        '2 件目の重複名: 製品のメッセージで始まること（実際: ' + r2.err + '）');
      assert.equal(r2.err.includes('ADM-ZIP'), false,
        '2 件目の重複名: adm-zip の例外文言を出さないこと（実際: ' + r2.err + '）');
      const suffix = r2.err.slice('Duplicate map package entry'.length);
      assert.ok(suffix === '' || suffix === ': tiles/himeji/0/0/2.jpg',
        '2 件目の重複名: entry 名を出すなら実際の重複名であること（実際: ' + r2.err + '）');
      const written2 = await extractedNames();
      assert.deepEqual(written2, [],
        '2 件目の重複名: 一時展開先に entry が1件も出現しないこと（実際に出た: ' + JSON.stringify(written2) + '）');
      console.log('ok: (i) 2 件目の重複名 ZIP');

      // (ii) POI パッケージの重複名
      const poiDup = nodePath.join(${JSON.stringify(fixtureDirOuter)}, 'evil-poi-duplicate.zip');
      await assert.rejects(
        () => importPoiZip(poiDup),
        (e: any) => {
          assert.ok(String(e?.message).startsWith('Duplicate POI package entry'),
            'POI の重複名: 製品のメッセージで拒否されること（実際: ' + e?.message + '）');
          return true;
        },
      );
      console.log('ok: (ii) POI パッケージの重複名');

      // (iii) 重複名以外の読み取りの例外（中央ディレクトリの署名の破損）は、重複名と取り違えず、
      // 壊れた ZIP（ZipImportError 'corrupt'）として投げる
      const badCen = nodePath.join(${JSON.stringify(fixtureDirOuter)}, 'bad-cen.zip');
      await assert.rejects(
        () => openZipArchive(badCen, 'map package'),
        (e: any) => e?.name === 'ZipImportError' && e.kind === 'corrupt' && !String(e.message).startsWith('Duplicate'),
        '重複名以外の例外は壊れた ZIP として投げること',
      );
      const badCenResult = await dataUploadService.extractZip(badCen);
      assert.equal(badCenResult.err, 'Corrupt', '壊れた中央ディレクトリは Corrupt（実際: ' + JSON.stringify(badCenResult) + '）');
      console.log('ok: (iii) 重複名以外の読み取りの例外は corrupt');
    }

    console.log('archive safety timing OK');
  `);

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
        external: ['jimp', 'adm-zip'],
        output: { entryFileNames: 'archive-safety-smoke.mjs', format: 'es' },
      },
    },
  });

  await execFileAsync(process.execPath, [bundledFile], {
    cwd: projectRoot,
    timeout: 120000,
    maxBuffer: 1024 * 1024 * 8,
  });

  console.log('archive safety timing smoke passed');
} finally {
  await rm(workDir, { recursive: true, force: true });
}
