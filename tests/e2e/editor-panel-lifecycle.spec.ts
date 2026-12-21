// パネル（v2）の画面の寿命の e2e。
//
// 試験ホスト（tests/fixtures/editor-panel/build.mjs が作る試験ビルド。helpers/panelHost.ts の
// worker 単位の fixture が用意する）の実 Electron の app://bundle の親頁で、地図の編集の
// 画面（MapEdit）を開き、パネルの選択・準備・表示・文書の交代・登録の交代・権利・保存を
// 実際の流れで確かめる。本文は試験用の固定見本配信から届く実物で、iframe の DOM の
// 同一性・発行の回数・失効の回数を追う。main の評価は evalMain だけを使う。
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from './helpers/panelHost';
import { evalMain } from './helpers/evalMain';
// 試験用 preload の橋の型は fixture の PanelTestBridge と共通にする（写しを作らない）
import type { PanelTestBridge } from '../fixtures/editor-panel/bootstrap';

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

/** パネルの宣言を載せた manifest */
function panelManifest(options: {
  id?: string;
  name?: string;
  element?: string;
  panels?: Array<{ id: string; place: string; element?: string }>;
  entitlement?: boolean;
} = {}): Record<string, unknown> {
  return {
    manifestVersion: 1,
    id: options.id ?? PANEL_REF.pluginId,
    version: PANEL_REF.version,
    name: options.name ?? PANEL_NAME,
    kind: 'editor',
    license: 'MIT',
    ...(options.entitlement
      ? { entitlement: { productId: 'example-product', requiredEntitlement: 'example-feature' } }
      : {}),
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

/** パネルの本文が載っている子 frame（試験用配信の別オリジン） */
function bodyFrame(page: Page) {
  return page.frames().find((frame) => frame !== page.mainFrame() && frame.url().startsWith('http://localhost:'));
}

async function bodyText(page: Page): Promise<string> {
  const frame = bodyFrame(page);
  return frame ? frame.evaluate(() => document.body?.textContent ?? '') : '';
}

/** main 側の dialog を常に「はい」（response 0）に答える作り物に替える */
async function autoAnswerDialogs(app: ElectronApplication): Promise<void> {
  await evalMain(app, async ({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
}

/** 枠の状態（preparing・shown・failed）。閉じていれば null */
async function frameState(page: Page): Promise<string | null> {
  return page.evaluate(
    () => document.querySelector('[data-testid="plugin-panel-frame"]')?.getAttribute('data-state') ?? null,
  );
}

/** 枠の iframe に一意の印を付ける。DOM の同一性はこの印で読み比べる
    （page.evaluate は DOM 要素を文字列に変えてしまうので、返り値の比較では確かめられない） */
async function markPanelIframe(page: Page): Promise<string> {
  return page.evaluate(() => {
    const iframe = document.querySelector('[data-testid="plugin-panel-frame"] iframe');
    const token = `panel-iframe-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    iframe?.setAttribute('data-panel-identity', token);
    return token;
  });
}

/** 印を付けた iframe が今も同じ要素か（作り直されていれば印は消えている） */
async function panelIframeIs(page: Page, token: string): Promise<boolean> {
  return page.evaluate(
    (token) =>
      document.querySelector('[data-testid="plugin-panel-frame"] iframe')?.getAttribute('data-panel-identity') ===
      token,
    token,
  );
}

/** 今の焦点の testid（焦点が testid の無い要素にあれば null） */
async function activeTestId(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null);
}

/** 発行・失効の回数を main の側で数える（元の handler を包む。数えるのは配信への IPC だけ） */
async function trackDelivery(app: ElectronApplication): Promise<() => Promise<{ issued: number; revoked: number }>> {
  await evalMain(app, ({ ipcMain }) => {
    const state = globalThis as unknown as {
      __panelDeliveryCounts?: { issued: number; revoked: number };
    };
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
      ._invokeHandlers;
    const originalIssue = handlers.get('panel-test:issue');
    const originalRevoke = handlers.get('panel-test:revoke');
    if (typeof originalIssue !== 'function' || typeof originalRevoke !== 'function') {
      throw new Error('panel-test:issue / panel-test:revoke の handler がない');
    }
    state.__panelDeliveryCounts = { issued: 0, revoked: 0 };
    ipcMain.removeHandler('panel-test:issue');
    ipcMain.handle('panel-test:issue', async (...args: unknown[]) => {
      state.__panelDeliveryCounts!.issued += 1;
      return originalIssue(...args);
    });
    ipcMain.removeHandler('panel-test:revoke');
    ipcMain.handle('panel-test:revoke', async (...args: unknown[]) => {
      state.__panelDeliveryCounts!.revoked += 1;
      return originalRevoke(...args);
    });
  });
  return () =>
    evalMain(
      app,
      () => (globalThis as unknown as { __panelDeliveryCounts: { issued: number; revoked: number } })
        .__panelDeliveryCounts,
    );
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

/** 編集の画面を開き、初期の文書の読み込みが済むのを待つ */
async function openMapEdit(page: Page, uid?: string): Promise<void> {
  await page.evaluate((uid) => {
    location.hash = uid ? `#/mapedit?uid=${encodeURIComponent(uid)}` : '#/mapedit';
  }, uid);
  await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('editor-save-state')).toBeVisible({ timeout: 30_000 });
}

async function openPanel(page: Page): Promise<void> {
  await page.getByTestId('plugin-panel-trigger').click();
  await expect(page.getByTestId('plugin-panel-menu')).toBeVisible();
  await page.locator('[data-testid="plugin-panel-row"]').first().click();
  await expect.poll(() => frameState(page)).toBe('shown');
  await expect(page.locator('[data-testid="plugin-panel-frame"] iframe')).toBeVisible({ timeout: 20_000 });
}

/** 通信欄に本文の点数が出ているか（点数のない本文なら null を返す） */
async function pointCountText(page: Page): Promise<string | null> {
  const frame = bodyFrame(page);
  if (!frame) return null;
  return frame.evaluate(() => {
    const text = document.body?.textContent ?? '';
    const match = /現在の対応点: (\d+) 点/.exec(text);
    return match ? match[1] : null;
  });
}

type MapFace = 'illst' | 'merc';

/** 面ごとの文脈メニューの項目（閉じかけの物は除く。iiif-delivery-editing と同型の選び方） */
async function menuTexts(page: Page, face: MapFace): Promise<string[]> {
  const selector = `#${face === 'illst' ? 'illstMap' : 'mercMap'} .ol-ctx-menu-container:not(.ol-ctx-menu-hidden) > ul > li`;
  return page.evaluate(
    (sel) => Array.from(document.querySelectorAll(sel)).map((el) => (el as HTMLElement).innerText.trim()),
    selector,
  );
}

/** 面の文脈メニューの項目を押す */
async function clickMenuItem(page: Page, face: MapFace, text: string): Promise<void> {
  const selector = `#${face === 'illst' ? 'illstMap' : 'mercMap'} .ol-ctx-menu-container:not(.ol-ctx-menu-hidden) > ul > li`;
  const clicked = await page.evaluate(
    ({ sel, label }) => {
      const items = Array.from(document.querySelectorAll(sel)) as HTMLElement[];
      const target = items.find((el) => el.innerText.trim() === label);
      if (!target) return false;
      target.click();
      return true;
    },
    { sel: selector, label: text },
  );
  expect(clicked, `メニュー項目「${text}」が ${face} 面に見つからない`).toBe(true);
}

/** 面の地図の中心を合わせて描画を待つ（iiif-delivery-editing と同型） */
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

/** 座標を面の地図の画素に直して右クリックする（iiif-delivery-editing と同型） */
async function rightClickCoord(page: Page, face: MapFace, coord: number[]): Promise<void> {
  const point = await page.evaluate(
    ({ face: f, coord: c, elementId }) => {
      const debug = (window as any).testDebug;
      const info = f === 'illst' ? debug.illstMapInfo() : debug.mercMapInfo();
      const pixel = info.map.getPixelFromCoordinate(c);
      const rect = document.getElementById(elementId)!.getBoundingClientRect();
      return { x: rect.left + pixel[0], y: rect.top + pixel[1] };
    },
    { face, coord, elementId: face === 'illst' ? 'illstMap' : 'mercMap' },
  );
  await page.mouse.click(point.x, point.y, { button: 'right' });
}

/** 対応点を 1 組、両側の地図の同じ操作の道（右クリック → マーカー追加）で足す（iiif-delivery-editing と同型） */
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

  // 地図側の空き部分（中心から少しずらす）を右クリックして、対応する地理の点を決める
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

/** 入力欄の外に焦点を移してから、「元に戻す」を打つ */
async function undoWithKeyboard(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('ControlOrMeta+z');
}

async function saveMap(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.getByTestId('editor-save').click();
  await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み/, { timeout: 30_000 });
}

test.beforeEach(async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  // 画面の文言を日本語にして、初回の読み込みから日本語で出す
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  // 窓の既定が狭すぎて対応点の地図が 0px になってしまうので、広く開く
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('新規の未保存の地図でも開けて、閉じると入口へ戻る', async ({ panelTestApp }) => {
  const { app, page } = panelTestApp;
  await openMapEdit(page);
  // 登録しなければ入口は出ない
  await expect(page.getByTestId('plugin-panel-trigger')).toHaveCount(0);

  const delivery = await trackDelivery(app);
  await registerPanel(page, panelManifest());
  await expect(page.getByTestId('plugin-panel-trigger')).toBeVisible();
  await expect(page.getByTestId('plugin-panel-trigger')).toHaveText('プラグインのパネルを選ぶ');

  await openPanel(page);
  // 枠の見出しと提供元、閉じるの文言
  await expect(page.getByTestId('plugin-panel-frame')).toContainText('対応点ガイド');
  await expect(page.getByTestId('plugin-panel-frame')).toContainText('提供元: Point guide provider');
  await expect(page.getByTestId('plugin-panel-close')).toHaveText('閉じる');
  // 開いたら枠の閉じるボタンへ焦点が移る
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null))
    .toBe('plugin-panel-close');
  // 本文の iframe は検査済み URL に使い捨ての乱数を付け、題が付いている
  const ledger = await ledgerOf(page);
  const frame = await page.evaluate(() => {
    const iframe = document.querySelector('[data-testid="plugin-panel-frame"] iframe');
    return {
      src: iframe?.getAttribute('src') ?? null,
      sandbox: iframe?.getAttribute('sandbox') ?? null,
      referrerPolicy: iframe?.getAttribute('referrerpolicy') ?? null,
      title: iframe?.getAttribute('title') ?? null,
    };
  });
  expect(frame.sandbox).toBe('allow-scripts');
  expect(frame.referrerPolicy).toBe('no-referrer');
  expect(frame.title).toBe('対応点ガイド');
  expect(frame.src).toMatch(
    new RegExp(`^${ledger.asset.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/panel/[0-9a-f]+#[0-9a-f]{32}$`),
  );
  // 新規の未保存の地図でも点数の文脈で開き、0 点が届く
  await expect.poll(() => pointCountText(page)).toBe('0');

  // 閉じると入口へ焦点が戻り、発行と失効は 1 回ずつ
  await page.getByTestId('plugin-panel-close').click();
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null))
    .toBe('plugin-panel-trigger');
  expect(await delivery()).toEqual({ issued: 1, revoked: 1 });
});

