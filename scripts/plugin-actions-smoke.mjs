// プラグインの操作（地図の編集の画面のヘッダーと、アセットの一覧の行のメニュー）の smoke。
// Part 1: プラグインの実装の関数を呼ぶ包み（src/plugins/callPlugin.ts）を vite で束ね、node で動かす。
// Part 2: 合成部品（src/composables/usePluginActions.ts）を、試験ごとに作った登録の表につないで動かす。
//         プラグインは契約どおり registry.register(manifest, impl) で登録する。
// Part 3: 画面と部品のソースの形を、文字列の照合で固定する。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';
import { readMapEditBundle, readViewSource } from './lib/mapedit-bundle.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (file) => JSON.stringify(path.join(root, 'src', file));
const read = (file) => readViewSource(file, root);

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------
const workDir = await makeSmokeScratch('plugin-actions-');

async function bundle(name, entrySource, alias = {}) {
  const entryFile = path.join(workDir, `${name}.entry.ts`);
  const outDir = path.join(workDir, `dist-${name}`);
  await writeFile(entryFile, entrySource);
  await build({
    root: workDir,
    configFile: false,
    logLevel: 'silent',
    resolve: { alias },
    build: {
      outDir,
      lib: { entry: entryFile, formats: ['es'], fileName: () => 'bundle.mjs' },
      minify: false,
      emptyOutDir: true,
    },
  });
  return import(pathToFileURL(path.join(outDir, 'bundle.mjs')).href);
}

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

/** 握られなかった拒否を数える（どの題でも 0 のままであること） */
let unhandledRejections = 0;
process.on('unhandledRejection', () => {
  unhandledRejections += 1;
});

/** console.error を、題の間だけ記録に替える（包みと合成部品は、失敗を開発者向けの記録に出す） */
const errorLog = [];
const realConsoleError = console.error;
function captureErrors() {
  errorLog.length = 0;
  console.error = (...args) => {
    errorLog.push(args);
  };
}
function releaseErrors() {
  console.error = realConsoleError;
}

const pendingTimers = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;

const cases = [];
/** 題を足す。after は、題の終わりごとに見ること（窓のロックが下りている、など） */
function check(title, fn, after) {
  cases.push({ title, fn, after });
}

/** 投げられた値の説明。値は外のコードの作り物のことがあるので、try の外では読まず、文字にもしない */
function describeThrown(error) {
  try {
    return error instanceof Error ? String(error.stack) : 'a value that is not an Error was thrown';
  } catch {
    return 'a value that cannot be read was thrown';
  }
}

/** 今走っている題。題が終わらないままプロセスが終わろうとしたら、その題の名前を出して落とす */
let runningTitle = null;
process.on('exit', () => {
  if (runningTitle === null) return;
  releaseErrors();
  console.error(`NOT FINISHED: ${runningTitle}\nthe check was still waiting when the process ran out of work\n`);
  process.exitCode = 1;
});

let failedChecks = 0;

/** 足してある題を順に流す。落ちた題は、名前を先に出す。落ちた数は failedChecks に足す（ここでは終わらない） */
async function runCases(label) {
  const failures = [];
  for (const { title, fn, after } of cases.splice(0)) {
    captureErrors();
    runningTitle = title;
    try {
      await fn();
      await flush();
      if (after) await after();
      assert.equal(unhandledRejections, 0, 'no rejection may be left unhandled');
    } catch (error) {
      failures.push({ title, error });
      unhandledRejections = 0;
    } finally {
      runningTitle = null;
      releaseErrors();
    }
  }
  for (const { title, error } of failures) {
    console.error(`FAILED: ${title}`);
    console.error(`${describeThrown(error)}\n`);
  }
  failedChecks += failures.length;
  if (failures.length > 0) console.error(`plugin-actions smoke ${label}: ${failures.length} check(s) failed`);
  else console.log(`plugin-actions smoke ${label}: ok`);
}

// ---------------------------------------------------------------------------
// Part 1: 包み
// ---------------------------------------------------------------------------
const wrapper = await bundle('wrapper', `export * from ${src('plugins/callPlugin.ts')};\n`);
const { takePluginFunction, callPlugin } = wrapper;

/** 欄を読まれた回数を数える実装の組。fn は canRun の欄を読むたびに呼ばれ、返す関数を決める */
function countingImpl(fn) {
  const reads = { group: 0, id: 0, name: 0 };
  const self = {
    get canRun() {
      reads.name += 1;
      return fn(reads.name);
    },
  };
  const group = {
    get go() {
      reads.id += 1;
      return self;
    },
  };
  const impl = {
    get actions() {
      reads.group += 1;
      return group;
    },
  };
  return { impl, self, reads };
}

/** 関数 1 つだけの実装から取り出す */
function takeOnly(fn) {
  const taken = takePluginFunction({ actions: { go: { canRun: fn } } }, 'actions', 'go', 'canRun');
  assert.ok(taken, 'a function field must be taken');
  return taken;
}

check('each field is read once, and the function read first is the one called', async () => {
  const called = [];
  const first = async function (...args) {
    called.push(['first', this, args]);
    return { a: true };
  };
  const second = async () => {
    called.push(['second']);
    return { a: false };
  };
  const { impl, self, reads } = countingImpl((n) => (n === 1 ? first : second));
  const taken = takePluginFunction(impl, 'actions', 'go', 'canRun');
  assert.ok(taken);
  assert.deepEqual(reads, { group: 1, id: 1, name: 1 });
  const argument = [{ kind: 'map', uid: 'a' }];
  const outcome = await callPlugin(taken, [argument, 'extra']);
  assert.deepEqual(outcome, { kind: 'answer', value: { a: true } });
  assert.deepEqual(reads, { group: 1, id: 1, name: 1 }, 'calling must not read the fields again');
  assert.equal(called.length, 1);
  assert.equal(called[0][0], 'first');
  assert.equal(called[0][1], self, 'the object the function was taken from is the receiver');
  assert.equal(called[0][2].length, 2);
  assert.equal(called[0][2][0], argument);
  assert.equal(called[0][2][1], 'extra');
  assert.equal(errorLog.length, 0, 'an answer is not logged');
});

check('a field that cannot be taken gives null without throwing', async () => {
  const thrower = () => {
    throw new Error('getter');
  };
  const trap = new Proxy({}, { get: thrower });
  const candidates = [
    null,
    undefined,
    3,
    'text',
    {},
    { actions: null },
    { actions: 'text' },
    { actions: {} },
    { actions: { go: null } },
    { actions: { go: 'text' } },
    { actions: { go: {} } },
    { actions: { go: { canRun: 'text' } } },
    { actions: { go: { canRun: {} } } },
    Object.defineProperty({}, 'actions', { get: thrower }),
    { actions: Object.defineProperty({}, 'go', { get: thrower }) },
    { actions: { go: Object.defineProperty({}, 'canRun', { get: thrower }) } },
    trap,
    { actions: trap },
    { actions: { go: trap } },
  ];
  for (const impl of candidates) {
    assert.equal(takePluginFunction(impl, 'actions', 'go', 'canRun'), null);
  }
  assert.ok(takePluginFunction({ sources: { pick: { list: async () => ({}) } } }, 'sources', 'pick', 'list'));
  assert.equal(errorLog.length, 0, 'taking does not log');
});

check('an object that was not handed out by the wrapper is not callable', async () => {
  const outcome = await callPlugin({ __takenPluginFunction: true }, []);
  assert.deepEqual(outcome, { kind: 'failed' });
});

check('the answer is a copy made when it arrives', async () => {
  let reads = 0;
  const returned = {
    list: [1, 'x', true, null, { deep: 'value' }],
    get flip() {
      reads += 1;
      return reads > 1;
    },
  };
  const outcome = await callPlugin(takeOnly(async () => returned), []);
  assert.equal(outcome.kind, 'answer');
  assert.notEqual(outcome.value, returned);
  assert.deepEqual(outcome.value, { list: [1, 'x', true, null, { deep: 'value' }], flip: false });
  assert.equal(reads, 1, 'a getter of the returned value is read once');
  assert.equal(outcome.value.flip, false, 'reading the copy again does not run plugin code');
  assert.equal(reads, 1);
  returned.list.push('later');
  returned.list[4].deep = 'changed';
  assert.deepEqual(outcome.value.list, [1, 'x', true, null, { deep: 'value' }], 'later changes do not reach the copy');
  // 同期に値を返す関数（Promise でない返り値）も取り込む
  assert.deepEqual(await callPlugin(takeOnly(() => ({ ok: true })), []), { kind: 'answer', value: { ok: true } });
  // 自分の then を持つ組（thenable）も取り込む
  const thenable = { then: (resolve) => resolve({ ok: true }) };
  assert.deepEqual(await callPlugin(takeOnly(() => thenable), []), { kind: 'answer', value: { ok: true } });
});

check('a value that is not JSON fails; nesting is limited', async () => {
  const nest = (depth) => {
    let value = 'leaf';
    for (let i = 0; i < depth; i += 1) value = { next: value };
    return value;
  };
  const cyclic = {};
  cyclic.self = cyclic;
  class Custom {}
  const notJson = [
    undefined,
    () => {},
    Symbol('s'),
    Number.NaN,
    Number.POSITIVE_INFINITY,
    10n,
    new Date(0),
    new Map(),
    new Custom(),
    { [Symbol('key')]: 1 },
    { inner: undefined },
    [() => {}],
    cyclic,
    nest(17),
    new Proxy({}, { ownKeys() { throw new Error('ownKeys'); } }),
    { get broken() { throw new Error('getter'); } },
  ];
  for (const value of notJson) {
    errorLog.length = 0;
    assert.deepEqual(await callPlugin(takeOnly(async () => value), [], { what: 'canRun' }), { kind: 'failed' });
    assert.equal(errorLog.length, 1, 'a failure is logged once');
  }
  assert.deepEqual(await callPlugin(takeOnly(async () => nest(16)), []), { kind: 'answer', value: nest(16) });
  for (const value of [null, true, false, 0, 'text', [], {}]) {
    assert.deepEqual(await callPlugin(takeOnly(async () => value), []), { kind: 'answer', value });
  }
});

check('a throw, a rejection and a throwing then all fail, and the thrown value is never read', async () => {
  let reads = 0;
  const hostile = () => {
    const value = {};
    for (const key of ['stack', 'message', 'name', 'toString', 'toJSON', 'constructor', Symbol.toPrimitive, Symbol.toStringTag]) {
      Object.defineProperty(value, key, {
        get() {
          reads += 1;
          throw new Error('do not read me');
        },
      });
    }
    return value;
  };
  const ownThen = Promise.resolve({ ok: true });
  ownThen.then = () => {
    throw new Error('then');
  };
  const functions = [
    () => {
      throw hostile();
    },
    async () => {
      throw hostile();
    },
    () => Promise.reject(hostile()),
    () => ({
      get then() {
        throw hostile();
      },
    }),
    () => ({
      then() {
        throw hostile();
      },
    }),
    () => ({
      then(_resolve, reject) {
        reject(hostile());
      },
    }),
    () => ownThen,
  ];
  for (const fn of functions) {
    errorLog.length = 0;
    const outcome = await callPlugin(takeOnly(fn), [], { what: 'run' });
    assert.deepEqual(outcome, { kind: 'failed' });
    assert.equal(errorLog.length, 1, 'a failure is logged once');
    assert.ok(errorLog[0].every((item) => typeof item === 'string'), 'only fixed strings go to the log');
    assert.match(errorLog[0].join(' '), /run/);
    assert.match(errorLog[0].join(' '), /failed/);
  }
  await flush();
  assert.equal(reads, 0, 'the thrown value must not be read or turned into text');
});

check('the timeout gives up, and what arrives later is dropped', async () => {
  const late = deferred();
  let reads = 0;
  const started = Date.now();
  const outcome = await callPlugin(takeOnly(() => late.promise), [], { timeoutMs: 30, what: 'canRun' });
  assert.deepEqual(outcome, { kind: 'timeout' });
  assert.ok(Date.now() - started >= 25);
  assert.equal(errorLog.length, 1);
  assert.ok(errorLog[0].every((item) => typeof item === 'string'));
  assert.match(errorLog[0].join(' '), /timeout/);
  late.resolve({
    get a() {
      reads += 1;
      return true;
    },
  });
  await flush();
  assert.equal(reads, 0, 'an answer that arrives after the timeout is not even copied');
  assert.equal(errorLog.length, 1, 'nothing more is logged after the outcome was decided');

  // 時間切れの後に届いた拒否も握る
  const lateReject = deferred();
  assert.deepEqual(await callPlugin(takeOnly(() => lateReject.promise), [], { timeoutMs: 10 }), { kind: 'timeout' });
  lateReject.reject(new Error('late'));
  await flush();

  // 答えが先なら、時間切れのタイマーは残らない
  const before = pendingTimers();
  assert.deepEqual(await callPlugin(takeOnly(async () => ({ ok: true })), [], { timeoutMs: 60000 }), {
    kind: 'answer',
    value: { ok: true },
  });
  assert.equal(pendingTimers(), before, 'the timeout timer is cleared when the answer arrives');
  assert.deepEqual(await callPlugin(takeOnly(async () => { throw new Error('x'); }), [], { timeoutMs: 60000 }), { kind: 'failed' });
  assert.equal(pendingTimers(), before, 'the timeout timer is cleared when the call fails');
});

check('without a timeout the call waits', async () => {
  const slow = deferred();
  let settled = false;
  const pending = callPlugin(takeOnly(() => slow.promise), []).then((outcome) => {
    settled = true;
    return outcome;
  });
  await sleep(40);
  assert.equal(settled, false);
  slow.resolve({ ok: true });
  assert.deepEqual(await pending, { kind: 'answer', value: { ok: true } });
});

check('the pending field entry question sees uncommitted typing and writes nothing', async () => {
  const mod = await bundle(
    'pendingFieldEntry',
    `export { PENDING_ENTRY_ATTRIBUTE, hasPendingFieldEntry } from ${src('utils/pendingFieldEntry.ts')};\n`,
  );
  const { PENDING_ENTRY_ATTRIBUTE, hasPendingFieldEntry } = mod;
  assert.equal(PENDING_ENTRY_ATTRIBUTE, 'data-pending-entry');
  // 作り物の要素。読むのは getAttribute と value だけ
  const fakeField = (attr, value) => ({
    value,
    getAttribute: (name) => (name === PENDING_ENTRY_ATTRIBUTE ? attr : null),
  });
  const texts = { tileUrl: () => 'committed' };
  assert.equal(hasPendingFieldEntry(null, texts), false, 'no element is not a pending entry');
  assert.equal(hasPendingFieldEntry(fakeField(null, 'typing'), texts), false, 'a field without the mark is not a pending entry');
  assert.equal(hasPendingFieldEntry(fakeField('', 'typing'), texts), false, 'an empty mark is the same as no mark');
  assert.equal(hasPendingFieldEntry(fakeField('tileUrl', 'committed'), texts), false, 'the committed text is not a pending entry');
  assert.equal(hasPendingFieldEntry(fakeField('tileUrl', 'typing'), texts), true, 'text that differs from the committed one is a pending entry');
  assert.equal(hasPendingFieldEntry(fakeField('otherField', 'typing'), texts), true, 'a name that is not in the table is kept as a pending entry');
  const written = fakeField('tileUrl', 'typing');
  hasPendingFieldEntry(written, texts);
  assert.equal(written.value, 'typing', 'the helper must not write to the element');
});

check('a number field that shows its bound number in another spelling is not a pending entry', async () => {
  const mod = await bundle(
    'pendingFieldEntryNumbers',
    `export { PENDING_ENTRY_ATTRIBUTE, hasPendingFieldEntry } from ${src('utils/pendingFieldEntry.ts')};\n`,
  );
  const { PENDING_ENTRY_ATTRIBUTE, hasPendingFieldEntry } = mod;
  const fakeField = (attr, value) => ({
    value,
    getAttribute: (name) => (name === PENDING_ENTRY_ATTRIBUTE ? attr : null),
  });
  // 数として結んだ欄は、表が数を返す。欄の字を、欄の確定と同じ読み方（parseFloat）で数に読んだ値が同じなら、打ちかけではない
  const bound = { lat: () => 35, none: () => '', zero: () => 0, text: () => '35' };
  for (const shown of ['35.0', '35', '035', ' 35 ', '3.5e1', '+35', '35abc']) {
    assert.equal(hasPendingFieldEntry(fakeField('lat', shown), bound), false, `"${shown}" commits to the bound number 35`);
  }
  // 確定すると違う値になる字・数に読めない字は、打ちかけ（残す側）
  for (const shown of ['35.5', '', ' ', '0x23', 'abc', '3 5', '-35', '350']) {
    assert.equal(hasPendingFieldEntry(fakeField('lat', shown), bound), true, `"${shown}" does not commit to the bound number 35`);
  }
  // 点を選んでいない時の欄（結びついた値が空の字）は、字どうしで比べる
  assert.equal(hasPendingFieldEntry(fakeField('none', ''), bound), false, 'an empty field with no bound number is not a pending entry');
  assert.equal(hasPendingFieldEntry(fakeField('none', '0'), bound), true, 'a typed 0 over no bound number is a pending entry');
  assert.equal(hasPendingFieldEntry(fakeField('zero', ''), bound), true, 'a cleared field over the bound number 0 is a pending entry');
  assert.equal(hasPendingFieldEntry(fakeField('zero', '0.0'), bound), false, '"0.0" commits to the bound number 0');
  // 字として結んだ欄は、今までどおり字どうしで比べる（数に読まない）
  assert.equal(hasPendingFieldEntry(fakeField('text', '35.0'), bound), true, 'a text field is compared as text');
  assert.equal(hasPendingFieldEntry(fakeField('text', '35'), bound), false, 'the committed text is not a pending entry');

  // 地図の編集の画面の表: 数の欄の 4 つは、字にせずに結びついた値を返す。地図タイル URL は字のまま
  const mapEdit = read('src/views/MapEdit.vue');
  const table = extract(mapEdit, 'const committedFieldText', 'const mapActions = usePluginActions(', 'committedFieldText');
  for (const name of ['editingX', 'editingY', 'editingLong', 'editingLat']) {
    assert.ok(table.includes(`${name}: () => ${name}.value ?? '',`), `${name} hands over the bound value itself`);
  }
  assert.ok(table.includes("tileUrl: () => String(mapData.value?.url ?? ''),"), 'the tile URL stays a text');
});

check('the reveal helper scrolls only the nearest scrollable ancestor, and only when the element is out of view', async () => {
  const mod = await bundle(
    'revealInScroller',
    `export { revealInScroller } from ${src('utils/revealInScroller.ts')};\n`,
  );
  const { revealInScroller } = mod;
  const realGetComputedStyle = globalThis.getComputedStyle;
  try {
    // 作り物の要素と作り物の getComputedStyle（overflowY だけ読む）
    const fakeElement = ({ top, bottom, clientTop = 0, clientHeight, scrollTop = 0, scrollHeight, overflowY = 'auto', parentElement = null }) => ({
      parentElement,
      overflowY,
      clientTop,
      clientHeight,
      scrollTop,
      scrollHeight: scrollHeight ?? clientHeight,
      getBoundingClientRect: () => ({ top, bottom }),
    });
    globalThis.getComputedStyle = (el) => ({ overflowY: el.overflowY });
    // 見えている → 入れ物の送り量は変わらない
    const seen = fakeElement({ top: 300, bottom: 331, clientHeight: 400, scrollHeight: 800, parentElement: fakeElement({ top: 200, bottom: 600, clientHeight: 400, scrollHeight: 800, scrollTop: 25 }) });
    revealInScroller(seen);
    assert.equal(seen.parentElement.scrollTop, 25, 'a visible element does not move the scroller');
    // 下へはみ出す（入れ物の見える範囲 200〜600・要素 609〜640）→ はみ出し 40 ＋ 空き 8
    const below = fakeElement({ top: 609, bottom: 640, clientHeight: 400, scrollHeight: 800, parentElement: fakeElement({ top: 200, bottom: 600, clientHeight: 400, scrollHeight: 800 }) });
    revealInScroller(below);
    assert.equal(below.parentElement.scrollTop, 48, 'an element below the view is scrolled into sight with a margin');
    // 上へはみ出す（要素 150〜181・入れ物の送り量 100）→ 58 だけ戻して 42
    const above = fakeElement({ top: 150, bottom: 181, clientHeight: 400, scrollHeight: 800, parentElement: fakeElement({ top: 200, bottom: 600, clientHeight: 400, scrollHeight: 800, scrollTop: 100 }) });
    revealInScroller(above);
    assert.equal(above.parentElement.scrollTop, 42, 'an element above the view is scrolled back into sight with a margin');
    // 要素が見える範囲より大きい → 上の端が隠れない分（10）だけ送る
    const taller = fakeElement({ top: 210, bottom: 700, clientHeight: 400, scrollHeight: 800, parentElement: fakeElement({ top: 200, bottom: 600, clientHeight: 400, scrollHeight: 800 }) });
    revealInScroller(taller);
    assert.equal(taller.parentElement.scrollTop, 10, 'an element taller than the view only keeps its top edge in sight');
    // 送れる入れ物が無い（overflowY がどれも visible）
    const noOverflow = fakeElement({ top: 609, bottom: 640, clientHeight: 400, scrollHeight: 800, overflowY: 'visible', parentElement: fakeElement({ top: 200, bottom: 600, clientHeight: 400, scrollHeight: 800, scrollTop: 33, overflowY: 'visible' }) });
    revealInScroller(noOverflow);
    assert.equal(noOverflow.parentElement.scrollTop, 33, 'no scrollable ancestor means nothing is scrolled');
    // 送れる入れ物が無い（auto だが送る量が無い）
    const noRoom = fakeElement({ top: 609, bottom: 640, clientHeight: 400, scrollHeight: 800, parentElement: fakeElement({ top: 200, bottom: 600, clientHeight: 400, scrollHeight: 400, scrollTop: 7 }) });
    revealInScroller(noRoom);
    assert.equal(noRoom.parentElement.scrollTop, 7, 'an ancestor that cannot scroll moves nothing');
    // 送れる入れ物が二重 → 近い方だけが変わる
    const inner = fakeElement({ top: 200, bottom: 600, clientHeight: 400, scrollHeight: 800 });
    const outer = fakeElement({ top: 0, bottom: 800, clientHeight: 800, scrollHeight: 2000, scrollTop: 5 });
    inner.parentElement = outer;
    const nested = fakeElement({ top: 609, bottom: 640, clientHeight: 400, scrollHeight: 800, parentElement: inner });
    revealInScroller(nested);
    assert.equal(inner.scrollTop, 48, 'the nearest scroller moves');
    assert.equal(outer.scrollTop, 5, 'an outer scroller does not move');
    // null → 何も起きない
    revealInScroller(null);
  } finally {
    globalThis.getComputedStyle = realGetComputedStyle;
  }
});

