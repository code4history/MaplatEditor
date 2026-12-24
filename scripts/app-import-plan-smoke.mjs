/* global console, process */
// アプリの ZIP のインポート（MaplatEditor#77）の、electron に依存しない部分のスモーク。
//
// 固定すること:
//   (a) アプリ JSON の読み取り: 地図とベースマップの見分け・組み込みの文字列・名前（slug）の検査・同じ名前の重複の拒否
//   (b) 名前は ZIP の中のパスに使うので、../ や / を含む名前・空の名前は ZipImportError('corrupt') で拒む
//   (c) 文書の組み立て: 解決した参照は uid、解決できない参照は名前のまま。startFrom・ホーム位置・PWA
//   (d) ベースマップの設定ファイルから種別（tms・merc・google・mapbox）と役割（base・overlay）を読み戻す
//   (e) ソース: AppImportService は ZIP を自分で開かず（new AdmZip を持たない）、DataUploadService の入口の検査を通り、
//       確定の直前に中断の札の tryCommit を呼ぶ。失敗の補償は DataUploadService.compensate を使う
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const workDir = await makeSmokeScratch('app-import-plan-');
const entryFile = path.join(workDir, 'entry.ts');
const outDir = path.join(workDir, 'dist');
await mkdir(workDir, { recursive: true });

// ---- (e) ソース ----
const service = await readFile(path.join(projectRoot, 'electron/services/AppImportService.ts'), 'utf8');
assert.equal(service.includes('new AdmZip('), false, '(e) AppImportService は new AdmZip を呼ばない');
assert.ok(service.includes('dataUploadService.openImportableZip('), '(e) 入口の検査は DataUploadService を通る');
assert.ok(service.includes('token.tryCommit()'), '(e) 確定の直前に tryCommit を呼ぶ');
assert.ok(service.includes('dataUploadService.compensate('), '(e) 補償は DataUploadService.compensate を使う');
assert.ok(service.includes('dataUploadService.placeExtractedMap(') && service.includes('dataUploadService.prepareExtractedMap('), '(e) 地図 1 枚の登録は共通の実装');
assert.ok(service.includes('dataUploadService.restorePoiDocuments('), '(e) POI の復元は共通の実装');
console.log('ok (e): AppImportService は共通の入口・補償・中断の札を使う');

