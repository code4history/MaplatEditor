// パネル（v2）の画面の配置と操作の e2e。
//
// 試験ホスト（helpers/panelHost の worker 単位の fixture が用意する試験ビルド）で、
// 地図の編集の画面（MapEdit）のヘッダーの入口・候補・枠の配置と、広い・狭い画面での
// 地図の再計測、キーボードでの開閉、開けない理由の読み方を確かめる。
// 表示・幅の変更でタブや iframe を作り直さない事も、要素に印を付けて確かめる。
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/panelHost';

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

test('狭い画面では下に容器の高さの 45% を割り当てる', async ({ panelTestApp }) => {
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
  // 下に 45% の高さで割り当て（枠がその高さを占め、余白はその外側に載る）、容器からはみ出さない
  expect(after.frame!.height).toBeGreaterThanOrEqual(containerBefore!.height * 0.45 - 1);
  expect(after.frame!.height).toBeLessThanOrEqual(containerBefore!.height * 0.45 + 1);
  expect(after.panel!.y + after.panel!.height).toBeLessThanOrEqual(after.container!.y + after.container!.height + 1);
  // 列の下に置く（縦に並べる）
  expect(after.panel!.y).toBeGreaterThanOrEqual(after.column!.y + after.column!.height - 1);
  expect(after.panel!.x).toBeGreaterThanOrEqual(after.container!.x - 1);
  expect(after.panel!.width).toBeGreaterThanOrEqual(after.container!.width - 1);
  // 中心と縮尺は保たれる
  const viewsAfter = await views(page);
  expect(viewsAfter.illst.zoom).toBeCloseTo(before.illst.zoom, 6);
  expect(viewsAfter.merc.zoom).toBeCloseTo(before.merc.zoom, 6);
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