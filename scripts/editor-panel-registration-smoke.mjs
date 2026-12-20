// パネル（v2）の登録の検査と列挙の smoke。
// tests/fixtures/editor-panel-manifests.json の各行を独立に確かめ、
// 列挙（active のみ・畳んだ id の符号単位順・行内は宣言順・未知の置き場は空）を試す。
// 束ね方は plugin-registry-smoke と同じ（vite で束ねて node で動かす。Electron は起動しない）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (file) => JSON.stringify(path.join(root, 'src/plugins', file));

// ---------------------------------------------------------------------------
// 束ねる
// ---------------------------------------------------------------------------
const workDir = await makeSmokeScratch('editor-panel-registration-');

async function bundle(name, entrySource) {
  const entryFile = path.join(workDir, `${name}.entry.ts`);
  const outDir = path.join(workDir, `dist-${name}`);
  await writeFile(entryFile, entrySource);
  await build({
    root: workDir,
    configFile: false,
    logLevel: 'silent',
    build: {
      outDir,
      lib: { entry: entryFile, formats: ['es'], fileName: () => 'bundle.mjs' },
      minify: false,
      emptyOutDir: true,
    },
  });
  return path.join(outDir, 'bundle.mjs');
}

const allFile = await bundle(
  'all',
  [
    'registry.ts',
    'contributions.ts',
    'localize.ts',
    'limits.ts',
    'hostVersion.ts',
    'registrationChecks.ts',
    'jsonSchemaSubset.ts',
    'manifestSchema.ts',
  ]
    .map((file) => `export * from ${src(file)};`)
    .join('\n'),
);
const api = await import(pathToFileURL(allFile).href);

const fixtures = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/editor-panel-manifests.json'), 'utf8'));

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------
const sections = [];
const section = (title, fn) => sections.push([title, fn]);
const flush = () => new Promise((resolve) => setImmediate(resolve));

const HOST_VERSION = '1.3.0';
function makeTable(options = {}) {
  return api.createEditorPluginRegistry({ hostVersion: HOST_VERSION, ...options });
}

/** 宣言から実装の組を作る。パネルには実装が要らない（空の組で通る） */
function implFor(manifest) {
  const editor = manifest?.contributes?.editor ?? {};
  const impl = {};
  if (Array.isArray(editor.actions)) {
    impl.actions = {};
    for (const action of editor.actions) {
      if (action && typeof action.id === 'string') {
        impl.actions[action.id] = { canRun: async () => ({}), run: async () => ({ ok: true }) };
      }
    }
  }
  if (Array.isArray(editor.sources)) {
    impl.sources = {};
    for (const source of editor.sources) {
      if (source && typeof source.id === 'string') {
        impl.sources[source.id] = { list: async () => ({ items: [] }), pick: async () => ({ err: 'x' }) };
      }
    }
  }
  if (editor.exportHooks !== undefined) {
    impl.exportHooks = { options: async () => [], validate: async () => ({ result: 'pass' }) };
  }
  return impl;
}

const stateOf = (registry, key) => {
  const entry = registry.list().find((item) => item.key === key);
  return entry ? `${entry.state}${entry.block ? `/${entry.block.code}` : ''}` : 'gone';
};

function addKeyed(registry, manifest, impl) {
  const before = new Set(registry.list().map((entry) => entry.key));
  const off = registry.register(manifest, impl ?? implFor(manifest));
  const entry = registry.list().find((item) => !before.has(item.key));
  return { off, key: entry.key };
}

function panelManifest(id, editor, overrides = {}) {
  return {
    manifestVersion: 1,
    id,
    version: '1.0.0',
    name: 'Panel fixture',
    kind: 'editor',
    license: 'MIT',
    contributes: { editor },
    ...overrides,
  };
}

const guidePanel = (overrides = {}) => ({
  id: 'guide',
  title: { ja: '対応点ガイド', en: 'Point guide' },
  place: 'mapEdit.header',
  element: 'sample-point-guide',
  ...overrides,
});

