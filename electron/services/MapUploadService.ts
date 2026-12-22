import { dialogDefaultPath, rememberDialogPath } from '../utils/dialogFolders';
/**
 * MapUploadService.ts
 * 旧実装 backend/src/mapupload.js の TypeScript 移植版
 *
 * 主な変更点（モダナイゼーション対応）:
 * - ipcMain.on + ev.reply  → ipcMain.handle + webContents.send (Promise化)
 * - Jimp v1: crop(x,y,w,h) → crop({x,y,w,h}), resize(w,h) → resize({w,h})
 * - bitmap.width/height → width/height プロパティ直接参照
 */
import path from 'path';
import fs from 'fs-extra';
import { BrowserWindow, dialog } from 'electron';
// #105: タイル URL は file:// から app://local へ移行する
import { localFileUrl } from '../utils/appScheme';
// @ts-ignore
import { Jimp } from 'jimp';
import { ProgressReporter } from '../utils/ProgressReporter';
import SettingsService from './SettingsService';
import { ImportCancelToken } from './importCancelToken';
import { estimateJpegDecodeBudget, type JpegDecodeBudget } from '../utils/jpegDecodeBudget';
import { resolveDecodeSafety, type DecodeSafety } from '../utils/decodeSafety';
// 512px 中間ファイルの名前は派生規約と同じ場所で導き、符号化は宛先拡張子だけで決める
// 唯一の実装へ委譲する。
import { THUMB_512_TMP_BASENAME } from '../../src/utils/thumbnailPaths';
import { writeImageByExt } from '../utils/thumbnail512Codec';
import { selectThumbnail512Level, stitchThumbnail512 } from '../utils/thumbnail512Stitch';
import { tileLevelSize, tileMaxZoom } from '../utils/tilePyramid';

/**
 * 画像取り込みの結果契約（が唯一の記述）。
 *
 * 失敗時、予測由来の項目は `prediction` にまとめて**全部入りか無しか**にする。
 * 個々を省略可にすると「requiredMemoryMB はあるが recommendedMemoryMB は無い」という
 * 成立しない中間状態を作れてしまうため。renderer の分岐鍵も `prediction` の有無である。
 */
export type MapUploadResult =
    | { width: number; height: number; url: string; imageExtension: string }
    | { err: 'Canceled' }
    /**
     * 利用者が取り込みの途中で中断した。生成途中のタイル・一時ファイルは残さず、
     * 取り込み前の状態へ戻してから返す（`errorCode` は付かない — 失敗ではなく中断である）。
     */
    | { err: 'Interrupted' }
    /**
     * 取り込み前の確認要求。`err` を持たない点が分岐鍵である
     * （renderer は `needsConfirmation` を最優先で見る）。
     * **選択したファイルパスは載せない** — renderer へ渡さず main 側で保持する。
     */
    | { needsConfirmation: 'long_import'; megapixels: number }
    /**
     * この機械では構造的に扱えない（V8 ヒープが尽きて強制終了する）。
     * 確認プロンプトを出さずハードブロックする（人間指示 2026-08-03）。
     */
    | {
          err: string;
          errorCode: 'jpeg_machine_limit';
          machine: { requiredHeapMB: number; availableHeapMB: number; megapixels: number };
      }
    | {
          err: string;
          errorCode: 'jpeg_memory_limit';
          configuredMB: number;
          prediction?: { requiredMemoryMB: number; recommendedMemoryMB: number };
      }
    | {
          err: string;
          errorCode: 'jpeg_resolution_limit';
          configuredMP: number;
          prediction?: { megapixels: number; recommendedResolutionMP: number };
      }
    /** `confirmed: true` で来たが、main 側に対応する選択が保持されていない */
    | { err: string; errorCode: 'stale_confirmation' }
    | { err: string; errorCode: 'unknown' };

/**
 * 確認プロンプトを出す画素数の閾値（十進 MP）。
 *
 * タイル化の実測は （タイル生成ループの原寸クローン除去）以後で
 * 48 MP ≒ 29.7 秒 / 110 MP ≒ 57.1 秒（smoke）、`t ∝ MP^0.79` で 100 MP は約 53 秒。
 * ∴ この閾値を支える根拠はタイル化からデコードへ移った。デコード時間は内容依存で、
 * 実写スキャンは約 1.00 s/MP（470 MP で 469 秒。FUTURE_PLAN）であるため、
 * 100 MP の実写ではデコード約 100 秒 + タイル化約 53 秒 ≒ 2.5 分となり、
 * ここから先は進捗バーだけでは足りない。根拠が移っただけで閾値を動かす材料は無いので、
 * タイル切り出しの高速化後も 100 のまま据え置く。
 * これ未満は従来どおり無確認で進む（確認の出しすぎは無視されるだけで害になる）。
 */
export const LONG_IMPORT_THRESHOLD_MP = 100;

