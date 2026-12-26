// strict にならない理由（交差）の案内と、対応点を打つときの案内。
//  - 交差のエラー: 理由・場所・直し方の文、ボタンの横の「3 / 13」、「次のエラー表示」で両方の地図がその場所へ寄り、
//    今の 1 つが強調される（つぶれた三角形と同じ部品・同じ形）。倍率は固定にせず、その場所の大きさに合う
//  - 1 つ目の対応点を置いたあと、もう一方の地図の上に次の操作の案内が出て、2 つ目を置くか取り消すと消える
//  - 最小の窓（1000×640）でも、案内とボタンが見える
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const SHOTS = process.env.STRICT_GUIDE_SHOTS;
const SEED_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

async function launch(e2eRoot: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${e2eRoot}`],
    cwd: projectRoot, env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate((lang) => window.settings.set('lang', lang), process.env.STRICT_GUIDE_LANG ?? 'ja');
  return { app, page };
}
async function openHash(page: Page, hash: string): Promise<void> {
  await page.evaluate((nextHash) => { location.hash = nextHash; }, hash);
  await page.waitForLoadState('domcontentloaded');
}
const settle = (page: Page) => page.evaluate(() => new Promise((r) => setTimeout(r, 250)));

/**
 * 5×5 の格子の対応点（紙 700×560）。crossed のときは、中ほどの 2 点の地理の位置を入れ替えて、三角形を交差させる
 * （strict の地図は保存できるので、保存済みの三角網をそのまま開く）
 */
async function seedMap(page: Page, crossed: boolean): Promise<{ uid: string }> {
  return page.evaluate(async (swap) => {
    const width = 700; const height = 560;
    const slug = `strict-guide-${swap ? 'crossed' : 'plain'}-${Date.now()}`;
    const gcps: any[] = [];
    for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
      const x = 40 + i * 120; const y = 40 + j * 110;
      gcps.push([[x, y], [15551351.4 + x * 20, 4259837.2 - y * 20]]);
    }
    if (swap) [gcps[7][1], gcps[17][1]] = [gcps[17][1], gcps[7][1]];
    const mapObject = {
      mapID: slug, title: { ja: '案内の確認' },
      officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: 'attribution' }, dataAttr: {}, description: {},
      license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
      imageExtension: 'png', width, height,
      url_: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      gcps, edges: [], sub_maps: [], strictMode: 'strict', vertexMode: 'plain', status: 'New',
    };
    const r1 = await window.mapedit.save({ slug, mapObject, tins: [] });
    if (!r1 || r1.result !== 'Success') throw new Error(`Map seed failed: ${JSON.stringify(r1)}`);
    const tin = await window.mapedit.updateTin(mapObject.gcps, mapObject.edges, 0, [width, height], 'strict', 'plain');
    if (!Array.isArray(tin) || !tin[1] || typeof tin[1] !== 'object') throw new Error(`TIN compile failed: ${JSON.stringify(tin)}`);
    const r2 = await window.mapedit.save({ slug, uid: r1.uid, mapObject, tins: [tin[1]] });
    if (!r2 || r2.result !== 'Success') throw new Error(`Compiled map save failed: ${JSON.stringify(r2)}`);
    return { uid: r2.uid };
  }, crossed);
}

async function openMap(page: Page, uid: string): Promise<void> {
  await openHash(page, `#/mapedit?uid=${uid}`);
  await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60000 });
  await page.evaluate((png) => { (window as any).testDebug.mapData.value.url_ = png; }, SEED_PNG);
  const outcome = await page.evaluate(() => Promise.race([
    (window as any).testDebug.loadMapTiles().then(() => 'fulfilled', () => 'rejected'),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 30_000)),
  ]));
  expect(outcome).toBe('fulfilled');
  await page.waitForFunction(() => !!(window as any).testDebug.illstMapInfo().source, undefined, { timeout: 60000 });
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20000 });
  await settle(page);
}

async function resize(app: ElectronApplication, width: number, height: number): Promise<void> {
  await evalMain(app, ({ BrowserWindow }, size: { width: number; height: number }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
  }, { width, height });
}
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

type Extent = [number, number, number, number];
const viewExtent = (page: Page, which: 'illstMapInfo' | 'mercMapInfo') => page.evaluate((name) => {
  const map = (window as any).testDebug[name]().map;
  return map.getView().calculateExtent(map.getSize()) as Extent;
}, which);
const contains = (outer: Extent, inner: Extent) => outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];
const highlights = (page: Page) => page.evaluate(() => (window as any).testDebug.strictErrorHighlights() as Array<{ side: 'illst' | 'merc'; isPoint: boolean; extent: Extent }>);
const unionOf = (items: Array<{ extent: Extent }>): Extent => [
  Math.min(...items.map((i) => i.extent[0])), Math.min(...items.map((i) => i.extent[1])),
  Math.max(...items.map((i) => i.extent[2])), Math.max(...items.map((i) => i.extent[3])),
];