test('undo・redo・保存では閉じず、点の組を伝える', async ({ panelTestApp }) => {
  const { app, page } = panelTestApp;
  await autoAnswerDialogs(app);
  const mapUid = await seedMap(page, 'panel-lifecycle-map');
  await openMapEdit(page, mapUid);
  const delivery = await trackDelivery(app);
  await registerPanel(page, panelManifest());

  // 対応点のタブで両側の地図を出す
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#mercMap canvas')).toBeVisible({ timeout: 20_000 });

  await openPanel(page);
  const identity = await markPanelIframe(page);
  // 種付けた対応点の 3 組が届いている
  await expect.poll(() => pointCountText(page)).toBe('3');

  // 点を 1 組足すと 4 点が届く
  await addGcpPair(page, [200, 150]);
  await expect.poll(() => pointCountText(page)).toBe('4');

  // undo で 3 点、redo で 4 点に戻る。枠は閉じない
  await undoWithKeyboard(page);
  await expect.poll(() => pointCountText(page)).toBe('3');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => pointCountText(page)).toBe('4');
  await expect(page.getByTestId('plugin-panel-frame')).toBeVisible();

  // 保存しても閉じない。iframe は作り直さない（uid・revision が変わっても）。
  // 保存の操作はメタデータのタブで行う
  await page.getByRole('tab', { name: 'メタデータ編集' }).click();
  await expect(page.getByTestId('map-title')).toBeVisible();
  await page.getByTestId('map-title').fill('保存しても残る地図');
  await saveMap(page);
  await expect(page.getByTestId('plugin-panel-frame')).toBeVisible();
  await expect.poll(() => pointCountText(page)).toBe('4');
  // 同じ DOM 要素かを印で読み比べる
  await expect.poll(() => panelIframeIs(page, identity)).toBe(true);
  // 保存で発行は増えない
  expect((await delivery()).issued).toBe(1);
});

