// 地図原本の原寸デコードの高速化（@jsquash/jpeg への差し替え）の番人
//
// 検証対象は `electron/utils/decodeOriginalImage.ts` の受け口である。
// 従来の Jimp（jpeg-js・純 JavaScript）は大きな JPEG の復号に数分かかる。
// JPEG の復号だけを @jsquash/jpeg（MozJPEG の WASM）へ預け、タイル切り出し以降
// （cropRegionBitmap → resize → write）は変えない。
//
// 【出力の差】復号結果は従来（jpeg-js）とバイト単位では一致しない。その上限が**増えないこと**を
// 本 smoke が毎回測って番人になる（上限は決定的で、実行機に依存しない）:
//   - クロマを間引いていない JPEG（4:4:4）: 逆 DCT と色変換の丸めの差だけ
//       実物の地図のスキャン（tests/fixtures の原本）: 最大 1
//       合成の地図風（紙の濃淡 + 罫線 + 粒子）: 最大 2
//       合成の擬似乱数（差が出やすい悪条件）: 最大 3
//       タイル出力（再デコードした画素）: 最大 4
//   - クロマを間引いた JPEG（4:2:0）: クロマの引き伸ばし方の差が加わる
//       （jpeg-js は最も近い 1 点の複写、libjpeg は標準の補間）。色の境目で大きく出るので、
//       最大と平均の上限に加えて、**原画との近さ（PSNR）が従来を下回らない**ことを見る。
// また、EXIF orientation（1〜8）の向きは従来と一致する（Jimp は読み込み時に適用する。
// @jsquash/jpeg は preserveOrientation: true で同じ向きになる）。
//
// 構成:
//   Part 1  等価性の上限（AC-F1 / AC-F2 / AC-F3 / AC-F9）
//           実寸 RGBA の差の上限を、実物のスキャン・地図風・擬似乱数（いずれも 4:4:4）と、
//           色つきの地図風の 4:2:0 で測る。
//   Part 2  EXIF の向き（AC-F4）
//           orientation 1〜8 で寸法と画素が従来経路に一致すること。
//   Part 3  性能の A/B（AC-P1）
//           同一プロセス・同一入力で受け口（高速）と jpeg-js（従来）を回す A/B。
//           過去の別マシンの記録と比較しない。
//   Part 4  フォールバックと PNG（AC-F5 / AC-F6 / AC-F8）
//           高速経路が失敗したら jpeg-js へ落ちて**バイト単位で**従来と同じ結果になること。
//           PNG は高速経路を通らず従来どおり Jimp で、こちらもバイト単位で一致すること。
//           壊れた JPEG（末尾が切れている・途中が欠けている）は従来どおり失敗し、
//           失敗の文言も変わらないこと（libjpeg は欠けた所を埋めて成功させるので、
//           警告が出たら結果を捨てて jpeg-js に判定を委ねる）。
//   Part 5  タイル出力の差（AC-F7）
//           実 imageCutter を高速経路とフォールバックの両方で回し、タイル群の再デコード
//           画素の差が上限内であること（タイルのファイル自体はバイト一致しない）。
//
// 一時ディレクトリ: `.tmp-smoke/` 配下を makeSmokeScratch で作り、プロセス終了時に消す
// （残して調べる場合は KEEP_SMOKE_TMP=1）。
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const scratchRoot = path.join(projectRoot, '.tmp-smoke');
await mkdir(scratchRoot, { recursive: true });
const workDir = await makeSmokeScratch('import-decode-fast-');
const entryFile = path.join(workDir, 'import-decode-fast-smoke.ts');
const electronStubFile = path.join(workDir, 'electron-stub.ts');
const electronStoreStubFile = path.join(workDir, 'electron-store-stub.ts');
const outDir = path.join(workDir, 'dist');
const bundledFile = path.join(outDir, 'import-decode-fast-smoke.mjs');

const dataDir = path.join(workDir, 'data');
await mkdir(dataDir, { recursive: true });