/** jpeg-js の例外文言から、どちらのガードに当たったかを判別する（renderer では判別しない） */
function classifyDecodeError(error: unknown): 'jpeg_memory_limit' | 'jpeg_resolution_limit' | 'unknown' {
    const message = error instanceof Error ? error.message : String(error ?? '');
    if (message.includes('maxMemoryUsageInMB')) return 'jpeg_memory_limit';
    if (message.includes('maxResolutionInMP')) return 'jpeg_resolution_limit';
    return 'unknown';
}

/**
 * 原寸ビットマップの矩形領域だけを取り出す（原寸全体を複製しない）。
 *
 * 返り値は Jimp v1 の `image.clone().crop({x,y,w,h}).bitmap` と **バイト単位で同一**である。
 * - `crop` は行優先で矩形を写すだけ（@jimp/plugin-crop + @jimp/utils の scan）なので、
 *   行単位の Buffer.copy と結果が一致する
 * - `x===0 && w===source.width` の分岐は `crop` 自身のショートカット（Buffer の view）と同じもの。
 *   行が連続しているためコピーが要らない
 *
 * 返す bitmap は **必ず新しいオブジェクト**である（`source` を返さない）。
 * Jimp の `resize` は bitmap オブジェクトをその場で書き換えるため、`source` をそのまま渡すと
 * 原本が破壊される（プラグインラッパの都合で `crop` も同様にその場で書き換える）。
 * data だけを共有するのは安全である（resize は入力バッファを読むだけで書き込まない）。
 *
 * **等価性の上界**: `crop` / `scan` はインデックス計算に `<< 2`（32bit 演算）を使うのに対し、
 * 本関数は `* 4`（float64・2^53 まで正確）を使う。∴ 厳密なバイト一致が成立するのは
 * `width * height < 2^29 px`（= 536,870,912 px ≒ 536.9 MP）までである。
 * これを超える領域では jimp の `crop` 側が 32bit シフトのオーバーフローで破綻しており
 * （ショートカット分岐は `Buffer.slice(負値)` が末尾からのオフセットと解釈されるため
 * **例外を投げずに誤ったデータを返す**。非ショートカット分岐は `readUInt32BE` で RangeError）、
 * 本関数は `* 4` を使うためこの領域でも正しい結果を返す。∴ 上界の外は回帰ではなく改善である。
 */
export function cropRegionBitmap(
    source: { data: Buffer; width: number; height: number },
    xArg: number,
    yArg: number,
    wArg: number,
    hArg: number
): { data: Buffer; width: number; height: number } {
    // crop が入力を丸めているため、丸めまで含めて同一にする
    // （現在の呼び出し値はすべて整数だが「crop の差し替え」という契約を崩さない）。
    const x = Math.round(xArg);
    const y = Math.round(yArg);
    const w = Math.round(wArg);
    const h = Math.round(hArg);
    if (x === 0 && w === source.width) {
        // 行が連続しているためコピー不要（crop のショートカットと同一の分岐条件）。
        // slice は Buffer では非推奨エイリアスのため subarray を使う。
        const start = (source.width * y + x) * 4;
        return { data: source.data.subarray(start, start + h * w * 4), width: w, height: h };
    }
    // Buffer.alloc（ゼロ埋め）を使う。全バイトを書き込むので機能上は allocUnsafe で足りるが、
    // 万一の書き漏れが未初期化ヒープの画像への混入になるため採らない。
    const data = Buffer.alloc(w * h * 4);
    const rowBytes = w * 4;
    for (let row = 0; row < h; row++) {
        const s = (source.width * (y + row) + x) * 4;
        source.data.copy(data, row * rowBytes, s, s + rowBytes);
    }
    return { data, width: w, height: h };
}

/**
 * 旧実装 thumbExtractor.make_thumbnail() 相当
 * 旧実装: 52px 以内に縮小した JPEG を生成
 */
async function makeThumbnail(from: string, to: string): Promise<void> {
    const imageJimp = await Jimp.read(from);
    const width: number = imageJimp.width;
    const height: number = imageJimp.height;
    // 旧実装と同じ縮小ロジック
    const w = width > height ? 52 : Math.ceil(52 * width / height);
    const h = width > height ? Math.ceil(52 * height / width) : 52;
    await imageJimp.resize({ w, h }).write(to as `${string}.${string}`);
}

/** 利用者が明示した JPEG デコードのキャップ（`null` は自動） */
type JpegDecodeCaps = { maxMemoryUsageInMB: number | null; maxResolutionInMP: number | null };

/** 復号へ渡す上限。Jimp の `fromBuffer` の `image/jpeg` へそのまま渡す */
type JpegFromBufferOptions = { maxMemoryUsageInMB: number; maxResolutionInMP: number };

