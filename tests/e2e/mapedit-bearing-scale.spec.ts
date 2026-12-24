// 地図の方角と縮尺を、試験から取り出して比べる道具（helpers/bearingScale.ts。Editor#97）の使い方を兼ねた試験。
// 紙を北から 30° 回して置いた、縮尺が一様な地図（見本）で、
//  (1) 紙の上の 2 点を結ぶ向きと地理の向きの差（方角）が期待どおり、
//  (2) 紙の 1 px あたりの地上距離（縮尺）が期待どおり、
//  (3) ホーム位置へ移したときの表示の方角と縮尺（画面の上の方位・画面 1 px あたりの地上距離）が、地図の方角と縮尺と食い違わない、
//  (4) 視点の変換モード（固定 constant / グリッド grid）で、場所によって縮尺の違う地図の表示が変わる（一様な地図では変わらない）、を固定する。
// 視点の変換モードは constant と grid の 2 つ（地図 JSON の viewpointMode）。TIN の strictMode（strict / loose）とは別。
import { expect, test, type Page } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { launch, openHash } from './helpers/mapPackage';
import {
  angleDiffDeg, assertAngle, assertScale, groundPerMercUnit, measurePaperToGeo, mercYToLatDeg, readDisplay, type Point,
} from './helpers/bearingScale';

const WIDTH = 400;
const HEIGHT = 300;
/** 紙の上が、北から時計回りに何度の向きか（期待する方角） */
const ROTATION_DEG = 30;
/** 紙の 1 px が Web メルカトルで何単位か。地上のメートルにするには緯度の cos を掛ける */
const MERC_PER_PAPER_PX = 30;
const ORIGIN: Point = [15556900, 4254500];
const SEED_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

/** 紙の座標 → Web メルカトル。紙の上が ROTATION_DEG の向き（時計回り）、縮尺は一様 */
function similarity(x: number, y: number, rotationDeg = ROTATION_DEG, scale = MERC_PER_PAPER_PX): Point {
  const r = (rotationDeg * Math.PI) / 180;
  const dx = x - WIDTH / 2;
  const dy = y - HEIGHT / 2;
  // 紙の右 → 向き (cos r, -sin r)、紙の下 → 向き (-sin r, -cos r)（東が x・北が y）
  return [ORIGIN[0] + scale * (dx * Math.cos(r) - dy * Math.sin(r)), ORIGIN[1] + scale * (-dx * Math.sin(r) - dy * Math.cos(r))];
}

const PAPER_POINTS: Point[] = [[50, 50], [350, 50], [350, 250], [50, 250], [200, 150]];

async function seedMap(page: Page, gcps: [Point, Point][], extra: Record<string, unknown> = {}): Promise<string> {
  return page.evaluate(async ({ gcps, extra, width, height, seed }) => {
    const slug = `bearing-scale-${Date.now()}`;
    const mapObject = {
      mapID: slug, title: { ja: '方角と縮尺の見本' },
      officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: 'attribution' }, dataAttr: {}, description: {},
      license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
      imageExtension: 'png', width, height,
      url_: seed,
      gcps, edges: [], sub_maps: [], strictMode: 'strict', vertexMode: 'plain', status: 'New', ...extra,
    };
    const r1 = await window.mapedit.save({ slug, mapObject, tins: [] });
    if (!r1 || r1.result !== 'Success') throw new Error(`Map seed failed: ${JSON.stringify(r1)}`);
    const tin = await window.mapedit.updateTin(mapObject.gcps, mapObject.edges, 0, [width, height], 'strict', 'plain');
    if (!Array.isArray(tin) || !tin[1] || typeof tin[1] !== 'object') throw new Error(`TIN compile failed: ${JSON.stringify(tin)}`);
    const r2 = await window.mapedit.save({ slug, uid: r1.uid, mapObject, tins: [tin[1]] });
    if (!r2 || r2.result !== 'Success') throw new Error(`Compiled map save failed: ${JSON.stringify(r2)}`);
    return r2.uid as string;
  }, { gcps, extra, width: WIDTH, height: HEIGHT, seed: SEED_PNG });
}

