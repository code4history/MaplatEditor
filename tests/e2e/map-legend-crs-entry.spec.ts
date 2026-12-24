// 対応点編集の地図の凡例と、CRS の推定の入口（人間の画面での指摘とレビュー 2026-12-11）。
//   1. 凡例は普段は「凡例」の札だけ。クリックでも Enter でも開き、Esc で閉じて札へフォーカスが戻る
//   2. 凡例は「手動生成」「自動生成」の 2 群。動かせる印には「ドラッグで動かせる」などを添える
//   3. 人が打った折れ点は、その面では折れ点の印だけ。内分点の印は相手の面の、比で求めた位置にだけ出る
//   4. 「CRS を推定」は副機能選択の「CRS の推定」の行にあり、対象の層・今の CRS・変換の形がボタンのそばに見える
//   5. 推定の結果は結論の 1 行（今の CRS と比べた「このまま」「EPSG:3857 へ戻す」「〇〇 へ変更」）だけを出し、
//      内訳は i の箇条書きに入る。候補の表の見出しは短く、i が隣の列に重ならない
//   6. 推定の途中は、副機能選択の行に関係なく、パネルの中で中止できる
// 窓の最小は 1000×640（electron/main.ts の minWidth・minHeight）なので、390 幅は対象外。最小の窓でキーボードだけの道筋を確かめる。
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
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-testid'] });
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
    expect(groups.map((group) => group.title)).toEqual(['手動生成', '自動生成']);
    expect(groups[0].items).toEqual([
      { id: 'gcp', hint: 'ドラッグで動かせる' },
      { id: 'gcp-selected', hint: null },
      { id: 'bend-point', hint: 'ドラッグで動かせる' },
      { id: 'corresponding-line', hint: 'ドラッグで折れ点を作れる' },
      { id: 'map-outline', hint: 'サブレイヤはドラッグで形を変えられる' },
      { id: 'home-position', hint: null },
      { id: 'transform-test-point', hint: null },
    ]);
    expect(groups[1].items.map((item) => item.id)).toEqual([
      'tin-edge', 'proportional-point', 'supplement-point', 'auxiliary-vertex', 'extrapolation-quadrilateral',
    ]);
    await expect(panel).toContainText('地図の外形');
    // 地図の外形は紙の面（左）にだけ描くので、右の凡例には載せない
    await expect(page.getByTestId('map-legend-panel-merc').locator('[data-legend-item="map-outline"]')).toHaveCount(0);
    await expect(page.getByTestId('map-legend-panel-merc').locator('[data-legend-item="corresponding-line"]')).toHaveCount(1);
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

    // 地図の上でも、外形と外挿四辺形は破線（OL の Style の lineDash）。対応線・三角網の辺は実線
    const mapDashes = await page.evaluate(() => {
      const debug = (window as any).testDebug;
      const find = (map: any, name: string): any[] => {
        const out: any[] = [];
        const walk = (layers: any[]) => {
          for (const layer of layers) {
            if (layer.get?.('name') === name) out.push(layer);
            if (typeof layer.getLayers === 'function') walk(layer.getLayers().getArray());
          }
        };
        walk(map.getLayers().getArray());
        return out;
      };
      const strokesOf = (style: any): any[] => (Array.isArray(style) ? style : [style])
        .map((item: any) => item?.getStroke?.()).filter(Boolean);
      const illst = debug.illstMapInfo().map;
      const bounds = find(illst, 'bounds')[0];
      const outlineDash = strokesOf(bounds.getStyle()).map((stroke: any) => stroke.getLineDash());
      const quadDash = find(illst, 'tinDecor')[0].getSource().getFeatures()
        .filter((feature: any) => feature.getGeometry().getType() === 'LineString')
        .map((feature: any) => strokesOf(feature.getStyle()).map((stroke: any) => stroke.getLineDash()));
      const edgeDash = find(illst, 'edges')[0].getSource().getFeatures()
        .map((feature: any) => strokesOf(feature.getStyle()).map((stroke: any) => stroke.getLineDash()));
      return { outlineDash, quadDash, edgeDash };
    });
    expect(mapDashes.outlineDash).toEqual([[8, 6]]);
    expect(mapDashes.quadDash.length).toBeGreaterThan(0);
    expect(mapDashes.quadDash.every((dashes: number[][]) => JSON.stringify(dashes) === JSON.stringify([[6, 4]]))).toBe(true);
    expect(mapDashes.edgeDash.every((dashes: (number[] | null)[]) => dashes.every((dash) => !dash || dash.length === 0))).toBe(true);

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
    // 括弧の中は何と比べた値か（推奨が 3857 なら最良候補との差・閾値未満）
    await expect(page.getByTestId('crs-panel-comparison')).toContainText('推奨: 今の EPSG:3857 のまま（最良候補 EPSG:3857 との差');
    await expect(page.getByTestId('crs-panel-comparison')).toContainText('閾値未満');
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
    // 最後の行は判断ではなく事実（結論の 1 行と食い違わない）
    expect(lines.at(-1)).toContain('最良候補 EPSG:3857 は EPSG:3857 より適合スコアが');
    expect(lines.join('\n')).not.toContain('推奨');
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
    await expect(page.getByTestId('crs-panel-comparison')).toContainText(`推奨: ${selectedId} へ変更（EPSG:3857 より適合スコアが`);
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
    await expect(page.getByTestId('crs-panel-comparison')).toContainText(`推奨: 今の ${selectedId} のまま（EPSG:3857 より適合スコアが`);
    await shot(page, 'crs-non3857-adopted-estimated');

    // パネルの「推定を中止」は押すと推定を止める。推定が速いと押す前に終わるので、main の推定の IPC を、中止が来るまで
    // 返らない仮のものに差し替える（中止の IPC で canceled を返す）。中止の回数（testDebug）で、完了と見分ける
    await evalMain(app, ({ ipcMain }) => {
      let release: (() => void) | null = null;
      ipcMain.removeHandler('crs:estimate');
      ipcMain.removeHandler('crs:cancel');
      ipcMain.handle('crs:estimate', () => new Promise((resolve) => { release = () => resolve({ status: 'canceled' }); }));
      ipcMain.handle('crs:cancel', () => { release?.(); release = null; });
    });
    const cancelsBefore = await page.evaluate(() => (window as any).testDebug.crsPanelCancelCount.value);
    const primary = page.getByTestId('crs-reestimate-button');
    await primary.focus();
    await page.keyboard.press('Enter');
    // 同じボタンが「推定を中止」に変わり、フォーカスはそのまま。もう一度 Enter で中止する
    await expect(page.getByTestId('crs-panel-cancel-estimate')).toBeVisible();
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('crs-panel-cancel-estimate');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => (window as any).testDebug.crsPanelCancelCount.value)).toBe(cancelsBefore + 1);
    await expect(page.getByTestId('crs-reestimate-button')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('crs-panel-cancel-estimate')).toHaveCount(0);
    // 同じボタンで文言と動作が切り替わるので、フォーカスは body に落ちない
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('crs-reestimate-button');
    await expect(page.getByTestId('map-function-select')).toBeEnabled();
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true });
  }
});

