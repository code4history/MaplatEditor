// ホストとプラグインの境界の smoke。木を歩いて、ソースの字を正規表現と語で照らす。
// 束ねない・Electron を起動しない（node:assert と node:fs と node:path と node:url だけ）。
// 引数 --root <dir> で、見る木を替える（既定はリポジトリの根）。試験を、作業場所の外の写しで行うため。
// 落ちた時は、当たったファイルと行に加えて、何を守っているかと、正しく要る時の足し方を 1 文ずつ出す。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--root') {
    assert.ok(i + 1 < args.length, '--root needs a directory');
    assert.ok(args[i + 1] !== '', '--root needs a directory');
    root = path.resolve(args[i + 1]);
    i += 1;
  } else if (args[i].startsWith('--root=')) {
    const value = args[i].slice('--root='.length);
    assert.ok(value !== '', '--root needs a directory');
    root = path.resolve(value);
  } else {
    assert.fail(`unknown argument: ${args[i]}`);
  }
}

const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

/** ディレクトリを、リポジトリの根からの / で結んだ相対のパスで全部拾う */
function walk(dir) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return [];
  return fs
    .readdirSync(abs, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split('\\').join('/'));
}

const SOURCE_SUFFIXES = /\.(ts|vue|js|mjs|cjs|json|md|html|css)$/;
const SOURCE_SUFFIXES_WITH_DECL = /\.(ts|vue|js|mjs|cjs|json|md|html|css|mts|cts)$/;
const SCRIPT_SUFFIXES = /\.(ts|vue|js|mjs)$/;

const failures = [];
/** 落ちる題 1 つぶんの記録（題・当たった所・見つけた字・落ちた時の文 2 文） */
function fail(title, where, found, protects, addition) {
  failures.push({ title, where, found, protects, addition });
}

/** 語で探す（形を問わず。当たった位置から行番号を出す） */
function findWord(text, word) {
  const hits = [];
  const pattern = new RegExp(word, 'g');
  for (const match of text.matchAll(pattern)) {
    const line = text.slice(0, match.index).split('\n').length;
    hits.push({ line, text: match[0] });
  }
  return hits;
}

/** ファイルの全文に正規表現を当て、当たった位置から行番号を出す */
function findPattern(text, pattern) {
  const hits = [];
  for (const match of text.matchAll(pattern)) {
    const line = text.slice(0, match.index).split('\n').length;
    hits.push({ line, text: match[0] });
  }
  return hits;
}

/** 除く一覧（この検査だけが持つ。ほかの 4 つには作らない） */
// 外から持ち込んだ地図の部品で、プラグインの文を受けない所だけを名前で置く。
// HTML を書く必要が本当に在る時は、この一覧にファイルを名前で 1 つ足し、理由をコメントに書く（レビューで見る）。
// ディレクトリを足す形・正規表現で広げる形にはしない。
// この一覧は、`.vue` の中の 2 つの形（`v-html` と束ねて渡す形）には効かない。
const htmlSinkExclusions = ['src/libs/'];
const excludedFromHtmlSinks = (file) =>
  htmlSinkExclusions.some((entry) => file === entry || (entry.endsWith('/') && file.startsWith(entry)));

const scan = (dirs, suffixes) =>
  dirs.flatMap((dir) => {
    const files = walk(dir).filter((file) => suffixes.test(file));
    assert.ok(
      files.length > 0,
      `There are no files to read under \`${dir}\`; a check that reads nothing verifies nothing.`,
    );
    return files;
  });

// ---------------------------------------------------------------------------
// 1. 消した口の語は、どこにも無い（前の版の選ぶ側の口の名前）
// ---------------------------------------------------------------------------
{
  const title =
    'the words of the removed source port appear nowhere in the sources, the tests, the docs, the locales, or package.json';
  const protects = 'This word is the name of a port removed in a previous version.';
  const addition =
    'There is no exclusion list; use a different name, and if it is truly needed, submit a change that modifies this check itself.';
  const files = [...scan(['src', 'electron', 'electrobun', 'tests', 'docs', 'public/locales'], SOURCE_SUFFIXES), 'package.json'];
  assert.ok(
    fs.existsSync(path.join(root, 'package.json')),
    'There is no `package.json` to read; a check that reads nothing verifies nothing.',
  );
  let scanned = 0;
  for (const file of files) {
    if (!fs.existsSync(path.join(root, file))) continue;
    scanned += 1;
    const text = read(file);
    for (const hit of [...findWord(text, 'externalSource'), ...findWord(text, 'ExternalSource')]) {
      fail(title, `${file}:${hit.line}`, hit.text, protects, addition);
    }
  }
  assert.ok(scanned > 100, 'the scan must cover the sources');
}

// ---------------------------------------------------------------------------
// 2. 入口と登録のコードは、画面の側にしかない（合成部品の外に置かない）
// ---------------------------------------------------------------------------
{
  const title = 'the plugin entry point and the registration call live only on the screen side';
  const protects = 'Plugin entry points and registration belong on the screen side only.';
  const addition =
    'There is no exclusion list; to change the boundary, change this check and the contract documentation together.';
  for (const file of scan(['electron', 'electrobun'], SOURCE_SUFFIXES_WITH_DECL)) {
    const text = read(file);
    for (const hit of [
      ...findWord(text, 'maplatEditor'),
      ...findWord(text, 'installEditorPluginRegistry'),
      ...findWord(text, 'plugins/install'),
    ]) {
      fail(title, `${file}:${hit.line}`, hit.text, protects, addition);
    }
  }
}