async function openMap(page: Page, uid: string): Promise<void> {
  await openHash(page, `#/mapedit?uid=${uid}`);
  await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60000 });
  await page.evaluate((url) => { (window as any).testDebug.mapData.value.url_ = url; }, SEED_PNG);
  const outcome = await page.evaluate(() => Promise.race([
    (window as any).testDebug.loadMapTiles().then(() => 'fulfilled', () => 'rejected'),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 30_000)),
  ]));
  expect(outcome).toBe('fulfilled');
  await page.waitForFunction(() => !!(window as any).testDebug.illstMapInfo().source, undefined, { timeout: 60000 });
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(250);
}

const similarityGcps = (): [Point, Point][] => PAPER_POINTS.map((p) => [p, similarity(p[0], p[1])]);
/** 左の対応点は紙 1 px = 30、右の対応点は 90 の Web メルカトルの長さで置いた地図（中央の点は拡大の原点なので倍率は効かない）。
 *  一様に 30 / 90 なのは左右の三角形だけで、上下の三角形はせん断つき。測る 2 点は左右の三角形の中に置く */
const unevenGcps = (): [Point, Point][] => PAPER_POINTS.map((p) => [p, similarity(p[0], p[1], ROTATION_DEG, p[0] < 200 ? 30 : p[0] > 200 ? 90 : 60)]);

/** 紙の座標 (100, 150) の地上の位置へ、zoom 15 のホーム位置を置いて、両方の地図をそこへ移す */
const HOME_ZOOM = 15;
const HOME_MERC = similarity(100, 150, ROTATION_DEG, 30);
async function showHome(page: Page, viewpointMode: 'constant' | 'grid'): Promise<void> {
  await page.evaluate(({ mode, home, zoom }) => {
    const dbg = (window as any).testDebug;
    dbg.mapData.value.viewpointMode = mode;
    const lon = (home[0] / 6378137) * 180 / Math.PI;
    const lat = (2 * Math.atan(Math.exp(home[1] / 6378137)) - Math.PI / 2) * 180 / Math.PI;
    dbg.homePosition.value = [lon, lat];
    dbg.mercZoom.value = zoom;
  }, { mode: viewpointMode, home: HOME_MERC, zoom: HOME_ZOOM });
  await page.evaluate(() => (window as any).testDebug.showHomePosition());
  await page.waitForTimeout(500);
}

/** 1 つの試験につき 1 回起動する（地図を開き直すと、testDebug が前の地図のまま残る瞬間があるため） */
async function withMap(gcps: [Point, Point][], run: (page: Page) => Promise<void>): Promise<void> {
  const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-bearing-scale-')));
  try {
    await openMap(page, await seedMap(page, gcps));
    await run(page);
  } finally {
    await quitElectronApplication(app);
  }
}