test('3857 以外を手で採用した後、推奨が 3857 なら「EPSG:3857 へ戻す」と出す', async () => {
  test.setTimeout(240_000);
  const { app, page, root } = await startApp('map-legend-back3857-');
  try {
    const fixture = JSON.parse(await readFile(path.join(fixtureDir, 'fixture-a.json'), 'utf8'));
    await seedAndOpen(page, {
      title: 'EPSG:3857 へ戻す', wh: fixture.wh, gcps: fixture.inputMap.gcps, edges: [], crs: fixture.inputMap.crs,
      strictMode: fixture.strictMode, vertexMode: fixture.vertexMode,
    });
    await page.getByTestId('map-function-select').selectOption('crs');
    await page.getByTestId('map-edit-estimate-crs').click();
    await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('crs-panel-comparison')).toContainText('推奨: 今の EPSG:3857 のまま');
    // 推奨ではない 2 位の候補を選び、「この変換の形を採用」で手で採用する
    const second = page.getByTestId('crs-panel-candidates').locator('tbody tr').nth(1);
    const secondId = (await second.locator('td').nth(1).innerText()).trim();
    expect(secondId).not.toBe('EPSG:3857');
    await second.click();
    await expect(second).toHaveClass(/table-primary/, { timeout: 30_000 });
    await expect(page.getByTestId('crs-adopt-button')).toBeEnabled({ timeout: 30_000 });
    await page.getByTestId('crs-adopt-button').click();
    await expect(page.getByTestId('map-edit-crs-current')).toContainText(secondId, { timeout: 30_000 });
    // 推定し直すと、最良候補は 3857 のままなので「EPSG:3857 へ戻す」（括弧は最良候補との差・閾値未満）
    await page.getByTestId('crs-stale-reestimate').click();
    await expect(page.getByTestId('crs-panel-comparison'))
      .toContainText('推奨: EPSG:3857 へ戻す（最良候補 EPSG:3857 との差', { timeout: 60_000 });
    await expect(page.getByTestId('crs-panel-comparison')).toContainText('閾値未満');
    // 古い結果の「再推定」で始めたとき、フォーカスはパネルの「再推定／推定を中止」のボタンへ移る（body に落ちない）
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toMatch(/crs-reestimate-button|crs-panel-cancel-estimate/);
    await shot(page, 'crs-back-to-3857');
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true });
  }
});

