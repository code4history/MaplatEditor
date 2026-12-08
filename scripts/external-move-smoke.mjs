// ホストが差し出したときだけ出る 4 つの口（地図・アセットを外の置き場へ移す、アセットと IIIF の取り込みで
// 外の置き場から選ぶ）の smoke。
// Part 1: ソースの形（口が無いと何も出ない・canMove は表示中の行をまとめて 1 回・保存していない変更が
//         あると押せない・err で地図を書き換えない・選ぶ画面の部品は共通）を正規表現で固定する。
// Part 2: useExternalMove を vite で束ねて node で動かし、確かめ・進み具合・失敗の扱いを振る舞いで確かめる。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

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
const composable = read('src/composables/usePluginActions.ts');
const mapEdit = read('src/views/MapEdit.vue');
const assetList = read('src/views/AssetList.vue');
const assetMasterList = read('src/components/assets/AssetMasterList.vue');
const masterRow = read('src/components/resource-list/ResourceMasterRow.vue');
const actionMenu = read('src/components/resource-list/ResourceActionMenu.vue');
const assetPicker = read('src/components/AssetPicker.vue');
const iiifDialog = read('src/components/mapedit/IiifImportDialog.vue');
const pickerDialog = read('src/components/ExternalItemPickerDialog.vue');
const browser = read('src/components/ExternalItemBrowser.vue');
const mapImagePicker = read('src/components/MapImagePicker.vue');
const packageJson = JSON.parse(read('package.json'));

