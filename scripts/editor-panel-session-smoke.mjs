// パネル（v2）の表示を維持する条件と後始末（合成部品）の smoke。
// 実際の登録の表（registry.ts）と模擬の配信・通信・時計で、選択から mounted までの寿命、
// 登録の交代（sameContribution・保留・遅着）、台帳の変化、終了の順番と後始末を確かめる。
// 実 iframe・実通信の対照は実際の別オリジンでの試験（Electron の試験ホスト）が持つ。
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
const workDir = await makeSmokeScratch('editor-panel-session-');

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

const tableFile = await bundle(
  'table',
  ['registry.ts', 'contributions.ts', 'localize.ts', 'limits.ts', 'hostVersion.ts', 'registrationChecks.ts', 'jsonSchemaSubset.ts', 'manifestSchema.ts']
    .map((file) => `export * from ${src(file)};`)
    .join('\n'),
);
// 合成部品。vue の反応性も同じ束ねから出す（外の vue と混ぜない）
const panelsFile = await bundle(
  'panels',
  `export { usePluginPanels } from ${JSON.stringify(path.join(root, 'src/composables/usePluginPanels.ts'))};\n` +
    `export { PANEL_FAILURE_DISPLAY_KEY } from ${src('panelSession.ts')};\n` +
    `export { ref, effectScope, toRaw } from 'vue';\n`,
);
const tableApi = await import(pathToFileURL(tableFile).href);
const vue = await import(pathToFileURL(panelsFile).href);

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------
const sections = [];
const section = (title, fn) => sections.push([title, fn]);
const flush = () => new Promise((resolve) => setImmediate(resolve));

const HOST_VERSION = '1.3.0';
const PARENT = 'https://editor.example.invalid';
const ASSET = {
  origin: 'https://panels.example.invalid',
  buildId: 'build-1',
  element: 'sample-point-guide',
  allowPointCount: true,
};
const REF = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };
const NAME = '@example/alpha/guide';

/** 模擬時計（順番の記録も持つ） */
function makeClock(order) {
  const pending = new Map();
  let seq = 0;
  let now = 0;
  return {
    timers: {
      setTimeout(callback, ms) {
        seq += 1;
        pending.set(seq, { callback, at: now + ms });
        return seq;
      },
      clearTimeout(handle) {
        if (pending.delete(handle)) order.push('clock-clear');
      },
      now: () => now,
    },
    advance(ms) {
      now += ms;
      for (const [id, job] of [...pending]) {
        if (job.at <= now) {
          pending.delete(id);
          job.callback();
        }
      }
    },
  };
}

/** 通信部品の模擬（openChannel を差し替える） */
function makeChannels(order) {
  const created = [];
  const openChannel = (options) => {
    const channel = {
      container: options.container,
      url: options.url,
      element: options.element,
      inits: [],
      updates: [],
      disposed: false,
      fireReady: () => options.events.onReady(),
      fireMounted: () => options.events.onMounted(),
      fireClose: () => options.events.onClose(),
      fireError: (code) => options.events.onError(code),
      fireFailure: (code) => options.events.onFailure(code),
      // 通信部品は規定欄だけで通信文を組み立てる。ここでも同じ形で記録する
      sendInit: (state) => channel.inits.push({ type: 'init', ...state }),
      sendUpdate: (state) => channel.updates.push({ type: 'update', ...state }),
      dispose: () => {
        channel.disposed = true;
        order.push('port-close');
        order.push('frame-remove');
      },
    };
    created.push(channel);
    return channel;
  };
  return { openChannel, created };
}

/** 配信機能の模擬。lookup は毎回新たに凍結した同値を返す */
function makeHost(hooks = {}) {
  const order = hooks.order ?? [];
  const host = {
    entries: hooks.entries ?? [{ ref: REF, asset: { ...ASSET } }],
    issueCalls: [],
    issueImpl: hooks.issue ?? null,
    rejectIssue: hooks.rejectIssue ?? false,
    failRevoke: hooks.failRevoke ?? false,
    revoked: [],
    listeners: new Set(),
    lookupCalls: 0,
    lookup(ref) {
      host.lookupCalls += 1;
      const found = host.entries.find(
        (entry) =>
          entry.ref.pluginId === ref.pluginId &&
          entry.ref.version === ref.version &&
          entry.ref.panelId === ref.panelId,
      );
      return found ? Object.freeze(structuredClone(found.asset)) : null;
    },
    async issue(ref, buildId) {
      const index = host.issueCalls.push({ ref: { ...ref }, buildId });
      if (host.issueImpl !== null) return host.issueImpl(ref, buildId, index);
      if (host.rejectIssue) throw new Error('the issue request was refused');
      const asset = host.lookup(ref);
      const origin = asset ? asset.origin : ASSET.origin;
      return { url: `${origin}/${buildId}/${ref.panelId}`, lease: `lease-${index}` };
    },
    async revoke(lease) {
      host.revoked.push(lease);
      order.push('revoke');
      if (host.failRevoke) throw new Error('the revoke request failed');
    },
    subscribe(onChange) {
      host.listeners.add(onChange);
      return () => host.listeners.delete(onChange);
    },
    replaceEntries(entries, options = {}) {
      host.entries = entries;
      if (options.notify === false) return; // 台帳を変えるだけで知らせを遅らせる
      for (const listener of [...host.listeners]) listener();
    },
  };
  return host;
}

/** 権利の検証器の模擬（答えは試験が後から返す） */
function makeVerifier() {
  const pending = [];
  const verifier = {
    listeners: new Set(),
    verify() {
      return new Promise((resolve) => pending.push(resolve));
    },
    subscribe(listener) {
      verifier.listeners.add(listener);
      return () => verifier.listeners.delete(listener);
    },
    notify() {
      for (const listener of [...verifier.listeners]) listener();
    },
    settleAll(answer) {
      const waiting = pending.splice(0);
      for (const settle of waiting) settle(answer);
    },
  };
  return verifier;
}

function panelManifest(overrides = {}) {
  return {
    manifestVersion: 1,
    id: '@example/alpha',
    version: '1.0.0',
    name: 'Provider One',
    kind: 'editor',
    license: 'MIT',
    contributes: {
      editor: {
        panelVersion: 1,
        panels: [
          {
            id: 'guide',
            title: { ja: '対応点ガイド', en: 'Point guide' },
            place: 'mapEdit.header',
            element: 'sample-point-guide',
            context: 'point-count',
          },
        ],
      },
    },
    ...overrides,
  };
}

