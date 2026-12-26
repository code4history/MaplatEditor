// 地図画像の取り込みを中断できるようにする（MaplatEditor#92）の E2E。
//
// 取り込みの進み具合の下に出る「中断」を実際に押し、
//   case 1  中断ボタンが進み具合のすぐ下に出ている（想起・その場）
//   case 2  押したその場でボタンが押せなくなる（送らず届く・その場の応答）
//   case 3  結果が「地図画像のインポートを中断しました。」として見える（結果が見える）
//   case 4  中断後に生成途中のタイル・一時ファイルが残らない（取り込み前の状態）
// を確かめる。後始末の契約そのものは scripts/map-import-cancel-smoke.mjs が固定する。
//
// 写真は MAP_IMPORT_CANCEL_SCREENSHOT_DIR を指定したときだけ撮る（前後の画面写真）。
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';

const projectRoot = path.resolve(import.meta.dirname, '../..');

async function launch(e2eRoot: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${e2eRoot}`],
    cwd: projectRoot,
    env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  return { app, page };
}

async function openHash(page: Page, hash: string): Promise<void> {
  await page.evaluate((nextHash) => { location.hash = nextHash; }, hash);
  await page.waitForLoadState('domcontentloaded');
}

async function installDialogHarness(app: ElectronApplication, imagePath: string): Promise<void> {
  await evalMain(app, async ({ dialog }, selectedImage) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selectedImage] })) as typeof dialog.showOpenDialog;
  }, imagePath);
}

async function stubMessageBoxOk(app: ElectronApplication): Promise<void> {
  await evalMain(app, async ({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
}

/** 取り込みの staging（<e2eRoot>/draft-tiles/<key>）の中身と、作業用の残骸を一覧する */
async function stagingLeftovers(e2eRoot: string): Promise<{ work: string[]; tiles: string[] }> {
  const draftRoot = path.join(e2eRoot, 'draft-tiles');
  const entries = await readdir(draftRoot, { withFileTypes: true }).catch(() => []);
  const work = entries.filter((e) => e.name.includes('importwork') || e.name.includes('.retired')).map((e) => e.name);
  const tiles: string[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const zero = path.join(draftRoot, e.name, '0');
    const st = await stat(zero).catch(() => null);
    if (st?.isDirectory()) tiles.push(e.name);
  }
  return { work, tiles };
}

test.describe('地図画像の取り込みの中断', () => {
  test('取り込みの進み具合から中断でき、途中の生成物を残さない', async () => {
    test.setTimeout(240_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-import-cancel-'));
    const shotDir = process.env.MAP_IMPORT_CANCEL_SCREENSHOT_DIR;
    if (shotDir) await mkdir(shotDir, { recursive: true });
    // 写真は速い画面の取り込み中にも撮るので、落ち着き待ちの共通補助ではなく
    // そのまま撮る（crs-panel-band-locales と同じ）
    const shot = async (name: string) => {
      if (shotDir) await page.screenshot({ path: path.join(shotDir, `${name}.png`) });
    };

    const { app, page } = await launch(e2eRoot);
    try {
      await stubMessageBoxOk(app);

      // タイル生成が数秒かかる大きさの画像（5000x3750 = 18.75 MP / 約 400 タイル）。
      // 中断を差し込む余裕があり、かつ確認の往復（100 MP 以上）には届かない。
      // 小さい画像だと、ボタンを押す前に取り込みが完了してしまう（= 中断できない）
      const imagePath = path.join(e2eRoot, 'upload.png');
      const { Jimp } = await import('jimp');
      await new Jimp({ width: 5000, height: 3750, color: 0x3366ccff }).write(imagePath);

      await openHash(page, '#/mapedit');
      await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('map-title').fill('import cancel map');
      await page.getByTestId('map-slug').fill(`import-cancel-${Date.now()}`);
      await page.getByTestId('map-attr').fill('import cancel test');

      await installDialogHarness(app, imagePath);

      // 事前の状態: 取り込み前の staging にタイルは無い（新規の地図）
      expect((await stagingLeftovers(e2eRoot)).tiles).toEqual([]);

      await page.getByRole('button', { name: '地図画像をインポート' }).click();

      // case 1 中断ボタンが進み具合（プログレスバー）のすぐ下に出ている
      const cancelButton = page.getByTestId('operation-progress-cancel');
      await expect(cancelButton).toBeVisible({ timeout: 15_000 });
      await expect(cancelButton).toHaveText('中断');
      await expect(cancelButton).toBeEnabled();
      await expect(page.getByTestId('operation-progress-dialog')).toBeVisible();
      await shot('before');

      // case 2 押したその場でボタンが押せなくなる（送らず届く・その場の応答）
      // 小さい画像ではすぐ結果が届き、済んだあとはボタンが消える。
      // ∴「押せる中断ボタンが無い」で見る（押せないまま残っている間も、消えたあとも通る）
      await cancelButton.click();
      await expect(page.locator('[data-testid="operation-progress-cancel"]:enabled')).toHaveCount(0);
      await shot('after-click');

      // case 3 結果が見える（中断したことが文で残る。OK で閉じられる）
      const okButton = page.getByTestId('operation-progress-dialog').getByRole('button', { name: 'OK' });
      await expect(page.getByTestId('operation-progress-dialog')).toContainText(
        '地図画像のインポートを中断しました。',
        { timeout: 30_000 },
      );
      await expect(okButton).toBeEnabled();
      // 済んだあとは中断ボタンを出さない（押せないボタンを結果の横に残さない）
      await expect(cancelButton).toBeHidden();
      await shot('after');

      // case 4 生成途中のタイル・一時ファイルが残らない（取り込み前の状態）
      const leftovers = await stagingLeftovers(e2eRoot);
      expect(leftovers.work, '作業用の残骸が残らない').toEqual([]);
      expect(leftovers.tiles, '取り込み前の staging に生成途中のタイルが残らない').toEqual([]);

      await okButton.click();
      await expect(page.getByTestId('operation-progress-dialog')).toBeHidden();
    } finally {
      await quitElectronApplication(app);
    }
  });
});
