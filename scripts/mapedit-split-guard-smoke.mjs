// 地図の編集画面（src/views/MapEdit.vue）を分けていく間、画面の外から見える物が変わらないことの見張り。
//
//   - 試験用の口（window.testDebug）の鍵の集合: e2e が使う。鍵を足す・消す・替えるときは、この表も同じ変更で直す
//   - template の data-testid の並び（出現の数つき）: 置き場が MapEdit.vue から mapedit/ の子へ替わっても同じ
//   - MapEdit.vue の行数の上限: 役を切り出すたびに下げる。増やさない
//   - 履歴の入口の数: 操作の終わり（documentEdited）・非同期に着地した編集の確定（commitHistorySnapshot）・
//     履歴の抑止の区間（withoutHistory・withoutHistoryAsync）。束（MapEdit.vue と mapedit/）の中で数える
//   - 束の読み出しと、移した行を確かめる道具（check-moved-lines）の自己確認
//
// 数える先は、MapEdit.vue と src/views/mapedit/ の全ファイルをつないだ束（scripts/lib/mapedit-bundle.mjs）。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { MAPEDIT_VIEW, functionSource, readMapEditBundle } from './lib/mapedit-bundle.mjs';
import { compareMoved, lastImportLine, parseDiff } from './mapedit-split/check-moved-lines.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// MapEdit.vue の行数の上限（改行の数）。役を切り出したら下げる。
const MAX_MAPEDIT_LINES = 7620;

const EXPECTED_TEST_DEBUG_KEYS = [
  'addMarkerOnEdge',
  'adoptCrsEstimation',
  'adoptionInProgress',
  'alignPhase',
  'baseMapFilterRegion',
  'basemapAlignDebug',
  'changeUiLanguage',
  'collapsedTriangleMarks',
  'createCrsPreviewRasterSource',
  'crsAdoptionDiagnostic',
  'crsPanelCancelCount',
  'currentEditingLayer',
  'documentEdited',
  'edges',
  'editGeneration',
  'editingID',
  'estimateHomeFromGcps',
  'gcpFills',
  'gcps',
  'handleGcpEditCommand',
  'historyDebug',
  'historyJournal',
  'historyJournalClear',
  'historyMark',
  'historyScopeState',
  'historySnapshot',
  'homePosition',
  'illstMapInfo',
  'importMap',
  'isDirty',
  'layerBuildOptions',
  'layerIds',
  'layerLoadDiagnostics',
  'layerTransformIntents',
  'loadMapTiles',
  'mapData',
  'mercMapInfo',
  'mercZoom',
  'multiSelectedGcps',
  'newlyAddEdge',
  'refreshBaseMapLayers',
  'saveMapAfterConfirm',
  'seedBaseMapShifts',
  'selectedGcpIndices',
  'setHistoryScopeEnabled',
  'showHomePosition',
  'strictErrorHighlights',
  'sub_maps',
  'tileSourceDebug',
  'tinDiagnostics',
  'tinObjects',
];

// template の中の data-testid="…"（動的な :data-testid="…" は先頭に : を付ける）。出現ごとに 1 つ、並べ替えて持つ。
const EXPECTED_TEST_IDS = [
  ':`map-remove-basemap-${item.mapID}`',
  ':`map-selected-basemap-${item.mapID}`',
  ':`merc-generate-reason-${mercGenerateBlockReason}`',
  'base-map-google-failed',
  'base-map-google-key-missing',
  'gcp-error-counter',
  'gcp-error-next',
  'gcp-error-status',
  'gcp-status-bar',
  'iiif-recopy-error',
  'iiif-recopy-failed-help',
  'map-attr',
  'map-base-map-selector',
  'map-crs-diagnostics',
  'map-edit-crs-current',
  'map-edit-estimate-crs',
  'map-edit-estimate-crs-help',
  'map-edit-estimate-home',
  'map-edit-estimate-home',
  'map-edit-gcp-csv-current',
  'map-edit-gcp-csv-pick',
  'map-edit-set-home-illst',
  'map-edit-set-home-merc',
  'map-error-band-icon',
  'map-error-mode-auto',
  'map-error-mode-loose',
  'map-error-mode-strict',
  'map-export-format',
  'map-export-format-mbtiles',
  'map-export-format-mbtiles-help',
  'map-export-format-zip',
  'map-export-mbtiles',
  'map-export-mbtiles-fix-attribution',
  'map-export-mbtiles-loading',
  'map-export-mbtiles-make-tiles',
  'map-export-mbtiles-no-attribution',
  'map-export-mbtiles-no-tiles',
  'map-export-mbtiles-remake-tiles',
  'map-export-mbtiles-source',
  'map-export-mbtiles-source-name',
  'map-export-mbtiles-stale',
  'map-export-mbtiles-tiles-problem',
  'map-export-option-json',
  'map-export-option-originals',
  'map-export-option-originals-help',
  'map-export-option-originals-warning',
  'map-export-option-tiles',
  'map-export-option-tiles-help',
  'map-export-options',
  'map-export-options-cancel',
  'map-export-options-confirm',
  'map-export-options-none-selected',
  'map-function-select',
  'map-gcp-selection',
  'map-image-extension',
  'map-image-height',
  'map-image-size-iiif-help',
  'map-image-width',
  'map-label',
  'map-layer-select',
  'map-merc-tab-pane',
  'map-outline-band-icon',
  'map-overlay-tools-illst',
  'map-overlay-tools-merc',
  'map-pending-gcp-guide-illst',
  'map-pending-gcp-guide-merc',
  'map-pois-tab-pane',
  'map-reference',
  'map-replaceable-check',
  'map-replaceable-check-button',
  'map-replaceable-close',
  'map-replaceable-failed',
  'map-replaceable-item',
  'map-replaceable-result',
  'map-replaceable-select',
  'map-supplement-info',
  'map-supplement-list',
  'map-supplement-list-summary',
  'map-supplement-promote',
  'map-supplement-tip-illst',
  'map-supplement-tip-merc',
  'map-supplement-toggle',
  'map-tile-url',
  'map-tile-url-iiif',
  'map-tile-url-iiif-reason',
  'map-title',
  'map-upload-image',
  'map-upload-image-iiif-reason',
  'map-viewpoint-mode',
  'mapedit-align-phase-button',
  'mapedit-align-second-button',
  'mapedit-align-shift-x',
  'mapedit-align-shift-y',
  'mapedit-map-gcp-license-note-div',
  'mapedit-map-gcp-license-note-input',
  'mapedit-map-image-license-note-div',
  'mapedit-map-image-license-note-input',
  'merc-generate-button',
  'plugin-action',
  'plugin-action-reason',
  'reference-toggle',
  'supplement-band-icon',
  'thumbnail-derive-52',
  'thumbnail-pending-note',
  'thumbnail-replace-512',
  'thumbnail-replace-52',
  'viewpoint-mode-band-icon',
];