test.describe('方角と縮尺の道具', () => {
  test('(1)(2) 紙の上の 2 点を結ぶ向きと地理の向きの差（方角）と、紙 1 px の地上距離（縮尺）が期待どおり', async () => {
    test.setTimeout(300_000);
    await withMap(similarityGcps(), async (page) => {
      // 紙の「上」に向かう 2 点（x 同じ・y 小さく）と、「右」に向かう 2 点。どちらも方角・縮尺は同じ値になる
      const up = await measurePaperToGeo(page, [200, 200], [200, 100]);
      const right = await measurePaperToGeo(page, [100, 150], [300, 150]);
      const expectedGround = MERC_PER_PAPER_PX * groundPerMercUnit(ORIGIN[1]);
      for (const [label, m] of [['上', up], ['右', right]] as const) {
        assertAngle(`紙の${label}`, m.rotationDeg, ROTATION_DEG, 0.05);
        assertScale(`紙の${label}`, m.groundPerPaperPx, expectedGround, 0.001);
      }
      // 道具が見逃さないこと: 期待を 1° ずらす・縮尺を 1 % ずらすと、許しの外として落ちる
      expect(() => assertAngle('ずらし', up.rotationDeg, ROTATION_DEG + 1, 0.05)).toThrow(/方角/);
      expect(() => assertScale('ずらし', up.groundPerPaperPx, expectedGround * 1.01, 0.001)).toThrow(/縮尺/);
    });
  });

  test('(3) ホーム位置へ移した表示の方角と縮尺が、地図の方角・縮尺と食い違わない', async () => {
    test.setTimeout(300_000);
    await withMap(similarityGcps(), async (page) => {
      await showHome(page, 'grid');
      const display = await readDisplay(page);
      // 地理の面: 画面の上の方位は、紙の上に合わせて ROTATION_DEG になる。縮尺は zoom 15 の解像度から決まる
      assertAngle('地理の面の画面の上の方位', display.mercScreenUpBearingDeg, ROTATION_DEG, 0.05);
      const expectedMercGround = (156543.03392804097 / 2 ** HOME_ZOOM) * Math.cos((mercYToLatDeg(HOME_MERC[1]) * Math.PI) / 180);
      assertScale('地理の面の縮尺', display.mercGroundPerScreenPx, expectedMercGround, 0.002);
      // 紙の面: 紙の上が画面の上のまま
      assertAngle('紙の面の上', display.illstScreenUpDeg, 0, 0.05);
      // 両方の面が同じ縮尺で見えている（紙 1 px の地上距離 × 画面 1 px の紙の px 数 = 画面 1 px の地上距離）
      const paper = await measurePaperToGeo(page, [60, 150], [140, 150]);
      assertScale('紙の面の縮尺', paper.groundPerPaperPx * (display.illstPaperPxPerScreenPx as number), display.mercGroundPerScreenPx, 0.005);
    });
  });

  test('(4) 視点の変換モード: 場所で縮尺の違う地図では constant と grid の表示が違い、一様な地図では変わらない', async () => {
    test.setTimeout(300_000);
    const shown: Record<string, Awaited<ReturnType<typeof readDisplay>>> = {};
    for (const [name, gcps] of [['一様', similarityGcps()], ['不一様', unevenGcps()]] as const) {
      for (const mode of ['grid', 'constant'] as const) {
        await withMap(gcps, async (page) => {
          await showHome(page, mode);
          shown[`${name}/${mode}`] = await readDisplay(page);
          if (name === '不一様' && mode === 'grid') {
            // grid は場所ごとの縮尺で表示するので、左（紙 1 px = 24 m）と右（73 m）の間に収まる（constant も平均なので間に入る。
            // 2 つを分けるのは下の「ホームの左側では grid が constant より細かい」の照合）
            const left = await measurePaperToGeo(page, [60, 150], [140, 150]);
            const right = await measurePaperToGeo(page, [260, 150], [340, 150]);
            const shownGround = (shown['不一様/grid'].mercGroundPerScreenPx / (shown['不一様/grid'].illstPaperPxPerScreenPx as number));
            expect(shownGround).toBeGreaterThan(left.groundPerPaperPx);
            expect(shownGround).toBeLessThan(right.groundPerPaperPx);
          }
        });
      }
    }
    const paperGround = (key: string) => shown[key].mercGroundPerScreenPx / (shown[key].illstPaperPxPerScreenPx as number);
    // 一様な地図: モードによらず、紙 1 px = 30 × cos(緯度) m、北は ROTATION_DEG
    const expectedGround = MERC_PER_PAPER_PX * groundPerMercUnit(HOME_MERC[1]);
    for (const mode of ['grid', 'constant']) {
      assertScale(`一様/${mode} の縮尺`, paperGround(`一様/${mode}`), expectedGround, 0.005);
      assertAngle(`一様/${mode} の北`, shown[`一様/${mode}`].mercScreenUpBearingDeg, ROTATION_DEG, 0.05);
    }
    // 不一様な地図: constant は地図全体で 1 つの縮尺にするので、grid（ホーム付近の縮尺）と 20 % 以上違う
    expect(Math.abs(paperGround('不一様/constant') / paperGround('不一様/grid') - 1)).toBeGreaterThan(0.2);
    // ホームは縮尺の細かい左側（紙の (100,150)）にあるので、grid（その場の縮尺）は constant（全体の平均）より細かい
    expect(paperGround('不一様/grid')).toBeLessThan(paperGround('不一様/constant'));
    // 北の向きも変わる（grid と constant の差は 0.5° 以上）
    expect(Math.abs(angleDiffDeg(shown['不一様/constant'].mercScreenUpBearingDeg, shown['不一様/grid'].mercScreenUpBearingDeg))).toBeGreaterThan(0.5);
  });
});
