// #119: ZIP の読み取りの唯一の部品。中央ディレクトリを先に読み、entry ごとにストリームで展開する。
//
// 以前は adm-zip で ZIP 全体を 1 つの Buffer へ読んでいたため、2 GiB を超える ZIP を開けなかった。
// 今は yauzl（MIT・依存は pend のみ・ZIP64 対応）で、ファイルの末尾の記録と中央ディレクトリだけを読み、
// 中身は必要な entry だけを fd から読み出して展開する。ZIP の大きさでメモリは増えない。
//
// この部品が守ること（取り込みの安全の要。弱めない）:
// - 開く前に zipImportGuard.inspectZipImportable で ZIP の大きさ・件数・中央ディレクトリの大きさを検査する。
//   開いた後は、検査で読んだ件数と中央ディレクトリの位置が、yauzl の読んだものと一致することを確かめ、
//   中央ディレクトリを宣言された大きさより先へ読み進めない（宣言を偽って大きな領域を読ませない）。
// - 名前は検査せずに返す（検査は assertSafeArchiveEntries。../・絶対パス・symlink・重複・予約名を拒む）。
//   yauzl の名前の検査と復号は使わない（decodeStrings: false）。検査の失敗の種類と文言を従来のまま保つため。
//   復号は従来どおり UTF-8。
// - 宣言された大きさを信じない。展開は実際に出てきた byte を数え、宣言を 1 byte でも超えたら止める
//   （圧縮爆弾でも、書かれる量は宣言の合計を超えない）。終わりで byte 数と CRC-32 が宣言と一致しなければ壊れた ZIP。
// - 失敗・中断では、書きかけのファイルをその場で消す。
// - 壊れた ZIP の例外はすべて ZipImportError('corrupt') へ写す。ファイルシステムの失敗（ENOENT・ENOSPC 等）は
//   壊れた ZIP と判定せずそのまま投げる。呼び出し側の中断（文字列等の例外）もそのまま投げる。
//
// このモジュールは electron を import しない（smoke の vite バンドルでスタブを要さない）。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import yauzl from 'yauzl';
import type { PoiPackageEntryInfo } from '../../src/utils/poiPackage';
import { ZIP_IMPORT_MAX_BYTES, ZipImportError, inspectZipImportable } from './zipImportGuard';

/** 中央ディレクトリの 1 件。size・compressedSize・method は宣言の値（検査の入力）。 */
export interface ZipEntry extends PoiPackageEntryInfo {
  readonly isDirectory: boolean;
  /** 宣言の CRC-32（展開の終わりで実際の値と突き合わせる） */
  readonly crc32: number;
  /** 宣言の更新時刻。読めなければ null */
  readonly mtime: Date | null;
}

/** 展開の途中で呼ばれる。中断する・上限を見る呼び出し側は、ここで投げる（投げた値はそのまま呼び出し側へ届く） */
export type ZipChunkHook = (bytesSoFar: number, chunkBytes: number) => void;

const UNIX_SYMLINK_MODE = 0o120000;
const UNIX_FILE_TYPE_MASK = 0o170000;
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
// 閉じるのを待つ最長。fd を握った読み取りが残っていても取り込みを止めない
const CLOSE_WAIT_MS = 2000;
// この大きさ以下の entry は、メモリへ読み切ってから同期で書く（extractEntry）
const SMALL_ENTRY_BYTES = 1024 * 1024;

function corrupt(label: string, reason: string, cause?: unknown): ZipImportError {
  const error = new ZipImportError('corrupt', `${label}: ${reason}`);
  if (cause !== undefined) (error as { cause?: unknown }).cause = cause;
  return error;
}

/**
 * yauzl・zlib が投げた例外を、壊れた ZIP として写す。
 * - ZipImportError はそのまま
 * - code を持つもの（fs の ENOENT・ENOSPC、zlib の Z_*）は写さない（zlib は classifyZipReadError が壊れた ZIP と判定する）
 * - Error でないもの（呼び出し側が投げた中断の値）はそのまま
 * - それ以外の Error は yauzl 自身の検査の失敗（署名の不一致・範囲外・未対応の圧縮方式・暗号化など）
 */
function asZipReadError(error: unknown, label: string): unknown {
  if (error instanceof ZipImportError) return error;
  if (!(error instanceof Error)) return error;
  if (typeof (error as { code?: unknown }).code === 'string') return error;
  return corrupt(label, error.message, error);
}

