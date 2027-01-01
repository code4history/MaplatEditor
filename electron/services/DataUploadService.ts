import { dialogDefaultPath, rememberDialogPath } from '../utils/dialogFolders';
import fs from 'fs-extra';
import path from 'path';
import { randomUUID } from 'node:crypto';
import { dialog, BrowserWindow } from 'electron';
import SettingsService from './SettingsService';
import { fileDialogLabel } from '../utils/fileDialogLabels';
import * as storeHandler from '../utils/store_handler';
import { deriveRuntimeTileUrl } from '../utils/runtimeTileUrl';
import SqliteDataService from './SqliteDataService';
import {
  assertArchiveStructure,
  assertPoiPayloadLimits,
  assertSafeArchiveEntries,
  isPoiPayloadEntry,
  PoiPayloadLimitError,
} from '../../src/utils/poiPackage';
import {
  zipEntryInfos,
  importManagedPoiDocuments,
  type CompensationResidue,
  type PoiZipImportCleanup,
} from './PoiPackageService';
import poiSourceService from './PoiSourceService';
import { resolveImportSlug } from './importSlugResolver';
import { readAppDocumentPois } from '../../src/utils/appPoisFormat';
import { lacksRequiredAttribution } from '../../src/utils/attributionRequirement';
import { tinInputIssuesFromError } from '../../src/utils/tinInputValidation';
import { listPoiDocumentEntries } from '../../src/utils/poiPackage';
import { THUMB_512_EXT, thumb512PathFor, thumb52PathFor } from '../../src/utils/thumbnailPaths';
import { transcodeImage } from '../utils/thumbnail512Codec';
import {
  MAP_ARCHIVE_LIMITS,
  assertFreeSpaceForExtraction,
  assertMapArchiveLimits,
  classifyZipReadError,
  mapDeclaredBytesCap,
  mapNoSpaceError,
  type MapArchiveLimits,
} from '../utils/zipImportGuard';
import { ProgressReporter } from '../utils/ProgressReporter';
import type { ImportCancelToken } from './importCancelToken';
import { appIdOfEntry } from './appImportPlan';
import { openZipArchive, type ZipArchive } from '../utils/zipArchive';
import {
    DEFAULT_MAP_EXPORT_OPTIONS,
    EXPORT_MANIFEST_NAME,
    CorruptExportManifestError,
    parseExportManifest,
    type MapExportOptions,
} from '../../src/utils/exportOptions';
import { normalizeOriginalExt } from './MapOriginalImageService';
import { isAllowedDeliveryUrl } from '../../src/utils/ipClassify';
import { withoutManualTileUrl } from '../utils/iiifDelivery';

// 交換形式（ZIP）が持ち込む 512px サムネイルの拡張子候補。
//
// **これは読み込み側の fallback 分岐ではない。** 受け取った交換ファイルを 1 件だけ拾い、
// thumb512PathFor が返す唯一のパス（正規形）へ**書き直す**ための、書き込み側の正規化である
// （正規化は書き込み側へ・二重状態を作らない）。
// 旧 ZIP（0.7.0 期〜期）は 512px を JPEG で同梱しており、正規形で来るとは限らない。
const THUMB_512_IMPORT_EXT_CANDIDATES = [THUMB_512_EXT ?? 'jpg', 'jpg', 'jpeg', 'png'];

// 読取側の ZIP の大きさの上限（20 GiB。POI 単体のパッケージは 2 GiB）と判定は、
// electron/utils/zipImportGuard.ts にある。ZIP は electron/utils/zipArchive.ts がストリームで読む。

// restore 失敗経路で先に走った補償の残留を、
// throw する Error へ添えて外側へ運ぶための添え札。
// 例外の identity（型・message・stack）は保つ ∴ 既存の失敗契約は変わらない。
const RESIDUE_ON_ERROR = Symbol.for('maplat.compensationResidue');

export function attachResidue(error: unknown, residue: CompensationResidue[]): void {
    if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return;
    const carrier = error as Record<symbol, unknown>;
    const existing = carrier[RESIDUE_ON_ERROR];
    carrier[RESIDUE_ON_ERROR] = Array.isArray(existing) ? [...existing, ...residue] : residue;
}

export function detachResidue(error: unknown): CompensationResidue[] {
    if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return [];
    const carried = (error as Record<symbol, unknown>)[RESIDUE_ON_ERROR];
    return Array.isArray(carried) ? (carried as CompensationResidue[]) : [];
}

// 逆変換の入口は **map JSON の pois 配列** である。
// ZIP のファイル一覧を起点にしてはならない — ファイル一覧は実体の供給元にすぎず、
// 順序・上書き属性・重複参照・透過要素の情報は **すべて map JSON の pois にしかない**。
const MANAGED_POI_DEST = /^pois\/[^/]+\.geojson$/i;

export function managedDestOf(entry: unknown): string | null {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const layer = (entry as { layer?: unknown }).layer;
    if (typeof layer !== 'string' || !MANAGED_POI_DEST.test(layer)) return null;
    return layer;
}

/** wrapper から layer を除いた上書き属性。**FC へ焼き込まず参照側に載せる**のが上書き仕様の存在意義 */
function overridesOf(entry: unknown): Record<string, unknown> {
    const { layer: _layer, ...rest } = entry as Record<string, unknown>;
    return rest;
}

/** pois 配列が参照する管理下の dest（`pois/<name>.geojson`）。重複は畳み、出現順を保つ */
export function collectManagedPoiDests(pois: readonly unknown[]): string[] {
    const referenced: string[] = [];
    for (const entry of pois) {
        const dest = managedDestOf(entry);
        if (dest && !referenced.includes(dest)) referenced.push(dest);
    }
    return referenced;
}

/** 順序と要素数を保存したまま、管理下 entry だけを { poiUid, …上書き } へ戻す。透過の要素はそのまま */
export function rewriteManagedPois(pois: readonly unknown[], byDest: ReadonlyMap<string, string>): unknown[] {
    return pois.map((entry) => {
        const dest = managedDestOf(entry);
        if (!dest) return entry;                       // 透過（URL / インライン FC / 未知形）
        return { poiUid: byDest.get(dest)!, ...overridesOf(entry) };
    });
}

