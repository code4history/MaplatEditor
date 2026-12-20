// 保存の直後に URL が保存結果の uid へ揃い、再読み込み・再保存で同じ行のリビジョンだけが
// 進むこと（新規作成の保存後に new の印が残ると、再保存が新規追加へ進んで失敗する）。
// 画像アセットはバックエンドが uid を小文字へ揃えて返すため、URL の大文字を含む uid と
// 完全一致で比較すると new の印が残る。背景地図・アセットの両画面で確かめる。
import { expect, test } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { launch } from './helpers/launchIsolated';
import { evalMain } from './helpers/evalMain';

// 大文字を含む UUID 形状の uid（保存結果は小文字へ揃えられることがある）
const UPPER_UID = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';

function urlUid(page: import('@playwright/test').Page): Promise<string | null> {
  return page.evaluate(() => new URLSearchParams(location.hash.split('?')[1] ?? '').get('uid'));
}

async function fillAndCommit(locator: ReturnType<import('@playwright/test').Page['getByTestId']>, value: string): Promise<void> {
  await locator.fill(value);
  await locator.press('Tab');
}

test('背景地図: 大文字 uid の新規 URL でも保存後に URL が揃い、再保存で同じ行のリビジョンだけが進む', async () => {
  test.setTimeout(180_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-basemap-uid-roundtrip-'));
  const { app, page } = await launch(e2eRoot);
  try {
    await page.evaluate(() => window.settings.set('lang', 'ja'));
    const slug = `basemap-upper-${Date.now()}`;
    await page.evaluate((uid) => { location.hash = `#/basemaps?uid=${uid}&new=1`; }, UPPER_UID);
    await page.getByTestId('basemap-kind-tms').click();
    await expect(page.getByTestId('basemap-title')).toBeVisible();
    await fillAndCommit(page.getByTestId('basemap-slug'), slug);
    await fillAndCommit(page.getByTestId('basemap-title'), '大文字 uid テスト');
    await fillAndCommit(page.getByTestId('basemap-attr'), '© 大文字 uid テスト');
    await fillAndCommit(page.getByTestId('basemap-url'), 'https://metadata.example.test/{z}/{x}/{y}.png');
    await expect(page.getByTestId('editor-save')).toBeEnabled();
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i, { timeout: 30000 });
    // URL が保存結果の uid に揃い、new の印が外れる
    await expect(page).not.toHaveURL(/new=1/, { timeout: 15000 });
    const rows = await page.evaluate(async () => (window as any).baseMaps.list());
    const mine = (rows as any[]).filter((r) => r.mapID === slug);
    expect(mine.length, '保存した行は 1 件のはず').toBe(1);
    expect(await urlUid(page)).toBe(mine[0].uid);
    expect(Number(mine[0].revision)).toBe(1);
    // 再読み込みしても同じ行が開く
    await page.reload();
    await expect(page.getByTestId('basemap-slug')).toHaveValue(slug);
    await expect(page.getByTestId('basemap-title')).toHaveValue('大文字 uid テスト');
    // 再保存すると同じ行のリビジョンだけが進む
    await fillAndCommit(page.getByTestId('basemap-title'), '大文字 uid テスト（改）');
    await expect(page.getByTestId('editor-save')).toBeEnabled();
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i, { timeout: 30000 });
    const after = await page.evaluate(async () => (window as any).baseMaps.list());
    const mineAfter = (after as any[]).filter((r) => r.mapID === slug);
    expect(mineAfter.length, '再保存しても行は増えないはず').toBe(1);
    expect(Number(mineAfter[0].revision)).toBe(2);
  } finally {
    await quitElectronApplication(app);
  }
});

test('画像アセット: 大文字 uid の新規 URL でも保存後に URL が揃い、再保存で同じ行のリビジョンだけが進む', async () => {
  test.setTimeout(180_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-asset-uid-roundtrip-'));
  const imagePath = path.join(e2eRoot, 'sample.png');
  const { Jimp } = await import('jimp');
  await new Jimp({ width: 64, height: 48, color: 0x3366ccff }).write(imagePath as `${string}.${string}`);
  const { app, page } = await launch(e2eRoot);
  try {
    await page.evaluate(() => window.settings.set('lang', 'ja'));
    // 画像選択のダイアログを 1 回だけ差し替えて、UI の選択ボタンから選ばせる
    await evalMain(app, ({ dialog }, selectedImage) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selectedImage] })) as typeof dialog.showOpenDialog;
    }, imagePath);
    const slug = `asset-upper-${Date.now()}`;
    await page.evaluate((uid) => { location.hash = `#/assets?uid=${uid}&new=1`; }, UPPER_UID);
    await expect(page.locator('[data-master-detail="image-asset"]')).toBeVisible();
    await page.getByTestId('asset-pick-file').click();
    await fillAndCommit(page.getByTestId('asset-slug'), slug);
    await fillAndCommit(page.getByTestId('asset-title'), '大文字 uid テスト');
    await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 15000 });
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i, { timeout: 30000 });
    // URL が保存結果の uid（小文字）に揃い、new の印が外れる
    await expect(page).not.toHaveURL(/new=1/, { timeout: 15000 });
    const rows = await page.evaluate(async () => (window as any).imageAssets.list());
    const mine = (rows as any[]).filter((r) => r.slug === slug);
    expect(mine.length, '保存した行は 1 件のはず').toBe(1);
    expect(await urlUid(page)).toBe(mine[0].uid);
    expect(String(mine[0].uid)).toBe(UPPER_UID.toLowerCase());
    expect(Number(mine[0].revision)).toBe(1);
    // 再読み込みしても同じ行が開く
    await page.reload();
    await expect(page.getByTestId('asset-slug')).toHaveValue(slug);
    await expect(page.getByTestId('asset-title')).toHaveValue('大文字 uid テスト');
    // 再保存すると同じ行のリビジョンだけが進む（new の印が残ると新規追加へ進んで失敗する）
    await fillAndCommit(page.getByTestId('asset-title'), '大文字 uid テスト（改）');
    await expect(page.getByTestId('editor-save')).toBeEnabled();
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i, { timeout: 30000 });
    const after = await page.evaluate(async () => (window as any).imageAssets.list());
    const mineAfter = (after as any[]).filter((r) => r.slug === slug);
    expect(mineAfter.length, '再保存しても行は増えないはず').toBe(1);
    expect(Number(mineAfter[0].revision)).toBe(2);
  } finally {
    await quitElectronApplication(app);
  }
});