type JpegPreflightFailureKnown =
    | {
          ok: false;
          errorCode: 'jpeg_machine_limit';
          err: string;
          machine: { requiredHeapMB: number; availableHeapMB: number; megapixels: number };
      }
    | {
          ok: false;
          errorCode: 'jpeg_memory_limit';
          err: string;
          configuredMB: number;
          prediction?: { requiredMemoryMB: number; recommendedMemoryMB: number };
      }
    | {
          ok: false;
          errorCode: 'jpeg_resolution_limit';
          err: string;
          configuredMP: number;
          prediction?: { megapixels: number; recommendedResolutionMP: number };
      };

type JpegPreflightSuccess = {
    ok: true;
    budget: JpegDecodeBudget | null;
    fromBufferOptions: JpegFromBufferOptions;
};

/** JPEG 以外を受け取ったときだけ `not_jpeg` が増える（`unknownFormat` で決まる） */
type JpegPreflightResult =
    | JpegPreflightFailureKnown
    | { ok: false; errorCode: 'not_jpeg'; err: string }
    | JpegPreflightSuccess;

/**
 * decode の前の判定の共通の芯（budget と safety と caps の比較だけ）。
 * imageCutter（PNG も通す）と saveIiifThumbnails（JPEG 以外を捨てる）の両方がこれを呼ぶ
 * （判定の写しを作らない）。
 *
 * 「JPEG 以外・`budget` が `null` のときに捨てるか、安全枠で続けるか」は呼び出し側が
 * `options.unknownFormat` で決める（拡張子・Content-Type の判断は呼び出し側）。
 */
function preflightJpegDecode(
    buffer: Buffer,
    caps: JpegDecodeCaps | null,
    safety: DecodeSafety,
    options: { unknownFormat: 'reject' | 'machineSafety' }
): JpegPreflightResult {
    // 1. ヘッダだけを読む（復号しない）
    const budget = estimateJpegDecodeBudget(buffer);

    // 2. JPEG でない・SOF を読めない: 捨てるか安全枠で続けるかを呼び出し側の指定で決める
    if (!budget) {
        if (options.unknownFormat === 'reject') {
            return { ok: false, errorCode: 'not_jpeg', err: 'not a JPEG image: SOF header is missing' };
        }
        return {
            ok: true,
            budget: null,
            fromBufferOptions: {
                maxMemoryUsageInMB: safety.maxMemoryMB,
                maxResolutionInMP: safety.maxResolutionMP,
            },
        };
    }

    // 3. この機械では構造的に扱えない。jpeg-js の会計ガードは通っても V8 ヒープが尽きて
    // プロセスごと落ちる領域であり、例外として catch できない ∴ 復号せずに止める。
    if (budget.decoderHeapMB > safety.maxDecoderHeapMB) {
        return {
            ok: false,
            errorCode: 'jpeg_machine_limit',
            err: `jpeg decode machine limit: required heap ${budget.decoderHeapMB}MiB > available ${safety.maxDecoderHeapMB}MiB`,
            machine: {
                requiredHeapMB: budget.decoderHeapMB,
                availableHeapMB: safety.maxDecoderHeapMB,
                megapixels: budget.megapixels,
            },
        };
    }

    // 4. 利用者が明示したキャップに当たった場合のみ弾く（自動のときは素通り）。
    // 判定は「デコードへ渡す予定の自動値」に対して行う — キャップで頭打ちにした値を
    // 渡して「デコード途中で落ちる」状態を作らないため。
    if (caps !== null && caps.maxMemoryUsageInMB !== null && budget.recommendedMemoryMB > caps.maxMemoryUsageInMB) {
        return {
            ok: false,
            errorCode: 'jpeg_memory_limit',
            err: `jpeg decode memory limit: required ${budget.requiredMemoryMB}MB > configured cap ${caps.maxMemoryUsageInMB}MB`,
            configuredMB: caps.maxMemoryUsageInMB,
            prediction: {
                requiredMemoryMB: budget.requiredMemoryMB,
                recommendedMemoryMB: budget.recommendedMemoryMB,
            },
        };
    }
    if (caps !== null && caps.maxResolutionInMP !== null && budget.recommendedResolutionMP > caps.maxResolutionInMP) {
        return {
            ok: false,
            errorCode: 'jpeg_resolution_limit',
            err: `jpeg decode resolution limit: ${budget.megapixels}MP > configured cap ${caps.maxResolutionInMP}MP`,
            configuredMP: caps.maxResolutionInMP,
            prediction: {
                megapixels: budget.megapixels,
                recommendedResolutionMP: budget.recommendedResolutionMP,
            },
        };
    }

    // 5. 通ったら、呼び出し側がそのまま復号へ渡せる値を返す（budget は時間のかかる取り込みの確認用）
    return {
        ok: true,
        budget,
        fromBufferOptions: {
            maxMemoryUsageInMB: budget.recommendedMemoryMB,
            maxResolutionInMP: budget.recommendedResolutionMP,
        },
    };
}

