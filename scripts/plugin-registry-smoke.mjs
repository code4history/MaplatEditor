// プラグインの登録の表（src/plugins/）の smoke。
// Editor の vite の設定を読まずに vite で束ね、node で動かして振る舞いを確かめる。
// 文字列の照合は最後の 1 つ（src/main.ts が入口を置く位置）だけ。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { types } from 'node:util';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (file) => JSON.stringify(path.join(root, 'src/plugins', file));
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

// ---------------------------------------------------------------------------
// 束ねる
// ---------------------------------------------------------------------------
const workDir = await makeSmokeScratch('plugin-registry-');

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
const installFile = await bundle(
  'install',
  `export * from ${src('install.ts')};\nexport * from ${src('hostPort.ts')};\n`,
);
const contractFile = await bundle('contract', `export * from ${src('contract.ts')};\n`);
const bridgeFile = await bundle('bridge', `export * from ${src('coreManifestTypes.bridge.ts')};\n`);
// 本文 SDK が契約の型を参照するときの形（import type だけ）で束ねる。
// 束ねた結果に親の実装（登録の表・入口）が混ざらないことを見る。
const sdkTypesFile = await bundle(
  'sdk-types',
  [
    'import type {',
    '  EditorPanelPlace,',
    '  EditorToPanel,',
    '  PanelAsset,',
    '  PanelHello,',
    '  PanelHost,',
    '  PanelRef,',
    '  PanelStateValue,',
    '  PanelToEditor,',
    `} from ${src('contract.ts')};`,
    'export type PanelSdkShape = {',
    '  place: EditorPanelPlace;',
    '  host: PanelHost | null;',
    '  ref: PanelRef | null;',
    '  asset: PanelAsset | null;',
    '  hello: PanelHello;',
    '  state: PanelStateValue;',
    '  toEditor: PanelToEditor;',
    '  toPanel: EditorToPanel;',
    '};',
    '',
  ].join('\n'),
);

const api = await import(pathToFileURL(allFile).href);
let freshCount = 0;
/** 入口のモジュールを、読むたびに新しい実体として読む（モジュールの中の表が 1 つであることを見るため） */
const importInstallFresh = () => import(`${pathToFileURL(installFile).href}?fresh=${++freshCount}`);

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------
const sections = [];
const section = (title, fn) => sections.push([title, fn]);

/** マイクロタスクを全部流す */
const flush = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SHORT_LIMITS = { answerTimeoutMs: 40 };
const HOST_VERSION = '1.3.0';

function makeTable(options = {}) {
  return api.createEditorPluginRegistry({ hostVersion: HOST_VERSION, limits: SHORT_LIMITS, ...options });
}

function manifestOf(overrides = {}) {
  return {
    manifestVersion: 1,
    id: '@example/alpha',
    version: '1.0.0',
    name: 'Alpha',
    kind: 'editor',
    license: 'MIT',
    contributes: { editor: { actions: [{ id: 'go', title: 'Go', places: ['mapEdit.header'] }] } },
    ...overrides,
  };
}

const ENTITLEMENT = { productId: 'example-product', requiredEntitlement: 'example-feature' };
const entitled = (id, overrides = {}) => manifestOf({ id, entitlement: { ...ENTITLEMENT }, ...overrides });
const plain = (id, overrides = {}) => manifestOf({ id, ...overrides });

/** 宣言から実装の組を作る（呼ばれた回数を数える） */
function implFor(manifest) {
  const calls = { options: 0, validate: 0 };
  const editor = manifest?.contributes?.editor ?? {};
  const impl = { calls };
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
    impl.exportHooks = {
      options: async () => {
        calls.options += 1;
        return [];
      },
      validate: async () => {
        calls.validate += 1;
        return { result: 'pass' };
      },
    };
  }
  return impl;
}

const add = (registry, manifest, impl) => registry.register(manifest, impl ?? implFor(manifest));
const states = (registry) => registry.list().map((entry) => `${entry.id}:${entry.state}${entry.block ? `/${entry.block.code}` : ''}`);
const stateOf = (registry, key) => {
  const entry = registry.list().find((item) => item.key === key);
  return entry ? `${entry.state}${entry.block ? `/${entry.block.code}` : ''}` : 'gone';
};
/** 登録して、その項目の key も返す */
function addKeyed(registry, manifest, impl) {
  const before = new Set(registry.list().map((entry) => entry.key));
  const off = add(registry, manifest, impl);
  const entry = registry.list().find((item) => !before.has(item.key));
  return { off, key: entry.key };
}

/**
 * 答えを後から決められる検証器。
 * hooks.onSubscribe(listener) は subscribe の呼び出しの中で、hooks.onVerify(request) は verify の呼び出しの中で、
 * hooks.onUnsubscribe() は subscribe が返した解除の関数の中で呼ばれる。
 */
function makeVerifier(hooks = {}) {
  const listeners = new Set();
  const verifier = {
    calls: [],
    pending: [],
    unsubscribed: 0,
    /** 今までに受け取った聞き手（解除された後のものも残す） */
    received: [],
    verify(request) {
      verifier.calls.push(request);
      const answer = deferred();
      verifier.pending.push(answer);
      hooks.onVerify?.(request);
      return answer.promise;
    },
    subscribe(listener) {
      listeners.add(listener);
      verifier.received.push(listener);
      hooks.onSubscribe?.(listener);
      return () => {
        verifier.unsubscribed += 1;
        listeners.delete(listener);
        hooks.onUnsubscribe?.();
      };
    },
    notify() {
      for (const listener of [...listeners]) listener();
    },
    /** いちばん古い待ちに答える */
    async answer(verdict) {
      verifier.pending.shift().resolve(verdict);
      await flush();
    },
    /** いちばん新しい待ちに答える */
    async answerLatest(verdict) {
      verifier.pending.pop().resolve(verdict);
      await flush();
    },
    callsFor(pluginId) {
      return verifier.calls.filter((call) => call.pluginId === pluginId).length;
    },
  };
  return verifier;
}
const ALLOW = { allowed: true };
const DENY = { allowed: false, code: 'plan' };

/** 聞き手・受け口の例外は記録に出るので、その間だけ console.error を黙らせて数える */
async function quietErrors(fn) {
  const original = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args);
  try {
    await fn();
  } finally {
    console.error = original;
  }
  return logged;
}

/** 入れ物（組・配列）の深さが全体で depth になる manifest */
function manifestWithDepth(depth) {
  let value = 'leaf';
  for (let i = 0; i < depth - 1; i += 1) value = i % 2 === 0 ? { nested: value } : [value];
  return manifestOf({ deep: value });
}
const utf8Bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
/** JSON にした大きさがちょうど bytes になる manifest */
function manifestWithBytes(bytes) {
  const base = utf8Bytes(manifestOf({ pad: '' }));
  return manifestOf({ pad: 'a'.repeat(bytes - base) });
}

function expectBlocked(registry, manifest, code, message, impl) {
  let off;
  assert.doesNotThrow(() => {
    off = registry.register(manifest, impl ?? implFor(manifest));
  }, `${message}: register must not throw`);
  const entry = registry.list().at(-1);
  assert.equal(entry.state, 'blocked', `${message}: state`);
  assert.equal(entry.block?.code, code, `${message}: block code`);
  off();
  return entry;
}
function expectActive(registry, manifest, message, impl) {
  const off = registry.register(manifest, impl ?? implFor(manifest));
  const entry = registry.list().at(-1);
  assert.equal(`${entry.state}${entry.block ? `/${entry.block.code}` : ''}`, 'active', `${message}: state`);
  off();
  return entry;
}

// ---------------------------------------------------------------------------
// 登録・解除・知らせ
// ---------------------------------------------------------------------------
section('register returns a disposer and list shows the entry', async () => {
  const { registry } = makeTable();
  const manifest = manifestOf({ futureField: { kept: [1, 2, 3] } });
  const impl = implFor(manifest);
  const off = registry.register(manifest, impl);
  assert.equal(typeof off, 'function');
  let list = registry.list();
  assert.equal(list.length, 1);
  const [entry] = list;
  assert.equal(typeof entry.key, 'string');
  assert.equal(entry.id, '@example/alpha');
  assert.equal(entry.state, 'active');
  assert.equal(entry.block, undefined);
  assert.deepEqual(entry.manifest, manifest, 'manifest is kept, unknown fields included');
  assert.notEqual(entry.manifest, manifest, 'manifest is a copy');
  assert.ok(Object.isFrozen(entry) && Object.isFrozen(entry.manifest) && Object.isFrozen(entry.manifest.futureField.kept));
  assert.notEqual(registry.list(), list, 'list returns a new array each time');
  assert.equal(registry.list()[0], entry, 'an unchanged entry keeps its snapshot');
  assert.ok(Object.isFrozen(registry) && Object.isFrozen(registry.host));

  off();
  assert.equal(registry.list().length, 0, 'disposer removes the entry');
  const off2 = registry.register(manifest, impl);
  list = registry.list();
  assert.equal(list.length, 1);
  assert.notEqual(list[0].key, entry.key, 'registering again issues a new key');
  off();
  assert.equal(registry.list().length, 1, 'a stale disposer must not remove the newer entry');
  assert.equal(registry.list()[0].key, list[0].key);
  off2();
  off2();
  assert.equal(registry.list().length, 0);
});

section('changes made in one synchronous step are announced once', async () => {
  const { registry } = makeTable();
  const seen = [];
  const unsubscribe = registry.subscribe(() => seen.push(states(registry)));
  const offA = add(registry, plain('@example/a'));
  add(registry, plain('@example/b'));
  add(registry, plain('@example/c'));
  assert.equal(seen.length, 0, 'the notice is deferred to the end of the microtask');
  await flush();
  assert.equal(seen.length, 1, 'three registrations in one step: one notice');
  assert.deepEqual(seen[0], ['@example/a:active', '@example/b:active', '@example/c:active']);

  const keyBefore = registry.list()[0].key;
  offA();
  add(registry, plain('@example/a'));
  await flush();
  assert.equal(seen.length, 2, 'remove and register again in one step: one notice');
  assert.deepEqual(seen[1], ['@example/b:active', '@example/c:active', '@example/a:active'], 'the notice shows the final shape');
  assert.notEqual(registry.list().at(-1).key, keyBefore);

  // list() が変わらない操作では知らせない
  offA();
  registry.setEntitlementVerifier(null);
  registry.host.reportProgress('unknown', { message: 'x' });
  registry.list();
  await flush();
  assert.equal(seen.length, 2, 'operations that leave list() unchanged are not announced');

  unsubscribe();
  unsubscribe();
  add(registry, plain('@example/d'));
  await flush();
  assert.equal(seen.length, 2, 'an unsubscribed listener is not called');

  // 聞き手の 1 つが例外でも、ほかへ届く
  let reached = 0;
  registry.subscribe(() => {
    throw new Error('listener failure');
  });
  registry.subscribe(() => {
    reached += 1;
  });
  const logged = await quietErrors(async () => {
    add(registry, plain('@example/e'));
    await flush();
  });
  assert.equal(reached, 1, 'a throwing listener does not stop the others');
  assert.equal(logged.length, 1, 'the listener failure is logged');
});

section('listeners can register, unregister and subscribe during a notice', async () => {
  const { registry } = makeTable();
  const seen = [];
  let first = true;
  registry.subscribe(() => {
    seen.push(['L1', states(registry)]);
    if (!first) return;
    first = false;
    offL2();
    registry.subscribe(() => seen.push(['L3', states(registry)]));
    add(registry, plain('@example/second'));
  });
  const offL2 = registry.subscribe(() => seen.push(['L2', states(registry)]));

  add(registry, plain('@example/first'));
  await flush();
  const both = ['@example/first:active', '@example/second:active'];
  assert.deepEqual(
    seen,
    [
      // 最初の知らせ: 外された聞き手も、その巡に足した聞き手も呼ばれない
      ['L1', ['@example/first:active']],
      // 知らせの中の登録のための、次の知らせ（ちょうど 1 回）
      ['L1', both],
      ['L3', both],
    ],
    'the first notice reaches L1 only, and the registration made inside it is announced once',
  );
  await flush();
  await sleep(5);
  assert.equal(seen.length, 3, 'no further notice');
});

section('an entry listed while it is being checked shows the result of the check afterwards', async () => {
  /** name の欄を、読まれた時に onRead() を呼ぶ getter にする */
  const readingName = (manifest, onRead) =>
    Object.defineProperty(manifest, 'name', {
      enumerable: true,
      get() {
        onRead();
        return 'Alpha';
      },
    });

  {
    // このホストの版に合わない manifest が、検査の途中で一覧を読む
    const { registry } = makeTable();
    const noticed = [];
    registry.subscribe(() => noticed.push(registry.list()));
    let held;
    const manifest = readingName(plain('@example/alpha', { requires: { host: { 'maplat-editor': '>=9' } } }), () => {
      held ??= registry.list();
    });
    add(registry, manifest, implFor(plain('@example/alpha')));
    assert.equal(held.length, 1, 'the entry is in the table while it is being checked');
    const [early] = held;
    assert.equal(early.id, '', 'during the check: no id yet');
    assert.equal(`${early.state}/${early.block.code}`, 'blocked/invalid-manifest', 'during the check: blocked');

    const [entry] = registry.list();
    assert.equal(entry.id, '@example/alpha', 'after the check: id');
    assert.equal(entry.manifest.name, 'Alpha', 'after the check: manifest');
    assert.equal(`${entry.state}/${entry.block.code}`, 'blocked/host-version', 'after the check: the reason found by the check');
    assert.notEqual(entry, early, 'the entry handed out during the check is a different object');
    assert.equal(early.id, '', 'the entry handed out during the check is not rewritten');
    assert.deepEqual(early.manifest, {});
    assert.equal(early.block.code, 'invalid-manifest');

    await flush();
    assert.equal(noticed.length, 1, 'one registration is announced once');
    assert.equal(noticed[0][0].id, '@example/alpha', 'the notice sees the result of the check');
    assert.equal(noticed[0][0].block.code, 'host-version');
  }
  {
    // 宣言した id の関数が無い実装が、検査の途中で一覧を読む
    const { registry } = makeTable();
    const impl = Object.defineProperty({}, 'actions', {
      enumerable: true,
      get() {
        registry.list();
        return {};
      },
    });
    add(registry, plain('@example/beta'), impl);
    const [entry] = registry.list();
    assert.equal(entry.id, '@example/beta', 'implementation mismatch: id');
    assert.equal(entry.manifest.name, 'Alpha', 'implementation mismatch: manifest');
    assert.equal(`${entry.state}/${entry.block.code}`, 'blocked/invalid-manifest', 'implementation mismatch: state');
  }
  {
    // editor でない kind の manifest が、検査の途中で画面の側の取り出し口の一覧を読む
    const { registry, port } = makeTable();
    const manifest = readingName(plain('@example/gamma', { kind: 'core' }), () => port.list());
    add(registry, manifest, {});
    assert.equal(registry.list()[0].id, '@example/gamma', 'read through the port: the registry list shows the id');
    assert.equal(port.list()[0].id, '@example/gamma', 'read through the port: the port list shows the id');
    assert.equal(port.list()[0].manifest.kind, 'core');
  }
  {
    // 検査に通る manifest でも同じ
    const { registry } = makeTable();
    let held;
    const manifest = readingName(plain('@example/delta'), () => {
      held ??= registry.list();
    });
    add(registry, manifest, implFor(plain('@example/delta')));
    assert.equal(held[0].id, '');
    assert.deepEqual(states(registry), ['@example/delta:active'], 'an entry that passes the check is active');
    assert.equal(registry.list()[0].manifest.name, 'Alpha');
  }
});