/** 取り込みで作った物の補償ハンドル。作成に成功したものだけを積み、失敗時に逆順で巻き戻す */
export interface MapImportTx {
    placedPaths: string[];
    /** 新規に作った map 行（既存の地図を上書きしたときは入れない。補償が既存の行を消してしまう） */
    mapUid?: string;
}

/** 展開済みの地図の取り込みの下ごしらえ（prepareExtractedMap の結果） */
export interface PreparedMap {
    mapID: string;
    mapData: any;
    contents: MapExportOptions;
    hasTiles: boolean;
    hasTmb: boolean;
    tilePath: string;
    tmbPath: string;
    tmbTmpFolder: string;
    originalFrom: { path: string; ext: string } | null;
}

/**
 * 取り込みの失敗を、利用者向けのコード（renderer が固定文の i18n へ写す）へ写す。
 * 地図 ZIP（extractZip）とアプリ ZIP（AppImportService）が同じ写し方を使う。原文は呼び出し側が console に出す。
 *
 * ZIP の失敗（大きすぎる・展開後が大きすぎる・1 ファイルが大きすぎる・空き不足・壊れている）は、理由ごとの利用者向けのコードへ写す。
 * 重複名（duplicate-entry）は写さない（取り込みの安全検証の契約〔'Duplicate map package entry'〕を保つ）。
 * POI payload の上限は **専用のコード**へ写す（どの画像・文書が上限を超えたかを言うため）。判定は例外の kind で行い、
 * message の字面は読まない（文面を直しただけで分岐が壊れるため）。
 */
export function describeImportError(err: any): {
    message: string;
    errEntry?: string;
    errIssue?: unknown;
    errSpace?: { required: string; free: string };
} {
    const poiLimit = err instanceof PoiPayloadLimitError ? err : null;
    const zipError = poiLimit ? null : classifyZipReadError(err);
    // 対応点・必須エッジが三角網に合わない地図は、どの層のどの対応点・どの必須エッジかを
    // 付けて止める（MaplatEditor#375）。返す文面は専用のコード（MapEdit が i18n で出す）
    const tinInputIssues = poiLimit ? null : tinInputIssuesFromError(err);
    // ZIP の理由ごとに別のコードにする（文が事実と合うように）:
    //   too-large ＝ ZIP ファイルそのものが上限を超えた / expands-too-large ＝ 展開後の合計・展開率 /
    //   entry-too-large ＝ 1 ファイルが上限を超えた / insufficient-space ＝ 展開先の空き不足
    const message: string = tinInputIssues
        ? 'InvalidTinInput'
        : poiLimit?.kind === 'image-too-large'
        ? 'PoiImageTooLarge'
        : poiLimit?.kind === 'document-too-large'
            ? 'PoiDocumentTooLarge'
        : poiLimit?.kind === 'too-many-entries'
            ? 'PoiTooManyEntries'
        : zipError?.kind === 'too-large'
            ? 'TooLarge'
        : zipError?.kind === 'expands-too-large'
            ? 'ExpandsTooLarge'
        : zipError?.kind === 'entry-too-large'
            ? 'EntryTooLarge'
        : zipError?.kind === 'insufficient-space'
            ? 'NoSpace'
            : zipError?.kind === 'too-many-entries'
                ? 'TooManyEntries'
            : zipError?.kind === 'corrupt'
                ? 'Corrupt'
                : typeof err === 'string' ? err : (err.message || 'Unknown');
    // 上限を超えた entry 名（ZIP 内の名前のまま）。専用文言が「どの画像・文書か」を言えるように
    // 追加フィールドで渡す（err のコード文字列は従来どおり固定のまま）
    const errEntry = poiLimit?.kind === 'image-too-large' || poiLimit?.kind === 'document-too-large'
        ? poiLimit.entryName
        : undefined;
    // 合わない対応点・必須エッジ（先頭の 1 件）。専用文言が「どの層のどの点か」を言えるように
    const errIssue = tinInputIssues ? tinInputIssues[0] : undefined;
    // 空き不足: 必要な大きさと空き（GiB 表記の固定文字列。言語に依らない）
    const errSpace = zipError?.kind === 'insufficient-space' && zipError.detail
        ? { required: formatGiB(zipError.detail.requiredBytes), free: formatGiB(zipError.detail.freeBytes) }
        : undefined;
    return { message, errEntry, errIssue, errSpace };
}

/** 画面に出す大きさ（GiB・小数 1 桁。1 GiB 未満は MiB、1 MiB 未満は KiB） */
export function formatGiB(bytes: number): string {
    const gib = bytes / 1024 ** 3;
    if (gib >= 1) return `${gib.toFixed(1)} GiB`;
    const mib = bytes / 1024 ** 2;
    return mib >= 1 ? `${Math.round(mib)} MiB` : `${Math.ceil(bytes / 1024)} KiB`;
}

/** 利用者の中断で止めたことを表す印（extractZip が { err: 'Interrupted' } にして返す） */
export const MAP_IMPORT_INTERRUPTED = 'Interrupted';

/** アプリの ZIP を地図の取り込みへ渡したときのコード（「アプリ管理のインポートで開いてください」と案内する） */
export const MAP_IMPORT_APP_ZIP = 'AppZip';

class DataUploadService {
    private get folders() {
        const saveFolder = SettingsService.get('saveFolder') as string;
        const tmpFolder  = SettingsService.get('tmpFolder') as string;
        return {
            tileFolder:        path.join(saveFolder, 'tiles'),
            uiThumbnailFolder: path.join(saveFolder, 'tmbs'),
            tmpFolder,
        };
    }