/** 呼び出し側のフックが投げた値を、stream の中を通って外へ届けるための入れ物 */
class HookAbort extends Error {
  constructor(readonly value: unknown) {
    super('zip chunk hook aborted');
  }
}

/**
 * 展開された byte を数えて検査する通り道。
 * 宣言の大きさを超えたら即座に止め、終わりで大きさと CRC-32 の一致を確かめる。
 */
class EntryVerifier extends Transform {
  private seen = 0;
  private crc = 0;

  constructor(
    private readonly entry: ZipEntry,
    private readonly label: string,
    private readonly hook?: ZipChunkHook,
  ) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null, data?: Buffer) => void): void {
    this.seen += chunk.length;
    if (this.seen > this.entry.size) {
      callback(corrupt(this.label, `entry is larger than its declared size (${this.entry.size} bytes): ${this.entry.name}`));
      return;
    }
    this.crc = zlib.crc32(chunk, this.crc);
    if (this.hook) {
      try {
        this.hook(this.seen, chunk.length);
      } catch (error) {
        callback(new HookAbort(error));
        return;
      }
    }
    callback(null, chunk);
  }

  override _flush(callback: (error?: Error | null) => void): void {
    if (this.seen !== this.entry.size) {
      callback(corrupt(this.label, `entry is smaller than its declared size (${this.seen} of ${this.entry.size} bytes): ${this.entry.name}`));
      return;
    }
    if (this.crc >>> 0 !== this.entry.crc32 >>> 0) {
      callback(corrupt(this.label, `bad CRC-32: ${this.entry.name}`));
      return;
    }
    callback();
  }
}

/**
 * fd の [start, end) を読む Readable。fs.createReadStream を使わないのは、それは destroy で fd を閉じてしまうため
 * （yauzl は entry の読み取りを途中でやめるとき stream を destroy するが、fd は ZIP を閉じるまで使い続ける）。
 * 読み取りは 1 回 256 KiB。生きている間は reader の参照を 1 つ持つ（yauzl は参照が 0 になったときに fd を閉じる）。
 */
class RangeStream extends Readable {
  private position: number;
  private unreffed = false;

  constructor(
    private readonly reader: yauzl.RandomAccessReader,
    private readonly fd: number,
    start: number,
    private readonly end: number,
  ) {
    super({ highWaterMark: 256 * 1024 });
    this.position = start;
    reader.ref();
  }

  private release(): void {
    if (this.unreffed) return;
    this.unreffed = true;
    this.reader.unref();
  }

  override _read(size: number): void {
    const length = Math.min(size, this.end - this.position);
    if (length <= 0) {
      this.push(null);
      this.release();
      return;
    }
    const buffer = Buffer.allocUnsafe(length);
    fs.read(this.fd, buffer, 0, length, this.position, (error, bytesRead) => {
      if (error) {
        this.destroy(error);
      } else if (bytesRead === 0) {
        this.destroy(new Error('unexpected EOF'));
      } else {
        this.position += bytesRead;
        this.push(bytesRead === length ? buffer : buffer.subarray(0, bytesRead));
      }
    });
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.release();
    callback(error);
  }
}

/**
 * ZIP ファイルの読み取り元。yauzl 標準のものとの違いは 2 つ。
 * - 中央ディレクトリ（開く前の検査で 16 MiB 以下と分かっている）を最初に 1 回で読んで持ち、その範囲の読み取りは
 *   メモリから返す。標準のままだと entry 1 件に 2 回の非同期の読み取りが要り、件数が多い ZIP（タイル数万件）を開くのに
 *   時間がかかる（実測: 4,000 件で 0.2 ms/件。負荷のある VM で 4 万件は 8 秒）
 * - 中身の読み出しは fd からの範囲読み取りで、1 回に読む大きさを 256 KiB にする
 * fd は close で閉じる（yauzl が参照の数を数え、読み取りが残っている間は閉じない）。
 */
class ZipFileReader extends yauzl.RandomAccessReader {
  constructor(
    private readonly fd: number,
    private readonly cacheStart: number,
    private readonly cache: Buffer,
  ) {
    super();
  }

  override read(buffer: Buffer, offset: number, length: number, position: number, callback: (err: Error | null, bytesRead?: number) => void): void {
    const end = position + length;
    if (position >= this.cacheStart && end <= this.cacheStart + this.cache.length) {
      this.cache.copy(buffer, offset, position - this.cacheStart, end - this.cacheStart);
      setImmediate(() => callback(null, length));
      return;
    }
    fs.read(this.fd, buffer, offset, length, position, (error, bytesRead) => callback(error, bytesRead));
  }

