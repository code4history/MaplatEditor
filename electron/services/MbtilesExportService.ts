// 地図 1 枚のメルカトルタイル（Web メルカトルへ変換したタイル）を、MBTiles 1 ファイルに書き出す（Editor#95）。
//
// 対象は「Web メルカトルに変換したタイル」だけ。MBTiles は Web メルカトルのタイルの規格なので、
// 古地図の画像座標のタイル（tiles/{地図の uid}/…）は入れない（地図として配信できるように見せない）。
// 変換したタイルは「メルカトルタイル」の操作で作られ、saveFolder/merc/{ベースマップの uid}/{z}/{x}/{y}.png に置かれる。
// そのタイルの持ち主は、元の地図（sourceMapUid）を指す kind が merc のベースマップ。1 地図に複数あってもよい。
// 書き出しは 1 つのタイルセット = 1 ファイル。変換したタイルがまだ無い地図は、作らずに理由を返す（画面が作る操作へ案内する）。
import { dialog, BrowserWindow } from 'electron';
import fs from 'fs-extra';
import path from 'path';
import SettingsService from './SettingsService';
import SqliteDataService from './SqliteDataService';
import { dialogDefaultPath, rememberDialogPath } from '../utils/dialogFolders';
import { ProgressReporter } from '../utils/ProgressReporter';
import {
  MbtilesError,
  describeMbtilesFailure,
  scanTilePyramid,
  writeMbtiles,
  type MbtilesCancel,
  type MbtilesFailure,
} from '../utils/mbtiles';
import {
  finalizeMbtilesAttribution,
  hasMbtilesAttribution,
  mbtilesDescription,
  mbtilesName,
  resolveMbtilesAttributionParts,
  type MbtilesAttributionParts,
} from '../../src/utils/mbtilesAttribution';
import { localizeTitle } from '../../src/utils/langResource';

export interface MbtilesSource {
  uid: string;
  slug: string;
  title: string;
  /** 変換したタイルの実体がある（生成が終わっている） */
  hasTiles: boolean;
  /** 帰属表記（出典）が無く、書き出せない。判定は hasMbtilesAttribution の 1 か所（書き出しも同じ関数） */
  attributionMissing: boolean;
  /** 帰属表記の素材（マスタの既定言語で引いた生の値）。renderer が洗って組み立て、書き出しのときに渡す */
  attributionParts: MbtilesAttributionParts;
  /** 保存先を選ぶ前に分かる、タイルの置き場の問題（不完全・壊れた tilejson.json など）。無ければ null */
  tilesProblem: MbtilesFailure | null;
  /** タイルを作り終えた日時（tilejson.json を書いた時刻。ミリ秒）。タイルが無いときは無い */
  createdAt?: number;
}

export type MbtilesExportResult =
  | { result: 'Success'; tileCount: number; filePath: string }
  | { result: 'Canceled' }
  | { result: 'Interrupted' }
  | { result: 'NoTiles' }
  | { result: 'NoAttribution' }
  | { result: 'Error'; message?: string; failure?: MbtilesFailure };

class MbtilesExportService {
  private tileRootOf(baseMapUid: string): string {
    return path.join(SettingsService.get('saveFolder') as string, 'merc', baseMapUid);
  }

  /** 元の地図から作ったメルカトルタイルのセット（kind が merc のベースマップ）を並べる */
  private async mercSetsOf(mapRef: string) {
    const mapDoc = await SqliteDataService.findMapByRef(mapRef);
    if (!mapDoc) return { mapDoc: null, sets: [] as Awaited<ReturnType<typeof SqliteDataService.listBaseMaps>> };
    const all = await SqliteDataService.listBaseMaps();
    const sets = all.filter((item) => item.data?.kind === 'merc' && item.data?.sourceMapUid === mapDoc.uid);
    return { mapDoc, sets };
  }

