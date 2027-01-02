// 窓（モーダル）のキーボード操作の共通の部品（src/composables/useModalDialog.ts）の smoke。
//
// アプリの窓はすべてこの部品を使い、窓ごとに Esc・Tab・フォーカスの処理を持たない。
// ・src の中の窓（role="dialog" か、.modal の根か、IIIF の取り込みの根）が、下の表にすべて載っている
// ・表の窓は、すべて部品を使い、window / document の keydown を自分では受けない
// ・Esc の動き（閉じる／閉じない）が表のとおりに書かれている
// ・部品が、フォーカス・Tab・Esc・裏を触れなくする・閉じたら戻る・窓の重なりを持つ
// 実際に開いて Tab・Esc を押す確かめは tests/e2e/modal-dialog-keyboard.spec.ts が同じ表で回す。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

/** 窓の表。escape: 'closes' = Esc で閉じる（呼び出しは onEscape）／ 'never' = 終わるまで Esc では閉じない（onEscape を渡さない） */
export const WINDOWS = [
  { file: 'src/components/ProgressModal.vue', escape: 'never' },
  { file: 'src/components/mapedit/GcpCsvImportDialog.vue', escape: 'closes' },
  { file: 'src/components/mapedit/ReferenceDataDialog.vue', escape: 'closes' },
  { file: 'src/components/mapedit/MercTileSetModal.vue', escape: 'closes' },
  { file: 'src/components/mapedit/IiifImportDialog.vue', escape: 'closes' },
  { file: 'src/components/AppImportDialog.vue', escape: 'closes' },
  { file: 'src/components/EnvelopeEditorModal.vue', escape: 'closes' },
  { file: 'src/components/HomePositionEditorModal.vue', escape: 'closes' },
  { file: 'src/components/MapImagePicker.vue', escape: 'closes' },
  { file: 'src/components/ExternalItemPickerDialog.vue', escape: 'closes' },
  { file: 'src/components/AssetPicker.vue', escape: 'closes' },
  { file: 'src/components/PoiMergeImportDialog.vue', escape: 'closes' },
  { file: 'src/components/editor-ui/ExportKeyPromptModal.vue', escape: 'closes' },
  // エクスポートの中身の選択（画面の中に書かれている 3 つ）
  { file: 'src/views/MapEdit.vue', escape: 'closes', calls: 1 },
  { file: 'src/views/AppEdit.vue', escape: 'closes', calls: 1 },
  { file: 'src/views/PoiEdit.vue', escape: 'closes', calls: 1 },
];
const TABLE_FILES = new Set(WINDOWS.map((entry) => entry.file));

// ---- 1. src の窓が、表にすべて載っている ----
function* vueFiles(dir) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* vueFiles(rel);
    else if (entry.name.endsWith('.vue')) yield rel;
  }
}
const WINDOW_ROOT = /role="dialog"|class="modal show d-block|class="modal d-block|class="iiif-import-backdrop/;
const found = [...vueFiles('src')].filter((file) => WINDOW_ROOT.test(read(file)));
for (const file of found) assert.ok(TABLE_FILES.has(file), `${file} has a window but is missing from the table (add it, and to the e2e table)`);
for (const file of TABLE_FILES) assert.ok(found.includes(file), `${file} is in the table but has no window root`);

