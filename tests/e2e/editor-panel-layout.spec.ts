// パネル（v2）の画面の配置と操作の e2e。
//
// 試験ホスト（helpers/panelHost の worker 単位の fixture が用意する試験ビルド）で、
// 地図の編集の画面（MapEdit）のヘッダーの入口・候補・枠の配置と、広い・狭い画面での
// 地図の再計測、キーボードでの開閉、開けない理由の読み方を確かめる。
// 表示・幅の変更でタブや iframe を作り直さない事も、要素に印を付けて確かめる。
import type { CDPSession, ElectronApplication, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { evalMain } from './helpers/evalMain';
import { expect, test } from './helpers/panelHost';

async function setZoomFactor(app: ElectronApplication, factor: number): Promise<void> {
  await evalMain(app, ({ BrowserWindow }, nextFactor) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.webContents.setZoomFactor(nextFactor);
  }, factor);
}

const PANEL_REF = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };
const PANEL_ELEMENT = 'sample-point-guide';
const PANEL_TITLE = { ja: '対応点ガイド', en: 'Point guide' };
const PANEL_NAME = 'Point guide provider';

/** 台帳（main が URL の query に固定で載せる）を読む */
async function ledgerOf(page: Page): Promise<{
  ref: { pluginId: string; version: string; panelId: string };
  asset: { origin: string; buildId: string; element: string; allowPointCount: boolean };
}> {
  return page.evaluate(() => JSON.parse(new URLSearchParams(location.search).get('panelLedger') ?? 'null'));
}

/** 今の頁の query から指定の値を読む（node 側で page.url を使う） */
function queryOf(page: Page, key: string): string | null {
  return new URLSearchParams(new URL(page.url()).search).get(key);
}

/** パネルの宣言を載せた manifest */
function panelManifest(options: {
  name?: string;
  element?: string;
  panels?: Array<{ id: string; place: string; element?: string }>;
} = {}): Record<string, unknown> {
  return {
    manifestVersion: 1,
    id: PANEL_REF.pluginId,
    version: PANEL_REF.version,
    name: options.name ?? PANEL_NAME,
    kind: 'editor',
    license: 'MIT',
    contributes: {
      editor: {
        panelVersion: 1,
        panels: (options.panels ?? [{ id: PANEL_REF.panelId, place: 'mapEdit.header' }]).map((panel) => ({
          id: panel.id,
          title: PANEL_TITLE,
          place: panel.place,
          element: panel.element ?? options.element ?? PANEL_ELEMENT,
          context: 'point-count',
        })),
      },
    },
  };
}

/** 登録して、画面の中の解除の受け取りを番号で返す */
async function registerPanel(page: Page, manifest: Record<string, unknown>): Promise<number> {
  return page.evaluate((manifest) => {
    const w = window as unknown as { __panelUnregisters?: Array<() => void> };
    w.__panelUnregisters ??= [];
    w.__panelUnregisters.push(window.maplatEditor.plugins.register(manifest as never, {}));
    return w.__panelUnregisters.length - 1;
  }, manifest);
}

async function unregisterPanel(page: Page, index: number): Promise<void> {
  await page.evaluate((index) => {
    const w = window as unknown as { __panelUnregisters?: Array<() => void> };
    w.__panelUnregisters?.[index]?.();
  }, index);
}

/** 保存済みの地図を 1 件用意する */
async function seedMap(page: Page, slug: string): Promise<string> {
  return page.evaluate(async (slug) => {
    const saved = (await window.mapedit.save({
      slug,
      mapObject: {
        mapID: slug,
        title: { ja: '試験用の地図' },
        label: {},
        officialTitle: {},
        author: {},
        era: {},
        createdAt: {},
        contributor: {},
        mapper: {},
        attr: { ja: '© 試験' },
        dataAttr: {},
        description: {},
        license: 'PD',
        dataLicense: 'CC BY-SA',
        reference: '',
        url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
        lang: 'ja',
        imageExtension: 'png',
        width: 400,
        height: 300,
        gcps: [
          [[0, 0], [15550000, 4160000]],
          [[400, 0], [15560000, 4160000]],
          [[400, 300], [15560000, 4150000]],
        ],
        edges: [],
        sub_maps: [],
        strictMode: 'loose',
        vertexMode: 'plain',
        status: 'New',
      },
      tins: [],
    })) as { result?: string; uid?: string };
    if (!saved || saved.result !== 'Success') {
      throw new Error(`map seed failed: ${JSON.stringify(saved)}`);
    }
    return saved.uid as string;
  }, slug);
}

/** 編集の画面を開き、対応点のタブで両側の地図を出す */
async function openMapEditWithMaps(page: Page, slug: string): Promise<string> {
  const uid = await seedMap(page, slug);
  await page.evaluate((uid) => {
    location.hash = `#/mapedit?uid=${encodeURIComponent(uid)}`;
  }, uid);
  await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('editor-save-state')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#mercMap canvas')).toBeVisible({ timeout: 20_000 });
  return uid;
}

async function openPanel(page: Page): Promise<void> {
  await page.getByTestId('plugin-panel-trigger').click();
  await expect(page.getByTestId('plugin-panel-menu')).toBeVisible();
  await page.locator('[data-testid="plugin-panel-row"]').first().click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.querySelector('[data-testid="plugin-panel-frame"]')?.getAttribute('data-state') ?? null,
      ),
    )
    .toBe('shown');
}

/** 窓の幅 ≠ 容器の内幅（scrollbar などの分が差し引かれる）ので、容器の内幅が
    目標に合い、かつ並び（右 320px か下 45% か）がその幅の分け前に落ち着くまで待つ。
    並びの境界は、本文（枠）320px と右の余白を引いても地図側に 480px が残る容器の内幅 */
const PANEL_SIDE_MIN_WIDTH = 808;
/** 広い画面での枠（本文）の幅と、その右の余白 */
const PANEL_FRAME_WIDTH = 320;
const PANEL_SIDE_GAP = 8;

async function setContainerWidth(page: Page, target: number): Promise<void> {
  const sideExpected = target >= PANEL_SIDE_MIN_WIDTH;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const measure = await page.evaluate(() => {
      const container = document.querySelector('.mapedit-body');
      return {
        inner: window.innerWidth,
        container: container?.clientWidth ?? null,
        cls: container?.className ?? '',
      };
    });
    const settled =
      measure.container === target &&
      measure.cls.includes(sideExpected ? 'mapedit-body--side' : 'mapedit-body--stack');
    if (settled) return;
    const offset = measure.container === null ? 0 : measure.inner - measure.container;
    await page.setViewportSize({ width: Math.max(1, target + offset), height: 800 });
    await page.waitForTimeout(250);
  }
  throw new Error(`容器の内幅を ${target}px に合わせられなかった`);
}

/** 地図と容器の寸法 */
async function boxes(page: Page): Promise<{
  container: { x: number; y: number; width: number; height: number } | null;
  column: { x: number; y: number; width: number; height: number } | null;
  panel: { x: number; y: number; width: number; height: number } | null;
  frame: { x: number; y: number; width: number; height: number } | null;
  iframe: { x: number; y: number; width: number; height: number } | null;
}> {
  return page.evaluate(() => {
    const pick = (selector: string) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    return {
      container: pick('.mapedit-body'),
      column: pick('.mapedit-body__main'),
      panel: pick('.mapedit-body__panel'),
      frame: pick('[data-testid="plugin-panel-frame"]'),
      iframe: pick('[data-testid="plugin-panel-frame"] iframe'),
    };
  });
}

/** 両側の地図の中心と縮尺 */
async function views(page: Page): Promise<{
  illst: { center: number[]; zoom: number };
  merc: { center: number[]; zoom: number };
}> {
  return page.evaluate(() => {
    const debug = (
      window as unknown as {
        testDebug: {
          illstMapInfo(): { map: { getView(): { getCenter(): number[]; getZoom(): number } } };
          mercMapInfo(): { map: { getView(): { getCenter(): number[]; getZoom(): number } } };
        };
      }
    ).testDebug;
    const read = (info: () => { map: { getView(): { getCenter(): number[]; getZoom(): number } } }) => {
      const view = info().map.getView();
      return { center: view.getCenter(), zoom: view.getZoom() };
    };
    return { illst: read(debug.illstMapInfo), merc: read(debug.mercMapInfo) };
  });
}

/** 両側の地図の寸法（updateSize を呼んだ後は源の div と一致する） */
async function mapSizes(page: Page): Promise<{ illst: number[]; merc: number[] }> {
  return page.evaluate(() => {
    const debug = (
      window as unknown as {
        testDebug: {
          illstMapInfo(): { map: { getSize(): number[] } };
          mercMapInfo(): { map: { getSize(): number[] } };
        };
      }
    ).testDebug;
    return { illst: debug.illstMapInfo().map.getSize(), merc: debug.mercMapInfo().map.getSize() };
  });
}

async function divSizes(page: Page): Promise<{ illst: number[] | null; merc: number[] | null }> {
  return page.evaluate(() => {
    const size = (id: string) => {
      const el = document.getElementById(id);
      return el ? [el.clientWidth, el.clientHeight] : null;
    };
    return { illst: size('illstMap'), merc: size('mercMap') };
  });
}

/** 地図の寸法が源の div に揃うのを待つ（updateSize が済んだ証拠） */
async function expectMapsMeasured(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const map = await mapSizes(page);
      const div = await divSizes(page);
      const near = (a: number | null | undefined, b: number | null | undefined) =>
        typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 1 : false;
      return (
        near(map.illst[0], div.illst?.[0]) &&
        near(map.illst[1], div.illst?.[1]) &&
        near(map.merc[0], div.merc?.[0]) &&
        near(map.merc[1], div.merc?.[1])
      );
    })
    .toBe(true);
}

/** 枠の iframe とタブに印を付ける。後で sameIdentity で同一性を確かめる */
async function markIdentity(page: Page): Promise<string> {
  return page.evaluate(() => {
    const iframe = document.querySelector('[data-testid="plugin-panel-frame"] iframe');
    const tab = document.querySelector('[data-testid="map-tab-gcps"]');
    const token = Math.random().toString(36).slice(2);
    const mark = (el: Element | null) => {
      if (el) (el as Element & { __panelIdentity?: string }).__panelIdentity = token;
    };
    mark(iframe);
    mark(tab);
    return token;
  });
}

async function sameIdentity(page: Page, token: string): Promise<boolean> {
  return page.evaluate(
    (token) => {
      const iframe = document.querySelector('[data-testid="plugin-panel-frame"] iframe');
      const tab = document.querySelector('[data-testid="map-tab-gcps"]');
      const read = (el: Element | null) => (el as (Element & { __panelIdentity?: string }) | null)?.__panelIdentity;
      return read(iframe) === token && read(tab) === token;
    },
    token,
  );
}

test.beforeEach(async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  // 画面の文言を日本語にして、初回の読み込みから日本語で出す
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
});

/** 補完点が付く地図（lifecycle の「点の数え方」と同じ作り方。strict の三角網で補完点が増える） */
function countingLayerA(): Array<[[number, number], [number, number]]> {
  let state = 7;
  const rnd = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const gcps: Array<[[number, number], [number, number]]> = [];
  for (let i = 0; i < 7; i += 1) {
    for (let j = 0; j < 6; j += 1) {
      const x = 40 + i * 90 + (rnd() - 0.5) * 40;
      const y = 40 + j * 85 + (rnd() - 0.5) * 40;
      gcps.push([[x, y], [15000000 + 100 * x + (rnd() - 0.5) * 30, 4000000 - 100 * y + (rnd() - 0.5) * 30]]);
    }
  }
  const [x, y] = gcps[0][1];
  gcps[0] = [[...gcps[0][0]], [x, y - 2000]];
  return gcps;
}

/** 補完点が付く地図を保存して、対応点のタブで開く */
async function openMapEditWithSupplements(page: Page, slug: string): Promise<string> {
  const uid = await page.evaluate(async ({ slug, layerA }) => {
    const saved = (await window.mapedit.save({
      slug,
      mapObject: {
        mapID: slug,
        title: { ja: '補完点の試験用の地図' },
        label: {},
        officialTitle: {},
        author: {},
        era: {},
        createdAt: {},
        contributor: {},
        mapper: {},
        attr: { ja: '© 試験' },
        dataAttr: {},
        description: {},
        license: 'PD',
        dataLicense: 'CC BY-SA',
        reference: '',
        url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
        lang: 'ja',
        imageExtension: 'png',
        width: 640,
        height: 460,
        gcps: layerA,
        edges: [],
        sub_maps: [],
        strictMode: 'strict',
        vertexMode: 'plain',
        crs: { epsg: 3857 },
        status: 'New',
      },
      tins: [],
    })) as { result?: string; uid?: string };
    if (!saved || saved.result !== 'Success') throw new Error(`map seed failed: ${JSON.stringify(saved)}`);
    return saved.uid as string;
  }, { slug, layerA: countingLayerA() });
  await page.evaluate((mapUid) => {
    location.hash = `#/mapedit?uid=${encodeURIComponent(mapUid)}`;
  }, uid);
  await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('editor-save-state')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#mercMap canvas')).toBeVisible({ timeout: 20_000 });
  return uid;
}

type MapFace = 'illst' | 'merc';

/** 面の地図の中心を合わせて描画を待つ（lifecycle と同型） */
async function centerOn(page: Page, face: MapFace, coord: number[]): Promise<void> {
  await page.evaluate(
    ({ face: f, coord: c }) =>
      new Promise<void>((resolve) => {
        const debug = (window as any).testDebug;
        const info = f === 'illst' ? debug.illstMapInfo() : debug.mercMapInfo();
        const map = info.map;
        let done = false;
        const finish = () => {
          if (!done) {
            done = true;
            resolve();
          }
        };
        map.once('rendercomplete', finish);
        map.getView().setCenter(c);
        map.render();
        setTimeout(finish, 3000);
      }),
    { face, coord },
  );
}

/** 面ごとの文脈メニューの項目（閉じかけの物は除く。lifecycle と同型） */
async function menuTexts(page: Page, face: MapFace): Promise<string[]> {
  const selector = `#${face === 'illst' ? 'illstMap' : 'mercMap'} .ol-ctx-menu-container:not(.ol-ctx-menu-hidden) > ul > li`;
  return page.evaluate(
    (sel) => Array.from(document.querySelectorAll(sel)).map((el) => (el as HTMLElement).innerText.trim()),
    selector,
  );
}

