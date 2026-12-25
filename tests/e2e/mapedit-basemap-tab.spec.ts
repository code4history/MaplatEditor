// MapEdit のベースマップのタブ（子コンポーネント MapEditBaseMapTab）の E2E。
// 親（MapEdit.vue）が provide した文脈を子が inject して使うので、親と子をまたぐ結びが保たれていることを確かめる:
//   - タブは v-show のまま（別のタブでは隠れるが DOM は残る＝状態を保つ）
//   - 親の composable の ref（baseMapSelectorListRef）が子の template の ref に結ばれ、IPC の読込後に一覧が描かれる
//   - 検索欄（v-model:query）が子から親の ref を通って一覧を絞る
//   - 範囲の指定ボタン→モーダル（showBaseMapRegionModal）が開き、閉じるで戻る
//   - 右ペインの追加・削除（setBaseMapEnabled）が親の composable を通って反映される
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';

const projectRoot = path.resolve(import.meta.dirname, '../..');

async function launch(e2eRoot: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${e2eRoot}`],
    cwd: projectRoot, env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  return { app, page };
}

test.describe('MapEdit ベースマップのタブ（子コンポーネント）', () => {
  test('v-show・一覧の ref・検索・範囲のモーダル・追加と削除が、親の文脈を通って動く', async () => {
    test.setTimeout(240_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-mapedit-basemap-tab-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.evaluate(() => { location.hash = '#/basemaps'; });
      const uid = await page.evaluate(async () => {
        const mapSlug = `basemap-tab-${Date.now()}`;
        const r = await window.mapedit.save({
          slug: mapSlug,
          mapObject: {
            mapID: mapSlug, title: { ja: 'タブの地図', en: 'tab map' },
            officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
            attr: { ja: 'attr' }, dataAttr: {}, description: {},
            license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
            imageExtension: 'jpg', width: 400, height: 300,
            gcps: [[[0, 0], [15550000, 4160000]], [[400, 0], [15560000, 4160000]], [[400, 300], [15560000, 4150000]]],
            edges: [], sub_maps: [], strictMode: 'strict', vertexMode: 'plain', status: 'New',
          },
          tins: [],
        });
        if (!r || r.result !== 'Success') throw new Error(JSON.stringify(r));
        return r.uid as string;
      });
      await page.evaluate((u) => { location.hash = `#/mapedit?uid=${u}`; }, uid);
      await expect(page.getByTestId('map-tab-settings')).toBeVisible({ timeout: 30000 });

      // v-show: 開く前は隠れていて、開くと見え、別のタブへ移ると隠れるが DOM は残る
      const selector = page.getByTestId('map-base-map-selector');
      await expect(selector).toBeHidden();
      await page.getByTestId('map-tab-settings').click();
      await expect(selector).toBeVisible({ timeout: 30000 });
      await page.getByTestId('map-tab-pois').click();
      await expect(selector).toBeHidden();
      await expect(selector).toHaveCount(1);
      await page.getByTestId('map-tab-settings').click();
      await expect(selector).toBeVisible();

      // 一覧: 親の composable の baseMapSelectorListRef が子の ref に結ばれ、読込後の reload で行が描かれる
      const rows = selector.locator('.source-pane .resource-master-row');
      await expect.poll(async () => rows.count(), { timeout: 30000 }).toBeGreaterThan(0);
      const total = await rows.count();

      // 検索: v-model:query が文脈の ref を通って一覧を絞る。消すと戻る
      const search = selector.locator('.source-pane input[type="search"]');
      await search.fill('zzzz-no-such-base-map');
      await expect.poll(async () => rows.count(), { timeout: 15000 }).toBe(0);
      await search.fill('');
      await expect.poll(async () => rows.count(), { timeout: 15000 }).toBe(total);

      // 範囲の指定: showBaseMapRegionModal（親の composable の ref）で開き、閉じるで戻る
      await selector.getByTestId('map-base-map-region-button').click();
      await expect(page.getByTestId('envelope-editor-dialog')).toBeVisible({ timeout: 30000 });
      await page.getByTestId('envelope-editor-dialog').locator('.btn-close').click();
      await expect(page.getByTestId('envelope-editor-dialog')).toHaveCount(0);

      // 追加と削除: 選べる行を 1 つ選ぶと右ペインに現れ、× で外れる
      const target = await page.evaluate(async (u) => {
        const items: any[] = await window.mapedit.getBaseMapVisibilityOfMapID(u);
        return items.find((item) => !item.locked && !item.enabled)?.mapID ?? null;
      }, uid);
      if (target) {
        await search.fill(String(target));
        await expect.poll(async () => rows.count(), { timeout: 15000 }).toBeGreaterThan(0);
        await rows.first().click();
        await expect(page.locator(`[data-testid="map-selected-basemap-${target}"]`)).toBeVisible({ timeout: 15000 });
        await page.locator(`[data-testid="map-remove-basemap-${target}"]`).click();
        await expect(page.locator(`[data-testid="map-selected-basemap-${target}"]`)).toHaveCount(0, { timeout: 15000 });
      }
    } finally {
      await quitElectronApplication(app);
    }
  });
});
