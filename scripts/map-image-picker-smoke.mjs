import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const picker = read('src/components/MapImagePicker.vue');
const externalLoad = picker.slice(picker.indexOf('async function loadItems'), picker.indexOf('function loadMore'));
const visibilityWatch = picker.slice(picker.indexOf('watch(\n  () => props.visible'), picker.indexOf('function onKeyDown'));
const types = read('src/electron.d.ts');
const packageJson = JSON.parse(read('package.json'));

for (const className of ['modal show d-block', 'nav nav-tabs', 'pick-cell', 'pick-thumb']) {
  assert.ok(picker.includes(className), `MapImagePicker.vue should use ${className}`);
}
assert.match(picker, /source\.label/);
assert.match(picker, /type="text"[\s\S]*?:placeholder="t\('mapedit\.picker\.search_placeholder'\)"/);
assert.match(picker, /@input="scheduleSearch"/);
assert.match(picker, /setTimeout\([\s\S]*?250\)/);
assert.match(picker, /@compositionstart="isComposing = true"[\s\S]*?@compositionend="onCompositionEnd"/);
assert.match(picker, /if \(isComposing\.value\) return/);
assert.match(picker, /v-if="items\.length > 0"[\s\S]*?v-if="error"/);
assert.match(picker, /@error="onThumbnailError"/);
assert.match(picker, /function onThumbnailError/);
assert.match(picker, /openExternalTab[\s\S]*?if \(!externalLoaded\.value\)[\s\S]*?loadItems\(\{ q: "" \}\)/);
assert.match(picker, /watch\([\s\S]*?\(\) => props\.visible[\s\S]*?picked = false[\s\S]*?activeTab\.value = "local"[\s\S]*?searchQuery\.value = ""[\s\S]*?items\.value = \[\][\s\S]*?next\.value = undefined[\s\S]*?error\.value = ""[\s\S]*?externalLoaded\.value = false/);
assert.match(picker, /if \(picked\) return/);
assert.match(picker, /requestToken\s*\+=\s*1/);
assert.match(picker, /if \(token !== requestToken\) return/);
assert.match(picker, /source\.list\(\{ q: options\.q, cursor: options\.cursor \}\)/);
assert.match(picker, /void loadItems\(\{ q: searchQuery\.value, cursor: next\.value, append: true \}\)/);
assert.match(picker, /v-else-if="next"[\s\S]*?mapedit\.picker\.load_more/);
assert.match(picker, /item\.publishable === false[\s\S]*?mapedit\.picker\.not_publishable/);
assert.match(picker, /v-if="truncated"[\s\S]*?t\("mapedit\.picker\.truncated"\)/);
assert.match(picker, /items\.value = options\.append \? \[\.\.\.items\.value, \.\.\.result\.items\] : result\.items/);
assert.match(externalLoad, /catch \{[\s\S]*?error\.value = t\("mapedit\.picker\.load_failed"\)/);
assert.doesNotMatch(externalLoad, /catch \{[\s\S]*?items\.value\s*=\s*\[\]/, 'failed append must retain the existing list');
assert.match(picker, /function pickExternal\(id: string\): void \{\s*if \(picked\) return;[\s\S]*?emit\("external", id\)/);
assert.match(picker, /function pickLocal\(\): void \{\s*if \(picked\) return;[\s\S]*?emit\("local"\)/);
assert.match(picker, /function onKeyDown\(event: KeyboardEvent\): void \{[\s\S]*?event\.key === "Escape" && props\.visible\) onClose\(\)/);
assert.match(picker, /function onClose\(\): void \{\s*closeOnce\(\);/);
assert.match(picker, /watch\([\s\S]*?\(\) => props\.visible[\s\S]*?if \(!visible\) return/);
assert.doesNotMatch(visibilityWatch, /loadItems\(/, 'opening must not load until the external tab opens');
assert.match(picker, /<button type="button" class="btn btn-primary" @click="pickLocal">[\s\S]*?local_button[\s\S]*?<\/button>[\s\S]*?<ContextHelp/);
assert.match(picker, /event\.isComposing \|\| event\.keyCode === 229/);
assert.match(picker, /event\.key === "Escape" && props\.visible/);
assert.match(picker, /emit\("close"\)/);
assert.match(types, /export interface MapImageExternalSource/);
assert.match(types, /export interface MapImageExternalItem/);
assert.match(types, /export interface MapImageDeliveryResult/);
assert.match(types, /externalSource\?: MapImageExternalSource/);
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