/** 面の文脈メニューの項目を実マウスで押す */
async function clickMenuItem(page: Page, face: MapFace, text: string): Promise<void> {
  const selector = `#${face === 'illst' ? 'illstMap' : 'mercMap'} .ol-ctx-menu-container:not(.ol-ctx-menu-hidden) > ul > li`;
  const item = page.locator(selector).filter({ hasText: text }).first();
  await expect(item).toBeVisible({ timeout: 10_000 });
  const box = await item.boundingBox();
  expect(box, `メニュー項目「${text}」の矩形が取得できない`).not.toBeNull();
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
}

/** 座標を面の地図の画素に直して右クリックする（lifecycle と同型） */
async function rightClickCoord(page: Page, face: MapFace, coord: number[]): Promise<void> {
  const point = await page.evaluate(
    ({ face: f, coord: c, elementId }) => {
      const debug = (window as any).testDebug;
      const info = f === 'illst' ? debug.illstMapInfo() : debug.mercMapInfo();
      info.map.updateSize();
      const pixel = info.map.getPixelFromCoordinate(c);
      const rect = document.getElementById(elementId)!.getBoundingClientRect();
      return { x: rect.left + pixel[0], y: rect.top + pixel[1] };
    },
    { face, coord, elementId: face === 'illst' ? 'illstMap' : 'mercMap' },
  );
  await page.mouse.click(point.x, point.y, { button: 'right' });
}

/** 対応点を 1 組、両側の地図の同じ操作の道（右クリック → マーカー追加）で足す（lifecycle と同型） */
async function addGcpPair(page: Page, xy: [number, number]): Promise<void> {
  const illstCoord = await page.evaluate((target) => {
    const info = (window as any).testDebug.illstMapInfo();
    return info.source.xy2SysCoord(target) as number[];
  }, xy);
  await centerOn(page, 'illst', illstCoord);
  // 手前の入力欄に焦点があったままでは画面の受け口が動かないので、外してから打つ
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await rightClickCoord(page, 'illst', illstCoord);
  await expect
    .poll(async () => (await menuTexts(page, 'illst')).join('|'), { timeout: 10_000 })
    .toContain('マーカー追加');
  await clickMenuItem(page, 'illst', 'マーカー追加');

  const mercPoint = await page.evaluate(({ dx, dy }) => {
    const info = (window as any).testDebug.mercMapInfo();
    const center = info.map.getView().getCenter();
    const pixel = info.map.getPixelFromCoordinate(center);
    const rect = document.getElementById('mercMap')!.getBoundingClientRect();
    return { x: rect.left + pixel[0] + dx, y: rect.top + pixel[1] + dy };
  }, { dx: 30, dy: 20 });
  await page.mouse.click(mercPoint.x, mercPoint.y, { button: 'right' });
  await expect
    .poll(async () => (await menuTexts(page, 'merc')).join('|'), { timeout: 10_000 })
    .toContain('マーカー追加');
  await clickMenuItem(page, 'merc', 'マーカー追加');
}

/** 上帯・下帯の内側（境界線とスクロールバーを除く）に矩形が収まるか */
async function rectInsideBand(page: Page, bandClass: string, selector: string): Promise<{
  inside: boolean;
  band: { top: number; bottom: number; left: number; right: number };
  rect: { top: number; bottom: number; left: number; right: number };
}> {
  return page.evaluate(({ bandClass: cls, selector: sel }) => {
    const band = document.querySelector(cls) as HTMLElement;
    const el = document.querySelector(sel) as HTMLElement;
    const b = band.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const bar = band.offsetWidth - band.clientWidth;
    return {
      inside: r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 && r.left >= b.left - 0.5 && r.right <= b.right - bar + 0.5,
      band: { top: b.top, bottom: b.bottom, left: b.left, right: b.right },
      rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
    };
  }, { bandClass, selector });
}

/**
 * 指で帯の中を上へ撫でて縦に送る（タッチの swipe）。この Electron の試験環境では
 * CDP の wheel 入力が届かない（入力が無視され、wheel イベントすら起きない）ので、
 * 指の動きで送る。撫でる位置は動かない帯の矩形で決め、進むたびに呼び直す
 */
async function swipeUpBand(cdp: CDPSession, x: number, y: number): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  for (let i = 1; i <= 8; i += 1) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: y - i * 12, id: 1 }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test('広い画面では本文幅 320px を右に置き、地図の中心と縮尺を保つ', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMapEditWithMaps(page, 'panel-layout-wide');
  await registerPanel(page, panelManifest());

  const before = await views(page);
  const boxesBefore = await boxes(page);
  expect(boxesBefore.container).not.toBeNull();
  expect(boxesBefore.container!.width).toBeGreaterThanOrEqual(PANEL_SIDE_MIN_WIDTH);

  await openPanel(page);
  await expectMapsMeasured(page);

  const after = await boxes(page);
  // 容器の下端まで枠が収まる
  expect(after.frame).not.toBeNull();
  // 本文（枠）の幅が 320px に届く（余白はその外側の列に載る）
  expect(after.frame!.width).toBeGreaterThanOrEqual(PANEL_FRAME_WIDTH - 1);
  expect(after.frame!.width).toBeLessThanOrEqual(PANEL_FRAME_WIDTH + 1);
  expect(after.panel!.width).toBeGreaterThanOrEqual(PANEL_FRAME_WIDTH + PANEL_SIDE_GAP - 1);
  expect(after.panel!.width).toBeLessThanOrEqual(PANEL_FRAME_WIDTH + PANEL_SIDE_GAP + 1);
  expect(after.panel!.y + after.panel!.height).toBeLessThanOrEqual(after.container!.y + after.container!.height + 1);
  expect(after.frame!.x).toBeGreaterThanOrEqual(after.panel!.x - 1);
  expect(after.frame!.x + after.frame!.width).toBeLessThanOrEqual(after.panel!.x + after.panel!.width + 1);
  // 地図側の列は容器から列（本文 320px と余白の分）を差し引いた幅で、下端まで届く
  expect(after.column!.width).toBeGreaterThanOrEqual(
    after.container!.width - PANEL_FRAME_WIDTH - PANEL_SIDE_GAP - 1,
  );
  expect(after.column!.width).toBeLessThanOrEqual(
    after.container!.width - PANEL_FRAME_WIDTH - PANEL_SIDE_GAP + 1,
  );
  expect(after.column!.height).toBeGreaterThanOrEqual(after.container!.height - 1);
  // 列は枠の列の右に置く
  expect(after.panel!.x).toBeGreaterThanOrEqual(after.column!.x + after.column!.width - 1);
  // 中心と縮尺は保たれる
  const viewsAfter = await views(page);
  expect(viewsAfter.illst.zoom).toBeCloseTo(before.illst.zoom, 6);
  expect(viewsAfter.merc.zoom).toBeCloseTo(before.merc.zoom, 6);
  for (let i = 0; i < 2; i += 1) {
    expect(viewsAfter.illst.center[i]).toBeCloseTo(before.illst.center[i], 3);
    expect(viewsAfter.merc.center[i]).toBeCloseTo(before.merc.center[i], 3);
  }
});

test('狭い画面では下に置き、枠の高さは対応点タブの帯の配分が決める', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 700, height: 800 });
  await openMapEditWithMaps(page, 'panel-layout-narrow');
  await registerPanel(page, panelManifest());

  const before = await views(page);
  const containerBefore = (await boxes(page)).container;
  expect(containerBefore).not.toBeNull();
  expect(containerBefore!.width).toBeLessThan(PANEL_SIDE_MIN_WIDTH);

  await openPanel(page);
  await expectMapsMeasured(page);

  const after = await boxes(page);
  expect(after.frame).not.toBeNull();
  // 列の下に置く（縦に並べる）、容器からはみ出さない
  expect(after.panel!.y).toBeGreaterThanOrEqual(after.column!.y + after.column!.height - 1);
  expect(after.panel!.x).toBeGreaterThanOrEqual(after.container!.x - 1);
  expect(after.panel!.width).toBeGreaterThanOrEqual(after.container!.width - 1);
  expect(after.panel!.y + after.panel!.height).toBeLessThanOrEqual(after.container!.y + after.container!.height + 1);
  // 枠の高さは対応点タブの帯の配分から決まり、45% を超えない
  expect(after.frame!.height).toBeGreaterThanOrEqual(160);
  expect(after.frame!.height).toBeLessThanOrEqual(containerBefore!.height * 0.45 + 1);
  // 中心と縮尺は保たれる
  const viewsAfter = await views(page);
  expect(viewsAfter.illst.zoom).toBeCloseTo(before.illst.zoom, 6);
  expect(viewsAfter.merc.zoom).toBeCloseTo(before.merc.zoom, 6);
});

/** 対応点タブの上下の帯・地図・枠の実測（帯の配分の検算に使う寸法一式） */
async function bandDetail(page: Page): Promise<{
  H: number;
  T: number;
  display: { top: string; bottom: string };
  top: { height: number; natural: number; clamped: boolean; overflowY: string };
  bottom: { height: number; natural: number; clamped: boolean; overflowY: string };
  mapsRow: number;
  illst: number;
  merc: number;
  frame: { height: number; y: number; bottom: number } | null;
  escape: boolean;
}> {
  return page.evaluate(() => {
    const body = document.querySelector('.mapedit-body');
    const main = document.querySelector('.mapedit-body__main');
    const top = document.querySelector('.mapedit-gcp-band--top');
    const bottom = document.querySelector('.mapedit-gcp-band--bottom');
    if (!body || !main || !top || !bottom) throw new Error('missing band elements');
    const content = top.parentElement;
    const contentViewport = main.querySelector(':scope > .mapedit-body__content') ?? content;
    const mapsRow = content?.querySelector(':scope > .row') ?? null;
    const illst = document.getElementById('illstMap');
    const merc = document.getElementById('mercMap');
    const frame = document.querySelector('[data-testid="plugin-panel-frame"]');
    const bandOf = (el: Element) => {
      const html = el as HTMLElement;
      return {
        height: html.clientHeight,
        natural: html.scrollHeight,
        clamped: el.classList.contains('mapedit-gcp-band--clamped'),
        overflowY: getComputedStyle(html).overflowY,
      };
    };
    const frameRect = frame ? frame.getBoundingClientRect() : null;
    return {
      H: (body as HTMLElement).clientHeight,
      T: (main as HTMLElement).clientHeight - ((contentViewport as HTMLElement | null)?.clientHeight ?? 0),
      display: { top: getComputedStyle(top).display, bottom: getComputedStyle(bottom).display },
      top: bandOf(top),
      bottom: bandOf(bottom),
      mapsRow: mapsRow ? mapsRow.getBoundingClientRect().height : -1,
      illst: illst ? illst.clientHeight : -1,
      merc: merc ? merc.clientHeight : -1,
      frame: frameRect
        ? { height: frameRect.height, y: frameRect.y, bottom: frameRect.bottom }
        : null,
      escape: Boolean(document.querySelector('.mapedit-body__content--panel-scroll')),
    };
  });
}

/**
 * 帯の配分を試験側で再計算する。ja・通常倍率では「一度に見せる一組」
 * （先頭のラベルと選択欄・編集レイヤ選択・診断 1 件・補完点 1 項目など）の高さが
 * 基準の 80px・96px を超えない前提。帯の自然高の合計が収まれば制限なし（null）。
 */
function expectedBands(
  H: number,
  T: number,
  topNatural: number,
  bottomNatural: number,
): { top: number | null; bottom: number | null; frame: number } {
  // 地図の行の box 高（境界線を除いて 160px＋下境界線 1px）
  const mapRowBox = 161;
  const pool = H - T - mapRowBox - 160 - 8;
  if (topNatural + bottomNatural <= pool) {
    return {
      top: null,
      bottom: null,
      frame: Math.max(160, Math.min(0.45 * H, H - T - topNatural - bottomNatural - mapRowBox - 8)),
    };
  }
  const topMin = Math.min(topNatural, 80);
  const bottomMin = Math.min(bottomNatural, 96);
  const spreadTop = Math.max(0, pool - topMin - bottomMin);
  const top = Math.min(topNatural, Math.max(topMin, Math.min(144, topMin + spreadTop)));
  const spreadBottom = Math.max(0, pool - top - bottomMin);
  const bottom = Math.min(bottomNatural, Math.max(bottomMin, Math.min(128, bottomMin + spreadBottom)));
  const frame = Math.max(160, Math.min(0.45 * H, H - T - top - bottom - mapRowBox - 8));
  return { top, bottom, frame };
}