// ---------------------------------------------------------------------------
// 登録のときの検査
// ---------------------------------------------------------------------------
section('register never throws and keeps a blocked entry for unusable manifests', async () => {
  const { registry } = makeTable();
  const cyclic = manifestOf();
  cyclic.self = cyclic;
  const cases = [
    ['undefined', undefined, ''],
    ['null', null, ''],
    ['a number', 5, ''],
    ['an array', [manifestOf()], ''],
    ['a function inside', manifestOf({ extra: () => 1 }), '@example/alpha'],
    ['a cyclic value', cyclic, '@example/alpha'],
    ['a Map', manifestOf({ extra: new Map([['a', 1]]) }), '@example/alpha'],
    ['a Set', manifestOf({ extra: new Set([1]) }), '@example/alpha'],
    ['a Date', manifestOf({ extra: new Date(0) }), '@example/alpha'],
    ['a BigInt', manifestOf({ extra: 1n }), '@example/alpha'],
    ['a typed array', manifestOf({ extra: new Uint8Array(2) }), '@example/alpha'],
    ['an ArrayBuffer', manifestOf({ extra: new ArrayBuffer(2) }), '@example/alpha'],
    ['undefined inside', manifestOf({ extra: undefined }), '@example/alpha'],
    ['undefined in an array', manifestOf({ extra: [1, undefined] }), '@example/alpha'],
    ['NaN', manifestOf({ extra: Number.NaN }), '@example/alpha'],
    ['Infinity', manifestOf({ extra: Number.POSITIVE_INFINITY }), '@example/alpha'],
    ['a class instance', manifestOf({ extra: new (class Box {})() }), '@example/alpha'],
    ['a symbol key', manifestOf({ [Symbol('s')]: 1 }), '@example/alpha'],
    ['a sparse array', manifestOf({ extra: new Array(3) }), '@example/alpha'],
    [
      'a throwing getter',
      Object.defineProperty(manifestOf(), 'extra', {
        enumerable: true,
        get() {
          throw new Error('getter failure');
        },
      }),
      '@example/alpha',
    ],
    ['a non-string id inside a non-JSON manifest', manifestOf({ id: 7, extra: new Map() }), ''],
  ];
  for (const [label, manifest, id] of cases) {
    const entry = expectBlocked(registry, manifest, 'invalid-manifest', label, {});
    assert.equal(entry.id, id, `${label}: id of the blocked entry`);
    assert.deepEqual(entry.manifest, {}, `${label}: manifest of an entry that could not be copied`);
  }

  // 深さ: 32 ちょうどは通り、33 は落ちる
  expectActive(registry, manifestWithDepth(32), 'depth 32');
  expectBlocked(registry, manifestWithDepth(33), 'invalid-manifest', 'depth 33');

  // 大きさ: UTF-8 のバイト数で 262144 ちょうどは通り、1 つ超えると落ちる
  const exact = manifestWithBytes(262144);
  assert.equal(utf8Bytes(exact), 262144);
  expectActive(registry, exact, '262144 bytes');
  expectBlocked(registry, manifestWithBytes(262145), 'invalid-manifest', '262145 bytes');
  const wide = manifestOf({ pad: 'あ'.repeat(100000) });
  assert.ok(JSON.stringify(wide).length < 262144 && utf8Bytes(wide) > 262144);
  expectBlocked(registry, wide, 'invalid-manifest', 'size is measured in UTF-8 bytes, not characters');

  // 読むたびに違う値を返す getter でも、検査した値と持つ値が同じ
  let reads = 0;
  const shifting = manifestOf();
  Object.defineProperty(shifting, 'kind', {
    enumerable: true,
    get() {
      reads += 1;
      return reads === 1 ? 'editor' : 'core';
    },
  });
  const entry = expectActive(registry, shifting, 'a getter is read once', implFor(manifestOf()));
  assert.equal(reads, 1, 'each property is read exactly once');
  assert.equal(entry.manifest.kind, 'editor', 'the kept copy is the value that was checked');

  // 配列も同じ: 要素を読むのは 1 回で、持つのは検査した値の写し
  const declaration = { id: 'go', title: 'Go', places: ['mapEdit.header'] };
  const broken = { ...declaration, places: [] };
  let elementReads = 0;
  const shiftingActions = [];
  Object.defineProperty(shiftingActions, 0, {
    enumerable: true,
    configurable: true,
    get() {
      elementReads += 1;
      return elementReads === 1 ? declaration : broken;
    },
  });
  const viaGetter = expectActive(
    registry,
    manifestOf({ contributes: { editor: { actions: shiftingActions } } }),
    'an array element getter is read once',
    implFor(manifestOf()),
  );
  const keptViaGetter = viaGetter.manifest.contributes.editor.actions;
  assert.equal(elementReads, 1, 'each array element is read exactly once');
  assert.deepEqual(keptViaGetter, [declaration], 'the kept array holds the value that was checked');
  assert.notEqual(keptViaGetter[0], declaration, 'the kept element is a copy');
  assert.ok(Object.isFrozen(keptViaGetter) && Object.isFrozen(keptViaGetter[0]), 'the kept array is frozen');

  // 配列の Proxy: length と各要素を読むのは 1 回ずつ
  const proxyReads = {};
  const proxyTarget = [declaration];
  const proxiedActions = new Proxy(proxyTarget, {
    get(target, key, receiver) {
      if (typeof key === 'string') proxyReads[key] = (proxyReads[key] ?? 0) + 1;
      if (key === '0') return proxyReads[key] === 1 ? declaration : broken;
      return Reflect.get(target, key, receiver);
    },
  });
  const viaProxy = expectActive(
    registry,
    manifestOf({ contributes: { editor: { actions: proxiedActions } } }),
    'an array proxy is read once per element',
    implFor(manifestOf()),
  );
  const keptViaProxy = viaProxy.manifest.contributes.editor.actions;
  assert.deepEqual(proxyReads, { length: 1, 0: 1 }, 'length and each element are read exactly once');
  assert.deepEqual(keptViaProxy, [declaration]);
  assert.ok(!types.isProxy(keptViaProxy), 'the kept array is not the proxy');
  assert.notEqual(keptViaProxy, proxyTarget, 'the kept array is not the array behind the proxy');
  assert.ok(Object.isFrozen(keptViaProxy));
});

section('manifest schema checks', async () => {
  const { registry } = makeTable();
  const without = (field) => {
    const manifest = manifestOf();
    delete manifest[field];
    return manifest;
  };
  for (const field of ['manifestVersion', 'id', 'version', 'name', 'kind', 'license']) {
    expectBlocked(registry, without(field), 'invalid-manifest', `missing ${field}`);
  }
  const rejected = [
    ['id with a double underscore', { id: '@example__x/alpha' }],
    ['id that is a reserved device name', { id: '@example/con' }],
    ['id that is a reserved device name in another case', { id: '@example/CoN' }],
    ['scope that is a reserved device name', { id: '@LPT1/alpha' }],
    ['id part ending in a dot', { id: '@example/alpha.' }],
    ['id without a scope', { id: 'alpha' }],
    ['version with two parts', { version: '1.0' }],
    ['version with a leading zero', { version: '01.0.0' }],
    ['license ending in an operator', { license: 'MIT OR' }],
    ['license with an unclosed parenthesis', { license: '(MIT OR Apache-2.0' }],
    ['license with an unopened parenthesis', { license: 'MIT OR Apache-2.0)' }],
    ['license with crossed parentheses', { license: ')MIT(' }],
    ['unknown manifestVersion', { manifestVersion: 2 }],
    ['name that is an empty string', { name: '' }],
    ['name that is an empty object', { name: {} }],
    ['editor kind with neither entry nor contributes', { contributes: undefined }],
    ['entry that climbs out', { entry: '../main.js' }],
    ['entry with a scheme', { entry: 'https://example.invalid/main.js' }],
    ['entitlement without requiredEntitlement', { entitlement: { productId: 'example-product' } }],
    ['requires.host with a non-string range', { requires: { host: { 'maplat-editor': 1 } } }],
    ['permissions with duplicates', { permissions: ['network', 'network'] }],
    ['permissions with an upper-case letter', { permissions: ['Network'] }],
    ['requires.supports with an upper-case letter', { requires: { supports: ['Mapbox'] } }],
    ['contributes.iconSets that is empty', { contributes: { iconSets: [] } }],
    ['an icon set without icons', { contributes: { iconSets: [{ setId: 'pins' }] } }],
    ['an icon with an extension that is not png or svg', { contributes: { iconSets: [{ setId: 'pins', icons: [{ id: 'red', ext: 'gif' }] }] } }],
    ['integrity.files with a value that is not an SRI string', { integrity: { files: { 'a.js': 'md5-x' } } }],
  ];
  for (const [label, overrides] of rejected) {
    const manifest = manifestOf(overrides);
    for (const key of Object.keys(manifest)) if (manifest[key] === undefined) delete manifest[key];
    const entry = expectBlocked(registry, manifest, 'invalid-manifest', label);
    assert.deepEqual(entry.manifest, manifest, `${label}: the copied manifest stays on the blocked entry`);
  }
  const accepted = [
    ['id in upper case', { id: '@Example/Alpha' }],
    ['prerelease version', { version: '1.0.0-rc.1+build.5' }],
    ['license with balanced parentheses', { license: '(MIT OR Apache-2.0) AND CC-BY-4.0' }],
    ['localized name', { name: { en: 'Alpha', ja: 'アルファ' } }],
    ['entry only', { entry: 'main.js', contributes: undefined }],
    ['unknown fields', { futureField: { any: ['thing', 1, null, true] } }],
  ];
  for (const [label, overrides] of accepted) {
    const manifest = manifestOf(overrides);
    for (const key of Object.keys(manifest)) if (manifest[key] === undefined) delete manifest[key];
    const entry = expectActive(registry, manifest, label);
    assert.deepEqual(entry.manifest, manifest, `${label}: manifest is preserved`);
  }

  // Schema のすべての語を解釈器が知っている。知らない語は黙って読み飛ばさない
  assert.doesNotThrow(() => api.assertSchemaSupported(api.pluginManifestSchema));
  assert.throws(() => api.assertSchemaSupported({ ...api.pluginManifestSchema, maxLength: 3 }), /maxLength/);
  assert.throws(() => api.assertSchemaSupported({ properties: { a: { allOf: [{ format: 'uri' }] } } }), /format/);
  assert.throws(() => api.validateJsonSchemaSubset({ type: 'object', dependentRequired: {} }, {}), /dependentRequired/);
  assert.throws(() => api.validateJsonSchemaSubset({ type: 'integer' }, 1), /integer/);
  assert.equal(api.validateJsonSchemaSubset(api.pluginManifestSchema, manifestOf()), true);
  assert.equal(api.validateJsonSchemaSubset(api.pluginManifestSchema, manifestOf({ id: 'alpha' })), false);
});

section('only the editor kind is accepted', async () => {
  const { registry } = makeTable();
  const core = {
    manifestVersion: 1,
    id: '@example/overlay',
    version: '1.0.0',
    name: 'Overlay',
    kind: 'core',
    license: 'MIT',
    entry: 'overlay.js',
    contributes: { element: 'example-overlay', slots: ['overlay'] },
  };
  const ui = { ...core, kind: 'ui', contributes: { element: 'example-panel', slots: ['panel'] } };
  assert.equal(api.validateJsonSchemaSubset(api.pluginManifestSchema, core), true, 'the schema itself accepts a core manifest');
  assert.equal(api.validateJsonSchemaSubset(api.pluginManifestSchema, ui), true, 'the schema itself accepts a ui manifest');
  expectBlocked(registry, core, 'invalid-manifest', 'kind core', {});
  expectBlocked(registry, ui, 'invalid-manifest', 'kind ui', {});
  expectBlocked(
    registry,
    { ...core, contributes: { ...core.contributes, editor: { actions: [] } } },
    'invalid-manifest',
    'editor contributions on a core manifest',
    {},
  );
});

section('host version is compared without its prerelease tag', async () => {
  const cases = [
    ['1.3.0-rc.1', '>=1.3 <2', 'active'],
    ['1.3.0-rc.1', '>=1.3.0 <2', 'active'],
    ['1.3.0', '>=1.3 <2', 'active'],
    ['1.3.0', '>=1.3.0 <2', 'active'],
    ['2.0.0-rc.1', '>=1.3 <2', 'blocked/host-version'],
    ['2.0.0-rc.1', '>=1.3.0 <2', 'blocked/host-version'],
    ['1.3.0', '>=1.4', 'blocked/host-version'],
    ['1.3.0', 'not a range', 'blocked/host-version'],
  ];
  for (const [hostVersion, range, expected] of cases) {
    const { registry } = makeTable({ hostVersion });
    const { key } = addKeyed(registry, plain('@example/alpha', { requires: { host: { 'maplat-editor': range } } }));
    assert.equal(stateOf(registry, key), expected, `host ${hostVersion} against ${range}`);
  }
  const { registry } = makeTable({ hostVersion: '1.3.0' });
  expectActive(registry, plain('@example/alpha', { requires: { host: {} } }), 'no row for this host');
  expectActive(registry, plain('@example/alpha', { requires: { supports: ['mapbox'] } }), 'no host table at all');
  expectActive(
    registry,
    plain('@example/alpha', { requires: { host: { '@maplat/ui': '>=99', '@maplat/core': 'not a range' } } }),
    'rows for other hosts are not read',
  );
});