/** 別の提供元（@example/beta）の宣言。要素は同じで id は同じでもよい（_pluginId が違う） */
function betaManifest(overrides = {}) {
  return panelManifest({
    id: '@example/beta',
    name: 'Provider Beta',
    ...overrides,
  });
}

const BETA_REF = { pluginId: '@example/beta', version: '1.0.0', panelId: 'guide' };

/** 1 つの試験環境。表・配信・通信・時計・合成部品をまとめて作る */
function makeEnv(extra = {}) {
  const order = [];
  const clock = makeClock(order);
  const channelFactory = makeChannels(order);
  const host = 'host' in extra ? extra.host : makeHost({ order, ...(extra.hostHooks ?? {}) });
  const table = tableApi.createEditorPluginRegistry({ hostVersion: HOST_VERSION, ...(extra.registry ?? {}) });
  const state = vue.ref({
    mapGen: 1,
    count: 3,
    locale: 'ja',
    loaded: true,
    crs: false,
    ...(extra.state ?? {}),
  });
  const panels = vue.usePluginPanels({
    port: table.port,
    host,
    parentOrigin: () => PARENT,
    mapLoadGeneration: () => state.value.mapGen,
    pointCount: () => state.value.count,
    locale: () => state.value.locale,
    initialLoadDone: () => state.value.loaded,
    crsVisible: () => state.value.crs,
    timers: clock.timers,
    openChannel: channelFactory.openChannel,
    mountTimeoutMs: 30000,
  });
  // 枠が容器を用意したものとする（実画面では枠の部品が emit する）。
  // container: false のときはまだ用意していない状態から試験する
  if (extra.container !== false) {
    panels.setContainer({ fake: 'container' });
  }
  return {
    order,
    clock,
    channels: channelFactory,
    host,
    registry: table.registry,
    port: table.port,
    state,
    panels,
  };
}

async function registerFlushed(env, manifest) {
  const off = env.registry.register(manifest, {});
  await flush();
  return off;
}

/** 選んで、発行を済ませ、ready → 初期値 → mounted まで進める */
async function openMounted(env, name = NAME) {
  assert.equal(env.panels.select(name), true, 'the select must succeed');
  await flush();
  const channel = env.channels.created.at(-1);
  assert.ok(channel, 'the channel must be created after the issue resolves');
  channel.fireReady();
  await flush();
  channel.fireMounted();
  await flush();
  return channel;
}

// ---------------------------------------------------------------------------
// 基本的な起動
// ---------------------------------------------------------------------------
section('selection re-checks the row, issues once, and opens the body with the verified url', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.rows.value.length, 1, 'the launchable row appears');
  assert.equal(env.panels.select(NAME), true);
  await flush();
  assert.equal(env.host.issueCalls.length, 1, 'the issue happens once');
  assert.deepEqual(env.host.issueCalls[0].ref, REF, 'the ref uses the folded plugin id');
  assert.equal(env.host.issueCalls[0].buildId, ASSET.buildId);
  const channel = env.channels.created.at(-1);
  assert.ok(channel, 'the channel opens');
  assert.equal(channel.url, `${ASSET.origin}/${ASSET.buildId}/guide`, 'the verified url reaches the channel');
  assert.equal(channel.element, 'sample-point-guide');
  assert.ok(channel.container, 'the container from the frame reaches the channel');
  assert.equal(env.panels.frame.value.state, 'preparing');
  assert.equal(env.panels.frame.value.failure, null);
});

section('the initial value goes out once after ready, and mounted shows the panel', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  assert.equal(channel.inits.length, 1, 'the initial value goes out once');
  assert.deepEqual(
    channel.inits[0],
    { type: 'init', locale: 'ja', theme: 'light', revision: 1, context: { pointCount: 3 } },
  );
  assert.equal(env.panels.frame.value.state, 'shown');
  assert.equal(env.panels.frame.value.title, '対応点ガイド');
  assert.equal(env.panels.frame.value.provider, 'Provider One');
  assert.equal(env.panels.selectedName.value, NAME);
});

section('the messages carry only the agreed fields (no map name, uid, coordinates, or connection info)', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  env.state.value.count = 4;
  await flush();
  assert.equal(channel.updates.length, 1);
  assert.deepEqual(channel.updates[0], {
    type: 'update',
    locale: 'ja',
    theme: 'light',
    revision: 2,
    context: { pointCount: 4 },
  });
  // 送った欄は規定の 5 つだけ
  assert.deepEqual(Object.keys(channel.inits[0]).sort(), ['context', 'locale', 'revision', 'theme', 'type']);
  assert.deepEqual(Object.keys(channel.updates[0]).sort(), ['context', 'locale', 'revision', 'theme', 'type']);
});

section('a declaration without context and one with none always send null regardless of the permission', async () => {
  // 点数の許可がある台帳でも、宣言で context を省いた場合と none の場合は null
  const env = makeEnv({
    hostHooks: {
      entries: [
        { ref: REF, asset: { ...ASSET } },
        {
          ref: { pluginId: '@example/alpha', version: '1.0.0', panelId: 'omitted' },
          asset: { ...ASSET },
        },
        {
          ref: { pluginId: '@example/alpha', version: '1.0.0', panelId: 'none' },
          asset: { ...ASSET, allowPointCount: false },
        },
      ],
    },
  });
  await registerFlushed(
    env,
    panelManifest({
      contributes: {
        editor: {
          panelVersion: 1,
          panels: [
            { id: 'guide', title: { ja: '対応点ガイド' }, place: 'mapEdit.header', element: 'sample-point-guide', context: 'point-count' },
            { id: 'omitted', title: { ja: '省略' }, place: 'mapEdit.header', element: 'sample-point-guide' },
            { id: 'none', title: { ja: 'なし' }, place: 'mapEdit.header', element: 'sample-point-guide', context: 'none' },
          ],
        },
      },
    }),
  );
  for (const [name, expected] of [
    ['@example/alpha/omitted', null],
    ['@example/alpha/none', null],
  ]) {
    assert.equal(env.panels.select(name), true, name);
    await flush();
    const channel = env.channels.created.at(-1);
    channel.fireReady();
    await flush();
    channel.fireMounted();
    await flush();
    assert.equal(channel.inits[0].context, expected, name);
    await env.panels.close();
    await flush();
  }
});

