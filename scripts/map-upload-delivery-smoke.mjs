import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), 'utf8');
const view = read('src/views/MapEdit.vue');
const imageUpload = view.slice(view.indexOf('const applyMapImageResult'), view.indexOf("/**\n * 旧実装: vueMap.$on('saveMap')"));
const packageJson = JSON.parse(read('package.json'));

assert.match(view, /const hasExternalSource = computed\([\s\S]*?mapupload\?\.externalSource/);
assert.match(view, /if \(iiifDeliveryMap\.value && !hasExternalSource\.value\) return/);
assert.match(view, /:disabled="translationMode \|\| \(iiifDeliveryMap && !hasExternalSource\)"/);
assert.match(view, /v-if="iiifDeliveryMap && !hasExternalSource"[\s\S]*?map-upload-image-iiif-reason/);
const mapUploadStart = view.indexOf('const mapUpload = async');
const confirmIndex = view.indexOf("mapedit.confirm_override_image", mapUploadStart);
const pickerOpenIndex = view.indexOf('mapImagePickerVisible.value = true', mapUploadStart);
assert.ok(confirmIndex >= 0 && pickerOpenIndex > confirmIndex, 'GCP confirmation must precede opening the picker');
assert.match(view, /if \(hasExternalSource\.value\)[\s\S]*?mapImagePickerVisible\.value = true[\s\S]*?return/);
assert.match(view, /const runLocalUpload = async/);
assert.match(view, /const applyExternalPick = async/);
assert.match(view, /source\.pick\(id, mapUid\.value \|\| newMapUid\)/);
assert.match(view, /if \('err' in result\)[\s\S]*?modalFinish\(result\.err\)/);
assert.match(view, /delete mapData\.value\.delivery/);
assert.match(view, /delete mapData\.value\.url_/);
assert.match(view, /delete mapData\.value\.imageExtension/);
assert.doesNotMatch(imageUpload, /mapData\.value\.iiif\s*=/);
assert.match(view, /notifyOperation\(\{ type: 'warning', message: [^\n]*warnings\.join/);
assert.match(view, /@local="runLocalUpload"/);
assert.match(view, /@external="applyExternalPick"/);

for (const hook of ['commitHistorySnapshot()', 'loadMapTiles()', 'gcpsToMarkers()', 'updateTin()']) {
  assert.ok(view.includes(hook), `MapEdit.vue should call ${hook}`);
}
const deliveryBranch = view.indexOf('mapData.value.delivery = result.delivery');
assert.ok(deliveryBranch >= 0);
for (const field of ['mapData.value.width = result.width', 'mapData.value.height = result.height', 'delete mapData.value.url_', 'delete mapData.value.imageExtension']) {
  assert.ok(view.indexOf(field, deliveryBranch) > deliveryBranch, `${field} should follow delivery selection`);
}
const localBranch = view.indexOf('mapData.value.url_ = result.url');
assert.ok(localBranch >= 0 && view.indexOf('delete mapData.value.delivery', localBranch) > localBranch);
assert.equal(packageJson.scripts['smoke:map-upload-delivery'], 'node scripts/map-upload-delivery-smoke.mjs');

console.log('map-upload-delivery smoke: ok');