test('狭い画面（390×844）では、パネルを開いている間だけ帯を縮めて中を送り、地図に高さを残す', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 390, height: 844 });
  await openMapEditWithMaps(page, 'panel-layout-bands-390');
  await registerPanel(page, panelManifest());

  // 開く前（登録していても枠は無い）は、帯は並びの外で、制限も送りも無い
  const beforeOpen = await bandDetail(page);
  expect(beforeOpen.display.top).toBe('contents');
  expect(beforeOpen.display.bottom).toBe('contents');
  expect(beforeOpen.top.overflowY).toBe('visible');
  expect(beforeOpen.bottom.overflowY).toBe('visible');
  const mapsClosedBefore = (await divSizes(page)).illst![1];

  await openPanel(page);
  await expectMapsMeasured(page);

  const after = await bandDetail(page);
  // 帯の自然高が目標（上 144・下 128）を超えて縮める対象になっていることを先に確かめる
  expect(after.top.natural).toBeGreaterThan(144);
  expect(after.bottom.natural).toBeGreaterThan(128);
  // 帯の配分の検算（ja・通常倍率では一組が基準以下なので expectedBands と一致する）
  const want = expectedBands(after.H, after.T, after.top.natural, after.bottom.natural);
  expect(want.top).not.toBeNull();
  expect(after.top.height).toBeGreaterThanOrEqual(want.top! - 1);
  expect(after.top.height).toBeLessThanOrEqual(want.top! + 1);
  expect(after.bottom.height).toBeGreaterThanOrEqual(want.bottom! - 1);
  expect(after.bottom.height).toBeLessThanOrEqual(want.bottom! + 1);
  expect(after.frame!.height).toBeGreaterThanOrEqual(want.frame - 1);
  expect(after.frame!.height).toBeLessThanOrEqual(want.frame + 1);
  // 390×844 の期待値（上 144・下 128・枠 170）の近傍に収まる
  expect(after.top.height).toBeGreaterThanOrEqual(80);
  expect(after.top.height).toBeLessThanOrEqual(146);
  expect(after.bottom.height).toBeGreaterThanOrEqual(96);
  expect(after.bottom.height).toBeLessThanOrEqual(130);
  // 帯の中を送れる（内容がはみ出している）
  expect(after.top.overflowY).toBe('auto');
  expect(after.bottom.overflowY).toBe('auto');
  expect(after.top.natural).toBeGreaterThan(after.top.height);
  expect(after.bottom.natural).toBeGreaterThan(after.bottom.height);
  // 地図に境界線を除いて 160px 以上が残る
  expect(after.illst).toBeGreaterThanOrEqual(160);
  expect(after.merc).toBeGreaterThanOrEqual(160);
  // 地図は枠と重ならず、viewport の中にある
  const rects = await page.evaluate(() => {
    const rect = (id: string) => document.getElementById(id)!.getBoundingClientRect();
    return {
      illst: rect('illstMap'),
      merc: rect('mercMap'),
      frame: document.querySelector('[data-testid="plugin-panel-frame"]')!.getBoundingClientRect(),
    };
  });
  expect(rects.illst.bottom).toBeLessThanOrEqual(rects.frame.y + 1);
  expect(rects.merc.bottom).toBeLessThanOrEqual(rects.frame.y + 1);
  for (const map of [rects.illst, rects.merc]) {
    expect(map.y).toBeGreaterThanOrEqual(0);
    expect(map.bottom).toBeLessThanOrEqual(844);
    expect(map.x).toBeGreaterThanOrEqual(0);
    expect(map.x + map.width).toBeLessThanOrEqual(390);
  }
  // 下置きの枠は容器の横幅いっぱい（左右の余白 8px ずつを除く）に広がる
  const widths = await page.evaluate(() => ({
    container: document.querySelector('.mapedit-body__panel')!.getBoundingClientRect().width,
    frame: document.querySelector('[data-testid="plugin-panel-frame"]')!.getBoundingClientRect().width,
  }));
  expect(Math.abs(widths.frame - (widths.container - 16))).toBeLessThanOrEqual(1);
  // 枠は 160px 以上・容器高の 45% 以下
  expect(after.frame!.height).toBeGreaterThanOrEqual(160);
  expect(after.frame!.height).toBeLessThanOrEqual(0.45 * after.H + 1);
  // 全体が容器に収まる（通常倍率の 390×844 では退避に頼らない）
  expect(after.escape).toBe(false);
  expect(after.T + after.top.height + after.mapsRow + after.bottom.height + after.frame!.height + 8)
    .toBeLessThanOrEqual(after.H + 1);

  // 閉じたら帯の制限と送りが外れ、並びも地図の高さも開く前と同じに戻る
  await page.getByTestId('plugin-panel-close').click();
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0);
  await expectMapsMeasured(page);
  const closed = await bandDetail(page);
  expect(closed.display.top).toBe('contents');
  expect(closed.display.bottom).toBe('contents');
  expect(closed.top.overflowY).toBe('visible');
  expect(closed.bottom.overflowY).toBe('visible');
  const mapsClosedAfter = (await divSizes(page)).illst![1];
  expect(mapsClosedAfter).toBe(mapsClosedBefore);
});

test('狭い画面（700×800）でも帯を縮めて地図を残し、配分が検算式と一致する', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 700, height: 800 });
  await openMapEditWithMaps(page, 'panel-layout-bands-700');
  await registerPanel(page, panelManifest());

  await openPanel(page);
  await expectMapsMeasured(page);

  const after = await bandDetail(page);
  expect(after.top.natural).toBeGreaterThan(144);
  expect(after.bottom.natural).toBeGreaterThan(128);
  const want = expectedBands(after.H, after.T, after.top.natural, after.bottom.natural);
  expect(want.top).not.toBeNull();
  expect(after.top.height).toBeGreaterThanOrEqual(want.top! - 1);
  expect(after.top.height).toBeLessThanOrEqual(want.top! + 1);
  expect(after.bottom.height).toBeGreaterThanOrEqual(want.bottom! - 1);
  expect(after.bottom.height).toBeLessThanOrEqual(want.bottom! + 1);
  expect(after.frame!.height).toBeGreaterThanOrEqual(want.frame - 1);
  expect(after.frame!.height).toBeLessThanOrEqual(want.frame + 1);
  expect(after.top.height).toBeGreaterThanOrEqual(80);
  expect(after.bottom.height).toBeGreaterThanOrEqual(96);
  expect(after.illst).toBeGreaterThanOrEqual(160);
  expect(after.merc).toBeGreaterThanOrEqual(160);
  expect(after.top.overflowY).toBe('auto');
  expect(after.top.natural).toBeGreaterThan(after.top.height);
  expect(after.bottom.overflowY).toBe('auto');
  expect(after.bottom.natural).toBeGreaterThan(after.bottom.height);
  expect(after.frame!.height).toBeGreaterThanOrEqual(160);
  expect(after.frame!.height).toBeLessThanOrEqual(0.45 * after.H + 1);
  expect(after.escape).toBe(false);
  expect(after.T + after.top.height + after.mapsRow + after.bottom.height + after.frame!.height + 8)
    .toBeLessThanOrEqual(after.H + 1);
  // 下置きの枠は容器の横幅いっぱい（左右の余白 8px ずつを除く）に広がる
  const widths = await page.evaluate(() => ({
    container: document.querySelector('.mapedit-body__panel')!.getBoundingClientRect().width,
    frame: document.querySelector('[data-testid="plugin-panel-frame"]')!.getBoundingClientRect().width,
  }));
  expect(Math.abs(widths.frame - (widths.container - 16))).toBeLessThanOrEqual(1);
});

test('未登録のままの対応点タブの帯は、狭い画面でも制限も送りも加わらない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  let first = true;
  for (const size of [
    { width: 390, height: 844 },
    { width: 700, height: 800 },
  ]) {
    // 同じ画面のまま窓の寸法だけ変えると前のタブ選択が残るので、寸法ごとに初期状態から測り直す
    await page.setViewportSize(size);
    if (!first) {
      await page.evaluate(() => {
        location.hash = '#/';
      });
      await page.reload();
      await page.waitForLoadState('domcontentloaded');
    }
    first = false;
    await openMapEditWithMaps(page, `panel-layout-unregistered-${size.width}`);
    const state = await bandDetail(page);
    // 帯は並びの外（表示上は包む前と同じ並び）で、高さの制限・縦の送り・退避は無い
    expect(state.display.top).toBe('contents');
    expect(state.display.bottom).toBe('contents');
    expect(state.top.overflowY).toBe('visible');
    expect(state.bottom.overflowY).toBe('visible');
    expect(state.escape).toBe(false);
    // 補完点一覧の内部スクロールは元のまま（二重スクロール回避の変更も当たらない）
    const items = await page.evaluate(() => {
      const el = document.querySelector('.map-supplement-list__items');
      return el
        ? { maxHeight: getComputedStyle(el).maxHeight, overflowY: getComputedStyle(el).overflowY }
        : null;
    });
    if (items !== null) {
      expect(items.maxHeight).not.toBe('none');
      expect(items.overflowY).toBe('auto');
    }
  }
});

test('下帯を縮めている間は一覧の二重スクロールを外し、開いた一覧の先頭が見える', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 390, height: 844 });
  await openMapEditWithSupplements(page, 'panel-layout-supplement-390');
  await registerPanel(page, panelManifest());
  await openPanel(page);
  await expectMapsMeasured(page);

  const styles = () =>
    page.evaluate(() => {
      const items = document.querySelector('.map-supplement-list__items');
      return items
        ? { maxHeight: getComputedStyle(items).maxHeight, overflowY: getComputedStyle(items).overflowY }
        : null;
    });

  // 下帯を縮めている間は、一覧の高さ制限と独立した縦送りが外れている（二重の送りを避ける）
  const clamped = await styles();
  expect(clamped).not.toBeNull();
  expect(clamped!.maxHeight).toBe('none');
  expect(clamped!.overflowY).toBe('visible');

  // 一覧を開くと、先頭の説明と格上げの操作が下帯の中に手で送らずに見える
  await page.getByTestId('map-supplement-list-summary').click();
  await expect(page.getByTestId('map-supplement-info').first()).toBeVisible();
  const info = await rectInsideBand(page, '.mapedit-gcp-band--bottom', '[data-testid="map-supplement-info"]');
  expect(info.inside, `info rect ${JSON.stringify(info.rect)} band ${JSON.stringify(info.band)}`).toBe(true);
  const promote = await rectInsideBand(page, '.mapedit-gcp-band--bottom', '[data-testid="map-supplement-promote"]');
  expect(promote.inside).toBe(true);

  // 隠れた内容のある方向に、送りの目印が出る（開いた一覧は下端まで長い。上端は scrollTop 0 なので出ない）
  await expect
    .poll(() =>
      page.evaluate(() => ({
        top: document.querySelector('.mapedit-gcp-band--bottom')!.getAttribute('data-overflow-top'),
        bottom: document.querySelector('.mapedit-gcp-band--bottom')!.getAttribute('data-overflow-bottom'),
      })),
    )
    .toEqual({ top: 'false', bottom: 'true' });

  // 開いた一覧の上から指で撫でても、動くのは下帯だけ（一覧自身の送りはもう無い）
  const itemsCenter = await page.evaluate(() => {
    const items = document.querySelector('.map-supplement-list__items') as HTMLElement;
    const band = document.querySelector('.mapedit-gcp-band--bottom') as HTMLElement;
    const r = items.getBoundingClientRect();
    const b = band.getBoundingClientRect();
    const y = Math.min(r.top + r.height / 2, b.bottom - 10);
    return { x: r.left + r.width / 2, y: Math.max(y, b.top + 10) };
  });
  const cdp = await panelTestApp.app.context().newCDPSession(page);
  try {
    await swipeUpBand(cdp, itemsCenter.x, itemsCenter.y);
    const moved = await page.evaluate(() => {
      const band = document.querySelector('.mapedit-gcp-band--bottom') as HTMLElement;
      const items = document.querySelector('.map-supplement-list__items') as HTMLElement;
      return { bandScrollTop: band.scrollTop, itemsScrollTop: items.scrollTop, windowY: window.scrollY };
    });
    expect(moved.bandScrollTop).toBeGreaterThan(0);
    expect(moved.itemsScrollTop).toBe(0);
    expect(moved.windowY).toBe(0);
  } finally {
    await cdp.detach();
  }

  // 枠を閉じたら、一覧の高さ制限と独立した縦送りは元に戻る
  await page.getByTestId('plugin-panel-close').click();
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0);
  const restored = await styles();
  expect(restored).not.toBeNull();
  expect(restored!.maxHeight).not.toBe('none');
  expect(restored!.overflowY).toBe('auto');
});