section('a verified url waits for the container and opens when the frame provides one', async () => {
  const env = makeEnv({ container: false });
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  assert.equal(env.channels.created.length, 0, 'nothing opens without a container');
  assert.equal(env.panels.frame.value.state, 'preparing');
  env.panels.setContainer({ fake: 'container' });
  const channel = env.channels.created.at(-1);
  assert.ok(channel, 'the body opens once the container arrives');
  assert.equal(channel.url, `${ASSET.origin}/${ASSET.buildId}/guide`);
  channel.fireReady();
  await flush();
  channel.fireMounted();
  await flush();
  assert.equal(env.panels.frame.value.state, 'shown');
});

// ---------------------------------------------------------------------------
// 時間
// ---------------------------------------------------------------------------
section('the deadline spans selection to mounted and responses do not extend it', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  const channel = env.channels.created.at(-1);
  env.clock.advance(29999);
  assert.equal(env.panels.frame.value.state, 'preparing', 'just before the deadline it still prepares');
  channel.fireReady();
  await flush();
  assert.equal(channel.inits.length, 1, 'the response (ready) still works before the deadline');
  env.clock.advance(1);
  assert.equal(env.panels.frame.value.state, 'failed');
  assert.equal(env.panels.frame.value.failure, 'timeout');
  assert.equal(channel.disposed, true, 'the timed-out body is removed');
  assert.deepEqual(env.host.revoked, ['lease-1']);
  // 自動の再試行は無い
  env.clock.advance(60000);
  await flush();
  assert.equal(env.host.issueCalls.length, 1, 'no automatic retry issues again');
  assert.equal(env.panels.frame.value.state, 'failed');
});

section('the deadline fires while the issue is still pending and the late lease is released', async () => {
  const env = makeEnv();
  env.host.issueImpl = (ref, buildId, index) =>
    new Promise((resolve) => {
      env.host.settle = () => resolve({ url: `${ASSET.origin}/${buildId}/${ref.panelId}`, lease: `lease-${index}` });
    });
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  assert.equal(env.channels.created.length, 0, 'the issue is still pending');
  assert.equal(env.panels.frame.value.state, 'preparing');
  env.clock.advance(30000);
  assert.equal(env.panels.frame.value.state, 'failed');
  assert.equal(env.panels.frame.value.failure, 'timeout');
  // 遅れて解決した発行は開かれず、失効だけする
  env.host.settle();
  await flush();
  assert.equal(env.channels.created.length, 0, 'the late result opens nothing');
  assert.deepEqual(env.host.revoked, ['lease-1'], 'the late lease is released');
});

section('advancing the clock after mounted does not fail the panel', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  await openMounted(env);
  env.clock.advance(29999);
  assert.equal(env.panels.frame.value.state, 'shown');
  env.clock.advance(2);
  assert.equal(env.panels.frame.value.state, 'shown', 'the deadline is cleared at mounted');
});

section('manual retry alone starts a new generation', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  env.clock.advance(30000);
  assert.equal(env.panels.frame.value.state, 'failed');
  env.panels.retry();
  await flush();
  assert.equal(env.host.issueCalls.length, 2, 'the manual retry issues again');
  const channel = env.channels.created.at(-1);
  channel.fireReady();
  await flush();
  channel.fireMounted();
  await flush();
  assert.equal(env.panels.frame.value.state, 'shown');
  assert.deepEqual(env.host.revoked, ['lease-1'], 'the failed generation released its lease');
});

// ---------------------------------------------------------------------------
// 期限の引き継ぎ（設計 §3.2。準備の途中の作り直しは初めの 30 秒を延ばさない）
// ---------------------------------------------------------------------------
section('a ledger change 29 seconds into the preparation still fails at the original 30 seconds', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  env.clock.advance(29000);
  // 起動できる台帳の値が変わる → 枠を保ったまま再準備（発行はやり直す）
  env.host.replaceEntries([{ ref: REF, asset: { ...ASSET, buildId: 'build-2' } }]);
  await flush();
  assert.equal(env.host.issueCalls.length, 2, 'the changed ledger value re-issues');
  assert.equal(env.host.issueCalls[1].buildId, 'build-2');
  assert.equal(env.panels.frame.value.state, 'preparing');
  // 再準備の最中でも、期限は初めの選択から 30 秒のまま
  env.clock.advance(1000);
  assert.equal(env.panels.frame.value.state, 'failed', 'the re-prepared body fails at the original deadline');
  assert.equal(env.panels.frame.value.failure, 'timeout');
});

section('a re-prepare at the issue result inherits the remaining time only', async () => {
  const env = makeEnv();
  env.host.issueImpl = (ref, buildId, index) =>
    new Promise((resolve) => {
      env.host.settle = () => resolve({ url: `${ASSET.origin}/${buildId}/${ref.panelId}`, lease: `lease-${index}` });
    });
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  env.clock.advance(29000);
  // 発行の待ちの間に台帳の値を変えて、知らせは出さずに置いておく
  env.host.replaceEntries([{ ref: REF, asset: { ...ASSET, buildId: 'build-2' } }], { notify: false });
  env.host.settle();
  await flush();
  // 発行結果での再照合が再準備を始める。期限は当初の残りの 1 秒
  assert.equal(env.host.issueCalls.length, 2);
  assert.equal(env.host.issueCalls[1].buildId, 'build-2');
  assert.equal(env.panels.frame.value.state, 'preparing');
  env.clock.advance(999);
  assert.equal(env.panels.frame.value.state, 'preparing', 'one tick before the original deadline it still prepares');
  env.clock.advance(1);
  assert.equal(env.panels.frame.value.state, 'failed');
  assert.equal(env.panels.frame.value.failure, 'timeout');
});

section('a registration-key handover during the preparation does not extend the deadline', async () => {
  const env = makeEnv();
  const off = await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  env.clock.advance(29000);
  // 同じ宣言で key だけ付け替わる（保留中の発行も付け替えずに発行し直す道）
  off();
  env.registry.register(panelManifest(), {});
  await flush();
  assert.equal(env.panels.frame.value.state, 'preparing');
  env.clock.advance(1000);
  assert.equal(env.panels.frame.value.state, 'failed', 'the key handover does not wind the clock again');
  assert.equal(env.panels.frame.value.failure, 'timeout');
});

