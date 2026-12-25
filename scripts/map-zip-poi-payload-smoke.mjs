// スモーク: 地図 ZIP に同梱される POI（pois/・imgs/）の容量上限の経路差。
//
// 背景（2026-11-20 実測）: 人間が書き出した地図 zip（162 MB、imgs/ に 6.9〜19.3 MB の画像が
// 11 枚で POI の中身の合計 約 143 MB）を同じエディタで取り込むと
// 「地図データのインポートでエラーが発生しました。」で止まった（main のログは
// `POI package is too large`）。**アプリ自身が書き出した zip を同じアプリが取り込めない**のが不具合の本体。
//
// 固定すること:
//   (A) 地図 zip の imgs/ に 18 MiB の画像を 6 枚（合計 108 MiB = 旧上限 100 MiB 超）入れ、
//       POI の html から参照させる → 取り込みが成功し、html の参照が maplat-asset: に正本化される
//   (B) 21 MiB の画像 1 枚 → 専用のコード 'PoiImageTooLarge' と entry 名が返る
//       （1 枚あたり 20 MiB の上限は地図 zip 経路でも残す）
//   (B2) POI payload（pois/ + imgs/）の合計がちょうど 512 件なら通り、513 件なら
//       専用のコード 'PoiTooManyEntries' が返る（件数の上限 512 も地図 zip 経路で残す）
//   (B3) 外部 POI 文書を参照しない地図 zip でも、**展開の前の検査**で拒否される。
//       一時展開先（tmpFolder/zip）にファイルが 1 件も書かれず、失敗後に何も残らない
//   (B4) ディレクトリの entry（imgs/ など）は件数に数えない。ファイルちょうど 512 件＋imgs/ は通る
//   (B6) 20 MiB を超える POI 文書（画像の上限は受けない）が地図 ZIP・POI 単体で往復できる
//   (B7) 文書の上限（256 MiB）を超えたら専用のコード（PoiDocumentTooLarge）と文書の名前
//   (B5) 並行した取り込みの一方が失敗しても、もう一方の展開物を消さない（展開先は取り込みごとに別）
//   (C) POI 単体パッケージの合計の上限は 1 GiB。ちょうど 1 GiB は通る / 1 GiB + 1 は拒否される
//   (C2) importManagedPoiDocuments は既定で合計を掛け、applyTotalLimit: false では掛けない
//       （地図 zip 経路が渡す値。**経路差の配線**の固定）
//   (D) 上限の例外は構造（kind・entryName）を持ち、message の文面は従来どおり
//
// 実行方法: node scripts/map-zip-poi-payload-smoke.mjs。fixture は小さく保ち、
// 大きい画像はゼロ画素の BMP（デコードできる実画像。asset 登録が jimp でデコードするため）で作る。
// 失敗しても途中で止めず、全部の結果を出してから exit 1 にする。
import { rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const scratchRoot = path.join(projectRoot, '.tmp-smoke');
await mkdir(scratchRoot, { recursive: true });
const workDir = await makeSmokeScratch('map-zip-poi-payload-');
const fixtureDir = await makeSmokeScratch('map-zip-poi-payload-fixtures-');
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
    import { writeFile as fsWriteFile, readFile as fsReadFile } from 'node:fs/promises';
    import nodeFs, { existsSync } from 'node:fs';
    import nodePath from 'node:path';
    import AdmZip from 'adm-zip';

    const workDir = ${JSON.stringify(workDir)};
    const fixtureDir = ${JSON.stringify(fixtureDir)};
    const tmpDir = ${JSON.stringify(tmpDir)};
    const MiB = 1024 * 1024;
    const GiB = 1024 * MiB;

    const { default: SettingsService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/SettingsService.ts'))});
    SettingsService.set('saveFolder', ${JSON.stringify(dataDir)});
    SettingsService.set('tmpFolder', ${JSON.stringify(tmpDir)});
    SettingsService.set('lang', 'ja');
    const { default: SqliteDataService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/SqliteDataService.ts'))});
    const { default: dataUploadService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/DataUploadService.ts'))});
    const { default: poiSourceService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/PoiSourceService.ts'))});
    const poiPackageService = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/PoiPackageService.ts'))});

    // 製品の口（開いた ZipArchive を渡す）を、path から開いて閉じる試験用の包み
    const { openZipArchive } = await import(${JSON.stringify(path.join(projectRoot, 'electron/utils/zipArchive.ts'))});
    const importFromPath = async (filePath: string, dests: string[], options?: { applyTotalLimit?: boolean }) => {
      const archive = await openZipArchive(filePath, 'POI package');
      try { return await poiPackageService.importManagedPoiDocuments(archive, dests, options); } finally { await archive.close(); }
    };
    const poiPackage = await import(${JSON.stringify(path.join(projectRoot, 'src/utils/poiPackage.ts'))});
    await SqliteDataService.getDb();

    const failures: string[] = [];
    const check = async (label: string, fn: () => unknown | Promise<unknown>) => {
      try {
        const note = await fn();
        console.log('ok ' + label + (note ? ': ' + note : ''));
      } catch (e) {
        failures.push(label);
        console.log('NG ' + label + ': ' + String((e as any)?.message ?? e).split('\\n')[0].slice(0, 300));
      }
    };

    // 戻り値に、利用者に見せてはいけない原文や一時パスが混ざらないこと
    const forbidden = (label: string, value: unknown) => {
      const s = JSON.stringify(value);
      for (const needle of ['ADM-ZIP', '{0}', 'inflate', fixtureDir, workDir]) {
        assert.equal(s.includes(needle), false, label + ' の戻り値に ' + JSON.stringify(needle) + ' が含まれる: ' + s);
      }
    };

    let serial = 0;
    const writeFixture = async (name: string, buf: Buffer) => {
      const p = nodePath.join(fixtureDir, (++serial) + '-' + name);
      await fsWriteFile(p, buf);
      return p;
    };

    // ゼロ画素の BMP を作る。**デコードできる実画像**である必要がある
    // （POI ZIP 同梱画像は ImageAssetService.add が jimp でデコードして asset 登録する。
    //   無効なバイト列の「ゼロ埋め」は拒まれる）。画素はゼロのまま、ヘッダだけを書く。
    const makeBmp = (width: number, height: number): Buffer => {
      const rowBytes = width * 3;
      assert.equal(rowBytes % 4, 0, 'BMP の行長は 4 の倍数であること');
      const dataSize = rowBytes * height;
      const buf = Buffer.alloc(54 + dataSize);
      buf.write('BM', 0);
      buf.writeUInt32LE(54 + dataSize, 2);
      buf.writeUInt32LE(54, 10);
      buf.writeUInt32LE(40, 14);
      buf.writeInt32LE(width, 18);
      buf.writeInt32LE(height, 22);
      buf.writeUInt16LE(1, 26);
      buf.writeUInt16LE(24, 28);
      buf.writeUInt32LE(dataSize, 34);
      return buf;
    };

    const fc = (opts: { name?: string; html?: string } = {}) => ({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [134.69, 34.84] },
        properties: { name: opts.name ?? 'poi', ...(opts.html ? { html: opts.html } : {}) },
      }],
    });
    const htmlRef = (names: string[]) =>
      '<p>poi images</p>' + names.map((n) => '<img src="imgs/' + n + '">').join('');

    // 地図 zip を組む（pois は map JSON が正本、pois/ と imgs/ は実体の供給元）
    const mapZip = (opts: {
      slug: string;
      docs?: Record<string, unknown>;
      imgs?: Record<string, Buffer>;
      pois?: unknown;
    }) => {
      const zip = new AdmZip();
      zip.addFile('maps/' + opts.slug + '.json', Buffer.from(JSON.stringify({
        mapID: opts.slug, title: opts.slug, attr: 'test', lang: 'ja',
        width: 400, height: 300, gcps: [], edges: [],
        pois: opts.pois ?? [{ layer: 'pois/poi1.geojson' }],
      })));
      zip.addFile('tmbs/' + opts.slug + '.jpg', Buffer.from('THUMB:' + opts.slug));
      zip.addFile('tiles/' + opts.slug + '/0/0/0.jpg', Buffer.from('TILE:' + opts.slug));
      for (const [dest, json] of Object.entries(opts.docs ?? {})) {
        zip.addFile(dest, Buffer.from(JSON.stringify(json)));
      }
      for (const [name, bytes] of Object.entries(opts.imgs ?? {})) zip.addFile(name, bytes);
      return zip.toBuffer();
    };

    // 中央ディレクトリの宣言サイズ（展開後サイズ）だけを書き換える。
    // 合計の上限を超える**実データ**を fixture にしないための道具。検査は宣言サイズで
    // 行うのでこの形で十分。DEFLATED（adm-zip 既定）に限る（STORED は宣言と実体の一致を
    // assertArchiveStructure に要求される）。書き換えた entry は getData しないこと。
    const patchDeclaredSize = async (zipPath: string, entryName: string, declared: number) => {
      const buf = await fsReadFile(zipPath);
      const name = Buffer.from(entryName);
      let at = -1;
      for (let i = 0; i + 46 <= buf.length; i += 1) {
        if (buf.readUInt32LE(i) !== 0x02014b50) continue;
        const nameLen = buf.readUInt16LE(i + 28);
        if (nameLen === name.length && buf.compare(name, 0, name.length, i + 46, i + 46 + nameLen) === 0) {
          at = i;
          break;
        }
      }
      assert.ok(at >= 0, 'fixture: 中央ディレクトリに ' + entryName + ' が無い');
      buf.writeUInt32LE(declared, at + 24);
      await fsWriteFile(zipPath, buf);
    };

    // ---- (A) 合計100 MiB 超の POI 画像を持つ地図 zip が取り込める（本題の回帰）----
    await check('(A) imgs/ 18 MiB × 6（合計 108 MiB）の地図 zip が取り込める', async () => {
      const names = [0, 1, 2, 3, 4, 5].map((i) => 'img' + i + '.bmp');
      const imgs: Record<string, Buffer> = {};
      for (const n of names) imgs['imgs/' + n] = makeBmp(4096, 1536);
      const imgTotal = Object.values(imgs).reduce((sum, b) => sum + b.length, 0);
      assert.ok(imgTotal > 100 * MiB,
        'fixture 前提: imgs/ の合計が旧上限 100 MiB を超えること（' + imgTotal + '）');
      for (const b of Object.values(imgs)) {
        assert.ok(b.length <= 20 * MiB, 'fixture 前提: 1 枚が 20 MiB 以下であること（' + b.length + '）');
      }
      const zipPath = await writeFixture('big-payload.zip', mapZip({
        slug: 'poibig',
        docs: { 'pois/poi1.geojson': fc({ name: 'big', html: htmlRef(names) }) },
        imgs,
      }));
      const result = await dataUploadService.extractZip(zipPath);
      assert.equal(result.err, undefined,
        '取り込みが成功すること（実際: ' + JSON.stringify(result).slice(0, 300) + '）');
      assert.ok(result.mapData, 'mapData が返ること');
      // 成功時の戻り値には tile の実体パス（url_ 等）が正当に含まれるため forbidden は掛けない。
      // 原文漏れの検査は失敗経路の (B)(B2) が担う

      // POI は管理下ソースとして復元され、html の imgs/ 参照は maplat-asset: に正本化される
      const pois = result.mapData.pois;
      assert.ok(Array.isArray(pois) && pois[0] && pois[0].poiUid,
        'pois が { poiUid } に復元されること（実際: ' + JSON.stringify(pois).slice(0, 200) + '）');
      const detail = await poiSourceService.get(pois[0].poiUid);
      assert.ok(detail, 'POI ソースが読めること');
      const html = JSON.stringify(detail.fc);
      const refs = [...html.matchAll(/maplat-asset:([0-9a-fA-F-]{36})/g)].map((m) => m[1]);
      assert.equal(refs.length, 6,
        'html の参照 6 件が maplat-asset: に正本化されること（実際: ' + refs.length + ' / ' + html.slice(0, 300) + '）');
      assert.equal(new Set(refs).size, 6, '6 枚がそれぞれ別の asset になること');
      assert.ok(!html.includes('imgs/img'), 'ZIP 相対参照（imgs/…）が残っていないこと');
      return 'POI 画像 ' + (imgTotal / MiB).toFixed(1) + ' MiB / asset 6 件';
    });

    // ---- (B) 1 枚 21 MiB → 専用のコード（1 枚の上限は残す）----
    await check('(B) 21 MiB の画像 1 枚 → PoiImageTooLarge と entry 名', async () => {
      const zipPath = await writeFixture('huge-image.zip', mapZip({
        slug: 'poihuge',
        docs: { 'pois/poi1.geojson': fc({ name: 'huge', html: htmlRef(['huge.png']) }) },
        imgs: { 'imgs/huge.png': Buffer.alloc(21 * MiB + 1) },
      }));
      const result = await dataUploadService.extractZip(zipPath);
      assert.equal(result.err, 'PoiImageTooLarge',
        '専用のコードになること（実際: ' + JSON.stringify(result).slice(0, 300) + '）');
      assert.equal(result.errEntry, 'imgs/huge.png', 'どの画像かが entry 名で分かること');
      assert.equal(result.residue, undefined, '補償が完結していること（residue が無い）');
      forbidden('(B)', result);
    });

    // ---- (B2) 件数の境界: POI payload（pois/ + imgs/）の合計がちょうど 512 件は通り、
    //      513 件は拒否される（製品の経路 extractZip で固定する）----
    await check('(B2) POI payload ちょうど 512 件は通り 513 件は PoiTooManyEntries', async () => {
      // 512 件 = 画像 511 + GeoJSON 1（未参照の画像は取り込まれないだけで件数には数える）
      const imgs512: Record<string, Buffer> = {};
      for (let i = 0; i < 511; i += 1) imgs512['imgs/p' + i + '.png'] = Buffer.alloc(8);
      const okPath = await writeFixture('payload-512.zip', mapZip({
        slug: 'poicount512',
        docs: { 'pois/poi1.geojson': fc({ name: 'count' }) },
        imgs: imgs512,
      }));
      const ok = await dataUploadService.extractZip(okPath);
      assert.equal(ok.err, undefined,
        'ちょうど 512 件は通ること（実際: ' + JSON.stringify(ok).slice(0, 300) + '）');
      assert.ok(ok.mapData, 'mapData が返ること');

      // 513 件 = 画像 512 + GeoJSON 1
      const imgs513: Record<string, Buffer> = {};
      for (let i = 0; i < 512; i += 1) imgs513['imgs/p' + i + '.png'] = Buffer.alloc(8);
      const ngPath = await writeFixture('payload-513.zip', mapZip({
        slug: 'poicount513',
        docs: { 'pois/poi1.geojson': fc({ name: 'count' }) },
        imgs: imgs513,
      }));
      const result = await dataUploadService.extractZip(ngPath);
      assert.equal(result.err, 'PoiTooManyEntries',
        '専用のコードになること（実際: ' + JSON.stringify(result).slice(0, 300) + '）');
      assert.equal(result.residue, undefined, '補償が完結していること（residue が無い）');
      forbidden('(B2)', result);
    });

    // 一時展開先（tmpFolder/zip 以下）に置かれたファイルの数（取り込みごとの <uuid> も含めて数える）
    // tmpFolder は設定値ではなく SettingsService が OS の一時フォルダから求める（set した tmpDir ではない）
    const zipWorkRoot = nodePath.join(SettingsService.get('tmpFolder'), 'zip');
    const filesUnder = (dir: string): number => {
      if (!existsSync(dir)) return 0;
      let n = 0;
      for (const e of nodeFs.readdirSync(dir, { withFileTypes: true })) {
        n += e.isDirectory() ? filesUnder(nodePath.join(dir, e.name)) : 1;
      }
      return n;
    };

    // ---- (B3) 外部 POI 文書を参照しない地図 zip でも、展開の前の検査で拒否される ----
    // （展開後の restoreManagedPois の検査だけでは、参照が無いと検査ごと省略される）
    // 観察: 展開は、1 MiB 以下の entry は fs.openSync（同期）、それより大きい entry は fs.promises.open でファイルを作る
    // （#119。以前の adm-zip は openSync）。両方で一時展開先へのファイルの作成を数え、
    // 0 件であることで「展開の前に止まった」ことを直接確かめる（失敗後の後片付けで消えた、とは区別する）
    await check('(B3) POI 参照なしの地図 zip も展開前に拒否され一時フォルダに何も残らない', async () => {
      const imgs: Record<string, Buffer> = {};
      for (let i = 0; i < 513; i += 1) imgs['imgs/p' + i + '.png'] = Buffer.alloc(8);
      const zipPath = await writeFixture('no-ref-many-payload.zip', mapZip({
        slug: 'poinoref',
        pois: [],   // map JSON は外部 POI 文書を参照しない
        imgs,
      }));
      const writesUnderWork: string[] = [];
      const originalOpen = nodeFs.openSync;
      const originalPromisesOpen = nodeFs.promises.open;
      (nodeFs as any).openSync = function (target: any, ...rest: any[]) {
        if (String(target).startsWith(zipWorkRoot)) writesUnderWork.push(String(target));
        return (originalOpen as any).call(this, target, ...rest);
      };
      (nodeFs.promises as any).open = function (target: any, ...rest: any[]) {
        if (String(target).startsWith(zipWorkRoot)) writesUnderWork.push(String(target));
        return (originalPromisesOpen as any).call(this, target, ...rest);
      };
      try {
        const result = await dataUploadService.extractZip(zipPath);
        assert.equal(result.err, 'PoiTooManyEntries',
          '専用のコードになること（実際: ' + JSON.stringify(result).slice(0, 300) + '）');
        assert.equal(result.residue, undefined, '補償が完結していること（residue が無い）');
        assert.deepEqual(writesUnderWork, [],
          '一時展開先へ 1 件も書かれないこと（実際: ' + JSON.stringify(writesUnderWork.slice(0, 5)) + '）');
        assert.equal(filesUnder(zipWorkRoot), 0, '一時展開先に何も残らないこと');
        forbidden('(B3)', result);
      } finally {
        (nodeFs as any).openSync = originalOpen;
        (nodeFs.promises as any).open = originalPromisesOpen;
      }
    });

    // ---- (B4) ディレクトリの entry は件数に数えない ----
    await check('(B4) ファイルちょうど 512 件＋ディレクトリ entry imgs/ は通る', async () => {
      const zip = new AdmZip(mapZip({ slug: 'poidirentry', pois: [] }));
      zip.addFile('imgs/', Buffer.alloc(0));
      for (let i = 0; i < 512; i += 1) zip.addFile('imgs/p' + i + '.png', Buffer.alloc(8));
      const zipPath = await writeFixture('dir-entry-512.zip', zip.toBuffer());
      const result = await dataUploadService.extractZip(zipPath);
      assert.equal(result.err, undefined,
        'ディレクトリ entry を数えずに通ること（実際: ' + JSON.stringify(result).slice(0, 300) + '）');
      assert.ok(result.mapData, 'mapData が返ること');
      assert.equal(poiPackage.isPoiPayloadEntry('imgs/'), false, 'imgs/ は payload に数えない');
      assert.equal(poiPackage.isPoiPayloadEntry('POIS/'), false, 'POIS/ は payload に数えない');
      assert.equal(poiPackage.isPoiPayloadEntry('imgs/a.png'), true, 'imgs/a.png は payload');
      assert.equal(filesUnder(zipWorkRoot), 0, '成功後も一時展開先に何も残らないこと');
    });

    // ---- (B5) 並行した取り込み: 一方の失敗の後片付けが、もう一方の展開物を消さない ----
    await check('(B5) 並行取り込みで失敗した側の後片付けが成功する側を壊さない', async () => {
      const goodPath = await writeFixture('parallel-good.zip', mapZip({
        slug: 'poiparallel',
        docs: { 'pois/poi1.geojson': fc({ name: 'parallel' }) },
      }));
      const missingPath = nodePath.join(fixtureDir, 'parallel-missing.zip');
      // 順序を決め打ちにする: 正常な側が展開を始めた瞬間（一時展開先への最初のファイル作成）に、
      // 失敗する側の取り込みを始める。失敗する側の開始時の削除・失敗時の後片付けは、
      // 正常な側が展開物を読む前に走る（共有の展開先だと、ここで正常な側の展開物が消える）
      let badRun: Promise<any> | null = null;
      // 展開の経路は 2 つ（1 MiB 以下は fs.openSync・それより大きいものは fs.promises.open）。どちらでも、
      // 作業フォルダへの最初のファイル作成を捕まえる
      const startBad = (target: any) => {
        if (!badRun && String(target).startsWith(zipWorkRoot)) badRun = dataUploadService.extractZip(missingPath);
      };
      const originalOpen = nodeFs.promises.open;
      const originalOpenSync = nodeFs.openSync;
      (nodeFs.promises as any).open = function (target: any, ...rest: any[]) {
        startBad(target);
        return (originalOpen as any).call(this, target, ...rest);
      };
      (nodeFs as any).openSync = function (target: any, ...rest: any[]) {
        startBad(target);
        return (originalOpenSync as any).call(this, target, ...rest);
      };
      let good: any;
      try {
        good = await dataUploadService.extractZip(goodPath);
      } finally {
        (nodeFs.promises as any).open = originalOpen;
        (nodeFs as any).openSync = originalOpenSync;
      }
      assert.ok(badRun, '正常な側の展開の途中で、失敗する側の取り込みが始まったこと');
      const bad = await badRun;
      assert.ok(bad.err, '存在しない zip は失敗すること');
      assert.equal(good.err, undefined,
        '並行する正常な取り込みは成功すること（実際: ' + JSON.stringify(good).slice(0, 300) + '）');
      assert.ok(good.mapData, 'mapData が返ること');
      assert.equal(filesUnder(zipWorkRoot), 0, '両方が終わった後、一時展開先に何も残らないこと');
    });

    // ---- (B6) POI の文書は画像の上限（20 MiB）を受けない。Editor が書き出せる大きな文書は読み戻せる（退行の固定）----
    await check('(B6) 25 MiB の POI 文書を含む地図 zip と POI パッケージが取り込める', async () => {
      const bigDoc = fc({ name: 'bigdoc' }) as any;
      bigDoc.features[0].properties.memo = 'm'.repeat(25 * MiB);
      const zipPath = await writeFixture('big-document.zip', mapZip({ slug: 'poibigdoc', docs: { 'pois/poi1.geojson': bigDoc } }));
      const result = await dataUploadService.extractZip(zipPath);
      assert.equal(result.err, undefined, '大きな文書の地図が取り込めること（実際: ' + JSON.stringify(result).slice(0, 300) + '）');
      assert.ok(result.mapData, 'mapData が返ること');
      const pois = (result.mapData as any).pois;
      const detail = await poiSourceService.get(pois[0].poiUid);
      assert.equal(detail.fc.features[0].properties.memo.length, 25 * MiB, '25 MiB の本文が往復で欠けない');
      // POI 単体のパッケージ（pois/ に文書 1 件）
      const zip = new AdmZip();
      zip.addFile('pois/one.geojson', Buffer.from(JSON.stringify(bigDoc)));
      const poiPath = await writeFixture('big-document-poi.zip', zip.toBuffer());
      const imported = await poiPackageService.importPoiZip(poiPath);
      assert.equal((imported.fc as any).features[0].properties.memo.length, 25 * MiB);
      await imported.cleanup();
    });

    // ---- (B7) 文書の上限（256 MiB）を超えたら、専用のコードと文書の名前（地図）／事実に合う文（POI 単体）----
    await check('(B7) 256 MiB を超える POI 文書 → PoiDocumentTooLarge と entry 名・展開の前に止まる', async () => {
      const zipPath = await writeFixture('huge-document.zip', mapZip({ slug: 'poihugedoc', docs: { 'pois/poi1.geojson': fc({ name: 'huge' }) } }));
      await patchDeclaredSize(zipPath, 'pois/poi1.geojson', 256 * MiB + 1);
      const result = await dataUploadService.extractZip(zipPath);
      assert.equal(result.err, 'PoiDocumentTooLarge', '専用のコードになること（実際: ' + JSON.stringify(result).slice(0, 300) + '）');
      assert.equal(result.errEntry, 'pois/poi1.geojson', 'どの文書かが entry 名で分かること');
      assert.equal(result.residue, undefined, '補償が完結していること（residue が無い）');
      assert.equal(filesUnder(zipWorkRoot), 0, '一時展開先に何も残らないこと');
      forbidden('(B7)', result);
      const single = new AdmZip();
      single.addFile('pois/one.geojson', Buffer.from(JSON.stringify(fc())));
      const singlePath = await writeFixture('huge-document-poi.zip', single.toBuffer());
      await patchDeclaredSize(singlePath, 'pois/one.geojson', 256 * MiB + 1);
      await assert.rejects(() => poiPackageService.importPoiZip(singlePath),
        (e: any) => e.name === 'PoiPayloadLimitError' && e.kind === 'document-too-large' && e.entryName === 'pois/one.geojson'
          && e.message === 'Packaged POI document is too large: pois/one.geojson',
        'POI 単体は事実に合う message で拒否されること');
    });

    // ---- (C) POI 単体パッケージの合計の上限は 1 GiB ----
    await check('(C) POI 単体パッケージは合計 1 GiB 超で拒否される（境界と製品経路）', async () => {
      // 純関数の境界: ちょうど 1 GiB は通る / 1 GiB + 1 は拒否される
      assert.doesNotThrow(
        () => poiPackage.assertSafePoiPackageEntries([{ name: 'docs/a.bin', size: GiB }]),
        'ちょうど 1 GiB は通ること');
      try {
        poiPackage.assertSafePoiPackageEntries([{ name: 'docs/a.bin', size: GiB + 1 }]);
        assert.fail('1 GiB + 1 が拒否されなかった');
      } catch (e: any) {
        assert.equal(e.name, 'PoiPayloadLimitError', '例外の型が PoiPayloadLimitError であること');
        assert.equal(e.kind, 'payload-too-large', 'kind が payload-too-large であること');
        assert.equal(e.message, 'POI package is too large', 'message の文面が従来どおりであること');
      }

      // 製品経路（importPoiZip）: payload 外 entry（巨大 README）の合計でも 1 GiB で拒否される
      const z = new AdmZip();
      z.addFile('pois/one.geojson', Buffer.from(JSON.stringify(fc())));
      z.addFile('README', Buffer.alloc(1024, 0x41));
      const bigPath = nodePath.join(fixtureDir, 'poi-big-readme.zip');
      await fsWriteFile(bigPath, z.toBuffer());
      await patchDeclaredSize(bigPath, 'README', GiB + 1);
      await assert.rejects(
        () => poiPackageService.importPoiZip(bigPath),
        /POI package is too large/,
        'payload 外 entry による 1 GiB 超が importPoiZip で拒否されること');
    });

    // ---- (C2) 経路差の配線: 既定で合計を掛け、地図 zip 経路（applyTotalLimit: false）では掛けない ----
    await check('(C2) importManagedPoiDocuments の合計の上限は applyTotalLimit で外せる', async () => {
      // pois/ の文書 5 件の宣言だけを 256 MiB（文書 1 件の上限ちょうど）にした zip（合計 1.25 GiB。実データは小さい）。
      // 文書 1 件の上限（256 MiB）は合計の上限（1 GiB）より小さいので、合計の試験は複数の文書で行う。
      // dests に挙げない entry なので読まれない（宣言サイズだけの fixture で安全）
      const z = new AdmZip();
      z.addFile('pois/one.geojson', Buffer.from(JSON.stringify(fc())));
      for (let i = 0; i < 5; i += 1) z.addFile('pois/unused' + i + '.geojson', Buffer.from(JSON.stringify(fc())));
      const p = nodePath.join(fixtureDir, 'poi-heavy-declared.zip');
      await fsWriteFile(p, z.toBuffer());
      for (let i = 0; i < 5; i += 1) await patchDeclaredSize(p, 'pois/unused' + i + '.geojson', 256 * MiB);

      // 既定（POI 単体パッケージと同じ）では payload の合計で拒否される
      await assert.rejects(
        () => importFromPath(p, ['pois/one.geojson']),
        /POI package is too large/,
        '既定では payload の合計の上限が掛かること');

      // 地図 zip 経路が渡す applyTotalLimit: false では掛けない
      const r = await importFromPath(p, ['pois/one.geojson'], { applyTotalLimit: false });
      assert.equal(r.documents.size, 1, '合計の上限を外すと dests の document が読めること');
      assert.equal(r.documents.get('pois/one.geojson')!.type, 'FeatureCollection');
      await r.cleanup();
    });

    // ---- (D) 上限の例外の構造と message の不変 ----
    await check('(D) 上限の例外は kind・entryName を持ち message は従来どおり', () => {
      const kindOf = (fn: () => void) => {
        try { fn(); return null; } catch (e: any) { return e; }
      };
      const image = kindOf(() => poiPackage.assertPoiPayloadLimits(
        [{ name: 'imgs/huge.png', size: 21 * MiB }]));
      assert.equal(image?.name, 'PoiPayloadLimitError');
      assert.equal(image?.kind, 'image-too-large');
      assert.equal(image?.entryName, 'imgs/huge.png');
      assert.equal(image?.message, 'Packaged image is too large: imgs/huge.png');

      const count = kindOf(() => poiPackage.assertPoiPayloadLimits(
        Array.from({ length: 513 }, (_, i) => ({ name: 'pois/' + i + '.geojson', size: 1 }))));
      assert.equal(count?.kind, 'too-many-entries');
      assert.equal(count?.entryName, undefined);
      assert.equal(count?.message, 'POI package contains too many entries');

      // 合計の上限を外しても 1 枚と件数の上限は同じ message で残る
      const imageNoTotal = kindOf(() => poiPackage.assertPoiPayloadLimits(
        [{ name: 'imgs/huge.png', size: 21 * MiB }], { applyTotalLimit: false }));
      assert.equal(imageNoTotal?.message, 'Packaged image is too large: imgs/huge.png');
      const countNoTotal = kindOf(() => poiPackage.assertPoiPayloadLimits(
        Array.from({ length: 513 }, (_, i) => ({ name: 'pois/' + i + '.geojson', size: 1 })),
        { applyTotalLimit: false }));
      assert.equal(countNoTotal?.message, 'POI package contains too many entries');
    });

    if (failures.length > 0) {
      console.log('FAILURES: ' + failures.length);
      process.exit(1);
    }
    console.log('map zip poi payload smoke passed');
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
      cwd: projectRoot, timeout: 600000, maxBuffer: 1024 * 1024 * 16,
    }));
  } catch (e) {
    if (e && e.stdout) process.stdout.write(e.stdout);
    if (e && e.stderr) process.stderr.write(e.stderr);
    throw e;
  }
  process.stdout.write(stdout);
  if (!stdout.includes('map zip poi payload smoke passed')) {
    throw new Error('map zip poi payload smoke: 成功マーカーが出力されていない（子プロセスが途中終了した可能性）');
  }
} finally {
  await rm(workDir, { recursive: true, force: true });
  await rm(fixtureDir, { recursive: true, force: true });
}