const EXPECTED_HISTORY_ENTRANCES = {
  documentEdited: 18,
  commitHistorySnapshot: 7,
  withoutHistory: 14,
};

const bundle = readMapEditBundle();

// ---- 1. MapEdit.vue の行数 ----
{
  const lines = readFileSync(path.join(projectRoot, MAPEDIT_VIEW), 'utf8').split('\n').length - 1;
  assert.ok(
    lines <= MAX_MAPEDIT_LINES,
    `MapEdit.vue が ${lines} 行ある（上限 ${MAX_MAPEDIT_LINES}）。行を増やさず、役を src/views/mapedit/ へ切り出す`,
  );
  console.log(`ok: MapEdit.vue の行数 ${lines} ≦ ${MAX_MAPEDIT_LINES}`);
}

// ---- 2. 試験用の口の鍵 ----
{
  const sourceFile = ts.createSourceFile('bundle.ts', bundle.script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found = [];
  const visit = (node) => {
    if (
      ts.isBinaryExpression(node)
      && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && /\btestDebug$/.test(node.left.getText(sourceFile))
      && ts.isObjectLiteralExpression(node.right)
    ) {
      found.push(node.right.properties.map((property) => property.name?.getText(sourceFile)));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  assert.equal(found.length, 1, 'window.testDebug への代入が 1 か所ある');
  assert.deepEqual([...found[0]].sort(), EXPECTED_TEST_DEBUG_KEYS, 'window.testDebug の鍵の集合が変わっていない（e2e が使う）');
  console.log(`ok: window.testDebug の鍵 ${found[0].length} 個が同じ`);
}

// ---- 3. data-testid ----
{
  const ids = [...bundle.template.matchAll(/(:?)data-testid="([^"]*)"/g)].map((match) => match[1] + match[2]).sort();
  assert.deepEqual(ids, EXPECTED_TEST_IDS, 'template の data-testid の並び（出現の数つき）が変わっていない');
  console.log(`ok: data-testid ${ids.length} 個が同じ`);
}

// ---- 4. 履歴の入口の数 ----
{
  const count = (pattern) => [...bundle.script.matchAll(pattern)].length;
  const actual = {
    documentEdited: count(/\bdocumentEdited\(\)/g),
    commitHistorySnapshot: count(/\bcommitHistorySnapshot\(/g),
    withoutHistory: count(/\bwithoutHistory(?:Async)?\(/g),
  };
  assert.deepEqual(actual, EXPECTED_HISTORY_ENTRANCES, '履歴の入口の数（束の中）が変わっていない');
  console.log(`ok: 履歴の入口 documentEdited ${actual.documentEdited}・commitHistorySnapshot ${actual.commitHistorySnapshot}・抑止の区間 ${actual.withoutHistory}`);
}

// ---- 5. 束の読み出しの自己確認 ----
{
  const root = mkdtempSync(path.join(os.tmpdir(), 'mapedit-bundle-'));
  try {
    mkdirSync(path.join(root, 'src/views/mapedit/sub'), { recursive: true });
    const main = '<script setup lang="ts">\nconst a = 1;\n</script>\n\n<template>\n  <div>main</div>\n</template>\n\n<style scoped>\n.x { color: red; }\n</style>\n';
    writeFileSync(path.join(root, MAPEDIT_VIEW), main);
    const alone = readMapEditBundle(root);
    assert.equal(alone.text, main, 'mapedit/ が無い間、text は MapEdit.vue と 1 バイトも違わない');
    assert.equal(alone.template, '\n<template>\n  <div>main</div>\n</template>');
    assert.deepEqual(alone.files, [MAPEDIT_VIEW]);

    writeFileSync(path.join(root, 'src/views/mapedit/useB.ts'), 'export const b = 2;\n');
    writeFileSync(path.join(root, 'src/views/mapedit/sub/Tab.vue'), '<script setup lang="ts">\nconst c = 3;\n</script>\n\n<template>\n  <p>tab</p>\n</template>\n');
    writeFileSync(path.join(root, 'src/views/mapedit/useA.ts'), 'export const a2 = 1;\n');
    writeFileSync(path.join(root, 'src/views/mapedit/readme.md'), 'x');
    const merged = readMapEditBundle(root);
    assert.deepEqual(
      merged.files,
      [MAPEDIT_VIEW, 'src/views/mapedit/sub/Tab.vue', 'src/views/mapedit/useA.ts', 'src/views/mapedit/useB.ts'],
      'MapEdit.vue が先頭・残りは道の辞書順・.vue と .ts だけ',
    );
    assert.ok(merged.text.startsWith(main), 'text の先頭は MapEdit.vue');
    assert.ok(merged.text.includes('export const b = 2;') && merged.text.includes('<p>tab</p>'));
    assert.ok(merged.template.includes('<div>main</div>') && merged.template.includes('<p>tab</p>'));
    assert.ok(!merged.template.includes('export const'), 'template に script は入らない');
    assert.ok(merged.script.includes('const a = 1;') && merged.script.includes('export const b = 2;') && merged.script.includes('const c = 3;'));
    assert.ok(!merged.script.includes('<div>'), 'script に template は入らない');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log('ok: 束の読み出し（順・template・script）');
}

// ---- 6. 移した行の確かめ（check-moved-lines）の自己確認 ----
{
  const removed = ['const a = 1;', '', '    if (x) {', '        run();', '    }', 'const b = 2;'];
  const target = ['import { ref } from "vue";', 'export function useX() {', '        const a = 1;', '', '            if (x) {', '                run();', '            }', '        const b = 2;', '        return { a, b };', '}'];
  const ok = compareMoved(removed, target);
  assert.equal(ok.moved, 5);
  assert.deepEqual(ok.lost, []);
  assert.deepEqual(ok.glue, ['import { ref } from "vue";', 'export function useX() {', 'return { a, b };', '}']);

  const changed = compareMoved(removed, target.map((line) => line.replace('run();', 'run(1);')));
  assert.deepEqual(changed.lost, ['run();'], '1 字でも変えた行は、移っていない行として出る');

  const swapped = compareMoved(['const a = 1;', 'const b = 2;'], ['const b = 2;', 'const a = 1;']);
  assert.equal(swapped.lost.length + swapped.glue.length, 2, '順が入れ替わった行は、移っていない行として出る');

  const parsed = parseDiff('--- a/x\n+++ b/x\n@@ -1,2 +1,1 @@\n-old one\n-old two\n+new one\n');
  assert.deepEqual(parsed, { removed: ['old one', 'old two'], added: ['new one'], importRemoved: [] });
  assert.equal(lastImportLine("import a from 'a';\nimport {\n  b,\n} from 'b';\nconst x = 1;\n"), 4);
  const withImports = parseDiff('@@ -2,2 +2,0 @@\n-  b,\n-} from \'b\';\n@@ -9 +7,0 @@\n-const x = 1;\n', 4);
  assert.deepEqual(withImports.importRemoved, ['  b,', "} from 'b';"]);
  assert.deepEqual(withImports.removed, ['const x = 1;']);
  console.log('ok: check-moved-lines の突き合わせ');
}

// ---- 7. 関数の切り出し（functionSource）の自己確認 ----
{
  const text = [
    'const top = async (): Promise<boolean> => {',
    "    return '}' + `${ { a: 1 }.a }}`; // }",
    '};',
    'export function useX() {',
    '    const inner = (a: { b: number }) => {',
    '        if (a.b) { return 1; }',
    '        return 2;',
    '    };',
    '    function decl(x: number): number {',
    '        return x;',
    '    }',
    '    const after = 1;',
    '}',
  ].join('\n');
  assert.equal(functionSource(text, 'top').split('\n').length, 3, '字下げの無い矢印関数');
  assert.equal(functionSource(text, 'inner').split('\n').length, 4, '字下げのある矢印関数は、その関数の中だけ（後ろへ伸びない）');
  assert.ok(!functionSource(text, 'inner').includes('after'));
  assert.equal(functionSource(text, 'decl').split('\n').length, 3, 'function 宣言');
  assert.throws(() => functionSource(text, 'missing'), /定義されていない/, '見つからなければ落ちる（空のまま通らない）');
  console.log('ok: functionSource（字下げ・文字列の中の括弧・宣言の形・見つからないとき）');
}