    async showDataSelectDialog(win: BrowserWindow): Promise<any> {
        const ret = await dialog.showOpenDialog(win, {
            defaultPath: dialogDefaultPath('import'),
            properties: ['openFile'],
            filters: [{ name: fileDialogLabel(SettingsService.get('lang') as string | undefined, 'mapZip'), extensions: ['zip'] }],
        });
        if (ret.canceled || ret.filePaths.length === 0) {
            return { err: 'Canceled' };
        }
        rememberDialogPath('import', ret.filePaths[0], 'file');
        return this.extractZip(ret.filePaths[0], { win });
    }

    /**
     * 参照された dest（`pois/<name>.geojson`）の文書を ZIP から読み、管理下の POI ソースとして作る。
     *
     * 地図 ZIP（restoreManagedPois）とアプリ ZIP（AppImportService）が共有する唯一の実装。
     * 同じ dest を指す参照は 1 つの POI ソースへ畳む（byDest）。**呼び出しごとに 1 回で足りるよう、
     * 呼び出し側が参照の和集合を渡す**（アプリと地図が同じ文書を参照しても POI ソースは 1 つになる）。
     * 失敗したら自分で作った asset と POI ソースを巻き戻してから投げ直す。
     */
    async restorePoiDocuments(
        zipFile: string,
        referenced: string[],
        options: { warnUnreferenced?: boolean; images?: readonly string[] } = {},
    ): Promise<{
        /** options.images で頼んだ画像（imgs/…）→ 素材の UID */
        images: Map<string, string>;
        byDest: Map<string, string>;
        createdPoiUids: string[];
        cleanupAssets: PoiZipImportCleanup | null;
        warnings: string[];
    }> {
        const warnings: string[] = [];

        // 余剰 entry: ZIP にあるのに map JSON が参照しない → warning。import しない
        // （参照されない実体を勝手に取り込むと孤児 source が増える）
        // 大きさと末尾の記録（件数・中央ディレクトリ）は、ZIP を開く入口 openZipArchive が先に検査する
        // （extractZip が同じファイルを検査済みだが、呼び口ごとに同じ入口を通す）
        const zip = await openZipArchive(zipFile, 'Map package');
        let imported: Awaited<ReturnType<typeof importManagedPoiDocuments>>;
        try {
            if (options.warnUnreferenced !== false) {
                const inZip = listPoiDocumentEntries(zipEntryInfos(zip).map((i) => i.name));
                for (const name of inZip) {
                    if (!referenced.includes(name)) {
                        warnings.push(`Unreferenced POI document in package: ${name}`);
                    }
                }
            }

            // 欠損 dest は importManagedPoiDocuments が Error にする（黙って落とさない）。
            // **POI payload の合計の上限は掛けない**（applyTotalLimit: false）: 地図 ZIP 全体は
            // 展開前の assertMapArchiveLimits と中央ディレクトリの検査で守られており、タイルにも
            // 合計の上限は無い。POI の中身（pois/・imgs/）の合計だけを止めた実績では、
            // 書き出した本人が取り込めない地図ができた（2026-11-20: 合計約 143 MB の POI 画像で
            // 「POI package is too large」）。1 枚あたり 20 MiB と 512 件の上限は残す
            imported = await importManagedPoiDocuments(zip, referenced, { applyTotalLimit: false, images: options.images });
        } finally {
            await zip.close();
        }
        warnings.push(...imported.warnings);

        const createdPoiUids: string[] = [];
        const byDest = new Map<string, string>();
        try {
            for (const dest of referenced) {
                const fc = imported.documents.get(dest)!;
                const result = await poiSourceService.createPoiSourceFromManagedDocument(fc, { dest });
                if (!('result' in result) || result.result !== 'Success') {
                    throw new Error(
                        `Failed to create POI source for ${dest}: `
                        + ('result' in result ? String((result as any).message ?? result.result) : 'unknown'),
                    );
                }
                createdPoiUids.push(result.uid);
                byDest.set(dest, result.uid);
            }
        } catch (e) {
            // ここで失敗した場合、asset と作成済み source を巻き戻してから投げ直す。
            // map 行はまだ無いので補償対象は2つだけである。
            //
            // **内側の residue を捨てない**。
            // 従来は戻り値を捨てて rethrow しており、外側 catch では restored が null のため
            // 拾い直せず、この経路で asset が retained になっても poi_sources の削除に失敗しても
            // 「残留なし」として申告されていた（「補償は成功したことにできない」の違反）。
            // throw する Error へ添えて外側へ運ぶ（Error の identity は保つ）。
            const residue = await this.compensate({ createdPoiUids, cleanupAssets: imported.cleanup });
            if (residue.length > 0) attachResidue(e, residue);
            throw e;
        }
        return { byDest, createdPoiUids, cleanupAssets: imported.cleanup, warnings, images: imported.images };
    }

    /**
     * map JSON が参照する managed POI を editor 正本形へ復元する。
     *
     * **入口は map JSON の pois 配列**。ZIP のファイル一覧は実体の供給元にすぎない。
     * 配列の順序と要素数を保存し、管理下 entry だけを { poiUid, …上書き } へ戻す。
     * 上書き属性は wrapper 側に載せたままにする（FC へ焼き込まない）。
     *
     * 重複排除は **restorePoiDocuments の責務**である — createPoiSourceFromManagedDocument は
     * 呼び出しごとに1行作るため、同一 dest を指す複数 entry は Map<dest, poiUid> で畳む。
     */
    private async restoreManagedPois(zipFile: string, mapData: any): Promise<{
        pois: unknown[] | null;
        createdPoiUids: string[];
        cleanupAssets: PoiZipImportCleanup | null;
        warnings: string[];
    }> {
        const empty = { pois: null, createdPoiUids: [] as string[], cleanupAssets: null, warnings: [] as string[] };
        const read = readAppDocumentPois(mapData as { pois?: unknown });
        if (read.pois.length === 0) return empty;

        // 参照されている dest（重複を畳んだ集合）
        const referenced = collectManagedPoiDests(read.pois);
        if (referenced.length === 0) return empty;

        const restored = await this.restorePoiDocuments(zipFile, referenced);
        return {
            pois: rewriteManagedPois(read.pois, restored.byDest),
            createdPoiUids: restored.createdPoiUids,
            cleanupAssets: restored.cleanupAssets,
            warnings: restored.warnings,
        };
    }

