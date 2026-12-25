declare module 'adm-zip' {
    class AdmZip {
        constructor(fileNameOrRawData?: string | Buffer);
        extractAllTo(targetPath: string, overwrite?: boolean): void;
        // 1 entry だけを targetPath へ展開する（アプリ ZIP の取り込みが、必要な entry だけを止められる形で展開する）
        extractEntryTo(entry: string | AdmZip.IZipEntry, targetPath: string, maintainEntryPath?: boolean, overwrite?: boolean): boolean;
        addLocalFolder(localPath: string, zipPath?: string): void;
        addLocalFile(localPath: string, zipPath?: string, newName?: string): void;
        addFile(entryName: string, content: Buffer, comment?: string, attr?: number): void;
        getEntries(): AdmZip.IZipEntry[];
        writeZip(targetFileName?: string): void;
        // adm-zip 0.6.x: 内部で toAsyncBuffer を使う非同期版。zip 全体を単一 Buffer へ連結する
        // 全メモリ方式のため、大規模データには使わない（アプリ搬出は electron/utils/zipWriter.ts
        // のストリーミング実装へ移行済み。型宣言は mapDownloadZip 等の将来利用のため残す）
        writeZipPromise(targetFileName?: string, props?: { overwrite?: boolean; perm?: number }): Promise<void>;
        toBuffer(): Buffer;
    }
    namespace AdmZip {
        interface IZipEntry {
            entryName: string;
            getData(): Buffer;
            isDirectory: boolean;
            header: { attr: number; size: number };
        }
    }
    export = AdmZip;
}

// yauzl 3.x は型定義を同梱しない。electron/utils/zipArchive.ts が使う範囲だけを宣言する
// （adm-zip と同じく、型のためだけの依存を足さない）。
declare module 'yauzl' {
    import type { EventEmitter } from 'node:events';
    import type { Readable } from 'node:stream';

    namespace yauzl {
        interface Entry {
            /** decodeStrings: false のとき中央ディレクトリの生のバイト列 */
            fileName: Buffer;
            generalPurposeBitFlag: number;
            compressionMethod: number;
            crc32: number;
            compressedSize: number;
            uncompressedSize: number;
            externalFileAttributes: number;
            relativeOffsetOfLocalHeader: number;
            getLastModDate(): Date;
            isEncrypted(): boolean;
        }

        interface Options {
            lazyEntries?: boolean;
            autoClose?: boolean;
            decodeStrings?: boolean;
            validateEntrySizes?: boolean;
            strictFileNames?: boolean;
        }

        /** 読み取り元の差し替え口。read と _readStreamForRange と close を実装して使う */
        class RandomAccessReader extends EventEmitter {
            constructor();
            read(buffer: Buffer, offset: number, length: number, position: number, callback: (err: Error | null, bytesRead?: number) => void): void;
            createReadStream(options?: { start: number; end: number }): Readable;
            _readStreamForRange(start: number, end: number): Readable;
            ref(): void;
            unref(): void;
            close(callback: (err?: Error | null) => void): void;
        }

        class ZipFile extends EventEmitter {
            /** 中央ディレクトリの次に読む位置（open の直後は中央ディレクトリの先頭） */
            readEntryCursor: number;
            entryCount: number;
            fileSize: number;
            readEntry(): void;
            openReadStream(entry: Entry, callback: (err: Error | null, stream: Readable) => void): void;
            close(): void;
        }

        function fromRandomAccessReader(
            reader: RandomAccessReader,
            totalSize: number,
            options: Options,
            callback: (err: Error | null, zipfile: ZipFile) => void,
        ): void;
    }

    export = yauzl;
}
