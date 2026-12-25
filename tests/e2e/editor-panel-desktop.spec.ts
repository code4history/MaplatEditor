// パネル（v2）を登録しないデスクトップ版の見た目と動きを、5 画面 × 2 寸法で記録する e2e。
//
// 製品ビルド（dist と dist-electron）を隔離した保存先で開き、次を画面ごとに採る:
// - 入口・枠・iframe が 1 つも増えていないこと（パネルの登録なし）
// - ヘッダー・操作（data-editor-action）の名前と矩形
// - Tab 順（最初の 15 停止点の名前と矩形）
// - 初期表示の写真
// 環境変数 MAPLAT_PANEL_COMPARE_ROOT に比較先の製品ルート（合流前の基点版など）を指定すると、
// 同じ検査をそのルートに対しても走らせ、前後の記録を .tmp/panel-desktop-records/ の下に
// ルートの名前ごとに書き出す（前後の判定は PR でこの記録を照合して行う）。
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quitElectronApplication } from './helpers/electronLifecycle';
// 試験用 preload の橋の型は fixture の PanelTestBridge と共通にする（写しを作らない）。
// 製品の preload は橋を出さないので、この画面では「橋が無い」ことだけを確かめる
import type { PanelTestBridge } from '../fixtures/editor-panel/bootstrap';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const recordsRoot = path.join(projectRoot, '.tmp', 'panel-desktop-records');

/** 比較先の製品ルート（無ければ今のビルドだけ） */
const compareRoot = process.env.MAPLAT_PANEL_COMPARE_ROOT
  ? path.resolve(process.env.MAPLAT_PANEL_COMPARE_ROOT)
  : null;

const SIZES = [
  { name: '1280x800', width: 1280, height: 800 },
  { name: '390x844', width: 390, height: 844 },
] as const;

interface ScreenSpec {
  name: string;
  /** この画面を開く操作 */
  open: (page: Page, seeded: { poiUid: string }) => Promise<void>;
  /** 開いたことを確かめる要素 */
  ready: string;
}

const SCREENS: ScreenSpec[] = [
  {
    name: 'MapEdit',
    open: async (page) => {
      await page.evaluate(() => {
        location.hash = '#/mapedit';
      });
    },
    ready: '[data-testid="map-title"]',
  },
  {
    name: 'AppEdit',
    open: async (page) => {
      await page.evaluate(() => {
        location.hash = '#/appedit';
      });
    },
    ready: '[data-testid="app-id"]',
  },
  {
    name: 'PoiEdit',
    open: async (page, seeded) => {
      await page.evaluate((uid) => {
        location.hash = `#/poisources/${uid}`;
      }, seeded.poiUid);
    },
    ready: '.poi-side-pane',
  },
  {
    name: 'BaseMapEdit',
    open: async (page) => {
      // 一覧から「新規」の操作で開く（新しい型の選択から始まる初期表示）
      await page.evaluate(() => {
        location.hash = '#/basemaps';
      });
      await page.getByTestId('basemap-new').click();
    },
    ready: '[data-testid="basemap-kind-prompt"]',
  },
  {
    name: 'AssetEdit',
    open: async (page) => {
      // 一覧から「新規追加」の操作で開く（master-detail.spec.ts と同じ道）
      await page.evaluate(() => {
        location.hash = '#/assets';
      });
      await page.getByTestId('asset-new').click();
    },
    ready: '[data-testid="asset-title"]',
  },
];