    /**
     * 補償（作成の逆順）。**途中で止めず**、到達できなかったものを残留として返す（補償は成功したことにできない）。
     * 順序: 配置済みファイル → map 行 → poi_sources → asset → 展開先の一時フォルダ
     */
    async compensate(handle: {
        placedPaths?: string[];
        mapUid?: string;
        createdPoiUids?: string[];
        cleanupAssets?: PoiZipImportCleanup | null;
        tmpExtractFolder?: string;
    }): Promise<CompensationResidue[]> {
        const residue: CompensationResidue[] = [];

        // 1) 配置済みの tile・通常/512px サムネイル（新規 UID 配下のみ）
        //    削除できなければ **残留として申告する**。
        //    console.warn だけだと、タイル数百 MB が live path に残ったまま
        //    「完全に巻き戻した」と申告されてしまう（「補償は成功したことにできない」の違反）
        for (const p of handle.placedPaths ?? []) {
            try {
                await fs.remove(p);
            } catch (e) {
                residue.push({ kind: 'file', path: p, error: e instanceof Error ? e.message : String(e) });
            }
        }
        // 2) 新規 map 行
        //    同上。消せなければ孤児 map 行が残り slug registry も解放されない
        if (handle.mapUid) {
            try {
                await SqliteDataService.deleteMap(handle.mapUid);
            } catch (e) {
                residue.push({
                    kind: 'mapRow',
                    mapUid: handle.mapUid,
                    dbError: e instanceof Error ? e.message : String(e),
                });
            }
        }
        // 3) 今回作成した poi_sources 行（**成功した作成のみ**が対象。逆順）
        for (const uid of [...(handle.createdPoiUids ?? [])].reverse()) {
            try {
                await poiSourceService.delete(uid);
            } catch (e) {
                // 削除に到達できなかった → slug registry も解放されない ∴ 残留として申告する
                residue.push({
                    kind: 'poiSource',
                    poiSourceUid: uid,
                    dbError: e instanceof Error ? e.message : String(e),
                });
            }
        }
        // 4) 今回新規作成した asset
        if (handle.cleanupAssets) {
            residue.push(...(await handle.cleanupAssets()));
        }
        // 5) 展開先の一時フォルダ（tmpFolder/zip）。
        //    extractZip の最初に作られるが、失敗時は次回の取り込みまで残るため、ここで消す。
        //    消せなければ残留として申告する（残った展開物はファイル残留と同じ）
        if (handle.tmpExtractFolder) {
            try {
                await fs.remove(handle.tmpExtractFolder);
            } catch (e) {
                residue.push({
                    kind: 'file',
                    path: handle.tmpExtractFolder,
                    error: e instanceof Error ? e.message : String(e),
                });
            }
        }
        return residue;
    }

    /**
     * entries を展開先へ書く。地図 ZIP の取り込みの展開の本体。
     * 展開の前に、展開先の空きが展開後の宣言の合計に足りるかを確かめ（足りなければ 'insufficient-space'）、
     * 途中のディスクの失敗（ENOSPC）も同じ種類へ写す。win があれば、既存の進捗の窓（mapedit:taskProgress）へ
     * 書いた byte 数を出す。
     */
    async extractWithProgress(zip: ZipArchive, folder: string, win?: BrowserWindow, token?: ImportCancelToken): Promise<void> {
        const entries = zip.entries.filter((entry) => !entry.isDirectory);
        const total = entries.reduce((sum, entry) => sum + entry.size, 0);
        try {
            await assertFreeSpaceForExtraction(folder, total);
            let hook: ((bytesSoFar: number, chunkBytes: number) => void) | undefined;
            // 中断の要求は、大きな 1 ファイルの途中でもチャンクごとに見て止める（書きかけは展開が消し、作業フォルダは補償が消す）
            const interrupt = token ? () => { if (token.interrupted) throw MAP_IMPORT_INTERRUPTED; } : undefined;
            if (win) {
                const reporter = new ProgressReporter('mapedit:taskProgress', Math.max(1, total), 'dataupload.extracting', 'dataupload.extracting');
                reporter.setWindow(win);
                reporter.update(0, `0 / ${formatGiB(total)}`);
                let done = 0;
                hook = (_soFar, chunkBytes) => {
                    interrupt?.();
                    done += chunkBytes;
                    reporter.update(Math.min(done, Math.max(1, total)), `${formatGiB(done)} / ${formatGiB(total)}`);
                };
            } else if (interrupt) {
                hook = () => interrupt();
            }
            await zip.extractAll(folder, hook);
        } catch (error) {
            throw await mapNoSpaceError(error, folder, total);
        }
    }

    /** 取り込みごとに別の展開先（tmpFolder/zip/<uuid>）。地図 ZIP とアプリ ZIP が同じ置き場を使う。まだ作らない */
    newImportWorkFolder(): string {
        return path.join(this.folders.tmpFolder, 'zip', randomUUID());
    }