section('a ledger change after display starts a fresh 30 seconds', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  await openMounted(env);
  // 表示済みなら旧期限は終わっているので、作り直しの開始から新たに 30 秒
  env.host.replaceEntries([{ ref: REF, asset: { ...ASSET, buildId: 'build-2' } }]);
  await flush();
  assert.equal(env.host.issueCalls.length, 2);
  assert.equal(env.panels.frame.value.state, 'preparing');
  env.clock.advance(29999);
  assert.equal(env.panels.frame.value.state, 'preparing', 'the fresh deadline spans the full 30 seconds');
  env.clock.advance(1);
  assert.equal(env.panels.frame.value.state, 'failed');
  assert.equal(env.panels.frame.value.failure, 'timeout');
});

section('a ledger or registration change while failed does not re-issue, and manual retry takes a fresh 30 seconds', async () => {
  const env = makeEnv();
  const off = await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  env.clock.advance(30000);
  assert.equal(env.panels.frame.value.state, 'failed');
  // 失敗中に台帳が変わっても発行しない
  env.host.replaceEntries([{ ref: REF, asset: { ...ASSET, buildId: 'build-2' } }]);
  await flush();
  assert.equal(env.host.issueCalls.length, 1, 'a changed ledger issues nothing while failed');
  assert.equal(env.panels.frame.value.state, 'failed');
  // 失敗中に登録が交代しても（通知の中で台帳の値も違う）発行しない
  env.host.replaceEntries([{ ref: REF, asset: { ...ASSET, buildId: 'build-3' } }], { notify: false });
  off();
  env.registry.register(panelManifest(), {});
  await flush();
  assert.equal(env.host.issueCalls.length, 1, 'a registration change issues nothing while failed');
  assert.equal(env.panels.frame.value.state, 'failed');
  // 手動の再試行だけが新しい 30 秒を取る
  env.panels.retry();
  await flush();
  assert.equal(env.host.issueCalls.length, 2, 'the manual retry issues for the latest ledger value');
  assert.equal(env.host.issueCalls[1].buildId, 'build-3');
  env.clock.advance(29999);
  assert.equal(env.panels.frame.value.state, 'preparing', 'the retry spans a fresh 30 seconds');
  env.clock.advance(1);
  assert.equal(env.panels.frame.value.state, 'failed');
  assert.equal(env.panels.frame.value.failure, 'timeout');
});

// ---------------------------------------------------------------------------
// 更新
// ---------------------------------------------------------------------------
section('changes during preparation keep only the latest and one update follows mounted', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  const channel = env.channels.created.at(-1);
  channel.fireReady();
  await flush();
  env.state.value.count = 5;
  env.state.value.count = 7;
  assert.equal(channel.updates.length, 0, 'nothing goes out before mounted');
  channel.fireMounted();
  await flush();
  assert.equal(channel.updates.length, 1, 'only one update follows mounted');
  assert.deepEqual(channel.updates[0].context, { pointCount: 7 }, 'the update carries the latest value only');
});

section('a held change equal to the sent value sends nothing after mounted', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  const channel = env.channels.created.at(-1);
  channel.fireReady();
  await flush();
  // 3 → 5 → 3: 最後の保留は初期値と同じなので、mounted が来ても送らない
  env.state.value.count = 5;
  env.state.value.count = 3;
  channel.fireMounted();
  await flush();
  assert.equal(channel.updates.length, 0, 'no update when the held value equals the sent one');
  env.state.value.count = 6;
  assert.equal(channel.updates.length, 1);
});

section('updates after mounted replace the whole value only when it differs', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  env.state.value.count = 4;
  assert.deepEqual(channel.updates[0].context, { pointCount: 4 });
  env.state.value.locale = 'en';
  assert.equal(channel.updates.length, 2);
  assert.deepEqual(
    channel.updates[1],
    { type: 'update', locale: 'en', theme: 'light', revision: 3, context: { pointCount: 4 } },
  );
  assert.deepEqual(
    channel.updates[0],
    { type: 'update', locale: 'ja', theme: 'light', revision: 2, context: { pointCount: 4 } },
  );
  // 世代内で revision は単調に増える
  const revisions = [channel.inits[0].revision, ...channel.updates.map((update) => update.revision)];
  assert.deepEqual(revisions, [1, 2, 3]);
});

// ---------------------------------------------------------------------------
// 登録の交代
// ---------------------------------------------------------------------------
section('a same-contribution reregistration in one notification keeps the body and updates the key', async () => {
  const env = makeEnv();
  const off = await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  // 同じ同期の処理の中で外して登録し直す（知らせは 1 つにまとまる）
  off();
  env.registry.register(panelManifest(), {});
  await flush();
  assert.equal(channel.disposed, false, 'the body stays');
  assert.equal(env.host.issueCalls.length, 1, 'the issue is not repeated');
  assert.equal(env.panels.frame.value.state, 'shown');
  // 付け替えた key で送信が続く
  env.state.value.count = 6;
  assert.equal(channel.updates.length, 1);
  assert.deepEqual(channel.updates[0].context, { pointCount: 6 });
  // 世代をまたいで revision は続きから増える（付け替えで初期化しない）
  assert.equal(channel.inits[0].revision, 1);
  assert.equal(channel.updates[0].revision, 2);
});

section('a provider-only rename changes the candidate and the frame names without re-issuing', async () => {
  const env = makeEnv();
  const off = await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  off();
  env.registry.register(panelManifest({ name: 'Provider Two' }), {});
  await flush();
  assert.equal(env.panels.rows.value[0].provider, 'Provider Two', 'the candidate shows the new provider');
  assert.equal(env.panels.frame.value.provider, 'Provider Two', 'the frame shows the new provider');
  assert.equal(env.panels.frame.value.state, 'shown');
  assert.equal(channel.disposed, false, 'the shown body is not re-issued');
  assert.equal(env.host.issueCalls.length, 1);
});