  // 標準の createReadStream は、読み取りの上に PassThrough と大きさの検査の層を 3 つ重ねる。大きさと CRC は
  // EntryVerifier が見るので、その層は要らない（件数の多い ZIP で 1 件ごとの費用が効く）
  override createReadStream(options?: { start: number; end: number }): Readable {
    return new RangeStream(this, this.fd, options?.start ?? 0, options?.end ?? 0);
  }

  override _readStreamForRange(start: number, end: number): Readable {
    return new RangeStream(this, this.fd, start, end);
  }

  override close(callback: (error?: Error | null) => void): void {
    fs.close(this.fd, callback);
  }
}

const openFd = (zipPath: string): Promise<number> =>
  new Promise((resolve, reject) => fs.open(zipPath, 'r', (error, fd) => (error ? reject(error) : resolve(fd))));
const closeFd = (fd: number): Promise<void> =>
  new Promise((resolve) => fs.close(fd, () => resolve()));
const readAt = (fd: number, buffer: Buffer, offset: number, length: number, position: number): Promise<number> =>
  new Promise((resolve, reject) => fs.read(fd, buffer, offset, length, position, (error, bytesRead) => (error ? reject(error) : resolve(bytesRead))));

async function readExactly(fd: number, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const bytesRead = await readAt(fd, buffer, read, length - read, position + read);
    if (bytesRead === 0) break;
    read += bytesRead;
  }
  return read === length ? buffer : buffer.subarray(0, read);
}

async function openZipFile(
  zipPath: string,
  size: number,
  central: { centralDirectoryBytes: number; centralDirectoryOffset: number },
): Promise<yauzl.ZipFile> {
  // fd は ZipFileReader が持ち、yauzl が参照の数が 0 になったときに閉じる。開くのに失敗したときだけここで閉じる
  const fd = await openFd(zipPath);
  try {
    // 検査で読んだ中央ディレクトリの範囲（宣言。検査で 16 MiB 以下）を、最初に 1 回で読む
    const cache = await readExactly(fd, central.centralDirectoryOffset, central.centralDirectoryBytes);
    const reader = new ZipFileReader(fd, central.centralDirectoryOffset, cache);
    return await new Promise<yauzl.ZipFile>((resolve, reject) => {
      yauzl.fromRandomAccessReader(
        reader,
        size,
        {
          lazyEntries: true,
          autoClose: false,
          // 名前の復号と検査は yauzl に任せない（上の注釈）
          decodeStrings: false,
          // 大きさは EntryVerifier が実際の byte で見る（宣言との食い違いは assertArchiveStructure も見る）
          validateEntrySizes: false,
          strictFileNames: false,
        },
        (error, zipfile) => (error ? reject(error) : resolve(zipfile)),
      );
    });
  } catch (error) {
    await closeFd(fd);
    throw error;
  }
}

export class ZipArchive {
  /** 中央ディレクトリの全件（並びは ZIP の中のまま）。名前は未検査 */
  readonly entries: readonly ZipEntry[];
  /** ZIP ファイルの大きさ（byte） */
  readonly size: number;

  private readonly handles: Map<ZipEntry, yauzl.Entry>;
  private closing: Promise<void> | null = null;

  private constructor(
    private readonly zipfile: yauzl.ZipFile,
    private readonly label: string,
    size: number,
    entries: ZipEntry[],
    handles: Map<ZipEntry, yauzl.Entry>,
  ) {
    this.size = size;
    this.entries = entries;
    this.handles = handles;
  }