    async extractZip(zipFile: string, deps?: { limits?: Partial<MapArchiveLimits>; win?: BrowserWindow; token?: ImportCancelToken }): Promise<any> {
        const token = deps?.token;
        // 中断の確認点。中断が受理済みなら、ここで止める（作ったものは下の catch が逆順に戻す）
        const checkpoint = (): void => { if (token?.interrupted) throw MAP_IMPORT_INTERRUPTED; };
        const { tileFolder } = this.folders;
        // 展開先は取り込みごとに別のフォルダにする（tmpFolder/zip/<uuid>）。
        // 共有の tmpFolder/zip を使うと、並行した取り込みの一方の後片付け（補償）や
        // 開始時の削除が、もう一方の展開物を消してしまう
        const dataTmpFolder = this.newImportWorkFolder();

        // 補償ハンドル。作成に成功したものだけを積み、失敗時に逆順で巻き戻す
        const tx: MapImportTx = { placedPaths: [] };
        let restored: {
            pois: unknown[] | null;
            createdPoiUids: string[];
            cleanupAssets: PoiZipImportCleanup | null;
            warnings: string[];
        } | null = null;

        try {
            await fs.ensureDir(dataTmpFolder);

            // 入口の検査（大きさ → 末尾の記録 → 構造・安全・件数・展開後の大きさ → POI payload）。
            // **展開の前に、全 entry へ、無条件で**走る。中身は openImportableZip。
            // 展開は entry ごとにストリームで書き、実際に書いた byte が宣言を超えたら止める（zipArchive.ts）。
            // 失敗しても書きかけは作業フォルダごと下の補償が消す
            const { zip } = await this.openImportableZip(zipFile, deps?.limits);
            try {
                // アプリの ZIP を選び違えたときは、展開する前に止める（地図の取り込みでは開けない）
                if (zip.entries.some((entry) => !entry.isDirectory && appIdOfEntry(entry.name) !== null)) throw MAP_IMPORT_APP_ZIP;
                checkpoint();
                await this.extractWithProgress(zip, dataTmpFolder, deps?.win, token);
            } finally {
                await zip.close();
            }
            checkpoint();

            // 目録を先に読む。無ければ既定の中身（タイルと JSON）とみなす。
            // 壊れた目録・未知の version は「目録なし」と同じに扱わず 'Corrupt'（途中で切れた・別物の zip）
            let contents: MapExportOptions = { ...DEFAULT_MAP_EXPORT_OPTIONS };
            const manifestPath = path.join(dataTmpFolder, EXPORT_MANIFEST_NAME);
            if (fs.existsSync(manifestPath)) {
                try {
                    contents = parseExportManifest(await fs.readFile(manifestPath, 'utf8')).contents;
                } catch (e) {
                    if (e instanceof CorruptExportManifestError) {
                        console.error('[DataUploadService] export manifest is corrupt', e.message);
                        throw 'Corrupt';
                    }
                    throw e;
                }
            }

            const prepared = await this.prepareExtractedMap(dataTmpFolder, { contents });
            const { mapID, mapData } = prepared;
            checkpoint();

            // --- 準備 — 外部 POI を editor 正本形へ復元する ---
            // **map を保存する前**に行う。保存後だと、復元に失敗したとき既に map 行が
            // 出来ており補償対象が増える。復元が失敗した場合は restoreManagedPois が
            // 自前で asset / source を巻き戻して throw する（map 行はまだ無い）
            restored = await this.restoreManagedPois(zipFile, mapData);
            if (restored.warnings.length > 0) {
                console.warn('[DataUploadService] POI restore warnings:', restored.warnings);
            }
            if (restored.pois !== null) {
                // **常に配列へ復元する**（単独形へ戻さない）。搬出時点で単独形は1要素配列へ
                // 正規化済みであり、ZIP に単独形だったという情報が残らないため戻す余地がない。
                // かつ { poiUid } は非配列位置では読み戻せない（isPoiLayerRefAsWhole が
                // 上書きキーを追加要求するため）∴ 配列に限るのが構造的に安全である
                (mapData as any).pois = restored.pois;
            }

            // --- 地図 slug の解決 ---
            // 同名 slug を 'Exist' で拒否せず、POI import と同じ空き slug 解決へ揃える
            // (base, base-2 … base-100)。規則は共有 API resolveImportSlug が正本。
            //
            // 【解決は restoreManagedPois の **後** で行う】
            // slug は asset 種別を跨いで一意 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり) であり、POI 復元は同じ import の中で
            // poi_sources の slug を消費する。復元より前に解決すると、その結果は復元が
            // 走った時点で古くなり、createMap が自分自身の import に負ける。
            // 解決は **書込の直前** に置くのが唯一正しい位置である。
            //
            // 【slug の3系統を混同しない】
            //   読み出し (ZIP 内)   = 元 slug   … ZIP の中身は搬出時の名前のまま
            //   内部格納             = uid       … 資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり。既に slug 非依存
            //   DB / 返却 / 再搬出名 = 解決後 slug … 一意性の正本
            // 読みを解決後 slug にすると衝突時に NoTile/NoTmb へ化ける (ZIP にその名前は無い)。
            const resolvedSlug = await resolveImportSlug(mapID);
            if (resolvedSlug === null) throw 'Exist'; // base-100 まで枯渇
            // ここから先（地図の登録）は中断できない。中断の要求が先に届いていれば止め、届いていなければ確定する
            // （確定した後に届いた中断は受理されず、取り込んだ地図が残る）
            if (token && !token.tryCommit()) throw MAP_IMPORT_INTERRUPTED;

            // --- raw mapData をそのまま新規作成して、タイル・サムネイル・原画像を置く ---
            const uid = await this.placeExtractedMap(prepared, resolvedSlug, tx);
            const tileToPath = path.join(tileFolder, uid);

            // --- 原版の normalizeRequestData 相当 ---
            // store2HistMap で store 形式 → histMap 形式に変換。
            // byCompiled=true は MapEditService.request と同じ値。renderer は import 経路でも
            // 通常読み込み経路でも tins の各要素を Tin.setCompiled() へ渡すため、生 Compiled 形が要る
            // （byCompiled=false が返す Transform インスタンスは IPC の structured clone で
            // プロトタイプを失い、own-property も Compiled の形ではない）。
            // compiled を持たない層は createTinFromGcpsAsync が常に文字列 sentinel を返すため
            // byCompiled の影響を受けない
            const [histMap, tins] = await storeHandler.store2HistMap(mapData as any, true);
            // 返却する mapID は **解決後 slug**（DB の slug と一致させる）。
            // ZIP 内の読み出しに使った元 slug (mapID) とは別物である。
            (histMap as any).mapID  = resolvedSlug;
            (histMap as any).uid = uid;
            (histMap as any).revision = 1;
            (histMap as any).status = 'Update';

            // url_ の導出は共通実装 deriveRuntimeTileUrl() が正本
            // （MapEditService.normalizeRequestData と同一。二重実装の一本化）
            const url_ = await deriveRuntimeTileUrl(mapData, path.join(tileToPath, '0', '0'));
            if (url_) (histMap as any).url_ = url_;

            // 成功したら自分の展開先を片付ける（中身は移動済み。残りは置かなかった物だけ）。
            // 片付けに失敗しても取り込みは成功しているので、結果は変えずにログだけ残す
            await fs.remove(dataTmpFolder).catch((e: unknown) => {
                console.warn('[DataUploadService] could not remove the import work folder', e);
            });
            return { mapData: histMap, tins, requestedSlug: mapID };
        } catch (err: any) {
            // 中断は失敗ではない（利用者が頼んだこと）。ログにも失敗として残さない
            if (err !== MAP_IMPORT_INTERRUPTED) console.error('[DataUploadService] extractZip error', err);
            // ZIP の失敗（大きすぎる・展開後が大きすぎる・1 ファイルが大きすぎる・空き不足・壊れている）は、理由ごとの
            // 利用者向けのコードへ写す（MapEdit が固定文の i18n を出す）。原文は上の console.error だけ。
            // 重複名（duplicate-entry）は写さない（取り込みの安全検証の契約〔'Duplicate map package entry'〕を保つ。
            // MapEdit では汎用の文言になり原文は出ない）。それ以外（Exist・NoTile・NoTmb・ENOENT 等）も従来どおり
            //
            // POI payload の上限（1 枚の画像・1 件の文書が大きすぎる・件数が多すぎる）は **専用のコード**へ写す。
            // 汎用の error_upload（「地図データのインポートでエラーが発生しました。」）では
            // どの画像・文書が上限を超えたかが利用者に分からないため。判定は例外の kind（PoiPayloadLimitError）
            // で行い、message の字面は読まない（文面を直しただけで分岐が壊れるため）。
            // ZIP 側の件数・中央ディレクトリの上限（too-many-entries）は TooManyEntries。
            // POI payload の件数超過（PoiTooManyEntries）とは別コード
            const { message, errEntry, errIssue, errSpace } = describeImportError(err);
            const detail: Record<string, unknown> = {
                ...(errEntry !== undefined ? { errEntry } : {}),
                ...(errIssue !== undefined ? { errIssue } : {}),
                ...(errSpace !== undefined ? { errSpace } : {}),
            };

            // 補償し、**到達できなかったものを残留として申告する**。
            // 補償が全て到達した場合のみ従来どおり { err } を返す。
            // 残留が1件でもあれば residue を付ける ∴ 呼び出し側は 'residue' in result で
            // 部分ロールバックを判定できる。renderer の既存 arg.err 分岐は追加フィールドの
            // 影響を受けず無変更で通る
            const residue = [
                // restore 失敗経路で先に走った補償の残留（restored は null なので
                // ハンドルからは拾えない）。Error へ添えられたものを合流させる
                ...detachResidue(err),
                ...await this.compensate({
                    placedPaths: tx.placedPaths,
                    mapUid: tx.mapUid,
                    createdPoiUids: restored?.createdPoiUids,
                    cleanupAssets: restored?.cleanupAssets,
                    tmpExtractFolder: dataTmpFolder,
                }),
            ];
            if (residue.length > 0) {
                console.warn('[DataUploadService] 補償に到達できなかった残留物があります:', residue);
                return { err: message, ...detail, residue };
            }
            return { err: message, ...detail };
        }
    }