test('下書きの復元から破棄して読み直すと閉じる', async ({ panelTestApp }) => {
  const { app, page } = panelTestApp;
  await autoAnswerDialogs(app);
  const mapUid = await seedMap(page, 'panel-discard-map');
  await registerPanel(page, panelManifest());

  // 一度開いて題を変え、下書きを残す
  await openMapEdit(page, mapUid);
  await page.getByTestId('map-title').fill('下書きを残す地図');
  await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });

  // 「一覧へ戻る」の背面ボタンで戻る（下書きの flush を通る道）。一覧へ行って戻ると下書きが復元される
  await page.getByTestId('editor-back').click();
  await page.waitForFunction(() => location.hash.includes('maplist'));
  await expect
    .poll(
      () => page.evaluate(async (uid) => (await window.assetDrafts.get('map', uid)) != null, mapUid),
      { timeout: 20_000 },
    )
    .toBe(true);
  await openMapEdit(page, mapUid);
  await expect(page.getByTestId('map-title')).toHaveValue('下書きを残す地図', { timeout: 30_000 });

  // 復元された下書きの上でパネルを開く
  const delivery = await trackDelivery(app);
  await openPanel(page);
  await expect.poll(() => pointCountText(page)).toBe('3');

  // 下書きを破棄すると、保存版を読み直すので閉じる
  await page.getByTestId('editor-discard-draft').click();
  await expect(page.getByTestId('map-title')).toHaveValue('試験用の地図', { timeout: 30_000 });
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0, { timeout: 20_000 });
  expect((await delivery()).revoked).toBe(1);
  // 読み直した後は入口だけが残る（自動では開き直さない）
  await expect(page.getByTestId('plugin-panel-trigger')).toBeVisible();
});

