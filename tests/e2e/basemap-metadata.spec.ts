// UI保存往復・任意欄・viewer情報ダイアログを実物で確認する。
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { installLeaveNavGate } from './helpers/leaveNavGate';
import { openViewerMapInfo, waitViewerSplashHidden } from './helpers/viewerDom';
import { routeOsmTilesToFixture } from './helpers/exportedApp';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const keys = ['createdAt', 'era', 'contributor', 'mapper', 'reference', 'description'];
const values = Object.fromEntries(keys.map(key => [key, { ja: `${key} 日本語`, en: `${key} English` }]));
async function launch() {
  const fixtureDir = path.join(projectRoot, '.tmp-smoke');
  await mkdir(fixtureDir, { recursive: true });
  const e2eRoot = await mkdtemp(path.join(fixtureDir, 'basemap-metadata-e2e-'));
  const app = await electron.launch({ args: [projectRoot, `--user-data-dir=${e2eRoot}`], cwd: projectRoot,
    env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot } });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  const saveFolder = await page.evaluate(() => window.settings.get('saveFolder'));
  expect(path.resolve(saveFolder).startsWith(e2eRoot + path.sep)).toBe(true);
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  return { app, page };
}
async function seed(page: Page, metadata = false, tileUrl = 'https://metadata.example.test/{z}/{x}/{y}.png') {
  const slug = `basemap-metadata-${Date.now()}`;
  const result = await page.evaluate(async ({ slug, meta, tileUrl }) => (window as any).baseMaps.saveUser({
    create: true, uid: crypto.randomUUID(), slug,
    tms: { kind: 'tms', lang: 'ja', title: { ja: slug }, label: { ja: slug }, attr: { ja: '出典' },
      url: tileUrl, minZoom: 0, maxZoom: 18, thumbnail: '', coverageLngLats: null, ...meta },
  }), { slug, meta: metadata ? values : {}, tileUrl });
  expect(result.result).toBe('Success');
  return { uid: result.uid as string, slug };
}
async function open(page: Page, slug: string) {
  await page.evaluate(() => { location.hash = '/basemaps'; });
  await page.getByTestId(`basemap-row-${slug}`).click();
  await expect(page.getByTestId('basemap-title')).toBeVisible();
}

test('6項目を日本語と英語で入力し保存・一覧へ戻る・再読込で保つ', async () => {
 test.setTimeout(180000);
 const { app, page } = await launch();
 try {
  const item = await seed(page);
  await open(page, item.slug);
  await page.getByTestId('basemap-source-metadata').locator('summary').click();
  for (const lang of ['ja', 'en'] as const) {
   await page.getByTestId('editor-language').selectOption(lang);
   for (const key of keys) {
    await page.getByTestId(`basemap-meta-${key}`).fill(values[key][lang]);
    await page.getByTestId(`basemap-meta-${key}`).press('Tab');
   }
  }
  await expect(page.getByTestId('editor-save')).toBeEnabled();
  await page.getByTestId('editor-save').click();
  await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i);
  // 広い画面のmaster/detailでは戻るボタンがないため、一覧ルートへ戻して文書を閉じる。
  await page.evaluate(() => { location.hash = '/basemaps'; });
  await expect(page.getByTestId('basemap-title')).toHaveCount(0);
  await open(page, item.slug);
  await expect(page.getByTestId('basemap-source-metadata')).toHaveAttribute('open', '');
  for (const lang of ['ja', 'en'] as const) {
   await page.getByTestId('editor-language').selectOption(lang);
   for (const key of keys) await expect(page.getByTestId(`basemap-meta-${key}`)).toHaveValue(values[key][lang]);
  }
 } finally { await quitElectronApplication(app); }
});