await runCases('Part 1 (the call wrapper)');

// ---------------------------------------------------------------------------
// Part 2: 合成部品
// ---------------------------------------------------------------------------
const stubFile = path.join(workDir, 'i18next-vue-stub.ts');
await writeFile(
  stubFile,
  [
    'export const i18next = { language: "ja" };',
    'export function useTranslation() {',
    '  return { i18next, t: (key: string, params?: Record<string, unknown>) => (params ? key + JSON.stringify(params) : key) };',
    '}',
    '',
  ].join('\n'),
);
const A = await bundle(
  'actions',
  [
    'export { effectScope, watch, watchEffect } from "vue";',
    'export { i18next } from "i18next-vue";',
    `export { usePluginActions } from ${src('composables/usePluginActions.ts')};`,
    `export { useOperationNotice } from ${src('composables/useOperationNotice.ts')};`,
    `export { createEditorPluginRegistry } from ${src('plugins/registry.ts')};`,
    '',
  ].join('\n'),
  { 'i18next-vue': stubFile },
);

const HOST_VERSION = '1.3.0';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME = '@example/alpha/go';
const TITLE = { ja: '実行', en: 'Run' };
const REASON = { ja: '今は使えません', en: 'Not now' };
const DONE = 'plugin_action.done{"label":"実行"}';
const UNKNOWN = 'plugin_action.result_unknown{"label":"実行"}';

/** ネイティブの確かめの作り物。answer は 0（進む）・1（やめる）・undefined・Error・Promise */
const dialog = { calls: [], answer: 0, onCall: null };
globalThis.window = {
  dialog: {
    async showMessageBox(options) {
      dialog.calls.push(options);
      dialog.onCall?.(options);
      const answer = dialog.answer;
      if (answer instanceof Error) throw answer;
      if (answer === undefined) return undefined;
      return { response: await answer };
    },
  },
};

const noticeApi = A.useOperationNotice();
const notices = () => noticeApi.operationNotices.value.map((notice) => [notice.severity, notice.message]);

function makeTable(limits = {}) {
  return A.createEditorPluginRegistry({ hostVersion: HOST_VERSION, limits: { answerTimeoutMs: 60, ...limits } });
}

/** 操作の宣言（確かめつき。地図の編集の画面のヘッダー） */
function action(overrides = {}) {
  const declaration = {
    id: 'go',
    title: { ...TITLE },
    places: ['mapEdit.header'],
    confirm: { message: { ja: '実行しますか', en: 'Run it?' }, destructive: true },
    ...overrides,
  };
  for (const key of Object.keys(declaration)) if (declaration[key] === undefined) delete declaration[key];
  return declaration;
}
/** 確かめの無い操作 */
const quiet = (overrides = {}) => action({ confirm: undefined, ...overrides });

function manifestOf(id, actions, extra = {}) {
  return {
    manifestVersion: 1,
    id,
    version: '1.0.0',
    name: 'Example',
    kind: 'editor',
    license: 'LicenseRef-Example-Internal',
    contributes: { editor: { actions } },
    ...extra,
  };
}

/** どの置き場の合成部品でも同じ値になる、窓のロックを見るための合成部品 */
const lockProbe = A.effectScope().run(() =>
  A.usePluginActions({
    place: 'assetList.row',
    targetKind: 'asset',
    isClean: () => true,
    isSameTarget: () => true,
    refresh: async () => {},
    port: makeTable().port,
  }),
);

/**
 * 模したプラグインを登録する。state.canRun・state.run を書き換えて振る舞いを変える。
 * log.canRun には、呼ばれた時の対象と、その時に窓のロックが立っていたかを残す。
 */
function plugin(table, options = {}) {
  const id = options.id ?? '@example/alpha';
  const actions = options.actions ?? [action()];
  const log = { canRun: [], run: [] };
  const state = {
    canRun: options.canRun ?? (() => ({ a: true })),
    run: options.run ?? (async () => ({ ok: true })),
  };
  const impl = { actions: {} };
  for (const declaration of actions) {
    impl.actions[declaration.id] = {
      canRun(targets) {
        log.canRun.push({ action: declaration.id, targets: structuredClone(targets), locked: lockProbe.busy.value });
        return state.canRun(targets, declaration.id);
      },
      run(args) {
        log.run.push({ action: declaration.id, args: structuredClone(args) });
        return state.run(args, declaration.id);
      },
    };
  }
  const manifest = manifestOf(id, actions, options.manifest);
  const off = table.registry.register(options.wrapManifest ? options.wrapManifest(manifest) : manifest, options.wrapImpl ? options.wrapImpl(impl) : impl);
  return { id, off, log, state, impl, manifest };
}

/** 合成部品を、画面の代わりの effectScope の中で作る */
function mount(table, options = {}) {
  const scope = A.effectScope();
  const env = { clean: true, same: true, refreshCalls: [], refresh: async () => {} };
  const ui = scope.run(() =>
    A.usePluginActions({
      place: 'mapEdit.header',
      targetKind: 'map',
      isClean: (uid) => (typeof env.clean === 'function' ? env.clean(uid) : env.clean),
      isSameTarget: (uid) => (typeof env.same === 'function' ? env.same(uid) : env.same),
      refresh: async (uid) => {
        env.refreshCalls.push(uid);
        return await env.refresh(uid);
      },
      port: table.port,
      ...options,
      // 答えを待つ時間は、表と同じく短くする（値のある欄だけを渡す）
      limits: { answerTimeoutMs: 60, ...options.limits },
    }),
  );
  return { scope, ui, env };
}

/** 表・プラグイン 1 つ・合成部品 1 つ。表示中の対象を告げて、最初の答えが届くまで待つ */
async function setup(options = {}) {
  const table = makeTable(options.limits);
  const p = plugin(table, options);
  const mounted = mount(table, { limits: options.limits, ...options.mount });
  mounted.ui.setVisible(options.visible ?? ['a']);
  await flush();
  return { table, p, ...mounted };
}

const names = (ui) => ui.actions.value.map((item) => item.name);
const HIDDEN = { shown: false };
const ENABLED = { shown: true, enabled: true };
const disabledBy = (reason) => ({ shown: true, enabled: false, reason });

/** 題。始まりに作り物を戻し、終わりに窓のロックが下りていることを見る */
function scenario(title, fn) {
  check(
    title,
    async () => {
      dialog.calls = [];
      dialog.answer = 0;
      dialog.onCall = null;
      A.i18next.language = 'ja';
      noticeApi.clearOperationNotice();
      await fn();
    },
    async () => {
      assert.equal(lockProbe.busy.value, false, 'the window lock must be released when the check ends');
    },
  );
}

// --- 口が無い・聞き方・3 つの答え ---

scenario('an empty table shows nothing, asks nothing and runs nothing', async () => {
  const { ui } = mount(makeTable());
  ui.setVisible(['a']);
  await flush();
  assert.deepEqual(ui.actions.value, []);
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
  assert.equal(await ui.run(NAME, 'a'), false);
  assert.equal(dialog.calls.length, 0);

  // port を渡さないとき（入口を置いていないホストと同じ。表はモジュールに 1 つで、だれも登録していない）
  const scope = A.effectScope();
  const plain = scope.run(() =>
    A.usePluginActions({
      place: 'mapEdit.header',
      targetKind: 'map',
      isClean: () => true,
      isSameTarget: () => true,
      refresh: async () => {
        throw new Error('must not refresh');
      },
    }),
  );
  plain.setVisible(['a']);
  plain.requery();
  await flush();
  assert.deepEqual(plain.actions.value, []);
  assert.deepEqual(plain.stateOf(NAME, 'a'), HIDDEN);
  assert.equal(await plain.run(NAME, 'a'), false);
  assert.equal(dialog.calls.length, 0);
  assert.equal(globalThis.window.maplatEditor, undefined, 'the screen side does not create the entry point');
  scope.stop();
});

scenario('visible targets are asked in one call, without duplicates or empty ids', async () => {
  const { p, ui } = await setup({ visible: ['a', 'b', 'a', '', null, 3] });
  assert.deepEqual(
    p.log.canRun.map((call) => call.targets),
    [[{ kind: 'map', uid: 'a' }, { kind: 'map', uid: 'b' }]],
  );
  assert.deepEqual(names(ui), [NAME]);
  assert.deepEqual(ui.actions.value, [{ name: NAME, title: '実行' }]);
  // 対象が無ければ聞かない
  const empty = await setup({ visible: [] });
  assert.equal(empty.p.log.canRun.length, 0);
});

scenario('true runs, false hides, a reason disables, and a missing id hides', async () => {
  const { ui } = await setup({
    visible: ['a', 'b', 'c', 'd'],
    canRun: () => ({ a: true, b: false, c: { disabled: { ...REASON }, extra: 1 }, z: 'not asked' }),
  });
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
  assert.deepEqual(ui.stateOf(NAME, 'b'), HIDDEN);
  assert.deepEqual(ui.stateOf(NAME, 'c'), disabledBy('今は使えません'));
  assert.deepEqual(ui.stateOf(NAME, 'd'), HIDDEN);
  assert.deepEqual(ui.stateOf(NAME, null), HIDDEN);
  assert.deepEqual(ui.stateOf(NAME, undefined), HIDDEN);
  assert.deepEqual(ui.stateOf('@example/alpha/other', 'a'), HIDDEN);
  // 空白だけの理由は、標準の文にする
  const blank = await setup({ canRun: () => ({ a: { disabled: '   ' } }) });
  assert.deepEqual(blank.ui.stateOf(NAME, 'a'), disabledBy('plugin_action.unavailable'));
});

scenario('a bare string (the old shape) is a malformed answer and hides the whole batch', async () => {
  const { ui } = await setup({ visible: ['a', 'b'], canRun: () => ({ a: true, b: 'already moved' }) });
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
  assert.deepEqual(ui.stateOf(NAME, 'b'), HIDDEN);
});

scenario('an action that is not runnable is refused without a confirmation', async () => {
  const { p, ui, env } = await setup({
    visible: ['a', 'b', 'c', 'd'],
    canRun: () => ({ a: true, b: false, c: { disabled: { ...REASON } } }),
  });
  assert.equal(await ui.run(NAME, 'b'), false);
  assert.equal(await ui.run(NAME, 'c'), false);
  assert.equal(await ui.run(NAME, 'd'), false);
  assert.equal(await ui.run(NAME, 'never-visible'), false);
  assert.equal(await ui.run('@example/alpha/unknown', 'a'), false);
  env.clean = false;
  assert.equal(await ui.run(NAME, 'a'), false);
  assert.equal(dialog.calls.length, 0);
  assert.equal(p.log.run.length, 0);
  assert.deepEqual(notices(), []);
});

scenario('declining the confirmation runs nothing and says nothing', async () => {
  const { p, ui } = await setup();
  dialog.answer = 1;
  assert.equal(await ui.run(NAME, 'a'), false);
  dialog.answer = undefined;
  assert.equal(await ui.run(NAME, 'a'), false);
  assert.equal(dialog.calls.length, 2);
  assert.equal(p.log.run.length, 0);
  assert.deepEqual(notices(), []);
});

scenario('a confirmation that cannot be shown stops, tells, and releases the lock', async () => {
  const { p, ui } = await setup();
  dialog.answer = new Error('no dialog');
  assert.equal(await ui.run(NAME, 'a'), false);
  assert.equal(p.log.run.length, 0);
  assert.deepEqual(notices(), [['danger', 'plugin_action.failed']]);
  assert.equal(ui.busy.value, false);
});

// --- 実行と結果 ---

scenario('an error result is told in the current language without a refresh, and progress shows while running', async () => {
  const { table, p, ui, env } = await setup();
  const seen = [];
  p.state.run = async (args) => {
    seen.push({ running: ui.running.value, message: ui.progress.value.message, busy: ui.busy.value });
    table.registry.host.reportProgress(args.invocationId, { message: { ja: '段階 1', en: 'step 1' } });
    seen.push({ running: ui.running.value, message: ui.progress.value.message, busy: ui.busy.value });
    return { err: { ja: 'だめでした', en: 'It failed' } };
  };
  assert.equal(await ui.run(NAME, 'a'), false);
  assert.deepEqual(seen, [
    { running: true, message: '', busy: true },
    { running: true, message: '段階 1', busy: true },
  ]);
  assert.equal(ui.running.value, false);
  assert.deepEqual(ui.progress.value, { message: '', percent: null });
  assert.deepEqual(env.refreshCalls, [], 'a failure must not refresh');
  assert.deepEqual(notices(), [['danger', 'だめでした']]);
});

scenario('a throw and a rejection are told with the standard text', async () => {
  const { p, ui, env } = await setup();
  p.state.run = () => {
    throw new Error('boom');
  };
  assert.equal(await ui.run(NAME, 'a'), false);
  assert.deepEqual(notices(), [['danger', 'plugin_action.failed']]);
  noticeApi.clearOperationNotice();
  p.state.run = () => Promise.reject(new Error('boom'));
  assert.equal(await ui.run(NAME, 'a'), false);
  assert.deepEqual(notices(), [['danger', 'plugin_action.failed']]);
  assert.deepEqual(env.refreshCalls, []);
  assert.equal(ui.running.value, false);
});

scenario('success refreshes once and tells; the earlier notice is cleared before the run', async () => {
  const { p, ui, env } = await setup();
  noticeApi.notifyOperation({ type: 'info', message: 'earlier' });
  let noticesAtRun = null;
  p.state.run = async () => {
    noticesAtRun = notices();
    return { ok: true };
  };
  assert.equal(await ui.run(NAME, 'a'), true);
  assert.deepEqual(noticesAtRun, [], 'the earlier notice is cleared before the plugin runs');
  assert.deepEqual(env.refreshCalls, ['a']);
  assert.deepEqual(notices(), [['success', DONE]]);
  assert.equal(p.log.run.length, 1);
});

scenario('a second press while the confirmation is pending shows no second confirmation, from either place', async () => {
  const table = makeTable();
  const p = plugin(table, { actions: [action({ places: ['mapEdit.header', 'assetList.row'] })], canRun: () => ({ a: true, x: true }) });
  const header = mount(table);
  const rows = mount(table, { place: 'assetList.row', targetKind: 'asset' });
  header.ui.setVisible(['a']);
  rows.ui.setVisible(['x']);
  await flush();
  assert.deepEqual(rows.ui.stateOf(NAME, 'x'), ENABLED);
  const pending = deferred();
  dialog.answer = pending.promise;
  const lockedAtConfirm = [];
  dialog.onCall = () => lockedAtConfirm.push(header.ui.busy.value);
  const first = header.ui.run(NAME, 'a');
  await flush();
  assert.deepEqual(lockedAtConfirm, [true], 'the lock is raised before the confirmation is shown');
  assert.equal(header.ui.busy.value, true);
  assert.equal(rows.ui.busy.value, true, 'the lock is one per window');
  assert.equal(await header.ui.run(NAME, 'a'), false);
  assert.equal(await rows.ui.run(NAME, 'x'), false);
  assert.equal(dialog.calls.length, 1);
  pending.resolve(1);
  assert.equal(await first, false);
  assert.equal(header.ui.busy.value, false);
  assert.equal(rows.ui.busy.value, false);
  assert.equal(p.log.run.length, 0);
});

scenario('a press made from inside a screen callback does not start a second run', async () => {
  for (const declaration of [quiet(), action()]) {
    const label = declaration.confirm ? 'with a confirmation' : 'without a confirmation';
    noticeApi.clearOperationNotice();
    dialog.calls = [];
    const { p, ui, env } = await setup({ actions: [declaration] });
    const answers = [];
    p.state.run = () => {
      const answer = deferred();
      answers.push(answer);
      return answer.promise;
    };
    // 画面の受け口が、最初に呼ばれた時にだけ、同じ操作をもう一度同期に押す
    let entered = false;
    let inner = null;
    env.clean = () => {
      if (!entered) {
        entered = true;
        inner = ui.run(NAME, 'a');
      }
      return true;
    };
    const outer = ui.run(NAME, 'a');
    await flush();
    assert.ok(inner, `the callback pressed again (${label})`);
    assert.equal(p.log.run.length, 1, `the plugin runs once (${label})`);
    assert.equal(dialog.calls.length, declaration.confirm ? 1 : 0, `at most one confirmation (${label})`);
    assert.equal(ui.busy.value, true, label);
    assert.equal(ui.running.value, true, label);
    for (const answer of answers) answer.resolve({ ok: true });
    await flush();
    assert.deepEqual([await inner, await outer], [true, false], `the press that entered first runs, the other is refused (${label})`);
    assert.equal(ui.busy.value, false, label);
    assert.equal(ui.running.value, false, label);
    assert.deepEqual(notices(), [['success', DONE]], label);
  }
});

// --- 確かめの後の見直し ---

scenario('after the confirmation: unsaved changes ask to save first, another target is unavailable', async () => {
  for (const [change, message] of [
    [(env) => { env.clean = false; }, 'plugin_action.save_first'],
    [(env) => { env.same = false; }, 'plugin_action.unavailable'],
    [(env) => { env.same = false; env.clean = false; }, 'plugin_action.unavailable'],
  ]) {
    noticeApi.clearOperationNotice();
    const { p, ui, env } = await setup();
    const pending = deferred();
    dialog.answer = pending.promise;
    const running = ui.run(NAME, 'a');
    await flush();
    change(env);
    pending.resolve(0);
    assert.equal(await running, false);
    assert.equal(p.log.run.length, 0);
    assert.deepEqual(notices(), [['danger', message]]);
  }
});

scenario('re-registered with the same declaration during the confirmation: the new one is asked once and runs', async () => {
  const table = makeTable();
  const first = plugin(table, { canRun: () => ({ a: true, b: true }) });
  const { ui, env } = mount(table);
  ui.setVisible(['a', 'b']);
  await flush();
  const pending = deferred();
  dialog.answer = pending.promise;
  const running = ui.run(NAME, 'a');
  await flush();
  first.off();
  const second = plugin(table, { canRun: () => ({ a: true, b: true }) });
  await flush();
  assert.deepEqual(second.log.canRun.map((call) => call.targets.length), [2], 'the table notice asks the new entry once');
  pending.resolve(0);
  assert.equal(await running, true);
  await flush();
  assert.equal(first.log.run.length, 0, 'the implementation taken at the press must not run');
  assert.equal(second.log.run.length, 1);
  assert.deepEqual(second.log.run[0].args.targets, [{ kind: 'map', uid: 'a' }]);
  // 聞き直しは、ロックの立っている間に、対象 1 件で 1 回。終わった後の聞き直しは、ロックが下りてから
  assert.deepEqual(
    second.log.canRun.slice(1).map((call) => [call.targets, call.locked]),
    [
      [[{ kind: 'map', uid: 'a' }], true],
      [[{ kind: 'map', uid: 'a' }], false],
    ],
  );
  assert.equal(first.log.canRun.length, 1);
  assert.deepEqual(env.refreshCalls, ['a']);
  assert.deepEqual(notices(), [['success', DONE]]);
});

scenario('re-registered differently, or removed, during the confirmation: nothing runs', async () => {
  const variants = [
    (table) => plugin(table, { actions: [action({ title: { ja: '別の名前', en: 'Other' } })] }),
    (table) => plugin(table, { manifest: { version: '1.0.1' } }),
    () => null,
  ];
  for (const replace of variants) {
    noticeApi.clearOperationNotice();
    const { table, p, ui } = await setup();
    const pending = deferred();
    dialog.answer = pending.promise;
    const running = ui.run(NAME, 'a');
    await flush();
    p.off();
    const next = replace(table);
    await flush();
    pending.resolve(0);
    assert.equal(await running, false);
    assert.equal(p.log.run.length, 0);
    if (next) assert.equal(next.log.run.length, 0);
    assert.deepEqual(notices(), [['danger', 'plugin_action.unavailable']]);
  }
});

scenario('the re-ask after a re-registration stops the run unless the answer is true', async () => {
  const never = new Promise(() => {});
  const variants = [
    [() => ({ a: false }), 'plugin_action.unavailable'],
    [() => ({ a: { disabled: { ...REASON } } }), '今は使えません'],
    [() => ({}), 'plugin_action.unavailable'],
    [() => { throw new Error('boom'); }, 'plugin_action.unavailable'],
    [() => never, 'plugin_action.unavailable'],
  ];
  for (const [reAnswer, message] of variants) {
    noticeApi.clearOperationNotice();
    const { table, p, ui } = await setup();
    const pending = deferred();
    dialog.answer = pending.promise;
    const running = ui.run(NAME, 'a');
    await flush();
    p.off();
    let calls = 0;
    const next = plugin(table, { canRun: () => ((calls += 1) === 1 ? { a: true } : reAnswer()) });
    await flush();
    pending.resolve(0);
    assert.equal(await running, false);
    assert.equal(next.log.run.length, 0);
    assert.equal(p.log.run.length, 0);
    assert.deepEqual(notices(), [['danger', message]]);
    assert.equal(calls >= 2, true);
  }
});

scenario('the re-ask is checked again when it returns: entry gone, screen gone, target changed', async () => {
  const variants = [
    [({ next }) => next.off(), [['danger', 'plugin_action.unavailable']]],
    [({ scope }) => scope.stop(), []],
    [({ env }) => { env.same = false; }, [['danger', 'plugin_action.unavailable']]],
  ];
  for (const [change, expected] of variants) {
    noticeApi.clearOperationNotice();
    const { table, p, ui, env, scope } = await setup();
    const pending = deferred();
    dialog.answer = pending.promise;
    const running = ui.run(NAME, 'a');
    await flush();
    p.off();
    const reAsk = deferred();
    let calls = 0;
    const next = plugin(table, { canRun: () => ((calls += 1) === 1 ? { a: true } : reAsk.promise) });
    await flush();
    pending.resolve(0);
    await flush();
    assert.equal(calls, 2, 'the re-ask is in flight');
    change({ next, scope, env });
    reAsk.resolve({ a: true });
    assert.equal(await running, false);
    assert.equal(next.log.run.length, 0);
    assert.deepEqual(notices(), expected);
    scope.stop();
  }
});

scenario('a re-ask answer for a target that left the view is not taken', async () => {
  const { table, p, ui, scope } = await setup();
  const pending = deferred();
  dialog.answer = pending.promise;
  const running = ui.run(NAME, 'a');
  await flush();
  p.off();
  const reAsk = deferred();
  let calls = 0;
  const next = plugin(table, { canRun: () => ((calls += 1) === 1 ? { a: true } : reAsk.promise) });
  await flush();
  pending.resolve(0);
  await flush();
  assert.equal(calls, 2, 'the re-ask is in flight');
  // 聞き直しの答えが待っている間に、その対象を表示から外す
  ui.setVisible([]);
  await flush();
  reAsk.resolve({ a: true });
  assert.equal(await running, false);
  assert.equal(next.log.run.length, 0, 'the plugin run must not be called');
  assert.deepEqual(notices(), [['danger', 'plugin_action.unavailable']]);
  scope.stop();
});

