import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const picker = read('src/components/MapImagePicker.vue');
// 一覧・検索・続きを読む・公開できない印は、地図画像・アセット・IIIF の取り込みで共通の部品が持つ
const browser = read('src/components/ExternalItemBrowser.vue');
const externalLoad = browser.slice(browser.indexOf('async function loadItems'), browser.indexOf('function loadMore'));
const activeWatch = browser.slice(browser.indexOf('watch(\n  () => props.active'), browser.indexOf('onBeforeUnmount('));
const visibilityWatch = picker.slice(picker.indexOf('watch(\n  () => props.visible'), picker.indexOf('// キーボードに対してモーダル'));
const types = read('src/electron.d.ts');
const packageJson = JSON.parse(read('package.json'));

for (const className of ['modal show d-block', 'nav nav-tabs']) {
  assert.ok(picker.includes(className), `MapImagePicker.vue should use ${className}`);
}
for (const className of ['pick-cell', 'pick-thumb']) {
  assert.ok(browser.includes(className), `ExternalItemBrowser.vue should use ${className}`);
}
// 選び元ごとにタブ 1 つ。名前は宣言の題を文字として出す。合成部品は画面（地図の編集の画面）が持つ物を props で受ける
assert.match(picker, /<li v-for="source in sources\.sources\.value" :key="source\.name" class="nav-item">/);
assert.match(picker, /data-testid="map-image-picker-external-tab"\s*:data-plugin-source="source\.name"/);
assert.match(picker, /\{\{ source\.title \}\}/);
assert.doesNotMatch(picker, /v-html|innerHTML/, 'the title is shown as text');
assert.doesNotMatch(picker, /usePluginSources\(/, 'the picker does not make a composable of its own');
assert.match(picker, /const props = defineProps<\{ visible: boolean; sources: PluginSourceTabs \}>\(\);/);
// タブを押した時は select() を先に呼び、切り替えられたか、押した選び元が今開いている選び元の時だけ外のタブへ替える
const openSourceTab = picker.slice(picker.indexOf('function openSourceTab'), picker.indexOf('function closeOnce'));
assert.match(openSourceTab, /const switched = props\.sources\.select\(name\);\s*if \(!switched && props\.sources\.selected\.value\?\.name !== name\) return;\s*activeTab\.value = "external";/);
assert.match(picker, /@click="openSourceTab\(source\.name\)"/);
// 開いている選び元が無くなったら、外のタブを見ていた時は手元のタブへ戻る
assert.match(picker, /watch\(\s*\(\) => props\.sources\.selected\.value,\s*\(selected\) => \{\s*if \(!selected && activeTab\.value === "external"\) activeTab\.value = "local";/);
// 一覧の部品は、合成部品が渡す口がある時だけ描き、口の番号で作り直す
assert.match(picker, /<ExternalItemBrowser\s+v-if="sources\.listPort\.value"[\s\S]*?:key="sources\.browserKey\.value"[\s\S]*?:source="sources\.listPort\.value"/);
// 地図画像を選ぶ画面は共通の部品を使い、地図画像の言葉（入力例・読めなかったとき）を渡す
assert.match(picker, /<ExternalItemBrowser[\s\S]*?v-show="activeTab === 'external'"[\s\S]*?:key="sources\.browserKey\.value"[\s\S]*?:active="activeTab === 'external'"[\s\S]*?:search-placeholder="t\('mapedit\.picker\.search_placeholder'\)"[\s\S]*?:load-failed-message="t\('mapedit\.picker\.load_failed'\)"[\s\S]*?@pick="pickExternal"/);
assert.match(browser, /type="text"[\s\S]*?:placeholder="searchPlaceholder"/);
assert.match(browser, /@input="scheduleSearch"/);
assert.match(browser, /setTimeout\([\s\S]*?250\)/);
assert.match(browser, /@compositionstart="isComposing = true"[\s\S]*?@compositionend="onCompositionEnd"/);
assert.match(browser, /if \(isComposing\.value\) return/);
assert.match(browser, /v-if="items\.length > 0"[\s\S]*?v-if="error"/);
assert.match(browser, /@error="onThumbnailError"/);
assert.match(browser, /function onThumbnailError/);
// 外のタブを開いた最初の 1 回だけ読む（開いた直後には読まない）
assert.match(activeWatch, /if \(!active \|\| loaded\) return;\s*loaded = true;\s*void loadItems\(\{ q: "" \}\)/);
// 開くたびに部品を作り直し、前回の検索語・一覧を持ち越さない
assert.match(picker, /watch\([\s\S]*?\(\) => props\.visible[\s\S]*?picked = false[\s\S]*?activeTab\.value = "local"/);
assert.doesNotMatch(picker, /session/, 'the list part is rebuilt by the key that the composable gives');
assert.match(picker, /if \(picked\) return/);
assert.match(browser, /requestToken\s*\+=\s*1/);
assert.match(browser, /if \(token !== requestToken\) return/);
assert.match(browser, /source\.list\(\{ q: options\.q, cursor: options\.cursor \}\)/);
assert.match(browser, /void loadItems\(\{ q: searchQuery\.value, cursor: next\.value, append: true \}\)/);
assert.match(browser, /v-else-if="next"[\s\S]*?mapedit\.picker\.load_more/);
assert.match(browser, /item\.publishable === false[\s\S]*?mapedit\.picker\.not_publishable/);
assert.match(browser, /v-if="truncated"[\s\S]*?t\("mapedit\.picker\.truncated"\)/);
assert.match(browser, /items\.value = options\.append \? \[\.\.\.items\.value, \.\.\.result\.items\] : result\.items/);
assert.match(externalLoad, /catch \{[\s\S]*?error\.value = props\.loadFailedMessage/);
assert.doesNotMatch(externalLoad, /catch \{[\s\S]*?items\.value\s*=\s*\[\]/, 'failed append must retain the existing list');
assert.match(browser, /@click="emit\('pick', item\.id\)"/);
assert.match(picker, /function pickExternal\(id: string\): void \{\s*if \(picked\) return;[\s\S]*?emit\("external", id\)/);
assert.match(picker, /function pickLocal\(\): void \{\s*if \(picked\) return;[\s\S]*?emit\("local"\)/);
assert.match(picker, /useModalDialog\(\{ root: dialogRoot, open: \(\) => props\.visible, onEscape: onClose \}\)/);
assert.match(picker, /function onClose\(\): void \{\s*closeOnce\(\);/);
assert.match(picker, /watch\([\s\S]*?\(\) => props\.visible[\s\S]*?if \(!visible\) return/);
assert.doesNotMatch(visibilityWatch, /loadItems\(/, 'opening must not load until the external tab opens');
assert.match(picker, /<button type="button" class="btn btn-primary" @click="pickLocal">[\s\S]*?local_button[\s\S]*?<\/button>[\s\S]*?<ContextHelp/);
// Esc の受け取り（IME の変換取り消しの Esc を除く）は共通の部品が持つ
assert.doesNotMatch(picker, /addEventListener\("keydown"/, 'the picker does not keep its own key handler');
assert.match(read('src/composables/useModalDialog.ts'), /event\.isComposing \|\| event\.keyCode === 229/);
assert.match(picker, /emit\("close"\)/);
assert.doesNotMatch(types, /MapImageExternalSource|MapImageExternalItem|MapImageDeliveryResult|ExternalItemList/, 'the types of the old port are gone');
assert.doesNotMatch(types, /externalSource\?: /);
assert.equal(packageJson.scripts['smoke:map-image-picker'], 'node scripts/map-image-picker-smoke.mjs');

const localesRoot = path.join(root, 'public/locales');
const locales = fs.readdirSync(localesRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
assert.ok(locales.length > 0, 'public/locales must contain locale directories');
const baselineKeys = Object.keys(JSON.parse(read(`public/locales/${locales[0]}/translation.json`)).mapedit.picker).sort();
for (const locale of locales) {
  const translation = JSON.parse(read(`public/locales/${locale}/translation.json`));
  const pickerText = translation.mapedit?.picker;
  assert.deepEqual(Object.keys(pickerText ?? {}).sort(), baselineKeys, `${locale} must have the complete mapedit.picker key set`);
  for (const key of ['title', 'tab_local', 'local_button', 'not_publishable', 'truncated', 'load_more', 'search_placeholder', 'thumbnail_unavailable']) {
    assert.equal(typeof pickerText[key], 'string', `${locale} is missing mapedit.picker.${key}`);
  }
}

console.log('map-image-picker smoke: ok');
