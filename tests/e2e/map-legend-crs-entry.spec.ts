// 対応点編集の地図の凡例と、CRS の推定の入口（人間の画面での指摘とレビュー 2026-12-11）。
//   1. 凡例は普段は「凡例」の札だけ。クリックでも Enter でも開き、Esc で閉じて札へフォーカスが戻る
//   2. 凡例は「人が置く」「システムが置く」の 2 群。動かせる印には「ドラッグで動かせる」などを添える
//   3. 人が打った折れ点は、その面では折れ点の印だけ。内分点の印は相手の面の、比で求めた位置にだけ出る
//   4. 「CRS を推定」は副機能選択の「CRS の推定」の行にあり、対象の層・今の CRS・変換の形がボタンのそばに見える
//   5. 推定の結果は結論の 1 行（今の CRS と比べた「このまま」「EPSG:3857 へ戻す」「〇〇 へ変更」）だけを出し、
//      内訳は i の箇条書きに入る。候補の表の見出しは短く、i が隣の列に重ならない
//   6. 推定の途中は、副機能選択の行に関係なく、パネルの中で中止できる
// EVIDENCE_DIR を渡すと、人間の確認用の写真（EVIDENCE_PHASE の接頭辞つき）を書き出す。
// EVIDENCE_MANY_GCPS に GCP の多い地図（MaplatTransform の 18th_mapcontest_gp.json など）を渡すと、その写真も撮る。
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { launch, openHash, PNG_B64, saveFolderOf, stubMessageBoxAutoOk } from './helpers/mapPackage';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const fixtureDir = path.join(projectRoot, 'tests', 'fixtures', 'j6-crs');
const evidenceDir = process.env.EVIDENCE_DIR;
const evidencePhase = process.env.EVIDENCE_PHASE ?? 'after';
const manyGcpsMap = process.env.EVIDENCE_MANY_GCPS;

type Pair = [[number, number], [number, number]];
interface SeedMap {
  title: string;
  wh: [number, number];
  gcps: Pair[];
  edges: unknown[];
  crs: unknown;
  strictMode: string;
  vertexMode: string;
  homePosition?: [number, number];
}

async function shot(page: Page, name: string): Promise<void> {
  if (!evidenceDir) return;
  // Xvfb の上では、入力が無いと描き直しが遅れて前の画面が写ることがある。ポインタを動かしてから撮る
  const size = page.viewportSize() ?? { width: 1280, height: 800 };
  await page.mouse.move(size.width / 2, size.height - 6);
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(evidenceDir, `${evidencePhase}-${name}.png`) });
}

async function startApp(prefix: string, size: [number, number] = [1280, 800]): Promise<{ app: ElectronApplication; page: Page; root: string }> {
  if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
  const scratch = path.join(projectRoot, '.tmp-smoke');
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(path.join(scratch, prefix));
  const { app, page } = await launch(root);
  await page.route(/^https?:/, (route) => route.abort());
  await stubMessageBoxAutoOk(app);
  // 文言を確かめるので、日本語で開き直す（launch の言語の指定は読み込みの後でないと効かないことがある）
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await evalMain(app, ({ BrowserWindow }, [w, h]) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(w, h);
  }, size);
  return { app, page, root };
}