test('登録の交代で提供元を引き直し、本文を作り直さない', async ({ panelTestApp }) => {
  const { app, page } = panelTestApp;
  const mapUid = await seedMap(page, 'panel-reregister-map');
  await openMapEdit(page, mapUid);
  const delivery = await trackDelivery(app);

  // 提供元の名で登録する
  const first = await registerPanel(page, panelManifest({ name: '第一の提供元' }));
  await openPanel(page);
  await expect(page.getByTestId('plugin-panel-frame')).toContainText('提供元: 第一の提供元');
  const identity = await markPanelIframe(page);

  // 同じ宣言で提供元の名だけを変えて、同じ刻みで登録し直す（同期再登録）
  await page.evaluate(
    ({ index, manifest }) => {
      const w = window as unknown as { __panelUnregisters?: Array<() => void> };
      w.__panelUnregisters?.[index]?.();
      w.__panelUnregisters?.push(window.maplatEditor.plugins.register(manifest as never, {}));
    },
    { index: first, manifest: panelManifest({ name: '第二の提供元' }) },
  );
  // 枠は閉じず、候補と枠は新しい提供元を示し、本文は作り直さない（印で読み比べる）
  await page.waitForTimeout(500);
  await expect(page.getByTestId('plugin-panel-frame')).toBeVisible();
  await expect(page.getByTestId('plugin-panel-frame')).toContainText('提供元: 第二の提供元');
  await expect.poll(() => panelIframeIs(page, identity)).toBe(true);
  // 通信も作り直さない（発行も失効も増えない）
  expect(await delivery()).toEqual({ issued: 1, revoked: 0 });

  // 候補の一覧も新しい提供元を示す
  await page.getByTestId('plugin-panel-trigger').click();
  await expect(page.getByTestId('plugin-panel-menu')).toContainText('提供元: 第二の提供元');
  await page.keyboard.press('Escape');

  // 解除すると閉じる
  await unregisterPanel(page, 1);
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('plugin-panel-trigger')).toHaveCount(0);
});

