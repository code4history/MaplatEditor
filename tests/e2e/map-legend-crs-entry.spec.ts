// 対応点編集の地図の凡例と、CRS の推定の入口（人間の画面での指摘 2026-12-11）。
//   1. 凡例は普段は「凡例」の札だけ。クリックでも Enter でも開き、Esc で閉じて札へフォーカスが戻る
//   2. 凡例に人が置く印（GCP・折れ点・対応線・ホーム位置・変換テストの点）とシステムが置く印が分かれて並ぶ
//   3. 人が打った折れ点は、その面では折れ点の印だけ。内分点の印は相手の面にだけ出る
//   4. 「CRS を推定」は副機能選択の「CRS の推定」の行にあり、今の CRS と変換の形がボタンのそばに見える
//   5. 推定の結果は結論の 1 行だけを出し、内訳（件数の流れ・単位など）は i に入る。候補の表の見出しは短い
// EVIDENCE_DIR を渡すと、人間の確認用の写真（EVIDENCE_PHASE の接頭辞つき）を書き出す。
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { launch, openHash, PNG_B64, saveFolderOf, stubMessageBoxAutoOk } from './helpers/mapPackage';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const fixtureDir = path.join(projectRoot, 'tests', 'fixtures', 'j6-crs');
const evidenceDir = process.env.EVIDENCE_DIR;
const evidencePhase = process.env.EVIDENCE_PHASE ?? 'after';

async function shot(page: Page, name: string): Promise<void> {
  if (!evidenceDir) return;
  // Xvfb の上では、入力が無いと描き直しが遅れて前の画面が写ることがある。地図の外でポインタを動かしてから撮る
  await page.mouse.move(640, 790);
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(evidenceDir, `${evidencePhase}-${name}.png`) });
}

/** 名前つきの層の地物の数（地図ごと） */
async function featureCount(page: Page, side: 'illst' | 'merc', layerName: string): Promise<number> {
  return page.evaluate(({ mapSide, name }) => {
    const debug = (window as any).testDebug;
    const map = mapSide === 'illst' ? debug.illstMapInfo().map : debug.mercMapInfo().map;
    const found: any[] = [];
    const walk = (layers: any[]) => {
      for (const layer of layers) {
        if (layer.get?.('name') === name) found.push(layer);
        if (typeof layer.getLayers === 'function') walk(layer.getLayers().getArray());
      }
    };
    walk(map.getLayers().getArray());
    return found.reduce((sum, layer) => sum + (layer.getSource?.()?.getFeatures?.().length ?? 0), 0);
  }, { mapSide: side, name: layerName });
}

/** 名前つきの層の点の地図座標（地図ごと） */
async function pointCoords(page: Page, side: 'illst' | 'merc', layerName: string): Promise<number[][]> {
  return page.evaluate(({ mapSide, name }) => {
    const debug = (window as any).testDebug;
    const map = mapSide === 'illst' ? debug.illstMapInfo().map : debug.mercMapInfo().map;
    const coords: number[][] = [];
    const walk = (layers: any[]) => {
      for (const layer of layers) {
        if (layer.get?.('name') === name) {
          for (const feature of layer.getSource().getFeatures()) {
            const geometry = feature.getGeometry();
            if (geometry?.getType() === 'Point') coords.push(geometry.getCoordinates());
          }
        }
        if (typeof layer.getLayers === 'function') walk(layer.getLayers().getArray());
      }
    };
    walk(map.getLayers().getArray());
    return coords;
  }, { mapSide: side, name: layerName });
}

const near = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-3;

