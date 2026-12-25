// #98・#116・#119: ZIP の取り込みの共通の検査と、読み取りの例外の判定。
//
// - assertZipImportSize: ZIP ファイルそのものの大きさの上限。ストリーミングで読む（electron/utils/zipArchive.ts）ので
//   全体をメモリへ載せない。上限は「実際に扱える大きさ」で決める（ZIP_IMPORT_MAX_BYTES の注釈）。
//   超えたら決定的なエラー（ZipImportError 'too-large'）にする。
// - inspectZipImportable: 大きさに加え、ZIP の末尾（EOCD・ZIP64 EOCD）の件数と中央ディレクトリの大きさを
//   中央ディレクトリを読む前に検査する（件数を細工した ZIP でメモリが尽きるため）。
//   ZIP を開く唯一の入口 openZipArchive（zipArchive.ts）がこれを通す。
// - assertFreeSpaceForExtraction: 展開の前に、展開先の空きが展開後の宣言の合計に足りるかを確かめる。
// - classifyZipReadError: 「ZIP が壊れている」ことを示す例外だけを判定し、利用者向けのコードへ写す材料にする。
//   ZIP の読み取りの例外は zipArchive.ts が ZipImportError('corrupt') へ写す。圧縮データの破損は
//   zlib の例外（code が 'Z_' で始まる、または ERR_ZLIB 系）。
//   重複名は PoiPackageService.zipEntryInfos が `Duplicate <kind> entry` へ写したもの。
//   利用者の操作による失敗（ENOENT・権限等）は判定しない（null）。「壊れた ZIP」と誤って出さない。
//
// 利用者に見せる文言は i18n の固定文で、例外の原文（ファイルのパス等を含みうる）は
// 呼び出し側が console.error／main のログへだけ出す。
//
// このモジュールは electron を import しない（smoke の vite バンドルでスタブを要さない）。
import fs from 'fs-extra';
import { open as openFile, statfs, type FileHandle } from 'fs/promises';

// 地図 ZIP・アプリ ZIP の大きさの上限（#119）。
//
// 2 GiB だったのは adm-zip が ZIP 全体を 1 つの Buffer へ読むため。今は中央ディレクトリを先に読み、
// entry ごとにストリームで展開する（zipArchive.ts）ので、ZIP の大きさでメモリは増えない。
// 20 GiB の根拠（2026-12 実測・README の「取り込みの上限」）:
// - 書き出しの側（zipWriter.ts）は ZIP64 で 2 GiB を超える ZIP を作れる（1 ファイルは 4 GiB 未満）。
//   公開サンプルの地図（盛岡 3 枚・約 560 ファイル）の ZIP は数百 MB で、20 GiB はその数十倍、従来の上限の 10 倍。
// - 展開後の合計は mapDeclaredBytesCap（下）。ZIP 1 GiB あたり約 5.5 GiB を上限とするので、20 GiB の ZIP は
//   最大で約 110 GiB まで展開される。展開は作業フォルダ（設定の tmpFolder）へ書くため、
//   空き容量は展開後の大きさ以上が要る（足りなければ書き込みの失敗で止まり、書いた分は消す）。
//   作業フォルダと保存先が別のボリュームのときは、置くときのコピーのために最大でその倍が要る。
export const ZIP_IMPORT_MAX_BYTES = 20 * 1024 * 1024 * 1024;

// POI 単体のパッケージ（importPoiZip）の上限は従来のまま 2 GiB。展開後の合計が 1 GiB（POI_PACKAGE_MAX_EXPANDED_BYTES）を
// 超えるものは受け付けないので、これより大きな ZIP を読めるようにしても使い道が無い。
export const POI_ZIP_IMPORT_MAX_BYTES = 2 * 1024 * 1024 * 1024;