test('タブの順送りと逆送りで、帯の中のすべての操作に届き、焦点先は隠れない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 390, height: 844 });
  await openMapEditWithSupplements(page, 'panel-layout-tab-reach');
  await registerPanel(page, panelManifest());
  await openPanel(page);
  await expectMapsMeasured(page);
  // 一覧を開いたままにして、下帯の内容を長くする
  await page.getByTestId('map-supplement-list-summary').click();

  // 上帯・地図・下帯の中の操作を DOM 順に列挙する（枠の中は別の文書なので含まない）。
  // 一覧の開閉（details の summary）も操作のひとつ。ラジオ群は Tab では群の選択中の
  // 1 つにだけ止まる（ほかの選択肢は矢印で移る）。v_show で隠れている操作（例:
  // strict_error のときだけ出る「次のエラー表示」）は Tab で止まらないので、矩形のある物だけを数える
  const stops = await page.evaluate(() => {
    const focusables = (root: Element | null) =>
      root === null
        ? []
        : Array.from(
            root.querySelectorAll<HTMLElement>(
              'button:not([disabled]), select:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
            ),
          )
          .filter((el) => el.getClientRects().length > 0)
          .filter((el) => el.getAttribute('type') !== 'radio' || (el as HTMLInputElement).checked)
          .map((el) => ({
            testid: el.getAttribute('data-testid'),
            label: (el.textContent ?? '').trim().slice(0, 30) || el.getAttribute('aria-label') || el.tagName,
          }));
    return {
      top: focusables(document.querySelector('.mapedit-gcp-band--top')),
      maps: focusables(document.querySelector('.mapedit-gcp-maps')),
      bottom: focusables(document.querySelector('.mapedit-gcp-band--bottom')),
      radios: Array.from(
        document.querySelectorAll<HTMLElement>('.mapedit-gcp-band--bottom input[type="radio"]:not([disabled])'),
      ).map((el) => el.getAttribute('data-testid')),
    };
  });
  expect(stops.top.length).toBeGreaterThan(0);
  expect(stops.bottom.length).toBeGreaterThan(0);
  const all = [...stops.top, ...stops.maps, ...stops.bottom];
  const total = all.length;

  const active = () =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (el === null || el === document.body) return null;
      return {
        testid: el.getAttribute('data-testid'),
        label: (el.textContent ?? '').trim().slice(0, 30) || el.getAttribute('aria-label') || el.tagName,
      };
    });
  const inBandVisible = async () => {
    // 焦点先が帯の中の要素なら、帯の内側に見えていること（隠れないこと）
    return page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (el === null) return true;
      const band = el.closest('.mapedit-gcp-band--clamped');
      if (!band) return true;
      const b = band.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5;
    });
  };

  // 順送り: 上帯の最初の操作から始めて、帯・地図のすべての操作に届く
  await page.evaluate(() => {
    const first = document
      .querySelector('.mapedit-gcp-band--top')!
      .querySelector<HTMLElement>('select, button, input');
    first?.focus();
  });
  const forward: Array<{ testid: string | null; label: string } | null> = [await active()];
  for (let i = 0; i < total; i += 1) {
    await page.keyboard.press('Tab');
    const current = await active();
    expect(current, `${i + 1} 回目の Tab で焦点がなくなった`).not.toBeNull();
    expect(await inBandVisible(), `Tab の焦点先 ${JSON.stringify(current)} が帯の中で隠れている`).toBe(true);
    forward.push(current);
  }
  // 通過した先に、上帯・下帯のすべての操作が含まれる（順不同で照合）
  const labels = new Set(forward.map((s) => `${s!.testid ?? ''}|${s!.label}`));
  for (const stop of [...stops.top, ...stops.bottom]) {
    expect(labels.has(`${stop.testid ?? ''}|${stop.label}`), `Tab で届いていない操作: ${JSON.stringify(stop)}`).toBe(true);
  }

  // 逆送り: 末尾の操作に焦点を移して Shift+Tab で戻る
  await page.evaluate(() => {
    const bands = [
      document.querySelector('.mapedit-gcp-band--top'),
      document.querySelector('.mapedit-gcp-maps'),
      document.querySelector('.mapedit-gcp-band--bottom'),
    ];
    const focusable = (root: Element | null) =>
      root === null
        ? []
        : Array.from(
            root.querySelectorAll<HTMLElement>(
              'button:not([disabled]), select:not([disabled]), input:not([disabled]):not([type="hidden"])',
            ),
          ).filter((el) => el.getClientRects().length > 0);
    const last = bands.flatMap(focusable).at(-1);
    last?.focus();
  });
  const backward: Array<{ testid: string | null; label: string } | null> = [await active()];
  for (let i = 0; i < total - 1; i += 1) {
    await page.keyboard.press('Shift+Tab');
    const current = await active();
    expect(current, `${i + 1} 回目の Shift+Tab で焦点がなくなった`).not.toBeNull();
    expect(await inBandVisible(), `Shift+Tab の焦点先 ${JSON.stringify(current)} が帯の中で隠れている`).toBe(true);
    backward.push(current);
  }
  const backwardLabels = new Set(backward.map((s) => `${s!.testid ?? ''}|${s!.label}`));
  for (const stop of [...stops.top, ...stops.bottom]) {
    expect(backwardLabels.has(`${stop.testid ?? ''}|${stop.label}`), `Shift+Tab で届いていない操作: ${JSON.stringify(stop)}`).toBe(true);
  }

  // ラジオ群は Tab で群に入り、矢印で選択肢を渡る（戻りも含めて strictMode の 3 選択肢すべてへ）
  const radioTestids = new Set(stops.radios);
  const radioCount = await page.locator('.mapedit-gcp-band--bottom input[type="radio"]').count();
  expect(radioCount).toBeGreaterThanOrEqual(stops.radios.length);
  const radioGroup = page.locator('[data-testid="map-error-mode-strict"]');
  await radioGroup.focus();
  const visited: string[] = [];
  for (let i = 0; i < radioCount; i += 1) {
    await page.keyboard.press('ArrowRight');
    visited.push(
      await page.evaluate(() => (document.activeElement as HTMLElement).getAttribute('data-testid') ?? ''),
    );
  }
  const unique = new Set(visited);
  for (const mode of ['map-error-mode-auto', 'map-error-mode-loose', 'map-error-mode-strict'] as const) {
    expect(unique.has(mode), `矢印で ${mode} に移っていない`).toBe(true);
  }
  for (const moved of visited) {
    expect(radioTestids.has(moved), `矢印で移った先が下帯のラジオではない: ${moved}`).toBe(true);
  }
});

test('下帯の中をスワイプで送っても、外側の画面と地図は動かない', async ({ panelTestApp }) => {
  const { app, page } = panelTestApp;
  await page.setViewportSize({ width: 390, height: 844 });
  await openMapEditWithSupplements(page, 'panel-layout-swipe-390');
  await registerPanel(page, panelManifest());
  await openPanel(page);
  await expectMapsMeasured(page);

  const before = await views(page);
  // 下帯の中央に指を置いて、上へ撫でて送る（内容が長いので下帯が先に動く）
  const center = await page.evaluate(() => {
    const band = document.querySelector('.mapedit-gcp-band--bottom') as HTMLElement;
    const r = band.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  // 送る前は、下端にだけ隠れた内容があるので、下端だけに目印が出る
  await expect
    .poll(() =>
      page.evaluate(() => ({
        top: document.querySelector('.mapedit-gcp-band--bottom')!.getAttribute('data-overflow-top'),
        bottom: document.querySelector('.mapedit-gcp-band--bottom')!.getAttribute('data-overflow-bottom'),
      })),
    )
    .toEqual({ top: 'false', bottom: 'true' });
  const cdp = await app.context().newCDPSession(page);
  try {
    await swipeUpBand(cdp, center.x, center.y);
    const scrolled = await page.evaluate(() => {
      const band = document.querySelector('.mapedit-gcp-band--bottom') as HTMLElement;
      return {
        bandScrollTop: band.scrollTop,
        windowY: window.scrollY,
        mainLeft: document.querySelector('.main-content')?.scrollLeft ?? -1,
      };
    });
    expect(scrolled.bandScrollTop).toBeGreaterThan(0);
    // 外側の画面は縦にも横にも動かない
    expect(scrolled.windowY).toBe(0);
    expect(scrolled.mainLeft).toBe(0);
    // 地図の中心と縮尺も変わらない
    const after = await views(page);
    expect(after.illst.zoom).toBeCloseTo(before.illst.zoom, 6);
    expect(after.merc.zoom).toBeCloseTo(before.merc.zoom, 6);

    // 指で下端まで送り切ると、下端の目印は消え、上端にだけ出る
    for (let round = 0; round < 8; round += 1) {
      const reached = await page.evaluate(() => {
        const band = document.querySelector('.mapedit-gcp-band--bottom') as HTMLElement;
        return band.scrollTop + band.clientHeight >= band.scrollHeight - 1;
      });
      if (reached) break;
      await swipeUpBand(cdp, center.x, center.y);
    }
    await expect
      .poll(() =>
        page.evaluate(() => ({
          top: document.querySelector('.mapedit-gcp-band--bottom')!.getAttribute('data-overflow-top'),
          bottom: document.querySelector('.mapedit-gcp-band--bottom')!.getAttribute('data-overflow-bottom'),
        })),
      )
      .toEqual({ top: 'true', bottom: 'false' });
  } finally {
    await cdp.detach();
  }
});

/** CRS の推定と Plan A（変換の形 A）の採用が通る地図（tests/fixtures/j6-crs/fixture-a.json の入力） */
async function openMapEditForAdoption(page: Page, slug: string): Promise<void> {
  const fixturePath = path.resolve(import.meta.dirname, '../fixtures/j6-crs/fixture-a.json');
  const fixtureData = JSON.parse(await readFile(fixturePath, 'utf8')) as {
    title: string;
    wh: [number, number];
    strictMode: string;
    vertexMode: string;
    inputMap: { gcps: unknown; edges?: unknown; crs?: unknown };
  };
  const uid = await page.evaluate(async ({ fixtureData: data, slug: mapSlug }) => {
    const saved = (await window.mapedit.save({
      slug: mapSlug,
      mapObject: {
        mapID: mapSlug,
        title: { ja: data.title },
        label: {},
        officialTitle: {},
        author: {},
        era: {},
        createdAt: {},
        contributor: {},
        mapper: {},
        attr: { ja: '© 試験' },
        dataAttr: {},
        description: {},
        license: 'PD',
        dataLicense: 'CC BY-SA',
        reference: '',
        url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
        lang: 'ja',
        imageExtension: 'png',
        width: data.wh[0],
        height: data.wh[1],
        gcps: data.inputMap.gcps,
        edges: data.inputMap.edges ?? [],
        sub_maps: [],
        strictMode: data.strictMode,
        vertexMode: data.vertexMode,
        crs: data.inputMap.crs,
        status: 'New',
      },
      tins: [],
    })) as { result?: string; uid?: string };
    if (!saved || saved.result !== 'Success') throw new Error(`map seed failed: ${JSON.stringify(saved)}`);
    return saved.uid as string;
  }, { fixtureData, slug });
  await page.evaluate((mapUid) => {
    location.hash = `#/mapedit?uid=${encodeURIComponent(mapUid)}`;
  }, uid);
  await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('editor-save-state')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#mercMap canvas')).toBeVisible({ timeout: 20_000 });
}

test('採用の後に対応点を足すと、新しい診断が上帯の中に手で送らずに見える', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 390, height: 844 });
  await openMapEditForAdoption(page, 'panel-layout-diagnostic-390');
  await registerPanel(page, panelManifest());

  // CRS の推定を開き、推奨の変換の形を採用してから推定のパネルを閉じる（採用の知らせは診断として残る）
  await page.locator('[data-testid="map-function-select"]').selectOption('crs');
  await page.getByTestId('map-edit-estimate-crs').click();
  await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('crs-adopt-recommended').click();
  await expect(page.getByTestId('map-crs-diagnostics')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('crs-panel-close').click();
  // 推定パネルを閉じたので、入口が戻る
  await expect(page.getByTestId('plugin-panel-trigger')).toBeVisible({ timeout: 20_000 });

  // 独自パネルを開く（上帯が縮まる。診断はまだ採用の知らせ 1 件で、下に隠れている状態）
  await openPanel(page);
  await expectMapsMeasured(page);
  const topScrollTop = () =>
    page.evaluate(() => (document.querySelector('.mapedit-gcp-band--top') as HTMLElement).scrollTop);

  // 副機能を CRS の推定からレイヤ編集へ戻す → 更新した行の最初の操作（編集レイヤ選択）と
  // そのラベルが、上帯の中に手で送らずに見える。見せるために帯が自動で送られるので、
  // 落ち着くのを待ってから測る
  await page.locator('[data-testid="map-function-select"]').selectOption('layer');
  await expect
    .poll(async () =>
      (await rectInsideBand(page, '.mapedit-gcp-band--top', '[data-testid="map-layer-select"]')).inside,
      '更新した行の編集レイヤ選択が上帯の中に見えるまで待ったが、隠れたまま')
    .toBe(true);
  const layerLabelInside = () =>
    page.evaluate(() => {
      const select = document.querySelector('[data-testid="map-layer-select"]') as HTMLElement;
      const label = select.parentElement?.querySelector('label');
      const band = document.querySelector('.mapedit-gcp-band--top') as HTMLElement;
      if (!label) return false;
      const b = band.getBoundingClientRect();
      const r = label.getBoundingClientRect();
      return r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5;
    });
  await expect.poll(layerLabelInside, '編集レイヤ選択のラベルが上帯の中に見えるまで待ったが、隠れたまま').toBe(true);

  // 対応点を 1 組、右クリックの道で足す → 採用の知らせは消え、新しい診断
  // （GCP が変更されました…）だけが単独で出る
  await addGcpPair(page, [200, 150]);
  await expect(page.getByTestId('map-crs-diagnostics')).toContainText('GCP が変更されました');

  // 診断全体が、上帯の可視範囲の中に手で送らずに見える
  await expect
    .poll(async () =>
      (await rectInsideBand(page, '.mapedit-gcp-band--top', '[data-testid="map-crs-diagnostics"]')).inside,
      '新しい診断が上帯の中に見えるまで待ったが、隠れたまま')
    .toBe(true);
  // 帯の中を実際に送った証拠（足す前は先頭のままだった）
  await expect.poll(topScrollTop).toBeGreaterThan(0);
});

test('807/808 の境界を往復しても、タブも iframe も作り直さない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 1280, height: 800 });
  // 開いてから容器の内幅（窓の幅とは限らない）を 808px に合わせ、下へ 807 を跨ぎ、上へ戻る
  await openMapEditWithMaps(page, 'panel-layout-crossing');
  await setContainerWidth(page, PANEL_SIDE_MIN_WIDTH);
  await registerPanel(page, panelManifest());
  await openPanel(page);

  const token = await markIdentity(page);
  const before = await views(page);

  // 境界を下へ越える（縦並びになる）
  await setContainerWidth(page, PANEL_SIDE_MIN_WIDTH - 1);
  await expectMapsMeasured(page);
  const crossedDown = await boxes(page);
  expect(crossedDown.panel!.y).toBeGreaterThanOrEqual(
    crossedDown.column!.y + crossedDown.column!.height - 1,
  );
  await expect.poll(() => sameIdentity(page, token)).toBe(true);

  // 境界を上へ越える（右 320px に戻る）
  await setContainerWidth(page, PANEL_SIDE_MIN_WIDTH);
  await expectMapsMeasured(page);
  const crossedUp = await boxes(page);
  expect(crossedUp.panel!.x).toBeGreaterThanOrEqual(crossedUp.column!.x + crossedUp.column!.width - 1);
  await expect.poll(() => sameIdentity(page, token)).toBe(true);

  // 中心と縮尺は保たれる（両方向の通過で再計測しても）
  const viewsAfter = await views(page);
  expect(viewsAfter.illst.zoom).toBeCloseTo(before.illst.zoom, 6);
  expect(viewsAfter.merc.zoom).toBeCloseTo(before.merc.zoom, 6);
  for (let i = 0; i < 2; i += 1) {
    expect(viewsAfter.illst.center[i]).toBeCloseTo(before.illst.center[i], 3);
    expect(viewsAfter.merc.center[i]).toBeCloseTo(before.merc.center[i], 3);
  }
});

