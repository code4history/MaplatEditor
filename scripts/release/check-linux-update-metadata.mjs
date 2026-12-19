#!/usr/bin/env node
/**
 * Linux の自動更新の更新情報（#222）を、包装の直後に確かめる。
 *
 * electron-updater（AppImageUpdater）は x64 では latest-linux.yml、arm64 では latest-linux-arm64.yml を読む
 * （arch が x64 以外なら `-linux-<arch>`）。electron-builder は 1 回の --linux で両方を書くが、以前の build.yml は
 * latest-linux.yml だけを上げていたので、Linux arm64 の利用者には更新が案内されなかった。
 *
 * 確かめること（どれかが欠ければ exit 1）:
 *   - latest-linux.yml と latest-linux-arm64.yml がある
 *   - 各 yml の version が package.json の version、files が 1 件で、path と files[0].url が同じ
 *   - url が自分の arch の AppImage（x64 は -x86_64.AppImage・arm64 は -arm64.AppImage）で、そのファイルがある
 *   - sha512（base64）と size が実物と一致する
 *
 * 使い方: node scripts/release/check-linux-update-metadata.mjs <release/<版> のディレクトリ>
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import yaml from 'js-yaml';

export const LINUX_UPDATE_FILES = [
  { yml: 'latest-linux.yml', arch: 'x64', suffix: '-x86_64.AppImage' },
  { yml: 'latest-linux-arm64.yml', arch: 'arm64', suffix: '-arm64.AppImage' },
];

/**
 * @param {string} dir release/<版>
 * @param {string} version package.json の version
 * @returns {string[]} 問題の説明（空なら合格）
 */
export function checkLinuxUpdateMetadata(dir, version) {
  const problems = [];
  for (const { yml, arch, suffix } of LINUX_UPDATE_FILES) {
    const ymlPath = path.join(dir, yml);
    if (!existsSync(ymlPath)) {
      problems.push(`${yml} が無い（${arch} の利用者に更新が案内されない）`);
      continue;
    }
    let doc;
    try {
      doc = yaml.load(readFileSync(ymlPath, 'utf8'));
    } catch (error) {
      problems.push(`${yml} が YAML として読めない: ${error.message}`);
      continue;
    }
    if (String(doc?.version) !== version) problems.push(`${yml}: version ${doc?.version} が ${version} でない`);
    const files = Array.isArray(doc?.files) ? doc.files : [];
    if (files.length !== 1) {
      problems.push(`${yml}: files が 1 件でない（${files.length} 件）`);
      continue;
    }
    const [entry] = files;
    if (entry == null || typeof entry !== 'object' || typeof entry.url !== 'string') {
      problems.push(`${yml}: files[0] が url を持つ対応表でない`);
      continue;
    }
    const expectedName = `MaplatEditor-Linux-${version}${suffix}`;
    if (entry.url !== expectedName) {
      // 違う名前（別の arch・別の版・ディレクトリを含む名前）のファイルは読みにいかない
      problems.push(`${yml}: url ${entry.url} が ${expectedName} でない`);
      continue;
    }
    if (doc.path !== entry.url) problems.push(`${yml}: path ${doc.path} が files[0].url ${entry.url} と違う`);
    const file = path.join(dir, expectedName);
    if (!existsSync(file)) {
      problems.push(`${yml}: ${entry.url} が無い`);
      continue;
    }
    const sha512 = createHash('sha512').update(readFileSync(file)).digest('base64');
    if (entry.sha512 !== sha512) problems.push(`${yml}: sha512 が ${entry.url} の実物と違う`);
    if (doc.sha512 !== undefined && doc.sha512 !== sha512) problems.push(`${yml}: 最上位の sha512 が実物と違う`);
    const size = statSync(file).size;
    if (entry.size !== size) problems.push(`${yml}: size ${entry.size} が実物 ${size} と違う`);
  }
  return problems;
}

const isMain = () => {
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
};

if (isMain()) {
  const dir = process.argv[2];
  if (!dir || process.argv.length > 3) {
    console.error('使い方: node scripts/release/check-linux-update-metadata.mjs <release/<版> のディレクトリ>');
    process.exit(2);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const problems = checkLinuxUpdateMetadata(dir, version);
  for (const p of problems) console.error(`::error::${p}`);
  if (problems.length === 0) console.log(`Linux の更新情報 OK: ${LINUX_UPDATE_FILES.map((f) => f.yml).join('・')}（${version}）`);
  process.exit(problems.length === 0 ? 0 : 1);
}
