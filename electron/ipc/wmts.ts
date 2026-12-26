import { BrowserWindow } from 'electron';
import type { CrsObject } from '@maplat/transform';
import { ipc } from './registry';
import WmtsGeneratorService from '../services/WmtsGeneratorService';
import { ImportCancelToken } from '../services/importCancelToken';
// #100: 長時間 IPC ハンドラを uncaughtException 時の settle 保証で wrap する
import { runGuarded } from '../utils/inflightGuard';

// 本ハンドラ登録自体はmain.ts:138(import)/229(起動時呼び出し)により
// 常時生きている。MapEdit.vueの新規「メルカトルタイル」タブから到達
// 可能になった（以前から転用を予定していた地図からのタイル生成に対応）。ロジックは
// 削除しない。
// 走っているメルカトルタイルの生成の中断の札（webContents 単位）。中断の口は「走っているもの」だけを指す。終わったら必ず消す
const runningGenerations = new Map<number, ImportCancelToken>();

export function registerWmtsHandlers() {
    ipc.handle('wmtsGen:generate', async (
        event,
        uid: string,
        mapID: string,
        width: number,
        height: number,
        tinSerial: any,
        extKey: string,
        hash: string,
        targetBaseMapUid: string,
        crs?: CrsObject
    ) => {
        const win = BrowserWindow.fromWebContents(event.sender)!;
        const senderId = event.sender.id;
        if (runningGenerations.has(senderId)) return { hash, err: new Error('wmtsGen: another generation is running') };
        const cancel = new ImportCancelToken();
        runningGenerations.set(senderId, cancel);
        try {
            return await runGuarded('wmtsGen:generate', () =>
                WmtsGeneratorService.generate(win, uid, mapID, width, height, tinSerial, extKey, hash, targetBaseMapUid, crs, cancel));
        } finally {
            if (runningGenerations.get(senderId) === cancel) runningGenerations.delete(senderId);
        }
    });

    // 戻り値は受理の可否だけ。受理されたら、走っている wmtsGen:generate の応答が { interrupted: true } になる
    ipc.handle('wmtsGen:cancel', (event) => {
        const token = runningGenerations.get(event.sender.id);
        if (!token) return { ok: false, reason: 'idle' };
        const accepted = token.cancel();
        return { ok: accepted, reason: accepted ? 'accepted' : 'already_finished' };
    });
}