section('editor contribution declarations are checked', async () => {
  const { registry } = makeTable();
  const withEditor = (editor, extra = {}) => manifestOf({ contributes: { editor, ...extra } });
  const action = (overrides = {}) => ({ id: 'go', title: 'Go', places: ['mapEdit.header'], ...overrides });
  const source = (overrides = {}) => ({ id: 'pick', title: 'Pick', place: 'asset', ...overrides });
  const rejected = [
    ['duplicate action ids', { actions: [action(), action()] }],
    ['duplicate source ids', { sources: [source(), source()] }],
    ['requireClean false without refreshAfter none', { actions: [action({ requireClean: false })] }],
    ['refreshAfter with another value', { actions: [action({ refreshAfter: 'all' })] }],
    ['an empty contribution object', {}],
    ['only reserved fields', { storage: { a: 1 }, panels: [1] }],
    ['empty actions and sources', { actions: [], sources: [] }],
    ['actions that is not an array', { actions: { go: action() } }],
    ['sources that is not an array', { sources: 'asset' }],
    ['an action that is not an object', { actions: ['go'] }],
    ['a source that is not an object', { sources: [null] }],
    ['action id in upper case', { actions: [action({ id: 'Go' })] }],
    ['action id starting with a digit', { actions: [action({ id: '1go' })] }],
    ['empty action id', { actions: [action({ id: '' })] }],
    ['missing action id', { actions: [{ title: 'Go', places: ['mapEdit.header'] }] }],
    ['source id in upper case', { sources: [source({ id: 'Pick' })] }],
    ['action title that is a number', { actions: [action({ title: 5 })] }],
    ['action title that is an empty string', { actions: [action({ title: '' })] }],
    ['action title with a non-string value', { actions: [action({ title: { en: 5 } })] }],
    ['missing action title', { actions: [{ id: 'go', places: ['mapEdit.header'] }] }],
    ['source title that is an empty object', { sources: [source({ title: {} })] }],
    ['places that is not an array', { actions: [action({ places: 'mapEdit.header' })] }],
    ['empty places', { actions: [action({ places: [] })] }],
    ['places with a non-string element', { actions: [action({ places: ['mapEdit.header', 5] })] }],
    ['missing places', { actions: [{ id: 'go', title: 'Go' }] }],
    ['place that is not a string', { sources: [source({ place: ['asset'] })] }],
    ['missing place', { sources: [{ id: 'pick', title: 'Pick' }] }],
    ['requireClean that is not a boolean', { actions: [action({ requireClean: 'no' })] }],
    ['confirm that is not an object', { actions: [action({ confirm: 'Sure?' })] }],
    ['confirm without a message', { actions: [action({ confirm: {} })] }],
    ['confirm message that is not localized', { actions: [action({ confirm: { message: 5 } })] }],
    ['confirm destructive that is not a boolean', { actions: [action({ confirm: { message: 'Sure?', destructive: 'yes' } })] }],
    ['exportHooks that is not an object', { exportHooks: ['map'] }],
    ['exportHooks targets that is not an array', { exportHooks: { targets: 'map' } }],
    ['empty exportHooks targets', { exportHooks: { targets: [] } }],
    ['exportHooks targets with another value', { exportHooks: { targets: ['map', 'layer'] } }],
    ['exportHooks without targets', { exportHooks: {} }],
  ];
  for (const [label, editor] of rejected) {
    expectBlocked(registry, withEditor(editor), 'invalid-manifest', label);
  }
  const accepted = [
    ['requireClean false with refreshAfter none', { actions: [action({ requireClean: false, refreshAfter: 'none' })] }],
    ['requireClean true alone', { actions: [action({ requireClean: true })] }],
    ['refreshAfter none alone', { actions: [action({ refreshAfter: 'none' })] }],
    ['confirm with a localized message', { actions: [action({ confirm: { message: { en: 'Sure?' }, destructive: true } })] }],
    ['the same id in actions and in sources', { actions: [action({ id: 'same' })], sources: [source({ id: 'same' })] }],
    ['reserved fields beside a real declaration', { actions: [action()], storage: 5, panels: 'later' }],
    ['exportHooks alone', { exportHooks: { targets: ['map', 'app'] } }],
  ];
  for (const [label, editor] of accepted) {
    expectActive(registry, withEditor(editor), label);
  }
  // 空の宣言でも、ほかの宣言か entry があれば通る
  const iconSets = [{ setId: 'pins', icons: [{ id: 'red', ext: 'png' }] }];
  expectActive(registry, withEditor({}, { iconSets }), 'an empty contribution object beside iconSets');
  expectActive(registry, manifestOf({ entry: 'main.js', contributes: { editor: { storage: 1 } } }), 'an empty contribution object beside entry');
});

section('declared ids need implementation functions', async () => {
  const { registry, port } = makeTable();
  const manifest = manifestOf({
    contributes: {
      editor: {
        actions: [{ id: 'go', title: 'Go', places: ['mapEdit.header'] }],
        sources: [{ id: 'pick', title: 'Pick', place: 'asset' }],
      },
    },
  });
  const good = () => implFor(manifest);
  const broken = [
    ['impl that is undefined', undefined],
    ['impl that is null', null],
    ['impl that is a string', 'impl'],
    ['no actions', { sources: good().sources }],
    ['action missing', { actions: {}, sources: good().sources }],
    ['action without run', { actions: { go: { canRun: async () => ({}) } }, sources: good().sources }],
    ['action whose canRun is not a function', { actions: { go: { canRun: true, run: async () => ({ ok: true }) } }, sources: good().sources }],
    ['source missing', { actions: good().actions, sources: {} }],
    ['source without pick', { actions: good().actions, sources: { pick: { list: async () => ({ items: [] }) } } }],
    ['source whose list is not a function', { actions: good().actions, sources: { pick: { list: 1, pick: async () => ({ err: 'x' }) } } }],
    [
      'getter on impl.actions that throws',
      Object.defineProperty({ sources: good().sources }, 'actions', {
        get() {
          throw new Error('impl getter failure');
        },
      }),
    ],
    [
      'getter on impl.actions[id] that throws',
      {
        sources: good().sources,
        actions: Object.defineProperty({}, 'go', {
          get() {
            throw new Error('impl getter failure');
          },
        }),
      },
    ],
    [
      'impl proxy that throws on every read',
      new Proxy(
        {},
        {
          get() {
            throw new Error('impl proxy failure');
          },
        },
      ),
    ],
  ];
  for (const [label, impl] of broken) {
    let off;
    assert.doesNotThrow(() => {
      off = registry.register(manifest, impl);
    }, `${label}: register must not throw`);
    const entry = registry.list().at(-1);
    assert.equal(`${entry.state}/${entry.block?.code}`, 'blocked/invalid-manifest', label);
    off();
  }
  // 宣言に無い実装のキーは見ない
  expectActive(registry, manifest, 'extra implementation keys are ignored', {
    ...good(),
    actions: { ...good().actions, undeclared: 5 },
    exportHooks: 'not declared, not read',
  });

  // 置き場が未知だけの操作も実装が要り、実装があれば active で、どの置き場にも出ない
  const elsewhere = manifestOf({
    id: '@example/elsewhere',
    contributes: { editor: { actions: [{ id: 'far', title: 'Far', places: ['future.place'] }] } },
  });
  expectBlocked(registry, elsewhere, 'invalid-manifest', 'an action in an unknown place still needs its functions', {});
  const { key } = addKeyed(registry, elsewhere);
  assert.equal(stateOf(registry, key), 'active');
  for (const place of ['mapEdit.header', 'assetList.row', 'mapList.row', 'future.place']) {
    assert.deepEqual(api.activeContributions(port.list(), 'actions', place), [], `nothing is offered at ${place}`);
  }

  // exportHooks: 宣言したら options・validate が要る。表はどちらも呼ばない
  const hooks = manifestOf({ id: '@example/hooks', contributes: { editor: { exportHooks: { targets: ['map'] } } } });
  expectBlocked(registry, hooks, 'invalid-manifest', 'exportHooks declared without an implementation', {});
  expectBlocked(registry, hooks, 'invalid-manifest', 'exportHooks without validate', { exportHooks: { options: async () => [] } });
  expectBlocked(registry, hooks, 'invalid-manifest', 'exportHooks whose options is not a function', {
    exportHooks: { options: [], validate: async () => ({ result: 'pass' }) },
  });
  const hooksImpl = implFor(hooks);
  const hooksEntry = addKeyed(registry, hooks, hooksImpl);
  assert.equal(stateOf(registry, hooksEntry.key), 'active');
  await flush();
  hooksEntry.off();
  await flush();
  assert.deepEqual(hooksImpl.calls, { options: 0, validate: 0 }, 'the table never calls the export hooks');
});

// ---------------------------------------------------------------------------
// 重複と繰り上げ
// ---------------------------------------------------------------------------
section('a second entry with the same id is a duplicate until the first one leaves', async () => {
  const { registry } = makeTable();
  const a = addKeyed(registry, plain('@example/twin'));
  const b = addKeyed(registry, plain('@Example/Twin'));
  const c = addKeyed(registry, plain('@EXAMPLE/TWIN'));
  assert.deepEqual(states(registry), ['@example/twin:active', '@Example/Twin:blocked/duplicate', '@EXAMPLE/TWIN:blocked/duplicate']);

  b.off();
  assert.equal(stateOf(registry, c.key), 'blocked/duplicate', 'removing a duplicate does not promote another duplicate');
  assert.equal(stateOf(registry, a.key), 'active');

  const d = addKeyed(registry, plain('@example/twin'));
  assert.equal(stateOf(registry, d.key), 'blocked/duplicate');
  a.off();
  assert.equal(stateOf(registry, c.key), 'active', 'the earliest registered duplicate is promoted');
  assert.equal(stateOf(registry, d.key), 'blocked/duplicate');
  assert.deepEqual(registry.list().map((entry) => entry.key), [c.key, d.key], 'keys do not change on promotion');

  // ほかの id は関わらない
  const other = addKeyed(registry, plain('@example/other'));
  assert.equal(stateOf(registry, other.key), 'active');
});

section('promotion moves on to the next duplicate when the promoted entry ends up blocked', async () => {
  // 検証器が無い: 繰り上げた項目が no-verifier で止まったら、次が上がる
  {
    const { registry } = makeTable();
    const a = addKeyed(registry, plain('@example/chain'));
    const b = addKeyed(registry, entitled('@example/chain'));
    const c = addKeyed(registry, plain('@example/chain'));
    const d = addKeyed(registry, plain('@example/chain'));
    a.off();
    assert.equal(stateOf(registry, b.key), 'blocked/no-verifier');
    assert.equal(stateOf(registry, c.key), 'active', 'the next duplicate is promoted in the same step');
    assert.equal(stateOf(registry, d.key), 'blocked/duplicate', 'promotion stops once an entry is active');
  }
  // 検証器がある: checking を経て不許可・確かめられない、になったら、その時に次が上がる
  for (const [label, settle] of [
    ['denied', (verifier) => verifier.answer(DENY)],
    ['rejected', async (verifier) => {
      verifier.pending.shift().reject(new Error('verifier failure'));
      await flush();
    }],
  ]) {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, plain('@example/chain'));
    const b = addKeyed(registry, entitled('@example/chain'));
    const c = addKeyed(registry, plain('@example/chain'));
    a.off();
    assert.equal(stateOf(registry, b.key), 'checking', label);
    assert.equal(stateOf(registry, c.key), 'blocked/duplicate', `${label}: the next one waits while the promoted entry is checking`);
    await settle(verifier);
    assert.equal(stateOf(registry, b.key), 'blocked/entitlement', label);
    assert.equal(stateOf(registry, c.key), 'active', `${label}: the next duplicate is promoted when the promoted entry is refused`);
  }
  // 繰り上げた項目が checking の間に外されても、次が上がる
  {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, plain('@example/chain'));
    const b = addKeyed(registry, entitled('@example/chain'));
    const c = addKeyed(registry, plain('@example/chain'));
    a.off();
    assert.equal(stateOf(registry, b.key), 'checking');
    b.off();
    assert.equal(stateOf(registry, c.key), 'active', 'removing the promoted entry while it is checking promotes the next');
  }
  // 繰り上げた項目が checking の間に検証器が無くなっても、次が上がる
  {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, plain('@example/chain'));
    const b = addKeyed(registry, entitled('@example/chain'));
    const c = addKeyed(registry, plain('@example/chain'));
    a.off();
    registry.setEntitlementVerifier(null);
    assert.equal(stateOf(registry, b.key), 'blocked/no-verifier');
    assert.equal(stateOf(registry, c.key), 'active', 'losing the verifier while the promoted entry is checking promotes the next');
  }
  // 繰り上げた項目が active に決まったら、残りは duplicate のまま。その後に席を失っても続きは無い
  {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, plain('@example/chain'));
    const b = addKeyed(registry, entitled('@example/chain'));
    const c = addKeyed(registry, plain('@example/chain'));
    a.off();
    await verifier.answer(ALLOW);
    assert.equal(stateOf(registry, b.key), 'active');
    assert.equal(stateOf(registry, c.key), 'blocked/duplicate');
    verifier.notify();
    await verifier.answer(DENY);
    assert.equal(stateOf(registry, b.key), 'blocked/entitlement');
    assert.equal(stateOf(registry, c.key), 'blocked/duplicate', 'a finished promotion does not resume when the entry is refused later');
  }
});