// 地図 ZIP を展開する前の上限。どれも宣言サイズで判定する（宣言が書かれる量の上限であることは
// src/utils/poiPackage.ts の assertArchiveStructure が保証する）。さらに展開では実際に書いた byte を数え、
// 宣言を超えた時点で止める（zipArchive.ts の EntryVerifier）。∴ 宣言を偽っても、書かれる量は宣言の合計を超えない。
//
// - maxEntries: 受け付ける原画像の上限から求めた正当な最大 約 12,216 件の 4 倍を切り上げ
// - maxDeclaredBytes: 展開後の合計の下限値。正当な ZIP の最大（2 GiB × タイル主体の比 1.37 ≒ 2.74 GiB）の
//   4 倍を切り上げた値で、ZIP が大きいときは mapDeclaredBytesCap が ZIP の大きさに比例して引き上げる
// - maxRatio: 実データの最大 19.85（JSON だけの ZIP）の 4 倍を切り上げ。
//   宣言の総量が ratioFloorBytes 以上のときだけ見る（小さな ZIP が膨らんでも守るものが無い）
// - maxEntryBytes: 1 ファイルの上限。書き出しの側が書ける 1 ファイルの上限（4 GiB 未満。zipWriter.ts は
//   0xFFFFFFFF バイト以上を拒む）に揃える。以前は 2 GiB 未満で、これは adm-zip が 1 entry を 1 回の
//   writeSync で書く都合だった。ストリームで書く今は不要で、書き出せるのに読み戻せない大きさを無くす
export type MapArchiveLimits = {
  maxEntries: number;
  maxDeclaredBytes: number;
  ratioFloorBytes: number;
  maxRatio: number;
  maxEntryBytes: number;
};

export const MAP_ARCHIVE_LIMITS: Readonly<MapArchiveLimits> = {
  maxEntries: 50_000,
  maxDeclaredBytes: 12 * 1024 ** 3,
  ratioFloorBytes: 1 * 1024 ** 3,
  maxRatio: 80,
  maxEntryBytes: 4 * 1024 ** 3 - 1,
};

// 展開後の合計の上限を ZIP の大きさに比例させる係数。正当な ZIP の展開後は ZIP の約 1.37 倍（タイル主体）で、
// maxDeclaredBytes と同じく 4 倍の余裕を取って 5.5（= 4 × 1.37 を切り上げ）。
// 2 GiB の ZIP では 11 GiB となり下限の 12 GiB が効くので、従来の上限（12 GiB）は ZIP が 2.2 GiB 以下の間は変わらない。
export const MAP_ARCHIVE_DECLARED_BYTES_PER_ARCHIVE_BYTE = 5.5;

/** ZIP の大きさ（byte）から決める、展開後の宣言サイズの合計の上限。下限は MAP_ARCHIVE_LIMITS.maxDeclaredBytes */
export function mapDeclaredBytesCap(archiveBytes: number): number {
  return Math.max(
    MAP_ARCHIVE_LIMITS.maxDeclaredBytes,
    Math.ceil(archiveBytes * MAP_ARCHIVE_DECLARED_BYTES_PER_ARCHIVE_BYTE),
  );
}

// - too-large          ZIP ファイルそのものが上限（ZIP_IMPORT_MAX_BYTES）を超えた
// - expands-too-large  展開後の宣言の合計・展開率が上限を超えた
// - entry-too-large    1 ファイルが上限（maxEntryBytes）を超えた（読み出しの上限を超えた entry も）
// - insufficient-space 展開先の空きが、展開後の宣言の合計に足りない（detail に必要な大きさと空き）
export type ZipImportErrorKind =
  | 'too-large'
  | 'corrupt'
  | 'duplicate-entry'
  | 'too-many-entries'
  | 'expands-too-large'
  | 'entry-too-large'
  | 'insufficient-space';

export class ZipImportError extends Error {
  /** insufficient-space のときの、必要な大きさと空き（byte） */
  detail?: { requiredBytes: number; freeBytes: number };

  constructor(public readonly kind: ZipImportErrorKind, message: string) {
    super(message);
    this.name = 'ZipImportError';
  }
}

// 展開先の空きの余裕。展開の途中で作る小さなファイル・ディレクトリの分
const FREE_SPACE_MARGIN_BYTES = 64 * 1024 * 1024;

/**
 * 展開の前に、展開先（folder の置かれたボリューム）の空きが展開後の宣言の合計に足りるかを確かめる。
 * 足りなければ ZipImportError('insufficient-space')（detail に必要な大きさと空き）。
 * statfs が使えない環境では確かめずに進める（途中の書き込みの失敗は mapNoSpaceError が同じ種類へ写す）。
 */
