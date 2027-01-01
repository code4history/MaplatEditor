import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import proj4 from 'proj4';
import geographiclib from 'geographiclib-geodesic';
import { recommendTransformSetup, shouldRecommendCrsSwitch } from '@c4h/teiresias';
import {
  MapTransform,
  Transform,
  WorldFileSurface,
  createProj4ProjectionEngine,
  worldFileToCrs,
  type CrsObject,
} from '@maplat/transform';
import { boundingExtent } from 'ol/extent.js';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import {
  launch,
  openHash,
  PNG_B64,
  rewriteZipSlug,
  saveFolderOf,
  stubMessageBoxAutoOk,
} from './helpers/mapPackage';
import {
  CrsReprojectionError,
  lonLatToCrs,
  reprojectLayerCoords,
  validateRoundtrip,
} from '../../src/utils/crsProjection';

const { Geodesic } = geographiclib;
const projectRoot = path.resolve(import.meta.dirname, '../..');
const fixtureDir = path.join(projectRoot, 'tests', 'fixtures', 'j6-crs');
const gridPngPath = path.join(fixtureDir, 'assets', 'grid-256.png');
const projectionEngine = createProj4ProjectionEngine(proj4);

interface KnownPixelExpectation {
  pixel: [number, number];
  crsCoord: [number, number];
  mercatorCoord: [number, number];
  geoLonLat: [number, number];
}

interface J6Fixture {
  id: string;
  title: string;
  wh: [number, number];
  imageAsset: string;
  strictMode: 'strict' | 'loose';
  vertexMode: 'plain' | 'birdeye';
  inputMap: {
    crs: CrsObject;
    gcps: [[number, number], [number, number]][];
    edges: unknown[];
  };
  /** 副層つきの fixture だけが持つ。 */
  subMaps?: unknown[];
  estimation: {
    selectedId: string;
    crs: CrsObject;
    coreCompatible: boolean;
    score: number;
    rmsMeters: number;
    base3857Score: number;
    shouldRecommendCrsSwitch: boolean;
    recommendation: { setups: string[]; reason: string; score: number };
    rawWorldFile: Record<string, number>;
    worldFile: Record<string, number>;
    gcpsNew: { pixel: [number, number]; geo: [number, number] }[];
  };
  /** 「推奨のまま採用」が採る CRS と形（最良候補の `estimation` とは別に持つ）。 */
  autoAdoption: { crsChoice: 'best' | 'base3857'; selectedId: string; setup: 'A' | 'B' | 'C'; score: number };
  /** 手動の採用を試す fixture だけが持つ。 */
  manualAdoption?: { selectedId: string; setup: 'A' | 'B' | 'C' };
  /** `source` の側の採用先から作った期待値。 */
  expectedAdoption: {
    source: 'auto' | 'manual';
    selectedId: string;
    setup: 'A' | 'B' | 'C';
    persistedSetupOnReopen?: 'A' | 'B' | 'C';
    crs: CrsObject;
    tinEnabled?: boolean;
    requestedOuterTransform?: string;
    outerTransform?: string;
    fallbackReason?: string;
    boundaryTriangleFlips?: number;
    margin?: number;
    knownPixels: KnownPixelExpectation[];
  };
  editToFallback?: {
    gcpIndex: number;
    editedGeo: [number, number];
    expectedRequestedOuterTransform: string;
    expectedOuterTransform: string;
    expectedFallbackReason: string;
  };
}

async function loadFixture(name: string): Promise<J6Fixture> {
  const raw = await readFile(path.join(fixtureDir, name), 'utf8');
  return JSON.parse(raw) as J6Fixture;
}

function proj4StringOf(crs: CrsObject | undefined): string {
  if (!crs || crs.epsg === 3857) return 'EPSG:3857';
  if (crs.epsg === 4326) return 'EPSG:4326';
  if (crs.proj4) return crs.proj4;
  throw new Error(`Unsupported CRS: ${JSON.stringify(crs)}`);
}

async function seedFixtureMap(
  page: Page,
  saveFolder: string,
  fixture: J6Fixture,
  slugPrefix: string,
): Promise<{ uid: string; slug: string }> {
  const slug = `${slugPrefix}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const saveResult = await page.evaluate(async ({ fixtureData, mapSlug }) => {
    const r = await window.mapedit.save({
      slug: mapSlug,
      mapObject: {
        mapID: mapSlug,
        title: { ja: fixtureData.title },
        officialTitle: {},
        author: {},
        era: {},
        createdAt: {},
        contributor: {},
        mapper: {},
        attr: { ja: 'J6 Test Attribution' },
        dataAttr: {},
        description: {},
        license: 'PD',
        dataLicense: 'CC BY-SA',
        reference: '',
        url: '',
        lang: 'ja',
        imageExtension: 'png',
        width: fixtureData.wh[0],
        height: fixtureData.wh[1],
        gcps: fixtureData.inputMap.gcps,
        edges: fixtureData.inputMap.edges ?? [],
        sub_maps: fixtureData.subMaps ?? [],
        strictMode: fixtureData.strictMode,
        vertexMode: fixtureData.vertexMode,
        crs: fixtureData.inputMap.crs,
        status: 'New',
      },
      // 保存は tins の数だけ副層を書く。副層がある fixture は、まだ三角網の無い層として渡す（開くと作り直す）
      tins: (fixtureData.subMaps ?? []).length > 0 ? Array(1 + fixtureData.subMaps.length).fill('pending') : [],
    });
    if (!r || r.result !== 'Success') {
      throw new Error(`Failed to seed fixture ${fixtureData.id}: ${JSON.stringify(r)}`);
    }
    return { uid: r.uid as string, slug: mapSlug };
  }, { fixtureData: fixture, mapSlug: slug });

  const gridBytes = await readFile(gridPngPath);
  const tmbPngBytes = Buffer.from(PNG_B64, 'base64');
  const tmbsDir = path.join(saveFolder, 'tmbs');
  await mkdir(tmbsDir, { recursive: true });
  await writeFile(path.join(tmbsDir, `${saveResult.uid}.png`), gridBytes);
  await writeFile(path.join(tmbsDir, `${saveResult.uid}_512.webp`), tmbPngBytes);
  const tileDir = path.join(saveFolder, 'tiles', saveResult.uid, '0', '0');
  await mkdir(tileDir, { recursive: true });
  await writeFile(path.join(tileDir, '0.png'), gridBytes);
  return saveResult;
}

async function openMapInGcpsTab(page: Page, uid: string): Promise<void> {
  const onMapEdit = await page.evaluate(() => location.hash.startsWith("#/mapedit"));
  if (onMapEdit) {
    await openHash(page, "#/maplist");
    await expect(page.locator("[data-resource-import]")).toBeVisible({ timeout: 30_000 });
  }
  await openHash(page, `#/mapedit?uid=${uid}`);
  await expect.poll(
    () => page.evaluate(() => Boolean((window as any).testDebug?.historyDebug()?.length)),
    { timeout: 30_000 },
  ).toBe(true);
  await expect(page.getByTestId('map-tab-gcps')).toBeEnabled({ timeout: 30_000 });
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#mercMap')).toBeVisible({ timeout: 15_000 });
  await expect.poll(
    () => page.evaluate(() => {
      const m = (window as any).testDebug?.mercMapInfo?.().map;
      const size = m?.getSize?.();
      return Array.isArray(size) && size[0] > 0 && size[1] > 0;
    }),
    { timeout: 15_000 },
  ).toBe(true);
}

/** 「CRS を推定」は副機能選択の「CRS の推定」の行にある。行を選んでから押す */
async function selectCrsEstimationRow(page: Page): Promise<void> {
  await page.getByTestId('map-function-select').selectOption('crs');
  await expect(page.getByTestId('map-edit-estimate-crs')).toBeVisible();
}

async function clickEstimateCrs(page: Page): Promise<void> {
  await selectCrsEstimationRow(page);
  await page.getByTestId('map-edit-estimate-crs').click();
}

async function fitMercViewToCoords(
  page: Page,
  coords: [number, number][],
  padding: [number, number, number, number] = [40, 40, 40, 40],
): Promise<void> {
  const extent = boundingExtent(coords);
  await page.evaluate(async ({ targetExtent, padding }) => {
    const mercMap = (window as any).testDebug.mercMapInfo().map;
    mercMap.updateSize();
    const size = mercMap.getSize() as [number, number];
    const safePaddingScale = Math.min(
      1,
      size[0] * 0.8 / Math.max(1, padding[1] + padding[3]),
      size[1] * 0.8 / Math.max(1, padding[0] + padding[2]),
    );
    const safePadding = padding.map((value) => Math.floor(value * safePaddingScale)) as [number, number, number, number];
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      mercMap.once('rendercomplete', finish);
      mercMap.getView().fit(targetExtent, {
        size,
        padding: safePadding,
        duration: 0,
      });
      mercMap.renderSync();
      setTimeout(finish, 300);
    });
  }, { targetExtent: extent, padding });
}

async function waitForMercRasterReady(page: Page, mode: 'A' | 'B' | 'C'): Promise<{
  rasterSourceClass: string;
  rasterOpacity: number;
  vectorOpacity: number;
  vectorFeatures: number;
  tilesLoaded: number;
}> {
  await expect.poll(
    () => page.evaluate(() => {
      const mercMap = (window as any).testDebug?.mercMapInfo?.().map;
      const layer = mercMap?.getLayers?.().getArray?.().find((l: any) => l.get('name') === 'crsPreviewRaster');
      return Boolean(layer?.getSource?.());
    }),
    { timeout: 15_000 },
  ).toBe(true);

  if (mode !== 'A') {
    await expect.poll(
      () => page.evaluate(() => {
        const mercMap = (window as any).testDebug?.mercMapInfo?.().map;
        const vectorLayer = mercMap?.getLayers?.().getArray?.().find((l: any) => l.get('name') === 'crsPreviewVector');
        return vectorLayer?.getSource?.()?.getFeatures?.().length ?? 0;
      }),
      { timeout: 15_000 },
    ).toBeGreaterThan(0);
  }

  if (mode === 'A') {
    await expect.poll(
      () => page.evaluate(() => {
      const mercMap = (window as any).testDebug.mercMapInfo().map;
      const rasterLayer = mercMap.getLayers().getArray().find((l: any) => l.get('name') === 'crsPreviewRaster');
      const renderer = rasterLayer.getRenderer();
      const tiles = renderer?.renderedTiles ?? [];
      const states = tiles.map((tile: any) => tile.getState());
      return states.length > 0 && states.every((state: number) => [2, 3, 4].includes(state)) && states.includes(2);
      }),
      { timeout: 15_000, intervals: [100, 250, 500] },
    ).toBe(true);
  }

  return page.evaluate(async () => {
    const mercMap = (window as any).testDebug.mercMapInfo().map;
    const layers = mercMap.getLayers().getArray();
    const rasterLayer = layers.find((l: any) => l.get('name') === 'crsPreviewRaster');
    const vectorLayer = layers.find((l: any) => l.get('name') === 'crsPreviewVector');
    const source = rasterLayer.getSource();

    await new Promise<void>((resolve) => {
      const finish = () => resolve();
      mercMap.once('rendercomplete', () => requestAnimationFrame(() => requestAnimationFrame(finish)));
      mercMap.renderSync();
      setTimeout(finish, 250);
    });

    const renderer = rasterLayer.getRenderer();
    const tiles = renderer?.renderedTiles ?? [];

    return {
      rasterSourceClass: String(source?.constructor?.name ?? ''),
      rasterOpacity: Number(rasterLayer.getOpacity()),
      vectorOpacity: Number(vectorLayer.getOpacity()),
      vectorFeatures: Number(vectorLayer?.getSource?.()?.getFeatures?.().length ?? 0),
      tilesLoaded: tiles.filter((tile: any) => tile.getState() === 2).length,
    };
  });
}

