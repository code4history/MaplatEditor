// パネル（v2）の Editor 側の通信（panelProtocol.ts / panelChannel.ts）の smoke。
// 使い捨ての乱数と fragment・監視と sandbox の準備・hello の検査・port 上の JSON 文字列の受信検査
// （文字列 → 文字数 → UTF-8 バイト数 → JSON 解析の順）・開始・初期値・更新の順を確かめる。
// 実 DOM は無いので、window・document・crypto・TextEncoder・JSON を模擬する（実 frame での対照は実機の試験が担う）。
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
const workDir = await makeSmokeScratch('editor-panel-channel-');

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

let api = null;
try {
  const bundleFile = await bundle(
    'all',
    `export * from ${src('panelProtocol.ts')};\nexport * from ${src('panelChannel.ts')};\n`,
  );
  api = await import(pathToFileURL(bundleFile).href);
} catch {
  api = null;
}

// ---------------------------------------------------------------------------
// 模擬環境（window・document・crypto）
// ---------------------------------------------------------------------------
function makeFakeWindow(ops) {
  const target = new EventTarget();
  let messageListeners = 0;
  return {
    addEventListener: (type, listener) => {
      ops.push(type === 'message' ? 'window-listener' : `window-listener:${type}`);
      if (type === 'message') messageListeners += 1;
      target.addEventListener(type, listener);
    },
    removeEventListener: (type, listener) => {
      if (type === 'message') messageListeners = Math.max(0, messageListeners - 1);
      target.removeEventListener(type, listener);
    },
    listenerCount: () => messageListeners,
    /** message の事件を、source・origin・data・ports を添えて届ける */
    dispatch(type, props) {
      const event = new Event(type);
      Object.assign(event, props);
      target.dispatchEvent(event);
    },
  };
}

function makeFakeIframe(ops) {
  const target = new EventTarget();
  const iframe = {
    contentWindow: { label: 'child' },
    removed: false,
    addEventListener: (type, listener) => {
      ops.push('iframe-listener');
      target.addEventListener(type, listener);
    },
    removeEventListener: (type, listener) => target.removeEventListener(type, listener),
    dispatchLoad: () => target.dispatchEvent(new Event('load')),
    remove: () => {
      ops.push('remove');
      iframe.removed = true;
    },
  };
  const record = (name) => ({
    get: () => iframe[`__${name}`],
    set: (value) => {
      ops.push(name);
      iframe[`__${name}`] = value;
    },
  });
  Object.defineProperty(iframe, 'sandbox', record('sandbox'));
  Object.defineProperty(iframe, 'referrerPolicy', record('referrerPolicy'));
  Object.defineProperty(iframe, 'src', record('src'));
  return iframe;
}

function makeFakeCrypto() {
  let counter = 0;
  return {
    requestedLengths: [],
    getRandomValues(array) {
      crypto.requestedLengths.push(array.length);
      for (let i = 0; i < array.length; i += 1) {
        counter = (counter + 1) & 0xff;
        array[i] = counter;
      }
      return array;
    },
  };
}

function makePort() {
  const port = {
    sent: [],
    closed: false,
    onmessage: null,
    postMessage(data) {
      port.sent.push(data);
    },
    close() {
      port.closed = true;
    },
  };
  return port;
}

function makeEvents() {
  const log = [];
  return {
    log,
    onReady: () => log.push(['ready']),
    onMounted: () => log.push(['mounted']),
    onClose: () => log.push(['close']),
    onError: (code) => log.push(['error', code]),
    onFailure: (code) => log.push(['failure', code]),
  };
}

/** window・document・crypto を模擬環境に差し替えて fn を走らせる */
async function withEnvironment(fn) {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousCrypto = globalThis.crypto;
  const environment = { ops: [], iframe: null, crypto: makeFakeCrypto() };
  environment.window = makeFakeWindow(environment.ops);
  globalThis.window = environment.window;
  globalThis.document = {
    createElement: () => {
      environment.ops.push('create');
      environment.iframe = makeFakeIframe(environment.ops);
      return environment.iframe;
    },
  };
  Object.defineProperty(globalThis, 'crypto', { value: environment.crypto, writable: true, configurable: true });
  try {
    return await fn(environment);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousCrypto === undefined) delete globalThis.crypto;
    else Object.defineProperty(globalThis, 'crypto', { value: previousCrypto, writable: true, configurable: true });
  }
}