// 他の smoke と同じサンドボックス方式（tile-cut-clone-reduction-smoke.mjs）
await writeFile(
  electronStubFile,
  `
    const handlers = new Map();
    export const __handlers = handlers;
    globalThis.__nextImagePath = null;
    export const app = {
      getPath(name) {
        if (name === 'documents') return ${JSON.stringify(path.join(workDir, 'documents'))};
        if (name === 'temp') return ${JSON.stringify(path.join(workDir, 'temp'))};
        return ${JSON.stringify(workDir)};
      },
      getName() { return 'MaplatEditorSmoke'; },
    };
    export const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) };
    export const dialog = {
      async showOpenDialog() {
        const p = globalThis.__nextImagePath;
        if (!p) return { canceled: true, filePaths: [] };
        return { canceled: false, filePaths: [p] };
      },
    };
    export const BrowserWindow = class {};
    export const session = { defaultSession: { webRequest: { onBeforeRequest: () => {} } } };
  `,
);
await writeFile(
  electronStoreStubFile,
  `
    export default class Store {
      constructor(options = {}) { this.store = { ...(options.defaults || {}) }; }
      get(key) { return this.store[key]; }
      set(key, value) { this.store[key] = value; }
      has(key) { return Object.prototype.hasOwnProperty.call(this.store, key); }
    }
  `,
);