test('ベースマップ保存の直後に一覧へ戻ると、一覧の読み直しが遅れても編集画面が開き直さない', async () => {
 test.setTimeout(180000);
 const { app, page } = await launch();
 try {
  const item = await seed(page);
  await open(page, item.slug);
  await page.getByTestId('basemap-source-metadata').locator('summary').click();
  await page.getByTestId('basemap-meta-era').fill('era 日本語');
  await page.getByTestId('basemap-meta-era').press('Tab');
  // 保存の後の一覧の読み直しを遅らせる（遅い CI と同じ順序を確実に作る）
  await evalMain(app, ({ ipcMain }) => {
   const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
   const original = handlers.get('search:baseMaps');
   if (!original) throw new Error('search:baseMaps の handler がない');
   ipcMain.removeHandler('search:baseMaps');
   ipcMain.handle('search:baseMaps', async (...args) => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    return original(...args);
   });
  });
  await expect(page.getByTestId('editor-save')).toBeEnabled();
  await page.getByTestId('editor-save').click();
  await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i);
  await page.evaluate(() => { location.hash = '/basemaps'; });
  await expect(page.getByTestId('basemap-title')).toHaveCount(0);
  // 遅らせた読み直しが終わった後も、一覧のままである
  await page.waitForTimeout(3000);
  await expect(page.getByTestId('basemap-title')).toHaveCount(0);
  expect(await page.evaluate(() => location.hash)).toBe('#/basemaps');
 } finally { await quitElectronApplication(app); }
});

test('新規作成の保存の直後に一覧へ戻ると、保存後の再選択が編集画面を開き直さない', async () => {
 test.setTimeout(180000);
 const { app, page } = await launch();
 try {
  const slug = `basemap-new-leave-${Date.now()}`;
  await page.evaluate(() => { location.hash = '/basemaps'; });
  await page.getByTestId('basemap-new').click();
  await page.getByTestId('basemap-kind-tms').click();
  await expect(page.getByTestId('basemap-title')).toBeVisible();
  for (const [testid, value] of [
    ['basemap-slug', slug],
    ['basemap-title', '新規離脱テスト'],
    ['basemap-attr', '© 新規離脱テスト'],
    ['basemap-url', 'https://metadata.example.test/{z}/{x}/{y}.png'],
  ] as const) {
   await page.getByTestId(testid).fill(value);
   await page.getByTestId(testid).press('Tab');
  }
  await expect(page.getByTestId('editor-save')).toBeEnabled();
  await page.getByTestId('editor-save').click();
  await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i);
  // 保存の直後に一覧へ戻る（保存後の行の再選択と競合するタイミング）
  await page.evaluate(() => { location.hash = '/basemaps'; });
  await expect(page.getByTestId('basemap-title')).toHaveCount(0);
  await page.waitForTimeout(3000);
  await expect(page.getByTestId('basemap-title')).toHaveCount(0);
  expect(await page.evaluate(() => location.hash)).toBe('#/basemaps');
 } finally { await quitElectronApplication(app); }
});

test('新規作成の保存後に一覧への遷移が確定しないうちに読み直しが終わっても、遷移が生き残る', async () => {
 test.setTimeout(180000);
 const { app, page } = await launch();
 try {
  const slug = `basemap-race-${Date.now()}`;
  await page.evaluate(() => { location.hash = '/basemaps'; });
  await page.getByTestId('basemap-new').click();
  await page.getByTestId('basemap-kind-tms').click();
  await expect(page.getByTestId('basemap-title')).toBeVisible();
  for (const [testid, value] of [
    ['basemap-slug', slug],
    ['basemap-title', '遷移競合テスト'],
    ['basemap-attr', '© 遷移競合テスト'],
    ['basemap-url', 'https://metadata.example.test/{z}/{x}/{y}.png'],
  ] as const) {
   await page.getByTestId(testid).fill(value);
   await page.getByTestId(testid).press('Tab');
  }
  // 保存の後の一覧の読み直しを遅らせる（読み直しの完了が遷移の確定より先に来る順序を作る）
  await evalMain(app, ({ ipcMain }) => {
   const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
   const original = handlers.get('search:baseMaps');
   if (!original) throw new Error('search:baseMaps の handler がない');
   ipcMain.removeHandler('search:baseMaps');
   ipcMain.handle('search:baseMaps', async (...args: unknown[]) => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    return (original as any)(...args);
   });
  });
  // 一覧への遷移を「開始したまま確定しない」ように止める
  const gate = await installLeaveNavGate(page, '/basemaps');
  await expect(page.getByTestId('editor-save')).toBeEnabled();
  await page.getByTestId('editor-save').click();
  await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i);
  // 読み直しが終わる前に一覧への遷移を始める（遷移はまだ確定しない）
  await page.evaluate(() => { location.hash = '/basemaps'; });
  await page.waitForFunction(() => (window as any).__leaveNavGate.hit, undefined, { timeout: 15000 });
  // 読み直しが完了するのを待つ（遷移はまだ確定しないまま）
  await page.waitForTimeout(3000);
  await gate.release();
  // 先行の遷移が生き残り、編集画面は閉じたまま
  await expect(page.getByTestId('basemap-title')).toHaveCount(0);
  expect(await page.evaluate(() => location.hash)).toBe('#/basemaps');
 } finally { await quitElectronApplication(app); }
});

