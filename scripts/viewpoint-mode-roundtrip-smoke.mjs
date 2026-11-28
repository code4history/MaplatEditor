// 視点の変換モード（地図 JSON 最上位の viewpointMode。MaplatEditor#335）が、保存・ZIP の往復で
// 欠けたり変わったりせず、副層へ漏れず、知らない値が取り込みで捨てられることを確かめる。
// 経路は Main の実物（取り込み DataUploadService → DB → 読込 MapEditService → 保存 → 地図 1 枚の ZIP）。
// Electron は起こさない（electron と electron-store は差し替えて、素の node で動かす）。
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const scratch = path.join(root, '.tmp-smoke');
await mkdir(scratch, { recursive: true });
const workDir = await mkdtemp(path.join(scratch, 'viewpoint-mode-'));
const entry = path.join(workDir, 'entry.ts');
const electronStub = path.join(workDir, 'electron.ts');
const storeStub = path.join(workDir, 'electron-store.ts');
const outDir = path.join(workDir, 'dist');

try {
  await writeFile(electronStub, `
    export const app = { getPath: () => ${JSON.stringify(workDir)}, getName: () => 'MaplatEditor' };
    export const dialog = {
      filePath: '',
      async showSaveDialog() { return { canceled: false, filePath: this.filePath }; },
    };
    export const BrowserWindow = class { static getAllWindows() { return []; } };
    export const shell = {};
  `);
  await writeFile(storeStub, `
    export default class Store {
      constructor({ defaults = {} } = {}) { this.store = { ...defaults }; }
      get(key) { return this.store[key]; }
      set(key, value) { this.store[key] = value; }
      has(key) { return Object.hasOwn(this.store, key); }
    }
  `);
  await writeFile(entry, String.raw`
    import assert from 'node:assert/strict';
    import { mkdir } from 'node:fs/promises';
    import path from 'node:path';
    import AdmZip from 'adm-zip';
    import { dialog } from 'electron';
    import Tin from '@maplat/tin';
    import SettingsService from '../../electron/services/SettingsService';
    import SqliteDataService from '../../electron/services/SqliteDataService';
    import DataUploadService from '../../electron/services/DataUploadService';
    import MapEditService from '../../electron/services/MapEditService';
    import MapPurposeService from '../../electron/services/MapPurposeService';
    import { store2HistMap, store2HistMap4Core, histMap2Store, prepareImportedMap } from '../../electron/utils/store_handler';
    import { composeDownloadMapJson } from '../../electron/utils/mapDownloadZip';
    import { buildExportManifest, EXPORT_MANIFEST_NAME } from '../../src/utils/exportOptions';

    const workDir = process.argv[2];
    const saveFolder = path.join(workDir, 'data');
    const tmpFolder = path.join(workDir, 'tmp');
    await mkdir(saveFolder);
    await mkdir(tmpFolder);
    SettingsService.set('saveFolder', saveFolder);
    SettingsService.set('tmpFolder', tmpFolder);
    await SqliteDataService.getDb();
    const win = { webContents: { send() {} }, isDestroyed: () => false };
    const options = { tiles: false, json: true, originals: false };
    const json = (doc) => JSON.parse(JSON.stringify(doc));

    const wgs = { epsg: 4326 };
    const japan = { epsg: 6677, proj4: '+proj=tmerc +lat_0=36 +lon_0=139.833333333333 +k=0.9999 +ellps=GRS80 +towgs84=0,0,0 +units=m +axis=enu' };
    const bounds = [[10, 10], [90, 10], [90, 70], [10, 70]];
    const wf = { xScale: 0.001, xSkew: 0.0001, xOrigin: 139.5, ySkew: 0.0002, yScale: -0.001, yOrigin: 36.5 };
    // Plan A（ワールドファイルだけ）の主図と副層
    const a = {
      width: 100, height: 80, crs: wgs, worldFile: wf, tinEnabled: false,
      gcps: [[[10, 10], [139.51, 36.49]]], edges: [],
    };
    const aSub = { crs: wgs, worldFile: { ...wf, xOrigin: 140 }, tinEnabled: false, bounds, gcps: a.gcps, edges: [] };

    const exterior = { xScale: 2, xSkew: 0, xOrigin: 1000, ySkew: 0, yScale: -2, yOrigin: 2000 };
    const inCrs = ([x, y]) => [exterior.xOrigin + 2 * (x - 0.5), exterior.yOrigin - 2 * (y - 0.5)];
    const pixels = [[20, 20], [75, 25], [25, 55], [78, 60]];
    // CRS を宣言した B / C の層
    async function compiledTin(outerTransform, sub = false) {
      const tin = new Tin({
        useV2Algorithm: false, yaxisMode: 'follow', strictMode: 'loose', vertexMode: 'plain',
        ...(sub ? { bounds } : { wh: [100, 80] }),
      });
      tin.setPoints(pixels.map(xy => [xy, inCrs(xy)]));
      await tin.updateTinAsync();
      const compiled = { ...tin.getCompiled(), outerTransform };
      if (outerTransform === 'worldFile') {
        compiled.worldFile = exterior;
        compiled.vertices_points = compiled.vertices_points.map(([xy]) => {
          const [x, y] = inCrs(xy);
          return [xy, [x, -y]];
        });
        delete compiled.vertices_params;
        delete compiled.centroid_point;
      }
      return json(compiled);
    }
    // CRS を推定していない旧 V2 の層（crs も outerTransform も無い）
    async function legacyCompiled(sub = false) {
      const tin = new Tin({ useV2Algorithm: true, strictMode: 'auto', vertexMode: 'plain', ...(sub ? { bounds } : { wh: [100, 80] }) });
      tin.setPoints(pixels.map(([x, y]) => [[x, y], [15560000 + x * 10, 4260000 - y * 10]]));
      await tin.updateTinAsync();
      return json(tin.getCompiled());
    }

    const b = { crs: japan, compiled: await compiledTin('worldFile') };
    const bSub = { crs: japan, compiled: await compiledTin('worldFile', true) };
    const c = { crs: japan, compiled: await compiledTin('extrapolate') };
    const cSub = { crs: japan, compiled: await compiledTin('extrapolate', true) };
    const v2 = { compiled: await legacyCompiled() };
    const v2Sub = { compiled: await legacyCompiled(true) };
    const sub = (layer, index) => ({ ...layer, priority: index + 1, importance: index + 1 });
    const map = (layer, sub_maps = [], extra = {}) =>
      ({ title: '視点モード試験', attr: '試験', lang: 'ja', ...layer, ...extra, sub_maps: sub_maps.map(sub) });

    async function importZip(slug, doc) {
      const zip = new AdmZip();
      zip.addFile('maps/' + slug + '.json', Buffer.from(JSON.stringify(doc)));
      zip.addFile(EXPORT_MANIFEST_NAME, Buffer.from(buildExportManifest(options)));
      const file = path.join(workDir, slug + '.zip');
      zip.writeZip(file);
      return DataUploadService.extractZip(file);
    }

    const assertMode = (doc, expected, label) => {
      if (expected === undefined) assert.equal(Object.hasOwn(doc, 'viewpointMode'), false, label + ': 鍵を足さない');
      else assert.equal(doc.viewpointMode, expected, label + ': 最上位の値');
      for (const [index, layer] of (doc.sub_maps ?? []).entries()) {
        assert.equal(Object.hasOwn(layer, 'viewpointMode'), false, label + ': 副層 ' + index + ' に漏れない');
      }
    };

    // 最上位のみ / 副層あり × CRS 宣言あり（B・C）/ なし（未推定の V2）× Plan A の主図・Plan A の副層
    const shapes = [
      ['b', b, []], ['c', c, []], ['a', a, []], ['v2', v2, []],
      ['b-sub', b, [cSub]], ['c-sub-a', c, [aSub]], ['a-sub', a, [bSub, aSub, cSub]],
      ['v2-sub', v2, [v2Sub]], ['v2-sub-a', v2, [aSub, v2Sub]], ['b-sub-v2', b, [v2Sub]],
    ];
    let combos = 0;
    for (const [name, main, subs] of shapes) {
      for (const mode of ['constant', 'grid', undefined]) {
        const slug = 'vp-' + name + '-' + (mode ?? 'none');
        const doc = map(json(main), json(subs), mode ? { viewpointMode: mode } : {});
        const [hist, tins] = await store2HistMap(json(doc), true);
        assertMode(hist, mode, slug + ' 読込');
        const [coreHist] = await store2HistMap4Core(json(doc));
        assertMode(coreHist, mode, slug + ' Core 向けの読込');
        const saved = json(await histMap2Store(hist, [...tins]));
        assertMode(saved, mode, slug + ' 保存');
        const exported = json((await composeDownloadMapJson(hist, [...tins])).compiled);
        assertMode(exported, mode, slug + ' 書き出し');
        const imported = await importZip(slug, exported);
        assert.ok(imported.mapData, slug + ' ' + JSON.stringify(imported));
        assertMode(json(imported.mapData), mode, slug + ' 取り込みの応答');
        assertMode(await SqliteDataService.findMapByRef(slug), mode, slug + ' 再取込後の DB');
        const [histDefault, tinsDefault] = await store2HistMap(json(doc));
        assertMode(json(await histMap2Store(histDefault, tinsDefault)), mode, slug + ' Transform を返す読込の経路');
        combos++;
      }
    }
    console.log('往復: 主図と副層の ' + shapes.length + ' 通り × モード 3 通り = ' + combos + ' 件で最上位の値が保たれる');

    // 画面の保存の受け渡し: 読み込んだ文書の値を書き換えて保存し、DB と地図 1 枚の ZIP に出る。値を消せば消える。
    for (const slug of ['vp-v2-sub-none', 'vp-a-sub-none']) {
      for (const mode of ['constant', 'grid', undefined]) {
        const edit = await MapEditService.request(slug);
        const mapObject = { ...edit };
        if (mode) mapObject.viewpointMode = mode; else delete mapObject.viewpointMode;
        const result = await MapEditService.save({
          mapObject: json(mapObject), tins: edit.compiledTins, uid: edit.uid, slug: edit.mapID,
          expectedRevision: edit.revision,
        });
        assert.equal(result.result, 'Success', slug + ' 保存');
        assertMode(await SqliteDataService.findMapByRef(edit.uid), mode, slug + ' 画面の保存後の DB');
        assertMode(json(await MapEditService.request(slug)), mode, slug + ' 画面の保存後の読込');
        dialog.filePath = path.join(workDir, slug + '-saved.zip');
        assert.equal(await MapPurposeService.downloadSavedMap(win, slug, options), 'Success');
        const zip = new AdmZip(dialog.filePath);
        assertMode(JSON.parse(zip.readAsText('maps/' + slug + '.json')), mode, slug + ' 地図 1 枚の ZIP');
      }
    }
    console.log('画面の保存: 値の追加・変更・削除が DB と地図 1 枚の ZIP に反映される');

    // 知らない値は、CRS の宣言の有無に関係なく取り込みで捨てる。副層に書かれた値も捨てる。
    let index = 0;
    for (const [name, main, subs] of [['v2', v2, [v2Sub]], ['b', b, [cSub]], ['a', a, [aSub]], ['v2-plain', { width: 100, height: 80, gcps: [], edges: [] }, []]]) {
      for (const bad of ['rotate', 'Constant', '', 1, null, true, ['grid'], { mode: 'grid' }]) {
        const slug = 'vp-bad-' + (index++);
        const doc = map(json(main), json(subs).map(layer => ({ ...layer, viewpointMode: 'constant' })), { viewpointMode: bad });
        const label = name + ' ' + JSON.stringify(bad);
        const input = json(doc);
        const prepared = prepareImportedMap(input);
        assertMode(prepared, undefined, label + ' 取り込みの整形');
        assert.deepEqual(input, json(doc), label + ' 入力は変えない');
        // 取り込みを通らない文書（手元の DB・画面からの受け渡し）でも、読込と保存の変換で知らない値を捨てる
        const [histBad, tinsBad] = await store2HistMap(input, true);
        assertMode(histBad, undefined, label + ' 読込');
        assertMode((await store2HistMap4Core(input))[0], undefined, label + ' Core 向けの読込');
        assertMode((await store2HistMap(input))[0], undefined, label + ' Transform を返す読込の経路');
        assert.deepEqual(input, json(doc), label + ' 読込は入力を変えない');
        assertMode(json(await histMap2Store({ ...histBad, viewpointMode: bad }, [...tinsBad])), undefined, label + ' 保存');
        const imported = await importZip(slug, doc);
        assert.ok(imported.mapData, label + ' ' + JSON.stringify(imported));
        assertMode(await SqliteDataService.findMapByRef(slug), undefined, label + ' 取り込み後の DB');
      }
      // 正しい最上位の値は、副層の不要な値を落としても残る
      const slug = 'vp-sub-leak-' + name;
      const doc = map(json(main), json(subs).map(layer => ({ ...layer, viewpointMode: 'grid' })), { viewpointMode: 'constant' });
      const imported = await importZip(slug, doc);
      assert.ok(imported.mapData, slug + ' ' + JSON.stringify(imported));
      assertMode(await SqliteDataService.findMapByRef(slug), 'constant', slug);
    }
    console.log('取り込み・読込・保存: 知らない値と副層の値を、CRS の宣言の有無に関係なく捨てる');
  `);

  await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: { electron: electronStub, 'electron-store': storeStub } },
    build: {
      ssr: entry, outDir, target: 'node22',
      rollupOptions: { output: { entryFileNames: 'entry.mjs' } },
    },
  });

  const { stdout } = await promisify(execFile)(process.execPath, [path.join(outDir, 'entry.mjs'), workDir], { maxBuffer: 16 * 1024 * 1024 });
  process.stdout.write(stdout);
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout);
  if (error.stderr) process.stderr.write(error.stderr);
  throw error;
} finally {
  await rm(workDir, { recursive: true, force: true });
}
