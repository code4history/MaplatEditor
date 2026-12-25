// yauzl 3.x は型定義を同梱しない。electron/utils/zipArchive.ts が使う範囲だけを宣言する
// （型のためだけの依存は足さない）。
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
            fileNameLength: number;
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
