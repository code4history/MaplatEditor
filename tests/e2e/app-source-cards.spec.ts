// アプリ編集の「地図選択」タブ: 選んだソースのカードを畳める・題が ID に変わらない・狭い幅で縦 1 列になる。
//   (1) 1280×800: 開いた直後は 1 枚目のカードだけ開き、5 枚あっても全部のカードの頭が画面の中にある。
//       ▸ で開閉でき、「すべて開く」「すべて畳む」がある。1 つ足したカードは開く
//   (2) ベースマップの題は、開き直しても ID に変わらない（マスタの題を引く）
//   (2') 畳んだカードの中の誤りは、見出しの下にも出る
//   (3) 390×844: 左の一覧と右のカードが縦 1 列になり、カードが横に切れない。利用範囲の「地図で指定」が、カードの先頭から 1 画面以内にある
//   (4) 最小の窓（1000×640）・ドイツ語: 上の帯の「設定」が画面の中にある。タブの右端に縦の送りの棒が出ない
// 写真は APP_SOURCE_CARD_SHOTS を指定したときだけ撮る。
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { launchApp } from './helpers/appSourceCard';
import { baseMapMasterDoc, seedBaseMap } from './helpers/baseMapSeed';

const SHOTS = process.env.APP_SOURCE_CARD_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const TITLES = ['航空写真（見本）', '地形図（見本）', '色別標高図（見本）', '陰影起伏図（見本）', '空中写真 1974（見本）'];

/** ベースマップのマスタを 5 つ作り、5 つのソースを持つアプリを作って、その uid とマスタの slug を返す */
async function seedFiveSourceApp(page: Page, prefix: string): Promise<{ appUid: string; slugs: string[] }> {
  const stamp = Date.now();
  const slugs: string[] = [];
  for (let i = 0; i < TITLES.length; i++) {
    const slug = `${prefix}-base${i + 1}-${stamp}`;
    await seedBaseMap(page, slug, baseMapMasterDoc({
      kind: 'tms', maptype: null, url: 'https://example.com/{z}/{x}/{y}.png',
      title: { ja: TITLES[i] }, label: { ja: TITLES[i] },
      coverageLngLats: [[130.25, 32.5], [131.75, 32.5], [131.75, 33.8], [130.25, 33.8]],
    }));
    slugs.push(slug);
  }
  const appUid = await page.evaluate(async ({ slug, srcs }) => {
    const saved = await window.appedit.save({
      slug,
      document: {
        appID: slug, appName: { ja: 'カードの試験' }, title: { ja: 'カードの試験' },
        description: {}, keywords: '', siteUrl: '', lang: 'ja',
        sources: srcs, pois: [], httpSettings: {}, appSettings: {}, manifestSettings: {},
      },
    });
    if (!saved || saved.result !== 'Success') throw new Error(`app create failed: ${JSON.stringify(saved)}`);
    return saved.uid as string;
  }, {
    slug: `${prefix}-app-${stamp}`,
    srcs: slugs.map((mapUid, i) => ({ sourceType: 'tms', mapUid, role: 'base', startFrom: i === 0 })),
  });
  return { appUid, slugs };
}

/** ベースマップのマスタを消す（アプリからの参照は残る） */
async function deleteBaseMap(page: Page, slug: string): Promise<void> {
  const left = await page.evaluate(async (target) => {
    const api = (window as any).baseMaps;
    const find = async () => (await api.list()).find((row: any) => row.slug === target || row.mapID === target);
    const row = await find();
    if (!row) throw new Error(`base map not found: ${target}`);
    await api.deleteUser(row.baseMapUid ?? row.uid);
    return (await find()) !== undefined;
  }, slug);
  expect(left, `ベースマップ ${slug} が消えた`).toBe(false);
}

async function openSourcesTab(page: Page, appUid: string): Promise<void> {
  await page.evaluate((uid: string) => { location.hash = `#/appedit?uid=${uid}`; }, appUid);
  await expect(page.getByTestId('app-id')).toBeVisible({ timeout: 30000 });
  await page.getByTestId('app-sources-tab').click();
}

