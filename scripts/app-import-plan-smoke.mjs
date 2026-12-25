/* global console, process */
// アプリの ZIP のインポート（MaplatEditor#77）の、electron に依存しない部分のスモーク。
//
// 固定すること:
//   (a) アプリ JSON の読み取り: 地図とベースマップの見分け・組み込みの文字列・名前（slug）の検査・同じ名前の重複の拒否
//   (b) 名前は ZIP の中のパスに使うので、../ や / を含む名前・空の名前は ZipImportError('corrupt') で拒む
//   (c) 文書の組み立て: 解決した参照は uid、解決できない参照は名前のまま。startFrom・ホーム位置・PWA
//   (d) ベースマップの設定ファイルから種別（tms・merc・google・mapbox）と役割（base・overlay）を読み戻す
//   (f) ベースマップの設定ファイルの鍵は、書き出しが出す鍵だけを写す（sourceMapUid・coverageLngLats・builtinId などは落とす）
//   (g) index.html の Viewer の設定: 書き出しの形（composeViewerOptionFlags・renderViewerOptionAssignment・renderSiteUrlHeadLines・
//       renderProviderGlCdnTags）を、readViewerSettingsFromIndexHtml が読み戻す（対の試験）。読めなければ null
//   (i) 書き出し（composeBaseMapSettingFile）が出す鍵は、許す鍵の一覧（BASE_MAP_SETTING_FILE_KEYS）にすべて入っている（対の試験）
//   (h) 計画の数え方: 「既存のものを使う」を選んだ地図の POI は数えず、欠けにもしない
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
assert.ok(service.includes('SqliteDataService.restoreUserBaseMapData('), '(e) ベースマップの上書きの戻しは、保存の検査を通さない経路');
assert.ok(service.includes('analysis.baseMapRoles.get('), '(e) 既存のベースマップの役割は ZIP の maptype から');
assert.ok(service.includes('dataUploadService.restorePoiDocuments('), '(e) POI の復元は共通の実装');
// 利用範囲の形が正しくなく落としたベースマップは、確認の画面の注記に出す（落とした名前を計画の注記へ渡し、手元のものを使うときも残す）
assert.ok(service.includes("parsed.droppedEnvelopes.includes(ref.slug)"), '(e) 落とした利用範囲の名前を計画の注記へ渡す');
assert.ok(service.includes("note === 'envelope-dropped'"), '(e) 手元のものを使う・欠けているときも、この注記だけは残す');
const dialog = await readFile(path.join(projectRoot, 'src/components/AppImportDialog.vue'), 'utf8');
assert.ok(dialog.includes("item.notes.includes('envelope-dropped')") && dialog.includes('appimport.note_envelope_dropped'), '(e) 確認の画面が注記を出す');
const importTypes = await readFile(path.join(projectRoot, 'src/types/appImport.ts'), 'utf8');
assert.ok(importTypes.includes("'envelope-dropped'"), '(e) 注記の型に envelope-dropped がある');
console.log('ok (e): AppImportService は共通の入口・補償・中断の札を使う');

