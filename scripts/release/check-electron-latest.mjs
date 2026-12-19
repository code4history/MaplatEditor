#!/usr/bin/env node
/**
 * 同梱する Electron が、同じメジャーの最新の正式版かを公開の build で確かめる（#197 のコメント）。
 *
 * なぜ要るか: 1.3.0 は Electron 43.8.13 で出したが、リリースの準備を始めてから公開までの間に 43.9.0・43.9.1
 * （Chromium・V8 の修正の取り込み）が出ていて入らなかった。その間を見張るものが無かった。
 *
 * 判定: pnpm-lock.yaml の electron の版と、npm の registry の「同じメジャー・正式版（prerelease なし）・公開から
 * release-age（pnpm の minimumReleaseAge の既定 1440 分＝24 時間）を過ぎたもの」の最新を比べる。release-age の
 * 中の版は CI の install が拒むので、まだ求めない。
 *   - mode=full（公開の build）: 古ければ exit 1（lock を上げ、その commit で full をやり直す）
 *   - それ以外（push・verify・sign-check）: 古ければ警告だけ（exit 0）
 *   - registry が読めない・応答に公開の記録（time）が無い・同じメジャーの正式版が 1 つも無い:
 *     mode=full は exit 1（見張りが黙って外れないように）、それ以外は警告
 *
 * 依存なし（Node の組み込みと fetch だけ。prepare は依存を入れる前に走る）。
 * 使い方: MODE=<mode> node scripts/release/check-electron-latest.mjs
 *   試験用: ELECTRON_REGISTRY_JSON=<registry の JSON のファイル> で registry の代わりに読む
 */
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const RELEASE_AGE_MINUTES = 1440;

const parse = (v) => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v));
  return m ? m.slice(1).map(Number) : null;
};
const compare = (a, b) => {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
};

/** pnpm-lock.yaml の packages: にある electron の版（1 つだけであること） */
export function lockedElectronVersion(lockText) {
  const start = lockText.search(/^packages:\s*$/m);
  const end = lockText.search(/^snapshots:\s*$/m);
  if (start < 0 || end < start) throw new Error('pnpm-lock.yaml の packages:/snapshots: 節が見つからない');
  const versions = [...lockText.slice(start, end).matchAll(/^ {2}electron@(\d+\.\d+\.\d+):\s*$/gm)].map((m) => m[1]);
  if (versions.length !== 1) throw new Error(`pnpm-lock.yaml の electron の実体が 1 つでない（${versions.join(', ') || 'なし'}）`);
  return versions[0];
}

/**
 * @param {{ locked: string, time: Record<string, string>, now: Date, releaseAgeMinutes?: number }} input
 * @returns {{ locked: string, newest: string | null, eligibleBefore: string, upToDate: boolean, waiting: string[] }}
 */
export function judgeElectronLatest({ locked, time, now, releaseAgeMinutes = RELEASE_AGE_MINUTES }) {
  const lockedParts = parse(locked);
  if (!lockedParts) throw new Error(`lock の electron の版が読めない: ${locked}`);
  if (!time || typeof time !== 'object' || Array.isArray(time) || Object.keys(time).length === 0) {
    throw new Error('registry の応答に公開の記録（time）が無い');
  }
  const cutoff = new Date(now.getTime() - releaseAgeMinutes * 60_000);
  let newest = null;
  const waiting = [];
  for (const [version, published] of Object.entries(time ?? {})) {
    const parts = parse(version);
    if (!parts || parts[0] !== lockedParts[0]) continue;
    const at = new Date(published);
    if (Number.isNaN(at.getTime())) continue;
    if (at > cutoff) {
      if (compare(parts, lockedParts) > 0) waiting.push(version);
      continue;
    }
    if (!newest || compare(parts, parse(newest)) > 0) newest = version;
  }
  // lock の版そのものも記録に無い（同じメジャーで比べられる正式版が無い）なら、比べられていないので止める
  if (newest === null && waiting.length === 0 && !(locked in time)) {
    throw new Error(`registry の記録に ${lockedParts[0]} 系の正式版が無い（${locked} も無い）`);
  }
  return {
    locked,
    newest,
    eligibleBefore: cutoff.toISOString(),
    upToDate: newest === null || compare(lockedParts, parse(newest)) >= 0,
    waiting,
  };
}

async function readRegistryTime() {
  const file = process.env.ELECTRON_REGISTRY_JSON;
  if (file) return JSON.parse(readFileSync(file, 'utf8')).time;
  const res = await fetch('https://registry.npmjs.org/electron', { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`registry.npmjs.org/electron が ${res.status}`);
  return (await res.json()).time;
}

const isMain = () => {
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
};

if (isMain()) {
  const mode = process.env.MODE ?? '';
  const enforce = mode === 'full';
  const fail = (message) => {
    console.log(`${enforce ? '::error::' : '::warning::'}${message}`);
    process.exit(enforce ? 1 : 0);
  };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const locked = lockedElectronVersion(readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'));
  let time;
  try {
    time = await readRegistryTime();
  } catch (error) {
    fail(`Electron の公開の記録を読めない（${error.message}）。同梱の ${locked} が最新か確かめられない`);
  }
  let r;
  try {
    r = judgeElectronLatest({ locked, time, now: new Date() });
  } catch (error) {
    fail(`同梱の ${locked} が最新か確かめられない（${error.message}）`);
  }
  const waitingNote = r.waiting.length > 0 ? `。release-age の中の新しい版: ${r.waiting.join(', ')}` : '';
  if (!r.upToDate) {
    fail(`同梱の Electron ${locked} は ${locked.split('.')[0]} 系の最新 ${r.newest} より古い（${r.eligibleBefore} までに公開された正式版で比べた${waitingNote}）。`
      + ' package.json と pnpm-lock.yaml を上げ、その commit で build し直すこと');
  }
  console.log(`同梱の Electron ${locked} は ${locked.split('.')[0]} 系の最新（mode=${mode || '(push)'}${waitingNote}）`);
}
