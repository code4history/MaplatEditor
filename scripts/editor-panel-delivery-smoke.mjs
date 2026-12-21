// パネル（v2）の本文 SDK（panelSdk.ts）と試験用の固定見本配信（tests/fixtures/editor-panel/）の smoke。
// 配信は、一回用パス・期限・失効・Host 照合・転送遮断・CSP（本文の実ハッシュと一致）を単体で検査する。
// SDK は、模擬の親・要素・受信検査を渡して、hello → start → ready → init → mounted → update → close/error の
// 順と表示値だけを渡す事を検査する（実 frame での対照は実機の試験が担う）。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (file) => JSON.stringify(path.join(root, 'src/plugins', file));
const fixtureDir = path.join(root, 'tests/fixtures/editor-panel');

// ---------------------------------------------------------------------------
// 束ねる
// ---------------------------------------------------------------------------
const workDir = await makeSmokeScratch('editor-panel-delivery-');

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

let sdkApi = null;
let sdkBundleFile = null;
try {
  sdkBundleFile = await bundle('sdk', `export * from ${src('panelSdk.ts')};\n`);
  sdkApi = await import(pathToFileURL(sdkBundleFile).href);
} catch {
  sdkApi = null;
}
let delivery = null;
try {
  delivery = await import(pathToFileURL(path.join(fixtureDir, 'delivery.mjs')).href);
} catch {
  delivery = null;
}
let runtime = null;
try {
  runtime = await import(pathToFileURL(path.join(fixtureDir, 'deliveryRuntime.mjs')).href);
} catch {
  runtime = null;
}

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------
const sections = [];
const section = (title, fn) => sections.push([title, fn]);
const PARENT_ORIGIN = 'http://localhost:39999';
const PREVIEW_PORT = 39998; // プレビューと見なす港口（配信はこれを避ける）
const ELEMENT = 'sample-point-guide';
const json = (value) => JSON.stringify(value);

function sha256Base64(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('base64');
}

/** 転送追従なしの GET（http.get は 3xx を追わない）。答えは status・headers・body で返す */
function get(url, options = {}) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { headers: options.headers ?? {}, localAddress: undefined }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    request.on('error', reject);
  });
}

/** CSP の header を指令ごとに分ける */
function cspOf(response) {
  const header = response.headers['content-security-policy'];
  assert.ok(typeof header === 'string', 'the response carries a Content-Security-Policy');
  const directives = new Map();
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (trimmed === '') continue;
    const [name, ...rest] = trimmed.split(/\s+/);
    directives.set(name, rest);
  }
  return directives;
}

/** 要求行を任意の形で送る（http.get では要求行を固定できない）。応答の全文を返す */
function rawRequest(port, raw) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(raw);
    });
    const chunks = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('error', reject);
    socket.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

/** html から script と style の中身を取り出す */
function blocksOf(html, tag) {
  const matches = [...html.matchAll(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))];
  return matches.map((match) => match[1]);
}

function nonExecutable(response) {
  assert.ok(response.status >= 400 && response.status < 500, `the failure is a 4xx (got ${response.status})`);
  assert.equal(response.headers.location, undefined, 'a failure response has no Location');
  assert.equal(response.headers['x-frame-options'], undefined, 'a failure response carries no X-Frame-Options');
  const directives = cspOf(response);
  assert.deepEqual(directives.get('script-src'), ["'none'"], 'a failure response cannot run scripts');
  assert.ok(!response.body.includes('<script'), 'a failure response carries no script');
}

// ---------------------------------------------------------------------------
// 配信（tests/fixtures/editor-panel/delivery.mjs）
// ---------------------------------------------------------------------------
section('panelSdk.ts and the test delivery are available', () => {
  assert.ok(sdkApi, 'src/plugins/panelSdk.ts must bundle on its own');
  assert.ok(delivery, 'tests/fixtures/editor-panel/delivery.mjs must import');
  assert.ok(runtime, 'tests/fixtures/editor-panel/deliveryRuntime.mjs must import');
});