async function setContentSize(app: Parameters<typeof evalMain>[0], width: number, height: number): Promise<void> {
  await evalMain(app, async ({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setMinimumSize(320, 400);
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

/** 画面の言語を替える。言語は読み込み時に決まるので、保存したあと読み込み直す（ドイツ語なら「Einstellungen」が出るまで確かめる） */
async function setUiLanguage(page: Page, lang: 'ja' | 'de'): Promise<void> {
  await page.evaluate((l) => window.settings.set('lang', l), lang);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  const expected = lang === 'de' ? 'Einstellungen' : '設定';
  await expect(page.locator('nav.navbar .nav-link').last()).toContainText(expected, { timeout: 30000 });
}

async function viewport(page: Page): Promise<{ width: number; height: number }> {
  return page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
}

test('畳んだカードの中の誤り（ベースマップが見つからない）は、開かなくても見出しの下に出る。開くと中の 1 つだけになる', async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-cards-'));
  const { app, page } = await launchApp(root, { width: 1280, height: 800 });
  try {
    const { appUid, slugs } = await seedFiveSourceApp(page, 'problem');
    // 3 枚目のベースマップを消す（アプリの参照は残る）
    await deleteBaseMap(page, slugs[2]);
    await openSourcesTab(page, appUid);
    const toggle = page.getByTestId(`app-source-toggle-${slugs[2]}`);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const problems = page.getByTestId(`app-source-problems-${slugs[2]}`);
    await expect(problems).toBeVisible();
    await expect(problems).not.toHaveText('');
    const text = (await problems.innerText()).trim();
    // 誤りの無いカードには出ない
    await expect(page.getByTestId(`app-source-problems-${slugs[1]}`)).toHaveCount(0);
    await shot(page, '1280-4-collapsed-problem');
    await toggle.click();
    await expect(problems).toHaveCount(0);
    await expect(page.getByTestId(`app-source-body-${slugs[2]}`)).toContainText(text);
  } finally {
    await quitElectronApplication(app);
  }
});

test('1280×800: 5 枚のカードのうち 1 枚目だけ開き、全部のカードの頭が画面に入る。開閉・すべて開く／畳む・題が ID に変わらない', async () => {
  test.setTimeout(240_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-cards-'));
  const { app, page } = await launchApp(root, { width: 1280, height: 800 });
  try {
    const { appUid, slugs } = await seedFiveSourceApp(page, 'cards');
    await openSourcesTab(page, appUid);
    const view = await viewport(page);

    // 開いた直後: 1 枚目だけ開く
    const toggle = (i: number) => page.getByTestId(`app-source-toggle-${slugs[i]}`);
    const body = (i: number) => page.getByTestId(`app-source-body-${slugs[i]}`);
    await expect(toggle(0)).toHaveAttribute('aria-expanded', 'true');
    for (let i = 1; i < slugs.length; i++) await expect(toggle(i)).toHaveAttribute('aria-expanded', 'false');
    await expect(body(0)).toBeVisible();
    for (let i = 1; i < slugs.length; i++) await expect(body(i)).toBeHidden();

    // 開いた直後（1 枚目だけ開く）: 3 枚目までの頭（題の行）が、送らずに画面の中にある（以前は 3 枚目が画面の外）
    const headTops: number[] = [];
    for (let i = 0; i < slugs.length; i++) {
      const head = await page.getByTestId(`app-selected-source-${slugs[i]}`).boundingBox();
      expect(head, `カード ${i + 1}`).not.toBeNull();
      headTops.push(Math.round(head!.y));
    }
    await shot(page, '1280-1-first-open');
    for (let i = 0; i < 3; i++) {
      expect(headTops[i] + 40, `カード ${i + 1} の頭が画面の中（送らずに見える）。頭の位置 ${JSON.stringify(headTops)}・画面の高さ ${view.height}`).toBeLessThanOrEqual(view.height);
    }

    // 題は、マスタの題（ID ではない）
    for (let i = 0; i < slugs.length; i++) {
      await expect(page.getByTestId(`app-source-title-${slugs[i]}`)).toHaveText(TITLES[i]);
    }

    // 開き直しても、題は ID に変わらない
    await page.evaluate(() => { location.hash = '#/applist'; });
    await expect(page.locator('.resource-list__toolbar')).toBeVisible({ timeout: 30000 });
    await openSourcesTab(page, appUid);
    for (let i = 0; i < slugs.length; i++) {
      await expect(page.getByTestId(`app-source-title-${slugs[i]}`)).toHaveText(TITLES[i]);
    }

    // ▸ で開閉（キーボードの Enter でも）
    await toggle(2).click();
    await expect(toggle(2)).toHaveAttribute('aria-expanded', 'true');
    await expect(body(2)).toBeVisible();
    await toggle(2).focus();
    await page.keyboard.press('Enter');
    await expect(toggle(2)).toHaveAttribute('aria-expanded', 'false');
    await expect(body(2)).toBeHidden();

    // すべて開く／すべて畳む
    await page.getByTestId('app-source-cards-expand').click();
    for (let i = 0; i < slugs.length; i++) await expect(body(i)).toBeVisible();
    await shot(page, '1280-2-all-open');
    await page.getByTestId('app-source-cards-collapse').click();
    for (let i = 0; i < slugs.length; i++) await expect(body(i)).toBeHidden();
    // すべて畳むと、5 枚とも頭が画面の中にある
    for (let i = 0; i < slugs.length; i++) {
      const head = await page.getByTestId(`app-selected-source-${slugs[i]}`).boundingBox();
      expect(head!.y + head!.height, `すべて畳んだとき、カード ${i + 1} が画面の中`).toBeLessThanOrEqual(view.height);
    }
    await shot(page, '1280-3-all-collapsed');
  } finally {
    await quitElectronApplication(app);
  }
});

test('ソースを 1 つ足すと、そのカードは開いている。ソースが 1 つなら「すべて開く」は出ない', async () => {
  test.setTimeout(240_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-cards-add-'));
  const { app, page } = await launchApp(root, { width: 1280, height: 800 });
  try {
    const stamp = Date.now();
    const first = `add-first-${stamp}`;
    const second = `add-second-${stamp}`;
    for (const [slug, title] of [[first, '最初の地図（見本）'], [second, '足す地図（見本）']] as const) {
      await seedBaseMap(page, slug, baseMapMasterDoc({
        kind: 'tms', maptype: null, url: 'https://example.com/{z}/{x}/{y}.png', title: { ja: title }, label: { ja: title },
      }));
    }
    const appUid = await page.evaluate(async ({ slug, mapUid }) => {
      const saved = await window.appedit.save({
        slug,
        document: {
          appID: slug, appName: { ja: '足す試験' }, title: { ja: '足す試験' }, description: {}, keywords: '', siteUrl: '', lang: 'ja',
          sources: [{ sourceType: 'tms', mapUid, role: 'base', startFrom: true }], pois: [], httpSettings: {}, appSettings: {}, manifestSettings: {},
        },
      });
      return saved.uid as string;
    }, { slug: `add-app-${stamp}`, mapUid: first });
    await openSourcesTab(page, appUid);
    await expect(page.getByTestId('app-source-cards-all')).toHaveCount(0);
    await page.getByTestId('app-basemap-mode').click();
    await page.getByTestId('app-basemap-search').fill(second);
    await page.getByTestId(`app-basemap-row-${second}`).click();
    await expect(page.getByTestId(`app-source-toggle-${second}`)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId(`app-source-body-${second}`)).toBeVisible();
    // 足した直後の題も、マスタの題
    await expect(page.getByTestId(`app-source-title-${second}`)).toHaveText('足す地図（見本）');
    await expect(page.getByTestId('app-source-cards-all')).toBeVisible();
  } finally {
    await quitElectronApplication(app);
  }
});

test('390×844: 縦 1 列になり、カードが横に切れない。「地図で指定」がカードの先頭から 1 画面以内にある（日本語・ドイツ語）', async () => {
  test.setTimeout(300_000);
  for (const lang of ['ja', 'de'] as const) {
    const root = await mkdtemp(path.join(os.tmpdir(), `maplat-source-cards-narrow-${lang}-`));
    const { app, page } = await launchApp(root, { width: 1280, height: 800 });
    try {
      const { appUid, slugs } = await seedFiveSourceApp(page, `narrow-${lang}`);
      await setUiLanguage(page, lang);
      await openSourcesTab(page, appUid);
      await setContentSize(app, 390, 844);
      await expect.poll(async () => (await viewport(page)).width, { timeout: 15000 }).toBeLessThanOrEqual(400);
      const view = await viewport(page);
      const card = page.getByTestId(`app-selected-source-${slugs[0]}`);
      await expect(card).toBeVisible();

      // 縦 1 列: 一覧のほうが上、カードは幅いっぱい（390 の 8 割以上）
      const list = await page.locator('.source-pane').first().boundingBox();
      const cardBox = await card.boundingBox();
      expect(list && cardBox).toBeTruthy();
      expect(cardBox!.width, `カードの幅（${lang}）`).toBeGreaterThanOrEqual(view.width * 0.8);
      expect(cardBox!.y, `一覧の下にカードがある（${lang}）`).toBeGreaterThanOrEqual(list!.y + list!.height - 1);
      expect(cardBox!.x + cardBox!.width, `カードの右端が画面の中（${lang}）`).toBeLessThanOrEqual(view.width + 1);

      // 見出しの操作（開閉・↑↓×）が横に切れない
      const head = card.locator('.selected-source-head');
      const headBox = await head.boundingBox();
      expect(headBox!.x + headBox!.width, `見出しの右端（${lang}）`).toBeLessThanOrEqual(view.width + 1);
      const remove = await card.locator('.btn-outline-danger').boundingBox();
      expect(remove!.x + remove!.width, `× の右端（${lang}）`).toBeLessThanOrEqual(view.width + 1);

      // 「地図で指定」: カードの先頭から 1 画面以内。横にも切れない
      const pick = card.getByTestId('app-source-envelope-pick');
      await pick.scrollIntoViewIfNeeded();
      const pickBox = await pick.boundingBox();
      expect(pickBox!.x + pickBox!.width, `「地図で指定」の右端（${lang}）`).toBeLessThanOrEqual(view.width + 1);
      const cardTop = (await card.boundingBox())!.y;
      expect(pickBox!.y - cardTop, `カードの先頭から「地図で指定」まで（${lang}）`).toBeLessThan(view.height);

      // ページ全体も、カードを入れた送りの入れ物も、横に揺れない（幅からはみ出す要素があれば、その名前を出す）
      const shake = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(shake, `横の揺れ（${lang}）`).toBeLessThanOrEqual(1);
      const overflowing = await page.evaluate(() => {
        const host = document.querySelector('.resource-selector-host') as HTMLElement | null;
        if (!host) return { over: 0, culprits: ['host なし'] };
        const limit = host.getBoundingClientRect().right + 1;
        const culprits = Array.from(host.querySelectorAll<HTMLElement>('*'))
          .filter((el) => el.getBoundingClientRect().right > limit && el.getBoundingClientRect().width > 0)
          .slice(0, 5)
          .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ').slice(0, 2).join('.')}[${el.getAttribute('data-testid') ?? ''}]`);
        return { over: host.scrollWidth - host.clientWidth, culprits };
      });
      expect(overflowing.over, `送りの入れ物が横に送れる（${lang}）: ${overflowing.culprits.join(' | ')}`).toBeLessThanOrEqual(1);
      await shot(page, `390-${lang}`);
    } finally {
      await quitElectronApplication(app);
    }
  }
});

test('最小の窓（1000×640）・ドイツ語: 上の帯の「設定」が画面の中にある。タブの右端に縦の送りの棒が出ない', async () => {
  test.setTimeout(240_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-header-de-'));
  const { app, page } = await launchApp(root, { width: 1000, height: 640 });
  try {
    await setUiLanguage(page, 'de');
    await page.evaluate(() => { location.hash = '#/mapedit'; });
    await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30000 });
    const view = await viewport(page);
    expect(view.width).toBeLessThanOrEqual(1000);
    const links = page.locator('nav.navbar .nav-link');
    const count = await links.count();
    expect(count).toBeGreaterThanOrEqual(6);
    const last = await links.nth(count - 1).boundingBox();
    expect(last, '最後の項目（設定）').not.toBeNull();
    expect(last!.x + last!.width, '最後の項目の右端が画面の中').toBeLessThanOrEqual(view.width);
    await shot(page, '1000-de-header');
    // タブ: 縦に送れない
    const overflow = await page.locator('.editor-ui-tabs').first().evaluate((el) => ({ overflowY: getComputedStyle(el).overflowY, over: el.scrollHeight - el.clientHeight }));
    expect(overflow.overflowY).toBe('hidden');
    expect(overflow.over).toBeLessThanOrEqual(1);
  } finally {
    await quitElectronApplication(app);
  }
});
