/**
 * importCancelToken.ts
 *
 * 地図画像の取り込み（タイル化）を、利用者の要求で中断するための札。
 *
 * 競合の決着はこの札の 1 点で決める:
 *   - `cancel()` は処理が走っている間だけ受理する（`running → cancelling`）。
 *     確定が先に済んでいたら受理しない（`finished`）。
 *   - `tryCommit()` は確定の直前に呼ぶ。`running → finished` に進めたときだけ
 *     生成物を置き場へ移してよい。
 *
 * ∴ 中断と完了が同時に届いても、どちらか一方に必ず決まる。完了が先に確定したら
 * 中断は却下され、取り込んだ結果が残る（済んだ作業を捨てない）。
 * 中断が先に受理されたら確定は行わず、作業フォルダを消して取り込み前の状態に戻す。
 */
export class ImportCancelToken {
    private state: 'running' | 'cancelling' | 'finished' = 'running';

    /** 中断が受理済みで、まだ確定していない（＝次の確認点で止まる） */
    get interrupted(): boolean {
        return this.state === 'cancelling';
    }

    /** 確定済み（これ以降は中断できない） */
    get finished(): boolean {
        return this.state === 'finished';
    }

    /**
     * 利用者の中断の要求。受理したら true。
     * 確定より後に届いたときは false（完了が勝つ）。このとき生成物は残る。
     */
    cancel(): boolean {
        if (this.state === 'finished') return false;
        this.state = 'cancelling';
        return true;
    }

    /**
     * 確定（作業フォルダを置き場へ差し替える）の直前に呼ぶ。
     * 走っている状態から確定へ進めたら true（確定してよい）。
     * 中断が先に受理済みなら false（確定せず中断の後始末へ回る）。
     */
    tryCommit(): boolean {
        if (this.state !== 'running') return false;
        this.state = 'finished';
        return true;
    }
}
