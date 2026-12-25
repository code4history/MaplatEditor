// アプリ編集のソースのカード（AppSourceEditor）まで開く e2e 共通の補助。
// 存在範囲つきのベースマップのマスタと、そのソースを持つアプリを作り、ソースのカードまで開く。
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import path from 'node:path';
import { baseMapMasterDoc, seedBaseMap } from './baseMapSeed';
import { evalMain } from './evalMain';

const projectRoot = path.resolve(import.meta.dirname, '../../..');

// 存在範囲のマスタ（外接の矩形は 130.25, 32.5, 131.75, 33.8）
export const COVERAGE_LNG_LATS: [number, number][] = [
  [130.25, 32.5],
  [131.75, 32.5],
  [131.75, 33.25],
  [130.9, 33.8],
  [130.25, 33.25],
];

export async function launchApp(e2eRoot: string, size?: { width: number; height: number }): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${e2eRoot}`],
    cwd: projectRoot,
    env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  if (size) {
    await evalMain(app, async ({ BrowserWindow }, s) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setSize(s.width, s.height);
    }, size);
    // 窓の大きさの変更は少し遅れて届く。大きさが 2 秒落ち着くまで待つ（地図の上の座標がずれないように）
    let last = '';
    let stableSince = Date.now();
    for (let i = 0; i < 100; i++) {
      const now = JSON.stringify(await page.evaluate(() => [innerWidth, innerHeight]));
      if (now !== last) { last = now; stableSince = Date.now(); }
      if (Date.now() - stableSince >= 2000) break;
      await page.waitForTimeout(200);
    }
  }
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  await page.route('**/tile.openstreetmap.org/**', (route) => route.fulfill({ status: 404, body: '' }));
  await page.route('https://example.com/**', (route) => route.fulfill({ status: 404, body: '' }));
  return { app, page };
}

export async function openSourceCard(
  page: Page,
  prefix: string,
  overrides?: Record<string, unknown>,
): Promise<{ card: Locator; masterSlug: string }> {
  const masterSlug = `${prefix}-base-${Date.now()}`;
  await seedBaseMap(page, masterSlug, baseMapMasterDoc({
    kind: 'tms',
    maptype: null,
    url: 'https://example.com/{z}/{x}/{y}.png',
    title: { ja: 'Polygon マスタ' },
    label: { ja: 'Polygon マスタ' },
    coverageLngLats: COVERAGE_LNG_LATS,
  }));
  const appUid = await page.evaluate(async ({ slug, srcs }) => {
    const saved = await window.appedit.save({
      slug,
      document: {
        appID: slug, appName: { ja: 'Polygon App' }, title: { ja: 'Polygon App' },
        description: {}, keywords: '', siteUrl: '', lang: 'ja',
        sources: srcs, pois: [], httpSettings: {}, appSettings: {}, manifestSettings: {},
      },
    });
    if (!saved || saved.result !== 'Success') throw new Error(`app create failed: ${JSON.stringify(saved)}`);
    return saved.uid as string;
  }, {
    slug: `${prefix}-app-${Date.now()}`,
    srcs: [{ sourceType: 'tms', mapUid: masterSlug, role: 'base', startFrom: true, ...(overrides ? { overrides } : {}) }],
  });
  await page.evaluate((uid: string) => { location.hash = `#/appedit?uid=${uid}`; }, appUid);
  await expect(page.getByTestId('app-id')).toBeVisible({ timeout: 30000 });
  await page.getByTestId('app-sources-tab').click();
  const card = page.getByTestId(`app-selected-source-${masterSlug}`);
  await expect(card).toBeVisible({ timeout: 30000 });
  return { card, masterSlug };
}

/** 保存前の値（アプリ文書のソースの overrides.envelopeLngLats） */
export async function savedEnvelope(page: Page, mapUid: string): Promise<unknown> {
  return await page.evaluate((uid: string) => {
    const data = (window as any).testDebug.appData.value;
    const source = (data.sources ?? []).find((s: any) => s.mapUid === uid);
    return source ? source.overrides?.envelopeLngLats ?? null : null;
  }, mapUid);
}

export async function historyPointer(page: Page): Promise<number | null> {
  return await page.evaluate(() => (window as any).testDebug.historyPointer());
}