/**
 * 生成の置き場（作業フォルダ）を決める。
 *
 * - `explicit` があればそれを使う（呼び出し側が共通バリデータで解決済みの前提）。
 * - 無ければ `outFolder` の**隣**にだけ作る。`outFolder` は呼び出し側が検証済みの
 *   絶対パスであり、ここから親へは絶対に出ない。名前も `outFolder` の基の名前から
 *   組み立てるだけで、uid 等の外部から来た値は入らない。
 * - 同じ `outFolder` からの取り込みは常に同じ名前になるので、途中で落ちた前の
 *   作業フォルダは次の取り込みが始まるときに消える（残骸が増えない）。
 * - 名前が共通バリデータの上限（256）を超えるような `outFolder` には組み立てられない
 *   （孤児 GC が解決できず残置になるため）。その限界の場合は作業フォルダを作らず、
 *   従来どおり `outFolder` 自身を置き場にする（このとき取り込み前の中身は残らない）。
 */
function resolveWorkFolder(outFolder: string, explicit?: string): string {
    if (typeof explicit === 'string' && explicit.length > 0) {
        const given = path.resolve(explicit);
        if (given !== path.resolve(outFolder)) return given;
    }
    const base = path.basename(outFolder);
    if (!base || base === '.' || base === '..') return outFolder;
    const suffix = '.importwork';
    const room = 256 - suffix.length;
    if (base.length > room) return outFolder;
    return path.join(path.dirname(outFolder), `.${base}${suffix}`);
}

/** 中断・失敗の後始末: 作業フォルダを丸ごと消す。消せなくても孤児 GC が拾う */
async function removeWorkFolder(workFolder: string, outFolder: string): Promise<void> {
    if (path.resolve(workFolder) === path.resolve(outFolder)) return;
    try {
        // 削除プリミティブは fs.remove（symlink 非追従。契約 — fs.emptyDir 等
        // リンク先へ降りるプリミティブは使わない）
        await fs.remove(workFolder);
    } catch {
        // 消せなくても残骸は次の取り込みか起動時の孤児 GC が回収する
    }
}

/**
 * 確定: 作業フォルダを置き場へ差し替える。
 * 取り込み前の `outFolder` を退けてから、作業フォルダをそのまま置き場にする
 * （同じ親の中での rename。1 回で終わる）。この瞬間より前は `outFolder` に
 * 一切触れていないので、中断・失敗のときは退けるだけで取り込み前の状態に戻る。
 */
async function commitWorkFolder(workFolder: string, outFolder: string): Promise<void> {
    const work = path.resolve(workFolder);
    const out = path.resolve(outFolder);
    if (work === out) return;
    await fs.remove(outFolder);
    await fs.move(work, out);
}

/**
 * 旧実装 MapUpload.imageCutter() 相当
 * 画像を 256x256 タイルピラミッドに分割し、サムネイルを生成する
 *
 * 生成は **作業フォルダ** で行い、最後に `outFolder` へ差し替える（確定）。
 * 途中で中断・失敗しても `outFolder` は触れないため、取り込み前の下書きタイルが
 * 残る（＝取り込み前の状態に戻る）。作業フォルダは差し替えの瞬間まで一時ファイルに
 * しかならないので、中断したときはそれを丸ごと消すだけで済む。
 *
 * @param win       - プログレス通知先 BrowserWindow
 * @param srcFile   - アップロード元画像ファイルパス
 * @param outFolder - 下書き staging dir（必ず共通バリデータ
 *                    resolveDraftTileDir で解決済みのパスを handler から受け取る。
 *                    imageCutter 自身は assetUid 等からパスを組み立てない —
 *                    assetUid='..' 等での親領域クリア事故の構造的排除。
 *                    作業フォルダは **この既に検証済みのパスの隣** にだけ作る
 *                    （`options.workFolder` で明示もできる）。親へは絶対に出ない）
 * @returns { width, height, url, imageExtension } or { err }
 */