// 配信の規則は一か所で判定する（設計 §4.1）。単体試験（delivery.mjs の再輸出）と
// Electron 試験（試験用 main）が同じ createPanelDelivery を通ることを機械的に照合する
section('the delivery rules live in one place shared by the smoke and the test main', async () => {
  assert.ok(delivery && runtime);
  assert.equal(
    delivery.createPanelDelivery,
    runtime.createPanelDelivery,
    'delivery.mjs re-exports the shared createPanelDelivery of deliveryRuntime.mjs',
  );
  const mainSource = fs.readFileSync(path.join(fixtureDir, 'main.ts'), 'utf8');
  assert.ok(
    /from\s+['"]\.\/deliveryRuntime\.mjs['"]/.test(mainSource),
    'the test main imports the shared delivery runtime',
  );
  assert.ok(
    !/function\s+createPanelDelivery/.test(mainSource),
    'the test main defines no delivery rules of its own',
  );
});

section('the fixed body is a single html whose parent origin comes from the build input', async () => {
  assert.ok(delivery, 'delivery.mjs is not available');
  built = await delivery.buildFixedPanelBody({
    scratchDir: path.join(workDir, 'body'),
    parentOrigin: PARENT_ORIGIN,
    element: ELEMENT,
  });
  assert.ok(built.html.includes('<!doctype html>'), 'the body is a single html document');
  assert.ok(built.html.includes(PARENT_ORIGIN), 'the parent origin is baked into the built script');
  assert.ok(built.html.includes('sample-point-guide'), 'the built element is part of the body');
  assert.ok(built.html.includes('--panel-background'), 'the styles ride in the same html');
  assert.ok(Array.isArray(built.scriptHashes) && built.scriptHashes.length >= 1, 'script hashes are computed');
  assert.ok(Array.isArray(built.styleHashes) && built.styleHashes.length >= 1, 'style hashes are computed');
  assert.match(built.buildId, /^[0-9a-f]{16,}$/, 'the build id identifies the body content');
  // ビルド後の scratch の写しを取る（要求から書き込まないことの対照）
  built.scratchBefore = fs.readdirSync(path.join(workDir, 'body'), { recursive: true }).sort().join('\n');
});

section('the parent origin is validated as exactly one origin and shared by the body and the response', async () => {
  assert.ok(delivery && built);
  // 台帳ではなく単一の origin だけを許す
  for (const bad of [
    '*', // ワイルドカード
    'https://a.example.invalid https://b.example.invalid', // 複数
    'https://editor.example.invalid/panel', // パス付き
    'https://user:pass@editor.example.invalid', // 資格情報付き
    'editor.example.invalid', // scheme が無い
    '', // 空
    42, // 文字列以外
    'https://*.example.invalid', // ホスト名の中のワイルドカード
    'https://panel*.example.invalid', // ホスト名の一部のワイルドカード
    'https://editor_example.invalid', // DNS のホスト名に使えない文字
    'app://other', // app の親は bundle 以外のホストを許さない
    'app://bundle:39999', // app の親は port を運ばない
  ]) {
    await assert.rejects(
      () =>
        delivery.buildFixedPanelBody({
          scratchDir: path.join(workDir, 'bad-body'),
          parentOrigin: bad,
          element: ELEMENT,
        }),
      Error,
      `the parent origin ${JSON.stringify(bad)} is rejected`,
    );
  }
  // 正常なビルドの結果は、確かめた親 origin を 1 つ運ぶ
  assert.equal(built.parentOrigin, PARENT_ORIGIN, 'the built body carries the validated parent origin');
  // 配信は本文と同じ親 origin だけを受け付ける（SDK の送り先と CSP の frame-ancestors の共有）
  await assert.rejects(
    () => delivery.createPanelDelivery({ body: built, parentOrigin: 'http://localhost:40000', ttlMs: 60000 }),
    Error,
    'a delivery with a different parent origin is rejected',
  );
  await assert.rejects(
    () => delivery.createPanelDelivery({ body: built, parentOrigin: '*', ttlMs: 60000 }),
    Error,
    'a delivery with a wildcard parent origin is rejected',
  );
});

section('the shared delivery serves several fixed builds by build id', async () => {
  assert.ok(runtime && built);
  const other = await delivery.buildFixedPanelBody({
    scratchDir: path.join(workDir, 'body-other'),
    parentOrigin: PARENT_ORIGIN,
    element: 'other-sample-point-guide',
  });
  assert.notEqual(other.buildId, built.buildId, 'the two builds differ');
  const server = await runtime.createPanelDelivery({
    bodies: { default: built, other },
    parentOrigin: PARENT_ORIGIN,
    ttlMs: 60000,
  });
  try {
    const ref = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };
    const first = await server.issue(ref, built.buildId);
    const firstResponse = await get(first.url);
    assert.equal(firstResponse.status, 200);
    assert.equal(firstResponse.body, built.html, 'the build id picks its own body');
    const second = await server.issue(ref, other.buildId);
    const secondResponse = await get(second.url);
    assert.equal(secondResponse.body, other.html, 'the other build id picks the other body');
    assert.notEqual(secondResponse.body, firstResponse.body, 'the builds serve different bodies');
    const secondDirectives = cspOf(secondResponse);
    assert.deepEqual(
      [...secondDirectives.get('script-src')].sort(),
      other.scriptHashes.map((hash) => `'sha256-${hash}'`).sort(),
      'the CSP carries the hashes of the served build',
    );
    // 知らない buildId は拒む
    await assert.rejects(() => server.issue(ref, 'deadbeefdeadbeef'), Error);
  } finally {
    await server.close();
  }
});