await writeFile(entryFile, `
  import assert from 'node:assert/strict';
  import { parseAppZipJson, composeImportedAppDocument, baseMapDataFromSettingFile, appIdOfEntry } from ${JSON.stringify(path.join(projectRoot, 'electron/services/appImportPlan.ts'))};
  const kindOf = (fn: () => unknown) => { try { fn(); return null; } catch (e: any) { return e?.kind ?? e?.message; } };

  // (a)
  const json = {
    appName: 'テスト', lang: 'ja', description: '説明',
    sources: [
      { mapID: 'map-a', label: 'ラベル', noCache: true },
      'osm',
      { mapID: 'base-b', settingFile: 'maps/base-b.json', envelopeLngLats: [[0, 0]], mercatorXShift: 1 },
    ],
    startFrom: 'map-a', splash: 'app_splash.png', homePosition: [135, 35], defaultZoom: 14,
    pois: [{ layer: 'pois/x.geojson', title: 't' }],
  };
  const parsed = parseAppZipJson(json, 'my-app');
  assert.deepEqual(parsed.refs.map((r) => [r.kind, r.slug]), [['map', 'map-a'], ['basemap', 'osm'], ['basemap', 'base-b']]);
  assert.equal((parsed.refs[0] as any).noCache, true);
  assert.deepEqual((parsed.refs[2] as any).overrides, { envelopeLngLats: [[0, 0]], mercatorXShift: 1 });
  assert.equal(parsed.splash, 'app_splash.png');
  assert.deepEqual(parsed.homePosition, [135, 35]);
  assert.equal(parsed.pois.length, 1);
  assert.equal(appIdOfEntry('apps/x.json'), 'x');
  assert.equal(appIdOfEntry('apps/sub/x.json'), null);
  assert.equal(appIdOfEntry('maps/x.json'), null);

  // (b)
  for (const bad of ['../x', 'a/b', '', 'a b', 'a.b']) {
    assert.equal(kindOf(() => parseAppZipJson({ sources: [{ mapID: bad }] }, 'ok')), 'corrupt', 'mapID ' + JSON.stringify(bad));
    assert.equal(kindOf(() => parseAppZipJson({ sources: [bad] }, 'ok')), 'corrupt', 'source ' + JSON.stringify(bad));
    assert.equal(kindOf(() => parseAppZipJson({ sources: [] }, bad)), 'corrupt', 'appID ' + JSON.stringify(bad));
  }
  assert.equal(kindOf(() => parseAppZipJson({ sources: [{ mapID: 'a' }, { mapID: 'a' }] }, 'ok')), 'corrupt', '重複');
  assert.equal(kindOf(() => parseAppZipJson({}, 'ok')), 'corrupt');
  assert.equal(kindOf(() => parseAppZipJson([], 'ok')), 'corrupt');
  // img/ の外を指すスプラッシュは捨てる
  assert.equal(parseAppZipJson({ sources: [], splash: '../x.png' }, 'ok').splash, undefined);
  assert.equal(parseAppZipJson({ sources: [], splash: 'a/b.png' }, 'ok').splash, undefined);

  // (c)
  const doc: any = composeImportedAppDocument({
    parsed, slug: 'my-app-2', pois: [{ poiUid: 'p1' }], splashName: 'uuid.png', pwaManifest: true,
    resolved: [
      { kind: 'map', uid: 'map-uid', slug: 'map-a' },
      { kind: 'basemap', uid: 'osm-uid', slug: 'osm', role: 'base', builtin: true },
      null,
    ],
  });
  assert.equal(doc.appID, 'my-app-2');
  assert.deepEqual(doc.appName, { ja: 'テスト' });
  assert.equal(doc.sources[0].mapUid, 'map-uid');
  assert.equal(doc.sources[0].startFrom, true);
  assert.equal(doc.sources[0].noCache, true);
  assert.deepEqual(doc.sources[0].label, { ja: 'ラベル' });
  assert.equal(doc.startFrom, 'map-uid');
  assert.equal(doc.sources[1].sourceType, 'builtin');
  assert.equal(doc.sources[1].baseMapUid, 'osm-uid');
  // 解決できない参照は名前のまま（あとで足せば、読み込み時に解ける）
  assert.equal(doc.sources[2].mapUid, 'base-b');
  assert.equal(doc.sources[2].baseMapUid, undefined);
  assert.equal(doc.sources[2].sourceType, 'tms');
  assert.deepEqual(doc.sources[2].overrides, { envelopeLngLats: [[0, 0]], mercatorXShift: 1 });
  assert.deepEqual([doc.appSettings.homeLng, doc.appSettings.homeLat, doc.appSettings.defaultZoom, doc.appSettings.splash], [135, 35, 14, 'uuid.png']);
  assert.equal(doc.httpSettings.pwaManifest, true);
  assert.deepEqual(doc.pois, [{ poiUid: 'p1' }]);
  const docNoPwa: any = composeImportedAppDocument({ parsed, slug: 'x', pois: [], pwaManifest: false, resolved: [null, null, null] });
  assert.equal(docNoPwa.httpSettings.pwaManifest, false);
  assert.equal(docNoPwa.httpSettings.enableCache, false);
  assert.equal(docNoPwa.startFrom, 'map-a');

  // (d)
  const langKeys = ['title', 'attr', 'label'];
  const tms = baseMapDataFromSettingFile({ lang: 'ja', title: 'T', attr: '© A', url: 'https://e/{z}/{x}/{y}.png', maptype: 'overlay', mapID: 'b' }, 'b2', langKeys);
  assert.equal(tms.role, 'overlay');
  assert.equal(tms.data.kind, 'tms');
  assert.equal(tms.data.maptype, undefined);
  assert.equal(tms.data.mapID, 'b2');
  assert.deepEqual(tms.data.title, { ja: 'T' });
  const merc = baseMapDataFromSettingFile({ lang: 'ja', title: 'T', attr: 'a', url: 'merc/b/{z}/{x}/{y}.png', maptype: 'base' }, 'b', langKeys);
  assert.equal(merc.data.kind, 'merc');
  assert.equal(merc.data.url, '');
  assert.equal(baseMapDataFromSettingFile({ lang: 'en', maptype: 'google_roadmap' }, 'g', langKeys).data.kind, 'google');
  assert.equal(baseMapDataFromSettingFile({ lang: 'en', maptype: 'mapbox', style: 'mapbox://x' }, 'm', langKeys).data.kind, 'mapbox');
  assert.equal(baseMapDataFromSettingFile({ lang: 'en', maptype: 'maplibre', style: 'https://x' }, 'm', langKeys).data.kind, 'maplibre');
  console.log('ok (a)(b)(c)(d): アプリ JSON の読み取り・名前の検査・文書の組み立て・ベースマップの読み戻し');
`);

await build({
  configFile: false,
  logLevel: 'silent',
  build: {
    emptyOutDir: true, outDir, ssr: entryFile, target: 'node22',
    rollupOptions: { external: ['fs-extra'], output: { entryFileNames: 'entry.mjs', format: 'es' } },
  },
});
const { stdout } = await execFileAsync(process.execPath, [path.join(outDir, 'entry.mjs')], { cwd: projectRoot, timeout: 120000 });
process.stdout.write(stdout);
console.log('app import plan smoke passed');