    /**
     * 展開済みの地図（`<root>/maps/<mapID>.json` と tiles/・tmbs/・originals/）を読み、検査し、
     * 取り込める形（PreparedMap）にする。**まだ何も登録・配置しない**（失敗しても残るものは無い）。
     * 地図 ZIP（extractZip）とアプリ ZIP（AppImportService）が共有する唯一の実装。
     * mapID を渡さなければ maps/ の最初の JSON を読む。
     */
    async prepareExtractedMap(
        root: string,
        options: { mapID?: string; contents: MapExportOptions },
    ): Promise<PreparedMap> {
        const dataTmpFolder = root;
        const { contents } = options;

        // maps/{mapID}.json を読む（原版と同じ）
        const mapTmpFolder = path.join(dataTmpFolder, 'maps');
        const tileTmpFolder = path.join(dataTmpFolder, 'tiles');
        const tmbTmpFolder  = path.join(dataTmpFolder, 'tmbs');
        const originalTmpFolder = path.join(dataTmpFolder, 'originals');

        // maps/ が無い・空なら決定的な 'NoJson'（従来は ENOENT 等の原文が出ていた）。
        // 地図の名前（mapID）が渡されたとき（アプリ ZIP は地図を複数持つ）は、その名前の JSON だけを読む
        let mapFile: string;
        if (options.mapID !== undefined) {
            mapFile = `${options.mapID}.json`;
            if (!fs.existsSync(path.join(mapTmpFolder, mapFile))) throw 'NoJson';
        } else {
            const mapFiles = fs.existsSync(mapTmpFolder)
                ? (await fs.readdir(mapTmpFolder)).filter((name) => name.toLowerCase().endsWith('.json'))
                : [];
            if (mapFiles.length === 0) throw 'NoJson';
            mapFile = mapFiles[0];
        }
        const mapID   = options.mapID ?? mapFile.split('.')[0];
        const mapPath = path.join(mapTmpFolder, mapFile);
        // IIIF のまま配る地図に手で入れたタイルの URL は取り込まない（url_ も作らない）
        let mapData: any;
        try {
            mapData = storeHandler.prepareImportedMap(withoutManualTileUrl(await fs.readJson(mapPath)));
        } catch (error) {
            // 対応点・必須エッジが三角網に合わない地図（MaplatEditor#375）は、どの層のどの点かを
            // 伝える専用のコードへ回す。その他の形式の不正は従来どおり 'Corrupt'
            if (tinInputIssuesFromError(error)) throw error;
            console.error('[DataUploadService] 地図 JSON の形式が不正です', error);
            throw 'Corrupt';
        }
        if (lacksRequiredAttribution(mapData)) throw 'AttributionRequired';

        // 配信先の URL の文字列を検査する。通らない地図は取り込まない
        // （取り込むと、保存も開き直しもできない地図ができる）。
        // 失敗の返し方は既存の文字列のコードに合わせる。
        const delivery = (mapData as any)?.delivery;
        if (
            delivery &&
            !(typeof delivery.url === 'string' && isAllowedDeliveryUrl(delivery.url))
        ) {
            throw 'Corrupt';
        }

        const tilePath  = path.join(tileTmpFolder, mapID);
        const tmbPath   = path.join(tmbTmpFolder, `${mapID}.jpg`);

        // --- バリデーション (slugはグローバル一意: 資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり) ---
        // 同名 slug は 'Exist' で拒否せず自動解決するため、ここでの slug 検査は
        // 無くなった。構造的な欠落 (タイル・サムネイル) だけを先に弾く。
        // 目録が「タイルを入れなかった」と言うときだけ欠けを許す。
        // 目録の無い zip（既定・旧い版の書き出し物）の欠けは従来どおり壊れた書き出し物として止める
        const hasTiles = fs.existsSync(tilePath);
        const hasTmb = fs.existsSync(tmbPath);
        if (contents.tiles) {
            // IIIF から配信する地図はタイルの実体を持たない ∴ タイルの欠けは正常として扱う
            // （url_ も作られない）。サムネイルは一覧の画像に使うため従来どおり要求する
            if (!hasTiles && !delivery) throw 'NoTile';
            if (!hasTmb)  throw 'NoTmb';
        }

        // 原画像（任意）。目録が「入れた」と言うのに無ければ壊れた zip
        let originalFrom: { path: string; ext: string } | null = null;
        if (fs.existsSync(originalTmpFolder)) {
            for (const name of await fs.readdir(originalTmpFolder)) {
                const parsed = path.parse(name);
                if (parsed.name !== mapID) continue;
                const ext = normalizeOriginalExt(parsed.ext.replace(/^\./, ''));
                if (!ext) continue;
                originalFrom = { path: path.join(originalTmpFolder, name), ext };
                break;
            }
        }
        if (contents.originals && !originalFrom) throw 'Corrupt';
        if (originalFrom) {
            // 置いた原画像と DB の拡張子を揃える（resolveRuntimeOriginal の extHint）
            (mapData as any).imageExtension = originalFrom.ext;
            delete (mapData as any).imageExtention;
        }

        return { mapID, mapData, contents, hasTiles, hasTmb, tilePath, tmbPath, tmbTmpFolder, originalFrom };
    }