section('sends while the key is gone are held until the notification and only the latest goes out', async () => {
  const env = makeEnv();
  const off = await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  off();
  env.state.value.count = 5;
  env.state.value.count = 7;
  assert.equal(channel.updates.length, 0, 'the send is held while the key is gone');
  env.registry.register(panelManifest(), {});
  await flush();
  assert.equal(channel.updates.length, 1, 'only the latest value goes out after the rematch');
  assert.deepEqual(channel.updates[0].context, { pointCount: 7 });
  assert.equal(channel.disposed, false);
});

section('receipts of the current generation are held in order and replayed after the rematch', async () => {
  const env = makeEnv();
  const off = await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  const channel = env.channels.created.at(-1);
  off();
  channel.fireReady();
  channel.fireMounted();
  assert.equal(channel.inits.length, 0, 'the receipts are held while the key is gone');
  env.registry.register(panelManifest(), {});
  await flush();
  assert.equal(channel.inits.length, 1, 'the ready is replayed first');
  assert.equal(env.panels.frame.value.state, 'shown', 'the mounted follows the ready in order');
  assert.equal(channel.disposed, false);
});

section('a pending issue is not re-attached: the session issues again and revokes the late result', async () => {
  const env = makeEnv();
  // 発行を試験の手で止める
  env.host.issueImpl = (ref, buildId, index) =>
    new Promise((resolve) => {
      env.host.settle = () => resolve({ url: `${ASSET.origin}/${buildId}/${ref.panelId}`, lease: `lease-${index}` });
    });
  const off = await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  assert.equal(env.host.issueCalls.length, 1);
  const settleFirst = env.host.settle;
  off();
  env.registry.register(panelManifest(), {});
  await flush();
  assert.equal(env.host.issueCalls.length, 2, 'the session issues again for the new key');
  const settleSecond = env.host.settle;
  settleFirst();
  await flush();
  assert.deepEqual(env.host.revoked, ['lease-1'], 'the late old result is only revoked');
  assert.equal(env.channels.created.length, 0, 'the late result opens nothing');
  settleSecond();
  await flush();
  const channel = env.channels.created.at(-1);
  assert.ok(channel, 'the fresh result opens the body');
  assert.equal(channel.url.includes('build-1'), true);
  channel.fireReady();
  await flush();
  channel.fireMounted();
  await flush();
  assert.equal(env.panels.frame.value.state, 'shown');
  assert.deepEqual(env.host.revoked, ['lease-1']);
});

section('a successor with a different declaration or version ends the session', async () => {
  for (const changed of [
    ['element', panelManifest({ contributes: { editor: { panelVersion: 1, panels: [{ id: 'guide', title: { ja: '対応点ガイド' }, place: 'mapEdit.header', element: 'other-point-guide', context: 'point-count' }] } } })],
    ['version', panelManifest({ version: '1.0.1' })],
  ]) {
    const env = makeEnv();
    const off = await registerFlushed(env, panelManifest());
    const channel = await openMounted(env);
    off();
    env.registry.register(changed[1], {});
    await flush();
    assert.equal(env.panels.frame.value, null, `${changed[0]}: the session ends`);
    assert.equal(channel.disposed, true, `${changed[0]}: the body is removed`);
    assert.deepEqual(env.host.revoked, ['lease-1'], `${changed[0]}: the lease is released`);
  }
});

section('a checking successor ends the session', async () => {
  const env = makeEnv();
  const verifier = makeVerifier();
  env.registry.setEntitlementVerifier(verifier);
  const off = await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  off();
  env.registry.register(panelManifest({ entitlement: { productId: 'p', requiredEntitlement: 'e' } }), {});
  await flush();
  assert.equal(env.panels.frame.value, null, 'a checking successor does not inherit the session');
  assert.equal(channel.disposed, true);
  verifier.settleAll({ allowed: false, code: 'plan' });
  await flush();
});

section('a disappearance and a return in separate notices does not hand over the session', async () => {
  const env = makeEnv();
  const off = await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  off();
  await flush();
  // 消滅の知らせの中に後継は無いので閉じる
  assert.equal(env.panels.frame.value, null, 'the session ends at the disappearance notice');
  assert.equal(channel.disposed, true, 'the body is removed');
  assert.deepEqual(env.host.revoked, ['lease-1']);
  // 別の知らせで現れた同じ宣言には引き継がない
  env.registry.register(panelManifest(), {});
  await flush();
  assert.equal(env.panels.frame.value, null, 'a separate notice does not revive the session');
  assert.equal(env.channels.created.length, 1, 'no new body opens');
  assert.equal(env.host.issueCalls.length, 1, 'no new issue happens for the separate return');
  assert.equal(channel.disposed, true);
});

section('entitlement re-verification keeps sending while active and ends the session when denied', async () => {
  const env = makeEnv();
  const verifier = makeVerifier();
  env.registry.setEntitlementVerifier(verifier);
  const off = await registerFlushed(env, panelManifest({ entitlement: { productId: 'p', requiredEntitlement: 'e' } }));
  verifier.settleAll({ allowed: true });
  await flush();
  const channel = await openMounted(env);
  // 検証器の再検査を始める（確かめの間は active を保つ）
  verifier.notify();
  await flush();
  assert.equal(env.panels.frame.value.state, 'shown', 'the row stays active during the re-verification');
  env.state.value.count = 9;
  assert.equal(channel.updates.length, 1, 'sending continues while the row stays active');
  verifier.settleAll({ allowed: false, code: 'plan' });
  await flush();
  assert.equal(env.panels.frame.value, null, 'the denial ends the session');
  assert.equal(channel.disposed, true);
  assert.deepEqual(env.host.revoked, ['lease-1']);
});

section('unrelated row changes are ignored', async () => {
  const env = makeEnv({
    hostHooks: { entries: [{ ref: REF, asset: { ...ASSET } }, { ref: BETA_REF, asset: { ...ASSET } }] },
  });
  const off = await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  await registerFlushed(env, betaManifest());
  assert.equal(channel.disposed, false, 'another row changes nothing');
  assert.equal(env.host.issueCalls.length, 1);
  assert.equal(env.panels.frame.value.state, 'shown');
  assert.equal(env.panels.rows.value.length, 2);
});