const actionGo = () => ({ id: 'go', title: 'Go', places: ['mapEdit.header'] });

/** 列挙の結果を「pluginId/宣言の id」の並びで読む */
const panelIds = (entries) => api.activeContributions(entries, 'panels', 'mapEdit.header').map((row) => `${row.pluginId}/${row.declaration.id}`);

// ---------------------------------------------------------------------------
// fixture の各行
// ---------------------------------------------------------------------------
section('each fixture row registers with its expected state', async () => {
  assert.ok(Array.isArray(fixtures.cases) && fixtures.cases.length >= 20, 'the fixture carries the registration rows');
  const seen = new Set();
  for (const testCase of fixtures.cases) {
    assert.ok(!seen.has(testCase.name), `duplicate fixture case name: ${testCase.name}`);
    seen.add(testCase.name);
    assert.match(String(testCase.row), /^[1-9]$/, `${testCase.name}: the row is one of the registration rows`);
    assert.equal(typeof testCase.v1, 'string', `${testCase.name}: the v1 expectation is recorded for the baseline validator`);
    const { registry } = makeTable();
    const input = structuredClone(testCase.input);
    const { key } = addKeyed(registry, input, testCase.impl === 'empty' ? {} : implFor(input));
    const actual = stateOf(registry, key);
    assert.equal(actual, testCase.v2, `${testCase.name}: expected ${testCase.v2}`);
    await flush();
  }
});

// ---------------------------------------------------------------------------
// 印の詳細
// ---------------------------------------------------------------------------
section('an unknown positive panel version leaves a diagnosable mark on the frozen row', async () => {
  const { registry } = makeTable();
  const { key } = addKeyed(registry, panelManifest('@example/unknown-mark', { panelVersion: 2, panels: [guidePanel()] }));
  assert.equal(stateOf(registry, key), 'blocked/invalid-manifest');
  const entry = registry.list().find((item) => item.key === key);
  assert.equal(entry.manifest.contributes.editor.panelVersion, 2, 'the mark stays readable for the unsupported-version diagnostic');
  assert.ok(Object.isFrozen(entry.manifest), 'the kept manifest is frozen');
});

section('the panel mark is read only as a positive integer', async () => {
  const expect = (editor, state) => {
    const { registry } = makeTable();
    const { key } = addKeyed(registry, panelManifest('@example/mark-shapes', editor));
    assert.equal(stateOf(registry, key), state, JSON.stringify(editor));
  };
  // 正整数でなければ、panels の中身によらず invalid-manifest（併記でも）
  for (const mark of [0, -1, 1.5, '1', true, null, Number.NaN, Infinity]) {
    expect({ panelVersion: mark, panels: [guidePanel()], actions: [actionGo()] }, 'blocked/invalid-manifest');
  }
  // 印が無ければ panels は読まない（中身が正しい形でも宣言に数えない）
  expect({ panels: [guidePanel()] }, 'blocked/invalid-manifest');
  expect({ panels: [guidePanel()], actions: [actionGo()] }, 'active');
  // 正整数だが 1 ではなければ欄を無視する（panels が壊れた形でも関係ない）
  expect({ panelVersion: 3, panels: [guidePanel()] }, 'blocked/invalid-manifest');
  expect({ panelVersion: 3, panels: 'junk', actions: [actionGo()] }, 'active');
});