  /** openZipArchive を使うこと（検査を飛ばして開く道を作らない） */
  static async fromCheckedFile(
    zipPath: string,
    label: string,
    size: number,
    central: { entries: number; centralDirectoryBytes: number; centralDirectoryOffset: number },
  ): Promise<ZipArchive> {
    let zipfile: yauzl.ZipFile;
    try {
      zipfile = await openZipFile(zipPath, size, central);
    } catch (error) {
      throw asZipReadError(error, label);
    }
    // 読み取りの後始末で出る error（fd を閉じる失敗など）を未処理にしない。開いている間の失敗は各操作の結果で見る
    zipfile.on('error', () => undefined);
    try {
      // 検査で読んだ末尾の記録と、yauzl が読んだ記録が同じであること
      if (zipfile.entryCount !== central.entries) {
        throw corrupt(label, `entry count mismatch (${zipfile.entryCount} != ${central.entries})`);
      }
      if (zipfile.readEntryCursor !== central.centralDirectoryOffset) {
        throw corrupt(label, 'central directory offset mismatch');
      }
      const directoryEnd = central.centralDirectoryOffset + central.centralDirectoryBytes;
      const entries: ZipEntry[] = [];
      const handles = new Map<ZipEntry, yauzl.Entry>();
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: unknown): void => {
          zipfile.off('error', finish);
          zipfile.off('entry', onEntry);
          zipfile.off('end', onEnd);
          if (error === undefined) resolve();
          else reject(error);
        };
        const onEnd = (): void => finish();
        const onEntry = (raw: yauzl.Entry): void => {
          // 宣言された中央ディレクトリの大きさより先は読まない
          if (zipfile.readEntryCursor > directoryEnd) {
            finish(corrupt(label, 'central directory is larger than declared'));
            return;
          }
          const mode = (raw.externalFileAttributes >>> 16) & UNIX_FILE_TYPE_MASK;
          const name = raw.fileName.toString('utf8');
          let mtime: Date | null = null;
          try {
            const date = raw.getLastModDate();
            if (!Number.isNaN(date.getTime())) mtime = date;
          } catch {
            mtime = null;
          }
          const entry: ZipEntry = {
            name,
            size: raw.uncompressedSize,
            compressedSize: raw.compressedSize,
            method: raw.compressionMethod,
            isSymlink: mode === UNIX_SYMLINK_MODE,
            isDirectory: name.endsWith('/') || name.endsWith('\\'),
            crc32: raw.crc32,
            mtime,
          };
          entries.push(entry);
          handles.set(entry, raw);
          zipfile.readEntry();
        };
        zipfile.on('error', finish);
        zipfile.on('entry', onEntry);
        zipfile.on('end', onEnd);
        zipfile.readEntry();
      });
      return new ZipArchive(zipfile, label, size, entries, handles);
    } catch (error) {
      zipfile.close();
      throw asZipReadError(error, label);
    }
  }

  private openStream(entry: ZipEntry): Promise<Readable> {
    const raw = this.handles.get(entry);
    if (!raw) throw new Error('zip entry does not belong to this archive');
    if (raw.isEncrypted()) return Promise.reject(corrupt(this.label, `entry is encrypted: ${entry.name}`));
    if (entry.method !== METHOD_STORED && entry.method !== METHOD_DEFLATED) {
      return Promise.reject(corrupt(this.label, `unsupported compression method ${entry.method}: ${entry.name}`));
    }
    return new Promise((resolve, reject) => {
      this.zipfile.openReadStream(raw, (error, stream) => (error ? reject(error) : resolve(stream)));
    });
  }

  /**
   * 1 entry を展開して Buffer で返す。宣言の大きさが maxBytes を超える entry は読まない（ZipImportError 'too-large'）。
   * 実際に出てきた byte は宣言を超えられない（EntryVerifier）ので、メモリは maxBytes を超えない。
   */
  async readBuffer(entry: ZipEntry, maxBytes: number, hook?: ZipChunkHook): Promise<Buffer> {
    if (entry.size > maxBytes) {
      throw new ZipImportError('too-large', `${this.label} entry is too large: ${entry.size} bytes exceeds ${maxBytes}: ${entry.name}`);
    }
    const chunks: Buffer[] = [];
    try {
      const source = await this.openStream(entry);
      await pipeline(
        source,
        new EntryVerifier(entry, this.label, hook),
        new Writable({
          write(chunk: Buffer, _encoding, callback) {
            chunks.push(chunk);
            callback();
          },
        }),
      );
    } catch (error) {
      throw error instanceof HookAbort ? error.value : asZipReadError(error, this.label);
    }
    return Buffer.concat(chunks);
  }

  /**
   * 1 entry を root の下へ展開する（名前の通りの相対パスで）。ディレクトリ entry はディレクトリを作る。
   * root の外へ出る名前・既にあるファイルへの上書きは拒む（作業フォルダは取り込みごとの新しいフォルダで、
   * 名前の重複は assertSafeArchiveEntries が先に拒む。ここは最後の防壁）。
   * 失敗・中断では書きかけのファイルを消してから投げる。
   */
  async extractEntry(entry: ZipEntry, root: string, hook?: ZipChunkHook): Promise<void> {
    const dest = resolveInside(root, entry.name);
    if (entry.isDirectory) {
      await fsp.mkdir(dest, { recursive: true });
      return;
    }
    if (entry.size <= SMALL_ENTRY_BYTES) {
      // 小さな entry（タイル）は、検証つきで読み切ってから同期で書く。非同期のファイル作成は 1 件 1.3〜1.6 ms、
      // 同期は 0.13 ms で（負荷のある VM での実測）、タイルが数万件ある ZIP の展開が 10 倍遅くなるため。
      // 同期で止まるのは 1 件あたり 0.1 ms 程度で、件ごとに await で戻る
      const bytes = await this.readBuffer(entry, SMALL_ENTRY_BYTES, hook);
      writeNewFileSync(dest, bytes, entry.mtime);
      return;
    }
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    // 'wx': 既にあるファイル・symlink には書かない。ここで失敗したときは何も作っていない（消さない）
    const handle = await fsp.open(dest, 'wx');
    try {
      const source = await this.openStream(entry);
      await pipeline(source, new EntryVerifier(entry, this.label, hook), handle.createWriteStream());
    } catch (error) {
      await handle.close().catch(() => undefined);
      await fsp.rm(dest, { force: true }).catch(() => undefined);
      throw error instanceof HookAbort ? error.value : asZipReadError(error, this.label);
    }
    // 更新時刻は宣言のとおりにする（従来の展開と同じ。失敗しても展開は成功）
    if (entry.mtime) await fsp.utimes(dest, entry.mtime, entry.mtime).catch(() => undefined);
  }

  /** 全 entry を root の下へ展開する（並びは ZIP のまま）。extractEntry の失敗・中断はそのまま届く */
  async extractAll(root: string, hook?: ZipChunkHook): Promise<void> {
    for (const entry of this.entries) await this.extractEntry(entry, root, hook);
  }

  /** 閉じる。fd を握った読み取りが残っていても CLOSE_WAIT_MS で戻る。何度呼んでもよい */
  close(): Promise<void> {
    if (!this.closing) {
      this.closing = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, CLOSE_WAIT_MS);
        timer.unref();
        this.zipfile.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
        this.zipfile.close();
      });
    }
    return this.closing;
  }
}