async function sampleMercCanvasSignature(page: Page): Promise<{
  canvasCount: number;
  width: number;
  height: number;
  nonTransparentPixels: number;
  vividRasterPixels: number;
  alphaSum: number;
  rgbHash: number;
}> {
  return page.evaluate(() => {
    const container = document.getElementById('mercMap');
    if (!container) throw new Error('#mercMap not found');
    const canvases = Array.from(container.querySelectorAll('.ol-layers canvas')) as HTMLCanvasElement[];
    const rect = container.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const composite = document.createElement('canvas');
    composite.width = w;
    composite.height = h;
    const ctx = composite.getContext('2d');
    if (!ctx) throw new Error('2d context missing');

    for (const canvas of canvases) {
      if (canvas.width === 0 || canvas.height === 0) continue;
      const canvasAlpha = Number.parseFloat(getComputedStyle(canvas).opacity || '1');
      const parentAlpha = canvas.parentElement
        ? Number.parseFloat(getComputedStyle(canvas.parentElement).opacity || '1')
        : 1;
      const alpha = (Number.isFinite(canvasAlpha) ? canvasAlpha : 1)
        * (Number.isFinite(parentAlpha) ? parentAlpha : 1);
      if (alpha <= 0) continue;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.drawImage(canvas, 0, 0, w, h);
      ctx.restore();
    }

    const data = ctx.getImageData(0, 0, w, h).data;
    let nonTransparentPixels = 0;
    let vividRasterPixels = 0;
    let alphaSum = 0;
    let rgbHash = 0;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a > 0) {
        nonTransparentPixels += 1;
        alphaSum += a;
        // Checkerboard reds/greens/ambers in grid-256.png stand apart from vector blue (#0d6efd) & crimson (#dc3545)
        if ((g > b + 20 && g > 80) || (r > 180 && g > 130 && b < 110)) {
          vividRasterPixels += 1;
        }
        rgbHash = (rgbHash * 31 + r * 3 + g * 5 + b * 7 + a) >>> 0;
      }
    }

    return {
      canvasCount: canvases.length,
      width: w,
      height: h,
      nonTransparentPixels,
      vividRasterPixels,
      alphaSum,
      rgbHash,
    };
  });
}

async function waitForStableMercCanvasSignature(page: Page): Promise<Awaited<ReturnType<typeof sampleMercCanvasSignature>>> {
  let previous = '';
  let stableSince = 0;
  let latest: Awaited<ReturnType<typeof sampleMercCanvasSignature>> | undefined;
  await expect.poll(async () => {
    latest = await sampleMercCanvasSignature(page);
    const current = JSON.stringify(latest);
    const now = Date.now();
    stableSince = current === previous ? stableSince || now : 0;
    previous = current;
    return stableSince > 0 && now - stableSince >= 1_000;
  }, { timeout: 15_000, intervals: [150, 250, 400] }).toBe(true);
  return latest!;
}

async function verifySavedKnownPixels(stored: any, fixture: J6Fixture): Promise<void> {
  const crs = stored.crs as CrsObject;
  expect(crs.epsg).toBe(fixture.expectedAdoption.crs.epsg);
  const crsProj = proj4StringOf(crs);
  if (fixture.expectedAdoption.setup === 'A') {
    expect(stored.tinEnabled).toBe(false);
    const surface = new WorldFileSurface({
      crs,
      worldFile: stored.worldFile,
      wh: fixture.wh,
      projectionEngine,
    });
    for (const kp of fixture.expectedAdoption.knownPixels) {
      const crsPt = worldFileToCrs(stored.worldFile, kp.pixel);
      const mercPt = surface.transform(kp.pixel, false) as [number, number];
      expect(Math.hypot(crsPt[0] - kp.crsCoord[0], crsPt[1] - kp.crsCoord[1])).toBeLessThan(1e-4);
      expect(Math.hypot(mercPt[0] - kp.mercatorCoord[0], mercPt[1] - kp.mercatorCoord[1])).toBeLessThan(1e-3);
      const geo = proj4('EPSG:3857', 'EPSG:4326', mercPt);
      expect(Math.abs(geo[0] - kp.geoLonLat[0])).toBeLessThan(1e-7);
      expect(Math.abs(geo[1] - kp.geoLonLat[1])).toBeLessThan(1e-7);
    }
    return;
  }

  expect(stored.compiled).toBeTruthy();
  const mapTransform = new MapTransform();
  await mapTransform.setLayeredMapData({
    main: {
      kind: 'tin',
      compiled: stored.compiled,
      crs,
      projectionEngine,
    },
    subMaps: [],
  });
  const localTransform = new Transform();
  localTransform.setCompiled(stored.compiled);
  for (const kp of fixture.expectedAdoption.knownPixels) {
    const crsPt = localTransform.transform(kp.pixel, false) as [number, number];
    const mercRes = mapTransform.xy2MercWithLayer(kp.pixel);
    expect(Array.isArray(mercRes)).toBe(true);
    const mercPt = mercRes![1] as [number, number];
    expect(Math.hypot(crsPt[0] - kp.crsCoord[0], crsPt[1] - kp.crsCoord[1])).toBeLessThan(1e-4);
    expect(Math.hypot(mercPt[0] - kp.mercatorCoord[0], mercPt[1] - kp.mercatorCoord[1])).toBeLessThan(1e-3);
    const geo = proj4(crsProj, 'EPSG:4326', crsPt);
    expect(Math.abs(geo[0] - kp.geoLonLat[0])).toBeLessThan(1e-7);
    expect(Math.abs(geo[1] - kp.geoLonLat[1])).toBeLessThan(1e-7);
  }
}

/** 「推奨のまま採用」の横に、採用の処理へ渡る CRS と変換の形が出ていること。 */
async function expectRecommendedTarget(page: Page, fixture: J6Fixture): Promise<void> {
  const target = page.getByTestId('crs-adopt-recommended-target');
  await expect(target).toContainText(fixture.autoAdoption.selectedId);
  const setupLabel = { A: 'CRS', B: '三角網＋大域外挿', C: '三角網＋扇形外挿' }[fixture.autoAdoption.setup];
  await expect(target).toContainText(`変換の形：${setupLabel}`);
}

/** 通知が操作帯・画面・祖先の overflow に切られず、本文の 1 行分以上を表示すること。 */
async function expectAdoptionFeedbackFullyVisible(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const feedback = document.querySelector('[data-testid="crs-adoption-feedback-local"]') as HTMLElement | null;
    const diagnostic = feedback?.querySelector('.editor-diagnostic') as HTMLElement | null;
    if (!feedback || !diagnostic) return null;
    const r = diagnostic.getBoundingClientRect();
    const style = getComputedStyle(diagnostic);
    const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.2;
    let visible = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    for (let ancestor = diagnostic.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const css = getComputedStyle(ancestor);
      const clipsX = ['hidden', 'clip', 'auto', 'scroll'].includes(css.overflowX);
      const clipsY = ['hidden', 'clip', 'auto', 'scroll'].includes(css.overflowY);
      if (!clipsX && !clipsY) continue;
      const a = ancestor.getBoundingClientRect();
      if (clipsX) { visible.left = Math.max(visible.left, a.left); visible.right = Math.min(visible.right, a.right); }
      if (clipsY) { visible.top = Math.max(visible.top, a.top); visible.bottom = Math.min(visible.bottom, a.bottom); }
    }
    return {
      fullyVisible: r.left >= visible.left && r.right <= visible.right
        && r.top >= visible.top && r.bottom <= visible.bottom,
      height: r.height, lineHeight,
      scrollHeight: diagnostic.scrollHeight, clientHeight: diagnostic.clientHeight,
    };
  });
  expect(metrics).not.toBeNull();
  expect(metrics!.fullyVisible, JSON.stringify(metrics)).toBe(true);
  expect(metrics!.height).toBeGreaterThanOrEqual(metrics!.lineHeight);
  expect(metrics!.clientHeight).toBeGreaterThanOrEqual(metrics!.lineHeight);
  expect(metrics!.scrollHeight).toBeLessThanOrEqual(metrics!.clientHeight);
}

/** 失敗後の採用ボタンがスクロールせず、祖先の overflow を含めて全体表示されること。 */
async function expectAdoptionButtonsFullyVisible(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const actions = document.querySelector('[data-testid="crs-panel-actions"]') as HTMLElement | null;
    if (!actions) return null;
    const buttons = ['crs-adopt-recommended', 'crs-adopt-button'].map((testId) => {
      const element = document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
      if (!element) return { testId, visible: false };
      const r = element.getBoundingClientRect();
      let visible = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const css = getComputedStyle(ancestor);
        const clipsX = ['hidden', 'clip', 'auto', 'scroll'].includes(css.overflowX);
        const clipsY = ['hidden', 'clip', 'auto', 'scroll'].includes(css.overflowY);
        if (!clipsX && !clipsY) continue;
        const a = ancestor.getBoundingClientRect();
        if (clipsX) { visible.left = Math.max(visible.left, a.left); visible.right = Math.min(visible.right, a.right); }
        if (clipsY) { visible.top = Math.max(visible.top, a.top); visible.bottom = Math.min(visible.bottom, a.bottom); }
      }
      return {
        testId,
        visible: r.width > 0 && r.height > 0 && r.left >= visible.left && r.right <= visible.right
          && r.top >= visible.top && r.bottom <= visible.bottom,
      };
    });
    return { scrollTop: actions.scrollTop, buttons };
  });
  expect(metrics).not.toBeNull();
  expect(metrics!.scrollTop).toBe(0);
  expect(metrics!.buttons).toEqual([
    { testId: 'crs-adopt-recommended', visible: true },
    { testId: 'crs-adopt-button', visible: true },
  ]);
}

