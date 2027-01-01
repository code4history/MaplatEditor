// アプリの「この地図について」（紹介の本文と案内のリンク）の E2E。
//
//   case 1  アプリの編集画面で本文・画像・リンクを書き、保存して開き直しても残る。Undo は 1 回で 1 つ戻る。
//           書き出すと、アプリ JSON に about、index.html に字、ZIP に画像が入り、取り込むと素材の参照へ戻る
//   case 3  取り込みは、画像の行き先だけを素材へ戻し（文字とリンクは触らない）、拡張子を中身の形式に合わせ、
//           ZIP に無い画像は「欠け」として先に知らせる
//   case 2  書いていないアプリは、アプリ JSON にも index.html にも何も足さない
//
// 写真は APP_ABOUT_SCREENSHOT_DIR を指定したときだけ撮る（操作の UI 点検用）。
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import AdmZip from 'adm-zip';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { openInWindow, routeOsmTilesToFixture, serveExportedZip } from './helpers/exportedApp';
import { PNG_B64, launch, openHash, stubMessageBoxAutoOk } from './helpers/mapPackage';
import { readOperationNotice } from './helpers/operationNotice';
import { pickImageToken } from './helpers/pickedImage';

const SHOT_DIR = process.env.APP_ABOUT_SCREENSHOT_DIR;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOT_DIR) return;
  await mkdir(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
}

async function createApp(page: Page, slug: string): Promise<string> {
  return page.evaluate(async (appID) => {
    const osm = (await window.baseMaps.list()).find((item) => item.mapID === 'osm');
    const result = await window.appedit.save({
      slug: appID,
      document: {
        appID, appName: { ja: '見本町古地図' }, title: { ja: '見本町古地図' }, description: { ja: '短い紹介' }, keywords: {}, siteUrl: '', lang: 'ja',
        sources: [{ sourceType: 'builtin', mapUid: 'osm', baseMapUid: osm?.uid, role: 'base', overrides: {} }], startFrom: 'osm',
        appSettings: { homeLng: 139.767, homeLat: 35.681, defaultZoom: 15 }, pois: [], httpSettings: { pwaManifest: false }, manifestSettings: {},
      },
    });
    if (result?.result !== 'Success') throw new Error(JSON.stringify(result));
    return result.uid as string;
  }, slug);
}

const loadApp = (page: Page, uid: string): Promise<any> =>
  page.evaluate(async (u) => { const loaded = await window.appedit.request(u); return loaded?.document ?? loaded; }, uid);

async function exportZip(app: ElectronApplication, page: Page, uid: string, zipPath: string): Promise<AdmZip> {
  await evalMain(app, async ({ dialog }, zip) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: zip })) as typeof dialog.showSaveDialog;
  }, zipPath);
  const exported = await page.evaluate(async (u) => {
    const loaded = await window.appedit.request(u);
    return window.appedit.export(loaded.document ?? loaded);
  }, uid);
  expect(exported?.result).toBe('Success');
  await page.locator('.modal.d-block').getByRole('button', { name: 'OK' }).click({ timeout: 30_000 }).catch(() => {});
  return new AdmZip(zipPath);
}

