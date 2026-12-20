// パネル（v2）の配信機能（PanelHost）の設置と URL の検査の smoke。
// 設置の固定・後付けの拒否・衝突時の未固定・台帳関数の非公開（install.ts / hostPort.ts）と、
// 親 origin と台帳の照合・URL の検査・値による再照合（panelAsset.ts）を確かめる。
// 束ね方は plugin-registry-smoke と同じ（vite で束ねて node で動かす。Electron は起動しない）。
import assert from 'node:assert/strict';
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
const workDir = await makeSmokeScratch('editor-panel-host-');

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

const installFile = await bundle(
  'install',
  `export * from ${src('install.ts')};\nexport * from ${src('hostPort.ts')};\n`,
);
// panelAsset.ts は別に束ねる（まだ無いときも、設置の試験だけは先に流せるように）
let assetFile = null;
try {
  assetFile = await bundle('assets', `export * from ${src('panelAsset.ts')};\n`);
} catch {
  assetFile = null;
}
const installApi = await import(pathToFileURL(installFile).href);
const assetApi = assetFile ? await import(pathToFileURL(assetFile).href) : null;

let freshCount = 0;
/** 入口のモジュールを、読むたびに新しい実体として読む（表と設置の状態が 1 つであることを見るため） */
const importInstallFresh = () => import(`${pathToFileURL(installFile).href}?fresh=${++freshCount}`);

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------
const sections = [];
const section = (title, fn) => sections.push([title, fn]);

const PARENT = 'https://editor.example.invalid';
const ASSET = {
  origin: 'https://panels.example.invalid',
  buildId: 'build-1',
  element: 'sample-point-guide',
  allowPointCount: true,
};
const REF = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };
const DECLARATION = {
  id: 'guide',
  title: { ja: '対応点ガイド', en: 'Point guide' },
  place: 'mapEdit.header',
  element: 'sample-point-guide',
  context: 'point-count',
};
const ROW = { pluginId: '@Example/Alpha', version: '1.0.0', declaration: DECLARATION };

/** 模擬する配信機能。lookup は毎回新たに凍結した同値を返す */
function makeHost(hooks = {}) {
  const host = {
    entries: hooks.entries ?? [{ ref: REF, asset: { ...ASSET } }],
    lookups: 0,
    issues: 0,
    issueRefs: [],
    revoked: [],
    listeners: new Set(),
    lookup(ref) {
      host.lookups += 1;
      const found = host.entries.find(
        (entry) =>
          entry.ref.pluginId === ref.pluginId &&
          entry.ref.version === ref.version &&
          entry.ref.panelId === ref.panelId,
      );
      // 毎回別の凍結オブジェクトを返す（値比較が効くことを見るため）
      return found ? Object.freeze(structuredClone(found.asset)) : null;
    },
    async issue(ref, buildId) {
      host.issues += 1;
      host.issueRefs.push({ ref: { ...ref }, buildId });
      const asset = host.lookup(ref);
      const origin = asset ? asset.origin : 'https://panels.example.invalid';
      const url = hooks.urlFor ? hooks.urlFor(ref, buildId, asset) : `${origin}/${buildId}/${ref.panelId}`;
      return { url, lease: `lease-${host.issues}` };
    },
    async revoke(lease) {
      host.revoked.push(lease);
    },
    subscribe(onChange) {
      host.listeners.add(onChange);
      return () => host.listeners.delete(onChange);
    },
    /** 台帳を差し替えて、同期で知らせる */
    replaceEntries(entries) {
      host.entries = entries;
      for (const listener of [...host.listeners]) listener();
    },
  };
  return host;
}

function panelManifest(id) {
  return {
    manifestVersion: 1,
    id,
    version: '1.0.0',
    name: 'Panel fixture',
    kind: 'editor',
    license: 'MIT',
    contributes: {
      editor: {
        panelVersion: 1,
        panels: [{ id: 'guide', title: 'Guide', place: 'mapEdit.header', element: 'sample-point-guide' }],
      },
    },
  };
}

async function withWindow(fn) {
  const previous = globalThis.window;
  globalThis.window = {};
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
}

// ---------------------------------------------------------------------------
// 設置（install.ts / hostPort.ts）
// ---------------------------------------------------------------------------
section('an argument-less first install fixes the table with no delivery', async () => {
  await withWindow(async () => {
    const fresh = await importInstallFresh();
    const registry = fresh.installEditorPluginRegistry();
    assert.equal(fresh.getEditorPluginPanelHost(), null, 'no delivery is fixed');
    assert.equal(fresh.installEditorPluginRegistry(), registry, 'calling again without args returns the same table');
    assert.throws(() => fresh.installEditorPluginRegistry({ panels: makeHost() }), Error, 'post-attachment is rejected');
    assert.equal(fresh.getEditorPluginPanelHost(), null, 'the rejected attachment changes nothing');
  });
});