    /**
     * 下ごしらえ済みの地図を登録し、タイル・サムネイル・原画像を置く。slug は解決済みの値を渡す。
     * 作った物は tx に積む（失敗したら呼び出し側が compensate で逆順に巻き戻す）。
     * options.existingUid を渡すと、新しい地図を作らずその地図を上書きする
     * （古いタイル・サムネイルは呼び出し側が先に退けておく。ここでは置き場の同名を消すだけ）。
     * 返すのは地図の uid。
     */
    async placeExtractedMap(
        prepared: PreparedMap,
        slug: string,
        tx: MapImportTx,
        options: { existingUid?: string } = {},
    ): Promise<string> {
        const { tileFolder, uiThumbnailFolder } = this.folders;
        const { mapID, mapData, hasTiles, hasTmb, tilePath, tmbPath, tmbTmpFolder, originalFrom } = prepared;

        // --- raw mapData をそのまま新規作成 (uidが採番される) ---
        // pois は復元済みの内部形（{poiUid, …上書き}）で永続化される
        // slug は解決後の値。data_json 側は normalizeMapDocument が mapID を
        // 落とすため、slug の正本は行の slug 列だけになる (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。
        let uid: string;
        if (options.existingUid) {
          // 既存の地図の上書き。uid・slug は変えず、中身だけを差し替える（その地図を参照するアプリは壊れない）。
          // map 行は新規に作っていないので tx.mapUid に入れない（補償が既存の行を消してしまう）
          uid = options.existingUid;
          await SqliteDataService.upsertMap(uid, slug, mapData);
        } else {
          try {
            ({ uid } = await SqliteDataService.createMap(slug, mapData));
          } catch (e: any) {
            // 解決後 slug が createMap 到達までに先取りされた (レース)。
            // 意味は枯渇と同じ「この slug では取り込めない」∴ 'Exist' へ写像し、
            // renderer の既存分岐へ載せる (再試行すれば次の候補で成功する)。
            //
            // 【この写像を外側 catch に置いてはならない】
            // createMap より前に走る restoreManagedPois も POI ソースの slug 衝突で
            // 同じ 'Slug already in use' を投げ得る。外側で message を見ると
            // **POI 復元の失敗を地図 slug のレースとして誤ラベルする**。
            if (e?.kind === 'slug-reservation-conflict'
                || /^Slug already in use: /.test(String(e?.message ?? ''))) {
              throw 'Exist';
            }
            throw e; // それ以外の createMap 失敗は従来どおり message のまま
          }
          tx.mapUid = uid;
        }

        // 内部ファイル(tiles/tmbs)はuidキーに置く (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。zip内はslug名
        const tileToPath = path.join(tileFolder, uid);
        const tmbToPath  = path.join(uiThumbnailFolder, `${uid}.jpg`);

        // タイルとサムネイルを移動（目録が外したものは無いまま登録する）
        if (hasTiles) {
            await fs.remove(tileToPath);
            await fs.move(tilePath, tileToPath);
            tx.placedPaths.push(tileToPath);
        }
        if (hasTmb) {
            await fs.remove(tmbToPath);
            await fs.move(tmbPath, tmbToPath);
            tx.placedPaths.push(tmbToPath);
        }

        // 原画像は originals/<新しい uid>.<ext> へ置く（資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり: 内部は uid・zip 内は slug）
        if (originalFrom) {
            const originalToPath = path.join(SettingsService.get('saveFolder') as string, 'originals', `${uid}.${originalFrom.ext}`);
            await fs.ensureDir(path.dirname(originalToPath));
            await fs.remove(originalToPath);
            await fs.move(originalFrom.path, originalToPath);
            tx.placedPaths.push(originalToPath);
        }

        // 512px サムネイル。**旧 ZIP 互換のため入力に無い場合は保存対象なし**として扱う。
        // 入力の拡張子は交換形式の世代によって異なるため候補から 1 件だけ拾い、
        // 正規形（thumb512PathFor が返す唯一のパス）へ置く。正規形以外で来たものは transcode する
        // （＝受け取った時点で正規化し、以後は読み込み側に分岐を残さない）。
        const tmb512ToRel = thumb512PathFor(thumb52PathFor(uid, 'jpg'));
        const tmb512FromRel = thumb512PathFor(thumb52PathFor(mapID, 'jpg'));
        if (tmb512ToRel && tmb512FromRel) {
            const tmb512ToPath = path.join(uiThumbnailFolder, path.posix.basename(tmb512ToRel));
            // ZIP 内の名前は slug（mapID）キー。stem は派生規約から導き、拡張子だけを候補で差し替える
            const fromStem = path.posix.basename(tmb512FromRel).replace(/\.[^.]+$/, '');
            for (const ext of THUMB_512_IMPORT_EXT_CANDIDATES) {
                const candidate = path.join(tmbTmpFolder, `${fromStem}.${ext}`);
                if (!fs.existsSync(candidate)) continue;
                await fs.remove(tmb512ToPath);
                if (ext === (THUMB_512_EXT ?? 'jpg')) {
                    await fs.move(candidate, tmb512ToPath);
                } else {
                    await transcodeImage(candidate, tmb512ToPath);
                    await fs.remove(candidate);
                }
                tx.placedPaths.push(tmb512ToPath);
                break;
            }
        }

        return uid;
    }