export async function assertFreeSpaceForExtraction(folder: string, requiredBytes: number): Promise<void> {
  let freeBytes: number;
  try {
    const stats = await statfs(folder);
    freeBytes = Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return;
  }
  if (!Number.isFinite(freeBytes)) return;
  if (freeBytes < requiredBytes + FREE_SPACE_MARGIN_BYTES) {
    throw insufficientSpace(requiredBytes, freeBytes);
  }
}

function insufficientSpace(requiredBytes: number, freeBytes: number): ZipImportError {
  const error = new ZipImportError(
    'insufficient-space',
    `Not enough free space to extract: ${requiredBytes} bytes needed, ${freeBytes} bytes free`,
  );
  error.detail = { requiredBytes, freeBytes };
  return error;
}

/**
 * 展開中のディスクの失敗（ENOSPC・EDQUOT）を、空き不足の ZipImportError へ写す。それ以外はそのまま。
 * folder の空きを測り直して detail に入れる（測れなければ 0）。
 */
export async function mapNoSpaceError(error: unknown, folder: string, requiredBytes: number): Promise<unknown> {
  const code = (error as { code?: unknown } | null)?.code;
  if (code !== 'ENOSPC' && code !== 'EDQUOT') return error;
  let freeBytes: number;
  try {
    const stats = await statfs(folder);
    freeBytes = Number(stats.bavail) * Number(stats.bsize);
  } catch {
    freeBytes = 0;
  }
  return insufficientSpace(requiredBytes, Number.isFinite(freeBytes) ? freeBytes : 0);
}

// ZIP を開く前に呼ぶ。超えたら ZipImportError('too-large')。読んだ大きさを返す。
// fs.stat の失敗（ENOENT 等）はそのまま投げる（壊れた ZIP ではない）。
export async function assertZipImportSize(
  zipPath: string,
  label: string,
  maxBytes: number = ZIP_IMPORT_MAX_BYTES,
): Promise<number> {
  const size = (await fs.stat(zipPath)).size;
  if (size > maxBytes) {
    throw new ZipImportError(
      'too-large',
      `${label} is too large to import: ${size} bytes exceeds the ${maxBytes} byte limit`,
    );
  }
  return size;
}

// 地図 ZIP の展開の前に呼ぶ。超えたら ZipImportError（'too-many-entries'・'entry-too-large'・'expands-too-large'）。
export function assertMapArchiveLimits(
  entries: readonly { size: number }[],
  archiveBytes: number,
  limits: Readonly<MapArchiveLimits> = MAP_ARCHIVE_LIMITS,
): void {
  if (entries.length > limits.maxEntries) {
    throw new ZipImportError(
      'too-many-entries',
      `Map package has too many entries: ${entries.length} exceeds ${limits.maxEntries}`,
    );
  }
  let declaredBytes = 0;
  for (const entry of entries) {
    if (entry.size > limits.maxEntryBytes) {
      throw new ZipImportError(
        'entry-too-large',
        `Map package entry is too large: ${entry.size} bytes exceeds ${limits.maxEntryBytes}`,
      );
    }
    declaredBytes += entry.size;
  }
  if (declaredBytes > limits.maxDeclaredBytes) {
    throw new ZipImportError(
      'expands-too-large',
      `Map package expands too large: ${declaredBytes} bytes exceeds ${limits.maxDeclaredBytes}`,
    );
  }
  if (
    declaredBytes >= limits.ratioFloorBytes &&
    archiveBytes > 0 &&
    declaredBytes / archiveBytes > limits.maxRatio
  ) {
    throw new ZipImportError(
      'expands-too-large',
      `Map package expands too much: ${declaredBytes} bytes from ${archiveBytes} bytes`,
    );
  }
}