test.describe('strict にならない理由と、対応点を打つ案内', () => {
  test('交差のエラー: 理由・直し方・「3 / 13」、次のエラー表示で両方の地図がその場所へ寄り、今の 1 つが強調される', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-strict-guide-')));
    try {
      const { uid } = await seedMap(page, true);
      await openMap(page, uid);
      const total = await page.evaluate(() => (window as any).testDebug.tinObjects.value[0].kinks.bakw.features.length as number);
      expect(total).toBeGreaterThan(1);
      const status = page.getByTestId('gcp-error-status');
      const counter = page.getByTestId('gcp-error-counter');
      const next = page.getByTestId('gcp-error-next');
      // 理由・場所・直し方（件数入り）。「エラー N 件」だけで終わらない
      await expect(status).toBeVisible({ timeout: 30_000 });
      await expect(status).toContainText(`三角形が ${total} か所で交差しています（地図の赤い点）。赤い点の近くの対応点を正しい位置へ動かすか、エラーモードを「自動」にしてください。`);
      await expect(status).not.toContainText(/エラー\s*\d+\s*件/);
      // まだ押していないので、番号は「–」
      await expect(counter).toHaveText(`– / ${total}`);
      expect(await highlights(page)).toEqual([]);
      await shot(page, 'crossing-1-opened');

      const seen: string[] = [];
      for (const index of [0, 1, 2]) {
        await next.click();
        await expect(counter).toHaveText(`${index + 1} / ${total}`);
        // 今の 1 つの強調: 地理の面に 2 つの三角形と点の輪、紙の面に同じ番号の三角形
        await expect.poll(async () => (await highlights(page)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(4);
        const marks = await highlights(page);
        const illst = marks.filter((m) => m.side === 'illst');
        const merc = marks.filter((m) => m.side === 'merc' && !m.isPoint);
        expect(illst.length).toBeGreaterThanOrEqual(2);
        expect(merc.length).toBeGreaterThanOrEqual(2);
        expect(marks.filter((m) => m.isPoint)).toHaveLength(1);
        // 両方の地図が、その場所へ寄る（強調した範囲が見え、遠くから眺めているだけではない）
        await expect.poll(async () => contains(await viewExtent(page, 'illstMapInfo'), unionOf(illst)), { timeout: 10_000 }).toBe(true);
        await expect.poll(async () => contains(await viewExtent(page, 'mercMapInfo'), unionOf(merc)), { timeout: 10_000 }).toBe(true);
        for (const [which, items] of [['illstMapInfo', illst], ['mercMapInfo', merc]] as const) {
          const view = await viewExtent(page, which);
          const target = unionOf(items);
          expect(view[2] - view[0], `${which}: 強調した範囲の 40 倍より狭い`).toBeLessThan((target[2] - target[0]) * 40);
        }
        seen.push(JSON.stringify(unionOf(merc)));
        if (index === 0) await shot(page, 'crossing-2-next-1');
      }
      // 場所は、押すたびに変わる（同じ所に留まらない）。強調は今の 1 つだけ（前のものは外れる）
      expect(new Set(seen).size).toBeGreaterThan(1);
      expect((await highlights(page)).filter((m) => m.isPoint)).toHaveLength(1);
      await shot(page, 'crossing-3-next-3');

      // 最後の次は最初へ戻る
      for (let i = 3; i < total; i += 1) await next.click();
      await expect(counter).toHaveText(`${total} / ${total}`);
      await next.click();
      await expect(counter).toHaveText(`1 / ${total}`);

      // 案内どおりエラーモードを「自動」にすると、案内・番号・強調が消える
      await page.locator('#errAuto').check();
      // （自動では、誤りのある網は簡易モードに切り替わるので、「エラーのため簡易モード」の帯は残る）
      await expect(status).not.toContainText('交差しています', { timeout: 60_000 });
      await expect(counter).toHaveCount(0);
      expect(await highlights(page)).toEqual([]);
      await expect(next).toBeHidden();
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('最小の窓（1000×640）でも、交差の理由・番号・「次のエラー表示」が下の帯に見える', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-strict-guide-min-')));
    try {
      const { uid } = await seedMap(page, true);
      await openMap(page, uid);
      await resize(app, 1000, 640);
      await settle(page);
      await expect(page.getByTestId('gcp-error-status')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('gcp-error-next').click();
      await settle(page);
      await shot(page, 'crossing-min-1000');
      const viewport = page.viewportSize() ?? { width: 1000, height: 640 };
      for (const id of ['gcp-error-status', 'gcp-error-counter', 'gcp-error-next']) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box, id).not.toBeNull();
        expect(box!.y + box!.height, `${id} が画面の中`).toBeLessThanOrEqual(viewport.height);
        expect(box!.x + box!.width, `${id} が画面の中`).toBeLessThanOrEqual(viewport.width);
      }
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('1 つ目の対応点を置くと、もう一方の地図の上に次の操作の案内が出る。2 つ目を置くか取り消すと消える', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-strict-guide-pending-')));
    try {
      const { uid } = await seedMap(page, false);
      await openMap(page, uid);
      const count = () => page.evaluate(() => (window as any).testDebug.gcps.value.length as number);
      const menu = (face: 'illst' | 'merc') => `#${face === 'illst' ? 'illstMap' : 'mercMap'} .ol-ctx-menu-container:not(.ol-ctx-menu-hidden) > ul > li`;
      const clickMenuItem = async (face: 'illst' | 'merc', label: string) => {
        const clicked = await page.evaluate(({ sel, text }) => {
          const target = (Array.from(document.querySelectorAll(sel)) as HTMLElement[]).find((el) => el.innerText.trim() === text);
          target?.click();
          return Boolean(target);
        }, { sel: menu(face), text: label });
        expect(clicked, `メニュー項目「${label}」が ${face} 面に見つからない`).toBe(true);
        await settle(page);
      };
      /** 紙の座標 (x, y) に当たる所（対応点から離れた所）を、その地図の中心にして右クリックする。dx・dy は画面のずらし（px） */
      const rightClickAt = async (face: 'illst' | 'merc', xy: [number, number], dx = 0, dy = 0) => {
        await page.evaluate(({ face: f, target }) => {
          const info = (window as any)[`testDebug`][f === 'illst' ? 'illstMapInfo' : 'mercMapInfo']();
          info.map.getView().setCenter(f === 'illst' ? info.source.xy2SysCoord(target) : [15551351.4 + target[0] * 20, 4259837.2 - target[1] * 20]);
          info.map.renderSync();
        }, { face, target: xy });
        await page.waitForTimeout(500);
        const rect = await page.locator(face === 'illst' ? '#illstMap' : '#mercMap').boundingBox();
        await page.mouse.click(rect!.x + rect!.width / 2 + dx, rect!.y + rect!.height / 2 + dy, { button: 'right' });
        await settle(page);
      };
      const guide = (face: 'illst' | 'merc') => page.getByTestId(`map-pending-gcp-guide-${face}`);
      const GUIDE_TEXT = 'もう一方の地図で、同じ場所を右クリックして「対応点を追加」を選んでください。';
      const n0 = await count();

      // 紙の地図に 1 つ目 → 地理の地図の上に案内。置いた地図の上には出さない
      await expect(guide('merc')).toHaveCount(0);
      await rightClickAt('illst', [220, 205]);
      await clickMenuItem('illst', '対応点を追加');
      await expect(guide('merc')).toBeVisible();
      await expect(guide('merc')).toHaveText(GUIDE_TEXT);
      await expect(guide('illst')).toHaveCount(0);
      await shot(page, 'pending-1-merc-guide');
      // 地図の枠の中にあり、地図の操作を奪わない（地図の上の道具・凡例と重ならない位置）
      const mapBox = (await page.locator('#mercMap').boundingBox())!;
      const guideBox = (await guide('merc').boundingBox())!;
      expect(guideBox.x).toBeGreaterThanOrEqual(mapBox.x);
      expect(guideBox.x + guideBox.width).toBeLessThanOrEqual(mapBox.x + mapBox.width);
      expect(guideBox.y + guideBox.height).toBeLessThanOrEqual(mapBox.y + mapBox.height);
      // 2 つ目を置くと消える
      await rightClickAt('merc', [220, 205]);
      await clickMenuItem('merc', '対応点を追加');
      await expect(guide('merc')).toHaveCount(0);
      await expect(guide('illst')).toHaveCount(0);
      expect(await count()).toBe(n0 + 1);

      // 地理の地図に 1 つ目 → 紙の地図の上に案内。取り消すと消える
      await rightClickAt('merc', [220, 205], -40, 30);
      await clickMenuItem('merc', '対応点を追加');
      await expect(guide('illst')).toBeVisible();
      await expect(guide('illst')).toHaveText(GUIDE_TEXT);
      await expect(guide('merc')).toHaveCount(0);
      await rightClickAt('merc', [220, 205], 90, -50);
      await clickMenuItem('merc', '対応点の追加を取り消す');
      await expect(guide('illst')).toHaveCount(0);
      expect(await count()).toBe(n0 + 1);
    } finally {
      await quitElectronApplication(app);
    }
  });
});