export async function imageCutter(
    win: BrowserWindow,
    srcFile: string,
    outFolder: string,
    options: { confirmed?: boolean; cancel?: ImportCancelToken; workFolder?: string } = {}
): Promise<MapUploadResult> {
    // 事前判定に使う材料を先に揃える。
    //   caps   = 利用者が明示したキャップ（null = 自動）
    //   safety = この機械が構造的に耐えられる量（V8 heap_size_limit から実行時算出）
    const caps = SettingsService.getJpegDecodeCaps();
    const safety = resolveDecodeSafety();
    let sourceBuffer: Buffer;
    let budget: JpegDecodeBudget | null;
    let toExtKey: string;
    // デコードへ実際に渡す値。budget があれば画像ごとの自動値、無ければ機械安全枠。
    let effectiveMemoryMB: number;
    let effectiveResolutionMP: number;
    try {
        // 拡張子判定（旧実装と同じロジック）
        const match = srcFile.match(/([^\\/]+)\.([^.]+)$/);
        if (!match) return { err: '画像拡張子エラー', errorCode: 'unknown' };
        toExtKey = match[2].toLowerCase();
        if (toExtKey === 'jpeg') toExtKey = 'jpg';

        sourceBuffer = await fs.readFile(srcFile);

        // デコードもタイル化も始める前に判定する。
        // ここで戻る経路は **outFolder のクリアに到達しない**ため、既存の下書きタイルを壊さない
        // （この順序が不変条件）。予測できない入力（PNG 等）は安全枠で続ける。
        const preflight = preflightJpegDecode(sourceBuffer, caps, safety, { unknownFormat: 'machineSafety' });
        if (!preflight.ok) {
            // この道では JPEG 以外を捨てない ∴ `not_jpeg` は返らない（型の網羅のための分岐）
            if (preflight.errorCode === 'not_jpeg') return { err: preflight.err, errorCode: 'unknown' };
            // 戻り値の形は従来の imageCutter のまま（判定の芯の ok の印は外へ出さない）
            const { ok: _preflightOk, ...rejected } = preflight;
            void _preflightOk;
            return rejected;
        }
        budget = preflight.budget;

        // 上限は足りているが非常に時間がかかる。**確認を取るまで進まない**。
        // ここも outFolder より前なので、キャンセルしても後始末は要らない。
        if (!options.confirmed && budget !== null && budget.megapixels > LONG_IMPORT_THRESHOLD_MP) {
            return { needsConfirmation: 'long_import', megapixels: budget.megapixels };
        }

        effectiveMemoryMB = preflight.fromBufferOptions.maxMemoryUsageInMB;
        effectiveResolutionMP = preflight.fromBufferOptions.maxResolutionInMP;
    } catch (err) {
        return { err: err instanceof Error ? err.message : String(err), errorCode: 'unknown' };
    }

    // 生成の置き場。ここより前は outFolder に一切触れていない（事前判定・確認は
    // どちらもこの前）。この後は作業フォルダにだけ書き、最後に差し替える。
    const workFolder = resolveWorkFolder(outFolder, options.workFolder);
    const interruptCheck = async (): Promise<MapUploadResult | null> => {
        if (!options.cancel?.interrupted) return null;
        await removeWorkFolder(workFolder, outFolder);
        return { err: 'Interrupted' };
    };
    const stopped = await interruptCheck();
    if (stopped) return stopped;

    // 成功した生成物（width/height）。確定より前の中断では返さない。
    // 確定の後ろにだけ使うので、代入は try の最後の 1 箇所である
    let produced!: { width: number; height: number; imageExtension: string };

    try {
        // 自 dir のみをクリアして書く（旧実装の tmpFolder/tiles 全消しを置換。
        // 単一スロット衝突の解消）。クリアするのは**作業フォルダだけ**で、
        // outFolder は確定まで触れない（取り込み前の下書きタイルを壊さない）。
        // 削除プリミティブは fs.remove（symlink 非追従。契約
        // — fs.emptyDir 等リンク先へ降りるプリミティブは使わない）
        try {
            await fs.stat(workFolder);
            await fs.remove(workFolder);
        } catch {
            // 存在しない場合は何もしない
        }
        await fs.ensureDir(workFolder);
        const stopped1 = await interruptCheck();
        if (stopped1) return stopped1;

        // 旧実装: Jimp で画像読み込み、幅・高さ・最大ズーム計算
        // ここが原寸デコード地点であり、大容量原本が jpeg-js のガードで落ちていた箇所。
        // Jimp.read はローカルファイルパスと Buffer の経路で第2引数 options を捨て、
        // URL 経路だけが fromBuffer へ渡す（@jimp/core の read 実装）。
        // ∴ Jimp.read(srcFile, options) では設定が届かないため fromBuffer を直接呼ぶ。
        // PNG 入力時は image/jpeg の options が参照されないため無害
        // （@jimp/js-png の DecodePngOptions にメモリ・解像度の上限は無い）。
        // 上限は設定値から取る（既定 8192 / 800）。読み出し口は
        // SettingsService.getJpegDecodeLimits の1つだけ（正規化がそこに閉じている）。
        // 渡す値は 表のとおり画像ごとに自動決定した値である（設定の運用値ではない）。
        // デコード自体は割り込めないため、中断はその前後で受ける。
        const imageJimp = await Jimp.fromBuffer(sourceBuffer, {
            'image/jpeg': {
                maxMemoryUsageInMB: effectiveMemoryMB,
                maxResolutionInMP: effectiveResolutionMP,
            },
        });
        // デコード後、圧縮元バッファは以降どこからも読まれない
        // （original.<ext> のコピーは fs.copy が srcFile から直接行う）。
        // タイル化は数分続くため、ここで参照を落として解放できるようにする。
        // 型を `Buffer | null` に変えず空バッファを代入するのは、188 行の宣言と非 null 前提を保ち、
        // `!` の追加や制御フローの変更を持ち込まないためである。
        sourceBuffer = Buffer.alloc(0);
        const width: number = imageJimp.width;   // 旧: imageJimp.bitmap.width
        const height: number = imageJimp.height; // 旧: imageJimp.bitmap.height
        const stopped2 = await interruptCheck();
        if (stopped2) return stopped2;
        // ズームの数と各段の幅高は、タイルを読む側（MCP の読み取りほか）と同じ関数で決める
        const maxZoom = tileMaxZoom(width, height);

        // タスクリスト構築（旧実装と同じアルゴリズム）
        const tasks: [string, number, number, number, number, number, number][] = [];
        for (let z = maxZoom; z >= 0; z--) {
            const { pw, ph } = tileLevelSize(width, height, maxZoom, z);
            for (let tx = 0; tx * 256 < pw; tx++) {
                const tw = (tx + 1) * 256 > pw ? pw - tx * 256 : 256;
                const sx = tx * 256 * Math.pow(2, maxZoom - z);
                const sw = (tx + 1) * 256 * Math.pow(2, maxZoom - z) > width
                    ? width - sx
                    : 256 * Math.pow(2, maxZoom - z);
                const tileDir = path.resolve(workFolder, `${z}`, `${tx}`);
                await fs.ensureDir(tileDir);
                for (let ty = 0; ty * 256 < ph; ty++) {
                    const th = (ty + 1) * 256 > ph ? ph - ty * 256 : 256;
                    const sy = ty * 256 * Math.pow(2, maxZoom - z);
                    const sh = (ty + 1) * 256 * Math.pow(2, maxZoom - z) > height
                        ? height - sy
                        : 256 * Math.pow(2, maxZoom - z);
                    const tileFile = path.resolve(tileDir, `${ty}.${toExtKey}`);
                    tasks.push([tileFile, sx, sy, sw, sh, tw, th]);
                }
            }
        }
        const stopped3 = await interruptCheck();
        if (stopped3) return stopped3;

        // 旧実装: ProgressReporter("mapedit", tasks.length, 'mapupload.dividing_tile', 'mapupload.next_thumbnail')
        const progress = new ProgressReporter(
            'mapedit:taskProgress',
            tasks.length,
            'mapupload.dividing_tile',
            'mapupload.next_thumbnail'
        );
        progress.setWindow(win);
        progress.update(0);

        // タイル生成ループ（いちばん長い段。1 タイルごとに中断を受け付ける）
        for (let i = 0; i < tasks.length; i++) {
            const stoppedInLoop = await interruptCheck();
            if (stoppedInLoop) return stoppedInLoop;
            const task = tasks[i];
            // 旧実装は imageJimp.clone() で原寸 RGBA 全体を毎回複製していた
            // （旧 Electron 版 backend/src/mapupload.js:123 から引き継いだ形）。
            // cropRegionBitmap は clone().crop({x,y,w,h}) と同一の bitmap を、コピー無し／
            // 矩形ぶんのコピーだけで返す。resize 以降は一切変えていない。
            const canvasJimp = new Jimp(
                cropRegionBitmap(imageJimp.bitmap, task[1], task[2], task[3], task[4])
            ).resize({ w: task[5], h: task[6] });
            await canvasJimp.write(task[0] as `${string}.${string}`);

            progress.update(i + 1);
            // 旧実装: await new Promise(s => setTimeout(s, 1))
            await new Promise<void>((s) => setTimeout(s, 1));
        }

        // オリジナル画像コピー
        const stopped4 = await interruptCheck();
        if (stopped4) return stopped4;
        await fs.copy(srcFile, path.resolve(workFolder, `original.${toExtKey}`));

        // サムネイル生成（旧実装: thumbExtractor.make_thumbnail）
        const stopped5 = await interruptCheck();
        if (stopped5) return stopped5;
        const thumbFrom = path.resolve(workFolder, '0', '0', `0.${toExtKey}`);
        const thumbTo = path.resolve(workFolder, 'thumbnail.jpg');
        await makeThumbnail(thumbFrom, thumbTo);

        // タイルから長辺512pxサムネイル生成。
        // 長辺 512px 以下の画像（maxZoom < 2）も原寸のまま作る（以前はここで飛ばしていた）
        // 段の選び方と縫い合わせは起動時の補完と同じ関数（タイルの実寸から大きさを出す）
        const stopped6 = await interruptCheck();
        if (stopped6) return stopped6;
        const thumb512Level = await selectThumbnail512Level(workFolder);
        if (thumb512Level !== null) {
            await stitchThumbnail512(
                path.resolve(workFolder, `${thumb512Level}`),
                path.resolve(workFolder, THUMB_512_TMP_BASENAME)
            );
        }
        produced = { width, height, imageExtension: toExtKey };
    } catch (err) {
        // 事前判定を通り抜けたのにガードへ当たった場合の保険。
        // 予測が立っていれば prediction を丸ごと添え、無ければキーごと省く
        // （個々のフィールドに undefined を入れて部分的な payload を作らない）。
        await removeWorkFolder(workFolder, outFolder);
        const message = err instanceof Error ? err.message : String(err);
        const errorCode = classifyDecodeError(err);
        if (errorCode === 'jpeg_memory_limit') {
            return {
                err: message,
                errorCode,
                // 実際にデコーダへ渡した値を返す（キャップではない）。
                // 事前判定を通り抜けてなおガードに当たった、という意味だからである
                configuredMB: effectiveMemoryMB,
                ...(budget
                    ? { prediction: { requiredMemoryMB: budget.requiredMemoryMB, recommendedMemoryMB: budget.recommendedMemoryMB } }
                    : {}),
            };
        }
        if (errorCode === 'jpeg_resolution_limit') {
            return {
                err: message,
                errorCode,
                configuredMP: effectiveResolutionMP,
                ...(budget
                    ? { prediction: { megapixels: budget.megapixels, recommendedResolutionMP: budget.recommendedResolutionMP } }
                    : {}),
            };
        }
        return { err: message, errorCode: 'unknown' };
    }

    // 確定。中断と完了が競合したら、この 1 点で決める（完了が先に確定したら中断は却下）。
    // 受理された中断は確定せず、作業フォルダを消して取り込み前の状態へ戻る。
    if (options.cancel && !options.cancel.tryCommit()) {
        await removeWorkFolder(workFolder, outFolder);
        return { err: 'Interrupted' };
    }
    try {
        await commitWorkFolder(workFolder, outFolder);
    } catch (err) {
        // 差し替えに失敗した。作業フォルダは完成分を握ったまま残す
        // （次回の取り込みが始まるときに同じ名前で消える。起動時の孤児 GC も拾う）。
        // outFolder は退けたままなので、取り込みは失敗として返す
        const message = err instanceof Error ? err.message : String(err);
        return { err: message, errorCode: 'unknown' };
    }

    // 旧実装: url = `${fileUrl(outFolder)}/{z}/{x}/{y}.${toExtKey}`（#105: app://local へ移行）
    const url = `${localFileUrl(outFolder)}/{z}/{x}/{y}.${produced!.imageExtension}`;
    return {
        width: produced!.width,
        height: produced!.height,
        url,
        imageExtension: produced!.imageExtension,
    };
}