/**
 * 新しいファイルを書く（同期）。既にあるファイル・symlink には書かない（'wx'）。ディレクトリが無ければ作って 1 回だけやり直す。
 * 書けなかったときは、自分が作ったファイルだけを消す。更新時刻は宣言のとおり（失敗しても書いたものは有効）。
 */
function writeNewFileSync(dest: string, bytes: Buffer, mtime: Date | null): void {
  let fd: number;
  try {
    fd = fs.openSync(dest, 'wx');
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'ENOENT') throw error;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fd = fs.openSync(dest, 'wx');
  }
  try {
    fs.writeFileSync(fd, bytes);
    if (mtime) {
      try {
        fs.futimesSync(fd, mtime, mtime);
      } catch {
        // 更新時刻が付けられなくても展開は成功
      }
    }
  } catch (error) {
    fs.closeSync(fd);
    fs.rmSync(dest, { force: true });
    throw error;
  }
  fs.closeSync(fd);
}

/** 名前を root の下の絶対パスにする。root の外へ出るものは拒む */
function resolveInside(root: string, entryName: string): string {
  const base = path.resolve(root);
  const dest = path.resolve(base, ...entryName.split('/').filter((segment) => segment !== ''));
  if (dest !== base && !dest.startsWith(base + path.sep)) {
    throw new Error(`Unsafe archive entry: ${entryName}`);
  }
  return dest;
}

/**
 * ZIP を開く唯一の入口。ZIP の大きさ・件数・中央ディレクトリの大きさを開く前に検査し
 * （超えたら ZipImportError 'too-large'・'too-many-entries'、末尾が壊れていれば 'corrupt'）、
 * 中央ディレクトリを読む。返した archive は呼び出し側が close() する。
 */
export async function openZipArchive(
  zipPath: string,
  label: string,
  options: { maxBytes?: number } = {},
): Promise<ZipArchive> {
  const { size, central } = await inspectZipImportable(zipPath, label, options.maxBytes ?? ZIP_IMPORT_MAX_BYTES);
  return ZipArchive.fromCheckedFile(zipPath, label, size, central);
}

/** archive を開いて fn を実行し、成功・失敗のどちらでも閉じる */
export async function withZipArchive<T>(
  zipPath: string,
  label: string,
  fn: (archive: ZipArchive) => Promise<T>,
  options: { maxBytes?: number } = {},
): Promise<T> {
  const archive = await openZipArchive(zipPath, label, options);
  try {
    return await fn(archive);
  } finally {
    await archive.close();
  }
}