async function seedAndOpen(page: Page, map: SeedMap): Promise<string> {
  const slug = `map-legend-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const saveFolder = await saveFolderOf(page);
  const uid = await page.evaluate(async ({ m, mapSlug }) => {
    const r = await window.mapedit.save({
      slug: mapSlug,
      mapObject: {
        mapID: mapSlug, title: { ja: m.title }, officialTitle: {}, author: {}, era: {}, createdAt: {},
        contributor: {}, mapper: {}, attr: { ja: 'Legend Test' }, dataAttr: {}, description: {}, license: 'PD',
        dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja', imageExtension: 'png',
        width: m.wh[0], height: m.wh[1], gcps: m.gcps, edges: m.edges, sub_maps: [],
        strictMode: m.strictMode, vertexMode: m.vertexMode, crs: m.crs,
        ...(m.homePosition ? { homePosition: m.homePosition, mercZoom: 17 } : {}), status: 'New',
      },
      tins: [],
    });
    if (!r || r.result !== 'Success') throw new Error(JSON.stringify(r));
    return r.uid as string;
  }, { m: map, mapSlug: slug });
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
  }), { timeout: 60_000 }).toBe(true);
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
  return uid;
}

/** 名前つきの層の地物の数（地図ごと） */
async function featureCount(page: Page, side: 'illst' | 'merc', layerName: string): Promise<number> {
  return (await pointCoords(page, side, layerName, true)).length;
}

/** 名前つきの層の点の地図座標（地図ごと）。all のときは点以外も数える */
async function pointCoords(page: Page, side: 'illst' | 'merc', layerName: string, all = false): Promise<number[][]> {
  return page.evaluate(({ mapSide, name, every }) => {
    const debug = (window as any).testDebug;
    const map = mapSide === 'illst' ? debug.illstMapInfo().map : debug.mercMapInfo().map;
    const coords: number[][] = [];
    const walk = (layers: any[]) => {
      for (const layer of layers) {
        if (layer.get?.('name') === name) {
          for (const feature of layer.getSource().getFeatures()) {
            const geometry = feature.getGeometry();
            if (geometry?.getType() === 'Point') coords.push(geometry.getCoordinates());
            else if (every) coords.push([]);
          }
        }
        if (typeof layer.getLayers === 'function') walk(layer.getLayers().getArray());
      }
    };
    walk(map.getLayers().getArray());
    return coords;
  }, { mapSide: side, name: layerName, every: all });
}

const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp = (a: number[], b: number[], r: number) => [a[0] + (b[0] - a[0]) * r, a[1] + (b[1] - a[1]) * r];

/** 推定の途中に、パネルの中の「推定を中止」が見えたかを記録する（推定は速いので、DOM の変化で拾う） */
async function watchPanelCancel(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as any).__panelCancelSeen = false;
    const observer = new MutationObserver(() => {
      const button = document.querySelector('[data-testid="crs-panel-cancel-estimate"]') as HTMLElement | null;
      if (button && button.getBoundingClientRect().height > 0) (window as any).__panelCancelSeen = true;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    (window as any).__panelCancelObserver = observer;
  });
}

test('凡例は畳んで出し、折れ点と内分点を見分けられる。CRS の推定は副機能選択の行から始める', async () => {
  test.setTimeout(240_000);
  const { app, page, root } = await startApp('map-legend-');
  try {
    const fixture = JSON.parse(await readFile(path.join(fixtureDir, 'fixture-a.json'), 'utf8'));
    const g = fixture.inputMap.gcps as Pair[];
    // GCP 1→2 は紙の面に折れ点、GCP 2→3 は地理の面に折れ点（番号は画面の 1 起き）
    const paperBend: [number, number] = [84, 52];
    const geoBend: [number, number] = [g[1][1][0] - 250, (g[1][1][1] + g[2][1][1]) / 2];
    await seedAndOpen(page, {
      title: '凡例と CRS の確認', wh: fixture.wh, gcps: g,
      edges: [[[paperBend], [], [0, 1]], [[], [geoBend], [1, 2]]],
      crs: fixture.inputMap.crs, strictMode: fixture.strictMode, vertexMode: fixture.vertexMode,
      homePosition: [135.7513, 34.9312],
    });

    // ---- 1・2. 凡例 ----
    const toggle = page.getByTestId('map-legend-toggle-illst');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('map-legend-panel-illst')).toHaveCount(0);
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const panel = page.getByTestId('map-legend-panel-illst');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('map-legend-panel-merc')).toBeVisible();
    const groups = await panel.locator('.map-legend__group').evaluateAll((nodes) => nodes.map((node) => ({
      title: node.querySelector('.map-legend__group-title')?.textContent?.trim(),
      items: Array.from(node.querySelectorAll('[data-legend-item]')).map((item) => ({
        id: item.getAttribute('data-legend-item'),
        hint: item.querySelector('[data-legend-hint]')?.textContent?.trim() ?? null,
      })),
    })));
    expect(groups.map((group) => group.title)).toEqual(['人が置く', 'システムが置く（動かせない）']);
    expect(groups[0].items).toEqual([
      { id: 'gcp', hint: 'ドラッグで動かせる' },
      { id: 'bend-point', hint: 'ドラッグで動かせる' },
      { id: 'corresponding-line', hint: 'ドラッグで折れ点を作れる' },
      { id: 'map-outline', hint: 'サブレイヤはドラッグで動かせる' },
      { id: 'home-position', hint: null },
      { id: 'transform-test-point', hint: null },
    ]);
    expect(groups[1].items.map((item) => item.id)).toEqual([
      'tin-edge', 'proportional-point', 'supplement-point', 'auxiliary-vertex', 'extrapolation-quadrilateral',
    ]);
    await expect(panel).toContainText('地図の外形');
    // 地図の外形と外挿四辺形の見本は破線（対応線・三角網の辺の実線と見分ける）
    const dashes = await panel.evaluate((node) => ({
      outline: node.querySelector('[data-legend-item="map-outline"] line')?.getAttribute('stroke-dasharray'),
      quad: node.querySelector('[data-legend-item="extrapolation-quadrilateral"] line')?.getAttribute('stroke-dasharray'),
      line: node.querySelector('[data-legend-item="corresponding-line"] line')?.getAttribute('stroke-dasharray'),
    }));
    expect(dashes.outline).toBeTruthy();
    expect(dashes.quad).toBeTruthy();
    expect(dashes.line).toBeFalsy();
    // 凡例は地図の中に収まる
    const fits = await page.evaluate(() => {
      const legend = document.querySelector('[data-testid="map-legend-panel-illst"]')!.getBoundingClientRect();
      const map = document.getElementById('illstMap')!.getBoundingClientRect();
      return legend.top >= map.top - 1 && legend.bottom <= map.bottom + 1;
    });
    expect(fits).toBe(true);
    await shot(page, 'legend-open');
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();

    // ---- 3. 折れ点と内分点 ----
    await expect.poll(() => featureCount(page, 'illst', 'bendPoint')).toBe(1);
    await expect.poll(() => featureCount(page, 'merc', 'bendPoint')).toBe(1);
    const toSys = (xy: number[]) => page.evaluate((p) => (window as any).testDebug.illstMapInfo().source.xy2SysCoord(p), xy);
    const illstBend = (await pointCoords(page, 'illst', 'bendPoint'))[0];
    const mercBend = (await pointCoords(page, 'merc', 'bendPoint'))[0];
    expect(dist(illstBend, await toSys(paperBend))).toBeLessThan(1e-3);
    expect(dist(mercBend, geoBend)).toBeLessThan(1e-3);
    const illstDecor = await pointCoords(page, 'illst', 'tinDecor');
    const mercDecor = await pointCoords(page, 'merc', 'tinDecor');
    // 人の折れ点の位置には内分点を描かない
    expect(illstDecor.some((coord) => dist(coord, illstBend) < 1e-3)).toBe(false);
    expect(mercDecor.some((coord) => dist(coord, mercBend) < 1e-3)).toBe(false);
    // 相手の面の、折れ線の長さの比で求めた位置に内分点が出る（相手の面の対応線はまっすぐなので、端点の間を同じ比で分けた点）
    const paperRatio = dist(g[0][0], paperBend) / (dist(g[0][0], paperBend) + dist(paperBend, g[1][0]));
    const expectedMerc = lerp(g[0][1], g[1][1], paperRatio);
    expect(Math.min(...mercDecor.map((coord) => dist(coord, expectedMerc)))).toBeLessThan(0.01);
    const geoRatio = dist(g[1][1], geoBend) / (dist(g[1][1], geoBend) + dist(geoBend, g[2][1]));
    const expectedIllst = await toSys(lerp(g[1][0], g[2][0], geoRatio));
    expect(Math.min(...illstDecor.map((coord) => dist(coord, expectedIllst)))).toBeLessThan(0.01);

    // ---- 4. CRS の推定の入口 ----
    await expect(page.getByTestId('map-edit-estimate-crs')).toHaveCount(0);
    await page.getByTestId('map-function-select').selectOption('crs');
    const estimate = page.getByTestId('map-edit-estimate-crs');
    await expect(estimate).toBeEnabled();
    await expect(page.getByTestId('map-edit-crs-current')).toContainText('メインレイヤ');
    await expect(page.getByTestId('map-edit-crs-current')).toContainText('EPSG:3857');
    await estimate.click();
    await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 60_000 });

    // ---- 5. 結論の 1 行（今が 3857 で推奨も 3857 → このまま）と内訳の i・短い見出し ----
    await expect(page.getByTestId('crs-panel-comparison')).toContainText('推奨: 今の EPSG:3857 のまま');
    await expect(page.getByTestId('crs-panel-comparison')).toContainText('改善率');
    const headers = page.getByTestId('crs-panel-candidates').locator('thead th');
    expect(await headers.evaluateAll((cells) => cells.map((cell) => cell.textContent?.trim() ?? ''))).toEqual(
      expect.arrayContaining(['RMS（m）', '改善率']));
    // 見出しの中身（名前と i）はその列の中に収まり、隣の見出しと重ならない
    const overlaps = await headers.evaluateAll((cells) => {
      const problems: string[] = [];
      cells.forEach((cell, index) => {
        const rect = cell.getBoundingClientRect();
        for (const child of Array.from(cell.querySelectorAll('*'))) {
          const r = child.getBoundingClientRect();
          if (r.width === 0) continue;
          if (r.left < rect.left - 0.5 || r.right > rect.right + 0.5) problems.push(`${index}: ${cell.textContent?.trim()}`);
        }
        if (cell.scrollWidth > cell.clientWidth + 1) problems.push(`${index}: overflow ${cell.textContent?.trim()}`);
        const next = cells[index + 1];
        if (next && next.getBoundingClientRect().left < rect.right - 0.5) problems.push(`${index}: next overlaps`);
      });
      return problems;
    });
    expect(overlaps).toEqual([]);
    expect(Math.max(...await headers.evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().height)))).toBeLessThan(40);
    // 名称は 1 行で省略し、全文は title
    const nameCells = page.getByTestId('crs-panel-candidates').locator('td.crs-estimation-panel__name');
    const nameCell = await nameCells.first().evaluate((cell) => ({ height: cell.getBoundingClientRect().height, title: cell.getAttribute('title'), text: cell.textContent }));
    expect(nameCell.height).toBeLessThan(30);
    expect(nameCell.title).toBe(nameCell.text);
    await shot(page, 'crs-estimated');
    // 内訳は箇条書き
    const help = page.getByTestId('crs-panel-details-help');
    await help.focus();
    const popover = page.locator('.popover.editor-ui-help-popover .popover-body');
    await expect(popover).toContainText('・候補');
    const lines = (await popover.innerText()).split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThanOrEqual(5);
    expect(lines.every((line) => line.startsWith('・'))).toBe(true);
    await shot(page, 'crs-details-open');
    await help.blur();
    // パネルの下端は「推奨のまま採用」で入るものを示す（結論の 1 行とは役割が違う）
    await expect(page.getByTestId('crs-adopt-recommended-target')).toContainText('「推奨のまま採用」で入るもの：');
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true });
  }
});

test('採用済みの CRS が 3857 以外: 結論は今の CRS と比べて出し、副機能を変えてもパネルで推定を中止できる', async () => {
  test.setTimeout(240_000);
  const { app, page, root } = await startApp('map-legend-non3857-');
  try {
    const fixture = JSON.parse(await readFile(path.join(fixtureDir, 'fixture-non3857.json'), 'utf8'));
    await seedAndOpen(page, {
      title: '3857 以外の CRS', wh: fixture.wh, gcps: fixture.inputMap.gcps, edges: fixture.inputMap.edges ?? [],
      crs: fixture.inputMap.crs, strictMode: fixture.strictMode, vertexMode: fixture.vertexMode,
    });
    const selectedId = fixture.estimation.selectedId as string;
    await page.getByTestId('map-function-select').selectOption('crs');
    await page.getByTestId('map-edit-estimate-crs').click();
    await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 60_000 });
    // 今は 3857 で、推奨は別の CRS → 変更
    await expect(page.getByTestId('crs-panel-comparison')).toContainText(`推奨: ${selectedId} へ変更`);
    await page.getByTestId('crs-adopt-recommended').click();
    await expect.poll(() => page.evaluate(() => (window as any).testDebug.mapData.value?.crs?.epsg), { timeout: 30_000 })
      .toBe(Number(selectedId.split(':')[1]));
    await expect(page.getByTestId('map-edit-crs-current')).toContainText(selectedId);

    // 副機能を地図レイヤ編集に戻してから、パネルの中で推定し直す。行の「推定を中止」は見えないが、パネルの中で中止できる
    await page.getByTestId('map-function-select').selectOption('layer');
    await expect(page.getByTestId('map-edit-estimate-crs')).toHaveCount(0);
    await watchPanelCancel(page);
    const reestimate = page.getByTestId('crs-stale-reestimate').or(page.getByTestId('crs-reestimate-button'));
    await reestimate.first().click();
    await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('crs-panel-comparison')).toBeVisible({ timeout: 60_000 });
    expect(await page.evaluate(() => (window as any).__panelCancelSeen)).toBe(true);
    await expect(page.getByTestId('crs-panel-cancel-estimate')).toHaveCount(0);
    // 採用済みの CRS が推奨と同じ → このまま
    await expect(page.getByTestId('crs-panel-comparison')).toContainText(`推奨: 今の ${selectedId} のまま`);
    await shot(page, 'crs-non3857-adopted-estimated');

    // パネルの「推定を中止」は押すと推定を止める（再推定 → 中止 → 再推定のボタンに戻る）
    await page.evaluate(() => {
      (window as any).__panelCancelObserver?.disconnect();
      const observer = new MutationObserver(() => {
        const button = document.querySelector('[data-testid="crs-panel-cancel-estimate"]') as HTMLButtonElement | null;
        if (button) { observer.disconnect(); button.click(); }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    await page.getByTestId('crs-reestimate-button').click();
    await expect(page.getByTestId('crs-reestimate-button')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('crs-panel-cancel-estimate')).toHaveCount(0);
    await expect(page.getByTestId('map-function-select')).toBeEnabled();
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true });
  }
});

test('写真: 390×844 の窓と GCP の多い地図（EVIDENCE_DIR のときだけ）', async () => {
  test.skip(!evidenceDir, '人間の確認用の写真だけを撮る');
  test.setTimeout(300_000);
  {
    const { app, page, root } = await startApp('map-legend-narrow-', [390, 844]);
    try {
      const fixture = JSON.parse(await readFile(path.join(fixtureDir, 'fixture-a.json'), 'utf8'));
      await seedAndOpen(page, {
        title: '狭い窓', wh: fixture.wh, gcps: fixture.inputMap.gcps, edges: [], crs: fixture.inputMap.crs,
        strictMode: fixture.strictMode, vertexMode: fixture.vertexMode,
      });
      await page.getByTestId('map-legend-toggle-illst').click();
      await shot(page, 'narrow-390x844-legend-open');
      await page.getByTestId('map-legend-toggle-illst').click();
      await page.getByTestId('map-function-select').selectOption('crs');
      await page.getByTestId('map-edit-estimate-crs').click();
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 60_000 });
      await shot(page, 'narrow-390x844-crs-estimated');
    } finally {
      await quitElectronApplication(app);
      await rm(root, { recursive: true, force: true });
    }
  }
  if (manyGcpsMap && existsSync(manyGcpsMap)) {
    const { app, page, root } = await startApp('map-legend-many-');
    try {
      const source = JSON.parse(await readFile(manyGcpsMap, 'utf8'));
      const compiled = source.compiled;
      const gcps = (compiled.points as [number[], number[]][]).map(([paper, geo]) => [[paper[0], paper[1]], [geo[0], geo[1]]] as Pair);
      await seedAndOpen(page, {
        title: `GCP ${gcps.length} 点の地図`, wh: compiled.wh, gcps, edges: compiled.edges ?? [], crs: { epsg: 3857 },
        strictMode: compiled.strictMode ?? 'strict', vertexMode: compiled.vertexMode ?? 'plain',
      });
      await page.getByTestId('map-legend-toggle-illst').click();
      await shot(page, `many-gcps-${gcps.length}-legend-open`);
      await page.getByTestId('map-legend-toggle-illst').click();
      await page.getByTestId('map-function-select').selectOption('crs');
      await page.getByTestId('map-edit-estimate-crs').click();
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 120_000 });
      await shot(page, `many-gcps-${gcps.length}-crs-estimated`);
    } finally {
      await quitElectronApplication(app);
      await rm(root, { recursive: true, force: true });
    }
  }
});