let built = null;
section('the delivery serves the body once per path with the matching CSP', async () => {
  assert.ok(delivery && built);
  const server = await delivery.createPanelDelivery({
    body: built,
    parentOrigin: PARENT_ORIGIN,
    ttlMs: 60000,
    avoidPorts: [PREVIEW_PORT],
  });
  try {
    assert.ok(!server.avoidedPorts.includes(server.port), 'the delivery port differs from the preview port');
    const ref = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };
    const issued = await server.issue(ref, built.buildId);
    assert.equal(new URL(issued.url).origin, server.origin, 'the issued url points at the delivery origin');
    assert.ok(issued.lease.length >= 8, 'the lease is an opaque value');

    // 成功応答
    const first = await get(issued.url);
    assert.equal(first.status, 200);
    assert.equal(first.body, built.html, 'the served body is the built one');
    assert.equal(first.headers.location, undefined, 'the success response is not a redirect');
    assert.equal(first.headers['set-cookie'], undefined, 'the success response sets no cookie');
    assert.equal(first.headers['x-frame-options'], undefined, 'the success response carries no X-Frame-Options');
    const directives = cspOf(first);
    assert.deepEqual(directives.get('default-src'), ["'none'"]);
    assert.deepEqual(directives.get('base-uri'), ["'none'"]);
    assert.deepEqual(directives.get('form-action'), ["'none'"]);
    assert.deepEqual(directives.get('frame-ancestors'), [PARENT_ORIGIN], 'frame-ancestors is the one approved parent');
    const scriptBlocks = blocksOf(built.html, 'script');
    assert.deepEqual(
      [...directives.get('script-src')].sort(),
      scriptBlocks.map((block) => `'sha256-${sha256Base64(block)}'`).sort(),
      'script-src lists exactly the hashes of the served scripts',
    );
    const styleBlocks = blocksOf(built.html, 'style');
    assert.deepEqual(
      [...directives.get('style-src')].sort(),
      styleBlocks.map((block) => `'sha256-${sha256Base64(block)}'`).sort(),
      'style-src lists exactly the hashes of the served styles',
    );

    // 再使用は不可
    const second = await get(issued.url);
    nonExecutable(second);

    // 不正なパス
    const badPath = await get(`${server.origin}/panel/${'0'.repeat(24)}`);
    nonExecutable(badPath);

    // Host の照合（未使用の URL で試す: 不正な Host を拒み、続けて正しい Host で成功する）
    const hostChecked = await server.issue(ref, built.buildId);
    const badHost = await get(hostChecked.url, { headers: { host: 'evil.example' } });
    nonExecutable(badHost);
    const goodHost = await get(hostChecked.url);
    assert.equal(goodHost.status, 200, 'the same unused url serves with the correct Host');
    // Host の値が URL の解析に使えなくても、配信は落ちずに実行できない 4xx で拒む
    const malformed = await server.issue(ref, built.buildId);
    const brokenHost = await get(malformed.url, { headers: { host: 'evil example' } });
    nonExecutable(brokenHost);
    const stillFine = await get(malformed.url);
    assert.equal(stillFine.status, 200, 'the delivery survives the malformed Host');

    // 失効
    const another = await server.issue(ref, built.buildId);
    await server.revoke(another.lease);
    nonExecutable(await get(another.url));

    // 期限は失効要求を呼ばなくても効く
    const shortLived = await delivery.createPanelDelivery({
      body: built,
      parentOrigin: PARENT_ORIGIN,
      ttlMs: 60,
      avoidPorts: [PREVIEW_PORT],
    });
    try {
      const expiring = await shortLived.issue(ref, built.buildId);
      await new Promise((resolve) => setTimeout(resolve, 120));
      nonExecutable(await get(expiring.url));
    } finally {
      await shortLived.close();
    }

    // buildId が本文と一致しない発行は拒む
    await assert.rejects(() => server.issue(ref, 'deadbeefdeadbeef'), Error);

    // 要求からは何も書き込まない
    const after = fs.readdirSync(path.join(workDir, 'body'), { recursive: true }).sort().join('\n');
    assert.equal(after, built.scratchBefore, 'serving writes nothing');
  } finally {
    await server.close();
  }
});

