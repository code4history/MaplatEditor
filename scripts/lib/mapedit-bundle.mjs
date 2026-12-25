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