// ---------------------------------------------------------------------------
// 宣言の各欄の検査
// ---------------------------------------------------------------------------
section('panel declarations are checked field by field', async () => {
  const expect = (panel, state) => {
    const { registry } = makeTable();
    const { key } = addKeyed(registry, panelManifest('@example/panel-fields', { panelVersion: 1, panels: [panel] }));
    assert.equal(stateOf(registry, key), state, JSON.stringify(panel));
  };
  // id は action と同じ正規表現
  expect(guidePanel({ id: 'a' }), 'active');
  for (const id of ['Guide', '1guide', '', 'gu ide', 'guide_']) expect(guidePanel({ id }), 'blocked/invalid-manifest');
  // title は isLocalizedValue と同じ
  for (const title of ['', {}, { en: 5 }, 5]) expect(guidePanel({ title }), 'blocked/invalid-manifest');
  expect(guidePanel({ title: 'Guide' }), 'active');
  // place は文字列（未知の名前は読み飛ばすので、ここでは形だけを見る）
  for (const place of [5, null, {}, []]) expect(guidePanel({ place }), 'blocked/invalid-manifest');
  // element は小文字英字始まり・ハイフン区切り（ハイフン必須）の独自要素名
  expect(guidePanel({ element: 'sample-point-guide' }), 'active');
  expect(guidePanel({ element: 'a-b' }), 'active');
  expect(guidePanel({ element: 'a1-b2-c3' }), 'active');
  for (const element of [
    'samplepointguide', // ハイフンが無い
    'sample_point_guide', // 下線
    'Sample-point', // 大文字始まり
    '1sample-point', // 数字始まり
    'sample-point-', // 末尾が区切り
    '-sample-point', // 先頭が区切り
    'sample--point', // 空の区切り
    'sample-point-x!', // 使えない文字
  ]) {
    expect(guidePanel({ element }), 'blocked/invalid-manifest');
  }
  // 予約名（HTML 標準と Maplat の既存の要素名）は、形が合っていても拒む
  for (const element of [
    'maplat-app',
    'maplat-ui',
    'annotation-xml',
    'color-profile',
    'font-face',
    'font-face-src',
    'font-face-uri',
    'font-face-format',
    'font-face-name',
    'missing-glyph',
  ]) {
    expect(guidePanel({ element }), 'blocked/invalid-manifest');
  }
  // context は none と point-count だけ
  expect(guidePanel({ context: 'none' }), 'active');
  expect(guidePanel({ context: 'point-count' }), 'active');
  for (const context of ['other', 'pointCount', 5, true, null]) {
    expect(guidePanel({ context }), 'blocked/invalid-manifest');
  }
});

// ---------------------------------------------------------------------------
// 保存と不変
// ---------------------------------------------------------------------------
section('unknown fields in a panel declaration are kept but never read', async () => {
  const panel = guidePanel({
    url: 'https://example.invalid/panel.html',
    html: '<b>not used</b>',
    impl: { run: true },
  });
  const { registry } = makeTable();
  const { key } = addKeyed(registry, panelManifest('@example/kept-fields', { panelVersion: 1, panels: [panel] }), {});
  assert.equal(stateOf(registry, key), 'active');
  const entry = registry.list().find((item) => item.key === key);
  const kept = entry.manifest.contributes.editor.panels[0];
  assert.equal(kept.url, 'https://example.invalid/panel.html', 'the unknown field is kept as a value');
  assert.equal(kept.impl.run, true, 'the unknown impl-looking field is kept as a value');
  // 列挙の結果は宣言そのもの（URL・HTML・実装として解釈した値を返さない）
  const [row] = api.activeContributions(registry.list(), 'panels', 'mapEdit.header');
  assert.deepEqual(row.declaration, panel);
});

section('editing the input after registration does not change the outcome', async () => {
  const input = panelManifest('@example/post-edit', { panelVersion: 1, panels: [guidePanel()] });
  const { registry } = makeTable();
  const { key } = addKeyed(registry, input, {});
  input.id = '@changed/other';
  input.contributes.editor.panelVersion = 2;
  input.contributes.editor.panels.push(guidePanel({ id: 'extra' }));
  assert.equal(stateOf(registry, key), 'active');
  const entry = registry.list().find((item) => item.key === key);
  assert.equal(entry.id, '@example/post-edit');
  const rows = api.activeContributions(registry.list(), 'panels', 'mapEdit.header');
  assert.deepEqual(rows.map((row) => row.declaration.id), ['guide']);
  assert.ok(Object.isFrozen(entry.manifest.contributes.editor.panels), 'the kept panels array is frozen');
});

