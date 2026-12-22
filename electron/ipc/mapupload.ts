/**
 * mapupload.ts
 * 旧実装 backend/src/mapupload.js の IPC ハンドラ部分の TypeScript 移植版
 *
 * 主な変更点:
 * - ipcMain.on + ev.reply → ipcMain.handle (Promise化)
 * - プログレスは webContents.send('mapedit:taskProgress', ...) で送信
 * - staging を揮発 tmp から永続 draft-tiles/{assetUid} へ移行。
 *   staging dir は共通バリデータ（draftTilePaths.resolveDraftTileDir）でのみ解決する
 * - 取り込み前の確認往復。同一チャネルへ `confirmed` を載せて再送する
 *   （`useRevisionedAssetSave` の revision 衝突と同形＝既存デザイン踏襲）
 */
import { BrowserWindow } from 'electron';
import { ipc } from './registry';
import { selectMapImage, imageCutter } from '../services/MapUploadService';
import { draftTileRoot, resolveDraftTileDir } from '../services/draftTilePaths';
import { ImportCancelToken } from '../services/importCancelToken';
// #100: 長時間 IPC ハンドラを uncaughtException 時の settle 保証で wrap する
import { runGuarded } from '../utils/inflightGuard';

/**
 * 確認待ちの選択を保持する。
 *
 * なぜ main 側に持つのか: 確認 OK のあとにファイル選択ダイアログを再表示させないため。
 * **renderer からファイルパスを受け取る形にはしない** — 任意パスの読み取り口を新設しない。
 *
 * なぜ webContents ごとなのか: 本アプリは複数ウィンドウを持つ
 * （`useRevisionedAssetSave` の「他ウィンドウで先に更新されている」分岐が実在の前提）。
 * 単一スロットにすると、ウィンドウ A の確認がウィンドウ B の選択を拾ってしまう。
 */
const pendingSelections = new Map<number, { filePath: string; draftAssetUid: string }>();

/**
 * 走っている取り込みの中断の札（webContents 単位）。
 *
 * `mapupload:cancelMapImport` はここから札を探して `cancel()` するだけなので、
 * 「どの取り込みを中断したか」を renderer から指定する口を作らない（取り違えの排除）。
 * 終わったら必ず消す（`finally`）。消えたあとに届く中断は受理されず、
 * すでに確定した結果が残る（中断と完了の競合は importCancelToken の 1 点で決まる）。
 */
const runningImports = new Map<number, ImportCancelToken>();

export function registerMapUploadHandlers() {
    // 旧実装: ipcMain.on('mapupload_showMapSelectDialog', ...)
    ipc.handle(
        'mapupload:showMapSelectDialog',
        async (event, mapImageLabel: string, draftAssetUid: string, confirmed?: boolean) => {
            const win = BrowserWindow.fromWebContents(event.sender);
            if (!win) throw new Error('BrowserWindow not found');

            // ダイアログ表示・fs 操作の前に staging dir を解決。null なら即時 err
            // （正規 UI からは発生しない — uid はアプリ採番 uuid — ため防御専用。renderer は
            // 既存 err 経路で mapedit.error_image_upload を表示する）
            const stagingDir = resolveDraftTileDir(draftTileRoot, draftAssetUid);
            if (!stagingDir) {
                return { err: 'invalid draftAssetUid' };
            }

            const senderId = event.sender.id;

            // 確認 OK の再送。**ダイアログを出さず**保持済みの選択で続行する。
            if (confirmed) {
                const pending = pendingSelections.get(senderId);
                if (!pending || pending.draftAssetUid !== draftAssetUid) {
                    // **不一致では保持を捨てない。** 捨てると、無関係な（あるいは順序の狂った）
                    // 確認1回で正当な選択が消え、利用者はファイル選択からやり直しになる。
                    // 保持は webContents 単位で、次の選択が来れば上書きされ、ウィンドウ破棄で
                    // 消えるため、残しても増え続けない。
                    // また黙って選び直させない — 利用者が確認した対象と実際に処理する対象が
                    // ずれる方が危険なので、失効は失効として renderer へ返す
                    return { err: 'stale confirmation', errorCode: 'stale_confirmation' };
                }
                // 一致したときだけ消費する（同じ確認を二度使えないようにする）
                pendingSelections.delete(senderId);
                return await runCutting(senderId, win, pending.filePath, stagingDir, { confirmed: true });
            }

            const filePath = await selectMapImage(win, mapImageLabel);
            if (filePath === null) {
                return { err: 'Canceled' };
            }
            const result = await runCutting(senderId, win, filePath, stagingDir);
            if ('needsConfirmation' in result) {
                pendingSelections.set(senderId, { filePath, draftAssetUid });
                // ウィンドウが閉じられたら保持を捨てる（破棄済みウィンドウのエントリを残さない）
                if (typeof (event.sender as any).once === 'function') {
                    (event.sender as any).once('destroyed', () => pendingSelections.delete(senderId));
                }
            }
            return result;
        },
    );

    /**
     * 走っている取り込みの中断の要求。
     *
     * 戻り値は受理の可否だけを返す。中断が受理されたら、走っている
     * `mapupload:showMapSelectDialog` の方の応答が `{ err: 'Interrupted' }` になる
     * （中断の結果はそちらで届く — 二重に結果を返さない）。
     * 受理できなかった（すでに確定していた）ときは `ok: false`。このとき走っている応答は
     * 通常どおり成功で届き、取り込んだ結果が残る（済んだ作業を捨てない）。
     */
    ipc.handle('mapupload:cancelMapImport', (event) => {
        const token = runningImports.get(event.sender.id);
        if (!token) return { ok: false, reason: 'idle' };
        const accepted = token.cancel();
        return { ok: accepted, reason: accepted ? 'accepted' : 'already_finished' };
    });
}

/**
 * タイル化を中断の札つきで走らせる。札はこの呼び出しの間だけ webContents に載せる。
 * `finally` で必ず外す（走っていないうちに届く中断は受理しない）。
 */
async function runCutting(
    senderId: number,
    win: BrowserWindow,
    filePath: string,
    stagingDir: string,
    options: { confirmed?: boolean } = {},
) {
    const cancel = new ImportCancelToken();
    runningImports.set(senderId, cancel);
    try {
        return await runGuarded('mapupload:showMapSelectDialog', () =>
            imageCutter(win, filePath, stagingDir, { ...options, cancel }));
    } finally {
        if (runningImports.get(senderId) === cancel) runningImports.delete(senderId);
    }
}
