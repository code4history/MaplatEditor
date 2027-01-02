// 参考情報（地理の面に重ねる、読むだけのデータ）の表示と吸着（Editor#480）。
// 同じ地域の別の地図の対応点へ合わせたとき、地理の値が完全に同じになること、邪魔をしないこと、
// 編集環境にだけ残って地図のデータに入らないことを固定する。
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
// 丸めると変わる桁まで持つ値（合わせた点は、この値そのものになるはず）
const SHARED = [15551751.123456789, 4259437.987654321];
const OTHERS = [[15552751.2, 4259437.9], [15552251.3, 4258437.8]];
const shots = process.env.REFERENCE_SHOTS;

async function saveMap(page: Page, slug: string, merc: number[][], extra: Record<string, unknown> = {}): Promise<string> {
  return page.evaluate(async ({ png, slug, merc, extra }) => {
    const paper = [[400, 400], [3600, 500], [2000, 2600]];
    const saved = await window.mapedit.save({ slug, tins: ['tooLessGcps', ...((extra.sub_maps as unknown[]) ?? []).map(() => 'tooLessGcps')], mapObject: {
      mapID: slug, title: { ja: `地図 ${slug}` }, officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: 'attribution' }, dataAttr: {}, description: {}, license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
      imageExtension: 'png', width: 4000, height: 3000, url_: png, crs: { epsg: 3857 }, edges: [], sub_maps: [],
      gcps: paper.map((point, index) => [point, merc[index]]), strictMode: 'strict', vertexMode: 'plain', status: 'New', ...extra,
    } });
    if (!saved || !('result' in saved) || saved.result !== 'Success') throw new Error(JSON.stringify(saved));
    return saved.uid;
  }, { png: PNG, slug, merc, extra });
}

async function openMap(page: Page, uid: string, settle = true): Promise<void> {
  await page.evaluate((next) => { location.hash = `#/mapedit?uid=${next}`; }, uid);
  await page.waitForFunction((id) => (window as any).testDebug?.mapData?.value?.uid === id, uid, { timeout: 60_000 });
  await page.evaluate(async (png) => {
    (window as any).testDebug.mapData.value.url_ = png;
    await (window as any).testDebug.loadMapTiles();
  }, PNG);
  await page.waitForFunction(() => !!(window as any).testDebug.illstMapInfo().source, undefined, { timeout: 60_000 });
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#mercMap canvas').first()).toBeVisible({ timeout: 20_000 });
  if (settle) await center(page);
}

/** いちばん小さい窓（知らせの帯が出ているとき）でも、みんなの対応点が見えるようにする */
const center = async (page: Page) => {
  await page.evaluate(() => {
    const { map } = (window as any).testDebug.mercMapInfo();
    const resolution = 11;
    const [width, height] = map.getSize();
    map.getView().setResolution(resolution);
    map.getView().setCenter([15551451 + (width / 2 - 55) * resolution, 4259837 - (height / 2 - 45) * resolution]);
    map.renderSync();
  });
  await page.waitForTimeout(300);
};
const place = (page: Page, merc: number[]) => page.evaluate((point) => {
  const { map } = (window as any).testDebug.mercMapInfo();
  const pixel = map.getPixelFromCoordinate(point);
  const rect = map.getTargetElement().getBoundingClientRect();
  return { x: rect.left + pixel[0], y: rect.top + pixel[1] };
}, merc);
const geo = (page: Page, index: number) => page.evaluate((i) => [...(window as any).testDebug.gcps.value[i][1]] as number[], index);
const ring = (page: Page) => page.evaluate(() => (window as any).testDebug.mercMapInfo().map.getLayer('referenceSnap').getSource().getFeatures().length as number);

/** 参考情報のパネルを開く・閉じる（小さい窓では地図を隠すので、地図を触る前に閉じる） */
async function panel(page: Page, open: boolean): Promise<void> {
  if ((await page.getByTestId('reference-panel').count() > 0) !== open) await page.getByTestId('reference-toggle').click();
  await expect(page.getByTestId('reference-panel')).toHaveCount(open ? 1 : 0);
}