/**
 * 旧実装 MapUpload.showMapSelectDialog() 相当
 * ファイル選択ダイアログを表示し、選択された画像でタイル切断を実行する
 *
 * 旧実装の IPC: ipcMain.on('mapupload_showMapSelectDialog', ...)
 * 新実装の IPC: ipcMain.handle('mapupload:showMapSelectDialog', ...)
 */
export async function selectMapImage(
    win: BrowserWindow,
    mapImageLabel: string
): Promise<string | null> {
    const ret = await dialog.showOpenDialog(win, {
        defaultPath: dialogDefaultPath('image'),
        properties: ['openFile'],
        // 旧実装: filters: [{name: mapImageRepl, extensions: ['jpg', 'png', 'jpeg']}]
        filters: [{ name: mapImageLabel, extensions: ['jpg', 'png', 'jpeg'] }]
    });
    if (ret.canceled || ret.filePaths.length === 0) return null;
    rememberDialogPath('image', ret.filePaths[0], 'file');
    return ret.filePaths[0];
}

/**
 * 旧実装 MapUpload.showMapSelectDialog() 相当（選択 → タイル化を一息で行う合成）。
 *
 * 確認往復を挟む本番経路は `electron/ipc/mapupload.ts` が
 * `selectMapImage` と `imageCutter` を個別に呼ぶ（選択の保持が必要なため）。
 * 本関数は**確認を挟まない直接経路**として残す。既存の smokeが
 * この窓口を使っており、それらは確認を必要としない。
 * 100 MP を超える画像を確認なしで通したい場合は `options.confirmed` を渡す。
 */