  async listSources(mapRef: string): Promise<MbtilesSource[]> {
    const { sets } = await this.mercSetsOf(mapRef);
    const result: MbtilesSource[] = [];
    for (const item of sets) {
      const dir = this.tileRootOf(item.uid);
      // 生成の最後に tilejson.json を書く。無ければ途中で止まったか、まだ作っていない
      const hasTiles = await fs.pathExists(path.join(dir, 'tilejson.json'));
      const createdAt = hasTiles ? (await fs.stat(path.join(dir, 'tilejson.json')).catch(() => null))?.mtimeMs : undefined;
      let tilesProblem: MbtilesFailure | null = null;
      if (hasTiles) {
        try { await scanTilePyramid(dir); } catch (error) { tilesProblem = describeMbtilesFailure(error); }
      }
      const attributionParts = resolveMbtilesAttributionParts(item.data ?? {});
      result.push({
        uid: item.uid,
        slug: item.mapID,
        title: localizeTitle(item.data?.title, item.data?.lang || 'ja') || item.mapID,
        hasTiles,
        attributionMissing: !hasMbtilesAttribution(attributionParts),
        attributionParts,
        tilesProblem,
        ...(createdAt !== undefined ? { createdAt: Math.round(createdAt) } : {}),
      });
    }
    return result;
  }

  /**
   * attributionHtml は renderer が Core の許可表で洗って組み立てた帰属表記。main では検査だけして（finalizeMbtilesAttribution）、
   * 狭い形に収まらなければ全体を文字として escape する
   */
  async export(win: BrowserWindow, mapRef: string, baseMapUid: string, attributionHtml: unknown, cancel: MbtilesCancel): Promise<MbtilesExportResult> {
    try {
      const { mapDoc, sets } = await this.mercSetsOf(mapRef);
      const item = sets.find((candidate) => candidate.uid === baseMapUid);
      if (!mapDoc || !item) return { result: 'Error', message: 'merc tile set not found for this map' };
      const tileRoot = this.tileRootOf(item.uid);
      if (!(await fs.pathExists(path.join(tileRoot, 'tilejson.json')))) return { result: 'NoTiles' };
      const attribution = finalizeMbtilesAttribution(attributionHtml, resolveMbtilesAttributionParts(item.data ?? {}));
      // 保存先を選ばせる前に止める（選んだあとで失敗させない）
      if (!attribution) return { result: 'NoAttribution' };
      await scanTilePyramid(tileRoot);

      const ret = await dialog.showSaveDialog(win, {
        defaultPath: dialogDefaultPath('export', `${item.mapID}.mbtiles`),
        filters: [{ name: 'MBTiles', extensions: ['mbtiles'] }],
      });
      if (ret.canceled || !ret.filePath) return { result: 'Canceled' };
      rememberDialogPath('export', ret.filePath, 'file');

      let reporter: ProgressReporter | null = null;
      const written = await writeMbtiles({
        tileRoot,
        outPath: ret.filePath,
        descriptor: {
          name: mbtilesName(item.data, item.mapID),
          attribution,
          description: mbtilesDescription(item.data) || undefined,
          type: 'overlay',
          // 版はベースマップの revision（タイルセットの更新ごとに上がる）
          version: (item as { revision?: number }).revision ?? 1,
        },
        cancel,
        onProgress: (done, total) => {
          if (!reporter) {
            reporter = new ProgressReporter('mapedit:taskProgress', total, 'mbtiles.writing_tiles', 'mbtiles.finishing', { minPercentDelta: 1 });
            reporter.setWindow(win);
          }
          reporter.update(done);
        },
      });
      if (written.result === 'Interrupted') return { result: 'Interrupted' };
      return { result: 'Success', tileCount: written.tileCount, filePath: ret.filePath };
    } catch (error: any) {
      if (error instanceof MbtilesError && error.code === 'no-tiles') return { result: 'NoTiles' };
      if (error instanceof MbtilesError && error.code === 'attribution-missing') return { result: 'NoAttribution' };
      console.error('[MbtilesExportService.export]', error);
      return { result: 'Error', message: error?.message ?? String(error), failure: describeMbtilesFailure(error) };
    }
  }
}

export default new MbtilesExportService();