await writeFile(entryFile, `
  import assert from 'node:assert/strict';
  import { parseAppZipJson, composeImportedAppDocument, baseMapDataFromSettingFile, appIdOfEntry, BASE_MAP_SETTING_FILE_KEYS } from ${JSON.stringify(path.join(projectRoot, 'electron/services/appImportPlan.ts'))};
  import { composeViewerOptionFlags, renderViewerOptionAssignment, renderSiteUrlHeadLines, readViewerSettingsFromIndexHtml } from ${JSON.stringify(path.join(projectRoot, 'electron/services/exportedViewerOption.ts'))};
  import { renderProviderGlCdnTags } from ${JSON.stringify(path.join(projectRoot, 'electron/services/providerGlCdn.ts'))};
  import { composeBaseMapSettingFile, composeViewerSource, normalizeAppSource, createBaseMapMasterLookup } from ${JSON.stringify(path.join(projectRoot, 'src/utils/appSourceModel.ts'))};
  import { BASE_MAP_LANG_ATTRS, BASE_MAP_META_LANG_ATTRS } from ${JSON.stringify(path.join(projectRoot, 'src/utils/langResource.ts'))};
  import { summarizeAppImportPlan } from ${JSON.stringify(path.join(projectRoot, 'src/utils/appImportPlanView.ts'))};
  const kindOf = (fn: () => unknown) => { try { fn(); return null; } catch (e: any) { return e?.kind ?? e?.message; } };

  // (a)
  const json = {
    appName: 'テスト', lang: 'ja', description: '説明',
    sources: [
      { mapID: 'map-a', label: 'ラベル', noCache: true },
      'osm',
      { mapID: 'base-b', settingFile: 'maps/base-b.json', envelopeLngLats: [[139.1, 35.2], [139.9, 35.2], [139.9, 35.6], [139.5, 35.9], [139.1, 35.9]], mercatorXShift: 1 },
      { mapID: 'base-c', settingFile: 'maps/base-c.json', envelopeLngLats: [[0, 0], [1, 1]] },
      { mapID: 'base-d', settingFile: 'maps/base-d.json', envelopeLngLats: [[0, 0], [1, 0], [1, 1], [0, 0]] },
    ],
    startFrom: 'map-a', splash: 'app_splash.png', homePosition: [135, 35], defaultZoom: 14,
    pois: [{ layer: 'pois/x.geojson', title: 't' }],
  };
  const parsed = parseAppZipJson(json, 'my-app');
  assert.deepEqual(parsed.refs.map((r) => [r.kind, r.slug]), [['map', 'map-a'], ['basemap', 'osm'], ['basemap', 'base-b'], ['basemap', 'base-c'], ['basemap', 'base-d']]);
  assert.equal((parsed.refs[0] as any).noCache, true);
  assert.deepEqual((parsed.refs[2] as any).overrides, { envelopeLngLats: [[139.1, 35.2], [139.9, 35.2], [139.9, 35.6], [139.5, 35.9], [139.1, 35.9]], mercatorXShift: 1 }, '5 頂点の利用範囲はそのまま取り込む');
  assert.deepEqual((parsed.refs[3] as any).overrides, {}, '壊れた輪（頂点 2 つ）は取り込まない');
  assert.deepEqual((parsed.refs[4] as any).overrides, { envelopeLngLats: [[0, 0], [1, 0], [1, 1]] }, '閉じた輪は開いて取り込む');
  assert.deepEqual(parsed.droppedEnvelopes, ['base-c'], '取り込まなかったソースの名前を控える（警告に出す）');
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
  assert.deepEqual(doc.sources[2].overrides, { envelopeLngLats: [[139.1, 35.2], [139.9, 35.2], [139.9, 35.6], [139.5, 35.9], [139.1, 35.9]], mercatorXShift: 1 });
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

  // (f) 書き出しが出さない鍵は、ZIP に書かれていても写さない
  const crafted = baseMapDataFromSettingFile({
    lang: 'ja', title: 'T', attr: 'a', url: 'merc/b/{z}/{x}/{y}.png', maptype: 'base',
    sourceMapUid: '../../outside', coverageLngLats: [[0, 0]], builtinId: 'osm', tileJsonSourceUrl: 'https://x', scope: 'builtin', sortOrder: 1, unknownKey: 1,
  }, 'b', langKeys);
  for (const key of ['sourceMapUid', 'coverageLngLats', 'builtinId', 'tileJsonSourceUrl', 'scope', 'sortOrder', 'unknownKey']) {
    assert.equal(key in crafted.data, false, '(f) ' + key + ' は写さない');
  }
  assert.equal(crafted.data.kind, 'merc');
  assert.equal(crafted.data.mapID, 'b');
  console.log('ok (f): ベースマップの設定ファイルの鍵は書き出しが出すものだけを写す');

  // (i) 書き出し（composeBaseMapSettingFile）が出す鍵は、すべて許す鍵の一覧に入っている（対の試験）。
  //     マスタに鍵を足して書き出しが出すようになったら、一覧に足すまでこの試験が落ちる
  const everyKey: Record<string, unknown> = {
    kind: 'tms', maptype: 'base', url: 'https://example.test/{z}/{x}/{y}.png', style: 'https://example.test/style.json',
    minZoom: 1, maxZoom: 18, thumbnail: 'tmbs/u.png', defaultLang: 'ja', lang: 'ja', createdAt: '2020',
    era: '2020', contributor: 'c', mapper: 'm', reference: 'r', description: 'd', license: 'l', dataLicense: 'dl',
    coverageLngLats: [[0, 0]], sourceMapUid: 'x', builtinId: 'osm', tileJsonSourceUrl: 'https://x', scope: 'user', sortOrder: 1,
    envelopeLngLats: [[0, 0]], mercatorXShift: 1, mercatorYShift: 1, mapID: 'zz',
  };
  for (const key of [...BASE_MAP_LANG_ATTRS, ...BASE_MAP_META_LANG_ATTRS, 'label']) everyKey[key] = { ja: 'v' };
  for (const key of BASE_MAP_SETTING_FILE_KEYS) if (!(key in everyKey)) everyKey[key] = 'v';
  for (const kind of ['tms', 'merc']) {
    const written = composeBaseMapSettingFile({ mapID: 'zz', data: { ...everyKey, kind } } as any, 'base');
    for (const key of Object.keys(written)) {
      assert.ok(['mapID', 'envelopeLngLats', 'mercatorXShift', 'mercatorYShift'].includes(key) || BASE_MAP_SETTING_FILE_KEYS.includes(key), '(i) 書き出しが出す鍵が許す鍵の一覧に無い: ' + key + ' (' + kind + ')');
    }
  }
  assert.equal(BASE_MAP_SETTING_FILE_KEYS.includes('urls'), false, '(i) urls は Editor の保存が出さないので許さない（マスタに持たせない）');
  console.log('ok (i): 書き出しが出す鍵は許す鍵の一覧に入っている');

  // (j) 利用範囲の往復: 5 頂点の利用範囲を持つソースを書き出し（composeViewerSource）、その sources を取り込む（parseAppZipJson →
  //     composeImportedAppDocument）と、overrides.envelopeLngLats が同じ配列になる
  {
    const pentagon = [[139.1, 35.2], [139.9, 35.2], [139.9, 35.6], [139.5, 35.9], [139.1, 35.9]];
    const lookup = createBaseMapMasterLookup([{ uid: 'uid-t', mapID: 'tiles-t', data: { mapID: 'tiles-t', lang: 'ja', url: 'https://example.test/{z}/{x}/{y}.png' } }]);
    const exported = composeViewerSource(normalizeAppSource({ sourceType: 'tms', mapUid: 'tiles-t', baseMapUid: 'uid-t', role: 'base', overrides: { envelopeLngLats: pentagon } }), { lookup });
    assert.deepEqual((exported as any).envelopeLngLats, pentagon, '(j) 書き出しは 5 頂点の輪を出す');
    const back = parseAppZipJson({ appName: 'x', lang: 'ja', sources: [exported] }, 'rt-app');
    assert.deepEqual((back.refs[0] as any).overrides.envelopeLngLats, pentagon, '(j) 取り込みは同じ配列を読む');
    const doc: any = composeImportedAppDocument({ parsed: back, slug: 'rt-app', pois: [], pwaManifest: false, resolved: [{ kind: 'basemap', uid: 'uid-t', slug: 'tiles-t', role: 'base', builtin: false }] });
    assert.deepEqual(doc.sources[0].overrides.envelopeLngLats, pentagon, '(j) 取り込んだアプリ文書の overrides が同じ配列');
    console.log('ok (j): 5 頂点の利用範囲は書き出し→取り込みで同じ配列');
  }

  // (g) 書き出しの形を読み戻す（既定と違う値で）
  const settings = { pwaManifest: true, overlay: true, enableHideMarker: false, enableMarkerList: true, enableBorder: false, enableCache: false, stateUrl: false, enableShare: true };
  const siteUrl = 'https://example.test/a&b/app';
  const html = [
    '<html><head>',
    ...renderSiteUrlHeadLines(siteUrl),
    '</head><body>',
    renderProviderGlCdnTags(new Set(['maplibre']), 6),
    '  <script>',
    renderViewerOptionAssignment({ appid: 'x', ...composeViewerOptionFlags(settings, true), pwaWorker: false, mapboxToken: 'secret' }),
    "    var MaplatApp = window.Maplat;",
    '  </script></body></html>',
  ].join('\\n');
  const read = readViewerSettingsFromIndexHtml(html)!;
  assert.deepEqual(read.flags, { overlay: true, enableHideMarker: false, enableMarkerList: true, enableBorder: false, enableCache: false, stateUrl: false, enableShare: true });
  assert.equal(read.siteUrl, siteUrl);
  assert.equal(read.maplibreMajorVersion, 6);
  assert.equal(JSON.stringify(read).includes('secret'), false, '(g) API キーは読まない');
  // ベースマップが無ければ overlay は偽で書かれる。MapLibre を使わなければ版は読めない（未設定）
  const noBase = readViewerSettingsFromIndexHtml(['<html>', renderViewerOptionAssignment({ appid: 'x', ...composeViewerOptionFlags(settings, false) }), '</html>'].join('\\n'))!;
  assert.equal(noBase.flags.overlay, false);
  assert.equal(noBase.siteUrl, '');
  assert.equal(noBase.maplibreMajorVersion, undefined);
  for (const bad of ['', '<html></html>', '\\n    var option = {not json};\\n', '\\n    var option = {};\\n']) {
    assert.equal(readViewerSettingsFromIndexHtml(bad), null, '(g) 読めない index.html は null: ' + JSON.stringify(bad));
  }
  // 読み戻した値で文書を組み立てると、書き出しの設定へ戻る
  const roundtrip: any = composeImportedAppDocument({ parsed, slug: 'x', pois: [], pwaManifest: true, resolved: [null, null, null], viewer: read });
  assert.deepEqual(composeViewerOptionFlags(roundtrip.httpSettings, true), composeViewerOptionFlags(settings, true));
  assert.equal(roundtrip.siteUrl, siteUrl);
  assert.equal(roundtrip.maplibreMajorVersion, 6);
  console.log('ok (g): index.html の Viewer の設定を、書き出しの形から読み戻せる');

  // (h) 「既存のものを使う」を選んだ地図の POI は数えない
  const plan: any = {
    app: { appID: 'a', title: 'a', status: 'new', choices: [], defaultChoice: 'alias' },
    items: [
      { key: 'map:map-x', kind: 'map', slug: 'map-x', title: '', status: 'conflict', choices: ['alias', 'overwrite', 'existing'], defaultChoice: 'alias', notes: [] },
      { key: 'map:map-y', kind: 'map', slug: 'map-y', title: '', status: 'new', choices: [], notes: [] },
    ],
    poi: { entries: [
      { name: 'pois/app.geojson', present: true, owners: ['app'] },
      { name: 'pois/map-x.geojson', present: false, owners: ['map:map-x'] },
      { name: 'pois/map-y.geojson', present: true, owners: ['map:map-y'] },
    ] },
    missing: [{ kind: 'image', name: 'img/x.png' }],
  };
  const byDefault = summarizeAppImportPlan(plan, undefined);
  assert.equal(byDefault.documents, 2);
  assert.deepEqual(byDefault.missing.map((m: any) => m.name), ['img/x.png', 'pois/map-x.geojson']);
  const existing = summarizeAppImportPlan(plan, { 'map:map-x': 'existing' });
  assert.equal(existing.documents, 2);
  assert.deepEqual(existing.missing.map((m: any) => m.name), ['img/x.png']);
  console.log('ok (h): 計画の数え方は選んだ扱いに従う');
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
