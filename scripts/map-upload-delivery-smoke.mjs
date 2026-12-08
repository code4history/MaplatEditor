import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), 'utf8');
const view = read('src/views/MapEdit.vue');
const picker = read('src/components/MapImagePicker.vue');
const browser = read('src/components/ExternalItemBrowser.vue');
const packageJson = JSON.parse(read('package.json'));

function extract(source, startText, endText, label) {
  const start = source.indexOf(startText);
  const end = source.indexOf(endText, start + startText.length);
  assert.ok(start >= 0, `${label}: start marker was not found`);
  assert.ok(end >= 0 && end > start, `${label}: end marker was not found`);
  return source.slice(start, end);
}

const applyMapImageResult = extract(view, 'const applyMapImageResult = async', 'const runLocalUpload = async', 'applyMapImageResult');
const applyExternalPick = extract(view, 'const applyExternalPick = async', 'const mapUpload = async', 'applyExternalPick');
const externalErrBranch = extract(applyExternalPick, "if ('err' in result) {", 'const delivery = deliveryForSource(result);', 'external err branch');
const mapUpload = extract(view, 'const mapUpload = async', '/**\n * 旧実装: vueMap.$on(\'saveMap\')', 'mapUpload');
const pickExternal = extract(picker, 'function pickExternal(id: string): void {', '\n}\n\nwatch(', 'pickExternal');
const pickLocal = extract(picker, 'function pickLocal(): void {', '\n}\n\nfunction pickExternal', 'pickLocal');
const pickerVisibilityWatch = extract(picker, 'watch(\n  () => props.visible', 'function onKeyDown', 'picker visibility watch');
const deliveryBranch = applyMapImageResult.indexOf('mapData.value.delivery = result.delivery');
const localBranch = applyMapImageResult.indexOf('mapData.value.url_ = result.url');
const deliveryBranchEnd = applyMapImageResult.indexOf('} else {', deliveryBranch);
const deliveryBranchSource = applyMapImageResult.slice(deliveryBranch, deliveryBranchEnd);
const localBranchSource = applyMapImageResult.slice(localBranch);

assert.match(view, /const mapUploadBlocked = computed\(\(\) => iiifDeliveryMap\.value && !hasExternalSource\.value\)/);
assert.match(view, /if \(mapUploadBlocked\.value\) return/);
assert.match(view, /:disabled="translationMode \|\| mapUploadBlocked"/);
assert.match(view, /v-if="mapUploadBlocked"[\s\S]*?map-upload-image-iiif-reason/);
assert.match(mapUpload, /refreshExternalSource\(\);[\s\S]*?if \(mapUploadBlocked\.value\) return/);
const confirmIndex = mapUpload.indexOf("mapedit.confirm_override_image");
const pickerOpenIndex = mapUpload.indexOf('mapImagePickerVisible.value = true');
assert.ok(confirmIndex >= 0 && pickerOpenIndex > confirmIndex, 'GCP confirmation must precede opening the picker');
assert.match(mapUpload, /if \(externalSource\.value\)\s*\{\s*mapImagePickerVisible\.value = true/);
assert.match(mapUpload, /await runLocalUpload\(\)/);

assert.ok(deliveryBranch >= 0, 'delivery result branch must exist');
for (const statement of [/^\s+mapData\.value\.width = result\.width;\s*$/m, /^\s+mapData\.value\.height = result\.height;\s*$/m, /^\s+delete mapData\.value\.url_;\s*$/m, /^\s+delete mapData\.value\.imageExtension;\s*$/m]) {
  assert.match(deliveryBranchSource, statement, `${statement} should occur in the delivery branch`);
}
assert.ok(localBranch > deliveryBranch, 'url result branch must follow delivery branch');
assert.match(localBranchSource, /^\s+delete mapData\.value\.delivery;\s*$/m, 'url branch must delete delivery');
assert.doesNotMatch(applyMapImageResult, /mapData\.value\.iiif\s*=/);
assert.doesNotMatch(applyMapImageResult, /modalHide\s*\(/, 'applyMapImageResult must leave the success modal for OK');
assert.match(applyExternalPick, /modalFinish\('mapedit\.success_image_upload'\)[\s\S]*?mapWriteStarted = true[\s\S]*?await applyMapImageResult\(result\)/);
assert.match(applyExternalPick, /if \(!mapWriteStarted\) modalFinish\('mapedit\.error_image_upload'\)/, 'post-write exceptions must preserve the success modal');
assert.match(externalErrBranch, /typeof result\.err === 'string' && result\.err\.trim\(\)/);
assert.match(externalErrBranch, /else\s*\{\s*modalFinish\('mapedit\.error_image_upload'\);/);
assert.doesNotMatch(applyExternalPick, /modalFinish\(result\.err\)/);
assert.match(applyExternalPick, /deliveryForSource\(result\)/);
assert.match(applyExternalPick, /Number\.isFinite\(result\.width\)[\s\S]*?Number\.isFinite\(result\.height\)/);
// delivery の枝は手入力のタイル URL も消し、warnings は決まった文言で 1 回だけ知らせる
assert.match(deliveryBranchSource, /^\s+delete mapData\.value\.url;\s*$/m);
assert.match(deliveryBranchSource, /notifyOperation\(\{ type: 'info', message: t\('mapedit\.picker\.thumbnail_unavailable'\) \}\)/);
assert.doesNotMatch(applyMapImageResult, /warnings\.join/);
assert.doesNotMatch(applyExternalPick, /mapData\.value\.iiif\s*=/);
// url の枝も幅と高さを書く（枝は delivery の枝の後の else から始まる）
const urlElseBranchSource = applyMapImageResult.slice(deliveryBranchEnd, applyMapImageResult.indexOf('commitHistorySnapshot()'));
assert.match(urlElseBranchSource, /^\s+mapData\.value\.width = result\.width;\s*$/m);
assert.match(urlElseBranchSource, /^\s+mapData\.value\.height = result\.height;\s*$/m);
// 外部の画像源の呼び出しと、err のときは地図を書かずに抜けること（Review Focus 1）
assert.match(applyExternalPick, /source\.pick\(id, mapUid\.value \|\| newMapUid\)/);
assert.match(externalErrBranch, /modalHide\(\);\s*notifyOperation\(\{ type: 'error', message: result\.err \}\)/);
assert.match(externalErrBranch, /return;\s*\}\s*$/, 'err branch must return before map data is written');
assert.ok(applyExternalPick.indexOf("if ('err' in result) {") < applyExternalPick.indexOf('applyMapImageResult('), 'err branch must precede the map write');
// 検証の失敗で抜けること・成功の文言は書き込みの前に出し、モーダルは OK まで残すこと
assert.match(applyExternalPick, /modalFinish\('mapedit\.error_image_upload'\);\s*return;\s*\}\s*\/\/[^\n]*\n\s*modalFinish\('mapedit\.success_image_upload'\)/);
assert.match(applyExternalPick, /await applyMapImageResult\(result\);\s*\} catch/);
const runLocalUpload = extract(view, 'const runLocalUpload = async', 'const applyExternalPick = async', 'runLocalUpload');
assert.match(runLocalUpload, /modalFinish\('mapedit\.success_image_upload'\);\s*await applyMapImageResult\(arg\);\s*\} finally \{\s*unsubscribe\(\);/);
// 選ぶ画面の配線
assert.match(view, /@local="runLocalUpload"/);
assert.match(view, /@external="applyExternalPick"/);
assert.match(view, /@close="mapImagePickerVisible = false"/);