section('the first successful install fixes the panel host and rejects swaps', async () => {
  await withWindow(async () => {
    const fresh = await importInstallFresh();
    const panels = makeHost();
    const registry = fresh.installEditorPluginRegistry({ panels });
    assert.equal(fresh.getEditorPluginPanelHost(), panels);
    assert.equal(fresh.installEditorPluginRegistry({ panels }), registry, 'the same host is accepted again');
    assert.equal(fresh.installEditorPluginRegistry(), registry, 'no args is accepted again');
    assert.equal(fresh.installEditorPluginRegistry(), registry);
    assert.throws(() => fresh.installEditorPluginRegistry({ panels: makeHost() }), Error, 'a swap is rejected');
    assert.equal(fresh.getEditorPluginPanelHost(), panels, 'the rejected swap changes nothing');
  });
});

section('a clash with an existing value leaves no configuration behind', async () => {
  await withWindow(async () => {
    const fresh = await importInstallFresh();
    globalThis.window = { maplatEditor: { plugins: { register() {} } } };
    assert.throws(() => fresh.installEditorPluginRegistry({ panels: makeHost() }), Error);
    assert.equal(fresh.getEditorPluginPanelHost(), null, 'the failed install fixes no configuration');
    globalThis.window = {};
    const panels = makeHost();
    const registry = fresh.installEditorPluginRegistry({ panels });
    assert.equal(fresh.getEditorPluginPanelHost(), panels, 'the next successful install can still fix the config');
    assert.equal(registry, fresh.installEditorPluginRegistry());
  });
});

section('reading the internal port first does not prevent the first install', async () => {
  await withWindow(async () => {
    const fresh = await importInstallFresh();
    const port = fresh.getEditorPluginHostPort();
    assert.equal(fresh.getEditorPluginPanelHost(), null, 'the port read fixes no configuration');
    const panels = makeHost();
    fresh.installEditorPluginRegistry({ panels });
    assert.equal(fresh.getEditorPluginPanelHost(), panels);
    assert.equal(fresh.getEditorPluginHostPort(), port, 'the table is still one');
  });
});

section('the ledger and the delivery functions ride on none of window, the public table, or the entries', async () => {
  await withWindow(async () => {
    const fresh = await importInstallFresh();
    const panels = makeHost();
    const registry = fresh.installEditorPluginRegistry({ panels });
    // 公開する表は契約の 5 つだけ
    assert.deepEqual(Object.keys(registry).sort(), [
      'host',
      'list',
      'register',
      'setEntitlementVerifier',
      'subscribe',
    ]);
    assert.deepEqual(Object.keys(registry.host), ['reportProgress']);
    // 台帳の関数（lookup・issue・revoke）は公開面に無い。subscribe は表自身の正規の口なので別物
    for (const name of ['lookup', 'issue', 'revoke']) {
      assert.equal(typeof registry[name], 'undefined', `the registry has no ${name}`);
      assert.equal(typeof registry.host[name], 'undefined', `the host api has no ${name}`);
    }
    // window には入口だけが置かれる
    assert.deepEqual(Object.keys(globalThis.window), ['maplatEditor']);
    assert.deepEqual(Object.keys(globalThis.window.maplatEditor), ['plugins']);
    assert.equal(globalThis.window.maplatEditor.plugins, registry);
    // 表の項目にも載らない
    registry.register(panelManifest('@example/alpha'), {});
    const [entry] = registry.list();
    assert.deepEqual(Object.keys(entry).sort(), ['id', 'key', 'manifest', 'state']);
    assert.equal(typeof entry.lookup, 'undefined');
  });
});

// ---------------------------------------------------------------------------
// panelAsset.ts：行の状態（非表示・無効・起動可の順）
// ---------------------------------------------------------------------------
section('panelAsset.ts is bundled', () => {
  assert.ok(assetApi, 'src/plugins/panelAsset.ts must bundle on its own');
});