scenario('a re-ask answer recorded just before the target leaves the view does not run the action', async () => {
  for (const kind of ['setVisible', 'requery']) {
    for (let d = 0; d <= 12; d += 1) {
      noticeApi.clearOperationNotice();
      const { table, p, ui, scope } = await setup();
      let removed = false;
      let ranAfterRemove = false;
      const runProbe = async () => {
        if (removed) ranAfterRemove = true;
        return { ok: true };
      };
      p.state.run = runProbe;
      const pending = deferred();
      dialog.answer = pending.promise;
      const running = ui.run(NAME, 'a');
      await flush();
      p.off();
      const reAsk = deferred();
      let calls = 0;
      const next = plugin(table, { canRun: () => ((calls += 1) === 1 ? { a: true } : reAsk.promise) });
      next.state.run = runProbe;
      await flush();
      pending.resolve(0);
      await flush();
      // queueMicrotask で d 個のマイクロタスクの後に setVisible/requery を呼ぶ
      // （await Promise.resolve() では run の続きより前に走らない）
      const remove = () => {
        removed = true;
        if (kind === 'setVisible') ui.setVisible([]);
        else ui.requery([]);
      };
      const afterMicrotasks = (n, fn) => {
        if (n === 0) { fn(); return; }
        queueMicrotask(() => afterMicrotasks(n - 1, fn));
      };
      afterMicrotasks(d, remove);
      reAsk.resolve({ a: true });
      await running;
      assert.equal(ranAfterRemove, false, kind + ' d=' + d + ': the plugin run must not be called after the target left the view');
      scope.stop();
    }
  }
});

scenario('a press made from inside the target label getter does not start a second run', async () => {
  let ui = null;
  let entered = false;
  let inner = null;
  const mounted = await setup({
    mount: {
      targetLabel: () => {
        if (!entered) {
          entered = true;
          inner = ui.run(NAME, 'a');
        }
        return 'MyAsset';
      },
    },
  });
  ui = mounted.ui;
  dialog.answer = 0;
  const outer = ui.run(NAME, 'a');
  const results = [await outer, await inner];
  assert.equal(dialog.calls.length, 1, 'only one confirmation is shown');
  assert.equal(mounted.p.log.run.length, 1, 'the plugin run is called once');
  assert.equal(results.filter((value) => value === true).length, 1, 'exactly one press runs');
  mounted.scope.stop();
});

scenario('an answer replaced by a newer question never runs the action, whatever it says', async () => {
  const table = makeTable();
  const first = plugin(table, { canRun: () => ({ a: true }) });
  const { ui } = mount(table);
  ui.setVisible(['a']);
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
  // 確かめの出ている間に、同じ宣言で登録し直す。新しい実装の canRun は、1 つずつ手で返せる
  const asked = [];
  const pending = deferred();
  dialog.answer = pending.promise;
  const running = ui.run(NAME, 'a');
  await flush();
  first.off();
  const next = plugin(table, {
    canRun: () => {
      const answer = deferred();
      asked.push(answer);
      return answer.promise;
    },
  });
  await flush();
  assert.equal(asked.length, 1, 'the table notice asks the new entry once');
  pending.resolve(0);
  await flush();
  assert.equal(asked.length, 2, 'the one question before running is in flight');
  // 聞き直しの答えが出る前に、画面の読み直しから新しい聞き方が出る
  ui.requery(['a']);
  await flush();
  assert.equal(asked.length, 3, 'the newer question is asked');
  // 新しいほうに「不可」を先に、古いほう（聞き直し）に「可」を後から
  asked[2].resolve({ a: false });
  await flush();
  asked[1].resolve({ a: true });
  assert.equal(await running, false, 'the answer that was taken over must not run the action');
  assert.equal(next.log.run.length, 0);
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN, 'the newest answer decides the look');
  assert.deepEqual(notices(), [['danger', 'plugin_action.unavailable']]);
  assert.equal(ui.busy.value, false);
  // 待たせたままの聞き方に答えて、題をまたいで残さない
  asked[0].resolve({ a: true });
  asked[3].resolve({ a: true });
  await flush();
});

scenario('an old answer that arrives first does not run the action, and a yes brings the button back', async () => {
  const table = makeTable();
  const first = plugin(table, { canRun: () => ({ a: true }) });
  const { ui } = mount(table);
  ui.setVisible(['a']);
  await flush();
  const asked = [];
  const pending = deferred();
  dialog.answer = pending.promise;
  const running = ui.run(NAME, 'a');
  await flush();
  first.off();
  const next = plugin(table, {
    canRun: () => {
      const answer = deferred();
      asked.push(answer);
      return answer.promise;
    },
  });
  await flush();
  pending.resolve(0);
  await flush();
  assert.equal(asked.length, 2, 'the one question before running is in flight');
  ui.requery(['a']);
  await flush();
  assert.equal(asked.length, 3, 'the newer question is asked');
  // 古いほう（聞き直し）の「可」を先に返す（新しいほうはまだ）
  asked[1].resolve({ a: true });
  assert.equal(await running, false, 'the answer that was taken over must not run the action');
  assert.equal(next.log.run.length, 0);
  assert.deepEqual(notices(), [['danger', 'plugin_action.unavailable']]);
  assert.equal(ui.busy.value, false);
  // 新しいほうの聞き方に「可」を返すと、出し方は押せる形に戻る
  asked[2].resolve({ a: true });
  asked[3].resolve({ a: true });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
  asked[0].resolve({ a: true });
  await flush();
});

scenario('the answer changed during the confirmation: the answer at hand decides, and nothing is asked again', async () => {
  for (const [answer, message] of [
    [{ a: false }, 'plugin_action.unavailable'],
    [{ a: { disabled: { ...REASON } } }, '今は使えません'],
  ]) {
    noticeApi.clearOperationNotice();
    const { p, ui } = await setup();
    const pending = deferred();
    dialog.answer = pending.promise;
    const running = ui.run(NAME, 'a');
    await flush();
    p.state.canRun = () => answer;
    ui.requery();
    await flush();
    const askedBefore = p.log.canRun.length;
    pending.resolve(0);
    assert.equal(await running, false);
    await flush();
    assert.equal(p.log.run.length, 0);
    assert.deepEqual(notices(), [['danger', message]]);
    assert.deepEqual(
      p.log.canRun.slice(askedBefore).map((call) => call.locked),
      [false],
      'after the confirmation the only question is the one after the lock is released',
    );
  }
  // 答えが true のままなら、聞き直さずに実行する
  const { p, ui } = await setup();
  const askedBefore = p.log.canRun.length;
  assert.equal(await ui.run(NAME, 'a'), true);
  await flush();
  assert.deepEqual(p.log.canRun.slice(askedBefore).map((call) => call.locked), [false]);
});

scenario('the screen left during the confirmation: silent', async () => {
  const { p, ui, scope } = await setup();
  const pending = deferred();
  dialog.answer = pending.promise;
  const running = ui.run(NAME, 'a');
  await flush();
  scope.stop();
  pending.resolve(0);
  assert.equal(await running, false);
  assert.equal(p.log.run.length, 0);
  assert.deepEqual(notices(), []);
});

scenario('the screen left during the confirmation: nothing is consulted, asked or told afterwards', async () => {
  for (const variant of ['another target', 'unsaved changes', 're-registered with the same declaration']) {
    noticeApi.clearOperationNotice();
    const { table, p, ui, env, scope } = await setup();
    const pending = deferred();
    dialog.answer = pending.promise;
    const running = ui.run(NAME, 'a');
    await flush();
    let next = null;
    if (variant === 're-registered with the same declaration') {
      p.off();
      next = plugin(table);
      await flush();
    }
    scope.stop();
    const consulted = { same: 0, clean: 0 };
    env.same = () => {
      consulted.same += 1;
      return variant !== 'another target';
    };
    env.clean = () => {
      consulted.clean += 1;
      return variant !== 'unsaved changes';
    };
    const asked = p.log.canRun.length + (next ? next.log.canRun.length : 0);
    pending.resolve(0);
    assert.equal(await running, false, variant);
    await flush();
    assert.deepEqual(notices(), [], `nothing is told after the screen left (${variant})`);
    assert.deepEqual(consulted, { same: 0, clean: 0 }, `the screen is not consulted after it left (${variant})`);
    assert.equal(p.log.canRun.length + (next ? next.log.canRun.length : 0), asked, `nothing is asked after the screen left (${variant})`);
    assert.equal(p.log.run.length + (next ? next.log.run.length : 0), 0, variant);
    assert.equal(ui.busy.value, false, variant);
  }
});

scenario('the screen left while a kept look is asked again: nothing is consulted or told afterwards', async () => {
  for (const reAnswer of [{ a: true }, { a: false }, { a: { disabled: { ...REASON } } }]) {
    const label = JSON.stringify(reAnswer);
    noticeApi.clearOperationNotice();
    const first = await setup({ actions: [quiet()] });
    const { table, ui, env, scope } = first;
    // 同じ宣言で登録し直す。新しい実装の canRun は、表の知らせの聞き方も、押した時の聞き直しも待たせる
    first.p.off();
    const asked = [];
    const next = plugin(table, {
      actions: [quiet()],
      canRun: () => {
        const answer = deferred();
        asked.push(answer);
        return answer.promise;
      },
    });
    await flush();
    assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED, 'shown with the look that was kept');
    const running = ui.run(NAME, 'a');
    await flush();
    assert.equal(asked.length, 2, 'the question before running is in flight');
    scope.stop();
    const consulted = { same: 0, clean: 0 };
    env.same = () => {
      consulted.same += 1;
      return true;
    };
    env.clean = () => {
      consulted.clean += 1;
      return true;
    };
    asked[1].resolve(reAnswer);
    assert.equal(await running, false, label);
    await flush();
    assert.deepEqual(notices(), [], `nothing is told after the screen left (${label})`);
    assert.deepEqual(consulted, { same: 0, clean: 0 }, `the screen is not consulted after it left (${label})`);
    assert.equal(next.log.run.length + first.p.log.run.length, 0, label);
    assert.equal(ui.busy.value, false, label);
    // 待たせたままの最初の聞き方にも答えて、題をまたいで残さない
    asked[0].resolve({ a: true });
    await flush();
  }
});

// --- 読み直しと、画面を離れた後 ---

scenario('a refresh that throws after the screen left is not told', async () => {
  const { ui, env, scope } = await setup();
  const refreshing = deferred();
  env.refresh = () => refreshing.promise;
  const running = ui.run(NAME, 'a');
  await flush();
  assert.deepEqual(env.refreshCalls, ['a']);
  scope.stop();
  refreshing.reject(new Error('reload failed'));
  assert.equal(await running, true);
  assert.deepEqual(notices(), []);
});

scenario('a refresh that throws is told as done but not reloaded', async () => {
  const { ui, env } = await setup();
  env.refresh = async () => {
    throw new Error('reload failed');
  };
  assert.equal(await ui.run(NAME, 'a'), true);
  assert.deepEqual(notices(), [['danger', 'plugin_action.reload_failed{"label":"実行"}']]);
  assert.equal(ui.busy.value, false);
});

scenario('a refresh that keeps unsaved work tells that the run is done but the view was not reloaded', async () => {
  const { p, ui, env } = await setup();
  env.refresh = async () => 'kept';
  const from = p.log.canRun.length;
  assert.equal(await ui.run(NAME, 'a'), true);
  assert.deepEqual(notices(), [['warning', 'plugin_action.done_not_reloaded{"label":"実行"}']]);
  assert.deepEqual(env.refreshCalls, ['a']);
  assert.equal(ui.busy.value, false);
  await flush();
  assert.deepEqual(
    p.log.canRun.slice(from).map((call) => [call.targets, call.locked]),
    [[[{ kind: 'map', uid: 'a' }], false]],
    'the question after the run is asked once, after the lock is released',
  );
});

scenario('older answers are dropped, and an answer for earlier targets is kept while later ones are asked', async () => {
  const table = makeTable();
  const answers = [];
  const p = plugin(table, {
    canRun: () => {
      const answer = deferred();
      answers.push(answer);
      return answer.promise;
    },
  });
  const { ui } = mount(table);
  ui.setVisible(['a']);
  await flush();
  answers[0].resolve({ a: true });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
  ui.requery();
  ui.requery();
  await flush();
  assert.equal(answers.length, 3);
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED, 'the answer at hand stays until the newest one arrives');
  answers[2].resolve({ a: false });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
  answers[1].resolve({ a: true });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN, 'the older answer must not overwrite the newer one');
  // 例外で終わった古い聞き方も、新しい答えを消さない
  ui.requery();
  ui.requery();
  await flush();
  answers[4].resolve({ a: true });
  await flush();
  answers[3].reject(new Error('old'));
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);

  // 足した分を聞いている間に、前の分の答えが届いたら採る
  const other = makeTable();
  const later = [];
  const q = plugin(other, {
    canRun: () => {
      const answer = deferred();
      later.push(answer);
      return answer.promise;
    },
  });
  const second = mount(other);
  second.ui.setVisible(['a']);
  second.ui.setVisible(['a', 'b']);
  await flush();
  assert.deepEqual(q.log.canRun.map((call) => call.targets.map((target) => target.uid)), [['a'], ['b']]);
  later[0].resolve({ a: true });
  await flush();
  assert.deepEqual(second.ui.stateOf(NAME, 'a'), ENABLED);
  later[1].resolve({ b: true });
  await flush();
  assert.deepEqual(second.ui.stateOf(NAME, 'b'), ENABLED);
  assert.equal(p.log.run.length, 0);
});

scenario('the screen left during the run: no refresh and no success notice', async () => {
  const { p, ui, env, scope } = await setup();
  const result = deferred();
  p.state.run = () => result.promise;
  const running = ui.run(NAME, 'a');
  await flush();
  scope.stop();
  result.resolve({ ok: true });
  assert.equal(await running, true);
  assert.deepEqual(env.refreshCalls, []);
  assert.deepEqual(notices(), []);
});

scenario('the screen left during the refresh: no success notice', async () => {
  const { ui, env, scope } = await setup();
  const refreshing = deferred();
  env.refresh = () => refreshing.promise;
  const running = ui.run(NAME, 'a');
  await flush();
  scope.stop();
  refreshing.resolve();
  assert.equal(await running, true);
  assert.deepEqual(notices(), []);
});

scenario('a failure is still told after the screen left', async () => {
  const { p, ui, env, scope } = await setup();
  const result = deferred();
  p.state.run = () => result.promise;
  const running = ui.run(NAME, 'a');
  await flush();
  scope.stop();
  result.resolve({ err: { ja: '離れた後の失敗', en: 'failure after leaving' } });
  assert.equal(await running, false);
  assert.deepEqual(notices(), [['danger', '離れた後の失敗']]);
  assert.deepEqual(env.refreshCalls, []);
});

// --- 登録し直しと、引き継いだ答え ---

/** 同じ宣言で、同じ同期の処理の中で外して登録し直す。新しい実装の canRun は待たせる */
function swapPending(table, before, options = {}) {
  const asked = [];
  before.off();
  const next = plugin(table, {
    canRun: () => {
      const answer = deferred();
      asked.push(answer);
      return answer.promise;
    },
    ...options,
  });
  return { next, asked };
}

scenario('same declaration re-registered in one step: the look is kept until the new answer arrives', async () => {
  const first = await setup({
    visible: ['a', 'b', 'c', 'd'],
    canRun: () => ({ a: true, b: { disabled: { ...REASON } }, c: false }),
  });
  const { table, ui } = first;
  const { next, asked } = swapPending(table, first.p);
  await flush();
  assert.equal(first.p.log.canRun.length, 1, 'the old implementation is not asked again');
  assert.deepEqual(next.log.canRun.map((call) => call.targets.map((target) => target.uid)), [['a', 'b', 'c', 'd']]);
  assert.deepEqual(names(ui), [NAME]);
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
  assert.deepEqual(ui.stateOf(NAME, 'b'), disabledBy('今は使えません'));
  assert.deepEqual(ui.stateOf(NAME, 'c'), HIDDEN);
  assert.deepEqual(ui.stateOf(NAME, 'd'), HIDDEN);
  asked[0].resolve({ a: false, b: true, c: true });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
  assert.deepEqual(ui.stateOf(NAME, 'b'), ENABLED);
  assert.deepEqual(ui.stateOf(NAME, 'c'), ENABLED);
});

scenario('a kept look ends when the new question fails, times out or is malformed', async () => {
  for (const settle of [
    (answer) => answer.reject(new Error('boom')),
    (answer) => answer.resolve({ a: 'text' }),
    () => sleep(120),
  ]) {
    const first = await setup({ visible: ['a', 'b'], canRun: () => ({ a: true, b: { disabled: { ...REASON } } }) });
    const { asked } = swapPending(first.table, first.p);
    await flush();
    assert.deepEqual(first.ui.stateOf(NAME, 'a'), ENABLED);
    await settle(asked[0]);
    await flush();
    assert.deepEqual(first.ui.stateOf(NAME, 'a'), HIDDEN);
    assert.deepEqual(first.ui.stateOf(NAME, 'b'), HIDDEN);
  }
});

scenario('an answer asked of the old entry never becomes the answer of the new entry', async () => {
  const table = makeTable();
  const oldAnswers = [];
  const first = plugin(table, {
    canRun: () => {
      const answer = deferred();
      oldAnswers.push(answer);
      return answer.promise;
    },
  });
  const { ui } = mount(table);
  ui.setVisible(['a', 'b']);
  await flush();
  oldAnswers[0].resolve({ a: true, b: { disabled: { ...REASON } } });
  await flush();
  ui.requery();
  await flush();
  assert.equal(oldAnswers.length, 2);
  const { asked } = swapPending(table, first);
  await flush();
  oldAnswers[1].resolve({ a: false, b: true });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED, 'the late answer of the old entry changes nothing');
  assert.deepEqual(ui.stateOf(NAME, 'b'), disabledBy('今は使えません'));
  asked[0].resolve({ a: true, b: false });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
  assert.deepEqual(ui.stateOf(NAME, 'b'), HIDDEN);
});

scenario('a replacement that is not the same declaration starts hidden', async () => {
  // 宣言が違う・version が違う
  for (const options of [
    { actions: [action({ title: { ja: '別の名前', en: 'Other' } })] },
    { manifest: { version: '2.0.0' } },
  ]) {
    const first = await setup();
    const { asked } = swapPending(first.table, first.p, options);
    await flush();
    assert.deepEqual(first.ui.stateOf(NAME, 'a'), HIDDEN);
    asked[0].resolve({ a: true });
    await flush();
    assert.deepEqual(first.ui.stateOf(NAME, 'a'), ENABLED);
  }
  // 外した知らせの後に、別の処理で登録した
  const apart = await setup();
  apart.p.off();
  await flush();
  assert.deepEqual(names(apart.ui), []);
  const later = swapPending(apart.table, { off() {} });
  await flush();
  assert.deepEqual(apart.ui.stateOf(NAME, 'a'), HIDDEN);
  later.asked[0].resolve({ a: true });
  await flush();
  assert.deepEqual(apart.ui.stateOf(NAME, 'a'), ENABLED);
  // 前の項目に、その対象の答えがまだ無かった
  const table = makeTable();
  const unanswered = plugin(table, { canRun: () => new Promise(() => {}) });
  const { ui } = mount(table);
  ui.setVisible(['a']);
  await flush();
  const swapped = swapPending(table, unanswered);
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
  swapped.asked[0].resolve({ a: true });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
});

scenario('a kept look is not passed on a second time', async () => {
  const first = await setup();
  const second = swapPending(first.table, first.p);
  await flush();
  assert.deepEqual(first.ui.stateOf(NAME, 'a'), ENABLED);
  const third = swapPending(first.table, second.next);
  await flush();
  assert.deepEqual(first.ui.stateOf(NAME, 'a'), HIDDEN, 'only an own answer is carried over');
  second.asked[0].resolve({ a: true });
  await flush();
  assert.deepEqual(first.ui.stateOf(NAME, 'a'), HIDDEN);
  third.asked[0].resolve({ a: true });
  await flush();
  assert.deepEqual(first.ui.stateOf(NAME, 'a'), ENABLED);
});

scenario('pressing an action shown with a kept look asks the new entry before running', async () => {
  const never = new Promise(() => {});
  const variants = [
    [() => ({ a: true }), true, [['success', DONE]]],
    [() => ({ a: false }), false, [['danger', 'plugin_action.unavailable']]],
    [() => ({ a: { disabled: { ...REASON } } }), false, [['danger', '今は使えません']]],
    [() => { throw new Error('boom'); }, false, [['danger', 'plugin_action.unavailable']]],
    [() => never, false, [['danger', 'plugin_action.unavailable']]],
  ];
  for (const declaration of [action(), quiet()]) {
    for (const [reAnswer, ran, expected] of variants) {
      noticeApi.clearOperationNotice();
      dialog.calls = [];
      const first = await setup({ actions: [declaration] });
      const { table, ui } = first;
      first.p.off();
      const waiting = deferred();
      const order = [];
      let calls = 0;
      const next = plugin(table, {
        actions: [declaration],
        canRun: (targets) => {
          order.push(`canRun:${targets.map((target) => target.uid).join(',')}`);
          return (calls += 1) === 1 ? waiting.promise : reAnswer();
        },
        run: async () => {
          order.push('run');
          return { ok: true };
        },
      });
      await flush();
      assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED, 'shown with the look that was kept');
      assert.equal(await ui.run(NAME, 'a'), ran);
      assert.equal(dialog.calls.length, declaration.confirm ? 1 : 0);
      assert.deepEqual(order.slice(0, ran ? 3 : 2), ran ? ['canRun:a', 'canRun:a', 'run'] : ['canRun:a', 'canRun:a']);
      assert.deepEqual(next.log.canRun[1].targets, [{ kind: 'map', uid: 'a' }]);
      assert.equal(next.log.canRun[1].locked, true);
      assert.equal(next.log.run.length, ran ? 1 : 0);
      assert.equal(first.p.log.run.length, 0);
      assert.deepEqual(notices(), expected);
      if (ran) {
        // 待たせていた全件の答えが後から届いても、新しい聞き方の答えのまま
        await flush();
        waiting.resolve({ a: false });
        await flush();
        assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
      }
    }
  }
});

// --- 出し方の優先・canRun の失敗・聞き方 ---