// ---------------------------------------------------------------------------
// 列挙
// ---------------------------------------------------------------------------
section('panels enumerate from active rows, folded-id first, declaration order within a row', async () => {
  const { registry } = makeTable();
  // 登録順を逆にする（並びが登録順に依らないこと）
  addKeyed(registry, panelManifest('@example/zeta', { panelVersion: 1, panels: [guidePanel({ id: 'z' })] }), {});
  const alpha = addKeyed(
    registry,
    panelManifest('@Example/alpha', { panelVersion: 1, panels: [guidePanel({ id: 'a2' }), guidePanel({ id: 'a1' })] }),
    {},
  );
  // blocked の行（版の範囲外）は列挙に出ない。畳み込み後は alpha と beta の間に並ぶ
  const blocked = addKeyed(
    registry,
    panelManifest('@example/middle', { panelVersion: 1, panels: [guidePanel({ id: 'm' })] }, { requires: { host: { 'maplat-editor': '>=99' } } }),
    {},
  );
  assert.equal(stateOf(registry, blocked.key), 'blocked/host-version');
  const rows = api.activeContributions(registry.list(), 'panels', 'mapEdit.header');
  assert.deepEqual(
    rows.map((row) => `${row.pluginId}/${row.declaration.id}`),
    ['@Example/alpha/a2', '@Example/alpha/a1', '@example/zeta/z'],
    'folded plugin id in code-unit order, then declaration order',
  );
  assert.equal(rows[0].key, alpha.key, 'the enumeration keeps the registration key');
  assert.equal(rows[0].version, '1.0.0', 'the enumeration keeps the version');
  assert.equal(rows[0].declaration.element, 'sample-point-guide', 'the enumeration keeps the declaration');
});

section('case folding decides the order when the raw code units disagree', async () => {
  const { registry } = makeTable();
  // 生の符号単位では '@example/Beta' の 'B' が '@example/alpha' の 'a' より前になる組。
  // 畳み込みが順を決めている事を、この組で確かめる
  addKeyed(registry, panelManifest('@example/Beta', { panelVersion: 1, panels: [guidePanel({ id: 'b' })] }), {});
  addKeyed(registry, panelManifest('@example/alpha', { panelVersion: 1, panels: [guidePanel({ id: 'a' })] }), {});
  const rows = api.activeContributions(registry.list(), 'panels', 'mapEdit.header');
  assert.deepEqual(
    rows.map((row) => row.pluginId),
    ['@example/alpha', '@example/Beta'],
    'the folded order puts alpha before Beta even though the raw code units disagree',
  );
});

section('a panel at an unknown place is skipped for that panel only', async () => {
  const { registry } = makeTable();
  addKeyed(
    registry,
    panelManifest('@example/mixed-places', {
      panelVersion: 1,
      panels: [
        guidePanel({ id: 'header-panel', place: 'mapEdit.header' }),
        guidePanel({ id: 'footer-panel', place: 'mapEdit.footer' }),
      ],
    }),
    {},
  );
  const header = api.activeContributions(registry.list(), 'panels', 'mapEdit.header');
  assert.deepEqual(header.map((row) => row.declaration.id), ['header-panel']);
  assert.deepEqual(
    api.activeContributions(registry.list(), 'panels', 'mapEdit.footer'),
    [],
    'enumerating an unknown place returns nothing',
  );
});

section('unverified panels arrays are never read', async () => {
  const { registry } = makeTable();
  // 印の無い panels は従来どおり読まない
  addKeyed(
    registry,
    panelManifest('@example/no-mark', { actions: [actionGo()], panels: [guidePanel({ id: 'ghost' })] }),
  );
  // 未知の版の panels も読まない
  addKeyed(
    registry,
    panelManifest('@example/unknown-version', { panelVersion: 2, actions: [actionGo()], panels: [guidePanel({ id: 'ghost2' })] }),
  );
  // blocked の行の panels も読まない
  addKeyed(
    registry,
    panelManifest('@example/blocked-panels', { panelVersion: 1, panels: [guidePanel({ id: 'ghost3' })] }, { requires: { host: { 'maplat-editor': '>=99' } } }),
    {},
  );
  assert.deepEqual(api.activeContributions(registry.list(), 'panels', 'mapEdit.header'), []);
  // actions の列挙は従来どおり（壊していないことの対照）
  assert.deepEqual(
    api.activeContributions(registry.list(), 'actions', 'mapEdit.header').map((row) => `${row.pluginId}/${row.declaration.id}`),
    ['@example/no-mark/go', '@example/unknown-version/go'],
  );
});