export async function showMapSelectDialog(
    win: BrowserWindow,
    stagingDir: string,
    mapImageLabel: string,
    options: { confirmed?: boolean; cancel?: ImportCancelToken; workFolder?: string } = {}
): Promise<MapUploadResult> {
    const filePath = await selectMapImage(win, mapImageLabel);
    if (filePath === null) {
        return { err: 'Canceled' };
    }

    // stagingDir は IPC handler が resolveDraftTileDir で解決済み
    return await imageCutter(win, filePath, stagingDir, options);
}

/** 52px サムネイルを置く下書きの名前（置き場は呼び出し側が解決済み） */
const THUMB_52_DRAFT_BASENAME = 'thumbnail.jpg';

/** IIIF から取得したサムネイルのバイトと、応答の Content-Type */
export interface IiifThumbnailSource {
    body: Buffer;
    contentType?: string;
}

/** 復号の差し替えの口（既定はこのファイルの Jimp の呼び方と同じ） */
export interface IiifThumbnailDeps {
    decodeJpeg?: (buffer: Buffer, options: JpegFromBufferOptions) => Promise<DecodedJpegImage>;
}

/** 復号済みの画像（`writeImageByExt` が受け取る形） */
type DecodedJpegImage = {
    bitmap: { data: Uint8Array; width: number; height: number };
    write: (dest: `${string}.${string}`) => Promise<unknown>;
};

