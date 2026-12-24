import { readFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const src = await readFile(path.join(projectRoot, 'electron/main.ts'), 'utf8');

// ロックを取れなかった起動は、ready の後でも画面や tmp フォルダの確認へ進まない
const ready = src.slice(src.indexOf('app.whenReady().then('));
assert.match(
  ready.slice(0, 600),
  /if\s*\(\s*!gotSingleInstanceLock\s*\)\s*return[\s\S]*ensureTmpFolderOwned/,
  'whenReady の先頭でロック未取得を打ち切っていない',
);
assert.match(
  src,
  /const gotSingleInstanceLock = app\.requestSingleInstanceLock\(\)\s*if \(!gotSingleInstanceLock\) \{\s*app\.quit\(\)/,
  'ロック未取得のときに quit していない',
);
assert.match(src, /app\.on\('second-instance'/, 'second-instance を受けていない');
console.log('single-instance-guard smoke: ok');