async function setRangeValue(slider: Locator, value: number): Promise<void> {
  await slider.evaluate((el, val) => {
    const input = el as HTMLInputElement;
    input.value = String(val);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function dragMercGcpMarker(
  page: Page,
  gcpIndex: number,
  targetMerc: [number, number],
  /** 掴んで動かした後、離す前に呼ぶ（操作の途中に別の処理を始める試験用） */
  beforeRelease?: () => Promise<void>,
): Promise<void> {
  const coords = await page.evaluate((idx) => {
    const mercMap = (window as any).testDebug.mercMapInfo().map;
    const markerSource = mercMap.getSource?.('marker');
    const feat = markerSource?.getFeatures()?.find((f: any) => Number(f.get('gcpIndex')) === idx);
    if (!feat) throw new Error(`GCP marker ${idx} not found on mercMap`);
    const origMerc = feat.getGeometry().getCoordinates() as [number, number];
    return origMerc;
  }, gcpIndex);

  // 右・下の地図オーバーレイボタン（map-overlay-tools / attribution）と重ならないよう内側に余白を取る
  await fitMercViewToCoords(page, [coords, targetMerc], [80, 140, 100, 80]);

  const points = await page.evaluate(({ orig, target }) => {
    const mercMap = (window as any).testDebug.mercMapInfo().map;
    const rect = document.getElementById('mercMap')!.getBoundingClientRect();
    const fromPx = mercMap.getPixelFromCoordinate(orig);
    const toPx = mercMap.getPixelFromCoordinate(target);
    return {
      fromX: rect.left + fromPx[0],
      fromY: rect.top + fromPx[1] - 10,
      toX: rect.left + toPx[0],
      toY: rect.top + toPx[1] - 10,
      mapRect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
    };
  }, { orig: coords, target: targetMerc });

  expect(points.fromX).toBeGreaterThanOrEqual(points.mapRect.left);
  expect(points.fromX).toBeLessThanOrEqual(points.mapRect.right);
  expect(points.fromY).toBeGreaterThanOrEqual(points.mapRect.top);
  expect(points.fromY).toBeLessThanOrEqual(points.mapRect.bottom);
  expect(points.toX).toBeGreaterThanOrEqual(points.mapRect.left);
  expect(points.toX).toBeLessThanOrEqual(points.mapRect.right);
  expect(points.toY).toBeGreaterThanOrEqual(points.mapRect.top);
  expect(points.toY).toBeLessThanOrEqual(points.mapRect.bottom);

  await page.mouse.move(points.fromX, points.fromY);
  await page.mouse.down();
  await page.mouse.move(points.toX, points.toY, { steps: 6 });
  await beforeRelease?.();
  await page.mouse.up();
}

test.describe('J6-T5b CRS 推定・比較オーバーレイ・固定 fixture・E2E', () => {
  test('1. 閾値境界（GCP 数 UI 制御・Teiresias 判定・比較切替・Karney 1.0m 往復）', async () => {
    test.setTimeout(180_000);

    // 1a. Teiresias recommendTransformSetup 閾値 [lo, hi)
    const boundaries: Array<{
      score: number;
      reason: string;
      setups: string[];
    }> = [
      { score: 0, reason: 'clear', setups: ['worldFileOnly'] },
      { score: 0.002999, reason: 'clear', setups: ['worldFileOnly'] },
      { score: 0.003, reason: 'borderline', setups: ['worldFileOnly', 'tinGlobal'] },
      { score: 0.007999, reason: 'borderline', setups: ['tinGlobal', 'worldFileOnly'] },
      { score: 0.008, reason: 'clear', setups: ['tinGlobal'] },
      { score: 0.029999, reason: 'clear', setups: ['tinGlobal'] },
      { score: 0.030, reason: 'borderline', setups: ['tinGlobal', 'tinFan'] },
      { score: 0.039999, reason: 'borderline', setups: ['tinFan', 'tinGlobal'] },
      { score: 0.040, reason: 'clear', setups: ['tinFan'] },
      { score: 0.1, reason: 'clear', setups: ['tinFan'] },
    ];
    for (const b of boundaries) {
      const rec = recommendTransformSetup({ status: 'ok', selected: { score: b.score, qualityGate: 'adoptable' } } as any);
      expect(rec.reason, `score=${b.score}`).toBe(b.reason);
      expect(rec.setups, `score=${b.score}`).toEqual(b.setups);
    }

    // 1b. shouldRecommendCrsSwitch 境界 (0.95 vs 0.951)
    expect(shouldRecommendCrsSwitch(0.95, 1.0)).toBe(true);
    expect(shouldRecommendCrsSwitch(0.951, 1.0)).toBe(false);
    expect(shouldRecommendCrsSwitch(0.0095, 0.01)).toBe(true);
    expect(shouldRecommendCrsSwitch(0.00951, 0.01)).toBe(false);

    // 1c. Karney 往復ゲート境界 (<= 1.0m 許可 / 1.01m 拒否 + reprojectLayerCoords 拒否)
    const planeVi: CrsObject = {
      epsg: 6674,
      authority: 'EPSG',
      code: '6674',
      proj4: '+proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs',
    };
    const origin: [number, number] = [135.75, 34.93];
    const atOneMeter = Geodesic.WGS84.Direct(origin[1], origin[0], 90, 0.999);
    const overOneMeter = Geodesic.WGS84.Direct(origin[1], origin[0], 90, 1.01);
    const projectedOk = lonLatToCrs([atOneMeter.lon2!, atOneMeter.lat2!], planeVi);
    const projectedOver = lonLatToCrs([overOneMeter.lon2!, overOneMeter.lat2!], planeVi);
    expect(projectedOk).not.toBe(false);
    expect(projectedOver).not.toBe(false);
    const distOk = validateRoundtrip(origin, projectedOk as [number, number], planeVi, { kind: 'gcp', index: 0 });
    expect(distOk).toBeLessThanOrEqual(1.0);
    expect(() => validateRoundtrip(origin, projectedOver as [number, number], planeVi, { kind: 'gcp', index: 0 }))
      .toThrow(CrsReprojectionError);
    // reprojectLayerCoords も近似式で帯域を外れた点で roundtrip_exceeded を返すこと
    const approxTm: CrsObject = {
      authority: 'TEST',
      code: 'APPROX_TM',
      proj4: '+proj=tmerc +lat_0=36 +lon_0=136 +approx +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs',
    };
    expect(() => reprojectLayerCoords([[[0, 0], [155, 35]]], [], { epsg: 4326 }, approxTm))
      .toThrow(CrsReprojectionError);

    // 1d. Live UI 2 GCP vs 3 GCP 制御
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-t5-gate-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixtureA = await loadFixture('fixture-a.json');
      const saveFolder = await saveFolderOf(page);
      const seeded = await seedFixtureMap(page, saveFolder, {
        ...fixtureA,
        inputMap: { ...fixtureA.inputMap, gcps: fixtureA.inputMap.gcps.slice(0, 2) },
      }, 'j6-gate');

      await openMapInGcpsTab(page, seeded.uid);
      await selectCrsEstimationRow(page);
      const estimateBtn = page.getByTestId('map-edit-estimate-crs');
      const helpBtn = page.getByTestId('map-edit-estimate-crs-help');
      await expect(estimateBtn).toBeDisabled();
      await expect(helpBtn).toBeVisible();

      // 3 点目を追加すると押下可能になりヘルプが消える
      await page.evaluate((thirdGcp) => {
        const debug = (window as any).testDebug;
        debug.gcps.value.push(thirdGcp);
      }, fixtureA.inputMap.gcps[2]);

      await expect(estimateBtn).toBeEnabled({ timeout: 10_000 });
      await expect(helpBtn).toBeHidden();
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('GCP が千点を超える地図でも、推定・採用・保存まで通る', async () => {
    test.setTimeout(240_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-many-gcps-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = await loadFixture('fixture-a.json');
      // 決まった乱数で、格子からずらした 36×36 = 1,296 点を作る（3857・ずれは地図の幅の 1% ほど）
      let seed = 20270101;
      const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
      const side = 36;
      const [width, height] = fixture.wh;
      const gcps = Array.from({ length: side * side }, (_, i) => {
        const x = ((i % side) + 0.5 + random() * 0.3) * width / side;
        const y = (Math.floor(i / side) + 0.5 + random() * 0.3) * height / side;
        return [[x, y], [
          15_100_000 + 10 * x + 25 * Math.sin(y / height * 6),
          4_160_000 - 10 * y + 25 * Math.sin(x / width * 6),
        ]] as [[number, number], [number, number]];
      });
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), {
        // CRS の鍵が無い、従来の地図として始める
        ...fixture, inputMap: { crs: undefined as unknown as CrsObject, gcps, edges: [] },
      }, 'j6-many-gcps');

      // 点が多いと、GPU の無い環境では最初の描画に時間がかかる
      page.setDefaultTimeout(90_000);
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-verdict')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('crs-panel-failure')).toHaveCount(0);

      await page.getByTestId('crs-adopt-recommended').click();
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 60_000 });
      await expect(page.locator('.crs-estimation-panel__feedback--failure')).toHaveCount(0);
      await page.getByTestId('editor-save').click();
      await expect(page.getByTestId('editor-save-state')).toHaveText('保存済み', { timeout: 60_000 });

      const stored = await page.evaluate((uid) => window.mapedit.request(uid), seeded.uid) as any;
      const savedMap = Array.isArray(stored) ? stored[0] : stored;
      expect(savedMap.gcps).toHaveLength(gcps.length);
      expect(savedMap.crs).toBeTruthy();
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('従来の方式の地図は、開いて最初に GCP を編集したときだけ移行を勧める', async () => {
    test.setTimeout(180_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-legacy-migrate-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      // 確認の窓の答えを決め、出た文を控える（1 = 従来の方式のまま・0 = 新しい方式に移行）
      const answer = (response: number) => evalMain(app, ({ dialog }, value) => {
        const shown: string[] = [];
        (globalThis as any).__legacyAsked = shown;
        dialog.showMessageBox = (async (...args: any[]) => {
          const { message } = args[args.length - 1];
          shown.push(message);
          // ほかの確認（保存など）には、いつも先頭のボタンで答える
          return { response: message.includes('従来型（V2）') ? value : 0, checkboxChecked: false };
        }) as typeof dialog.showMessageBox;
      }, response);
      const asked = () => evalMain(app, () => ((globalThis as any).__legacyAsked as string[])
        .filter((message) => message.includes('従来型（V2）')).length);
      const intent = () => page.evaluate(() => (window as any).testDebug.layerTransformIntents.value.main);
      const fixture = await loadFixture('fixture-a.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), {
        ...fixture, inputMap: { ...fixture.inputMap, crs: undefined as unknown as CrsObject },
      }, 'j6-legacy-migrate');
      const merc = fixture.expectedAdoption.knownPixels[0].mercatorCoord;
      const save = async () => {
        await page.getByTestId('editor-save').click();
        await expect(page.getByTestId('editor-save-state')).toHaveText('保存済み', { timeout: 60_000 });
      };

      await answer(1);
      await openMapInGcpsTab(page, seeded.uid);
      expect(await intent()).toEqual({ setup: 'legacyV2' });
      expect(await asked(), '開いただけでは聞かない').toBe(0);
      await dragMercGcpMarker(page, 0, [merc[0] + 50, merc[1] + 20]);
      await expect.poll(asked).toBe(1);
      await save();
      await dragMercGcpMarker(page, 0, [merc[0] + 80, merc[1] + 30]);
      await save();
      expect(await asked(), '開いている間は、保存の後も聞かない').toBe(1);
      expect(await intent(), '従来の方式のまま').toEqual({ setup: 'legacyV2' });

      await answer(0);
      await openMapInGcpsTab(page, seeded.uid);
      await dragMercGcpMarker(page, 0, [merc[0] + 110, merc[1] + 40]);
      await expect.poll(asked, '開き直すと、また聞く').toBe(1);
      await expect.poll(intent).toEqual({ setup: 'C', crs: { epsg: 3857 } });
      await page.getByTestId('editor-undo').click();
      await expect.poll(intent, '1 回の元に戻すで従来の方式に戻る').toEqual({ setup: 'legacyV2' });
      await page.getByTestId('editor-redo').click();
      await expect.poll(intent).toEqual({ setup: 'C', crs: { epsg: 3857 } });
      await save();
      const stored = await page.evaluate((uid) => window.mapedit.request(uid), seeded.uid) as any;
      const savedMap = Array.isArray(stored) ? stored[0] : stored;
      expect(savedMap.crs).toEqual({ epsg: 3857 });

      // 新規の地図は、はじめから新しい方式
      // 一覧を経て画面を作り直す（地図を開いたまま移ると、前の地図の画面が残る）
      await openHash(page, '#/maplist');
      await expect(page.locator('[data-resource-import]')).toBeVisible({ timeout: 30_000 });
      await openHash(page, '#/mapedit');
      await expect.poll(() => page.evaluate(() => {
        const { mapID, crs, status } = (window as any).testDebug.mapData.value;
        return { mapID, crs, status };
      }), { timeout: 30_000 }).toEqual({ mapID: '', crs: { epsg: 3857 }, status: 'New' });
      expect(await intent()).toEqual({ setup: 'C', crs: { epsg: 3857 } });
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('保存と重なって「移行」と答えても、捨てずに保存の後で移す', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-legacy-save-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      // 移行の窓の答えを、試験が合図するまで待たせる
      await evalMain(app, ({ dialog }) => {
        dialog.showMessageBox = (async (...args: any[]) => {
          if (args[args.length - 1].message.includes('従来型（V2）')) {
            await new Promise<void>((resolve) => { (globalThis as any).__answerMigration = resolve; });
          }
          return { response: 0, checkboxChecked: false };
        }) as typeof dialog.showMessageBox;
      });
      const fixture = await loadFixture('fixture-a.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), {
        ...fixture, inputMap: { ...fixture.inputMap, crs: undefined as unknown as CrsObject },
      }, 'j6-legacy-save');
      const merc = fixture.expectedAdoption.knownPixels[0].mercatorCoord;
      await openMapInGcpsTab(page, seeded.uid);
      await dragMercGcpMarker(page, 0, [merc[0] + 50, merc[1] + 20]);
      await expect.poll(() => evalMain(app, () => Boolean((globalThis as any).__answerMigration))).toBe(true);
      await page.getByTestId('editor-save').click();
      await evalMain(app, () => { (globalThis as any).__answerMigration(); });
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.layerTransformIntents.value.main), { timeout: 30_000 })
        .toEqual({ setup: 'C', crs: { epsg: 3857 } });
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('移行を勧める窓の答えを待つ間に元に戻したら、移さず、やり直しも残す', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-legacy-undo-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await evalMain(app, ({ dialog }) => {
        (globalThis as any).__legacyAsked = 0;
        dialog.showMessageBox = (async (...args: any[]) => {
          if (args[args.length - 1].message.includes('従来型（V2）')) {
            (globalThis as any).__legacyAsked += 1;
            await new Promise<void>((resolve) => { (globalThis as any).__answerMigration = resolve; });
          }
          return { response: 0, checkboxChecked: false };
        }) as typeof dialog.showMessageBox;
      });
      const asked = () => evalMain(app, () => (globalThis as any).__legacyAsked as number);
      const answer = () => evalMain(app, () => { (globalThis as any).__answerMigration(); });
      const intent = () => page.evaluate(() => (window as any).testDebug.layerTransformIntents.value.main);
      const first = () => page.evaluate(() => JSON.stringify((window as any).testDebug.gcps.value[0]));
      const fixture = await loadFixture('fixture-a.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), {
        ...fixture, inputMap: { ...fixture.inputMap, crs: undefined as unknown as CrsObject },
      }, 'j6-legacy-undo');
      const merc = fixture.expectedAdoption.knownPixels[0].mercatorCoord;
      await openMapInGcpsTab(page, seeded.uid);
      const before = await first();
      await dragMercGcpMarker(page, 0, [merc[0] + 50, merc[1] + 20]);
      await expect.poll(asked).toBe(1);
      const moved = await first();
      expect(moved).not.toBe(before);
      await page.getByTestId('editor-undo').click();
      await expect.poll(first).toBe(before);
      await answer();
      await page.waitForTimeout(500);
      expect(await intent(), '取り消した編集をきっかけに移さない').toEqual({ setup: 'legacyV2' });
      await page.getByTestId('editor-redo').click();
      await expect.poll(first, '取り消した編集は、やり直せる').toBe(moved);

      // 次の編集で、もう一度聞いて移す（元に戻した後の編集でも聞く）
      await page.getByTestId('editor-undo').click();
      await expect.poll(first).toBe(before);
      await dragMercGcpMarker(page, 0, [merc[0] + 80, merc[1] + 40]);
      await expect.poll(asked).toBe(2);
      await answer();
      await expect.poll(intent, { timeout: 30_000 }).toEqual({ setup: 'C', crs: { epsg: 3857 } });
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('推定後に GCP が変わると採用を止め、再推定で解除する', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-t5-stale-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = await loadFixture('fixture-a.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-stale');
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });

      const merc = fixture.expectedAdoption.knownPixels[0].mercatorCoord;
      await dragMercGcpMarker(page, 0, [merc[0] + 5_000, merc[1] + 2_000]);
      await expect(page.getByTestId('crs-panel-stale')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-recommended')).toBeDisabled();
      await expect(page.getByTestId('crs-adopt-button')).toBeDisabled();
      await expect(page.getByTestId('crs-adoption-disabled-reason')).toBeVisible();
      const disabledReasonWithinActions = await page.evaluate(() => {
        const reason = document.querySelector('[data-testid="crs-adoption-disabled-reason"]')?.getBoundingClientRect();
        const actions = document.querySelector('[data-testid="crs-panel-actions"]')?.getBoundingClientRect();
        return !!reason && !!actions && reason.top >= actions.top && reason.bottom <= actions.bottom;
      });
      expect(disabledReasonWithinActions).toBe(true);
      await expect(page.getByTestId('crs-panel-comparison')).toBeHidden();
      await expect(page.getByTestId('crs-panel-stale')).toContainText('GCP などが変わったため');

      await page.getByTestId('editor-undo').click();
      await expect(page.getByTestId('crs-panel-stale')).toBeVisible();
      await expect(page.getByTestId('crs-adoption-disabled-reason')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-recommended')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-recommended')).toBeDisabled();
      await page.getByTestId('crs-stale-reestimate').click();
      await expect(page.getByTestId('crs-panel-stale')).toBeHidden({ timeout: 30_000 });
      await expect(page.getByTestId('crs-adoption-disabled-reason')).toBeHidden();
      await expect(page.getByTestId('crs-adopt-recommended')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-button')).toBeEnabled();
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('採用後に GCP を動かすと採用通知が消え、stale の理由が GCP 変更になる', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-adoption-gcp-edit-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = await loadFixture('fixture-a.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-adoption-gcp-edit');
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('crs-adopt-recommended').click();
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('crs-panel-stale')).toContainText('採用したので');

      const merc = fixture.expectedAdoption.knownPixels[0].mercatorCoord;
      await dragMercGcpMarker(page, 0, [merc[0] + 5_000, merc[1] + 2_000]);
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeHidden({ timeout: 15_000 });
      await expect(page.getByTestId('map-crs-diagnostics')).not.toContainText('採用しました');
      await expect(page.getByTestId('crs-panel-stale')).toContainText('GCP などが変わったため');
      await expect(page.getByTestId('crs-panel-stale')).not.toContainText('採用したので');
      await expect(page.getByTestId('crs-adoption-disabled-reason')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-recommended')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-recommended')).toBeDisabled();
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('候補 2 行目の選択が IPC を通って反映される', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-t5-candidate-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = await loadFixture('fixture-a.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-candidate');
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });

      const candidateRows = page.locator('[data-testid^="crs-panel-candidate-row-"]');
      expect(await candidateRows.count()).toBeGreaterThan(1);
      const secondCandidate = candidateRows.nth(1);
      await secondCandidate.click();
      await expect(secondCandidate).toHaveClass(/table-primary/, { timeout: 30_000 });
      await expect(page.getByTestId('crs-adopt-recommended-target')).toContainText('「推奨のまま採用」で入るもの：');
      await expect(page.getByTestId('crs-adopt-manual-target')).toContainText('「この変換の形を採用」で入るもの：');
      await expect(page.getByTestId('crs-candidate-error')).toBeHidden();
      const firstCandidate = candidateRows.first();
      await firstCandidate.click();
      await secondCandidate.focus();
      await page.keyboard.press('Enter');
      await expect(secondCandidate).toHaveClass(/table-primary/);
      await firstCandidate.click();
      await secondCandidate.focus();
      await page.keyboard.press('Space');
      await expect(secondCandidate).toHaveClass(/table-primary/);

      // 再推定で単体候補のキャッシュを空にしてから handler を外し、IPC 失敗が行のそばに出ることを確かめる。
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      await evalMain(app, ({ ipcMain }) => ipcMain.removeHandler('crs:estimateCandidate'));
      await candidateRows.nth(1).click();
      await expect(page.getByTestId('crs-candidate-error')).toBeVisible();
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('CRS の採用に失敗しても対象と操作ボタンを残し、理由を操作帯に表示する', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-adoption-failure-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = await loadFixture('fixture-b.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-adoption-failure');
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });

      await page.evaluate(async () => (window as any).testDebug.adoptCrsEstimation({
        selected: { coreCompatible: false }, setup: 'B',
      }));
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('crs-adoption-feedback-local')).toContainText('ビューアが未対応の CRS 定義のため採用できません');
      await expect(page.getByTestId('crs-adopt-recommended')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-button')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-recommended-target')).toBeHidden();
      await expectAdoptionButtonsFullyVisible(page);
      await expectAdoptionFeedbackFullyVisible(page);
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('de 1024×768: 採用失敗後も操作帯を送らずに両ボタンが見える', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-adoption-failure-de-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      await page.evaluate(() => window.settings.set('lang', 'de'));
      await evalMain(app, ({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setContentSize(1024, 768);
      });
      await page.reload();
      await page.waitForLoadState('domcontentloaded');
      const fixture = await loadFixture('fixture-b.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-adoption-failure-de');
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });

      await page.evaluate(async () => (window as any).testDebug.adoptCrsEstimation({
        selected: { coreCompatible: false }, setup: 'B',
      }));
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('crs-adoption-feedback-local')).toContainText('Kann nicht übernommen werden');
      await expect(page.getByTestId('crs-adopt-recommended')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-button')).toBeVisible();
      await expectAdoptionButtonsFullyVisible(page);
      await expectAdoptionFeedbackFullyVisible(page);
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('窓の最小（1000×640）: 採用失敗後も操作帯を送らずに両ボタンが見える（帯に高さの上限を付けると切れる）', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-adoption-failure-min-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      await page.evaluate(() => window.settings.set('lang', 'ja'));
      await evalMain(app, ({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setContentSize(1000, 640);
      });
      await page.reload();
      await page.waitForLoadState('domcontentloaded');
      const fixture = await loadFixture('fixture-b.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-adoption-failure-min');
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });

      await page.evaluate(async () => (window as any).testDebug.adoptCrsEstimation({
        selected: { coreCompatible: false }, setup: 'B',
      }));
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('crs-adoption-feedback-local')).toContainText('ビューアが未対応の CRS 定義のため採用できません');
      await expect(page.getByTestId('crs-adopt-recommended')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-button')).toBeVisible();
      await expectAdoptionButtonsFullyVisible(page);
      await expectAdoptionFeedbackFullyVisible(page);
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('CRS 採用の知らせは採用の Undo で隠れ、Redo で戻る', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-adoption-undo-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = await loadFixture('fixture-a.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-adoption-undo');
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('crs-adopt-recommended').click();
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('crs-panel-stale')).toContainText('採用したので');
      const mode = page.getByTestId('map-viewpoint-mode');
      const adoptedMode = await mode.inputValue();
      await mode.selectOption(adoptedMode === 'grid' ? 'constant' : 'grid');
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('editor-undo').click();
      await expect(mode).toHaveValue(adoptedMode);
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('editor-undo').click();
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeHidden({ timeout: 30_000 });
      await expect(page.getByTestId('map-crs-diagnostics')).toBeHidden();
      await page.getByTestId('editor-redo').click();
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('crs-panel-stale')).toContainText('採用したので');
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('Fixture B: 採用後の Undo で知らせを隠し、Redo で戻す', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-adoption-undo-b-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      await evalMain(app, ({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setContentSize(1280, 800);
      });
      const fixture = await loadFixture('fixture-b.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-adoption-undo-b');
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      const adoptionButtons = await page.evaluate(() => {
        const panel = document.querySelector('.crs-estimation-panel');
        const scroll = panel?.querySelector('.crs-estimation-panel__scroll');
        if (!scroll) return null;
        const visibleRect = scroll.getBoundingClientRect();
        return ['crs-adopt-recommended', 'crs-adopt-button'].map((testId) => {
          const button = document.querySelector(`[data-testid="${testId}"]`);
          if (!button) return { testId, visible: false };
          const rect = button.getBoundingClientRect();
          return {
            testId,
            visible: rect.width > 0 && rect.height > 0
              && rect.left >= visibleRect.left && rect.right <= visibleRect.right
              && rect.top >= visibleRect.top && rect.bottom <= visibleRect.bottom
              && rect.left >= 0 && rect.right <= window.innerWidth
              && rect.top >= 0 && rect.bottom <= window.innerHeight,
          };
        });
      });
      expect(adoptionButtons).toEqual([
        { testId: 'crs-adopt-recommended', visible: true },
        { testId: 'crs-adopt-button', visible: true },
      ]);
      const scrollReachability = await page.evaluate(() => {
        const content = document.querySelector('.crs-estimation-panel__content-scroll') as HTMLElement | null;
        const comparison = document.querySelector('[data-testid="crs-panel-comparison"]') as HTMLElement | null;
        const residualTable = document.querySelector('[data-testid="crs-panel-residual-table"]') as HTMLElement | null;
        if (!content || !comparison || !residualTable) return null;
        const inside = (element: HTMLElement) => {
          const region = content.getBoundingClientRect();
          const rect = element.getBoundingClientRect();
          return rect.top >= region.top && rect.bottom <= region.bottom;
        };
        content.scrollTop = 0;
        const comparisonReachable = inside(comparison);
        content.scrollTop = content.scrollHeight;
        const tableReachable = inside(residualTable);
        content.scrollTop = 0;
        return { scrollable: content.scrollHeight > content.clientHeight, comparisonReachable, tableReachable };
      });
      expect(scrollReachability).toEqual({ scrollable: true, comparisonReachable: true, tableReachable: true });
      await page.getByTestId('crs-adopt-recommended').click();
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
      await expectAdoptionFeedbackFullyVisible(page);
      await expect(page.getByTestId('crs-adoption-disabled-reason')).toBeHidden();
      await expect(page.getByTestId('crs-adopt-recommended')).toBeHidden();
      await expect(page.getByTestId('crs-adopt-button')).toBeHidden();
      await expect(page.getByTestId('crs-panel-stale')).toContainText('採用したので');
      await expect(page.getByTestId('map-crs-diagnostics')).toContainText('EPSG:3021');
      const outerRowScrollTop = await page.evaluate(() => {
        const panel = document.querySelector('.crs-estimation-panel');
        return panel?.parentElement?.parentElement?.scrollTop ?? null;
      });
      expect(outerRowScrollTop).toBe(0);

      await page.getByTestId('editor-undo').click();
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeHidden({ timeout: 30_000 });
      await expect(page.getByTestId('map-crs-diagnostics')).toBeHidden();
      await page.getByTestId('editor-redo').click();
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('map-crs-diagnostics')).toContainText('EPSG:3021');
      await expect(page.getByTestId('crs-panel-stale')).toContainText('採用したので');
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('de 1024×768: 採用後の知らせ全体が操作帯に収まる', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-adoption-feedback-de-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      await page.evaluate(() => window.settings.set('lang', 'de'));
      await evalMain(app, ({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setContentSize(1024, 768);
      });
      await page.reload();
      await page.waitForLoadState('domcontentloaded');
      const fixture = await loadFixture('fixture-b.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-adoption-feedback-de');
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('crs-adopt-recommended').click();
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeVisible({ timeout: 30_000 });
      await expectAdoptionFeedbackFullyVisible(page);
      const outerRowScrollTop = await page.evaluate(() => {
        const panel = document.querySelector('.crs-estimation-panel');
        return panel?.parentElement?.parentElement?.scrollTop ?? null;
      });
      expect(outerRowScrollTop).toBe(0);
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('採用の失敗の後に別の候補を選ぶと前の失敗理由が消え、実ボタンで採用し直せる', async () => {
    test.setTimeout(180_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-adoption-retry-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = await loadFixture('fixture-b.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-adoption-retry');
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      const failAdoption = () => page.evaluate(async () => (window as any).testDebug.adoptCrsEstimation({
        selected: { coreCompatible: false }, setup: 'B',
      }));
      const feedback = page.getByTestId('crs-adoption-feedback-local');
      const failureText = 'ビューアが未対応の CRS 定義のため採用できません';

      // 失敗の後に別の候補を選ぶ: 前の対象の失敗理由は消え、新しい対象（入るもの）の行が戻る
      await failAdoption();
      await expect(feedback).toContainText(failureText, { timeout: 30_000 });
      const candidateRows = page.locator('[data-testid^="crs-panel-candidate-row-"]');
      await candidateRows.nth(1).click();
      await expect(candidateRows.nth(1)).toHaveClass(/table-primary/, { timeout: 30_000 });
      await expect(feedback).toBeHidden();
      await expect(page.getByTestId('map-crs-diagnostics')).toBeHidden();
      await expect(page.getByTestId('crs-adopt-recommended-target')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-manual-target')).toBeVisible();

      // 失敗の後に変換の形を選び直しても消える
      await failAdoption();
      await expect(feedback).toContainText(failureText, { timeout: 30_000 });
      const otherSetup = page.locator('[data-testid^="crs-setup-card-"]:not(.btn-primary):not(:disabled)').first();
      await otherSetup.click();
      await expect(feedback).toBeHidden();

      // 失敗の後に、実際の「推奨のまま採用」で採用し直す: 失敗の理由が成功の知らせに置き換わる
      await failAdoption();
      await expect(feedback).toContainText(failureText, { timeout: 30_000 });
      await expectAdoptionButtonsFullyVisible(page);
      await page.getByTestId('crs-adopt-recommended').click();
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.mapData.value?.crs?.epsg), { timeout: 30_000 })
        .toBe(Number(fixture.autoAdoption.selectedId.split(':')[1]));
      await expect(feedback).toContainText(fixture.autoAdoption.selectedId, { timeout: 30_000 });
      await expect(feedback).not.toContainText(failureText);
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('採用の成功の後に再推定でき、同じ CRS をもう一度採用して Undo しても知らせと文書が食い違わない', async () => {
    test.setTimeout(240_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-adoption-twice-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = await loadFixture('fixture-non3857.json');
      const adoptedEpsg = Number(fixture.autoAdoption.selectedId.split(':')[1]);
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-adoption-twice');
      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      const feedback = page.getByTestId('crs-adoption-feedback-local');
      const epsg = () => page.evaluate(() => (window as any).testDebug.mapData.value?.crs?.epsg ?? 3857);
      const snapshot = () => page.evaluate(() => {
        const debug = (window as any).testDebug;
        const { crs, tinEnabled, worldFile, viewpointMode } = debug.mapData.value;
        // 2 回目の推定は採用後の座標から求めるので、worldFile は浮動小数の丸めの分（相対 1e-12 ほど）だけ変わる。小数 6 桁で比べる
        return JSON.stringify({ crs, tinEnabled, worldFile, viewpointMode },
          (_key, value) => (typeof value === 'number' ? Number(value.toFixed(6)) : value));
      });

      await page.getByTestId('crs-adopt-recommended').click();
      await expect(feedback).toContainText(fixture.autoAdoption.selectedId, { timeout: 30_000 });
      await expect.poll(epsg).toBe(adoptedEpsg);
      const afterFirst = await snapshot();

      // 採用の成功の後の再推定: 古い結果の知らせと前の採用の知らせが消え、今の CRS と比べた結論で採用ボタンが押せる
      await expect(page.getByTestId('crs-panel-stale')).toContainText('採用したので');
      await page.getByTestId('crs-stale-reestimate').click();
      await expect(page.getByTestId('crs-panel-stale')).toBeHidden({ timeout: 60_000 });
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 60_000 });
      await expect(feedback).toBeHidden();
      await expect(page.getByTestId('crs-panel-comparison')).toContainText(`今の ${fixture.autoAdoption.selectedId} のまま`);
      await expect(page.getByTestId('crs-adopt-recommended')).toBeEnabled({ timeout: 30_000 });
      await expect(page.getByTestId('crs-adopt-recommended-target')).toContainText(fixture.autoAdoption.selectedId);

      // 同じ CRS をもう一度採用する: 結果が押した場所のそばに出て、文書は 1 回目の後と同じ（丸めの差を除く）
      await page.getByTestId('crs-adopt-recommended').click();
      await expect(feedback).toContainText(fixture.autoAdoption.selectedId, { timeout: 30_000 });
      expect(await snapshot()).toBe(afterFirst);

      // Undo を、文書の CRS が元（EPSG:3857）へ戻るまで押す。途中のどの段でも、採用の知らせは文書の CRS と食い違わない
      const undo = page.getByTestId('editor-undo');
      let undoCount = 0;
      while (await epsg() === adoptedEpsg) {
        expect(undoCount).toBeLessThan(3);
        await expect(undo).toBeEnabled();
        await undo.click();
        undoCount += 1;
        await page.waitForTimeout(500);
        if (await epsg() === adoptedEpsg) {
          expect(await snapshot()).toBe(afterFirst);
          await expect(page.getByTestId('map-crs-diagnostics')).toContainText(fixture.autoAdoption.selectedId);
        }
      }
      test.info().annotations.push({ type: 'undo-presses-to-revert-two-adoptions', description: String(undoCount) });
      await expect(feedback).toBeHidden({ timeout: 30_000 });
      await expect(page.getByTestId('map-crs-diagnostics')).toBeHidden();
      // Redo を同じ回数押すと、採用の後の文書と知らせに戻る
      for (let i = 0; i < undoCount; i += 1) {
        await page.getByTestId('editor-redo').click();
        await page.waitForTimeout(300);
      }
      await expect.poll(epsg).toBe(adoptedEpsg);
      expect(await snapshot()).toBe(afterFirst);
      await expect(page.getByTestId('map-crs-diagnostics')).toContainText(fixture.autoAdoption.selectedId);
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test("strictMode が 'loose' の地図: エラーモードは「簡易」が選ばれて見え、切り替えと Undo に追従する", async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'error-mode-loose-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = { ...(await loadFixture('fixture-a.json')), strictMode: 'loose' as const };
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'error-mode-loose');
      await openMapInGcpsTab(page, seeded.uid);
      const strict = page.getByTestId('map-error-mode-strict');
      const auto = page.getByTestId('map-error-mode-auto');
      const loose = page.getByTestId('map-error-mode-loose');
      const strictModeOf = () => page.evaluate(() => (window as any).testDebug.mapData.value.strictMode);
      expect(await strictModeOf()).toBe('loose');
      await expect(loose).toBeChecked();
      await expect(strict).not.toBeChecked();
      await expect(auto).not.toBeChecked();
      await expect(page.locator('label[for="errLoose"]')).toHaveText('簡易');

      await strict.click();
      await expect.poll(strictModeOf).toBe('strict');
      await expect(strict).toBeChecked();
      await page.getByTestId('editor-undo').click();
      await expect.poll(strictModeOf).toBe('loose');
      await expect(loose).toBeChecked();
      // 「簡易」へは、ほかの値からも選んで戻せる
      await auto.click();
      await expect.poll(strictModeOf).toBe('auto');
      await loose.click();
      await expect.poll(strictModeOf).toBe('loose');
      await expect(loose).toBeChecked();
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('視点の変換モードは画面から変更でき、Undo と Redo に反映される', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'viewpoint-mode-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = await loadFixture('fixture-a.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'viewpoint-mode');
      await openMapInGcpsTab(page, seeded.uid);
      const mode = page.getByTestId('map-viewpoint-mode');
      await expect(mode).toHaveValue('grid');

      await mode.selectOption('constant');
      await expect(mode).toHaveValue('constant');
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.mapData.value.viewpointMode)).toBe('constant');
      await page.getByTestId('editor-undo').click();
      await expect(mode).toHaveValue('grid');
      await page.getByTestId('editor-redo').click();
      await expect(mode).toHaveValue('constant');
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('2. 比較オーバーレイ（ベクタ＋ワープ済みラスター）・不透明度・非破壊保証・Fixture A/B 変換＋Undo/Redo', async () => {
    test.setTimeout(300_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-t5-ab-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const saveFolder = await saveFolderOf(page);
      const fixtureA = await loadFixture('fixture-a.json');
      const fixtureB = await loadFixture('fixture-b.json');
      const seededA = await seedFixtureMap(page, saveFolder, fixtureA, 'j6-fixa');
      const seededB = await seedFixtureMap(page, saveFolder, fixtureB, 'j6-fixb');

      // --- Fixture A ---
      await openMapInGcpsTab(page, seededA.uid);
      await fitMercViewToCoords(page, fixtureA.expectedAdoption.knownPixels.slice(0, 4).map((k) => k.mercatorCoord));

      // 比較中の非破壊比較のためベースラインを取得
      const baselineA = await page.evaluate(async () => {
        const debug = (window as any).testDebug;
        const drafts = await window.assetDrafts.list('map');
        return {
          draftCount: drafts.length,
          isDirty: debug.isDirty.value,
          history: debug.historySnapshot(),
          doc: JSON.parse(JSON.stringify({
            mapData: debug.mapData.value,
            sub_maps: debug.sub_maps.value,
            gcps: debug.gcps.value,
            edges: debug.edges.value,
            layerIds: debug.layerIds.value,
            layerTransformIntents: debug.layerTransformIntents.value,
            editGeneration: debug.editGeneration.value,
            tinObjects: debug.tinObjects.value,
          })),
        };
      });
      expect(baselineA.isDirty).toBe(false);
      expect(baselineA.draftCount).toBe(0);

      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId(`crs-panel-candidate-row-${fixtureA.estimation.selectedId}`)).toBeVisible();
      await expect(page.getByTestId('crs-setup-card-A')).toContainText('推奨');
      await expect(page.getByTestId('crs-setup-card-B')).not.toContainText('推奨');

      // 元の状態: ラスター・ベクタ共に空
      await page.getByTestId('crs-preview-mode-original').click();
      await expect.poll(() => page.evaluate(() => {
        const mercMap = (window as any).testDebug.mercMapInfo().map;
        const layers = mercMap.getLayers().getArray();
        const raster = layers.find((l: any) => l.get('name') === 'crsPreviewRaster');
        const vec = layers.find((l: any) => l.get('name') === 'crsPreviewVector');
        return { hasRaster: Boolean(raster.getSource()), vecCount: vec.getSource().getFeatures().length };
      })).toEqual({ hasRaster: false, vecCount: 0 });
      const sigOriginal = await sampleMercCanvasSignature(page);

      // Setup A プレビュー: ベクタ 1 ポリゴン ＋ ワープ済み grid-256.png ラスター
      await page.getByTestId('crs-preview-mode-A').click();
      const stateA70 = await waitForMercRasterReady(page, 'A');
      expect(stateA70.vectorFeatures).toBe(1);
      expect(stateA70.rasterOpacity).toBeCloseTo(0.7, 2);
      expect(stateA70.vectorOpacity).toBeCloseTo(0.7, 2);
      const sourceIdA = await page.evaluate(() => {
        const mercMap = (window as any).testDebug.mercMapInfo().map;
        const raster = mercMap.getLayers().getArray().find((l: any) => l.get('name') === 'crsPreviewRaster');
        (window as any).__prevRasterSrcA = raster.getSource();
        return Boolean(raster.getSource());
      });
      expect(sourceIdA).toBe(true);
      const sigA70 = await waitForStableMercCanvasSignature(page);
      expect(sigA70.nonTransparentPixels).toBeGreaterThan(200);
      expect(sigA70.vividRasterPixels).toBeGreaterThan(50);
      expect(sigA70.rgbHash).not.toBe(sigOriginal.rgbHash);

      // 不透明度スライダ 70 -> 35 で TileImage ソースを再生成せず描画値のみ変える
      await setRangeValue(page.getByTestId('crs-preview-opacity'), 35);
      await expect.poll(() => page.evaluate(() => {
        const mercMap = (window as any).testDebug.mercMapInfo().map;
        const raster = mercMap.getLayers().getArray().find((l: any) => l.get('name') === 'crsPreviewRaster');
        return Number(raster.getOpacity());
      })).toBeCloseTo(0.35, 2);
      const sameSourceOnOpacity = await page.evaluate(async () => {
        const mercMap = (window as any).testDebug.mercMapInfo().map;
        const raster = mercMap.getLayers().getArray().find((l: any) => l.get('name') === 'crsPreviewRaster');
        await new Promise<void>((resolve) => {
          mercMap.once('rendercomplete', () => resolve());
          mercMap.renderSync();
          setTimeout(resolve, 200);
        });
        return raster.getSource() === (window as any).__prevRasterSrcA;
      });
      expect(sameSourceOnOpacity).toBe(true);
      const sigA35 = await waitForStableMercCanvasSignature(page);
      expect(sigA35.alphaSum).toBeLessThan(sigA70.alphaSum);
      expect(sigA35.rgbHash).not.toBe(sigA70.rgbHash);

      // 不透明度を 70 へ戻して Setup B プレビューへ切替（メッシュベクタ＋TIN ワープ済みラスター）
      await setRangeValue(page.getByTestId('crs-preview-opacity'), 70);
      await page.getByTestId('crs-preview-mode-B').click();
      const stateB70 = await waitForMercRasterReady(page, 'B');
      expect(stateB70.vectorFeatures).toBeGreaterThan(1);
      const sigB70 = await sampleMercCanvasSignature(page);
      expect(sigB70.nonTransparentPixels).toBeGreaterThan(200);
      expect(sigB70.vividRasterPixels).toBeGreaterThan(50);

      // 非破壊保証: 比較切替・不透明度調整後も文書・履歴・dirty・下書き書込は一切変化しない
      const afterPreviewA = await page.evaluate(async () => {
        const debug = (window as any).testDebug;
        const drafts = await window.assetDrafts.list('map');
        return {
          draftCount: drafts.length,
          isDirty: debug.isDirty.value,
          history: debug.historySnapshot(),
          doc: JSON.parse(JSON.stringify({
            mapData: debug.mapData.value,
            sub_maps: debug.sub_maps.value,
            gcps: debug.gcps.value,
            edges: debug.edges.value,
            layerIds: debug.layerIds.value,
            layerTransformIntents: debug.layerTransformIntents.value,
            editGeneration: debug.editGeneration.value,
            tinObjects: debug.tinObjects.value,
          })),
        };
      });
      expect(afterPreviewA.isDirty).toBe(false);
      expect(afterPreviewA.draftCount).toBe(0);
      expect(afterPreviewA.history).toEqual(baselineA.history);
      expect(afterPreviewA.doc).toEqual(baselineA.doc);

      // 副層（layerIndex: 1）でも createCrsPreviewRasterSource が有効な TileImage を生成できることを実確認
      const sublayerProbe = await page.evaluate(async (fa) => {
        const debug = (window as any).testDebug;
        const url = String(debug.mapData.value.url_);
        const res = await debug.createCrsPreviewRasterSource({
          spec: {
            mode: 'A',
            layerIndex: 1,
            crs: fa.estimation.crs,
            worldFile: fa.estimation.worldFile,
            bounds: [[10, 10], [240, 10], [240, 240], [10, 240]],
          },
          width: fa.wh[0],
          height: fa.wh[1],
          url,
          imageExtension: 'png',
        });
        return {
          ok: Boolean(res?.source),
          illstProj: res?.illstProjectionCode ?? null,
          hasExtent: Array.isArray(res?.extent) && res!.extent.length === 4,
        };
      }, fixtureA);
      expect(sublayerProbe).toEqual({
        ok: true,
        illstProj: 'Illst:__crs_preview_1__#1',
        hasExtent: true,
      });

      // Fixture A 採用 -> 保存 -> 既知点変換一致
      await expectRecommendedTarget(page, fixtureA);
      await page.getByTestId('crs-adopt-recommended').click();
      await expect(page.getByTestId('crs-adoption-feedback-local')).toBeFocused();
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.layerTransformIntents.value.main?.setup)).toBe('A');
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.saveMapAfterConfirm())).toBe(true);
      const storedA = await page.evaluate((id) => window.mapedit.request(id), seededA.uid);
      await verifySavedKnownPixels(storedA, fixtureA);

      // --- Fixture B + editToFallback + Undo / Redo ---
      // B は 3857 からの乗り換えが勧められ、「推奨のまま採用」は最良候補の CRS を採る
      expect(fixtureB.autoAdoption.crsChoice).toBe('best');
      expect(fixtureB.expectedAdoption.crs.epsg).not.toBe(3857);
      await openMapInGcpsTab(page, seededB.uid);
      await fitMercViewToCoords(page, fixtureB.expectedAdoption.knownPixels.slice(0, 4).map((k) => k.mercatorCoord));
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('crs-setup-card-B')).toContainText('推奨');
      await expectRecommendedTarget(page, fixtureB);
      await page.getByTestId('crs-adopt-recommended').click();
      await expect.poll(() => page.evaluate(() => ({
        setup: (window as any).testDebug.layerTransformIntents.value.main?.setup,
        outer: (window as any).testDebug.tinDiagnostics.value.main?.outerTransform,
      })), { timeout: 20_000 }).toEqual({ setup: 'B', outer: 'worldFile' });
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.saveMapAfterConfirm())).toBe(true);
      const storedB = await page.evaluate((id) => window.mapedit.request(id), seededB.uid);
      expect(storedB.compiled.outerTransform).toBe('worldFile');
      await verifySavedKnownPixels(storedB, fixtureB);

      // 実 UI の GCP ドラッグ編集で境界反転を誘発し B -> C 降格を確認する
      const editFallback = fixtureB.editToFallback!;
      const editedMerc = proj4(proj4StringOf(fixtureB.expectedAdoption.crs), 'EPSG:3857', editFallback.editedGeo) as [number, number];
      await page.getByTestId('crs-panel-close').click();
      const historyCountBeforeDrag = await page.evaluate(() => (window as any).testDebug.historyDebug().length);
      await dragMercGcpMarker(page, editFallback.gcpIndex, editedMerc);

      await expect.poll(() => page.evaluate(() => (window as any).testDebug.historyDebug().length), { timeout: 15_000 })
        .toBe(historyCountBeforeDrag + 1);
      await expect.poll(() => page.evaluate(() => {
        const d = (window as any).testDebug.tinDiagnostics.value.main;
        return d ? {
          requestedOuterTransform: d.requestedOuterTransform,
          outerTransform: d.outerTransform,
          fallbackReason: d.fallbackReason,
        } : null;
      }), { timeout: 20_000 }).toEqual({
        requestedOuterTransform: editFallback.expectedRequestedOuterTransform,
        outerTransform: editFallback.expectedOuterTransform,
        fallbackReason: editFallback.expectedFallbackReason,
      });

      // Undo で B / worldFile に戻り、Redo で C 降格状態へ戻る
      await evalMain(app, ({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.send('main-process-message', 'menu:undo');
      });
      await expect.poll(() => page.evaluate(() => {
        const d = (window as any).testDebug.tinDiagnostics.value.main;
        return {
          setup: (window as any).testDebug.layerTransformIntents.value.main?.setup,
          outer: d?.outerTransform,
        };
      }), { timeout: 15_000 }).toEqual({ setup: 'B', outer: 'worldFile' });

      await evalMain(app, ({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.send('main-process-message', 'menu:redo');
      });
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.tinDiagnostics.value.main?.outerTransform), { timeout: 15_000 })
        .toBe('extrapolate');
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('3. Fixture BC-Fallback（境界 B→C 自動降格・通知・保存後リロードで C 確定）', async () => {
    test.setTimeout(240_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-t5-bc-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixtureBc = await loadFixture('fixture-bc-fallback.json');
      expect(fixtureBc.autoAdoption.crsChoice).toBe('best');
      expect(fixtureBc.expectedAdoption.crs.epsg).not.toBe(3857);
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixtureBc, 'j6-fixbc');

      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('crs-setup-card-B')).toContainText('推奨');
      await expect(page.getByTestId('crs-setup-card-C')).toContainText('推奨');

      const originalCandidate = page.locator('[data-testid^="crs-panel-candidate-row-"].table-primary');
      const originalCandidateId = await originalCandidate.getAttribute('data-testid');
      const alternateCandidate = page.locator('[data-testid^="crs-panel-candidate-row-"]:not(.table-primary)').first();
      const alternateCandidateId = await alternateCandidate.getAttribute('data-testid');
      expect(alternateCandidateId).toBeTruthy();
      await alternateCandidate.click();
      const recommendationState = async () => ({
        B: (await page.getByTestId('crs-setup-card-B').getByTestId('crs-setup-recommended').count()) > 0,
        C: (await page.getByTestId('crs-setup-card-C').getByTestId('crs-setup-recommended').count()) > 0,
      });
      const alternateRecommendationBeforeAdoption = await recommendationState();
      await page.getByTestId(originalCandidateId!).click();

      // 比較プレビュー B を選ぶと降格プレビュー注意が出る
      await page.getByTestId('crs-preview-mode-B').click();
      await expect(page.getByTestId('crs-panel-preview-fallback')).toBeVisible({ timeout: 20_000 });

      // 推奨採用（borderline 先頭は B）-> 実生成で境界反転により C へ自動降格＋操作診断通知
      await expectRecommendedTarget(page, fixtureBc);
      await page.getByTestId('crs-adopt-recommended').click();
      await expect.poll(() => page.evaluate(() => {
        const d = (window as any).testDebug.tinDiagnostics.value.main;
        return d ? {
          requestedOuterTransform: d.requestedOuterTransform,
          outerTransform: d.outerTransform,
          fallbackReason: d.fallbackReason,
        } : null;
      }), { timeout: 20_000 }).toEqual({
        requestedOuterTransform: fixtureBc.expectedAdoption.requestedOuterTransform,
        outerTransform: fixtureBc.expectedAdoption.outerTransform,
        fallbackReason: fixtureBc.expectedAdoption.fallbackReason,
      });
      await expect(page.getByTestId('map-crs-diagnostics')).toBeVisible();
      await expect(page.getByTestId('map-crs-diagnostics')).toContainText('変換の形は三角網＋扇形外挿に切り替え');
      await expect(page.getByTestId('crs-setup-card-C')).toContainText('推奨');
      await page.getByTestId(`crs-panel-candidate-row-EPSG:${fixtureBc.expectedAdoption.crs.epsg}`).click();
      await expect(page.getByTestId('crs-setup-card-C')).toContainText('推奨');
      await expect(page.getByTestId('crs-setup-card-B')).not.toContainText('推奨');

      await page.getByTestId(alternateCandidateId!).click();
      await expect.poll(recommendationState).toEqual(alternateRecommendationBeforeAdoption);

      await expect.poll(() => page.evaluate(() => (window as any).testDebug.saveMapAfterConfirm())).toBe(true);
      const stored = await page.evaluate((id) => window.mapedit.request(id), seeded.uid);
      expect(stored.compiled.outerTransform).toBe('extrapolate');
      expect(stored.worldFile).toBeUndefined();
      await verifySavedKnownPixels(stored, fixtureBc);

      await page.reload();
      await expect.poll(() => page.evaluate(() => (window as any).testDebug?.layerTransformIntents.value.main?.setup), { timeout: 20_000 })
        .toBe(fixtureBc.expectedAdoption.persistedSetupOnReopen);
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('4. Fixture Non-3857（乗り換え推奨・B 採用・GCP 編集・実 UI 搬出 ZIP 検査・別 slug 取込で座標ドリフトなし）', async () => {
    test.setTimeout(300_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-t5-non3857-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixtureNon = await loadFixture('fixture-non3857.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixtureNon, 'j6-non3857');

      await openMapInGcpsTab(page, seeded.uid);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('crs-panel-candidate-row-' + fixtureNon.estimation.selectedId)).toBeVisible();
      await expect(page.getByTestId('crs-panel-comparison')).toContainText(fixtureNon.estimation.selectedId);

      // 非 3857 CRS + Setup B を選択して手動で採用し既知点変換を検証
      expect(fixtureNon.expectedAdoption.source).toBe('manual');
      await expect(page.getByTestId('crs-adopt-recommended')).toBeEnabled();
      await expectRecommendedTarget(page, fixtureNon);
      await page.getByTestId(`crs-setup-card-${fixtureNon.manualAdoption!.setup}`).click();
      await page.getByTestId('crs-adopt-button').click();
      await expect.poll(() => page.evaluate(() => ({
        setup: (window as any).testDebug.layerTransformIntents.value.main?.setup,
        epsg: (window as any).testDebug.mapData.value?.crs?.epsg,
        outer: (window as any).testDebug.tinDiagnostics.value.main?.outerTransform,
      })), { timeout: 20_000 }).toEqual({
        setup: 'B',
        epsg: fixtureNon.expectedAdoption.crs.epsg,
        outer: 'worldFile',
      });
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.saveMapAfterConfirm())).toBe(true);
      const beforeEditDoc = await page.evaluate((id) => window.mapedit.request(id), seeded.uid);
      await verifySavedKnownPixels(beforeEditDoc, fixtureNon);

      // 非 3857 のまま内点 GCP (#4) を実 UI ドラッグで編集して保存
      await page.getByTestId('crs-panel-close').click();
      const origGcp4Crs = beforeEditDoc.gcps[4][1] as [number, number];
      const nudgedCrs: [number, number] = [origGcp4Crs[0] + 12000, origGcp4Crs[1] - 10000];
      const nudgedMerc = proj4(proj4StringOf(fixtureNon.expectedAdoption.crs), 'EPSG:3857', nudgedCrs) as [number, number];
      const histBeforeEdit = await page.evaluate(() => (window as any).testDebug.historyDebug().length);
      await dragMercGcpMarker(page, 4, nudgedMerc);
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.historyDebug().length), { timeout: 15_000 })
        .toBe(histBeforeEdit + 1);
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.saveMapAfterConfirm()), { timeout: 20_000 })
        .toBe(true);
      const editedDoc = await page.evaluate((id) => window.mapedit.request(id), seeded.uid);
      expect(editedDoc.crs.epsg).toBe(fixtureNon.expectedAdoption.crs.epsg);
      expect(editedDoc.compiled.outerTransform).toBe('worldFile');
      expect(Math.hypot(editedDoc.gcps[4][1][0] - origGcp4Crs[0], editedDoc.gcps[4][1][1] - origGcp4Crs[1])).toBeGreaterThan(50);

      // 実 UI 搬出
      const zipPath = path.join(e2eRoot, 'non3857-export.zip');
      await evalMain(app, async ({ dialog }, outZip) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: outZip })) as typeof dialog.showSaveDialog;
      }, zipPath);
      await page.locator('[data-editor-action=export]').click();
      await page.getByTestId('map-export-options-confirm').click();
      await expect(page.locator('[data-editor-busy-overlay]')).toBeHidden({ timeout: 120_000 });

      const { default: AdmZip } = await import('adm-zip');
      const zip = new AdmZip(zipPath);
      const exportedJson = JSON.parse(zip.getEntry(`maps/${seeded.slug}.json`)!.getData().toString('utf8'));
      expect(exportedJson.crs).toEqual(editedDoc.crs);
      expect(exportedJson.compiled.outerTransform).toBe('worldFile');
      expect(exportedJson.compiled.worldFile).toBeTruthy();
      expect(exportedJson.gcps).toBeUndefined();
      expect(exportedJson.compiled.points).toEqual(editedDoc.compiled.points);

      // 別 slug へ書き換えて実 UI インポートし、座標ドリフトが無いことを検証
      const copySlug = `${seeded.slug}-copy`;
      const copyZip = path.join(e2eRoot, 'non3857-copy.zip');
      await rewriteZipSlug(zipPath, copyZip, seeded.slug, copySlug);
      await evalMain(app, async ({ dialog }, inZip) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [inZip] })) as typeof dialog.showOpenDialog;
      }, copyZip);
      await openHash(page, '#/maplist');
      const importBtn = page.locator('[data-resource-import]');
      await expect(importBtn).toBeVisible({ timeout: 30_000 });
      await importBtn.click();
      await expect(page.getByText(/地図「.*」（ID: .+）をインポートしました。/)).toBeVisible({ timeout: 120_000 });

      const reimportedDoc = await page.evaluate((slug) => window.mapedit.request(slug), copySlug);
      expect(reimportedDoc.crs).toEqual(editedDoc.crs);
      expect(reimportedDoc.compiled.outerTransform).toBe(editedDoc.compiled.outerTransform);
      expect(reimportedDoc.compiled.worldFile).toEqual(editedDoc.compiled.worldFile);
      expect(reimportedDoc.gcps).toEqual(editedDoc.gcps);
      expect(reimportedDoc.edges).toEqual(editedDoc.edges);

      const mtBefore = new MapTransform();
      await mtBefore.setLayeredMapData({
        main: { kind: 'tin', compiled: editedDoc.compiled, crs: editedDoc.crs, projectionEngine },
        subMaps: [],
      });
      const mtAfter = new MapTransform();
      await mtAfter.setLayeredMapData({
        main: { kind: 'tin', compiled: reimportedDoc.compiled, crs: reimportedDoc.crs, projectionEngine },
        subMaps: [],
      });
      for (const kp of fixtureNon.expectedAdoption.knownPixels) {
        const a = mtBefore.xy2MercWithLayer(kp.pixel)![1];
        const b = mtAfter.xy2MercWithLayer(kp.pixel)![1];
        expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(1e-6);
      }
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('推定の途中に GCP を動かすと、届いた結果は古い扱いになり採用できない', async () => {
    test.setTimeout(120_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-t5-midedit-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = await loadFixture('fixture-a.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-midedit');
      await openMapInGcpsTab(page, seeded.uid);
      await selectCrsEstimationRow(page);
      const generationBefore = await page.evaluate(() => (window as any).testDebug.editGeneration.value as number);

      // 対応点を掴んだまま推定を始め、推定が走っている間に離す（編集の確定が推定の途中に入る）
      const merc = fixture.expectedAdoption.knownPixels[0].mercatorCoord;
      let estimatingAtRelease = false;
      await dragMercGcpMarker(page, 0, [merc[0] + 5_000, merc[1] + 2_000], async () => {
        await page.evaluate(() => {
          (document.querySelector('[data-testid="map-edit-estimate-crs"]') as HTMLButtonElement).click();
        });
        await expect(page.getByTestId('crs-panel-cancel-estimate')).toBeVisible();
        estimatingAtRelease = true;
      });
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.editGeneration.value as number))
        .toBeGreaterThan(generationBefore);
      expect(estimatingAtRelease).toBe(true);

      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('crs-panel-cancel-estimate')).toBeHidden({ timeout: 30_000 });
      await expect(page.getByTestId('crs-panel-stale')).toBeVisible();
      await expect(page.getByTestId('crs-adopt-recommended')).toBeDisabled();
      await expect(page.getByTestId('crs-adopt-button')).toBeDisabled();
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });

  test('対応線のある層・副層でも、B・C の試し表示と視点の変換モードの推奨が出る', async () => {
    test.setTimeout(180_000);
    const scratch = path.join(projectRoot, '.tmp-smoke');
    await mkdir(scratch, { recursive: true });
    const e2eRoot = await mkdtemp(path.join(scratch, 'j6-t5-edges-sub-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await page.route(/^https?:/, (route) => route.abort());
      await stubMessageBoxAutoOk(app);
      const fixture = await loadFixture('fixture-edges-sublayer.json');
      const seeded = await seedFixtureMap(page, await saveFolderOf(page), fixture, 'j6-edges-sub');
      await openMapInGcpsTab(page, seeded.uid);
      const layout = await page.evaluate(() => {
        const debug = (window as any).testDebug;
        return { edges: debug.edges.value.length, subMaps: debug.sub_maps.value.length };
      });
      expect(layout).toEqual({ edges: 1, subMaps: 1 });

      // --- 主図（対応線 1 本）: 推奨の形は B。三角網から出す推奨と、B・C の試し表示が出る ---
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('crs-setup-card-B')).toContainText('推奨');
      await expect(page.getByTestId('crs-recommended-viewpoint-recommendation')).toContainText('この変換の形で採用すると', { timeout: 30_000 });
      for (const mode of ['B', 'C'] as const) {
        await page.getByTestId(`crs-preview-mode-${mode}`).click();
        const state = await waitForMercRasterReady(page, mode);
        expect(state.vectorFeatures).toBeGreaterThan(0);
      }
      await page.getByTestId('crs-panel-close').click();
      await expect(page.getByTestId('crs-estimation-panel')).toBeHidden();

      // --- 副層（bounds と対応線 1 本）: C の試し表示と、選んだ形の推奨が出る ---
      await page.evaluate(() => { (window as any).testDebug.currentEditingLayer.value = 1; });
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.edges.value.length)).toBe(1);
      await expect.poll(() => page.evaluate(() => (window as any).testDebug.gcps.value.length)).toBe(4);
      await clickEstimateCrs(page);
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('crs-setup-card-C').click();
      const stateC = await waitForMercRasterReady(page, 'C');
      expect(stateC.vectorFeatures).toBeGreaterThan(0);
      await expect(
        page.getByTestId('crs-manual-viewpoint-recommendation').or(page.getByTestId('crs-recommended-viewpoint-recommendation')).first(),
      ).toContainText('この変換の形で採用すると', { timeout: 30_000 });
    } finally {
      await quitElectronApplication(app);
      await rm(e2eRoot, { recursive: true, force: true });
    }
  });
});
