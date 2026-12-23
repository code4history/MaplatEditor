// 包装後の Electron の起動制限と、smoke の CI への結線を確認する。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const configPath = path.join(root, 'electron-builder.config.cjs');
const loaded = spawnSync(process.execPath, ['--input-type=module', '-e', `
  import { createRequire } from 'node:module';
  const require = createRequire(${JSON.stringify(import.meta.url)});
  const config = require(${JSON.stringify(configPath)});
  console.log(JSON.stringify({
    electronFuses: config.electronFuses,
    asar: config.asar,
    asarUnpack: config.asarUnpack,
    files: config.files,
  }));
`], {
  cwd: root,
  env: { PATH: process.env.PATH, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
  encoding: 'utf8',
});
assert.equal(loaded.status, 0, `設定の読込に失敗: ${loaded.stderr}`);
const config = JSON.parse(loaded.stdout);
assert.deepEqual(config.electronFuses, {
  runAsNode: false,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  enableEmbeddedAsarIntegrityValidation: true,
  onlyLoadAppFromAsar: true,
}, 'fuse は指定した 5 つの鍵と値に一致する');
assert.equal(config.asar, true, 'ASAR 限定の読込には ASAR 包装が必要');
// ASAR の外へ出すのは PROJ のデータと WASM だけ。実行される JS は ASAR の中に残す（完全性の検査が届くのは ASAR の中だけ）。
// 設定のパターンを、導入されている proj-wasm の dist の実ファイルに当てて確かめる。
const atlasRequire = createRequire(realpathSync(path.join(root, 'node_modules/@c4h/atlas/package.json')));
const projDist = path.dirname(atlasRequire.resolve('proj-wasm'));
const projFiles = readdirSync(projDist);
const unpacked = projFiles.filter(name => config.asarUnpack.some(
  pattern => path.posix.matchesGlob(`node_modules/proj-wasm/dist/${name}`, pattern)));
assert.deepEqual(unpacked.sort(), ['proj-emscripten.wasm', 'proj.db', 'proj.ini'],
  'ASAR 外へ展開するのは PROJ のデータと WASM だけ');
const codeFiles = projFiles.filter(name => /\.(?:[cm]?js|node)$/.test(name));
assert.ok(codeFiles.includes('proj.mjs') && codeFiles.includes('proj-worker.mjs'), 'proj-wasm の JS の配置が想定と違う');
assert.deepEqual(codeFiles.filter(name => unpacked.includes(name)), [], '実行される JS は ASAR の中に残す');
assert.ok(config.asarUnpack.every(pattern => /\/proj-wasm\/dist\/[^*]+$/.test(pattern)),
  'ASAR 外へ展開するパターンは PROJ の資産のファイル名で限る（ワイルドカードで広げない）');
assert.ok(config.files.includes('dist-electron'), 'dist-electron を配布物へ含める');
assert.ok(config.files.some(pattern => pattern === '!node_modules/@c4h/atlas/dist/{proj.db,proj.ini,proj-worker.mjs,fetch-worker.mjs,proj-emscripten.js,proj-emscripten.wasm}'),
  'Atlas のブラウザー配布用資産を除外する');
assert.ok(config.files.every(pattern => pattern !== '!dist-electron/**' && pattern !== '!dist-electron/crsEstimationProcess.js'),
  'CRS worker を ASAR 内に含める設定を維持する');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const viteConfig = readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
assert.match(viteConfig, /crsEstimationProcess:\s*'electron\/workers\/crsEstimationProcess\.ts'/,
  'CRS worker を dist-electron/crsEstimationProcess.js としてビルドする');
assert.equal(pkg.scripts['smoke:electron-fuses'], 'node scripts/electron-fuses-smoke.mjs');
console.log('Electron fuse: 5 つの値・ASAR 包装・PROJ の資産だけの展開・Atlas 除外・worker 配置・smoke の結線がすべて成功');
