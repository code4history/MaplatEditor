import Store from 'electron-store';
import fs from 'fs-extra';
import { AssetDraftStore } from '../../src/services/assetDraftStore';
import { resolveRuntimeStoragePaths } from './runtimeStoragePaths';
import { draftTileRoot, defaultDraftTileRoot, resolveDraftTileDir, resolveStagingDirFromUrl, tileHistoryOwner } from './draftTilePaths';
import { app } from 'electron';
import path from 'node:path';

const runtimeStoragePaths = resolveRuntimeStoragePaths(
  process.env.MAPLAT_E2E_ROOT,
  path.join(app.getPath('documents'), app.getName()),
  defaultDraftTileRoot(),
);
const store = new Store<Record<string, unknown>>(
  runtimeStoragePaths.assetDraftStoreCwd ? { cwd: runtimeStoragePaths.assetDraftStoreCwd } : {},
);

// draft 削除の main 側チョークポイント。map kind の envelope 削除に
// 同期して staging dir (<draftTileRoot>/<assetUid>) を回収する。
// - パスは必ず共通バリデータ resolveDraftTileDir で解決（null なら削除を skip して
//   warn — envelope 削除自体は完遂し、残渣は次回起動時孤児 GC の対象）
// - 削除プリミティブは fs.remove（symlink 非追従。契約 — リンク先へ降りない）
// 画面を閉じても未保存の下書きが指している退避先だけは、その下書きと一緒に回収する。
const draftHistory = new Map<string, string>();
const drafts = new AssetDraftStore(store, {
  onRemoved: (kind, assetUid) => {
    if (kind !== 'map') return;
    const historyDir = draftHistory.get(assetUid);
    if (historyDir) {
      draftHistory.delete(assetUid);
      void fs.remove(historyDir).catch(cause => console.warn('[AssetDraftService] history cleanup failed', cause));
    }
    const stagingDir = resolveDraftTileDir(draftTileRoot, assetUid);
    if (!stagingDir) {
      console.warn(`[AssetDraftService] skip staging cleanup: unresolvable assetUid ${JSON.stringify(assetUid)}`);
      return;
    }
    void fs.remove(stagingDir).catch((cause) => {
      // 回収失敗は起動時孤児 GC が最終回収する
      console.warn(`[AssetDraftService] staging cleanup failed for ${stagingDir}:`, cause);
    });
  },
});

export default drafts;

// 起動時の孤児回収と履歴の破棄で、同じ下書きの参照を保護する。
export function keepDraftHistory(dir: string): boolean {
  const uid = tileHistoryOwner(dir);
  if (!uid) return false;
  const payload = drafts.get('map', uid)?.payload as { mapData?: { url_?: string } } | undefined;
  const url = payload?.mapData?.url_;
  if (!url || resolveStagingDirFromUrl(draftTileRoot, url) !== dir) return false;
  draftHistory.set(uid, dir);
  return true;
}

export async function setTileHistoryActive(url: string, active: boolean): Promise<void> {
  const dir = resolveStagingDirFromUrl(draftTileRoot, url);
  const uid = dir && tileHistoryOwner(dir);
  if (!dir || !uid) return;
  if (active) {
    // 復元した画像の回収は画面へ戻す。別の画像を保存して下書きが消えても undo に必要。
    if (draftHistory.get(uid) === dir) draftHistory.delete(uid);
  } else if (!keepDraftHistory(dir)) {
    await fs.remove(dir);
  }
}
