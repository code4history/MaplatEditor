// @ts-ignore
import { Jimp } from 'jimp';
import { createRequire } from 'node:module';
import fs from 'fs-extra';

/**
 * decodeOriginalImage.ts
 *
 * 地図原本の原寸デコードの**唯一の受け口**。タイル切り出しの入力になる生 RGBA を返す。
 *
 * 【なぜ受け口を切るか】従来の Jimp（jpeg-js / pngjs / utif2、いずれも純 JavaScript）は
 * 大きな JPEG の復号に数分かかり、記憶域も復号結果の数倍を使う。
 * タイル切り出し（cropRegionBitmap）以降は、同じ復号結果からは**出力バイトを 1 バイトも
 * 変えない**ことが前提の経路である。∴ 変えてよいのはデコードだけ、という境界をここに固定する。
 *
 * 【JPEG は @jsquash/jpeg（MozJPEG ＝ libjpeg-turbo 系の WASM）へ】
 * - 速度と記憶域（同じ機械・1 回ずつ・別プロセスでの実測。他の仕事で混んだ機械なので比で読む）:
 *     12 MP    5.3 s → 0.7 s（7.5 倍）   最大常駐  0.59 GB → 0.18 GB
 *     48 MP   20.7 s → 3.4 s（6.1 倍）             2.0 GB  → 0.48 GB
 *    110 MP   50.8 s → 4.7 s（10.8 倍）            4.6 GB  → 0.98 GB
 *    240 MP  300.6 s → 14.3 s（21 倍）             9.7 GB  → 2.0 GB
 *    470 MP  （従来は測っていない） → 52.5 s・3.9 GB
 *   取り込み全体（復号＋タイル切り出し）では 48 MP で 175.8 s → 160.6 s（9% 減）。
 *   残りの大半はタイル切り出しで、ここでは変えていない（FUTURE_PLAN.md の 6.3）
 * - 同梱: WASM のみでネイティブバイナリを持たない。mac / Windows / Linux、x64 / arm64 の
 *   いずれでも追加のビルド無しで動く（`@jsquash/webp` と同じ扱いで、asar の中から読む）
 * - オフライン: wasm は node_modules から読む（実行時に外へ取りに行かない。
 *   thumbnail512Codec.ts と同じ。wasm の初期化に fetch を使わない）
 * - ライセンス: @jsquash/jpeg は Apache-2.0、同梱のコーデックは MozJPEG / libjpeg-turbo
 *   （IJG License・修正 BSD（3 条項）・zlib License。いずれも再配布できる。
 *   許諾文はパッケージの LICENSE と codec/LICENSE.codec.md にあり、配布物にそのまま入る）
 *
 * 【画質】出力は従来（jpeg-js）とバイト単位では一致しない。実物の地図の JPEG で測った差
 * （RGBA の各チャネル、0〜255）:
 * - クロマを間引いていない JPEG（4:4:4）: 最大 1〜4（出力のタイルを復号し直した画素では
 *   最大 8）。差の原因は逆 DCT と色変換の丸め
 * - クロマを間引いた JPEG（4:2:0。写真機・スキャナの既定に多い）: 平均 0.2〜1.3、
 *   99.9% のチャネルが 22 以内、色の境目で最大 65（出力のタイルでも最大 65・平均 1.3）。
 *   差の原因はクロマの引き伸ばし方
 *   （jpeg-js は最も近い 1 点の複写、libjpeg は標準の補間〔fancy upsampling〕）
 * - どちらが元の絵に近いか: 可逆の原画から作った JPEG を両方で復号して原画と比べると、
 *   4:2:0 で PSNR が 0.3〜0.4 dB、4:4:4 で 0.04〜0.1 dB、こちらの経路のほうが高い
 *   （＝従来より劣化しない。ブラウザや一般の画像ソフトが表示する絵と同じ側に寄る）
 * 合成の画像での上限は scripts/import-decode-fast-smoke.mjs が毎回測る。
 *
 * 【EXIF の向き】Jimp は読み込み時に EXIF orientation（1〜8）を適用する（@jimp/core）。
 * @jsquash/jpeg の既定は適用しない（preserveOrientation: false）ため、
 * **preserveOrientation: true** を明示して従来と同じ向きに揃える（8 方向すべてで一致を確認済み）。
 *
 * 【壊れた原本の扱い】libjpeg は壊れた JPEG（末尾が切れている・途中が欠けている・途中が
 * 化けている）を、警告を出しつつ灰色などで埋めて**成功**させる。jpeg-js は同じ入力の
 * 多くを例外にする（Premature end of JPEG file・unexpected marker ほか）。黙って欠けた
 * 画像を取り込まないよう、**libjpeg が警告を 1 つでも出したら、速い経路の結果を捨てて
 * jpeg-js に判定を委ねる**（警告は emscripten の printErr に届く）。∴ 切れた・欠けた原本
 * （libjpeg が警告を出す壊れ方）の成否と失敗の文言は従来と変わらない。壊した JPEG 720 通り
 * （切り詰め・途中の欠落・0x00 / 0xFF の上書き・本体とヘッダのバイト化け、ベースラインと
 * プログレッシブ）で、従来は失敗して今回は成功する場合が 0、その逆も 0 であることを確かめた。
 * **ただし例外がある**: 圧縮データの中身が、たまたま別の有効なハフマン符号の並びに化けた
 * 場合は libjpeg が警告を出さず、jpeg-js だけが `invalid huffman sequence` で失敗する
 * （追加の検証: 圧縮データへの無作為な破損 900 通りのうち 15 通り。従来は失敗・今回は成功で、
 * 逆は 0）。このとき出力は局所的に化けた絵になる。PIL・ブラウザなど libjpeg 系の
 * 一般の画像ソフトも同じく警告なしで開く入力であり、それらと同じ絵になる側に寄る、
 * という扱いにしている（取り込み後の画像を人間が見て確かめる前提）。
 *
 * 【フォールバック】速い経路が例外を投げたとき・警告を出したときは Jimp へ落とす。
 * WASM の記憶域は 2 GB が上限なので、復号結果が約 5.3 億画素を超える JPEG は速い経路が
 * すぐ（0.1 秒以内に）中断し、従来どおり jpeg-js が復号する。JPEG 以外（PNG・TIFF ほか）は
 * 従来どおり Jimp のままである（PNG は @jsquash/png でも最大 1.3 倍と効果が薄く、
 * 16 bit・パレット・インターレース等の周辺の形式を変える割に見合わない）。
 *
 * 【メモリ】wasm のインスタンスはデコードごとに作り、返すときに参照を落とす
 * （@jsquash/jpeg/utils.js の initEmscriptenModule で手動生成）。大きいデコードの
 * wasm ヒープ（最大 2 GB）がプロセスに残り続けないようにするため。
 * 復号結果は wasm のヒープから写した独立した Uint8ClampedArray である。
 */

