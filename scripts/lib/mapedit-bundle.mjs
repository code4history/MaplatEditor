// 地図の編集画面（src/views/MapEdit.vue）の「束」を読む。
//
// MapEdit.vue から切り出した物（composable・子コンポーネント）は src/views/mapedit/ に置く。ソースの文字列を読んで
// 名前の有無・呼び出しの数を確かめる smoke は、置き場が替わっても同じ意味で通るように、MapEdit.vue と
// src/views/mapedit/ の全ファイルをつないだ文字列（束）を読む。
//
// - text:     MapEdit.vue（先頭）と mapedit/ の全ファイル（.vue・.ts。道の辞書順）を、区切りの注釈を挟んでつないだ文字列。
//             mapedit/ が空の間は、MapEdit.vue と 1 バイトも違わない。
// - template: 各 .vue の <template> の塊（行頭の `<template>` の前の改行から、最後の `</template>` まで）だけをつないだ文字列。
// - script:   各 .vue の <script> の中身と、.ts の全文だけをつないだ文字列。
// - files:    束に入ったファイルの道（projectRoot からの相対。`/` 区切り）。
//
// readViewSource(relative) は readFileSync の代わりに使う。`src/views/MapEdit.vue` を頼まれたら束の text を返す。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const MAPEDIT_VIEW = 'src/views/MapEdit.vue';
export const MAPEDIT_DIR = 'src/views/mapedit';

function listBundleFiles(root) {
  const dir = path.join(root, MAPEDIT_DIR);
  if (!existsSync(dir)) return [];
  const found = [];
  const walk = (current, relative) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const next = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(path.join(current, entry.name), next);
      else if (/\.(vue|ts)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) found.push(next);
    }
  };
  walk(dir, MAPEDIT_DIR);
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

// 行頭の `<template>` の前の改行から、最後の `</template>` の終わりまで。無ければ ''。
function templateBlock(source) {
  const start = source.indexOf('\n<template>');
  const end = source.lastIndexOf('</template>');
  if (start < 0 || end < start) return '';
  return source.slice(start, end + '</template>'.length);
}

// <script ...> の開始タグの直後から、閉じタグの前まで。複数あれば全部（script と script setup）。
function scriptBlocks(source) {
  const blocks = [];
  const pattern = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
  for (const match of source.matchAll(pattern)) blocks.push(match[1]);
  return blocks.join('\n');
}

const separator = (relative) => `\n// ===== ${relative} =====\n`;

export function readMapEditBundle(root = defaultRoot) {
  const files = [MAPEDIT_VIEW, ...listBundleFiles(root)];
  let text = '';
  let template = '';
  let script = '';
  files.forEach((relative, index) => {
    const source = readFileSync(path.join(root, relative), 'utf8');
    const isVue = relative.endsWith('.vue');
    if (index > 0) {
      text += separator(relative);
      template += isVue ? separator(relative) : '';
      script += separator(relative);
    }
    text += source;
    if (isVue) {
      template += templateBlock(source);
      script += scriptBlocks(source);
    } else {
      script += source;
    }
  });
  return { text, template, script, files };
}

// readFileSync(path.join(root, relative), 'utf8') の代わり。MapEdit.vue は束を返す。
export function readViewSource(relative, root = defaultRoot) {
  const normalized = relative.split(path.sep).join('/');
  if (normalized === MAPEDIT_VIEW) return readMapEditBundle(root).text;
  return readFileSync(path.join(root, normalized), 'utf8');
}

// `const <name> = (…) => { … }` の、定義から本体の閉じ括弧までを切り出す。
// 「次の行頭の const まで」では、字下げの付く composable の中で切り出しが後ろへ伸び、
// 「この関数の中だけ」の確かめが効かなくなるので、括弧の対応で取る。
export function arrowFunctionSource(source, name) {
  const start = source.search(new RegExp(`\\bconst ${name}\\s*=`));
  if (start < 0) throw new Error(`${name} が定義されていない`);
  const arrow = source.indexOf('=> {', start);
  if (arrow < 0) throw new Error(`${name} の本体が無い`);
  let depth = 0;
  for (let i = arrow + '=> '.length; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}' && (depth -= 1) === 0) return source.slice(start, i + 1);
  }
  throw new Error(`${name} の本体の括弧が閉じていない`);
}

// 文字列・注釈・テンプレートリテラルを読み飛ばして、`open` の位置の括弧に対応する閉じ括弧の位置を返す。
function matchingClose(source, open) {
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const stack = [pairs[source[open]]];
  let i = open + 1;
  const skipTemplate = (from) => {
    let k = from + 1;
    while (k < source.length) {
      if (source[k] === '\\') k += 2;
      else if (source[k] === '`') return k + 1;
      else if (source[k] === '$' && source[k + 1] === '{') k = matchingClose(source, k + 1) + 1;
      else k += 1;
    }
    throw new Error('テンプレートリテラルが閉じていない');
  };
  while (i < source.length) {
    const c = source[i];
    if (c === '/' && source[i + 1] === '/') i = source.indexOf('\n', i) < 0 ? source.length : source.indexOf('\n', i);
    else if (c === '/' && source[i + 1] === '*') i = source.indexOf('*/', i + 2) + 2;
    else if (c === "'" || c === '"') {
      i += 1;
      while (i < source.length && source[i] !== c) i += source[i] === '\\' ? 2 : 1;
      i += 1;
    } else if (c === '`') i = skipTemplate(i);
    else if (pairs[c]) { stack.push(pairs[c]); i += 1; }
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i;
      i += 1;
    } else i += 1;
  }
  throw new Error('括弧が閉じていない');
}

// 関数（`function name(…)`・`async function name(…)`・`const name = (…) => { … }`）の、定義から本体の閉じ括弧までを切り出す。
// 「次の行頭の `}` まで」の正規表現では、字下げの付く composable の中で切り出しが空になるか後ろへ伸びるので、括弧の対応で取る。
// 見つからない・本体が無いときは例外にする（切り出しが空のまま「無いこと」の確かめが通らないように）。
export function functionSource(source, name) {
  const escaped = name.replace(/[$]/g, '\\$&');
  const declaration = source.search(new RegExp(`(?:async\\s+)?function\\s+${escaped}\\b`));
  const variable = source.search(new RegExp(`\\bconst\\s+${escaped}\\s*(?::[^=]+)?=`));
  const start = declaration >= 0 && (variable < 0 || declaration < variable) ? declaration : variable;
  if (start < 0) throw new Error(`${name} が定義されていない`);
  let open;
  if (start === declaration) {
    const paren = source.indexOf('(', start);
    open = source.indexOf('{', matchingClose(source, paren));
  } else {
    let k = source.indexOf('=', start) + 1;
    while (/\s/.test(source[k])) k += 1;
    if (source.startsWith('async', k) && /\s/.test(source[k + 5])) k += 5;
    while (/\s/.test(source[k])) k += 1;
    if (source[k] !== '(') throw new Error(`${name} は括弧つきの引数の矢印関数でない`);
    const arrow = source.indexOf('=>', matchingClose(source, k));
    k = arrow + 2;
    while (/\s/.test(source[k])) k += 1;
    if (source[k] !== '{') throw new Error(`${name} の本体が { で始まらない`);
    open = k;
  }
  if (open < 0) throw new Error(`${name} の本体が無い`);
  return source.slice(start, matchingClose(source, open) + 1);
}