const URL_ = 'https://panels.example.invalid/build-1/guide';
const ELEMENT = 'sample-point-guide';

/** 通道を開く。hello・load・port の送り口も返す */
function launch(environment, events, options = {}) {
  const container = {
    children: [],
    appendChild(child) {
      environment.ops.push('append');
      this.children.push(child);
    },
  };
  const channel = api.openPanelChannel({
    container,
    url: options.url ?? URL_,
    element: options.element ?? ELEMENT,
    events,
  });
  const nonce = environment.iframe?.src?.match(/#([0-9a-f]{32})$/)?.[1] ?? null;
  const portOf = (helloPort) => helloPort;
  return {
    channel,
    container,
    nonce,
    frame: environment.iframe,
    /** hello を模擬本文から送る（既定では正しい形） */
    sendHello(port, overrides = {}) {
      const data = { type: 'hello', v: 1, nonce, ...('data' in overrides ? { data: undefined, ...overrides.data } : {}) };
      const eventOverrides = overrides.event ?? {};
      environment.window.dispatch('message', {
        source: environment.iframe.contentWindow,
        origin: 'null',
        data: 'data' in overrides ? overrides.data : data,
        ports: [port],
        ...eventOverrides,
      });
      void portOf;
    },
    sendLoad: () => environment.iframe.dispatchLoad(),
    /** 採用済みの port に JSON 文字列を届ける */
    sendToPort(port, value) {
      port.onmessage?.({ data: value });
    },
  };
}

/** hello まで通した上で採用された port を返す（hello → load の順で両順を試すのは呼び出し側） */
function shakeHands(launched, order = ['load', 'hello']) {
  const port = makePort();
  for (const step of order) {
    if (step === 'load') launched.sendLoad();
    if (step === 'hello') launched.sendHello(port);
  }
  return port;
}

// ---------------------------------------------------------------------------
// 道具（節の登録）
// ---------------------------------------------------------------------------
const sections = [];
const section = (title, fn) => sections.push([title, fn]);

const STATE = { locale: 'ja', theme: 'light', revision: 1, context: { pointCount: 3 } };
const json = (value) => JSON.stringify(value);

// ---------------------------------------------------------------------------
section('panelProtocol.ts and panelChannel.ts are bundled', () => {
  assert.ok(api, 'src/plugins/panelProtocol.ts and panelChannel.ts must bundle');
});

section('the launch sets monitoring, sandbox, and the url before the frame enters the dom, with a fresh 16-byte nonce', async () => {
  assert.ok(api);
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const launched = launch(environment, events);
    assert.deepEqual(environment.ops, [
      'create',
      'sandbox',
      'referrerPolicy',
      'iframe-listener',
      'window-listener',
      'src',
      'append',
    ], 'monitoring and sandbox come first, and the url is set before the frame enters the dom');
    assert.equal(environment.iframe.__sandbox, 'allow-scripts');
    assert.equal(environment.iframe.__referrerPolicy, 'no-referrer');
    assert.equal(launched.nonce, environment.iframe.__src.slice(-32));
    assert.match(launched.nonce, /^[0-9a-f]{32}$/, 'the nonce is 32 lowercase hex digits');
    assert.equal(environment.iframe.__src, `${URL_}#${launched.nonce}`, 'the url gets the nonce as its fragment');
    assert.deepEqual(environment.crypto.requestedLengths, [16], 'the nonce asks for 16 random bytes');
    // 毎回別の値
    const second = launch(environment, makeEvents());
    assert.notEqual(second.nonce, launched.nonce);
  });
});

section('unusable randomness makes the launch fail with the fixed reason', async () => {
  assert.ok(api);
  await withEnvironment(async (environment) => {
    const broken = { getRandomValues: () => { throw new Error('no entropy'); } };
    Object.defineProperty(globalThis, 'crypto', { value: broken, writable: true, configurable: true });
    const events = makeEvents();
    const launched = launch(environment, events);
    assert.deepEqual(events.log, [['failure', 'random']], 'the failure carries only the fixed code');
    assert.equal(launched.frame, null, 'no iframe is created');
  });
});