// ---- 中央ディレクトリの件数・大きさの検査（中央ディレクトリを読む前） ----
//
// ZIP を開く側は EOCD（ZIP64 なら ZIP64 EOCD）の件数を信じて、その数だけ entry の物を作る。
// 件数を細工した ZIP（数十 MB で 100 万件）を渡すと、メモリが尽きて main が異常終了する
// （2026-11 の adm-zip の実測。yauzl も件数のぶん読み進めるので同じ）。
// ∴ ファイルの末尾だけを読み、件数と中央ディレクトリの大きさを上限と照らす。
// 開いた後は zipArchive.ts が、ここで読んだ件数・位置と開いた側が読んだものの一致を確かめ、
// 中央ディレクトリを宣言の大きさより先まで読み進めない。
//
// 上限の根拠（2026-11 実測）:
// - 実物: 公開サンプルの地図（盛岡 3 枚）のタイルは最大 553 件で、地図 ZIP は JSON・サムネイルを足して
//   約 560 件。アプリの書き出しは 17〜19 件。POI パッケージは 512 件が上限（POI_PACKAGE_MAX_ENTRIES）
// - adm-zip の実測（旧実装）: 件数だけのメモリは 1 件あたり約 9 KB（600 件でヒープ 11 MB・5 万件で 459 MB・
//   15 万件で 1.3 GB）。100 万件は 4 GB のヒープでもメモリ切れで落ちる
// - maxEntries: 50,000。実物の最大（約 560 件）の約 90 倍で、正当な地図 ZIP の理論上の最大
//   約 12,216 件（MAP_ARCHIVE_LIMITS の根拠）の約 4 倍。開いた後の MAP_ARCHIVE_LIMITS.maxEntries と同じ値に
//   揃える（それより多い ZIP は開いた直後に拒まれるので、開く前に拒んでも失うものが無い）
// - maxCentralDirectoryBytes: 16 MiB。実物は 1 件あたり最大 83〜91 バイトで、5 万件 × 91 ≒ 4.3 MiB の
//   約 4 倍（実物の最大 約 560 件 × 91 ≒ 50 KB の 300 倍超）。名前を長くして件数の上限をすり抜ける ZIP を止める
export type ZipCentralDirectoryLimits = {
  maxEntries: number;
  maxCentralDirectoryBytes: number;
};

export const ZIP_CENTRAL_DIRECTORY_LIMITS: Readonly<ZipCentralDirectoryLimits> = {
  maxEntries: 50_000,
  maxCentralDirectoryBytes: 16 * 1024 * 1024,
};

const EOCD_SIG = 0x06054b50;
const EOCD_SIZE = 22;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_LOCATOR_SIZE = 20;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_EOCD_MIN_SIZE = 56;
// 中央ディレクトリの 1 件の固定部（名前・extra・コメントを除く）
const CENTRAL_HEADER_MIN_SIZE = 46;
// EOCD は末尾 22 バイト＋コメント（最大 65,535 バイト）の範囲にある
const EOCD_SEARCH_BYTES = EOCD_SIZE + 0xffff;
// ZIP64 EOCD の可変部（extensible data）の上限。正当な書き手は使わない
const ZIP64_EXTENSIBLE_MAX = 0xffff;

export type ZipCentralDirectoryInfo = {
  entries: number;
  centralDirectoryBytes: number;
  centralDirectoryOffset: number;
  zip64: boolean;
};

/**
 * position から length byte を読む。ファイルの終わりで止まったときは、読めた分だけの Buffer を返す。
 * 読み取り元（FileHandle でも fd でも）は read(buffer, offset, length, position) → 読めた byte 数 で渡す。
 */
export async function readFullyAt(
  read: (buffer: Buffer, offset: number, length: number, position: number) => Promise<number>,
  position: number,
  length: number,
): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const bytesRead = await read(buffer, done, length - done, position + done);
    if (bytesRead === 0) break;
    done += bytesRead;
  }
  return done === length ? buffer : buffer.subarray(0, done);
}

const readAt = (handle: FileHandle, position: number, length: number): Promise<Buffer> =>
  readFullyAt(async (buffer, offset, count, at) => (await handle.read(buffer, offset, count, at)).bytesRead, position, length);

function corrupt(label: string, reason: string): ZipImportError {
  return new ZipImportError('corrupt', `${label} has a broken end of central directory: ${reason}`);
}

function toSafeNumber(value: bigint, label: string, field: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw corrupt(label, `${field} is out of range`);
  return Number(value);
}