// ---------------------------------------------------------------------------
// 台帳
// ---------------------------------------------------------------------------
section('an equal fresh-frozen ledger issues nothing again', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  env.host.replaceEntries([{ ref: REF, asset: { ...ASSET } }]);
  assert.equal(channel.disposed, false, 'equal values (fresh frozen objects) change nothing');
  assert.equal(env.host.issueCalls.length, 1, 'no re-issue, no re-preparation');
  assert.equal(env.panels.frame.value.state, 'shown');
});

section('a changed but launchable ledger discards the old body and re-prepares in place', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  env.host.replaceEntries([{ ref: REF, asset: { ...ASSET, buildId: 'build-2' } }]);
  assert.equal(channel.disposed, true, 'the old body is discarded');
  assert.deepEqual(env.host.revoked, ['lease-1']);
  assert.equal(env.panels.frame.value.state, 'preparing', 'the frame stays while the body is re-prepared');
  assert.equal(env.panels.selectedName.value, NAME, 'the selection stays');
  // 旧世代の遅着は新しい世代に何もしない
  channel.fireReady();
  channel.fireFailure('protocol');
  assert.equal(env.channels.created.length, 1, 'the old generation opens nothing');
  await flush();
  assert.equal(env.host.issueCalls.length, 2);
  assert.equal(env.host.issueCalls[1].buildId, 'build-2');
  const next = env.channels.created.at(-1);
  assert.equal(next.url.includes('build-2'), true);
  assert.equal(next.inits.length, 0, 'the old generation must not init the new body');
  next.fireReady();
  await flush();
  next.fireMounted();
  await flush();
  assert.equal(env.panels.frame.value.state, 'shown');
});

section('an unsuitable or permission-lost ledger closes the session', async () => {
  for (const [label, asset, reason] of [
    ['element mismatch', { ...ASSET, element: 'other-point-guide' }, 'invalid_asset'],
    ['point count denied', { ...ASSET, allowPointCount: false }, 'point_count_denied'],
  ]) {
    const env = makeEnv();
    await registerFlushed(env, panelManifest());
    const channel = await openMounted(env);
    env.host.replaceEntries([{ ref: REF, asset }]);
    assert.equal(env.panels.frame.value, null, `${label}: the session closes`);
    assert.equal(channel.disposed, true, `${label}: the body is removed`);
    assert.deepEqual(env.host.revoked, ['lease-1'], `${label}: the lease is released`);
  }
});

section('an emptied ledger closes synchronously and a refilled same value does not revive', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  env.host.replaceEntries([]);
  // 同期の通知のうちに閉じる（await の前に全部済んでいる）
  assert.equal(env.panels.frame.value, null, 'the emptied ledger closes within the synchronous notice');
  assert.equal(channel.disposed, true);
  assert.deepEqual(env.host.revoked, ['lease-1']);
  env.host.replaceEntries([{ ref: REF, asset: { ...ASSET } }]);
  await flush();
  assert.equal(env.host.issueCalls.length, 1, 'the same value coming back revives nothing');
  assert.equal(env.panels.frame.value, null);
});

section('a delivery url that fails verification never reaches the channel', async () => {
  const env = makeEnv();
  env.host.issueImpl = () => ({ url: 'https://evil.example.invalid/guide', lease: 'lease-1' });
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  assert.equal(env.channels.created.length, 0, 'the rejected url opens no channel');
  assert.equal(env.panels.frame.value.state, 'failed');
  assert.equal(env.panels.frame.value.failure, 'delivery');
  assert.deepEqual(env.host.revoked, ['lease-1'], 'the lease of the rejected url is released');
});

// 発行の返却時の台帳の再照合（知らせが遅れている台帳の変化でも開かせない）
section('an issue result is re-checked against the ledger and a silently emptied ledger opens nothing', async () => {
  const env = makeEnv();
  env.host.issueImpl = (ref, buildId, index) =>
    new Promise((resolve) => {
      env.host.settle = () => resolve({ url: `${ASSET.origin}/${buildId}/${ref.panelId}`, lease: `lease-${index}` });
    });
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  assert.equal(env.host.issueCalls.length, 1);
  const lookupsBeforeConsume = env.host.lookupCalls;
  // 発行の待ちの間に台帳を空にして、知らせは出さずに置いておく
  env.host.replaceEntries([], { notify: false });
  env.host.settle();
  await flush();
  assert.ok(
    env.host.lookupCalls > lookupsBeforeConsume,
    'the ledger is looked up again when the issued url returns',
  );
  assert.equal(env.channels.created.length, 0, 'a body never opens against a silently emptied ledger');
  assert.equal(env.panels.frame.value, null, 'the session closes');
  assert.deepEqual(env.host.revoked, ['lease-1'], 'the lease of the unused url is released');
  // 遅れて知らせが届いても閉じたまま（二重の失効は無い）
  env.host.replaceEntries([]);
  await flush();
  assert.equal(env.panels.frame.value, null);
  assert.deepEqual(env.host.revoked, ['lease-1']);
});

section('an issue result whose ledger value changed is discarded and re-prepared with the new value', async () => {
  const env = makeEnv();
  let settleCount = 0;
  env.host.issueImpl = (ref, buildId, index) =>
    new Promise((resolve) => {
      env.host.settle = () => {
        settleCount += 1;
        resolve({ url: `${ASSET.origin}/${buildId}/${ref.panelId}`, lease: `lease-${index}` });
      };
    });
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  // 発行の待ちの間に台帳の値を変えて、知らせは出さずに置いておく
  env.host.replaceEntries([{ ref: REF, asset: { ...ASSET, buildId: 'build-2' } }], { notify: false });
  env.host.settle();
  await flush();
  assert.equal(env.channels.created.length, 0, 'the url for the old ledger value opens nothing');
  assert.deepEqual(env.host.revoked, ['lease-1'], 'the old result is released without being used');
  assert.equal(env.host.issueCalls.length, 2, 'the session re-issues for the new ledger value');
  assert.equal(env.host.issueCalls[1].buildId, 'build-2');
  assert.equal(settleCount, 1);
  env.host.settle();
  await flush();
  const channel = env.channels.created.at(-1);
  assert.ok(channel, 'the fresh ledger value opens the body');
  assert.equal(channel.url.includes('build-2'), true);
  channel.fireReady();
  await flush();
  channel.fireMounted();
  await flush();
  assert.equal(env.panels.frame.value.state, 'shown');
  assert.deepEqual(env.host.revoked, ['lease-1']);
});

