// 画像アセットの一覧: 保存の後の一覧の読み直しが遅れても、その間に一覧へ戻った利用者を
// 保存した行（編集画面）へ引き戻さない。ベースマップの一覧で直した競合と同じもの。
import { expect, test } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { launch } from './helpers/launchIsolated';
import { pickImageToken } from './helpers/pickedImage';
import { takeScreenshot } from './helpers/screenshot';
import { evalMain } from './helpers/evalMain';
import { installLeaveNavGate } from './helpers/leaveNavGate';

// eslint-disable-next-line no-empty-pattern -- Playwright は第 1 引数のオブジェクト分割を要求する
 test('保存の直後に一覧へ戻ると、一覧の読み直しが遅れても編集画面が開き直さない', async ({}, testInfo) => {
  test.setTimeout(180_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-asset-saved-race-'));
  const imagePath = path.join(e2eRoot, 'sample.png');
  const { Jimp } = await import('jimp');
  await new Jimp({ width: 64, height: 48, color: 0x3366ccff }).write(imagePath as `${string}.${string}`);
  const { app, page } = await launch(e2eRoot);
  try {
    await page.evaluate(() => window.settings.set('lang', 'ja'));
    await page.reload();
    await page.evaluate(() => { location.hash = '#/assets'; });
    await expect(page.locator('[data-master-detail="image-asset"]')).toBeVisible();

    // 架空のアセットを 1 件用意する
    const token = await pickImageToken(app, page, imagePath);
    const seeded = await page.evaluate(async (pickedToken) => window.imageAssets.add({
      slug: 'saved-race-sample', title: { ja: '試験用アセット' }, lang: 'ja', sourceName: 'sample.png', token: pickedToken,
    }), token);
    expect(seeded.result).toBe('Success');
    await page.reload();
    await page.getByTestId('asset-row-saved-race-sample').click({ timeout: 30_000 });
    const title = page.getByTestId('asset-title');
    await expect(title).toBeVisible();
    await title.fill('試験用アセット（改）');
    await title.press('Tab');

    // 保存の後の一覧の読み直しを遅らせる（遅い CI と同じ順序を確実に作る）
    await evalMain(app, ({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
      const original = handlers.get('search:imageAssets');
      if (!original) throw new Error('search:imageAssets の handler がない');
      ipcMain.removeHandler('search:imageAssets');
      ipcMain.handle('search:imageAssets', async (...args) => {
        await new Promise(resolve => setTimeout(resolve, 1500));
        return original(...args);
      });
    });
    await expect(page.getByTestId('editor-save')).toBeEnabled();
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i);
    await page.evaluate(() => { location.hash = '/assets'; });
    await expect(title).toHaveCount(0);
    // 遅らせた読み直しが終わった後も、一覧のままである
    await page.waitForTimeout(3000);
    await takeScreenshot(page, testInfo.outputPath('after-leave.png'));
    await expect(title).toHaveCount(0);
    expect(await page.evaluate(() => location.hash)).toBe('#/assets');
  } finally {
    await quitElectronApplication(app);
  }
});

test('新規作成の保存後に一覧への遷移が確定しないうちに読み直しが終わっても、遷移が生き残る', async () => {
  test.setTimeout(180_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-asset-saved-race2-'));
  const imagePath = path.join(e2eRoot, 'sample.png');
  const { Jimp } = await import('jimp');
  await new Jimp({ width: 64, height: 48, color: 0x3366ccff }).write(imagePath as `${string}.${string}`);
  const { app, page } = await launch(e2eRoot);
  try {
    await page.evaluate(() => window.settings.set('lang', 'ja'));
    await page.reload();
    // 画像選択のダイアログを 1 回だけ差し替えて、UI の選択ボタンから選ばせる
    await evalMain(app, ({ dialog }, selectedImage) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selectedImage] })) as typeof dialog.showOpenDialog;
    }, imagePath);
    await page.evaluate(() => { location.hash = '#/assets'; });
    await expect(page.locator('[data-master-detail="image-asset"]')).toBeVisible();
    await page.getByTestId('asset-new').click();
    await page.getByTestId('asset-pick-file').click();
    await page.getByTestId('asset-slug').fill(`asset-race-${Date.now()}`);
    await page.getByTestId('asset-slug').press('Tab');
    await page.getByTestId('asset-title').fill('遷移競合テスト');
    await page.getByTestId('asset-title').press('Tab');
    // 保存の後の一覧の読み直しを遅らせる（読み直しの完了が遷移の確定より先に来る順序を作る）
    await evalMain(app, ({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
      const original = handlers.get('search:imageAssets');
      if (!original) throw new Error('search:imageAssets の handler がない');
      ipcMain.removeHandler('search:imageAssets');
      ipcMain.handle('search:imageAssets', async (...args: unknown[]) => {
        await new Promise(resolve => setTimeout(resolve, 1500));
        return (original as any)(...args);
      });
    });
    // 一覧への遷移を「開始したまま確定しない」ように止める
    const gate = await installLeaveNavGate(page, '/assets');
    await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 15000 });
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i, { timeout: 30000 });
    // 読み直しが終わる前に一覧への遷移を始める（遷移はまだ確定しない）
    await page.evaluate(() => { location.hash = '/assets'; });
    await page.waitForFunction(() => (window as any).__leaveNavGate.hit, undefined, { timeout: 15000 });
    // 読み直しが完了するのを待つ（遷移はまだ確定しないまま）
    await page.waitForTimeout(3000);
    await gate.release();
    // 先行の遷移が生き残り、編集画面は閉じたまま
    await expect(page.getByTestId('asset-title')).toHaveCount(0);
    expect(await page.evaluate(() => location.hash)).toBe('#/assets');
  } finally {
    await quitElectronApplication(app);
  }
});