/** 印の先を `to` の少し横（px）まで運ぶ。吹き出しの上寄りをつかむ */
async function dragTo(page: Page, index: number, to: number[], off: [number, number], keys: { shift?: boolean; hold?: () => Promise<void> } = {}) {
  await panel(page, false);
  const before = await geo(page, index);
  const from = await place(page, before);
  const goal = await place(page, to);
  await page.mouse.move(from.x, from.y - 14);
  await page.mouse.down();
  if (keys.shift) await page.keyboard.down('Shift');
  await page.mouse.move(from.x + 20, from.y + 20, { steps: 3 });
  await page.mouse.move(goal.x + off[0], goal.y + off[1] - 14, { steps: 6 });
  await keys.hold?.();
  await page.mouse.up();
  if (keys.shift) await page.keyboard.up('Shift');
  expect(await geo(page, index), 'つかんで動かせている').not.toEqual(before);
}

/** 別の地図を 1 枚足す */
async function addOldMap(page: Page, old: string): Promise<void> {
  await panel(page, true);
  await page.getByTestId('reference-add').click();
  await page.getByTestId('reference-near-only').uncheck();
  await page.locator(`[data-resource-uid="${old}"]`).click();
  await expect(page.locator('[data-reference-kind="map"]')).toHaveAttribute('data-reference-status', 'ready');
}

