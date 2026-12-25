import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readViewSource } from './lib/mapedit-bundle.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readViewSource(path, fileURLToPath(root));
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
const mapUpload = extract(view, 'const mapUpload = async', 'const onPickLocal', 'mapUpload');
const onPickLocal = extract(view, 'const onPickLocal', 'const onMapImagePickerClose', 'onPickLocal');
const onMapImagePickerClose = extract(view, 'const onMapImagePickerClose', 'const onProgressModalClose', 'onMapImagePickerClose');
const onProgressModalClose = extract(view, 'const onProgressModalClose', '/**\n * 旧実装: vueMap.$on(\'saveMap\')', 'onProgressModalClose');
// 文の順を見る行は、コメントを除いた文で見る
const code = (text) => text.replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '').replace(/\n\s*\n/g, '\n');
const mapUploadCode = code(mapUpload);
const applyExternalPickCode = code(applyExternalPick);
const pickExternal = extract(picker, 'function pickExternal(id: string): void {', '\n}\n\nwatch(', 'pickExternal');
const pickLocal = extract(picker, 'function pickLocal(): void {', '\n}\n\nfunction pickExternal', 'pickLocal');
const pickerVisibilityWatch = extract(picker, 'watch(\n  () => props.visible', '// キーボードに対してモーダル', 'picker visibility watch');
const deliveryBranch = applyMapImageResult.indexOf('mapData.value.delivery = arg.delivery');
const localBranch = applyMapImageResult.indexOf('mapData.value.url_ = arg.url');
const deliveryBranchEnd = applyMapImageResult.indexOf('} else {', deliveryBranch);
const deliveryBranchSource = applyMapImageResult.slice(deliveryBranch, deliveryBranchEnd);
const localBranchSource = applyMapImageResult.slice(localBranch);