section('the first load and the hello start the sdk in either order', async () => {
  assert.ok(api);
  for (const order of [['load', 'hello'], ['hello', 'load']]) {
    await withEnvironment(async (environment) => {
      const events = makeEvents();
      const launched = launch(environment, events);
      const port = shakeHands(launched, order);
      assert.deepEqual(port.sent, [json({ type: 'start', element: ELEMENT })], `start is sent once (${order})`);
      assert.deepEqual(events.log, []);
      assert.equal(launched.channel.frame, environment.iframe, 'the caller can reach the frame for the frame chrome');
      // 続く通信が通ることの対照
      launched.sendToPort(port, json({ type: 'ready' }));
      launched.channel.sendInit(STATE);
      assert.equal(port.sent.length, 2);
      assert.deepEqual(JSON.parse(port.sent[1]), { type: 'init', ...STATE });
    });
  }
});

section('messages from other windows are ignored and their ports are left alone', async () => {
  assert.ok(api);
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const launched = launch(environment, events);
    const stranger = { label: 'another window' };
    const foreignPort = makePort();
    environment.window.dispatch('message', {
      source: stranger,
      origin: 'null',
      data: { type: 'hello', v: 1, nonce: launched.nonce },
      ports: [foreignPort],
    });
    assert.deepEqual(events.log, [], 'a message from another window is ignored');
    assert.equal(foreignPort.closed, false, 'a port of another window is not touched');
    // その後の正しい hello は通る
    const port = shakeHands(launched);
    assert.equal(port.sent.length, 1, 'the channel still works after the ignored message');
  });
});

section('a hello that fails the checks fails the launch and closes the ports', async () => {
  assert.ok(api);
  const badHellos = [
    ['a wrong nonce', (launched) => launched.sendHello(makePort(), { data: { type: 'hello', v: 1, nonce: '0'.repeat(32) } })],
    ['a wrong origin', (launched) => launched.sendHello(makePort(), { event: { origin: 'https://panels.example.invalid' } })],
    ['a wrong version', (launched) => launched.sendHello(makePort(), { data: { type: 'hello', v: 2, nonce: launched.nonce } })],
    ['an extra field', (launched) => launched.sendHello(makePort(), { data: { type: 'hello', v: 1, nonce: launched.nonce, extra: 1 } })],
    ['a nonce that is not 32 hex', (launched) => launched.sendHello(makePort(), { data: { type: 'hello', v: 1, nonce: 'xyz' } })],
    ['not an object', (launched) => launched.sendHello(makePort(), { data: 'hello' })],
    ['no port', (launched) => launched.sendHello(makePort(), { event: { ports: [] } })],
    ['two ports', (launched) => {
      const extra = makePort();
      launched.sendHello(makePort(), { event: { ports: [makePort(), extra] } });
      return extra;
    }],
  ];
  for (const [title, breakIt] of badHellos) {
    await withEnvironment(async (environment) => {
      const events = makeEvents();
      const launched = launch(environment, events);
      const evidence = breakIt(launched);
      assert.deepEqual(events.log, [['failure', 'hello']], `${title}: the failure carries only the fixed code`);
      assert.equal(environment.iframe.removed, true, `${title}: no valid frame stays open`);
      assert.ok(!evidence || evidence.closed === true, `${title}: the unadopted port is closed`);
      // 誤った送信の後は、正しい hello を送っても何も起きない（監視は既に外れている）
      const retry = makePort();
      launched.sendHello(retry);
      assert.deepEqual(events.log, [['failure', 'hello']], 'a failed launch does not restart');
      assert.equal(retry.sent.length, 0, 'start is never sent');
      assert.equal(environment.window.listenerCount(), 0, 'the window listener is gone');
    });
  }
});

section('a hello sent again never swaps the communication', async () => {
  assert.ok(api);
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const launched = launch(environment, events);
    const port = shakeHands(launched);
    // 採用の後の hello 再送は、新しい port に触らせない
    const second = makePort();
    launched.sendHello(second);
    assert.deepEqual(events.log, [], 'the re-sent hello changes nothing');
    assert.equal(second.closed, true, 'the new port is closed');
    assert.equal(second.sent.length, 0);
    // 元の port の通信は続く
    launched.sendToPort(port, json({ type: 'ready' }));
    launched.channel.sendInit(STATE);
    launched.sendToPort(port, json({ type: 'mounted' }));
    assert.deepEqual(events.log, [['ready'], ['mounted']], 'the original port keeps the communication');
    assert.equal(port.sent.length, 2, 'start and init were sent once each');
  });
});

