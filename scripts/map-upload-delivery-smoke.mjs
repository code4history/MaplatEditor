import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), 'utf8');
const view = read('src/views/MapEdit.vue');
const packageJson = JSON.parse(read('package.json'));

function extract(source, startText, endText, label) {
  const start = source.indexOf(startText);
  const end = source.indexOf(endText, start + startText.length);
  assert.ok(start >= 0, `${label}: start marker was not found`);
  assert.ok(end >= 0, `${label}: end marker was not found`);
  assert.ok(end > start, `${label}: extracted body must not be empty`);
  return source.slice(start, end);
}

const applyMapImageResult = extract(
  view,
  'const applyMapImageResult = async',
  'const runLocalUpload = async',
  'applyMapImageResult',
);
const applyExternalPick = extract(
  view,
  'const applyExternalPick = async',
  'const mapUpload = async',
  'applyExternalPick',
);
const externalErrBranch = extract(
  applyExternalPick,
  "if ('err' in result) {",
  'const delivery = deliveryForSource(result);',
  'external err branch',
);
const mapUpload = extract(view, 'const mapUpload = async', '/**\n * 旧実装: vueMap.$on(\'saveMap\')', 'mapUpload');

assert.match(view, /const mapUploadBlocked = computed\(\(\) => iiifDeliveryMap\.value && !hasExternalSource\.value\)/);
assert.match(view, /if \(mapUploadBlocked\.value\) return/);
assert.match(view, /:disabled="translationMode \|\| mapUploadBlocked"/);
assert.match(view, /v-if="mapUploadBlocked"[\s\S]*?map-upload-image-iiif-reason/);
assert.match(view, /delete mapData\.value\.url;/);
assert.doesNotMatch(applyMapImageResult, /mapData\.value\.iiif\s*=/);
assert.doesNotMatch(applyExternalPick, /mapData\.value\.iiif\s*=/);
assert.match(applyMapImageResult, /notifyOperation\(\{ type: 'info', message: t\('mapedit\.picker\.thumbnail_unavailable'\) \}\)/);
assert.doesNotMatch(applyMapImageResult, /warnings\.join/);
assert.match(applyMapImageResult, /finally\s*\{\s*modalHide\(\)/);
assert.match(mapUpload, /if \(readExternalSource\(\)\)[\s\S]*?mapImagePickerVisible\.value = true/);
assert.match(view, /source\.pick\(id, mapUid\.value \|\| newMapUid\)/);
assert.match(externalErrBranch, /return;/);
assert.match(applyExternalPick, /deliveryForSource\(result\)/);
assert.match(applyExternalPick, /Number\.isFinite\(result\.width\)[\s\S]*?Number\.isFinite\(result\.height\)/);
assert.match(applyExternalPick, /modalHide\(\);\s*notifyOperation\(\{ type: 'error', message: result\.err \}\)/);
assert.doesNotMatch(applyExternalPick, /modalFinish\(result\.err\)/);
assert.match(view, /@local="runLocalUpload"/);
assert.match(view, /@external="applyExternalPick"/);

const deliveryBranch = applyMapImageResult.indexOf('mapData.value.delivery = result.delivery');
const localBranch = applyMapImageResult.indexOf('mapData.value.url_ = result.url');
const historyCalls = ['commitHistorySnapshot()', 'loadMapTiles()', 'gcpsToMarkers()', 'updateTin()'];
assert.ok(deliveryBranch >= 0, 'delivery result branch must exist');
assert.ok(localBranch > deliveryBranch, 'url result branch must follow the delivery branch');
const writeEnd = applyMapImageResult.indexOf('\n    // await を跨いで着地した編集', localBranch);
assert.ok(writeEnd > localBranch, 'both result branches must finish before history handling');
let prior = writeEnd;
for (const hook of historyCalls) {
  const index = applyMapImageResult.indexOf(hook, prior);
  assert.ok(index > prior, `${hook} must occur after both result branches and in sequence`);
  prior = index;
}

const errorBranch = applyExternalPick.indexOf("if ('err' in result)");
const writeCall = applyExternalPick.indexOf('applyMapImageResult(', errorBranch);
assert.ok(errorBranch >= 0, 'err branch must exist');
assert.ok(writeCall > errorBranch, 'err branch must return before map data is written');

assert.equal(packageJson.scripts['smoke:map-upload-delivery'], 'node scripts/map-upload-delivery-smoke.mjs');
console.log('map-upload-delivery smoke: ok');
