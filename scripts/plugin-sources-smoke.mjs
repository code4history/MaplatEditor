// 選び元（アセットを選ぶ画面と、IIIF から取り込む画面で、プラグインが差し出す置き場から選ぶ）の smoke。
// 頭の部分: 選ぶ画面の部品と、まだ今の口のままの地図画像の選び元の、ソースの形を正規表現で固定する。
// Part 1: 一覧の項目の画像の URL の検査（src/plugins/thumbnailUrl.ts）を vite で束ね、node で動かす。
// プラグインの操作（ヘッダーのボタンと、行のメニュー）は plugin-actions-smoke.mjs が見る。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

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

// --- 型: 選ぶ側の口はどれも省略できる ---
const imageAssetsApi = extract(types, 'export interface ImageAssetsAPI', '\n}', 'ImageAssetsAPI');
assert.match(imageAssetsApi, /externalSource\?: ImageAssetExternalSource;/);
assert.match(extract(types, 'export interface IiifImportAPI', '\n}', 'IiifImportAPI'), /externalSource\?: IiifImportExternalSource;/);
assert.match(types, /export interface ImageAssetExternalSource extends ExternalItemList \{[\s\S]*?pick\(id: string\): Promise<\{ uid: string \} \| \{ err: string \}>;/);
assert.match(types, /export interface IiifImportExternalSource extends ExternalItemList \{[\s\S]*?pick\(id: string\): Promise<\{ url: string \} \| \{ err: string \}>;/);
assert.match(types, /export interface ExternalItemList \{\s*list\(opts: \{ q\?: string; cursor\?: string \}\): Promise<\{ items: MapImageExternalItem\[\]; next\?: string; truncated\?: boolean \}>;/);

// --- 地図の編集の画面 ---
assert.match(mapEdit, /const onExternalSourceOpportunity = \(\) => \{\s*refreshExternalSource\(\);\s*\};/, 'the port is re-read on focus/pointerover');
assert.match(mapEdit, /onMounted\(async \(\) => \{\s*refreshExternalSource\(\);/);

// --- 選ぶ画面（一覧の部品は共通） ---
for (const [name, source] of [['MapImagePicker', mapImagePicker], ['AssetPicker', assetPicker], ['ExternalItemPickerDialog', pickerDialog]]) {
  assert.match(source, /import ExternalItemBrowser from "\.\/ExternalItemBrowser\.vue";/, `${name} must use the shared ExternalItemBrowser`);
  assert.doesNotMatch(source, /\.list\(\{/, `${name} must not call list() itself`);
}
assert.match(assetPicker, /const readExternalSource = \(\): ImageAssetExternalSource \| undefined => window\.imageAssets\?\.externalSource;/);
assert.match(assetPicker, /<li v-if="externalSource" class="nav-item">/, 'no port → no tab');
assert.match(assetPicker, /<div v-if="externalSource" v-show="activeTab === 'external'">/);
// 外のタブの塊は v-if の連なり（iconset → assets → url）の後ろに置く。間に挟むと URL のタブの v-else-if が外の塊に付いてしまう
assert.ok(
  assetPicker.indexOf('<div v-if="externalSource" v-show') > assetPicker.indexOf('<div v-else-if="activeTab === \'url\'">'),
  'the external tab block must follow the iconset/assets/url v-if chain',
);
const assetPickExternal = extract(assetPicker, 'const pickExternal = async', 'const pickUrl', 'AssetPicker pickExternal');
assert.match(assetPickExternal, /if \(!source \|\| picked \|\| externalPicking\.value\) return;/, 'one external pick at a time');
assert.match(assetPickExternal, /const result = await source\.pick\(id\);\s*\/\/[^\n]*\n\s*if \(token !== externalToken \|\| !props\.visible\) return;/, 'a late answer after closing is dropped');
// 閉じたとき（キャンセル・Escape・背景・親が visible を下ろす）に、選んでいる最中の答えを捨てる
assert.match(assetPicker, /const abandonExternalPick = \(\): void => \{\s*externalToken \+= 1;\s*externalPicking\.value = false;\s*\};/);
assert.match(assetPicker, /const onCancel = \(\): void => \{\s*abandonExternalPick\(\);\s*emit\("close"\);/);
assert.match(assetPicker, /\(visible\) => \{\s*if \(!visible\) \{\s*abandonExternalPick\(\);\s*return;\s*\}/);
// 選んでいる間は一覧を押せない（AssetPicker が渡し、共通の部品がボタンに付ける）
assert.match(assetPicker, /<ExternalItemBrowser[\s\S]*?:disabled="externalPicking"[\s\S]*?@pick="pickExternal"/);
assert.match(browser, /data-testid="external-item"[\s\S]*?:disabled="disabled"[\s\S]*?@click="emit\('pick', item\.id\)"/);
// 選ぶ画面: 連打で 2 回選ばない・選んだ後に閉じない
assert.match(extract(pickerDialog, 'function onPick', '\n}\n', 'onPick'), /if \(done\) return;\s*done = true;\s*emit\("pick", id\);/);
assert.match(extract(pickerDialog, 'function onClose', '\n}\n', 'onClose'), /if \(done\) return;\s*done = true;\s*emit\("close"\);/);
assert.doesNotMatch(pickerDialog, /\.stop(Immediate)?Propagation\(/, 'stopPropagation on a window listener does nothing');
assert.match(assetPickExternal, /if \("err" in result\) \{[\s\S]*?return;\s*\}/);
assert.match(assetPickExternal, /pickAsset\(result\.uid\);/);
assert.match(iiifDialog, /const readExternalSource = \(\): IiifImportExternalSource \| undefined => window\.iiifImport\?\.externalSource;/);
assert.match(iiifDialog, /<button\s+v-if="externalSource"[\s\S]*?data-testid="iiif-import-external"[\s\S]*?>\{\{ externalSource\.label \}\}<\/button>/, 'no port → no button');
assert.match(iiifDialog, /<ExternalItemPickerDialog\s+v-if="externalPickerVisible && externalSource && pickerSource"/);
const iiifPick = extract(iiifDialog, 'async function applyExternalPick', 'onMounted(', 'IiifImportDialog applyExternalPick');
assert.match(iiifPick, /if \('err' in result\) \{[\s\S]*?return;\s*\}/);
// 開いたときの口で pick する（間に入れ替わっても前の一覧の id を新しい口へ渡さない）
assert.match(iiifDialog, /pickerSource\.value = externalSource\.value;\s*externalPickerVisible\.value = true;/);
assert.match(iiifDialog, /<ExternalItemPickerDialog[\s\S]*?:source="pickerSource"/);
assert.match(iiifPick, /const source = pickerSource\.value;/);
assert.doesNotMatch(iiifPick, /readExternalSource\(\)/);
// pick の間は busy（調べる・選ぶ・やめるを押せない）。前の「調べる」の失敗を消す
assert.match(iiifPick, /if \(!source \|\| busy\.value\) return;[\s\S]*?error\.value = null;[\s\S]*?busy\.value = true;[\s\S]*?await source\.pick\(id\);[\s\S]*?\} finally \{\s*busy\.value = false;/);
assert.match(iiifDialog, /data-testid="iiif-import-external"\s+:disabled="busy"/);
assert.match(iiifPick, /url\.value = pickedUrl;\s*await inspect\(\);/, 'the picked URL goes into the field and the existing inspect runs');

// --- 文言（11 言語）と登録 ---
const locales = fs.readdirSync(path.join(root, 'public/locales'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
assert.equal(locales.length, 11);
for (const locale of locales) {
  const tr = JSON.parse(read(`public/locales/${locale}/translation.json`));
  for (const key of ['search_placeholder', 'load_failed', 'pick_failed']) {
    assert.equal(typeof tr.external_source?.[key], 'string', `${locale} is missing external_source.${key}`);
  }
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
check('thumbnail: a page URL that cannot be read counts as no page', async () => {
  assert.equal(checkedThumbnailUrl('/api/thumb/1', 'not a url'), null);
  assert.equal(checkedThumbnailUrl('https://img.example/a.png', 'not a url'), 'https://img.example/a.png');
});

await runCases('Part 1 (thumbnail URLs)');

if (failedChecks > 0) {
  console.error(`plugin-sources smoke: ${failedChecks} check(s) failed`);
  process.exit(1);
}
console.log('plugin-sources smoke: ok');