section('the initial value is sent once and mounted is accepted only after it', async () => {
  assert.ok(api);
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const launched = launch(environment, events);
    const port = shakeHands(launched);
    launched.sendToPort(port, json({ type: 'ready' }));
    launched.channel.sendInit(STATE);
    launched.channel.sendInit({ ...STATE, revision: 2 });
    assert.equal(port.sent.filter((text) => text.includes('"init"')).length, 1, 'init is put on the wire once');
    assert.deepEqual(JSON.parse(port.sent[1]), { type: 'init', ...STATE }, 'the first value is the one sent');
    launched.sendToPort(port, json({ type: 'mounted' }));
    assert.deepEqual(events.log, [['ready'], ['mounted']], 'mounted is accepted after the initial value');
    launched.channel.sendUpdate({ ...STATE, revision: 2 });
    assert.equal(port.sent.filter((text) => text.includes('"update"')).length, 1, 'updates flow after mounted');
  });
  // init を送らずに mounted が来たら、固定理由で落とす
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const launched = launch(environment, events);
    const port = shakeHands(launched);
    launched.sendToPort(port, json({ type: 'ready' }));
    launched.sendToPort(port, json({ type: 'mounted' }));
    assert.deepEqual(events.log, [['ready'], ['failure', 'protocol']], 'mounted without the initial value fails');
    assert.equal(port.closed, true);
    assert.equal(environment.iframe.removed, true);
  });
});

section('a second document load fails the generation', async () => {
  assert.ok(api);
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const launched = launch(environment, events);
    const port = shakeHands(launched);
    launched.sendLoad();
    assert.deepEqual(events.log, [['failure', 'document']], 'the second load carries only the fixed code');
    assert.equal(environment.iframe.removed, true);
    assert.equal(port.closed, true);
  });
});

section('init waits for ready and update waits for mounted', async () => {
  assert.ok(api);
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const launched = launch(environment, events);
    const port = shakeHands(launched);
    // ready 前の init は送らない
    launched.channel.sendInit(STATE);
    assert.deepEqual(port.sent, [json({ type: 'start', element: ELEMENT })]);
    launched.sendToPort(port, json({ type: 'ready' }));
    // ready の後の init は一度だけ送る
    launched.channel.sendInit(STATE);
    // mounted 前の update は送らない
    launched.channel.sendUpdate({ ...STATE, revision: 2 });
    assert.deepEqual(port.sent, [port.sent[0], json({ type: 'init', ...STATE })], 'init is sent once after ready');
    launched.sendToPort(port, json({ type: 'mounted' }));
    launched.channel.sendUpdate({ ...STATE, revision: 3 });
    assert.equal(port.sent.length, 3);
    assert.deepEqual(JSON.parse(port.sent[2]), { type: 'update', ...STATE, revision: 3 });
    // start は一度だけ
    assert.equal(port.sent.filter((text) => JSON.parse(text).type === 'start').length, 1);
  });
});

// ---------------------------------------------------------------------------
// 送信側の検査: 欄を明示して組み立て、値と上限を確かめてから送る
// ---------------------------------------------------------------------------
section('outbound messages carry only the fixed fields and pass the size check', async () => {
  assert.ok(api);
  // start の要素名が上限を超えると、何も送らず世代を固定理由で落とす
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const longElement = `a-${'a'.repeat(4400)}`;
    const launched = launch(environment, events, { element: longElement });
    const port = shakeHands(launched);
    assert.deepEqual(events.log, [['failure', 'protocol']], 'an oversized start fails with the fixed code');
    assert.equal(port.sent.length, 0, 'nothing is put on the wire');
    assert.equal(port.closed, true);
    assert.equal(environment.iframe.removed, true);
  });
  // 表示値に余分な欄があっても、 wire に載るのは規定の欄だけ
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const launched = launch(environment, events);
    const port = shakeHands(launched);
    launched.sendToPort(port, json({ type: 'ready' }));
    launched.channel.sendInit({ ...STATE, uid: 'map-1' });
    assert.equal(port.sent.length, 2);
    assert.deepEqual(
      JSON.parse(port.sent[1]),
      { type: 'init', locale: 'ja', theme: 'light', revision: 1, context: { pointCount: 3 } },
      'only the fixed fields ride the wire',
    );
  });
  // 値が受信検査と同じ形に通らなければ送らない
  for (const [title, state] of [
    ['a zero revision', { ...STATE, revision: 0 }],
    ['the reserved dark theme', { ...STATE, theme: 'dark' }],
    ['an empty locale', { ...STATE, locale: '' }],
  ]) {
    await withEnvironment(async (environment) => {
      const events = makeEvents();
      const launched = launch(environment, events);
      const port = shakeHands(launched);
      launched.sendToPort(port, json({ type: 'ready' }));
      launched.channel.sendInit(state);
      assert.deepEqual(events.log, [['ready'], ['failure', 'protocol']], `${title}: fails with the fixed code`);
      assert.equal(port.sent.length, 1, `${title}: nothing is sent`);
      assert.equal(environment.iframe.removed, true);
    });
  }
});