test('1000×640（窓の最小）: キーボードだけで、副機能の選択 → 推定 → 推奨のまま採用まで通せる', async () => {
  test.setTimeout(240_000);
  const { app, page, root } = await startApp('map-legend-keyboard-', [1000, 640]);
  try {
    const fixture = JSON.parse(await readFile(path.join(fixtureDir, 'fixture-non3857.json'), 'utf8'));
    await seedAndOpen(page, {
      title: 'キーボード', wh: fixture.wh, gcps: fixture.inputMap.gcps, edges: fixture.inputMap.edges ?? [],
      crs: fixture.inputMap.crs, strictMode: fixture.strictMode, vertexMode: fixture.vertexMode,
    });
    expect(await page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1000, 640]);
    const activeTestId = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName);
    /** Tab を押して、目当ての部品にフォーカスが来るまで進む（マウスを使わない） */
    async function tabTo(testId: string, limit = 120): Promise<number> {
      for (let i = 1; i <= limit; i += 1) {
        await page.keyboard.press('Tab');
        if (await activeTestId() === testId) return i;
      }
      throw new Error(`Tab で ${testId} に届かない`);
    }
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await tabTo('map-function-select');
    // 副機能の選択は、閉じたまま頭の文字を打って「CRS の推定」を選ぶ（矢印キーは macOS では一覧を開くだけで値が変わらない）
    await page.keyboard.type('CRS');
    await expect(page.getByTestId('map-function-select')).toHaveValue('crs');
    await tabTo('map-edit-estimate-crs', 5);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('crs-panel-comparison')).toContainText(`推奨: ${fixture.estimation.selectedId} へ変更`);
    // 窓の最小でも、候補の表は送らずに 3 行以上見える（下の帯は、パネルを開いている間は 1 行に詰める）
    const candidateView = await page.evaluate(() => {
      const scroll = document.querySelector('.crs-estimation-panel__content-scroll')!.getBoundingClientRect();
      const rows = [...document.querySelectorAll('[data-testid^="crs-panel-candidate-row-"]')].map((row) => row.getBoundingClientRect());
      const bar = document.querySelector('[data-testid="gcp-status-bar"]')!;
      return {
        total: rows.length,
        visible: rows.filter((r) => r.height > 0 && r.top >= scroll.top && r.bottom <= scroll.bottom).length,
        scrollTop: document.querySelector('.crs-estimation-panel__content-scroll')!.scrollTop,
        barHeight: bar.getBoundingClientRect().height,
        barBottom: bar.getBoundingClientRect().bottom,
        // 詰めた帯でも、3 つの項目の操作はすべて見えている
        controls: ['#outlinePlain', '#errStrict', '#errLoose', '#viewpointModeSelect', '#supplementPairsToggle'].map((selector) => {
          const r = document.querySelector(selector)!.getBoundingClientRect();
          return r.height > 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth;
        }),
      };
    });
    test.info().annotations.push({ type: 'candidate-rows-1000x640', description: JSON.stringify(candidateView) });
    expect(candidateView.scrollTop).toBe(0);
    expect(candidateView.total).toBeGreaterThanOrEqual(3);
    expect(candidateView.visible).toBeGreaterThanOrEqual(3);
    expect(candidateView.barBottom).toBeLessThanOrEqual(640);
    expect(candidateView.controls).toEqual([true, true, true, true, true]);
    await shot(page, '1000x640-crs-estimated');
    const presses = await tabTo('crs-adopt-recommended');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => (window as any).testDebug.mapData.value?.crs?.epsg), { timeout: 30_000 })
      .toBe(Number(String(fixture.estimation.selectedId).split(':')[1]));
    // 採用の結果は押した場所のそば（操作帯）に出る
    await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
    test.info().annotations.push({ type: 'tab-presses-to-adopt', description: String(presses) });
    await shot(page, '1000x640-adopted');
    // パネルを閉じると、下の帯は元の 2 段の配置に戻る
    await page.getByTestId('crs-panel-close').click();
    await expect(page.locator('[data-testid="gcp-status-bar"].gcp-status-bar--compact')).toHaveCount(0);
    await shot(page, '1000x640-panel-closed');
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true });
  }
});

