/**
 * 包装の直後の 2 つの検査（静的・依存は js-yaml だけ）。
 *
 *   [1] scripts/release/read-electron-fuses.mjs（包装物の fuse の読み取り）
 *       - 合成した実行ファイルの線を読む（'0'・'1'・'r'・線が 9 本の Electron 45 の形・universal の 2 つの線）
 *       - 設定（electron-builder.config.cjs の electronFuses）と違えば食い違いを返す。線が短い・知らない鍵も拒む
 *       - sentinel が無い・版が 1 でない・線が切れている・universal の 2 つの線が違う、は投げる
 *       - CLI: 合う実行ファイルで exit 0・違う実行ファイルで exit 1
 *       - macOS: .app を渡すと Contents/Frameworks/Electron Framework.framework/Electron Framework を読む（ランチャーには
 *         fuse が無い。実際の .app の配置を模した木で、.app 渡しは合格・ランチャー渡しは sentinel が無くて落ちる）
 *   [2] scripts/release/check-linux-update-metadata.mjs（#222）
 *       - x64（latest-linux.yml → -x86_64.AppImage）と arm64（latest-linux-arm64.yml → -arm64.AppImage）が揃えば合格
 *       - arm64 の yml が無い・版が違う・sha512 や size が実物と違う・arch を取り違えた url・files[0] が対応表でない、は不合格
 *         （url が違うときはファイルを読みにいかない）
 *   [4] scripts/release/check-electron-latest.mjs（#197。公開の前に最新の Electron かを確かめる）
 *       - lock の electron を 1 つ読む。同じメジャー・正式版・release-age（24 時間）を過ぎたものの最新と比べる
 *       - 違うメジャー・prerelease・release-age の中の版は数えない（中の版は waiting に出す）
 *       - registry の応答に time が無い・空・同じメジャーの記録が無い、は投げる（mode=full は止まる。fail-closed）
 *       - CLI: mode=full で古ければ exit 1・verify では警告だけで exit 0（registry の代わりに JSON のファイルを読む）
 *       - build.yml の prepare で Guard build mode の後に条件なしで走り、MODE を渡す
 *   [3] build.yml の結線
 *       - build-linux: Build Linux → 更新情報の検査 → fuse の読み取り → Upload。Upload が 2 つの yml を上げ、欠ければ落ちる
 *       - build-mac・build-win: fuse の読み取りの step が、包装の後・Upload の前にあり、条件が付いていない。mac は .app を渡す
 *
 * 実行: node scripts/release-packaged-checks-smoke.mjs
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { makeSmokeScratch } from './smoke-scratch.mjs';
import { compareFuses, expectedFromConfig, readFuseWire, resolveFuseFile, SENTINEL } from './release/read-electron-fuses.mjs';
import { checkLinuxUpdateMetadata } from './release/check-linux-update-metadata.mjs';
import { judgeElectronLatest, lockedElectronVersion } from './release/check-electron-latest.mjs';

const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const read = (rel) => readFileSync(path.join(projectRoot, rel), 'utf8');
const scratch = await makeSmokeScratch('release-packaged-checks-');

// 実行ファイルの形を真似る: 前後にごみ・sentinel・[版][長さ][線]
const binary = (wire, { version = 1, copies = 1 } = {}) => {
  const one = Buffer.concat([SENTINEL, Buffer.from([version, wire.length]), Buffer.from(wire, 'latin1')]);
  const parts = [Buffer.from('ELF-header-and-code')];
  for (let i = 0; i < copies; i += 1) parts.push(one, Buffer.from(`-slice-${i}-`));
  return Buffer.concat(parts);
};

// [1]
{
  const expected = expectedFromConfig(path.join(projectRoot, 'electron-builder.config.cjs'));
  assert.deepEqual(Object.keys(expected).sort(), [
    'enableEmbeddedAsarIntegrityValidation', 'enableNodeCliInspectArguments', 'enableNodeOptionsEnvironmentVariable',
    'onlyLoadAppFromAsar', 'runAsNode',
  ], '[1]: 設定の electronFuses の 5 項目が変わった（electron-fuses-smoke と揃えること）');
  // Electron 45.8.2 の包装物で実測した線（9 本）
  const packaged = readFuseWire(binary('000011011'));
  assert.equal(packaged.length, 9);
  assert.deepEqual(compareFuses(packaged.fuses, expected), [], '[1]: 包装物の線で食い違いが出た');
  assert.equal(packaged.fuses.grantFileProtocolExtraPrivileges, true, '[1]: 設定の外の fuse の値を読めていない');
  // 素の Electron（設定を書いていない）の線は 5 項目とも食い違う
  const stock = readFuseWire(binary('101100011'));
  assert.equal(compareFuses(stock.fuses, expected).length, 5, '[1]: 素の Electron の線で 5 項目の食い違いが出ない');
  // 取り除かれた fuse は true でも false でもない
  assert.match(compareFuses(readFuseWire(binary('r00011011')).fuses, expected).join(), /runAsNode: 設定 false \/ 実物 removed/);
  // 線が短い・知らない鍵
  assert.match(compareFuses(readFuseWire(binary('0000')).fuses, expected).join(), /onlyLoadAppFromAsar: 線が短く/);
  assert.match(compareFuses(packaged.fuses, { ...expected, somethingNew: true }).join(), /somethingNew: 知らない fuse/);
  // universal（sentinel が 2 つ）
  assert.equal(readFuseWire(binary('000011011', { copies: 2 })).sentinels, 2);
  const mixed = Buffer.concat([binary('000011011'), binary('100011011')]);
  assert.throws(() => readFuseWire(mixed), /universal の 2 つの線が違う/);
  // 読めない形は投げる
  assert.throws(() => readFuseWire(Buffer.from('no sentinel here')), /sentinel が見つからない/);
  assert.throws(() => readFuseWire(binary('000011011', { version: 2 })), /版が 1 でない/);
  assert.throws(() => readFuseWire(binary('000011011').subarray(0, 'ELF-header-and-code'.length + SENTINEL.length + 4)), /切れている/);
  assert.throws(() => readFuseWire(binary('0x0011011')), /読めない/);
  // CLI
  const good = path.join(scratch, 'good-app');
  const bad = path.join(scratch, 'stock-electron');
  writeFileSync(good, binary('000011011'));
  writeFileSync(bad, binary('101100011'));
  const cli = path.join(projectRoot, 'scripts/release/read-electron-fuses.mjs');
  const out = execFileSync(process.execPath, [cli, good], { encoding: 'utf8' });
  assert.equal(JSON.parse(out.trim()).problems.length, 0);
  assert.throws(() => execFileSync(process.execPath, [cli, good, bad], { stdio: 'pipe' }), '[1]: 設定と違う実行ファイルで CLI が落ちない');
  // macOS の .app の配置（fuse は Framework にあり、ランチャーには無い）
  const app = path.join(scratch, 'mac-arm64', 'MaplatEditor.app');
  const launcher = path.join(app, 'Contents', 'MacOS', 'MaplatEditor');
  const framework = path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework');
  mkdirSync(path.dirname(launcher), { recursive: true });
  mkdirSync(path.dirname(framework), { recursive: true });
  writeFileSync(launcher, Buffer.from('Mach-O launcher without the fuse wire'));
  writeFileSync(framework, binary('000011011', { copies: 2 })); // universal でなくても arm64 の 1 本で足りるが、2 本も読めること
  assert.equal(resolveFuseFile(app), framework);
  assert.equal(resolveFuseFile(`${app}/`), framework);
  assert.equal(resolveFuseFile(launcher), framework, '[1]: .app の中のファイルから Framework に解決しない');
  assert.equal(resolveFuseFile(good), good);
  const macOut = JSON.parse(execFileSync(process.execPath, [cli, app], { encoding: 'utf8' }).trim());
  assert.equal(macOut.fuseFile, framework); assert.deepEqual(macOut.problems, []);
  assert.throws(() => readFuseWire(readFileSync(launcher)), /sentinel が見つからない/, '[1]: ランチャーに fuse がある形になっている');
  console.log('  [1/4] read-electron-fuses（9 本の線・取り除き・短い線・universal・CLI・macOS の .app → Framework）: PASS');
}

// [2]
{
  const version = '1.4.0';
  const write = (dir, { arm64Yml = true, mutate = (d) => d } = {}) => {
    for (const [arch, yml, suffix] of [['x64', 'latest-linux.yml', '-x86_64.AppImage'], ['arm64', 'latest-linux-arm64.yml', '-arm64.AppImage']]) {
      const name = `MaplatEditor-Linux-${version}${suffix}`;
      const body = Buffer.from(`fake AppImage ${arch}\n`.repeat(32));
      writeFileSync(path.join(dir, name), body);
      const sha512 = createHash('sha512').update(body).digest('base64');
      if (arch === 'arm64' && !arm64Yml) continue;
      const doc = mutate({ arch, version, url: name, sha512, size: body.length });
      writeFileSync(path.join(dir, yml),
        `version: ${doc.version}\nfiles:\n  - url: ${doc.url}\n    sha512: ${doc.sha512}\n    size: ${doc.size}\n    blockMapSize: 1\n`
        + `path: ${doc.url}\nsha512: ${doc.sha512}\nreleaseDate: '2026-12-19T00:00:00.000Z'\n`);
    }
  };
  const caseDir = async (label, opts) => {
    const dir = await makeSmokeScratch(`linux-meta-${label}-`);
    write(dir, opts);
    return checkLinuxUpdateMetadata(dir, version);
  };
  assert.deepEqual(await caseDir('green', {}), [], '[2]: 揃った更新情報が不合格になった');
  assert.match((await caseDir('no-arm64', { arm64Yml: false })).join(), /latest-linux-arm64\.yml が無い/);
  assert.match((await caseDir('version', { mutate: (d) => (d.arch === 'arm64' ? { ...d, version: '1.3.0' } : d) })).join(),
    /latest-linux-arm64\.yml: version 1\.3\.0/);
  assert.match((await caseDir('sha', { mutate: (d) => (d.arch === 'x64' ? { ...d, sha512: 'AAAA' } : d) })).join(),
    /latest-linux\.yml: sha512 が/);
  assert.match((await caseDir('size', { mutate: (d) => (d.arch === 'arm64' ? { ...d, size: d.size + 1 } : d) })).join(),
    /latest-linux-arm64\.yml: size/);
  assert.match((await caseDir('not-object', { mutate: (d) => (d.arch === 'x64' ? { ...d, url: '' } : d) })).join(),
    /latest-linux\.yml: files\[0\] が url を持つ対応表でない/);
  assert.match((await caseDir('traversal', { mutate: (d) => (d.arch === 'arm64' ? { ...d, url: '../../etc/passwd' } : d) })).join(),
    /latest-linux-arm64\.yml: url \.\.\/\.\.\/etc\/passwd が/);
  assert.match((await caseDir('swap', { mutate: (d) => (d.arch === 'arm64' ? { ...d, url: `MaplatEditor-Linux-${version}-x86_64.AppImage` } : d) })).join(),
    /latest-linux-arm64\.yml: url MaplatEditor-Linux-1\.4\.0-x86_64\.AppImage が MaplatEditor-Linux-1\.4\.0-arm64\.AppImage でない/);
  console.log('  [2/4] check-linux-update-metadata（揃う・arm64 の欠け・版・sha512・size・arch の取り違え）: PASS');
}

// [3]
{
  const wf = read('.github/workflows/build.yml');
  const jobOf = (name) => {
    const start = wf.search(new RegExp(`^ {2}${name}:\\s*$`, 'm'));
    assert.ok(start >= 0, `[3]: build.yml に ${name} のジョブが無い`);
    const next = wf.slice(start + 1).search(/^ {2}[a-z][a-z0-9-]*:\s*$/m);
    const job = next >= 0 ? wf.slice(start, start + 1 + next) : wf.slice(start);
    return job.split(/\n(?= {6}- )/).filter((s) => /^ {6}- /.test(s));
  };
  const indexOf = (steps, re, label) => {
    const hits = steps.map((s, i) => (re.test(s) ? i : -1)).filter((i) => i >= 0);
    assert.equal(hits.length, 1, `[3]: ${label} の step はちょうど 1 つであること（現在 ${hits.length}）`);
    return hits[0];
  };
  const noCondition = (step, label) => {
    assert.doesNotMatch(step, /^\s*if:/m, `[3]: ${label} に条件が付いている`);
    assert.doesNotMatch(step, /continue-on-error/, `[3]: ${label} の失敗を無視している`);
  };

  const linux = jobOf('build-linux');
  const build = indexOf(linux, /name:\s*Build Linux\s*$/m, 'build-linux の Build Linux');
  const meta = indexOf(linux, /scripts\/release\/check-linux-update-metadata\.mjs "release\/\$\{\{ env\.VERSION \}\}"/, 'build-linux の更新情報の検査');
  const linuxFuses = indexOf(linux, /scripts\/release\/read-electron-fuses\.mjs "release\/\$\{\{ env\.VERSION \}\}\/linux-unpacked\/maplat-editor" "release\/\$\{\{ env\.VERSION \}\}\/linux-arm64-unpacked\/maplat-editor"/, 'build-linux の fuse の読み取り');
  const upload = indexOf(linux, /name:\s*Upload Linux artifacts\s*$/m, 'build-linux の Upload');
  assert.ok(build < meta && meta < upload && build < linuxFuses && linuxFuses < upload, '[3]: build-linux の step の順が違う');
  noCondition(linux[meta], '更新情報の検査');
  noCondition(linux[linuxFuses], 'Linux の fuse の読み取り');
  assert.match(linux[upload], /^\s+release\/\$\{\{ env\.VERSION \}\}\/latest-linux\.yml\s*$/m, '[3]: Upload が latest-linux.yml を上げない');
  assert.match(linux[upload], /^\s+release\/\$\{\{ env\.VERSION \}\}\/latest-linux-arm64\.yml\s*$/m, '[3]: Upload が latest-linux-arm64.yml を上げない（#222）');
  assert.match(linux[upload], /if-no-files-found:\s*error/, '[3]: Upload がファイルの欠けで落ちない');

  const mac = jobOf('build-mac');
  const macBuild = indexOf(mac, /name:\s*Build macOS\s*$/m, 'build-mac の Build macOS');
  const macFuses = indexOf(mac, /scripts\/release\/read-electron-fuses\.mjs "release\/\$\{\{ env\.VERSION \}\}\/mac\/MaplatEditor\.app" "release\/\$\{\{ env\.VERSION \}\}\/mac-arm64\/MaplatEditor\.app"/, 'build-mac の fuse の読み取り');
  const macUpload = indexOf(mac, /name:\s*Upload macOS artifacts\s*$/m, 'build-mac の Upload');
  assert.ok(macBuild < macFuses && macFuses < macUpload, '[3]: build-mac の fuse の読み取りの位置が違う');
  noCondition(mac[macFuses], 'macOS の fuse の読み取り');

  const win = jobOf('build-win');
  const winBuild = indexOf(win, /name:\s*Build Windows\s*$/m, 'build-win の Build Windows');
  const winFuses = indexOf(win, /scripts\/release\/read-electron-fuses\.mjs "release\/\$\{\{ env\.VERSION \}\}\/win-unpacked\/MaplatEditor\.exe" "release\/\$\{\{ env\.VERSION \}\}\/win-arm64-unpacked\/MaplatEditor\.exe"/, 'build-win の fuse の読み取り');
  assert.ok(winBuild < winFuses, '[3]: build-win の fuse の読み取りが包装より前にある');
  noCondition(win[winFuses], 'Windows の fuse の読み取り');
  console.log('  [3/4] build.yml（Linux の更新情報と 2 つの yml の上げ・3 OS の fuse の読み取り）: PASS');
}

// [4]
{
  const lock = read('pnpm-lock.yaml');
  const locked = lockedElectronVersion(lock);
  assert.match(locked, /^\d+\.\d+\.\d+$/, '[4]: lock の electron の版が読めない');
  assert.throws(() => lockedElectronVersion(lock.replace(`  electron@${locked}:`, `  electron@${locked}:\n\n  electron@1.0.0:`)), /1 つでない/);
  const now = new Date('2026-12-19T12:00:00.000Z');
  const time = {
    created: '2013-01-01T00:00:00.000Z',
    '45.8.1': '2026-12-17T04:34:43.728Z',
    '45.8.2': '2026-12-18T04:13:53.593Z',
    '45.8.3': '2026-12-19T01:00:00.000Z', // release-age の中
    '46.0.0': '2026-12-01T00:00:00.000Z', // 違うメジャー
    '45.9.0-beta.1': '2026-12-01T00:00:00.000Z', // prerelease
  };
  let r = judgeElectronLatest({ locked: '45.8.2', time, now });
  assert.equal(r.upToDate, true, '[4]: release-age の中の版・別のメジャー・prerelease で古いと判定した');
  assert.deepEqual(r.waiting, ['45.8.3']);
  r = judgeElectronLatest({ locked: '45.8.1', time, now });
  assert.equal(r.upToDate, false);
  // registry の応答が欠けていれば投げる（素通りしない）
  for (const bad of [undefined, null, {}, []]) assert.throws(() => judgeElectronLatest({ locked: '45.8.2', time: bad, now }), /time/);
  assert.throws(() => judgeElectronLatest({ locked: '45.8.2', time: { created: '2013-01-01T00:00:00.000Z', '44.0.0': '2026-01-01T00:00:00.000Z' }, now }),
    /45 系の正式版が無い/);
  assert.equal(r.newest, '45.8.2');
  assert.equal(judgeElectronLatest({ locked: '45.8.3', time, now }).upToDate, true, '[4]: lock が新しい側で古いと判定した');
  // CLI（registry の代わりに JSON のファイル）
  const cli = path.join(projectRoot, 'scripts/release/check-electron-latest.mjs');
  const major = Number(locked.split('.')[0]);
  const fake = path.join(scratch, 'electron-registry.json');
  const run = (mode, newer) => {
    writeFileSync(fake, JSON.stringify({ time: { [locked]: '2026-01-01T00:00:00.000Z', ...(newer ? { [`${major}.999.0`]: '2026-01-02T00:00:00.000Z' } : {}) } }));
    try {
      return { status: 0, out: execFileSync(process.execPath, [cli], { env: { ...process.env, MODE: mode, ELECTRON_REGISTRY_JSON: fake }, encoding: 'utf8' }) };
    } catch (error) {
      return { status: error.status, out: `${error.stdout}` };
    }
  };
  assert.equal(run('full', false).status, 0, '[4]: 最新なのに mode=full で落ちた');
  const stale = run('full', true);
  assert.equal(stale.status, 1, '[4]: 古いのに mode=full で落ちない');
  assert.match(stale.out, /::error::/);
  writeFileSync(fake, JSON.stringify({ name: 'electron' }));
  let empty;
  try { execFileSync(process.execPath, [cli], { env: { ...process.env, MODE: 'full', ELECTRON_REGISTRY_JSON: fake }, encoding: 'utf8' }); empty = 0; } catch (error) { empty = error.status; }
  assert.equal(empty, 1, '[4]: registry の応答に time が無いのに mode=full で落ちない');
  const warn = run('verify', true);
  assert.equal(warn.status, 0, '[4]: mode=verify で落ちた（警告だけのはず）');
  assert.match(warn.out, /::warning::/);
  // build.yml の prepare
  const wf = read('.github/workflows/build.yml');
  const start = wf.search(/^ {2}prepare:\s*$/m);
  const next = wf.slice(start + 1).search(/^ {2}[a-z][a-z0-9-]*:\s*$/m);
  const steps = wf.slice(start, start + 1 + next).split(/\n(?= {6}- )/).filter((st) => /^ {6}- /.test(st));
  const guard = steps.findIndex((st) => /scripts\/release\/check-release-guard\.mjs/.test(st));
  const latest = steps.findIndex((st) => /scripts\/release\/check-electron-latest\.mjs/.test(st));
  assert.ok(guard >= 0 && latest > guard, '[4]: prepare で Guard build mode の後に check-electron-latest が無い');
  assert.match(steps[latest], /MODE:\s*\$\{\{ inputs\.mode \}\}/, '[4]: check-electron-latest に MODE を渡していない');
  assert.doesNotMatch(steps[latest], /^\s*if:|continue-on-error/m, '[4]: check-electron-latest に条件か失敗の無視が付いている');
  console.log(`  [4/4] check-electron-latest（lock ${locked}・release-age・メジャー・prerelease・mode=full だけ落とす・prepare の結線）: PASS`);
}

console.log('release-packaged-checks smoke: PASS');