// ZIP の末尾（EOCD・ZIP64 EOCD）だけを読み、中央ディレクトリの件数・大きさ・位置を返す。
// 壊れた／矛盾した値は ZipImportError('corrupt')。ファイル全体はメモリに読まない。
export async function readZipCentralDirectoryInfo(
  zipPath: string,
  label: string,
): Promise<ZipCentralDirectoryInfo> {
  const handle = await openFile(zipPath, 'r');
  try {
    const fileSize = (await handle.stat()).size;
    if (fileSize < EOCD_SIZE) throw corrupt(label, 'file is too short');

    // 末尾から前へ向かって最初に見つかった EOCD の署名を使う（yauzl の走査と同じ。
    // 開いた側が別の記録を読む形は、zipArchive.ts が件数と中央ディレクトリの位置の一致で止める）
    const tailLength = Math.min(fileSize, EOCD_SEARCH_BYTES + ZIP64_LOCATOR_SIZE);
    const tailStart = fileSize - tailLength;
    const tail = await readAt(handle, tailStart, tailLength);
    let eocdAt = -1;
    const searchFloor = Math.max(0, tail.length - EOCD_SEARCH_BYTES);
    for (let i = tail.length - EOCD_SIZE; i >= searchFloor; i--) {
      if (tail[i] === 0x50 && tail.readUInt32LE(i) === EOCD_SIG) {
        eocdAt = i;
        break;
      }
    }
    if (eocdAt < 0) throw corrupt(label, 'signature not found');
    const eocdOffset = tailStart + eocdAt;
    const commentLength = tail.readUInt16LE(eocdAt + 20);
    if (eocdOffset + EOCD_SIZE + commentLength > fileSize) throw corrupt(label, 'comment overruns the file');

    const diskNumber = tail.readUInt16LE(eocdAt + 4);
    const cdDisk = tail.readUInt16LE(eocdAt + 6);
    const entriesOnDisk = tail.readUInt16LE(eocdAt + 8);
    const entriesTotal = tail.readUInt16LE(eocdAt + 10);
    let centralDirectoryBytes = tail.readUInt32LE(eocdAt + 12);
    let centralDirectoryOffset = tail.readUInt32LE(eocdAt + 16);
    let entries = Math.max(entriesOnDisk, entriesTotal);
    // 中央ディレクトリが始まれる最後の位置（EOCD の直前。ZIP64 なら ZIP64 EOCD の直前）
    let directoryEnd = eocdOffset;
    let zip64 = false;

    const locatorAt = eocdAt - ZIP64_LOCATOR_SIZE;
    if (locatorAt >= 0 && tail.readUInt32LE(locatorAt) === ZIP64_LOCATOR_SIG) {
      zip64 = true;
      const locatorOffset = tailStart + locatorAt;
      const zip64Disk = tail.readUInt32LE(locatorAt + 4);
      const recordOffset = toSafeNumber(tail.readBigUInt64LE(locatorAt + 8), label, 'ZIP64 record offset');
      const totalDisks = tail.readUInt32LE(locatorAt + 16);
      if (zip64Disk !== 0 || totalDisks > 1) throw corrupt(label, 'multi-disk ZIP64 is not supported');
      if (recordOffset + ZIP64_EOCD_MIN_SIZE > locatorOffset) throw corrupt(label, 'ZIP64 record is out of range');
      const record = await readAt(handle, recordOffset, ZIP64_EOCD_MIN_SIZE);
      if (record.length < ZIP64_EOCD_MIN_SIZE || record.readUInt32LE(0) !== ZIP64_EOCD_SIG) {
        throw corrupt(label, 'ZIP64 record signature not found');
      }
      // 記録の大きさ（先頭 12 バイトを除く）。記録は locator の直前で終わる（間に何も挟まない）
      const recordSize = toSafeNumber(record.readBigUInt64LE(4), label, 'ZIP64 record size');
      if (recordSize < ZIP64_EOCD_MIN_SIZE - 12 || recordOffset + 12 + recordSize !== locatorOffset) {
        throw corrupt(label, 'ZIP64 record size is inconsistent');
      }
      const extensibleBytes = recordSize - (ZIP64_EOCD_MIN_SIZE - 12);
      if (extensibleBytes > ZIP64_EXTENSIBLE_MAX) throw corrupt(label, 'ZIP64 extensible data is too large');
      const disk64 = record.readUInt32LE(16);
      const cdDisk64 = record.readUInt32LE(20);
      if (disk64 !== 0 || cdDisk64 !== 0) throw corrupt(label, 'multi-disk ZIP64 is not supported');
      const entriesOnDisk64 = toSafeNumber(record.readBigUInt64LE(24), label, 'ZIP64 entry count');
      const entriesTotal64 = toSafeNumber(record.readBigUInt64LE(32), label, 'ZIP64 entry count');
      entries = Math.max(entriesOnDisk64, entriesTotal64);
      centralDirectoryBytes = toSafeNumber(record.readBigUInt64LE(40), label, 'ZIP64 directory size');
      centralDirectoryOffset = toSafeNumber(record.readBigUInt64LE(48), label, 'ZIP64 directory offset');
      directoryEnd = recordOffset;
    } else if (diskNumber !== 0 || cdDisk !== 0) {
      throw corrupt(label, 'multi-disk ZIP is not supported');
    }

    if (centralDirectoryOffset + centralDirectoryBytes > directoryEnd) {
      throw corrupt(label, 'central directory overruns the end record');
    }
    // 1 件は少なくとも 46 バイト。件数に見合わない小さな中央ディレクトリは矛盾
    if (entries * CENTRAL_HEADER_MIN_SIZE > centralDirectoryBytes) {
      throw corrupt(label, `${entries} entries do not fit in ${centralDirectoryBytes} bytes`);
    }
    return { entries, centralDirectoryBytes, centralDirectoryOffset, zip64 };
  } finally {
    await handle.close();
  }
}