test('写真: 1000×640 の窓と GCP の多い地図（EVIDENCE_DIR のときだけ）', async () => {
  test.skip(!evidenceDir, '人間の確認用の写真だけを撮る');
  test.setTimeout(300_000);
  {
    const { app, page, root } = await startApp('map-legend-small-', [1000, 640]);
    try {
      const fixture = JSON.parse(await readFile(path.join(fixtureDir, 'fixture-a.json'), 'utf8'));
      await seedAndOpen(page, {
        title: '窓の最小', wh: fixture.wh, gcps: fixture.inputMap.gcps, edges: [], crs: fixture.inputMap.crs,
        strictMode: fixture.strictMode, vertexMode: fixture.vertexMode,
      });
      await page.getByTestId('map-legend-toggle-illst').click();
      await shot(page, '1000x640-legend-open');
      await page.getByTestId('map-legend-toggle-illst').click();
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
      await page.getByTestId('map-function-select').selectOption('crs');
      await page.getByTestId('map-edit-estimate-crs').click();
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 120_000 });
      await shot(page, `many-gcps-${gcps.length}-crs-estimated`);
      // 補完点の一覧は普段は件数だけ。開いても高さに上限があり、中で送る
      if (await page.getByTestId('map-supplement-list').count()) {
        await page.getByTestId('map-supplement-list-summary').click();
        await shot(page, `many-gcps-${gcps.length}-supplement-list-open`);
      }
    } finally {
      await quitElectronApplication(app);
      await rm(root, { recursive: true, force: true });
    }
  }
});