section('a map change seen only at the issue result closes before the ledger re-check re-prepares', async () => {
  const env = makeEnv();
  env.host.issueImpl = (ref, buildId, index) =>
    new Promise((resolve) => {
      env.host.settle = () => resolve({ url: `${ASSET.origin}/${buildId}/${ref.panelId}`, lease: `lease-${index}` });
    });
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  // 知らせの来ない読み取り元を模して、反応を起こさずに地図の世代だけを進める
  vue.toRaw(env.state.value).mapGen = 2;
  // 台帳も知らせなしで、なお起動できる別の値に変える
  env.host.replaceEntries([{ ref: REF, asset: { ...ASSET, buildId: 'build-2' } }], { notify: false });
  env.host.settle();
  await flush();
  assert.equal(env.channels.created.length, 0, 'nothing opens after the map change');
  assert.equal(env.host.issueCalls.length, 1, 'the session does not re-prepare on its own after the map change');
  assert.deepEqual(env.host.revoked, ['lease-1']);
  assert.equal(env.panels.frame.value, null, 'the session is closed');
});

section('a revoke failure of an unused issue result is recorded without the url', async () => {
  const env = makeEnv({ hostHooks: { failRevoke: true } });
  env.host.issueImpl = (ref, buildId, index) =>
    new Promise((resolve) => {
      env.host.settle = () => resolve({ url: `${ASSET.origin}/${buildId}/${ref.panelId}`, lease: `lease-${index}` });
    });
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  env.host.replaceEntries([], { notify: false });
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args.map((item) => String(item)).join(' '));
  try {
    env.host.settle();
    await flush();
  } finally {
    console.error = originalError;
  }
  assert.equal(env.channels.created.length, 0);
  assert.ok(logged.length >= 1, 'the failed release of the unused result is recorded');
  for (const line of logged) {
    assert.equal(line.includes('https://'), false, `no url in the log: ${line}`);
    assert.equal(line.includes('lease-'), false, `no lease in the log: ${line}`);
  }
});

// ---------------------------------------------------------------------------
// 終了と後始末
// ---------------------------------------------------------------------------
section('close tears down in the fixed order and a second close is harmless', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  env.order.length = 0;
  env.panels.close();
  assert.deepEqual(env.order, ['port-close', 'frame-remove', 'revoke'], 'port closes, the frame goes, then the lease');
  assert.equal(channel.disposed, true);
  assert.deepEqual(env.host.revoked, ['lease-1']);
  assert.equal(env.panels.frame.value, null);
  assert.equal(env.panels.selectedName.value, null);
  env.panels.close();
  assert.deepEqual(env.order, ['port-close', 'frame-remove', 'revoke'], 'the second close does nothing');
  assert.deepEqual(env.host.revoked, ['lease-1'], 'the lease is released only once');
});

section('closing while preparing stops the clock before the port and the lease', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  assert.equal(env.panels.frame.value.state, 'preparing');
  env.order.length = 0;
  env.panels.close();
  assert.deepEqual(
    env.order,
    ['clock-clear', 'port-close', 'frame-remove', 'revoke'],
    'the clock stops first, then the port closes, the frame goes, and the lease is released',
  );
  assert.deepEqual(env.host.revoked, ['lease-1']);
});

section('a map generation change closes before the next send', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  env.state.value.mapGen = 2;
  assert.equal(env.panels.frame.value, null, 'the map change closes the panel synchronously');
  assert.equal(channel.disposed, true);
  assert.deepEqual(env.host.revoked, ['lease-1']);
  env.state.value.count = 9;
  assert.equal(channel.updates.length, 0, 'nothing is sent after the close');
});

section('a late arrival from the old generation does nothing', async () => {
  const env = makeEnv();
  await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  env.panels.close();
  env.order.length = 0;
  channel.fireReady();
  channel.fireMounted();
  channel.fireFailure('protocol');
  await flush();
  assert.equal(env.panels.frame.value, null, 'an old generation cannot reopen or fail the session');
  assert.deepEqual(env.order, [], 'no double release happens');
  assert.deepEqual(env.host.revoked, ['lease-1']);
});

section('an issue rejection fails the preparation without a crash', async () => {
  const env = makeEnv({ hostHooks: { rejectIssue: true } });
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.select(NAME), true);
  await flush();
  assert.equal(env.panels.frame.value.state, 'failed');
  assert.equal(env.panels.frame.value.failure, 'issue');
  assert.equal(env.channels.created.length, 0);
  assert.deepEqual(env.host.revoked, [], 'a refused issue leaves no lease');
  // 拒否が解けた後の手動の再試行だけが回復する
  env.host.rejectIssue = false;
  env.panels.retry();
  await flush();
  const channel = env.channels.created.at(-1);
  assert.ok(channel, 'the retry opens a fresh generation');
  channel.fireReady();
  await flush();
  channel.fireMounted();
  await flush();
  assert.equal(env.panels.frame.value.state, 'shown');
});

section('a revoke failure is recorded without the url', async () => {
  const env = makeEnv({ hostHooks: { failRevoke: true } });
  await registerFlushed(env, panelManifest());
  await openMounted(env);
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args.map((item) => String(item)).join(' '));
  try {
    env.panels.close();
    await flush();
  } finally {
    console.error = originalError;
  }
  assert.equal(env.panels.frame.value, null, 'the close itself succeeds');
  assert.ok(logged.length >= 1, 'the revoke failure is recorded');
  for (const line of logged) {
    assert.equal(line.includes('https://'), false, `no url in the log: ${line}`);
    assert.equal(line.includes('lease-'), false, `no lease in the log: ${line}`);
  }
});