/** 512px を書けなかった理由（取り込み全体は失敗させない） */
export interface IiifThumbnailWarning {
    errorCode: 'not_jpeg' | 'jpeg_machine_limit' | 'jpeg_memory_limit' | 'jpeg_resolution_limit' | 'unknown';
    err: string;
}

export type SaveIiifThumbnailsResult =
    | { ok: true; warnings: IiifThumbnailWarning[] }
    | { ok: false; errorCode: 'not_jpeg' | 'unknown'; err: string };

/** Content-Type が JPEG か（パラメータ付きでも先頭の型だけを見る） */
function isJpegContentType(contentType: string | undefined): boolean {
    if (typeof contentType !== 'string') return false;
    return contentType.split(';')[0].trim().toLowerCase() === 'image/jpeg';
}

/** 既定の復号。呼び方は imageCutter の `Jimp.fromBuffer` と同じ形に保つ */
function defaultDecodeJpeg(buffer: Buffer, options: JpegFromBufferOptions): Promise<DecodedJpegImage> {
    return Jimp.fromBuffer(buffer, { 'image/jpeg': options });
}

/**
 * IIIF から取得したサムネイルを下書きの場所へ書く。
 *
 * - 52px: 取得したバイトをそのまま `thumbnail.jpg` へ書く（復号しない）
 * - 512px: Content-Type の検査 → 復号の前の判定 → 復号 → `writeImageByExt` で
 *   `THUMB_512_TMP_BASENAME` へ書く（拡張子の符号化は宛先だけで決まる）
 *
 * 512px が書けなくても 52px が書けていれば全体は成功とし、理由は `warnings` に載せる。
 * パスは呼び出し側が解決済みの下書きの場所（`outFolder`）を受け取り、この関数では組み立てない。
 */
export async function saveIiifThumbnails(
    outFolder: string,
    thumbnails: { thumb52?: IiifThumbnailSource; thumb512?: IiifThumbnailSource },
    deps: IiifThumbnailDeps = {}
): Promise<SaveIiifThumbnailsResult> {
    const { thumb52, thumb512 } = thumbnails;

    if (!thumb52) {
        return { ok: false, errorCode: 'unknown', err: 'thumbnail 52px is missing' };
    }
    if (!isJpegContentType(thumb52.contentType)) {
        return { ok: false, errorCode: 'not_jpeg', err: 'thumbnail 52px is not JPEG' };
    }

    try {
        await fs.ensureDir(outFolder);
        // 52px は復号しない。取得したバイトをそのまま置く（符号化の指定はしない）
        await fs.writeFile(path.resolve(outFolder, THUMB_52_DRAFT_BASENAME), thumb52.body);
    } catch (err) {
        return { ok: false, errorCode: 'unknown', err: err instanceof Error ? err.message : String(err) };
    }

    const warnings: IiifThumbnailWarning[] = [];
    if (thumb512) {
        if (!isJpegContentType(thumb512.contentType)) {
            warnings.push({ errorCode: 'not_jpeg', err: 'thumbnail 512px is not JPEG' });
        } else {
            try {
                const caps = SettingsService.getJpegDecodeCaps();
                const safety = resolveDecodeSafety();
                const preflight = preflightJpegDecode(thumb512.body, caps, safety, { unknownFormat: 'reject' });
                if (!preflight.ok) {
                    warnings.push({ errorCode: preflight.errorCode, err: preflight.err });
                } else {
                    const decodeJpeg = deps.decodeJpeg ?? defaultDecodeJpeg;
                    const image = await decodeJpeg(thumb512.body, preflight.fromBufferOptions);
                    await writeImageByExt(image, path.resolve(outFolder, THUMB_512_TMP_BASENAME));
                }
            } catch (err) {
                warnings.push({ errorCode: 'unknown', err: err instanceof Error ? err.message : String(err) });
            }
        }
    }

    return { ok: true, warnings };
}