test('補完点で代わりがきく対応点の検査（#322）: 補完点の欄から頼み、格上げした対応点が挙がり、選ぶと両方の地図がそこへ寄る。文書は変えない', async () => {
  test.setTimeout(240_000);
  const { app, page, root } = await startApp('map-replaceable-');
  try {
    const fixture = JSON.parse(await readFile(path.join(fixtureDir, 'fixture-a.json'), 'utf8'));
    const g = fixture.inputMap.gcps as Pair[];
    // 凡例の試験と同じ地図（対応線に折れ点があり、凸包の辺に補完点が付く）
    const paperBend: [number, number] = [84, 52];
    const geoBend: [number, number] = [g[1][1][0] - 250, (g[1][1][1] + g[2][1][1]) / 2];
    await seedAndOpen(page, {
      title: '代わりがきく対応点の確認', wh: fixture.wh, gcps: g,
      edges: [[[paperBend], [], [0, 1]], [[], [geoBend], [1, 2]]],
      crs: fixture.inputMap.crs, strictMode: fixture.strictMode, vertexMode: fixture.vertexMode,
    });
    const bandHeight = () => page.evaluate(() => {
      const strip = document.querySelector('[data-testid="map-supplement-list"]')?.nextElementSibling as HTMLElement | null;
      return strip?.getBoundingClientRect().height ?? 0;
    });
    const bandBefore = await bandHeight();

    // 補完点の欄（普段は畳む）を開くと、補完点と検査のボタンがある。頼むまでは結果の欄は無い
    await page.getByTestId('map-supplement-list-summary').click();
    await expect(page.getByTestId('map-supplement-promote').first()).toBeVisible();
    await expect(page.getByTestId('map-replaceable-result')).toHaveCount(0);

    // 補完点を対応点に格上げする（外せば同じ辺に補完点が戻るので「代わりがきく」の該当になる）
    await page.getByTestId('map-supplement-promote').first().click();
    await expect.poll(() => page.evaluate(() => (window as any).testDebug.gcps.value.length)).toBe(g.length + 1);
    const promotedNumber = g.length + 1;
    const documentState = () => page.evaluate(() => {
      const debug = (window as any).testDebug;
      return JSON.stringify({ gcps: debug.gcps.value, history: debug.historyDebug()?.length });
    });
    const before = await documentState();

    if (!(await page.getByTestId('map-replaceable-check-button').isVisible())) await page.getByTestId('map-supplement-list-summary').click();
    await page.getByTestId('map-replaceable-check-button').click();
    await expect(page.getByTestId('map-replaceable-close')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('map-replaceable-failed')).toHaveCount(0);
    const items = page.getByTestId('map-replaceable-item');
    await expect(items.filter({ hasText: `対応点 ${promotedNumber}（` })).toHaveCount(1);
    await shot(page, 'replaceable-result');
    // 知らせるだけ: 対応点も履歴も変わらない。下の帯の高さも変わらない（検査は帯の外）
    expect(await documentState()).toBe(before);
    expect(await bandHeight()).toBe(bandBefore);

    // 「選ぶ」で、両方の地図がその対応点へ寄る
    await page.evaluate(() => {
      const debug = (window as any).testDebug;
      debug.illstMapInfo().map.getView().setCenter([0, 0]);
      debug.mercMapInfo().map.getView().setCenter([0, 0]);
    });
    const row = items.filter({ hasText: `対応点 ${promotedNumber}（` });
    await row.getByTestId('map-replaceable-select').click();
    const centers = await page.evaluate((index) => {
      const debug = (window as any).testDebug;
      const illst = debug.illstMapInfo();
      const gcp = debug.gcps.value[index];
      return {
        illst: illst.map.getView().getCenter(), illstWant: illst.source.xy2SysCoord(gcp[0]),
        merc: debug.mercMapInfo().map.getView().getCenter(),
      };
    }, promotedNumber - 1);
    expect(Math.hypot(centers.illst[0] - centers.illstWant[0], centers.illst[1] - centers.illstWant[1])).toBeLessThan(1e-6);
    expect(Math.hypot(centers.merc[0], centers.merc[1])).toBeGreaterThan(1);
    await shot(page, 'replaceable-selected');
    expect(await documentState()).toBe(before);

    // 閉じると結果の欄が消える
    await page.getByTestId('map-replaceable-close').click();
    await expect(page.getByTestId('map-replaceable-result')).toHaveCount(0);
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true });
  }
});