test('解除で閉じる', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const mapUid = await seedMap(page, 'panel-unregister-map');
  await openMapEdit(page, mapUid);
  const index = await registerPanel(page, panelManifest());
  await openPanel(page);
  await unregisterPanel(page, index);
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('plugin-panel-trigger')).toHaveCount(0);
});

test('権利の再検査で拒否に変わると閉じ、入口が消えた分は題へ焦点が移る', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const mapUid = await seedMap(page, 'panel-entitlement-map');
  await openMapEdit(page, mapUid);
  // 検証器の答えと知らせは試験の側で制御する
  await page.evaluate(() => {
    const w = window as unknown as {
      __panelVerifier?: { allowed: boolean; notify(): void };
    };
    w.__panelVerifier = {
      allowed: true,
      notify: () => {},
    };
    window.maplatEditor.plugins.setEntitlementVerifier({
      verify: async () =>
        (w.__panelVerifier!.allowed ? { allowed: true } : { allowed: false, code: 'plan' }),
      subscribe: (listener: () => void) => {
        (w.__panelVerifier as { notify(): void }).notify = listener;
        return () => {};
      },
    });
  });
  await registerPanel(page, panelManifest({ entitlement: true }));
  await expect
    .poll(() => page.evaluate(() => window.maplatEditor.plugins.list().map((entry) => entry.state)))
    .toEqual(['active']);
  await openPanel(page);

  // 拒否に変えると再検査が走って blocked になり、枠も入口も消える
  await page.evaluate(() => {
    const w = window as unknown as { __panelVerifier?: { allowed: boolean; notify(): void } };
    w.__panelVerifier!.allowed = false;
    w.__panelVerifier!.notify();
  });
  await expect
    .poll(() => page.evaluate(() => window.maplatEditor.plugins.list().map((entry) => entry.state)))
    .toEqual(['blocked']);
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('plugin-panel-trigger')).toHaveCount(0);
  // 入口も枠も消えたので、画面の見出しへ焦点が移る（題だけが一時的に tab の停止を受け持つ）
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = document.activeElement;
        return active instanceof HTMLElement
          ? {
              tag: active.tagName,
              tabindex: active.getAttribute('tabindex'),
              text: (active.textContent ?? '').trim(),
            }
          : null;
      }),
    )
    .toMatchObject({ tag: 'STRONG', tabindex: '-1', text: '試験用の地図' });
  // 焦点が別へ移ると題の tabindex は戻る
  await page.getByTestId('map-title').click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const title = document.querySelector('.editor-action-header strong');
        return title instanceof HTMLElement ? title.getAttribute('tabindex') : null;
      }),
    )
    .toBeNull();
});