/** 製品のルートを隔離した保存先で開く（launchIsolated.ts と同じ形。ルートは差し替えられる） */
async function launchProduct(root: string): Promise<{ app: ElectronApplication; page: Page; e2eRoot: string }> {
  const e2eRoot = await mkdtemp(path.join(recordsRoot, `run-${path.basename(root)}-`));
  const app = await electron.launch({
    args: [root, `--user-data-dir=${e2eRoot}`],
    cwd: root,
    env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  const saveFolder = await page.evaluate(() => window.settings.get('saveFolder'));
  if (!path.resolve(saveFolder).startsWith(path.resolve(e2eRoot) + path.sep)) {
    await quitElectronApplication(app);
    throw new Error(`E2E storage isolation failed: ${saveFolder} is outside ${e2eRoot}`);
  }
  return { app, page, e2eRoot };
}

/** 画面の記録（パネルが無いこと・操作の矩形・Tab 順・写真） */
async function recordScreen(page: Page, screen: ScreenSpec, sizeName: string, label: string): Promise<void> {
  await expect(page.locator('[data-testid="plugin-panel-trigger"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="plugin-panel-frame"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="plugin-panel-menu"]')).toHaveCount(0);
  // 登録表は空のまま（パネルの通信も配信も始まらない）
  expect(await page.evaluate(() => window.maplatEditor.plugins.list())).toEqual([]);
  // 試験用の橋も載っていない（製品の preload は橋を出さない）
  expect(
    await page.evaluate(() => typeof (window as unknown as { __maplatPanelTest?: PanelTestBridge }).__maplatPanelTest),
  ).toBe('undefined');

  const actions = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-editor-action]')).map((element) => ({
      action: element.getAttribute('data-editor-action'),
      text: (element.textContent ?? '').trim(),
      rect: JSON.parse(JSON.stringify(element.getBoundingClientRect().toJSON())),
    })),
  );
  const tabStops = await page.evaluate(() => {
    const focusable = Array.from(
      document.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.offsetParent !== null);
    return focusable.slice(0, 15).map((element) => ({
      testid: element.getAttribute('data-testid'),
      text: (element.textContent ?? '').trim().slice(0, 40),
      tag: element.tagName,
      rect: JSON.parse(JSON.stringify(element.getBoundingClientRect().toJSON())),
    }));
  });
  const shotDir = path.join(recordsRoot, label);
  await mkdir(shotDir, { recursive: true });
  const record = { screen: screen.name, size: sizeName, actions, tabStops };
  const { writeFile } = await import('node:fs/promises');
  await writeFile(
    path.join(shotDir, `${screen.name}-${sizeName}.json`),
    `${JSON.stringify(record, null, 2)}\n`,
    'utf8',
  );
  await page.screenshot({ path: path.join(shotDir, `${screen.name}-${sizeName}.png`) });
}

async function runMatrix(root: string, label: string): Promise<void> {
  for (const size of SIZES) {
    const { app, page, e2eRoot } = await launchProduct(root);
    try {
      await page.evaluate(() => window.settings.set('lang', 'ja'));
      await page.setViewportSize({ width: size.width, height: size.height });
      // PoiEdit は開く POI 源が必要（未登録の見た目を保つため新しく作る）
      const seeded = await page.evaluate(async () => {
        const result = await window.poiSources.createLocal({
          slug: `panel-desktop-poi-${Date.now()}`,
          title: { ja: '未登録の見た目の試験' },
          lang: 'ja',
        });
        if (!result || result.result !== 'Success') throw new Error(`poi seed failed: ${JSON.stringify(result)}`);
        return { poiUid: result.uid as string };
      });
      for (const screen of SCREENS) {
        await screen.open(page, seeded);
        await expect(page.locator(screen.ready).first()).toBeVisible({ timeout: 30_000 });
        await page.waitForTimeout(500);
        await recordScreen(page, screen, size.name, label);
      }
    } finally {
      await quitElectronApplication(app);
      await import('node:fs/promises').then((fs) => fs.rm(e2eRoot, { recursive: true, force: true, maxRetries: 3 }));
    }
  }
}

test('パネルを登録しないデスクトップ版の 5 画面 × 2 寸法を記録する', async () => {
  test.setTimeout(10 * 60_000);
  await mkdir(recordsRoot, { recursive: true });
  await runMatrix(projectRoot, 'current');
  if (compareRoot !== null) {
    await runMatrix(compareRoot, `compare-${path.basename(compareRoot)}`);
  }
});
