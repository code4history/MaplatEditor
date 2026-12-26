import { reactive, ref } from 'vue';
import { useTranslation } from 'i18next-vue';
import { useOperationNotice } from './useOperationNotice';
import { tinInputIssueMessage, tinInputLayerLabel, type TinInputIssue } from '../utils/tinInputValidation';
import type { MapZipImportFailure, MapZipImportRunResult } from '../types/mapZipImport';

// 地図データの ZIP のインポート（地図の一覧から）。アプリの ZIP のインポート（AppList）と同じ形:
//   ZIP を選ぶ（取り消したら何も出さず、一覧のまま）→ 進み具合と「中断」→ 結果を画面上部の通知に書く
// 成功したときだけ、取り込んだ地図の編集画面へ移る。失敗・中断のあとは一覧に残り、何も登録されていない。

/** 取り込めなかった理由のコード → 画面の固定文の鍵 */
const FAILURE_KEYS: Record<string, string> = {
  Exist: 'dataupload.error_exist',
  NoTile: 'dataupload.error_no_tile',
  NoTmb: 'dataupload.error_no_tmb',
  NoJson: 'dataupload.error_no_json',
  AttributionRequired: 'mapmodel.image_copyright',
  TooLarge: 'dataupload.error_too_large',
  ExpandsTooLarge: 'dataupload.error_expands_too_large',
  EntryTooLarge: 'dataupload.error_entry_too_large',
  NoSpace: 'dataupload.error_no_space',
  TooManyEntries: 'dataupload.error_too_many_entries',
  PoiImageTooLarge: 'dataupload.error_poi_image_too_large',
  PoiDocumentTooLarge: 'dataupload.error_poi_document_too_large',
  PoiTooManyEntries: 'dataupload.error_poi_too_many_entries',
  Corrupt: 'dataupload.error_corrupt',
  AppZip: 'dataupload.error_app_zip',
};

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** 失敗のコードから、利用者に見せる文を作る（コードに無いものは共通の「エラーが発生しました」） */
export function mapZipImportFailureMessage(t: Translate, failure: MapZipImportFailure): string {
  if (failure.err === 'InvalidTinInput') {
    const issue = failure.errIssue as TinInputIssue | undefined;
    if (issue) {
      const message = tinInputIssueMessage(issue, tinInputLayerLabel(t as never, issue.layerIndex));
      return t(message.key, message.params);
    }
    return t('mapedit.map_error_input');
  }
  const key = FAILURE_KEYS[failure.err];
  if (!key) return t('dataupload.error_upload');
  return t(key, { name: failure.errEntry ?? '', required: failure.errSpace?.required ?? '', free: failure.errSpace?.free ?? '' });
}

export function useMapZipImport(options: { onSuccess: (uid: string) => void }) {
  const { t } = useTranslation();
  const { notifyOperation, clearOperationNotice } = useOperationNotice();
  const busy = ref(false);
  const run = reactive({ visible: false, percent: 0, progressText: '', cancelPending: false, committed: false });
  const translate = t as unknown as Translate;

  function showResult(result: MapZipImportRunResult): void {
    if (result.result === 'Canceled') {
      notifyOperation({
        type: result.residue?.length ? 'warning' : 'info',
        message: t('dataupload.result_canceled'),
        detail: result.residue?.length ? t('appimport.result_residue') : undefined,
      });
      return;
    }
    if (result.result === 'Error') {
      notifyOperation({
        type: 'error',
        message: mapZipImportFailureMessage(translate, result),
        detail: result.residue?.length ? t('appimport.result_residue') : undefined,
      });
      return;
    }
    // 成功: 登録した ID を書く。同じ ID の地図が既存にあったときは、別の ID で登録したことを書く（既存の地図は変えていない）
    notifyOperation({
      type: 'success',
      message: t('dataupload.result_success', { title: result.title || result.slug, slug: result.slug }),
      lines: result.slug !== result.requestedSlug
        ? [{ type: 'info', message: t('dataupload.result_renamed', { from: result.requestedSlug, to: result.slug }) }]
        : [],
      keepAcrossNavigation: true,
    });
  }

  async function runImport(sessionId: string): Promise<void> {
    Object.assign(run, { visible: true, percent: 0, progressText: '', cancelPending: false, committed: false });
    const off = window.mapedit.onProgress((arg: { percent: number; progress: string }) => {
      run.percent = arg.percent;
      run.progressText = arg.progress;
    });
    try {
      const result = await window.maplist.importZipRun(sessionId);
      showResult(result);
      if (result.result === 'Success') options.onSuccess(result.uid);
    } catch (error) {
      console.error('Map zip import failed', error);
      notifyOperation({ type: 'error', message: t('dataupload.error_upload') });
    } finally {
      off();
      run.visible = false;
    }
  }

  /** 一覧の「インポート」。ZIP を選び、調べ、取り込む */
  async function start(): Promise<void> {
    // 調べている間・取り込み中は、2 つ目を始めない（入口でも守る）
    if (busy.value || run.visible) return;
    clearOperationNotice();
    busy.value = true;
    try {
      const inspected = await window.maplist.importZipInspect();
      // ファイル選びの取り消しは、何も出さず元の画面に戻す
      if (inspected.result === 'Canceled') return;
      if (inspected.result === 'Error') {
        notifyOperation({ type: 'error', message: mapZipImportFailureMessage(translate, inspected) });
        return;
      }
      await runImport(inspected.sessionId);
    } catch (error) {
      console.error('Map zip import failed', error);
      notifyOperation({ type: 'error', message: t('dataupload.error_upload') });
    } finally {
      busy.value = false;
    }
  }

  async function cancel(): Promise<void> {
    run.cancelPending = true;
    const answer = await window.maplist.importZipCancel();
    if (answer.ok) return; // 受理された。結果（中断した）が届くまで「中断しています…」
    // 登録が始まった後で届いた中断は受理されない（取り込んだ地図が残る）。中断できないことを示し、結果が届くまで押せないままにする
    run.cancelPending = false;
    if (answer.reason === 'already_finished') run.committed = true;
  }

  return { busy, run, start, cancel };
}
