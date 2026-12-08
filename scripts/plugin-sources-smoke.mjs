// ホストが差し出したときだけ出る、選ぶ側の 3 つの口（地図画像・アセット・IIIF の取り込みで、外の置き場から
// 選ぶ）の smoke。ソースの形（口が無いと何も出ない・選ぶ画面の部品は共通）を正規表現で固定する。
// プラグインの操作（ヘッダーのボタンと、行のメニュー）は plugin-actions-smoke.mjs が見る。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function extract(source, startText, endText, label) {
  const start = source.indexOf(startText);
  const end = source.indexOf(endText, start + startText.length);
  assert.ok(start >= 0, `${label}: start marker was not found`);
  assert.ok(end > start, `${label}: end marker was not found`);
  return source.slice(start, end);
}

const types = read('src/electron.d.ts');
const mapEdit = read('src/views/MapEdit.vue');
const assetPicker = read('src/components/AssetPicker.vue');
const iiifDialog = read('src/components/mapedit/IiifImportDialog.vue');
const pickerDialog = read('src/components/ExternalItemPickerDialog.vue');
const browser = read('src/components/ExternalItemBrowser.vue');
const mapImagePicker = read('src/components/MapImagePicker.vue');
const packageJson = JSON.parse(read('package.json'));

// --- 型: 選ぶ側の口はどれも省略できる ---
const imageAssetsApi = extract(types, 'export interface ImageAssetsAPI', '\n}', 'ImageAssetsAPI');
assert.match(imageAssetsApi, /externalSource\?: ImageAssetExternalSource;/);
assert.match(extract(types, 'export interface IiifImportAPI', '\n}', 'IiifImportAPI'), /externalSource\?: IiifImportExternalSource;/);
assert.match(types, /export interface ImageAssetExternalSource extends ExternalItemList \{[\s\S]*?pick\(id: string\): Promise<\{ uid: string \} \| \{ err: string \}>;/);
assert.match(types, /export interface IiifImportExternalSource extends ExternalItemList \{[\s\S]*?pick\(id: string\): Promise<\{ url: string \} \| \{ err: string \}>;/);
assert.match(types, /export interface ExternalItemList \{\s*list\(opts: \{ q\?: string; cursor\?: string \}\): Promise<\{ items: MapImageExternalItem\[\]; next\?: string; truncated\?: boolean \}>;/);

// --- 地図の編集の画面 ---
assert.match(mapEdit, /const onExternalSourceOpportunity = \(\) => \{\s*refreshExternalSource\(\);\s*\};/, 'the port is re-read on focus/pointerover');
assert.match(mapEdit, /onMounted\(async \(\) => \{\s*refreshExternalSource\(\);/);

// --- 選ぶ画面（一覧の部品は共通） ---
for (const [name, source] of [['MapImagePicker', mapImagePicker], ['AssetPicker', assetPicker], ['ExternalItemPickerDialog', pickerDialog]]) {
  assert.match(source, /import ExternalItemBrowser from "\.\/ExternalItemBrowser\.vue";/, `${name} must use the shared ExternalItemBrowser`);
  assert.doesNotMatch(source, /\.list\(\{/, `${name} must not call list() itself`);
}
assert.match(assetPicker, /const readExternalSource = \(\): ImageAssetExternalSource \| undefined => window\.imageAssets\?\.externalSource;/);
assert.match(assetPicker, /<li v-if="externalSource" class="nav-item">/, 'no port → no tab');
assert.match(assetPicker, /<div v-if="externalSource" v-show="activeTab === 'external'">/);
// 外のタブの塊は v-if の連なり（iconset → assets → url）の後ろに置く。間に挟むと URL のタブの v-else-if が外の塊に付いてしまう
assert.ok(
  assetPicker.indexOf('<div v-if="externalSource" v-show') > assetPicker.indexOf('<div v-else-if="activeTab === \'url\'">'),
  'the external tab block must follow the iconset/assets/url v-if chain',
);
const assetPickExternal = extract(assetPicker, 'const pickExternal = async', 'const pickUrl', 'AssetPicker pickExternal');
assert.match(assetPickExternal, /if \(!source \|\| picked \|\| externalPicking\.value\) return;/, 'one external pick at a time');
assert.match(assetPickExternal, /const result = await source\.pick\(id\);\s*\/\/[^\n]*\n\s*if \(token !== externalToken \|\| !props\.visible\) return;/, 'a late answer after closing is dropped');
// 閉じたとき（キャンセル・Escape・背景・親が visible を下ろす）に、選んでいる最中の答えを捨てる
assert.match(assetPicker, /const abandonExternalPick = \(\): void => \{\s*externalToken \+= 1;\s*externalPicking\.value = false;\s*\};/);
assert.match(assetPicker, /const onCancel = \(\): void => \{\s*abandonExternalPick\(\);\s*emit\("close"\);/);
assert.match(assetPicker, /\(visible\) => \{\s*if \(!visible\) \{\s*abandonExternalPick\(\);\s*return;\s*\}/);
// 選んでいる間は一覧を押せない（AssetPicker が渡し、共通の部品がボタンに付ける）
assert.match(assetPicker, /<ExternalItemBrowser[\s\S]*?:disabled="externalPicking"[\s\S]*?@pick="pickExternal"/);
assert.match(browser, /data-testid="external-item"[\s\S]*?:disabled="disabled"[\s\S]*?@click="emit\('pick', item\.id\)"/);
// 選ぶ画面: 連打で 2 回選ばない・選んだ後に閉じない
assert.match(extract(pickerDialog, 'function onPick', '\n}\n', 'onPick'), /if \(done\) return;\s*done = true;\s*emit\("pick", id\);/);
assert.match(extract(pickerDialog, 'function onClose', '\n}\n', 'onClose'), /if \(done\) return;\s*done = true;\s*emit\("close"\);/);
assert.doesNotMatch(pickerDialog, /\.stop(Immediate)?Propagation\(/, 'stopPropagation on a window listener does nothing');
assert.match(assetPickExternal, /if \("err" in result\) \{[\s\S]*?return;\s*\}/);
assert.match(assetPickExternal, /pickAsset\(result\.uid\);/);
assert.match(iiifDialog, /const readExternalSource = \(\): IiifImportExternalSource \| undefined => window\.iiifImport\?\.externalSource;/);
assert.match(iiifDialog, /<button\s+v-if="externalSource"[\s\S]*?data-testid="iiif-import-external"[\s\S]*?>\{\{ externalSource\.label \}\}<\/button>/, 'no port → no button');
assert.match(iiifDialog, /<ExternalItemPickerDialog\s+v-if="externalPickerVisible && externalSource && pickerSource"/);
const iiifPick = extract(iiifDialog, 'async function applyExternalPick', 'onMounted(', 'IiifImportDialog applyExternalPick');
assert.match(iiifPick, /if \('err' in result\) \{[\s\S]*?return;\s*\}/);
// 開いたときの口で pick する（間に入れ替わっても前の一覧の id を新しい口へ渡さない）
assert.match(iiifDialog, /pickerSource\.value = externalSource\.value;\s*externalPickerVisible\.value = true;/);
assert.match(iiifDialog, /<ExternalItemPickerDialog[\s\S]*?:source="pickerSource"/);
assert.match(iiifPick, /const source = pickerSource\.value;/);
assert.doesNotMatch(iiifPick, /readExternalSource\(\)/);
// pick の間は busy（調べる・選ぶ・やめるを押せない）。前の「調べる」の失敗を消す
assert.match(iiifPick, /if \(!source \|\| busy\.value\) return;[\s\S]*?error\.value = null;[\s\S]*?busy\.value = true;[\s\S]*?await source\.pick\(id\);[\s\S]*?\} finally \{\s*busy\.value = false;/);
assert.match(iiifDialog, /data-testid="iiif-import-external"\s+:disabled="busy"/);
assert.match(iiifPick, /url\.value = pickedUrl;\s*await inspect\(\);/, 'the picked URL goes into the field and the existing inspect runs');

// --- 文言（11 言語）と登録 ---
const locales = fs.readdirSync(path.join(root, 'public/locales'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
assert.equal(locales.length, 11);
for (const locale of locales) {
  const tr = JSON.parse(read(`public/locales/${locale}/translation.json`));
  for (const key of ['search_placeholder', 'load_failed', 'pick_failed']) {
    assert.equal(typeof tr.external_source?.[key], 'string', `${locale} is missing external_source.${key}`);
  }
}
assert.equal(packageJson.scripts['smoke:plugin-sources'], 'node scripts/plugin-sources-smoke.mjs');
console.log('plugin-sources smoke: ok');
