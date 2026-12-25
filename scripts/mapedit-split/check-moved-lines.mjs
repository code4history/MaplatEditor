#!/usr/bin/env node
// 役を MapEdit.vue から新しいファイルへ「行のまま」動かした変更を確かめる。
//   「MapEdit.vue から消えた行」＝「新しいファイルに現れた行」（字下げと空行を除く。順も同じ）であること。
//   残り（MapEdit.vue に足した行・新しいファイルに足した行）が「糊」で、上限（既定 60 行）以内であること。
//
//   node scripts/mapedit-split/check-moved-lines.mjs --base <起点の git ref> --to <新しいファイル> [--to <別のファイル> …]
//        [--from src/views/MapEdit.vue] [--max-glue 60] [--list]
//
// 起点は動かす前の commit。MapEdit.vue と新しいファイルは、作業場所の今の内容を読む。
// 動かした行・糊・失った行の数を出し、失った行があるか、糊が上限を超えたら終了コード 1。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const normalize = (line) => line.trim();

// 字下げと空行を除いた行の列どうしを、順を保ったまま突き合わせる（最長共通部分列）。
// removed: 動かす前の MapEdit.vue から消えた行。target: 新しいファイルの行。
export function compareMoved(removed, target) {
  const a = removed.map(normalize).filter((line) => line !== '');
  const b = target.map(normalize).filter((line) => line !== '');
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const lost = [];
  const glue = [];
  let moved = 0;
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      moved += 1;
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      lost.push(a[i]);
      i += 1;
    } else {
      glue.push(b[j]);
      j += 1;
    }
  }
  while (i < n) lost.push(a[i++]);
  while (j < m) glue.push(b[j++]);
  return { moved, lost, glue };
}

// 起点の版の import 文の最後の行（1 始まり）。import は新しいファイルでは道が変わるので、行のまま比べない。
export function lastImportLine(baseText) {
  const lines = baseText.split('\n');
  let last = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^import\b/.test(lines[i])) continue;
    let j = i;
    while (j < lines.length - 1 && !/(?:;|from\s+['"][^'"]+['"])\s*$/.test(lines[j])) j += 1;
    last = j + 1;
    i = j;
  }
  return last;
}

// git diff -U0 の出力から、消えた行と足した行を取る。起点の import 文の範囲の行は、importRemoved に分ける。
export function parseDiff(diffText, importEnd = 0) {
  const removed = [];
  const added = [];
  const importRemoved = [];
  let oldLine = 0;
  for (const line of diffText.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      continue;
    }
    if (line.startsWith('---') || line.startsWith('+++')) continue;
    if (line.startsWith('-')) {
      (oldLine <= importEnd ? importRemoved : removed).push(line.slice(1));
      oldLine += 1;
    } else if (line.startsWith('+')) added.push(line.slice(1));
  }
  return { removed, added, importRemoved };
}

function main() {
  const args = process.argv.slice(2);
  const options = { to: [], from: 'src/views/MapEdit.vue', maxGlue: 60, list: false, base: null };
  for (let k = 0; k < args.length; k += 1) {
    const arg = args[k];
    if (arg === '--base') options.base = args[++k];
    else if (arg === '--from') options.from = args[++k];
    else if (arg === '--to') options.to.push(args[++k]);
    else if (arg === '--max-glue') options.maxGlue = Number(args[++k]);
    else if (arg === '--list') options.list = true;
    else {
      console.error(`知らない引数: ${arg}`);
      process.exit(2);
    }
  }
  if (!options.base || options.to.length === 0 || !Number.isFinite(options.maxGlue)) {
    console.error('使い方: check-moved-lines.mjs --base <git ref> --to <新しいファイル> [--to …] [--from <元のファイル>] [--max-glue 60] [--list]');
    process.exit(2);
  }
  const diff = execFileSync('git', ['diff', '-U0', '--no-color', '--no-ext-diff', options.base, '--', options.from], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const baseText = execFileSync('git', ['show', `${options.base}:${options.from}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const { removed, added, importRemoved } = parseDiff(diff, lastImportLine(baseText));
  const target = options.to.flatMap((file) => readFileSync(file, 'utf8').split('\n'));
  const { moved, lost, glue } = compareMoved(removed, target);
  const addedHere = added.map(normalize).filter((line) => line !== '');
  const glueTotal = addedHere.length + glue.length;
  console.log(`${options.from} から消えた行（空行を除く）: ${removed.map(normalize).filter((l) => l !== '').length}`);
  console.log(`消えた import の行（道が変わるので比べない）: ${importRemoved.map(normalize).filter((l) => l !== '').length}`);
  console.log(`新しいファイルへ移った行: ${moved}`);
  console.log(`新しいファイルに足した糊: ${glue.length}`);
  console.log(`${options.from} に足した糊: ${addedHere.length}`);
  console.log(`糊の計: ${glueTotal}（上限 ${options.maxGlue}）`);
  console.log(`移らずに失った行: ${lost.length}`);
  if (options.list || lost.length > 0) {
    if (lost.length > 0) console.log('--- 失った行 ---', `\n${lost.join('\n')}`);
    console.log(`--- 新しいファイルの糊 ---\n${glue.join('\n')}`);
    console.log(`--- ${options.from} の糊 ---\n${addedHere.join('\n')}`);
  }
  if (lost.length > 0) {
    console.error('NG: 移っていない行がある（新しいファイルに無い・順が入れ替わっている）');
    process.exit(1);
  }
  if (glueTotal > options.maxGlue) {
    console.error(`NG: 糊が上限を超えている（${glueTotal} > ${options.maxGlue}）`);
    process.exit(1);
  }
  console.log('OK');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