// --- 型: 4 つの口はどれも省略できる ---
assert.match(types, /export interface ExternalMoveTarget \{[\s\S]*?label: string;[\s\S]*?confirm: string;[\s\S]*?canMove\(uids: string\[\]\): Promise<Record<string, true \| string>>;[\s\S]*?move\(uid: string, onProgress: \(message: string\) => void\): Promise<\{ ok: true \} \| \{ err: string \}>;/);
assert.match(extract(types, 'export interface MapUploadAPI', '\n}', 'MapUploadAPI'), /moveTarget\?: ExternalMoveTarget;/);
const imageAssetsApi = extract(types, 'export interface ImageAssetsAPI', '\n}', 'ImageAssetsAPI');
assert.match(imageAssetsApi, /moveTarget\?: ExternalMoveTarget;/);
assert.match(imageAssetsApi, /externalSource\?: ImageAssetExternalSource;/);
assert.match(extract(types, 'export interface IiifImportAPI', '\n}', 'IiifImportAPI'), /externalSource\?: IiifImportExternalSource;/);
assert.match(types, /export interface ImageAssetExternalSource extends ExternalItemList \{[\s\S]*?pick\(id: string\): Promise<\{ uid: string \} \| \{ err: string \}>;/);
assert.match(types, /export interface IiifImportExternalSource extends ExternalItemList \{[\s\S]*?pick\(id: string\): Promise<\{ url: string \} \| \{ err: string \}>;/);
assert.match(types, /export interface ExternalItemList \{\s*list\(opts: \{ q\?: string; cursor\?: string \}\): Promise<\{ items: MapImageExternalItem\[\]; next\?: string; truncated\?: boolean \}>;/);

// --- composable: canMove を呼ぶのは query の 1 か所だけ（行ごとには呼ばない） ---
assert.equal((composable.match(/\.canMove\(/g) ?? []).length, 1, 'useExternalMove must call target.canMove in exactly one place');
assert.match(extract(composable, 'async function query', '\n  }\n', 'query'), /const answer = await current\.canMove\(unique\);/);
assert.match(composable, /if \(!current \|\| unique\.length === 0\) \{\s*movable\.value = \{\};\s*return;/, 'no port → no canMove call');
assert.match(composable, /return !!uid && !!target\.value && movable\.value\[uid\] === true;/, 'only true answers are movable');
for (const file of ['src/views/MapEdit.vue', 'src/views/AssetList.vue', 'src/components/assets/AssetMasterList.vue', 'src/components/resource-list/ResourceMasterRow.vue']) {
  assert.doesNotMatch(read(file), /\.canMove\(\s*\[/, `${file} must not call canMove per row (use useExternalMove.query)`);
}
const run = extract(composable, 'async function run', '\n  return {', 'run');
assert.match(run, /showMessageBox\(\{\s*type: "warning",\s*buttons: \[current\.label, t\("common\.cancel"\)\],\s*defaultId: 1,\s*cancelId: 1,\s*message: current\.confirm,/, 'confirmation is the native dialog with the host text');
assert.match(run, /if \(!moved\) \{\s*notifyOperation\(\{ type: "error", message: failure \}\);\s*return false;\s*\}\s*if \(disposed\) return true;\s*try \{\s*await onDone\(\);/, 'err must not run onDone (no map/list rewrite)');
// busy は確かめの前に立て、finally で下ろす（確かめの答えを待つ間の二度押しを止める）
assert.match(run, /if \(!current \|\| busy\.value \|\| !canMove\(uid\)\) return false;\s*busy\.value = true;\s*try \{/, 'busy must be raised before the confirmation');
assert.match(run, /\} finally \{\s*busy\.value = false;\s*\}\s*\}\s*$/, 'busy must be lowered in finally');

// --- 地図の編集の画面 ---
assert.match(mapEdit, /const mapMove = useExternalMove\(\(\) => window\.mapupload\?\.moveTarget\);/);
assert.match(mapEdit, /const queryMapMove = \(\) => mapMove\.query\(mapUid\.value \? \[mapUid\.value\] : \[\]\);/, 'saved maps only, one uid');
assert.match(mapEdit, /const mapMoveVisible = computed\(\(\) => !!mapUid\.value && mapMove\.canMove\(mapUid\.value\)\);/);
assert.match(mapEdit, /const mapMoveBlocked = computed\(\(\) => isDirty\.value \|\| saving\.value \|\| mapMove\.busy\.value\);/, 'unsaved changes and a pending confirmation block the move');
const mapMoveTemplate = extract(mapEdit, '<div v-if="mapMoveVisible && mapMove.target.value"', '</div>', 'map move button');
assert.match(mapMoveTemplate, /data-testid="map-move-external"[\s\S]*?@click="runMapMove"[\s\S]*?:disabled="mapMoveBlocked">\{\{ mapMove\.target\.value\.label \}\}<\/button>/);
assert.match(mapMoveTemplate, /<ContextHelp\s+v-if="isDirty"[\s\S]*?:text="t\('move_external\.save_first'\)"[\s\S]*?:ariaLabel="t\('editor_ui\.unavailable_reason', \{ name: mapMove\.target\.value\.label \}\)"/);
const runMapMove = extract(mapEdit, 'const runMapMove = async', 'const discardRestoredDraft', 'runMapMove');
assert.match(runMapMove, /if \(!uid \|\| mapMoveBlocked\.value \|\| !mapMove\.canMove\(uid\)\) return;/);
assert.match(runMapMove, /await mapMove\.run\(\s*uid,\s*async \(\) => \{\s*\/\/[^\n]*\n\s*if \(isUnmounted\) return;\s*\/\/[^\n]*\n\s*if \(!\(await reloadFromStore\(\)\)\) throw new Error\('reload after the move failed'\);/, 'reload the map the same way as reopening it, only on success and only while mounted; a failed reload is told');
assert.match(extract(mapEdit, 'const reloadFromStore = async', 'const runMapMove', 'reloadFromStore'), /tinResultUpdate\(\);\s*return true;\s*\} catch \(e\) \{\s*console\.error\([^)]*\);\s*return false;/, 'reloadFromStore tells whether it reloaded');
assert.match(runMapMove, /draftLifecycle\.rebase\(uid, revision\.value \?\? null\);/, 'the draft base follows the reloaded revision');
assert.match(runMapMove, /if \(mapUid\.value !== uid\) return t\('move_external\.failed'\);\s*return isDirty\.value \|\| saving\.value \? t\('move_external\.save_first'\) : true;/, 're-check unsaved changes after the confirmation');
// 保存の成功の後に、移せるかを聞き直す（同じ uid のままでも答えが変わる）
assert.match(extract(mapEdit, 'applySuccess: async (result) =>', 'reloadFromStore: async () =>', 'applySuccess'), /void queryMapMove\(\);\s*\},\s*$/, 'ask canMove again after a save');
assert.doesNotMatch(runMapMove, /mapData\.value/, 'runMapMove must not write map data itself');
const reloadFromStore = extract(mapEdit, 'const reloadFromStore = async', 'const runMapMove', 'reloadFromStore');
assert.match(reloadFromStore, /const delivery = deliveryForSource\(data\);\s*if \(delivery\) data\.delivery = delivery;\s*else delete data\.delivery;/);
assert.match(reloadFromStore, /if \(data\.url_ \|\| deliveryForSource\(data\)\) await loadMapTiles\(\);/);
assert.match(mapEdit, /const onExternalSourceOpportunity = \(\) => \{\s*refreshExternalSource\(\);\s*refreshMoveTarget\(\);\s*\};/, 'the port is re-read on focus/pointerover like externalSource');
assert.match(mapEdit, /onMounted\(async \(\) => \{\s*refreshExternalSource\(\);\s*refreshMoveTarget\(\);/);
assert.match(mapEdit, /<ProgressModal\s+:visible="mapMove\.moving\.value"\s+text="move_external\.progress"[\s\S]*?:progress-text="mapMove\.progressMessage\.value"\s+:enable-close="false"/);

// --- アセットの一覧 ---
assert.match(assetList, /const assetMove = useExternalMove\(\(\) => window\.imageAssets\?\.moveTarget\);/);
assert.match(assetList, /function queryAssetMove\(\): Promise<void> \{\s*return assetMove\.query\(items\.value\.map\(\(row\) => row\.uid\)\);\s*\}/, 'ask once for every visible row');
assert.match(extract(assetList, 'function onLoaded', '\n}\n', 'onLoaded'), /void queryAssetMove\(\);/);
assert.match(assetList, /const moveAction = computed\(\(\) => \{\s*const target = assetMove\.target\.value;\s*return target \? \{ label: target\.label, movable: assetMove\.movable\.value, busy: assetMove\.busy\.value \} : null;/, 'no port → no action');
const moveAsset = extract(assetList, 'async function moveAsset', '\n}\n', 'moveAsset');
assert.match(moveAsset, /if \(assetMove\.busy\.value \|\| effectiveDraftUids\.value\.has\(row\.uid\)\) return;/, 'unsaved changes block the move');
assert.match(moveAsset, /await assetMove\.run\(\s*row\.uid,\s*async \(\) => \{\s*\/\/[^\n]*\n\s*if \(isUnmounted\) return;\s*await masterList\.value\?\.reload\(\);/);
assert.match(moveAsset, /\(\) => \(effectiveDraftUids\.value\.has\(row\.uid\) \? t\("move_external\.save_first"\) : true\),/, 're-check drafts after the confirmation');
assert.match(assetList, /onBeforeUnmount\(\(\) => \{\s*isUnmounted = true;/);
assert.match(assetList, /<ProgressModal\s+:visible="assetMove\.moving\.value"/);
const moveActionsOf = extract(assetMasterList, 'function moveActionsOf', '\n}\n', 'moveActionsOf');
assert.match(moveActionsOf, /if \(!move \|\| move\.busy \|\| move\.movable\[asset\.uid\] !== true\) return \[\];/);
assert.match(moveActionsOf, /destructive: false,\s*enabled: !hasDraft,\s*reasonKey: hasDraft \? "move_external\.save_first" : undefined,/, 'moving is not painted as destructive; a draft row shows the reason');
// 押せない項目: 赤字にせず、理由は項目の右の ContextHelp（title は使わない。ui-grammar §2.1・§8 U4）
assert.match(actionMenu, /:class="\{ 'text-danger': action\.destructive && action\.enabled, disabled: !action\.enabled \}"/);
assert.doesNotMatch(actionMenu, /:title=/, 'the reason must not be a title');
assert.match(actionMenu, /<ContextHelp\s+v-if="!action\.enabled && action\.reasonKey"[\s\S]*?:text="t\(action\.reasonKey\)"\s+:ariaLabel="t\('editor_ui\.unavailable_reason', \{ name: actionLabel\(action\) \}\)"/);
assert.match(assetMasterList, /if \(key === "move-external"\) emit\("move", asset\);/);
assert.match(masterRow, /extraActions: \(\) => \[\]/, 'rows have no extra action by default');
assert.match(actionMenu, /return action\.label \?\? t\(action\.labelKey\);/);
assert.match(actionMenu, /\{\{ actionLabel\(action\) \}\}/);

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
  for (const key of ['save_first', 'progress', 'done', 'failed', 'reload_failed']) {
    assert.equal(typeof tr.move_external?.[key], 'string', `${locale} is missing move_external.${key}`);
  }
  assert.match(tr.move_external.done, /\{\{label\}\}/, `${locale} move_external.done must interpolate {{label}}`);
  assert.match(tr.move_external.reload_failed, /\{\{label\}\}/, `${locale} move_external.reload_failed must interpolate {{label}}`);
  for (const key of ['search_placeholder', 'load_failed', 'pick_failed']) {
    assert.equal(typeof tr.external_source?.[key], 'string', `${locale} is missing external_source.${key}`);
  }
}
assert.equal(packageJson.scripts['smoke:external-move'], 'node scripts/external-move-smoke.mjs');
console.log('external-move smoke Part 1 (source shape): ok');

// --- Part 2: useExternalMove の振る舞い ---
const workDir = await makeSmokeScratch('external-move-');
const stubFile = path.join(workDir, 'i18next-vue-stub.ts');
const entryFile = path.join(workDir, 'entry.ts');
await writeFile(stubFile, `export function useTranslation() { return { t: (key: string, params?: Record<string, unknown>) => params ? key + JSON.stringify(params) : key }; }\n`);
await writeFile(entryFile, `
import assert from "node:assert/strict";
import { effectScope } from "vue";
import { useExternalMove } from ${JSON.stringify(path.join(root, 'src/composables/usePluginActions.ts'))};
import { useOperationNotice } from ${JSON.stringify(path.join(root, 'src/composables/useOperationNotice.ts'))};

const notices = useOperationNotice().operationNotices;
let dialogAnswer: number | Error | Promise<number> = 0;
let dialogCalls = 0;
(globalThis as any).window = {
  dialog: {
    async showMessageBox(options: any) {
      dialogCalls += 1;
      assert.equal(options.message, "host confirm");
      assert.deepEqual(options.buttons, ["host label", "common.cancel"]);
      if (dialogAnswer instanceof Error) throw dialogAnswer;
      return { response: await dialogAnswer };
    },
  },
};
/** 答えを後から決める確かめ（ホストの確かめが待ち行列に積まれて、答えを保留している状態） */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

// 口が無い: 何も聞かず、何も出さない
let port: any = undefined;
const move = useExternalMove(() => port);
assert.equal(move.refresh(), false);
await move.query(["a"]);
assert.equal(move.canMove("a"), false);
assert.equal(await move.run("a", async () => { throw new Error("must not run"); }), false);
assert.equal(dialogCalls, 0);

// 口がある: 表示中の uid をまとめて 1 回だけ聞く（重複は除く）
const canMoveCalls: string[][] = [];
let moveImpl: (uid: string, onProgress: (m: string) => void) => Promise<any> = async () => ({ ok: true });
const moveCalls: string[] = [];
port = {
  label: "host label",
  confirm: "host confirm",
  async canMove(uids: string[]) { canMoveCalls.push(uids); return { a: true, b: "already moved" }; },
  async move(uid: string, onProgress: (m: string) => void) { moveCalls.push(uid); return moveImpl(uid, onProgress); },
};
assert.equal(move.refresh(), true);
await move.query(["a", "b", "a", ""]);
assert.deepEqual(canMoveCalls, [["a", "b"]]);
assert.equal(move.canMove("a"), true);
assert.equal(move.canMove("b"), false, "a reason string is not movable");

// 移せない行は確かめも出さない
assert.equal(await move.run("b", async () => {}), false);
assert.equal(dialogCalls, 0);

// 確かめで「やめる」: move を呼ばない
dialogAnswer = 1;
assert.equal(await move.run("a", async () => { throw new Error("must not run"); }), false);
assert.equal(dialogCalls, 1);
assert.deepEqual(moveCalls, []);

// 確かめを出せない: 壊さない側（やめる）を選び、出せなかったことを知らせる
dialogAnswer = new Error("no dialog");
assert.equal(await move.run("a", async () => { throw new Error("must not run"); }), false);
assert.deepEqual(moveCalls, []);
assert.deepEqual(notices.value.map((n) => [n.severity, n.message]), [["danger", "move_external.failed"]]);
assert.equal(move.busy.value, false, "busy is lowered when the confirmation fails");

// err: 呼び出し側の読み直し（地図・一覧の書き換え）をせず、err をそのまま知らせる
dialogAnswer = 0;
const seen: Array<{ moving: boolean; message: string }> = [];
moveImpl = async (_uid, onProgress) => {
  seen.push({ moving: move.moving.value, message: move.progressMessage.value });
  onProgress("step 1");
  seen.push({ moving: move.moving.value, message: move.progressMessage.value });
  return { err: "host failure" };
};
let doneCalls = 0;
assert.equal(await move.run("a", async () => { doneCalls += 1; }), false);
assert.equal(doneCalls, 0, "err must not reload");
assert.deepEqual(seen, [{ moving: true, message: "" }, { moving: true, message: "step 1" }], "progress is shown while moving");
assert.equal(move.moving.value, false, "progress closes after the move");
assert.deepEqual(notices.value.map((n) => [n.severity, n.message]), [["danger", "host failure"]]);

// 例外: 決まった文で知らせ、読み直さない
moveImpl = async () => { throw new Error("boom"); };
assert.equal(await move.run("a", async () => { doneCalls += 1; }), false);
assert.equal(doneCalls, 0);
assert.deepEqual(notices.value.map((n) => [n.severity, n.message]), [["danger", "move_external.failed"]]);

// 成功: 読み直しを 1 回し、成功を知らせる
moveImpl = async () => ({ ok: true });
assert.equal(await move.run("a", async () => { doneCalls += 1; }), true);
assert.equal(doneCalls, 1);
assert.equal(notices.value[0].severity, "success");

// 確かめの答えを保留したまま 2 回押す: 2 つ目は確かめも出さず、move は 1 回・onDone も 1 回
{
  const before = { dialog: dialogCalls, move: moveCalls.length, done: doneCalls };
  const pending = deferred<number>();
  dialogAnswer = pending.promise;
  const first = move.run("a", async () => { doneCalls += 1; });
  await tick();
  assert.equal(move.busy.value, true, "busy is raised while the confirmation is pending");
  assert.equal(await move.run("a", async () => { doneCalls += 1; }), false, "a second press while confirming does nothing");
  assert.equal(dialogCalls, before.dialog + 1, "the second press must not queue another confirmation");
  pending.resolve(0);
  assert.equal(await first, true);
  assert.equal(moveCalls.length, before.move + 1, "move runs once");
  assert.equal(doneCalls, before.done + 1, "onDone runs once");
  assert.equal(move.busy.value, false);
  dialogAnswer = 0;
}

// 確かめの間に保存していない変更ができた: 移さず、呼び出し側の理由を知らせる
{
  const before = moveCalls.length;
  assert.equal(await move.run("a", async () => { throw new Error("must not run"); }, () => "dirty now"), false);
  assert.equal(moveCalls.length, before, "move must not run when canProceed refuses");
  assert.deepEqual(notices.value.map((n) => [n.severity, n.message]), [["danger", "dirty now"]]);
}

// 確かめの間に口が入れ替わった: 前の口で移さない
{
  const before = moveCalls.length;
  const pending = deferred<number>();
  dialogAnswer = pending.promise;
  const run = move.run("a", async () => { throw new Error("must not run"); });
  await tick();
  const oldPort = port;
  port = { ...port };
  move.refresh();
  // 新しい口でも移せると答えが出そろっても、確かめを出した前の口では移さない
  await move.query(["a"]);
  assert.equal(move.canMove("a"), true);
  pending.resolve(0);
  assert.equal(await run, false);
  assert.equal(moveCalls.length, before, "a replaced port must not move");
  port = oldPort;
  move.refresh();
  await move.query(["a"]);
  dialogAnswer = 0;
}

// 同じ口のまま、確かめの間に canMove の答えが変わった: 移さない
{
  const before = moveCalls.length;
  let answer: Record<string, true | string> = { a: true };
  const changing = useExternalMove(() => changingPort as any);
  const changingPort = {
    label: "host label",
    confirm: "host confirm",
    async canMove() { return answer; },
    async move(uid: string) { moveCalls.push(uid); return { ok: true }; },
  };
  changing.refresh();
  await changing.query(["a"]);
  const pending = deferred<number>();
  dialogAnswer = pending.promise;
  const run = changing.run("a", async () => { throw new Error("must not run"); });
  await tick();
  answer = { a: "moved elsewhere" };
  await changing.query(["a"]);
  pending.resolve(0);
  assert.equal(await run, false);
  assert.equal(moveCalls.length, before, "a changed canMove answer must stop the move");
  dialogAnswer = 0;
}

// 確かめの間に画面が外れた: 移さない
{
  const before = moveCalls.length;
  const scope = effectScope();
  const scoped = scope.run(() => useExternalMove(() => port))!;
  scoped.refresh();
  await scoped.query(["a"]);
  const pending = deferred<number>();
  dialogAnswer = pending.promise;
  const run = scoped.run("a", async () => { throw new Error("must not run"); });
  await tick();
  scope.stop();
  pending.resolve(0);
  assert.equal(await run, false);
  assert.equal(moveCalls.length, before, "a screen gone during the confirmation must not move");
  dialogAnswer = 0;
}

// 画面が外れた後に読み直しが投げた: 読み直せなかったことも、離れた先には知らせない
{
  const scope = effectScope();
  const scoped = scope.run(() => useExternalMove(() => port))!;
  scoped.refresh();
  await scoped.query(["a"]);
  moveImpl = async () => ({ ok: true });
  useOperationNotice().clearOperationNotice();
  assert.equal(await scoped.run("a", async () => { scope.stop(); throw new Error("reload failed after leaving"); }), true);
  assert.deepEqual(notices.value, [], "reload_failed must not be told after the screen is gone");
}

// onDone が投げた: 移し終えているので true を返し、読み直せなかったことを知らせる
moveImpl = async () => ({ ok: true });
assert.equal(await move.run("a", async () => { throw new Error("reload failed"); }), true);
assert.deepEqual(notices.value.map((n) => [n.severity, n.message]), [["danger", 'move_external.reload_failed{"label":"host label"}']]);
assert.equal(move.busy.value, false);

// 古い canMove の答えは捨てる: 先に聞いた答えが後から届いても、後に聞いた答えを残す
{
  const slow = deferred<Record<string, true | string>>();
  let calls = 0;
  const stalePort = {
    label: "host label",
    confirm: "host confirm",
    canMove(_uids: string[]) { calls += 1; return calls === 1 ? slow.promise : Promise.resolve({ x: "not now" }); },
    async move() { return { ok: true }; },
  };
  const stale = useExternalMove(() => stalePort as any);
  stale.refresh();
  const firstQuery = stale.query(["x"]);
  await stale.query(["x"]);
  slow.resolve({ x: true });
  await firstQuery;
  assert.equal(stale.canMove("x"), false, "a stale canMove answer must be dropped");
}

// 移している間に画面が外れた: 読み直しも成功の知らせもしない。失敗の知らせは残す
{
  const scope = effectScope();
  const scoped = scope.run(() => useExternalMove(() => port))!;
  scoped.refresh();
  await scoped.query(["a"]);
  const moving = deferred<any>();
  moveImpl = () => moving.promise;
  let scopedDone = 0;
  const run = scoped.run("a", async () => { scopedDone += 1; });
  await tick();
  assert.equal(scoped.moving.value, true);
  useOperationNotice().clearOperationNotice();
  scope.stop();
  moving.resolve({ ok: true });
  assert.equal(await run, true);
  assert.equal(scopedDone, 0, "onDone must not run after the screen is gone");
  assert.deepEqual(notices.value, [], "success must not be carried to another screen");

  // 読み直しの最中に画面が外れた: 成功を知らせない
  const scope3 = effectScope();
  const scoped3 = scope3.run(() => useExternalMove(() => port))!;
  scoped3.refresh();
  await scoped3.query(["a"]);
  moveImpl = async () => ({ ok: true });
  useOperationNotice().clearOperationNotice();
  assert.equal(await scoped3.run("a", async () => { scope3.stop(); }), true);
  assert.deepEqual(notices.value, [], "success must not be told when the screen goes away while reloading");

  const scope2 = effectScope();
  const scoped2 = scope2.run(() => useExternalMove(() => port))!;
  scoped2.refresh();
  await scoped2.query(["a"]);
  const failing = deferred<any>();
  moveImpl = () => failing.promise;
  const run2 = scoped2.run("a", async () => { throw new Error("must not run"); });
  await tick();
  scope2.stop();
  failing.resolve({ err: "host failure after leaving" });
  assert.equal(await run2, false);
  assert.deepEqual(notices.value.map((n) => [n.severity, n.message]), [["danger", "host failure after leaving"]], "failure is still told");
  moveImpl = async () => ({ ok: true });
}

// 口の入れ替え: 前の答えを捨てる
port = { ...port };
assert.equal(move.refresh(), true);
assert.equal(move.canMove("a"), false);
console.log("external-move smoke Part 2 (useExternalMove behaviour): ok");
`);
await build({
  root: workDir,
  configFile: false,
  logLevel: 'error',
  resolve: { alias: { 'i18next-vue': stubFile } },
  build: {
    outDir: path.join(workDir, 'dist'),
    lib: { entry: entryFile, formats: ['es'], fileName: () => 'entry.mjs' },
    rollupOptions: { external: ['node:assert/strict'] },
    minify: false,
    emptyOutDir: true,
  },
});
await import(path.join(workDir, 'dist', 'entry.mjs'));
console.log('external-move smoke: ok');