scenario('one reason only: the plugin reason wins over unsaved changes; requireClean false ignores them', async () => {
  const table = makeTable();
  const p = plugin(table, {
    actions: [quiet(), quiet({ id: 'free', title: { ja: '自由', en: 'Free' }, requireClean: false, refreshAfter: 'none' })],
    canRun: () => ({ a: true, b: { disabled: { ...REASON } } }),
  });
  const { ui, env } = mount(table);
  ui.setVisible(['a', 'b']);
  await flush();
  env.clean = false;
  assert.deepEqual(ui.stateOf(NAME, 'a'), disabledBy('plugin_action.save_first'));
  assert.deepEqual(ui.stateOf(NAME, 'b'), disabledBy('今は使えません'));
  assert.deepEqual(ui.stateOf('@example/alpha/free', 'a'), ENABLED);
  assert.deepEqual(ui.stateOf('@example/alpha/free', 'b'), disabledBy('今は使えません'));
  assert.equal(await ui.run('@example/alpha/free', 'a'), true);
  assert.deepEqual(p.log.run.map((call) => call.action), ['free']);
  assert.deepEqual(env.refreshCalls, []);
  assert.deepEqual(notices(), [['success', 'plugin_action.done{"label":"自由"}']]);
  // 対象ごとに見る
  env.clean = (uid) => uid !== 'a';
  assert.deepEqual(ui.stateOf(NAME, 'a'), disabledBy('plugin_action.save_first'));
  env.clean = true;
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
});

scenario('a canRun that throws, rejects, times out or answers in a wrong shape hides its whole batch only', async () => {
  const failures = [
    () => { throw new Error('boom'); },
    () => Promise.reject(new Error('boom')),
    () => new Promise(() => {}),
    () => [],
    () => null,
    () => 'text',
    () => ({ a: true, b: 'text' }),
    () => ({ a: true, b: { disabled: 3 } }),
    () => ({ a: true, b: { disabled: '' } }),
    () => ({ a: true, b: 1 }),
    () => ({ a: true, b: null }),
    () => () => ({ a: true }),
    () => undefined,
  ];
  for (const failing of failures) {
    const table = makeTable();
    const alpha = plugin(table, { actions: [quiet()], canRun: () => ({ a: true, b: true }) });
    const beta = plugin(table, { id: '@example/beta', actions: [quiet()], canRun: () => ({ a: true, b: true }) });
    const { ui } = mount(table);
    ui.setVisible(['a', 'b']);
    await flush();
    assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
    // 聞き直しが失敗したら、その回の全件が出ない（前の答えも残さない）
    alpha.state.canRun = failing;
    ui.requery();
    await sleep(100);
    assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
    assert.deepEqual(ui.stateOf(NAME, 'b'), HIDDEN);
    assert.deepEqual(ui.stateOf('@example/beta/go', 'a'), ENABLED, 'the other action keeps its answer');
    assert.deepEqual(ui.stateOf('@example/beta/go', 'b'), ENABLED);
    assert.equal(beta.log.canRun.length, 2);
  }
  // 時間切れの後に届いた答えは採らない
  const { p, ui } = await setup();
  const late = deferred();
  p.state.canRun = () => late.promise;
  ui.requery();
  await sleep(100);
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
  late.resolve({ a: true });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
});

scenario('more targets ask only the added ones, fewer targets ask nothing, requery asks all', async () => {
  const { p, ui } = await setup({ canRun: (targets) => Object.fromEntries(targets.map((target) => [target.uid, true])) });
  const asked = () => p.log.canRun.map((call) => call.targets.map((target) => target.uid));
  ui.setVisible(['a', 'b']);
  await flush();
  assert.deepEqual(asked(), [['a'], ['b']]);
  ui.setVisible(['b']);
  await flush();
  assert.deepEqual(asked(), [['a'], ['b']]);
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN, 'the answer of a target that left is dropped');
  assert.deepEqual(ui.stateOf(NAME, 'b'), ENABLED);
  ui.setVisible(['a', 'b']);
  await flush();
  assert.deepEqual(asked(), [['a'], ['b'], ['a']]);
  ui.requery();
  await flush();
  assert.deepEqual(asked().at(-1), ['a', 'b']);
  ui.requery(['c', 'b']);
  await flush();
  assert.deepEqual(asked().at(-1), ['c', 'b']);
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
  assert.deepEqual(ui.stateOf(NAME, 'c'), ENABLED);
});

scenario('an answer for a target that left the view is not written, and the target is asked again when it returns', async () => {
  const table = makeTable();
  const answers = [];
  plugin(table, {
    canRun: () => {
      const answer = deferred();
      answers.push(answer);
      return answer.promise;
    },
  });
  const { ui } = mount(table);
  ui.setVisible(['a']);
  await flush();
  ui.setVisible([]);
  answers[0].resolve({ a: true });
  await flush();
  ui.setVisible(['a']);
  await flush();
  assert.equal(answers.length, 2, 'the returning target is asked again');
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN, 'hidden until the new answer arrives');
  answers[1].resolve({ a: true });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
});

// --- 表の知らせ・並び・置き場 ---

scenario('a table notice asks only the entry that became active, without window or document listeners', async () => {
  assert.equal(typeof globalThis.document, 'undefined');
  assert.equal(globalThis.window.addEventListener, undefined);
  const { table, p, ui } = await setup({ actions: [quiet()] });
  assert.equal(p.log.canRun.length, 1);
  const beta = plugin(table, { id: '@example/beta', actions: [quiet()] });
  await flush();
  assert.deepEqual(names(ui), [NAME, '@example/beta/go']);
  assert.equal(beta.log.canRun.length, 1);
  assert.equal(p.log.canRun.length, 1, 'an unrelated arrival does not ask the others again');
  assert.deepEqual(ui.stateOf('@example/beta/go', 'a'), ENABLED);
  beta.off();
  await flush();
  assert.deepEqual(names(ui), [NAME]);
  assert.deepEqual(ui.stateOf('@example/beta/go', 'a'), HIDDEN);
  assert.equal(p.log.canRun.length, 1, 'an unrelated departure does not ask the others again');

  // blocked になった項目の操作と答えも消える
  let verdict = { allowed: true };
  table.registry.setEntitlementVerifier({ verify: async () => verdict });
  const paid = plugin(table, {
    id: '@example/paid',
    actions: [quiet()],
    manifest: { entitlement: { productId: 'example-product', requiredEntitlement: 'example-feature' } },
  });
  await flush();
  assert.deepEqual(names(ui), [NAME, '@example/paid/go']);
  assert.deepEqual(ui.stateOf('@example/paid/go', 'a'), ENABLED);
  assert.equal(paid.log.canRun.length, 1);
  table.registry.setEntitlementVerifier(null);
  await flush();
  assert.deepEqual(names(ui), [NAME]);
  assert.deepEqual(ui.stateOf('@example/paid/go', 'a'), HIDDEN);
  assert.equal(p.log.canRun.length, 1);
  void verdict;
});

scenario('actions are ordered by plugin id, then by declaration order, whatever the registration order', async () => {
  const two = [quiet({ id: 'zeta', title: 'Zeta' }), quiet({ id: 'alpha', title: 'Alpha' })];
  for (const order of [['@example/beta', '@example/Alpha'], ['@example/Alpha', '@example/beta']]) {
    const table = makeTable();
    for (const id of order) plugin(table, { id, actions: id === '@example/Alpha' ? two : [quiet()] });
    const { ui } = mount(table);
    await flush();
    assert.deepEqual(names(ui), ['@example/alpha/zeta', '@example/alpha/alpha', '@example/beta/go'], 'the plugin id is folded to lower case');
    assert.deepEqual(ui.actions.value.map((item) => item.title), ['Zeta', 'Alpha', '実行']);
  }
});

scenario('an action shows only at the places it declares, and the target kind follows the place', async () => {
  const table = makeTable();
  const p = plugin(table, {
    actions: [
      quiet({ id: 'header-only', title: 'Header', places: ['mapEdit.header'] }),
      quiet({ id: 'both', title: 'Both', places: ['mapEdit.header', 'assetList.row'] }),
      quiet({ id: 'elsewhere', title: 'Elsewhere', places: ['some.other.place'] }),
      quiet({ id: 'reserved', title: 'Reserved', places: ['mapList.row'] }),
    ],
    canRun: (targets) => Object.fromEntries(targets.map((target) => [target.uid, true])),
  });
  const header = mount(table);
  const rows = mount(table, { place: 'assetList.row', targetKind: 'asset' });
  header.ui.setVisible(['m']);
  rows.ui.setVisible(['x']);
  await flush();
  assert.deepEqual(names(header.ui), ['@example/alpha/header-only', '@example/alpha/both']);
  assert.deepEqual(names(rows.ui), ['@example/alpha/both']);
  const both = p.log.canRun.filter((call) => call.action === 'both').map((call) => call.targets);
  assert.deepEqual(both.sort((x, y) => (x[0].kind < y[0].kind ? -1 : 1)), [[{ kind: 'asset', uid: 'x' }], [{ kind: 'map', uid: 'm' }]]);
  assert.equal(await rows.ui.run('@example/alpha/both', 'x'), true);
  assert.deepEqual(p.log.run[0].args.targets, [{ kind: 'asset', uid: 'x' }]);
  assert.deepEqual(rows.env.refreshCalls, ['x']);
  assert.deepEqual(header.env.refreshCalls, []);
});

scenario('the app list header place asks and runs with the one fixed target, and leaks nowhere else', async () => {
  const table = makeTable();
  const p = plugin(table, {
    actions: [
      quiet({ id: 'import', title: 'Import', places: ['appList.header'] }),
      quiet({ id: 'header-only', title: 'Header', places: ['mapEdit.header'] }),
      quiet({ id: 'rows', title: 'Rows', places: ['assetList.row', 'mapList.row'] }),
    ],
    canRun: (targets) => Object.fromEntries(targets.map((target) => [target.uid, true])),
  });
  const list = mount(table, { place: 'appList.header', targetKind: 'appList' });
  const header = mount(table);
  list.ui.setVisible(['appList']);
  header.ui.setVisible(['m']);
  await flush();
  assert.deepEqual(names(list.ui), ['@example/alpha/import']);
  assert.deepEqual(names(header.ui), ['@example/alpha/header-only']);
  assert.deepEqual(list.ui.stateOf('@example/alpha/import', 'appList'), ENABLED);
  const asked = p.log.canRun.filter((call) => call.action === 'import').map((call) => call.targets);
  assert.deepEqual(asked, [[{ kind: 'appList', uid: 'appList' }]]);
  assert.equal(await list.ui.run('@example/alpha/import', 'appList'), true);
  assert.deepEqual(p.log.run[0].args.targets, [{ kind: 'appList', uid: 'appList' }]);
  assert.deepEqual(list.env.refreshCalls, ['appList']);
  assert.deepEqual(header.env.refreshCalls, []);
  // 前に出した 3 つの置き場は、この置き場の宣言を拾わない
  for (const place of ['mapEdit.header', 'assetList.row', 'mapList.row']) {
    const other = mount(table, { place, targetKind: place === 'assetList.row' ? 'asset' : 'map' });
    other.ui.setVisible(['x']);
    await flush();
    assert.ok(!names(other.ui).includes('@example/alpha/import'), `${place} does not show the app list action`);
  }
});

scenario('texts follow the language at the time of each call', async () => {
  const { p, ui } = await setup({ canRun: () => ({ a: true, b: { disabled: { ...REASON } } }), visible: ['a', 'b'] });
  p.state.run = async () => ({ err: { ja: 'だめでした', en: 'It failed' } });
  A.i18next.language = 'en';
  assert.deepEqual(ui.actions.value, [{ name: NAME, title: 'Run' }]);
  assert.deepEqual(ui.stateOf(NAME, 'b'), disabledBy('Not now'));
  assert.equal(await ui.run(NAME, 'a'), false);
  assert.equal(dialog.calls[0].message, 'Run it?');
  assert.deepEqual(dialog.calls[0].buttons, ['Run', 'common.cancel']);
  assert.equal(p.log.run[0].args.locale, 'en');
  assert.deepEqual(notices(), [['danger', 'It failed']]);
  // 無い言語は、文言の選び方の決まりに従う（地域つきは言語へ、無ければ ja）
  A.i18next.language = 'en-US';
  assert.deepEqual(ui.actions.value, [{ name: NAME, title: 'Run' }]);
  A.i18next.language = 'fr';
  assert.deepEqual(ui.actions.value, [{ name: NAME, title: '実行' }]);
});

// --- 実行の途中の解除・進み具合・結果の形 ---

scenario('a run in flight is finished normally after its entry is removed or blocked', async () => {
  // 外れた
  const removed = await setup({ actions: [quiet()] });
  const result = deferred();
  let invocationId = '';
  removed.p.state.run = (args) => {
    invocationId = args.invocationId;
    return result.promise;
  };
  const running = removed.ui.run(NAME, 'a');
  await flush();
  removed.p.off();
  await flush();
  assert.deepEqual(names(removed.ui), []);
  removed.table.registry.host.reportProgress(invocationId, { message: 'still working' });
  assert.equal(removed.ui.progress.value.message, 'still working');
  assert.equal(removed.ui.running.value, true);
  result.resolve({ ok: true });
  assert.equal(await running, true);
  assert.deepEqual(removed.env.refreshCalls, ['a']);
  assert.deepEqual(notices(), [['success', DONE]]);

  // blocked になった
  noticeApi.clearOperationNotice();
  const table = makeTable();
  table.registry.setEntitlementVerifier({ verify: async () => ({ allowed: true }) });
  const paid = plugin(table, {
    actions: [quiet()],
    manifest: { entitlement: { productId: 'example-product', requiredEntitlement: 'example-feature' } },
  });
  const { ui, env } = mount(table);
  ui.setVisible(['a']);
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
  const second = deferred();
  paid.state.run = () => second.promise;
  const blockedRun = ui.run(NAME, 'a');
  await flush();
  table.registry.setEntitlementVerifier(null);
  await flush();
  assert.deepEqual(names(ui), []);
  second.resolve({ ok: true });
  assert.equal(await blockedRun, true);
  assert.deepEqual(env.refreshCalls, ['a']);
  assert.deepEqual(notices(), [['success', DONE]]);
});

scenario('progress: localized text, percent or none, malformed text is empty, long text is cut', async () => {
  const { table, p, ui } = await setup({ actions: [quiet()] });
  const result = deferred();
  let id = '';
  p.state.run = (args) => {
    id = args.invocationId;
    return result.promise;
  };
  const running = ui.run(NAME, 'a');
  await flush();
  const report = (progress) => table.registry.host.reportProgress(id, progress);
  report({ message: { ja: '半分', en: 'Half' } });
  assert.deepEqual(ui.progress.value, { message: '半分', percent: null });
  report({ message: 'forty', percent: 40 });
  assert.deepEqual(ui.progress.value, { message: 'forty', percent: 40 });
  report({ message: 'over', percent: 150 });
  assert.deepEqual(ui.progress.value, { message: 'over', percent: 100 });
  report({ message: 'under', percent: -5 });
  assert.deepEqual(ui.progress.value, { message: 'under', percent: 0 });
  report({ message: 'not a number', percent: 'x' });
  assert.deepEqual(ui.progress.value, { message: 'not a number', percent: null });
  for (const message of [3, null, '', '   ', { ja: '　' }, [], undefined]) {
    report({ message });
    assert.equal(ui.progress.value.message, '', `a malformed text (${JSON.stringify(message)}) shows nothing`);
  }
  report({ message: 'x'.repeat(600) });
  assert.equal(Array.from(ui.progress.value.message).length, 501);
  assert.equal(ui.progress.value.message.endsWith('…'), true);
  result.resolve({ ok: true });
  assert.equal(await running, true);
  report({ message: 'after the end' });
  assert.deepEqual(ui.progress.value, { message: '', percent: null });
  assert.equal(ui.running.value, false);
});

scenario('only { ok: true } is a success; other results are told as a failure', async () => {
  const { p, ui, env } = await setup({ actions: [quiet()] });
  for (const result of [{ ok: 'yes' }, { ok: 1 }, {}, null, [], 'ok', { err: '' }, { err: '   ' }, { err: { ja: '　' } }, { err: 3 }, { err: null }]) {
    noticeApi.clearOperationNotice();
    p.state.run = async () => result;
    assert.equal(await ui.run(NAME, 'a'), false, JSON.stringify(result));
    assert.deepEqual(notices(), [['danger', 'plugin_action.failed']], JSON.stringify(result));
  }
  noticeApi.clearOperationNotice();
  p.state.run = async () => ({ err: { ja: '日本語の失敗', en: 'English failure' } });
  assert.equal(await ui.run(NAME, 'a'), false);
  assert.deepEqual(notices(), [['danger', '日本語の失敗']]);
  assert.deepEqual(env.refreshCalls, []);
  noticeApi.clearOperationNotice();
  p.state.run = async () => ({ ok: true, err: 'ignored' });
  assert.equal(await ui.run(NAME, 'a'), true);
});

scenario('after a run the same target is asked once more, of the entry that is active then', async () => {
  const { table, p, ui, scope } = await setup({ actions: [quiet()], visible: ['a', 'b'], canRun: () => ({ a: true, b: true }) });
  const tail = (log, from) => log.canRun.slice(from).map((call) => [call.targets.map((target) => target.uid), call.locked]);
  let from = p.log.canRun.length;
  assert.equal(await ui.run(NAME, 'a'), true);
  await flush();
  assert.deepEqual(tail(p.log, from), [[['a'], false]]);
  from = p.log.canRun.length;
  p.state.run = async () => ({ err: 'no' });
  assert.equal(await ui.run(NAME, 'a'), false);
  await flush();
  assert.deepEqual(tail(p.log, from), [[['a'], false]]);
  // 実行の途中で登録し直されていれば、新しい項目に聞く
  const result = deferred();
  p.state.run = () => result.promise;
  const running = ui.run(NAME, 'a');
  await flush();
  from = p.log.canRun.length;
  p.off();
  const next = plugin(table, { actions: [quiet()], canRun: () => ({ a: true, b: true }) });
  await flush();
  assert.deepEqual(tail(next.log, 0), [[['a', 'b'], true]]);
  result.resolve({ ok: true });
  assert.equal(await running, true);
  await flush();
  assert.deepEqual(tail(next.log, 1), [[['a'], false]]);
  assert.deepEqual(tail(p.log, from), []);
  // 画面が外れていれば聞かない
  const last = deferred();
  next.state.run = () => last.promise;
  const leaving = ui.run(NAME, 'a');
  await flush();
  from = next.log.canRun.length;
  scope.stop();
  last.resolve({ err: 'no' });
  assert.equal(await leaving, false);
  await flush();
  assert.deepEqual(tail(next.log, from), []);
});

scenario('the confirmation: none when not declared; warning only when destructive', async () => {
  const without = await setup({ actions: [quiet()] });
  assert.equal(await without.ui.run(NAME, 'a'), true);
  assert.equal(dialog.calls.length, 0);
  // 確かめが無くても、見直しは通る
  without.env.same = false;
  noticeApi.clearOperationNotice();
  assert.equal(await without.ui.run(NAME, 'a'), false);
  assert.deepEqual(notices(), [['danger', 'plugin_action.unavailable']]);

  for (const [confirm, type] of [
    [{ message: { ja: '実行しますか', en: 'Run it?' }, destructive: true }, 'warning'],
    [{ message: { ja: '実行しますか', en: 'Run it?' }, destructive: false }, 'question'],
    [{ message: { ja: '実行しますか', en: 'Run it?' } }, 'question'],
  ]) {
    dialog.calls = [];
    const { ui } = await setup({ actions: [action({ confirm })] });
    assert.equal(await ui.run(NAME, 'a'), true);
    assert.deepEqual(dialog.calls, [
      { type, buttons: ['実行', 'common.cancel'], defaultId: 1, cancelId: 1, message: '実行しますか' },
    ]);
  }
});

scenario('refreshAfter none tells success without a refresh', async () => {
  const { ui, env } = await setup({ actions: [quiet({ refreshAfter: 'none' })] });
  assert.equal(await ui.run(NAME, 'a'), true);
  assert.deepEqual(env.refreshCalls, []);
  assert.deepEqual(notices(), [['success', DONE]]);
});

scenario('run gets a fresh invocation id, one target and the locale; changing them changes nothing on the host', async () => {
  const { p, ui, env } = await setup({ actions: [quiet()] });
  const received = [];
  p.state.run = async (args) => {
    received.push(structuredClone(args));
    args.targets[0].uid = 'changed';
    args.targets.push({ kind: 'map', uid: 'extra' });
    args.locale = 'xx';
    args.invocationId = 'changed';
    return { ok: true };
  };
  const from = p.log.canRun.length;
  assert.equal(await ui.run(NAME, 'a'), true);
  assert.equal(await ui.run(NAME, 'a'), true);
  await flush();
  assert.equal(received.length, 2);
  for (const args of received) {
    assert.deepEqual(Object.keys(args).sort(), ['invocationId', 'locale', 'targets']);
    assert.match(args.invocationId, UUID);
    assert.deepEqual(args.targets, [{ kind: 'map', uid: 'a' }]);
    assert.equal(args.locale, 'ja');
  }
  assert.notEqual(received[0].invocationId, received[1].invocationId);
  assert.deepEqual(env.refreshCalls, ['a', 'a']);
  assert.deepEqual(p.log.canRun.slice(from).map((call) => call.targets), [[{ kind: 'map', uid: 'a' }], [{ kind: 'map', uid: 'a' }]]);
  // canRun が受け取った配列を書き換えても、答えの書き先は変わらない
  p.state.canRun = (targets) => {
    targets[0].uid = 'changed';
    return { a: false, changed: true };
  };
  ui.requery();
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
  assert.deepEqual(ui.stateOf(NAME, 'changed'), HIDDEN);
});

// --- 応答が無い実行・窓のロック・後始末 ---

const SLOW = { unresponsiveMs: 80 };

/** 答えない実行を始める。待たせている run を終わらせる手綱と、その実行の番号を返す */
async function startHanging(ui, p, uid = 'a', name = NAME) {
  const result = deferred();
  const handle = { result, invocationId: '' };
  p.state.run = (args) => {
    handle.invocationId = args.invocationId;
    return result.promise;
  };
  handle.running = ui.run(name, uid);
  handle.settled = false;
  handle.running.then(() => {
    handle.settled = true;
  });
  await flush();
  return handle;
}

scenario('no progress and no answer for the limit shows Close; progress restarts the count and hides it again', async () => {
  const { table, p, ui } = await setup({ actions: [quiet()], limits: SLOW });
  const hanging = await startHanging(ui, p);
  assert.equal(ui.unresponsive.value, false);
  await ui.closeUnresponsive();
  assert.equal(ui.running.value, true, 'Close does nothing before the run is unresponsive');
  assert.deepEqual(notices(), []);
  await sleep(50);
  table.registry.host.reportProgress(hanging.invocationId, { message: 'alive' });
  await sleep(50);
  assert.equal(ui.unresponsive.value, false, 'progress restarts the count');
  await sleep(80);
  assert.equal(ui.unresponsive.value, true);
  assert.equal(ui.running.value, true);
  table.registry.host.reportProgress(hanging.invocationId, { message: 'alive again' });
  assert.equal(ui.unresponsive.value, false, 'progress hides Close again');
  await sleep(120);
  assert.equal(ui.unresponsive.value, true);
  hanging.result.resolve({ ok: true });
  assert.equal(await hanging.running, true, 'an answer before Close is pressed is a normal answer');
  assert.equal(ui.unresponsive.value, false);
});