const requireFromHere = createRequire(import.meta.url);

/** jpeg-js に渡していた上限。フォールバックの Jimp へそのまま渡す */
export interface JpegDecodeLimits {
    maxMemoryUsageInMB: number;
    maxResolutionInMP: number;
}

/** `Jimp.fromBuffer` へ渡す options と同形 */
export interface OriginalImageDecodeOptions {
    'image/jpeg': JpegDecodeLimits;
}

/** 生 RGBA（Jimp の bitmap と同じ形） */
export interface RawBitmap {
    data: Buffer;
    width: number;
    height: number;
}

/** 復号済みの原寸（Jimp インスタンスのうち、タイル切り出しが使う部分の形） */
export interface DecodedOriginalImage {
    bitmap: RawBitmap;
    width: number;
    height: number;
}

type MozJpegModule = {
    decode: (buffer: ArrayBuffer, preserveOrientation: boolean) => {
        data: Uint8ClampedArray;
        width: number;
        height: number;
    };
};

type MozJpegFactory = (options: Record<string, unknown>) => Promise<MozJpegModule> | MozJpegModule;

/** wasm の本体。プロセスに 1 回だけ compile する（インスタンスはデコードごとに作る） */
let wasmModulePromise: Promise<WebAssembly.Module> | null = null;
function loadWasmModule(): Promise<WebAssembly.Module> {
    if (!wasmModulePromise) {
        wasmModulePromise = fs
            .readFile(requireFromHere.resolve('@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm'))
            .then((bytes) => WebAssembly.compile(bytes))
            .catch((e: unknown) => {
                wasmModulePromise = null;
                throw e;
            });
    }
    return wasmModulePromise;
}