section('an unparseable request line is refused as a non-executable 400', async () => {
  assert.ok(delivery && built);
  const server = await delivery.createPanelDelivery({
    body: built,
    parentOrigin: PARENT_ORIGIN,
    ttlMs: 60000,
    avoidPorts: [PREVIEW_PORT],
  });
  try {
    // Host は正しい localhost:<port> のまま、要求行の URL を解析できない形にする。
    // node の parser はこの要求行を handler まで通すので、配信自身の 400 の分岐を踏む
    const raw = await rawRequest(
      server.port,
      `GET //[ HTTP/1.1\r\nHost: localhost:${server.port}\r\nConnection: close\r\n\r\n`,
    );
    assert.match(
      raw,
      /^HTTP\/1\.1 400 /,
      `the unparseable request line gets a 400 (got ${JSON.stringify(raw.split('\r\n')[0])})`,
    );
    assert.ok(!/^location:/im.test(raw), 'the 400 for an unparseable request line carries no Location');
    assert.ok(!/^set-cookie:/im.test(raw), 'the 400 for an unparseable request line sets no cookie');
    assert.ok(
      raw.includes("script-src 'none'"),
      'the 400 for an unparseable request line cannot run scripts',
    );
    // 配信は落ちず、続く正常な要求もそのまま応える
    const ref = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };
    const issued = await server.issue(ref, built.buildId);
    assert.equal((await get(issued.url)).status, 200, 'a normal request still serves');
  } finally {
    await server.close();
  }
});

section('every outgoing response passes the final redirect guard', async () => {
  assert.ok(delivery && built);
  const server = await delivery.createPanelDelivery({ body: built, parentOrigin: PARENT_ORIGIN, ttlMs: 60000 });
  try {
    const ref = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };
    // 302（同一 origin・fragment なしの Location）を送出直前に注入する
    server.armRedirect({ status: 302, location: `${server.origin}/elsewhere` });
    const first = await server.issue(ref, built.buildId);
    const blocked = await get(first.url);
    nonExecutable(blocked);
    assert.ok(blocked.status !== 302 && blocked.status !== 307, 'the injected redirect does not escape');
    // 失効させたので、同じパスはもう応じない
    nonExecutable(await get(first.url));

    // 307（別 origin・fragment なしの Location）
    server.armRedirect({ status: 307, location: 'https://evil.example.invalid/next' });
    const second = await server.issue(ref, built.buildId);
    nonExecutable(await get(second.url));
    nonExecutable(await get(second.url));

    // 3xx だけでも遮断する（Location が無くても 3xx は出さない）
    server.armRedirect({ status: 302 });
    const third = await server.issue(ref, built.buildId);
    nonExecutable(await get(third.url), 'a 3xx without a Location is blocked');
    nonExecutable(await get(third.url), 'the revoked path answers no more');

    // Location だけでも遮断する（3xx 以外でも Location 付きは出さない）
    server.armRedirect({ status: 200, location: 'https://evil.example.invalid/next' });
    const fourth = await server.issue(ref, built.buildId);
    nonExecutable(await get(fourth.url), 'a Location on a non-3xx status is blocked');
    nonExecutable(await get(fourth.url), 'the revoked path answers no more');

    // 注入が無ければ元のように応える
    const fifth = await server.issue(ref, built.buildId);
    const ok = await get(fifth.url);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.location, undefined);
  } finally {
    await server.close();
  }
});

section('the url token and the revocation lease are separate one-time values', async () => {
  assert.ok(delivery && built);
  const server = await delivery.createPanelDelivery({ body: built, parentOrigin: PARENT_ORIGIN, ttlMs: 60000 });
  try {
    const ref = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };
    const first = await server.issue(ref, built.buildId);
    const second = await server.issue(ref, built.buildId);
    assert.ok(!first.url.includes(first.lease), 'the url does not carry the revocation value');
    assert.ok(!second.url.includes(second.lease), 'no url carries its revocation value');
    assert.notEqual(first.lease, second.lease, 'two issues get different leases');
    assert.notEqual(first.url, second.url, 'two issues get different urls');
    // lease でその発行だけを失効できる
    await server.revoke(first.lease);
    nonExecutable(await get(first.url));
    // 他の発行には影響しない
    assert.equal((await get(second.url)).status, 200, 'the other issue still serves');
  } finally {
    await server.close();
  }
});