section('duplicate promotion re-enumerates the new row', async () => {
  const { registry } = makeTable();
  const first = addKeyed(registry, panelManifest('@example/dup', { panelVersion: 1, panels: [guidePanel({ id: 'first' })] }), {});
  const second = addKeyed(registry, panelManifest('@EXAMPLE/DUP', { panelVersion: 1, panels: [guidePanel({ id: 'second' })] }), {});
  assert.equal(stateOf(registry, second.key), 'blocked/duplicate');
  assert.deepEqual(panelIds(registry.list()), ['@example/dup/first']);
  first.off();
  assert.equal(stateOf(registry, second.key), 'active', 'the duplicate is promoted after the seat holder leaves');
  const rows = api.activeContributions(registry.list(), 'panels', 'mapEdit.header');
  assert.deepEqual(
    rows.map((row) => [row.declaration.id, row.key]),
    [['second', second.key]],
    'the enumeration follows the promoted row and its new key',
  );
});

// ---------------------------------------------------------------------------
// 実装の関数の照合は従来の対象だけ
// ---------------------------------------------------------------------------
section('impl functions are required only for the traditional targets', async () => {
  const { registry } = makeTable();
  // パネル単独は実装が空の組で通る
  const alone = addKeyed(registry, panelManifest('@example/empty-impl', { panelVersion: 1, panels: [guidePanel()] }), {});
  assert.equal(stateOf(registry, alone.key), 'active');
  // 併記した action には従来どおり実装が要る
  const missing = addKeyed(
    registry,
    panelManifest('@example/missing-action-impl', {
      panelVersion: 1,
      panels: [guidePanel()],
      actions: [actionGo()],
    }),
    {},
  );
  assert.equal(stateOf(registry, missing.key), 'blocked/invalid-manifest');
  // パネルには実装が要らないので、パネルのために実装を要求しない
  const both = addKeyed(
    registry,
    panelManifest('@example/with-action-impl', {
      panelVersion: 1,
      panels: [guidePanel()],
      actions: [actionGo()],
    }),
  );
  assert.equal(stateOf(registry, both.key), 'active');
  assert.deepEqual(panelIds(registry.list()).filter((id) => id.startsWith('@example/with-action-impl')), [
    '@example/with-action-impl/guide',
  ]);
});

section('a panel id may equal an action id of the same plugin', async () => {
  const { registry } = makeTable();
  const { key } = addKeyed(
    registry,
    panelManifest('@example/same-id', {
      panelVersion: 1,
      panels: [guidePanel({ id: 'go', element: 'sample-point-guide-7' })],
      actions: [actionGo()],
    }),
  );
  assert.equal(stateOf(registry, key), 'active');
  assert.deepEqual(
    api.activeContributions(registry.list(), 'panels', 'mapEdit.header').map((row) => row.declaration.id),
    ['go'],
  );
});

// ---------------------------------------------------------------------------
// 1 つ落ちても残りを流す（どの確かめが落ちたかを全部見せる）
// ---------------------------------------------------------------------------
const failures = [];
for (const [title, fn] of sections) {
  try {
    await fn();
    console.log(`ok - ${title}`);
  } catch (error) {
    failures.push(title);
    console.error(`FAILED - ${title}`);
    console.error(error);
  }
}
if (failures.length > 0) {
  console.error(`editor-panel-registration smoke: ${failures.length} of ${sections.length} checks failed`);
} else {
  console.log(`editor-panel-registration smoke: ok (${sections.length} checks)`);
}
process.exit(failures.length > 0 ? 1 : 0);
