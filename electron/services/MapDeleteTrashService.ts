import path from 'path';
import fs from 'fs-extra';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { shell } from 'electron';
import SettingsService from './SettingsService';
import SqliteDataService from './SqliteDataService';
import MapMutationQueue from './MapMutationQueue';
import { resolveDeletionTargets } from './MapOriginalImageService';

const execFileAsync = promisify(execFile);

async function moveToOsTrash(target: string): Promise<void> {
    try {
        await shell.trashItem(target);
    } catch (electronError) {
        // Electron's Linux shell.trashItem can reject in headless sessions even when the
        // FreeDesktop Trash service is available through GLib's gio command.
        if (process.platform !== 'linux') throw electronError;
        try {
            await execFileAsync('gio', ['trash', '--', target]);
        } catch (gioError) {
            throw new AggregateError([electronError, gioError], 'Failed to move item to Linux trash', {
                cause: gioError,
            });
        }
    }
}
// 512px の所在は派生規約の単一モジュールから導く（拡張子は THUMB_512_EXT が決める）
import { thumb512PathFor, thumb52PathFor } from '../../src/utils/thumbnailPaths';

// この import 構造は正当であり循環しない —
// MapDeleteTrashService.ts -> SqliteDataService.ts の一方向 import のみで、
// SqliteDataService.ts は本ファイルを import しない。

function getFolders() {
    const saveFolder = SettingsService.get('saveFolder') as string;
    return {
        saveFolder,
        tileFolder: path.join(saveFolder, 'tiles'),
        thumbFolder: path.join(saveFolder, 'tmbs'),
    };
}

// 地図削除時の originals 退避先を、独自 trash
// ディレクトリ  から Electron `shell.trashItem` による OS ゴミ箱へ変更する。
// - 順序は「DB delete 先行 → 成功後にのみ trashItem」。DB delete 失敗時はファイルを
//   一切動かしていないため rethrow のみで足りる (rollback 機構は構造的に不要 = 撤去済み)。
// - trashItem の個別失敗 (対象消滅・権限・ゴミ箱を持てないボリューム等) は per-file
//   try/catch で warn + live 残置とし、削除処理全体は継続する (trashItem は失敗時に
//   元位置残置の非破壊であることを実測済み。/)。
// - ambiguous legacy (同 slug 2件以上) は対象にせず live 残置 + warning (従来どおり)。
// - tiles / tmbs / tmbs _512 は originals から再生成可能な派生物のため OS ゴミ箱に
//   入れず、従来どおり fs.remove の直接削除を維持する。
// - 誤削除の救済は OS ゴミ箱 (Finder の「戻す」等) へ委譲する。復元位置はアプリから
//   制御できず、DB row は復元されない (画像救済のみ)。
export async function deleteMapWithTrash(uidOrMapID: string): Promise<void> {
    const doc = await SqliteDataService.findMapByRef(uidOrMapID);
    const fileKey = doc?.uid || uidOrMapID;
    // 実装レビュー v1 で確定した MapDataService.deleteMap() の意図的 no-op ガードを踏襲する
    // (originals/ の dotfile 誤削除防止)
    if (!fileKey) return;

    return MapMutationQueue.run(fileKey, 'map-delete', async () => {
        const { saveFolder, tileFolder, thumbFolder } = getFolders();
        const slug = doc?.slug || uidOrMapID;

        // 削除対象の解決はファイルを動かさない読み取りのみ (resolveDeletionTargets)。
        // trashItem は常に絶対パスのみを受け取る契約 (相対パスは cwd 基準で
        // 解決されるため禁止。resolveDeletionTargets は絶対パスを返す)
        const trashTargets: string[] = [];
        if (doc) {
            const { canonicalPaths, legacyPath, legacyCandidateCount } = await resolveDeletionTargets(fileKey, slug);
            // ambiguous legacy (2件以上) は対象にせず live に残置する。何が起きたか運用者が
            // 追跡できるよう warning を残す (原本のライフサイクルの扱いからの挙動維持)
            if (legacyCandidateCount >= 2) {
                console.warn(`[MapDeleteTrashService] delete: ambiguous legacy originals for uid=${fileKey} slug=${slug} (candidates=${legacyCandidateCount}); leaving all legacy files in place (not moved to the OS trash)`);
            }
            for (const c of canonicalPaths) trashTargets.push(c.path);
            if (legacyPath) trashTargets.push(legacyPath.path);
        }

        // DB delete を先行させる。失敗時はこの時点で何もファイルを動かして
        // いないため rethrow のみ (利用者には従来どおり DiagnosticFeedback で表示される)
        if (doc) await SqliteDataService.deleteMap(doc.uid);

        // DB 成功後にのみ、対象ファイルごとに OS ゴミ箱へ移す (per-file best-effort)。
        // 失敗した対象は live (originals/) に孤児として残る非破壊側の帰結であり、
        // 自動後始末機構は作らない
        for (const target of trashTargets) {
            try {
                await moveToOsTrash(target);
            } catch (e) {
                console.warn(`[MapDeleteTrashService] failed moving original to the OS trash; leaving it in place: ${target}`, e);
            }
        }

        // DB success 後: tiles/tmbs/tmbs_512 を best-effort で削除する。失敗しても warning のみ、
        // rollback しない
        const tileDir = path.join(tileFolder, fileKey);
        try { if (await fs.pathExists(tileDir)) await fs.remove(tileDir); }
        catch (e) { console.warn(`[MapDeleteTrashService] failed to remove tile dir: ${tileDir}`, e); }

        const thumbFile = path.join(thumbFolder, `${fileKey}.jpg`);
        try { if (await fs.pathExists(thumbFile)) await fs.remove(thumbFile); }
        catch (e) { console.warn(`[MapDeleteTrashService] failed to remove thumbnail: ${thumbFile}`, e); }

        const thumb512File = path.join(saveFolder, thumb512PathFor(thumb52PathFor(fileKey, 'jpg'))!);
        try { if (await fs.pathExists(thumb512File)) await fs.remove(thumb512File); }
        catch (e) { console.warn(`[MapDeleteTrashService] failed to remove 512 thumbnail: ${thumb512File}`, e); }
    });
}
