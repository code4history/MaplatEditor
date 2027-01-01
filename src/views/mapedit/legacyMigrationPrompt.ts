// 従来の方式（V2）の地図を、新しい方式の三角網へ移すことの勧め（地図の編集の画面）。
import type { Ref } from 'vue';
import type { MapEditRuntime } from './mapRuntime';

interface MigratableModel {
  saveWriting: Ref<boolean>;
  adoptionInProgress: Ref<boolean>;
  migrateLegacyLayers(): boolean;
}

export interface LegacyMigrationPromptDeps {
  rt: MapEditRuntime;
  t: (key: string) => string;
  /** 今の文書の、層の変換の状態。文書を読み直すと別の物に替わる */
  model: () => MigratableModel;
  /** 画面の側で、移せない間（保存の確かめ・準備・履歴の復元）か */
  busy: () => boolean;
  /** 直前の編集を「元に戻す」で取り消していて、やり直せる段が残っているか */
  undone: () => boolean;
}

/**
 * 従来の方式（V2）の地図を一覧から開いて最初に GCP を編集したとき、新しい方式への移行を勧める。
 * 聞くのは一覧から開くごとに 1 回で、保存や画面の中での読み直しの後は聞かない（移行してほしいので、次からは聞かない設定は置かない）。
 * 編集は消さずに、確定した後で聞く。
 */
export function createLegacyMigrationPrompt({ rt, t, model, busy, undone }: LegacyMigrationPromptDeps) {
  let asked = false;
  return async (): Promise<void> => {
    if (asked) return;
    asked = true;
    const target = model();
    // 保存の確かめ・準備・書き込み、CRS の採用、履歴の復元の間は移せない。窓も重ねずに、終わるのを待つ（中断したら偽）
    const settled = async (): Promise<boolean> => {
      while (!rt.unmounted && target === model()) {
        if (!busy() && !target.saveWriting.value && !target.adoptionInProgress.value) return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    };
    // きっかけの編集が待つ間に取り消されていたら、勧めも移行もしない（移すと、取り消した編集をやり直せなくなる）。次の編集でまた聞く
    const withdrawn = (): boolean => {
      if (undone()) asked = false;
      return !asked;
    };
    // 編集が履歴に積まれるのを待つ（積まれる前は、前の「元に戻す」で残った段が、まだやり直せるように見える）
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (!await settled() || withdrawn()) return;
    const { response } = await (window as any).dialog.showMessageBox({
      type: 'question',
      buttons: [t('mapedit.legacy_tin_migrate'), t('mapedit.legacy_tin_keep')],
      defaultId: 0,
      cancelId: 1,
      message: t('mapedit.legacy_tin_confirm'),
      detail: t('mapedit.legacy_tin_confirm_detail'),
    });
    // 窓の答えを待つ間に保存が始まっていたら、捨てずに、終わってから移す
    if (response !== 0 || !await settled() || withdrawn()) return;
    target.migrateLegacyLayers();
  };
}