test('推定のパネルを開いたら閉じ、閉じても再開しない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const mapUid = await seedMap(page, 'panel-crs-map');
  await openMapEdit(page, mapUid);
  await registerPanel(page, panelManifest());
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
  // 副機能選択の「CRS の推定」の行に置き換えてから（tests/e2e/j6-t5-crs-estimation.spec.ts と同じ道）
  await page.getByTestId('map-function-select').selectOption('crs');
  await expect(page.getByTestId('map-edit-estimate-crs')).toBeVisible();

  await openPanel(page);
  await expect(page.getByTestId('plugin-panel-frame')).toBeVisible();
  // 推定を開くと独自パネルは閉じ、入口も消える
  await page.getByTestId('map-edit-estimate-crs').click();
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('plugin-panel-trigger')).toHaveCount(0);
  // 推定のパネルを閉じても、独自パネルは自動では開き直さない
  await expect(page.getByTestId('crs-estimation-panel')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('crs-panel-close').click();
  await expect(page.getByTestId('plugin-panel-trigger')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0);
});

test('転送を仕掛けた配信で時間切れになり、再試行だけで直る', async ({ panelTestApp }) => {
  const { app, page } = panelTestApp;
  const mapUid = await seedMap(page, 'panel-redirect-map');
  await openMapEdit(page, mapUid);
  const delivery = await trackDelivery(app);
  await registerPanel(page, panelManifest());
  // 配信に 302 を注入する（送出直前の検査で遮断され、実行不能な 4xx になる）
  await page.evaluate(() => {
    (
      window as unknown as { __maplatPanelTest?: PanelTestBridge }
    ).__maplatPanelTest!.armRedirect({ status: 302, location: 'http://localhost:9/redirect-target' });
  });

  await page.getByTestId('plugin-panel-trigger').click();
  await page.locator('[data-testid="plugin-panel-row"]').first().click();
  // 準備のうちに本文は届かず、選択から mounted までの期限が切れて失敗になる
  await expect.poll(() => frameState(page), { timeout: 40_000 }).toBe('failed');
  await expect(page.getByTestId('plugin-panel-failure')).toContainText('準備が時間内に終わりませんでした。');
  await expect(page.getByTestId('plugin-panel-retry')).toHaveText('再試行');
  // 期限の切れた本文は破棄され、失効の要求が出ている
  expect((await delivery()).revoked).toBeGreaterThanOrEqual(1);

  // 手動の再試行だけで新しい世代が始まる（注入は使い切りなので今度は届く）
  await page.getByTestId('plugin-panel-retry').click();
  await expect.poll(() => frameState(page)).toBe('shown');
  await expect.poll(() => pointCountText(page)).toBe('3');
});
test('失敗・再試行の後は焦点が body に落ちず、枠の中で再試行と閉じるへ移る', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const mapUid = await seedMap(page, 'panel-focus-fail');
  await openMapEdit(page, mapUid);
  await registerPanel(page, panelManifest());
  await openPanel(page);

  // 本文の中へ焦点を移す（iframe が親の文書で焦点を受け持つ）
  const body = bodyFrame(page);
  expect(body).toBeDefined();
  await body!.locator('body').click();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.tagName ?? null))
    .toBe('IFRAME');

  // 本文を再読み込みで失敗させる（failure:document → 枠は failed）
  await body!.evaluate(() => {
    location.reload();
  }).catch(() => {
    // 再読込で実行文脈が消えることがある
  });
  await expect.poll(() => frameState(page), { timeout: 20_000 }).toBe('failed');
  // 焦点は body に落ちず、枠の中の再試行へ移る
  await expect.poll(() => activeTestId(page)).toBe('plugin-panel-retry');

  // 再試行を押すと準備に戻る。その間の焦点は閉じるへ移り、表示されてもそのまま
  await page.getByTestId('plugin-panel-retry').click();
  await expect.poll(() => frameState(page), { timeout: 20_000 }).toBe('shown');
  await expect.poll(() => activeTestId(page)).toBe('plugin-panel-close');

  // 地図など別の場所にある焦点は奪わない（枠の外の入力欄に移して確かめる）
  await page.getByTestId('map-title').focus();
  expect(await activeTestId(page)).toBe('map-title');
  const shownBody = bodyFrame(page);
  await shownBody!.evaluate(() => {
    location.reload();
  }).catch(() => {
    // 再読込で実行文脈が消えることがある
  });
  await expect.poll(() => frameState(page), { timeout: 20_000 }).toBe('failed');
  await expect.poll(() => activeTestId(page)).toBe('map-title');
});