section('the receive checks baked into the body enforce the byte boundary', async () => {
  assert.ok(delivery && built);
  // 配信の HTML に検査そのものが入っている
  assert.ok(built.html.includes('CHECK_MAX_UTF16_UNITS'), 'the body carries the utf-16 limit of the checks');
  assert.ok(built.html.includes('CHECK_MAX_BYTES'), 'the body carries the byte limit of the checks');
  assert.ok(built.html.includes('TextEncoder'), 'the body carries the byte measurement');
  // HTML に入る検査そのものに境界値を通す
  const vm = await import('node:vm');
  let encodes = 0;
  const context = vm.createContext({
    TextEncoder: class CountingTextEncoder {
      encode(text) {
        encodes += 1;
        return new TextEncoder().encode(text);
      }
    },
  });
  const checks = vm.runInContext(`${delivery.BODY_CHECKS_SOURCE}\nchecks;`, context);
  const encoder = new TextEncoder();
  // 文字列でなければ符号化を呼ばない
  encodes = 0;
  assert.equal(checks.parsePortMessage(42).ok, false);
  assert.equal(checks.parsePortMessage(null).ok, false);
  assert.equal(encodes, 0, 'a non-string is not encoded');
  // UTF-16 の 4097 字は符号化も解析も呼ばない
  assert.equal(checks.parsePortMessage('x'.repeat(4097)).ok, false);
  assert.equal(encodes, 0, 'a too-long string is not encoded');
  // 境界: UTF-8 ちょうど 4096 バイトの JSON 文字列は通る
  const exact = '"' + 'a'.repeat(4094) + '"';
  assert.equal(encoder.encode(exact).length, 4096);
  const exactResult = checks.parsePortMessage(exact);
  assert.equal(exactResult.ok, true);
  assert.equal(exactResult.value, 'a'.repeat(4094));
  // 境界: 4096 字・4097 バイト（多バイト 1 字を含む）はバイト超過として拒む
  const over = '"' + 'a'.repeat(4093) + 'é"';
  assert.equal(over.length, 4096);
  assert.equal(encoder.encode(over).length, 4097);
  assert.equal(checks.parsePortMessage(over).ok, false);
  assert.ok(encodes >= 1, 'the byte measurement ran for the multibyte string');
  // JSON 以外
  assert.equal(checks.parsePortMessage('not json').ok, false);
  // 値の検査も本文側で機能する（余分な欄・不正な値）
  assert.equal(checks.checkEditorToPanel({ type: 'start', element: ELEMENT }).ok, true);
  assert.equal(checks.checkEditorToPanel({ type: 'start', element: ELEMENT, extra: 1 }).ok, false);
  assert.equal(checks.checkEditorToPanel({ type: 'init', ...STATE, revision: 0 }).ok, false);
});

// ---------------------------------------------------------------------------
// SDK（src/plugins/panelSdk.ts）。模擬の親・要素・受信検査で試す
// ---------------------------------------------------------------------------
const NONCE = '0123456789abcdef0123456789abcdef';
const STATE = { locale: 'ja', theme: 'light', revision: 1, context: { pointCount: 3 } };

function makeStyleRecorder() {
  const style = {
    set: [],
    setProperty(name, value) {
      style.set.push([name, value]);
    },
  };
  return style;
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

/** SDK の実行環境（parent・location・customElements・document・MessageChannel）を模擬する */
async function withSdkEnvironment(fn) {
  const previous = { document: globalThis.document, parent: globalThis.parent, location: globalThis.location };
  const channels = [];
  const sentToParent = [];
  const defined = new Map();
  const appended = [];
  const keydowns = [];
  const documentElement = { lang: '' };
  globalThis.document = {
    documentElement,
    body: { appendChild: (element) => appended.push(element) },
    createElement: (name) => {
      const ctor = defined.get(name);
      if (!ctor) throw new Error(`unknown element ${name}`);
      return new ctor();
    },
    addEventListener: (type, listener) => {
      if (type === 'keydown') keydowns.push(listener);
    },
  };
  globalThis.parent = {
    postMessage: (data, origin, transfer) => sentToParent.push({ data, origin, transfer: [...transfer] }),
  };
  globalThis.location = { hash: `#${NONCE}` };
  globalThis.customElements = {
    define: (name, ctor) => {
      if (defined.has(name)) throw new Error('already defined');
      defined.set(name, ctor);
    },
    get: (name) => defined.get(name),
  };
  globalThis.MessageChannel = class {
    constructor() {
      this.port1 = makePort();
      this.port2 = makePort();
      channels.push(this);
    }
  };
  try {
    return await fn({ channels, sentToParent, defined, appended, keydowns, documentElement });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
}

/** SDK が受け取る通信契約の型に沿う受信検査（模擬メッセージに使う試験用の物） */
function makeChecks() {
  return {
    parsePortMessage(value) {
      if (typeof value !== 'string') return { ok: false };
      if (value.length > 4096) return { ok: false };
      try {
        return { ok: true, value: JSON.parse(value) };
      } catch {
        return { ok: false };
      }
    },
    checkEditorToPanel(value) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false };
      if (value.type === 'start') {
        if (typeof value.element !== 'string' || value.element === '') return { ok: false };
        if (Object.keys(value).length !== 2) return { ok: false };
        return { ok: true, message: { type: 'start', element: value.element } };
      }
      if (value.type === 'init' || value.type === 'update') {
        if (
          typeof value.locale !== 'string' ||
          value.theme !== 'light' ||
          !Number.isSafeInteger(value.revision) ||
          value.revision < 1 ||
          !('context' in value)
        ) {
          return { ok: false };
        }
        if (value.context !== null && typeof value.context !== 'object') return { ok: false };
        if (value.context !== null && !Number.isSafeInteger(value.context.pointCount)) return { ok: false };
        const keys = Object.keys(value).length;
        if (keys !== 5) return { ok: false };
        const state = {
          locale: value.locale,
          theme: 'light',
          revision: value.revision,
          context: value.context === null ? null : { pointCount: value.context.pointCount },
        };
        return { ok: true, message: value.type === 'init' ? { type: 'init', ...state } : { type: 'update', ...state } };
      }
      return { ok: false };
    },
  };
}