const writeEnd = applyMapImageResult.indexOf('\n    // await を跨いで着地した編集', localBranch);
assert.ok(writeEnd > localBranch, 'both result branches must finish before history handling');
let prior = writeEnd;
for (const hook of ['commitHistorySnapshot()', 'loadMapTiles()', 'gcpsToMarkers()', 'updateTin()']) {
  const index = applyMapImageResult.indexOf(hook, prior);
  assert.ok(index > prior, `${hook} must occur after result branches and in sequence`);
  prior = index;
}
assert.match(view, /externalSource = shallowRef<MapImageExternalSource \| undefined>\(\)/);
assert.match(view, /if \(externalSource\.value !== nextSource\) externalSource\.value = nextSource/);
assert.match(view, /document\.addEventListener\('pointerover', onExternalSourceOpportunity\)/);
assert.match(view, /document\.removeEventListener\('pointerover', onExternalSourceOpportunity\)/);
assert.doesNotMatch(view, /window\.(?:add|remove)EventListener\('pointerenter', onExternalSourceOpportunity\)/);
assert.match(view, /if \(!nextSource\) mapImagePickerVisible\.value = false/);
assert.equal((view.match(/mapImagePickerVisible\.value && !!externalSource\.value/g) ?? []).length, 2, 'both global undo/save handlers must match picker visibility');
assert.match(view, /v-if="mapImagePickerVisible && externalSource"/);

assert.match(browser, /v-else-if="next"[\s\S]*?mapedit\.picker\.load_more/);
assert.match(browser, /item\.publishable === false[\s\S]*?mapedit\.picker\.not_publishable/);
assert.match(browser, /v-if="truncated"[\s\S]*?t\("mapedit\.picker\.truncated"\)/);
assert.match(pickExternal, /^function pickExternal\(id: string\): void \{\s*if \(picked\) return;[\s\S]*?picked = true;[\s\S]*?^\s+emit\("external", id\);\s*$/m);
assert.match(pickLocal, /^function pickLocal\(\): void \{\s*if \(picked\) return;[\s\S]*?picked = true;[\s\S]*?^\s+emit\("local"\);\s*$/m);
assert.match(picker, /function onKeyDown\(event: KeyboardEvent\): void \{[\s\S]*?event\.key === "Escape" && props\.visible\) onClose\(\)/);
assert.match(picker, /function onClose\(\): void \{\s*closeOnce\(\);/);
assert.match(browser, /items\.value = options\.append \? \[\.\.\.items\.value, \.\.\.result\.items\] : result\.items/);
assert.match(browser, /catch \{[\s\S]*?error\.value = props\.loadFailedMessage/);
assert.match(picker, /:load-failed-message="t\('mapedit\.picker\.load_failed'\)"/);
assert.doesNotMatch(browser, /catch \{[\s\S]{0,120}items\.value = \[\]/, 'append failures must retain current items');
assert.match(picker, /watch\([\s\S]*?\(\) => props\.visible[\s\S]*?if \(!visible\) return/);
assert.doesNotMatch(pickerVisibilityWatch, /loadItems\(/, 'opening must not load until the external tab opens');

assert.equal(packageJson.scripts['smoke:map-upload-delivery'], 'node scripts/map-upload-delivery-smoke.mjs');
console.log('map-upload-delivery smoke: ok');