section('the row status distinguishes hidden, disabled, and launchable in the fixed priority order', async () => {
  assert.ok(assetApi, 'panelAsset.ts is not bundled');
  // 配信機能なし → 非表示
  assert.deepEqual(assetApi.panelRowStatus(PARENT, null, ROW), { kind: 'hidden' });
  // 台帳に該当なし → 非表示
  const emptyHost = makeHost({ entries: [] });
  assert.deepEqual(assetApi.panelRowStatus(PARENT, emptyHost, ROW), { kind: 'hidden' });
  // 起動可（台帳キーは畳んだ plugin id で引く）
  const host = makeHost();
  const status = assetApi.panelRowStatus(PARENT, host, ROW);
  assert.equal(status.kind, 'launchable');
  assert.deepEqual(status.asset, ASSET);
  // 状態の検査で issue は呼ばない
  assert.equal(host.issues, 0);
  assert.equal(emptyHost.issues, 0);
});

section('an unsuitable origin or an element mismatch makes the row invalid_asset', async () => {
  assert.ok(assetApi, 'panelAsset.ts is not bundled');
  const withAsset = (asset) => makeHost({ entries: [{ ref: REF, asset }] });
  const statusOf = (asset, declaration = DECLARATION) =>
    assetApi.panelRowStatus(PARENT, withAsset(asset), { ...ROW, declaration });
  // 要素名の不一致
  assert.deepEqual(
    statusOf({ ...ASSET, element: 'other-point-guide' }),
    { kind: 'disabled', reason: 'invalid_asset' },
  );
  // 親と同一の配信元（大小文字の表記差を含む）
  assert.deepEqual(statusOf({ ...ASSET, origin: 'HTTPS://Editor.Example.Invalid:443' }), {
    kind: 'disabled',
    reason: 'invalid_asset',
  });
  // 親と同一（既定ポートの表記差）
  assert.deepEqual(statusOf({ ...ASSET, origin: 'https://editor.example.invalid:443' }), {
    kind: 'disabled',
    reason: 'invalid_asset',
  });
  // 判定不能な配信元
  for (const origin of ['not a url', '']) {
    assert.deepEqual(statusOf({ ...ASSET, origin }), { kind: 'disabled', reason: 'invalid_asset' }, origin);
  }
});

section('a point-count panel without the permission makes the row point_count_denied', async () => {
  assert.ok(assetApi, 'panelAsset.ts is not bundled');
  const host = makeHost({ entries: [{ ref: REF, asset: { ...ASSET, allowPointCount: false } }] });
  // context が point-count で不許可 → 無効（点数の許可がない）
  assert.deepEqual(assetApi.panelRowStatus(PARENT, host, ROW), { kind: 'disabled', reason: 'point_count_denied' });
  // 省略・none なら点数の許可によらず起動可
  const without = { ...ROW, declaration: { ...DECLARATION, context: undefined } };
  const none = { ...ROW, declaration: { ...DECLARATION, context: 'none' } };
  assert.equal(assetApi.panelRowStatus(PARENT, host, without).kind, 'launchable');
  assert.equal(assetApi.panelRowStatus(PARENT, host, none).kind, 'launchable');
  // 両理由が重なれば設定不備（invalid_asset）を優先する
  const both = makeHost({
    entries: [{ ref: REF, asset: { ...ASSET, element: 'other-point-guide', allowPointCount: false } }],
  });
  assert.deepEqual(assetApi.panelRowStatus(PARENT, both, ROW), { kind: 'disabled', reason: 'invalid_asset' });
});

