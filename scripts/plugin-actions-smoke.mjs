// プラグインの操作（地図の編集の画面のヘッダーと、アセットの一覧の行のメニュー）の smoke。
// Part 1: プラグインの実装の関数を呼ぶ包み（src/plugins/callPlugin.ts）を vite で束ね、node で動かす。
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (file) => JSON.stringify(path.join(root, 'src', file));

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

async function runCases(label) {
  const failures = [];
  for (const { title, fn, after } of cases.splice(0)) {
    captureErrors();
    try {
      await fn();
      await flush();
      if (after) await after();
      assert.equal(unhandledRejections, 0, 'no rejection may be left unhandled');
    } catch (error) {
      failures.push({ title, error });
      unhandledRejections = 0;
    } finally {
      releaseErrors();
    }
  }
  for (const { title, error } of failures) {
    console.error(`FAILED: ${title}\n${error?.stack ?? error}\n`);
  }
  if (failures.length > 0) {
    console.error(`plugin-actions smoke ${label}: ${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log(`plugin-actions smoke ${label}: ok`);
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

await runCases('Part 1 (the call wrapper)');
console.log('plugin-actions smoke: ok');