scenario('Close tells that the result is unknown, refreshes, releases the lock, and drops what arrives later', async () => {
  const { table, p, ui, env } = await setup({ actions: [quiet()], limits: SLOW });
  const hanging = await startHanging(ui, p);
  await sleep(130);
  assert.equal(ui.unresponsive.value, true);
  const refreshing = deferred();
  env.refresh = () => refreshing.promise;
  const from = p.log.canRun.length;
  const closing = ui.closeUnresponsive();
  await flush();
  assert.equal(ui.running.value, false);
  assert.deepEqual(notices(), [['warning', UNKNOWN]]);
  assert.deepEqual(env.refreshCalls, ['a']);
  assert.equal(ui.busy.value, true, 'the lock is held while the refresh runs');
  assert.equal(hanging.settled, false, 'run settles when the clean-up is done');
  refreshing.resolve();
  await closing;
  await flush();
  assert.equal(hanging.settled, true);
  assert.equal(await hanging.running, false);
  assert.equal(ui.busy.value, false);
  assert.deepEqual(p.log.canRun.slice(from).map((call) => [call.targets, call.locked]), [[[{ kind: 'map', uid: 'a' }], false]]);
  // 後から届いた進み具合と答えは捨てる
  table.registry.host.reportProgress(hanging.invocationId, { message: 'late' });
  hanging.result.resolve({ ok: true });
  await flush();
  assert.deepEqual(notices(), [['warning', UNKNOWN]]);
  assert.deepEqual(env.refreshCalls, ['a']);
  assert.deepEqual(ui.progress.value, { message: '', percent: null });
  assert.equal(ui.running.value, false);
  assert.equal(p.log.canRun.length, from + 1);
});

scenario('Close with refreshAfter none does not refresh; a refresh that throws keeps the unknown-result notice', async () => {
  const none = await setup({ actions: [quiet({ refreshAfter: 'none' })], limits: SLOW });
  const first = await startHanging(none.ui, none.p);
  await sleep(130);
  await none.ui.closeUnresponsive();
  assert.equal(await first.running, false);
  assert.deepEqual(none.env.refreshCalls, []);
  assert.deepEqual(notices(), [['warning', UNKNOWN]]);
  assert.equal(none.ui.busy.value, false);

  noticeApi.clearOperationNotice();
  const failing = await setup({ actions: [quiet()], limits: SLOW });
  const second = await startHanging(failing.ui, failing.p);
  await sleep(130);
  failing.env.refresh = async () => {
    throw new Error('reload failed');
  };
  await failing.ui.closeUnresponsive();
  assert.equal(await second.running, false);
  assert.deepEqual(notices(), [['warning', UNKNOWN]]);
  assert.equal(failing.ui.busy.value, false);
  // 遅い答えが失敗でも、失敗の知らせを出さない
  second.result.resolve({ err: 'late failure' });
  await flush();
  assert.deepEqual(notices(), [['warning', UNKNOWN]]);
});

scenario('Close after a refresh that keeps unsaved work tells only that the result is unknown', async () => {
  const { p, ui, env } = await setup({ actions: [quiet()], limits: SLOW });
  const hanging = await startHanging(ui, p);
  await sleep(130);
  assert.equal(ui.unresponsive.value, true);
  env.refresh = async () => 'kept';
  await ui.closeUnresponsive();
  assert.equal(await hanging.running, false);
  assert.deepEqual(notices(), [['warning', UNKNOWN]]);
  assert.deepEqual(env.refreshCalls, ['a']);
  assert.equal(ui.busy.value, false);
});

scenario('a run that never answers after the screen left gives the lock back by itself', async () => {
  const table = makeTable(SLOW);
  const p = plugin(table, { actions: [quiet({ places: ['mapEdit.header', 'assetList.row'] })], canRun: () => ({ a: true, x: true }) });
  const header = mount(table, { limits: SLOW });
  const rows = mount(table, { place: 'assetList.row', targetKind: 'asset', limits: SLOW });
  header.ui.setVisible(['a']);
  rows.ui.setVisible(['x']);
  await flush();
  const hanging = await startHanging(header.ui, p);
  assert.equal(rows.ui.busy.value, true, 'a run at one place locks the other place');
  header.scope.stop();
  await sleep(40);
  table.registry.host.reportProgress(hanging.invocationId, { message: 'alive' });
  await sleep(60);
  assert.equal(rows.ui.busy.value, true, 'progress restarts the count after the screen left');
  assert.deepEqual(notices(), []);
  await sleep(80);
  assert.equal(rows.ui.busy.value, false);
  assert.equal(await hanging.running, false);
  assert.deepEqual(notices(), [['warning', UNKNOWN]]);
  assert.deepEqual(header.env.refreshCalls, []);
  hanging.result.resolve({ err: 'late failure' });
  await flush();
  assert.deepEqual(notices(), [['warning', UNKNOWN]]);

  // 無応答の時間の前に答えが届けば、ふだんどおり（失敗は離れた後でも知らせる）
  noticeApi.clearOperationNotice();
  const again = mount(table, { limits: SLOW });
  again.ui.setVisible(['a']);
  await flush();
  const answered = await startHanging(again.ui, p);
  again.scope.stop();
  await sleep(30);
  answered.result.resolve({ err: 'failed in time' });
  assert.equal(await answered.running, false);
  assert.deepEqual(notices(), [['danger', 'failed in time']]);
  assert.equal(rows.ui.busy.value, false);
  await sleep(120);
  assert.deepEqual(notices(), [['danger', 'failed in time']], 'the timer of a finished run does nothing');
});

scenario('leaving the screen after Close appeared cleans up at once; leaving before does nothing yet', async () => {
  const table = makeTable(SLOW);
  const p = plugin(table, { actions: [quiet({ places: ['mapEdit.header', 'assetList.row'] })], canRun: () => ({ a: true, x: true }) });
  const header = mount(table, { limits: SLOW });
  const rows = mount(table, { place: 'assetList.row', targetKind: 'asset', limits: SLOW });
  header.ui.setVisible(['a']);
  rows.ui.setVisible(['x']);
  await flush();
  const hanging = await startHanging(header.ui, p);
  await sleep(130);
  assert.equal(header.ui.unresponsive.value, true);
  const from = p.log.canRun.length;
  header.scope.stop();
  assert.equal(rows.ui.busy.value, false, 'the lock is released in the same step');
  assert.deepEqual(notices(), [['warning', UNKNOWN]]);
  assert.deepEqual(header.env.refreshCalls, []);
  assert.equal(await hanging.running, false);
  table.registry.host.reportProgress(hanging.invocationId, { message: 'late' });
  hanging.result.resolve({ ok: true });
  await flush();
  assert.deepEqual(notices(), [['warning', UNKNOWN]]);
  assert.deepEqual(header.env.refreshCalls, []);
  assert.equal(p.log.canRun.length, from, 'nothing is asked after the screen left');

  // 「閉じる」が出る前に離れたときは、その場では何も起きない
  noticeApi.clearOperationNotice();
  const early = mount(table, { limits: SLOW });
  early.ui.setVisible(['a']);
  await flush();
  const second = await startHanging(early.ui, p);
  early.scope.stop();
  assert.equal(rows.ui.busy.value, true);
  assert.deepEqual(notices(), []);
  await sleep(130);
  assert.equal(rows.ui.busy.value, false);
  assert.equal(await second.running, false);
  assert.deepEqual(notices(), [['warning', UNKNOWN]]);
});

scenario('after the screen is gone the table is not listened to, and answers in flight are not written', async () => {
  const table = makeTable();
  const answer = deferred();
  const p = plugin(table, { actions: [quiet()], canRun: () => answer.promise });
  const { ui, scope } = mount(table);
  ui.setVisible(['a']);
  await flush();
  scope.stop();
  answer.resolve({ a: true });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
  const late = plugin(table, { id: '@example/late', actions: [quiet()] });
  await flush();
  assert.equal(late.log.canRun.length, 0, 'a registration after the screen left asks nothing');
  assert.deepEqual(names(ui), [NAME]);
  ui.requery();
  ui.setVisible(['a', 'b']);
  await flush();
  assert.equal(p.log.canRun.length, 1);
  assert.equal(await ui.run(NAME, 'a'), false);
});

scenario('leaving the screen releases the table listener exactly once', async () => {
  const table = makeTable();
  let released = 0;
  const port = {
    ...table.port,
    subscribe: (listener) => {
      const release = table.port.subscribe(listener);
      return () => {
        released += 1;
        release();
      };
    },
  };
  plugin(table, { actions: [quiet()] });
  const { ui, scope } = mount(table, { port });
  ui.setVisible(['a']);
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
  assert.equal(released, 0, 'the listener stays while the screen is there');
  scope.stop();
  assert.equal(released, 1, 'the listener is released when the screen leaves');
  scope.stop();
  await flush();
  assert.equal(released, 1);
});

scenario('a run that throws is cleaned up: no dialog, no timer, no progress handle', async () => {
  const { table, p, ui } = await setup({ actions: [quiet()], limits: SLOW });
  const timers = pendingTimers();
  let id = '';
  p.state.run = (args) => {
    id = args.invocationId;
    throw new Error('boom');
  };
  assert.equal(await ui.run(NAME, 'a'), false);
  await flush();
  assert.equal(ui.running.value, false);
  assert.equal(pendingTimers(), timers, 'no timer is left');
  await sleep(130);
  assert.equal(ui.unresponsive.value, false);
  table.registry.host.reportProgress(id, { message: 'after the throw' });
  assert.deepEqual(ui.progress.value, { message: '', percent: null });
  assert.equal(pendingTimers(), timers, 'progress that arrives after the throw starts no timer');
});

scenario('progress that arrives after a run has ended starts no timer', async () => {
  const { table, p, ui } = await setup({ actions: [quiet({ refreshAfter: 'none' })], limits: SLOW });
  const timers = pendingTimers();
  let id = '';
  p.state.run = async (args) => {
    id = args.invocationId;
    return { ok: true };
  };
  assert.equal(await ui.run(NAME, 'a'), true);
  await flush();
  assert.match(id, UUID);
  assert.equal(pendingTimers(), timers, 'no timer is left after the run');
  table.registry.host.reportProgress(id, { message: 'after the end' });
  assert.deepEqual(ui.progress.value, { message: '', percent: null });
  assert.equal(pendingTimers(), timers, 'progress that arrives after the end starts no timer');
});

scenario('when the invocation id cannot be issued the dialog never appears and the lock is released', async () => {
  const { p, ui } = await setup({ actions: [quiet()], limits: SLOW });
  const timers = pendingTimers();
  const seen = [];
  const stop = A.watch(ui.running, (value) => seen.push(value), { flush: 'sync' });
  const original = globalThis.crypto.randomUUID;
  let outcome;
  try {
    globalThis.crypto.randomUUID = () => {
      throw new Error('no ids');
    };
    outcome = await ui.run(NAME, 'a').then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
  } finally {
    globalThis.crypto.randomUUID = original;
  }
  stop();
  assert.ok(outcome.error instanceof Error, 'the failure to issue an id is not swallowed');
  assert.deepEqual(seen, [], 'the progress dialog was never shown');
  assert.equal(ui.running.value, false);
  assert.equal(ui.busy.value, false);
  assert.equal(p.log.run.length, 0);
  await flush();
  assert.equal(pendingTimers(), timers);
  // 次の実行はふだんどおり
  assert.equal(await ui.run(NAME, 'a'), true);
});

// --- 打ち切った実行の、遅い答え ---

/** 実行の状態を 1 つの値にまとめて読む */
const runState = (ui) => ({
  busy: ui.busy.value,
  running: ui.running.value,
  progress: { ...ui.progress.value },
  unresponsive: ui.unresponsive.value,
});
const SECOND_RUN = { busy: true, running: true, progress: { message: '', percent: null }, unresponsive: false };

scenario('a run cut off by Close cannot touch the next run at the same place', async () => {
  // order: どの時に打ち切りと次の実行を置くか
  //   same-step   … 打ち切りと同じ同期の区間で、次の実行を始める
  //   answered    … 答えを届けた直後、続きが走る前に打ち切り、同じ区間で次の実行を始める
  //   after-await … 読み直しのある打ち切りを await した直後に、次の実行を始める
  //   later       … 打ち切りの後、ひと息おいてから次の実行を始める
  for (const order of ['same-step', 'answered', 'after-await', 'later']) {
    for (const lateResult of [{ ok: true }, { err: 'late failure' }]) {
      noticeApi.clearOperationNotice();
      const refreshes = order === 'after-await';
      const { table, p, ui, env } = await setup({
        actions: [quiet(refreshes ? {} : { refreshAfter: 'none' })],
        limits: SLOW,
      });
      const first = await startHanging(ui, p);
      await sleep(130);
      assert.equal(ui.unresponsive.value, true);

      const second = { result: deferred(), invocationId: '' };
      p.state.run = (args) => {
        second.invocationId = args.invocationId;
        return second.result.promise;
      };
      if (order === 'answered') first.result.resolve(lateResult);
      if (order === 'after-await') await ui.closeUnresponsive();
      else void ui.closeUnresponsive();
      if (order === 'later') await flush();
      second.running = ui.run(NAME, 'a');
      assert.match(second.invocationId, UUID, 'the next run starts in the same step');
      await flush();
      assert.equal(await first.running, false);
      const label = `${order} / ${JSON.stringify(lateResult)}`;
      assert.deepEqual(runState(ui), SECOND_RUN, `the state of the next run, before the late answer (${label})`);
      const asked = p.log.canRun.length;
      const timers = pendingTimers();

      table.registry.host.reportProgress(first.invocationId, { message: 'late progress', percent: 90 });
      if (order !== 'answered') first.result.resolve(lateResult);
      await flush();
      // 先に、次の実行の状態を見る。知らせ・読み直し・聞き直しの数は、その後
      assert.deepEqual(runState(ui), SECOND_RUN, `the state of the next run, after the late answer (${label})`);
      assert.deepEqual(notices(), [], `the late answer adds no notice (${label})`);
      assert.deepEqual(env.refreshCalls, refreshes ? ['a'] : [], `the late answer does not refresh (${label})`);
      assert.equal(p.log.canRun.length, asked, `the late answer asks nothing (${label})`);
      assert.equal(pendingTimers(), timers, `the late answer leaves the timers alone (${label})`);

      // 次の実行の進み具合と答えは、ふだんどおり
      table.registry.host.reportProgress(second.invocationId, { message: 'second', percent: 10 });
      assert.deepEqual(ui.progress.value, { message: 'second', percent: 10 });
      second.result.resolve({ ok: true });
      assert.equal(await second.running, true);
      assert.deepEqual(notices(), [['success', DONE]]);
      assert.equal(ui.busy.value, false);
    }
  }
});

scenario('the timer of a run that was cut off does not fire into the next run', async () => {
  const { table, p, ui } = await setup({ actions: [quiet({ refreshAfter: 'none' })], limits: SLOW });
  const first = await startHanging(ui, p);
  await sleep(130);
  const second = { result: deferred(), invocationId: '' };
  p.state.run = (args) => {
    second.invocationId = args.invocationId;
    return second.result.promise;
  };
  void ui.closeUnresponsive();
  second.running = ui.run(NAME, 'a');
  await flush();
  // 次の実行は進み具合を出し続ける。前の実行のタイマーが残っていれば、ここで「閉じる」が出てしまう
  for (let i = 0; i < 5; i += 1) {
    await sleep(40);
    table.registry.host.reportProgress(second.invocationId, { message: `step ${i}` });
    assert.equal(ui.unresponsive.value, false);
  }
  first.result.resolve({ ok: true });
  second.result.resolve({ ok: true });
  assert.equal(await second.running, true);
});

scenario('a run cut off at one place cannot release the lock of a run at another place', async () => {
  for (const how of ['left', 'closed']) {
    for (const lateResult of [{ ok: true }, { err: 'late failure' }]) {
      noticeApi.clearOperationNotice();
      const table = makeTable(SLOW);
      const p = plugin(table, {
        actions: [quiet({ places: ['mapEdit.header', 'assetList.row'], refreshAfter: 'none' })],
        canRun: () => ({ a: true, x: true }),
      });
      const header = mount(table, { limits: SLOW });
      const rows = mount(table, { place: 'assetList.row', targetKind: 'asset', limits: SLOW });
      header.ui.setVisible(['a']);
      rows.ui.setVisible(['x']);
      await flush();
      const first = await startHanging(header.ui, p);

      const second = { result: deferred(), running: null };
      const startSecond = () => {
        p.state.run = () => second.result.promise;
        second.running = rows.ui.run(NAME, 'x');
      };
      if (how === 'left') {
        // 画面を離れた後の無応答: ロックが下りたその同期の区間で、別の置き場の実行を始める
        const stop = A.watch(rows.ui.busy, (locked) => {
          if (!locked && !second.running) startSecond();
        }, { flush: 'sync' });
        header.scope.stop();
        await sleep(130);
        stop();
      } else {
        await sleep(130);
        void header.ui.closeUnresponsive();
        startSecond();
      }
      assert.ok(second.running, 'the run at the other place has started');
      await flush();
      assert.equal(await first.running, false);
      const label = `${how} / ${JSON.stringify(lateResult)}`;
      assert.deepEqual(runState(rows.ui), SECOND_RUN, `before the late answer (${label})`);

      first.result.resolve(lateResult);
      await flush();
      assert.equal(rows.ui.busy.value, true, `the window lock stays raised (${label})`);
      assert.deepEqual(runState(rows.ui), SECOND_RUN, `after the late answer (${label})`);
      const dialogs = dialog.calls.length;
      assert.equal(await rows.ui.run(NAME, 'x'), false, 'a third press is refused');
      assert.equal(dialog.calls.length, dialogs);
      assert.deepEqual(notices(), []);

      second.result.resolve({ ok: true });
      assert.equal(await second.running, true);
      assert.equal(rows.ui.busy.value, false);
      header.scope.stop();
    }
  }
});

// --- 意地の悪いプラグイン ---

/** 表の list() と、合成部品が見せている操作が食い違っていないこと */
function assertMatchesTable(table, ui, place = 'mapEdit.header') {
  const expected = table.registry
    .list()
    .filter((entry) => entry.state === 'active')
    .sort((x, y) => (x.id.toLowerCase() < y.id.toLowerCase() ? -1 : 1))
    .flatMap((entry) =>
      (entry.manifest.contributes?.editor?.actions ?? [])
        .filter((declaration) => declaration.places.includes(place))
        .map((declaration) => `${entry.id.toLowerCase()}/${declaration.id}`),
    );
  assert.deepEqual(names(ui), expected);
}

scenario('taking a function: a getter that removes its own entry, throws, or changes its answer', async () => {
  // (あ) impl.actions の getter が、自分を外す
  const table = makeTable();
  const { ui } = mount(table);
  ui.setVisible(['a']);
  let armed = false;
  const self = plugin(table, {
    actions: [quiet()],
    wrapImpl: (impl) => ({
      get actions() {
        if (armed) self.off();
        return impl.actions;
      },
    }),
  });
  armed = true;
  await flush();
  await flush();
  assert.deepEqual(names(ui), [], 'the action disappears with the next notice');
  assertMatchesTable(table, ui);
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);

  // (い) getter が投げる・Proxy が投げる
  for (const wrap of [
    (impl, on) => ({ get actions() { if (on()) throw new Error('getter'); return impl.actions; } }),
    (impl, on) => new Proxy(impl, { get(target, key) { if (on()) throw new Error('trap'); return target[key]; } }),
    (impl, on) => ({ actions: new Proxy(impl.actions, { get(target, key) { if (on()) throw new Error('trap'); return target[key]; } }) }),
  ]) {
    noticeApi.clearOperationNotice();
    const other = makeTable();
    let on = false;
    const p = plugin(other, { actions: [quiet()], wrapImpl: (impl) => wrap(impl, () => on) });
    const mounted = mount(other);
    mounted.ui.setVisible(['a']);
    await flush();
    assert.deepEqual(mounted.ui.stateOf(NAME, 'a'), ENABLED);
    on = true;
    assert.equal(await mounted.ui.run(NAME, 'a'), false);
    assert.deepEqual(notices(), [['danger', 'plugin_action.failed']]);
    assert.equal(p.log.run.length, 0);
    await flush();
    assert.deepEqual(mounted.ui.stateOf(NAME, 'a'), HIDDEN, 'a question that cannot be asked hides the batch');
    mounted.ui.requery();
    mounted.ui.setVisible(['a', 'b']);
    await flush();
    assert.deepEqual(mounted.ui.stateOf(NAME, 'b'), HIDDEN);
  }

  // (う) canRun の欄が、読むたびに別の関数を返す
  const third = makeTable();
  const calls = [];
  let reads = 0;
  plugin(third, {
    actions: [quiet()],
    wrapImpl: () => ({
      actions: {
        go: {
          get canRun() {
            reads += 1;
            const turn = reads;
            return async () => {
              calls.push(turn);
              return { a: turn % 2 === 1 };
            };
          },
          run: async () => ({ ok: true }),
        },
      },
    }),
  });
  await flush();
  const before = reads;
  const mounted = mount(third);
  mounted.ui.setVisible(['a']);
  await flush();
  assert.equal(reads, before + 1, 'the field is read once for one question');
  assert.deepEqual(calls, [before + 1], 'the function read is the function called');
});

scenario('a run field whose getter removes its own registration is never called', async () => {
  const table = makeTable();
  const { ui } = mount(table);
  ui.setVisible(['a']);
  let armed = false;
  const p = plugin(table, {
    actions: [quiet()],
    wrapImpl: (impl) => ({
      actions: {
        go: {
          canRun: impl.actions.go.canRun,
          get run() {
            // 読まれた時に自分の登録を外す
            if (armed) p.off();
            return impl.actions.go.run;
          },
        },
      },
    }),
  });
  await flush();
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);
  armed = true;
  assert.equal(await ui.run(NAME, 'a'), false);
  assert.equal(p.log.run.length, 0, 'the run function is not called');
  assert.deepEqual(notices(), [['danger', 'plugin_action.unavailable']]);
  assert.equal(ui.busy.value, false);
  await flush();
});

scenario('a canRun field whose getter removes its own registration is never called', async () => {
  const table = makeTable();
  const { ui } = mount(table);
  ui.setVisible(['a']);
  let armed = false;
  const p = plugin(table, {
    actions: [quiet()],
    wrapImpl: (impl) => ({
      actions: {
        go: {
          get canRun() {
            // 読まれた時に自分の登録を外す
            if (armed) p.off();
            return impl.actions.go.canRun;
          },
          run: impl.actions.go.run,
        },
      },
    }),
  });
  armed = true;
  await flush();
  assert.equal(p.log.canRun.length, 0, 'the canRun function is not called');
  assert.deepEqual(names(ui), [], 'the action disappears with the notice');
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
  assertMatchesTable(table, ui);
});