    /**
     * ZIP の取り込みの入口の検査。地図 ZIP（extractZip）とアプリ ZIP（AppImportService）が同じ検査を通す
     * 唯一の入口で、開いた ZipArchive と ZIP の大きさを返す（閉じるのは呼び出し側）。
     * 開く前の検査（大きさ・末尾の記録。openZipArchive）と、開いた後・展開の前の検査
     * （構造・安全・件数・展開後の大きさ・POI payload）を、この順に行う。検査に落ちたときは自分で閉じる。
     */
    async openImportableZip(
        zipFile: string,
        limits?: Partial<MapArchiveLimits>,
    ): Promise<{ zip: ZipArchive; zipSize: number }> {
        // 大きさ（20 GiB）と末尾の記録（EOCD・ZIP64 EOCD の件数と中央ディレクトリの大きさ）を、中央ディレクトリを読む前に検査する。
        // 超えたら ZipImportError('too-large')・('too-many-entries')、壊れていたら 'corrupt'
        // （外側の catch が利用者向けのコード 'TooLarge'・'TooManyEntries'・'Corrupt' へ写す）
        const zip = await openZipArchive(zipFile, 'Map package');
        try {
            return { zip, zipSize: this.assertOpenedZip(zip, limits) };
        } catch (error) {
            await zip.close();
            throw error;
        }
    }

    private assertOpenedZip(zip: ZipArchive, limits?: Partial<MapArchiveLimits>): number {
        const zipSize = zip.size;

        // 安全検証は **展開（extractAll）の前** に、**全 entry へ**、
        // **無条件で** 走らせる。
        //
        // 展開は全 entry を名前のとおりにファイルシステムへ書くため、
        // 危険 entry が実際に書き込まれるのは展開の 1 行である。一方 map JSON を読めるのは
        // 展開の後であり、外部 POI 参照から検証対象を絞る設計では **書き込みに間に合わない**。
        // 参照されないタイル位置に仕込まれた `..` や symlink も展開時には等しく危険であり、
        // 「参照しないから安全」ではない。∴ dests とも pois/ の有無とも無関係に走らせる。
        //
        // 読み取りの部品（yauzl・zipArchive.ts）の名前の検査には依存しない（部品は名前を検査せずに返す）。
        // 呼び出し側で明示的に検証する。
        //
        // ここで throw しても **まだファイルを1つも書いていない**（配置されたものはない）。
        // 展開先の一時フォルダだけが空のまま残るため、外側の補償がそれを消す
        // （消せなければ residue として申告される）。
        const entryInfos = zipEntryInfos(zip, 'map package');
        assertArchiveStructure(entryInfos, zipSize, 'map package');
        assertSafeArchiveEntries(entryInfos, 'map package');
        // 展開後の合計の上限は ZIP の大きさに比例して上がる（下限は従来の 12 GiB。mapDeclaredBytesCap）。
        // 呼び出し側が渡した上限（試験用）は、これより優先する
        assertMapArchiveLimits(entryInfos, zipSize, {
            ...MAP_ARCHIVE_LIMITS,
            maxDeclaredBytes: mapDeclaredBytesCap(zipSize),
            ...limits,
        });

        // POI payload（pois/・imgs/）の **1 枚 20 MiB と 512 件**の検査も、
        // **展開の前に** isPoiPayloadEntry で絞った entry へ当てる（合計の上限は掛けない。
        // 方針と根拠は src/utils/poiPackage.ts の assertPoiPayloadLimits の注釈）。
        //
        // 展開後の restoreManagedPois → importManagedPoiDocuments の検査だけでは、
        // **外部 POI 文書を参照しない地図では検査そのものが省略され**、上限を超えた
        // 同梱ファイルがそのまま展開される。展開後に拒否しても既に書かれたファイルは
        // 消えないため、entry 一覧（中央ディレクトリの宣言サイズ）でしか効かない。
        //
        // 失敗のコードは展開後の検査と同じ（catch が PoiPayloadLimitError を
        // 'PoiImageTooLarge' / 'PoiTooManyEntries' へ写す。message の字面は読まない）。
        assertPoiPayloadLimits(
            entryInfos.filter((info) => isPoiPayloadEntry(info.name)),
            { applyTotalLimit: false },
        );
        return zipSize;
    }
}

export default new DataUploadService();