test('非表示の行は出さず、無効な行は右の i で理由を読める', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMapEditWithMaps(page, 'panel-layout-reasons');

  // 台帳に該当の無い宣言だけでは入口を出さない
  const ghost = await registerPanel(page, panelManifest({ panels: [{ id: 'ghost', place: 'mapEdit.header' }] }));
  await expect(page.getByTestId('plugin-panel-trigger')).toHaveCount(0);
  await unregisterPanel(page, ghost);

  // 有効な行を 1 つ
  const valid = await registerPanel(page, panelManifest());
  await expect(page.getByTestId('plugin-panel-trigger')).toBeVisible();
  await page.getByTestId('plugin-panel-trigger').click();
  await expect(page.locator('[data-testid="plugin-panel-row"]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await unregisterPanel(page, valid);

  // 無効な行（本文の定義が台帳と一致しない）だけでも、入口と候補は出す
  const broken = await registerPanel(page, panelManifest({ element: 'sample-point-guide-x' }));
  await expect(page.getByTestId('plugin-panel-trigger')).toBeVisible();
  await page.getByTestId('plugin-panel-trigger').click();
  await expect(page.getByTestId('plugin-panel-menu')).toBeVisible();
  const row = page.locator('[data-testid="plugin-panel-row"]').first();
  await expect(row).toBeDisabled();
  await expect(row).toContainText('対応点ガイド');
  const help = page.locator('[data-testid="plugin-panel-row-reason"]');
  await expect(help).toHaveCount(1);
  await expect(help).toHaveAttribute('aria-label', '「対応点ガイド」を使えない理由');
  // 理由の本文は i から開く popover に読める（hover で開く）
  await help.hover();
  await expect(page.locator('.popover .popover-body').last()).toContainText('本文の定義が台帳と一致しません。');
  // 選んでも何も起きない（発行も枠も出ない）
  await row.click({ force: true });
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // 混在: 無効な行の横に台帳に該当の無い行があっても、出すのは無効な行だけ
  await unregisterPanel(page, broken);
  const mixed = await registerPanel(
    page,
    panelManifest({
      element: 'sample-point-guide-x',
      panels: [
        { id: PANEL_REF.panelId, place: 'mapEdit.header' },
        { id: 'ghost', place: 'mapEdit.header' },
      ],
    }),
  );
  void mixed;
  await expect(page.getByTestId('plugin-panel-trigger')).toBeVisible();
  await page.getByTestId('plugin-panel-trigger').click();
  await expect(page.locator('[data-testid="plugin-panel-row"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="plugin-panel-row"]').first()).toBeDisabled();
  await page.keyboard.press('Escape');
});

test('点数の許可が無い台帳では、その理由を読める', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 1280, height: 800 });
  // 台帳の点数の許可を落とした形で読み直す（台帳は設置時に一度だけ読む）
  const ledger = await ledgerOf(page);
  const builds = queryOf(page, 'panelBuilds');
  const params = new URLSearchParams();
  params.set(
    'panelLedger',
    JSON.stringify({ ...ledger, asset: { ...ledger.asset, allowPointCount: false } }),
  );
  if (builds) params.set('panelBuilds', builds);
  await page
    .evaluate((search) => {
      location.search = search;
    }, `?${params.toString()}`)
    .catch(() => {
      // 読み込みの遷移で評価の文脈が壊れることがある（遷移そのものは済んでいる）
    });
  await page.waitForFunction(() => document.readyState === 'complete');

  const uid = await seedMap(page, 'panel-layout-point-count');
  await page.evaluate((uid) => {
    location.hash = `#/mapedit?uid=${encodeURIComponent(uid)}`;
  }, uid);
  await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30_000 });
  await registerPanel(page, panelManifest());
  await expect(page.getByTestId('plugin-panel-trigger')).toBeVisible();
  await page.getByTestId('plugin-panel-trigger').click();
  const row = page.locator('[data-testid="plugin-panel-row"]').first();
  await expect(row).toBeDisabled();
  const help = page.locator('[data-testid="plugin-panel-row-reason"]');
  await expect(help).toHaveAttribute('aria-label', '「対応点ガイド」を使えない理由');
  await help.hover();
  await expect(page.locator('.popover .popover-body').last()).toContainText('点数の利用が許可されていません。');
  await page.keyboard.press('Escape');
});

test('台帳が空なら入口を出さない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 1280, height: 800 });
  // 台帳を載せずに読み直す（配信機能はあるが該当が無い）
  const builds = queryOf(page, 'panelBuilds');
  const params = new URLSearchParams();
  if (builds) params.set('panelBuilds', builds);
  await page
    .evaluate((search) => {
      location.search = search;
    }, `?${params.toString()}`)
    .catch(() => {
      // 読み込みの遷移で評価の文脈が壊れることがある（遷移そのものは済んでいる）
    });
  await page.waitForFunction(() => document.readyState === 'complete');

  const uid = await seedMap(page, 'panel-layout-empty-ledger');
  await page.evaluate((uid) => {
    location.hash = `#/mapedit?uid=${encodeURIComponent(uid)}`;
  }, uid);
  await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30_000 });
  await registerPanel(page, panelManifest());
  await expect(page.getByTestId('plugin-panel-trigger')).toHaveCount(0);
  await expect(page.locator('.mapedit-body__panel')).toHaveCount(0);
});

test('キーボードで開閉し、IME の変換中の Enter は無視する', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMapEditWithMaps(page, 'panel-layout-keyboard');
  await registerPanel(page, panelManifest());

  const trigger = page.getByTestId('plugin-panel-trigger');
  await trigger.focus();
  // Enter で候補を開き、行へ焦点が移る
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('plugin-panel-menu')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (document.activeElement as HTMLElement | null)?.closest('[data-testid="plugin-panel-menu"]') != null,
      ),
    )
    .toBe(true);
  // ArrowDown でも行の間を動ける（1 行なので同じ行に留まる）
  await page.keyboard.press('ArrowDown');
  await expect
    .poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? null))
    .toBe('plugin-panel-row');
  // Space でも選べる
  await page.keyboard.press(' ');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.querySelector('[data-testid="plugin-panel-frame"]')?.getAttribute('data-state') ?? null,
      ),
    )
    .toBe('shown');
  // 開いたら枠の閉じるボタンへ焦点が移る
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null))
    .toBe('plugin-panel-close');

  // 同じ候補を選び直したら、既存の枠へ焦点が戻る
  await trigger.click();
  await page.locator('[data-testid="plugin-panel-row"]').first().click();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null))
    .toBe('plugin-panel-close');

  // Escape で閉じ、入口へ焦点が戻る
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null))
    .toBe('plugin-panel-trigger');

  // IME の変換中の Enter は、開き直しも選びもしない
  await trigger.focus();
  await page.evaluate(() => {
    const trigger = document.querySelector('[data-testid="plugin-panel-trigger"]');
    trigger?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true, cancelable: true }),
    );
  });
  await expect(page.getByTestId('plugin-panel-menu')).toHaveCount(0);

  // 変換中でなければ Enter で開く
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('plugin-panel-menu')).toBeVisible();
  // Escape で候補だけ閉じて入口へ戻る
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('plugin-panel-menu')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null))
    .toBe('plugin-panel-trigger');
});

test('候補が開いている間に Tab で抜けると、候補は閉じる', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMapEditWithMaps(page, 'panel-layout-tab');
  await registerPanel(page, panelManifest());

  await page.getByTestId('plugin-panel-trigger').click();
  await expect(page.getByTestId('plugin-panel-menu')).toBeVisible();
  // Tab は移動を妨げない（候補から次の要素へ）し、移動したら候補は閉じる
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('plugin-panel-menu')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? null))
    .not.toBe('plugin-panel-row');
});

test('候補の外側を押すと、候補は閉じる', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMapEditWithMaps(page, 'panel-layout-outside-click');
  await registerPanel(page, panelManifest());

  await page.getByTestId('plugin-panel-trigger').click();
  await expect(page.getByTestId('plugin-panel-menu')).toBeVisible();
  // 候補でも入口でもない所（地図の外の余白）を押すと閉じる。focusout に頼らず
  // document の捕まえで閉じるので、押した所が焦点を受け取らなくても閉じる
  await page.evaluate(() => {
    const point = document.querySelector('[data-testid="map-tab-gcps"]') ?? document.body;
    (point as HTMLElement).dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true }),
    );
  });
  await expect(page.getByTestId('plugin-panel-menu')).toHaveCount(0);
});

test('390×844 では入口が画面の中にあり、横に流れない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 390, height: 844 });
  await openMapEditWithMaps(page, 'panel-layout-390');
  await registerPanel(page, panelManifest());

  // 入口は viewport の中に完全に収まる
  const trigger = page.getByTestId('plugin-panel-trigger');
  await expect(trigger).toBeVisible();
  const rect = await trigger.boundingBox();
  expect(rect).not.toBeNull();
  expect(rect!.x).toBeGreaterThanOrEqual(0);
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
  // 画面（.main-content）は横にあふれない
  const overflow = await page.evaluate(() => {
    const el = document.querySelector('.main-content');
    return { client: el?.clientWidth ?? null, scroll: el?.scrollWidth ?? null };
  });
  expect(overflow.client).not.toBeNull();
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.client!);
  // キーボードで入口へ移動しても横スクロールは起きない
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await trigger.focus();
  await expect
    .poll(() => page.evaluate(() => document.querySelector('.main-content')?.scrollLeft ?? 0))
    .toBe(0);
  // 押すと候補が開き、ヘッダーは左へずれない
  await trigger.click();
  await expect(page.getByTestId('plugin-panel-menu')).toBeVisible();
  const scrolled = await page.evaluate(() => ({
    left: document.querySelector('.main-content')?.scrollLeft ?? -1,
    headerX: document.querySelector('.editor-action-header')?.getBoundingClientRect().x ?? null,
  }));
  expect(scrolled.left).toBe(0);
  expect(scrolled.headerX).toBe(0);
  // 行を選ぶと、枠は下の 45% のシートとして画面の中に出る
  await page.locator('[data-testid="plugin-panel-row"]').first().click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.querySelector('[data-testid="plugin-panel-frame"]')?.getAttribute('data-state') ?? null,
      ),
    )
    .toBe('shown');
  const panel = (await boxes(page)).panel;
  expect(panel).not.toBeNull();
  expect(panel!.x).toBeGreaterThanOrEqual(0);
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(390);
  expect(panel!.y).toBeGreaterThanOrEqual(0);
  expect(panel!.y + panel!.height).toBeLessThanOrEqual(844);
});

test('本文の iframe は枠の容器を満たし、準備中は隠れる', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMapEditWithMaps(page, 'panel-layout-iframe-size');
  await registerPanel(page, panelManifest());
  await openPanel(page);

  // iframe は本文の容器を満たす（HTML の既定の高さ 150px のままにならない）
  const info = await page.evaluate(() => {
    const iframe = document.querySelector('[data-testid="plugin-panel-frame"] iframe');
    const body = document.querySelector('.plugin-panel-frame__body');
    if (!iframe || !body) return null;
    const rect = iframe.getBoundingClientRect();
    const bodyRect = body.getBoundingClientRect();
    const style = getComputedStyle(iframe);
    return {
      width: rect.width,
      height: rect.height,
      bodyWidth: bodyRect.width,
      bodyHeight: bodyRect.height,
      visibility: style.visibility,
    };
  });
  expect(info).not.toBeNull();
  expect(info!.height).toBeGreaterThanOrEqual(info!.bodyHeight - 2);
  expect(info!.width).toBeGreaterThanOrEqual(info!.bodyWidth - 2);
  expect(info!.visibility).toBe('visible');

  // mounted までの隠し（visibility: hidden）が、動的に作った iframe にも当たることを、
  // 状態を差し替えて確かめる（準備中は実画面では一瞬なので属性で再現する）
  await page.evaluate(() => {
    document.querySelector('.plugin-panel-frame__body')?.setAttribute('data-state', 'preparing');
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const iframe = document.querySelector('[data-testid="plugin-panel-frame"] iframe');
        return iframe ? getComputedStyle(iframe).visibility : null;
      }),
    )
    .toBe('hidden');
  // 戻すとまた見える
  await page.evaluate(() => {
    document.querySelector('.plugin-panel-frame__body')?.setAttribute('data-state', 'shown');
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const iframe = document.querySelector('[data-testid="plugin-panel-frame"] iframe');
        return iframe ? getComputedStyle(iframe).visibility : null;
      }),
    )
    .toBe('visible');
});

test('容器の大きさの監視と並びの再計測は、パネルを開いている間だけ行う', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMapEditWithMaps(page, 'panel-layout-observer-scope');

  const bodyClass = () => page.evaluate(() => document.querySelector('.mapedit-body')?.className ?? '');

  // 登録しないまま窓の幅を狭めても、並びの判定は動かない（既定の並びのまま）。
  // 監視が登録なしにも走っていれば、ここで縦並びに変わる
  await page.setViewportSize({ width: 700, height: 800 });
  await page.waitForTimeout(1000);
  expect(await bodyClass()).toContain('mapedit-body--side');

  // 登録して開くと、開いた時点で並びを測り直し、以後の幅の変化に追従する
  await registerPanel(page, panelManifest());
  await openPanel(page);
  // 700px は広い画面の条件（808px）を満たさないので縦並びになる
  await expect.poll(() => bodyClass(), { timeout: 10_000 }).toContain('mapedit-body--stack');
  await expectMapsMeasured(page);

  // 開いている間の幅の変化にも追従する（境界を上へ越えると右 320px に戻る）
  await setContainerWidth(page, PANEL_SIDE_MIN_WIDTH);
  await expect.poll(() => bodyClass(), { timeout: 10_000 }).toContain('mapedit-body--side');
  await expectMapsMeasured(page);
});

/** ResizeObserver と地図の updateSize の呼び出しを数える（開放・閉鎖・未登録の検証用） */
async function installObserverAndUpdateSizeSpies(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __roBodyActive?: number;
      __roBodyTotal?: number;
      __updateSizeLog?: Array<{ face: string; stack: string }>;
    };
    if (w.__roBodyTotal === undefined) {
      w.__roBodyActive = 0;
      w.__roBodyTotal = 0;
      const OriginalRO = window.ResizeObserver;
      const bodyObservers = new Set<ResizeObserver>();
      window.ResizeObserver = class extends OriginalRO {
        observe(target: Element, options?: ResizeObserverOptions) {
          if (target.classList?.contains('mapedit-body')) {
            bodyObservers.add(this);
            w.__roBodyActive = bodyObservers.size;
            w.__roBodyTotal = (w.__roBodyTotal ?? 0) + 1;
          }
          super.observe(target, options);
        }
        disconnect() {
          if (bodyObservers.delete(this)) {
            w.__roBodyActive = bodyObservers.size;
          }
          super.disconnect();
        }
      } as typeof ResizeObserver;
    }
  });
}