scenario('inside canRun and run: re-registering, removing others, reporting progress, removing itself', async () => {
  // canRun の中から同期に、自分を外して登録し直し、ほかのプラグインを外す
  const table = makeTable();
  const victim = plugin(table, { id: '@example/victim', actions: [quiet()] });
  const { ui, env } = mount(table);
  let meddle = true;
  let current = null;
  const register = () => {
    const p = plugin(table, {
      actions: [quiet()],
      canRun: () => {
        if (meddle) {
          meddle = false;
          victim.off();
          current.off();
          current = register();
        }
        return { a: true };
      },
    });
    return p;
  };
  current = register();
  ui.setVisible(['a']);
  await flush();
  await flush();
  assertMatchesTable(table, ui);
  assert.deepEqual(names(ui), [NAME]);
  assert.deepEqual(ui.stateOf(NAME, 'a'), ENABLED);

  // run の中から同期に進み具合を出す・自分を外す
  let shown = null;
  current.state.run = (args) => {
    table.registry.host.reportProgress(args.invocationId, { message: 'from inside run', percent: 5 });
    shown = { ...ui.progress.value };
    current.off();
    return { ok: true };
  };
  assert.equal(await ui.run(NAME, 'a'), true);
  assert.deepEqual(shown, { message: 'from inside run', percent: 5 }, 'the progress handle is open before run is called');
  assert.deepEqual(env.refreshCalls, ['a']);
  assert.deepEqual(notices(), [['success', DONE]]);
  await flush();
  assertMatchesTable(table, ui);
});

scenario('while the answer is taken in: getters that remove the entry or report progress, and values that change', async () => {
  // (あ) 返り値の getter が、自分を外す
  const table = makeTable();
  const { ui } = mount(table);
  ui.setVisible(['a']);
  const p = plugin(table, {
    actions: [quiet()],
    canRun: () => ({
      get a() {
        p.off();
        table.registry.host.reportProgress('unknown', { message: 'x' });
        return true;
      },
    }),
  });
  await flush();
  await flush();
  assert.deepEqual(names(ui), []);
  assert.deepEqual(ui.stateOf(NAME, 'a'), HIDDEN);
  assertMatchesTable(table, ui);

  // (い) getter の付いた値で拒否する・Proxy が投げる
  let reads = 0;
  const hostile = () => {
    const value = {};
    for (const key of ['stack', 'message', 'toString']) {
      Object.defineProperty(value, key, { get() { reads += 1; throw new Error('do not read me'); } });
    }
    return value;
  };
  for (const failing of [
    () => Promise.reject(hostile()),
    () => { throw hostile(); },
    () => new Proxy({}, { ownKeys() { throw hostile(); } }),
    () => ({ get a() { throw hostile(); } }),
  ]) {
    const mounted = await setup({ actions: [quiet()] });
    mounted.p.state.canRun = failing;
    mounted.ui.requery();
    await flush();
    assert.deepEqual(mounted.ui.stateOf(NAME, 'a'), HIDDEN);
    mounted.p.state.canRun = () => ({ a: true });
    mounted.p.state.run = failing;
    mounted.ui.requery();
    await flush();
    noticeApi.clearOperationNotice();
    assert.equal(await mounted.ui.run(NAME, 'a'), false);
    assert.deepEqual(notices(), [['danger', 'plugin_action.failed']]);
  }
  assert.equal(reads, 0, 'a thrown value is never read');

  // (う) 2 回目の読みで別の値を返す・返した後で書き換える
  let turn = 0;
  const returned = { get a() { turn += 1; return turn > 1; }, b: false };
  const changing = await setup({ actions: [quiet()], visible: ['a', 'b'], canRun: () => returned });
  assert.deepEqual(changing.ui.stateOf(NAME, 'a'), HIDDEN, 'the value read first is the answer');
  assert.deepEqual(changing.ui.stateOf(NAME, 'a'), HIDDEN);
  returned.b = true;
  assert.deepEqual(changing.ui.stateOf(NAME, 'b'), HIDDEN, 'changing the returned object later changes nothing');
  assert.equal(turn, 1);
});

scenario('asking several actions in a row: nothing is written between the calls, and a removed entry is skipped', async () => {
  // どの道（表の知らせ・requery・setVisible）でも同じ
  for (const trigger of ['notice', 'requery', 'setVisible']) {
    const table = makeTable();
    const { ui } = mount(table);
    ui.setVisible(['a']);
    let writes = 0;
    const stop = A.watchEffect(() => {
      ui.stateOf(NAME, 'a');
      ui.stateOf('@example/beta/go', 'a');
      ui.stateOf('@example/gamma/go', 'a');
      ui.actions.value.length;
      writes += 1;
    }, { flush: 'sync' });
    const seen = [];
    const allTrue = (targets) => Object.fromEntries(targets.map((target) => [target.uid, true]));
    let remove = false;
    let throwing = false;
    const beta = { current: null };
    const alpha = plugin(table, {
      actions: [quiet()],
      canRun: (targets) => {
        seen.push(['alpha', writes]);
        if (remove) beta.current.off();
        if (throwing) throw new Error('boom');
        return allTrue(targets);
      },
    });
    beta.current = plugin(table, {
      id: '@example/beta',
      actions: [quiet()],
      canRun: (targets) => {
        seen.push(['beta', writes]);
        return allTrue(targets);
      },
    });
    const gamma = plugin(table, {
      id: '@example/gamma',
      actions: [quiet()],
      canRun: (targets) => {
        seen.push(['gamma', writes]);
        return allTrue(targets);
      },
    });
    let fired = 0;
    const fire = () => {
      fired += 1;
      if (trigger === 'requery') ui.requery();
      else if (trigger === 'setVisible') ui.setVisible(['a', `added-${fired}`]);
    };
    if (trigger !== 'notice') {
      await flush();
      seen.length = 0;
      fire();
    }
    await flush();
    assert.deepEqual(seen.map((item) => item[0]), ['alpha', 'beta', 'gamma'], trigger);
    assert.equal(new Set(seen.map((item) => item[1])).size, 1, `nothing is written between the calls (${trigger})`);

    // 1 つ目が同期に投げても、残りは聞かれる
    seen.length = 0;
    throwing = true;
    if (trigger === 'notice') {
      alpha.off();
      beta.current.off();
      gamma.off();
      await flush();
      const again = plugin(table, { actions: [quiet()], canRun: alpha.state.canRun });
      beta.current = plugin(table, { id: '@example/beta', actions: [quiet()], canRun: beta.current.state.canRun });
      plugin(table, { id: '@example/gamma', actions: [quiet()], canRun: gamma.state.canRun });
      void again;
    } else fire();
    await flush();
    assert.deepEqual(seen.map((item) => item[0]), ['alpha', 'beta', 'gamma'], `${trigger}: a throw does not stop the rest`);
    // 対象が増えた時に聞くのは足した分だけなので、その道では足した対象で見る
    const asked = trigger === 'setVisible' ? `added-${fired}` : 'a';
    assert.deepEqual(ui.stateOf(NAME, asked), HIDDEN);
    assert.deepEqual(ui.stateOf('@example/beta/go', asked), ENABLED);

    // 1 つ目の canRun が、2 つ目のプラグインを同期に外す → 2 つ目は聞かれない
    seen.length = 0;
    throwing = false;
    remove = true;
    if (trigger === 'notice') {
      // 3 つを外して、同じ処理の中で登録し直す（知らせは 1 回）
      for (const entry of table.registry.list()) void entry;
      const offs = [];
      const fresh = makeTable();
      const freshUi = mount(fresh).ui;
      freshUi.setVisible(['a']);
      const first = plugin(fresh, {
        actions: [quiet()],
        canRun: () => {
          seen.push(['alpha', 0]);
          second.off();
          return { a: true };
        },
      });
      const second = plugin(fresh, { id: '@example/beta', actions: [quiet()], canRun: () => { seen.push(['beta', 0]); return { a: true }; } });
      plugin(fresh, { id: '@example/gamma', actions: [quiet()], canRun: () => { seen.push(['gamma', 0]); return { a: true }; } });
      void first;
      void offs;
      await flush();
      await flush();
      assert.deepEqual(seen.map((item) => item[0]), ['alpha', 'gamma'], 'notice: the removed entry is not asked');
      assertMatchesTable(fresh, freshUi);
    } else {
      fire();
      await flush();
      await flush();
      assert.deepEqual(seen.map((item) => item[0]), ['alpha', 'gamma'], `${trigger}: the removed entry is not asked`);
      assertMatchesTable(table, ui);
    }
    stop();
  }
});

scenario('an entry removed by an earlier canRun is skipped even if the table would still hand out its implementation', async () => {
  for (const trigger of ['notice', 'requery', 'setVisible']) {
    const table = makeTable();
    // 外された key にも実装の組を渡す口（本物の表は渡さない）。こうすると、聞く直前の「まだ active か」だけが止める
    const impls = new Map();
    const remember = (p) => {
      const entry = table.registry.list().find((item) => item.id === p.id && item.state === 'active');
      impls.set(entry.key, p.impl);
    };
    const port = { ...table.port, implOf: (key) => table.port.implOf(key) ?? impls.get(key) ?? null };
    const { ui } = mount(table, { port });
    ui.setVisible(['a']);
    const asked = [];
    let remove = trigger === 'notice';
    const victim = { current: null };
    const first = plugin(table, {
      actions: [quiet()],
      canRun: () => {
        asked.push('first');
        if (remove) victim.current.off();
        return { a: true, b: true };
      },
    });
    victim.current = plugin(table, {
      id: '@example/beta',
      actions: [quiet()],
      canRun: () => {
        asked.push('second');
        return { a: true, b: true };
      },
    });
    remember(first);
    remember(victim.current);
    if (trigger !== 'notice') {
      await flush();
      assert.deepEqual(asked, ['first', 'second']);
      asked.length = 0;
      remove = true;
      if (trigger === 'requery') ui.requery();
      else ui.setVisible(['a', 'b']);
    }
    await flush();
    await flush();
    assert.deepEqual(asked, ['first'], `the removed entry must not be asked (${trigger})`);
    assertMatchesTable(table, ui);
  }
});

scenario('a registration made from inside canRun is asked with the next notice, and only it', async () => {
  const table = makeTable();
  const { ui } = mount(table);
  ui.setVisible(['a']);
  let added = null;
  const alpha = plugin(table, {
    actions: [quiet()],
    canRun: () => {
      added ??= plugin(table, { id: '@example/added', actions: [quiet()] });
      return { a: true };
    },
  });
  await flush();
  await flush();
  assert.deepEqual(names(ui), ['@example/added/go', NAME]);
  assert.equal(alpha.log.canRun.length, 1);
  assert.equal(added.log.canRun.length, 1);
  assertMatchesTable(table, ui);
});

scenario('the progress handle: nested reports, removal, throwing texts, and texts changed later', async () => {
  const { table, p, ui } = await setup({ actions: [quiet()] });
  const result = deferred();
  let id = '';
  p.state.run = (args) => {
    id = args.invocationId;
    return result.promise;
  };
  const running = ui.run(NAME, 'a');
  await flush();
  const report = (progress) => table.registry.host.reportProgress(id, progress);
  // 文の getter が、入れ子で進み具合を出し、自分を外す
  report({
    message: {
      get ja() {
        report({ message: 'inner' });
        p.off();
        return 'outer';
      },
    },
  });
  assert.ok(['inner', 'outer'].includes(ui.progress.value.message), `got ${JSON.stringify(ui.progress.value.message)}`);
  // 文の getter が投げる・文が投げる Proxy
  report({ message: 'before' });
  report({ message: { get ja() { throw new Error('getter'); } } });
  assert.equal(ui.progress.value.message, '');
  report({ message: 'before' });
  report({ message: new Proxy({}, { ownKeys() { throw new Error('trap'); }, get() { throw new Error('trap'); } }) });
  assert.equal(ui.progress.value.message, '');
  report({ get message() { throw new Error('getter'); } });
  assert.equal(ui.running.value, true, 'the progress dialog stays and the run goes on');
  // 渡した文の組を後から書き換えても、出ている文は変わらない
  const message = { ja: '最初の文' };
  report({ message, percent: 20 });
  message.ja = '書き換えた文';
  assert.deepEqual(ui.progress.value, { message: '最初の文', percent: 20 });
  result.resolve({ ok: true });
  assert.equal(await running, true);
});

scenario('a screen callback that throws rejects run, and the lock is released', async () => {
  const { p, ui, env } = await setup();
  env.clean = () => {
    throw new Error('screen bug');
  };
  await assert.rejects(ui.run(NAME, 'a'), /screen bug/);
  assert.equal(ui.busy.value, false);
  // 確かめの後で投げても同じ
  env.clean = true;
  const pending = deferred();
  dialog.answer = pending.promise;
  const running = ui.run(NAME, 'a');
  await flush();
  env.clean = () => {
    throw new Error('screen bug');
  };
  pending.resolve(0);
  await assert.rejects(running, /screen bug/);
  assert.equal(ui.busy.value, false);
  assert.equal(p.log.run.length, 0);
});


scenario('a target label shows the name in the confirmation and in the notices, and is left out when not given', async () => {
  // 名前を渡した時: 確かめの引数に detail、知らせにも detail
  {
    noticeApi.clearOperationNotice();
    dialog.calls = [];
    const { p, ui } = await setup({ mount: { targetLabel: () => 'MyAsset' } });
    dialog.answer = 0;
    const runResult = await ui.run(NAME, 'a');
    assert.equal(runResult, true);
    assert.equal(dialog.calls.length, 1);
    assert.equal(dialog.calls[0].detail, 'MyAsset', 'the confirmation carries the target name as detail');
    const seen = notices();
    assert.deepEqual(seen, [['success', DONE], ['success', 'MyAsset']], 'the done notice carries the name as detail');
  }
  // 名前を渡さない時: 確かめの引数にも知らせにも detail の鍵が無い
  {
    noticeApi.clearOperationNotice();
    dialog.calls = [];
    const { p, ui } = await setup();
    dialog.answer = 0;
    const r2 = await ui.run(NAME, 'a');
    assert.equal(r2, true);
    assert.equal(dialog.calls.length, 1);
    assert.equal('detail' in dialog.calls[0], false, 'the confirmation has no detail key');
    assert.deepEqual(notices(), [['success', DONE]], 'the done notice has no detail line');
  }
  // 失敗の知らせにも detail
  {
    noticeApi.clearOperationNotice();
    dialog.calls = [];
    const { p, ui } = await setup({ mount: { targetLabel: () => 'MyAsset' } });
    p.state.run = async () => ({ err: { ja: 'だめでした', en: 'It failed' } });
    dialog.answer = 0;
    assert.equal(await ui.run(NAME, 'a'), false);
    assert.deepEqual(notices(), [['danger', 'だめでした'], ['danger', 'MyAsset']]);
  }
  // 結果を確かめられませんでした の知らせにも detail
  {
    noticeApi.clearOperationNotice();
    dialog.calls = [];
    const { table, p, ui, scope } = await setup({ mount: { targetLabel: () => 'MyAsset' }, limits: { unresponsiveMs: 30 } });
    p.state.run = () => new Promise(() => {});
    dialog.answer = 0;
    const running = ui.run(NAME, 'a');
    await flush();
    await sleep(50);
    await ui.closeUnresponsive();
    assert.equal(await running, false);
    const seen = notices();
    assert.deepEqual(seen, [['warning', UNKNOWN], ['warning', 'MyAsset']]);
    scope.stop();
  }
});

scenario('a kept detail is appended after the name in the notice, and is left out when not given', async () => {
  // keptDetail を渡して残した時: 「名前」「2 行目」の順
  {
    noticeApi.clearOperationNotice();
    dialog.calls = [];
    const { p, ui, env } = await setup({
      mount: {
        targetLabel: () => 'MyAsset',
        keptDetail: () => 'kept line',
        refresh: async () => 'kept',
      },
    });
    dialog.answer = 0;
    assert.equal(await ui.run(NAME, 'a'), true);
    assert.deepEqual(notices(), [['warning', 'plugin_action.done_not_reloaded{"label":"実行"}'], ['warning', 'MyAsset'], ['warning', 'kept line']]);
  }
  // keptDetail を渡さない時: 名前だけ
  {
    noticeApi.clearOperationNotice();
    dialog.calls = [];
    const { p, ui } = await setup({
      mount: {
        targetLabel: () => 'MyAsset',
        refresh: async () => 'kept',
      },
    });
    dialog.answer = 0;
    assert.equal(await ui.run(NAME, 'a'), true);
    assert.deepEqual(notices(), [['warning', 'plugin_action.done_not_reloaded{"label":"実行"}'], ['warning', 'MyAsset']]);
  }
  // 名前も keptDetail も無い時: detail の鍵が無い
  {
    noticeApi.clearOperationNotice();
    dialog.calls = [];
    const { p, ui } = await setup({
      mount: { refresh: async () => 'kept' },
    });
    dialog.answer = 0;
    assert.equal(await ui.run(NAME, 'a'), true);
    assert.deepEqual(notices(), [['warning', 'plugin_action.done_not_reloaded{"label":"実行"}']]);
  }
});
await runCases('Part 2 (usePluginActions behaviour)');

// ---------------------------------------------------------------------------
// Part 3: ソースの形
// ---------------------------------------------------------------------------

check('the progress dialog: an optional text row, and a close label that defaults to OK', async () => {
  const modal = read('src/components/ProgressModal.vue');
  assert.match(
    modal,
    /<div v-if="message" class="row mb-2">\s*<div class="col-12" data-testid="operation-progress-message">\{\{ message \}\}<\/div>\s*<\/div>/,
    'the text row is rendered only when a text is given, as text',
  );
  // 「OK」は終わってから出す（終わるまで押せない青いボタンを出さない）
  assert.match(modal, /v-if="enableClose"[\s\S]*?@click="\$emit\('close'\)"\s*>\{\{ closeLabel \}\}<\/button>/);
  assert.match(modal, /message\?: string;/);
  assert.match(modal, /closeLabel\?: string;/);
  assert.match(modal, /message: '',\s*closeLabel: 'OK',/);
  assert.doesNotMatch(modal, /v-html|innerHTML/);
});

check('the row menu: the reason is a help mark, a translated reason comes first, and nothing is painted red', async () => {
  const actionMenu = read('src/components/resource-list/ResourceActionMenu.vue');
  const types = read('src/components/resource-list/resourceListTypes.ts');
  // 押せない項目: 赤字にせず、理由は項目の右の i に出す（title は使わない）
  assert.match(actionMenu, /:class="\{ 'text-danger': action\.destructive && action\.enabled, disabled: !action\.enabled \}"/);
  assert.doesNotMatch(actionMenu, /:title=/, 'the reason must not be a title');
  assert.match(
    actionMenu,
    /<ContextHelp\s+v-if="!action\.enabled && \(action\.reason \|\| action\.reasonKey\)"\s+:key="action\.reason \|\| action\.reasonKey"[\s\S]*?:text="action\.reason \|\| t\(action\.reasonKey \?\? ''\)"\s+:ariaLabel="t\('editor_ui\.unavailable_reason', \{ name: actionLabel\(action\) \}\)"/,
    'a reason that changes re-creates the help mark; an empty reason falls back to the key, like the condition does',
  );
  assert.match(actionMenu, /return action\.label \?\? t\(action\.labelKey\);/);
  assert.match(actionMenu, /\{\{ actionLabel\(action\) \}\}/);
  assert.doesNotMatch(actionMenu, /v-html|innerHTML/);
  assert.match(types, /key: "duplicate" \| "delete" \| "delete-draft" \| `plugin:\$\{string\}`;/);
  assert.match(types, /reason\?: string;/);
  // 理由の部品は、文を HTML として解釈しない
  assert.doesNotMatch(read('src/components/editor-ui/ContextHelp.vue'), /html:/);
  assert.match(read('src/components/resource-list/ResourceMasterRow.vue'), /extraActions: \(\) => \[\]/, 'rows have no extra action by default');
});

check('the row menu keeps Enter and Space to itself, so the row does not take them', async () => {
  const actionMenu = read('src/components/resource-list/ResourceActionMenu.vue');
  // 行は Enter・Space を受けて preventDefault する。メニューの外側で止めないと、ボタンの click にならない
  const host = extract(actionMenu, '<span v-if="actions.length" class="resource-action-menu-host"', '>', 'menu host');
  assert.match(host, /\s@keydown\.enter\.stop(?=\s|$)/, 'Enter must not reach the row');
  assert.match(host, /\s@keydown\.space\.stop(?=\s|$)/, 'Space must not reach the row');
});