section('an entry removed while it is rechecked for promotion does not take the seat', async () => {
  const { registry, port } = makeTable();
  const a = addKeyed(registry, plain('@example/chain'));

  // 実装の actions を 2 回目に読まれた時（繰り上げのやり直しの検査）に、自分の登録を外すプラグイン
  const manifest = plain('@example/chain');
  const impl = implFor(manifest);
  const actions = impl.actions;
  let reads = 0;
  Object.defineProperty(impl, 'actions', {
    enumerable: true,
    get() {
      reads += 1;
      if (reads === 2) b.off();
      return actions;
    },
  });
  const b = addKeyed(registry, manifest, impl);
  const c = addKeyed(registry, plain('@example/chain'));
  assert.equal(reads, 1, 'the implementation is read once when it is registered');
  assert.deepEqual(
    [a, b, c].map((item) => stateOf(registry, item.key)),
    ['active', 'blocked/duplicate', 'blocked/duplicate'],
  );

  a.off();
  assert.equal(reads, 2, 'the first duplicate is rechecked');
  assert.deepEqual(registry.list().map((entry) => entry.key), [c.key], 'the entry that removed itself is gone');
  assert.equal(stateOf(registry, c.key), 'active', 'the next duplicate is promoted instead');
  assert.equal(port.implOf(b.key), null, 'the removed entry is not active');

  // 席は、残った項目のもの
  const d = addKeyed(registry, plain('@example/chain'));
  assert.equal(stateOf(registry, d.key), 'blocked/duplicate', 'the seat is held by the promoted entry');
  c.off();
  assert.equal(stateOf(registry, d.key), 'active');
});

// ---------------------------------------------------------------------------
// 権利
// ---------------------------------------------------------------------------
section('entitlement is verified only for entries that declare one', async () => {
  const { registry } = makeTable();
  const verifier = makeVerifier();
  registry.setEntitlementVerifier(verifier);
  add(registry, plain('@example/free'));
  assert.equal(verifier.calls.length, 0, 'an entry without an entitlement is never verified');

  const paid = addKeyed(registry, entitled('@example/paid'));
  assert.equal(stateOf(registry, paid.key), 'checking');
  assert.deepEqual(verifier.calls, [{ pluginId: '@example/paid', ...ENTITLEMENT }]);
  await verifier.answer(ALLOW);
  assert.equal(stateOf(registry, paid.key), 'active');

  const refused = addKeyed(registry, entitled('@example/refused'));
  await verifier.answer({ allowed: false, code: 'role', detail: { en: 'Ask an admin' } });
  const entry = registry.list().find((item) => item.key === refused.key);
  assert.equal(entry.state, 'blocked');
  assert.deepEqual(entry.block, { code: 'entitlement', verdict: { allowed: false, code: 'role', detail: { en: 'Ask an admin' } } });
  assert.ok(Object.isFrozen(entry.block) && Object.isFrozen(entry.block.verdict));

  // 検証器が無ければ no-verifier。検証器と登録はどちらが先でも同じ結果
  const late = makeTable().registry;
  const lateEntry = addKeyed(late, entitled('@example/paid'));
  assert.equal(stateOf(late, lateEntry.key), 'blocked/no-verifier');
  assert.equal(late.list()[0].block.verdict, undefined);
  const lateVerifier = makeVerifier();
  late.setEntitlementVerifier(lateVerifier);
  assert.deepEqual(lateVerifier.calls, [{ pluginId: '@example/paid', ...ENTITLEMENT }]);
  await lateVerifier.answer(ALLOW);
  assert.equal(stateOf(late, lateEntry.key), 'active');
});

section('a failed verification blocks the entry and is not retried by the table', async () => {
  const outcomes = [
    ['a synchronous throw', () => {
      throw new Error('verify failure');
    }],
    ['a rejection', () => Promise.reject(new Error('verify failure'))],
    ['an answer that is not an object', () => Promise.resolve('yes')],
    ['an answer without allowed', () => Promise.resolve({})],
    ['a truthy allowed that is not true', () => Promise.resolve({ allowed: 1 })],
    ['a denial with an unknown code', () => Promise.resolve({ allowed: false, code: 'because' })],
    ['a denial without a code', () => Promise.resolve({ allowed: false })],
    ['an answer that is not a promise', () => ({ allowed: 'yes' })],
  ];
  for (const [label, verify] of outcomes) {
    const { registry } = makeTable();
    let calls = 0;
    registry.setEntitlementVerifier({
      verify(request) {
        calls += 1;
        return verify(request);
      },
    });
    let key;
    assert.doesNotThrow(() => {
      key = addKeyed(registry, entitled('@example/paid')).key;
    }, label);
    await flush();
    const entry = registry.list().find((item) => item.key === key);
    assert.deepEqual(entry.block, { code: 'entitlement', verdict: { allowed: false, code: 'unavailable' } }, label);
    await sleep(60);
    assert.equal(calls, 1, `${label}: the table does not retry by itself`);
  }

  // 時間切れ。その後に届いた答えは捨てる
  const { registry } = makeTable();
  const verifier = makeVerifier();
  registry.setEntitlementVerifier(verifier);
  let notices = 0;
  registry.subscribe(() => {
    notices += 1;
  });
  const slow = addKeyed(registry, entitled('@example/slow'));
  await flush();
  assert.equal(stateOf(registry, slow.key), 'checking');
  await sleep(80);
  assert.deepEqual(registry.list()[0].block, { code: 'entitlement', verdict: { allowed: false, code: 'unavailable' } }, 'timeout');
  const noticesAfterTimeout = notices;
  await verifier.answer(ALLOW);
  assert.equal(stateOf(registry, slow.key), 'blocked/entitlement', 'an answer after the timeout is dropped');
  assert.equal(notices, noticesAfterTimeout);
  assert.equal(verifier.calls.length, 1);

  // 答えが間に合えば、後から時間切れにならない
  const quick = addKeyed(registry, entitled('@example/quick'));
  await verifier.answer(ALLOW);
  await sleep(80);
  assert.equal(stateOf(registry, quick.key), 'active', 'the timeout is cancelled once the answer arrives');
});

section('an answer whose then throws is treated as unavailable and never thrown to the caller', async () => {
  // 時間切れを待たずに決まることを見るので、答えを待つ時間は長くする
  const limits = { answerTimeoutMs: 5000 };
  const unavailable = { code: 'entitlement', verdict: { allowed: false, code: 'unavailable' } };
  const blockOf = (registry, key) => registry.list().find((entry) => entry.key === key)?.block;
  /** then が投げる関数になっている、本物の Promise */
  const throwingThen = () => {
    const answer = Promise.resolve(ALLOW);
    answer.then = () => {
      throw new Error('then failure');
    };
    return answer;
  };
  /** 欄を読むと投げる、本物の Promise */
  const throwingGetter = (field) => () =>
    Object.defineProperty(Promise.resolve(ALLOW), field, {
      get() {
        throw new Error(`${field} failure`);
      },
    });
  /** 答え方を後から替えられる検証器 */
  function switchable(answer) {
    const verifier = {
      answer,
      calls: [],
      verify(request) {
        verifier.calls.push(request.pluginId);
        return verifier.answer();
      },
    };
    return verifier;
  }

  // 検証器を置いた時の確かめ直し
  for (const [label, answer] of [
    ['a then that throws', throwingThen],
    ['a then getter that throws', throwingGetter('then')],
    ['a constructor getter that throws', throwingGetter('constructor')],
  ]) {
    const { registry } = makeTable({ limits });
    const one = addKeyed(registry, entitled('@example/one'));
    const two = addKeyed(registry, entitled('@example/two'));
    assert.deepEqual(states(registry), ['@example/one:blocked/no-verifier', '@example/two:blocked/no-verifier'], label);
    const verifier = switchable(answer);
    assert.doesNotThrow(() => registry.setEntitlementVerifier(verifier), `${label}: setEntitlementVerifier must not throw`);
    assert.deepEqual(verifier.calls, ['@example/one', '@example/two'], `${label}: every entry is asked`);
    assert.equal(stateOf(registry, one.key), 'checking', `${label}: the answer is not taken in synchronously`);
    assert.equal(stateOf(registry, two.key), 'checking', label);
    await flush();
    assert.deepEqual(blockOf(registry, one.key), unavailable, `${label}: first entry`);
    assert.deepEqual(blockOf(registry, two.key), unavailable, `${label}: second entry`);
  }
  {
    // 登録を外した時の繰り上げ
    const { registry } = makeTable({ limits });
    const verifier = switchable(() => Promise.resolve(ALLOW));
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, entitled('@example/chain'));
    const b = addKeyed(registry, entitled('@example/chain'));
    await flush();
    assert.deepEqual([a, b].map((item) => stateOf(registry, item.key)), ['active', 'blocked/duplicate']);

    verifier.answer = throwingThen;
    assert.doesNotThrow(() => a.off(), 'the disposer must not throw');
    assert.equal(stateOf(registry, a.key), 'gone');
    assert.equal(stateOf(registry, b.key), 'checking', 'the promoted entry is being checked');
    await flush();
    assert.deepEqual(blockOf(registry, b.key), unavailable, 'the promoted entry');
  }
  {
    // 答えの後の繰り上げ（次の項目の確かめが、前の答えを受け取る処理の中で始まる）
    const { registry } = makeTable({ limits });
    const verifier = switchable(() => Promise.resolve(ALLOW));
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, entitled('@example/chain'));
    const b = addKeyed(registry, entitled('@example/chain'));
    const c = addKeyed(registry, entitled('@example/chain'));
    await flush();
    assert.deepEqual(
      [a, b, c].map((item) => stateOf(registry, item.key)),
      ['active', 'blocked/duplicate', 'blocked/duplicate'],
    );

    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      verifier.answer = () => Promise.resolve(DENY);
      a.off();
      assert.equal(stateOf(registry, b.key), 'checking');
      verifier.answer = throwingThen;
      await flush();
      await flush();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    assert.equal(verifier.calls.length, 3, 'the next duplicate is asked after the refusal');
    assert.equal(unhandled.length, 0, 'no rejection is left unhandled');
    assert.deepEqual(blockOf(registry, b.key), { code: 'entitlement', verdict: DENY });
    assert.deepEqual(blockOf(registry, c.key), unavailable, 'the entry asked after the refusal');
  }
});

section('a recheck keeps the previous state until the new answer arrives', async () => {
  const { registry } = makeTable();
  const verifier = makeVerifier();
  registry.setEntitlementVerifier(verifier);
  const paid = addKeyed(registry, entitled('@example/paid'));
  await verifier.answer(ALLOW);
  const refused = addKeyed(registry, entitled('@example/refused'));
  await verifier.answer(DENY);
  let notices = 0;
  registry.subscribe(() => {
    notices += 1;
  });

  verifier.notify();
  await flush();
  assert.equal(verifier.pending.length, 2, 'the verifier notice rechecks every entitled entry');
  assert.equal(stateOf(registry, paid.key), 'active', 'an active entry stays active during the recheck');
  assert.equal(stateOf(registry, refused.key), 'blocked/entitlement', 'a refused entry stays refused during the recheck');
  await verifier.answer(ALLOW);
  await verifier.answer(DENY);
  assert.equal(notices, 0, 'unchanged answers are not announced');

  verifier.notify();
  await verifier.answer(DENY);
  await verifier.answer(ALLOW);
  assert.equal(stateOf(registry, paid.key), 'blocked/entitlement', 'the state moves when the answer changes');
  assert.equal(stateOf(registry, refused.key), 'active');
  assert.equal(notices, 2);

  // 差し替え: 前の検証器の解除が呼ばれ、active は答えが出るまで active のまま
  const next = makeVerifier();
  registry.setEntitlementVerifier(next);
  assert.equal(verifier.unsubscribed, 1, 'the previous verifier is unsubscribed');
  assert.equal(next.pending.length, 2);
  assert.equal(stateOf(registry, refused.key), 'active');
  assert.equal(stateOf(registry, paid.key), 'blocked/entitlement');
  verifier.notify();
  await flush();
  assert.equal(verifier.calls.length, 6, 'the previous verifier is no longer listened to');
  await next.answer(ALLOW);
  await next.answer(ALLOW);
  assert.equal(stateOf(registry, paid.key), 'active');

  // 同じ物を置き直しても差し替えとして扱う
  registry.setEntitlementVerifier(next);
  assert.equal(next.unsubscribed, 1);
  assert.equal(next.pending.length, 2);
  assert.equal(stateOf(registry, paid.key), 'active');
  // 差し替えの前に出していた答えは使わない
  const replaced = makeVerifier();
  registry.setEntitlementVerifier(replaced);
  await next.answer(DENY);
  await next.answer(DENY);
  assert.equal(stateOf(registry, paid.key), 'active', 'answers of a replaced verifier are dropped');
  await replaced.answer(ALLOW);
  await replaced.answer(ALLOW);
  assert.equal(stateOf(registry, paid.key), 'active');
});

section('removing the verifier blocks entitled entries at once', async () => {
  const { registry } = makeTable();
  const verifier = makeVerifier();
  registry.setEntitlementVerifier(verifier);
  const free = addKeyed(registry, plain('@example/free'));
  const paid = addKeyed(registry, entitled('@example/paid'));
  await verifier.answer(ALLOW);
  const refused = addKeyed(registry, entitled('@example/refused'));
  await verifier.answer(DENY);
  const waiting = addKeyed(registry, entitled('@example/waiting'));
  const twin = addKeyed(registry, entitled('@example/paid'));
  const broken = addKeyed(registry, entitled('@example/broken', { contributes: { editor: {} } }));
  assert.equal(stateOf(registry, twin.key), 'blocked/duplicate');
  assert.equal(stateOf(registry, broken.key), 'blocked/invalid-manifest');
  verifier.notify();
  await flush();
  const callsBefore = verifier.calls.length;

  registry.setEntitlementVerifier(null);
  assert.equal(verifier.unsubscribed, 1);
  assert.equal(stateOf(registry, free.key), 'active', 'an entry without an entitlement does not move');
  assert.equal(stateOf(registry, paid.key), 'blocked/no-verifier');
  assert.equal(stateOf(registry, refused.key), 'blocked/no-verifier');
  assert.equal(stateOf(registry, waiting.key), 'blocked/no-verifier');
  assert.equal(registry.list().find((item) => item.key === refused.key).block.verdict, undefined, 'the earlier answer is forgotten');
  assert.equal(stateOf(registry, twin.key), 'blocked/duplicate', 'a duplicate does not move when the verifier leaves');
  assert.equal(stateOf(registry, broken.key), 'blocked/invalid-manifest');

  // null の前に出していた verify の答えが後から届いても捨てる
  while (verifier.pending.length > 0) await verifier.answer(ALLOW);
  assert.equal(stateOf(registry, paid.key), 'blocked/no-verifier', 'answers requested before the verifier left are dropped');
  assert.equal(stateOf(registry, waiting.key), 'blocked/no-verifier');
  assert.equal(verifier.calls.length, callsBefore);

  // 置き直しても、duplicate・invalid-manifest で止まっている項目は動かない
  const next = makeVerifier();
  registry.setEntitlementVerifier(next);
  assert.equal(stateOf(registry, twin.key), 'blocked/duplicate');
  assert.equal(stateOf(registry, broken.key), 'blocked/invalid-manifest');
  assert.deepEqual(next.calls.map((call) => call.pluginId), ['@example/paid', '@example/refused', '@example/waiting']);
});