function makeElementFactory(behavior = {}) {
  return () =>
    function PointGuideLike() {
      this.style = makeStyleRecorder();
      this.applied = [];
      this.applyPanelDisplay = (values) => {
        if (behavior.throwOnApply) throw new Error('render failed');
        this.applied.push({ ...values });
      };
    };
}

/** SDK を hello まで進め、親へ届いた hello と SDK 側の port を返す */
function startSdk(environment, options = {}) {
  const factory = makeElementFactory(options.behavior ?? {});
  const checks = options.checks ?? makeChecks();
  sdkApi.startPanelSdk({
    parentOrigin: PARENT_ORIGIN,
    element: options.element ?? ELEMENT,
    elementFactory: options.elementFactory ?? factory,
    checks,
  });
  assert.equal(environment.sentToParent.length, 1, 'the sdk sends exactly one hello');
  const [hello] = environment.sentToParent;
  return { hello, sdkPort: environment.channels[0].port1 };
}

section('the sdk reads the nonce and transfers one port to the approved parent origin', async () => {
  assert.ok(sdkApi);
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment);
    assert.deepEqual(started.hello.data, { type: 'hello', v: 1, nonce: NONCE }, 'hello carries only the fixed fields');
    assert.equal(started.hello.origin, PARENT_ORIGIN, 'the target origin is the baked parent origin, not a wildcard');
    assert.ok(started.hello.origin !== '*', 'no wildcard');
    assert.equal(started.hello.transfer.length, 1, 'exactly one port is transferred');
    assert.equal(started.hello.transfer[0], environment.channels[0].port2, 'the other end of the channel is transferred');
    assert.equal(environment.channels.length, 1, 'one MessageChannel');
  });
  // 値が無ければ何もしない
  await withSdkEnvironment(async (environment) => {
    globalThis.location = { hash: '' };
    sdkApi.startPanelSdk({
      parentOrigin: PARENT_ORIGIN,
      element: ELEMENT,
      elementFactory: makeElementFactory(),
      checks: makeChecks(),
    });
    assert.equal(environment.sentToParent.length, 0, 'no nonce means no hello');
  });
});

section('start defines the element and only then reports ready', async () => {
  assert.ok(sdkApi);
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment);
    assert.ok(environment.defined.size === 0, 'the element factory does not run before start');
    started.sdkPort.onmessage?.({ data: json({ type: 'start', element: ELEMENT }) });
    assert.equal(environment.defined.size, 1, 'start defines the element');
    assert.deepEqual(JSON.parse(started.sdkPort.sent[0]), { type: 'ready' }, 'ready has no extra fields');
  });
  // 要素名がビルドと合わなければ定義失敗
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment);
    started.sdkPort.onmessage?.({ data: json({ type: 'start', element: 'other-point-guide' }) });
    assert.equal(environment.defined.size, 0);
    assert.deepEqual(JSON.parse(started.sdkPort.sent[0]), { type: 'error', code: 'definition' });
    assert.equal(started.sdkPort.closed, true, 'the sdk closes the port on failure');
  });
  // ファクトリが投げても定義失敗
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment, {
      elementFactory: () => {
        throw new Error('broken factory');
      },
    });
    started.sdkPort.onmessage?.({ data: json({ type: 'start', element: ELEMENT }) });
    assert.deepEqual(JSON.parse(started.sdkPort.sent[0]), { type: 'error', code: 'definition' });
  });
});