// 入口の条件は、表から読む合成部品の選び元の数（ボタンの見え方のための値）
assert.match(view, /const mapUploadBlocked = computed\(\(\) => iiifDeliveryMap\.value && mapImageSources\.sources\.value\.length === 0\)/);
// 合成部品は 1 つだけ作る。表は、合成部品の中からだけ読む
assert.equal((view.match(/usePluginSources\(/g) ?? []).length, 1);
assert.match(view, /const mapImageSources = usePluginSources\(\{ place: 'mapImage', mapUid: \(\) => mapUid\.value \|\| newMapUid \}\);/);
assert.doesNotMatch(view, /getEditorPluginTable|getEditorPluginHostPort/);
// 口を読み直す聞き手（focus・pointerover）は無い。表の知らせが届く
assert.doesNotMatch(view, /addEventListener\('(?:focus|pointerover|pointerenter)'|removeEventListener\('(?:focus|pointerover|pointerenter)'/);
assert.doesNotMatch(view, /readExternalSource|refreshExternalSource|hasExternalSource|onExternalSourceOpportunity|window\.mapupload\??\.externalSource/);
assert.match(view, /if \(mapUploadBlocked\.value\) return/);
assert.match(view, /:disabled="translationMode \|\| mapUploadBlocked"/);
assert.match(view, /v-if="mapUploadBlocked"[\s\S]*?map-upload-image-iiif-reason/);
// 入口を判断する前に、表を同期に読み直す。その前に、編集を止めている間と、選んでいる最中は戻る
assert.match(mapUploadCode, /^const mapUpload = async \(\) => \{\s*if \(documentEditsBlocked\.value \|\| progressBusy\(\)\) return;\s*if \(mapImageSources\.picking\.value\) return;\s*mapImageSources\.open\(\);\s*if \(mapUploadBlocked\.value\) return;/);
assert.doesNotMatch(mapUpload, /refreshExternalSource/);
// 確かめの後: 編集を止めている間・離れた後・やめた時は戻り、選んでいる最中も戻り、もう一度読み直してから入口を見る
assert.match(mapUploadCode, /if \(confirm\.response === 1 \|\| rt\.unmounted \|\| documentEditsBlocked\.value\) return;\s*\}\s*if \(mapImageSources\.picking\.value \|\| progressBusy\(\)\) return;\s*if \(mapImageSources\.open\(\)\) \{\s*mapImagePickerVisible\.value = true;\s*return;\s*\}\s*if \(mapUploadBlocked\.value\) return;\s*await runLocalUpload\(\);\s*\};\s*$/);
assert.equal((mapUploadCode.match(/\bopen\(/g) ?? []).length, 2, 'two re-reads: the head and after the confirmation');
assert.equal((mapUploadCode.match(/if \(mapUploadBlocked\.value\) return;/g) ?? []).length, 2, 'two judgements of the entrance');
assert.ok(mapUploadCode.indexOf('documentEditsBlocked.value || progressBusy()) return;') < mapUploadCode.indexOf('open('), 'the edit stop comes before any re-read');
// 選ぶ画面の「パソコンから」: 選んでいる最中は戻り、表を読み直してから入口を見て、手元の選択を始める。編集を止める番人は、手元の選択の側が持つ
assert.match(code(onPickLocal), /^const onPickLocal = \(\): void => \{\s*if \(mapImageSources\.picking\.value \|\| progressBusy\(\)\) return;\s*mapImageSources\.open\(\);\s*if \(mapUploadBlocked\.value\) return;\s*void runLocalUpload\(\);\s*\};\s*$/);
assert.doesNotMatch(onPickLocal, /documentEditsBlocked/);
// 選ぶ画面を閉じた時: 選んだ時には合成部品を閉じず（選択が走っている）、やめた時・手元を選んだ時にだけ閉じる
assert.match(code(onMapImagePickerClose), /mapImagePickerVisible\.value = false;\s*if \(!mapImageSources\.picking\.value\) mapImageSources\.close\(\);/);
assert.doesNotMatch(onMapImagePickerClose, /documentEditsBlocked/);
// 進み具合の画面の「閉じる」: 選んでいる間は、答えを捨ててから閉じる
assert.match(code(onProgressModalClose), /if \(mapImageSources\.picking\.value\) mapImageSources\.close\(\);\s*modalHide\(\);/);
assert.doesNotMatch(onProgressModalClose, /documentEditsBlocked/);
// 進み具合の画面の props と閉じる受け口。
// 選び元が応答しない時の文は、中断を待つ間の文よりも、取り込みの文よりも先に勝つ
assert.match(view, /:text="mapImageSources\.unresponsive\.value \? 'plugin_action\.unresponsive' : \(modalCancelWaiting \? 'mapedit\.import_interrupting' : modalText\)"/);
// 応答しない時には、中断は押せない（押せるのは「閉じる」だけ）
assert.match(view, /:cancel-enabled="modalCancelable && !modalCancelPending && !modalEnableClose && !mapImageSources\.unresponsive\.value"/);
assert.match(view, /:enable-close="modalEnableClose \|\| mapImageSources\.unresponsive\.value"/);
assert.match(view, /:close-label="mapImageSources\.unresponsive\.value \? t\('common\.close'\) : undefined"\s*@close="onProgressModalClose"/);
// 選び元が 0 になったら、選ぶ画面を閉じる
assert.match(view, /watch\(\(\) => mapImageSources\.sources\.value\.length === 0, \(none\) => \{\s*if \(none\) mapImagePickerVisible\.value = false;\s*\}\);/);
const confirmIndex = mapUpload.indexOf("mapedit.confirm_override_image");
const pickerOpenIndex = mapUpload.indexOf('mapImagePickerVisible.value = true');
assert.ok(confirmIndex >= 0 && pickerOpenIndex > confirmIndex, 'GCP confirmation must precede opening the picker');
assert.match(mapUpload, /await runLocalUpload\(\)/);

assert.ok(deliveryBranch >= 0, 'delivery result branch must exist');
for (const statement of [/^\s+mapData\.value\.width = arg\.width;\s*$/m, /^\s+mapData\.value\.height = arg\.height;\s*$/m, /^\s+delete mapData\.value\.url_;\s*$/m, /^\s+delete mapData\.value\.imageExtension;\s*$/m]) {
  assert.match(deliveryBranchSource, statement, `${statement} should occur in the delivery branch`);
}
assert.ok(localBranch > deliveryBranch, 'url result branch must follow delivery branch');
assert.match(localBranchSource, /^\s+delete mapData\.value\.delivery;\s*$/m, 'url branch must delete delivery');
assert.doesNotMatch(applyMapImageResult, /mapData\.value\.iiif\s*=/);
assert.doesNotMatch(applyMapImageResult, /modalHide\s*\(/, 'applyMapImageResult must leave the success modal for OK');
// 成功の文を先に出し、それから書く。書き始めた後の例外は、失敗の表示にしない（記録だけ）
assert.match(applyExternalPickCode, /mapImageSources\.close\(\);\s*modalFinish\('mapedit\.success_image_upload'\);\s*try \{[\s\S]*?await applyMapImageResult\(\{ delivery, width, height \}\);\s*\} catch \(error\) \{\s*console\.error\([^\n]*\);\s*\}\s*\};\s*$/);
const catchBlock = applyExternalPickCode.slice(applyExternalPickCode.lastIndexOf('} catch (error) {'));
assert.doesNotMatch(catchBlock, /modalFinish|modalHide|notifyOperation/, 'a failure after the write started is not shown as a failed selection');
assert.doesNotMatch(applyExternalPick, /mapedit\.error_image_upload|modalFinish\(outcome\.message\)/);
// 形の検査は合成部品が済ませている。画面は、検査をしない
assert.doesNotMatch(applyExternalPick, /deliveryForSource|Number\.isFinite|isAllowedDeliveryUrl/);
// 渡す組は、delivery・width・height の 3 つだけ。warnings は渡さず、プラグインの文で知らせるのは 1 か所
assert.match(applyExternalPickCode, /await applyMapImageResult\(\{ delivery, width, height \}\);/);
assert.equal((applyExternalPickCode.match(/type: 'info'/g) ?? []).length, 1, 'the warnings are shown in one place');
assert.match(applyExternalPickCode, /if \(warnings\.length > 0\) \{\s*notifyOperation\(\{ type: 'info', message: warnings\[0\], detail: warnings\.slice\(1\)\.join\('\\n'\) \}\);\s*\}/);
// delivery の枝は手入力のタイル URL も消し、warnings は決まった文言で 1 回だけ知らせる
assert.match(deliveryBranchSource, /^\s+delete mapData\.value\.url;\s*$/m);
assert.match(deliveryBranchSource, /notifyOperation\(\{ type: 'info', message: t\('mapedit\.picker\.thumbnail_unavailable'\) \}\)/);
assert.doesNotMatch(applyMapImageResult, /warnings\.join/);
assert.doesNotMatch(applyExternalPick, /mapData\.value\.iiif\s*=/);
// url の枝も幅と高さを書く（枝は delivery の枝の後の else から始まる）
const urlElseBranchSource = applyMapImageResult.slice(deliveryBranchEnd, applyMapImageResult.indexOf('commitHistorySnapshot()'));
assert.match(urlElseBranchSource, /^\s+mapData\.value\.width = arg\.width;\s*$/m);
assert.match(urlElseBranchSource, /^\s+mapData\.value\.height = arg\.height;\s*$/m);
// 外部の画像源の呼び出しと、err のときは地図を書かずに抜けること（Review Focus 1）
// 選び元の呼び出しは合成部品を通す（画面が呼ぶのは pick(id) だけ。地図の uid は、画面が関数で渡す）
assert.match(applyExternalPickCode, /const outcome = await mapImageSources\.pick\(id\);/);
// 入口の番人: 最初の文は編集を止めている間の戻り、その次が選んでいる最中・選び元が無い時の戻り。進み具合の画面を出すのは、その後
assert.match(applyExternalPickCode, /^const applyExternalPick = async \(id: string\): Promise<void> => \{\s*if \(rt\.unmounted \|\| documentEditsBlocked\.value\) return;\s*if \(progressBusy\(\)\) return;\s*if \(mapImageSources\.picking\.value \|\| !mapImageSources\.selected\.value\) return;\s*const target = mapUid\.value \|\| newMapUid;\s*modalShow\('mapedit\.image_uploading'\);\s*const outcome = /);
// 答えが届いた後の見直しの順: 編集を止めている間（知らせない）→ 捨てた答え → 呼んだ時の地図との比べ → 取りやめ → 失敗 → 書く
const afterPick = applyExternalPickCode.slice(applyExternalPickCode.indexOf('await mapImageSources.pick(id)'));
const marks = [
  /if \(rt\.unmounted \|\| documentEditsBlocked\.value\) \{\s*mapImageSources\.close\(\);\s*modalHide\(\);\s*return;\s*\}/,
  /if \(outcome\.kind === 'dropped'\) \{\s*modalHide\(\);\s*return;\s*\}/,
  /if \(\(mapUid\.value \|\| newMapUid\) !== target\) \{\s*mapImageSources\.close\(\);\s*modalHide\(\);\s*notifyOperation\(\{ type: 'error', message: t\('plugin_source\.pick_failed'\) \}\);\s*return;\s*\}/,
  /if \(outcome\.kind === 'gone'\) \{\s*modalHide\(\);\s*notifyOperation\(\{ type: 'error', message: t\('plugin_source\.pick_withdrawn'\) \}\);\s*return;\s*\}/,
  /if \(outcome\.kind === 'failed'\) \{\s*mapImageSources\.close\(\);\s*modalHide\(\);\s*notifyOperation\(\{ type: 'error', message: outcome\.message \}\);\s*return;\s*\}/,
  /applyMapImageResult\(/,
];
let position = -1;
for (const mark of marks) {
  const found = afterPick.search(mark);
  assert.ok(found > position, `${mark} must come in this order after the pick`);
  position = found;
}
// 編集を止めている間の塊は、知らせを持たない（採用・保存・履歴の途中は、選び元が無くなった知らせも出さない）
assert.doesNotMatch(afterPick.match(marks[0])[0], /notifyOperation/);
const runLocalUpload = extract(view, 'const runLocalUpload = async', 'const applyExternalPick = async', 'runLocalUpload');
assert.match(runLocalUpload, /modalFinish\('mapedit\.success_image_upload'\);\s*await applyMapImageResult\(arg\);\s*\} finally \{\s*unsubscribe\(\);/);
// 選ぶ画面の配線
assert.match(view, /<MapImagePicker\s+v-if="mapImagePickerVisible"\s+:visible="mapImagePickerVisible"\s+:sources="mapImageSources"\s+@local="onPickLocal"\s+@external="applyExternalPick"\s+@close="onMapImagePickerClose"\s*\/>/);
// 手元の選択は、編集を止めている間に始めない。番人は 3 つで、関数は変えない
assert.equal((runLocalUpload.match(/documentEditsBlocked\.value/g) ?? []).length, 3);
assert.match(code(runLocalUpload), /^const runLocalUpload = async \(\): Promise<void> => \{\s*if \(rt\.unmounted \|\| documentEditsBlocked\.value \|\| progressBusy\(\)\) return;/);
assert.match(runLocalUpload, /if \(confirmLong\.response === 1 \|\| rt\.unmounted \|\| documentEditsBlocked\.value\) \{\s*modalHide\(\);\s*return;\s*\}/);
assert.match(runLocalUpload, /arg = await invokeUpload\(true\);\s*\}\s*if \(rt\.unmounted \|\| documentEditsBlocked\.value\) \{\s*modalHide\(\);\s*return;\s*\}/);

const writeEnd = applyMapImageResult.indexOf('\n    // await を跨いで着地した編集', localBranch);
assert.ok(writeEnd > localBranch, 'both result branches must finish before history handling');
let prior = writeEnd;
for (const hook of ['commitHistorySnapshot()', 'loadMapTiles()', 'gcpsToMarkers()', 'updateTin()']) {
  const index = applyMapImageResult.indexOf(hook, prior);
  assert.ok(index > prior, `${hook} must occur after result branches and in sequence`);
  prior = index;
}
// 選ぶ画面が出ている間は、保存・元に戻すのキーを止める（2 か所で同じ条件）
assert.equal((view.match(/poiRefEditor\.value\?\.pickerOpen \|\| mapImagePickerVisible\.value\) return;/g) ?? []).length, 2, 'both global undo/save handlers must match picker visibility');
assert.match(view, /v-if="mapImagePickerVisible"/);

assert.match(browser, /v-else-if="next"[\s\S]*?mapedit\.picker\.load_more/);
assert.match(browser, /item\.publishable === false[\s\S]*?mapedit\.picker\.not_publishable/);
assert.match(browser, /v-if="truncated"[\s\S]*?t\("mapedit\.picker\.truncated"\)/);
assert.match(pickExternal, /^function pickExternal\(id: string\): void \{\s*if \(picked\) return;[\s\S]*?picked = true;[\s\S]*?^\s+emit\("external", id\);\s*$/m);
assert.match(pickLocal, /^function pickLocal\(\): void \{\s*if \(picked\) return;[\s\S]*?picked = true;[\s\S]*?^\s+emit\("local"\);\s*$/m);
assert.match(picker, /useModalDialog\(\{ root: dialogRoot, open: \(\) => props\.visible, onEscape: onClose \}\)/);
assert.match(picker, /function onClose\(\): void \{\s*closeOnce\(\);/);
assert.match(browser, /items\.value = options\.append \? \[\.\.\.items\.value, \.\.\.result\.items\] : result\.items/);
assert.match(browser, /catch \{[\s\S]*?error\.value = props\.loadFailedMessage/);
assert.match(picker, /:load-failed-message="t\('mapedit\.picker\.load_failed'\)"/);
assert.doesNotMatch(browser, /catch \{[\s\S]{0,120}items\.value = \[\]/, 'append failures must retain current items');
assert.match(picker, /watch\([\s\S]*?\(\) => props\.visible[\s\S]*?if \(!visible\) return/);
assert.doesNotMatch(pickerVisibilityWatch, /loadItems\(/, 'opening must not load until the external tab opens');

assert.equal(packageJson.scripts['smoke:map-upload-delivery'], 'node scripts/map-upload-delivery-smoke.mjs');
console.log('map-upload-delivery smoke: ok');