section('the outbound size boundary is enforced at 4096 bytes', async () => {
  assert.ok(api);
  const encoder = new TextEncoder();
  // 4096 バイトちょうどの init と 4097 バイトの init を作る（ASCII）
  const base = json({ type: 'init', locale: '', theme: 'light', revision: 1, context: null });
  const fitLength = 4096 - base.length; // 空の値を L 字にすると全体は base.length + L 字
  assert.equal(encoder.encode(base).length, base.length, 'the base is pure ascii');
  const fits = json({ type: 'init', locale: 'a'.repeat(fitLength), theme: 'light', revision: 1, context: null });
  const oversize = json({ type: 'init', locale: 'a'.repeat(fitLength + 1), theme: 'light', revision: 1, context: null });
  assert.equal(encoder.encode(fits).length, 4096, 'the boundary input is exactly 4096 bytes');
  assert.equal(encoder.encode(oversize).length, 4097, 'the over input is 4097 bytes');
  // 多バイト: 文字数は 4096 以内だがバイト数が 4097
  const multibyteOver = json({
    type: 'init',
    locale: 'a'.repeat(fitLength - 1) + 'é',
    theme: 'light',
    revision: 1,
    context: null,
  });
  assert.equal(multibyteOver.length, 4096, 'the multibyte input fits the utf-16 count');
  assert.equal(encoder.encode(multibyteOver).length, 4097, 'the multibyte input exceeds the byte limit');
  for (const [title, text, sent] of [
    ['exactly 4096 bytes is sent', fits, true],
    ['4097 bytes is not sent', oversize, false],
    ['a multibyte 4097 bytes is not sent', multibyteOver, false],
  ]) {
    await withEnvironment(async (environment) => {
      const events = makeEvents();
      const launched = launch(environment, events);
      const port = shakeHands(launched);
      launched.sendToPort(port, json({ type: 'ready' }));
      launched.channel.sendInit(JSON.parse(text));
      if (sent) {
        assert.equal(port.sent[1], text, `${title}`);
        assert.deepEqual(events.log, [['ready']]);
      } else {
        assert.deepEqual(events.log, [['ready'], ['failure', 'protocol']], `${title}: fails with the fixed code`);
        assert.equal(port.sent.length, 1, `${title}: nothing is sent`);
        assert.equal(port.closed, true);
      }
    });
  }
  // update も同じ境界で止まる
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const launched = launch(environment, events);
    const port = shakeHands(launched);
    launched.sendToPort(port, json({ type: 'ready' }));
    launched.channel.sendInit(STATE);
    launched.sendToPort(port, json({ type: 'mounted' }));
    launched.channel.sendUpdate(JSON.parse(oversize));
    assert.ok(
      events.log.some((entry) => entry[0] === 'failure' && entry[1] === 'protocol'),
      'an oversized update fails with the fixed code',
    );
    assert.equal(port.sent.filter((text) => text.includes('"update"')).length, 0, 'no update is sent');
  });
});