section('an entry goes through checking again after the verifier was removed and set again', async () => {
  const { registry } = makeTable();
  const verifier = makeVerifier();
  registry.setEntitlementVerifier(verifier);
  const paid = addKeyed(registry, entitled('@example/paid'));
  await verifier.answer(ALLOW);
  assert.equal(stateOf(registry, paid.key), 'active');
  registry.setEntitlementVerifier(null);
  assert.equal(stateOf(registry, paid.key), 'blocked/no-verifier');
  const next = makeVerifier();
  registry.setEntitlementVerifier(next);
  assert.equal(stateOf(registry, paid.key), 'checking', 'the earlier answer does not carry over a missing verifier');
  await flush();
  assert.equal(stateOf(registry, paid.key), 'checking');
  await next.answer(ALLOW);
  assert.equal(stateOf(registry, paid.key), 'active');
});

// ---------------------------------------------------------------------------
// 検証器が、置かれる途中・確かめの途中で表を呼び返すとき
// ---------------------------------------------------------------------------
section('a verifier that notifies while it is being subscribed is asked once per entry', async () => {
  const { registry } = makeTable();
  const one = addKeyed(registry, entitled('@example/one'));
  const two = addKeyed(registry, entitled('@example/two'));
  assert.equal(stateOf(registry, one.key), 'blocked/no-verifier');
  assert.equal(stateOf(registry, two.key), 'blocked/no-verifier');

  // 置かれる時（subscribe の呼び出しの中）に、同期に知らせる検証器
  const first = makeVerifier({ onSubscribe: (listener) => listener() });
  registry.setEntitlementVerifier(first);
  assert.deepEqual(
    first.calls.map((call) => call.pluginId),
    ['@example/one', '@example/two'],
    'one verification per entry when the verifier is set',
  );
  assert.equal(stateOf(registry, one.key), 'checking');
  assert.equal(stateOf(registry, two.key), 'checking');
  await first.answer(ALLOW);
  await first.answer(ALLOW);
  assert.equal(first.pending.length, 0);
  assert.equal(stateOf(registry, one.key), 'active');
  assert.equal(stateOf(registry, two.key), 'active');

  // 同じ形の 2 つ目の検証器へ差し替える
  const second = makeVerifier({ onSubscribe: (listener) => listener() });
  registry.setEntitlementVerifier(second);
  assert.equal(first.unsubscribed, 1, 'the previous verifier is unsubscribed once');
  assert.deepEqual(
    second.calls.map((call) => call.pluginId),
    ['@example/one', '@example/two'],
    'one verification per entry when the verifier is replaced',
  );
  assert.equal(stateOf(registry, one.key), 'active', 'active entries stay active until the new answer arrives');
  assert.equal(stateOf(registry, two.key), 'active');

  // subscribe が返った後の知らせは、今までどおり 1 回につき 1 巡
  second.notify();
  assert.equal(second.calls.length, 4, 'a notice after subscribing still starts a recheck');
  assert.deepEqual(second.calls.slice(2).map((call) => call.pluginId), ['@example/one', '@example/two']);
  assert.equal(stateOf(registry, one.key), 'active');
  assert.equal(stateOf(registry, two.key), 'active');
});

section('a verifier replaced while it is being subscribed is unsubscribed and never asked', async () => {
  {
    const { registry } = makeTable();
    const paid = addKeyed(registry, entitled('@example/paid'));
    const second = makeVerifier();
    // subscribe の呼び出しの中から、別の検証器へ替える
    const first = makeVerifier({ onSubscribe: () => registry.setEntitlementVerifier(second) });
    registry.setEntitlementVerifier(first);
    assert.equal(first.calls.length, 0, 'the replaced verifier is never asked');
    assert.equal(first.unsubscribed, 1, 'the replaced verifier is unsubscribed once');
    assert.equal(second.calls.length, 1);
    assert.equal(stateOf(registry, paid.key), 'checking');
    await second.answer(DENY);
    assert.equal(stateOf(registry, paid.key), 'blocked/entitlement');

    // 前の検証器が、手元に残した聞き手へ知らせても、確かめ直しは起きない
    assert.equal(first.received.length, 1);
    first.received[0]();
    await flush();
    assert.equal(second.calls.length, 1, 'a notice from the replaced verifier is ignored');
    assert.equal(first.calls.length, 0);

    registry.setEntitlementVerifier(null);
    assert.equal(second.unsubscribed, 1);
    assert.equal(first.unsubscribed, 1, 'the replaced verifier is not unsubscribed twice');
    assert.equal(stateOf(registry, paid.key), 'blocked/no-verifier');
  }
  {
    // subscribe の呼び出しの中から、検証器を外す
    const { registry } = makeTable();
    const paid = addKeyed(registry, entitled('@example/paid'));
    const first = makeVerifier({ onSubscribe: () => registry.setEntitlementVerifier(null) });
    registry.setEntitlementVerifier(first);
    assert.equal(first.unsubscribed, 1, 'a verifier removed while subscribing is unsubscribed once');
    assert.equal(first.calls.length, 0);
    assert.equal(stateOf(registry, paid.key), 'blocked/no-verifier');
    first.received[0]();
    await flush();
    assert.equal(first.calls.length, 0);
    assert.equal(stateOf(registry, paid.key), 'blocked/no-verifier');
    registry.setEntitlementVerifier(null);
    assert.equal(first.unsubscribed, 1);
  }
});

section('a verifier replaced from inside verify hands the recheck over to the new one', async () => {
  const { registry } = makeTable();
  const second = makeVerifier();
  let replaceOnNextVerify = false;
  const first = makeVerifier({
    onVerify: () => {
      if (!replaceOnNextVerify) return;
      replaceOnNextVerify = false;
      registry.setEntitlementVerifier(second);
    },
  });
  registry.setEntitlementVerifier(first);
  const one = addKeyed(registry, entitled('@example/one'));
  const two = addKeyed(registry, entitled('@example/two'));
  await first.answer(ALLOW);
  await first.answer(ALLOW);
  assert.equal(stateOf(registry, one.key), 'active');
  assert.equal(stateOf(registry, two.key), 'active');
  assert.equal(first.calls.length, 2);

  replaceOnNextVerify = true;
  first.notify();
  assert.equal(first.unsubscribed, 1);
  assert.equal(first.calls.length, 3, 'the replaced verifier is not asked about the remaining entries');
  assert.deepEqual(
    second.calls.map((call) => call.pluginId),
    ['@example/one', '@example/two'],
    'the new verifier is asked once per entry',
  );
  assert.equal(stateOf(registry, one.key), 'active', 'entries stay active during the recheck');
  assert.equal(stateOf(registry, two.key), 'active');

  // 前の検証器の遅れた答えは使わない
  while (first.pending.length > 0) await first.answer(DENY);
  assert.equal(stateOf(registry, one.key), 'active', 'a late answer of the replaced verifier is dropped');
  assert.equal(stateOf(registry, two.key), 'active');

  await second.answer(DENY);
  await second.answer(ALLOW);
  assert.equal(second.pending.length, 0);
  assert.equal(stateOf(registry, one.key), 'blocked/entitlement');
  assert.equal(stateOf(registry, two.key), 'active');
});

section('only the latest answer for an entry is used', async () => {
  const { registry } = makeTable();
  const verifier = makeVerifier();
  registry.setEntitlementVerifier(verifier);
  const paid = addKeyed(registry, entitled('@example/paid'));
  await verifier.answer(ALLOW);
  assert.equal(stateOf(registry, paid.key), 'active');
  let notices = 0;
  registry.subscribe(() => {
    notices += 1;
  });

  // 古い方の答えが先に届く
  verifier.notify();
  verifier.notify();
  assert.equal(verifier.pending.length, 2);
  await verifier.answer(DENY);
  assert.equal(stateOf(registry, paid.key), 'active', 'the older answer is dropped');
  await verifier.answer(ALLOW);
  assert.equal(stateOf(registry, paid.key), 'active');
  assert.equal(notices, 0, 'nothing changed, so nothing is announced');

  // 新しい方の答えが先に届く
  verifier.notify();
  verifier.notify();
  assert.equal(verifier.pending.length, 2);
  await verifier.answerLatest(DENY);
  assert.equal(stateOf(registry, paid.key), 'blocked/entitlement');
  await verifier.answer(ALLOW);
  assert.equal(stateOf(registry, paid.key), 'blocked/entitlement', 'the older answer does not overwrite the newer one');
  assert.equal(notices, 1);
});

section('a verifier replaced from inside the previous unsubscribe keeps the later one', async () => {
  /** 許可された項目が 1 つあり、前の検証器の解除の関数が、呼ばれた時に 1 回だけ reenter を呼ぶ表 */
  async function tableWithReentrantUnsubscribe(reenter) {
    const { registry } = makeTable();
    let armed = true;
    const first = makeVerifier({
      onUnsubscribe: () => {
        if (!armed) return;
        armed = false;
        reenter(registry);
      },
    });
    registry.setEntitlementVerifier(first);
    const paid = addKeyed(registry, entitled('@example/paid'));
    await first.answer(ALLOW);
    assert.equal(stateOf(registry, paid.key), 'active');
    return { registry, first, paid };
  }

  {
    // 別の検証器へ替える途中で、前の検証器の解除の関数が、さらに別の検証器を置く
    const second = makeVerifier();
    const third = makeVerifier();
    const { registry, first, paid } = await tableWithReentrantUnsubscribe((table) => table.setEntitlementVerifier(third));
    registry.setEntitlementVerifier(second);
    assert.equal(first.unsubscribed, 1, 'the previous verifier is unsubscribed once');
    assert.equal(second.received.length, 0, 'the verifier that lost to a later one is never subscribed');
    assert.equal(second.calls.length, 0, 'the verifier that lost to a later one is never asked');
    assert.equal(third.calls.length, 1, 'the later verifier is asked once');
    assert.equal(third.received.length, 1, 'the later verifier is subscribed once');
    assert.equal(third.unsubscribed, 0);
    assert.equal(stateOf(registry, paid.key), 'active', 'the entry stays active until the later verifier answers');
    await third.answer(DENY);
    assert.equal(stateOf(registry, paid.key), 'blocked/entitlement');

    // 知らせを聞く相手も、確かめる相手も、後から置かれた検証器
    third.notify();
    assert.equal(third.calls.length, 2, 'a notice from the later verifier asks the later verifier');
    assert.equal(second.calls.length, 0);
    const other = addKeyed(registry, entitled('@example/other'));
    assert.equal(third.callsFor('@example/other'), 1, 'an entry registered afterwards is checked by the later verifier');
    assert.equal(second.calls.length, 0);
    assert.equal(stateOf(registry, other.key), 'checking');
  }
  {
    // 別の検証器へ替える途中で、前の検証器の解除の関数が、検証器を外す
    const second = makeVerifier();
    const { registry, first, paid } = await tableWithReentrantUnsubscribe((table) => table.setEntitlementVerifier(null));
    registry.setEntitlementVerifier(second);
    assert.equal(first.unsubscribed, 1);
    assert.equal(second.received.length, 0, 'removed from inside: the outer verifier is never subscribed');
    assert.equal(second.calls.length, 0, 'removed from inside: the outer verifier is never asked');
    assert.equal(stateOf(registry, paid.key), 'blocked/no-verifier');
    const other = addKeyed(registry, entitled('@example/other'));
    assert.equal(stateOf(registry, other.key), 'blocked/no-verifier', 'an entry registered afterwards finds no verifier');
    assert.equal(second.calls.length, 0);
  }
  {
    // 検証器を外す途中で、前の検証器の解除の関数が、別の検証器を置く
    const third = makeVerifier();
    const { registry, first, paid } = await tableWithReentrantUnsubscribe((table) => table.setEntitlementVerifier(third));
    registry.setEntitlementVerifier(null);
    assert.equal(first.unsubscribed, 1);
    assert.equal(third.calls.length, 1, 'set from inside a removal: the later verifier is asked once');
    assert.equal(third.received.length, 1, 'set from inside a removal: the later verifier is subscribed once');
    assert.equal(stateOf(registry, paid.key), 'active', 'the entry follows the later verifier, not the removal');
    await third.answer(DENY);
    assert.equal(stateOf(registry, paid.key), 'blocked/entitlement');
    const other = addKeyed(registry, entitled('@example/other'));
    assert.equal(third.callsFor('@example/other'), 1);
    assert.equal(stateOf(registry, other.key), 'checking');

    registry.setEntitlementVerifier(null);
    assert.equal(third.unsubscribed, 1, 'the later verifier is the one the table holds');
    assert.equal(stateOf(registry, paid.key), 'blocked/no-verifier');
    assert.equal(stateOf(registry, other.key), 'blocked/no-verifier');
  }
});

