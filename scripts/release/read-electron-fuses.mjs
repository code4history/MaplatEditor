#!/usr/bin/env node
/**
 * 包装したアプリから Electron の fuse を読み、electron-builder.config.cjs の electronFuses と照らす
 * （設定の smoke〔electron-fuses-smoke〕だけでは、electron-builder の更新や包装の経路の変更で
 * fuse の書き込みが効かなくなっても気付けない）。
 *
 * fuse の置き場所: Windows・Linux は実行ファイル（MaplatEditor.exe・maplat-editor）。macOS は .app の
 * ランチャー（Contents/MacOS/MaplatEditor）ではなく Contents/Frameworks/Electron Framework.framework/Electron Framework
 * にある（@electron/fuses の pathToFuseFile と同じ）。macOS は .app を渡せばここで解決する。
 *
 * 形（@electron/fuses と同じ読み方）: 実行ファイルの中の sentinel `dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX` の直後に
 * [版 1 バイト][長さ 1 バイト][fuse を 1 バイトずつ]。fuse の値は '0'（無効）・'1'（有効）・'r'（取り除かれた）。
 * mac の universal は sentinel が 2 つあるので、両方を読んで一致を求める。
 * 依存なし（Node の組み込みだけ）。Windows・mac・Linux の runner でそのまま動く。
 *
 * 使い方: node scripts/release/read-electron-fuses.mjs <実行ファイル か .app>...
 *   設定の 5 項目と違う・sentinel が無い・版が 1 でない・長さが足りない、のどれかで exit 1。読んだ値は JSON で出す
 */
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'latin1');

/** @electron/fuses の FuseV1Options の並び（添字 = 線の位置）と、electron-builder の electronFuses の鍵 */
export const FUSE_V1 = [
  ['runAsNode', 0],
  ['enableCookieEncryption', 1],
  ['enableNodeOptionsEnvironmentVariable', 2],
  ['enableNodeCliInspectArguments', 3],
  ['enableEmbeddedAsarIntegrityValidation', 4],
  ['onlyLoadAppFromAsar', 5],
  ['loadBrowserProcessSpecificV8Snapshot', 6],
  ['grantFileProtocolExtraPrivileges', 7],
];

const STATE = { 0x30: false, 0x31: true, 0x72: 'removed' };

/**
 * fuse を持つファイルを返す（@electron/fuses の pathToFuseFile と同じ規則）。
 * `.app` で終われば Framework、`.app/` の中のファイルなら同じ .app の Framework、それ以外はそのまま
 * @param {string} target
 */
export function resolveFuseFile(target) {
  const normalized = target.replace(/[\\/]+$/, '');
  const framework = ['Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework'];
  if (normalized.endsWith('.app')) return path.join(normalized, ...framework);
  const at = normalized.lastIndexOf('.app/');
  if (at >= 0) return path.join(normalized.slice(0, at + 4), ...framework);
  return target;
}

/**
 * 実行ファイルのバイト列から fuse の線を読む。
 * @param {Buffer} bytes
 * @returns {{ version: number, length: number, raw: string, fuses: Record<string, boolean | 'removed'>, sentinels: number }}
 */
export function readFuseWire(bytes) {
  const first = bytes.indexOf(SENTINEL);
  if (first < 0) throw new Error('fuse の sentinel が見つからない（Electron の実行ファイルでない）');
  const last = bytes.lastIndexOf(SENTINEL);
  const wires = [...new Set([first, last])].map((at) => {
    const pos = at + SENTINEL.length;
    if (pos + 2 > bytes.length) throw new Error('fuse の線の頭が切れている');
    const version = bytes[pos];
    const length = bytes[pos + 1];
    if (version !== 1) throw new Error(`fuse の線の版が 1 でない（${version}）`);
    if (pos + 2 + length > bytes.length) throw new Error('fuse の線が切れている');
    return { version, length, raw: bytes.subarray(pos + 2, pos + 2 + length).toString('latin1') };
  });
  if (wires.length === 2 && wires[0].raw !== wires[1].raw) {
    throw new Error(`universal の 2 つの線が違う（${wires[0].raw} / ${wires[1].raw}）`);
  }
  const { version, length, raw } = wires[0];
  const fuses = {};
  for (const [key, index] of FUSE_V1) {
    if (index >= length) continue;
    const state = STATE[raw.charCodeAt(index)];
    if (state === undefined) throw new Error(`${key} の値 ${JSON.stringify(raw[index])} が読めない`);
    fuses[key] = state;
  }
  return { version, length, raw, fuses, sentinels: wires.length };
}

/**
 * 設定（electronFuses）に書いた項目がすべて同じ値であることを確かめる。食い違いの説明の配列を返す（空なら一致）
 * @param {Record<string, boolean | 'removed'>} fuses
 * @param {Record<string, boolean>} expected
 */
export function compareFuses(fuses, expected) {
  const problems = [];
  const known = new Set(FUSE_V1.map(([key]) => key));
  for (const [key, want] of Object.entries(expected)) {
    if (!known.has(key)) problems.push(`${key}: 知らない fuse（この読み取りの表に足すこと）`);
    else if (!(key in fuses)) problems.push(`${key}: 線が短く、この Electron に無い`);
    else if (fuses[key] !== want) problems.push(`${key}: 設定 ${want} / 実物 ${fuses[key]}`);
  }
  return problems;
}

export function expectedFromConfig(configPath) {
  const require = createRequire(import.meta.url);
  const config = require(configPath);
  const expected = config.electronFuses;
  if (!expected || typeof expected !== 'object' || Object.keys(expected).length === 0) {
    throw new Error(`${configPath} に electronFuses が無い`);
  }
  return expected;
}

const isMain = () => {
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
};

if (isMain()) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error('使い方: node scripts/release/read-electron-fuses.mjs <実行ファイル か .app>...');
    process.exit(2);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const expected = expectedFromConfig(path.join(root, 'electron-builder.config.cjs'));
  let failed = false;
  for (const file of files) {
    try {
      const fuseFile = resolveFuseFile(file);
      const wire = readFuseWire(readFileSync(fuseFile));
      const problems = compareFuses(wire.fuses, expected);
      console.log(JSON.stringify({ file, fuseFile, ...wire, problems }));
      if (problems.length > 0) {
        failed = true;
        console.error(`::error::${file} の fuse が設定と違う: ${problems.join(' / ')}`);
      }
    } catch (error) {
      failed = true;
      console.error(`::error::${file}: ${error.message}`);
    }
  }
  process.exit(failed ? 1 : 0);
}