// ---------------------------------------------------------------------------
// 受信検査（Editor と本文 SDK の共用）: 文字列 → 文字数 → バイト数 → JSON 解析の順
// ---------------------------------------------------------------------------
section('the receive check runs string, length, bytes, and json in that order', async () => {
  assert.ok(api);
  const realTextEncoder = globalThis.TextEncoder;
  const realParse = JSON.parse;
  let encodes = 0;
  let parses = 0;
  globalThis.TextEncoder = class extends realTextEncoder {
    encode(text) {
      encodes += 1;
      return super.encode(text);
    }
  };
  JSON.parse = (...args) => {
    parses += 1;
    return realParse(...args);
  };
  try {
    // 文字列でない
    encodes = 0;
    parses = 0;
    assert.deepEqual(api.parsePortMessage(42), { ok: false, code: 'not-string' });
    assert.deepEqual(api.parsePortMessage(null), { ok: false, code: 'not-string' });
    assert.equal(encodes, 0, 'a non-string is not encoded');
    assert.equal(parses, 0);
    // 巨大文字列（UTF-16 の length 超過）は符号化も解析も呼ばない
    encodes = 0;
    parses = 0;
    assert.deepEqual(api.parsePortMessage('x'.repeat(4097)), { ok: false, code: 'too-long' });
    assert.equal(encodes, 0, 'a too-long string is not encoded');
    assert.equal(parses, 0, 'a too-long string is not parsed');
    // 文字数は収まってもバイト超過なら解析を呼ばない（多バイト）
    encodes = 0;
    parses = 0;
    assert.deepEqual(api.parsePortMessage('あ'.repeat(1400)), { ok: false, code: 'too-large' });
    assert.equal(encodes, 1, 'the multibyte string is encoded once');
    assert.equal(parses, 0, 'the byte-over string is not parsed');
    // 境界: UTF-8 ちょうど 4096 バイトの JSON 文字列は通る
    const exact = '"' + 'a'.repeat(4094) + '"';
    assert.equal(new realTextEncoder().encode(exact).length, 4096);
    assert.deepEqual(api.parsePortMessage(exact), { ok: true, value: 'a'.repeat(4094) });
    // 境界: 4096 字・4097 バイト（多バイト 1 字を含む）はバイト超過として拒む
    const over = '"' + 'a'.repeat(4093) + 'é"';
    assert.equal(over.length, 4096);
    assert.equal(new realTextEncoder().encode(over).length, 4097);
    assert.deepEqual(api.parsePortMessage(over), { ok: false, code: 'too-large' });
    // JSON 以外
    encodes = 0;
    parses = 0;
    assert.deepEqual(api.parsePortMessage('not json'), { ok: false, code: 'not-json' });
    assert.equal(encodes, 1);
    assert.equal(parses, 1, 'the parse is called for a json-shaped string');
    // ASCII 4096 字ちょうど（バイトも 4096）は符号化と解析まで進む（JSON の形でなければ not-json）
    encodes = 0;
    parses = 0;
    const result = api.parsePortMessage('x'.repeat(4096));
    assert.equal(encodes, 1);
    assert.equal(parses, 1);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'not-json');
  } finally {
    globalThis.TextEncoder = realTextEncoder;
    JSON.parse = realParse;
  }
});