section('the accepted origin shapes are https and a localhost on another port', async () => {
  assert.ok(assetApi, 'panelAsset.ts is not bundled');
  const launchableWith = (parent, origin) => {
    const host = makeHost({ entries: [{ ref: REF, asset: { ...ASSET, origin } }] });
    const status = assetApi.panelRowStatus(parent, host, ROW);
    assert.equal(status.kind, 'launchable', `${parent} against ${origin}`);
  };
  const disabledWith = (parent, origin) => {
    const host = makeHost({ entries: [{ ref: REF, asset: { ...ASSET, origin } }] });
    assert.deepEqual(
      assetApi.panelRowStatus(parent, host, ROW),
      { kind: 'disabled', reason: 'invalid_asset' },
      `${parent} against ${origin}`,
    );
  };
  // SaaS の形（https の親は https の配信元だけ）
  launchableWith('https://editor.example.invalid', 'https://panels.example.invalid');
  disabledWith('https://editor.example.invalid', 'http://panels.example.invalid');
  disabledWith('https://editor.example.invalid', 'http://localhost:8123');
  disabledWith('https://editor.example.invalid', 'app://bundle');
  // 試験の形（app://bundle の親は http://localhost の配信元だけ）
  launchableWith('app://bundle', 'http://localhost:8123');
  disabledWith('app://other', 'http://localhost:8123');
  disabledWith('app://bundle:39999', 'http://localhost:8123');
  disabledWith('app://bundle', 'https://panels.example.invalid');
  disabledWith('app://bundle', 'http://127.0.0.1:8123');
  // 試験の形（http://localhost の親は http://localhost の別ポートだけ）
  launchableWith('http://localhost:8123', 'http://localhost:8124');
  disabledWith('http://localhost:8123', 'https://panels.example.invalid');
  disabledWith('http://localhost:8123', 'http://localhost:8123');
  // 親と同一の app://bundle は不可
  const same = makeHost({ entries: [{ ref: REF, asset: { ...ASSET, origin: 'app://bundle' } }] });
  assert.deepEqual(assetApi.panelRowStatus('app://bundle', same, ROW), { kind: 'disabled', reason: 'invalid_asset' });
  // 種類の分からない親・配信元は拒む（判定不能は許可と同じにしない）
  const unknownParent = makeHost();
  assert.deepEqual(assetApi.panelRowStatus('not a url', unknownParent, ROW), { kind: 'disabled', reason: 'invalid_asset' });
  assert.deepEqual(assetApi.panelRowStatus('http://editor.example.invalid', unknownParent, ROW), {
    kind: 'disabled',
    reason: 'invalid_asset',
  });
});

section('an origin carrying a path, query, fragment, or credentials is unjudgeable and rejected', async () => {
  assert.ok(assetApi, 'panelAsset.ts is not bundled');
  const disabledWith = (parent, origin) => {
    const host = makeHost({ entries: [{ ref: REF, asset: { ...ASSET, origin } }] });
    assert.deepEqual(
      assetApi.panelRowStatus(parent, host, ROW),
      { kind: 'disabled', reason: 'invalid_asset' },
      `${parent} against ${origin}`,
    );
  };
  // 親 origin にパス・query・fragment・資格情報が乗っていても origin とは見なさない
  disabledWith('https://editor.example.invalid/panel', 'https://panels.example.invalid');
  disabledWith('https://editor.example.invalid?q=1', 'https://panels.example.invalid');
  disabledWith('https://editor.example.invalid#top', 'https://panels.example.invalid');
  disabledWith('https://user:pass@editor.example.invalid', 'https://panels.example.invalid');
  // 配信元 origin に乗っていても同じ
  disabledWith('https://editor.example.invalid', 'https://panels.example.invalid/panel');
  disabledWith('https://editor.example.invalid', 'https://user@panels.example.invalid');
});

// ---------------------------------------------------------------------------
// panelAsset.ts：URL の検査
// ---------------------------------------------------------------------------
section('an issued url is checked against the asset origin, credentials, and fragments', async () => {
  assert.ok(assetApi, 'panelAsset.ts is not bundled');
  const check = (url, asset = ASSET, parent = PARENT) => assetApi.verifyIssuedPanelUrl(parent, url, asset);
  // 許可の形
  const good = check('https://panels.example.invalid/build-1/guide');
  assert.equal(good.ok, true);
  assert.equal(good.url, 'https://panels.example.invalid/build-1/guide');
  // 表記差は正規化して一致する
  assert.equal(check('HTTPS://PANELS.Example.Invalid:443/build-1/guide').ok, true);
  // 相対
  assert.deepEqual(check('/build-1/guide'), { ok: false, code: 'relative' });
  // 別 origin
  assert.deepEqual(check('https://evil.example.invalid/build-1/guide'), { ok: false, code: 'origin' });
  // 親と同一の origin
  assert.deepEqual(check('https://editor.example.invalid/build-1/guide'), { ok: false, code: 'origin' });
  // 資格情報
  assert.deepEqual(check('https://user:pass@panels.example.invalid/build-1/guide'), { ok: false, code: 'credentials' });
  assert.deepEqual(check('https://user@panels.example.invalid/build-1/guide'), { ok: false, code: 'credentials' });
  // 既存の fragment（空の # を含む）
  assert.deepEqual(check('https://panels.example.invalid/build-1/guide#x'), { ok: false, code: 'fragment' });
  assert.deepEqual(check('https://panels.example.invalid/build-1/guide#'), { ok: false, code: 'fragment' });
  // 判定不能な台帳 origin ではどの URL も許さない
  assert.deepEqual(check('https://panels.example.invalid/build-1/guide', { ...ASSET, origin: 'not a url' }), {
    ok: false,
    code: 'origin',
  });
  // 拒否した結果は URL を運ばない（DOM に渡る物が無い）
  for (const bad of [
    check('/build-1/guide'),
    check('https://evil.example.invalid/build-1/guide'),
    check('https://panels.example.invalid/build-1/guide#'),
  ]) {
    assert.equal(bad.ok, false);
    assert.equal('url' in bad, false, 'a rejected check carries no url');
  }
  // 台帳も親と同じ origin になった入力: URL は台帳と一致するので、親との比較だけで拒まれる
  assert.deepEqual(
    check('https://editor.example.invalid/build-1/guide', { ...ASSET, origin: 'https://editor.example.invalid' }),
    { ok: false, code: 'origin' },
  );
  // パスなどを運ぶ台帳の origin は、URL の origin と一致していても拒む
  for (const origin of [
    'https://panels.example.invalid/panel',
    'https://panels.example.invalid?q=1',
    'https://panels.example.invalid#top',
    'https://user:pass@panels.example.invalid',
  ]) {
    assert.deepEqual(check('https://panels.example.invalid/build-1/guide', { ...ASSET, origin }), {
      ok: false,
      code: 'origin',
    }, origin);
  }
  // 判定できない親は、URL が台帳と一致していても拒む
  assert.deepEqual(check('https://panels.example.invalid/build-1/guide', ASSET, 'not a url'), {
    ok: false,
    code: 'origin',
  });
});

