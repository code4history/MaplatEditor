// 選び元（アセットを選ぶ画面と、IIIF から取り込む画面で、プラグインが差し出す置き場から選ぶ）の smoke。
// 頭の部分: 選ぶ画面の部品と、まだ今の口のままの地図画像の選び元の、ソースの形を正規表現で固定する。
// Part 1: 一覧の項目の画像の URL の検査（src/plugins/thumbnailUrl.ts）を vite で束ね、node で動かす。
// Part 2: 合成部品（src/composables/usePluginSources.ts）を、試験ごとに作った登録の表につないで動かす。
// Part 3: 画面と部品のソースの形を、文字列の照合で固定する。
// プラグインの操作（ヘッダーのボタンと、行のメニュー）は plugin-actions-smoke.mjs が見る。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { mock } from 'node:test';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';
import { readViewSource } from './lib/mapedit-bundle.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readViewSource(file, root);

function extract(source, startText, endText, label) {
  const start = source.indexOf(startText);
  const end = source.indexOf(endText, start + startText.length);
  assert.ok(start >= 0, `${label}: start marker was not found`);
  assert.ok(end > start, `${label}: end marker was not found`);
  return source.slice(start, end);
}

const types = read('src/electron.d.ts');
const mapEdit = read('src/views/MapEdit.vue');
const assetPicker = read('src/components/AssetPicker.vue');
const iiifDialog = read('src/components/mapedit/IiifImportDialog.vue');
const pickerDialog = read('src/components/ExternalItemPickerDialog.vue');
const browser = read('src/components/ExternalItemBrowser.vue');
const mapImagePicker = read('src/components/MapImagePicker.vue');
const packageJson = JSON.parse(read('package.json'));

// --- 型: 選び元を差し出す口と、その型は、もう 1 つも無い ---
assert.doesNotMatch(types, /ExternalItemList|MapImageExternalSource|MapImageExternalItem|MapImageDeliveryResult/, 'the types of the old map image port are gone');
assert.equal((types.match(/externalSource\?: /g) ?? []).length, 0, 'no screen reads a source port from the host any more');