section('message fields are checked in both directions', async () => {
  assert.ok(api);
  const state = { locale: 'ja', theme: 'light', revision: 1, context: { pointCount: 3 } };
  // 本文 → Editor
  assert.deepEqual(api.checkPanelToEditor({ type: 'ready' }), { ok: true, message: { type: 'ready' } });
  assert.deepEqual(api.checkPanelToEditor({ type: 'mounted' }), { ok: true, message: { type: 'mounted' } });
  assert.deepEqual(api.checkPanelToEditor({ type: 'close' }), { ok: true, message: { type: 'close' } });
  for (const code of ['definition', 'render', 'protocol']) {
    assert.deepEqual(api.checkPanelToEditor({ type: 'error', code }), { ok: true, message: { type: 'error', code } });
  }
  for (const [title, value, code] of [
    ['an unknown command', { type: 'unknown' }, 'unknown-command'],
    ['a free-text error code', { type: 'error', code: '自由な文' }, 'bad-field'],
    ['an extra field on ready', { type: 'ready', extra: 1 }, 'extra-field'],
    ['an extra field on error', { type: 'error', code: 'render', extra: 1 }, 'extra-field'],
    ['an array', [1], 'not-object'],
    ['a string', 'ready', 'not-object'],
    ['null', null, 'not-object'],
  ]) {
    assert.deepEqual(api.checkPanelToEditor(value), { ok: false, code }, title);
  }
  // Editor → 本文
  assert.deepEqual(api.checkEditorToPanel({ type: 'start', element: 'sample-point-guide' }), {
    ok: true,
    message: { type: 'start', element: 'sample-point-guide' },
  });
  assert.deepEqual(api.checkEditorToPanel({ type: 'init', ...state }), { ok: true, message: { type: 'init', ...state } });
  assert.deepEqual(api.checkEditorToPanel({ type: 'update', ...state, revision: 2 }), {
    ok: true,
    message: { type: 'update', ...state, revision: 2 },
  });
  for (const [title, value, code] of [
    ['an unknown command', { type: 'unknown' }, 'unknown-command'],
    ['start without an element', { type: 'start' }, 'bad-field'],
    ['start with an empty element', { type: 'start', element: '' }, 'bad-field'],
    ['start with a non-string element', { type: 'start', element: 5 }, 'bad-field'],
    ['an extra field on start', { type: 'start', element: 'sample-point-guide', extra: 1 }, 'extra-field'],
    ['init with a missing field', { type: 'init', theme: 'light', revision: 1, context: null }, 'bad-field'],
    ['init with an extra field', { type: 'init', ...state, extra: 1 }, 'extra-field'],
    ['the reserved dark theme', { type: 'init', ...state, theme: 'dark' }, 'bad-field'],
    ['a non-string theme', { type: 'init', ...state, theme: 'light ' }, 'bad-field'],
    ['a zero revision', { type: 'init', ...state, revision: 0 }, 'bad-field'],
    ['a negative revision', { type: 'init', ...state, revision: -1 }, 'bad-field'],
    ['a fractional revision', { type: 'init', ...state, revision: 1.5 }, 'bad-field'],
    ['a string revision', { type: 'init', ...state, revision: '2' }, 'bad-field'],
    ['an unsafe revision', { type: 'init', ...state, revision: 2 ** 53 }, 'bad-field'],
    ['an empty locale', { type: 'init', ...state, locale: '' }, 'bad-field'],
    ['a non-string locale', { type: 'init', ...state, locale: 5 }, 'bad-field'],
    ['a negative point count', { type: 'init', ...state, context: { pointCount: -1 } }, 'bad-field'],
    ['a fractional point count', { type: 'init', ...state, context: { pointCount: 1.5 } }, 'bad-field'],
    ['a string point count', { type: 'init', ...state, context: { pointCount: '3' } }, 'bad-field'],
    ['an unsafe point count', { type: 'init', ...state, context: { pointCount: 2 ** 53 } }, 'bad-field'],
    ['a context with an extra key', { type: 'init', ...state, context: { pointCount: 1, extra: 2 } }, 'extra-field'],
    ['a context object without point count', { type: 'init', ...state, context: {} }, 'bad-field'],
    ['a non-object context', { type: 'init', ...state, context: 3 }, 'bad-field'],
  ]) {
    assert.deepEqual(api.checkEditorToPanel(value), { ok: false, code }, title);
  }
  // context の null と pointCount 0 は通る
  assert.equal(api.checkEditorToPanel({ type: 'init', ...state, context: null }).ok, true);
  assert.equal(api.checkEditorToPanel({ type: 'init', ...state, context: { pointCount: 0 } }).ok, true);
  // hello の検査（窓間）
  assert.deepEqual(api.checkPanelHello({ type: 'hello', v: 1, nonce: 'ab'.repeat(16) }), {
    ok: true,
    hello: { type: 'hello', v: 1, nonce: 'ab'.repeat(16) },
  });
  for (const [title, value, code] of [
    ['a wrong version', { type: 'hello', v: 2, nonce: 'ab'.repeat(16) }, 'bad-field'],
    ['a short nonce', { type: 'hello', v: 1, nonce: 'abc' }, 'bad-field'],
    ['a nonce with wrong letters', { type: 'hello', v: 1, nonce: 'AB'.repeat(16) }, 'bad-field'],
    ['an extra field', { type: 'hello', v: 1, nonce: 'ab'.repeat(16), extra: 1 }, 'extra-field'],
    ['an unknown command', { type: 'hi', v: 1, nonce: 'ab'.repeat(16) }, 'unknown-command'],
  ]) {
    assert.deepEqual(api.checkPanelHello(value), { ok: false, code }, title);
  }
});