test('凡例は畳んで出し、折れ点と内分点を見分けられる。CRS の推定は副機能選択の行から始める', async () => {
  test.setTimeout(240_000);
  if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
  const scratch = path.join(projectRoot, '.tmp-smoke');
  await mkdir(scratch, { recursive: true });
  const e2eRoot = await mkdtemp(path.join(scratch, 'map-legend-'));
  const { app, page } = await launch(e2eRoot);
  try {
    await page.route(/^https?:/, (route) => route.abort());
    await stubMessageBoxAutoOk(app);
    // 文言を確かめるので、日本語で開き直す（launch の言語の指定は読み込みの後でないと効かないことがある）
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await evalMain(app, ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800);
    });
    const fixture = JSON.parse(await readFile(path.join(fixtureDir, 'fixture-a.json'), 'utf8'));
    const g = fixture.inputMap.gcps as [[number, number], [number, number]][];
    // GCP 1→2 は紙の面に折れ点、GCP 2→3 は地理の面に折れ点（番号は画面の 1 起き）
    const paperBend: [number, number] = [84, 52];
    const geoBend: [number, number] = [g[1][1][0] - 250, (g[1][1][1] + g[2][1][1]) / 2];
    const edges = [
      [[paperBend], [], [0, 1]],
      [[], [geoBend], [1, 2]],
    ];
    const slug = `map-legend-${Date.now()}`;
    const saveFolder = await saveFolderOf(page);
    const uid = await page.evaluate(async ({ fx, mapSlug, mapEdges }) => {
      const r = await window.mapedit.save({
        slug: mapSlug,
        mapObject: {
          mapID: mapSlug, title: { ja: '凡例と CRS の確認' }, officialTitle: {}, author: {}, era: {}, createdAt: {},
          contributor: {}, mapper: {}, attr: { ja: 'Legend Test' }, dataAttr: {}, description: {}, license: 'PD',
          dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja', imageExtension: 'png',
          width: fx.wh[0], height: fx.wh[1], gcps: fx.inputMap.gcps, edges: mapEdges, sub_maps: [],
          strictMode: fx.strictMode, vertexMode: fx.vertexMode, crs: fx.inputMap.crs,
          homePosition: [135.7513, 34.9312], mercZoom: 17, status: 'New',
        },
        tins: [],
      });
      if (!r || r.result !== 'Success') throw new Error(JSON.stringify(r));
      return r.uid as string;
    }, { fx: fixture, mapSlug: slug, mapEdges: edges });
    const gridBytes = await readFile(path.join(fixtureDir, 'assets', 'grid-256.png'));
    await mkdir(path.join(saveFolder, 'tmbs'), { recursive: true });
    await writeFile(path.join(saveFolder, 'tmbs', `${uid}.png`), gridBytes);
    await writeFile(path.join(saveFolder, 'tmbs', `${uid}_512.webp`), Buffer.from(PNG_B64, 'base64'));
    const tileDir = path.join(saveFolder, 'tiles', uid, '0', '0');
    await mkdir(tileDir, { recursive: true });
    await writeFile(path.join(tileDir, '0.png'), gridBytes);

    await openHash(page, `#/mapedit?uid=${uid}`);
    await expect.poll(() => page.evaluate(() => Boolean((window as any).testDebug?.historyDebug()?.length)), { timeout: 30_000 }).toBe(true);
    await page.getByTestId('map-tab-gcps').click();
    await expect(page.locator('#mercMap')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => page.evaluate(() => {
      const tin = (window as any).testDebug.tinObjects.value[0];
      return Boolean(tin && typeof tin === 'object');
    }), { timeout: 30_000 }).toBe(true);
    // 両方の地図を GCP の範囲へ寄せる
    await page.evaluate(() => {
      const debug = (window as any).testDebug;
      const illst = debug.illstMapInfo();
      const merc = debug.mercMapInfo().map;
      const gcps = debug.gcps.value as [number[], number[]][];
      const paper = gcps.map((p) => illst.source.xy2SysCoord(p[0]));
      const px = paper.map((p: number[]) => p[0]);
      const py = paper.map((p: number[]) => p[1]);
      illst.map.updateSize();
      merc.updateSize();
      illst.map.getView().fit([Math.min(...px), Math.min(...py), Math.max(...px), Math.max(...py)], { padding: [60, 60, 60, 60], duration: 0 });
      const mx = gcps.map((p) => p[1][0]);
      const my = gcps.map((p) => p[1][1]);
      merc.getView().fit([Math.min(...mx), Math.min(...my), Math.max(...mx), Math.max(...my)], { padding: [60, 60, 60, 60], duration: 0 });
    });

    // GCP の吹き出しが両方の地図に出るまで待つ（写真を描き終わった状態で撮る）
    await expect.poll(() => featureCount(page, 'illst', 'marker')).toBeGreaterThan(0);
    await expect.poll(() => featureCount(page, 'merc', 'marker')).toBeGreaterThan(0);

    // ---- 1・2. 凡例 ----
    const toggle = page.getByTestId('map-legend-toggle-illst');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('map-legend-panel-illst')).toHaveCount(0);
    await shot(page, '1-gcps-tab-legend-closed');

    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const panel = page.getByTestId('map-legend-panel-illst');
    await expect(panel).toBeVisible();
    // 左右の地図で同じ状態
    await expect(page.getByTestId('map-legend-panel-merc')).toBeVisible();
    const items = await panel.locator('[data-legend-item]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-legend-item')));
    expect(items).toEqual([
      'gcp', 'bend-point',
      'corresponding-line', 'home-position', 'transform-test-point',
      'tin-edge', 'proportional-point', 'supplement-point', 'auxiliary-vertex', 'extrapolation-quadrilateral',
    ]);
    await expect(panel).toContainText('折れ点');
    await expect(panel).toContainText('内分点');
    await expect(panel).toContainText('ホーム位置');
    // 凡例は地図の中に収まる（はみ出して地図の外を隠さない）
    const fits = await page.evaluate(() => {
      const legend = document.querySelector('[data-testid="map-legend-panel-illst"]')!.getBoundingClientRect();
      const map = document.getElementById('illstMap')!.getBoundingClientRect();
      return legend.top >= map.top - 1 && legend.bottom <= map.bottom + 1;
    });
    expect(fits).toBe(true);
    await shot(page, '2-legend-open');

    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();

    // ---- 3. 折れ点と内分点 ----
    await expect.poll(() => featureCount(page, 'illst', 'bendPoint')).toBe(1);
    await expect.poll(() => featureCount(page, 'merc', 'bendPoint')).toBe(1);
    const illstBend = (await pointCoords(page, 'illst', 'bendPoint'))[0];
    const mercBend = (await pointCoords(page, 'merc', 'bendPoint'))[0];
    const expectedIllstBend = await page.evaluate((xy) => (window as any).testDebug.illstMapInfo().source.xy2SysCoord(xy), paperBend);
    expect(near(illstBend, expectedIllstBend)).toBe(true);
    expect(near(mercBend, geoBend)).toBe(true);
    // 内分点（白抜きの丸）は、相手の面にだけ 1 つずつ。人の折れ点の位置には描かない
    const illstDecor = await pointCoords(page, 'illst', 'tinDecor');
    const mercDecor = await pointCoords(page, 'merc', 'tinDecor');
    expect(illstDecor.some((coord) => near(coord, illstBend))).toBe(false);
    expect(mercDecor.some((coord) => near(coord, mercBend))).toBe(false);

    // ---- 4. CRS の推定の入口 ----
    await expect(page.getByTestId('map-edit-estimate-crs')).toHaveCount(0);
    await page.getByTestId('map-function-select').selectOption('crs');
    const estimate = page.getByTestId('map-edit-estimate-crs');
    await expect(estimate).toBeEnabled();
    await expect(page.getByTestId('map-edit-crs-current')).toContainText('EPSG:3857');
    await shot(page, '3-crs-row-before-estimate');
    await estimate.click();
    await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 60_000 });

    // ---- 5. 結論の 1 行と内訳の i・短い見出し ----
    await expect(page.getByTestId('crs-panel-comparison')).toContainText('推奨');
    await expect(page.getByTestId('crs-panel-comparison')).toContainText('改善率');
    await expect(page.getByTestId('crs-panel-pipeline')).toHaveCount(0);
    const help = page.getByTestId('crs-panel-details-help');
    await help.focus();
    const popover = page.locator('.popover.editor-ui-help-popover');
    await expect(popover).toContainText('候補');
    await expect(popover).toContainText('単位');
    await expect(popover).toContainText('現在の変換の形');
    const headers = await page.getByTestId('crs-panel-candidates').locator('thead th')
      .evaluateAll((cells) => cells.map((cell) => cell.textContent?.trim() ?? ''));
    expect(headers).toContain('RMS（m）');
    expect(headers).toContain('改善率');
    // 見出しは 1 行に収まる（折り返さない）
    const headerHeights = await page.getByTestId('crs-panel-candidates').locator('thead th')
      .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().height));
    expect(Math.max(...headerHeights)).toBeLessThan(40);
    await shot(page, '4-crs-estimated-details-open');
    await help.blur();
    await shot(page, '5-crs-estimated');
  } finally {
    await quitElectronApplication(app);
    await rm(e2eRoot, { recursive: true, force: true });
  }
});