section('init inserts the element, applies the light variables, and only then reports mounted', async () => {
  assert.ok(sdkApi);
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment);
    started.sdkPort.onmessage?.({ data: json({ type: 'start', element: ELEMENT }) });
    assert.equal(environment.appended.length, 0, 'the element is not inserted before init');
    assert.equal(started.sdkPort.sent.length, 1, 'no mounted before init');
    started.sdkPort.onmessage?.({ data: json({ type: 'init', ...STATE }) });
    assert.equal(environment.appended.length, 1, 'init inserts the element');
    const instance = environment.appended[0];
    assert.deepEqual(instance.applied, [{ lang: 'ja', pointCount: 3 }], 'the element receives only the display values');
    const colors = instance.style.set.map(([name]) => name).sort();
    assert.ok(colors.includes('--panel-background'), 'the light color variables are set');
    assert.ok(colors.includes('--panel-foreground'));
    assert.deepEqual(JSON.parse(started.sdkPort.sent[1]), { type: 'mounted' }, 'mounted comes after the render');
  });
  // context が null なら点数は null
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment);
    started.sdkPort.onmessage?.({ data: json({ type: 'start', element: ELEMENT }) });
    started.sdkPort.onmessage?.({ data: json({ type: 'init', ...STATE, context: null }) });
    assert.deepEqual(environment.appended[0].applied, [{ lang: 'ja', pointCount: null }]);
  });
  // 描画の例外は render の固定符号
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment, { behavior: { throwOnApply: true } });
    started.sdkPort.onmessage?.({ data: json({ type: 'start', element: ELEMENT }) });
    started.sdkPort.onmessage?.({ data: json({ type: 'init', ...STATE }) });
    assert.deepEqual(JSON.parse(started.sdkPort.sent[1]), { type: 'error', code: 'render' });
    assert.equal(started.sdkPort.closed, true);
  });
});

section('the body language follows the display locale on init and update', async () => {
  assert.ok(sdkApi);
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment);
    assert.equal(environment.documentElement.lang, '', 'the mock document starts neutral');
    started.sdkPort.onmessage?.({ data: json({ type: 'start', element: ELEMENT }) });
    started.sdkPort.onmessage?.({ data: json({ type: 'init', ...STATE }) });
    assert.equal(environment.documentElement.lang, 'ja', 'init sets the document language');
    started.sdkPort.onmessage?.({ data: json({ type: 'update', ...STATE, locale: 'en', revision: 2 }) });
    assert.equal(environment.documentElement.lang, 'en', 'update moves the document language');
    assert.deepEqual(environment.appended[0].applied.at(-1), { lang: 'en', pointCount: 3 });
  });
});

section('updates with a stale revision are ignored', async () => {
  assert.ok(sdkApi);
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment);
    started.sdkPort.onmessage?.({ data: json({ type: 'start', element: ELEMENT }) });
    started.sdkPort.onmessage?.({ data: json({ type: 'init', ...STATE }) });
    const instance = environment.appended[0];
    // 初期化は revision 1。番号の増える更新は当たる
    started.sdkPort.onmessage?.({ data: json({ type: 'update', ...STATE, revision: 3, context: { pointCount: 7 } }) });
    assert.deepEqual(instance.applied.at(-1), { lang: 'ja', pointCount: 7 });
    // 逆順: 今の 3 より古い 2 は無視される
    started.sdkPort.onmessage?.({ data: json({ type: 'update', ...STATE, revision: 2, context: { pointCount: 5 } }) });
    assert.deepEqual(instance.applied.at(-1), { lang: 'ja', pointCount: 7 }, 'a stale revision changes nothing');
    // 同じ番号の再送も無視される
    started.sdkPort.onmessage?.({ data: json({ type: 'update', ...STATE, revision: 3, context: { pointCount: 9 } }) });
    assert.deepEqual(instance.applied.at(-1), { lang: 'ja', pointCount: 7 }, 'a resent revision changes nothing');
    assert.equal(instance.applied.length, 2, 'the initial value and one update were applied');
    assert.equal(started.sdkPort.sent.filter((text) => text.includes('"error"')).length, 0, 'stale revisions are not errors');
    // 新しい番号は通る
    started.sdkPort.onmessage?.({ data: json({ type: 'update', ...STATE, revision: 4, context: { pointCount: 2 } }) });
    assert.deepEqual(instance.applied.at(-1), { lang: 'ja', pointCount: 2 });
  });
});