test('本文の中の Escape は SDK から close として届き、入口へ焦点が戻る', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const mapUid = await seedMap(page, 'panel-escape-body');
  await openMapEdit(page, mapUid);
  await registerPanel(page, panelManifest());
  await openPanel(page);
  // 枠の閉じるボタンへ焦点が移っていることを先に確かめておく
  await expect.poll(() => activeTestId(page)).toBe('plugin-panel-close');

  // 本文の iframe の中へ焦点を移して Escape を押す（本文 SDK が close として送る）
  const body = bodyFrame(page);
  expect(body).toBeDefined();
  await body!.locator('body').click();
  await page.keyboard.press('Escape');
  // 枠は閉じ、焦点は body に落ちず入口へ戻る
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0);
  await expect.poll(() => activeTestId(page)).toBe('plugin-panel-trigger');
});

test('選択中の行だけが消えても、入口が残っていれば入口へ焦点が戻る', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const mapUid = await seedMap(page, 'panel-vanish-one');
  await openMapEdit(page, mapUid);
  // 2 行（alpha と beta）を出す
  const alpha = await registerPanel(page, panelManifest());
  await registerPanel(page, panelManifest({ id: '@example/beta', name: '第二の行' }));
  await page.getByTestId('plugin-panel-trigger').click();
  await expect(page.getByTestId('plugin-panel-menu')).toBeVisible();
  await expect(page.locator('[data-testid="plugin-panel-row"]')).toHaveCount(2);

  // 1 行目（alpha）を開く
  await page.locator('[data-testid="plugin-panel-row"]').first().click();
  await expect.poll(() => frameState(page)).toBe('shown');
  await expect.poll(() => activeTestId(page)).toBe('plugin-panel-close');

  // 選択中の alpha だけを解除する。枠は閉じるが、beta の行が残るので入口も残る
  await unregisterPanel(page, alpha);
  await expect(page.getByTestId('plugin-panel-frame')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('plugin-panel-trigger')).toBeVisible();
  // 焦点は body に落ちず、入口へ戻る
  await expect.poll(() => activeTestId(page)).toBe('plugin-panel-trigger');
});

test('新規の未保存の地図の初回保存で uid が変わっても閉じない', async ({ panelTestApp }) => {
  const { app, page } = panelTestApp;
  await autoAnswerDialogs(app);

  await openMapEdit(page);
  // 必須の欄を埋める（title / slug / コピーライト）。画像は未登録のまま
  // （初回保存での uid の確定と枠の保持を見るのが目的で、地図の内容は問わない）
  await page.getByTestId('map-title').fill('初回保存でも残る地図');
  await page.getByTestId('map-slug').fill(`panel-first-save-${Date.now()}`);
  await expect(page.getByText('使用できます')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('map-attr').fill('© 試験');

  // パネルを開く（初回保存の前に）
  await registerPanel(page, panelManifest());
  await openPanel(page);
  const identity = await markPanelIframe(page);
  await expect.poll(() => pointCountText(page)).toBe('0');

  // 初回の保存で uid・revision が確定しても、枠は閉じず本文も作り直さない
  await saveMap(page);
  await expect(page.getByTestId('plugin-panel-frame')).toBeVisible();
  await expect.poll(() => frameState(page)).toBe('shown');
  await expect.poll(() => panelIframeIs(page, identity)).toBe(true);
  await expect.poll(() => pointCountText(page)).toBe('0');
});