section('a throw from a verifier is logged as one fixed string, and the thrown value is never read', async () => {
  /** 読まれたら印が付く欄を持つ、投げる値 */
  const thrownValue = () => {
    const marker = { read: false };
    const value = new Error('the verifier broke');
    Object.defineProperty(value, 'note', {
      get() {
        marker.read = true;
        return 'read';
      },
    });
    return { value, marker };
  };
  const assertLoggedOnce = (logged, text, marker) => {
    assert.equal(logged.length, 1, 'the throw is logged once');
    assert.equal(logged[0].length, 1, 'console.error is given one argument only');
    assert.equal(typeof logged[0][0], 'string', 'the argument is the fixed string');
    assert.equal(logged[0][0], text);
    assert.equal(marker.read, false, 'the thrown value is never read');
  };

  // (あ) subscribe が投げる
  {
    const { registry } = makeTable();
    const thrown = thrownValue();
    const logged = await quietErrors(async () => {
      registry.setEntitlementVerifier({
        verify: () => Promise.resolve(ALLOW),
        subscribe() {
          throw thrown.value;
        },
      });
    });
    assertLoggedOnce(logged, '[plugins] subscribing to the entitlement verifier threw', thrown.marker);
    registry.setEntitlementVerifier(null);
  }

  // (い) 前の検証器の解除の関数が投げる
  {
    const { registry } = makeTable();
    const thrown = thrownValue();
    const first = makeVerifier({
      onUnsubscribe: () => {
        throw thrown.value;
      },
    });
    registry.setEntitlementVerifier(first);
    const second = makeVerifier();
    const logged = await quietErrors(async () => {
      registry.setEntitlementVerifier(second);
    });
    assertLoggedOnce(logged, '[plugins] unsubscribing the previous entitlement verifier threw', thrown.marker);
    assert.equal(first.unsubscribed, 1);
    registry.setEntitlementVerifier(null);
  }

  // (う) 置き換えられた検証器の解除の関数が投げる
  {
    const { registry } = makeTable();
    const thrown = thrownValue();
    const second = makeVerifier();
    const first = makeVerifier({
      onSubscribe: () => registry.setEntitlementVerifier(second),
      onUnsubscribe: () => {
        throw thrown.value;
      },
    });
    const logged = await quietErrors(async () => {
      registry.setEntitlementVerifier(first);
    });
    assertLoggedOnce(logged, '[plugins] unsubscribing a replaced entitlement verifier threw', thrown.marker);
    assert.equal(first.unsubscribed, 1);
    registry.setEntitlementVerifier(null);
  }
});

// ---------------------------------------------------------------------------
// 席（同じ id の項目が、いつ・どの順で有効になるか）
// ---------------------------------------------------------------------------
section('an entry waiting for a verifier does not take a seat that is already held', async () => {
  const { registry } = makeTable();
  const a = addKeyed(registry, entitled('@example/seat'));
  assert.equal(stateOf(registry, a.key), 'blocked/no-verifier');
  const c = addKeyed(registry, plain('@Example/Seat'));
  assert.equal(stateOf(registry, c.key), 'active');
  const verifier = makeVerifier();
  registry.setEntitlementVerifier(verifier);
  assert.equal(stateOf(registry, a.key), 'blocked/duplicate', 'the seat is held, so the waiting entry becomes a duplicate');
  assert.equal(registry.list()[0].block.verdict, undefined);
  assert.equal(verifier.calls.length, 0, 'verify is not called for an entry that cannot take the seat');
  assert.equal(stateOf(registry, c.key), 'active');

  c.off();
  assert.equal(stateOf(registry, a.key), 'checking', 'once the holder leaves, the entry is checked again from the start');
  assert.equal(verifier.calls.length, 1);
  await verifier.answer(ALLOW);
  assert.equal(stateOf(registry, a.key), 'active');
});

section('entries entering in one step take the seat in registration order', async () => {
  for (const order of [['@example/seat', '@Example/Seat'], ['@Example/Seat', '@example/seat']]) {
    const { registry } = makeTable();
    const first = addKeyed(registry, entitled(order[0]));
    const second = addKeyed(registry, entitled(order[1]));
    assert.equal(stateOf(registry, first.key), 'blocked/no-verifier');
    assert.equal(stateOf(registry, second.key), 'blocked/no-verifier');
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    assert.equal(stateOf(registry, first.key), 'checking', 'the entry registered first is checked');
    assert.equal(stateOf(registry, second.key), 'blocked/duplicate', 'the entry registered later becomes a duplicate');
    assert.deepEqual(verifier.calls.map((call) => call.pluginId), [order[0]], 'verify is called once, for the first entry');
    await verifier.answer(ALLOW);
    assert.equal(stateOf(registry, first.key), 'active');
    assert.equal(stateOf(registry, second.key), 'blocked/duplicate');
    assert.equal(verifier.calls.length, 1);
  }
});

section('a holder that is blocked without leaving does not release its duplicates', async () => {
  // 検証器の知らせで不許可になっても、2 つ目は duplicate のまま
  {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, entitled('@example/seat'));
    await verifier.answer(ALLOW);
    const b = addKeyed(registry, plain('@Example/Seat'));
    verifier.notify();
    await verifier.answer(DENY);
    assert.equal(stateOf(registry, a.key), 'blocked/entitlement');
    assert.equal(stateOf(registry, b.key), 'blocked/duplicate', 'a refused holder keeps its duplicate waiting');
  }
  // 確かめられなくなっても duplicate のまま。その後に許可が届けば、1 つ目が active に戻る
  {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, entitled('@example/seat'));
    await verifier.answer(ALLOW);
    const b = addKeyed(registry, entitled('@Example/Seat'));
    assert.equal(stateOf(registry, b.key), 'blocked/duplicate');
    verifier.notify();
    await flush();
    await sleep(80);
    assert.deepEqual(registry.list()[0].block, { code: 'entitlement', verdict: { allowed: false, code: 'unavailable' } });
    assert.equal(stateOf(registry, b.key), 'blocked/duplicate', 'an unavailable holder keeps its duplicate waiting');
    verifier.pending.length = 0;
    verifier.notify();
    await verifier.answer(ALLOW);
    assert.equal(stateOf(registry, a.key), 'active', 'the first entry comes back; the two do not swap');
    assert.equal(stateOf(registry, b.key), 'blocked/duplicate');
    assert.equal(verifier.callsFor('@Example/Seat'), 0, 'verify is never called for the waiting duplicate');
    assert.equal(verifier.pending.length, 0);
  }
  // 検証器が無くなっても duplicate のまま
  {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, entitled('@example/seat'));
    await verifier.answer(ALLOW);
    const b = addKeyed(registry, plain('@Example/Seat'));
    registry.setEntitlementVerifier(null);
    assert.equal(stateOf(registry, a.key), 'blocked/no-verifier');
    assert.equal(stateOf(registry, b.key), 'blocked/duplicate', 'losing the verifier keeps the duplicate waiting');
  }
  // 最初の登録で checking の 1 つ目が不許可に決まっても、その間に登録した 2 つ目は duplicate のまま
  {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, entitled('@example/seat'));
    const b = addKeyed(registry, plain('@Example/Seat'));
    assert.equal(stateOf(registry, b.key), 'blocked/duplicate');
    await verifier.answer(DENY);
    assert.equal(stateOf(registry, a.key), 'blocked/entitlement');
    assert.equal(stateOf(registry, b.key), 'blocked/duplicate', 'a first check that ends in refusal is not a promotion');
  }
});

section('duplicates are released only when the latest seat holder leaves', async () => {
  // 席を失って blocked になった 1 つ目を外すと、待っていた 2 つ目が上がる
  {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, entitled('@example/seat'));
    await verifier.answer(ALLOW);
    const b = addKeyed(registry, plain('@Example/Seat'));
    verifier.notify();
    await verifier.answer(DENY);
    assert.equal(stateOf(registry, a.key), 'blocked/entitlement');
    a.off();
    assert.equal(stateOf(registry, b.key), 'active', 'removing the refused former holder releases the duplicate');
  }
  // 1 つ目でない項目（別の duplicate）を外しても、待ちは解けない
  {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, entitled('@example/seat'));
    await verifier.answer(ALLOW);
    const b = addKeyed(registry, plain('@Example/Seat'));
    const d = addKeyed(registry, plain('@EXAMPLE/SEAT'));
    verifier.notify();
    await verifier.answer(DENY);
    d.off();
    assert.equal(stateOf(registry, a.key), 'blocked/entitlement');
    assert.equal(stateOf(registry, b.key), 'blocked/duplicate', 'removing another duplicate does not release the waiting one');
  }
  // 席の主が替わった後は、新しい方が「1 つ目」
  {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, entitled('@example/seat'));
    assert.equal(stateOf(registry, a.key), 'checking');
    const b = addKeyed(registry, plain('@Example/Seat'));
    assert.equal(stateOf(registry, b.key), 'blocked/duplicate');
    await verifier.answer(DENY);
    assert.equal(stateOf(registry, a.key), 'blocked/entitlement');
    const c = addKeyed(registry, entitled('@EXAMPLE/SEAT'));
    assert.equal(stateOf(registry, c.key), 'checking', 'a new entry takes the empty seat');
    await verifier.answer(DENY);
    assert.equal(stateOf(registry, c.key), 'blocked/entitlement');
    a.off();
    assert.equal(stateOf(registry, b.key), 'blocked/duplicate', 'removing an earlier former holder does not release the duplicate');
    c.off();
    assert.equal(stateOf(registry, b.key), 'active', 'removing the latest former holder releases the duplicate');
  }
});

section('a refused entry that is allowed later does not take a seat that is already held', async () => {
  const prepare = async () => {
    const { registry } = makeTable();
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const a = addKeyed(registry, entitled('@example/seat'));
    await verifier.answer(DENY);
    const c = addKeyed(registry, plain('@Example/Seat'));
    assert.equal(stateOf(registry, a.key), 'blocked/entitlement');
    assert.equal(stateOf(registry, c.key), 'active');
    verifier.notify();
    await flush();
    assert.equal(verifier.pending.length, 1, 'the refused entry is still rechecked');
    return { registry, verifier, a, c };
  };
  {
    const { registry, verifier, a, c } = await prepare();
    await verifier.answer(ALLOW);
    assert.equal(stateOf(registry, a.key), 'blocked/duplicate', 'allowed, but the seat is held');
    assert.equal(registry.list()[0].block.verdict, undefined);
    assert.equal(stateOf(registry, c.key), 'active');
    c.off();
    assert.equal(stateOf(registry, a.key), 'checking', 'once the holder leaves, the entry is checked again from the start');
    await verifier.answer(ALLOW);
    assert.equal(stateOf(registry, a.key), 'active');
  }
  {
    const { registry, verifier, a, c } = await prepare();
    await verifier.answer({ allowed: false, code: 'role' });
    const entry = registry.list()[0];
    assert.equal(stateOf(registry, a.key), 'blocked/entitlement', 'a refusal has nothing to do with the seat');
    assert.equal(entry.block.verdict.code, 'role', 'the verdict is refreshed');
    assert.equal(stateOf(registry, c.key), 'active');
  }
});

section('among refused entries with the same id, the first allowed answer takes the seat', async () => {
  const { registry } = makeTable();
  const verifier = makeVerifier();
  registry.setEntitlementVerifier(verifier);
  const a1 = addKeyed(registry, entitled('@example/seat'));
  await verifier.answer(DENY);
  const a2 = addKeyed(registry, entitled('@Example/Seat'));
  await verifier.answer(DENY);
  assert.equal(stateOf(registry, a1.key), 'blocked/entitlement');
  assert.equal(stateOf(registry, a2.key), 'blocked/entitlement');
  verifier.notify();
  await flush();
  assert.deepEqual(verifier.calls.slice(-2).map((call) => call.pluginId), ['@example/seat', '@Example/Seat']);
  const [forA1, forA2] = verifier.pending.splice(0, 2);
  forA2.resolve(ALLOW);
  await flush();
  assert.equal(stateOf(registry, a2.key), 'active', 'the answer that arrives first takes the seat');
  forA1.resolve(ALLOW);
  await flush();
  assert.equal(stateOf(registry, a1.key), 'blocked/duplicate');
  assert.equal(stateOf(registry, a2.key), 'active');
});

// ---------------------------------------------------------------------------
// 内側の口
// ---------------------------------------------------------------------------
section('progress reaches an open invocation only', async () => {
  const { registry, port } = makeTable();
  const received = [];
  const first = port.openInvocation((progress) => received.push(progress));
  const second = port.openInvocation(() => {});
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  assert.match(first.invocationId, uuid);
  assert.match(second.invocationId, uuid);
  assert.notEqual(first.invocationId, second.invocationId);

  const message = { en: 'Working' };
  registry.host.reportProgress(first.invocationId, { message, percent: 40 });
  assert.deepEqual(received, [{ message, percent: 40 }]);
  assert.equal(received[0].message, message, 'the message is handed over as it is');

  // percent は有限の数のときだけ残し、0〜100 に収める
  const percents = [[150, 100], [-5, 0], [42.5, 42.5], [Number.NaN, undefined], [Number.POSITIVE_INFINITY, undefined], ['50', undefined], [undefined, undefined]];
  for (const [given, expected] of percents) {
    received.length = 0;
    registry.host.reportProgress(first.invocationId, { message: 'x', percent: given });
    assert.deepEqual(received, [expected === undefined ? { message: 'x' } : { message: 'x', percent: expected }], `percent ${String(given)}`);
  }

  // 登録を外した後も届く
  const manifest = plain('@example/runner');
  const off = add(registry, manifest);
  off();
  received.length = 0;
  registry.host.reportProgress(first.invocationId, { message: 'after removal' });
  assert.equal(received.length, 1, 'progress still arrives after the plugin was removed');

  // 知らない値・形の違う引数は黙って捨てる
  received.length = 0;
  assert.doesNotThrow(() => {
    registry.host.reportProgress('00000000-0000-4000-8000-000000000000', { message: 'x' });
    registry.host.reportProgress(undefined, { message: 'x' });
    registry.host.reportProgress(first.invocationId, null);
    registry.host.reportProgress(first.invocationId, undefined);
  });
  assert.ok(received.every((progress) => progress.message === undefined));

  // onProgress の例外は呼び手に出ない
  const throwing = port.openInvocation(() => {
    throw new Error('progress handler failure');
  });
  const logged = await quietErrors(async () => {
    assert.doesNotThrow(() => registry.host.reportProgress(throwing.invocationId, { message: 'x' }));
  });
  assert.equal(logged.length, 1);

  // close の後は届かない
  received.length = 0;
  first.close();
  first.close();
  registry.host.reportProgress(first.invocationId, { message: 'late' });
  assert.equal(received.length, 0, 'progress is dropped after close');
});

