import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const scratchRoot = path.join(projectRoot, '.tmp-smoke');
await mkdir(scratchRoot, { recursive: true });

async function importSource() {
  const workDir = await makeSmokeScratch('poi-package-');
  const outDir = path.join(workDir, 'dist');
  try {
    await build({
      root: projectRoot,
      logLevel: 'error',
      configFile: false,
      build: {
        outDir,
        emptyOutDir: true,
        lib: {
          entry: path.join(projectRoot, 'src/utils/poiPackage.ts'),
          formats: ['es'],
          fileName: () => 'poiPackage.mjs',
        },
      },
    });
    return await import(`${pathToFileURL(path.join(outDir, 'poiPackage.mjs')).href}?t=${Date.now()}`);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

const {
  assertSafePoiPackageEntries,
  findPoiDocumentEntry,
  rewritePoiMediaReferences,
} = await importSource();

assert.doesNotThrow(() => assertSafePoiPackageEntries([
  { name: 'pois/himeji.geojson', size: 200 },
  { name: 'imgs/photo.png', size: 1000 },
]));
for (const name of ['/abs.geojson', '../escape.geojson', 'pois/../../escape.geojson', 'pois\\evil.geojson']) {
  assert.throws(() => assertSafePoiPackageEntries([{ name, size: 1 }]));
}
// 合計の上限（POI 単体パッケージ = 1 GiB）。1 GiB + 1 で拒否される
// （pois/ の文書 1 件には 256 MiB の上限が別にある（#119）ので、合計の試験は pois/ 以外の名前を使う）
assert.throws(() => assertSafePoiPackageEntries([{ name: 'docs/a.bin', size: 1024 * 1024 * 1024 + 1 }]));
// 境界: ちょうど 1 GiB までは通る（`total > MAX` の等号を含まない判定の固定）
assert.doesNotThrow(() => assertSafePoiPackageEntries([{ name: 'docs/a.bin', size: 1024 * 1024 * 1024 }]));
// 文書 1 件の上限: 256 MiB までは通り、1 byte 超えたら document-too-large（entry 名つき）
assert.doesNotThrow(() => assertSafePoiPackageEntries([{ name: 'pois/a.geojson', size: 256 * 1024 * 1024 }]));
assert.throws(
  () => assertSafePoiPackageEntries([{ name: 'pois/a.geojson', size: 256 * 1024 * 1024 + 1 }]),
  (e) => e.kind === 'document-too-large' && e.entryName === 'pois/a.geojson' && e.message === 'Packaged POI document is too large: pois/a.geojson',
);
assert.throws(() => assertSafePoiPackageEntries([
  { name: 'pois/a.geojson', size: 1 },
  { name: 'pois/a.geojson', size: 1 },
]));
assert.throws(() => assertSafePoiPackageEntries([{ name: 'imgs/link.png', size: 1, isSymlink: true }]));
assert.throws(() => assertSafePoiPackageEntries([{ name: 'imgs/huge.png', size: 21 * 1024 * 1024 }]));
assert.throws(() => assertSafePoiPackageEntries([{
  name: 'imgs/icons/default/huge.png',
  size: 21 * 1024 * 1024,
}]));
assert.equal(findPoiDocumentEntry(['README', 'pois/himeji.geojson']), 'pois/himeji.geojson');
assert.throws(() => findPoiDocumentEntry([]));
assert.throws(() => findPoiDocumentEntry(['pois/a.geojson', 'pois/b.geojson']));

const input = {
  type: 'FeatureCollection',
  icon: 'asset-a',
  features: [{
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [134, 34] },
    properties: {
      selectedIcon: 'asset-b',
      image: ['asset-c', { src: 'asset-d', desc: 'D' }, 'https://example.com/x.png'],
    },
  }],
};
const output = await rewritePoiMediaReferences(input, async (value) =>
  value.startsWith('asset-') ? `imgs/${value}.png` : value,
);
assert.equal(output.icon, 'imgs/asset-a.png');
assert.equal(output.features[0].properties.selectedIcon, 'imgs/asset-b.png');
assert.deepEqual(output.features[0].properties.image, [
  'imgs/asset-c.png',
  { src: 'imgs/asset-d.png', desc: 'D' },
  'https://example.com/x.png',
]);
assert.equal(input.icon, 'asset-a', 'rewrite must not mutate the stored POI document');

const servicePath = path.join(projectRoot, 'electron/services/PoiPackageService.ts');
assert.equal(existsSync(servicePath), true, 'PoiPackageService must implement the main-process boundary');
const packageService = await readFile(servicePath, 'utf8');
assert.match(packageService, /inspectPoiExport/);
assert.match(packageService, /importPoiZip/);
assert.match(packageService, /assertSafePoiPackageEntries/);
assert.match(packageService, /imageAssetService\.add/);
assert.match(packageService, /imageAssetService\.delete/);
const writeExportBlock = packageService.slice(
  packageService.indexOf('export async function writePoiExport'),
  packageService.indexOf('async function sameStoredBytes'),
);
assert.match(writeExportBlock, /SettingsService\.get\(['"]tmpFolder['"]\)/);

const poiIpc = await readFile(path.join(projectRoot, 'electron/ipc/poisource.ts'), 'utf8');
const poiSourceService = await readFile(path.join(projectRoot, 'electron/services/PoiSourceService.ts'), 'utf8');
assert.match(poiIpc, /inspectPoiExport/);
assert.match(poiIpc, /writePoiExport/);
assert.match(poiIpc, /extensions:\s*\[['"]zip['"]\]/);
const exportHandler = poiIpc.slice(
  poiIpc.indexOf("ipc.handle('poisource:exportFile'"),
  poiIpc.indexOf("ipc.handle('poisource:pickImportFile'"),
);
// #100で書き出しは runGuarded('poisource:exportFile', () => writePoiExport(...)) に
// 包まれ、`await writePoiExport` の字面は消えた。順序の断言は呼び出し `writePoiExport(` の位置で行い、
// どちらかが見つからない場合に順序比較が素通りしないよう実在も断言する
const saveDialogAt = exportHandler.indexOf('showSaveDialog');
const writeExportAt = exportHandler.indexOf('writePoiExport(');
assert.notEqual(saveDialogAt, -1, 'POI export handler must open the save dialog');
assert.notEqual(writeExportAt, -1, 'POI export handler must call writePoiExport');
assert.ok(
  saveDialogAt < writeExportAt,
  'POI must choose the output path before generating the file',
);
// 一覧の取り込みは CSV・KML も受ける（拡張子の並びは完全一致のまま、末尾に csv・kml が加わった）
assert.match(poiIpc, /extensions:\s*\[['"]geojson['"],\s*['"]json['"],\s*['"]zip['"],\s*['"]csv['"],\s*['"]kml['"]\]/);
assert.match(poiSourceService, /ext === ['"]\.zip['"][\s\S]*importPoiZip/);
assert.match(poiSourceService, /preparedImport\.cleanup\(\)/);

console.log('POI package smoke: PASS');