// ---------------------------------------------------------------------------
// 3. 登録の表そのものを読むのは、入口を置く 2 つのファイルだけ
// ---------------------------------------------------------------------------
{
  const title = 'only the two entry files read the registration table itself';
  const protects =
    'Only the two files that hold the entry may read the registration table itself; screens and components read through the function that returns the host port.';
  const addition = 'There is no exclusion list.';
  const holders = [];
  for (const file of scan(['src', 'tests', 'electron', 'electrobun'], SOURCE_SUFFIXES_WITH_DECL)) {
    if (read(file).includes('getEditorPluginTable')) holders.push(file);
  }
  const expected = ['src/plugins/hostPort.ts', 'src/plugins/install.ts'];
  for (const file of holders) {
    if (!expected.includes(file)) {
      const first = findWord(read(file), 'getEditorPluginTable')[0];
      fail(title, `${file}:${first.line}`, first.text, protects, addition);
    }
  }
  for (const file of expected) {
    if (!holders.includes(file)) {
      fail(title, file, 'the word is gone from a file that must read the table', protects, addition);
    }
  }
}

// ---------------------------------------------------------------------------
// 4. プラグインの文を HTML として出す道が無い（見ているのは字の形 4 つで、別の書き方は見ない）
// ---------------------------------------------------------------------------
{
  const title =
    'plugin-supplied text is never written into HTML sinks (this check looks at four textual forms; other spellings are not seen)';
  const protects =
    'This check keeps plugin-supplied text from being interpreted as HTML. It looks at four textual forms; other spellings are not seen.';
  const addition =
    'When HTML is truly needed, add one file by name to this check\'s exclusion list and write the reason in a comment (checked in review).';
  const additionInVue =
    'There is no exclusion list for these forms inside `.vue` files; the text is output as text. When HTML is truly needed, submit it for review as a change that modifies this check itself.';
  const bindForm = /(?::|v-bind:)(?:innerHTML|inner-html|outerHTML|outer-html)\b/g;
  const vueFiles = walk('src').filter((file) => file.endsWith('.vue'));
  assert.ok(
    vueFiles.length > 0,
    'There are no files to read under `src`; a check that reads nothing verifies nothing.',
  );
  for (const file of vueFiles) {
    for (const hit of [...findWord(read(file), 'v-html'), ...findPattern(read(file), bindForm)]) {
      fail(title, `${file}:${hit.line}`, hit.text, protects, additionInVue);
    }
  }
  const writeForm = /\.(innerHTML|outerHTML)\s*(?:\+|\?\?|\|\||&&)?=(?!=)/g;
  const insertForm = /\.insertAdjacentHTML\s*\(/g;
  for (const file of scan(['src'], SCRIPT_SUFFIXES)) {
    if (excludedFromHtmlSinks(file)) continue;
    const text = read(file);
    for (const hit of [...findPattern(text, writeForm), ...findPattern(text, insertForm)]) {
      fail(title, `${file}:${hit.line}`, hit.text, protects, addition);
    }
  }
}

// ---------------------------------------------------------------------------
// 5. 書き出しの口の語は、契約の 3 ファイルにしかない
// ---------------------------------------------------------------------------
{
  const title = 'the export hooks are named only in the contract files';
  const protects = 'The export port is contract types only, and hosts in this version do not call it.';
  const addition =
    'There is no exclusion list; to let hosts call it, change this check and the contract documentation together. It looks at textual forms; other spellings are not seen.';
  const holders = [];
  for (const file of scan(['src'], SOURCE_SUFFIXES)) {
    if (read(file).includes('exportHooks')) holders.push(file);
  }
  const expected = [
    'src/plugins/contract.ts',
    'src/plugins/coreManifestTypes.bridge.ts',
    'src/plugins/registrationChecks.ts',
  ];
  for (const file of holders) {
    if (!expected.includes(file)) {
      const first = findWord(read(file), 'exportHooks')[0];
      fail(title, `${file}:${first.line}`, first.text, protects, addition);
    }
  }
  for (const file of expected) {
    if (!holders.includes(file)) {
      fail(title, file, 'the word is gone from a file that must name the hooks', protects, addition);
    }
  }
}

// ---------------------------------------------------------------------------
// 6. ホストは、書き出しの口の options・validate の欄に触れない（見ているのは字の形で、別の書き方は見ない）
// ---------------------------------------------------------------------------
{
  const title =
    'hosts never touch the options or validate fields of the export hooks (this check looks at textual forms; other spellings are not seen)';
  const protects = 'The export port is contract types only, and hosts in this version do not call it.';
  const addition =
    'There is no exclusion list; to let hosts call it, change this check and the contract documentation together. It looks at textual forms; other spellings are not seen.';
  const accessForm = /exportHooks\s*[?!]?\.\s*(options|validate)\b/g;
  for (const file of scan(['src'], SOURCE_SUFFIXES)) {
    for (const hit of findPattern(read(file), accessForm)) {
      fail(title, `${file}:${hit.line}`, hit.text, protects, addition);
    }
  }
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(failure.title);
    console.error(`  ${failure.where}: found ${JSON.stringify(failure.found)}`);
    console.error(`  ${failure.protects} ${failure.addition}`);
  }
  const titles = new Set(failures.map((failure) => failure.title));
  console.error(`plugin-host-boundary smoke: ${titles.size} check(s) failed`);
  process.exit(1);
}
console.log('plugin-host-boundary smoke: ok');