section('repeated selection of the same row issues once, and another row switches', async () => {
  const env = makeEnv({
    hostHooks: { entries: [{ ref: REF, asset: { ...ASSET } }, { ref: BETA_REF, asset: { ...ASSET } }] },
  });
  await registerFlushed(env, panelManifest());
  await registerFlushed(env, betaManifest());
  // 連打は無視
  assert.equal(env.panels.select(NAME), true);
  assert.equal(env.panels.select(NAME), true);
  await flush();
  assert.equal(env.host.issueCalls.length, 1, 'the repeated click issues once');
  const channel = env.channels.created.at(-1);
  channel.fireReady();
  await flush();
  channel.fireMounted();
  await flush();
  assert.equal(env.panels.select(NAME), true, 'selecting the shown row keeps the frame');
  assert.equal(env.host.issueCalls.length, 1);
  // 別の項目なら先に閉じる
  assert.equal(env.panels.select('@example/beta/guide'), true);
  await flush();
  assert.equal(channel.disposed, true, 'the old frame closes first');
  assert.deepEqual(env.host.revoked, ['lease-1']);
  const beta = env.channels.created.at(-1);
  assert.equal(beta.url.includes('@example/beta') === false, true);
  beta.fireReady();
  await flush();
  beta.fireMounted();
  await flush();
  assert.equal(env.panels.frame.value.provider, 'Provider Beta');
});

section('scope dispose unsubscribes everything', async () => {
  const scope = vue.effectScope();
  let env;
  scope.run(() => {
    env = makeEnv();
  });
  await registerFlushed(env, panelManifest());
  const channel = await openMounted(env);
  scope.stop();
  assert.equal(channel.disposed, true, 'leaving the screen removes the body');
  assert.deepEqual(env.host.revoked, ['lease-1']);
  assert.equal(env.panels.frame.value, null);
  const before = env.panels.rows.value.length;
  await registerFlushed(env, betaManifest());
  assert.equal(env.panels.rows.value.length, before, 'the candidate watch is released too');
});

// ---------------------------------------------------------------------------
// 列挙と入口
// ---------------------------------------------------------------------------
section('rows stay empty until the initial load and while the crs panel is visible, and the crs panel closes the open one', async () => {
  const env = makeEnv({ state: { loaded: false } });
  await registerFlushed(env, panelManifest());
  assert.equal(env.panels.rows.value.length, 0, 'no candidates before the initial load');
  env.state.value.loaded = true;
  assert.equal(env.panels.rows.value.length, 1, 'the candidates appear after the load');
  await openMounted(env);
  env.state.value.crs = true;
  assert.equal(env.panels.rows.value.length, 0, 'no entry while the crs panel is visible');
  assert.equal(env.panels.frame.value, null, 'the crs panel closes the plugin panel');
  assert.equal(env.channels.created[0].disposed, true);
  env.state.value.crs = false;
  assert.equal(env.panels.rows.value.length, 1);
  assert.equal(env.panels.frame.value, null, 'closing the crs panel does not reopen automatically');
});

section('hidden rows do not appear, disabled rows show the reason and cannot be selected', async () => {
  // 配信機能なし → 行なし
  const withoutHost = makeEnv({ host: null });
  await registerFlushed(withoutHost, panelManifest());
  assert.equal(withoutHost.panels.rows.value.length, 0, 'no delivery means no entry');
  assert.equal(withoutHost.panels.select(NAME), false);
  // 台帳に該当なし → 行なし
  const emptyLedger = makeEnv({ hostHooks: { entries: [] } });
  await registerFlushed(emptyLedger, panelManifest());
  assert.equal(emptyLedger.panels.rows.value.length, 0);
  // 要素の不一致 → 無効な行と理由
  const mismatched = makeEnv({ hostHooks: { entries: [{ ref: REF, asset: { ...ASSET, element: 'other-point-guide' } }] } });
  await registerFlushed(mismatched, panelManifest());
  assert.equal(mismatched.panels.rows.value.length, 1, 'an invalid row stays visible with its reason');
  assert.equal(mismatched.panels.rows.value[0].disabledReason, 'invalid_asset');
  assert.equal(mismatched.panels.select(NAME), false, 'an invalid row cannot be selected');
  assert.equal(mismatched.host.issueCalls.length, 0);
  // 点数の許可なし → 無効な行と理由
  const denied = makeEnv({ hostHooks: { entries: [{ ref: REF, asset: { ...ASSET, allowPointCount: false } }] } });
  await registerFlushed(denied, panelManifest());
  assert.equal(denied.panels.rows.value.length, 1);
  assert.equal(denied.panels.rows.value[0].disabledReason, 'point_count_denied');
  assert.equal(denied.panels.select(NAME), false);
  assert.equal(denied.host.issueCalls.length, 0);
});

section('candidates keep updating after the panel closes', async () => {
  const env = makeEnv({
    hostHooks: { entries: [{ ref: REF, asset: { ...ASSET } }, { ref: BETA_REF, asset: { ...ASSET } }] },
  });
  await registerFlushed(env, panelManifest());
  await openMounted(env);
  env.panels.close();
  await registerFlushed(env, betaManifest());
  assert.equal(env.panels.rows.value.length, 2, 'the watch outlives the panel');
  assert.equal(env.panels.frame.value, null);
});

// ---------------------------------------------------------------------------
// 表の知らせのまとまり
// ---------------------------------------------------------------------------
section('table notifications arrive batched after synchronous operations', async () => {
  const env = makeEnv();
  let notices = 0;
  env.port.subscribe(() => {
    notices += 1;
  });
  env.registry.register(panelManifest(), {});
  env.registry.register(betaManifest(), {});
  assert.equal(notices, 0, 'synchronous operations batch the notice');
  await flush();
  assert.equal(notices, 1, 'the two registrations arrive as one notice');
});

// ---------------------------------------------------------------------------
// 失敗の理由の表示（設計 §3.2 の表。符号 9 種 → 文言キー 3 つ）
// ---------------------------------------------------------------------------
section('the nine failure codes map onto the three display keys of the design table', () => {
  // 自由文は表示も記録もしない。写し先は plugin_panel.* の 3 キーだけ
  assert.deepEqual(
    { ...vue.PANEL_FAILURE_DISPLAY_KEY },
    {
      timeout: 'timeout',
      protocol: 'protocol_error',
      definition: 'protocol_error',
      issue: 'failed',
      delivery: 'failed',
      random: 'failed',
      document: 'failed',
      hello: 'failed',
      render: 'failed',
    },
    'the failure-to-display-key copy follows the design table',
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
  console.error(`editor-panel-session smoke: ${failures.length} of ${sections.length} checks failed`);
} else {
  console.log(`editor-panel-session smoke: ok (${sections.length} checks)`);
}
process.exit(failures.length > 0 ? 1 : 0);
