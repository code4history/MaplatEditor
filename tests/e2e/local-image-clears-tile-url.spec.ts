// 地図タイル URL を持つ地図へのローカル画像の登録と、欄の URL の競合の回帰 E2E。
//
// 検証すること（Issue #373）:
//   case 1  「地図画像をインポート」でローカル画像を選ぶと「地図タイル URL」の欄が消える
//           （配信先から画像を選んだときと同じ扱い）
//   case 2  その状態で保存して読み直すと、登録した画像のタイルになる（元の URL のタイルにならない）
//   case 3  登録より前に打った欄の URL の確定が、最初の保存の途中に届いても登録した画像が勝つ
//   case 4  登録のあとに打った欄の URL の確定が、最初の保存の途中に届いても登録した画像が勝つ
//   case 5  登録より前に打った欄の URL の確定が、登録のあと・保存の前に届いても登録した画像が勝つ
//   case 6  同じ確定が、最初の保存の直後に届いても登録した画像が勝つ
//
// case 3/4 の「保存の途中に届く」は mapedit:deriveRuntimeTileUrl と mapedit:save を
// 止めて順序を作り出す（plugin-actions の holdMainHandler と同じ作り）。
// 読み直しは mapedit:request（開き直しが読むのと同じ経路）で確かめる。
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const EXT_URL = 'https://example.com/tiles/{z}/{x}/{y}.png';
const TYPED_URL = 'https://example.com/typed/{z}/{x}/{y}.png';
const INTERNAL_TILE_URL = /^app:\/\/bundle\/__local\//;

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

async function openHash(page: Page, hash: string, waitFor?: string): Promise<void> {
  await page.evaluate((nextHash) => { location.hash = nextHash; }, hash);
  await page.waitForLoadState('domcontentloaded');
  if (waitFor) await expect(page.locator(waitFor)).toBeVisible({ timeout: 15_000 });
}

/** upload-tile-refresh・tile-url-runtime-rebuild と同型のダイアログ差し替えハーネス */
async function installDialogHarness(app: ElectronApplication, imagePath: string): Promise<void> {
  await evalMain(app, async ({ dialog }, selectedImage) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selectedImage] })) as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  }, imagePath);
}

