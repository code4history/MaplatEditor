import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), 'utf8');
const picker = read('src/components/MapImagePicker.vue');
const types = read('src/electron.d.ts');
const packageJson = JSON.parse(read('package.json'));

for (const className of ['modal show d-block', 'nav nav-tabs', 'pick-cell', 'pick-thumb']) {
  assert.ok(picker.includes(className), `MapImagePicker.vue should use ${className}`);
}
assert.match(picker, /source\.label/);
assert.match(picker, /@input="[^\"]*loadItems\(\{\s*q/);
assert.match(picker, /v-(?:if|else-if)="[^\"]*next/);
assert.match(picker, /publishable\s*===\s*false[\s\S]*?mapedit\.picker\.not_publishable/);
assert.match(picker, /truncated[\s\S]*?mapedit\.picker\.truncated/);
assert.match(picker, /event\.isComposing \|\| event\.keyCode === 229/);
assert.match(picker, /event\.key === "Escape" && props\.visible/);
assert.match(picker, /emit\("close"\)/);
assert.match(picker, /let picked\s*=\s*false/);
assert.match(picker, /source\.list\(/);
assert.match(picker, /catch(?:\s*\(|\s*\{)/);
assert.match(types, /export interface MapImageExternalSource/);
assert.match(types, /export interface MapImageExternalItem/);
assert.match(types, /export interface MapImageDeliveryResult/);
assert.equal(packageJson.scripts['smoke:map-image-picker'], 'node scripts/map-image-picker-smoke.mjs');

for (const locale of ['de', 'en', 'es', 'fr', 'id', 'ja', 'ko', 'th', 'vi']) {
  const translation = JSON.parse(read(`public/locales/${locale}/translation.json`));
  for (const key of ['title', 'tab_local', 'local_button', 'not_publishable', 'truncated', 'load_more']) {
    assert.equal(typeof translation.mapedit?.picker?.[key], 'string', `${locale} is missing mapedit.picker.${key}`);
  }
}

console.log('map-image-picker smoke: ok');
