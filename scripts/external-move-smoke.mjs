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
const composable = read('src/composables/useExternalMove.ts');
const mapEdit = read('src/views/MapEdit.vue');
const assetList = read('src/views/AssetList.vue');
const assetMasterList = read('src/components/assets/AssetMasterList.vue');
const masterRow = read('src/components/resource-list/ResourceMasterRow.vue');
const actionMenu = read('src/components/resource-list/ResourceActionMenu.vue');
const assetPicker = read('src/components/AssetPicker.vue');
const iiifDialog = read('src/components/mapedit/IiifImportDialog.vue');
const pickerDialog = read('src/components/ExternalItemPickerDialog.vue');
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
assert.match(run, /if \(!moved\) \{\s*notifyOperation\(\{ type: "error", message: failure \}\);\s*return false;\s*\}\s*await onDone\(\);/, 'err must not run onDone (no map/list rewrite)');

// --- 地図の編集の画面 ---
assert.match(mapEdit, /const mapMove = useExternalMove\(\(\) => window\.mapupload\?\.moveTarget\);/);
assert.match(mapEdit, /const queryMapMove = \(\) => mapMove\.query\(mapUid\.value \? \[mapUid\.value\] : \[\]\);/, 'saved maps only, one uid');
assert.match(mapEdit, /const mapMoveVisible = computed\(\(\) => !!mapUid\.value && mapMove\.canMove\(mapUid\.value\)\);/);
assert.match(mapEdit, /const mapMoveBlocked = computed\(\(\) => isDirty\.value \|\| saving\.value \|\| mapMove\.moving\.value\);/, 'unsaved changes block the move');
const mapMoveTemplate = extract(mapEdit, '<div v-if="mapMoveVisible && mapMove.target.value"', '</div>', 'map move button');
assert.match(mapMoveTemplate, /data-testid="map-move-external"[\s\S]*?@click="runMapMove"[\s\S]*?:disabled="mapMoveBlocked">\{\{ mapMove\.target\.value\.label \}\}<\/button>/);
assert.match(mapMoveTemplate, /<ContextHelp\s+v-if="isDirty"[\s\S]*?:text="t\('move_external\.save_first'\)"[\s\S]*?:ariaLabel="t\('editor_ui\.unavailable_reason', \{ name: mapMove\.target\.value\.label \}\)"/);
const runMapMove = extract(mapEdit, 'const runMapMove = async', 'const discardRestoredDraft', 'runMapMove');
assert.match(runMapMove, /if \(!uid \|\| mapMoveBlocked\.value \|\| !mapMove\.canMove\(uid\)\) return;/);
assert.match(runMapMove, /await mapMove\.run\(uid, async \(\) => \{\s*await reloadFromStore\(\);\s*\}\);/, 'reload the map the same way as reopening it, only on success');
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
assert.match(assetList, /const moveAction = computed\(\(\) => \{\s*const target = assetMove\.target\.value;\s*return target \? \{ label: target\.label, movable: assetMove\.movable\.value \} : null;/, 'no port → no action');
const moveAsset = extract(assetList, 'async function moveAsset', '\n}\n', 'moveAsset');
assert.match(moveAsset, /if \(effectiveDraftUids\.value\.has\(row\.uid\)\) return;/, 'unsaved changes block the move');
assert.match(moveAsset, /await assetMove\.run\(row\.uid, async \(\) => \{\s*await masterList\.value\?\.reload\(\);/);
assert.match(assetList, /<ProgressModal\s+:visible="assetMove\.moving\.value"/);
const moveActionsOf = extract(assetMasterList, 'function moveActionsOf', '\n}\n', 'moveActionsOf');
assert.match(moveActionsOf, /if \(!move \|\| move\.movable\[asset\.uid\] !== true\) return \[\];/);
assert.match(moveActionsOf, /enabled: !hasDraft,\s*reasonKey: hasDraft \? "move_external\.save_first" : undefined,/);
assert.match(assetMasterList, /if \(key === "move-external"\) emit\("move", asset\);/);
assert.match(masterRow, /extraActions: \(\) => \[\]/, 'rows have no extra action by default');
assert.match(actionMenu, /\{\{ action\.label \?\? t\(action\.labelKey\) \}\}/);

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
assert.match(assetPickExternal, /const result = await source\.pick\(id\);/);
assert.match(assetPickExternal, /if \("err" in result\) \{[\s\S]*?return;\s*\}/);
assert.match(assetPickExternal, /pickAsset\(result\.uid\);/);
assert.match(iiifDialog, /const readExternalSource = \(\): IiifImportExternalSource \| undefined => window\.iiifImport\?\.externalSource;/);
assert.match(iiifDialog, /<button\s+v-if="externalSource"[\s\S]*?data-testid="iiif-import-external"[\s\S]*?>\{\{ externalSource\.label \}\}<\/button>/, 'no port → no button');
assert.match(iiifDialog, /<ExternalItemPickerDialog\s+v-if="externalPickerVisible && externalSource"/);
const iiifPick = extract(iiifDialog, 'async function applyExternalPick', 'onMounted(', 'IiifImportDialog applyExternalPick');
assert.match(iiifPick, /if \('err' in result\) \{[\s\S]*?return;\s*\}/);
assert.match(iiifPick, /url\.value = pickedUrl;\s*await inspect\(\);/, 'the picked URL goes into the field and the existing inspect runs');

// --- 文言（11 言語）と登録 ---
const locales = fs.readdirSync(path.join(root, 'public/locales'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
assert.equal(locales.length, 11);
for (const locale of locales) {
  const tr = JSON.parse(read(`public/locales/${locale}/translation.json`));
  for (const key of ['save_first', 'progress', 'done', 'failed']) {
    assert.equal(typeof tr.move_external?.[key], 'string', `${locale} is missing move_external.${key}`);
  }
  assert.match(tr.move_external.done, /\{\{label\}\}/, `${locale} move_external.done must interpolate {{label}}`);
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
import { useExternalMove } from ${JSON.stringify(path.join(root, 'src/composables/useExternalMove.ts'))};
import { useOperationNotice } from ${JSON.stringify(path.join(root, 'src/composables/useOperationNotice.ts'))};

const notices = useOperationNotice().operationNotices;
let dialogAnswer: number | Error = 0;
let dialogCalls = 0;
(globalThis as any).window = {
  dialog: {
    async showMessageBox(options: any) {
      dialogCalls += 1;
      assert.equal(options.message, "host confirm");
      assert.deepEqual(options.buttons, ["host label", "common.cancel"]);
      if (dialogAnswer instanceof Error) throw dialogAnswer;
      return { response: dialogAnswer };
    },
  },
};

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

// 確かめを出せない: 壊さない側（やめる）
dialogAnswer = new Error("no dialog");
assert.equal(await move.run("a", async () => { throw new Error("must not run"); }), false);
assert.deepEqual(moveCalls, []);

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