/** SOI（FF D8）で始まるか。jpeg-js 側の判定（SOF を探す）より弱いが、受け口の分岐には十分 */
export function isJpegBuffer(buffer: Buffer): boolean {
    return buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xd8;
}

/**
 * 原寸デコードの受け口。**プロパティ経由で呼ぶ**（差し替え検査ができるようにするため）。
 *
 * - JPEG: `decodeJpegFast`。例外（libjpeg の警告を含む）なら `decodeWithJimp` へ
 * - それ以外: `decodeWithJimp`（PNG / GIF / BMP / TIFF / WebP ほか Jimp が読めるもの）
 *
 * `options` は jpeg-js 向けの上限であり、自動決定値を 1 回だけ渡す契約を
 * 呼び出し側（MapUploadService）が保つ。高速経路は上限の意味を持たないが、
 * フォールバックの jpeg-js と、事前判定（preflightJpegDecode）の外には出さない。
 */
export const originalImageDecode = {
    /**
     * JPEG の高速デコード。戻り値は生 RGBA。
     * libjpeg が警告を出した（＝入力が壊れている疑いがある）ときは例外にする。
     */
    async decodeJpegFast(buffer: Buffer): Promise<RawBitmap> {
        const wasmModule = await loadWasmModule();
        const factory = (await import('@jsquash/jpeg/codec/dec/mozjpeg_dec.js')).default as MozJpegFactory;
        const { initEmscriptenModule } = await import('@jsquash/jpeg/utils.js');
        // libjpeg の警告（Premature end of JPEG file・Corrupt JPEG data ほか）と中断の文は
        // 標準エラーへ出る。emscripten はそれを printErr へ渡すので、ここで受けて数える
        const warnings: string[] = [];
        const collect = (text: unknown) => { warnings.push(String(text)); };
        // 呼び出しのたびにインスタンスを作る（上のコメント【メモリ】）。
        // wasm の compile は共有し、instantiate のみ毎回（数十 ms。デコード時間に比べて誤差）
        const module = (await initEmscriptenModule(factory, wasmModule, {
            print: collect,
            printErr: collect,
        })) as MozJpegModule;
        const decoded = module.decode(
            buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer,
            true,
        );
        // 復号に失敗すると emscripten の decode は空を返す（jsquash の decode() も同じ判定をする）
        if (!decoded) {
            throw new Error('JPEG decoder returned no image');
        }
        if (warnings.length > 0) {
            throw new Error(`JPEG decoder warning: ${warnings[0]}`);
        }
        return {
            // Buffer の view（コピーしない）。decoded.data とメモリを共有するため、
            // このオブジェクトを手放すと decoded も解放される
            data: Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength),
            width: decoded.width,
            height: decoded.height,
        };
    },

    /** 従来経路。jpeg-js / pngjs / utif2。options は jpeg-js へ渡る */
    async decodeWithJimp(buffer: Buffer, options: OriginalImageDecodeOptions): Promise<DecodedOriginalImage> {
        // @ts-ignore
        return (await Jimp.fromBuffer(buffer, options)) as DecodedOriginalImage;
    },

    /** 受け口本体 */
    async decode(buffer: Buffer, options: OriginalImageDecodeOptions): Promise<DecodedOriginalImage> {
        if (isJpegBuffer(buffer)) {
            try {
                const raw = await originalImageDecode.decodeJpegFast(buffer);
                // cropRegionBitmap が読む bitmap.data は Buffer でなければならない（.copy を使う）
                return new Jimp({ data: raw.data, width: raw.width, height: raw.height }) as unknown as DecodedOriginalImage;
            } catch {
                // 速い経路が扱えなかった（警告が出た・記憶域の上限を超えた・wasm が読めない等）。
                // 成否も結果も従来経路（jpeg-js）に委ねる
            }
        }
        return await originalImageDecode.decodeWithJimp(buffer, options);
    },
};