// ---------------------------------------------------------------------------
// panelAsset.ts：値による再照合
// ---------------------------------------------------------------------------
section('assets are re-matched by value, with fresh frozen objects each time', async () => {
  assert.ok(assetApi, 'panelAsset.ts is not bundled');
  const host = makeHost();
  const first = host.lookup(REF);
  const second = host.lookup(REF);
  assert.notEqual(first, second, 'the mock hands out fresh objects');
  assert.equal(assetApi.samePanelAsset(first, second), true, 'fresh frozen equals count as the same');
  // 各値を一つずつ変えると不一致を検出する
  for (const changed of [
    { key: 'origin', value: 'https://other.example.invalid' },
    { key: 'buildId', value: 'build-2' },
    { key: 'element', value: 'other-point-guide' },
    { key: 'allowPointCount', value: false },
  ]) {
    assert.equal(assetApi.samePanelAsset(first, { ...first, [changed.key]: changed.value }), false, changed.key);
  }
  // パスなどを運ぶ origin は、正規化すると同じでも一致としない
  assert.equal(assetApi.samePanelAsset(first, { ...first, origin: 'https://panels.example.invalid/panel' }), false);
  // origin の表記差だけなら一致する
  assert.equal(
    assetApi.samePanelAsset(first, { ...first, origin: 'HTTPS://Panels.Example.Invalid:443' }),
    true,
  );
});

section('the row status follows the latest ledger, and an emptied ledger is not skipped', async () => {
  assert.ok(assetApi, 'panelAsset.ts is not bundled');
  const host = makeHost();
  assert.equal(assetApi.panelRowStatus(PARENT, host, ROW).kind, 'launchable');
  // 接続の切替: 台帳を空にして同期で知らせる
  host.replaceEntries([]);
  assert.deepEqual(assetApi.panelRowStatus(PARENT, host, ROW), { kind: 'hidden' }, 'the emptied ledger hides the row');
  // 同じ値が直後に戻っても、評価は毎回最新を見る
  host.replaceEntries([{ ref: REF, asset: { ...ASSET } }]);
  assert.equal(assetApi.panelRowStatus(PARENT, host, ROW).kind, 'launchable');
  // 台帳の値が変わり、なお起動できるなら最新の値が返る
  host.replaceEntries([{ ref: REF, asset: { ...ASSET, buildId: 'build-2' } }]);
  const status = assetApi.panelRowStatus(PARENT, host, ROW);
  assert.equal(status.kind, 'launchable');
  assert.equal(status.asset.buildId, 'build-2');
  // 要素が変われば無効な行になる
  host.replaceEntries([{ ref: REF, asset: { ...ASSET, element: 'other-point-guide' } }]);
  assert.deepEqual(assetApi.panelRowStatus(PARENT, host, ROW), { kind: 'disabled', reason: 'invalid_asset' });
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
  console.error(`editor-panel-host smoke: ${failures.length} of ${sections.length} checks failed`);
} else {
  console.log(`editor-panel-host smoke: ok (${sections.length} checks)`);
}
process.exit(failures.length > 0 ? 1 : 0);