section('implOf returns the implementation of an active entry only', async () => {
  const { registry, port } = makeTable();
  const verifier = makeVerifier();
  registry.setEntitlementVerifier(verifier);
  const manifest = plain('@example/free');
  const impl = implFor(manifest);
  const free = addKeyed(registry, manifest, impl);
  assert.equal(port.implOf(free.key), impl);
  const twin = addKeyed(registry, manifest);
  assert.equal(port.implOf(twin.key), null, 'blocked');
  const paidManifest = entitled('@example/paid');
  const paidImpl = implFor(paidManifest);
  const paid = addKeyed(registry, paidManifest, paidImpl);
  assert.equal(port.implOf(paid.key), null, 'checking');
  await verifier.answer(ALLOW);
  assert.equal(port.implOf(paid.key), paidImpl);
  free.off();
  assert.equal(port.implOf(free.key), null, 'removed');
  assert.equal(port.implOf('no such key'), null);
  assert.equal(port.implOf(undefined), null);
  assert.deepEqual(port.list(), registry.list());
  let notices = 0;
  const unsubscribe = port.subscribe(() => {
    notices += 1;
  });
  twin.off();
  await flush();
  assert.equal(notices, 1, 'the port announces changes like the registry');
  unsubscribe();
});

// ---------------------------------------------------------------------------
// 共通の小さな部品
// ---------------------------------------------------------------------------
section('sameContribution compares by value', async () => {
  const declaration = { id: 'pick', title: { en: 'Pick', ja: '選ぶ' }, place: 'asset' };
  const base = { pluginId: '@example/alpha', version: '1.0.0', declaration };
  const same = (other) => api.sameContribution(base, { ...base, ...other });
  assert.equal(same({}), true);
  assert.equal(same({ declaration: { place: 'asset', title: { ja: '選ぶ', en: 'Pick' }, id: 'pick' } }), true, 'key order does not matter');
  assert.equal(same({ pluginId: '@Example/ALPHA' }), true, 'ids are compared case-insensitively');
  assert.equal(same({ version: '1.0.1' }), false);
  assert.equal(same({ pluginId: '@example/beta' }), false);
  assert.equal(same({ declaration: { ...declaration, title: { en: 'Pick' } } }), false);
  assert.equal(same({ declaration: { ...declaration, extra: undefined } }), false);
  const action = { id: 'go', title: 'Go', places: ['mapEdit.header', 'assetList.row'] };
  assert.equal(
    api.sameContribution({ ...base, declaration: action }, { ...base, declaration: { ...action, places: ['assetList.row', 'mapEdit.header'] } }),
    false,
    'array order matters',
  );
  assert.equal(
    api.sameContribution({ ...base, declaration: action }, { ...base, declaration: { places: [...action.places], title: 'Go', id: 'go' } }),
    true,
  );
  assert.equal(api.foldPluginId('@Example/ALPHA'), '@example/alpha');
});

section('activeContributions orders by plugin id, then by declaration order', async () => {
  const manifests = [
    plain('@example/b', {
      contributes: {
        editor: {
          actions: [
            { id: 'second', title: 'B2', places: ['assetList.row', 'mapEdit.header'] },
            { id: 'first', title: 'B1', places: ['mapEdit.header'] },
          ],
          sources: [{ id: 'img', title: 'B', place: 'mapImage' }],
        },
      },
    }),
    plain('@Example/A', {
      contributes: { editor: { actions: [{ id: 'only', title: 'A', places: ['mapEdit.header'] }] } },
    }),
    plain('@example/C', {
      contributes: { editor: { sources: [{ id: 'img', title: 'C', place: 'mapImage' }, { id: 'far', title: 'C', place: 'future.place' }] } },
    }),
  ];
  const order = (registry, kind, place) => api.activeContributions(registry.list(), kind, place).map((item) => `${item.pluginId}#${item.declaration.id}`);
  for (const sequence of [manifests, [...manifests].reverse()]) {
    const { registry } = makeTable();
    for (const manifest of sequence) add(registry, manifest);
    assert.deepEqual(order(registry, 'actions', 'mapEdit.header'), ['@Example/A#only', '@example/b#second', '@example/b#first']);
    assert.deepEqual(order(registry, 'actions', 'assetList.row'), ['@example/b#second'], 'an action with two places is offered at both');
    assert.deepEqual(order(registry, 'sources', 'mapImage'), ['@example/b#img', '@example/C#img']);
    assert.deepEqual(order(registry, 'sources', 'asset'), []);
    assert.deepEqual(order(registry, 'sources', 'future.place'), [], 'an unknown place offers nothing');
    assert.deepEqual(order(registry, 'actions', 'mapImage'), [], 'a source place offers no actions');
    const [item] = api.activeContributions(registry.list(), 'actions', 'assetList.row');
    const entry = registry.list().find((candidate) => candidate.id === '@example/b');
    assert.deepEqual(item, { key: entry.key, pluginId: '@example/b', version: '1.0.0', declaration: entry.manifest.contributes.editor.actions[0] });
  }
  // blocked・checking は出ない
  const { registry } = makeTable();
  const verifier = makeVerifier();
  registry.setEntitlementVerifier(verifier);
  add(registry, manifests[1]);
  add(registry, manifests[1]);
  add(registry, entitled('@example/paid'));
  assert.deepEqual(states(registry), ['@Example/A:active', '@Example/A:blocked/duplicate', '@example/paid:checking']);
  assert.deepEqual(order(registry, 'actions', 'mapEdit.header'), ['@Example/A#only']);
  await verifier.answer(ALLOW);
  assert.deepEqual(order(registry, 'actions', 'mapEdit.header'), ['@Example/A#only', '@example/paid#go']);
});

section('resolveLocalized turns plugin text into one string', async () => {
  const fallback = 'Standard text';
  assert.equal(api.resolveLocalized('Plain', 'ja', fallback), 'Plain');
  assert.equal(api.resolveLocalized({ en: 'English', ja: '日本語' }, 'ja', fallback), '日本語');
  assert.equal(api.resolveLocalized({ en: 'English', fr: 'Français' }, 'fr-CA', fallback), 'Français', 'base language name');
  assert.equal(api.resolveLocalized({ de: 'Deutsch' }, 'ja', fallback), 'Deutsch', 'any non-empty value');
  for (const [label, value] of [
    ['empty string', ''],
    ['undefined', undefined],
    ['null', null],
    ['number', 5],
    ['array', ['a']],
    ['empty object', {}],
    ['object with a non-string value', { en: 'English', ja: 5 }],
    ['object with only empty values', { en: '' }],
    ['function', () => 'x'],
  ]) {
    assert.equal(api.resolveLocalized(value, 'en', fallback), fallback, label);
  }
  // どんな値でも例外を出さず、必ず文字列を返す
  const throwingGetter = {
    en: 'English',
    get ja() {
      throw new Error('getter failure');
    },
  };
  const throwingKeys = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error('ownKeys failure');
      },
    },
  );
  const inheritedNumber = Object.assign(Object.create({ ja: 5 }), { en: 'English' });
  const unexpected = [];
  for (const [label, value, lang] of [
    ['a getter that throws', throwingGetter, 'ja'],
    ['a proxy whose ownKeys throws', throwingKeys, 'ja'],
    ['an inherited value that is not a string', inheritedNumber, 'ja'],
    ['a language name that hits an inherited member', { en: 'x' }, 'constructor'],
  ]) {
    try {
      const result = api.resolveLocalized(value, lang, fallback);
      if (result !== fallback) unexpected.push(`${label}: returned a ${typeof result}`);
    } catch {
      unexpected.push(`${label}: threw`);
    }
  }
  assert.deepEqual(unexpected, [], 'any value resolves to the standard text without throwing');
  const exact = '字'.repeat(500);
  assert.equal(api.resolveLocalized(exact, 'ja', fallback), exact, '500 characters are kept');
  assert.equal(api.resolveLocalized(`${exact}字`, 'ja', fallback), `${exact}…`, '501 characters are cut');
  const astral = '𠮷'.repeat(500);
  assert.equal(api.resolveLocalized(astral, 'ja', fallback), astral, 'length is counted in code points');
  assert.equal(api.resolveLocalized('abcdef', 'en', fallback, 3), 'abc…');
  assert.equal(api.resolveLocalized({ en: 'abcdef' }, 'en', fallback, 6), 'abcdef');
});