// 中央ディレクトリを読む前に呼ぶ。件数か中央ディレクトリの大きさが上限を超えたら
// ZipImportError('too-many-entries')、末尾の記録が壊れていたら ZipImportError('corrupt')。
export async function assertZipCentralDirectory(
  zipPath: string,
  label: string,
  limits: Readonly<ZipCentralDirectoryLimits> = ZIP_CENTRAL_DIRECTORY_LIMITS,
): Promise<ZipCentralDirectoryInfo> {
  const info = await readZipCentralDirectoryInfo(zipPath, label);
  if (info.entries > limits.maxEntries) {
    throw new ZipImportError(
      'too-many-entries',
      `${label} has too many entries: ${info.entries} exceeds ${limits.maxEntries}`,
    );
  }
  if (info.centralDirectoryBytes > limits.maxCentralDirectoryBytes) {
    throw new ZipImportError(
      'too-many-entries',
      `${label} has too large a central directory: ${info.centralDirectoryBytes} bytes exceeds ` +
        `${limits.maxCentralDirectoryBytes}`,
    );
  }
  return info;
}

// ZIP の取り込みの入口の検査。ZIP を開く **すべての** 取り込み経路が openZipArchive（zipArchive.ts）を通り、
// その中でこれを呼ぶ（DataUploadService.extractZip・restorePoiDocuments・AppImportService、
// PoiPackageService.importPoiZip・importManagedPoiDocuments）。
// 大きさ → 末尾の記録（件数・中央ディレクトリ）の順に見る。読んだ ZIP の大きさと末尾の記録を返す。
export async function inspectZipImportable(
  zipPath: string,
  label: string,
  maxBytes: number = ZIP_IMPORT_MAX_BYTES,
): Promise<{ size: number; central: ZipCentralDirectoryInfo }> {
  const size = await assertZipImportSize(zipPath, label, maxBytes);
  const central = await assertZipCentralDirectory(zipPath, label);
  return { size, central };
}

const DUPLICATE_ENTRY = /^Duplicate .* entry(?:: .*)?$/s;

export function classifyZipReadError(error: unknown): ZipImportError | null {
  if (error instanceof ZipImportError) return error;
  if (!(error instanceof Error)) return null;
  const message = error.message ?? '';
  if (DUPLICATE_ENTRY.test(message)) return new ZipImportError('duplicate-entry', message);
  const code = (error as { code?: unknown }).code;
  // Z_ と ERR_ZLIB は zlib の例外（圧縮データの破損）。ERR_BUFFER_TOO_LARGE は展開後の大きさを偽った entry で出る
  if (
    typeof code === 'string' &&
    (code.startsWith('Z_') || code.startsWith('ERR_ZLIB') || code === 'ERR_BUFFER_TOO_LARGE')
  ) {
    return new ZipImportError('corrupt', message);
  }
  return null;
}