// 合成フィクスチャの決定的な描き方（本ファイルだけが知る）。実データは置かない
const entrySource = `
    import fs from 'node:fs/promises';
    import nodeFs from 'node:fs';
    import nodePath from 'node:path';
    import crypto from 'node:crypto';
    import assert from 'node:assert/strict';
    import { Jimp } from 'jimp';

    const workDir = ${JSON.stringify(workDir)};
    const dataDir = ${JSON.stringify(dataDir)};
    const projectRoot = ${JSON.stringify(projectRoot)};

    const { default: SettingsService } = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/SettingsService.ts'))});
    SettingsService.set('saveFolder', dataDir);
    SettingsService.set('lang', 'ja');

    const { originalImageDecode, isJpegBuffer } = await import(${JSON.stringify(path.join(projectRoot, 'electron/utils/decodeOriginalImage.ts'))});
    const mapUpload = await import(${JSON.stringify(path.join(projectRoot, 'electron/services/MapUploadService.ts'))});
    const { imageCutter } = mapUpload;

    const failures = [];
    function ok(label, fn) {
      try { fn(); console.log('OK   ' + label); }
      catch (e) { failures.push(label); console.log('NG   ' + label + ' :: ' + (e && e.message)); }
    }
    async function okAsync(label, fn) {
      try { await fn(); console.log('OK   ' + label); }
      catch (e) { failures.push(label); console.log('NG   ' + label + ' :: ' + (e && e.message)); }
    }
    const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

    // 4:2:0 の上限（AC-F9）。観測値に少しの余裕を足した値
    const CEIL_420_MAX = 50;
    const CEIL_420_MEAN = 1.8;

    const JPEG_OPTS = { 'image/jpeg': { maxMemoryUsageInMB: 8192, maxResolutionInMP: 800 } };

    function maxAbsDiff(a, b) {
      assert.equal(a.length, b.length, '画素バッファの長さが違う: ' + a.length + ' vs ' + b.length);
      let maxAbs = 0, diffCh = 0;
      for (let i = 0; i < a.length; i++) {
        const d = Math.abs(a[i] - b[i]);
        if (d) diffCh++;
        if (d > maxAbs) maxAbs = d;
      }
      return { maxAbs, diffChPct: +(100 * diffCh / a.length).toFixed(3) };
    }

    // 決定的擬似乱数（tile-cut-clone-reduction-smoke と同じ LCG）
    function fillPseudoRandom(bitmap, seed) {
      let s = seed >>> 0;
      const d = bitmap.data;
      for (let i = 0; i < d.length; i++) {
        s = (s * 1664525 + 1013904223) >>> 0;
        d[i] = (s >>> 24) & 0xff;
      }
    }

    // 地図風（紙の濃淡 + 罫線 + 粒子）。実写スキャンに近い描き方
    function fillMapLike(bitmap, seed) {
      let s = seed >>> 0;
      const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s >>> 24) & 0xff; };
      const { width: w, height: h, data: d } = bitmap;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const base = 200 + ((x * 3 + y * 5) % 23);
          const line = x % 37 < 2 || y % 53 < 2 ? -70 : 0;
          const grain = (rnd() % 7) - 3;
          const v = Math.max(0, Math.min(255, base + line + grain));
          d[i] = v; d[i + 1] = v - 6; d[i + 2] = v - 18; d[i + 3] = 255;
        }
      }
    }

    // 色つきの地図風（紙の色 + 色の面 + 赤・青・黒の線 + 粒子）。色の境目を多く含む
    function fillColorMapLike(bitmap, seed) {
      let s = seed >>> 0;
      const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s >>> 24) & 0xff; };
      const { width: w, height: h, data: d } = bitmap;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          let r = 228, g = 214, b = 180;                                          // 紙
          const cell = (Math.floor(x / 80) + Math.floor(y / 60) * 3) % 5;
          if (cell === 1) { r = 170; g = 200; b = 150; }                          // 緑の面
          else if (cell === 2) { r = 150; g = 190; b = 220; }                     // 水色の面
          else if (cell === 3) { r = 235; g = 190; b = 170; }                     // 桃色の面
          if ((x + y) % 97 < 3) { r = 190; g = 40; b = 40; }                      // 赤い線
          if ((x * 2 + h - y) % 131 < 3) { r = 40; g = 60; b = 170; }             // 青い線
          if (x % 80 < 2 || y % 60 < 2) { r = 50; g = 45; b = 40; }               // 黒い罫線
          const grain = (rnd() % 7) - 3;
          d[i] = Math.max(0, Math.min(255, r + grain));
          d[i + 1] = Math.max(0, Math.min(255, g + grain));
          d[i + 2] = Math.max(0, Math.min(255, b + grain));
          d[i + 3] = 255;
        }
      }
    }

    /** JPEG に EXIF orientation（tag 274）を足す。基準バッファは SOI の直後へ差し込む */
    function withExifOrientation(jpeg, orientation) {
      assert.equal(jpeg[0], 0xff);
      assert.equal(jpeg[1], 0xd8);
      // APP1: Exif\\0\\0 + TIFF(II) + IFD0 に tag 0x0112 (SHORT) 1 件
      const tiff = Buffer.alloc(8 + 2 + 12 + 4);
      tiff.write('II', 0, 'latin1');
      tiff.writeUInt16LE(42, 2);
      tiff.writeUInt32LE(8, 4);          // IFD0 offset
      tiff.writeUInt16LE(1, 8);          // entry 数
      tiff.writeUInt16LE(0x0112, 10);    // tag: Orientation
      tiff.writeUInt16LE(3, 12);         // type: SHORT
      tiff.writeUInt32LE(1, 14);         // count
      tiff.writeUInt16LE(orientation, 18);
      tiff.writeUInt16LE(0, 20);
      tiff.writeUInt32LE(0, 22);         // next IFD なし
      const payload = Buffer.concat([Buffer.from('Exif\\0\\0', 'latin1'), tiff]);
      const seg = Buffer.alloc(4 + payload.length);
      seg[0] = 0xff; seg[1] = 0xe1;
      seg.writeUInt16BE(payload.length + 2, 2);
      payload.copy(seg, 4);
      return Buffer.concat([jpeg.subarray(0, 2), seg, jpeg.subarray(2)]);
    }

    /** タイルを再デコードして画素差を返す（タイルのファイル自体は一致しない） */
    async function tilePixelDiff(aFile, bFile) {
      const a = await Jimp.fromBuffer(await fs.readFile(aFile));
      const b = await Jimp.fromBuffer(await fs.readFile(bFile));
      if (a.width !== b.width || a.height !== b.height) return { err: '寸法が違う' };
      return maxAbsDiff(a.bitmap.data, b.bitmap.data);
    }

    // ============================================================
    // Part 1: 復号の等価性の上限（AC-F1 / AC-F2 / AC-F3）
    // ============================================================
    {
      // 実写スキャン（リポジトリのテスト用実測原本）
      const realScan = await fs.readFile(nodePath.join(projectRoot, 'tests/fixtures/migration-pipeline/originals/takabatake_kozu1.jpg'));
      // 合成の地図風
      const maplikeImg = new Jimp({ width: 1024, height: 768 });
      fillMapLike(maplikeImg.bitmap, 424242);
      const maplikeFile = nodePath.join(workDir, 'maplike.jpg');
      await maplikeImg.write(maplikeFile);
      const maplike = await fs.readFile(maplikeFile);
      // 合成の擬似乱数（悪条件。等価性の検出力が高い）
      const noiseImg = new Jimp({ width: 137, height: 91 });
      fillPseudoRandom(noiseImg.bitmap, 20260809);
      const noiseFile = nodePath.join(workDir, 'noise.jpg');
      await noiseImg.write(noiseFile);
      const noise = await fs.readFile(noiseFile);

      for (const [label, buf, ceiling] of [
        ['AC-F1 実写スキャンの復号差が 1 LSB 以内', realScan, 1],
        ['AC-F2 地図風の復号差が 2 LSB 以内', maplike, 2],
        ['AC-F3 擬似乱数の復号差が 3 LSB 以内', noise, 3],
      ]) {
        await okAsync(label, async () => {
          const ref = await originalImageDecode.decodeWithJimp(buf, JPEG_OPTS);
          const fast = await originalImageDecode.decodeJpegFast(buf);
          assert.equal(fast.width, ref.width, '幅が違う');
          assert.equal(fast.height, ref.height, '高さが違う');
          const r = maxAbsDiff(ref.bitmap.data, fast.data);
          console.log('    観測: maxAbs=' + r.maxAbs + ' 差があるチャネル ' + r.diffChPct + '%（上限 ' + ceiling + '）');
          assert.ok(r.maxAbs <= ceiling, 'maxAbs ' + r.maxAbs + ' > ' + ceiling);
        });
      }
    }

    // ------------------------------------------------------------
    // Part 1（続き）: クロマを間引いた JPEG（4:2:0）（AC-F9）
    //
    // Jimp（jpeg-js）の書き出しは 4:4:4 だけなので、4:2:0 は @jsquash/jpeg の符号化器で作る
    // （試験の入力を作るためだけに使う。製品の経路は符号化器を呼ばない）。
    // ------------------------------------------------------------
    {
      const W = 640, H = 480;
      const src = new Jimp({ width: W, height: H });
      fillColorMapLike(src.bitmap, 9191);
      const { init: initEnc, default: encodeJpeg } = await import('@jsquash/jpeg/encode.js');
      await initEnc(await WebAssembly.compile(await fs.readFile(
        nodePath.join(projectRoot, 'node_modules/@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm'))));
      const encoded = Buffer.from(await encodeJpeg(
        { data: new Uint8ClampedArray(src.bitmap.data), width: W, height: H },
        { quality: 85, progressive: false, auto_subsample: false, chroma_subsample: 2 },
      ));
      const psnr = (a, b) => {
        let se = 0, n = 0;
        for (let i = 0; i < a.length; i++) { if ((i & 3) === 3) continue; const d = a[i] - b[i]; se += d * d; n++; }
        return 10 * Math.log10(255 * 255 / (se / n));
      };
      await okAsync('AC-F9 4:2:0 の復号差が上限内で、原画との近さが従来を下回らない', async () => {
        // 前提: 入力が本当に 4:2:0（SOF0 の輝度の標本化が 2x2）
        const sof = encoded.indexOf(Buffer.from([0xff, 0xc0]));
        assert.ok(sof > 0, '前提: SOF0 がある');
        assert.equal(encoded[sof + 11], 0x22, '前提: 輝度の標本化が 2x2（4:2:0）');
        const ref = await originalImageDecode.decodeWithJimp(encoded, JPEG_OPTS);
        const fast = await originalImageDecode.decodeJpegFast(encoded);
        assert.equal(fast.width, ref.width);
        assert.equal(fast.height, ref.height);
        const r = maxAbsDiff(ref.bitmap.data, fast.data);
        let sum = 0;
        for (let i = 0; i < fast.data.length; i++) sum += Math.abs(ref.bitmap.data[i] - fast.data[i]);
        const mean = sum / fast.data.length;
        const psnrRef = psnr(ref.bitmap.data, src.bitmap.data);
        const psnrFast = psnr(fast.data, src.bitmap.data);
        console.log('    観測: maxAbs=' + r.maxAbs + ' 平均 ' + mean.toFixed(3) + ' 差があるチャネル ' + r.diffChPct + '%'
          + ' / 原画との PSNR 従来 ' + psnrRef.toFixed(2) + ' dB・高速 ' + psnrFast.toFixed(2) + ' dB');
        assert.ok(r.maxAbs <= CEIL_420_MAX, 'maxAbs ' + r.maxAbs + ' > ' + CEIL_420_MAX);
        assert.ok(mean <= CEIL_420_MEAN, '平均 ' + mean.toFixed(3) + ' > ' + CEIL_420_MEAN);
        assert.ok(psnrFast >= psnrRef, '原画との PSNR が従来を下回る: ' + psnrFast.toFixed(2) + ' < ' + psnrRef.toFixed(2));
      });
    }

    // ============================================================
    // Part 2: EXIF の向き（AC-F4）
    // ============================================================
    {
      const img = new Jimp({ width: 64, height: 40 });
      fillMapLike(img.bitmap, 8181);
      const baseFile = nodePath.join(workDir, 'exif-base.jpg');
      await img.write(baseFile);
      const base = await fs.readFile(baseFile);
      for (let orientation = 1; orientation <= 8; orientation++) {
        await okAsync('AC-F4 EXIF orientation ' + orientation + ' が従来と同じ向き・同じ画素', async () => {
          const buf = withExifOrientation(base, orientation);
          const ref = await originalImageDecode.decodeWithJimp(buf, JPEG_OPTS);
          const fast = await originalImageDecode.decodeJpegFast(buf);
          assert.equal(fast.width, ref.width, '幅が違う: ' + fast.width + ' vs ' + ref.width);
          assert.equal(fast.height, ref.height, '高さが違う: ' + fast.height + ' vs ' + ref.height);
          const r = maxAbsDiff(ref.bitmap.data, fast.data);
          assert.ok(r.maxAbs <= 2, 'maxAbs ' + r.maxAbs + ' > 2');
        });
      }
    }

    // ============================================================
    // Part 3: 性能の A/B（AC-P1）
    // ============================================================
    {
      const realScan = await fs.readFile(nodePath.join(projectRoot, 'tests/fixtures/migration-pipeline/originals/takabatake_kozu1.jpg'));
      const runs = 3;
      async function medianMs(fn) {
        const ts = [];
        for (let i = 0; i < runs; i++) {
          const t0 = performance.now();
          await fn();
          ts.push(performance.now() - t0);
        }
        ts.sort((a, b) => a - b);
        return ts[(ts.length / 2) | 0];
      }
      await okAsync('AC-P1 高速経路が jpeg-js より速い（同一プロセス A/B）', async () => {
        const fastMs = await medianMs(() => originalImageDecode.decodeJpegFast(realScan));
        const slowMs = await medianMs(() => originalImageDecode.decodeWithJimp(realScan, JPEG_OPTS));
        const ratio = slowMs / fastMs;
        console.log('    観測: 高速 ' + fastMs.toFixed(0) + ' ms / 従来 ' + slowMs.toFixed(0) + ' ms = ' + ratio.toFixed(1) + ' 倍（3 回の中央値）');
        assert.ok(ratio >= 3, 'A/B の比が 3 倍に届かない: ' + ratio.toFixed(2) + ' 倍');
      });
    }

    // ============================================================
    // Part 4: フォールバックと PNG・壊れた JPEG（AC-F5 / AC-F6 / AC-F8）
    // ============================================================
    {
      const maplikeFile = nodePath.join(workDir, 'maplike.jpg');
      const maplike = await fs.readFile(maplikeFile);
      await okAsync('AC-F5 高速経路が失敗したら jpeg-js へ落ち、結果がバイト単位で従来と同じ', async () => {
        const originalFast = originalImageDecode.decodeJpegFast;
        originalImageDecode.decodeJpegFast = async () => { throw new Error('forced fallback'); };
        try {
          const ref = await originalImageDecode.decodeWithJimp(maplike, JPEG_OPTS);
          const viaSeam = await originalImageDecode.decode(maplike, JPEG_OPTS);
          assert.equal(sha256(viaSeam.bitmap.data), sha256(ref.bitmap.data), 'フォールバックの復号結果が従来と不一致');
          assert.equal(viaSeam.width, ref.width);
          assert.equal(viaSeam.height, ref.height);
        } finally {
          originalImageDecode.decodeJpegFast = originalFast;
        }
      });

      await okAsync('AC-F6 PNG は高速経路を通らず従来どおり Jimp（バイト単位で一致）', async () => {
        const pngFile = nodePath.join(workDir, 'seam.png');
        await new Jimp({ width: 300, height: 200, color: 0x2266ccff }).write(pngFile);
        const png = await fs.readFile(pngFile);
        assert.equal(isJpegBuffer(png), false, '前提: PNG は JPEG として判定されない');
        let fastCalled = false;
        const originalFast = originalImageDecode.decodeJpegFast;
        originalImageDecode.decodeJpegFast = async () => { fastCalled = true; throw new Error('must not be called'); };
        try {
          const ref = await originalImageDecode.decodeWithJimp(png, JPEG_OPTS);
          const viaSeam = await originalImageDecode.decode(png, JPEG_OPTS);
          assert.equal(fastCalled, false, 'PNG で高速経路が呼ばれている');
          assert.equal(sha256(viaSeam.bitmap.data), sha256(ref.bitmap.data), 'PNG の復号結果が従来と不一致');
        } finally {
          originalImageDecode.decodeJpegFast = originalFast;
        }
      });

      // 壊れた JPEG は従来どおり失敗する。libjpeg は欠けた所を灰色などで埋めて成功させるので、
      // 警告が出たら速い経路の結果を捨てて jpeg-js の判定に委ねる（失敗の形を変えない）。
      //   切れている: 後ろ 4 割が無い（EOI も無い）
      //   途中が欠けている: 本体の途中の 300 バイトが抜けている（EOI は残る。末尾だけ見ても分からない）
      const good = await fs.readFile(maplikeFile);
      const sos = good.indexOf(Buffer.from([0xff, 0xda]));
      const mid = sos + Math.floor((good.length - sos) / 2);
      for (const [name, broken] of [
        ['切れている', good.subarray(0, Math.floor(good.length * 0.6))],
        ['途中が欠けている', Buffer.concat([good.subarray(0, mid), good.subarray(mid + 300)])],
      ]) {
        await okAsync('AC-F8 壊れた JPEG（' + name + '）は従来どおり失敗し、文言も変わらない', async () => {
          let refErr = null;
          try { await originalImageDecode.decodeWithJimp(broken, JPEG_OPTS); } catch (e) { refErr = e; }
          assert.ok(refErr, '前提: jpeg-js は壊れた JPEG を例外にする');
          let fastErr = null;
          try { await originalImageDecode.decodeJpegFast(broken); } catch (e) { fastErr = e; }
          assert.ok(fastErr, '速い経路は警告を例外にする（黙って成功しない）');
          assert.match(String(fastErr.message), /^JPEG decoder warning: /, '警告による例外である: ' + fastErr.message);
          let seamErr = null;
          try { await originalImageDecode.decode(broken, JPEG_OPTS); } catch (e) { seamErr = e; }
          assert.ok(seamErr, '受け口も従来どおり失敗する（成功してはいけない）');
          assert.equal(String(seamErr && seamErr.message), String(refErr && refErr.message),
            '失敗の文言が従来と違う: ' + String(seamErr && seamErr.message) + ' vs ' + String(refErr && refErr.message));
        });
      }
    }

    // ============================================================
    // Part 5: タイル出力の差（AC-F7）
    //
    // 実 imageCutter を「高速経路」と「フォールバック（jpeg-js）」の両方で回す。
    // タイルのファイルはバイト一致しないので、**再デコードした画素**の差を測る。
    // ============================================================
    {
      const maplikeFile = nodePath.join(workDir, 'maplike.jpg');
      const fakeWin = { webContents: { send: () => {} } };
      const outFast = nodePath.join(workDir, 'tiles-fast');
      const outSlow = nodePath.join(workDir, 'tiles-slow');
      const resultFast = await imageCutter(fakeWin, maplikeFile, outFast);
      const originalFast = originalImageDecode.decodeJpegFast;
      originalImageDecode.decodeJpegFast = async () => { throw new Error('forced fallback'); };
      let resultSlow;
      try {
        resultSlow = await imageCutter(fakeWin, maplikeFile, outSlow);
      } finally {
        originalImageDecode.decodeJpegFast = originalFast;
      }
      await okAsync('AC-F7 タイル出力（再デコード画素）の差が 4 LSB 以内', async () => {
        assert.equal(resultFast.err, undefined, '高速経路の imageCutter が成功する: ' + JSON.stringify(resultFast));
        assert.equal(resultSlow.err, undefined, 'フォールバックの imageCutter が成功する: ' + JSON.stringify(resultSlow));
        assert.equal(resultFast.width, 1024);
        assert.equal(resultFast.height, 768);
        const relTiles = (root) => {
          const out = [];
          const walk = (dir, rel) => {
            for (const e of nodeFs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
              const r = rel ? rel + '/' + e.name : e.name;
              const p = nodePath.join(dir, e.name);
              if (e.isDirectory()) walk(p, r);
              else if (/^\\d+\\/\\d+\\/\\d+\\.jpg$/.test(r)) out.push(r);
            }
          };
          walk(root, '');
          out.sort();
          return out;
        };
        const fastTiles = relTiles(outFast);
        const slowTiles = relTiles(outSlow);
        assert.deepEqual(fastTiles, slowTiles, 'タイルの相対パス集合が一致する');
        assert.ok(fastTiles.length > 0, 'タイルが 1 枚以上ある');
        let worst = 0, worstRel = null, byteSame = 0;
        for (const rel of fastTiles) {
          const a = nodeFs.readFileSync(nodePath.join(outFast, rel));
          const b = nodeFs.readFileSync(nodePath.join(outSlow, rel));
          if (a.equals(b)) { byteSame++; continue; }
          const d = await tilePixelDiff(nodePath.join(outFast, rel), nodePath.join(outSlow, rel));
          assert.equal(d.err, undefined, rel + ': ' + d.err);
          if (d.maxAbs > worst) { worst = d.maxAbs; worstRel = rel; }
        }
        console.log('    観測: タイル ' + fastTiles.length + ' 枚（バイト一致 ' + byteSame + ' 枚）'
          + ' 再デコード画素の最大差 ' + worst + ' LSB（' + worstRel + '）');
        assert.ok(worst <= 4, 'タイルの画素差 ' + worst + ' > 4');
        // 付随物も両側に揃う（original は fs.copy なのでバイト一致のはず）
        for (const name of ['original.jpg', 'thumbnail.jpg', 'thumbnail_512.webp']) {
          assert.ok(nodeFs.existsSync(nodePath.join(outFast, name)), '高速経路の ' + name + ' が実在する');
          assert.ok(nodeFs.existsSync(nodePath.join(outSlow, name)), 'フォールバックの ' + name + ' が実在する');
        }
        assert.equal(sha256(nodeFs.readFileSync(nodePath.join(outFast, 'original.jpg'))),
          sha256(nodeFs.readFileSync(nodePath.join(outSlow, 'original.jpg'))),
          'original.jpg は fs.copy の直コピーなので両側でバイト一致');
      });
    }

    if (failures.length > 0) {
      throw new Error('import-decode-fast smoke: ' + failures.length + ' 件失敗 / ' + failures.join(' / '));
    }
    console.log('import-decode-fast smoke: ALL PASS');
`;
await writeFile(entryFile, entrySource);

await build({
  configFile: false,
  logLevel: 'silent',
  resolve: {
    alias: [
      { find: /^electron$/, replacement: electronStubFile },
      { find: /^electron-store$/, replacement: electronStoreStubFile },
    ],
  },
  build: {
    emptyOutDir: true,
    outDir,
    ssr: entryFile,
    target: 'node22',
    rollupOptions: {
      external: ['@jsquash/jpeg', '@jsquash/webp', 'jimp'],
      output: { entryFileNames: 'import-decode-fast-smoke.mjs', format: 'es' },
    },
  },
});

const { stdout, stderr } = await execFileAsync(process.execPath, [bundledFile], {
  cwd: projectRoot,
  timeout: 600000,
  maxBuffer: 1024 * 1024 * 16,
});
process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