/** 確認・成功のメッセージボックスを常に OK（先頭ボタン）で応答させる */
async function stubMessageBoxOk(app: ElectronApplication): Promise<void> {
  await evalMain(app, async ({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
}

/**
 * main の IPC handler を、止めてから放す（plugin-actions の holdMainHandler と同型）。
 * arm で次の 1 回の呼び出しが放すまで届かない。release で放す
 */
async function holdMainHandler(
  app: ElectronApplication,
  channel: string,
): Promise<{
  arm: () => Promise<void>;
  release: () => Promise<void>;
  reached: () => Promise<boolean>;
  returned: () => Promise<boolean>;
}> {
  await evalMain(app, ({ ipcMain }, name) => {
    const state = globalThis as any;
    const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
    const original = handlers.get(name);
    if (!original) throw new Error(`${name} の handler がない`);
    state[`holdOriginal_${name}`] = original;
    ipcMain.removeHandler(name);
    ipcMain.handle(name, async (...args: unknown[]) => {
      const hold = state[`holdWait_${name}`];
      if (!hold) return state[`holdOriginal_${name}`](...args);
      state[`holdWait_${name}`] = null;
      state[`holdReached_${name}`] = true;
      await hold;
      try {
        return await state[`holdOriginal_${name}`](...args);
      } finally {
        state[`holdReturned_${name}`] = true;
      }
    });
  }, channel);
  return {
    arm: () =>
      evalMain(app, (_electron, name) => {
        const state = globalThis as any;
        state[`holdReached_${name}`] = false;
        state[`holdReturned_${name}`] = false;
        state[`holdWait_${name}`] = new Promise((resolve) => {
          state[`holdRelease_${name}`] = resolve;
        });
      }, channel),
    release: () =>
      evalMain(app, (_electron, name) => {
        const state = globalThis as any;
        state[`holdRelease_${name}`]?.();
        state[`holdRelease_${name}`] = null;
      }, channel),
    reached: () => evalMain(app, (_electron, name) => Boolean((globalThis as any)[`holdReached_${name}`]), channel),
    returned: () => evalMain(app, (_electron, name) => Boolean((globalThis as any)[`holdReturned_${name}`]), channel),
  };
}

async function mapUrlPair(page: Page): Promise<{ url: string | undefined; url_: string | undefined }> {
  return page.evaluate(() => {
    const md = (window as any).testDebug?.mapData?.value ?? {};
    return { url: md.url, url_: md.url_ };
  });
}

const urlInput = (page: Page) => page.getByTestId('map-tile-url');

/** 「地図タイル URL」欄に URL が入っている保存済みの地図を IPC で seed する */
async function seedMapWithTileUrl(page: Page): Promise<{ uid: string; slug: string }> {
  return page.evaluate(async (tileUrl) => {
    const mapSlug = `t373-${Date.now()}`;
    const mapR = await (window as any).mapedit.save({
      slug: mapSlug,
      mapObject: {
        mapID: mapSlug, title: { ja: 't373 map' },
        officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
        attr: { ja: 'attr' }, dataAttr: {}, description: {},
        license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: tileUrl, lang: 'ja',
        imageExtension: 'jpg', width: 400, height: 300,
        gcps: [], edges: [], sub_maps: [], strictMode: 'strict', vertexMode: 'plain', status: 'New',
      },
      tins: [],
    });
    if (!mapR || mapR.result !== 'Success') throw new Error(JSON.stringify(mapR));
    return { uid: mapR.uid, slug: mapSlug };
  }, EXT_URL);
}

/** 実 imageCutter を走らせる「地図画像をインポート」（実ボタン + dialog ハーネス） */
async function uploadLocalImage(app: ElectronApplication, page: Page, e2eRoot: string): Promise<{ width: number; height: number }> {
  const imagePath = path.join(e2eRoot, `upload-${Date.now()}.png`);
  const { Jimp } = await import('jimp');
  const width = 640;
  const height = 480;
  await new Jimp({ width, height, color: 0x0000ffff }).write(imagePath as `${string}.${string}`);
  await installDialogHarness(app, imagePath);
  await page.getByRole('button', { name: '地図画像をインポート' }).click();
  const okButton = page.getByRole('button', { name: 'OK' });
  await expect(okButton).toBeEnabled({ timeout: 60_000 });
  await okButton.click();
  await expect.poll(async () => (await mapUrlPair(page)).url_, { timeout: 30_000 }).toBeTruthy();
  return { width, height };
}

/** 保存を押し、登録した画像のタイルが恒久パスへ移るまで待つ（保存完了の目印） */
async function saveAndWaitImageTiles(page: Page, uid: string): Promise<void> {
  await page.getByTestId('editor-save').click();
  await expect.poll(
    async () => {
      const url_ = (await mapUrlPair(page)).url_ ?? '';
      return url_.includes(`/tiles/${uid}`) && !url_.includes('draft-tiles');
    },
    { timeout: 60_000 },
  ).toBe(true);
}

test.describe('ローカル画像の登録で地図タイル URL の欄が消える', () => {
  test('登録で欄の URL が消え、保存→読み直しても登録した画像のままである', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-t373-basic-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await stubMessageBoxOk(app);
      const { uid } = await seedMapWithTileUrl(page);
      await openHash(page, `#/mapedit?uid=${uid}`, '[data-testid="map-title"]');

      // 前提: 欄に URL が入っていて、表示用の URL もその URL
      await expect(urlInput(page)).toHaveValue(EXT_URL);
      expect((await mapUrlPair(page)).url_).toBe(EXT_URL);

      const { width, height } = await uploadLocalImage(app, page, e2eRoot);

      // case 1: 登録した時点で欄の URL は消える
      await expect(urlInput(page)).toHaveValue('');
      expect((await mapUrlPair(page)).url ?? '').toBeFalsy();
      expect((await mapUrlPair(page)).url_).toBeTruthy();

      await saveAndWaitImageTiles(page, uid);

      // case 2: 読み直すと、登録した画像のタイル（内部タイル）になり、元の URL のタイルではない
      const doc = await page.evaluate((u) => (window as any).mapedit.request(u), uid);
      expect(doc.url ?? '').toBeFalsy();
      expect(doc.url_).toBeTruthy();
      expect(doc.url_).toMatch(INTERNAL_TILE_URL);
      expect(doc.url_).toContain(`/tiles/${uid}`);
      expect(doc.url_).not.toContain('draft-tiles');
      expect(doc.url_).not.toBe(EXT_URL);
      // 幅と高さは登録した画像の値
      expect(doc.width).toBe(width);
      expect(doc.height).toBe(height);

      // 画面も欄も読み直した結果と一致している
      expect((await mapUrlPair(page)).url ?? '').toBeFalsy();
      await expect(urlInput(page)).toHaveValue('');
      await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み/);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('登録より前に打った欄の URL の確定が最初の保存の途中に届いても、登録した画像が勝つ', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-t373-before-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await stubMessageBoxOk(app);
      const { uid } = await seedMapWithTileUrl(page);
      await openHash(page, `#/mapedit?uid=${uid}`, '[data-testid="map-title"]');

      // 欄に打って、blur で確定させる。着地（導出）は止めておく
      const deriveHold = await holdMainHandler(app, 'mapedit:deriveRuntimeTileUrl');
      await deriveHold.arm();
      await urlInput(page).fill(TYPED_URL);
      await urlInput(page).blur();
      await expect.poll(() => deriveHold.reached(), { timeout: 30_000 }).toBe(true);
      // まだ着地していない（欄の値は打った字のまま、文書は元の URL）
      expect((await mapUrlPair(page)).url).toBe(EXT_URL);

      // 打った字の確定を待たせたまま、ローカル画像を登録する
      const { width, height } = await uploadLocalImage(app, page, e2eRoot);
      await expect(urlInput(page)).toHaveValue('');

      // 保存を、答えが届くまで止める
      const saveHold = await holdMainHandler(app, 'mapedit:save');
      await saveHold.arm();
      await page.getByTestId('editor-save').click();
      await expect.poll(() => saveHold.reached(), { timeout: 60_000 }).toBe(true);

      // 保存の途中に、打った字の確定を届かせる
      await deriveHold.release();
      await expect.poll(() => deriveHold.returned(), { timeout: 30_000 }).toBe(true);
      // main の答えが renderer で着地するまでの短い猶予（IPC の返りの処理）
      await page.waitForTimeout(300);
      await saveHold.release();
      await expect.poll(
        async () => {
          const url_ = (await mapUrlPair(page)).url_ ?? '';
          return url_.includes(`/tiles/${uid}`) && !url_.includes('draft-tiles');
        },
        { timeout: 60_000 },
      ).toBe(true);

      // 登録した画像が勝つ: 欄の URL は残らず、保存されるものと表示が一致する
      expect((await mapUrlPair(page)).url ?? '').toBeFalsy();
      await expect(urlInput(page)).toHaveValue('');
      await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み/);
      const doc = await page.evaluate((u) => (window as any).mapedit.request(u), uid);
      expect(doc.url ?? '').toBeFalsy();
      expect(doc.url_).toMatch(INTERNAL_TILE_URL);
      expect(doc.url_).toContain(`/tiles/${uid}`);
      expect(doc.url_).not.toContain('draft-tiles');
      expect(doc.width).toBe(width);
      expect(doc.height).toBe(height);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('登録のあとに打った欄の URL の確定が最初の保存の途中に届いても、登録した画像が勝つ', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-t373-after-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await stubMessageBoxOk(app);
      const { uid } = await seedMapWithTileUrl(page);
      await openHash(page, `#/mapedit?uid=${uid}`, '[data-testid="map-title"]');

      const { width, height } = await uploadLocalImage(app, page, e2eRoot);
      await expect(urlInput(page)).toHaveValue('');

      // 登録後に欄へ打って、blur で確定させる。着地（導出）は止めておく
      const deriveHold = await holdMainHandler(app, 'mapedit:deriveRuntimeTileUrl');
      await deriveHold.arm();
      await urlInput(page).fill(TYPED_URL);
      await urlInput(page).blur();
      await expect.poll(() => deriveHold.reached(), { timeout: 30_000 }).toBe(true);

      // 保存を、答えが届くまで止める
      const saveHold = await holdMainHandler(app, 'mapedit:save');
      await saveHold.arm();
      await page.getByTestId('editor-save').click();
      await expect.poll(() => saveHold.reached(), { timeout: 60_000 }).toBe(true);

      // 保存の途中に、打った字の確定を届かせる
      await deriveHold.release();
      await expect.poll(() => deriveHold.returned(), { timeout: 30_000 }).toBe(true);
      // main の答えが renderer で着地するまでの短い猶予（IPC の返りの処理）
      await page.waitForTimeout(300);
      await saveHold.release();
      await expect.poll(
        async () => {
          const url_ = (await mapUrlPair(page)).url_ ?? '';
          return url_.includes(`/tiles/${uid}`) && !url_.includes('draft-tiles');
        },
        { timeout: 60_000 },
      ).toBe(true);

      // 登録した画像が勝つ: 欄の URL は残らず、保存されるものと表示が一致する
      expect((await mapUrlPair(page)).url ?? '').toBeFalsy();
      await expect(urlInput(page)).toHaveValue('');
      await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み/);
      const doc = await page.evaluate((u) => (window as any).mapedit.request(u), uid);
      expect(doc.url ?? '').toBeFalsy();
      expect(doc.url_).toMatch(INTERNAL_TILE_URL);
      expect(doc.url_).toContain(`/tiles/${uid}`);
      expect(doc.url_).not.toContain('draft-tiles');
      expect(doc.width).toBe(width);
      expect(doc.height).toBe(height);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('登録より前に打った欄の URL の確定が登録のあと・保存の前に届いても、登録した画像が勝つ', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-t373-mid-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await stubMessageBoxOk(app);
      const { uid } = await seedMapWithTileUrl(page);
      await openHash(page, `#/mapedit?uid=${uid}`, '[data-testid="map-title"]');

      // 欄に打って、blur で確定させる。着地（導出）は止めておく
      const deriveHold = await holdMainHandler(app, 'mapedit:deriveRuntimeTileUrl');
      await deriveHold.arm();
      await urlInput(page).fill(TYPED_URL);
      await urlInput(page).blur();
      await expect.poll(() => deriveHold.reached(), { timeout: 30_000 }).toBe(true);

      // 打った字の確定を待たせたまま、ローカル画像を登録し、その後に確定を届かせる
      const { width, height } = await uploadLocalImage(app, page, e2eRoot);
      await deriveHold.release();
      await expect.poll(() => deriveHold.returned(), { timeout: 30_000 }).toBe(true);
      // main の答えが renderer で着地するまでの短い猶予（IPC の返りの処理）
      await page.waitForTimeout(300);

      // 登録した画像が勝つ: 欄の URL は残らず、表示用の URL も登録した画像のまま
      expect((await mapUrlPair(page)).url ?? '').toBeFalsy();
      await expect(urlInput(page)).toHaveValue('');
      expect((await mapUrlPair(page)).url_).not.toBe(TYPED_URL);
      expect((await mapUrlPair(page)).url_).toBeTruthy();

      // 保存→読み直しても登録した画像
      await saveAndWaitImageTiles(page, uid);
      const doc = await page.evaluate((u) => (window as any).mapedit.request(u), uid);
      expect(doc.url ?? '').toBeFalsy();
      expect(doc.url_).toMatch(INTERNAL_TILE_URL);
      expect(doc.url_).toContain(`/tiles/${uid}`);
      expect(doc.width).toBe(width);
      expect(doc.height).toBe(height);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('登録のあとに打った欄の URL の確定が最初の保存の直後に届いても、登録した画像が勝つ', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-t373-after2-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await stubMessageBoxOk(app);
      const { uid } = await seedMapWithTileUrl(page);
      await openHash(page, `#/mapedit?uid=${uid}`, '[data-testid="map-title"]');

      const { width, height } = await uploadLocalImage(app, page, e2eRoot);
      await expect(urlInput(page)).toHaveValue('');

      // 登録後に欄へ打って、blur で確定させる。着地（導出）は止めておく
      const deriveHold = await holdMainHandler(app, 'mapedit:deriveRuntimeTileUrl');
      await deriveHold.arm();
      await urlInput(page).fill(TYPED_URL);
      await urlInput(page).blur();
      await expect.poll(() => deriveHold.reached(), { timeout: 30_000 }).toBe(true);

      // 保存を最後まで済ませてから、打った字の確定を届かせる
      await saveAndWaitImageTiles(page, uid);
      await deriveHold.release();
      await expect.poll(() => deriveHold.returned(), { timeout: 30_000 }).toBe(true);
      // main の答えが renderer で着地するまでの短い猶予（IPC の返りの処理）
      await page.waitForTimeout(300);

      // 登録した画像が勝つ: 欄の URL は残らず、保存されるものと表示が一致する
      expect((await mapUrlPair(page)).url ?? '').toBeFalsy();
      await expect(urlInput(page)).toHaveValue('');
      await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み/);
      expect((await mapUrlPair(page)).url_).toContain(`/tiles/${uid}`);
      const doc = await page.evaluate((u) => (window as any).mapedit.request(u), uid);
      expect(doc.url ?? '').toBeFalsy();
      expect(doc.url_).toMatch(INTERNAL_TILE_URL);
      expect(doc.url_).toContain(`/tiles/${uid}`);
      expect(doc.width).toBe(width);
      expect(doc.height).toBe(height);
    } finally {
      await quitElectronApplication(app);
    }
  });
});