async function attachMapUpdateSizeSpy(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __updateSizeLog?: Array<{ face: string; stack: string }>;
    };
    w.__updateSizeLog = [];
    const debug = (window as unknown as {
      testDebug: {
        illstMapInfo(): { map: { updateSize(): void } };
        mercMapInfo(): { map: { updateSize(): void } };
      };
    }).testDebug;
    for (const [face, info] of [
      ['illst', debug.illstMapInfo()],
      ['merc', debug.mercMapInfo()],
    ] as const) {
      const map = info.map as { updateSize(): void; __spied?: boolean };
      if (map.__spied) continue;
      map.__spied = true;
      const orig = map.updateSize.bind(map);
      map.updateSize = () => {
        w.__updateSizeLog!.push({ face, stack: new Error().stack ?? '' });
        return orig();
      };
    }
  });
}

async function readUpdateSizeCounts(page: Page): Promise<{ total: number; fromMapEdit: number }> {
  return page.evaluate(() => {
    const log = (window as unknown as { __updateSizeLog?: Array<{ face: string; stack: string }> }).__updateSizeLog ?? [];
    const fromMapEdit = log.filter((entry) => /MapEdit-/.test(entry.stack)).length;
    return { total: log.length, fromMapEdit };
  });
}

test('未登録の MapEdit では操作切替や一覧開閉で余分な計測と監視が起きない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  let first = true;
  for (const size of [
    { width: 390, height: 844 },
    { width: 700, height: 800 },
  ]) {
    await page.setViewportSize(size);
    if (!first) {
      await page.evaluate(() => {
        location.hash = '#/';
      });
      await page.reload();
      await page.waitForLoadState('domcontentloaded');
    }
    first = false;
    await installObserverAndUpdateSizeSpies(page);
    await openMapEditWithSupplements(page, `panel-layout-unreg-quiet-${size.width}`);
    await page.waitForTimeout(300);
    await attachMapUpdateSizeSpy(page);

    const roBefore = await page.evaluate(() => {
      const w = window as unknown as { __roBodyTotal?: number; __roBodyActive?: number };
      return {
        total: w.__roBodyTotal ?? 0,
        active: w.__roBodyActive ?? 0,
        bodyClass: document.querySelector('.mapedit-body')?.className ?? '',
      };
    });
    expect(roBefore.total).toBe(0);
    expect(roBefore.active).toBe(0);
    expect(roBefore.bodyClass).toContain('mapedit-body--side');
    expect(roBefore.bodyClass).not.toContain('mapedit-body--stack');

    // タブ切替（対応点 → ベースマップ）で MapEdit 由来の updateSize は 0 回。
    // 地図の部品自身の大きさの見張り（MapEdit の外）が呼ぶ分は、時間によって入るので数えない。
    // 対応点へ戻す時は既存のタブ切替分（両地図 1 回ずつ = 計 2 回）だけ
    await page.getByTestId('map-tab-settings').click();
    await page.waitForTimeout(250);
    expect((await readUpdateSizeCounts(page)).fromMapEdit).toBe(0);
    await page.getByTestId('map-tab-gcps').click();
    await page.waitForTimeout(250);
    expect((await readUpdateSizeCounts(page)).fromMapEdit).toBe(2);

    // 副機能の切替・補完点一覧の開閉・エラーモード変更でも MapEdit 由来の updateSize は 0 回
    await page.evaluate(() => {
      (window as unknown as { __updateSizeLog: unknown[] }).__updateSizeLog = [];
    });
    await page.getByTestId('map-function-select').selectOption('coordinate');
    await page.getByTestId('map-function-select').selectOption('layer');
    await page.getByTestId('map-supplement-list-summary').click();
    await page.getByTestId('map-supplement-list-summary').click();
    await page.getByTestId('map-error-mode-strict').click();
    await page.getByTestId('map-error-mode-loose').click();
    await page.waitForTimeout(300);
    expect((await readUpdateSizeCounts(page)).fromMapEdit).toBe(0);

    // 窓幅を変えても監視は増えず、容器のクラスも既定のまま変わらない
    await page.setViewportSize({ width: size.width - 30, height: size.height });
    await page.waitForTimeout(300);
    await page.setViewportSize(size);
    await page.waitForTimeout(300);
    const roAfter = await page.evaluate(() => {
      const w = window as unknown as { __roBodyTotal?: number; __roBodyActive?: number };
      return {
        total: w.__roBodyTotal ?? 0,
        active: w.__roBodyActive ?? 0,
        bodyClass: document.querySelector('.mapedit-body')?.className ?? '',
      };
    });
    expect(roAfter.total).toBe(0);
    expect(roAfter.active).toBe(0);
    expect(roAfter.bodyClass).toContain('mapedit-body--side');
    expect(roAfter.bodyClass).not.toContain('mapedit-body--stack');
    expect((await readUpdateSizeCounts(page)).fromMapEdit).toBe(0);
  }
});

test('パネルを閉じた後は帯の制限と枠用の監視が外れ、幅や操作を変えても再計測しない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 390, height: 844 });
  await installObserverAndUpdateSizeSpies(page);
  await openMapEditWithSupplements(page, 'panel-layout-close-cleanup');
  await registerPanel(page, panelManifest());
  await attachMapUpdateSizeSpy(page);

  await openPanel(page);
  await expectMapsMeasured(page);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __roBodyActive?: number }).__roBodyActive ?? 0))
    .toBe(1);
  expect(await page.evaluate(() => document.querySelector('.mapedit-body')?.className ?? '')).toContain(
    'mapedit-body--stack',
  );

  // 開いている間の幅変更では枠由来の updateSize が起きる（対照）
  await page.evaluate(() => {
    (window as unknown as { __updateSizeLog: unknown[] }).__updateSizeLog = [];
  });
  await page.setViewportSize({ width: 420, height: 844 });
  await expect.poll(async () => (await readUpdateSizeCounts(page)).fromMapEdit).toBeGreaterThan(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectMapsMeasured(page);

  // パネルを閉じると監視は外れ、クラス・帯制限・一覧の内部スクロールが元に戻る
  await page.getByTestId('plugin-panel-close').click();
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0);
  await expectMapsMeasured(page);
  await page.waitForTimeout(300);

  const closedState = await page.evaluate(() => {
    const w = window as unknown as { __roBodyActive?: number };
    const items = document.querySelector('.map-supplement-list__items');
    return {
      roActive: w.__roBodyActive ?? -1,
      bodyClass: document.querySelector('.mapedit-body')?.className ?? '',
      clamped: document.querySelectorAll('.mapedit-gcp-band--clamped').length,
      measuring: document.querySelectorAll('.mapedit-gcp-band--measuring').length,
      itemsMaxHeight: items ? getComputedStyle(items).maxHeight : null,
      itemsOverflowY: items ? getComputedStyle(items).overflowY : null,
    };
  });
  expect(closedState.roActive).toBe(0);
  expect(closedState.bodyClass).toContain('mapedit-body--side');
  expect(closedState.clamped).toBe(0);
  expect(closedState.measuring).toBe(0);
  expect(closedState.itemsMaxHeight).not.toBe('none');
  expect(closedState.itemsOverflowY).toBe('auto');

  // 閉じた後に窓幅・タブ・副機能・一覧を変えても、枠由来の updateSize とクラス変更は 0 回
  await page.evaluate(() => {
    (window as unknown as { __updateSizeLog: unknown[] }).__updateSizeLog = [];
  });
  await page.setViewportSize({ width: 360, height: 844 });
  await page.waitForTimeout(250);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('map-tab-settings').click();
  await page.waitForTimeout(250);
  expect((await readUpdateSizeCounts(page)).fromMapEdit).toBe(0);
  await page.getByTestId('map-tab-gcps').click();
  await page.waitForTimeout(250);
  // 対応点タブへの復帰分（両地図 1 回ずつ = 計 2 回）だけが起きる
  expect((await readUpdateSizeCounts(page)).fromMapEdit).toBe(2);
  await page.evaluate(() => {
    (window as unknown as { __updateSizeLog: unknown[] }).__updateSizeLog = [];
  });
  await page.getByTestId('map-function-select').selectOption('coordinate');
  await page.getByTestId('map-function-select').selectOption('layer');
  await page.getByTestId('map-supplement-list-summary').click();
  await page.getByTestId('map-supplement-list-summary').click();
  await page.waitForTimeout(300);
  expect((await readUpdateSizeCounts(page)).fromMapEdit).toBe(0);
  expect(await page.evaluate(() => document.querySelector('.mapedit-body')?.className ?? '')).toContain(
    'mapedit-body--side',
  );
});

test('補完点一覧を閉じたときも帯の配分と送りの目印を再計算する', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  // 横並びのステータス帯で普段は収まるが、補完点一覧を開いた時だけ自然高が枠・地図の残りを超える寸法
  await page.setViewportSize({ width: 790, height: 800 });
  await openMapEditWithSupplements(page, 'panel-layout-supplement-toggle-close');
  await registerPanel(page, panelManifest());
  await openPanel(page);
  await expectMapsMeasured(page);

  // 開く前は収まるので制限なし
  const initial = await bandDetail(page);
  expect(initial.bottom.clamped).toBe(false);
  expect(initial.bottom.overflowY).toBe('visible');

  // 一覧を開くと自然高が増えて下帯が縮まり、目印が付き、一覧の二重スクロールが外れる
  await page.getByTestId('map-supplement-list-summary').click();
  await expect.poll(async () => (await bandDetail(page)).bottom.clamped).toBe(true);
  await expect
    .poll(() => page.evaluate(() => document.querySelector('.mapedit-gcp-band--bottom')?.getAttribute('data-overflow-bottom')))
    .toBe('true');

  // 一覧を閉じると再び収まるので制限・目印が外れ、一覧の内部スクロールも元に戻る
  await page.getByTestId('map-supplement-list-summary').click();
  await expect.poll(async () => (await bandDetail(page)).bottom.clamped).toBe(false);
  const afterClose = await page.evaluate(() => {
    const band = document.querySelector('.mapedit-gcp-band--bottom')!;
    const items = document.querySelector('.map-supplement-list__items')!;
    return {
      overflowTop: band.getAttribute('data-overflow-top'),
      overflowBottom: band.getAttribute('data-overflow-bottom'),
      maxHeight: getComputedStyle(items).maxHeight,
      overflowY: getComputedStyle(items).overflowY,
    };
  });
  expect(afterClose.overflowTop).toBeNull();
  expect(afterClose.overflowBottom).toBeNull();
  expect(afterClose.maxHeight).not.toBe('none');
  expect(afterClose.overflowY).toBe('auto');
});

test('計測の途中でパネルを閉じても、測定中の印や帯の制限が残らない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 390, height: 844 });
  await openMapEditWithSupplements(page, 'panel-layout-mid-measure-close');
  await registerPanel(page, panelManifest());
  await openPanel(page);
  await expectMapsMeasured(page);

  // 非同期の測定（--measuring）に入った直後に閉じて、再開後に --clamped が復活しない事を確かめる
  await page.evaluate(() => {
    const topBand = document.querySelector('.mapedit-gcp-band--top')!;
    const w = window as unknown as { __clampedAfterClose?: number };
    w.__clampedAfterClose = 0;
    let closedMidMeasure = false;
    const obs = new MutationObserver(() => {
      if (!closedMidMeasure && topBand.classList.contains('mapedit-gcp-band--measuring')) {
        closedMidMeasure = true;
        (document.querySelector('[data-testid="plugin-panel-close"]') as HTMLButtonElement | null)?.click();
        return;
      }
      if (closedMidMeasure && document.querySelector('[data-testid="plugin-panel-frame"]') === null) {
        if (topBand.classList.contains('mapedit-gcp-band--clamped')) {
          w.__clampedAfterClose = (w.__clampedAfterClose ?? 0) + 1;
        }
      }
    });
    obs.observe(topBand, { attributes: true, attributeFilter: ['class'] });
    (window as unknown as { __midMeasureObs?: MutationObserver }).__midMeasureObs = obs;
    const select = document.querySelector('[data-testid="map-function-select"]') as HTMLSelectElement;
    select.value = 'coordinate';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => {
    const w = window as unknown as { __clampedAfterClose?: number; __midMeasureObs?: MutationObserver };
    w.__midMeasureObs?.disconnect();
    return {
      clampedAfterClose: w.__clampedAfterClose ?? 0,
      measuring: document.querySelectorAll('.mapedit-gcp-band--measuring').length,
      clamped: document.querySelectorAll('.mapedit-gcp-band--clamped').length,
      escape: document.querySelectorAll('.mapedit-body__content--panel-scroll').length,
    };
  });
  expect(after).toEqual({ clampedAfterClose: 0, measuring: 0, clamped: 0, escape: 0 });
});