// ---- 2. 表の窓は、すべて部品を使う ----
const composable = read('src/composables/useModalDialog.ts');
for (const entry of WINDOWS) {
  const source = read(entry.file);
  assert.match(source, /useModalDialog/, `${entry.file} uses useModalDialog`);
  const calls = source.match(/useModalDialog\(\{/g) ?? [];
  assert.equal(calls.length, entry.calls ?? 1, `${entry.file}: useModalDialog call count`);
  // 窓の部品（画面の中の 3 つの窓は、画面のほかの処理も持つので除く）は、Esc・Tab を自分では受けない
  if (!entry.file.startsWith('src/views/')) {
    assert.doesNotMatch(source, /key\s*===\s*['"](Escape|Tab)['"]/, `${entry.file} keeps no Esc / Tab handling of its own`);
    assert.doesNotMatch(source, /keyCode\s*===\s*27/, `${entry.file} keeps no Esc handling of its own`);
  }
  assert.doesNotMatch(source, /@keydown\.esc/, `${entry.file} keeps no Esc handler of its own`);
  assert.doesNotMatch(source, /function onDialogKeydown|function onDocumentKeydown\(event: KeyboardEvent\): void \{\s*const root = dialogRoot/, `${entry.file} keeps no Tab trap of its own`);
  const withEscape = (source.match(/useModalDialog\(\{[^\n]*onEscape/g) ?? []).length;
  if (entry.escape === 'never') {
    assert.equal(withEscape, 0, `${entry.file}: Esc does not close it (no onEscape)`);
  } else {
    assert.ok(withEscape >= 1 || /useModalDialog\(\{[\s\S]*?onEscape/.test(source), `${entry.file}: Esc closes it (onEscape)`);
  }
}

// ---- 3. 部品の中身 ----
assert.match(composable, /document\.addEventListener\('keydown', onKeydown\)/, 'one listener for all windows (bubbling: a part inside the window, such as a help popover, takes Esc first)');
assert.match(composable, /event\.key === 'Escape'/);
assert.match(composable, /event\.isComposing \|\| event\.keyCode === 229/, 'an Esc that cancels an IME composition does not close a window');
assert.match(composable, /event\.key !== 'Tab'/);
assert.match(composable, /setAttribute\('inert', ''\)/, 'the background is made inert');
assert.match(composable, /stack\[stack\.length - 1\]/, 'only the front window takes keys');
assert.match(composable, /restoreFocus\(entry\)/, 'focus returns to the element that opened the window');
assert.match(composable, /focusableHeading/, 'when that element is gone, focus goes to the nearest heading');
assert.match(composable, /export const modalDialogOpen/, 'screens can read whether a window is open');

// ---- 4. 進み具合の窓: 終わるまで「OK」を出さない・中断／OK へフォーカス ----
const progress = read('src/components/ProgressModal.vue');
assert.match(progress, /v-if="enableClose"[\s\S]*?data-testid="operation-progress-close"/, '「OK」 appears only when the work has finished');
assert.doesNotMatch(progress, /:disabled="!enableClose"/, 'no disabled primary button');
assert.match(progress, /initialFocus: \(\) => \(props\.cancelable && props\.cancelEnabled \? cancelButton\.value/, 'focus starts on 中断');
assert.match(progress, /watch\(\(\) => props\.enableClose/, 'focus moves to OK when it finishes');

// ---- 5. 進み具合の窓を使う入口は、二重に始めない ----
const mapEdit = read('src/views/MapEdit.vue');
assert.match(mapEdit, /const progressBusy = \(\): boolean => modalVisible\.value \|\| mapActions\.running\.value;/);
for (const entry of ['const mapUpload = async () => {', 'const runLocalUpload = async (): Promise<void> => {', 'const applyExternalPick = async', 'const onPickLocal = (): void => {', 'const importMap = async () => {', 'const exportMap = async () => {', 'async function generateMercTileSet', 'async function wmtsGenerate']) {
  const start = mapEdit.indexOf(entry);
  assert.ok(start >= 0, `${entry} exists`);
  assert.match(mapEdit.slice(start, start + 900), /progressBusy\(\)/, `${entry} stops at its head while a progress window is up`);
}
const appList = read('src/views/AppList.vue');
assert.match(appList.slice(appList.indexOf('async function onImportApp')), /importRun\.visible\) return;/);
assert.match(appList.slice(appList.indexOf('async function submitImport')), /^[\s\S]{0,200}importRun\.visible\) return;/);

console.log('modal-dialog smoke: ok');