test('未設定では閉じて始まりビルトインには任意欄がない', async () => {
 const { app, page } = await launch();
 try {
  const item = await seed(page);
  await open(page, item.slug);
  await expect(page.getByTestId('basemap-source-metadata')).not.toHaveAttribute('open', '');
  // 広い画面のmaster/detailでは戻るボタンがないため、一覧ルートへ戻して文書を閉じる。
  await page.evaluate(() => { location.hash = '/basemaps'; });
  await expect(page.getByTestId('basemap-title')).toHaveCount(0);
  await page.getByTestId('basemap-row-osm').click();
  await expect(page.getByTestId('basemap-editor-readonly')).toBeVisible();
  await expect(page.getByTestId('basemap-source-metadata')).toHaveCount(0);
 } finally { await quitElectronApplication(app); }
});

test('最初に表示するベースマップの6項目がプレビュー情報ダイアログへ届く', async () => {
 test.setTimeout(180000);
 const { app, page } = await launch();
 const tiles = await routeOsmTilesToFixture(app);
 try {
  const item = await seed(page, true, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  const appSlug = `basemap-metadata-${Date.now()}`;
  const saved = await page.evaluate(async ({ item, appSlug }) => window.appedit.save({ slug: appSlug, document: {
    appID: appSlug, appName: { ja: '出典プレビュー' }, title: { ja: '出典プレビュー' }, lang: 'ja',
    description: {}, keywords: '', siteUrl: '', pois: [],
    sources: [{ sourceType: 'tms', role: 'base', baseMapUid: item.uid, mapID: item.slug, startFrom: true, overrides: {} }],
    appSettings: { homeLng: 141.35, homeLat: 43.06, defaultZoom: 14 },
  } }), { item, appSlug });
  expect(saved.result).toBe('Success');
  await page.evaluate(() => { location.hash = '/applist'; });
  await page.locator('[data-resource-uid] a').first().click();
  await expect(page.getByTestId('app-id')).toBeVisible();
  await page.locator('[role="tab"]').filter({ hasText: /プレビュー|Preview/ }).click();
  const handle = await page.locator('iframe.preview-map').elementHandle();
  const frame = await handle!.contentFrame();
  if (!frame) throw new Error('プレビューiframeなし');
  await frame.waitForFunction(() => !!(window as any).__maplatPreview, undefined, { timeout: 90000 });
  await waitViewerSplashHidden(frame);
  // スプラッシュが消えても UI の app-ready 通知が後から届くことがある。
  // 地図情報ボタンは app-ready 後に有効になるため、その状態まで待つ。
  await frame.waitForFunction(() => {
    const host = document.querySelector('maplat-ui');
    const info = host?.shadowRoot?.querySelector('[part~="info"]');
    return Boolean(info && !(info as HTMLElement).hidden);
  }, undefined, { timeout: 30000 });
  // @maplat/ui 1.3: 地図情報の窓は <maplat-ui> の part="map-info-modal"、項目の値は dd[part="map-meta-<キー>"]
  // （1.2 までは .ol-copyright button で開く .modal_map の .<キー>_div）
  const info = await openViewerMapInfo(frame);
  for (const key of keys) await expect(info.locator(`dd[part~="map-meta-${key}"]`)).toContainText(values[key].ja);
 } finally { await tiles.unroute(); await quitElectronApplication(app); }
});