test('エラーモードの切替で下帯に厳格エラーが出たら、帯の配分を測り直して診断を見せる', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  await page.setViewportSize({ width: 390, height: 844 });
  // 外れ GCP を含む 5 点・strictMode: 'loose' の地図を用意し、厳格へ切替で strict_error を起こす
  const uid = await page.evaluate(async () => {
    const saved = (await window.mapedit.save({
      slug: 'panel-layout-strict-error-390',
      mapObject: {
        mapID: 'panel-layout-strict-error-390',
        title: { ja: '厳格エラーの試験用の地図' },
        label: {},
        officialTitle: {},
        author: {},
        era: {},
        createdAt: {},
        contributor: {},
        mapper: {},
        attr: { ja: '© 試験' },
        dataAttr: {},
        description: {},
        license: 'PD',
        dataLicense: 'CC BY-SA',
        reference: '',
        url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
        lang: 'ja',
        imageExtension: 'png',
        width: 500,
        height: 400,
        gcps: [
          [[100, 100], [15551000, 4159000]],
          [[400, 100], [15554000, 4159000]],
          [[400, 300], [15554000, 4157000]],
          [[100, 300], [15551000, 4157000]],
          [[250, 200], [15556000, 4158000]],
        ],
        edges: [],
        sub_maps: [],
        strictMode: 'loose',
        vertexMode: 'plain',
        status: 'New',
      },
      tins: [],
    })) as { result?: string; uid?: string };
    if (!saved || saved.result !== 'Success') throw new Error(`map seed failed: ${JSON.stringify(saved)}`);
    return saved.uid as string;
  });
  await page.evaluate((mapUid) => {
    location.hash = `#/mapedit?uid=${encodeURIComponent(mapUid)}`;
  }, uid);
  await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('editor-save-state')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#mercMap canvas')).toBeVisible({ timeout: 20_000 });

  await registerPanel(page, panelManifest());
  await openPanel(page);
  await expectMapsMeasured(page);

  await expect(page.locator('[data-testid="gcp-status-bar"] .editor-diagnostic')).toContainText('エラーのため簡易モード');
  const before = await rectInsideBand(page, '.mapedit-gcp-band--bottom', '[data-testid="gcp-status-bar"] .editor-diagnostic');
  expect(before.inside).toBe(false);

  // エラーモードを「厳格」に切り替える（下帯内の診断が「N か所で交差」と「次のエラー表示」に変わる）
  await page.getByTestId('map-error-mode-strict').click();
  await expect(page.locator('[data-testid="gcp-status-bar"] .editor-diagnostic')).toContainText(/三角形が \d+ か所で交差しています/, { timeout: 20_000 });
  await expect(page.locator('[data-testid="gcp-status-bar"] .gcp-error-actions [data-testid="gcp-error-next"]')).toBeVisible();

  // 試験側で帯を送る前に、診断と「次のエラー表示」ボタンの矩形全体が下帯の内側に見えていること
  await expect
    .poll(async () =>
      (await rectInsideBand(page, '.mapedit-gcp-band--bottom', '[data-testid="gcp-status-bar"] .editor-diagnostic')).inside,
      '下帯の strict_error 診断が帯の中に見えるまで待ったが、隠れたまま')
    .toBe(true);
  await expect
    .poll(async () =>
      (await rectInsideBand(page, '.mapedit-gcp-band--bottom', '[data-testid="gcp-status-bar"] .gcp-error-actions [data-testid="gcp-error-next"]')).inside,
      '下帯の「次のエラー表示」ボタンが帯の中に見えるまで待ったが、隠れたまま')
    .toBe(true);

  const afterState = await page.evaluate(() => {
    const band = document.querySelector('.mapedit-gcp-band--bottom') as HTMLElement;
    const diag = document.querySelector('[data-testid="gcp-status-bar"] .editor-diagnostic')!.getBoundingClientRect();
    const btn = document.querySelector('[data-testid="gcp-status-bar"] .gcp-error-actions [data-testid="gcp-error-next"]')!.getBoundingClientRect();
    const active = document.activeElement?.getAttribute('data-testid') ?? null;
    return {
      scrollTop: band.scrollTop,
      overflowTop: band.getAttribute('data-overflow-top'),
      diagTop: diag.top,
      diagBottom: diag.bottom,
      btnBottom: btn.bottom,
      active,
    };
  });
  expect(afterState.scrollTop).toBeGreaterThan(20);
  expect(afterState.overflowTop).toBe('true');
  expect(afterState.diagTop).toBeGreaterThanOrEqual(0);
  expect(afterState.btnBottom).toBeLessThanOrEqual(844);
  expect(afterState.active).toBe('map-error-mode-strict');
});

test('拡大（390×844・1.25 倍）で退避に入っても両地図の高さを保ち、縦送りで操作に届く', async ({ panelTestApp }) => {
  const { app, page } = panelTestApp;
  await page.setViewportSize({ width: 390, height: 844 });
  await openMapEditWithSupplements(page, 'panel-layout-zoom-escape');
  await registerPanel(page, panelManifest());
  await openPanel(page);
  await expectMapsMeasured(page);

  const normal = await bandDetail(page);
  expect(normal.escape).toBe(false);
  expect(normal.illst).toBeGreaterThanOrEqual(160);
  expect(normal.merc).toBeGreaterThanOrEqual(160);

  await setZoomFactor(app, 1.25);
  try {
    await expect.poll(async () => (await bandDetail(page)).escape, { timeout: 10_000 }).toBe(true);
    await expectMapsMeasured(page);

    const escaped = await bandDetail(page);
    expect(escaped.escape).toBe(true);
    // 退避中もタブと余白の合計 T は落ちずに測れている
    expect(escaped.T).toBeGreaterThan(20);
    expect(escaped.top.height).toBeGreaterThanOrEqual(80);
    expect(escaped.bottom.height).toBeGreaterThanOrEqual(96);
    expect(escaped.frame!.height).toBeGreaterThanOrEqual(160);
    // 退避中も両地図の高さは 160px 以上を保つ
    expect(escaped.illst).toBeGreaterThanOrEqual(160);
    expect(escaped.merc).toBeGreaterThanOrEqual(160);

    const rectsAndOverflow = await page.evaluate(() => {
      const illst = document.getElementById('illstMap')!.getBoundingClientRect();
      const merc = document.getElementById('mercMap')!.getBoundingClientRect();
      const scrollContainer = document.querySelector('.mapedit-body__content--panel-scroll') as HTMLElement;
      const mainContent = document.querySelector('.main-content') as HTMLElement;
      return {
        illstHeight: illst.height,
        mercHeight: merc.height,
        docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        mainOverflowX: mainContent.scrollWidth - mainContent.clientWidth,
        contentOverflowX: scrollContainer.scrollWidth - scrollContainer.clientWidth,
        scrollHeight: scrollContainer.scrollHeight,
        clientHeight: scrollContainer.clientHeight,
      };
    });
    expect(rectsAndOverflow.illstHeight).toBeGreaterThanOrEqual(160);
    expect(rectsAndOverflow.mercHeight).toBeGreaterThanOrEqual(160);
    expect(rectsAndOverflow.docOverflowX).toBeLessThanOrEqual(0);
    expect(rectsAndOverflow.mainOverflowX).toBeLessThanOrEqual(0);
    expect(rectsAndOverflow.contentOverflowX).toBeLessThanOrEqual(0);
    expect(rectsAndOverflow.scrollHeight).toBeGreaterThan(rectsAndOverflow.clientHeight);

    // 退避容器を縦に送って、上部操作・両地図・下帯・下の枠にそれぞれ届く
    await page.evaluate(() => {
      const sc = document.querySelector('.mapedit-body__content--panel-scroll') as HTMLElement;
      sc.scrollTop = 0;
    });
    const atTop = await page.evaluate(() => {
      const sc = document.querySelector('.mapedit-body__content--panel-scroll')!.getBoundingClientRect();
      const sel = document.querySelector('[data-testid="map-function-select"]')!.getBoundingClientRect();
      return sel.top >= sc.top - 0.5 && sel.bottom <= sc.bottom + 0.5;
    });
    expect(atTop).toBe(true);

    // 地図まで送ると両地図の 160px が容器内に収まり、枠も下に残る
    await page.evaluate(() => {
      const sc = document.querySelector('.mapedit-body__content--panel-scroll') as HTMLElement;
      const mapsRow = document.querySelector('.mapedit-gcp-maps') as HTMLElement;
      sc.scrollTop = mapsRow.offsetTop;
    });
    const atMaps = await page.evaluate(() => {
      const sc = document.querySelector('.mapedit-body__content--panel-scroll')!.getBoundingClientRect();
      const illst = document.getElementById('illstMap')!.getBoundingClientRect();
      const merc = document.getElementById('mercMap')!.getBoundingClientRect();
      const closeBtn = document.querySelector('[data-testid="plugin-panel-close"]')!.getBoundingClientRect();
      return {
        illstVisibleHeight: Math.min(illst.bottom, sc.bottom) - Math.max(illst.top, sc.top),
        mercVisibleHeight: Math.min(merc.bottom, sc.bottom) - Math.max(merc.top, sc.top),
        closeTop: closeBtn.top,
        closeBottom: closeBtn.bottom,
        vh: window.innerHeight,
      };
    });
    expect(atMaps.illstVisibleHeight).toBeGreaterThanOrEqual(159);
    expect(atMaps.mercVisibleHeight).toBeGreaterThanOrEqual(159);
    expect(atMaps.closeTop).toBeGreaterThanOrEqual(0);
    expect(atMaps.closeBottom).toBeLessThanOrEqual(atMaps.vh);

    // 下端まで送ると下帯が容器内に届く
    await page.evaluate(() => {
      const sc = document.querySelector('.mapedit-body__content--panel-scroll') as HTMLElement;
      sc.scrollTop = sc.scrollHeight;
    });
    const atBottom = await page.evaluate(() => {
      const sc = document.querySelector('.mapedit-body__content--panel-scroll')!.getBoundingClientRect();
      const bar = document.querySelector('[data-testid="gcp-status-bar"]')!.getBoundingClientRect();
      return bar.top < sc.bottom && bar.bottom > sc.top;
    });
    expect(atBottom).toBe(true);
  } finally {
    await setZoomFactor(app, 1.0);
  }
  await expect.poll(async () => (await bandDetail(page)).escape, { timeout: 10_000 }).toBe(false);
  await expectMapsMeasured(page);
  const restored = await bandDetail(page);
  expect(restored.illst).toBeGreaterThanOrEqual(160);
  expect(restored.merc).toBeGreaterThanOrEqual(160);
});

test('全 11 言語で倍率 1 と 1.25 を切り替えても、上帯の先頭ラベルと選択欄が収まり横溢れしない', async ({ panelTestApp }) => {
  const { app, page } = panelTestApp;
  const locales = ['de', 'en', 'es', 'fr', 'id', 'ja', 'ko', 'th', 'vi', 'zh', 'zh-TW'] as const;
  const labels = Object.fromEntries(
    locales.map((code) => {
      const json = JSON.parse(
        readFileSync(path.join(import.meta.dirname, '../../public/locales', code, 'translation.json'), 'utf8'),
      ) as { mapedit: { map_function_select: string } };
      return [code, json.mapedit.map_function_select];
    }),
  ) as Record<(typeof locales)[number], string>;

  await page.setViewportSize({ width: 390, height: 844 });
  await openMapEditWithMaps(page, 'panel-layout-11-locales-zoom');
  await registerPanel(page, panelManifest());
  await openPanel(page);
  await expectMapsMeasured(page);

  const checkTopHeadFits = async (locale: string, zoom: number) => {
    const result = await page.evaluate(() => {
      const sc = document.querySelector('.mapedit-body__content--panel-scroll') as HTMLElement | null;
      if (sc) sc.scrollTop = 0;
      const band = document.querySelector('.mapedit-gcp-band--top') as HTMLElement;
      band.scrollTop = 0;
      const sel = document.querySelector('[data-testid="map-function-select"]') as HTMLElement;
      const label = sel.parentElement?.querySelector('label') as HTMLElement;
      const b = band.getBoundingClientRect();
      const s = sel.getBoundingClientRect();
      const l = label.getBoundingClientRect();
      const bar = band.offsetWidth - band.clientWidth;
      const mainContent = document.querySelector('.main-content') as HTMLElement;
      return {
        labelText: (label.textContent ?? '').trim(),
        labelFits:
          l.top >= b.top - 0.5 &&
          l.bottom <= b.bottom + 0.5 &&
          l.left >= b.left - 0.5 &&
          l.right <= b.right - bar + 0.5,
        selectFits:
          s.top >= b.top - 0.5 &&
          s.bottom <= b.bottom + 0.5 &&
          s.left >= b.left - 0.5 &&
          s.right <= b.right - bar + 0.5,
        bandOverflowX: band.scrollWidth - band.clientWidth,
        mainOverflowX: mainContent.scrollWidth - mainContent.clientWidth,
        docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        illstH: document.getElementById('illstMap')!.clientHeight,
        mercH: document.getElementById('mercMap')!.clientHeight,
      };
    });
    expect(result.labelText, `${locale}@${zoom}x ラベル文言`).toBe(labels[locale as (typeof locales)[number]]);
    expect(result.labelFits, `${locale}@${zoom}x ラベルが上帯から欠ける`).toBe(true);
    expect(result.selectFits, `${locale}@${zoom}x 選択欄が上帯から欠ける`).toBe(true);
    expect(result.bandOverflowX, `${locale}@${zoom}x 上帯横溢れ`).toBeLessThanOrEqual(0);
    expect(result.mainOverflowX, `${locale}@${zoom}x 本文横溢れ`).toBeLessThanOrEqual(0);
    expect(result.docOverflowX, `${locale}@${zoom}x 文書横溢れ`).toBeLessThanOrEqual(0);
    expect(result.illstH, `${locale}@${zoom}x 左地図高さ`).toBeGreaterThanOrEqual(160);
    expect(result.mercH, `${locale}@${zoom}x 右地図高さ`).toBeGreaterThanOrEqual(160);
  };

  try {
    for (const locale of locales) {
      await page.evaluate(
        (lng) => (window as unknown as { testDebug: { changeUiLanguage(l: string): Promise<void> } }).testDebug.changeUiLanguage(lng),
        locale,
      );
      await expect
        .poll(() =>
          page.evaluate(() => {
            const sel = document.querySelector('[data-testid="map-function-select"]');
            return (sel?.parentElement?.querySelector('label')?.textContent ?? '').trim();
          }),
        )
        .toBe(labels[locale]);

      const waitSettled = async (wantEscape: boolean) => {
        await expect
          .poll(
            () =>
              page.evaluate(() => ({
                measuring: document.querySelectorAll('.mapedit-gcp-band--measuring').length,
                escape: Boolean(document.querySelector('.mapedit-body__content--panel-scroll')),
              })),
            { timeout: 10_000 },
          )
          .toEqual({ measuring: 0, escape: wantEscape });
        await expectMapsMeasured(page);
      };

      await waitSettled(false);
      await checkTopHeadFits(locale, 1.0);

      await setZoomFactor(app, 1.25);
      await waitSettled(true);
      await checkTopHeadFits(locale, 1.25);

      await setZoomFactor(app, 1.0);
      await waitSettled(false);
      await checkTopHeadFits(locale, 1.0);
    }
  } finally {
    await setZoomFactor(app, 1.0);
    await page.evaluate(
      () => (window as unknown as { testDebug: { changeUiLanguage(l: string): Promise<void> } }).testDebug.changeUiLanguage('ja'),
    );
  }
});

