import path from 'node:path';
import fs from 'fs-extra';
import { localFileUrl } from '../utils/appScheme';
import { deriveRuntimeTileUrl } from '../utils/runtimeTileUrl';
import { draftTileRoot, resolveDraftTileDir, newTileHistoryDir, tileHistoryOwner } from './draftTilePaths';
import { ALLOWED_EXTS } from './MapOriginalImageService';
import { THUMB_512_TMP_BASENAME, thumb512PathFor, thumb52PathFor } from '../../src/utils/thumbnailPaths';
import { imageMimeOfExt } from '../utils/thumbnail512Codec';
import type { ThumbnailCommitRecord } from '../../src/composables/thumbnailEditState';

// 保存前の一式もアップロードと同じ形にする。undo / redo はこの URL を選ぶだけで、
// 次の保存は通常の画像登録と同じ経路を通る。呼び出し側の uid キューの中で実行する。
export async function saveMapImage(
    folder: string, uid: string, source: string, sourceUrl: string,
    keepPrevious: boolean, saveDocument: () => Promise<number>,
) {
    const tiles = resolveDraftTileDir(path.join(folder, 'tiles'), uid);
    const backup = newTileHistoryDir(uid);
    const owner = tileHistoryOwner(source);
    const prefix = localFileUrl(source);
    if (!tiles || !backup || (owner && owner !== uid) || (sourceUrl !== prefix && !sourceUrl.startsWith(prefix + '/'))) {
        throw new Error('Invalid map image path');
    }
    const hasTiles = await fs.pathExists(tiles);
    if (!(await fs.lstat(source)).isDirectory() || (hasTiles && !(await fs.lstat(tiles)).isDirectory())) {
        throw new Error('Invalid map image directory');
    }
    const url = localFileUrl(tiles) + sourceUrl.slice(prefix.length);
    const previous = keepPrevious && await deriveRuntimeTileUrl(null, path.join(tiles, '0', '0'));
    const previousTiles = previous ? {
        url: previous,
        historyUrl: localFileUrl(backup) + previous.slice(localFileUrl(tiles).length),
    } : undefined;
    const small = thumb52PathFor(uid, 'jpg');
    const large = thumb512PathFor(small)!;
    const readThumbnail = async (rel: string) => {
        const file = path.join(folder, rel);
        if (!await fs.pathExists(file)) return null;
        const bytes = await fs.readFile(file);
        return `data:${imageMimeOfExt(rel)};base64,${bytes.toString('base64')}`;
    };
    const thumbnailCommit: ThumbnailCommitRecord | undefined = previous ? {
        target52: small,
        replaced52: await readThumbnail(small),
        replaced512: await readThumbnail(large),
    } : undefined;
    if (thumbnailCommit) {
        thumbnailCommit.missing52 = thumbnailCommit.replaced52 === null;
        thumbnailCommit.missing512 = thumbnailCommit.replaced512 === null;
    }
    const files = [
        // 形式の違う画像へ替えても、旧形式の原本を恒久領域に残さない。
        ...ALLOWED_EXTS.map(suffix => ({
            name: `original.${suffix}`, dest: path.join(folder, 'originals', `${uid}.${suffix}`),
        })),
        { name: 'thumbnail.jpg', dest: path.join(folder, small) },
        { name: THUMB_512_TMP_BASENAME, dest: path.join(folder, large) },
    ];

    // 別ドライブへの move はコピーの途中で失敗すると保存先が半端に残る。
    // その場合だけ保存側に作業領域を作り、交換と巻き戻しは同じドライブ内で行う。
    await fs.ensureDir(draftTileRoot);
    const device = (await fs.stat(path.dirname(tiles))).dev;
    const crossDevice = (await fs.stat(source)).dev !== device || (await fs.stat(draftTileRoot)).dev !== device;
    const work = crossDevice ? await fs.mkdtemp(path.join(path.dirname(tiles), '.swap-')) : null;
    const incoming = work ? path.join(work, 'incoming') : source;
    const outgoing = work ? path.join(work, 'outgoing') : backup;
    const cleanup = (dir: string) => fs.remove(dir).catch(cause => console.warn('[mapImageSave] cleanup failed', dir, cause));

    // DB が受理するまで旧版を消さない。途中で失敗した場合は、成功した移動だけを逆順に戻す。
    const moves: Array<{ from: string; to: string }> = [];
    const move = async (from: string, to: string) => {
        await fs.move(from, to);
        moves.push({ from, to });
    };
    let revision: number;
    let savedPreviousTiles = previousTiles;
    let previousTileBackupFailed = false;
    try {
        if (work) await fs.copy(source, incoming);
        if (hasTiles) await move(tiles, outgoing);
        for (const { name, dest } of files) {
            if (await fs.pathExists(dest)) await move(dest, path.join(outgoing, name));
        }
        await move(incoming, tiles);
        for (const { name, dest } of files) {
            const file = path.join(tiles, name);
            if (await fs.pathExists(file)) await move(file, dest);
        }
        if (thumbnailCommit) {
            thumbnailCommit.committed52 = await readThumbnail(small);
            thumbnailCommit.committed512 = await readThumbnail(large);
        }
        if (work && previousTiles) {
            try {
                await fs.copy(outgoing, backup);
            } catch (cause) {
                console.warn('[mapImageSave] previous tile backup failed', backup, cause);
                await cleanup(backup);
                savedPreviousTiles = undefined;
                previousTileBackupFailed = true;
            }
        }
        revision = await saveDocument();
    } catch (error) {
        let restored = true;
        for (const { from, to } of moves.reverse()) {
            try {
                await fs.move(to, from);
            } catch (cause) {
                restored = false;
                console.error('[mapImageSave] rollback failed', from, cause);
            }
        }
        if (restored) {
            if (work) await cleanup(work);
            await cleanup(backup);
        }
        throw error;
    }
    if (work) {
        await cleanup(work);
        await cleanup(source);
    } else if (!previousTiles) {
        await cleanup(backup);
    }
    return {
        result: 'Success' as const, uid, revision, url,
        previousTiles: savedPreviousTiles && thumbnailCommit ? { ...savedPreviousTiles, thumbnailCommit } : undefined,
        previousTileBackupFailed,
    };
}
