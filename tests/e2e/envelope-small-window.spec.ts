// 利用範囲の小窓: 最小の窓（1000×640）でも「確定」と主な欄が画面の中にある（日本語・英語・ドイツ語、矩形と多角形）。
// あわせて、小窓の中の次の点を確かめる。
//   ・アプリのソースの小窓に、そのソースのタイルが重なる（ベースマップの存在範囲の小窓と同じ。タイルの有る所が見える）
//   ・多角形を描く間、最初の頂点が大きい丸で描かれ、3 つ置いたらそのそばに「ここを押すと閉じます」が出る
//   ・「頂点を追加」は、頂点の欄のすぐそば（見出しの隣）にある
//   ・カードの利用範囲の並びは、矩形も多角形の要約も 西・東・南・北。解除の × はボタンと同じ行にある
// 位置は px で測る（見た目の写真は SMALL_WINDOW_SHOTS を指定したときだけ撮る）。
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { launchApp, openSourceCard } from './helpers/appSourceCard';
import { PENTAGON, clickMap, drawPolygon, modal, openModal, placeVertices, screenPoint, settleMap } from './helpers/envelopeModal';

const SHOTS = process.env.SMALL_WINDOW_SHOTS;
const CLEAR_TESTID = 'app-source-clear-envelopeLngLats';
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

interface Box { top: number; bottom: number; left: number; right: number; height: number }
async function box(page: Page, testId: string): Promise<Box> {
  const found = await page.getByTestId(testId).first().boundingBox();
  expect(found, `${testId} が見える`).not.toBeNull();
  const b = found!;
  return { top: b.y, bottom: b.y + b.height, left: b.x, right: b.x + b.width, height: b.height };
}
const center = (b: Box) => ({ x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 });

/** 小窓の中身の送りの外（見出しの下端と「確定」の帯の上端の間）に、要素の全体が入っている */
async function expectVisibleInModal(page: Page, testId: string, label: string): Promise<void> {
  const element = await box(page, testId);
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const body = await page.locator('.envelope-modal .modal-body').boundingBox();
  expect(body, '小窓の中身').not.toBeNull();
  expect(element.top, `${label}: 上端が小窓の中身の中`).toBeGreaterThanOrEqual(body!.y - 1);
  expect(element.bottom, `${label}: 下端が小窓の中身の中（送らずに見える）`).toBeLessThanOrEqual(body!.y + body!.height + 1);
  expect(element.bottom, `${label}: 下端が画面の中`).toBeLessThanOrEqual(viewport.height);
  expect(element.right, `${label}: 右端が画面の中`).toBeLessThanOrEqual(viewport.width);
}