// --- 地図の編集の画面 ---
// 表は合成部品の中からだけ読む（画面は選び元の一覧の変わりを、表の知らせで受ける。focus・pointerover で読み直さない）
assert.equal((mapEdit.match(/usePluginSources\(/g) ?? []).length, 1);
assert.match(mapEdit, /const mapImageSources = usePluginSources\(\{ place: 'mapImage', mapUid: \(\) => mapUid\.value \|\| newMapUid \}\);/);
assert.doesNotMatch(mapEdit, /getEditorPluginTable|getEditorPluginHostPort/);
assert.doesNotMatch(mapEdit, /(?:add|remove)EventListener\('(?:focus|pointerover|pointerenter)'/, 'the screen no longer listens for focus or pointer movement to re-read a port');
assert.doesNotMatch(mapEdit, /readExternalSource|refreshExternalSource|hasExternalSource|onExternalSourceOpportunity/);

// --- 選ぶ画面（一覧の部品は共通） ---
for (const [name, source] of [['MapImagePicker', mapImagePicker], ['AssetPicker', assetPicker], ['ExternalItemPickerDialog', pickerDialog]]) {
  assert.match(source, /import ExternalItemBrowser from "\.\/ExternalItemBrowser\.vue";/, `${name} must use the shared ExternalItemBrowser`);
  assert.doesNotMatch(source, /\.list\(\{/, `${name} must not call list() itself`);
}
// 選んでいる間は一覧を押せない（選ぶ画面が渡し、共通の部品がボタンに付ける）
assert.match(browser, /data-testid="external-item"[\s\S]*?:disabled="disabled"[\s\S]*?@click="emit\('pick', item\.id\)"/);
// 選ぶ画面: 連打で 2 回選ばない・選んだ後に閉じない
assert.match(extract(pickerDialog, 'function onPick', '\n}\n', 'onPick'), /if \(done\) return;\s*done = true;\s*emit\("pick", id\);/);
assert.match(extract(pickerDialog, 'function onClose', '\n}\n', 'onClose'), /if \(done\) return;\s*done = true;\s*emit\("close"\);/);
assert.doesNotMatch(pickerDialog, /\.stop(Immediate)?Propagation\(/, 'stopPropagation on a window listener does nothing');

// --- 文言（11 言語）と登録 ---
const locales = fs.readdirSync(path.join(root, 'public/locales'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
assert.equal(locales.length, 11);
for (const locale of locales) {
  const tr = JSON.parse(read(`public/locales/${locale}/translation.json`));
  for (const key of ['search_placeholder', 'load_failed', 'pick_failed', 'pick_withdrawn']) {
    assert.equal(typeof tr.plugin_source?.[key], 'string', `${locale} is missing plugin_source.${key}`);
  }
  assert.equal(tr.external_source, undefined, `${locale} still has the old key`);
}
assert.equal(packageJson.scripts['smoke:plugin-sources'], 'node scripts/plugin-sources-smoke.mjs');
console.log('plugin-sources smoke head (source shape of the shared parts): ok');

// ---------------------------------------------------------------------------
// 道具（題の名前つきで落とす。ほかの smoke の中身は import しない）
// ---------------------------------------------------------------------------
const src = (file) => JSON.stringify(path.join(root, 'src', file));
const workDir = await makeSmokeScratch('plugin-sources-');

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

/** 握られなかった拒否を数える（どの題でも 0 のままであること） */
let unhandledRejections = 0;
process.on('unhandledRejection', () => {
  unhandledRejections += 1;
});

/** console.error を、題の間だけ記録に替える（包みと表は、失敗を開発者向けの記録に出す） */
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

const cases = [];
/** 題を足す */
function check(title, fn) {
  cases.push({ title, fn });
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
  for (const { title, fn } of cases.splice(0)) {
    captureErrors();
    runningTitle = title;
    try {
      await fn();
      await flush();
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
  if (failures.length > 0) console.error(`plugin-sources smoke ${label}: ${failures.length} check(s) failed`);
  else console.log(`plugin-sources smoke ${label}: ok`);
}

// ---------------------------------------------------------------------------
// Part 1: 一覧の項目の画像の URL の検査
// ---------------------------------------------------------------------------
const thumbnail = await bundle('thumbnail', `export * from ${src('plugins/thumbnailUrl.ts')};\n`);
const { checkedThumbnailUrl } = thumbnail;

// 基準にするページの URL。https のページ・http のページ・デスクトップ版のページ・基準なし
const PAGES = {
  https: 'https://editor.example/app/index.html',
  http: 'http://localhost:5173/',
  desktop: 'app://bundle/index.html',
  none: undefined,
};

/** 値 1 つを 4 つの基準に当てる。expected は、基準の名前 → 返るはずの URL（書いていない基準は null） */
function thumbnailRow(title, values, expected) {
  check(`thumbnail: ${title}`, async () => {
    for (const value of values) {
      for (const [page, pageHref] of Object.entries(PAGES)) {
        const want = typeof expected === 'function' ? expected(value, page) : (expected[page] ?? null);
        assert.equal(
          checkedThumbnailUrl(value, pageHref),
          want,
          `${JSON.stringify(value)} on the ${page} page`,
        );
      }
    }
  });
}
const everywhere = (url) => ({ https: url, http: url, desktop: url, none: url });
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

thumbnailRow('an https URL is shown as it is', ['https://img.example/a.png'], everywhere('https://img.example/a.png'));
thumbnailRow('an http URL on another host is refused', ['http://img.example/a.png'], {});
thumbnailRow('a path from the root is resolved against an http(s) page, and refused on the desktop page', ['/api/thumb/1'], {
  https: 'https://editor.example/api/thumb/1',
  http: 'http://localhost:5173/api/thumb/1',
});
thumbnailRow('a relative path is resolved against an http(s) page, and refused on the desktop page', ['thumb/1'], {
  https: 'https://editor.example/app/thumb/1',
  http: 'http://localhost:5173/thumb/1',
});
thumbnailRow('a scheme-relative URL is judged after it is resolved', ['//other.example/x'], { https: 'https://other.example/x' });
thumbnailRow('a tab between two slashes does not hide another host', ['/\t/other.example/x'], { https: 'https://other.example/x' });
thumbnailRow('a leading line break is removed before resolving, and the resolved URL is returned', ['\n/api/x'], {
  https: 'https://editor.example/api/x',
  http: 'http://localhost:5173/api/x',
});
thumbnailRow('a png data URL is shown', [PNG], everywhere(PNG));
thumbnailRow(
  'raster data URLs are matched without regard to case (webp, jpeg, gif)',
  ['DATA:IMAGE/WEBP;base64,AAAA', 'data:image/JPEG;base64,AAAA', 'data:image/gif,R0lGOD'],
  (value) => value.replace(/^DATA:/, 'data:'),
);
thumbnailRow('an svg data URL is refused', ['data:image/svg+xml,<svg/>'], {});
thumbnailRow('a tab inside the scheme does not hide an svg data URL', ['da\tta:image/svg+xml,<svg/>'], {});
thumbnailRow('a data URL without a comma is refused', ['data:image/png'], {});
thumbnailRow('a data URL that is not an image is refused', ['data:text/html,<p>'], {});
thumbnailRow('a script URL is refused, with or without a tab inside the scheme', ['javascript:alert(1)', 'java\tscript:alert(1)'], {});
thumbnailRow('blob and file URLs are refused', ['blob:https://editor.example/1', 'file:///etc/passwd'], {});
thumbnailRow(
  'a value that is empty after trimming is not resolved (it would resolve to the page itself)',
  ['', ' ', '\t', '\n', '\u3000', '\uFEFF', '\u00A0'],
  {},
);
thumbnailRow('a value that cannot be resolved is refused', ['https://'], {});
thumbnailRow('a value that is not a string is refused', [null, 1, {}, [], undefined, true], {});
thumbnailRow('two backslashes are judged after they are resolved', ['\\\\other.example\\x'], { https: 'https://other.example/x' });
thumbnailRow('a value that resolves to the page itself or its parent passes on an http(s) page', ['#', '?q=1', '.'], (value, page) => {
  const table = {
    https: { '#': 'https://editor.example/app/index.html#', '?q=1': 'https://editor.example/app/index.html?q=1', '.': 'https://editor.example/app/' },
    http: { '#': 'http://localhost:5173/#', '?q=1': 'http://localhost:5173/?q=1', '.': 'http://localhost:5173/' },
  };
  return table[page]?.[value] ?? null;
});
thumbnailRow('a space after the type, or before the type, of a raster data URL is refused', [
  'data:image/png ;base64,AAAA',
  'data: image/png;base64,AAAA',
], {});
thumbnailRow('a raster data URL with parameters after the type is shown whatever the parameters are', [
  'data:image/png;base64;x=y,AAAA',
  'data:image/png;,AAAA',
  'data:image/jpeg;charset=utf-8;base64,AAAA',
  'data:image/png;image/svg+xml,<svg/>',
], (value) => value);
thumbnailRow('an svg data URL is refused even with a raster type in its parameters, and an upper-case type does not hide the svg', [
  'data:image/svg+xml;image/png,<svg/>',
  'DATA:IMAGE/SVG+XML,<svg/>',
], {});
thumbnailRow('a data URL whose type name is close to a raster one is refused', [
  'data:image/png+xml,AAAA',
  'data:image/pngx,AAAA',
  'data:image/bmp,AAAA',
  'data:text/html;image/png,AAAA',
], {});
check('thumbnail: a page URL that cannot be read counts as no page', async () => {
  assert.equal(checkedThumbnailUrl('/api/thumb/1', 'not a url'), null);
  assert.equal(checkedThumbnailUrl('https://img.example/a.png', 'not a url'), 'https://img.example/a.png');
});

await runCases('Part 1 (thumbnail URLs)');

// ---------------------------------------------------------------------------
// Part 2: 合成部品（src/composables/usePluginSources.ts）を、試験ごとに作った登録の表につないで動かす。
// プラグインは契約どおり registry.register(manifest, impl) で登録する。置き場は 2 つとも回す
// （置き場で違うのは、選んだ時の答えの形だけ）。
// 題の中では、実時間を「待てば起きているはず」の形で使わない。順を作るのは、作り物のプラグインが持つ
// 「答えを後から決める口」（deferred）で、結果は、マイクロタスクを全部流した後の箱（track）で見る。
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
const S = await bundle(
  'sources',
  [
    'export { effectScope } from "vue";',
    'export { i18next } from "i18next-vue";',
    `export { usePluginSources } from ${src('composables/usePluginSources.ts')};`,
    `export { createEditorPluginRegistry } from ${src('plugins/registry.ts')};`,
    '',
  ].join('\n'),
  { 'i18next-vue': stubFile },
);

const HOST_VERSION = '1.3.0';
const NAME = '@example/alpha/shelf';
const TITLE = { ja: '棚', en: 'Shelf' };
const PICK_FAILED = 'plugin_source.pick_failed';
const PAGE = 'https://editor.example/app/index.html';
const ENTITLED = { entitlement: { productId: 'example-product', requiredEntitlement: 'example-feature' } };
const DROPPED = { kind: 'dropped' };
const GONE = { kind: 'gone' };
const FAILED = { kind: 'failed', message: PICK_FAILED };

const pendingTimers = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Promise の結果を箱に入れる。決まるのを待たずに、flush の後で箱を見る（決まらない Promise で題が止まらない） */
function track(promise) {
  const box = { settled: false, ok: null, value: undefined };
  promise.then(
    (value) => {
      box.settled = true;
      box.ok = true;
      box.value = value;
    },
    () => {
      box.settled = true;
      box.ok = false;
    },
  );
  return box;
}

function makeTable(limits = {}) {
  return S.createEditorPluginRegistry({ hostVersion: HOST_VERSION, limits: { answerTimeoutMs: 60, ...limits } });
}

const sourceOf = (place, overrides = {}) => ({ id: 'shelf', title: { ...TITLE }, place, ...overrides });

function manifestOf(id, sources, extra = {}) {
  return {
    manifestVersion: 1,
    id,
    version: '1.0.0',
    name: 'Example',
    kind: 'editor',
    license: 'LicenseRef-Example-Internal',
    contributes: { editor: { sources } },
    ...extra,
  };
}

const item = (id, overrides = {}) => ({
  id,
  title: `Item ${id}`,
  thumbnailUrl: null,
  width: 10,
  height: 20,
  publishable: true,
  ...overrides,
});

/** 置き場ごとに違うのは、選んだ時の答えの形だけ */
const PLACES = {
  asset: {
    good: () => ({ uid: 'asset-1' }),
    value: 'asset-1',
    other: () => ({ uid: 'asset-2' }),
    otherValue: 'asset-2',
  },
  iiifImport: {
    good: () => ({ url: 'https://iiif.example/1/info.json' }),
    value: 'https://iiif.example/1/info.json',
    other: () => ({ url: 'https://iiif.example/2/info.json' }),
    otherValue: 'https://iiif.example/2/info.json',
  },
  mapImage: {
    good: () => ({ delivery: { type: 'iiifImage', url: 'https://iiif.example/1' }, width: 100, height: 200 }),
    value: { delivery: { type: 'iiifImage', url: 'https://iiif.example/1' }, width: 100, height: 200, warnings: [] },
    other: () => ({ delivery: { type: 'iiifImage', url: 'https://iiif.example/2' }, width: 300, height: 400 }),
    otherValue: { delivery: { type: 'iiifImage', url: 'https://iiif.example/2' }, width: 300, height: 400, warnings: [] },
  },
};

/** 題を、置き場ごとに 1 つずつ足す */
function bothPlaces(title, fn) {
  for (const place of Object.keys(PLACES)) check(`${title} [${place}]`, () => fn(place, PLACES[place]));
}

/**
 * 模したプラグインを登録する。state.list・state.pick を書き換えて振る舞いを変える。
 * log には、呼ばれた時の引数の写し・引数そのもの・this を残す。
 */
function plugin(table, place, options = {}) {
  const id = options.id ?? '@example/alpha';
  const sources = options.sources ?? [sourceOf(place)];
  const log = { list: [], pick: [] };
  const state = {
    list: options.list ?? (() => Promise.resolve({ items: [item('a')] })),
    pick: options.pick ?? (() => Promise.resolve(PLACES[place]?.good() ?? {})),
  };
  const impl = { sources: {} };
  for (const declaration of sources) {
    impl.sources[declaration.id] = {
      list(args) {
        log.list.push({ source: declaration.id, args: structuredClone(args), raw: args, self: this });
        return state.list(args, declaration.id);
      },
      pick(pickedId, context) {
        log.pick.push({ source: declaration.id, id: pickedId, context: structuredClone(context), raw: context, self: this });
        return state.pick(pickedId, context, declaration.id);
      },
    };
  }
  const used = options.impl ?? impl;
  const off = table.registry.register(manifestOf(id, sources, { version: options.version ?? '1.0.0', ...options.extra }), used);
  return { id, off, log, state, impl: used };
}

/** 合成部品を 1 つ作る。表・時間・ページの URL は、試験が渡す */
function compose(table, place, extra = {}) {
  const scope = S.effectScope();
  // 地図の画像を選ぶ置き場だけが、pick の引数に地図の uid を持つ（画面が関数で渡す）
  const mapUid = place === 'mapImage' ? { mapUid: () => 'map-1' } : {};
  const api = scope.run(() =>
    S.usePluginSources({ place, port: table.port, limits: { answerTimeoutMs: 60 }, pageHref: () => PAGE, ...mapUid, ...extra }),
  );
  return { api, scope };
}

/** プラグインを 1 つ登録し、合成部品を作って、その選び元を開く */
function opened(place, options = {}) {
  const table = options.table ?? makeTable();
  const p = plugin(table, place, options);
  const { api, scope } = compose(table, place, options.compose);
  assert.equal(api.open(NAME), true, 'the source opens');
  return { table, p, api, scope, port: api.listPort.value };
}

/** 欄を読まれた回数を数える実装の組。関数は読みのたびに別の物を返し、どの読みの関数が呼ばれたかを残す */
function countingImpl(place) {
  const reads = { group: 0, id: 0, list: 0, pick: 0 };
  const called = { list: [], pick: [] };
  const self = {};
  Object.defineProperty(self, 'list', {
    enumerable: true,
    get() {
      reads.list += 1;
      const read = reads.list;
      return () => {
        called.list.push(read);
        return Promise.resolve({ items: [] });
      };
    },
  });
  Object.defineProperty(self, 'pick', {
    enumerable: true,
    get() {
      reads.pick += 1;
      const read = reads.pick;
      return () => {
        called.pick.push(read);
        return Promise.resolve(PLACES[place].good());
      };
    },
  });
  const group = {};
  Object.defineProperty(group, 'shelf', {
    enumerable: true,
    get() {
      reads.id += 1;
      return self;
    },
  });
  const impl = {};
  Object.defineProperty(impl, 'sources', {
    enumerable: true,
    get() {
      reads.group += 1;
      return group;
    },
  });
  return { impl, reads, called };
}

/**
 * list か pick の欄を getter にした実装の組。hook は、arm() の後の最初の 1 回の読みの中で呼ばれる
 * （登録のときの検査の読みでは呼ばれない）。calls には、呼ばれた関数の名前と最初の引数を残す。
 */
function getterImpl(place, name, hook, answers = {}) {
  const calls = [];
  let armed = false;
  const functions = {
    list: (args) => {
      calls.push(['list', args.q]);
      return answers.list ? answers.list(args) : Promise.resolve({ items: [item(String(args.q))] });
    },
    pick: (pickedId) => {
      calls.push(['pick', pickedId]);
      return answers.pick ? answers.pick(pickedId) : Promise.resolve(PLACES[place].good());
    },
  };
  const self = {};
  for (const key of ['list', 'pick']) {
    Object.defineProperty(self, key, {
      enumerable: true,
      get() {
        if (key === name && armed) {
          armed = false;
          hook();
        }
        return functions[key];
      },
    });
  }
  return {
    impl: { sources: { shelf: self } },
    calls,
    arm() {
      armed = true;
    },
  };
}

/** 権利の検証器の作り物。gate を置いている間は、答えをそこで待たせる。notify() は「権利が変わった」と知らせる */
function makeVerifier() {
  const listeners = new Set();
  const verifier = {
    verdict: { allowed: true },
    gate: null,
    api: {
      verify: () => (verifier.gate ? verifier.gate.promise : Promise.resolve(verifier.verdict)),
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    notify() {
      for (const listener of [...listeners]) listener();
    },
  };
  return verifier;
}

const states = (table) => table.port.list().map((entry) => entry.state);
const names = (api) => api.sources.value.map((source) => source.name);

// --- 開く -------------------------------------------------------------------

bothPlaces('opening re-reads the table without waiting for a notice', async (place) => {
  const table = makeTable();
  const { api } = compose(table, place);
  assert.deepEqual(api.sources.value, []);
  assert.equal(api.open(), false);
  const p = plugin(table, place);
  // 知らせは、まだ届いていない
  assert.equal(api.open(), true);
  assert.deepEqual(api.sources.value, [{ name: NAME, title: '棚' }]);
  assert.equal(api.selected.value, null, 'opening without a name opens no source');
  assert.equal(api.listPort.value, null);
  assert.equal(api.open(NAME), true);
  assert.deepEqual(api.selected.value, { name: NAME, title: '棚' });
  p.off();
  assert.equal(api.open(NAME), false, 'a source removed a moment ago cannot be opened');
  assert.equal(api.selected.value, null);
  assert.deepEqual(api.sources.value, []);
});

bothPlaces('every open makes a new list port and a new key, and ends the pick that was waiting', async (place) => {
  const { api } = opened(place, { pick: () => new Promise(() => {}) });
  const seen = [{ port: api.listPort.value, key: api.browserKey.value }];
  assert.match(seen[0].key, /^[0-9]+:@example\/alpha\/shelf$/);
  const waiting = track(api.pick('a'));
  assert.equal(api.picking.value, true);
  assert.equal(api.open(NAME), true);
  assert.equal(api.picking.value, false, 'opening again lowers the picking flag');
  seen.push({ port: api.listPort.value, key: api.browserKey.value });
  api.close();
  assert.equal(api.selected.value, null);
  assert.equal(api.listPort.value, null);
  assert.equal(api.browserKey.value, '');
  assert.equal(api.select(NAME), true, 'selecting after closing opens the source again');
  seen.push({ port: api.listPort.value, key: api.browserKey.value });
  for (const entry of seen) assert.ok(entry.port, 'an open source has a list port');
  assert.equal(new Set(seen.map((entry) => entry.port)).size, 3, 'the list port is a new object every time');
  assert.equal(new Set(seen.map((entry) => entry.key)).size, 3, 'a new list port always comes with a new key');
  await flush();
  assert.deepEqual(waiting.value, DROPPED);
});

// --- list の答えを世代で受ける -------------------------------------------------

bothPlaces('a list answer that arrives after closing is not passed on', async (place) => {
  const d = deferred();
  const { api, port } = opened(place, { list: () => d.promise });
  const waiting = track(port.list({ q: '' }));
  api.close();
  d.resolve({ items: [item('late')] });
  await flush();
  assert.equal(waiting.settled, true);
  assert.equal(waiting.ok, false);
});

bothPlaces('a list answer from before reopening is not passed on, and the new one is', async (place) => {
  const answers = [deferred(), deferred()];
  let asked = 0;
  const { api, port } = opened(place, { list: () => answers[asked++].promise });
  const before = track(port.list({ q: '' }));
  assert.equal(api.open(NAME), true);
  const after = track(api.listPort.value.list({ q: '' }));
  answers[0].resolve({ items: [item('before')] });
  answers[1].resolve({ items: [item('after')] });
  await flush();
  assert.equal(before.ok, false);
  assert.equal(after.ok, true);
  assert.deepEqual(after.value.items.map((entry) => entry.id), ['after']);
});

bothPlaces('a list answer from the source that was open before switching is not passed on', async (place) => {
  const d = deferred();
  const table = makeTable();
  plugin(table, place, { list: () => d.promise });
  const beta = plugin(table, place, { id: '@example/beta', list: () => Promise.resolve({ items: [item('beta')] }) });
  const { api } = compose(table, place);
  assert.equal(api.open(NAME), true);
  const first = api.listPort.value;
  const waiting = track(first.list({ q: '' }));
  assert.equal(api.select('@example/beta/shelf'), true);
  assert.notEqual(api.listPort.value, first);
  const fromBeta = track(api.listPort.value.list({ q: '' }));
  d.resolve({ items: [item('alpha')] });
  await flush();
  assert.equal(waiting.ok, false);
  assert.equal(fromBeta.ok, true);
  assert.deepEqual(fromBeta.value.items.map((entry) => entry.id), ['beta']);
  assert.equal(beta.log.list.length, 1);
  // 前の選び元の口は、世代が進んだ後は、呼ばれてもプラグインを呼ばない
  const stale = track(first.list({ q: 'again' }));
  await flush();
  assert.equal(stale.ok, false);
});

for (const order of ['the older answer arrives first', 'the newer answer arrives first']) {
  bothPlaces(`only the newest question of a list port is answered (${order})`, async (place) => {
    const answers = [deferred(), deferred()];
    let asked = 0;
    const { port, p } = opened(place, { list: () => answers[asked++].promise });
    const older = track(port.list({ q: '' }));
    const newer = track(port.list({ q: 'x' }));
    const sequence = order.startsWith('the older') ? [0, 1] : [1, 0];
    for (const index of sequence) {
      answers[index].resolve({ items: [item(index === 0 ? 'older' : 'newer')] });
      await flush();
    }
    assert.equal(older.ok, false);
    assert.equal(newer.ok, true);
    assert.deepEqual(newer.value.items.map((entry) => entry.id), ['newer']);
    assert.deepEqual(p.log.list.map((call) => call.args.q), ['', 'x']);
  });
}

bothPlaces('a list answer survives re-registering the same source in one step', async (place) => {
  const d = deferred();
  const { table, p, api, port } = opened(place, { list: () => d.promise });
  const key = api.browserKey.value;
  const waiting = track(port.list({ q: '' }));
  p.off();
  const next = plugin(table, place, { list: () => Promise.resolve({ items: [item('from-new')] }) });
  await flush();
  assert.equal(api.listPort.value, port);
  assert.equal(api.browserKey.value, key);
  d.resolve({ items: [item('from-old')] });
  await flush();
  assert.equal(waiting.ok, true, 'the answer is kept');
  assert.deepEqual(waiting.value.items.map((entry) => entry.id), ['from-old']);
  const again = track(port.list({ q: '' }));
  await flush();
  assert.deepEqual(again.value.items.map((entry) => entry.id), ['from-new'], 'the next question goes to the new implementation');
  assert.equal(p.log.list.length, 1);
  assert.equal(next.log.list.length, 1);
});

bothPlaces('a list answer survives when the list call itself re-registers the same source', async (place) => {
  const table = makeTable();
  let next = null;
  const p = plugin(table, place, {
    list: () => {
      p.off();
      next = plugin(table, place, { list: () => Promise.resolve({ items: [item('from-new')] }) });
      return Promise.resolve({ items: [item('from-old')] });
    },
  });
  const { api } = compose(table, place);
  assert.equal(api.open(NAME), true);
  const port = api.listPort.value;
  const waiting = track(port.list({ q: '' }));
  await flush();
  assert.equal(waiting.ok, true);
  assert.deepEqual(waiting.value.items.map((entry) => entry.id), ['from-old']);
  assert.equal(api.listPort.value, port);
  const again = track(port.list({ q: '' }));
  await flush();
  assert.deepEqual(again.value.items.map((entry) => entry.id), ['from-new']);
  assert.equal(next.log.list.length, 1);
});

bothPlaces('a list answer from a source that never went away is passed on unchanged', async (place) => {
  const answer = {
    items: [item('a', { thumbnailUrl: 'https://img.example/a.png' }), item('b', { publishable: false, width: 4000, height: 3000 })],
    next: 'cursor-2',
    truncated: true,
  };
  const { port, p } = opened(place, { list: () => Promise.resolve(structuredClone(answer)) });
  const full = track(port.list({ q: '' }));
  await flush();
  assert.equal(full.ok, true);
  assert.deepEqual(full.value, answer);
  p.state.list = () => Promise.resolve({ items: [] });
  const bare = track(port.list({ q: '' }));
  await flush();
  assert.deepEqual(bare.value, { items: [] });
  assert.deepEqual(Object.keys(bare.value), ['items'], 'next and truncated are left out when the plugin left them out');
});

check('a list item title passes up to 500 code points and is cut with an ellipsis beyond', async () => {
  const titleOf = async (title) => {
    const { port } = opened('asset', { list: () => Promise.resolve({ items: [item('t', { title })] }) });
    const shown = track(port.list({ q: '' }));
    await flush();
    assert.equal(shown.ok, true);
    return shown.value.items[0].title;
  };
  const at500 = 'a'.repeat(500);
  assert.equal(await titleOf(at500), at500, 'exactly 500 code points pass through');
  assert.equal(await titleOf('a'.repeat(501)), `${at500}…`, '501 code points are cut to 500 and an ellipsis');
  // サロゲート対の字（𠮷）は、符号位置 1 つで数える
  const pair = '\u{20BB7}';
  const pair500 = pair.repeat(500);
  assert.equal(await titleOf(pair500), pair500, 'a surrogate pair counts as one code point');
  assert.equal(await titleOf(pair.repeat(501)), `${pair500}…`, '501 surrogate-pair code points are cut the same way');
});

bothPlaces('a list that does not answer in time fails, and its late answer is not passed on', async (place) => {
  const d = deferred();
  const timersBefore = pendingTimers();
  const { port } = opened(place, { list: () => d.promise, compose: { limits: { answerTimeoutMs: 20 } } });
  const asked = port.list({ q: '' });
  const waiting = track(asked);
  assert.equal(pendingTimers(), timersBefore + 1, 'the list call carries a time limit');
  // 口の Promise そのものが決まるのを待つ
  await asked.catch(() => {});
  assert.equal(waiting.ok, false);
  d.resolve({ items: [item('late')] });
  await flush();
  assert.equal(waiting.ok, false);
  assert.equal(pendingTimers(), timersBefore, 'no timer is left behind');
});

// --- list の失敗 --------------------------------------------------------------

const BROKEN_CALLS = {
  'throws': () => {
    throw new Error('boom');
  },
  'rejects': () => Promise.reject(new Error('boom')),
  'returns something whose then throws': () => ({
    get then() {
      throw new Error('boom');
    },
  }),
};

for (const [how, behaviour] of Object.entries(BROKEN_CALLS)) {
  bothPlaces(`a list that ${how} is a failed load`, async (place) => {
    const { port, p } = opened(place, { list: behaviour });
    const waiting = track(port.list({ q: '' }));
    await flush();
    assert.equal(waiting.ok, false);
    assert.equal(p.log.list.length, 1);
  });
}

/** 登録の後で壊れる実装の組。breakIt() の後は、id の欄が投げるか、関数の欄が関数でなくなる */
function breakingImpl(place, what, name) {
  let broken = false;
  const calls = [];
  const self = {};
  for (const key of ['list', 'pick']) {
    Object.defineProperty(self, key, {
      enumerable: true,
      get() {
        if (broken && what === 'not a function' && key === name) return 'not a function';
        return () => {
          calls.push(key);
          return Promise.resolve(key === 'list' ? { items: [] } : PLACES[place].good());
        };
      },
    });
  }
  const group = {};
  Object.defineProperty(group, 'shelf', {
    enumerable: true,
    get() {
      if (broken && what === 'getter throws') throw new Error('boom');
      return self;
    },
  });
  return {
    impl: { sources: group },
    calls,
    breakIt() {
      broken = true;
    },
  };
}

for (const what of ['not a function', 'getter throws']) {
  bothPlaces(`a list that cannot be taken out of the implementation (${what}) is a failed load`, async (place) => {
    const made = breakingImpl(place, what, 'list');
    const { port } = opened(place, { impl: made.impl });
    made.breakIt();
    const waiting = track(port.list({ q: '' }));
    await flush();
    assert.equal(waiting.ok, false);
    assert.deepEqual(made.calls, []);
  });
}

const MALFORMED_LISTS = {
  'a string': 'nope',
  'null': null,
  'an array': [],
  'a number': 3,
  'no items': {},
  'items that are not an array': { items: { 0: item('a') } },
  // 空の文字列は回せる値で、回しても中の検査に 1 度も当たらない（配列かどうかを先に見ていなければ、空の一覧として通る）
  'items that are an empty string': { items: '' },
  'an item that is a string': { items: [item('ok'), 'a'] },
  'an item that is an array': { items: [[]] },
  'an item that is null': { items: [null] },
  'an empty id': { items: [item('ok'), item('')] },
  'an id that is not a string': { items: [item(7)] },
  'a title that is not a string': { items: [item('ok'), item('a', { title: 7 })] },
  'a width that is not a number': { items: [item('a', { width: '10' })] },
  'a height that is not a number': { items: [item('a', { height: null })] },
  'a publishable that is not a boolean': { items: [item('a', { publishable: 'yes' })] },
  'a next that is not a string': { items: [item('a')], next: 2 },
  'a next that is null': { items: [item('a')], next: null },
  'a truncated that is not a boolean': { items: [item('a')], truncated: 'yes' },
};

for (const [what, answer] of Object.entries(MALFORMED_LISTS)) {
  bothPlaces(`a list answer with ${what} is a failed load as a whole`, async (place) => {
    const { port } = opened(place, { list: () => Promise.resolve(answer) });
    const waiting = track(port.list({ q: '' }));
    await flush();
    assert.equal(waiting.settled, true);
    assert.equal(waiting.ok, false);
  });
}

bothPlaces('fields outside the contract are not passed on', async (place) => {
  const { port } = opened(place, {
    list: () => Promise.resolve({ items: [{ ...item('a'), secret: 1, onclick: 'x' }], next: 'n', extra: true }),
  });
  const waiting = track(port.list({ q: '' }));
  await flush();
  assert.equal(waiting.ok, true);
  assert.deepEqual(waiting.value, { items: [item('a')], next: 'n' });
  assert.deepEqual(Object.keys(waiting.value.items[0]).sort(), ['height', 'id', 'publishable', 'thumbnailUrl', 'title', 'width']);
  assert.deepEqual(Object.keys(waiting.value).sort(), ['items', 'next']);
});

bothPlaces('thumbnails are checked inside the list port, and an item with a refused one is still listed', async (place) => {
  const thumbnails = ['https://img.example/a.png', '/api/thumb/1', PNG, 'http://img.example/a.png', 'data:image/svg+xml,<svg/>', '', 5, null];
  const items = thumbnails.map((thumbnailUrl, index) => item(`i${index}`, { thumbnailUrl }));
  const bare = item('bare');
  delete bare.thumbnailUrl;
  items.push(bare);
  const { port } = opened(place, { list: () => Promise.resolve({ items: structuredClone(items) }) });
  const waiting = track(port.list({ q: '' }));
  await flush();
  assert.equal(waiting.ok, true);
  assert.deepEqual(waiting.value.items.map((entry) => entry.id), items.map((entry) => entry.id));
  assert.deepEqual(
    waiting.value.items.map((entry) => entry.thumbnailUrl),
    ['https://img.example/a.png', 'https://editor.example/api/thumb/1', PNG, null, null, null, null, null, null],
  );
  // ページの URL が無いホストでは、相対パスは出さない
  const noPage = opened(place, { list: () => Promise.resolve({ items: structuredClone(items) }), compose: { pageHref: () => undefined } });
  const second = track(noPage.port.list({ q: '' }));
  await flush();
  assert.deepEqual(
    second.value.items.map((entry) => entry.thumbnailUrl),
    ['https://img.example/a.png', null, PNG, null, null, null, null, null, null],
  );
});

bothPlaces('list receives { q, cursor, locale } as a fresh object, with its own implementation as this', async (place) => {
  const { port, p } = opened(place, {
    list: (args) => {
      // 引数を書き換えても、次の呼び出しには響かない
      args.q = 'changed';
      args.locale = 'zz';
      return Promise.resolve({ items: [] });
    },
  });
  for (const opts of [{ q: '' }, { q: 'x', cursor: 'c2' }, {}, { q: undefined, cursor: undefined }]) {
    const waiting = track(port.list(opts));
    await flush();
    assert.equal(waiting.ok, true);
  }
  assert.deepEqual(p.log.list.map((call) => call.args), [
    { q: '', locale: 'ja' },
    { q: 'x', cursor: 'c2', locale: 'ja' },
    { locale: 'ja' },
    { locale: 'ja' },
  ]);
  assert.deepEqual(Object.keys(p.log.list[2].args), ['locale'], 'q and cursor are left out when the list part did not give them');
  assert.equal(new Set(p.log.list.map((call) => call.raw)).size, 4, 'every call gets its own argument object');
  for (const call of p.log.list) assert.equal(call.self, p.impl.sources.shelf);
  S.i18next.language = 'en';
  try {
    const waiting = track(port.list({ q: '' }));
    await flush();
    assert.equal(waiting.ok, true);
    assert.equal(p.log.list.at(-1).args.locale, 'en', 'the locale is read at the time of the call');
  } finally {
    S.i18next.language = 'ja';
  }
});

bothPlaces('an answer that throws when read is a failed load, and each field is read once per question', async (place) => {
  const trap = () => {
    throw new Error('trap');
  };
  const answers = [
    () => Promise.resolve({ get items() { throw new Error('boom'); } }),
    () => new Proxy({}, { get: trap, has: trap, ownKeys: trap, getPrototypeOf: trap, getOwnPropertyDescriptor: trap }),
    () => Promise.resolve(new Proxy({ items: [] }, { get: trap, ownKeys: trap, getPrototypeOf: trap, getOwnPropertyDescriptor: trap })),
  ];
  for (const answer of answers) {
    const { port } = opened(place, { list: answer });
    const waiting = track(port.list({ q: '' }));
    await flush();
    assert.equal(waiting.settled, true);
    assert.equal(waiting.ok, false);
  }
  const counting = countingImpl(place);
  const { port } = opened(place, { impl: counting.impl });
  const before = { ...counting.reads };
  for (let round = 1; round <= 2; round += 1) {
    const waiting = track(port.list({ q: '' }));
    await flush();
    assert.equal(waiting.ok, true);
    assert.deepEqual(
      [counting.reads.group - before.group, counting.reads.id - before.id, counting.reads.list - before.list],
      [round, round, round],
      'the group, the id and the function are each read once per question',
    );
    assert.equal(counting.reads.pick, before.pick);
    assert.deepEqual(counting.called.list.at(-1), counting.reads.list, 'the function that was read is the one that is called');
    assert.equal(counting.called.list.length, round);
  }
});

// --- 選ぶ --------------------------------------------------------------------

bothPlaces('a second pick while one is waiting is dropped, and no other source can be selected meanwhile', async (place, shape) => {
  const d = deferred();
  const table = makeTable();
  plugin(table, place, { id: '@example/beta' });
  const { api, p } = opened(place, { table, pick: () => d.promise });
  const first = track(api.pick('a'));
  assert.equal(api.picking.value, true);
  const second = track(api.pick('b'));
  assert.equal(api.select('@example/beta/shelf'), false, 'another source cannot be selected during a pick');
  assert.equal(api.select(NAME), false, 'select answers false during a pick, even for the open source');
  await flush();
  assert.deepEqual(second.value, DROPPED);
  assert.equal(p.log.pick.length, 1);
  assert.equal(first.settled, false);
  assert.equal(api.selected.value?.name, NAME);
  d.resolve(shape.good());
  await flush();
  assert.deepEqual(first.value, { kind: 'picked', value: shape.value });
  assert.equal(api.picking.value, false);
});

bothPlaces("a second pick while one is waiting does not read the source's functions again", async (place) => {
  const d = deferred();
  const seen = { reads: 0, calls: 0 };
  const self = { list: () => Promise.resolve({ items: [] }) };
  Object.defineProperty(self, 'pick', {
    enumerable: true,
    get() {
      seen.reads += 1;
      return () => {
        seen.calls += 1;
        return d.promise;
      };
    },
  });
  const { api, p } = opened(place, { impl: { sources: { shelf: self } } });
  const readsBefore = seen.reads;
  const first = track(api.pick('a'));
  assert.equal(seen.reads - readsBefore, 1);
  const second = track(api.pick('b'));
  assert.equal(seen.reads - readsBefore, 1, 'the second pick stops before it reads the pick function');
  assert.equal(seen.calls, 1);
  // 同じ同期の区間で（表の知らせが出る前に）選び元を外してから選んでも、失敗の文は返さない
  p.off();
  const third = track(api.pick('c'));
  assert.equal(seen.reads - readsBefore, 1);
  await flush();
  assert.deepEqual(second.value, DROPPED);
  assert.deepEqual(third.value, DROPPED, 'a pick during another pick is dropped, not reported as a failure');
  assert.deepEqual(first.value, GONE);
  assert.equal(seen.calls, 1);
});

bothPlaces('pick calls the implementation that is registered at that moment', async (place, shape) => {
  const { table, p, api } = opened(place);
  p.off();
  const next = plugin(table, place, { pick: () => Promise.resolve(shape.other()) });
  // 知らせが届く前でも、表を読み直す
  const waiting = track(api.pick('a'));
  await flush();
  assert.deepEqual(waiting.value, { kind: 'picked', value: shape.otherValue });
  assert.equal(p.log.pick.length, 0);
  assert.equal(next.log.pick.length, 1);
});

bothPlaces('pick does not call a source that was removed a moment ago', async (place) => {
  const { p, api } = opened(place);
  p.off();
  // 知らせは、まだ届いていない
  assert.equal(api.selected.value?.name, NAME);
  const waiting = track(api.pick('a'));
  await flush();
  assert.deepEqual(waiting.value, FAILED);
  assert.equal(p.log.pick.length, 0);
  assert.equal(api.selected.value, null, 'the notice then closes the source');
  assert.equal(api.picking.value, false);
});

bothPlaces('pick does not call a removed source even when the table would still hand out its implementation', async (place) => {
  const table = makeTable();
  const impls = new Map();
  // 表の「active の項目の実装だけを渡す」守りを外した口。合成部品が、自分でも表を読み直していることを見る
  const lenientPort = { ...table.port, implOf: (key) => table.port.implOf(key) ?? impls.get(key) ?? null };
  const p = plugin(table, place);
  impls.set(table.port.list()[0].key, p.impl);
  const { api } = compose(table, place, { port: lenientPort });
  assert.equal(api.open(NAME), true);
  p.off();
  const waiting = track(api.pick('a'));
  await flush();
  assert.deepEqual(waiting.value, FAILED);
  assert.equal(p.log.pick.length, 0);
  assert.equal(api.picking.value, false);
});

const OTHER_DECLARATIONS = {
  'another title': (place) => ({ sources: [sourceOf(place, { title: { ja: '別の棚', en: 'Another shelf' } })] }),
  'another version': () => ({ version: '1.0.1' }),
  'another source id': (place) => ({ sources: [sourceOf(place, { id: 'box' })] }),
};

for (const [what, change] of Object.entries(OTHER_DECLARATIONS)) {
  bothPlaces(`pick does not call a source that came back with ${what}`, async (place) => {
    const { table, p, api } = opened(place);
    p.off();
    const next = plugin(table, place, change(place));
    const waiting = track(api.pick('a'));
    await flush();
    assert.deepEqual(waiting.value, FAILED);
    assert.equal(p.log.pick.length, 0);
    assert.equal(next.log.pick.length, 0);
  });
}

bothPlaces('closing ends a waiting pick at once, and its late answer changes nothing', async (place, shape) => {
  const d = deferred();
  const { api } = opened(place, { pick: () => d.promise });
  const waiting = track(api.pick('a'));
  api.close();
  assert.equal(api.picking.value, false);
  await flush();
  assert.deepEqual(waiting.value, DROPPED, 'the pick is over before the plugin answers');
  d.resolve(shape.good());
  await flush();
  assert.deepEqual(waiting.value, DROPPED);
  assert.equal(api.picking.value, false);
  assert.equal(api.selected.value, null);
  assert.equal(api.listPort.value, null);
});

bothPlaces('a pick from before reopening does not disturb the pick that follows', async (place, shape) => {
  const answers = [deferred(), deferred()];
  let asked = 0;
  const { api } = opened(place, { pick: () => answers[asked++].promise });
  const first = track(api.pick('a'));
  assert.equal(api.open(NAME), true);
  const second = track(api.pick('b'));
  assert.equal(api.picking.value, true);
  await flush();
  assert.deepEqual(first.value, DROPPED);
  assert.equal(api.picking.value, true);
  answers[0].resolve(shape.good());
  await flush();
  assert.equal(api.picking.value, true, 'the late answer of the first pick does not lower the flag of the second');
  assert.equal(second.settled, false);
  answers[1].resolve(shape.other());
  await flush();
  assert.deepEqual(second.value, { kind: 'picked', value: shape.otherValue });
  assert.equal(api.picking.value, false);
});

bothPlaces('a waiting pick survives re-registering the same source', async (place, shape) => {
  const d = deferred();
  const { table, p, api } = opened(place, { pick: () => d.promise });
  const waiting = track(api.pick('a'));
  p.off();
  const next = plugin(table, place);
  await flush();
  assert.equal(waiting.settled, false);
  assert.equal(api.picking.value, true);
  assert.equal(api.selected.value?.name, NAME);
  d.resolve(shape.good());
  await flush();
  assert.deepEqual(waiting.value, { kind: 'picked', value: shape.value }, 'the answer of the implementation that was called is used');
  assert.equal(p.log.pick.length, 1);
  assert.equal(next.log.pick.length, 0);
});

bothPlaces('removing the source ends a waiting pick as gone, without waiting for the answer', async (place, shape) => {
  const d = deferred();
  const { p, api } = opened(place, { pick: () => d.promise });
  const waiting = track(api.pick('a'));
  p.off();
  await flush();
  assert.deepEqual(waiting.value, GONE);
  assert.equal(api.picking.value, false);
  assert.equal(api.selected.value, null);
  d.resolve(shape.good());
  await flush();
  assert.deepEqual(waiting.value, GONE);
  assert.equal(api.picking.value, false);
});

bothPlaces('a pick whose call removes its own source ends as gone', async (place, shape) => {
  const d = deferred();
  const table = makeTable();
  const p = plugin(table, place, {
    pick: () => {
      p.off();
      return d.promise;
    },
  });
  const { api } = compose(table, place);
  assert.equal(api.open(NAME), true);
  const waiting = track(api.pick('a'));
  await flush();
  assert.deepEqual(waiting.value, GONE);
  assert.equal(api.picking.value, false);
  assert.equal(api.selected.value, null);
  d.resolve(shape.good());
  await flush();
  assert.deepEqual(waiting.value, GONE);
});

bothPlaces('a source that becomes blocked ends a waiting pick as gone', async (place) => {
  const d = deferred();
  const table = makeTable();
  const verifier = makeVerifier();
  table.registry.setEntitlementVerifier(verifier.api);
  const p = plugin(table, place, { extra: ENTITLED, pick: () => d.promise });
  await flush();
  assert.deepEqual(states(table), ['active']);
  const { api } = compose(table, place);
  assert.equal(api.open(NAME), true);
  const waiting = track(api.pick('a'));
  verifier.verdict = { allowed: false, code: 'plan' };
  verifier.notify();
  await flush();
  assert.deepEqual(states(table), ['blocked']);
  assert.deepEqual(waiting.value, GONE);
  assert.equal(api.picking.value, false);
  assert.equal(api.selected.value, null);
  assert.deepEqual(api.sources.value, []);
  assert.equal(p.log.pick.length, 1);
});

// --- 開いている間の登録の出入り ---------------------------------------------------

bothPlaces('re-registering the open source keeps the list part as it is, and the next question goes to the new implementation', async (place) => {
  const { table, p, api, port } = opened(place);
  const selected = api.selected.value;
  const key = api.browserKey.value;
  p.off();
  const next = plugin(table, place, { list: () => Promise.resolve({ items: [item('from-new')] }) });
  await flush();
  assert.equal(api.selected.value, selected, 'selected is not written again');
  assert.equal(api.listPort.value, port);
  assert.equal(api.browserKey.value, key);
  const waiting = track(port.list({ q: 'x' }));
  await flush();
  assert.deepEqual(waiting.value.items.map((entry) => entry.id), ['from-new']);
  assert.equal(p.log.list.length, 0);
  assert.equal(next.log.list.length, 1);
});

bothPlaces('when the open source goes away its list closes, and the other sources stay', async (place) => {
  const d = deferred();
  const table = makeTable();
  plugin(table, place, { id: '@example/beta' });
  const { p, api, port } = opened(place, { table, list: () => d.promise });
  assert.deepEqual(names(api), [NAME, '@example/beta/shelf']);
  const waiting = track(port.list({ q: '' }));
  p.off();
  await flush();
  assert.equal(api.selected.value, null);
  assert.equal(api.listPort.value, null);
  assert.equal(api.browserKey.value, '');
  assert.deepEqual(names(api), ['@example/beta/shelf']);
  d.resolve({ items: [item('late')] });
  await flush();
  assert.equal(waiting.ok, false, 'an answer that arrives after the source went away is not passed on');
});

bothPlaces('a list whose call removes its own source closes, and its answer is not passed on', async (place) => {
  const table = makeTable();
  const p = plugin(table, place, {
    list: () => {
      p.off();
      return Promise.resolve({ items: [item('from-removed')] });
    },
  });
  const { api } = compose(table, place);
  assert.equal(api.open(NAME), true);
  const waiting = track(api.listPort.value.list({ q: '' }));
  await flush();
  assert.equal(waiting.ok, false);
  assert.equal(api.selected.value, null);
  assert.equal(api.listPort.value, null);
});

bothPlaces('when the last source goes away there is no source left', async (place) => {
  const { p, api } = opened(place);
  p.off();
  await flush();
  assert.deepEqual(api.sources.value, []);
  assert.equal(api.selected.value, null);
  assert.equal(api.open(), false);
});

bothPlaces('an unrelated plugin coming and going changes nothing and calls nothing', async (place) => {
  const { table, p, api, port } = opened(place);
  const selected = api.selected.value;
  const key = api.browserKey.value;
  const otherPlace = place === 'asset' ? 'iiifImport' : 'asset';
  const other = plugin(table, otherPlace, { id: '@example/unrelated' });
  await flush();
  other.off();
  await flush();
  assert.equal(api.selected.value, selected);
  assert.equal(api.listPort.value, port);
  assert.equal(api.browserKey.value, key);
  assert.deepEqual(names(api), [NAME]);
  assert.deepEqual([p.log.list.length, p.log.pick.length, other.log.list.length, other.log.pick.length], [0, 0, 0, 0]);
});

// --- 選んだ答えの形 ------------------------------------------------------------

const PICK_ANSWERS = {
  asset: {
    picked: [[{ uid: 'a' }, 'a'], [{ uid: 'u-1', extra: true }, 'u-1']],
    refused: [{ uid: '' }, { uid: 1 }, {}, null, 'u-1', ['u-1'], { url: 'https://iiif.example/1/info.json' }],
  },
  iiifImport: {
    picked: [[{ url: ' https://iiif.example/1/info.json ' }, 'https://iiif.example/1/info.json'], [{ url: 'https://iiif.example/m.json', extra: 1 }, 'https://iiif.example/m.json']],
    refused: [{ url: '' }, { url: '   ' }, { url: 7 }, {}, null, 'https://iiif.example/1/info.json', [], { uid: 'a' }],
  },
  mapImage: {
    picked: [
      [{ delivery: { type: 'iiifImage', url: 'https://iiif.example/1' }, width: 100, height: 200 }, { delivery: { type: 'iiifImage', url: 'https://iiif.example/1' }, width: 100, height: 200, warnings: [] }],
      [{ delivery: { type: 'iiifImage', url: 'https://iiif.example/1', extra: 1 }, width: 100, height: 200, extra: 1 }, { delivery: { type: 'iiifImage', url: 'https://iiif.example/1' }, width: 100, height: 200, warnings: [] }],
    ],
    refused: [{}, null, 'x', [], { uid: 'a' }, { url: 'https://iiif.example/1' }, { delivery: { type: 'iiifImage', url: 'https://iiif.example/1' }, width: 0, height: 200 }],
  },
};

bothPlaces('the answer of a pick is checked for the shape of its place, and picking is already down when the result arrives', async (place) => {
  for (const [answer, value] of PICK_ANSWERS[place].picked) {
    const { api } = opened(place, { pick: () => Promise.resolve(answer) });
    let pickingWhenDone = null;
    const waiting = track(api.pick('a').then((outcome) => {
      pickingWhenDone = api.picking.value;
      return outcome;
    }));
    assert.equal(api.picking.value, true);
    await flush();
    assert.deepEqual(waiting.value, { kind: 'picked', value }, JSON.stringify(answer));
    assert.equal(pickingWhenDone, false);
  }
  for (const answer of PICK_ANSWERS[place].refused) {
    const { api } = opened(place, { pick: () => Promise.resolve(answer) });
    let pickingWhenDone = null;
    const waiting = track(api.pick('a').then((outcome) => {
      pickingWhenDone = api.picking.value;
      return outcome;
    }));
    await flush();
    assert.deepEqual(waiting.value, FAILED, JSON.stringify(answer));
    assert.equal(pickingWhenDone, false);
  }
});

bothPlaces('an err from pick is shown in the current language, and anything unusable becomes the standard text', async (place, shape) => {
  const long = 'あ'.repeat(501);
  const cases = [
    ['だめでした', 'だめでした'],
    [{ ja: '日本語の理由', en: 'English reason' }, '日本語の理由'],
    [long, `${'あ'.repeat(500)}…`],
    ['', PICK_FAILED],
    [5, PICK_FAILED],
    [null, PICK_FAILED],
    [{}, PICK_FAILED],
    [['x'], PICK_FAILED],
    [{ ja: 1 }, PICK_FAILED],
  ];
  for (const [err, message] of cases) {
    const { api } = opened(place, { pick: () => Promise.resolve({ err }) });
    const waiting = track(api.pick('a'));
    await flush();
    assert.deepEqual(waiting.value, { kind: 'failed', message }, JSON.stringify(err));
    assert.equal(api.picking.value, false);
  }
  // err と成功の欄の両方があれば、失敗
  const both = opened(place, { pick: () => Promise.resolve({ ...shape.good(), err: '両方あります' }) });
  const waiting = track(both.api.pick('a'));
  await flush();
  assert.deepEqual(waiting.value, { kind: 'failed', message: '両方あります' });
});

bothPlaces('an err that is only whitespace becomes the standard text', async (place) => {
  for (const err of [' ', '　', ' \t\n', { ja: '　', en: 'English reason' }]) {
    const { api } = opened(place, { pick: () => Promise.resolve({ err }) });
    const waiting = track(api.pick('a'));
    await flush();
    assert.deepEqual(waiting.value, FAILED, JSON.stringify(err));
  }
});

for (const [how, behaviour] of Object.entries(BROKEN_CALLS)) {
  bothPlaces(`a pick that ${how} fails with the standard text`, async (place) => {
    const { api, p } = opened(place, { pick: behaviour });
    const waiting = track(api.pick('a'));
    await flush();
    assert.deepEqual(waiting.value, FAILED);
    assert.equal(api.picking.value, false);
    assert.equal(p.log.pick.length, 1);
  });
}

for (const what of ['not a function', 'getter throws']) {
  bothPlaces(`a pick that cannot be taken out of the implementation (${what}) fails with the standard text`, async (place) => {
    const made = breakingImpl(place, what, 'pick');
    const { api } = opened(place, { impl: made.impl });
    made.breakIt();
    const waiting = track(api.pick('a'));
    assert.equal(api.picking.value, false, 'nothing was started');
    await flush();
    assert.deepEqual(waiting.value, FAILED);
    assert.deepEqual(made.calls, []);
  });
}

bothPlaces('pick receives (id, { locale }) as fresh values, with its own implementation as this, and has no time limit', async (place) => {
  const { api, p } = opened(place, {
    pick: (pickedId, context) => {
      context.locale = 'zz';
      context.added = true;
      return Promise.resolve(PLACES[place].good());
    },
  });
  for (const pickedId of ['a', 'b']) {
    const waiting = track(api.pick(pickedId));
    await flush();
    assert.equal(waiting.value.kind, 'picked');
  }
  const context = place === 'mapImage' ? { mapUid: 'map-1', locale: 'ja' } : { locale: 'ja' };
  assert.deepEqual(p.log.pick.map((call) => [call.id, call.context]), [['a', context], ['b', context]]);
  assert.notEqual(p.log.pick[0].raw, p.log.pick[1].raw);
  for (const call of p.log.pick) assert.equal(call.self, p.impl.sources.shelf);

  const d = deferred();
  const slow = opened(place, { pick: () => d.promise });
  const timersBefore = pendingTimers();
  const waiting = track(slow.api.pick('a'));
  // 地図の画像を選ぶ置き場だけ、答えない選び元に「閉じる」を出すための時計を 1 つ掛ける。答えが届けば外す
  assert.equal(pendingTimers(), timersBefore + (place === 'mapImage' ? 1 : 0), 'only the map image place starts a timer for a pick');
  d.resolve(PLACES[place].good());
  await flush();
  assert.equal(waiting.value.kind, 'picked');
  assert.equal(pendingTimers(), timersBefore, 'no timer is left behind');

  const counting = countingImpl(place);
  const counted = opened(place, { impl: counting.impl });
  const before = { ...counting.reads };
  const once = track(counted.api.pick('a'));
  await flush();
  assert.equal(once.value.kind, 'picked');
  assert.deepEqual(
    [counting.reads.group - before.group, counting.reads.id - before.id, counting.reads.pick - before.pick, counting.reads.list - before.list],
    [1, 1, 1, 0],
    'the group, the id and the function are each read once per pick',
  );
  assert.deepEqual(counting.called.pick, [counting.reads.pick]);
});

// --- 何も無いとき --------------------------------------------------------------

bothPlaces('with an empty table, or no entry point, nothing is offered and nothing is called', async (place) => {
  const table = makeTable();
  const tables = [compose(table, place).api, S.effectScope().run(() => S.usePluginSources({ place }))];
  for (const api of tables) {
    assert.deepEqual(api.sources.value, []);
    assert.equal(api.open(), false);
    assert.equal(api.open(NAME), false);
    assert.equal(api.select(NAME), false);
    assert.equal(api.selected.value, null);
    assert.equal(api.listPort.value, null);
    assert.equal(api.browserKey.value, '');
    assert.equal(api.picking.value, false);
    const waiting = track(api.pick('a'));
    await flush();
    assert.deepEqual(waiting.value, DROPPED);
    api.close();
  }
});

bothPlaces('pick is dropped while no source is open, even when one is registered', async (place) => {
  const table = makeTable();
  const p = plugin(table, place);
  const { api } = compose(table, place);
  const steps = [
    ['before opening', () => {}],
    ['after opening without a name', () => assert.equal(api.open(), true)],
    ['after closing', () => {
      assert.equal(api.open(NAME), true);
      api.close();
    }],
  ];
  for (const [when, prepare] of steps) {
    prepare();
    const waiting = track(api.pick('a'));
    assert.equal(api.picking.value, false, when);
    await flush();
    assert.deepEqual(waiting.value, DROPPED, when);
  }
  assert.equal(p.log.pick.length, 0);
  assert.equal(p.log.list.length, 0);
});

// --- 並び・名前・題 ------------------------------------------------------------

bothPlaces('sources are ordered by plugin id and then by declaration, and only those of this place are offered', async (place) => {
  const otherPlace = place === 'asset' ? 'iiifImport' : 'asset';
  const table = makeTable();
  plugin(table, place, {
    id: '@example/beta',
    sources: [sourceOf(place), sourceOf(otherPlace, { id: 'elsewhere' }), sourceOf(place === 'mapImage' ? 'iiifImport' : 'mapImage', { id: 'map' }), sourceOf('nowhere', { id: 'unknown' })],
  });
  plugin(table, place, { sources: [sourceOf(place, { id: 'two' }), sourceOf(place, { id: 'one' })] });
  // 同じ id の 2 つ目は blocked になる。その選び元は出ない
  plugin(table, place, { sources: [sourceOf(place, { id: 'blocked' })] });
  const { api } = compose(table, place);
  assert.deepEqual(states(table), ['active', 'active', 'blocked']);
  assert.deepEqual(names(api), ['@example/alpha/two', '@example/alpha/one', '@example/beta/shelf']);
  assert.equal(api.open('@example/alpha/blocked'), false);
  assert.equal(api.open('@example/beta/elsewhere'), false);
  const elsewhere = compose(table, otherPlace).api;
  assert.deepEqual(names(elsewhere), ['@example/beta/elsewhere']);
});

bothPlaces('the name folds the plugin id, and the title follows the language at the time of opening', async (place) => {
  const table = makeTable();
  plugin(table, place, { id: '@Example/Alpha' });
  const { api } = compose(table, place);
  assert.deepEqual(api.sources.value, [{ name: NAME, title: '棚' }]);
  S.i18next.language = 'en';
  try {
    assert.equal(api.open(NAME), true);
    assert.deepEqual(api.sources.value, [{ name: NAME, title: 'Shelf' }]);
    assert.deepEqual(api.selected.value, { name: NAME, title: 'Shelf' });
  } finally {
    S.i18next.language = 'ja';
  }
  assert.equal(api.open(NAME), true);
  assert.deepEqual(api.selected.value, { name: NAME, title: '棚' });
});

bothPlaces('a title that is only whitespace in the current language is replaced by the name', async (place) => {
  const table = makeTable();
  plugin(table, place, { sources: [sourceOf(place, { title: { ja: '　', en: 'Shelf' } })] });
  plugin(table, place, { id: '@example/beta', sources: [sourceOf(place, { title: ' \t' })] });
  const { api } = compose(table, place);
  assert.deepEqual(api.sources.value, [
    { name: NAME, title: NAME },
    { name: '@example/beta/shelf', title: '@example/beta/shelf' },
  ]);
  assert.equal(api.open(NAME), true);
  assert.deepEqual(api.selected.value, { name: NAME, title: NAME });
});

// --- 破棄 --------------------------------------------------------------------

bothPlaces('disposing removes the table listener exactly once per instance and drops a waiting pick', async (place, shape) => {
  const table = makeTable();
  let removed = 0;
  const countingPort = {
    ...table.port,
    subscribe(listener) {
      const off = table.port.subscribe(listener);
      return () => {
        removed += 1;
        off();
      };
    },
  };
  const d = deferred();
  const p = plugin(table, place, { pick: () => d.promise });
  const first = compose(table, place, { port: countingPort });
  const second = compose(table, place, { port: countingPort });
  assert.equal(first.api.open(NAME), true);
  const waiting = track(first.api.pick('a'));
  first.scope.stop();
  assert.equal(removed, 1);
  assert.equal(first.api.picking.value, false);
  await flush();
  assert.deepEqual(waiting.value, DROPPED);
  assert.equal(first.api.selected.value, null);
  assert.equal(first.api.listPort.value, null);
  // 破棄した方は、もう知らせを受けない。もう片方は受け続ける
  p.off();
  await flush();
  assert.deepEqual(names(first.api), [NAME], 'nothing is written after disposing');
  assert.deepEqual(names(second.api), []);
  d.resolve(shape.good());
  await flush();
  assert.deepEqual(waiting.value, DROPPED);
  assert.equal(first.api.open(NAME), false);
  const late = track(first.api.pick('a'));
  await flush();
  assert.deepEqual(late.value, DROPPED);
  second.scope.stop();
  assert.equal(removed, 2);
});

// --- 呼ばれた中からの呼び返し ----------------------------------------------------

bothPlaces('a pick call that closes, reopens and picks again does not disturb the inner pick', async (place, shape) => {
  const answers = { outer: deferred(), inner: deferred() };
  let api = null;
  let inner = null;
  const session = opened(place, {
    pick: (pickedId) => {
      if (pickedId === 'outer') {
        api.close();
        assert.equal(api.open(NAME), true);
        inner = track(api.pick('inner'));
      }
      return answers[pickedId].promise;
    },
  });
  api = session.api;
  const outer = track(api.pick('outer'));
  await flush();
  assert.deepEqual(session.p.log.pick.map((call) => call.id), ['outer', 'inner']);
  assert.deepEqual(outer.value, DROPPED);
  assert.equal(api.picking.value, true, 'the inner pick is still waiting');
  answers.outer.resolve(shape.good());
  await flush();
  assert.equal(api.picking.value, true, 'the late answer of the outer pick does not lower the flag of the inner one');
  assert.equal(inner.settled, false);
  answers.inner.resolve(shape.other());
  await flush();
  assert.deepEqual(inner.value, { kind: 'picked', value: shape.otherValue });
  assert.equal(api.picking.value, false);
});

bothPlaces('a pick call that picks again gets dropped for the inner pick', async (place, shape) => {
  const d = deferred();
  let api = null;
  let inner = null;
  const session = opened(place, {
    pick: (pickedId) => {
      if (pickedId === 'outer') inner = track(api.pick('inner'));
      return d.promise;
    },
  });
  api = session.api;
  const outer = track(api.pick('outer'));
  await flush();
  assert.deepEqual(inner.value, DROPPED);
  assert.deepEqual(session.p.log.pick.map((call) => call.id), ['outer']);
  assert.equal(outer.settled, false);
  d.resolve(shape.good());
  await flush();
  assert.deepEqual(outer.value, { kind: 'picked', value: shape.value });
});

bothPlaces('a list call that asks the same port again is answered only for the inner question', async (place) => {
  let port = null;
  let inner = null;
  const session = opened(place, {
    list: (args) => {
      if (args.q === 'outer') inner = track(port.list({ q: 'inner' }));
      return Promise.resolve({ items: [item(String(args.q))] });
    },
  });
  port = session.port;
  const outer = track(port.list({ q: 'outer' }));
  await flush();
  assert.equal(outer.ok, false);
  assert.equal(inner.ok, true);
  assert.deepEqual(inner.value.items.map((entry) => entry.id), ['inner']);
});

bothPlaces('a list getter that asks the same port again keeps the outer question away from the plugin', async (place) => {
  let port = null;
  let inner = null;
  const made = getterImpl(place, 'list', () => {
    inner = track(port.list({ q: 'inner' }));
  });
  const session = opened(place, { impl: made.impl });
  port = session.port;
  made.arm();
  const outer = track(port.list({ q: 'outer' }));
  await flush();
  assert.equal(outer.ok, false);
  assert.equal(inner.ok, true);
  assert.deepEqual(made.calls, [['list', 'inner']]);
});

bothPlaces('a list getter that closes the screen stops the call', async (place) => {
  let api = null;
  const made = getterImpl(place, 'list', () => api.close());
  const session = opened(place, { impl: made.impl });
  api = session.api;
  made.arm();
  const waiting = track(session.port.list({ q: '' }));
  await flush();
  assert.equal(waiting.ok, false);
  assert.deepEqual(made.calls, []);
  assert.equal(api.listPort.value, null);
});

bothPlaces('a pick getter that closes the screen stops the call', async (place) => {
  let api = null;
  const made = getterImpl(place, 'pick', () => api.close());
  const session = opened(place, { impl: made.impl });
  api = session.api;
  made.arm();
  const waiting = track(api.pick('a'));
  assert.equal(api.picking.value, false);
  await flush();
  assert.deepEqual(waiting.value, DROPPED);
  assert.deepEqual(made.calls, []);
  assert.equal(api.picking.value, false);
});

bothPlaces('a pick getter that picks again lets only the inner pick through', async (place, shape) => {
  let api = null;
  let inner = null;
  const d = deferred();
  const made = getterImpl(
    place,
    'pick',
    () => {
      inner = track(api.pick('inner'));
    },
    { pick: () => d.promise },
  );
  const session = opened(place, { impl: made.impl });
  api = session.api;
  made.arm();
  const outer = track(api.pick('outer'));
  await flush();
  assert.deepEqual(outer.value, DROPPED);
  assert.deepEqual(made.calls, [['pick', 'inner']]);
  assert.equal(api.picking.value, true);
  d.resolve(shape.good());
  await flush();
  assert.deepEqual(inner.value, { kind: 'picked', value: shape.value });
  assert.equal(api.picking.value, false);
});

for (const again of [false, true]) {
  const what = again ? 'removes its own registration and registers the same source again' : 'removes its own registration';
  bothPlaces(`a list getter that ${what} stops the call`, async (place) => {
    const table = makeTable();
    let p = null;
    let next = null;
    const made = getterImpl(place, 'list', () => {
      p.off();
      if (again) next = plugin(table, place);
    });
    p = plugin(table, place, { impl: made.impl });
    const { api } = compose(table, place);
    assert.equal(api.open(NAME), true);
    const port = api.listPort.value;
    made.arm();
    const waiting = track(port.list({ q: '' }));
    await flush();
    assert.equal(waiting.ok, false);
    assert.deepEqual(made.calls, []);
    if (again) {
      assert.equal(next.log.list.length, 0, 'the new implementation is not called in its place');
      assert.equal(api.listPort.value, port, 'the same source is still there, so the list stays open');
    } else {
      assert.equal(api.selected.value, null);
    }
  });

  bothPlaces(`a pick getter that ${what} stops the call`, async (place) => {
    const table = makeTable();
    let p = null;
    let next = null;
    const made = getterImpl(place, 'pick', () => {
      p.off();
      if (again) next = plugin(table, place);
    });
    p = plugin(table, place, { impl: made.impl });
    const { api } = compose(table, place);
    assert.equal(api.open(NAME), true);
    const port = api.listPort.value;
    made.arm();
    const waiting = track(api.pick('a'));
    assert.equal(api.picking.value, false);
    await flush();
    assert.deepEqual(waiting.value, FAILED);
    assert.deepEqual(made.calls, []);
    if (again) {
      assert.equal(next.log.pick.length, 0, 'the new implementation is not called in its place');
      assert.equal(api.listPort.value, port);
    } else {
      assert.equal(api.selected.value, null);
    }
  });
}

bothPlaces('selecting the open source again changes nothing, and the waiting list answer is kept', async (place) => {
  const d = deferred();
  const { api, port, p } = opened(place, { list: () => d.promise });
  const selected = api.selected.value;
  const key = api.browserKey.value;
  const waiting = track(port.list({ q: '' }));
  assert.equal(api.select(NAME), true);
  assert.equal(api.selected.value, selected);
  assert.equal(api.listPort.value, port);
  assert.equal(api.browserKey.value, key);
  d.resolve({ items: [item('kept')] });
  await flush();
  assert.equal(waiting.ok, true);
  assert.deepEqual(waiting.value.items.map((entry) => entry.id), ['kept']);
  assert.equal(p.log.list.length, 1);
});

for (const [what, change] of Object.entries({ 'another title': OTHER_DECLARATIONS['another title'], 'another version': OTHER_DECLARATIONS['another version'] })) {
  bothPlaces(`re-registering the open source with ${what} closes its list (the name stays the same)`, async (place) => {
    const d = deferred();
    const { table, p, api, port } = opened(place, { list: () => d.promise });
    const waiting = track(port.list({ q: '' }));
    p.off();
    const next = plugin(table, place, change(place));
    await flush();
    assert.equal(api.selected.value, null);
    assert.equal(api.listPort.value, null);
    assert.deepEqual(names(api), [NAME]);
    if (what === 'another title') assert.deepEqual(api.sources.value, [{ name: NAME, title: '別の棚' }]);
    d.resolve({ items: [item('late')] });
    await flush();
    assert.equal(waiting.ok, false);
    assert.equal(next.log.list.length, 0);
  });
}

for (const what of ['closes the screen', 'opens the screen again', 'selects another source']) {
  bothPlaces(`a list call that ${what} gets no answer through`, async (place) => {
    const table = makeTable();
    plugin(table, place, { id: '@example/beta' });
    let api = null;
    const session = opened(place, {
      table,
      list: () => {
        if (what === 'closes the screen') api.close();
        else if (what === 'opens the screen again') assert.equal(api.open(NAME), true);
        else assert.equal(api.select('@example/beta/shelf'), true);
        return Promise.resolve({ items: [item('from-the-call')] });
      },
    });
    api = session.api;
    const waiting = track(session.port.list({ q: '' }));
    await flush();
    assert.equal(waiting.ok, false);
    if (what === 'closes the screen') assert.equal(api.listPort.value, null);
    else assert.notEqual(api.listPort.value, session.port);
  });
}

bothPlaces('changing the returned objects afterwards does not change what was handed over', async (place, shape) => {
  const listAnswer = { items: [item('a'), item('b')], next: 'n' };
  const pickAnswer = shape.good();
  const { api, port } = opened(place, { list: () => Promise.resolve(listAnswer), pick: () => Promise.resolve(pickAnswer) });
  const listed = track(port.list({ q: '' }));
  await flush();
  const handed = listed.value;
  listAnswer.items[0].title = 'changed';
  listAnswer.items[0].id = 'changed';
  listAnswer.items.push(item('c'));
  listAnswer.next = 'changed';
  assert.deepEqual(handed, { items: [item('a'), item('b')], next: 'n' });
  const picked = track(api.pick('a'));
  await flush();
  for (const key of Object.keys(pickAnswer)) pickAnswer[key] = 'changed';
  assert.deepEqual(picked.value, { kind: 'picked', value: shape.value });
});

// --- 権利つきの選び元（登録し直すと、確かめの答えが出るまで checking になる） -------------

/** 権利つきの選び元を開き、list と pick を待たせる */
async function entitledSession(place) {
  const table = makeTable();
  const verifier = makeVerifier();
  table.registry.setEntitlementVerifier(verifier.api);
  const answers = { list: deferred(), pick: deferred() };
  const p = plugin(table, place, { extra: ENTITLED, list: () => answers.list.promise, pick: () => answers.pick.promise });
  await flush();
  assert.deepEqual(states(table), ['active']);
  const { api } = compose(table, place);
  assert.equal(api.open(NAME), true);
  const port = api.listPort.value;
  // 合成部品の後に付けた聞き手は、同じ知らせの中で、合成部品の後に呼ばれる
  const notices = [];
  table.port.subscribe(() => {
    notices.push({ states: states(table), sources: names(api), selected: api.selected.value?.name ?? null, picking: api.picking.value });
  });
  return { table, verifier, answers, p, api, port, notices };
}

for (const mode of ['the verifier answers at once', 'the verifier answers later']) {
  bothPlaces(`re-registering an entitled source closes it while it is being verified (${mode})`, async (place, shape) => {
    const { table, verifier, answers, p, api, port, notices } = await entitledSession(place);
    const listed = track(port.list({ q: '' }));
    const picked = track(api.pick('a'));
    if (mode.endsWith('later')) verifier.gate = deferred();
    p.off();
    const next = plugin(table, place, { extra: ENTITLED, pick: () => Promise.resolve(shape.other()) });
    assert.deepEqual(states(table), ['checking'], 'the new entry waits for the verifier');
    await flush();
    assert.deepEqual(notices[0], { states: ['checking'], sources: [], selected: null, picking: false }, 'the first notice');
    assert.deepEqual(picked.value, GONE);
    assert.equal(api.listPort.value, null);
    assert.equal(api.browserKey.value, '');
    if (mode.endsWith('later')) {
      assert.equal(notices.length, 1);
      assert.equal(api.open(NAME), false);
      verifier.gate.resolve({ allowed: true });
      await flush();
    }
    assert.equal(notices.length, 2);
    assert.deepEqual(notices[1], { states: ['active'], sources: [NAME], selected: null, picking: false }, 'the second notice');
    assert.equal(api.selected.value, null, 'the list is not reopened by itself');
    answers.list.resolve({ items: [item('late')] });
    answers.pick.resolve(shape.good());
    await flush();
    assert.equal(listed.ok, false);
    assert.deepEqual(picked.value, GONE);
    assert.equal(api.picking.value, false);
    // 開き直すと、新しい実装を呼ぶ
    assert.equal(api.open(NAME), true);
    assert.notEqual(api.listPort.value, port);
    const listedAgain = track(api.listPort.value.list({ q: '' }));
    const pickedAgain = track(api.pick('b'));
    await flush();
    assert.equal(listedAgain.ok, true);
    assert.deepEqual(pickedAgain.value, { kind: 'picked', value: shape.otherValue });
    assert.deepEqual([p.log.list.length, p.log.pick.length], [1, 1], 'the old implementation is not called again');
    assert.deepEqual([next.log.list.length, next.log.pick.length], [1, 1]);
  });
}

bothPlaces('a re-registered entitled source that is then refused stays away', async (place) => {
  const { table, verifier, p, api, notices } = await entitledSession(place);
  verifier.gate = deferred();
  p.off();
  const next = plugin(table, place, { extra: ENTITLED });
  await flush();
  assert.deepEqual(names(api), []);
  verifier.gate.resolve({ allowed: false, code: 'plan' });
  await flush();
  assert.deepEqual(states(table), ['blocked']);
  assert.equal(notices.length, 2);
  assert.deepEqual(names(api), []);
  assert.equal(api.open(NAME), false);
  assert.equal(api.select(NAME), false);
  assert.deepEqual([next.log.list.length, next.log.pick.length], [0, 0]);
});

bothPlaces('nothing is called while an entitled source is being verified', async (place) => {
  // 登録し直した直後（知らせの前）
  const { table, verifier, p, api, port } = await entitledSession(place);
  verifier.gate = deferred();
  p.off();
  const next = plugin(table, place, { extra: ENTITLED });
  assert.deepEqual(states(table), ['checking']);
  const picked = track(api.pick('a'));
  const listed = track(port.list({ q: '' }));
  await flush();
  assert.deepEqual(picked.value, FAILED);
  assert.equal(listed.ok, false);
  // 知らせの後
  assert.deepEqual(names(api), []);
  assert.equal(api.open(NAME), false);
  assert.equal(api.select(NAME), false);
  assert.equal(api.selected.value, null);
  assert.deepEqual([p.log.list.length, p.log.pick.length, next.log.list.length, next.log.pick.length], [0, 0, 0, 0]);
  // 初めての登録が確かめを待つ間
  const fresh = makeTable();
  const freshVerifier = makeVerifier();
  freshVerifier.gate = deferred();
  fresh.registry.setEntitlementVerifier(freshVerifier.api);
  const first = plugin(fresh, place, { extra: ENTITLED });
  const freshApi = compose(fresh, place).api;
  await flush();
  assert.deepEqual(states(fresh), ['checking']);
  assert.deepEqual(names(freshApi), []);
  assert.equal(freshApi.open(), false);
  assert.equal(freshApi.open(NAME), false);
  assert.equal(freshApi.select(NAME), false);
  const freshPick = track(freshApi.pick('a'));
  await flush();
  assert.deepEqual(freshPick.value, DROPPED);
  assert.deepEqual([first.log.list.length, first.log.pick.length], [0, 0]);
});

bothPlaces('verifying the same entitled entry again keeps the list open and the pick waiting', async (place, shape) => {
  const { verifier, answers, api, port, notices } = await entitledSession(place);
  const selected = api.selected.value;
  const key = api.browserKey.value;
  const picked = track(api.pick('a'));
  verifier.gate = deferred();
  verifier.notify();
  await flush();
  const unchanged = () => {
    assert.equal(notices.length, 0, 'the table sends no notice');
    assert.equal(api.selected.value, selected);
    assert.equal(api.listPort.value, port);
    assert.equal(api.browserKey.value, key);
    assert.equal(api.picking.value, true);
    assert.equal(picked.settled, false);
  };
  unchanged();
  verifier.gate.resolve({ allowed: true });
  await flush();
  unchanged();
  answers.pick.resolve(shape.good());
  await flush();
  assert.deepEqual(picked.value, { kind: 'picked', value: shape.value });
});

// --- 権利つきの選び元を、確かめの途中・直後に登録し直す ---------------------------------
// どの題でも、確かめを待つ間は、古い実装も新しい実装も list・pick が呼ばれず、
// 確かめが済んでも、一覧は勝手には開き直らない。

const callCounts = (...plugins) => plugins.map((entry) => [entry.log.list.length, entry.log.pick.length]);

bothPlaces('re-registering an entitled source right after a verdict was settled waits for a new verdict', async (place, shape) => {
  const { table, verifier, p, api } = await entitledSession(place);
  // 1 回目の登録し直し: 確かめの答えが決まって、表が active に戻るまで流す
  verifier.gate = deferred();
  p.off();
  const second = plugin(table, place, { extra: ENTITLED });
  verifier.gate.resolve({ allowed: true });
  await flush();
  assert.deepEqual(states(table), ['active']);
  assert.deepEqual(names(api), [NAME]);
  assert.equal(api.selected.value, null, 'the list is not reopened by itself');
  // 決まった直後に、もう一度登録し直す。新しい確かめの答えが出るまで、選び元は戻らない
  const secondGate = deferred();
  verifier.gate = secondGate;
  second.off();
  const third = plugin(table, place, { extra: ENTITLED, pick: () => Promise.resolve(shape.other()) });
  assert.deepEqual(states(table), ['checking']);
  await flush();
  assert.deepEqual(names(api), []);
  assert.equal(api.open(NAME), false);
  assert.equal(api.select(NAME), false);
  const refused = track(api.pick('a'));
  await flush();
  assert.deepEqual(refused.value, DROPPED);
  assert.deepEqual(callCounts(p, second, third), [[0, 0], [0, 0], [0, 0]], 'nothing is called while the entry is being verified');
  secondGate.resolve({ allowed: true });
  await flush();
  assert.deepEqual(states(table), ['active']);
  assert.deepEqual(names(api), [NAME]);
  assert.equal(api.selected.value, null, 'the list is not reopened by itself');
  assert.equal(api.listPort.value, null);
  // 同じ同期の区間で: 確かめの答えを決め、続きが走る前に外して登録し直す。古い答えで、新しい項目は戻らない
  const gateA = deferred();
  verifier.gate = gateA;
  third.off();
  const fourth = plugin(table, place, { extra: ENTITLED });
  const gateB = deferred();
  gateA.resolve({ allowed: true });
  verifier.gate = gateB;
  fourth.off();
  const fifth = plugin(table, place, { extra: ENTITLED });
  assert.deepEqual(states(table), ['checking']);
  await flush();
  assert.deepEqual(states(table), ['checking'], 'the old verdict does not settle the new entry');
  assert.deepEqual(names(api), []);
  gateB.resolve({ allowed: true });
  await flush();
  assert.deepEqual(states(table), ['active']);
  assert.deepEqual(names(api), [NAME]);
  assert.equal(api.selected.value, null);
  assert.deepEqual(callCounts(third, fourth, fifth), [[0, 0], [0, 0], [0, 0]]);
});

bothPlaces('re-registering an entitled source before its verdict does not bring it back on the verdict of the removed entry', async (place) => {
  const { table, verifier, p, api, port, notices } = await entitledSession(place);
  const gateOne = deferred();
  verifier.gate = gateOne;
  p.off();
  const second = plugin(table, place, { extra: ENTITLED });
  assert.deepEqual(states(table), ['checking']);
  await flush();
  assert.deepEqual(names(api), []);
  assert.equal(api.listPort.value, null);
  // 確かめが済む前に、もう一度登録し直す
  const gateTwo = deferred();
  verifier.gate = gateTwo;
  second.off();
  const third = plugin(table, place, { extra: ENTITLED });
  assert.deepEqual(states(table), ['checking']);
  // 外した項目への許可の答えでは、選び元は戻らない
  gateOne.resolve({ allowed: true });
  await flush();
  assert.deepEqual(states(table), ['checking']);
  assert.deepEqual(names(api), []);
  assert.equal(api.open(NAME), false);
  assert.equal(api.select(NAME), false);
  assert.equal(api.selected.value, null);
  assert.equal(api.listPort.value, null);
  assert.deepEqual(callCounts(p, second, third), [[0, 0], [0, 0], [0, 0]], 'nothing is called while the entry is being verified');
  const listed = track(port.list({ q: '' }));
  await flush();
  assert.equal(listed.ok, false, 'the old list port is closed');
  // 新しい項目の答えで、初めて戻る。一覧は、勝手には開き直らない
  gateTwo.resolve({ allowed: true });
  await flush();
  assert.deepEqual(states(table), ['active']);
  assert.deepEqual(names(api), [NAME]);
  assert.equal(api.selected.value, null, 'the list is not reopened by itself');
  assert.equal(api.listPort.value, null);
  assert.deepEqual(notices.at(-1), { states: ['active'], sources: [NAME], selected: null, picking: false });
  assert.deepEqual(callCounts(p, second, third), [[0, 0], [0, 0], [0, 0]]);
});

for (const name of ['list', 'pick']) {
  bothPlaces(`a ${name} getter that registers the entitled source again keeps it away until the new verdict`, async (place) => {
    const table = makeTable();
    const verifier = makeVerifier();
    table.registry.setEntitlementVerifier(verifier.api);
    let p = null;
    let next = null;
    let gate = null;
    const made = getterImpl(place, name, () => {
      gate = deferred();
      verifier.gate = gate;
      p.off();
      next = plugin(table, place, { extra: ENTITLED });
    });
    p = plugin(table, place, { extra: ENTITLED, impl: made.impl });
    await flush();
    assert.deepEqual(states(table), ['active']);
    const { api } = compose(table, place);
    assert.equal(api.open(NAME), true);
    const port = api.listPort.value;
    made.arm();
    const waiting = name === 'list' ? track(port.list({ q: '' })) : track(api.pick('a'));
    assert.equal(api.picking.value, false);
    await flush();
    if (name === 'list') assert.equal(waiting.ok, false);
    else assert.deepEqual(waiting.value, FAILED);
    assert.deepEqual(made.calls, [], 'the old implementation is not called');
    assert.equal(next.log.list.length + next.log.pick.length, 0, 'the new implementation is not called in its place');
    assert.deepEqual(states(table), ['checking']);
    assert.deepEqual(names(api), []);
    assert.equal(api.selected.value, null);
    assert.equal(api.listPort.value, null);
    assert.equal(api.picking.value, false);
    gate.resolve({ allowed: true });
    await flush();
    assert.deepEqual(states(table), ['active']);
    assert.deepEqual(names(api), [NAME]);
    assert.equal(api.selected.value, null, 'the list is not reopened by itself');
    assert.deepEqual(made.calls, []);
    assert.equal(next.log.list.length + next.log.pick.length, 0);
  });
}

bothPlaces('an entitled source that is allowed after a refusal is offered again while other sources stay open', async (place, shape) => {
  const table = makeTable();
  const verifier = makeVerifier();
  table.registry.setEntitlementVerifier(verifier.api);
  const OTHER = '@example/beta/shelf';
  const pickOther = deferred();
  const listEntitled = deferred();
  const entitled = plugin(table, place, { extra: ENTITLED, list: () => listEntitled.promise });
  const other = plugin(table, place, { id: '@example/beta', list: () => Promise.resolve({ items: [item('o')] }), pick: () => pickOther.promise });
  await flush();
  assert.deepEqual(states(table), ['active', 'active']);
  // 実体は 2 つ。A はほかの選び元を開いて選んでいる最中、B は権利つきの選び元を開いて一覧を待つ
  const A = compose(table, place).api;
  const B = compose(table, place).api;
  assert.equal(A.open(OTHER), true);
  assert.equal(B.open(NAME), true);
  const portA = A.listPort.value;
  const keyA = A.browserKey.value;
  const portB = B.listPort.value;
  const picked = track(A.pick('x'));
  const listed = track(portB.list({ q: '' }));
  await flush();
  assert.equal(A.picking.value, true);
  // 権利が無くなる
  verifier.verdict = { allowed: false, code: 'plan' };
  verifier.notify();
  await flush();
  assert.deepEqual(states(table).sort(), ['active', 'blocked']);
  assert.deepEqual(names(A), [OTHER]);
  assert.deepEqual(names(B), [OTHER]);
  assert.equal(B.selected.value, null);
  assert.equal(A.selected.value?.name, OTHER);
  assert.equal(A.listPort.value, portA);
  assert.equal(A.picking.value, true);
  assert.equal(picked.settled, false);
  // 権利が戻る。確かめ直しの間は、まだ戻らない
  verifier.verdict = { allowed: true };
  verifier.gate = deferred();
  verifier.notify();
  await flush();
  assert.deepEqual(names(A), [OTHER]);
  assert.deepEqual(names(B), [OTHER]);
  assert.equal(B.open(NAME), false);
  verifier.gate.resolve({ allowed: true });
  await flush();
  assert.deepEqual(states(table), ['active', 'active']);
  assert.deepEqual([...names(A)].sort(), [NAME, OTHER].sort());
  assert.deepEqual([...names(B)].sort(), [NAME, OTHER].sort());
  // どちらの実体も、勝手には開き直さず、開いていた物も替えない
  assert.equal(B.selected.value, null, 'the list is not reopened by itself');
  assert.equal(B.listPort.value, null);
  assert.equal(A.selected.value?.name, OTHER);
  assert.equal(A.listPort.value, portA);
  assert.equal(A.browserKey.value, keyA);
  assert.equal(A.picking.value, true);
  assert.equal(picked.settled, false);
  assert.deepEqual(callCounts(entitled, other), [[1, 0], [0, 1]], 'only the calls made before the refusal were made');
  pickOther.resolve(shape.good());
  listEntitled.resolve({ items: [item('late')] });
  await flush();
  assert.deepEqual(picked.value, { kind: 'picked', value: shape.value });
  assert.equal(listed.ok, false, 'the answer to the closed list is not delivered');
});

// --- mapImage だけの行 ---------------------------------------------------------
// 地図の画像を選ぶ置き場だけの決まり: pick の引数の地図の uid・答えの形の検査・注意の文・応答の無い印。
// 時間は、node の模擬のタイマー（mock.timers）で進める。実時間は待たない。

const MAP = 'mapImage';
const MAP_URL = 'https://iiif.example/1';
const THUMBNAIL_UNAVAILABLE = 'mapedit.picker.thumbnail_unavailable';
const mapAnswer = (over = {}) => ({ delivery: { type: 'iiifImage', url: MAP_URL }, width: 100, height: 200, ...over });
const mapValue = (over = {}) => ({ delivery: { type: 'iiifImage', url: MAP_URL }, width: 100, height: 200, warnings: [], ...over });
const mapPicked = (over = {}) => ({ kind: 'picked', value: mapValue(over) });
/** 無応答の印が立つまでの時間。試験は短く渡す */
const QUIET = { answerTimeoutMs: 60, unresponsiveMs: 1000 };

/** 模擬のタイマーの中で題を流す。終わったら必ず元に戻す */
async function withClock(fn) {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await fn((ms) => mock.timers.tick(ms));
  } finally {
    mock.timers.reset();
  }
}

check('mapImage: pick receives the map uid read at the time of the call, once per pick, and a fresh context each time', async () => {
  let uid = 'map-1';
  let reads = 0;
  const { api, p } = opened(MAP, {
    compose: {
      mapUid: () => {
        reads += 1;
        return uid;
      },
    },
    pick: (pickedId, context) => {
      context.mapUid = 'changed by the plugin';
      return Promise.resolve(mapAnswer());
    },
  });
  assert.equal(reads, 0, 'the function is not read when the composable is made or opened');
  const first = track(api.pick('a'));
  await flush();
  assert.equal(first.value.kind, 'picked');
  assert.equal(reads, 1);
  uid = 'map-2';
  const second = track(api.pick('b'));
  await flush();
  assert.equal(second.value.kind, 'picked');
  assert.equal(reads, 2);
  assert.deepEqual(p.log.pick.map((call) => [call.id, call.context]), [
    ['a', { mapUid: 'map-1', locale: 'ja' }],
    ['b', { mapUid: 'map-2', locale: 'ja' }],
  ]);
  assert.notEqual(p.log.pick[0].raw, p.log.pick[1].raw);
});

const BAD_MAP_UIDS = {
  'throws': () => {
    throw new Error('boom');
  },
  'returns an empty string': () => '',
  'returns a number': () => 5,
  'returns nothing': () => undefined,
  'returns null': () => null,
  'returns a promise': () => Promise.resolve('map-1'),
};
for (const [how, mapUid] of Object.entries(BAD_MAP_UIDS)) {
  check(`mapImage: a map uid function that ${how} fails the pick without reading or calling the plugin`, async () => {
    const counting = countingImpl(MAP);
    const { api } = opened(MAP, { impl: counting.impl, compose: { mapUid } });
    const before = { ...counting.reads };
    const waiting = track(api.pick('a'));
    assert.equal(api.picking.value, false, 'nothing was started');
    await flush();
    assert.deepEqual(waiting.value, FAILED);
    assert.deepEqual(counting.reads, before, 'no field of the implementation was read');
    assert.deepEqual(counting.called.pick, []);
    assert.equal(api.picking.value, false);
  });
}

check('mapImage: a map uid function that closes the composable ends the pick as dropped, and the plugin is not called', async () => {
  const counting = countingImpl(MAP);
  let target = null;
  const { api } = opened(MAP, {
    impl: counting.impl,
    compose: {
      mapUid: () => {
        target.close();
        return 'map-1';
      },
    },
  });
  target = api;
  const waiting = track(api.pick('a'));
  await flush();
  assert.deepEqual(waiting.value, DROPPED);
  assert.deepEqual(counting.called.pick, []);
  assert.equal(api.picking.value, false);
  assert.equal(api.selected.value, null);
});

check('mapImage: a correct answer is passed on as a new value that holds only the contract fields', async () => {
  const answer = { ...mapAnswer({ delivery: { type: 'iiifImage', url: MAP_URL, extra: 2 } }), extra: 1 };
  const { api } = opened(MAP, { pick: () => Promise.resolve(answer) });
  const waiting = track(api.pick('a'));
  await flush();
  assert.deepEqual(waiting.value, mapPicked());
  assert.deepEqual(Object.keys(waiting.value.value), ['delivery', 'width', 'height', 'warnings']);
  assert.deepEqual(Object.keys(waiting.value.value.delivery), ['type', 'url']);
  answer.delivery.url = 'https://changed.example/';
  answer.width = 1;
  assert.deepEqual(waiting.value, mapPicked(), 'a later change of the answer does not reach the value');
});

const withoutField = (name) => {
  const answer = mapAnswer();
  delete answer[name];
  return answer;
};
const BAD_MAP_ANSWERS = {
  'a string': 'x',
  'an array': [],
  'null': null,
  'a number': 3,
  'an empty object': {},
  'no delivery': withoutField('delivery'),
  'a null delivery': mapAnswer({ delivery: null }),
  'a string delivery': mapAnswer({ delivery: MAP_URL }),
  'an array delivery': mapAnswer({ delivery: [] }),
  'type url': mapAnswer({ delivery: { type: 'url', url: MAP_URL } }),
  'type tiles': mapAnswer({ delivery: { type: 'tiles', url: MAP_URL } }),
  'no type': mapAnswer({ delivery: { url: MAP_URL } }),
  'a numeric type': mapAnswer({ delivery: { type: 5, url: MAP_URL } }),
  'a type in capitals': mapAnswer({ delivery: { type: 'IIIFIMAGE', url: MAP_URL } }),
  'no url': mapAnswer({ delivery: { type: 'iiifImage' } }),
  'a numeric url': mapAnswer({ delivery: { type: 'iiifImage', url: 5 } }),
  'a null url': mapAnswer({ delivery: { type: 'iiifImage', url: null } }),
  'an empty url': mapAnswer({ delivery: { type: 'iiifImage', url: '' } }),
  'an http url': mapAnswer({ delivery: { type: 'iiifImage', url: 'http://iiif.example/1' } }),
  'a loopback url': mapAnswer({ delivery: { type: 'iiifImage', url: 'https://127.0.0.1/1' } }),
  'a private address url': mapAnswer({ delivery: { type: 'iiifImage', url: 'https://10.0.0.1/1' } }),
  'a link-local url': mapAnswer({ delivery: { type: 'iiifImage', url: 'https://169.254.169.254/1' } }),
  'an ipv6 loopback url': mapAnswer({ delivery: { type: 'iiifImage', url: 'https://[::1]/1' } }),
  'a url that cannot be read': mapAnswer({ delivery: { type: 'iiifImage', url: 'not a url' } }),
  'a script url': mapAnswer({ delivery: { type: 'iiifImage', url: 'javascript:alert(1)' } }),
  'a zero width': mapAnswer({ width: 0 }),
  'a negative width': mapAnswer({ width: -1 }),
  'a width that is not a finite number': mapAnswer({ width: Number.NaN }),
  'an infinite width': mapAnswer({ width: Number.POSITIVE_INFINITY }),
  'a string width': mapAnswer({ width: '100' }),
  'no width': withoutField('width'),
  'a zero height': mapAnswer({ height: 0 }),
  'a negative height': mapAnswer({ height: -1 }),
  'a height that is not a finite number': mapAnswer({ height: Number.NaN }),
  'a string height': mapAnswer({ height: '200' }),
  'no height': withoutField('height'),
  'warnings that are a string': mapAnswer({ warnings: 'careful' }),
  'warnings that are an object': mapAnswer({ warnings: { ja: 'careful' } }),
  'warnings that are a number': mapAnswer({ warnings: 3 }),
};
for (const [what, answer] of Object.entries(BAD_MAP_ANSWERS)) {
  check(`mapImage: an answer with ${what} is a failed pick, and nothing is passed on`, async () => {
    const { api } = opened(MAP, { pick: () => Promise.resolve(answer) });
    const waiting = track(api.pick('a'));
    await flush();
    assert.deepEqual(waiting.value, FAILED);
    assert.equal(api.picking.value, false);
  });
}

check('mapImage: an err is read before the rest of the answer, and an unusable err becomes the standard text', async () => {
  const cases = [
    [{ err: 'だめでした', ...mapAnswer() }, 'だめでした'],
    [{ err: { ja: 'だめ', en: 'no' }, ...mapAnswer() }, 'だめ'],
    [{ err: '   ', ...mapAnswer() }, PICK_FAILED],
    [{ err: '', ...mapAnswer() }, PICK_FAILED],
    [{ err: 5, ...mapAnswer() }, PICK_FAILED],
    [{ err: 'あ'.repeat(501) }, `${'あ'.repeat(500)}…`],
  ];
  for (const [answer, message] of cases) {
    const { api } = opened(MAP, { pick: () => Promise.resolve(answer) });
    const waiting = track(api.pick('a'));
    await flush();
    assert.deepEqual(waiting.value, { kind: 'failed', message }, JSON.stringify(answer).slice(0, 60));
  }
});

check('mapImage: warnings become sentences in the current language, in the order of the answer, without repeats', async () => {
  const cases = [
    [undefined, []],
    [[], []],
    [[{ ja: '注意', en: 'care' }, 'そのまま'], ['注意', 'そのまま']],
    [[5, null, '', '   ', {}, { ja: 1 }, []], [THUMBNAIL_UNAVAILABLE]],
    [['same', { ja: 'same' }, 'other', 'same'], ['same', 'other']],
    [['a', 5, 'b', null], ['a', THUMBNAIL_UNAVAILABLE, 'b']],
    [['あ'.repeat(501)], [`${'あ'.repeat(500)}…`]],
  ];
  for (const [warnings, expected] of cases) {
    const answer = warnings === undefined ? mapAnswer() : mapAnswer({ warnings });
    const { api } = opened(MAP, { pick: () => Promise.resolve(answer) });
    const waiting = track(api.pick('a'));
    await flush();
    assert.deepEqual(waiting.value, mapPicked({ warnings: expected }), JSON.stringify(warnings)?.slice(0, 60));
  }
});

check('mapImage: a pick that does not answer sets the unresponsive mark after the time limit, and keeps waiting', async () => {
  await withClock(async (tick) => {
    const d = deferred();
    const { api } = opened(MAP, { pick: () => d.promise, compose: { limits: QUIET } });
    assert.equal(api.unresponsive.value, false);
    const waiting = track(api.pick('a'));
    await flush();
    tick(999);
    assert.equal(api.unresponsive.value, false, 'not before the time limit');
    tick(1);
    assert.equal(api.unresponsive.value, true);
    assert.equal(api.picking.value, true, 'it is not a hard time limit: the pick keeps waiting');
    assert.equal(waiting.settled, false);
    d.resolve(mapAnswer());
    await flush();
    assert.deepEqual(waiting.value, mapPicked());
    assert.equal(api.unresponsive.value, false);
    assert.equal(api.picking.value, false);
    tick(10_000);
    assert.equal(api.unresponsive.value, false, 'time passing after the answer sets nothing');
  });
  await withClock(async (tick) => {
    const d = deferred();
    const { api } = opened(MAP, { pick: () => d.promise, compose: { limits: QUIET } });
    const waiting = track(api.pick('a'));
    await flush();
    tick(999);
    d.resolve(mapAnswer());
    await flush();
    assert.equal(waiting.value.kind, 'picked');
    tick(10_000);
    assert.equal(api.unresponsive.value, false, 'an answer in time leaves the mark down');
  });
});

check('mapImage: closing after the mark is set drops the pick, lowers the mark, and ignores the late answer', async () => {
  await withClock(async (tick) => {
    const d = deferred();
    const { api } = opened(MAP, { pick: () => d.promise, compose: { limits: QUIET } });
    const waiting = track(api.pick('a'));
    await flush();
    tick(1000);
    assert.equal(api.unresponsive.value, true);
    api.close();
    assert.equal(api.unresponsive.value, false);
    assert.equal(api.picking.value, false);
    assert.equal(api.selected.value, null);
    await flush();
    assert.deepEqual(waiting.value, DROPPED);
    d.resolve(mapAnswer());
    await flush();
    assert.deepEqual(waiting.value, DROPPED);
    assert.equal(api.picking.value, false);
    assert.equal(api.unresponsive.value, false);
    assert.equal(api.selected.value, null);
    tick(10_000);
    assert.equal(api.unresponsive.value, false);
  });
});

check('mapImage: the timer of an earlier pick does not set the mark of a later pick', async () => {
  // 打ち切った後に、同じ選び元を開き直して、もう一度選ぶ
  await withClock(async (tick) => {
    const d = deferred();
    const { api } = opened(MAP, { pick: () => d.promise, compose: { limits: QUIET } });
    const first = track(api.pick('a'));
    await flush();
    tick(500);
    api.close();
    assert.equal(api.open(NAME), true);
    const second = track(api.pick('b'));
    await flush();
    tick(500);
    assert.equal(api.unresponsive.value, false, 'the time of the first pick has passed');
    tick(499);
    assert.equal(api.unresponsive.value, false);
    tick(1);
    assert.equal(api.unresponsive.value, true, 'the time of the second pick has passed');
    api.close();
    assert.deepEqual(first.value, DROPPED);
    await flush();
    assert.deepEqual(second.value, DROPPED);
  });
  // 選ぶ関数の中から、閉じて・開き直して・もう一度選ぶ
  await withClock(async (tick) => {
    const outer = deferred();
    const inner = deferred();
    let target = null;
    let nested = null;
    let calls = 0;
    const { api } = opened(MAP, {
      compose: { limits: QUIET },
      pick: () => {
        calls += 1;
        if (calls > 1) return inner.promise;
        target.close();
        target.open(NAME);
        nested = track(target.pick('b'));
        return outer.promise;
      },
    });
    target = api;
    const first = track(api.pick('a'));
    await flush();
    assert.deepEqual(first.value, DROPPED);
    assert.equal(api.picking.value, true, 'the nested pick is the one that is running');
    tick(500);
    inner.resolve(mapAnswer());
    await flush();
    assert.deepEqual(nested.value, mapPicked());
    assert.equal(api.picking.value, false);
    tick(10_000);
    assert.equal(api.unresponsive.value, false, 'the earlier pick left no timer that could set the mark');
    outer.resolve(mapAnswer());
    await flush();
    assert.equal(api.unresponsive.value, false);
  });
  // 選び元が無くなって終わった後に、時間が過ぎる
  await withClock(async (tick) => {
    const d = deferred();
    const { api, p } = opened(MAP, { pick: () => d.promise, compose: { limits: QUIET } });
    const waiting = track(api.pick('a'));
    await flush();
    p.off();
    await flush();
    assert.deepEqual(waiting.value, GONE);
    assert.equal(api.unresponsive.value, false);
    tick(10_000);
    assert.equal(api.unresponsive.value, false);
  });
});

for (const place of ['asset', 'iiifImport']) {
  check(`the other places never set the unresponsive mark [${place}]`, async () => {
    await withClock(async (tick) => {
      const d = deferred();
      const { api } = opened(place, { pick: () => d.promise, compose: { limits: QUIET } });
      assert.equal(api.unresponsive.value, false);
      const waiting = track(api.pick('a'));
      await flush();
      tick(100_000);
      assert.equal(api.unresponsive.value, false);
      assert.equal(api.picking.value, true);
      d.resolve(PLACES[place].good());
      await flush();
      assert.equal(waiting.value.kind, 'picked');
      assert.equal(api.unresponsive.value, false);
    });
  });
}

check('mapImage: a pick that removes its own registration, throws, or is refused leaves no mark', async () => {
  await withClock(async (tick) => {
    // 選ぶ関数の中から自分を外す
    const d = deferred();
    let handle = null;
    const { api, p } = opened(MAP, {
      compose: { limits: QUIET },
      pick: () => {
        handle.off();
        return d.promise;
      },
    });
    handle = p;
    const removed = track(api.pick('a'));
    await flush();
    assert.deepEqual(removed.value, GONE);
    assert.equal(api.picking.value, false);
    tick(10_000);
    assert.equal(api.unresponsive.value, false);
    d.resolve(mapAnswer());
    await flush();
    assert.deepEqual(removed.value, GONE);
  });
  for (const [how, behaviour] of Object.entries({
    'throws': () => {
      throw new Error('boom');
    },
    'rejects': () => Promise.reject(new Error('boom')),
  })) {
    await withClock(async (tick) => {
      const { api } = opened(MAP, { pick: behaviour, compose: { limits: QUIET } });
      const waiting = track(api.pick('a'));
      await flush();
      assert.deepEqual(waiting.value, FAILED, how);
      assert.equal(api.picking.value, false);
      tick(10_000);
      assert.equal(api.unresponsive.value, false, how);
    });
  }
  // 取り出しの getter の中から自分を外す
  await withClock(async (tick) => {
    let p = null;
    const made = getterImpl(MAP, 'pick', () => p.off());
    const table = makeTable();
    p = plugin(table, MAP, { impl: made.impl });
    const { api } = compose(table, MAP, { limits: QUIET });
    assert.equal(api.open(NAME), true);
    made.arm();
    const waiting = track(api.pick('a'));
    await flush();
    assert.deepEqual(waiting.value, FAILED);
    assert.deepEqual(made.calls, []);
    tick(10_000);
    assert.equal(api.unresponsive.value, false);
  });
});

check('mapImage: the number of sources follows the table by notices alone, and counts only active entries', async () => {
  const table = makeTable();
  const verifier = makeVerifier();
  table.registry.setEntitlementVerifier(verifier.api);
  const { api } = compose(table, MAP);
  assert.equal(api.sources.value.length, 0);
  const a = plugin(table, MAP);
  await flush();
  assert.equal(api.sources.value.length, 1, 'one registered');
  a.off();
  await flush();
  assert.equal(api.sources.value.length, 0, 'removed');
  // 確かめの間は数えない。許可で 1
  verifier.gate = deferred();
  const entitled = plugin(table, MAP, { id: '@example/entitled', extra: ENTITLED });
  await flush();
  assert.deepEqual(states(table), ['checking']);
  assert.equal(api.sources.value.length, 0, 'being verified');
  verifier.gate.resolve({ allowed: true });
  await flush();
  assert.equal(api.sources.value.length, 1, 'allowed');
  // 不許可は数えない
  verifier.verdict = { allowed: false, code: 'plan' };
  verifier.gate = null;
  verifier.notify();
  await flush();
  assert.deepEqual(states(table), ['blocked']);
  assert.equal(api.sources.value.length, 0, 'refused');
  verifier.verdict = { allowed: true };
  verifier.notify();
  await flush();
  assert.equal(api.sources.value.length, 1, 'allowed again');
  // 2 つ登録して 1 つ外す
  const b = plugin(table, MAP, { id: '@example/second' });
  await flush();
  assert.equal(api.sources.value.length, 2);
  b.off();
  await flush();
  assert.equal(api.sources.value.length, 1);
  entitled.off();
  await flush();
  assert.equal(api.sources.value.length, 0);
  // 何も登録していない表（入口を置かないホスト）は、0 のまま
  const empty = compose(makeTable(), MAP).api;
  await flush();
  assert.equal(empty.sources.value.length, 0);
});

check('mapImage: open() reads the table at once, so a decision can use a fresh count', async () => {
  const table = makeTable();
  const p = plugin(table, MAP);
  const { api } = compose(table, MAP);
  assert.equal(api.sources.value.length, 1);
  // 外した同じ同期の区間では、数は古いまま。open() が読み直す
  p.off();
  assert.equal(api.sources.value.length, 1, 'the notice is not out yet');
  assert.equal(api.open(), false);
  assert.equal(api.sources.value.length, 0, 'right after open() the count is fresh');
  // 登録した同じ同期の区間
  const q = plugin(table, MAP);
  assert.equal(api.sources.value.length, 0, 'the notice is not out yet');
  assert.equal(api.open(), true);
  assert.equal(api.sources.value.length, 1);
  await flush();
  assert.equal(api.sources.value.length, 1, 'the notice that comes later changes nothing');
  // 2 つのうち 1 つを外す
  const r = plugin(table, MAP, { id: '@example/second' });
  await flush();
  q.off();
  assert.equal(api.open(), true);
  assert.equal(api.sources.value.length, 1);
  r.off();
  await flush();
  // 確かめの間と不許可は、open() でも数えない
  const verifying = makeTable();
  const verifier = makeVerifier();
  verifier.gate = deferred();
  verifying.registry.setEntitlementVerifier(verifier.api);
  plugin(verifying, MAP, { extra: ENTITLED });
  const other = compose(verifying, MAP).api;
  assert.equal(other.open(), false);
  assert.equal(other.sources.value.length, 0);
  verifier.gate.resolve({ allowed: false, code: 'plan' });
  await flush();
  assert.equal(other.open(), false);
  assert.equal(other.sources.value.length, 0);
  // pick を待つ間の open() は、その pick を dropped で終わらせる
  const d = deferred();
  const waitingSession = opened(MAP, { pick: () => d.promise });
  const waiting = track(waitingSession.api.pick('a'));
  await flush();
  assert.equal(waitingSession.api.picking.value, true);
  assert.equal(waitingSession.api.open(), true);
  await flush();
  assert.deepEqual(waiting.value, DROPPED);
  assert.equal(waitingSession.api.picking.value, false);
});

await runCases('Part 2 (usePluginSources behaviour)');

// ---------------------------------------------------------------------------
// Part 3: 画面と部品のソースの形を、文字列の照合で固定する
// ---------------------------------------------------------------------------
check('the shared list part takes its types from the source composable and is otherwise untouched', async () => {
  assert.match(browser, /import type \{ EditorSourceItem, SourceListPort \} from "\.\.\/composables\/usePluginSources";/);
  assert.match(browser, /\n  source: SourceListPort;\n/);
  assert.match(browser, /const items = ref<EditorSourceItem\[\]>\(\[\]\);/);
  assert.doesNotMatch(browser, /from "\.\.\/electron"/, 'no type of the list part comes from the host ports any more');
  // 部品の中の番人（描画を守る番号・最初の 1 回だけ読む・250 ミリ秒・IME）は、そのまま
  assert.match(browser, /const token = \+\+requestToken;/);
  assert.match(browser, /if \(!active \|\| loaded\) return;/);
  assert.match(browser, /\}, 250\);/);
  assert.match(browser, /if \(isComposing\.value\) return;/);
});

// --- アセットを選ぶ画面 ---
const assetPickExternal = () => extract(assetPicker, 'const pickExternal = async', 'const pickUrl', 'AssetPicker pickExternal');
const assetSourceTab = () => extract(assetPicker, 'const openSourceTab = ', '\n};\n', 'AssetPicker openSourceTab');

check('the asset picker reads its sources through the composable only', async () => {
  assert.match(assetPicker, /const pluginSources = usePluginSources\(\{ place: "asset" \}\);/);
  assert.doesNotMatch(assetPicker, /window\.imageAssets\?\.externalSource|externalSource/, 'the host port is not read any more');
  assert.doesNotMatch(assetPicker, /getEditorPluginHostPort|takePluginFunction|callPlugin/);
  assert.equal((assetPicker.match(/\.pick\(/g) ?? []).length, 1, 'the only pick call is the one of the composable');
  assert.match(assetPicker, /await pluginSources\.pick\(id\)/);
});

check('the asset picker shows one tab per source, and no tab and no list without a source', async () => {
  assert.match(assetPicker, /<li v-for="source in pluginSources\.sources\.value" :key="source\.name" class="nav-item">/, 'no source → no tab');
  const tab = extract(assetPicker, '<li v-for="source in pluginSources.sources.value"', '</li>', 'the source tab');
  assert.match(tab, /data-testid="asset-picker-external-tab"\s+:data-plugin-source="source\.name"/);
  assert.match(tab, /\{\{ source\.title \}\}/);
  assert.match(tab, /:class="\{ active: activeTab === 'external' && pluginSources\.selected\.value\?\.name === source\.name \}"/);
  // 選んでいる最中は、開いていない選び元のタブを押せない
  assert.match(tab, /:disabled="pluginSources\.picking\.value && pluginSources\.selected\.value\?\.name !== source\.name"/);
  assert.match(tab, /@click="openSourceTab\(source\.name\)"/);
  assert.match(assetPicker, /<div v-if="pluginSources\.listPort\.value" v-show="activeTab === 'external'">/);
  // 外のタブの塊は v-if の連なり（iconset → assets → url）の後ろに置く。間に挟むと URL のタブの v-else-if が外の塊に付いてしまう
  assert.ok(
    assetPicker.indexOf('<div v-if="pluginSources.listPort.value" v-show') > assetPicker.indexOf('<div v-else-if="activeTab === \'url\'">'),
    'the source block must follow the iconset/assets/url v-if chain',
  );
  // タブの置き場所は、アセットのタブと URL のタブの間
  assert.ok(assetPicker.indexOf("activeTab = 'assets'") < assetPicker.indexOf('<li v-for="source in pluginSources.sources.value"'));
  assert.ok(assetPicker.indexOf('<li v-for="source in pluginSources.sources.value"') < assetPicker.indexOf("activeTab = 'url'"));
});

check('the asset picker hands the list port and its key to the shared list part', async () => {
  const block = extract(assetPicker, '<div v-if="pluginSources.listPort.value" v-show', '</div>', 'the source block');
  assert.match(block, /<ExternalItemBrowser\s+:key="pluginSources\.browserKey\.value"\s+:source="pluginSources\.listPort\.value"\s+:active="activeTab === 'external'"/);
  assert.match(block, /:search-placeholder="t\('plugin_source\.search_placeholder'\)"\s+:load-failed-message="t\('plugin_source\.load_failed'\)"/);
  // 選んでいる間は一覧を押せない
  assert.match(block, /:disabled="pluginSources\.picking\.value"\s+@pick="pickExternal"/);
  assert.match(block, /data-testid="asset-picker-external-error"/);
});

check('the asset picker closes the composable when it is cancelled or hidden, and opens it when shown', async () => {
  // 閉じたとき（キャンセル・Escape・背景・親が visible を下ろす）に、選んでいる最中の答えを捨てる
  assert.match(assetPicker, /const onCancel = \(\): void => \{\s*pluginSources\.close\(\);\s*emit\("close"\);/);
  assert.match(assetPicker, /\(visible\) => \{\s*if \(!visible\) \{\s*pluginSources\.close\(\);\s*return;\s*\}\s*picked = false;\s*pluginSources\.open\(\);\s*externalError\.value = "";/);
  assert.match(assetPicker, /useModalDialog\(\{ root: dialogRoot, open: \(\) => props\.visible, onEscape: onCancel \}\)/);
  assert.match(assetPicker, /@click\.self="onCancel"/);
});

check('the asset picker picks once, and drops an answer that arrives after it was hidden', async () => {
  const body = assetPickExternal();
  assert.match(body, /=> \{\s*if \(picked\) return;/, 'one pick per opening');
  assert.match(body, /const outcome = await pluginSources\.pick\(id\);\s*\/\/[^\n]*\n\s*if \(!props\.visible\) return;/, 'a late answer after closing is dropped');
  assert.ok(body.indexOf('if (!props.visible) return;') < body.indexOf('pickAsset('), 'the visibility check comes before the selection');
  assert.match(assetPicker, /const emitSelect = \(value: string\): void => \{\s*if \(picked\) return;\s*picked = true;/);
});

check('the asset picker writes the selection outside any failure handling', async () => {
  const body = assetPickExternal();
  assert.doesNotMatch(body, /\btry\b|\bcatch\b/, 'an exception of the parent handler is not turned into a pick failure');
  assert.match(body, /if \(outcome\.kind === "failed"\) \{\s*externalError\.value = outcome\.message;\s*return;\s*\}/);
  assert.match(body, /if \(outcome\.kind === "picked"\) pickAsset\(outcome\.value\);/);
});

check('the asset picker selects the source before it shows the source tab', async () => {
  const body = assetSourceTab();
  const select = body.indexOf('pluginSources.select(');
  const show = body.indexOf('activeTab.value = "external"');
  assert.ok(select >= 0 && show > select, 'select is called first');
  assert.equal(body.split('activeTab.value =').length - 1, 1, 'the tab is written in one place');
  assert.match(body, /const switched = pluginSources\.select\(name\);\s*if \(!switched && pluginSources\.selected\.value\?\.name !== name\) return;/, 'the tab is shown when the source opened, or when it is the open source');
  assert.match(body, /if \(switched && before !== name\) externalError\.value = "";/, 'the failure of the previous source is not kept after switching');
  // 開いている選び元が無くなったら、最初のタブへ戻る
  assert.match(assetPicker, /\(\) => pluginSources\.selected\.value,\s*\(selected\) => \{\s*if \(selected \|\| activeTab\.value !== "external"\) return;\s*activeTab\.value = props\.mode === "icon" \? "iconset" : "assets";\s*externalError\.value = "";/);
});

// --- IIIF から取り込む画面 ---
const iiifPick = () => extract(iiifDialog, 'async function applyExternalPick', '\n}\n', 'IiifImportDialog applyExternalPick');
const templateOf = (source) => source.slice(0, source.indexOf('<script setup'));
const scriptOf = (source) => extract(source, '<script setup', '</script>', 'script setup');
/** 関数の本体の、最初の return の行 */
function firstReturnOf(source, name) {
  const body = extract(source, `function ${name}(`, '\n}\n', name);
  const line = body.split('\n').find((text) => /\breturn\b/.test(text));
  assert.ok(line, `${name} has a return`);
  return line.trim();
}

check('the IIIF import dialog reads its sources through the composable only', async () => {
  assert.match(iiifDialog, /const pluginSources = usePluginSources\(\{ place: ['"]iiifImport['"] \}\);/);
  assert.doesNotMatch(iiifDialog, /window\.iiifImport\?\.externalSource|externalSource|pickerSource/, 'the host port is not read any more');
  assert.doesNotMatch(iiifDialog, /getEditorPluginHostPort|takePluginFunction|callPlugin/);
  assert.equal((iiifDialog.match(/\.pick\(/g) ?? []).length, 1, 'the only pick call is the one of the composable');
  assert.doesNotMatch(iiifDialog, /\.list\(\{/, 'IiifImportDialog must not call list() itself');
  // 登録の出入りは表の知らせで届く。窓に戻った時・ポインタが乗った時の読み直しは無い
  assert.doesNotMatch(iiifDialog, /addEventListener|removeEventListener|'focus'|'pointerover'|"focus"|"pointerover"/);
});

check('the IIIF import dialog shows one button per source, and no button without a source', async () => {
  assert.match(
    iiifDialog,
    /<button\s+v-for="source in pluginSources\.sources\.value"\s+:key="source\.name"[\s\S]*?data-testid="iiif-import-external"\s+:data-plugin-source="source\.name"\s+:disabled="locked"\s+@click="openExternalPicker\(source\.name\)"\s*>\{\{ source\.title \}\}<\/button>/,
    'no source → no button',
  );
  assert.match(
    iiifDialog,
    /<ExternalItemPickerDialog\s+v-if="externalPickerVisible && pluginSources\.listPort\.value && pluginSources\.selected\.value"\s+:key="pluginSources\.browserKey\.value"\s+:title="pluginSources\.selected\.value\.title"\s+:source="pluginSources\.listPort\.value"/,
  );
  assert.match(iiifDialog, /:search-placeholder="t\('plugin_source\.search_placeholder'\)"\s+:load-failed-message="t\('plugin_source\.load_failed'\)"\s+@pick="applyExternalPick"\s+@close="closeExternalPicker"/);
  assert.match(extract(iiifDialog, 'function openExternalPicker', '\n}\n', 'openExternalPicker'), /if \(locked\.value\) return;\s*externalError\.value = '';\s*if \(pluginSources\.open\(name\)\) externalPickerVisible\.value = true;/);
});

check('the IIIF import dialog closes the composable when it is cancelled or the picker is closed', async () => {
  assert.match(iiifDialog, /async function cancel\(\): Promise<void> \{\s*pluginSources\.close\(\);\s*externalPickerVisible\.value = false;/);
  assert.match(iiifDialog, /function closeExternalPicker\(\): void \{\s*externalPickerVisible\.value = false;\s*pluginSources\.close\(\);\s*\}/);
  // 開いている選び元が無くなったら、選ぶ画面を閉じる
  assert.match(iiifDialog, /\(\) => pluginSources\.selected\.value,\s*\(selected\) => \{\s*if \(!selected\) externalPickerVisible\.value = false;/);
});

check('the IIIF import dialog closes the picker, waits for the pick, and only then writes the URL and inspects it', async () => {
  const body = iiifPick();
  assert.doesNotMatch(body, /\btry\b|\bcatch\b/, 'what is written after the pick is outside any failure handling');
  assert.match(body, /Promise<void> \{\s*externalPickerVisible\.value = false;/, 'the picker closes first');
  assert.match(body, /if \(busy\.value\) \{\s*pluginSources\.close\(\);\s*return;\s*\}/);
  // pick の前に、前の「調べる」の失敗を消す
  assert.match(body, /error\.value = null;\s*externalError\.value = '';\s*const outcome = await pluginSources\.pick\(id\);/);
  assert.match(body, /if \(outcome\.kind === 'failed'\) \{\s*externalError\.value = outcome\.message;\s*return;\s*\}/);
  assert.match(body, /if \(outcome\.kind === 'gone'\) \{\s*externalError\.value = t\('plugin_source\.pick_failed'\);\s*return;\s*\}/);
  assert.match(body, /if \(outcome\.kind !== 'picked'\) return;\s*(?:\/\/[^\n]*\n\s*)?pluginSources\.close\(\);\s*url\.value = outcome\.value;\s*await inspect\(\);/, 'the picked URL goes into the field and the existing inspect runs');
  assert.doesNotMatch(body, /busy\.value = /, 'the wait for the pick is not marked as busy');
});

check('the IIIF import dialog is locked while busy or while a pick is waiting, except for cancel', async () => {
  const template = templateOf(iiifDialog);
  assert.match(iiifDialog, /const locked = computed\(\(\) => busy\.value \|\| pluginSources\.picking\.value\);/);
  assert.match(template, /data-testid="iiif-import-inspect"\s+:disabled="locked \|\| !url\.trim\(\)"/);
  for (const testId of ['iiif-import-external', 'iiif-canvas-option', 'iiif-deliverable', 'iiif-metadata-only']) {
    assert.match(template, new RegExp(`data-testid="${testId}"(\\s+:data-plugin-source="source\\.name")?\\s+:disabled="locked"`), `${testId} follows the lock`);
  }
  assert.match(template, /data-testid="iiif-cancel"\s+:disabled="busy"/, 'cancel can be pressed while a pick is waiting');
  assert.equal((template.match(/:disabled="busy"/g) ?? []).length, 1, 'cancel is the only control that looks at busy alone');
  assert.equal((template.match(/:disabled="locked/g) ?? []).length, 5);
});

check('the functions of the IIIF import dialog stop at their head while it is locked', async () => {
  const script = scriptOf(iiifDialog);
  assert.equal(firstReturnOf(script, 'inspect'), 'if (!entered || locked.value) return;');
  assert.equal(firstReturnOf(script, 'selectCanvas'), 'if (locked.value) return;');
  assert.equal(firstReturnOf(script, 'chooseDeliverable'), "if (!current || current.kind !== 'deliverable' || locked.value) return;");
  assert.equal(firstReturnOf(script, 'chooseMetadataOnly'), 'if (locked.value) return;');
  assert.equal(firstReturnOf(script, 'openExternalPicker'), 'if (locked.value) return;');
  // busy を条件として読むのは、locked の定義と、選んだ時の頭と、Esc の受け取り（「やめる」と同じく、調べている間は閉じない）の 3 つだけ
  assert.equal((script.match(/busy\.value(?! = )/g) ?? []).length, 3);
  // URL の欄の Enter は :disabled を通らない。関数の頭で止まる
  assert.match(templateOf(iiifDialog), /data-testid="iiif-import-url"\s+@keyup\.enter="inspect"/);
});

check('the picker dialog takes a title and a list port', async () => {
  assert.match(pickerDialog, /import type \{ SourceListPort \} from "\.\.\/composables\/usePluginSources";/);
  assert.match(pickerDialog, /defineProps<\{\s*title: string;\s*source: SourceListPort;\s*searchPlaceholder: string;\s*loadFailedMessage: string;\s*\}>\(\);/);
  assert.match(pickerDialog, /<h5 class="modal-title">\{\{ title \}\}<\/h5>/);
  assert.doesNotMatch(pickerDialog, /source\.label|label: string|from "\.\.\/electron"/);
});

check('texts from a plugin are never rendered as HTML', async () => {
  for (const [name, source] of [['AssetPicker', assetPicker], ['IiifImportDialog', iiifDialog], ['ExternalItemPickerDialog', pickerDialog], ['ExternalItemBrowser', browser]]) {
    assert.doesNotMatch(source, /v-html|innerHTML/, `${name} must show plugin texts as text`);
  }
});

check('plugin functions are reached through the wrapper only, and thumbnails are checked in one place', async () => {
  const files = fs
    .readdirSync(path.join(root, 'src'), { recursive: true })
    .map((file) => path.join('src', String(file)).split(path.sep).join('/'))
    .filter((file) => /\.(ts|vue)$/.test(file));
  const using = (pattern) => files.filter((file) => pattern.test(read(file))).sort();
  assert.deepEqual(using(/takePluginFunction\(|callPlugin\(/), [
    'src/composables/usePluginActions.ts',
    'src/composables/usePluginSources.ts',
    'src/plugins/callPlugin.ts',
  ]);
  assert.deepEqual(using(/checkedThumbnailUrl\(/), ['src/composables/usePluginSources.ts', 'src/plugins/thumbnailUrl.ts']);
  assert.equal((read('src/composables/usePluginSources.ts').match(/checkedThumbnailUrl\(/g) ?? []).length, 1, 'one call, where an item is copied');
});

// --- 消した口 ---
check('every source port that screens used to read is gone from the types and from the sources', async () => {
  for (const api of ['ImageAssetsAPI', 'IiifImportAPI']) {
    assert.doesNotMatch(extract(types, `export interface ${api}`, '\n}', api), /externalSource/, `${api} no longer offers a source port`);
  }
  assert.equal((types.match(/externalSource\?: /g) ?? []).length, 0, 'no optional source port is left');
  assert.doesNotMatch(extract(types, 'export interface MapUploadAPI', '\n}', 'MapUploadAPI'), /externalSource/, 'MapUploadAPI no longer offers a source port');
  const needles = /ImageAssetExternalSource|IiifImportExternalSource|imageAssets\?\.externalSource|iiifImport\?\.externalSource|mapupload\?\.externalSource|external_source|MapImageExternalSource|MapImageExternalItem|MapImageDeliveryResult|ExternalItemList/;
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
});

check('package.json has the smoke and the e2e script', async () => {
  assert.equal(packageJson.scripts['smoke:plugin-sources'], 'node scripts/plugin-sources-smoke.mjs');
  assert.equal(packageJson.scripts['smoke:external-move'], undefined, 'the old name of this smoke is gone');
  assert.equal(
    packageJson.scripts['test:e2e:plugin-sources'],
    'node scripts/ensure-electron.mjs && pnpm run build && playwright test tests/e2e/plugin-sources.spec.ts',
  );
});
await runCases('Part 3 (source shape)');

if (failedChecks > 0) {
  console.error(`plugin-sources smoke: ${failedChecks} check(s) failed`);
  process.exit(1);
}
console.log('plugin-sources smoke: ok');
