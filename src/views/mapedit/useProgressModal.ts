import { computed, ref } from 'vue';

// 地図の編集画面の進み具合の窓（ProgressModal）の状態。旧実装の vueModal.show() / .progress() / .finish() / .hide() を
// Vue 3 のリアクティブな状態として持つ。MapEdit.vue の行数を増やさないために、状態と操作だけをここへ分けた。

/** 中断の宛先。地図画像の取り込み（既定）・MBTiles の書き出し・メルカトルタイルの生成 */
export type ProgressCancelTarget = 'import' | 'mbtiles' | 'merc';

/** 終わったあとに「OK」の隣へ出す、次の操作（押すと窓を閉じて run を呼ぶ） */
export interface ProgressNextAction {
    label: string;
    run: () => void;
}

export function useProgressModal() {
    const modalVisible = ref(false);
    const modalText = ref('');
    // modalText と対になる i18n 補間パラメータ。
    // 更新は必ず**オブジェクトごと差し替える**（プロパティ単位で書き換えると ref の参照が
    // 変わらず ProgressModal 側の computed が再評価されない）
    const modalTextParams = ref<Record<string, unknown> | undefined>(undefined);
    const modalPercent = ref(0);
    const modalProgressText = ref('');
    const modalEnableClose = ref(false);
    // 失敗で終わった（棒を消し、⚠ と赤い文字で出す。端まで伸びた青い棒は成功と同じに見える）
    const modalFailed = ref(false);
    // 終わったあとに出す次の操作（例: タイルを作り終えたあとの「MBTiles にエクスポートする」）
    const modalNext = ref<ProgressNextAction | null>(null);
    // 中断ボタンの有無。地図画像の取り込み・MBTiles の書き出し・メルカトルタイルの生成の間だけ立てる
    const modalCancelable = ref(false);
    const modalCancelTarget = ref<ProgressCancelTarget>('import');
    // 中断を要求したあと（その場の応答。ボタンを押せなくして、結果を待つ）
    const modalCancelPending = ref(false);
    // 中断を頼んでから結果が届くまでの間。進み具合の文を「中断しています…」に替える
    // （原寸デコードの最中は割り込めず、結果まで時間がかかることがある。その間も頼んだことが見える）
    const modalCancelWaiting = computed(() => modalCancelPending.value && !modalEnableClose.value);

    /** vueModal.show(text) 相当。cancelable を付けると進み具合の下に中断ボタンが出る */
    const modalShow = (textKey: string, params?: Record<string, unknown>, opts?: { cancelable?: boolean; cancelTarget?: ProgressCancelTarget }) => {
        modalText.value = textKey;
        modalTextParams.value = params;
        modalPercent.value = 0;
        modalProgressText.value = '';
        modalEnableClose.value = false;
        modalFailed.value = false;
        modalNext.value = null;
        modalCancelable.value = opts?.cancelable === true;
        modalCancelTarget.value = opts?.cancelTarget ?? 'import';
        modalCancelPending.value = false;
        modalVisible.value = true;
    };
    /** vueModal.progress(text, percent, progressText) 相当 — IPC progress イベントから呼ぶ */
    const modalProgress = (textKey: string, percent: number, progressText: string, params?: Record<string, unknown>) => {
        // 結果（modalFinish）を出した後に届いた進み具合は捨てる。main からの進み具合と結果は届く順が決まっておらず、
        // 小さい ZIP の取り込みでは後から届いて、結果の文を「展開しています」で上書きする
        if (modalEnableClose.value) return;
        modalText.value = textKey;
        modalTextParams.value = params;
        modalPercent.value = percent;
        modalProgressText.value = progressText;
    };
    /** vueModal.finish(text) 相当 — 処理完了時に呼ぶ。next を渡すと、「OK」の隣に次の操作を出す */
    const modalFinish = (textKey: string, params?: Record<string, unknown>, next?: ProgressNextAction) => {
        modalText.value = textKey;
        // オブジェクトごと差し替える（ref の参照を変えて、画面の再計算を起こすため）
        modalTextParams.value = params;
        modalNext.value = next ?? null;
        modalEnableClose.value = true;
    };
    /** 失敗で終える（modalFinish と同じ。窓は棒を消し、⚠ と赤い文字で出す） */
    const modalFail = (textKey: string, params?: Record<string, unknown>) => {
        modalFailed.value = true;
        modalFinish(textKey, params);
    };
    /** vueModal.hide() 相当 — OK ボタンクリック or 自動非表示 */
    const modalHide = () => {
        modalVisible.value = false;
    };
    return {
        modalVisible, modalText, modalTextParams, modalPercent, modalProgressText, modalEnableClose, modalFailed, modalNext,
        modalCancelable, modalCancelTarget, modalCancelPending, modalCancelWaiting,
        modalShow, modalProgress, modalFinish, modalFail, modalHide,
    };
}