section('limits have the documented default values', async () => {
  assert.deepEqual(api.PLUGIN_LIMITS, {
    answerTimeoutMs: 30000,
    unresponsiveMs: 120000,
    textMaxLength: 500,
    manifestMaxBytes: 262144,
    manifestMaxDepth: 32,
  });
  assert.ok(Object.isFrozen(api.PLUGIN_LIMITS));

  // limits を渡さない表が、この値で動く（深さと大きさは境の値で、時間切れは偽の時計で見る）
  const { registry } = api.createEditorPluginRegistry({ hostVersion: HOST_VERSION });
  expectActive(registry, manifestWithDepth(32), 'default depth limit, at the limit');
  expectBlocked(registry, manifestWithDepth(33), 'invalid-manifest', 'default depth limit, over the limit');
  expectActive(registry, manifestWithBytes(262144), 'default size limit, at the limit');
  expectBlocked(registry, manifestWithBytes(262145), 'invalid-manifest', 'default size limit, over the limit');

  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let now = 0;
  const timers = [];
  globalThis.setTimeout = (fn, ms) => {
    const timer = { fn, at: now + ms, done: false };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (timer && typeof timer === 'object') timer.done = true;
  };
  const advance = (ms) => {
    now += ms;
    for (const timer of timers) {
      if (!timer.done && timer.at <= now) {
        timer.done = true;
        timer.fn();
      }
    }
  };
  try {
    const verifier = makeVerifier();
    registry.setEntitlementVerifier(verifier);
    const slow = addKeyed(registry, entitled('@example/slow'));
    assert.equal(timers.length, 1, 'one timeout per verification');
    advance(29999);
    assert.equal(stateOf(registry, slow.key), 'checking', 'not timed out at 29999 ms');
    advance(1);
    assert.equal(stateOf(registry, slow.key), 'blocked/entitlement', 'timed out at 30000 ms');
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
});

section('manifests shaped like a built-in integration and a paid feature are accepted', async () => {
  const { registry } = api.createEditorPluginRegistry({ hostVersion: packageJson.version });
  const title = { en: 'Example Store', ja: 'サンプル置き場' };
  const integration = {
    manifestVersion: 1,
    id: '@example/store-link',
    version: '1.0.0',
    name: title,
    kind: 'editor',
    license: 'LicenseRef-Example-Internal',
    requires: { host: { 'maplat-editor': '>=1.3' } },
    contributes: {
      editor: {
        actions: [
          {
            id: 'move',
            title: { en: 'Move to Example Store', ja: 'サンプル置き場へ移す' },
            places: ['mapEdit.header', 'assetList.row'],
            confirm: {
              message: { en: 'Move the image to Example Store? This cannot be undone.', ja: '画像をサンプル置き場へ移しますか。元に戻せません。' },
              destructive: true,
            },
          },
        ],
        sources: [
          { id: 'map-image', title, place: 'mapImage' },
          { id: 'asset', title, place: 'asset' },
          { id: 'iiif', title, place: 'iiifImport' },
        ],
      },
    },
  };
  const first = addKeyed(registry, integration);
  assert.equal(stateOf(registry, first.key), 'active');
  const offered = [
    ['actions', 'mapEdit.header', 'move'],
    ['actions', 'assetList.row', 'move'],
    ['sources', 'mapImage', 'map-image'],
    ['sources', 'asset', 'asset'],
    ['sources', 'iiifImport', 'iiif'],
  ];
  for (const [kind, place, id] of offered) {
    assert.deepEqual(
      api.activeContributions(registry.list(), kind, place).map((item) => item.declaration.id),
      [id],
      `offered at ${place}`,
    );
  }

  const paidFeature = {
    manifestVersion: 1,
    id: '@example/export-check',
    version: '1.0.0',
    name: { en: 'Export check', ja: '書き出し前の確かめ' },
    kind: 'editor',
    license: 'LicenseRef-Example-Internal',
    requires: { host: { 'maplat-editor': '>=1.3' } },
    contributes: { editor: { exportHooks: { targets: ['map', 'app'] } } },
    entitlement: { ...ENTITLEMENT },
  };
  const verifier = makeVerifier();
  registry.setEntitlementVerifier(verifier);
  const second = addKeyed(registry, paidFeature);
  assert.equal(stateOf(registry, second.key), 'checking');
  await verifier.answer(ALLOW);
  assert.equal(stateOf(registry, second.key), 'active');
});

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------
section('the entry point is installed only when the host asks for it', async () => {
  const previousWindow = globalThis.window;
  try {
    // モジュールを読んだだけではグローバルに置かれない。入口を呼ばなくても取り出しの口は動く
    globalThis.window = {};
    const idle = await importInstallFresh();
    assert.equal(globalThis.window.maplatEditor, undefined, 'importing the module installs nothing');
    const idlePort = idle.getEditorPluginHostPort();
    assert.deepEqual(idlePort.list(), []);
    const unsubscribe = idlePort.subscribe(() => {});
    assert.equal(typeof unsubscribe, 'function');
    unsubscribe();
    assert.equal(idlePort.implOf('1'), null);
    assert.equal(idle.getEditorPluginHostPort(), idlePort, 'the port is one object');
    assert.equal(globalThis.window.maplatEditor, undefined, 'taking the port installs nothing');

    // 入口を置くと、グローバルから登録でき、取り出しの口に出る。2 回呼んでも同じ物
    globalThis.window = {};
    const first = await importInstallFresh();
    const registry = first.installEditorPluginRegistry();
    assert.equal(globalThis.window.maplatEditor.plugins, registry);
    const manifest = manifestOf();
    globalThis.window.maplatEditor.plugins.register(manifest, implFor(manifest));
    assert.deepEqual(first.getEditorPluginHostPort().list().map((entry) => entry.id), ['@example/alpha']);
    const again = first.installEditorPluginRegistry();
    assert.equal(again, registry, 'installing twice returns the same registry');
    assert.equal(globalThis.window.maplatEditor.plugins, registry);
    assert.equal(again.list().length, 1, 'the entry registered before the second call is still there');

    // 取り出しの口が先でも、同じ表
    globalThis.window = {};
    const portFirst = await importInstallFresh();
    const port = portFirst.getEditorPluginHostPort();
    const installed = portFirst.installEditorPluginRegistry();
    installed.register(manifest, implFor(manifest));
    assert.equal(port.list().length, 1, 'the port taken before installing reads the same table');

    // window.maplatEditor に先にあったほかの欄は残る
    const holder = { other: 1 };
    globalThis.window = { maplatEditor: holder };
    const beside = await importInstallFresh();
    const besideRegistry = beside.installEditorPluginRegistry();
    assert.equal(globalThis.window.maplatEditor, holder);
    assert.equal(holder.other, 1);
    assert.equal(holder.plugins, besideRegistry);

    // plugins によその値が先にあれば、上書きせずに例外
    const foreign = { register() {} };
    globalThis.window = { maplatEditor: { plugins: foreign } };
    const clash = await importInstallFresh();
    assert.throws(() => clash.installEditorPluginRegistry(), Error);
    assert.equal(globalThis.window.maplatEditor.plugins, foreign, 'a foreign value is not overwritten');
    globalThis.window = { maplatEditor: 'not an object' };
    assert.throws(() => clash.installEditorPluginRegistry(), Error);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

section('host name and version come from package.json', async () => {
  assert.equal(api.EDITOR_HOST_NAME, packageJson.name);
  assert.equal(api.EDITOR_HOST_VERSION, packageJson.version);
  const previousWindow = globalThis.window;
  try {
    globalThis.window = {};
    const fresh = await importInstallFresh();
    const registry = fresh.installEditorPluginRegistry();
    const [major, minor, patch] = packageJson.version.split('-')[0].split('.');
    const exact = `${major}.${minor}.${patch}`;
    const same = addKeyed(registry, plain('@example/same', { requires: { host: { 'maplat-editor': `=${exact}` } } }));
    const newer = addKeyed(registry, plain('@example/newer', { requires: { host: { 'maplat-editor': `>${exact}` } } }));
    assert.equal(stateOf(registry, same.key), 'active', 'the installed table uses the version in package.json');
    assert.equal(stateOf(registry, newer.key), 'blocked/host-version');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

section('type-only files bundle to nothing and package.json does not leak into the bundle', async () => {
  const stripped = (file) =>
    fs
      .readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/export\s*\{\s*\}\s*;?/g, '')
      .trim();
  assert.equal(stripped(contractFile), '', 'the runtime contract has no runtime code');
  assert.equal(stripped(bridgeFile), '', 'the manifest type bridge has no runtime code');
  assert.equal(
    stripped(sdkTypesFile),
    '',
    'an SDK that only references the contract types pulls in no parent implementation',
  );
  for (const file of [allFile, installFile]) {
    const text = fs.readFileSync(file, 'utf8');
    for (const leak of ['smoke:plugin-registry', 'electron-builder', 'devDependencies', packageJson.description]) {
      assert.ok(typeof leak === 'string' && leak.length > 0);
      assert.ok(!text.includes(leak), `${path.basename(path.dirname(file))} must not contain ${JSON.stringify(leak)}`);
    }
    assert.ok(text.includes(packageJson.version), 'the version itself is in the bundle');
  }
});

// ---------------------------------------------------------------------------
// パネルの契約の型（v2）
// ---------------------------------------------------------------------------
section('contract.ts re-exports the panel declaration types from the manifest bridge', () => {
  const contract = fs.readFileSync(path.join(root, 'src/plugins/contract.ts'), 'utf8');
  const list = contract.match(/export type \{[^{}]*\} from "\.\/coreManifestTypes\.bridge";/);
  assert.ok(list, 'contract.ts re-exports the manifest types from the bridge');
  for (const name of [
    'EditorActionDeclaration',
    'EditorContributions',
    'EditorPanelContributions',
    'EditorPanelDeclaration',
    'EditorSourceDeclaration',
    'PluginManifest',
  ]) {
    assert.ok(list[0].includes(name), `the re-export list still names ${name}`);
  }
  assert.match(
    contract,
    /^import type \{ PluginManifest \} from "\.\/coreManifestTypes\.bridge";$/m,
    'contract.ts keeps reading the manifest types as types',
  );
});

section('the panel contract types accept the designed input and reject the broken one', async () => {
  const fixture = [
    "// パネル契約の型の検証。実行する部品は無く、tsc が通るかどうかだけを見る。",
    "import type {",
    "  EditorContributions,",
    "  EditorPanelContributions,",
    "  EditorPanelDeclaration,",
    "  EditorPanelPlace,",
    "  EditorToPanel,",
    "  PanelAsset,",
    "  PanelHello,",
    "  PanelHost,",
    "  PanelRef,",
    "  PanelStateValue,",
    "  PanelToEditor,",
    "  PluginManifest,",
    "} from '../../src/plugins/contract';",
    "",
    "// 旧入力（panelVersion も panels も無い）はそのまま通る",
    "const legacyOnly: EditorContributions = {",
    "  actions: [{ id: 'go', title: 'Go', places: ['mapEdit.header'] }],",
    "};",
    "const legacyManifest: PluginManifest = {",
    "  manifestVersion: 1,",
    "  id: '@example/alpha',",
    "  version: '1.0.0',",
    "  name: 'Alpha',",
    "  kind: 'editor',",
    "  license: 'MIT',",
    "  contributes: { editor: legacyOnly },",
    "};",
    "// 予約欄 panels は unknown のまま。旧入力が何を置いていても壊さない",
    "const legacyReserved: EditorContributions = { panels: { any: 'shape' } };",
    "// 印は数値なら型としては通る（読むかどうかは Editor が決める）",
    "const unknownVersion: EditorContributions = { panelVersion: 2 };",
    "",
    "// 新型の利用例（設計 §2 の宣言）",
    "const guide: EditorPanelDeclaration = {",
    "  id: 'guide',",
    "  title: { ja: '対応点ガイド', en: 'Point guide' },",
    "  place: 'mapEdit.header',",
    "  element: 'sample-point-guide',",
    "  context: 'point-count',",
    "};",
    "const withoutContext: EditorPanelDeclaration = {",
    "  id: 'guide2',",
    "  title: 'Guide',",
    "  place: 'mapEdit.header',",
    "  element: 'sample-point-guide-2',",
    "};",
    "// 宣言の place は未知の（将来の）場所の名前も受ける。実行時にその項目だけ読み飛ばす",
    "const futurePlace: EditorPanelDeclaration = {",
    "  id: 'guide-future',",
    "  title: 'Future',",
    "  place: 'mapEdit.footer',",
    "  element: 'sample-point-guide-future',",
    "};",
    "// context は \"none\" を明示できる（省略時と同じ意味）",
    "const explicitNoneContext: EditorPanelDeclaration = {",
    "  id: 'guide-none',",
    "  title: 'None',",
    "  place: 'mapEdit.header',",
    "  element: 'sample-point-guide-none',",
    "  context: 'none',",
    "};",
    "",
    "// 検証の後の型。旧型にもそのまま使える",
    "const validated: EditorPanelContributions = {",
    "  ...legacyOnly,",
    "  panelVersion: 1,",
    "  panels: [guide, withoutContext],",
    "};",
    "const validatedAsLegacy: EditorContributions = validated;",
    "",
    "// 不正な負例",
    "// @ts-expect-error 絞り込み後の panelVersion は 1 だけ",
    "const wrongVersion: EditorPanelContributions = { ...validated, panelVersion: 2 };",
    "// @ts-expect-error panels は空ではいけない",
    "const emptyPanels: EditorPanelContributions = { ...validated, panels: [] };",
    "// @ts-expect-error 検証後の型に未知の欄は足せない",
    "const extraField: EditorPanelContributions = { ...validated, unknownField: 1 };",
    "// @ts-expect-error 検証後の panelVersion は省けない",
    "const missingPanelVersion: EditorPanelContributions = { panels: [guide] };",
    "// @ts-expect-error 検証後の panels は省けない",
    "const missingPanels: EditorPanelContributions = { panelVersion: 1 };",
    "// @ts-expect-error 宣言の id は文字列",
    "const badId: EditorPanelDeclaration = { ...guide, id: 1 };",
    "// @ts-expect-error 宣言の title は必須",
    "const noTitle: EditorPanelDeclaration = { id: 'guide3', place: 'mapEdit.header', element: 'sample-point-guide-3' };",
    "// @ts-expect-error 宣言の element は必須",
    "const noElement: EditorPanelDeclaration = { id: 'guide4', title: 'G', place: 'mapEdit.header' };",
    "// @ts-expect-error 宣言の place は必須",
    "const noPlace: EditorPanelDeclaration = { id: 'guide5', title: 'G', element: 'sample-point-guide-5' };",
    "// @ts-expect-error context は none / point-count だけ",
    "const badContext: EditorPanelDeclaration = { ...guide, context: 'other' };",
    "// @ts-expect-error 宣言からは本文の URL を受け取らない",
    "const withUrl: EditorPanelDeclaration = { ...guide, url: 'https://example.invalid/' };",
    "",
    "// ホストと通信の型",
    "const place: EditorPanelPlace = 'mapEdit.header';",
    "// @ts-expect-error 既知の場所の型に未知の名前は渡せない",
    "const unknownPlaceName: EditorPanelPlace = 'mapEdit.footer';",
    "const ref: PanelRef = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };",
    "const asset: PanelAsset = {",
    "  origin: 'https://panels.example.invalid',",
    "  buildId: 'b-1',",
    "  element: 'sample-point-guide',",
    "  allowPointCount: true,",
    "};",
    "const host: PanelHost = {",
    "  lookup(current) {",
    "    return current.panelId === 'guide' ? asset : null;",
    "  },",
    "  issue: async (current, buildId) => ({ url: asset.origin + '/' + buildId + '/' + current.panelId, lease: 'lease-1' }),",
    "  revoke: async (lease) => { void lease; },",
    "  subscribe: () => () => {},",
    "};",
    "// revoke は lease を渡して呼ぶ（引数が消えたら落ちる）",
    "const revoked: Promise<void> = host.revoke('lease-1');",
    "// @ts-expect-error lookup の戻り値は凍結していて書き換えられない",
    "host.lookup(ref)!.allowPointCount = false;",
    "const hello: PanelHello = { type: 'hello', v: 1, nonce: '00112233445566778899aabbccddeeff' };",
    "const withPoints: PanelStateValue = { locale: 'ja', theme: 'light', revision: 1, context: { pointCount: 3 } };",
    "const withoutPoints: PanelStateValue = { locale: 'en', theme: 'light', revision: 2, context: null };",
    "const fromPanel: PanelToEditor[] = [",
    "  { type: 'ready' },",
    "  { type: 'mounted' },",
    "  { type: 'close' },",
    "  { type: 'error', code: 'definition' },",
    "  { type: 'error', code: 'render' },",
    "  { type: 'error', code: 'protocol' },",
    "];",
    "const toPanel: EditorToPanel[] = [",
    "  { type: 'start', element: 'sample-point-guide' },",
    "  { type: 'init', ...withPoints },",
    "  { type: 'update', ...withoutPoints },",
    "];",
    "",
    "// 通信の負例",
    "// @ts-expect-error hello に余分な欄は無い",
    "const extraHello: PanelHello = { type: 'hello', v: 1, nonce: 'x', port: 1 };",
    "// @ts-expect-error 未知の命令は無い",
    "const unknownCommand: PanelToEditor = { type: 'unknown' };",
    "// @ts-expect-error error の符号は固定値だけ",
    "const freeError: PanelToEditor = { type: 'error', code: '自由な文' };",
    "// @ts-expect-error theme は light だけ（dark は予約）",
    "const darkTheme: PanelStateValue = { locale: 'ja', theme: 'dark', revision: 1, context: null };",
    "// @ts-expect-error init は全量を必須とする",
    "const bareInit: EditorToPanel = { type: 'init' };",
    "// @ts-expect-error update で revision だけ欠くことはできない",
    "const updateWithoutRevision: EditorToPanel = { type: 'update', locale: 'ja', theme: 'light', context: null };",
    "// @ts-expect-error start の要素名は文字列",
    "const numericElement: EditorToPanel = { type: 'start', element: 1 };",
    "",
    "export {",
    "  legacyOnly, legacyManifest, legacyReserved, unknownVersion,",
    "  guide, withoutContext, futurePlace, explicitNoneContext, validated, validatedAsLegacy,",
    "  wrongVersion, emptyPanels, extraField, missingPanelVersion, missingPanels,",
    "  badId, noTitle, noElement, noPlace, badContext, withUrl,",
    "  place, unknownPlaceName, ref, asset, host, revoked, hello, withPoints, withoutPoints, fromPanel, toPanel,",
    "  extraHello, unknownCommand, freeError, darkTheme, bareInit, updateWithoutRevision, numericElement,",
    "};",
    '',
  ].join('\n');
  const fixtureFile = path.join(workDir, 'panel-contract.fixture.ts');
  const configFile = path.join(workDir, 'panel-contract.tsconfig.json');
  await writeFile(fixtureFile, fixture);
  await writeFile(
    configFile,
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          noUnusedLocals: false,
          noUnusedParameters: false,
        },
        files: ['panel-contract.fixture.ts'],
      },
      null,
      2,
    ),
  );
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const result = spawnSync(process.execPath, [tsc, '-p', configFile], { encoding: 'utf8' });
  assert.ok(!result.error, `tsc could not run: ${result.error}`);
  assert.equal(
    result.status,
    0,
    `the panel contract fixture must type-check:\n${(result.stdout || '') + (result.stderr || '')}`,
  );
});

section('the renderer installs the entry point before anything asynchronous', async () => {
  const main = fs.readFileSync(path.join(root, 'src/main.ts'), 'utf8');
  assert.match(main, /^import \{ installEditorPluginRegistry \} from ['"]\.\/plugins\/install['"];?$/m);
  const call = main.search(/^installEditorPluginRegistry\(\);?$/m);
  const firstAwait = main.search(/\bawait\b/);
  assert.ok(call >= 0, 'src/main.ts calls installEditorPluginRegistry()');
  assert.ok(firstAwait >= 0 && call < firstAwait, 'the call comes before the first await');
  assert.ok(call < main.indexOf('await initI18n()'), 'the call comes before await initI18n()');
  assert.equal(packageJson.scripts['smoke:plugin-registry'], 'node scripts/plugin-registry-smoke.mjs');
});

// ---------------------------------------------------------------------------
// 1 つ落ちても残りを流す（どの確かめが落ちたかを全部見せる）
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
  console.error(`plugin-registry smoke: ${failures.length} of ${sections.length} checks failed`);
} else {
  console.log(`plugin-registry smoke: ok (${sections.length} checks)`);
}
// 落ちた確かめが残した待ち（時間切れのタイマーなど）で終了が遅れないよう、ここで終える
process.exit(failures.length > 0 ? 1 : 0);
