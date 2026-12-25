/* global console, process, URL */
// #119: ZIP の読み取りの部品（electron/utils/zipArchive.ts）のスモーク。
//
// 固定する受け入れ条件:
//   (a) 書き出し（writeZipStreaming）で作った ZIP を、中央ディレクトリを先に読んで entry ごとに展開でき、
//       内容・名前・更新時刻が一致する。展開と読み取り（readBuffer）は同じ結果
//   (b) ZIP64: 4 GiB を超える位置にある entry（疎なファイルで作る）と、宣言が 4 GiB を超える entry（中央ディレクトリの
//       ZIP64 拡張）を読める。ファイル全体を記憶域に書かない（疎なファイル）。件数・位置は検査（zipImportGuard）と一致する
//   (c) 宣言を信じない: 宣言より多く出てくる（圧縮爆弾）・少ない・CRC が違う entry は、宣言を超えた byte を 1 つも渡さずに
//       壊れた ZIP（ZipImportError 'corrupt'）で止まり、書きかけのファイルは残らない
//   (d) 壊れた ZIP: 未対応の圧縮方式・暗号化・局所ヘッダの位置が範囲外・中央ディレクトリが宣言より長い・件数の不一致・
//       末尾に余計な byte は 'corrupt'。ファイルシステムの失敗（既にあるファイル）は壊れた ZIP にしない
//   (e) 呼び出し側の中断（フックが投げた値）は、同じ値のまま届き、書きかけのファイルは残らない
//   (f) root の外へ出る名前・既にあるファイルへの上書きは拒む
//   (g) ストリーミング: 大きな entry を展開しても、記憶域（RSS）が entry の大きさに比例して増えない
//   (i) 小さな entry を 1 回の読み取りで読む経路（局所ヘッダを信用しない・data descriptor・同時展開）
//   (h) 小さな entry が多い ZIP（メモリへ読み切ってから同期で書く経路）も、内容・既存への上書きの拒否が同じ
//
// 実行方法: node scripts/zip-streaming-read-smoke.mjs（vite SSR ビルド。作業場所は .tmp-smoke/ の下に作り、終わりに消す）。
import { rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
await mkdir(path.join(projectRoot, '.tmp-smoke'), { recursive: true });
const workDir = await makeSmokeScratch('zip-streaming-read-');
const entryFile = path.join(workDir, 'entry.ts');
const outDir = path.join(workDir, 'dist');
const bundled = path.join(outDir, 'entry.mjs');
const MARKER = 'zip streaming read smoke passed';

try {
  await writeFile(entryFile, `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import fsp from 'node:fs/promises';
    import nodePath from 'node:path';
    import zlib from 'node:zlib';
    import { randomBytes } from 'node:crypto';
    import { writeZipStreaming } from ${JSON.stringify(path.join(projectRoot, 'electron/utils/zipWriter.ts'))};
    import { openZipArchive } from ${JSON.stringify(path.join(projectRoot, 'electron/utils/zipArchive.ts'))};
    import * as guard from ${JSON.stringify(path.join(projectRoot, 'electron/utils/zipImportGuard.ts'))};

    const work = ${JSON.stringify(workDir)};
    const GiB = 1024 ** 3;
    let seq = 0;
    const fresh = async (label) => {
      const dir = nodePath.join(work, label + '-' + (seq++));
      await fsp.mkdir(dir, { recursive: true });
      return dir;
    };
    const exists = (p) => fsp.access(p).then(() => true, () => false);
    // root の下のファイルの一覧（ディレクトリは数えない）。書きかけのファイルが残らないことの確かめに使う
    const filesUnder = async (dir) => {
      const out = [];
      for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const p = nodePath.join(dir, e.name);
        if (e.isDirectory()) out.push(...await filesUnder(p)); else out.push(p);
      }
      return out;
    };

    // ---- 生の ZIP を組む部品（宣言と中身を自由に食い違わせるため、書き出しの部品は使わない） ----
    const crc32 = (buf) => zlib.crc32(buf) >>> 0;
    function localHeader(e, sizes) {
      const name = Buffer.from(e.name, 'utf8');
      const extra = e.localExtra ?? Buffer.alloc(0);
      const b = Buffer.alloc(30 + name.length + extra.length);
      b.writeUInt32LE(e.localSignature ?? 0x04034b50, 0); b.writeUInt16LE(20, 4); b.writeUInt16LE(e.flags ?? 0x0800, 6); b.writeUInt16LE(e.method, 8);
      b.writeUInt16LE(0, 10); b.writeUInt16LE(0x21, 12);
      // data descriptor（bit 3）つきの局所ヘッダは CRC と大きさを 0 で書く。中央ディレクトリの値が正
      const dd = ((e.flags ?? 0) & 8) !== 0;
      b.writeUInt32LE(dd ? 0 : e.crc >>> 0, 14);
      b.writeUInt32LE(dd ? 0 : Math.min(sizes.compressed, 0xffffffff), 18); b.writeUInt32LE(dd ? 0 : Math.min(sizes.size, 0xffffffff), 22);
      b.writeUInt16LE(e.localNameLength ?? name.length, 26); b.writeUInt16LE(e.localExtraLength ?? extra.length, 28); name.copy(b, 30); extra.copy(b, 30 + name.length);
      return b;
    }
    function centralHeader(e, sizes, offset) {
      const name = Buffer.from(e.name, 'utf8');
      const z64 = [];
      const big = (v) => v >= 0xffffffff;
      if (big(sizes.size)) z64.push(sizes.size);
      if (big(sizes.compressed)) z64.push(sizes.compressed);
      if (big(offset)) z64.push(offset);
      const extra = Buffer.alloc(z64.length ? 4 + 8 * z64.length : 0);
      if (z64.length) { extra.writeUInt16LE(1, 0); extra.writeUInt16LE(8 * z64.length, 2); z64.forEach((v, i) => extra.writeBigUInt64LE(BigInt(v), 4 + 8 * i)); }
      const b = Buffer.alloc(46 + name.length + extra.length);
      b.writeUInt32LE(0x02014b50, 0); b.writeUInt16LE(0x031e, 4); b.writeUInt16LE(z64.length ? 45 : 20, 6);
      b.writeUInt16LE(e.flags ?? 0x0800, 8); b.writeUInt16LE(e.method, 10); b.writeUInt16LE(0, 12); b.writeUInt16LE(0x21, 14);
      b.writeUInt32LE(e.crc >>> 0, 16); b.writeUInt32LE(big(sizes.compressed) ? 0xffffffff : sizes.compressed, 20);
      b.writeUInt32LE(big(sizes.size) ? 0xffffffff : sizes.size, 24); b.writeUInt16LE(name.length, 28); b.writeUInt16LE(extra.length, 30);
      b.writeUInt16LE(0, 32); b.writeUInt16LE(0, 34); b.writeUInt16LE(0, 36); b.writeUInt32LE(((e.attr ?? (0o100644 << 16)) >>> 0), 38);
      b.writeUInt32LE(big(offset) ? 0xffffffff : offset, 42);
      name.copy(b, 46); extra.copy(b, 46 + name.length);
      return b;
    }
    function endRecords({ count, countOnDisk, cdSize, cdOffset, zip64, trailing = 0 }) {
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(Math.min(countOnDisk ?? count, 0xffff), 8); eocd.writeUInt16LE(Math.min(count, 0xffff), 10);
      eocd.writeUInt32LE(Math.min(cdSize, 0xffffffff), 12); eocd.writeUInt32LE(Math.min(cdOffset, 0xffffffff), 16);
      eocd.writeUInt16LE(0, 20);
      const tail = Buffer.alloc(trailing, 0x41);
      if (!zip64) return Buffer.concat([eocd, tail]);
      const r = Buffer.alloc(76);
      r.writeUInt32LE(0x06064b50, 0); r.writeBigUInt64LE(44n, 4); r.writeUInt16LE(45, 12); r.writeUInt16LE(45, 14);
      r.writeBigUInt64LE(BigInt(countOnDisk ?? count), 24); r.writeBigUInt64LE(BigInt(count), 32);
      r.writeBigUInt64LE(BigInt(cdSize), 40); r.writeBigUInt64LE(BigInt(cdOffset), 48);
      r.writeUInt32LE(0x07064b50, 56); r.writeBigUInt64LE(BigInt(cdOffset + cdSize), 64); r.writeUInt32LE(1, 72);
      eocd.writeUInt16LE(0xffff, 8); eocd.writeUInt16LE(0xffff, 10); eocd.writeUInt32LE(0xffffffff, 12); eocd.writeUInt32LE(0xffffffff, 16);
      return Buffer.concat([r, eocd, tail]);
    }
    // e = { name, method, data(中身の byte。方式が 8 なら圧縮済み), size(宣言), crc(宣言), [flags], [attr], [offsetOverride] }
    function buildZip(entries, endOptions = {}) {
      const parts = [];
      const cds = [];
      let offset = 0;
      for (const e of entries) {
        const sizes = { size: e.size, compressed: e.compressedSize ?? e.data.length };
        const lh = localHeader(e, sizes);
        cds.push(centralHeader(e, sizes, e.offsetOverride ?? offset));
        parts.push(lh, e.data);
        offset += lh.length + e.data.length;
      }
      const cd = Buffer.concat(cds);
      const cdOffset = offset;
      return Buffer.concat([...parts, cd, endRecords({ count: entries.length, cdSize: endOptions.cdSize ?? cd.length, cdOffset, ...endOptions })]);
    }
    const stored = (name, data, extra = {}) => ({ name, method: 0, data, size: data.length, crc: crc32(data), ...extra });
    const deflated = (name, raw, extra = {}) => {
      const data = zlib.deflateRawSync(raw);
      return { name, method: 8, data, size: raw.length, crc: crc32(raw), ...extra };
    };
    const writeZip = async (label, entries, endOptions) => {
      const dir = await fresh(label);
      const file = nodePath.join(dir, label + '.zip');
      await fsp.writeFile(file, buildZip(entries, endOptions));
      return file;
    };
    const kindOf = (kind) => (e) => e instanceof guard.ZipImportError && e.kind === kind;

    // ---- (a) 書き出しの部品で作った ZIP の往復 ----
    {
      const src = await fresh('src');
      const files = {
        'maps/m.json': Buffer.from(JSON.stringify({ a: 'あ'.repeat(5000) })),
        'tiles/m/0/0/0.png': randomBytes(4096),
        'tiles/m/0/0/empty.txt': Buffer.alloc(0),
        'ふか い/日本語.txt': Buffer.from('日本語の名前'),
      };
      const entries = [];
      for (const [name, data] of Object.entries(files)) {
        const p = nodePath.join(src, name.replace(/[/]/g, '__'));
        await fsp.writeFile(p, data);
        await fsp.utimes(p, new Date('2020-02-03T04:05:06Z'), new Date('2020-02-03T04:05:06Z'));
        entries.push({ entryName: name, localPath: p });
      }
      const zipPath = nodePath.join(await fresh('a'), 'a.zip');
      await writeZipStreaming(zipPath, entries);
      const archive = await openZipArchive(zipPath, 'Map package');
      try {
        assert.deepEqual(archive.entries.map((e) => e.name), Object.keys(files), '(a) 名前と並び');
        assert.equal(archive.size, (await fsp.stat(zipPath)).size);
        const root = await fresh('a-out');
        await archive.extractAll(root);
        for (const [name, data] of Object.entries(files)) {
          assert.deepEqual(await fsp.readFile(nodePath.join(root, name)), data, '(a) 展開した内容 ' + name);
          const entry = archive.entries.find((e) => e.name === name);
          assert.deepEqual(await archive.readBuffer(entry, 1 << 20), data, '(a) readBuffer ' + name);
          assert.equal(entry.size, data.length);
          assert.ok(Math.abs((await fsp.stat(nodePath.join(root, name))).mtimeMs - Date.parse('2020-02-03T04:05:06Z')) <= 2000 + 14 * 3600e3, '(a) 更新時刻（DOS 時刻はタイムゾーンの影響を受ける）');
        }
        assert.ok(archive.entries.some((e) => e.method === 8) && archive.entries.some((e) => e.method === 0), '(a) 圧縮と無圧縮の両方');
        // 大きさの上限を超える entry は読まない
        await assert.rejects(archive.readBuffer(archive.entries[0], 10), kindOf('entry-too-large'));
      } finally {
        await archive.close();
      }
      // close は何度呼んでもよい
      await archive.close();
      console.log('ok (a): 書き出した ZIP を entry ごとに展開できる（内容・名前・更新時刻が一致）');
    }

    // ---- (b) ZIP64（疎なファイル。4 GiB を超える位置・宣言が 4 GiB を超える entry） ----
    {
      const dir = await fresh('b');
      const file = nodePath.join(dir, 'zip64.zip');
      const payload = Buffer.from('tile bytes '.repeat(100));
      const small = stored('tiles/m/9/9/9.png', payload);
      // 先頭に 5 GiB の穴（疎）を置いた先に entry を置く。穴の中にも「宣言が 5 GiB の無圧縮 entry」の中身がある（穴 = 0 の列）
      const HOLE = 5 * GiB;
      const hole = { name: 'originals/big.bin', method: 0, size: HOLE, compressedSize: HOLE, crc: 0, data: Buffer.alloc(0) };
      const lhHole = localHeader(hole, { size: HOLE, compressed: HOLE });
      const smallOffset = lhHole.length + HOLE;
      const lhSmall = localHeader(small, { size: small.size, compressed: small.data.length });
      const cd = Buffer.concat([centralHeader(hole, { size: HOLE, compressed: HOLE }, 0), centralHeader(small, { size: small.size, compressed: small.data.length }, smallOffset)]);
      const cdOffset = smallOffset + lhSmall.length + small.data.length;
      const fh = await fsp.open(file, 'w');
      try {
        await fh.write(lhHole, 0, lhHole.length, 0);
        await fh.write(lhSmall, 0, lhSmall.length, smallOffset);
        await fh.write(small.data, 0, small.data.length, smallOffset + lhSmall.length);
        await fh.write(cd, 0, cd.length, cdOffset);
        const end = endRecords({ count: 2, cdSize: cd.length, cdOffset, zip64: true });
        await fh.write(end, 0, end.length, cdOffset + cd.length);
      } finally { await fh.close(); }
      const st = await fsp.stat(file);
      assert.ok(st.size > 5 * GiB, '(b) 見かけの大きさは 5 GiB 超: ' + st.size);
      assert.ok(st.blocks * 512 < 64 * 1024 * 1024, '(b) 実際に使う記憶域は小さい（疎）: ' + st.blocks * 512);
      assert.ok(smallOffset > 0xffffffff, '(b) entry の位置は 4 GiB を超える');

      const central = await guard.readZipCentralDirectoryInfo(file, 'x');
      assert.deepEqual({ entries: central.entries, zip64: central.zip64 }, { entries: 2, zip64: true });
      assert.equal((await guard.inspectZipImportable(file, 'x')).size, st.size, '(b) 20 GiB 以下なので大きさの検査を通る');
      await assert.rejects(guard.inspectZipImportable(file, 'x', 4 * GiB), kindOf('too-large'), '(b) 上限を下げれば too-large');
      const archive = await openZipArchive(file, 'Map package');
      try {
        assert.equal(archive.entries.length, 2);
        assert.equal(archive.entries[0].size, HOLE, '(b) 宣言が 5 GiB の entry（ZIP64 拡張）');
        assert.equal(archive.entries[0].compressedSize, HOLE);
        const smallEntry = archive.entries[1];
        assert.deepEqual(await archive.readBuffer(smallEntry, 1 << 20), payload, '(b) 4 GiB を超える位置の entry を読める');
        const root = await fresh('b-out');
        await archive.extractEntry(smallEntry, root);
        assert.deepEqual(await fsp.readFile(nodePath.join(root, 'tiles/m/9/9/9.png')), payload);
        // 1 ファイルの上限（4 GiB 未満）は展開の前の検査が止める。部品は読まずに too-large を返せる
        await assert.rejects(archive.readBuffer(archive.entries[0], 1 << 20), kindOf('entry-too-large'));
        assert.throws(
          () => guard.assertMapArchiveLimits(archive.entries, archive.size),
          kindOf('entry-too-large'),
          '(b) 1 ファイル 4 GiB 未満の上限',
        );
        assert.equal(guard.mapDeclaredBytesCap(archive.size), Math.ceil(archive.size * 5.5), '(b) 展開後の上限は ZIP の大きさに比例');
      } finally { await archive.close(); }
      console.log('ok (b): ZIP64（4 GiB を超える位置・宣言 5 GiB の entry）を読める。見かけ ' + (st.size / GiB).toFixed(2) + ' GiB・実使用 ' + (st.blocks * 512 / 1024).toFixed(0) + ' KiB');
    }

    // ---- (c) 宣言を信じない ----
    {
      const raw = Buffer.alloc(1024 * 1024, 0x61);
      const bombData = zlib.deflateRawSync(raw);
      // 宣言は 100 byte・実際は 1 MiB に膨らむ
      const bomb = { name: 'tiles/bomb.bin', method: 8, data: bombData, size: 100, crc: crc32(raw.subarray(0, 100)) };
      const zipPath = await writeZip('c-bomb', [bomb]);
      const archive = await openZipArchive(zipPath, 'Map package');
      try {
        const root = await fresh('c-out');
        let maxSeen = 0;
        await assert.rejects(archive.extractEntry(archive.entries[0], root, (soFar) => { maxSeen = Math.max(maxSeen, soFar); }), kindOf('corrupt'));
        assert.ok(maxSeen <= 100, '(c) 宣言を超えた byte は 1 つも渡されない（最大 ' + maxSeen + '）');
        assert.equal(await exists(nodePath.join(root, 'tiles/bomb.bin')), false);
        assert.deepEqual(await filesUnder(root), [], '(c) 書きかけのファイルは残らない');
        await assert.rejects(archive.readBuffer(archive.entries[0], 1 << 20), kindOf('corrupt'));
      } finally { await archive.close(); }

      // 宣言より少ない（DEFLATED の実体が短い）
      const shortRaw = Buffer.alloc(500, 0x62);
      const short = { name: 'tiles/short.bin', method: 8, data: zlib.deflateRawSync(shortRaw), size: 2000, crc: crc32(shortRaw) };
      // CRC が違う
      const badCrc = stored('tiles/crc.bin', Buffer.from('crc crc crc'), { crc: 123456 });
      // 無圧縮で、宣言より中身が長い（compressedSize と size が食い違う。assertArchiveStructure も別に拒む）
      const longStored = { name: 'tiles/long.bin', method: 0, data: Buffer.alloc(300, 0x63), size: 100, crc: crc32(Buffer.alloc(100, 0x63)) };
      for (const [label, e] of [['short', short], ['crc', badCrc], ['long-stored', longStored]]) {
        const p = await writeZip('c-' + label, [e]);
        const a = await openZipArchive(p, 'Map package');
        try {
          const root = await fresh('c-' + label + '-out');
          await assert.rejects(a.extractEntry(a.entries[0], root), kindOf('corrupt'), '(c) ' + label);
          assert.deepEqual(await filesUnder(root), [], '(c) ' + label + ' の書きかけは残らない');
        } finally { await a.close(); }
      }
      // 小さな entry（1 MiB 以下。メモリへ読み切ってから書く）と大きな entry（ストリームで書く）の両方で同じ
      const big = Buffer.alloc(3 * 1024 * 1024, 0x65);
      const bigBomb = { name: 'tiles/bigbomb.bin', method: 8, data: zlib.deflateRawSync(big), size: 2 * 1024 * 1024, crc: crc32(big.subarray(0, 2 * 1024 * 1024)) };
      const bigCrc = stored('tiles/bigcrc.bin', big, { crc: 42 });
      const bigShort = { name: 'tiles/bigshort.bin', method: 8, data: zlib.deflateRawSync(big), size: 4 * 1024 * 1024, crc: crc32(big) };
      for (const [label, e] of [['big-bomb', bigBomb], ['big-crc', bigCrc], ['big-short', bigShort]]) {
        const p = await writeZip('c-' + label, [e]);
        const a = await openZipArchive(p, 'Map package');
        try {
          const root = await fresh('c-' + label + '-out');
          let maxSeen = 0;
          await assert.rejects(a.extractEntry(a.entries[0], root, (soFar) => { maxSeen = Math.max(maxSeen, soFar); }), kindOf('corrupt'), '(c) ' + label);
          assert.ok(maxSeen <= e.size, '(c) ' + label + ': 宣言を超えた byte は渡されない（最大 ' + maxSeen + '）');
          assert.deepEqual(await filesUnder(root), [], '(c) ' + label + ' の書きかけは残らない');
        } finally { await a.close(); }
      }
      // 壊れた deflate（zlib の例外。classifyZipReadError が壊れた ZIP と判定する）
      const broken = { name: 'tiles/z.bin', method: 8, data: Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]), size: 10, crc: 0 };
      const pz = await writeZip('c-zlib', [broken]);
      const az = await openZipArchive(pz, 'Map package');
      try {
        const err = await az.readBuffer(az.entries[0], 100).catch((e) => e);
        assert.ok(guard.classifyZipReadError(err)?.kind === 'corrupt', '(c) 壊れた deflate は corrupt と判定される: ' + err);
      } finally { await az.close(); }
      console.log('ok (c): 宣言を超える・足りない・CRC 違い・壊れた deflate は、宣言を超えた byte を渡さず corrupt で止まり、書きかけは残らない');
    }

    // ---- (d) 壊れた ZIP ----
    {
      const good = stored('a.txt', Buffer.from('hello'));
      const cases = {
        'unsupported-method': [{ ...stored('a.bin', Buffer.from('xx')), method: 12 }],
        encrypted: [{ ...stored('a.bin', Buffer.from('xx')), flags: 0x0801 }],
      };
      for (const [label, entries] of Object.entries(cases)) {
        const p = await writeZip('d-' + label, entries);
        const a = await openZipArchive(p, 'Map package');
        try {
          await assert.rejects(a.readBuffer(a.entries[0], 100), kindOf('corrupt'), '(d) ' + label);
          const root = await fresh('d-' + label + '-out');
          await assert.rejects(a.extractEntry(a.entries[0], root), kindOf('corrupt'), '(d) 展開 ' + label);
          assert.equal(await exists(nodePath.join(root, entries[0].name)), false, '(d) ' + label + ' の書きかけは残らない');
        } finally { await a.close(); }
      }
      // 局所ヘッダの位置が ZIP の外・巨大（2^60）: 開く時に corrupt（fs.read に大きすぎる位置を渡さない）。fd は残らず、閉じも速い
      // 開いている fd の数。/dev/fd は Linux と macOS の両方にある（Windows には無いので数えない）
      const fdCount = () => (process.platform === 'win32' ? 0 : fs.readdirSync('/dev/fd').length);
      for (const [label, offset] of [['outside', 100000], ['2^60', 2 ** 60]]) {
        const pOff = await writeZip('d-offset-' + label, [{ ...good, offsetOverride: offset }]);
        const before = fdCount();
        for (let round = 0; round < 3; round++) {
          await assert.rejects(openZipArchive(pOff, 'Map package'), kindOf('corrupt'), '(d) 局所ヘッダの位置 ' + label);
        }
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(fdCount(), before, '(d) 局所ヘッダの位置 ' + label + ' で fd が残らない');
      }
      // 中央ディレクトリが宣言の大きさより長い（宣言を偽って先まで読ませる）
      const long = 'x'.repeat(100);
      const e1 = stored(long + '1', Buffer.from('1')), e2 = stored(long + '2', Buffer.from('2'));
      const honest = buildZip([e1, e2]);
      const claim = 46 * 2 + 20;
      const p1 = await writeZip('d-cd-long', [e1, e2], { cdSize: claim });
      await assert.rejects(openZipArchive(p1, 'Map package'), kindOf('corrupt'), '(d) 中央ディレクトリが宣言より長い');
      assert.ok(honest.length > 0);
      // 件数の不一致（EOCD の「このディスクの件数」と「総数」が違う）
      const p2 = await writeZip('d-count', [e1, e2], { count: 1, countOnDisk: 2 });
      await assert.rejects(openZipArchive(p2, 'Map package'), kindOf('corrupt'), '(d) 件数の不一致');
      // 末尾に余計な byte（EOCD のコメントの長さと一致しない）
      const p3 = await writeZip('d-trailing', [good], { trailing: 10 });
      await assert.rejects(openZipArchive(p3, 'Map package'), (e) => e instanceof guard.ZipImportError, '(d) 末尾に余計な byte');
      // 切れた ZIP・EOCD が無い
      const whole = buildZip([good]);
      const pCut = nodePath.join(await fresh('d-cut'), 'cut.zip');
      await fsp.writeFile(pCut, whole.subarray(0, whole.length - 30));
      await assert.rejects(openZipArchive(pCut, 'Map package'), kindOf('corrupt'), '(d) 切れた ZIP');
      const pNone = nodePath.join(await fresh('d-none'), 'none.zip');
      await fsp.writeFile(pNone, Buffer.from('this is not a zip file at all, just some text'));
      await assert.rejects(openZipArchive(pNone, 'Map package'), kindOf('corrupt'), '(d) ZIP ではないファイル');
      // 無いファイルは壊れた ZIP ではない（ENOENT のまま）
      await assert.rejects(openZipArchive(nodePath.join(work, 'missing.zip'), 'Map package'), (e) => !(e instanceof guard.ZipImportError) && e.code === 'ENOENT', '(d) ファイルが無い');
      // 空の ZIP（件数 0）
      const pEmpty = await writeZip('d-empty', []);
      const ae = await openZipArchive(pEmpty, 'Map package');
      assert.equal(ae.entries.length, 0);
      await ae.close();
      console.log('ok (d): 未対応の方式・暗号化・範囲外・中央ディレクトリが宣言より長い・件数の不一致・切れた・ZIP ではない・空の ZIP');
    }

    // ---- (e) 中断（フックが投げた値がそのまま届く） ----
    {
      const raw = Buffer.alloc(3 * 1024 * 1024, 0x64);
      const p = await writeZip('e', [stored('tiles/big.bin', raw)]);
      const a = await openZipArchive(p, 'Map package');
      try {
        const root = await fresh('e-out');
        const SENTINEL = 'Interrupted';
        let calls = 0;
        const err = await a.extractEntry(a.entries[0], root, () => { if (++calls >= 2) throw SENTINEL; }).catch((e) => e);
        assert.equal(err, SENTINEL, '(e) 投げた値のまま届く');
        assert.deepEqual(await filesUnder(root), [], '(e) 中断した entry の書きかけは残らない');
        const objectErr = { code: 'custom' };
        assert.equal(await a.readBuffer(a.entries[0], 4 << 20, () => { throw objectErr; }).catch((e) => e), objectErr);
      } finally { await a.close(); }
      // 小さな entry（メモリへ読み切ってから書く）でも同じ
      const ps = await writeZip('e-small', [stored('tiles/small.bin', Buffer.from('small'))]);
      const as = await openZipArchive(ps, 'Map package');
      try {
        const root = await fresh('e-small-out');
        assert.equal(await as.extractEntry(as.entries[0], root, () => { throw 'Interrupted'; }).catch((e) => e), 'Interrupted');
        assert.deepEqual(await filesUnder(root), [], '(e) 小さな entry の中断でも何も書かない');
      } finally { await as.close(); }
      console.log('ok (e): 中断は投げた値のまま届き、書きかけは残らない');
    }

    // ---- (f) 名前の防壁・上書きの拒否 ----
    {
      const p = await writeZip('f', [stored('../escape.txt', Buffer.from('x')), stored('ok.txt', Buffer.from('ok'))]);
      const a = await openZipArchive(p, 'Map package');
      try {
        const root = await fresh('f-out');
        await assert.rejects(a.extractEntry(a.entries[0], nodePath.join(root, 'inner')), /^Error: Unsafe archive entry: /, '(f) root の外へ出る名前');
        assert.equal(await exists(nodePath.join(root, 'escape.txt')), false);
        await a.extractEntry(a.entries[1], root);
        await assert.rejects(a.extractEntry(a.entries[1], root), (e) => e.code === 'EEXIST', '(f) 既にあるファイルへは書かない');
        assert.equal(await fsp.readFile(nodePath.join(root, 'ok.txt'), 'utf8'), 'ok', '(f) 既にあったファイルは消えない');
        // 名前そのものを返す（検査は呼び出し側の assertSafeArchiveEntries）。symlink の印は属性から読む
      } finally { await a.close(); }
      const link = stored('link', Buffer.from('target'), { attr: (0o120777 << 16) >>> 0 });
      const pl = await writeZip('f-link', [link]);
      const al = await openZipArchive(pl, 'Map package');
      try { assert.equal(al.entries[0].isSymlink, true); assert.equal(al.entries[0].isDirectory, false); } finally { await al.close(); }
      const pd = await writeZip('f-dir', [stored('d/', Buffer.alloc(0))]);
      const ad = await openZipArchive(pd, 'Map package');
      try {
        assert.equal(ad.entries[0].isDirectory, true);
        const root = await fresh('f-dir-out');
        await ad.extractAll(root);
        assert.ok((await fsp.stat(nodePath.join(root, 'd'))).isDirectory(), '(f) ディレクトリ entry はディレクトリを作る');
      } finally { await ad.close(); }
      console.log('ok (f): root の外へ出る名前・既にあるファイルへの上書きは拒む。symlink・ディレクトリの印を読む');
    }

    // ---- (g) ストリーミング（記憶域が entry の大きさに比例しない） ----
    {
      const SIZE = 384 * 1024 * 1024;
      const dir = await fresh('g');
      const file = nodePath.join(dir, 'big.zip');
      const e = { name: 'tiles/big.bin', method: 0, size: SIZE, compressedSize: SIZE, crc: 0, data: Buffer.alloc(0) };
      // 中身は 0 の列（疎）。CRC は 0 の列のものを先に計算する
      let crc = 0;
      const zeros = Buffer.alloc(1024 * 1024);
      for (let i = 0; i < SIZE / zeros.length; i++) crc = zlib.crc32(zeros, crc);
      e.crc = crc >>> 0;
      const lh = localHeader(e, { size: SIZE, compressed: SIZE });
      const cd = centralHeader(e, { size: SIZE, compressed: SIZE }, 0);
      const fh = await fsp.open(file, 'w');
      try {
        await fh.write(lh, 0, lh.length, 0);
        const cdOffset = lh.length + SIZE;
        await fh.write(cd, 0, cd.length, cdOffset);
        const end = endRecords({ count: 1, cdSize: cd.length, cdOffset });
        await fh.write(end, 0, end.length, cdOffset + cd.length);
      } finally { await fh.close(); }
      if (global.gc) global.gc();
      const a = await openZipArchive(file, 'Map package');
      let peak = 0;
      const base = process.memoryUsage().rss;
      const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss - base); }, 5);
      try {
        const root = await fresh('g-out');
        await a.extractAll(root);
        assert.equal((await fsp.stat(nodePath.join(root, 'tiles/big.bin'))).size, SIZE);
        await fsp.rm(root, { recursive: true, force: true });
      } finally { clearInterval(timer); await a.close(); }
      assert.ok(peak < SIZE / 3, '(g) RSS の増加 ' + (peak / 1048576).toFixed(0) + ' MiB が entry の大きさ ' + SIZE / 1048576 + ' MiB の 1/3 未満');
      console.log('ok (g): ' + SIZE / 1048576 + ' MiB の entry を展開しても RSS の増加は最大 ' + (peak / 1048576).toFixed(0) + ' MiB');
    }

    // ---- (h) 小さな entry が多い ZIP（同期で書く経路）。名前・内容・更新時刻・既存への上書きの拒否 ----
    {
      const entries = [];
      for (let i = 0; i < 2000; i++) entries.push(stored('tiles/m/' + (i % 50) + '/' + Math.floor(i / 50) + '.bin', Buffer.from('tile ' + i)));
      entries.push(deflated('maps/m.json', Buffer.from(JSON.stringify({ k: 'あ'.repeat(3000) }))));
      const p = await writeZip('h', entries);
      const a = await openZipArchive(p, 'Map package');
      try {
        assert.equal(a.entries.length, 2001);
        const root = await fresh('h-out');
        const startedAt = Date.now();
        await a.extractAll(root);
        for (const i of [0, 1, 777, 1999]) {
          assert.equal(await fsp.readFile(nodePath.join(root, 'tiles/m/' + (i % 50) + '/' + Math.floor(i / 50) + '.bin'), 'utf8'), 'tile ' + i);
        }
        assert.equal(JSON.parse(await fsp.readFile(nodePath.join(root, 'maps/m.json'), 'utf8')).k.length, 3000);
        assert.equal((await filesUnder(root)).length, 2001);
        await assert.rejects(a.extractEntry(a.entries[5], root), (e) => e.code === 'EEXIST', '(h) 小さな entry も既にあるファイルへは書かない');
        assert.equal(await fsp.readFile(nodePath.join(root, 'tiles/m/5/0.bin'), 'utf8'), 'tile 5', '(h) 既にあったファイルは消えない');
        console.log('ok (h): 小さな entry 2,001 件を展開できる（' + (Date.now() - startedAt) + ' ms）。既にあるファイルへは書かない');
      } finally { await a.close(); }
    }

    // ---- (i) 小さな entry を局所ヘッダと中身 1 回の読み取りで読む経路（readSmall）----
    {
      const raw = Buffer.from('tile data '.repeat(300));
      const entries = [
        stored('t/stored.bin', raw),
        deflated('t/deflated.bin', raw),
        { ...stored('t/dd-stored.bin', raw), flags: 0x0808 },
        { ...deflated('t/dd-deflated.bin', raw), flags: 0x0808 },
        { ...stored('t/extra.bin', raw), localExtra: Buffer.alloc(300, 1) },
        { ...deflated('t/extra-deflated.bin', raw), localExtra: Buffer.alloc(300, 2) },
        stored('t/empty.bin', Buffer.alloc(0)),
        deflated('t/empty-deflated.bin', Buffer.alloc(0)),
      ];
      const p = await writeZip('i-ok', entries);
      const a = await openZipArchive(p, 'Map package');
      try {
        const root = await fresh('i-out');
        let hooked = 0;
        await a.extractAll(root, (_soFar, chunk) => { hooked += chunk; });
        for (const e of entries) {
          const want = e.name.includes('empty') ? Buffer.alloc(0) : raw;
          assert.deepEqual(await fsp.readFile(nodePath.join(root, e.name)), want, '(i) ' + e.name);
          assert.deepEqual(await a.readBuffer(a.entries.find((x) => x.name === e.name), 1 << 20), want, '(i) readBuffer ' + e.name);
        }
        assert.equal(hooked, raw.length * 6, '(i) フックに渡る byte 数の合計は展開した大きさと同じ');
      } finally { await a.close(); }

      // 局所ヘッダは信用しない: 名前・追加欄の長さが範囲を超える・署名が違う・中身が ZIP の外へはみ出す宣言は corrupt
      const lying = {
        'name-length': { ...stored('t/a.bin', raw), localNameLength: 65535 },
        'extra-length': { ...stored('t/a.bin', raw), localExtraLength: 65535 },
        signature: { ...stored('t/a.bin', raw), localSignature: 0x12345678 },
        overflow: { ...stored('t/a.bin', Buffer.from('short')), size: 5000, compressedSize: 5000, crc: 0 },
      };
      for (const [label, e] of Object.entries(lying)) {
        const pl = await writeZip('i-' + label, [e]);
        const al = await openZipArchive(pl, 'Map package');
        try {
          const root = await fresh('i-' + label + '-out');
          await assert.rejects(al.extractEntry(al.entries[0], root), kindOf('corrupt'), '(i) ' + label);
          assert.deepEqual(await filesUnder(root), [], '(i) ' + label + ': 何も書かない');
        } finally { await al.close(); }
      }
      // 宣言を偽った圧縮爆弾（小さな宣言・大きく膨らむ圧縮データ）: 展開後は宣言を超えられない（maxOutputLength）。
      // 圧縮後が 2 MiB を超える宣言（偽りの宣言）は、ストリームの経路へ回って同じく止まる
      const inflated = Buffer.alloc(1024 * 1024, 0x61);
      const small = { name: 't/bomb.bin', method: 8, data: zlib.deflateRawSync(inflated), size: 10, crc: crc32(inflated.subarray(0, 10)) };
      const hugeCompressed = zlib.deflateRawSync(randomBytes(3 * 1024 * 1024));
      const bigDeclared = { name: 't/bomb2.bin', method: 8, data: hugeCompressed, size: 100, crc: 0 };
      for (const [label, e] of [['small-declared', small], ['compressed-over-2MiB', bigDeclared]]) {
        const pb = await writeZip('i-' + label, [e]);
        const ab = await openZipArchive(pb, 'Map package');
        try {
          const root = await fresh('i-' + label + '-out');
          await assert.rejects(ab.extractEntry(ab.entries[0], root), (err) => guard.classifyZipReadError(err)?.kind === 'corrupt', '(i) ' + label);
          assert.deepEqual(await filesUnder(root), [], '(i) ' + label + ': 何も書かない');
        } finally { await ab.close(); }
      }

      // 同時に展開しても、1 つの失敗で止まり、最初の失敗がそのまま届く。中断の値も同じ
      const many = [];
      for (let i = 0; i < 60; i++) many.push(i === 30 ? stored('m/' + i + '.bin', Buffer.from('bad'), { crc: 1 }) : stored('m/' + i + '.bin', Buffer.from('ok ' + i)));
      const pm = await writeZip('i-many', many);
      const am = await openZipArchive(pm, 'Map package');
      try {
        await assert.rejects(am.extractAll(await fresh('i-many-out')), kindOf('corrupt'), '(i) 失敗は最初の 1 つが届く');
        const seen = [];
        const e2 = await am.extractEntries(am.entries.filter((e) => e.name !== 'm/30.bin'), await fresh('i-many2-out'), { onEntry: (e) => seen.push(e.name) }).then(() => null, (e) => e);
        assert.equal(e2, null);
        assert.equal(seen.length, 59, '(i) onEntry は展開が済んだ entry ごとに呼ばれる');
        assert.equal(await am.extractEntries(am.entries.slice(0, 20), await fresh('i-many3-out'), { hook: () => { throw 'Interrupted'; } }).catch((e) => e), 'Interrupted');
      } finally { await am.close(); }
      console.log('ok (i): 小さな entry を 1 回の読み取りで読む（data descriptor・無圧縮・追加欄が長い・空・局所ヘッダの偽り・小さな宣言の圧縮爆弾・同時展開の失敗と中断）');
    }

    console.log(${JSON.stringify(MARKER)});
    process.exit(0);
  `);

  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      emptyOutDir: true, outDir, ssr: entryFile, target: 'node22',
      rollupOptions: {
        output: { entryFileNames: 'entry.mjs', format: 'es' },
      },
    },
  });

  let stdout;
  try {
    ({ stdout } = await execFileAsync(process.execPath, ['--max-old-space-size=2048', bundled], {
      cwd: projectRoot, timeout: 300000, maxBuffer: 1024 * 1024 * 16,
    }));
  } catch (e) {
    if (e && e.stdout) process.stdout.write(e.stdout);
    if (e && e.stderr) process.stderr.write(String(e.stderr).slice(-4000));
    throw e;
  }
  process.stdout.write(stdout);
  if (!stdout.includes(MARKER)) {
    throw new Error('zip streaming read smoke: 成功マーカーが出力されていない（子プロセスが途中終了した可能性）');
  }
  console.log(MARKER);
} finally {
  await rm(workDir, { recursive: true, force: true });
}