check('all eleven languages have the texts of plugin actions', async () => {
  const locales = fs
    .readdirSync(path.join(root, 'public/locales'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.equal(locales.length, 11);
  const keys = ['save_first', 'progress', 'done', 'failed', 'reload_failed', 'done_not_reloaded', 'kept_pending_placement', 'conflict_after_kept', 'unavailable', 'unresponsive', 'result_unknown'];
  for (const locale of locales) {
    const texts = JSON.parse(read(`public/locales/${locale}/translation.json`)).plugin_action;
    assert.deepEqual(Object.keys(texts ?? {}), keys, `${locale}: plugin_action must have exactly these keys, in this order`);
    for (const key of keys) {
      assert.equal(typeof texts[key], 'string', `${locale} is missing plugin_action.${key}`);
      assert.notEqual(texts[key].trim(), '', `${locale} plugin_action.${key} is empty`);
    }
    for (const key of ['done', 'reload_failed', 'done_not_reloaded', 'result_unknown']) {
      assert.match(texts[key], /\{\{label\}\}/, `${locale} plugin_action.${key} must interpolate {{label}}`);
    }
    assert.equal(JSON.parse(read(`public/locales/${locale}/translation.json`)).move_external, undefined, `${locale} still has the old texts`);
  }
});

function extract(source, startText, endText, label) {
  const start = source.indexOf(startText);
  const end = source.indexOf(endText, start + startText.length);
  assert.ok(start >= 0, `${label}: start marker was not found`);
  assert.ok(end > start, `${label}: end marker was not found`);
  return source.slice(start, end);
}

check('the map editing screen is wired to the header place', async () => {
  const mapEdit = read('src/views/MapEdit.vue');
  const setup = extract(mapEdit, 'const mapActions = usePluginActions({', 'const gcpsEditReady', 'mapActions');
  assert.match(setup, /place: 'mapEdit\.header',\s*targetKind: 'map',/);
  assert.match(setup, /isClean: \(\) => !\(isDirty\.value \|\| saving\.value \|\| preparingSave\.value \|\| pendingTileUrlCommits\.value > 0\),/, 'unsaved changes and a save in progress are not clean');
  assert.match(setup, /isSameTarget: \(uid\) => mapUid\.value === uid,/);
  // 読み直しの中の順: 「入れてよいか」を読み直しへ渡す。編集中の状態を残した時は rebase せず "kept"、
  // 読み直せた時は rebase して "reloaded"
  assert.match(
    setup,
    /refresh: async \(uid\) => \{\s*\/\/[^\n]*\n\s*if \(rt\.unmounted\) return 'kept';/,
    'the screen that left does not reload',
  );
  assert.match(
    setup,
    /const canInsert = \(\) => \{\s*if \(rt\.unmounted \|\| mapUid\.value !== uid\) return false;\s*(?:\/\/[^\n]*\n\s*)?commitHistorySnapshot\(\);\s*(?:\/\/[^\n]*\n\s*)?if \(isDirty\.value \|\| saving\.value \|\| preparingSave\.value \|\| documentEditsBlocked\.value\) return false;\s*(?:\/\/[^\n]*\n\s*)?if \(newGcp\.value !== undefined \|\| newlyAddEdge\.value !== undefined\) return false;\s*(?:\/\/[^\n]*\n\s*)?if \(activeMapGestures\.size > 0\) return false;\s*(?:\/\/[^\n]*\n\s*)?if \(pendingTileUrlCommits\.value > 0\) return false;\s*(?:\/\/[^\n]*\n\s*)?return !hasPendingFieldEntry\(document\.activeElement, committedFieldText\);\s*\};/,
    'the question for the re-read commits pending edits first, then refuses while the view is being edited, a point or line is half-placed, a tile URL is still landing, or a field is still being typed in',
  );
  assert.match(
    setup,
    /const result = await reloadFromStore\(canInsert\);\s*if \(!result\) throw new Error\('reload after the action failed'\);/,
    'the re-read is asked whether it may load the saved version; a failed reload is thrown',
  );
  assert.match(
    setup,
    /if \(result === 'kept'\) \{\s*keptSinceAction = true;\s*(?:\/\/[^\n]*\n\s*)*setTimeout\(\(\) => \{\s*const focused = document\.activeElement;\s*if \(!rt\.unmounted && isEditableElement\(focused\)\) revealInScroller\(focused\);\s*\}, 0\);\s*return 'kept';/,
    'a kept view scrolls the focused field back into view after the notice is painted, and is told apart from a reloaded one',
  );
  // scrollIntoView は overflow: hidden の祖先まで送ってしまう。道具と画面のどちらにも置かない
  assert.doesNotMatch(mapEdit, /\.scrollIntoView\(/, 'the screen must not call scrollIntoView');
  const revealHelper = fs.existsSync(path.join(root, 'src/utils/revealInScroller.ts')) ? read('src/utils/revealInScroller.ts') : '';
  assert.doesNotMatch(revealHelper, /\.scrollIntoView\(/, 'the reveal helper must not call scrollIntoView');
  assert.match(mapEdit, /import \{ revealInScroller \} from '\.\.\/utils\/revealInScroller';/, 'the reveal helper is imported from utils');
  // 読み直した版へ基点を進めた後に、未保存の変更（タイルを待つ間に着地した編集）が在る時だけ、下書きをその基点で書き直す。
  // 無い時は flush しない（その時の flush は下書きの後始末で、「やり直す」が使う画像の一時の置き場まで消す）
  assert.match(
    setup,
    /if \(rt\.unmounted \|\| mapUid\.value !== uid\) return 'reloaded';\s*draftLifecycle\.rebase\(uid, revision\.value \?\? null\);\s*(?:\/\/[^\n]*\n\s*)*if \(isDirty\.value\) await draftLifecycle\.flush\(\);\s*return 'reloaded';\s*\},/,
    'the draft base moves only when the view was reloaded, and the draft is written again on that base only when there are unsaved changes',
  );
  // 保存済みの地図（uid がある）だけを聞く
  assert.match(setup, /watch\(mapUid, \(uid\) => mapActions\.setVisible\(uid \? \[uid\] : \[\]\), \{ immediate: true \}\);/);
  assert.match(
    setup,
    /const mapHeaderActions = computed\(\(\) => \{\s*const uid = mapUid\.value;\s*return mapActions\.actions\.value\.flatMap\(\(action\) => \{\s*const state = mapActions\.stateOf\(action\.name, uid\);\s*return state\.shown \? \[\{ \.\.\.action, state \}\] : \[\];/,
  );
  // 保存の成功の後に聞き直す（同じ uid のままでも答えが変わる）
  assert.match(
    extract(mapEdit, 'applySuccess: async (result) =>', 'reloadFromStore: async () =>', 'applySuccess'),
    /mapActions\.requery\(\);\s*\},\s*$/,
    'ask again after a save',
  );
  // 押した時の関数は、地図のデータを自分で書かない
  const runMapAction = extract(mapEdit, 'const runMapAction = async', 'const discardRestoredDraft', 'runMapAction');
  assert.match(runMapAction, /const uid = mapUid\.value;\s*if \(!uid\) return;\s*await mapActions\.run\(name, uid\);/);
  assert.doesNotMatch(runMapAction, /mapData\.value/, 'the handler must not write map data itself');
  // 読み直しの道: 「入れてよいか」は、保存版を取りに行く前と、届いた直後の 2 回だけ尋ねる
  const reloadFromStore = extract(mapEdit, 'const reloadFromStore = async', 'const runMapAction', 'reloadFromStore');
  assert.match(
    reloadFromStore,
    /const reloadFromStore = async \(canInsert\?: \(\) => boolean\): Promise<'reloaded' \| 'kept' \| false>/,
    'the re-read takes the question as an optional argument and tells kept apart from reloaded',
  );
  assert.match(
    reloadFromStore,
    /if \(canInsert && !canInsert\(\)\) return 'kept';\s*const data = await \(window as any\)\.mapedit\.request\(mapUid\.value\);\s*if \(!data \|\| rt\.unmounted\) return false;\s*\/\/[^\n]*\n\s*if \(canInsert && !canInsert\(\)\) return 'kept';/,
    'the question is asked before the fetch and again right after the saved version arrives',
  );
  assert.match(reloadFromStore, /tinResultUpdate\(\);\s*return 'reloaded';\s*\} catch \(e\) \{\s*console\.error\([^)]*\);\s*return false;/, 'reloadFromStore tells whether it reloaded');
  assert.match(reloadFromStore, /const delivery = deliveryForSource\(data\);\s*if \(delivery\) data\.delivery = delivery;\s*else delete data\.delivery;/);
  assert.match(reloadFromStore, /if \(data\.url_ \|\| deliveryForSource\(data\)\) await loadMapTiles\(\);/);

  // ヘッダーのボタン: 操作ごとに 1 つ。key は操作の名前。ロックの間も押せない
  const header = extract(mapEdit, '<div v-for="action in mapHeaderActions"', '</div>', 'header actions');
  assert.match(header, /^<div v-for="action in mapHeaderActions" :key="action\.name" class="d-flex align-items-start gap-1 pt-4 ps-3 col-md-2">/);
  assert.match(
    header,
    /<button class="btn btn-outline-secondary btn-sm w-100 mt-1"\s+data-testid="plugin-action"\s+:data-plugin-action="action\.name"\s+@click="runMapAction\(action\.name\)"\s+:disabled="!action\.state\.enabled \|\| mapActions\.busy\.value">\{\{ action\.title \}\}<\/button>/,
  );
  assert.match(
    header,
    /<ContextHelp\s+v-if="!action\.state\.enabled"\s+:key="action\.state\.reason"\s+class="mt-1"\s+data-testid="plugin-action-reason"\s+:text="action\.state\.reason"\s+:ariaLabel="t\('editor_ui\.unavailable_reason', \{ name: action\.title \}\)"/,
    'the reason is a help mark that is re-created when the reason changes',
  );
  assert.match(
    mapEdit,
    /<ProgressModal\s+:visible="mapActions\.running\.value"\s+:text="mapActions\.unresponsive\.value \? 'plugin_action\.unresponsive' : 'plugin_action\.progress'"\s+:percent="mapActions\.progress\.value\.percent \?\? 100"\s+progress-text=""\s+:message="mapActions\.progress\.value\.message"\s+:enable-close="mapActions\.unresponsive\.value"\s+:close-label="t\('common\.close'\)"\s+@close="mapActions\.closeUnresponsive\(\)"\s+\/>/,
  );
  // 操作の側は、focus・pointerover で読み直さない（表の知らせで届く）
  assert.doesNotMatch(mapEdit, /refreshMoveTarget/);
});


check('a map gesture in progress keeps the view from reloading, and the gesture is tracked at the edges', async () => {
  const mapEdit = read('src/views/MapEdit.vue');
  const setup = extract(mapEdit, 'const mapActions = usePluginActions({', 'const gcpsEditReady', 'mapActions');
  // canInsert が activeMapGestures.size > 0 で残す
  assert.match(
    setup,
    /if \(activeMapGestures\.size > 0\) return false;/,
    'a map gesture in progress keeps the view from reloading',
  );
  // Drag.handleUpEvent の先頭で外す（早い return より前）
  const dragUp = extract(mapEdit, 'handleUpEvent(evt: MapBrowserEvent<any>) {', 'this.coordinate_ = null', 'Drag.handleUpEvent');
  assert.match(
    dragUp,
    /handleUpEvent\(evt: MapBrowserEvent<any>\) \{\s*activeMapGestures\.delete\(this\);/,
    'the marker drag removes itself from the gesture set at the very start of handleUpEvent',
  );
  // edgeModifyEnd の先頭で外す（documentEditsBlocked の return より前）
  const edgeEnd = extract(mapEdit, 'const edgeModifyEnd = (evt: any) => {', 'const edgeModifyCondition', 'edgeModifyEnd');
  assert.match(
    edgeEnd,
    /const edgeModifyEnd = \(evt: any\) => \{\s*activeMapGestures\.delete\(evt\.target\);/,
    'the edge modify removes itself from the gesture set at the very start',
  );
  // boundsModifyEnd の先頭で外す
  const boundsEnd = extract(mapEdit, 'const boundsModifyEnd = (evt: any) => {', 'const onMapClick', 'boundsModifyEnd');
  assert.match(
    boundsEnd,
    /const boundsModifyEnd = \(evt: any\) => \{\s*activeMapGestures\.delete\(evt\.target\);/,
    'the bounds modify removes itself from the gesture set at the very start',
  );
  // 枠に modifystart の受け口が在る
  assert.match(
    mapEdit,
    /illstBoundsModify\.on\('modifystart',\s*\(evt: any\) => \{\s*activeMapGestures\.add\(evt\.target\);\s*\}\);/,
    'the bounds modify registers a modifystart handler that adds to the gesture set',
  );
  // edgeModifyStart の先頭で足す
  const edgeStart = extract(mapEdit, 'const edgeModifyStart = (evt: any) => {', 'const edgeModifyEnd', 'edgeModifyStart');
  assert.match(
    edgeStart,
    /const edgeModifyStart = \(evt: any\) => \{\s*activeMapGestures\.add\(evt\.target\);/,
    'the edge modify adds itself to the gesture set at the start',
  );
  // Drag.handleDownEvent の掴む相手が決まった分かれで足す
  assert.match(
    mapEdit,
    /this\.feature_ = feature;\s*activeMapGestures\.add\(this\);/,
    'the marker drag adds itself to the gesture set when a feature is grabbed',
  );
});

check('the kept notice carries a second line only for a pending placement, and the conflict text switches after a kept run', async () => {
  const mapEdit = read('src/views/MapEdit.vue');
  const setup = extract(mapEdit, 'const mapActions = usePluginActions({', 'const gcpsEditReady', 'mapActions');
  // keptDetail は、保存していない変更が無く、置きかけの対応点・対応線だけの時に返す
  assert.match(
    setup,
    /keptDetail: \(\) =>\s*!isDirty\.value && !saving\.value && \(newGcp\.value !== undefined \|\| newlyAddEdge\.value !== undefined\)\s*\? t\('plugin_action\.kept_pending_placement', \{ tab: t\('editor_ui\.tabs\.gcps'\) \}\)\s*: undefined,/,
    'the kept detail is shown only when a pending point or line is the only thing left',
  );
  // get conflict() は、印が無い時は t('common.revision_conflict') を返す
  const saveHandle = extract(mapEdit, 'const saveHandle = useRevisionedAssetSave<MapSaveResult>({', '// 既存の参照箇所', 'saveHandle');
  assert.match(
    saveHandle,
    /get conflict\(\) \{\s*return keptSinceAction\s*\? t\('plugin_action\.conflict_after_kept', \{ reload: t\('common\.reload'\), overwrite: t\('common\.overwrite'\) \}\)\s*: t\('common\.revision_conflict'\);\s*\},/,
    'the conflict text switches to the kept-run text while the flag is set',
  );
  // 印を立てる所 1 つ
  const setCount = (mapEdit.match(/keptSinceAction = true;/g) ?? []).length;
  assert.equal(setCount, 1, 'the kept flag is set in exactly one place');
  // 下ろす所 3 つ
  const clearCount = (mapEdit.match(/(?<!let )keptSinceAction = false;/g) ?? []).length;
  assert.equal(clearCount, 3, 'the kept flag is cleared in exactly three places');
  // 地図データの取り込みで文書を差し替えた時にも下ろす
  assert.match(
    mapEdit,
    /setMapDocument\(histMap\);\s*keptSinceAction = false;/,
    'importing map data clears the kept flag together with the document swap',
  );
  // useRevisionedAssetSave.ts に plugin_action を読んでいない
  const saveComposable = read('src/composables/useRevisionedAssetSave.ts');
  assert.doesNotMatch(saveComposable, /plugin_action/, 'the save composable must not read plugin action texts');
});
check('a save marks as saved only what was sent, and a reload redraws the markers with the new document', async () => {
  const mapEdit = read('src/views/MapEdit.vue');
  const saveHandle = extract(mapEdit, 'const saveHandle = useRevisionedAssetSave<MapSaveResult>({', '// 既存の参照箇所', 'saveHandle');
  // 保存の成功の受け口は、何かを書く前に、送った文書と今の文書を比べる
  assert.match(
    saveHandle,
    /applySuccess: async \(result\) => \{\s*(?:\/\/[^\n]*\n\s*)*const editedSinceSent = !isEqual\(mapData\.value, pendingSave!\.sentDocument\);/,
    'the success handler compares the sent document with the current one before writing anything',
  );
  // 送った後に着地した編集が在れば、保存済みと読まない（履歴の保存位置を決めた直後・下書きの後片付けより前）
  assert.match(
    saveHandle,
    /markHistorySaved\(\);\s*(?:\/\/[^\n]*\n\s*)*if \(editedSinceSent\) historyStack\.value\?\.markDirty\(\);\s*keptSinceAction = false;\s*await draftLifecycle\.markSaved\(\);/,
    'an edit that landed after the send keeps the document unsaved',
  );
  // 送る中身と、比べる写しは、同じ時に採る（上書きする 2 つの値を入れる前の写し）
  assert.match(
    mapEdit,
    /const saveValue = cloneDeep\(mapData\.value\);\s*const sentDocument = cloneDeep\(saveValue\);\s*saveValue\.strictMode = /,
    'the sent document is copied at the same moment as the value to send',
  );
  assert.match(mapEdit, /pendingSave = \{ saveValue, sentDocument, tins, sendUid, copyFromUid \};/);
  // 読み直しは、文書を差し替えたのと同じ同期の区間で、マーカーと対応線を描き直す（最初の await より前）
  const reload = extract(mapEdit, 'const reloadFromStore = async (', '// compiled 種付け済みなら再計算せず描画のみ', 'reloadFromStore');
  assert.match(
    reload,
    /resetHistoryBase\(\);\s*(?:\/\/[^\n]*\n\s*)*if \(rt\.illstSource\) gcpsToMarkers\(\);\s*await nextTick\(\);/,
    'the reload redraws the markers before its first await after adopting the document',
  );
});

check('the answer is read again just before the run, and only an own runnable answer goes on', async () => {
  const source = read('src/composables/usePluginActions.ts');
  assert.match(
    source,
    /const shownNow = book\.value\.answers\.get\(answerKey\(used, uid\)\);\s*if \(!shownNow\?\.own \|\| shownNow\.availability !== "run"\) return unavailable\(\);/,
    'the re-read requires the item\'s own answer and that it says run',
  );
});

check('a number field that was typed in and not committed is a pending entry even when it reads as the bound number', async () => {
  const mod = await bundle(
    'pendingFieldEntryTyped',
    `export { PENDING_ENTRY_ATTRIBUTE, hasPendingFieldEntry, watchFieldEntries } from ${src('utils/pendingFieldEntry.ts')};\n`,
  );
  const { PENDING_ENTRY_ATTRIBUTE, hasPendingFieldEntry, watchFieldEntries } = mod;
  const fakeField = (attr, value) => ({
    value,
    getAttribute: (name) => (name === PENDING_ENTRY_ATTRIBUTE ? attr : null),
  });
  // 作り物の根。見張りが付けた受け口を、出来事の名前で呼ぶ
  const listeners = new Map();
  const fakeRoot = {
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type, listener) => { if (listeners.get(type) === listener) listeners.delete(type); },
  };
  const fire = (type, target) => listeners.get(type)?.({ target });
  const stop = watchFieldEntries(fakeRoot);
  assert.deepEqual([...listeners.keys()].sort(), ['change', 'focusout', 'input'], 'the watch listens to typing, commits and leaving the field');
  const bound = { x: () => 50, url: () => 'committed' };

  // 打っていない欄: 確定した字（"50.0"）が出ているだけなら、打ちかけではない（今までどおり）
  const field = fakeField('x', '50.0');
  assert.equal(hasPendingFieldEntry(field, bound), false, 'a field that only shows "50.0" is not a pending entry');
  // 打った後は、同じ数に読める字（"50." は 50.5 の打ちかけかもしれない）でも、打ちかけ
  field.value = '50.';
  fire('input', field);
  assert.equal(hasPendingFieldEntry(field, bound), true, '"50." typed and not committed is a pending entry');
  // 打った結果が結びついた値の字そのものなら、打ちかけではない
  field.value = '50';
  fire('input', field);
  assert.equal(hasPendingFieldEntry(field, bound), false, 'typing back to the bound text leaves no pending entry');
  // 確定（change）すると、打ちかけではなくなる
  field.value = '50.0';
  fire('input', field);
  assert.equal(hasPendingFieldEntry(field, bound), true);
  fire('change', field);
  assert.equal(hasPendingFieldEntry(field, bound), false, 'a committed "50.0" is not a pending entry');
  // 欄を出た時（focusout）も、印を外す
  fire('input', field);
  assert.equal(hasPendingFieldEntry(field, bound), true);
  fire('focusout', field);
  assert.equal(hasPendingFieldEntry(field, bound), false, 'leaving the field clears the typed mark');
  // ほかの欄に打っても、この欄は打ちかけにならない
  fire('input', fakeField('x', '50.'));
  assert.equal(hasPendingFieldEntry(field, bound), false, 'typing in another field does not mark this one');
  // 字として結んだ欄は、今までどおり字どうしで比べる
  const url = fakeField('url', 'committed');
  fire('input', url);
  assert.equal(hasPendingFieldEntry(url, bound), false, 'a text field that shows the committed text is not a pending entry');
  // 見張りをやめると、受け口は外れる
  stop();
  assert.equal(listeners.size, 0, 'stopping the watch removes its listeners');

  // 地図の編集の画面は、開いた時に見張りを始め、離れる時にやめる
  const mapEdit = read('src/views/MapEdit.vue');
  assert.match(mapEdit, /import \{ hasPendingFieldEntry, watchFieldEntries \} from '\.\.\/utils\/pendingFieldEntry';/);
  assert.match(mapEdit, /stopWatchingFieldEntries = watchFieldEntries\(document\);/, 'the screen starts the watch when it is mounted');
  assert.match(mapEdit, /stopWatchingFieldEntries\?\.\(\);\s*stopWatchingFieldEntries = undefined;/, 'the screen stops the watch when it is unmounted');
});

check('a reload that asks first prepares another image before adopting the document, and adopts both at once', async () => {
  const mapEdit = read('src/views/MapEdit.vue');
  // 入れてよいかを尋ねる呼び手で、保存版の画像が、出ている画像と別の物の時だけ、先に源を作る。
  // 作れなければ読み直せなかったと返し、作っている間に編集が始まっていれば残す
  assert.match(
    mapEdit,
    /let prepared: any = null;\s*if \(canInsert && rt\.illstMap && rt\.illstSource && \(data\.url_ \|\| delivery\) && tileIdentityKey\(data\) !== illstSourceKey\) \{\s*prepared = await exchangeTileSource\(data\);\s*if \(!prepared \|\| rt\.unmounted\) return false;\s*if \(!canInsert\(\)\) return 'kept';\s*\}/,
    'the image source is prepared before the document is adopted, and the question is asked again after the wait',
  );
  // 最後に尋ねてから、文書を入れて源を入れるまでの間に、await を置かない
  const adoption = mapEdit.match(/if \(!canInsert\(\)\) return 'kept';\s*\}([\s\S]*?)if \(prepared\) \{\s*try \{\s*installIllstSource\(prepared\);\s*\} catch \(e\) \{[^}]*prepared = null;\s*\}\s*\}\s*resetHistoryBase\(\);/);
  assert.ok(adoption, 'the prepared source is installed in the same turn as the document, before the history base is reset');
  assert.match(adoption[1], /setMapDocument\(data\);/, 'the document is adopted between the last question and the install');
  assert.doesNotMatch(adoption[1], /\bawait\b/, 'nothing is awaited between the last question and the install');
  // 入れた源は、作り直さずに、そのまま読み込みの続きに渡す
  assert.match(mapEdit, /if \(prepared\) await loadMapTiles\(prepared\);\s*else if \(data\.url_ \|\| deliveryForSource\(data\)\) await loadMapTiles\(\);/);
  assert.match(mapEdit, /const loadMapTiles = async \(installed\?: any\) => \{\s*(?:\/\/[^\n]*\n\s*)*const source = installed \?\? await exchangeTileSource\(\);/);
  // 源を作る所と、地図に入れる所は 1 つずつ。文書を渡した時は、作るだけで入れない
  assert.equal((mapEdit.match(/await mapSourceFactory\(options, \{\}\)/g) ?? []).length, 1, 'the image source is built in one place');
  assert.equal((mapEdit.match(/rt\.illstMap\.exchangeSource\(source\);/g) ?? []).length, 1, 'the image source is installed in one place');
  assert.match(
    mapEdit,
    /const source = await mapSourceFactory\(options, \{\}\);\s*if \(!prepareFor\) installIllstSource\(source\);\s*return source;/,
    'a source prepared for a document that is not adopted yet is built but not installed',
  );
  assert.match(
    mapEdit,
    /const doc = prepareFor \?\? mapData\.value;\s*const docMapID = prepareFor \? prepareFor\.mapID : mapID\.value;/,
    'the source is built from the document it is prepared for',
  );
});

check('map input begun before the document or the image coordinates were swapped is cancelled instead of written', async () => {
  const mapEdit = read('src/views/MapEdit.vue');
  // 無効にする口: 開いたままの右クリックのメニューを閉じて項目を消し、掴んだままの操作に印を付ける
  assert.match(
    mapEdit,
    /const invalidateMapInput = \(face: 'both' \| 'illst'\) => \{\s*for \(const menu of face === 'illst' \? \[rt\.illstContextMenu\] : \[rt\.illstContextMenu, rt\.mercContextMenu\]\) \{\s*if \(!menu\) continue;\s*menu\.closeMenu\(\);\s*menu\.clear\(\);\s*\}\s*for \(const gesture of activeMapGestures\) \{\s*if \(face === 'both' \|\| \(gesture as any\)\.getMap\?\.\(\) === rt\.illstMap\) staleMapGestures\.add\(gesture\);\s*\}\s*\};/,
    'the invalidation closes and empties the open menus and marks the held gestures',
  );
  // 呼ぶ所は 3 つ: 文書を丸ごと受け入れた所（両面）・履歴や下書きから文書を戻した所（両面）・
  // 座標の対応が替わる源の入れ替え（古地図の側）
  assert.equal((mapEdit.match(/invalidateMapInput\(/g) ?? []).length, 3, 'the invalidation is called in exactly three places');
  assert.match(
    mapEdit,
    /function restoreHistoryDocuments\(state: MapEditHistoryState\): void \{[\s\S]*?newlyAddEdge\.value = undefined;\s*(?:\/\/[^\n]*\n\s*)*invalidateMapInput\('both'\);\s*\}/,
    'restoring a document from the history or a draft invalidates the input on both maps',
  );
  assert.match(
    mapEdit,
    /function setMapDocument\(incoming: any\): void \{\s*mapData\.value = acceptDocumentPois\(incoming, incoming\);\s*(?:\/\/[^\n]*\n\s*)*invalidateMapInput\('both'\);/,
    'accepting a whole document invalidates the input on both maps',
  );
  assert.match(
    mapEdit,
    /if \(rt\.illstSource && !sameIllstCoords\(rt\.illstSource, source\)\) invalidateMapInput\('illst'\);\s*rt\.illstSource = source;/,
    'swapping in a source with other image coordinates invalidates the input on the image side, before the swap',
  );
  assert.match(
    mapEdit,
    /const sameIllstCoords = \(a: any, b: any\) =>\s*isEqual\(a\.xy2SysCoord\(\[0, 0\]\), b\.xy2SysCoord\(\[0, 0\]\)\) && isEqual\(a\.xy2SysCoord\(\[1, 1\]\), b\.xy2SysCoord\(\[1, 1\]\)\);/,
    'two sources are compared by how they map two image points',
  );
  // 地図の側のメニューも、閉じられるように持っておく
  assert.match(mapEdit, /rt\.mercContextMenu = createContextMenu\(rt\.mercMap\);\s*rt\.mercMap\.addControl\(rt\.mercContextMenu\);/, 'the menu of the other map is kept so it can be closed');
  // マーカーを離した時: 印が在れば、何も書かずに描き直す（印は、ここと、次に掴んだ時に外す）
  assert.match(
    mapEdit,
    /handleUpEvent\(evt: MapBrowserEvent<any>\) \{\s*activeMapGestures\.delete\(this\);\s*referenceData\.showRing\(null\);\s*(?:\/\/[^\n]*\n\s*)*if \(staleMapGestures\.delete\(this\)\) \{\s*this\.coordinate_ = null as any;\s*this\.feature_ = null;\s*gcpsToMarkers\(\);\s*return false;\s*\}\s*if \(documentEditsBlocked\.value/,
    'releasing a marker marked stale writes nothing and redraws',
  );
  assert.match(
    mapEdit,
    /this\.feature_ = feature;\s*activeMapGestures\.add\(this\);\s*staleMapGestures\.delete\(this\);/,
    'a new grab of a marker starts without the stale mark',
  );
  // 対応線の変形を終えた時も同じ
  assert.match(
    mapEdit,
    /const edgeModifyEnd = \(evt: any\) => \{\s*activeMapGestures\.delete\(evt\.target\);\s*(?:\/\/[^\n]*\n\s*)*if \(staleMapGestures\.delete\(evt\.target\)\) \{ gcpsToMarkers\(\); return; \}\s*if \(documentEditsBlocked\.value\) return;/,
    'ending a line edit marked stale writes nothing and redraws',
  );
  assert.match(
    mapEdit,
    /const edgeModifyStart = \(evt: any\) => \{\s*activeMapGestures\.add\(evt\.target\);\s*staleMapGestures\.delete\(evt\.target\);/,
    'a new line edit starts without the stale mark',
  );
  // 枠の変形を終えた時も同じ（書かずに、文書の形で描き直す）
  assert.match(
    mapEdit,
    /const boundsModifyEnd = \(evt: any\) => \{\s*activeMapGestures\.delete\(evt\.target\);\s*(?:\/\/[^\n]*\n\s*)*if \(staleMapGestures\.delete\(evt\.target\)\) \{ tinResultUpdate\(\); return; \}/,
    'ending a frame edit marked stale writes nothing and redraws',
  );
  assert.match(
    mapEdit,
    /illstBoundsModify\.on\('modifystart', \(evt: any\) => \{ staleMapGestures\.delete\(evt\.target\); \}\);/,
    'a new frame edit starts without the stale mark',
  );
  // 印を付ける所は 1 つだけ
  assert.equal((mapEdit.match(/staleMapGestures\.add\(/g) ?? []).length, 1, 'the stale mark is set in exactly one place');
});

check('the host guide states the values a host maker cannot read from the types', async () => {
  const hostName = read('src/plugins/hostVersion.ts').match(/EDITOR_HOST_NAME = "([^"]+)"/)[1];
  const limits = read('src/plugins/limits.ts');
  assert.match(limits, /answerTimeoutMs: 30000,/);
  assert.match(read('src/plugins/callPlugin.ts'), /const RESULT_MAX_DEPTH = 16;/);
  for (const file of ['docs/plugin-registry.md', 'docs/plugin-registry.ja.md']) {
    const guide = read(file);
    // requires.host の鍵の名前
    assert.ok(guide.includes(`requires.host["${hostName}"]`), `${file} names the requires.host key`);
    // kind の値
    assert.ok(guide.includes('`kind`') && guide.includes('`"editor"`'), `${file} says which kind is accepted`);
    // 答えは JSON の値だけ
    assert.ok(guide.includes('JSON') && guide.includes('`undefined`') && guide.includes('16'), `${file} says that answers are JSON values only`);
    // canRun と検証器の時間・時間切れの無い pick
    assert.ok(guide.includes('`canRun`') && guide.includes('`verify`'), `${file} mentions the canRun and verify waits`);
  }
  const english = read('docs/plugin-registry.md');
  assert.match(english, /## Answers are JSON values/);
  assert.match(english, /`canRun` question gives\s+up after 30 seconds/);
  assert.match(english, /`verify` .*30 seconds/s);
  assert.match(english, /`asset` and `iiifImport` .*no time limit/s);
  // 配列は要素だけを写す（配列そのものに足した欄・記号のキーは、写しに入らないだけで、答えは捨てない）
  assert.match(english, /an\s+object with a symbol key/);
  assert.match(english, /Of an array only its elements are copied/);
  assert.match(read('docs/plugin-registry.ja.md'), /記号のキーを持つオブジェクト/);
  assert.match(read('docs/plugin-registry.ja.md'), /配列は要素だけを写し/);
  // 契約のコメントは、同じ事を言う
  const contract = read('src/plugins/contract.ts');
  assert.doesNotMatch(contract, /structured clone/, 'the contract comment no longer promises structured clone');
  assert.match(contract, /JSON の値だけ/);
});

check('the fields that commit on leaving are marked, and the tile URL field commits on change', async () => {
  const mapEdit = read('src/views/MapEdit.vue');
  const templateSource = readMapEditBundle(root).template;
  assert.ok(templateSource.startsWith('\n<template>'), 'the template block is found');
  // 欄を出た時に確定する欄: v-model.lazy を持つか、「:value= と @change= の両方を持ち、
  // チェックボックス・ラジオでない」input/textarea の開始タグを全部挙げる
  const startTags = [...templateSource.matchAll(/<(?:input|textarea)\b[^>]*>/g)].map((match) => match[0]);
  // 地図の文書の外の欄（CSV の列の欄）は、CSV の取り込みを確認の画面（GcpCsvImportDialog）へ移したので、もう無い（Editor#78）
  const outsideNames = [];
  const commitTags = startTags.filter(
    (tag) =>
      /\bv-model\.lazy\b/.test(tag)
      || (/:value=/.test(tag) && /@change=/.test(tag) && !/type="checkbox"/.test(tag) && !/type="radio"/.test(tag)),
  );
  assert.equal(commitTags.length, 5, 'five fields commit on leaving the field');
  const markedNames = [];
  for (const tag of commitTags) {
    const mark = tag.match(/data-pending-entry="([^"]*)"/);
    if (mark) {
      markedNames.push(mark[1]);
    } else {
      const bound = tag.match(/v-model\.lazy(?:\.number)?="([^"]+)"/) ?? tag.match(/:value="([^"]+)"/);
      assert.ok(bound, 'a field that commits on leaving is bound with v-model.lazy or :value');
      assert.ok(outsideNames.includes(bound[1]), `a field without the mark must be outside the map document: ${bound[1]}`);
    }
  }
  assert.deepEqual(
    [...markedNames].sort(),
    ['editingLat', 'editingLong', 'editingX', 'editingY', 'tileUrl'],
    'the five marks name the five fields of the map document',
  );
  // 結びついた値の表の鍵は、印の名前とちょうど同じ
  const table = extract(mapEdit, 'const committedFieldText', 'const mapActions = usePluginActions(', 'committedFieldText');
  const tableKeys = [...table.matchAll(/(?:^|\n)\s*(\w+):\s*\(\)\s*=>/g)].map((match) => match[1]);
  assert.deepEqual([...tableKeys].sort(), [...markedNames].sort(), 'the table keys are exactly the marked names');
  // 印を持つ欄は、どれも v-model.lazy で結び、:value は併用しない
  const markedTags = startTags.filter((tag) => /data-pending-entry=/.test(tag));
  assert.equal(markedTags.length, 5, 'five inputs carry the mark');
  for (const tag of markedTags) {
    assert.match(tag, /v-model\.lazy/, 'a marked field is bound with v-model.lazy');
    assert.doesNotMatch(tag, /:value=/, 'a marked field must not also bind :value');
  }
  // 地図タイル URL の欄は、確定の受け口（@change）を持つ
  const tileUrlTag = startTags.find((tag) => /data-testid="map-tile-url"/.test(tag));
  assert.ok(tileUrlTag, 'the tile URL field is found');
  assert.match(tileUrlTag, /@change="onTileUrlCommitted"/, 'the tile URL field commits on change');
  // 確定して着地を待っている数は、IIIF の早い戻りの後ろで 1 足し、finally で 1 引く
  const committed = extract(mapEdit, 'const onTileUrlCommitted = async', 'const loadMapTiles', 'onTileUrlCommitted');
  assert.match(
    committed,
    /if \(iiifDeliveryMap\.value\) return;\s*pendingTileUrlCommits\.value \+= 1;/,
    'the count is taken right after the IIIF early return',
  );
  assert.match(committed, /try \{[\s\S]*?\} finally \{\s*pendingTileUrlCommits\.value -= 1;\s*\}/, 'the count is always given back');
  assert.match(committed, /refreshRuntimeTileUrl\(next, \{ applyUrl: true, exchange: true \}\)/);
});

check('the asset list is wired to the row place', async () => {
  const assetList = read('src/views/AssetList.vue');
  const assetMasterList = read('src/components/assets/AssetMasterList.vue');
  const setup = extract(assetList, 'const assetActions = usePluginActions({', '\n});\n', 'assetActions');
  assert.match(setup, /place: "assetList\.row",\s*targetKind: "asset",/);
  assert.match(setup, /isClean: \(uid\) => !effectiveDraftUids\.value\.has\(uid\),/, 'a row with a draft is not clean');
  assert.match(setup, /isSameTarget: \(\) => true,/);
  assert.match(
    setup,
    /refresh: async \(uid\) => \{\s*\/\/[^\n]*\n\s*if \(isUnmounted\) return 'reloaded';\s*\/\/[^\n]*\n\s*const scroller = masterList\.value\?\.scrollElement \?\? null;\s*const top = scroller\?\.scrollTop \?\? 0;\s*await masterList\.value\?\.reload\(\);\s*await refreshDraftsNow\(\);\s*await nextTick\(\);\s*if \(isUnmounted \|\| !scroller\) return 'reloaded';\s*scroller\.scrollTop = top;\s*\/\/[^\n]*\n\s*const row = \[\.\.\.scroller\.querySelectorAll<HTMLElement>\('\[data-resource-uid\]'\)\]\.find\(\(el\) => el\.dataset\.resourceUid === uid\);\s*if \(row\) revealInScroller\(row\);\s*return 'reloaded';\s*\},/,
    'reload the list and the draft marks, only while mounted, and say that it reloaded',
  );
  // 一覧を取り直したら、表示中の行をまとめて聞き直す
  assert.match(extract(assetList, 'function onLoaded', '\n}\n', 'onLoaded'), /assetActions\.requery\(rows\.map\(\(row\) => row\.uid\)\);/);
  const rowActions = extract(assetList, 'const pluginRowActions = computed', '\n});\n', 'pluginRowActions');
  assert.match(rowActions, /if \(assetActions\.busy\.value\) return byRow;/, 'no action is offered while one is running');
  assert.match(rowActions, /const state = assetActions\.stateOf\(action\.name, row\.uid\);\s*if \(!state\.shown\) continue;/);
  assert.match(
    rowActions,
    /key: `plugin:\$\{action\.name\}`,\s*labelKey: "",\s*label: action\.title,\s*destructive: false,\s*enabled: state\.enabled,\s*reason: state\.enabled \? undefined : state\.reason,/,
    'a plugin action is not painted as destructive; a row that cannot run it shows the reason',
  );
  assert.match(assetList, /async function runAssetAction\(name: string, row: ImageAssetRow\): Promise<void> \{\s*await assetActions\.run\(name, row\.uid\);\s*\}/);
  assert.match(assetList, /:plugin-row-actions="pluginRowActions"\s+@plugin-action="runAssetAction"/);
  assert.match(assetList, /onBeforeUnmount\(\(\) => \{\s*isUnmounted = true;/);
  assert.match(
    assetList,
    /<ProgressModal\s+:visible="assetActions\.running\.value"\s+:text="assetActions\.unresponsive\.value \? 'plugin_action\.unresponsive' : 'plugin_action\.progress'"\s+:percent="assetActions\.progress\.value\.percent \?\? 100"\s+progress-text=""\s+:message="assetActions\.progress\.value\.message"\s+:enable-close="assetActions\.unresponsive\.value"\s+:close-label="t\('common\.close'\)"\s+@close="assetActions\.closeUnresponsive\(\)"\s+\/>/,
  );
  // 操作の口のための聞き手は、この画面にはもう無い
  assert.doesNotMatch(assetList, /addEventListener|removeEventListener|refreshMoveTarget/);

  assert.match(assetMasterList, /pluginRowActions\?: Record<string, ResourceListAction\[\]> \| null;/);
  assert.match(assetMasterList, /:extra-actions="pluginRowActions\?\.\[asset\.uid\] \?\? NO_ROW_ACTIONS"/);
  assert.match(assetMasterList, /"plugin-action": \[name: string, row: ImageAssetRow\];/);
  assert.match(assetMasterList, /if \(key\.startsWith\("plugin:"\)\) emit\("plugin-action", key\.slice\("plugin:"\.length\), asset\);/);
});

check('the map list is wired to the row place', async () => {
  const mapList = read('src/views/MapList.vue');
  const gridCard = read('src/components/resource-list/ResourceGridCard.vue');
  const setup = extract(mapList, 'const mapActions = usePluginActions({', '\n});\n', 'mapActions');
  assert.match(setup, /place: "mapList\.row",\s*targetKind: "map",/);
  assert.match(setup, /isClean: \(uid\) => !hasDraft\(uid\),/, 'a row with a draft is not clean');
  assert.match(setup, /await restore\(Math\.max\(1, batchesLoaded\.value\)\);\s*if \(state\.value === "error"\) throw new Error/, 'a failed re-read is refused');
  const rowActions = extract(mapList, 'const pluginRowActions = computed', '\n});\n', 'pluginRowActions');
  assert.match(rowActions, /if \(mapActions\.busy\.value\) return byRow;/, 'no action is offered while one is running');
  assert.match(rowActions, /if \(actions\.length === 0\) return byRow;/, 'with no registration nothing is added');
  assert.match(rowActions, /destructive: false,/, 'a plugin action is not painted as destructive');
  assert.match(mapList, /:extra-actions="pluginRowActions\[vm\.uid\] \?\? NO_ROW_ACTIONS"/);
  assert.match(mapList, /if \(key\.startsWith\("plugin:"\)\) \{ await mapActions\.run\(key\.slice\("plugin:"\.length\), vm\.uid\); return; \}/);
  assert.match(mapList, /onBeforeUnmount\(\(\) => \{ isUnmounted = true;/);
  assert.match(mapList, /<ProgressModal\s+:visible="mapActions\.running\.value"/);
  assert.match(gridCard, /\.\.\.props\.extraActions\]/);
  assert.doesNotMatch(mapList + gridCard, /v-html|innerHTML/);
});

check('the app list is wired to the header place', async () => {
  const appList = read('src/views/AppList.vue');
  const setup = extract(appList, 'const appActions = usePluginActions({', '\n});\n', 'appActions');
  assert.match(setup, /place: "appList\.header",\s*targetKind: "appList",/);
  assert.match(setup, /isClean: \(\) => true,/, 'there is no draft for the list itself');
  assert.doesNotMatch(setup, /targetLabel/, 'the one target has no label');
  assert.match(setup, /await restore\(Math\.max\(1, batchesLoaded\.value\)\);/, 'the loaded range is read again, keeping the filters');
  assert.match(setup, /if \(state\.value === "error"\) throw new Error/, 'a failed re-read is refused');
  assert.match(appList, /const APP_LIST_TARGET_UID = "appList";/);
  assert.match(appList, /appActions\.setVisible\(\[APP_LIST_TARGET_UID\]\);/, 'the target does not depend on the number of apps');
  assert.match(appList, /<ImportSlot kind="app"[^>]*\/>(?:\s*<!--[\s\S]*?-->)?\s*<div\s+v-for="action in appHeaderActions"/,
    'the actions come right after the import button; with nothing to show, nothing is added');
  assert.match(appList, /:disabled="!action\.state\.enabled \|\| appActions\.busy\.value"/);
  assert.match(appList, /<ProgressModal\s+:visible="appActions\.running\.value"/);
  assert.match(appList, /onBeforeUnmount\(\(\) => \{ isUnmounted = true;/);
  assert.doesNotMatch(appList, /v-html|innerHTML/);
});

check('plugin functions are reached through the wrapper only, and screens do not read the table or the entry point', async () => {
  const files = fs
    .readdirSync(path.join(root, 'src'), { recursive: true })
    .map((file) => path.join('src', String(file)).split(path.sep).join('/'))
    .filter((file) => /\.(ts|vue)$/.test(file));
  assert.ok(files.includes('src/composables/usePluginActions.ts'));
  const inPlugins = (file) => file.startsWith('src/plugins/');
  for (const file of files) {
    const source = read(file);
    assert.doesNotMatch(source, /\.canRun\(/, `${file} must not call canRun directly`);
    if (!inPlugins(file)) {
      const all = source.match(/implOf\(/g) ?? [];
      const wrapped = source.match(/takePluginFunction\(port\.implOf\(/g) ?? [];
      assert.equal(all.length, wrapped.length, `${file}: implOf( may appear only as the first argument of takePluginFunction(`);
      assert.doesNotMatch(source, /getEditorPluginTable/, `${file} must not read the table itself`);
    }
    if (file !== 'src/plugins/install.ts' && file !== 'src/main.ts') {
      assert.doesNotMatch(source, /maplatEditor/, `${file} must not read the entry point global`);
    }
  }
  assert.equal((read('src/main.ts').match(/maplatEditor/g) ?? []).length, 1, 'src/main.ts names the entry point in one comment only');
});

check('texts from a plugin are never rendered as HTML', async () => {
  for (const file of [
    'src/composables/usePluginActions.ts',
    'src/views/AssetList.vue',
    'src/components/assets/AssetMasterList.vue',
    'src/components/resource-list/ResourceActionMenu.vue',
    'src/components/ProgressModal.vue',
  ]) {
    assert.doesNotMatch(read(file), /v-html|innerHTML/, `${file} must not render HTML`);
  }
  // 地図の編集の画面は、プラグインの文を出す所（ヘッダーのボタンと理由）だけを見る
  const mapEdit = read('src/views/MapEdit.vue');
  assert.doesNotMatch(extract(mapEdit, '<div v-for="action in mapHeaderActions"', '</div>', 'header actions'), /v-html|innerHTML/);
  assert.doesNotMatch(read('src/components/editor-ui/ContextHelp.vue'), /html:/);
});

check('the old ports are gone', async () => {
  const needles = /moveTarget|ExternalMoveTarget|canMove|useExternalMove|move_external|move-external|map-move-external/;
  const walk = (dir) =>
    fs.existsSync(path.join(root, dir))
      ? fs
          .readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
      : [];
  let scanned = 0;
  for (const dir of ['src', 'electron', 'tests', 'docs', 'public/locales']) {
    for (const file of walk(dir)) {
      if (!/\.(ts|vue|js|mjs|cjs|json|md|html|css)$/.test(file)) continue;
      scanned += 1;
      const hit = read(file).match(needles);
      assert.equal(hit, null, `${file} still has ${hit?.[0]}`);
    }
  }
  assert.ok(scanned > 100, 'the scan must cover the sources');
  const types = read('src/electron.d.ts');
  // 選ぶ側の口は、もう 1 つも無い（選び元は、登録の表からだけ来る）
  assert.equal((types.match(/externalSource\?: /g) ?? []).length, 0);
});

check('package.json has the smoke and the e2e script', async () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.equal(scripts['smoke:plugin-actions'], 'node scripts/plugin-actions-smoke.mjs');
  assert.equal(
    scripts['test:e2e:plugin-actions'],
    'node scripts/ensure-electron.mjs && pnpm run build && playwright test tests/e2e/plugin-actions.spec.ts',
  );
});

await runCases('Part 3 (source shape)');
if (failedChecks > 0) {
  console.error(`plugin-actions smoke: ${failedChecks} check(s) failed`);
  process.exit(1);
}
console.log('plugin-actions smoke: ok');
