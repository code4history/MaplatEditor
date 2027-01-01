// 対応点（GCP）の印は、描いてある場所でだけ当たる。
// 絵地図の面も地理の面も、座標の上では世界 1 周ぶんの幅を持つ投影を使う。OpenLayers の当たり判定は、
// 層の wrapX とは別に、既定で「1 周ぶん左右」も調べるので、何も描いていない所で印をつかめてしまっていた。
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdtemp, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

/**
 * 印と、そこから世界 1 周の worlds 倍だけ右へ離れた点の両方が見える縮尺にして、離れた点で何が起きるかを返す。
 * 判定の相手は画面に描いた印だけなので、両方が見えていないと、直す前の版でも当たらない。
 */
async function probe(page: Page, face: 'illst' | 'merc', worlds: number) {
  const point = await page.evaluate(({ face, worlds }) => {
    const debug = (window as any).testDebug;
    const map = (face === 'illst' ? debug.illstMapInfo() : debug.mercMapInfo()).map;
    const marker = map.getLayers().getArray()
      .flatMap((l: any) => (l.getLayers ? l.getLayers().getArray() : [l]))
      .find((l: any) => l.get('name') === 'marker');
    const feature = marker.getSource().getFeatures().find((f: any) => f.get('gcpIndex') === 0);
    const [x, y] = feature.getGeometry().getCoordinates();
    const [west, , east] = map.getView().getProjection().getExtent();
    const coordinate = [x + worlds * (east - west), y];
    const view = map.getView();
    view.setResolution((east - west) / (map.getSize()[0] * 0.6));
    view.setCenter([(x + coordinate[0]) / 2, y]);
    map.renderSync();
    const pixel = map.getPixelFromCoordinate(coordinate);
    const rect = map.getTargetElement().getBoundingClientRect();
    const own = map.getPixelFromCoordinate([x, y]);
    const width = map.getSize()[0];
    const inside = (px: number) => px > 20 && px < width - 20;
    // 印は上へ伸びる絵なので、根元より少し上を見る
    return { x: rect.left + pixel[0], y: rect.top + pixel[1] - 16, bothVisible: inside(pixel[0]) && inside(own[0]) };
  }, { face, worlds });
  await page.waitForTimeout(500);
  await page.mouse.move(point.x - 40, point.y - 40);
  await page.mouse.move(point.x, point.y);
  await page.waitForTimeout(100);
  const hit = await page.evaluate(({ face, point }) => {
    const debug = (window as any).testDebug;
    const map = (face === 'illst' ? debug.illstMapInfo() : debug.mercMapInfo()).map;
    const element = map.getTargetElement() as HTMLElement;
    const rect = element.getBoundingClientRect();
    const pixel = [point.x - rect.left, point.y - rect.top];
    const options = { layerFilter: (l: any) => l.get('name') === 'marker' };
    return {
      forEach: map.forEachFeatureAtPixel(pixel, (f: any) => String(f.get('gcpIndex')), options) ?? null,
      has: map.hasFeatureAtPixel(pixel, options),
      // 1 周ぶん左右も調べれば当たる＝誤りが起きうる縮尺と位置を見ている
      wrappedHas: map.hasFeatureAtPixel(pixel, { ...options, checkWrapped: true }),
      cursor: element.style.cursor,
    };
  }, { face, point });
  return { bothVisible: point.bothVisible, ...hit };
}

test('対応点の印は、世界 1 周ぶん離れた何も無い所では当たらない', async () => {
  test.setTimeout(180_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-wrapped-'));
  await mkdir(path.join(e2eRoot, 'maplat'), { recursive: true });
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${e2eRoot}`],
    cwd: projectRoot, env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const uid = await page.evaluate(async (png) => {
      const [width, height] = [4000, 3000];
      const gcps = [[400, 400], [3600, 500], [2000, 2600]].map(([x, y]) => [[x, y], [15551351 + x * 2.5, 4259837 - y * 2.5]]);
      const mapObject = {
        mapID: 'gcp-wrapped', title: { ja: '当たり判定の試験' },
        officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
        attr: { ja: 'attribution' }, dataAttr: {}, description: {},
        license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
        imageExtension: 'png', width, height, url_: png, gcps, edges: [],
        sub_maps: [], strictMode: 'strict', vertexMode: 'plain', status: 'New',
      };
      const saved = await window.mapedit.save({ slug: 'gcp-wrapped', mapObject, tins: [] });
      if (!saved || saved.result !== 'Success') throw new Error(JSON.stringify(saved));
      return saved.uid as string;
    }, PNG);
    await page.evaluate((next) => { location.hash = `#/mapedit?uid=${next}`; }, uid);
    await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60_000 });
    await page.evaluate(async (png) => {
      (window as any).testDebug.mapData.value.url_ = png;
      await (window as any).testDebug.loadMapTiles();
    }, PNG);
    await page.waitForFunction(() => !!(window as any).testDebug.illstMapInfo().source, undefined, { timeout: 60_000 });
    await page.getByTestId('map-tab-gcps').click();
    await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(500);

    for (const face of ['illst', 'merc'] as const) {
      // 印そのものは、いままでどおり当たる（地理の面では 3 点が重なる縮尺なので、どの点かは問わない）
      expect(await probe(page, face, 0), `${face} の印の上`).toMatchObject({ bothVisible: true, forEach: expect.any(String), has: true, cursor: 'pointer' });
      for (const worlds of [1, -1]) {
        const away = await probe(page, face, worlds);
        expect.soft(away, `${face} の ${worlds} 周ぶん離れた所`).toMatchObject({ bothVisible: true, forEach: null, has: false, wrappedHas: true, cursor: '' });
      }
    }
  } finally {
    await quitElectronApplication(app);
  }
});