/** 地図内の道具・凡例・帰属表示・既存点・画像範囲外を除き、elementFromPoint で描画面に届く格子点を選ぶ */
async function pickClearMapPoint(
  page: Page,
  face: MapFace,
  preferLeft = false,
): Promise<{ x: number; y: number; pixelX: number; pixelY: number }> {
  const picked = await page.evaluate(
    ({ f, preferLeftSide }) => {
      const debug = (window as unknown as {
        testDebug: {
          illstMapInfo(): { map: any; source: any };
          mercMapInfo(): { map: any; source: any };
        };
      }).testDebug;
      const mapId = f === 'illst' ? 'illstMap' : 'mercMap';
      const mapEl = document.getElementById(mapId);
      if (!mapEl) return null;
      const info = f === 'illst' ? debug.illstMapInfo() : debug.mercMapInfo();
      const map = info.map;
      map.updateSize();
      const mapRect = mapEl.getBoundingClientRect();
      const blockers = Array.from(
        mapEl.querySelectorAll<HTMLElement>(
          '.map-overlay-tools, .map-legend, .ol-control, .ol-attribution, .layer-switcher, .ol-geocoder',
        ),
      )
        .filter((el) => el.getClientRects().length > 0)
        .map((el) => el.getBoundingClientRect());
      const boundsGeom =
        f === 'illst'
          ? map.getLayers().getArray().find((l: any) => l.get?.('name') === 'overlay')?.getLayers?.().getArray?.()
              .find((l: any) => l.get?.('name') === 'bounds')?.getSource?.()?.getFeatures?.()?.[0]?.getGeometry?.() ?? null
          : null;

      const candidates: Array<{ x: number; y: number; pixelX: number; pixelY: number }> = [];
      for (let py = 12; py <= mapRect.height - 12; py += 10) {
        for (let px = 12; px <= mapRect.width - 12; px += 10) {
          const vx = mapRect.left + px;
          const vy = mapRect.top + py;
          if (vx < 1 || vy < 1 || vx >= window.innerWidth - 1 || vy >= window.innerHeight - 1) continue;
          const blocked = blockers.some(
            (r) => vx >= r.left - 4 && vx <= r.right + 4 && vy >= r.top - 4 && vy <= r.bottom + 4,
          );
          if (blocked) continue;
          const coord = map.getCoordinateFromPixel([px, py]);
          if (!coord) continue;
          if (boundsGeom && !boundsGeom.intersectsCoordinate(coord)) continue;
          const hit = map.forEachFeatureAtPixel([px, py], (ft: unknown) => ft, {
            layerFilter: (layer: any) => layer.get('name') === 'marker' || layer.get('name') === 'edges',
            hitTolerance: 8,
          });
          if (hit) continue;
          const elAt = document.elementFromPoint(vx, vy);
          if (!elAt || !mapEl.contains(elAt)) continue;
          if (elAt.closest('.map-overlay-tools, .map-legend, .ol-control, .ol-attribution, .layer-switcher')) continue;
          candidates.push({ x: vx, y: vy, pixelX: px, pixelY: py });
        }
      }
      if (candidates.length === 0) return null;
      if (preferLeftSide) {
        candidates.sort((a, b) => a.pixelX - b.pixelX || a.pixelY - b.pixelY);
      } else {
        candidates.sort(
          (a, b) =>
            Math.hypot(a.pixelX - mapRect.width / 2, a.pixelY - mapRect.height / 2) -
            Math.hypot(b.pixelX - mapRect.width / 2, b.pixelY - mapRect.height / 2),
        );
      }
      return candidates[0];
    },
    { f: face, preferLeftSide: preferLeft },
  );
  expect(picked, `${face} 面で右クリックできる候補点が見つからない`).not.toBeNull();
  return picked!;
}

/** 開いている右クリックメニュー全体が地図・切取り祖先・viewport すべての内側にあるか */
async function measureContextMenuContainment(page: Page, face: MapFace): Promise<{
  menuRect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  mapRect: { left: number; top: number; right: number; bottom: number };
  insideMap: boolean;
  insideAncestors: boolean;
  insideViewport: boolean;
  itemHit: boolean;
  itemCenter: { x: number; y: number };
}> {
  return page.evaluate((f) => {
    const mapId = f === 'illst' ? 'illstMap' : 'mercMap';
    const mapEl = document.getElementById(mapId)!;
    const menu = mapEl.querySelector('.ol-ctx-menu-container:not(.ol-ctx-menu-hidden)') as HTMLElement | null;
    if (!menu) throw new Error(`open context menu not found on ${f}`);
    const li = Array.from(menu.querySelectorAll('li')).find((el) => el.innerText.trim() === 'マーカー追加') as HTMLElement | undefined;
    if (!li) throw new Error(`マーカー追加 menu item not found on ${f}`);
    const mr = menu.getBoundingClientRect();
    const mapR = mapEl.getBoundingClientRect();
    const lr = li.getBoundingClientRect();
    const cx = lr.left + lr.width / 2;
    const cy = lr.top + lr.height / 2;
    const hitEl = document.elementFromPoint(cx, cy);
    const insideMap =
      mr.left >= mapR.left - 0.5 &&
      mr.right <= mapR.right + 0.5 &&
      mr.top >= mapR.top - 0.5 &&
      mr.bottom <= mapR.bottom + 0.5;
    let insideAncestors = true;
    for (let anc = mapEl.parentElement; anc; anc = anc.parentElement) {
      const st = getComputedStyle(anc);
      const ar = anc.getBoundingClientRect();
      if (st.overflowX !== 'visible') {
        const left = ar.left + anc.clientLeft;
        const right = left + anc.clientWidth;
        if (mr.left < left - 0.5 || mr.right > right + 0.5) insideAncestors = false;
      }
      if (st.overflowY !== 'visible') {
        const top = ar.top + anc.clientTop;
        const bottom = top + anc.clientHeight;
        if (mr.top < top - 0.5 || mr.bottom > bottom + 0.5) insideAncestors = false;
      }
    }
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const insideViewport = mr.left >= -0.5 && mr.top >= -0.5 && mr.right <= vw + 0.5 && mr.bottom <= vh + 0.5;
    return {
      menuRect: { left: mr.left, top: mr.top, right: mr.right, bottom: mr.bottom, width: mr.width, height: mr.height },
      mapRect: { left: mapR.left, top: mapR.top, right: mapR.right, bottom: mapR.bottom },
      insideMap,
      insideAncestors,
      insideViewport,
      itemHit: Boolean(hitEl && li.contains(hitEl)),
      itemCenter: { x: cx, y: cy },
    };
  }, face);
}

/** パネル本文 iframe に出ている対応点の数を返す */
async function panelPointCount(page: Page): Promise<number> {
  const iframeHandle = await page.locator('[data-testid="plugin-panel-frame"] iframe').elementHandle();
  const frame = await iframeHandle?.contentFrame();
  if (!frame) throw new Error('panel iframe not found');
  return frame.evaluate(() => {
    const m = /現在の対応点:\s*(\d+)\s*点/.exec(document.body?.textContent ?? '');
    if (!m) throw new Error(`point count text not found: ${document.body?.textContent}`);
    return Number(m[1]);
  });
}

test('狭い画面でパネルを開いている間だけ右クリックメニューを地図内に収め、実マウスで両面へ点を足せる', async ({ panelTestApp }) => {
  const { app, page } = panelTestApp;
  // 1. 未登録時の右クリックメニューの位置・幅は従来どおり変えない
  await page.setViewportSize({ width: 700, height: 800 });
  await openMapEditWithMaps(page, 'panel-layout-ctx-unreg');
  const unregRightPoint = await page.evaluate(() => {
    const r = document.getElementById('illstMap')!.getBoundingClientRect();
    return { x: r.left + r.width - 60, y: r.top + r.height / 2 };
  });
  await page.mouse.click(unregRightPoint.x, unregRightPoint.y, { button: 'right' });
  await expect.poll(async () => (await menuTexts(page, 'illst')).join('|')).toContain('マーカー追加');
  const unregGeom = await page.evaluate(() => {
    const mapR = document.getElementById('illstMap')!.getBoundingClientRect();
    const menu = document.querySelector('#illstMap .ol-ctx-menu-container:not(.ol-ctx-menu-hidden)') as HTMLElement;
    const mr = menu.getBoundingClientRect();
    return { width: mr.width, leftRel: mr.left - mapR.left, mapWidth: mapR.width };
  });
  expect(unregGeom.width).toBeGreaterThanOrEqual(179);
  // クリック位置の右側にメニュー幅が足りない場合は従来どおり左側へ開く
  expect(unregGeom.leftRel).toBeLessThan(unregGeom.mapWidth - 60);
  await page.mouse.click(unregRightPoint.x - 20, unregRightPoint.y);

  // 2. 狭い 2 寸法（390×844 と 700×800）でパネルを開いた時は、メニューが地図・祖先・viewport の中に収まり、
  // 実マウスで両面に点を置いてパネルの点数が 1 増える
  for (const size of [
    { width: 390, height: 844 },
    { width: 700, height: 800 },
  ]) {
    await page.setViewportSize(size);
    await page.evaluate(() => {
      location.hash = '#/';
    });
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await openMapEditWithSupplements(page, `panel-layout-ctx-real-${size.width}`);
    await registerPanel(page, panelManifest());
    await openPanel(page);
    await expectMapsMeasured(page);

    const beforeDetail = await bandDetail(page);
    expect(beforeDetail.illst).toBeGreaterThanOrEqual(160);
    expect(beforeDetail.merc).toBeGreaterThanOrEqual(160);
    expect(beforeDetail.frame!.height).toBeGreaterThanOrEqual(160);
    const beforeCount = await panelPointCount(page);

    // 左端寄りの座標を選び、左右どちらも画面・地図の外へはみ出さない事を確かめる
    const illstPt = await pickClearMapPoint(page, 'illst', true);
    await page.mouse.click(illstPt.x, illstPt.y, { button: 'right' });
    await expect.poll(async () => (await menuTexts(page, 'illst')).join('|')).toContain('マーカー追加');
    const illstMenu = await measureContextMenuContainment(page, 'illst');
    expect(illstMenu.insideMap, `${size.width}: illst メニューが地図外 ${JSON.stringify(illstMenu)}`).toBe(true);
    expect(illstMenu.insideAncestors, `${size.width}: illst メニューが切取り祖先外`).toBe(true);
    expect(illstMenu.insideViewport, `${size.width}: illst メニューが viewport 外`).toBe(true);
    expect(illstMenu.itemHit, `${size.width}: illst メニュー項目が実マウスで押せない`).toBe(true);
    await page.mouse.click(illstMenu.itemCenter.x, illstMenu.itemCenter.y);
    expect(await panelPointCount(page)).toBe(beforeCount);

    const mercPt = await pickClearMapPoint(page, 'merc', true);
    await page.mouse.click(mercPt.x, mercPt.y, { button: 'right' });
    await expect.poll(async () => (await menuTexts(page, 'merc')).join('|')).toContain('マーカー追加');
    const mercMenu = await measureContextMenuContainment(page, 'merc');
    expect(mercMenu.insideMap, `${size.width}: merc メニューが地図外 ${JSON.stringify(mercMenu)}`).toBe(true);
    expect(mercMenu.insideAncestors, `${size.width}: merc メニューが切取り祖先外`).toBe(true);
    expect(mercMenu.insideViewport, `${size.width}: merc メニューが viewport 外`).toBe(true);
    expect(mercMenu.itemHit, `${size.width}: merc メニュー項目が実マウスで押せない`).toBe(true);
    await page.mouse.click(mercMenu.itemCenter.x, mercMenu.itemCenter.y);
    await expect.poll(() => panelPointCount(page), { timeout: 10_000 }).toBe(beforeCount + 1);
  }

  // 3. 390×844 の 1.25 倍拡大（地図幅が 180px 未満になる条件）でも両面に収まり実マウスで点を足せる
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    location.hash = '#/';
  });
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await openMapEditWithSupplements(page, 'panel-layout-ctx-zoom125');
  await registerPanel(page, panelManifest());
  await openPanel(page);
  await expectMapsMeasured(page);
  await setZoomFactor(app, 1.25);
  try {
    await expect.poll(async () => (await bandDetail(page)).escape, { timeout: 10_000 }).toBe(true);
    await expectMapsMeasured(page);
    await page.evaluate(() => {
      const sc = document.querySelector('.mapedit-body__content--panel-scroll') as HTMLElement;
      const mapsRow = document.querySelector('.mapedit-gcp-maps') as HTMLElement;
      sc.scrollTop = mapsRow.offsetTop;
    });
    const beforeZoomCount = await panelPointCount(page);

    const illstZoomPt = await pickClearMapPoint(page, 'illst', true);
    await page.mouse.click(illstZoomPt.x, illstZoomPt.y, { button: 'right' });
    await expect.poll(async () => (await menuTexts(page, 'illst')).join('|')).toContain('マーカー追加');
    const illstZoomMenu = await measureContextMenuContainment(page, 'illst');
    expect(illstZoomMenu.insideMap, `1.25x illst メニューが地図外 ${JSON.stringify(illstZoomMenu)}`).toBe(true);
    expect(illstZoomMenu.insideAncestors).toBe(true);
    expect(illstZoomMenu.insideViewport).toBe(true);
    expect(illstZoomMenu.itemHit).toBe(true);
    await page.mouse.click(illstZoomMenu.itemCenter.x, illstZoomMenu.itemCenter.y);

    const mercZoomPt = await pickClearMapPoint(page, 'merc', true);
    await page.mouse.click(mercZoomPt.x, mercZoomPt.y, { button: 'right' });
    await expect.poll(async () => (await menuTexts(page, 'merc')).join('|')).toContain('マーカー追加');
    const mercZoomMenu = await measureContextMenuContainment(page, 'merc');
    expect(mercZoomMenu.insideMap, `1.25x merc メニューが地図外 ${JSON.stringify(mercZoomMenu)}`).toBe(true);
    expect(mercZoomMenu.insideAncestors).toBe(true);
    expect(mercZoomMenu.insideViewport).toBe(true);
    expect(mercZoomMenu.itemHit).toBe(true);
    await page.mouse.click(mercZoomMenu.itemCenter.x, mercZoomMenu.itemCenter.y);
    await expect.poll(() => panelPointCount(page), { timeout: 10_000 }).toBe(beforeZoomCount + 1);
  } finally {
    await setZoomFactor(app, 1.0);
  }
});