test.describe('この地図について', () => {
  test('case 1: 書いて、保存し、書き出して、取り込む', async () => {
    test.setTimeout(240_000);
    const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-about-'));
    const { app, page } = await launch(root);
    try {
      await stubMessageBoxAutoOk(app);
      const png = path.join(root, 'castle.png');
      await writeFile(png, Buffer.from(PNG_B64, 'base64'));
      const token = await pickImageToken(app, page, png);
      const assetUid = await page.evaluate(async (t) => {
        const added = await window.imageAssets.add({ slug: 'castle', title: { ja: '城' }, lang: 'ja', sourceName: 'castle.png', token: t });
        if (!('uid' in added)) throw new Error(JSON.stringify(added));
        return added.uid as string;
      }, token);
      const uid = await createApp(page, 'about-app');
      await page.setViewportSize({ width: 1280, height: 800 });
      await openHash(page, `#/appedit?uid=${uid}`);
      await expect(page.getByTestId('app-id')).toHaveValue('about-app', { timeout: 30_000 });

      // 何も書いていないときは、表示の例の代わりに案内が出る
      const section = page.getByTestId('app-about');
      await section.scrollIntoViewIfNeeded();
      await expect(page.getByTestId('app-about-empty')).toBeVisible();
      await shot(page, 'editor-empty');

      // 書き方のボタン。選んだ文字は見出し・箇条書きになり、入った見本は選ばれていてすぐ打ち替えられる
      const body = page.getByTestId('app-about-body');
      await page.getByTestId('app-about-heading').click();
      await expect(body).toHaveValue('## 見出し');
      await page.keyboard.type('収めた地図');
      await expect(body).toHaveValue('## 収めた地図');
      await page.keyboard.press('End');
      await page.getByTestId('app-about-list').click();
      await page.keyboard.type('城下絵図');
      await expect(body).toHaveValue('## 収めた地図\n- 城下絵図');
      await page.keyboard.press('End');
      await page.keyboard.type('\n\n');

      // 外の画像は入れずに理由を出す。素材の画像は入る
      const picker = page.getByTestId('asset-picker-dialog');
      await page.getByTestId('app-about-image').click();
      await picker.getByRole('button', { name: 'URL', exact: true }).click();
      await picker.locator('input[type=text]').fill('https://example.com/a.png');
      await picker.getByRole('button', { name: 'この URL を使用' }).click();
      await expect(section.getByText('アセットの画像だけ')).toBeVisible();
      await page.getByTestId('app-about-image').click();
      await picker.getByRole('button', { name: /castle/ }).click();
      await expect(section.getByText('アセットの画像だけ')).toHaveCount(0);
      await expect(body).toHaveValue(new RegExp(`!\\[画像の説明\\]\\(maplat-asset:${assetUid}\\)$`));
      await page.keyboard.type('城の絵');

      // リンク: 使えない行き先は理由が出る
      await page.getByTestId('app-about-add-link').click();
      await page.getByTestId('app-about-link-label').fill('作った人');
      await page.getByTestId('app-about-link-url').fill('javascript:alert(1)');
      await expect(section.getByText('この行き先は使えません')).toBeVisible();
      await page.getByTestId('app-about-link-url').fill('https://example.com/');
      await expect(section.getByText('この行き先は使えません')).toHaveCount(0);

      const preview = page.getByTestId('app-about-preview');
      await expect(preview.getByText('収めた地図')).toBeVisible();
      await expect(preview.getByText('短い紹介')).toBeVisible();
      await expect.poll(() => preview.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      // 表示の例のリンクは押しても画面を離れない
      const windows = app.windows().length;
      await preview.getByRole('link', { name: '作った人' }).click();
      expect(app.windows().length).toBe(windows);
      await expect(section).toBeVisible();
      await section.scrollIntoViewIfNeeded();
      await shot(page, 'editor-written');
      await page.setViewportSize({ width: 1000, height: 640 });
      await section.scrollIntoViewIfNeeded();
      await shot(page, 'editor-written-1000');
      await page.setViewportSize({ width: 1280, height: 800 });

      // Undo は 1 回で 1 つ戻る
      await page.getByTestId('app-about-add-link').click();
      await expect(page.getByTestId('app-about-link-row')).toHaveCount(2);
      await page.locator('[data-editor-action="undo"]').click();
      await expect(page.getByTestId('app-about-link-row')).toHaveCount(1);
      await expect(page.getByTestId('app-about-link-url')).toHaveValue('https://example.com/');

      await page.locator('[data-editor-action="save"]').click();
      const expected = {
        body: { ja: `## 収めた地図\n- 城下絵図\n\n![城の絵](maplat-asset:${assetUid})` },
        links: [{ label: { ja: '作った人' }, url: 'https://example.com/' }],
      };
      await expect.poll(async () => (await loadApp(page, uid)).about, { timeout: 20_000 }).toEqual(expected);

      // 素材を消す前の確認に、使っているアプリが出る
      const refs = await page.evaluate((u) => window.imageAssets.findReferences(u), assetUid);
      expect(refs.apps.map((row) => row.slug)).toEqual(['about-app']);

      // 書き出し: アプリ JSON・画像・index.html
      const zipPath = path.join(root, 'about.zip');
      const zip = await exportZip(app, page, uid, zipPath);
      const json = JSON.parse(zip.getEntry('apps/about-app.json')!.getData().toString('utf8'));
      expect(json.about).toEqual({
        body: '## 収めた地図\n- 城下絵図\n\n![城の絵](imgs/castle.png)',
        links: [{ label: '作った人', url: 'https://example.com/' }],
      });
      expect(zip.getEntry('imgs/castle.png')).not.toBeNull();
      const tiles = await routeOsmTilesToFixture(app);
      const served = await serveExportedZip(zipPath, path.join(root, 'served'));
      try {
        const { win } = await openInWindow(app, `${served.origin}/index.html`);
        // JavaScript が動くときは地図だけが見え、裏のリンクへは移れない
        await expect(win.locator('#maplat-about')).toBeHidden();
        await expect(win.locator('.mainview')).toBeVisible();
        // JavaScript が動かないときの見え方（印が付かない）: 文章だけが見える
        await win.evaluate(() => document.documentElement.classList.remove('maplat-js'));
        const about = win.locator('#maplat-about');
        await expect(about).toBeVisible();
        await expect(win.locator('.mainview')).toBeHidden();
        await expect(about.getByRole('heading', { name: '見本町古地図' })).toBeVisible();
        await expect(about.getByText('短い紹介')).toBeVisible();
        await expect(about.getByRole('link', { name: '作った人' })).toHaveAttribute('href', 'https://example.com/');
        await about.locator('img').scrollIntoViewIfNeeded();
        await expect.poll(() => about.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
        await shot(win, 'exported-no-js');
        await win.close();
      } finally {
        await served.close();
        await tiles.unroute();
      }

      // 取り込み: 本文の画像が素材の参照へ戻る（同じ中身の素材は増えない）
      await evalMain(app, async ({ dialog }, file) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog;
      }, zipPath);
      await openHash(page, '#/applist');
      await page.locator('[data-resource-import]').click();
      await page.getByTestId('app-import-submit').click();
      await readOperationNotice(page, { timeout: 120_000 });
      const apps = await page.evaluate(async () => (await window.applist.request('', 1, 100)).docs);
      const imported = apps.find((row: { uid: string }) => row.uid !== uid);
      expect((await loadApp(page, imported.uid)).about).toEqual(expected);
      expect(await page.evaluate(async () => (await window.imageAssets.list()).length)).toBe(1);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('case 2: 書いていないアプリには、何も足さない', async () => {
    test.setTimeout(120_000);
    const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-about-none-'));
    const { app, page } = await launch(root);
    try {
      await stubMessageBoxAutoOk(app);
      const uid = await createApp(page, 'plain-app');
      const zip = await exportZip(app, page, uid, path.join(root, 'plain.zip'));
      expect(JSON.parse(zip.getEntry('apps/plain-app.json')!.getData().toString('utf8'))).not.toHaveProperty('about');
      const html = zip.getEntry('index.html')!.getData().toString('utf8');
      expect(html).not.toContain('maplat-about');
      expect(html).not.toContain('maplat-js');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('case 3: 取り込みは画像の行き先だけを戻し、欠けた画像は先に知らせる', async () => {
    test.setTimeout(120_000);
    const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-about-zip-'));
    const { app, page } = await launch(root);
    try {
      await stubMessageBoxAutoOk(app);
      const uid = await createApp(page, 'crafted-app');
      const zip = await exportZip(app, page, uid, path.join(root, 'base.zip'));
      const entry = zip.getEntry('apps/crafted-app.json')!;
      const json = JSON.parse(entry.getData().toString('utf8'));
      const text = (src: string) => `![城](${src}) と imgs/photo.txt\n[資料](https://example.org/imgs/photo.txt)\n![欠け](imgs/absent.png)`;
      json.about = { body: text('imgs/photo.txt') };
      zip.updateFile(entry, Buffer.from(JSON.stringify(json)));
      zip.addFile('imgs/photo.txt', Buffer.from(PNG_B64, 'base64'));
      const crafted = path.join(root, 'crafted.zip');
      zip.writeZip(crafted);
      await evalMain(app, async ({ dialog }, file) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog;
      }, crafted);
      await openHash(page, '#/applist');
      await page.locator('[data-resource-import]').click();
      const dialog = page.getByTestId('app-import-dialog');
      await expect(dialog.getByText('imgs/absent.png')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('app-import-submit')).toBeDisabled();
      await dialog.getByLabel('欠けたままインポートする').check();
      await page.getByTestId('app-import-submit').click();
      await readOperationNotice(page, { timeout: 60_000 });
      const assets = await page.evaluate(() => window.imageAssets.list());
      expect(assets.map((row) => [row.slug, row.ext, row.mime])).toEqual([['photo', 'png', 'image/png']]);
      const apps = await page.evaluate(async () => (await window.applist.request('', 1, 100)).docs);
      const imported = apps.find((row: { uid: string }) => row.uid !== uid);
      expect((await loadApp(page, imported.uid)).about.body).toEqual({ ja: text(`maplat-asset:${assets[0].uid}`) });
    } finally {
      await quitElectronApplication(app);
    }
  });
});