// ---------------------------------------------------------------------------
// port 上の違反と寿命
// ---------------------------------------------------------------------------
section('violations on the port fail with a fixed reason and no free text', async () => {
  assert.ok(api);
  const violations = [
    ['a non-string message', 42],
    ['a too-long message', 'x'.repeat(4097)],
    ['a byte-over message', 'あ'.repeat(1400)],
    ['a non-json message', 'not json'],
    ['a json array', json([1])],
    ['an unknown command', json({ type: 'unknown' })],
    ['an extra field', json({ type: 'ready', extra: 1 })],
  ];
  for (const [title, payload] of violations) {
    await withEnvironment(async (environment) => {
      const events = makeEvents();
      const launched = launch(environment, events);
      const port = shakeHands(launched);
      launched.sendToPort(port, payload);
      assert.deepEqual(events.log, [['failure', 'protocol']], `${title}: the failure carries only the fixed code`);
      assert.equal(port.closed, true, `${title}: the port is closed`);
      assert.equal(environment.iframe.removed, true, `${title}: the frame is discarded`);
    });
  }
  // 順序違反: ready が二度、mounted が初期値に先行、mounted が二度
  for (const [title, run] of [
    ['a second ready', (launched, port) => {
      launched.sendToPort(port, json({ type: 'ready' }));
      launched.sendToPort(port, json({ type: 'ready' }));
    }],
    ['a mounted before ready', (launched, port) => {
      launched.sendToPort(port, json({ type: 'mounted' }));
    }],
    ['a mounted before the init', (launched, port) => {
      launched.sendToPort(port, json({ type: 'ready' }));
      launched.sendToPort(port, json({ type: 'mounted' }));
    }],
    ['a second mounted', (launched, port) => {
      launched.sendToPort(port, json({ type: 'ready' }));
      launched.channel.sendInit(STATE);
      launched.sendToPort(port, json({ type: 'mounted' }));
      launched.sendToPort(port, json({ type: 'mounted' }));
    }],
  ]) {
    await withEnvironment(async (environment) => {
      const events = makeEvents();
      const launched = launch(environment, events);
      const port = shakeHands(launched);
      run(launched, port);
      assert.ok(events.log.some((entry) => entry[0] === 'failure' && entry[1] === 'protocol'), `${title} fails`);
      assert.equal(port.closed, true);
    });
  }
});

section('close and error finish the generation and notify the caller', async () => {
  assert.ok(api);
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const launched = launch(environment, events);
    const port = shakeHands(launched);
    launched.sendToPort(port, json({ type: 'ready' }));
    launched.sendToPort(port, json({ type: 'close' }));
    assert.deepEqual(events.log, [['ready'], ['close']]);
    assert.equal(port.closed, true);
    assert.equal(environment.iframe.removed, true);
    // 閉じた後の送信は無視
    launched.sendToPort(port, json({ type: 'mounted' }));
    assert.deepEqual(events.log, [['ready'], ['close']]);
  });
  for (const code of ['definition', 'render', 'protocol']) {
    await withEnvironment(async (environment) => {
      const events = makeEvents();
      const launched = launch(environment, events);
      const port = shakeHands(launched);
      launched.sendToPort(port, json({ type: 'error', code }));
      assert.deepEqual(events.log, [['error', code]], 'the error carries its fixed code');
      assert.equal(port.closed, true);
      assert.equal(environment.iframe.removed, true);
    });
  }
});

section('dispose tears down, is harmless twice, and an old generation cannot fail the current one', async () => {
  assert.ok(api);
  await withEnvironment(async (environment) => {
    const events = makeEvents();
    const first = launch(environment, events);
    const firstPort = shakeHands(first);
    first.channel.dispose();
    first.channel.dispose();
    assert.equal(environment.iframe.removed, true, 'dispose removes the iframe');
    assert.equal(firstPort.closed, true, 'dispose closes the port');
    assert.deepEqual(events.log, [], 'dispose notifies nothing');
    // 旧世代の frame・port に何を送っても、通知は起きない
    environment.iframe.dispatchLoad();
    first.sendToPort(firstPort, 'not json');
    environment.window.dispatch('message', { source: environment.iframe.contentWindow, origin: 'null', data: {}, ports: [] });
    assert.deepEqual(events.log, [], 'the disposed generation stays silent');
    // 新しい世代は影響を受けない
    const secondEvents = makeEvents();
    const second = launch(environment, secondEvents);
    const secondPort = shakeHands(second);
    second.sendToPort(secondPort, json({ type: 'ready' }));
    second.channel.sendInit(STATE);
    second.sendToPort(secondPort, json({ type: 'mounted' }));
    assert.deepEqual(secondEvents.log, [['ready'], ['mounted']]);
    assert.equal(secondPort.sent.filter((text) => text.includes('"init"')).length, 1);
  });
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
  console.error(`editor-panel-channel smoke: ${failures.length} of ${sections.length} checks failed`);
} else {
  console.log(`editor-panel-channel smoke: ok (${sections.length} checks)`);
}
process.exit(failures.length > 0 ? 1 : 0);