section('updates replace the display values in full', async () => {
  assert.ok(sdkApi);
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment);
    started.sdkPort.onmessage?.({ data: json({ type: 'start', element: ELEMENT }) });
    started.sdkPort.onmessage?.({ data: json({ type: 'init', ...STATE }) });
    const instance = environment.appended[0];
    started.sdkPort.onmessage?.({
      data: json({ type: 'update', ...STATE, locale: 'en', revision: 2, context: { pointCount: 7 } }),
    });
    assert.deepEqual(instance.applied[instance.applied.length - 1], { lang: 'en', pointCount: 7 });
    assert.ok(instance.style.set.length >= 8, 'the color variables are reapplied on update');
    assert.equal(started.sdkPort.sent.filter((text) => text.includes('"mounted"')).length, 1, 'update does not re-report mounted');
  });
});

section('order violations and bad messages fail with the protocol code', async () => {
  assert.ok(sdkApi);
  const violations = [
    ['init before start', [{ type: 'init', ...STATE }]],
    ['update before init', [{ type: 'start', element: ELEMENT }, { type: 'update', ...STATE }]],
    ['start twice', [{ type: 'start', element: ELEMENT }, { type: 'start', element: ELEMENT }]],
    ['init after mounted', [{ type: 'start', element: ELEMENT }, { type: 'init', ...STATE }, { type: 'init', ...STATE, revision: 2 }]],
  ];
  for (const [title, messages] of violations) {
    await withSdkEnvironment(async (environment) => {
      const started = startSdk(environment);
      for (const message of messages) started.sdkPort.onmessage?.({ data: json(message) });
      const errors = started.sdkPort.sent.filter((text) => text.includes('"error"'));
      assert.equal(errors.length, 1, `${title} fails once`);
      assert.deepEqual(JSON.parse(errors[0]), { type: 'error', code: 'protocol' }, title);
      assert.equal(started.sdkPort.closed, true);
    });
  }
  // 受信検査が弾いた値
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment);
    started.sdkPort.onmessage?.({ data: 'not json' });
    assert.deepEqual(JSON.parse(started.sdkPort.sent[0]), { type: 'error', code: 'protocol' });
    assert.equal(started.sdkPort.closed, true);
  });
  await withSdkEnvironment(async (environment) => {
    const rejecting = {
      parsePortMessage: () => ({ ok: false }),
      checkEditorToPanel: () => ({ ok: false }),
    };
    const started = startSdk(environment, { checks: rejecting });
    started.sdkPort.onmessage?.({ data: json({ type: 'start', element: ELEMENT }) });
    assert.deepEqual(JSON.parse(started.sdkPort.sent[0]), { type: 'error', code: 'protocol' });
  });
});

section('Escape reports close and other keys do nothing', async () => {
  assert.ok(sdkApi);
  await withSdkEnvironment(async (environment) => {
    const started = startSdk(environment);
    started.sdkPort.onmessage?.({ data: json({ type: 'start', element: ELEMENT }) });
    started.sdkPort.onmessage?.({ data: json({ type: 'init', ...STATE }) });
    environment.keydowns[0]?.({ key: 'a' });
    assert.equal(started.sdkPort.sent.filter((text) => text.includes('"close"')).length, 0);
    environment.keydowns[0]?.({ key: 'Escape' });
    assert.equal(started.sdkPort.sent.filter((text) => text.includes('"close"')).length, 1, 'Escape reports close');
    assert.deepEqual(JSON.parse(started.sdkPort.sent.at(-1)), { type: 'close' });
  });
});

section('the sdk bundle carries neither the ledger nor the parent implementation', () => {
  assert.ok(sdkBundleFile);
  const text = fs.readFileSync(sdkBundleFile, 'utf8');
  for (const word of ['maplatEditor', 'installEditorPluginRegistry', 'getEditorPluginTable', 'PanelHost', 'setEntitlementVerifier']) {
    assert.ok(!text.includes(word), `the sdk bundle does not contain ${word}`);
  }
});

section('the sample element fixture type-checks on its own', async () => {
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(
    process.execPath,
    [
      tsc,
      '--ignoreConfig',
      '--noEmit',
      '--strict',
      '--target',
      'ES2022',
      '--module',
      'ESNext',
      '--moduleResolution',
      'bundler',
      '--lib',
      'ES2022,DOM,DOM.Iterable',
      '--skipLibCheck',
      path.join(root, 'tests/fixtures/editor-panel/pointGuide.ts'),
    ],
    { encoding: 'utf8' },
  );
  assert.ok(!result.error, `tsc could not run: ${result.error}`);
  assert.equal(result.status, 0, `the sample element must type-check:\n${(result.stdout || '') + (result.stderr || '')}`);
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
  console.error(`editor-panel-delivery smoke: ${failures.length} of ${sections.length} checks failed`);
} else {
  console.log(`editor-panel-delivery smoke: ok (${sections.length} checks)`);
}
process.exit(failures.length > 0 ? 1 : 0);