interface Stage { app: ElectronApplication; page: Page; old: string; mine: string; root: string }
/** 同じ地域の地図を 2 枚（参考にする old と、編集する mine）作り、mine の対応点編集を開く */
async function withMaps(run: (stage: Stage) => Promise<void>, edges: unknown[] = []): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-reference-'));
  await mkdir(path.join(root, 'maplat'), { recursive: true });
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${root}`], cwd: projectRoot, env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: root },
  });
  try {
    const page = await app.firstWindow();
    // 窓の最小の大きさで確かめる
    await evalMain(app, ({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1000, 640); });
    await page.waitForLoadState('domcontentloaded');
    await page.evaluate(() => window.settings.set('lang', 'ja'));
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    const old = await saveMap(page, 'old-map', [SHARED, ...OTHERS], { edges: [[[], [], [0, 1]]] });
    const mine = await saveMap(page, 'my-map', [[15551451, 4259837], [15552851, 4259737], [15551701, 4258237]], {
      edges, sub_maps: [{ gcps: [[[10, 10], [15551600, 4258600]]], edges: [], importance: 1, priority: 1, bounds: [[0, 0], [900, 0], [900, 900]], crs: { epsg: 3857 } }],
    });
    await openMap(page, mine);
    await run({ app, page, old, mine, root });
  } finally {
    await quitElectronApplication(app);
  }
}

test('別の地図の対応点へ、まったく同じ値で合わせられる', async () => {
  test.setTimeout(240_000);
  await withMaps(async ({ page, old, mine }) => {
    await test.step('参考情報が無い間は、いままでどおり置いた所の値になる', async () => {
      await dragTo(page, 0, SHARED, [5, 4]);
      const [x, y] = await geo(page, 0);
      expect(Math.hypot(x - SHARED[0], y - SHARED[1])).toBeGreaterThan(20);
      expect(x).toBe(Math.round(x * 1e6) / 1e6);
    });

    await test.step('別の地図を足すと、この地図は候補に出ず、点と線が出る', async () => {
      await panel(page, true);
      // サブレイヤのある地図では、他のレイヤの行が最初からある（表示はしない）
      await expect(page.locator('[data-reference-kind="layers"]')).toBeVisible();
      await expect(page.locator('[data-reference-kind="layers"] [data-testid="reference-visible"]')).not.toBeChecked();
      await page.getByTestId('reference-add').click();
      await page.getByTestId('reference-near-only').uncheck();
      await expect(page.locator(`[data-resource-uid="${old}"]`)).toBeVisible();
      await expect(page.locator(`[data-testid="reference-dialog"] [data-resource-uid="${mine}"]`)).toHaveCount(0);
      if (shots) await page.screenshot({ path: path.join(shots, 'dialog-map.png') });
      await page.locator(`[data-resource-uid="${old}"]`).click();
      await expect(page.getByTestId('reference-dialog')).toHaveCount(0);
      await expect(page.locator('[data-reference-kind="map"]')).toHaveAttribute('data-reference-status', 'ready');
      await expect(page.locator('[data-reference-kind="map"] [data-testid="reference-count"]')).toHaveText('4');
    });

    await test.step('近くへ運ぶと、輪が出て、離すと元とまったく同じ値になる', async () => {
      await dragTo(page, 0, SHARED, [6, -5], { hold: async () => {
        expect(await ring(page)).toBe(1);
        if (shots) await page.screenshot({ path: path.join(shots, 'snapping.png') });
      } });
      expect(await geo(page, 0)).toEqual(SHARED);
      expect(await ring(page)).toBe(0);
      // 押しただけでは、値は変わらない（丸められない）
      const at = await place(page, SHARED);
      await page.mouse.click(at.x, at.y - 14);
      expect(await geo(page, 0)).toEqual(SHARED);
    });

    await test.step('同じ位置へ 2 つ目の対応点は重ねない', async () => {
      await dragTo(page, 1, SHARED, [6, 5]);
      expect(await geo(page, 1)).not.toEqual(SHARED);
      await page.getByRole('button', { name: '元に戻す' }).click();
    });

    await test.step('Shift・吸着を切る・隠す、のどれでも吸着しない', async () => {
      await dragTo(page, 1, OTHERS[0], [5, 4], { shift: true });
      expect(await geo(page, 1)).not.toEqual(OTHERS[0]);
      await panel(page, true);
      await page.getByTestId('reference-snap').uncheck();
      await dragTo(page, 1, OTHERS[0], [8, -3]);
      expect(await geo(page, 1)).not.toEqual(OTHERS[0]);
      await panel(page, true);
      await page.getByTestId('reference-snap').check();
      await page.locator('[data-reference-kind="map"] [data-testid="reference-visible"]').uncheck();
      await dragTo(page, 1, OTHERS[0], [-7, 4]);
      expect(await geo(page, 1)).not.toEqual(OTHERS[0]);
      await panel(page, true);
      await page.locator('[data-reference-kind="map"] [data-testid="reference-visible"]').check();
      await dragTo(page, 1, OTHERS[0], [5, 4]);
      expect(await geo(page, 1)).toEqual(OTHERS[0]);
    });
  });
});

test('右クリックでは、合わせて置くか、そのまま置くかを選べる', async () => {
  test.setTimeout(240_000);
  await withMaps(async ({ page, old }) => {
    await addOldMap(page, old);
    await test.step('右クリックでは、合わせて置くか、そのまま置くかを選べる', async () => {
      const at = await place(page, OTHERS[1]);
      await page.mouse.click(at.x + 4, at.y + 4, { button: 'right' });
      const menu = page.locator('#mercMap .ol-ctx-menu-container');
      // 開いたままのパネルは、メニューの間だけ引っ込む
      await expect(page.getByTestId('reference-panel')).toBeHidden();
      await expect(menu).toContainText('参考情報の位置に対応点を追加');
      await expect(menu.getByText('対応点を追加', { exact: true })).toBeVisible();
      expect(await ring(page)).toBe(1);
      await menu.getByText('参考情報の位置に対応点を追加').click();
      expect(await ring(page)).toBe(0);
      await expect(page.getByTestId('reference-panel')).toBeVisible();
      await panel(page, false);
      const pending = await page.evaluate(() => (window as any).testDebug.mercMapInfo().map.getSource('marker').getFeatures()
        .find((f: any) => f.get('gcpIndex') === 'new').getGeometry().getCoordinates());
      expect(pending).toEqual(OTHERS[1]);
      await page.mouse.click(at.x, at.y - 10, { button: 'right' });
      await menu.getByText('対応点の追加を取り消す').click();
      // 参考情報の上でも、近くに無い所のメニューは普段のまま
      await page.mouse.click(at.x + 80, at.y + 30, { button: 'right' });
      await expect(menu).not.toContainText('参考情報の位置に対応点を追加');
      await page.keyboard.press('Escape');
      await page.mouse.click(at.x + 120, at.y + 60);
    });
  });
});

test('他のレイヤ・GeoJSON にも合わせられ、開き直しても残り、地図のデータには入らない', async () => {
  test.setTimeout(240_000);
  await withMaps(async ({ app, page, old, mine, root }) => {
    const geojson = path.join(root, 'line.geojson');
    await writeFile(geojson, JSON.stringify({ type: 'FeatureCollection', features: [
      { type: 'Feature', properties: { name: '古い道' }, geometry: { type: 'LineString', coordinates: [[139.700, 35.696], [139.715, 35.696]] } },
    ] }));
    await addOldMap(page, old);
    await test.step('この地図の他のレイヤと、GeoJSON の線にも合わせられる', async () => {
      await page.locator('[data-reference-kind="layers"] [data-testid="reference-visible"]').check();
      await dragTo(page, 2, [15551600, 4258600], [-6, 5]);
      expect(await geo(page, 2)).toEqual([15551600, 4258600]);
      await panel(page, true);
      await evalMain(app, ({ dialog }, file) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as any; }, geojson);
      await page.getByTestId('reference-add').click();
      await page.locator('label[for="referenceKind-file"]').click();
      await page.getByTestId('reference-pick-file').click();
      await expect(page.locator('[data-reference-kind="file"]')).toHaveAttribute('data-reference-status', 'ready');
      const line = await page.evaluate(() => (window as any).testDebug.mercMapInfo().map.getLayer('references').getLayers().getArray()
        .at(-1).getSource().getFeatures()[0].getGeometry().getCoordinates());
      const middle = [(line[0][0] + line[1][0]) / 2, line[0][1]];
      await dragTo(page, 2, middle, [0, 7]);
      expect(Math.abs((await geo(page, 2))[1] - middle[1])).toBeLessThan(1e-5);
    });

    await test.step('強調すると、濃く・番号つきで出る', async () => {
      const opacity = () => page.evaluate(() => (window as any).testDebug.mercMapInfo().map.getLayer('references').getLayers().getArray().map((l: any) => l.getOpacity()));
      expect(new Set(await opacity())).toEqual(new Set([0.5]));
      if (shots) await page.screenshot({ path: path.join(shots, 'faint.png') });
      await panel(page, true);
      await page.getByTestId('reference-emphasis').check();
      expect(new Set(await opacity())).toEqual(new Set([1]));
      await page.waitForTimeout(300);
      if (shots) await page.screenshot({ path: path.join(shots, 'emphasized.png') });
    });

    await test.step('開き直しても残り、地図のデータには入らない。地図を消すと一緒に消える', async () => {
      const stored = await page.evaluate((uid) => window.referenceData.list(uid), mine);
      expect(stored.map(({ kind }) => kind).sort()).toEqual(['file', 'layers', 'map']);
      const document = await page.evaluate((uid) => window.mapedit.request(uid), mine);
      expect(JSON.stringify(document)).not.toContain('古い道');
      await page.evaluate(() => { location.hash = '#/maplist'; });
      const leave = page.getByRole('button', { name: /破棄|保存せず/ });
      if (await leave.count()) await leave.first().click();
      await expect(page.locator('#mercMap')).toHaveCount(0);
      await openMap(page, mine);
      await panel(page, true);
      await expect(page.locator('[data-testid="reference-row"][data-reference-status="ready"]')).toHaveCount(3);
      await page.locator('[data-reference-kind="file"] [data-testid="reference-remove"]').click();
      await expect(page.locator('[data-reference-kind="file"]')).toHaveCount(0);
      await expect.poll(() => page.evaluate((uid) => window.referenceData.list(uid).then((list) => list.length), mine)).toBe(2);
      expect(await page.evaluate(() => window.referenceData.put('11111111-1111-4111-8111-111111111111', { id: 'x' } as any, 0)), '保存していない地図には書かない').toBe(false);
    });
  });
});

test('対応線の折れ点も、まったく同じ値で合わせられ、動かしていない折れ点の値は変わらない', async () => {
  test.setTimeout(240_000);
  // 丸めると変わる桁まで持つ折れ点が、先に 1 つある
  const kept = [15551576.123456789, 4259037.987654321];
  await withMaps(async ({ page, old }) => {
    await addOldMap(page, old);
    const start = await geo(page, 0);
    const from = await place(page, [(start[0] + kept[0]) / 2, (start[1] + kept[1]) / 2]);
    const goal = await place(page, SHARED);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 12, from.y + 6, { steps: 3 });
    await page.mouse.move(goal.x + 6, goal.y + 5, { steps: 6 });
    expect(await ring(page)).toBe(1);
    await page.mouse.up();
    expect(await ring(page)).toBe(0);
    expect(await page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.edges.value[0][1])))).toEqual([SHARED, kept]);
  }, [[[], [kept], [0, 2]]]);
});

test('外から取ったデータへ合わせると帰属表記を加えられ、読み直しに失敗しても中身と吸着は残る', async () => {
  test.setTimeout(240_000);
  await withMaps(async ({ app, page }) => {
    // 外へは取りに行かず、決まった答えを返す。corner は線の角（頂点）
    const answer = (ok: boolean) => evalMain(app, ({ ipcMain }, ok) => {
      ipcMain.removeHandler('referenceData:loadVector');
      ipcMain.handle('referenceData:loadVector', () => (ok ? {
        ok: true, attribution: '© 見本の提供元', fetchedAt: '2027-01-02T00:00:00.000Z',
        collection: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { category: 'road' },
          geometry: { type: 'LineString', coordinates: [[139.700, 35.697], [139.7035, 35.697], [139.7035, 35.695]] } }] },
      } : { ok: false, code: 'network' }));
    }, ok);
    await answer(true);
    await page.evaluate(() => { const view = (window as any).testDebug.mercMapInfo().map.getView(); view.setResolution(4); });
    await panel(page, true);
    await page.getByTestId('reference-add').click();
    await page.locator('label[for="referenceKind-vector"]').click();
    await expect(page.getByTestId('reference-category-road')).toBeChecked();
    await expect(page.getByTestId('reference-category-building')).not.toBeChecked();
    await page.getByTestId('reference-load').click();
    const row = page.locator('[data-reference-kind="vector"]');
    await expect(row).toHaveAttribute('data-reference-status', 'ready');
    await center(page);
    await page.evaluate(() => { (window as any).testDebug.mapData.value.dataAttr = { ja: '自分の表記' }; });

    const corner = await page.evaluate(() => (window as any).testDebug.mercMapInfo().map.getLayer('references').getLayers().getArray()
      .at(-1).getSource().getFeatures()[0].getGeometry().getCoordinates()[1] as number[]);
    await dragTo(page, 0, corner, [6, 5]);
    expect(await geo(page, 0)).toEqual(corner);
    await expect(page.getByText('© 見本の提供元').last()).toBeVisible();
    await page.getByRole('button', { name: 'データ帰属に加える' }).click();
    expect(await page.evaluate(() => (window as any).testDebug.mapData.value.dataAttr.ja)).toBe('自分の表記, © 見本の提供元');
    await expect(page.getByRole('button', { name: 'データ帰属に加える' })).toHaveCount(0);

    await panel(page, true);
    await answer(false);
    await row.getByTestId('reference-reload').click();
    await expect(row).toHaveAttribute('data-reference-status', 'failed');
    await expect(row.getByTestId('reference-count')).toHaveText('1');
    await dragTo(page, 0, [corner[0] + 500, corner[1] + 500], [0, 0]);
    await dragTo(page, 0, corner, [-6, 5]);
    expect(await geo(page, 0)).toEqual(corner);
    await expect(page.getByRole('button', { name: 'データ帰属に加える' }), 'もう入っている表記は勧めない').toHaveCount(0);
  });
});