for (const lang of ['ja', 'en', 'de'] as const) {
  test(`最小の窓（1000×640）・${lang}: 「確定」と主な欄が画面の中にある（矩形・多角形）`, async () => {
    test.setTimeout(300_000);
    const root = await mkdtemp(path.join(os.tmpdir(), `maplat-envelope-small-${lang}-`));
    const { app, page } = await launchApp(root, { width: 1000, height: 640 });
    try {
      await page.evaluate((l) => window.settings.set('lang', l), lang);
      await page.reload();
      await page.waitForLoadState('domcontentloaded');
      const { card, masterSlug } = await openSourceCard(page, `small-${lang}`);
      const innerHeight = await page.evaluate(() => window.innerHeight);
      expect(innerHeight, '窓の中身の高さは最小の窓のもの').toBeLessThanOrEqual(640);
      await openModal(page, card);
      await shot(page, `rect-${lang}-1000`);

      // 矩形: 「確定」の下端が画面の中。西・東・南・北の 4 欄も送らずに見える
      const confirmRect = await box(page, 'envelope-confirm');
      expect(confirmRect.bottom, `「確定」の下端（${lang}・矩形）`).toBeLessThanOrEqual(innerHeight);
      for (const side of ['west', 'east', 'south', 'north']) await expectVisibleInModal(page, `envelope-coord-${side}`, `${side} の欄（${lang}）`);
      // 4 欄は 1 行に並ぶ
      const rows = new Set<number>();
      for (const side of ['west', 'east', 'south', 'north']) rows.add(Math.round((await box(page, `envelope-coord-${side}`)).top));
      expect(rows.size, '4 欄は 1 行').toBe(1);

      // 多角形: 「確定」と頂点の追加・案内が見える
      await page.getByTestId('envelope-shape-polygon').click();
      await expect(page.getByTestId('envelope-vertex-table')).toBeVisible();
      await shot(page, `polygon-${lang}-1000`);
      const confirmPolygon = await box(page, 'envelope-confirm');
      expect(confirmPolygon.bottom, `「確定」の下端（${lang}・多角形）`).toBeLessThanOrEqual(innerHeight);
      await expectVisibleInModal(page, 'envelope-vertex-add', `頂点を追加（${lang}）`);
      await expectVisibleInModal(page, 'envelope-polygon-draw-hint', `描き方の案内（${lang}）`);

      // 開いた直後の地図が極端に低くない（地図の上で描ける）
      const mapBox = await page.locator('.envelope-modal .envelope-map').boundingBox();
      expect(mapBox!.height, '地図の高さ').toBeGreaterThanOrEqual(140);

      // ja だけ: 重ねたタイル・多角形の描き方・頂点の追加の位置・カードの並び
      if (lang === 'ja') {
        expect(await page.evaluate(() => (window as any).envelopeModalDebug.overlayUrl()), 'このソースのタイルを重ねる').toBe('https://example.com/{z}/{x}/{y}.png');

        // 最初の頂点: 2 つ置いた間は案内なし、3 つ置いたらそのそばに出る
        await settleMap(page);
        await placeVertices(page, PENTAGON.slice(0, 2));
        await expect(page.getByTestId('envelope-polygon-close-hint')).toBeHidden();
        await placeVertices(page, [PENTAGON[2]]);
        const hint = page.getByTestId('envelope-polygon-close-hint');
        await expect(hint).toBeVisible({ timeout: 15_000 });
        await expect(hint).toHaveText('ここを押すと形が閉じます');
        const [fx, fy] = await screenPoint(page, PENTAGON[0][0], PENTAGON[0][1]);
        const hintBox = await box(page, 'envelope-polygon-close-hint');
        expect(Math.abs(center(hintBox).x - fx), '案内は最初の頂点のすぐ上').toBeLessThanOrEqual(40);
        expect(fy - hintBox.bottom, '案内は最初の頂点の上').toBeGreaterThanOrEqual(0);
        expect(fy - hintBox.bottom, '案内は最初の頂点のそば').toBeLessThanOrEqual(50);
        await shot(page, `first-vertex-${lang}-1000`);
        // 閉じると案内は消える
        await clickMap(page, PENTAGON[0][0], PENTAGON[0][1]);
        await expect(hint).toBeHidden();

        // 「頂点を追加」は、頂点の欄のそば（見出しの隣）。押して出た欄との距離
        const add = await box(page, 'envelope-vertex-add');
        await page.getByTestId('envelope-vertex-add').click();
        const lastRow = await box(page, 'envelope-vertex-lng-3');
        const distance = Math.hypot(center(add).x - center(lastRow).x, center(add).y - center(lastRow).y);
        expect(distance, '「頂点を追加」と追加した行の欄の中心の距離').toBeLessThanOrEqual(400);

        // カードの並び: 確定して多角形にすると、要約の並びは 西・東・南・北。解除の × はボタンと同じ行
        await page.getByTestId('envelope-vertex-remove-3').click();
        await page.getByTestId('envelope-confirm').click();
        await expect(modal(page)).not.toBeVisible({ timeout: 15_000 });
        const bboxText = (await card.getByTestId('app-source-envelope-polygon-bbox').innerText()).replace(/\s+/g, ' ');
        const order = ['西', '東', '南', '北'].map((word) => bboxText.indexOf(word));
        expect(order.every((index) => index >= 0), `要約に 4 辺が出る: ${bboxText}`).toBe(true);
        expect([...order].sort((a, b) => a - b), `要約の並びは 西・東・南・北: ${bboxText}`).toEqual(order);
        const pick = await box(page, 'app-source-envelope-pick');
        const clear = await card.getByTestId(CLEAR_TESTID).boundingBox();
        expect(clear, '解除の ×').not.toBeNull();
        expect(Math.abs(clear!.y + clear!.height / 2 - (pick.top + pick.height / 2)), '× は「地図で指定」と同じ行').toBeLessThanOrEqual(8);
        await shot(page, `card-polygon-${lang}-1000`);
        expect(masterSlug).toBeTruthy();
      }
    } finally {
      await quitElectronApplication(app);
    }
  });
}

test('1280×800: 「確定」の下端が画面の中にある。矩形も多角形も、小窓が画面の高さを超えない', async () => {
  test.setTimeout(300_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-envelope-small-1280-'));
  const { app, page } = await launchApp(root, { width: 1280, height: 800 });
  try {
    const { card } = await openSourceCard(page, 'small-1280');
    await openModal(page, card);
    const innerHeight = await page.evaluate(() => window.innerHeight);
    for (const shape of ['rect', 'polygon'] as const) {
      await page.getByTestId(`envelope-shape-${shape}`).click();
      await shot(page, `${shape}-ja-1280`);
      expect((await box(page, 'envelope-confirm')).bottom, `「確定」の下端（${shape}）`).toBeLessThanOrEqual(innerHeight);
      const content = await page.locator('.envelope-modal .modal-content').boundingBox();
      expect(content!.y + content!.height, `小窓の下端（${shape}）`).toBeLessThanOrEqual(innerHeight);
    }
    // 描いて閉じられる（地図が低すぎて描けない、ということがない）
    await page.getByTestId('envelope-shape-polygon').click();
    await drawPolygon(page, PENTAGON);
    await expect.poll(() => page.evaluate(() => (window as any).envelopeModalDebug.ring()?.length ?? 0), { timeout: 15_000 }).toBe(5);
  } finally {
    await quitElectronApplication(app);
  }
});
