// プラグインの操作（地図の編集の画面のヘッダーのボタンと、アセットの一覧の行のメニュー）の e2e。
//
// ホストを模す: 試験のコードが renderer で window.maplatEditor.plugins.register(manifest, impl) を呼ぶ
// （helpers/pluginHost.ts）。何も登録しない窓は、デスクトップ版と同じ姿である。
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { launch } from './helpers/launchIsolated';
import { captureNativeConfirmation } from './helpers/nativeConfirmation';
import { readOperationNotice } from './helpers/operationNotice';
import { pickImageToken } from './helpers/pickedImage';
import {
  examplePluginCalls,
  registerExamplePlugin,
  reportExampleProgress,
  reregisterExamplePlugin,
  setExampleAnswers,
  setExampleRun,
  settleExampleCanRun,
  settleExampleRun,
  unregisterExamplePlugin,
  type ExampleActionSpec,
} from './helpers/pluginHost';
import { takeScreenshot } from './helpers/screenshot';

const PLUGIN = '@example/storage';
const ACTION_NAME = `${PLUGIN}/move`;
const TITLE = { ja: '外の置き場へ移す', en: 'Move to external storage' };
// 編集中の状態を残して読み直さなかった時に出す知らせ（label は操作の題）
const KEPT_NOTICE =
  '「外の置き場へ移す」は済みましたが、編集中の内容を残すため、表示を読み直していません。保存するときに、保存済みの内容が変わっていれば、どちらを残すかを尋ねます。';
const CONFIRM = { ja: 'この画像を外の置き場へ移します。よろしいですか。', en: 'Move this image to external storage?' };
const MAP_SLUG = 'plugin-actions-map';
const ASSET_SLUG = 'plugin-actions-asset';

const headerAction: ExampleActionSpec = {
  id: 'move',
  title: TITLE,
  places: ['mapEdit.header'],
  confirm: { message: CONFIRM, destructive: true },
};
const rowAction: ExampleActionSpec = { ...headerAction, places: ['assetList.row'] };
const mapRowAction: ExampleActionSpec = { ...headerAction, places: ['mapList.row'] };
const appHeaderAction: ExampleActionSpec = { ...headerAction, places: ['appList.header'] };

// 同じ大きさ（1×1）の、別の絵 2 枚。地図タイル URL として使う
const PICTURE_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
const PICTURE_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==';

/** ほかの書き手として、保存版の地図タイル URL を別の絵に替え、対応点の並びを逆にして保存する */
const storeOtherPicture = (page: Page, mapUid: string) =>
  page.evaluate(async ({ uid, url }) => {
    const stored = (await window.mapedit.request(uid)) as any;
    const mapObject = { ...stored, url, gcps: [...stored.gcps].reverse() };
    const saved = await window.mapedit.save({ uid, slug: stored.mapID, mapObject, tins: [], expectedRevision: stored.revision } as any);
    return (saved as any)?.result as string;
  }, { uid: mapUid, url: PICTURE_B });

interface Session {
  app: ElectronApplication;
  page: Page;
  e2eRoot: string;
  mapUid: string;
}

/** 隔離した root で起動し、日本語にして、保存済みの地図を 1 件用意する（タイルの URL と対応点の初期値は省ける） */
async function start(prefix: string, seed: { url?: string; gcps?: unknown[] } = {}): Promise<Session> {
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), prefix));
  const { app, page } = await launch(e2eRoot);
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  const mapUid = await page.evaluate(async ({ slug, mapUrl, mapGcps }) => {
    const saved = await window.mapedit.save({ slug, mapObject: {
      mapID: slug, title: { ja: '試験用の地図' }, label: {},
      officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: '© 試験' }, dataAttr: {}, description: {}, license: 'PD', dataLicense: 'CC BY-SA',
      reference: '', url: mapUrl, lang: 'ja', imageExtension: 'png', width: 400, height: 300,
      // 従来の方式の地図は、最初の GCP の編集で移行を勧める窓が出て履歴も増えるので、新しい方式の地図にする
      crs: { epsg: 3857 },
      gcps: mapGcps, edges: [], sub_maps: [], strictMode: 'loose', vertexMode: 'plain', status: 'New',
    } as any, tins: [] });
    if (!saved || saved.result !== 'Success') throw new Error(`map seed failed: ${JSON.stringify(saved)}`);
    return saved.uid as string;
  }, { slug: MAP_SLUG, mapUrl: seed.url ?? '', mapGcps: seed.gcps ?? [] });
  return { app, page, e2eRoot, mapUid };
}

async function openMap(page: Page, mapUid: string): Promise<void> {
  await page.evaluate((uid) => { location.hash = `#/mapedit?uid=${uid}`; }, mapUid);
  await expect(page.getByTestId('map-upload-image')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('map-title')).toHaveValue('試験用の地図', { timeout: 30_000 });
}

/** 架空のアセットを 1 件用意して、一覧を開く。アセットの uid を返す */
async function openAssetsWithOne(session: Session): Promise<string> {
  const { app, page, e2eRoot } = session;
  const imagePath = path.join(e2eRoot, 'sample.png');
  const { Jimp } = await import('jimp');
  await new Jimp({ width: 64, height: 48, color: 0x3366ccff }).write(imagePath as `${string}.${string}`);
  await page.evaluate(() => { location.hash = '#/assets'; });
  await expect(page.locator('[data-master-detail="image-asset"]')).toBeVisible();
  const token = await pickImageToken(app, page, imagePath);
  const seeded = await page.evaluate(async ({ pickedToken, slug }) => window.imageAssets.add({
    slug, title: { ja: '試験用アセット' }, lang: 'ja', sourceName: 'sample.png', token: pickedToken,
  }), { pickedToken: token, slug: ASSET_SLUG });
  expect(seeded.result).toBe('Success');
  await page.reload();
  await expect(page.getByTestId(`asset-row-${ASSET_SLUG}`)).toBeVisible({ timeout: 30_000 });
  return seeded.uid as string;
}

/** 隔離した root で起動し、日本語にする。アプリは用意しない（0 件の一覧） */
async function startAppList(prefix: string, lang = 'ja'): Promise<{ app: ElectronApplication; page: Page }> {
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), prefix));
  const { app, page } = await launch(e2eRoot);
  await page.evaluate((value) => window.settings.set('lang', value), lang);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

/** アプリを 1 件保存する（保存すると main が一覧へ applist:refresh を送る） */
const saveApp = (page: Page, slug: string, title: string) =>
  page.evaluate(async ({ id, name }) => {
    const saved = await window.appedit.save({
      uid: crypto.randomUUID(), slug: id, create: true,
      document: {
        appID: id, appName: { ja: name }, title: { ja: name }, description: {}, keywords: '', siteUrl: '', lang: 'ja',
        sources: [], pois: [], httpSettings: {}, appSettings: {}, manifestSettings: {},
      },
    });
    if (!saved || saved.result !== 'Success') throw new Error(JSON.stringify(saved));
    return saved.uid as string;
  }, { id: slug, name: title });

const appToolbar = (page: Page) => page.locator('[data-resource-toolbar]');
/** ツールバーの DOM の文字列。値の無い style 属性（ブラウザが入力欄に付けることがある）は、見た目に関わらないので除く */
const toolbarHtml = (page: Page) => appToolbar(page).evaluate((el) => el.outerHTML.replaceAll(' style=""', ''));

/** ツールバーの中の物が、幅からはみ出さず、互いに重ならないことを、寸法で確かめる */
async function expectToolbarFits(page: Page): Promise<void> {
  const report = await page.evaluate(() => {
    const toolbar = document.querySelector<HTMLElement>('[data-resource-toolbar]')!;
    const frame = toolbar.getBoundingClientRect();
    const problems: string[] = [];
    const root = document.scrollingElement!;
    if (root.scrollWidth > root.clientWidth) problems.push(`page scrolls sideways: ${root.scrollWidth} > ${root.clientWidth}`);
    if (toolbar.scrollWidth > toolbar.clientWidth) problems.push(`toolbar scrolls sideways: ${toolbar.scrollWidth} > ${toolbar.clientWidth}`);
    const boxes = Array.from(toolbar.children).map((el) => ({ el: el as HTMLElement, rect: el.getBoundingClientRect() }));
    for (const { el, rect } of boxes) {
      const name = el.getAttribute('data-testid') ?? el.className ?? el.tagName;
      if (rect.left < frame.left - 0.5 || rect.right > frame.right + 0.5) problems.push(`${name} leaves the toolbar: ${rect.left}..${rect.right} in ${frame.left}..${frame.right}`);
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i].rect;
        const b = boxes[j].rect;
        const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (across > 1 && down > 1) problems.push(`items ${i} and ${j} overlap`);
      }
    }
    for (const button of Array.from(toolbar.querySelectorAll<HTMLElement>('[data-testid="plugin-action"]'))) {
      if (button.scrollWidth > button.clientWidth + 1 || button.scrollHeight > button.clientHeight + 1) problems.push(`the text of ${button.textContent} is cut off`);
      const group = button.parentElement!.getBoundingClientRect();
      const mine = button.getBoundingClientRect();
      if (mine.right > group.right + 0.5 || mine.left < group.left - 0.5) problems.push(`${button.textContent} leaves its group`);
    }
    return problems;
  });
  expect(report).toEqual([]);
}

const headerButtons = (page: Page) => page.getByTestId('plugin-action');
const assetRow = (page: Page) => page.getByTestId(`asset-row-${ASSET_SLUG}`);

/** 保存の確かめは main で「はい」を選び、題を変えて保存する */
async function changeTitleAndSave(page: Page, value: string): Promise<void> {
  const title = page.getByTestId('map-title');
  await title.fill(value);
  await title.press('Tab');
  await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });
  await page.getByTestId('editor-save').click();
  await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み/, { timeout: 30_000 });
}

/** main の dialog.showMessageBox を、いつも「はい」に答える作り物に替える（保存の確かめを通すため） */
async function autoAnswerDialogs(app: ElectronApplication): Promise<void> {
  await evalMain(app, async ({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
}

/** main の mapedit:request の handler を、数えて包む */
async function countMapeditRequests(app: ElectronApplication): Promise<() => Promise<number>> {
  await evalMain(app, ({ ipcMain }) => {
    const state = globalThis as any;
    const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
    const original = handlers.get('mapedit:request');
    if (!original) throw new Error('mapedit:request の handler がない');
    state.__mapeditRequestReads = 0;
    ipcMain.removeHandler('mapedit:request');
    ipcMain.handle('mapedit:request', async (...args: unknown[]) => {
      state.__mapeditRequestReads += 1;
      return original(...args);
    });
  });
  return () => evalMain(app, () => (globalThis as any).__mapeditRequestReads as number);
}

/** 入力欄の外に焦点を移してから、「元に戻す」を押す（入力欄の中では画面の受け口が動かないため） */
async function undoWithKeyboard(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('ControlOrMeta+z');
}

async function openRowMenu(page: Page) {
  await assetRow(page).locator('[data-resource-action-trigger]').click();
  const menu = page.locator('ul.resource-action-menu');
  await expect(menu).toBeVisible();
  return menu;
}

async function closeRowMenu(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.locator('ul.resource-action-menu')).toHaveCount(0);
}

const menuKeys = (page: Page) =>
  page.locator('ul.resource-action-menu [data-testid="resource-menu-action"]').evaluateAll((items) =>
    items.map((item) => item.getAttribute('data-resource-action')));

/**
 * main の IPC の handler を、答えを止めてから放せる形に替える。
 * arm で止めを作る（呼んだ後の 1 回目の答えが、放すまで届かない）。release で放す
 */
async function holdMainHandler(
  app: ElectronApplication,
  channel: string,
): Promise<{ arm: () => Promise<void>; release: () => Promise<void> }> {
  await evalMain(app, ({ ipcMain }, name) => {
    const state = globalThis as any;
    const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
    const original = handlers.get(name);
    if (!original) throw new Error(`${name} の handler がない`);
    state[`holdOriginal_${name}`] = original;
    ipcMain.removeHandler(name);
    ipcMain.handle(name, async (...args: unknown[]) => {
      const hold = state[`holdWait_${name}`];
      if (hold) {
        state[`holdWait_${name}`] = null;
        await hold;
      }
      return state[`holdOriginal_${name}`](...args);
    });
  }, channel);
  return {
    arm: () =>
      evalMain(app, (_electron, name) => {
        const state = globalThis as any;
        state[`holdWait_${name}`] = new Promise((resolve) => {
          state[`holdRelease_${name}`] = resolve;
        });
      }, channel),
    release: () =>
      evalMain(app, (_electron, name) => {
        const state = globalThis as any;
        state[`holdRelease_${name}`]?.();
        state[`holdRelease_${name}`] = null;
      }, channel),
  };
}

/** illst 面の画像座標へ視点を寄せてから押す（dyPx はマーカーのアイコン本体を狙うための補正） */
async function pressIllstXy(
  page: Page,
  xy: [number, number],
  button: 'left' | 'right' = 'left',
  dyPx = 0,
): Promise<void> {
  const point = await page.evaluate(({ target, dy }) => {
    const info = (window as any).testDebug.illstMapInfo();
    const coord = info.source.xy2SysCoord(target);
    info.map.getView().setCenter(coord);
    info.map.renderSync();
    const pixel = info.map.getPixelFromCoordinate(coord);
    const rect = document.getElementById('illstMap')!.getBoundingClientRect();
    return { x: rect.left + pixel[0], y: rect.top + pixel[1] + dy };
  }, { target: xy, dy: dyPx });
  await page.mouse.click(point.x, point.y, button === 'right' ? { button: 'right' } : undefined);
}

const illstMenuItems = '#illstMap .ol-ctx-menu-container:not(.ol-ctx-menu-hidden) > ul > li';

/** 出ているコンテキストメニューの項目の文 */
const illstMenuTexts = (page: Page) =>
  page.locator(illstMenuItems).evaluateAll((items) => items.map((item) => (item as HTMLElement).innerText.trim()));

async function clickIllstMenuItem(page: Page, label: string): Promise<void> {
  const clicked = await page.evaluate(({ css, text }) => {
    const items = Array.from(document.querySelectorAll(css)) as HTMLElement[];
    const target = items.find((el) => el.innerText.trim() === text);
    if (!target) return false;
    target.click();
    return true;
  }, { css: illstMenuItems, text: label });
  expect(clicked, `メニュー項目「${label}」が見つからない`).toBe(true);
}

/** 片側だけ置いた対応点（マーカーの gcpIndex が 'new' の物）の数 */
const pendingNewMarkerCount = (page: Page) =>
  page.evaluate(() => {
    const map = (window as any).testDebug.illstMapInfo().map;
    const src = map?.getSource('marker');
    return src ? src.getFeatures().filter((ft: any) => ft.get('gcpIndex') === 'new').length : 0;
  });

/** 窓の中身の大きさを決める（知らせの帯が中身を押し下げた時に、欄が見える範囲に残るかを見る題のため） */
async function setContentSize(app: ElectronApplication, page: Page, size: { width: number; height: number }): Promise<void> {
  await evalMain(app, ({ BrowserWindow }, wanted: { width: number; height: number }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) throw new Error('main window not found');
    win.setMinimumSize(1, 1);
    win.setContentSize(wanted.width, wanted.height);
  }, size);
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([size.width, size.height]);
}

/** 欄を入れている、送れる入れ物の送り量 */
const scrollerTopOf = (page: Page, testId: string) =>
  page.evaluate((id) => {
    let box = document.querySelector(`[data-testid="${id}"]`)?.parentElement ?? null;
    while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    return box ? box.scrollTop : -1;
  }, testId);

/** 進み具合の画面が閉じてから保存版が届くまでの間に、タイルの URL へ打って、残した知らせを待つ */
async function typeTileUrlAndKeep(app: ElectronApplication, page: Page, mapUid: string, typed: string): Promise<void> {
  const requestHold = await holdMainHandler(app, 'mapedit:request');
  await requestHold.arm();
  const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
  await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
  await expect(headerButtons(page)).toBeEnabled();
  await headerButtons(page).click();
  const progress = page.getByTestId('operation-progress-dialog');
  await expect(progress).toBeVisible();
  expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
  await expect(progress).toHaveCount(0);
  await page.getByTestId('map-tile-url').click();
  await page.keyboard.type(typed);
  await requestHold.release();
  expect((await readOperationNotice(page)).message).toBe(KEPT_NOTICE);
}

/** 対応点編集の絵地図の上で、絵の座標 xy にある点の画面の位置（点の印の中ほど） */
async function illstMarkerPoint(page: Page, xy: [number, number]): Promise<{ x: number; y: number; synced: boolean; size: number[] | null; frame: [number, number] }> {
  return page.evaluate((target) => {
    const info = (window as any).testDebug.illstMapInfo();
    const view = info.map.getView();
    const coord = info.source.xy2SysCoord(target);
    // 画面の上の位置は最後に描いたときの状態から求まるので、いまの大きさで描き直してから読む
    info.map.renderSync();
    // 点が見える所まで引く（見えている所の中心は動かさない）
    for (let i = 0; i < 6; i++) {
      const pixel = info.map.getPixelFromCoordinate(coord);
      const size = info.map.getSize();
      if (pixel && pixel[0] > 30 && pixel[1] > 40 && pixel[0] < size[0] - 30 && pixel[1] < size[1] - 30) break;
      view.setZoom(view.getZoom() - 1);
      info.map.renderSync();
    }
    const pixel = info.map.getPixelFromCoordinate(coord);
    const element = document.getElementById('illstMap')!;
    const rect = element.getBoundingClientRect();
    // 地図が覚えている大きさが、いまの枠の大きさに追いついているか
    const size = info.map.getSize() ?? null;
    const frame: [number, number] = [element.clientWidth, element.clientHeight];
    const synced = Boolean(size) && Math.abs(size[0] - frame[0]) <= 1 && Math.abs(size[1] - frame[1]) <= 1;
    return { x: rect.left + pixel[0], y: rect.top + pixel[1] - 8, synced, size, frame };
  }, xy);
}

/**
 * 絵の座標 xy にある点を右クリックする。
 * 点の数が変わると、地図の下の表示が変わって地図の枠の高さが変わり、地図はそれを遅れて受け取って描き直す。
 * そのとき点は画面の上で動く。負荷が高いと決まった時間の待ちでは足りないので、地図の大きさが枠に追いつき、
 * 点の画面の位置が止まってから、その位置を右クリックする。止まらなければ、その様子を書いて落とす
 */
async function rightClickIllstMarker(page: Page, xy: [number, number]): Promise<void> {
  // 少なくとも従来の 800ms は待つ
  await page.waitForTimeout(400);
  let point = await illstMarkerPoint(page, xy);
  let settled = false;
  for (let i = 0; i < 25 && !settled; i++) {
    await page.waitForTimeout(400);
    const next = await illstMarkerPoint(page, xy);
    settled = next.synced && Math.abs(next.x - point.x) < 1 && Math.abs(next.y - point.y) < 1;
    point = next;
  }
  if (!settled) {
    throw new Error(`点 ${JSON.stringify(xy)} の画面の位置が止まらない（地図の大きさ ${JSON.stringify(point.size)}・枠 ${JSON.stringify(point.frame)}・最後の位置 ${point.x},${point.y}）`);
  }
  await page.mouse.click(point.x, point.y, { button: 'right' });
}

test.describe('plugin actions', () => {
  test.describe.configure({ timeout: 180_000 });

  test('a window with no plugin registered shows no plugin action', async ({}, testInfo) => {
    const session = await start('maplat-plugin-actions-none-');
    const { app, page, mapUid } = session;
    try {
      await openMap(page, mapUid);
      await expect(headerButtons(page)).toHaveCount(0);
      await takeScreenshot(page, testInfo.outputPath('no-plugin-map-header.png'));

      await openAssetsWithOne(session);
      await openRowMenu(page);
      expect(await menuKeys(page)).toEqual(['duplicate', 'delete']);
      await takeScreenshot(page, testInfo.outputPath('no-plugin-asset-menu.png'));
      await closeRowMenu(page);

      // 入口を置かないホストと同じにする（再読み込みはしない。再読み込みすると入口がまた置かれる）
      await page.evaluate(() => { delete (window as any).maplatEditor; });
      expect(await page.evaluate(() => (window as any).maplatEditor)).toBeUndefined();
      await page.evaluate(() => { location.hash = '#/maplist'; });
      await expect(page.locator('[data-resource-list="map"]')).toBeVisible({ timeout: 30_000 });
      await openMap(page, mapUid);
      await expect(headerButtons(page)).toHaveCount(0);
      await page.evaluate(() => { location.hash = '#/assets'; });
      await expect(assetRow(page)).toBeVisible({ timeout: 30_000 });
      await openRowMenu(page);
      expect(await menuKeys(page)).toEqual(['duplicate', 'delete']);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a registered action appears in the map header and follows unsaved changes', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-header-');
    try {
      await openMap(page, mapUid);
      await expect(headerButtons(page)).toHaveCount(0);
      // 登録するだけで出る（ポインタもフォーカスも動かさない）
      await registerExamplePlugin(page, { id: PLUGIN, actions: [headerAction], canRun: { [mapUid]: true } });
      const button = headerButtons(page);
      await expect(button).toHaveCount(1);
      await expect(button).toHaveText('外の置き場へ移す');
      await expect(button).toHaveAttribute('data-plugin-action', ACTION_NAME);
      await expect(button).toBeEnabled();
      expect((await examplePluginCalls(page, PLUGIN)).canRun).toEqual([
        { action: 'move', targets: [{ kind: 'map', uid: mapUid }] },
      ]);
      await expect(page.getByTestId('plugin-action-reason')).toHaveCount(0);
      await takeScreenshot(page, testInfo.outputPath('map-header-action.png'));

      // 保存していない変更があると押せず、理由が出る
      const title = page.getByTestId('map-title');
      await title.fill('試験用の地図（改）');
      await title.press('Tab');
      await expect(button).toBeDisabled();
      const reason = page.getByTestId('plugin-action-reason');
      await expect(reason).toHaveCount(1);
      await reason.focus();
      await expect(page.locator('.popover')).toContainText('保存していない変更があります。先に保存してください。');
      await takeScreenshot(page, testInfo.outputPath('map-header-action-unsaved.png'));
      await title.focus();

      // 保存すると押せるようになり、保存の後にもう 1 回聞かれる
      await expect(page.getByTestId('editor-save')).toBeEnabled();
      // 地図の保存は、ネイティブの確かめ（保存しますか）を挟む
      const saveConfirmation = await captureNativeConfirmation(app);
      await page.getByTestId('editor-save').click();
      await saveConfirmation.wait();
      await saveConfirmation.answer(0);
      await saveConfirmation.restore();
      await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i, { timeout: 30_000 });
      await expect(button).toBeEnabled();
      await expect(page.getByTestId('plugin-action-reason')).toHaveCount(0);
      await expect.poll(async () => (await examplePluginCalls(page, PLUGIN)).canRun.length).toBe(2);

      // 保存した所より前へ戻ってから別の字を打っても、「保存済み」にはならない
      const history = () => page.evaluate(() => (window as any).testDebug.historyDebug() as { pointer: number; basePointer: number | null });
      const saved = await history();
      expect(saved.basePointer).toBe(saved.pointer);
      await undoWithKeyboard(page);
      await expect.poll(async () => (await history()).pointer).toBe(saved.pointer - 1);
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/);
      await title.fill('試験用の地図（別の編集）');
      await title.press('Tab');
      // 打った字が履歴に積まれてから見る（積まれる前は、戻した直後の状態のままで見分けられない）
      await expect.poll(async () => (await history()).pointer).toBe(saved.pointer);
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/);
      await expect(button).toBeDisabled();
      await expect(reason).toHaveCount(1);
      await reason.focus();
      await expect(page.locator('.popover')).toContainText('保存していない変更があります。先に保存してください。');
      await expect(page.getByTestId('editor-save')).toBeEnabled();
      await takeScreenshot(page, testInfo.outputPath('map-header-action-edit-after-undo.png'));
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a reason from the plugin disables the button, and false hides it', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-reason-');
    try {
      await openMap(page, mapUid);
      await registerExamplePlugin(page, {
        id: PLUGIN,
        actions: [headerAction],
        canRun: { [mapUid]: { disabled: { ja: 'この地図は、もう外の置き場にあります。', en: 'This map is already in external storage.' } } },
      });
      const button = headerButtons(page);
      await expect(button).toHaveCount(1);
      await expect(button).toBeDisabled();
      const reason = page.getByTestId('plugin-action-reason');
      await reason.focus();
      await expect(page.locator('.popover')).toContainText('この地図は、もう外の置き場にあります。');
      await takeScreenshot(page, testInfo.outputPath('map-header-action-plugin-reason.png'));
      await page.getByTestId('map-title').focus();

      // false と答える操作は出ない
      await registerExamplePlugin(page, {
        id: '@example/hidden',
        actions: [{ id: 'hide', title: { ja: '出ない操作', en: 'Hidden action' }, places: ['mapEdit.header'] }],
        canRun: { [mapUid]: false },
      });
      await expect.poll(async () => (await examplePluginCalls(page, '@example/hidden')).canRun.length).toBe(1);
      await expect(headerButtons(page)).toHaveCount(1);
      await expect(page.locator('[data-plugin-action="@example/hidden/hide"]')).toHaveCount(0);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('running: confirmation, progress, notice, and the question after the run', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-run-');
    try {
      await openMap(page, mapUid);
      await registerExamplePlugin(page, { id: PLUGIN, actions: [headerAction], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      const button = headerButtons(page);
      await expect(button).toBeEnabled();
      await takeScreenshot(page, testInfo.outputPath('run-1-before-confirmation.png'));

      const confirmation = await captureNativeConfirmation(app);
      await button.click();
      const shown = await confirmation.wait() as { type?: string; message: string; buttons: string[]; defaultId?: number; cancelId?: number };
      expect(shown.message).toBe(CONFIRM.ja);
      expect(shown.buttons).toEqual(['外の置き場へ移す', 'キャンセル']);
      expect(shown.defaultId).toBe(1);
      expect(shown.cancelId).toBe(1);
      expect(shown.type).toBe('warning');
      await confirmation.answer(0);
      await confirmation.restore();

      // 進み具合の画面: プラグインの文が自分の行に出て、実行中は閉じられない
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      await expect(progress).toContainText('実行しています。終わるまで数分かかることがあります。');
      await expect(page.getByTestId('operation-progress-message')).toHaveCount(0);
      await reportExampleProgress(page, PLUGIN, { message: { ja: '画像を送っています', en: 'Sending the image' }, percent: 40 });
      await expect(page.getByTestId('operation-progress-message')).toHaveText('画像を送っています');
      await expect(progress.getByRole('button')).toBeDisabled();
      await expect(progress.getByRole('button')).toHaveText('閉じる');
      await takeScreenshot(page, testInfo.outputPath('run-2-progress.png'));
      const calls = await examplePluginCalls(page, PLUGIN);
      expect(calls.run).toHaveLength(1);
      expect(calls.run[0].args.targets).toEqual([{ kind: 'map', uid: mapUid }]);
      expect(calls.run[0].args.locale).toBe('ja');
      expect(calls.run[0].args.invocationId).toMatch(/^[0-9a-f-]{36}$/);

      // 終わった後の聞き直しで false と答えるようにしておく（移した後は移せない）
      await setExampleAnswers(page, PLUGIN, { [mapUid]: false });
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      const notice = await readOperationNotice(page);
      expect(notice.message).toBe('「外の置き場へ移す」が済みました。');
      await takeScreenshot(page, testInfo.outputPath('run-3-notice.png'));
      await expect(headerButtons(page)).toHaveCount(0);
      const after = await examplePluginCalls(page, PLUGIN);
      expect(after.canRun.at(-1)).toEqual({ action: 'move', targets: [{ kind: 'map', uid: mapUid }] });
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('asset rows: menu entry, a row with unsaved changes, running, and a failure from the plugin', async ({}, testInfo) => {
    const session = await start('maplat-plugin-actions-assets-');
    const { app, page } = session;
    try {
      const assetUid = await openAssetsWithOne(session);
      await registerExamplePlugin(page, { id: PLUGIN, actions: [rowAction], canRun: { '*': true }, run: { kind: 'wait' } });
      const entry = page.locator(`[data-resource-action="plugin:${ACTION_NAME}"]`);
      await openRowMenu(page);
      await expect(entry).toHaveText('外の置き場へ移す');
      await expect(entry).toBeEnabled();
      await expect(entry).not.toHaveClass(/text-danger/);
      expect(await menuKeys(page)).toEqual(['duplicate', 'delete', `plugin:${ACTION_NAME}`]);
      await takeScreenshot(page, testInfo.outputPath('asset-menu-action.png'));
      await closeRowMenu(page);
      expect((await examplePluginCalls(page, PLUGIN)).canRun.at(-1)).toEqual({
        action: 'move',
        targets: [{ kind: 'asset', uid: assetUid }],
      });

      // 下書きのある行は押せず、理由が出る
      await assetRow(page).click();
      const title = page.getByTestId('asset-title');
      await expect(title).toBeVisible();
      await title.fill('試験用アセット（改）');
      await title.press('Tab');
      await expect(page.getByTestId('asset-draft-badge')).toBeVisible({ timeout: 30_000 });
      await openRowMenu(page);
      await expect(entry).toBeDisabled();
      const reason = page.getByTestId('resource-menu-action-reason');
      await expect(reason).toHaveCount(1);
      await reason.focus();
      await expect(page.locator('.popover')).toContainText('保存していない変更があります。先に保存してください。');
      await takeScreenshot(page, testInfo.outputPath('asset-menu-action-draft.png'));
      await closeRowMenu(page);
      await expect(page.getByTestId('editor-save')).toBeEnabled();
      await page.getByTestId('editor-save').click();
      await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i, { timeout: 30_000 });
      await expect(page.getByTestId('asset-draft-badge')).toHaveCount(0);

      // 押す → 確かめ → 進み具合 → 一覧が読み直され、成功の知らせ
      await evalMain(app, ({ ipcMain }) => {
        const state = globalThis as any;
        const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
        const original = handlers.get('search:imageAssets');
        if (!original) throw new Error('search:imageAssets の handler がない');
        state.__assetListReads = 0;
        ipcMain.removeHandler('search:imageAssets');
        ipcMain.handle('search:imageAssets', async (...args) => {
          state.__assetListReads += 1;
          return original(...args);
        });
      });
      const listReads = () => evalMain(app, () => (globalThis as any).__assetListReads as number);
      const confirmation = await captureNativeConfirmation(app);
      await openRowMenu(page);
      await expect(entry).toBeEnabled();
      await entry.click();
      const shown = await confirmation.wait();
      expect(shown.message).toBe(CONFIRM.ja);
      await confirmation.answer(0);
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      await takeScreenshot(page, testInfo.outputPath('asset-action-progress.png'));
      const readsBefore = await listReads();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      expect((await readOperationNotice(page)).message).toBe('「外の置き場へ移す」が済みました。');
      await expect.poll(listReads).toBeGreaterThan(readsBefore);
      const calls = await examplePluginCalls(page, PLUGIN);
      expect(calls.run.at(-1)?.args.targets).toEqual([{ kind: 'asset', uid: assetUid }]);

      // 失敗: プラグインの文が知らせに出る
      await setExampleRun(page, PLUGIN, { kind: 'err', err: { ja: '外の置き場に空きがありません。', en: 'The external storage is full.' } });
      await openRowMenu(page);
      await entry.click();
      await confirmation.wait();
      await confirmation.answer(0);
      await expect.poll(async () => (await readOperationNotice(page)).message).toBe('外の置き場に空きがありません。');
      await expect(progress).toHaveCount(0);
      await confirmation.restore();
      await takeScreenshot(page, testInfo.outputPath('asset-action-failure.png'));
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('map list rows: no entry without a registration, then the menu entry runs and re-reads the list', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-maplist-');
    try {
      await page.evaluate(() => { location.hash = '#/maplist'; });
      const card = page.locator(`.resource-grid-card[data-resource-uid="${mapUid}"]`);
      await expect(card).toBeVisible({ timeout: 30_000 });
      const menuButtons = page.locator('ul.resource-action-menu [data-testid="resource-menu-action"]');
      const openMenu = async () => {
        await card.locator('[data-resource-action-trigger]').click();
        await expect(page.locator('ul.resource-action-menu')).toBeVisible();
      };
      // 登録が無いうちは、メニューは既存の項目だけ（見た目も DOM も変わらない）
      await openMenu();
      expect(await menuKeys(page)).toEqual(['duplicate', 'delete']);
      await takeScreenshot(page, testInfo.outputPath('map-list-menu-before.png'));
      await closeRowMenu(page);
      await expect(page.getByTestId('operation-progress-dialog')).toHaveCount(0);

      await registerExamplePlugin(page, { id: PLUGIN, actions: [mapRowAction], canRun: { '*': true }, run: { kind: 'wait' } });
      const entry = page.locator(`[data-resource-action="plugin:${ACTION_NAME}"]`);
      await openMenu();
      await expect(entry).toHaveText('外の置き場へ移す');
      await expect(entry).toBeEnabled();
      await expect(entry).not.toHaveClass(/text-danger/);
      expect(await menuKeys(page)).toEqual(['duplicate', 'delete', `plugin:${ACTION_NAME}`]);
      await takeScreenshot(page, testInfo.outputPath('map-list-menu-action.png'));
      await closeRowMenu(page);
      expect((await examplePluginCalls(page, PLUGIN)).canRun.at(-1)).toEqual({
        action: 'move',
        targets: [{ kind: 'map', uid: mapUid }],
      });

      // 押す → 確かめ → 進み具合 → 成功の知らせ → 一覧の読み直し
      await evalMain(app, ({ ipcMain }) => {
        const state = globalThis as any;
        const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
        const original = handlers.get('search:maps');
        if (!original) throw new Error('search:maps の handler がない');
        state.__mapListReads = 0;
        ipcMain.removeHandler('search:maps');
        ipcMain.handle('search:maps', async (...args) => {
          state.__mapListReads += 1;
          return original(...args);
        });
      });
      const listReads = () => evalMain(app, () => (globalThis as any).__mapListReads as number);
      const readsBefore = await listReads();
      const confirmation = await captureNativeConfirmation(app);
      await openMenu();
      await entry.click();
      expect((await confirmation.wait()).message).toBe(CONFIRM.ja);
      await confirmation.answer(0);
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      await takeScreenshot(page, testInfo.outputPath('map-list-action-progress.png'));
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      expect((await readOperationNotice(page)).message).toBe('「外の置き場へ移す」が済みました。');
      await expect.poll(listReads).toBeGreaterThan(readsBefore);
      expect((await examplePluginCalls(page, PLUGIN)).run.at(-1)?.args.targets).toEqual([{ kind: 'map', uid: mapUid }]);
      await confirmation.restore();

      // 解除すると、項目が消える
      await unregisterExamplePlugin(page, PLUGIN);
      await openMenu();
      await expect(menuButtons).toHaveCount(2);
      await closeRowMenu(page);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('app list header: nothing without a registration, in place for an empty list and an empty search, and a run re-reads the list', async ({}, testInfo) => {
    const { app, page } = await startAppList('maplat-plugin-actions-applist-');
    try {
      await page.evaluate(() => { location.hash = '#/applist'; });
      await expect(page.locator('[data-resource-list="app"]')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('[data-resource-toolbar] [data-resource-new]')).toBeVisible();
      // 登録が無いうちは、何も増えない（ボタンも、余白も、DOM も）
      const toolbarBefore = await toolbarHtml(page);
      await expect(headerButtons(page)).toHaveCount(0);
      await takeScreenshot(page, testInfo.outputPath('app-list-no-plugin.png'));

      // 出さない（false）と答える登録も、同じ画面
      await registerExamplePlugin(page, { id: PLUGIN, actions: [appHeaderAction], canRun: { '*': false }, run: { kind: 'wait' } });
      await expect.poll(async () => (await examplePluginCalls(page, PLUGIN)).canRun.length).toBeGreaterThan(0);
      await expect(headerButtons(page)).toHaveCount(0);
      expect(await toolbarHtml(page)).toBe(toolbarBefore);
      await unregisterExamplePlugin(page, PLUGIN);

      // 0 件の一覧でも、新規作成の隣に出る。対象はいつも決まった 1 件
      await registerExamplePlugin(page, { id: PLUGIN, actions: [appHeaderAction], canRun: { '*': true }, run: { kind: 'wait' } });
      const button = headerButtons(page);
      await expect(button).toHaveText('外の置き場へ移す');
      await expect(button).toBeEnabled();
      await expect(page.locator('[data-resource-list="app"] [data-resource-uid]')).toHaveCount(0);
      expect(await appToolbar(page).locator(':scope > *').evaluateAll((items) =>
        items.map((item) => item.hasAttribute('data-resource-new') ? 'new' : item.getAttribute('data-testid') ?? item.tagName))).toEqual(
        ['new', 'plugin-action-group', 'INPUT', 'app-range-filter']);
      expect((await examplePluginCalls(page, PLUGIN)).canRun.at(-1)).toEqual({
        action: 'move',
        targets: [{ kind: 'appList', uid: 'appList' }],
      });
      await takeScreenshot(page, testInfo.outputPath('app-list-empty-action.png'));

      // 検索で 0 件になっても、同じ所に出て、聞き直した対象も変わらない
      await saveApp(page, 'other-app', 'ほかのアプリ');
      await page.evaluate(() => { location.hash = '#/applist?q=zzzz-no-match'; });
      await expect(page.locator('[data-resource-list="app"] [data-resource-uid]')).toHaveCount(0);
      await expect(button).toBeEnabled();
      await takeScreenshot(page, testInfo.outputPath('app-list-search-empty-action.png'));
      expect((await examplePluginCalls(page, PLUGIN)).canRun.every((call) => call.targets.length === 1 && call.targets[0].uid === 'appList')).toBe(true);

      // 読み込みの失敗でも、同じ所に出る
      await evalMain(app, ({ ipcMain }) => {
        const state = globalThis as any;
        const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
        state.__searchAppsOriginal = handlers.get('search:apps');
        if (!state.__searchAppsOriginal) throw new Error('search:apps の handler がない');
        ipcMain.removeHandler('search:apps');
        ipcMain.handle('search:apps', async () => { throw new Error('search failed on purpose'); });
      });
      await page.evaluate(() => { location.hash = '#/applist?q=zzzz-failing'; });
      await expect(page.locator('[data-resource-list="app"] [data-resource-retry]').first()).toBeVisible({ timeout: 30_000 });
      await expect(button).toBeEnabled();
      await takeScreenshot(page, testInfo.outputPath('app-list-failed-action.png'));
      await evalMain(app, ({ ipcMain }) => {
        const state = globalThis as any;
        ipcMain.removeHandler('search:apps');
        ipcMain.handle('search:apps', state.__searchAppsOriginal);
      });

      // 検索の語を残したまま、押す → 確かめ → 進み具合 → 成功の知らせ → 一覧の読み直し。
      // 取り込まれた物を知らせる applist:refresh を止めて、この画面の読み直しだけで見えることを確かめる
      await page.evaluate(() => { location.hash = '#/applist?q=imported'; });
      await expect(page.locator('[data-resource-list="app"] [data-resource-uid]')).toHaveCount(0);
      await evalMain(app, ({ BrowserWindow, ipcMain }) => {
        const state = globalThis as any;
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        state.__sendOriginal = contents.send.bind(contents);
        contents.send = ((channel: string, ...rest: unknown[]) => (channel === 'applist:refresh' ? undefined : state.__sendOriginal(channel, ...rest))) as typeof contents.send;
        const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
        const original = handlers.get('search:apps')!;
        state.__appListReads = [] as Array<string | undefined>;
        ipcMain.removeHandler('search:apps');
        ipcMain.handle('search:apps', async (event, filter: { q?: string }) => {
          state.__appListReads.push(filter?.q);
          return original(event, filter);
        });
      });
      const listReads = () => evalMain(app, () => [...((globalThis as any).__appListReads as Array<string | undefined>)]);
      const confirmation = await captureNativeConfirmation(app);
      await button.click();
      expect((await confirmation.wait()).message).toBe(CONFIRM.ja);
      await confirmation.answer(0);
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      await reportExampleProgress(page, PLUGIN, { message: '取り込んでいます（1/2）', percent: 50 });
      await expect(page.getByTestId('operation-progress-message')).toHaveText('取り込んでいます（1/2）');
      // 実行中は押せない
      await expect(button).toBeDisabled();
      await takeScreenshot(page, testInfo.outputPath('app-list-action-progress.png'));
      const importedUid = await saveApp(page, 'imported-app', 'imported app');
      const readsBefore = (await listReads()).length;
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      expect((await readOperationNotice(page)).message).toBe('「外の置き場へ移す」が済みました。');
      expect((await readOperationNotice(page)).detail).toBe('');
      await expect(page.locator(`[data-resource-uid="${importedUid}"]`)).toBeVisible({ timeout: 30_000 });
      // 読み直しは、検索の語を残し、ほかのアプリは混ぜない
      const reads = (await listReads()).slice(readsBefore);
      expect(reads.length).toBeGreaterThan(0);
      expect(reads.every((q) => q === 'imported')).toBe(true);
      await expect(page.locator('[data-resource-list="app"] [data-resource-uid]')).toHaveCount(1);
      expect(await page.evaluate(() => location.hash)).toContain('q=imported');
      expect((await examplePluginCalls(page, PLUGIN)).run.at(-1)?.args.targets).toEqual([{ kind: 'appList', uid: 'appList' }]);
      await expect(button).toBeEnabled();
      await takeScreenshot(page, testInfo.outputPath('app-list-after-run.png'));
      await confirmation.restore();

      // 取り込みが main の通知（applist:refresh）と同時に届いても、読み直しは失敗にならず、知らせは成功のまま
      await evalMain(app, ({ BrowserWindow }) => {
        const state = globalThis as any;
        BrowserWindow.getAllWindows()[0].webContents.send = state.__sendOriginal;
      });
      await setExampleRun(page, PLUGIN, { kind: 'wait' });
      const confirmationAgain = await captureNativeConfirmation(app);
      await button.click();
      await confirmationAgain.wait();
      await confirmationAgain.answer(0);
      await expect(progress).toBeVisible();
      const [secondUid] = await page.evaluate(async () => {
        const handle = (window as any).__examplePluginHost['@example/storage'];
        return [await Promise.all([
          window.appedit.save({
            uid: crypto.randomUUID(), slug: 'imported-app-2', create: true,
            document: {
              appID: 'imported-app-2', appName: { ja: 'imported app 2' }, title: { ja: 'imported app 2' }, description: {},
              keywords: '', siteUrl: '', lang: 'ja', sources: [], pois: [], httpSettings: {}, appSettings: {}, manifestSettings: {},
            },
          }).then((saved: any) => saved.uid as string),
          new Promise<void>((resolve) => { for (const settle of handle.pendingRuns.splice(0)) settle({ ok: true }); resolve(); }),
        ]).then(([uid]) => uid)];
      });
      await expect(progress).toHaveCount(0);
      expect((await readOperationNotice(page)).message).toBe('「外の置き場へ移す」が済みました。');
      await expect(page.locator(`[data-resource-uid="${secondUid}"]`)).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('[data-resource-list="app"] [data-resource-uid]')).toHaveCount(2);
      await confirmationAgain.restore();

      // 解除すると、ボタンが消える
      await unregisterExamplePlugin(page, PLUGIN);
      await expect(headerButtons(page)).toHaveCount(0);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('app list header: a reason from the plugin sits next to the disabled button', async ({}, testInfo) => {
    const { app, page } = await startAppList('maplat-plugin-actions-applist-reason-');
    try {
      await page.evaluate(() => { location.hash = '#/applist'; });
      await expect(page.locator('[data-resource-list="app"]')).toBeVisible({ timeout: 30_000 });
      await registerExamplePlugin(page, {
        id: PLUGIN, actions: [appHeaderAction],
        canRun: { appList: { disabled: { ja: '取り込み元の設定が未完了です', en: 'The import source is not set up' } } },
      });
      const button = headerButtons(page);
      await expect(button).toBeDisabled();
      const reason = page.getByTestId('plugin-action-reason');
      await expect(reason).toBeVisible();
      await expect(reason).toHaveAttribute('aria-label', /外の置き場へ移す/);
      await takeScreenshot(page, testInfo.outputPath('app-list-action-reason.png'));
      // i は、ボタンの右に並ぶ
      const [buttonBox, reasonBox] = await Promise.all([button.boundingBox(), reason.boundingBox()]);
      expect(reasonBox!.x).toBeGreaterThanOrEqual(buttonBox!.x + buttonBox!.width - 1);
    } finally {
      await quitElectronApplication(app);
    }
  });

  for (const lang of ['ja', 'en'] as const) {
    test(`app list header: three long actions in a 375px window do not overflow or overlap (${lang})`, async ({}, testInfo) => {
      const { app, page } = await startAppList(`maplat-plugin-actions-applist-narrow-${lang}-`, lang);
      try {
        await setContentSize(app, page, { width: 375, height: 700 });
        await page.evaluate(() => { location.hash = '#/applist'; });
        await expect(page.locator('[data-resource-list="app"]')).toBeVisible({ timeout: 30_000 });
        const long = (id: string, ja: string, en: string): ExampleActionSpec => ({ id, title: { ja, en }, places: ['appList.header'] });
        await registerExamplePlugin(page, {
          id: PLUGIN,
          actions: [
            long('first', '外の一覧からまとめて読み込む', 'Load several apps from another list'),
            long('second', '別の置き場の一覧から取り込む', 'Import from a list in another storage'),
            long('third', '取り込み済みのアプリを整理する', 'Tidy up the apps that were imported'),
          ],
          canRun: { '*': true },
        });
        await expect(headerButtons(page)).toHaveCount(3);
        await expectToolbarFits(page);
        await takeScreenshot(page, testInfo.outputPath(`app-list-375-three-${lang}.png`));

        // 押せない理由の i が付いても、収まる
        await unregisterExamplePlugin(page, PLUGIN);
        await registerExamplePlugin(page, {
          id: PLUGIN,
          actions: [
            long('first', '外の一覧からまとめて読み込む', 'Load several apps from another list'),
            long('second', '別の置き場の一覧から取り込む', 'Import from a list in another storage'),
            long('third', '取り込み済みのアプリを整理する', 'Tidy up the apps that were imported'),
          ],
          canRun: { appList: { disabled: { ja: '取り込み元の設定が未完了です', en: 'The import source is not set up' } } },
        });
        await expect(page.getByTestId('plugin-action-reason')).toHaveCount(3);
        await expectToolbarFits(page);
        await takeScreenshot(page, testInfo.outputPath(`app-list-375-three-reasons-${lang}.png`));
      } finally {
        await quitElectronApplication(app);
      }
    });
  }

  test('Enter and Space on the row menu open it and run its items instead of selecting the row', async ({}, testInfo) => {
    const session = await start('maplat-plugin-actions-menu-keys-');
    const { app, page } = session;
    try {
      await openAssetsWithOne(session);
      await registerExamplePlugin(page, { id: PLUGIN, actions: [rowAction], canRun: { '*': true } });
      const row = assetRow(page);
      const trigger = row.locator('[data-resource-action-trigger]');
      const menu = page.locator('ul.resource-action-menu');
      const entry = page.locator(`[data-resource-action="plugin:${ACTION_NAME}"]`);
      const confirmation = await captureNativeConfirmation(app);
      let runs = 0;
      for (const key of ['Enter', 'Space']) {
        await trigger.focus();
        await page.keyboard.press(key);
        await expect(trigger).toHaveAttribute('aria-expanded', 'true');
        await expect(menu).toBeVisible();
        await expect(row).not.toHaveAttribute('aria-current', 'true');
        await expect(entry).toBeEnabled();
        if (key === 'Enter') await takeScreenshot(page, testInfo.outputPath('asset-menu-opened-by-enter.png'));
        // 開くと 1 つ目の項目に焦点が在る。操作の項目は 3 つ目
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        await expect(entry).toBeFocused();
        await page.keyboard.press(key);
        expect((await confirmation.wait()).message).toBe(CONFIRM.ja);
        await confirmation.answer(0);
        runs += 1;
        await expect.poll(async () => (await examplePluginCalls(page, PLUGIN)).run.length).toBe(runs);
        await expect(menu).toHaveCount(0);
        await expect(page.getByTestId('operation-progress-dialog')).toHaveCount(0);
        await expect(row).not.toHaveAttribute('aria-current', 'true');
      }
      await confirmation.restore();
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('with no plugin registered, Enter on the row menu duplicates the asset', async () => {
    const session = await start('maplat-plugin-actions-menu-duplicate-');
    const { app, page } = session;
    try {
      await openAssetsWithOne(session);
      const rows = page.locator('[data-master-detail="image-asset"] [data-resource-uid]');
      await expect(rows).toHaveCount(1);
      await assetRow(page).locator('[data-resource-action-trigger]').focus();
      await page.keyboard.press('Enter');
      const duplicate = page.locator('ul.resource-action-menu [data-resource-action="duplicate"]');
      await expect(duplicate).toBeFocused();
      await page.keyboard.press('Enter');
      // 複製は、下書きの行が 1 つ増える
      await expect(rows).toHaveCount(2, { timeout: 30_000 });
      await expect(page.getByTestId('asset-draft-badge')).toHaveCount(1);
      await expect(assetRow(page)).not.toHaveAttribute('aria-current', 'true');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('registrations coming and going update the header without pointer or focus', async () => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-table-');
    try {
      await openMap(page, mapUid);
      const spec = { id: PLUGIN, actions: [headerAction], canRun: { [mapUid]: true } };
      await registerExamplePlugin(page, spec);
      const button = headerButtons(page);
      await expect(button).toBeEnabled();

      // 解除すると消える
      await unregisterExamplePlugin(page, PLUGIN);
      await expect(button).toHaveCount(0);
      await registerExamplePlugin(page, spec);
      await expect(button).toBeEnabled();

      // 同じ宣言での、同じ処理の中の登録し直し: 新しい答えを待つ間も、同じ要素が、押せる形のまま残る
      await button.evaluate((el) => el.setAttribute('data-e2e-mark', 'kept'));
      const before = await button.elementHandle();
      await reregisterExamplePlugin(page, PLUGIN, { ...spec, holdCanRun: true });
      await expect.poll(async () => (await examplePluginCalls(page, PLUGIN)).canRun.length).toBe(1);
      await expect(button).toHaveCount(1);
      await expect(button).toBeEnabled();
      await expect(button).toHaveAttribute('data-e2e-mark', 'kept');
      expect(await page.evaluate((el) => el === document.querySelector('[data-testid="plugin-action"]'), before)).toBe(true);
      expect((await examplePluginCalls(page, PLUGIN)).canRun).toEqual([{ action: 'move', targets: [{ kind: 'map', uid: mapUid }] }]);
      expect(await settleExampleCanRun(page, PLUGIN, { [mapUid]: true })).toBe(1);
      await expect(button).toBeEnabled();
      await expect(button).toHaveAttribute('data-e2e-mark', 'kept');
      expect(await page.evaluate((el) => el === document.querySelector('[data-testid="plugin-action"]'), before)).toBe(true);

      // もう一度登録し直して、今度は false: 答えの後に消える
      await reregisterExamplePlugin(page, PLUGIN, { ...spec, holdCanRun: true });
      await expect.poll(async () => (await examplePluginCalls(page, PLUGIN)).canRun.length).toBe(1);
      await expect(button).toHaveAttribute('data-e2e-mark', 'kept');
      expect(await settleExampleCanRun(page, PLUGIN, { [mapUid]: false })).toBe(1);
      await expect(button).toHaveCount(0);

      // 宣言を変えた登録し直し: 答えを返すまで出ず、返すと新しい名前で出る
      await reregisterExamplePlugin(page, PLUGIN, { ...spec, holdCanRun: false });
      await expect(button).toBeEnabled();
      const renamed = { ...headerAction, title: { ja: '別の置き場へ移す', en: 'Move elsewhere' } };
      await reregisterExamplePlugin(page, PLUGIN, { ...spec, actions: [renamed], holdCanRun: true });
      await expect.poll(async () => (await examplePluginCalls(page, PLUGIN)).canRun.length).toBe(1);
      await expect(button).toHaveCount(0);
      expect(await settleExampleCanRun(page, PLUGIN, { [mapUid]: true })).toBe(1);
      await expect(button).toHaveText('別の置き場へ移す');
      await expect(button).toBeEnabled();
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a run that stops responding can be closed, and the result is told as unknown', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-unresponsive-');
    try {
      await openMap(page, mapUid);
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'never' } });
      const button = headerButtons(page);
      await expect(button).toBeEnabled();
      await page.clock.install();
      await button.click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      await expect(progress.getByRole('button')).toBeDisabled();
      await page.clock.fastForward(119_000);
      await expect(progress.getByRole('button')).toBeDisabled();
      await page.clock.fastForward(2_000);
      await expect(progress).toContainText('応答がありません。閉じても、エディターの外の処理は止まりません。');
      await expect(progress.getByRole('button')).toBeEnabled();
      await expect(progress.getByRole('button')).toHaveText('閉じる');
      await takeScreenshot(page, testInfo.outputPath('unresponsive.png'));
      await progress.getByRole('button').click();
      await expect(progress).toHaveCount(0);
      expect((await readOperationNotice(page)).message).toBe('「外の置き場へ移す」の結果を確かめられませんでした。');
      await expect(button).toBeEnabled();
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('an undo made while the run is going survives the re-read after a successful run', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-keep-');
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await changeTitleAndSave(page, '題を変えた字');
      const requestReads = await countMapeditRequests(app);
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      const button = headerButtons(page);
      await expect(button).toBeEnabled();
      const readsBefore = await requestReads();
      await button.click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();

      // 進み具合の画面が出ている間に「元に戻す」。保存の revision 書き込みが履歴を 1 つ使うので、
      // 題の変更まで 2 回戻す。題は前の字に戻り、保存の状態は「未保存」
      await undoWithKeyboard(page);
      await undoWithKeyboard(page);
      await expect(page.getByTestId('map-title')).toHaveValue('試験用の地図', { timeout: 30_000 });
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });

      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      const notice = await readOperationNotice(page);
      expect(notice.message).toBe(KEPT_NOTICE);
      await takeScreenshot(page, testInfo.outputPath('kept-notice.png'));

      // 編集中の状態はそのまま。保存版の読み直しは走らない
      await expect(page.getByTestId('map-title')).toHaveValue('試験用の地図');
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/);
      expect(await requestReads()).toBe(readsBefore);

      // 「やり直す」で、変えた字に戻る
      await expect(page.getByTestId('editor-redo')).toBeEnabled();
      await page.getByTestId('editor-redo').click();
      await expect(page.getByTestId('map-title')).toHaveValue('題を変えた字', { timeout: 30_000 });
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a title typed after the progress dialog closes survives the saved version arriving', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-keep-typed-');
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await evalMain(app, ({ ipcMain }) => {
        const state = globalThis as any;
        const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
        const original = handlers.get('mapedit:request');
        if (!original) throw new Error('mapedit:request の handler がない');
        ipcMain.removeHandler('mapedit:request');
        ipcMain.handle('mapedit:request', async (...args: unknown[]) => {
          const hold = state.__mapeditRequestHold;
          if (hold) {
            state.__mapeditRequestHold = null;
            await hold;
          }
          return original(...args);
        });
      });
      // 保存版の答えを、放すまで止める
      await evalMain(app, () => {
        const state = globalThis as any;
        state.__mapeditRequestHold = new Promise((resolve) => {
          state.__mapeditRequestRelease = resolve;
        });
      });
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await expect(headerButtons(page)).toBeEnabled();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);

      // 進み具合の画面が閉じてから、保存版が届くまでの間に入れる
      const title = page.getByTestId('map-title');
      await title.fill('待つ間に入れた字');
      await title.press('Tab');
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });
      await evalMain(app, () => {
        (globalThis as any).__mapeditRequestRelease?.();
        (globalThis as any).__mapeditRequestRelease = null;
      });

      const notice = await readOperationNotice(page);
      expect(notice.message).toBe(KEPT_NOTICE);
      expect(notice.detail).toBe('');
      await takeScreenshot(page, testInfo.outputPath('kept-notice-typed.png'));
      await expect(title).toHaveValue('待つ間に入れた字');
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('closing a run that stopped answering keeps an undo made during the wait', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-keep-close-');
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await changeTitleAndSave(page, '題を変えた字');
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'never' } });
      const button = headerButtons(page);
      await expect(button).toBeEnabled();
      await page.clock.install();
      await button.click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();

      // 待つ間に「元に戻す」。保存の revision 書き込みが履歴を 1 つ使うので、題の変更まで 2 回戻す
      await undoWithKeyboard(page);
      await undoWithKeyboard(page);
      await expect(page.getByTestId('map-title')).toHaveValue('試験用の地図', { timeout: 30_000 });
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });

      await page.clock.fastForward(119_000);
      await expect(progress.getByRole('button')).toBeDisabled();
      await page.clock.fastForward(2_000);
      await expect(progress.getByRole('button')).toBeEnabled();
      await progress.getByRole('button').click();
      await expect(progress).toHaveCount(0);
      expect((await readOperationNotice(page)).message).toBe('「外の置き場へ移す」の結果を確かめられませんでした。');
      await takeScreenshot(page, testInfo.outputPath('close-kept-undo.png'));

      // 戻した題はそのまま
      await expect(page.getByTestId('map-title')).toHaveValue('試験用の地図');
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('text typed into the tile URL field behind the progress dialog survives the run finishing', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-behind-type-');
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await expect(headerButtons(page)).toBeEnabled();
      // ボタンに焦点を置いて Enter で実行する（ポインタは動かさない）
      await headerButtons(page).focus();
      await page.keyboard.press('Enter');
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();

      // 進み具合の画面が出ている間に、Tab で背後の「地図タイル URL」へ進む（欄へ直に移らない）
      let reached = false;
      for (let i = 0; i < 60; i += 1) {
        await page.keyboard.press('Tab');
        const active = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '');
        if (active === 'map-tile-url') {
          reached = true;
          break;
        }
      }
      expect(reached, 'Tab で map-tile-url に届く').toBe(true);

      await page.keyboard.type('https://example.com/behind/{z}/{x}/{y}.png');
      await expect(page.getByTestId('map-tile-url')).toHaveValue('https://example.com/behind/{z}/{x}/{y}.png');

      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      const notice = await readOperationNotice(page);
      expect(notice.message).toBe(KEPT_NOTICE);
      await takeScreenshot(page, testInfo.outputPath('kept-notice-behind-progress.png'));

      // 打った字は欄に残り、欄を出ると保存の状態が「未保存」になる
      await expect(page.getByTestId('map-tile-url')).toHaveValue('https://example.com/behind/{z}/{x}/{y}.png');
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a tile URL typed after the progress dialog closes survives the saved version arriving', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-keep-url-');
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      // 保存版の答えを、放すまで止める
      const requestHold = await holdMainHandler(app, 'mapedit:request');
      await requestHold.arm();
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await expect(headerButtons(page)).toBeEnabled();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);

      // 進み具合の画面が閉じてから、保存版が届くまでの間に入れる（欄から出ない）
      await page.getByTestId('map-tile-url').click();
      await page.keyboard.type('https://example.com/typed/{z}/{x}/{y}.png');
      await requestHold.release();

      const notice = await readOperationNotice(page);
      expect(notice.message).toBe(KEPT_NOTICE);
      await takeScreenshot(page, testInfo.outputPath('kept-notice-tile-url-typed.png'));
      await expect(page.getByTestId('map-tile-url')).toHaveValue('https://example.com/typed/{z}/{x}/{y}.png');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a tile URL still landing when the saved version arrives is kept and lands afterwards', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-keep-landing-');
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      const requestHold = await holdMainHandler(app, 'mapedit:request');
      const deriveHold = await holdMainHandler(app, 'mapedit:deriveRuntimeTileUrl');
      await requestHold.arm();
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await expect(headerButtons(page)).toBeEnabled();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);

      // 進み具合の画面が消えた後、欄に打って Tab で確定する（タイルの URL の着地を待たせる）
      await deriveHold.arm();
      const field = page.getByTestId('map-tile-url');
      await field.click();
      await page.keyboard.type('https://example.com/landing/{z}/{x}/{y}.png');
      await page.keyboard.press('Tab');

      // 保存版が届いても、着地待ちの確定を残す
      await requestHold.release();
      const notice = await readOperationNotice(page);
      expect(notice.message).toBe(KEPT_NOTICE);
      await takeScreenshot(page, testInfo.outputPath('kept-notice-landing.png'));

      // 着地が済むと、打った字が地図の文書に入り、欄にも戻る
      await deriveHold.release();
      await expect(field).toHaveValue('https://example.com/landing/{z}/{x}/{y}.png', { timeout: 30_000 });
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('text typed into a coordinate field after the progress dialog closes survives the saved version arriving', async ({}, testInfo) => {
    // 対応点を 3 つ置いた地図。タイルは 1 枚の画像で代用し、対応点のタブを開けるようにする
    const gcps = [
      [[50, 250], [15552857, 4250950]],
      [[350, 250], [15560968, 4250950]],
      [[350, 50], [15560968, 4258826]],
    ];
    const { app, page, mapUid } = await start('maplat-plugin-actions-keep-xy-', { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', gcps });
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });

      // 対応点を選ぶ（右クリックでメニューが出る時に、その対応点が選ばれる）
      await pressIllstXy(page, [50, 250], 'right', -8);
      await expect.poll(async () => (await illstMenuTexts(page)).length, { timeout: 10_000 }).toBeGreaterThan(0);
      await page.locator('select:has(option[value="coordinate"])').selectOption('coordinate');
      const xField = page.locator('div.col-md-2', { has: page.locator('label:text-is("X")') }).locator('input');
      await expect(xField).toBeEnabled();
      await expect(xField).toHaveValue('50');

      // 操作のボタンはメタデータのタブの中にあるので、そこへ戻ってから実行する
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      const requestHold = await holdMainHandler(app, 'mapedit:request');
      await requestHold.arm();
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await expect(headerButtons(page)).toBeEnabled();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);

      // 進み具合の画面が閉じてから、保存版が届くまでの間に入れる（欄から出ない）
      await page.getByTestId('map-tab-gcps').click();
      await expect(xField).toBeEnabled();
      await xField.click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('999');
      await requestHold.release();

      const notice = await readOperationNotice(page);
      expect(notice.message).toBe(KEPT_NOTICE);
      await takeScreenshot(page, testInfo.outputPath('kept-notice-coordinate-typed.png'));
      await expect(xField).toHaveValue('999');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a half-placed control point keeps the view from reloading after a successful run', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-half-point-', { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==' });
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });

      // 空き部分を押して「マーカー追加」で、片側だけ置く
      await pressIllstXy(page, [200, 150], 'right');
      await expect.poll(async () => (await illstMenuTexts(page)).join('|'), { timeout: 10_000 }).toContain('マーカー追加');
      await clickIllstMenuItem(page, 'マーカー追加');
      await expect.poll(async () => pendingNewMarkerCount(page), { timeout: 10_000 }).toBe(1);

      // 操作のボタンはメタデータのタブの中にあるので、そこへ戻ってから実行する
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await expect(headerButtons(page)).toBeEnabled();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);

      const notice = await readOperationNotice(page);
      expect(notice.message).toBe(KEPT_NOTICE);
      expect(notice.detail).toBe('「対応点編集」タブに、置きかけの点や線が残っています。確定すると保存できます。取り消したときは、地図を開き直すと、読み直した表示になります。');
      await takeScreenshot(page, testInfo.outputPath('kept-notice-half-point.png'));
      // 片側だけ置いた対応点は残る
      await expect.poll(async () => pendingNewMarkerCount(page), { timeout: 10_000 }).toBe(1);
    } finally {
      await quitElectronApplication(app);
    }
  });
  test('the field being typed in stays visible in a small window when the kept notice pushes the form down', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-keep-visible-');
    try {
      await autoAnswerDialogs(app);
      await setContentSize(app, page, { width: 1000, height: 610 });
      await openMap(page, mapUid);
      const field = page.getByTestId('map-tile-url');
      // 知らせが出る前は、欄の全部が見えている
      await expect(field).toBeInViewport({ ratio: 1 });
      await typeTileUrlAndKeep(app, page, mapUid, 'https://example.com/visible/{z}/{x}/{y}.png');

      // 知らせが中身を押し下げた後も、打っていた欄の全部が見え、字と焦点は残る
      await expect(field).toBeInViewport({ ratio: 1 });
      await takeScreenshot(page, testInfo.outputPath('kept-notice-field-visible.png'));
      await expect(field).toHaveValue('https://example.com/visible/{z}/{x}/{y}.png');
      expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('map-tile-url');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('the form is not scrolled when the field being typed in is still visible under the kept notice', async () => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-keep-no-scroll-');
    try {
      await autoAnswerDialogs(app);
      await setContentSize(app, page, { width: 1280, height: 800 });
      await openMap(page, mapUid);
      await typeTileUrlAndKeep(app, page, mapUid, 'https://example.com/roomy/{z}/{x}/{y}.png');

      const field = page.getByTestId('map-tile-url');
      await expect(field).toBeInViewport({ ratio: 1 });
      // 送る処理が走り終えるのを待ってから、送っていない事を見る
      await page.waitForTimeout(300);
      expect(await scrollerTopOf(page, 'map-tile-url')).toBe(0);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a tile URL still landing blocks the action from running until it lands and is saved', async ({}, testInfo) => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-landing-block-');
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      const deriveHold = await holdMainHandler(app, 'mapedit:deriveRuntimeTileUrl');
      await deriveHold.arm();
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await expect(headerButtons(page)).toBeEnabled();

      // タイルの URL に打ち、欄を出ないまま、マウスで操作のボタンの真ん中を押す
      const button = headerButtons(page);
      await page.getByTestId('map-tile-url').click();
      await page.keyboard.type('https://example.com/blocking/{z}/{x}/{y}.png');
      const box = (await button.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(500);

      // 実行は始まらず、押せない理由が出る
      expect((await examplePluginCalls(page, PLUGIN)).run.length).toBe(0);
      await expect(page.getByTestId('operation-progress-dialog')).toHaveCount(0);
      await expect(button).toBeDisabled();
      const reason = page.getByTestId('plugin-action-reason');
      await expect(reason).toHaveCount(1);
      await reason.focus();
      await expect(page.locator('.popover')).toContainText('保存していない変更があります。先に保存してください。');
      await takeScreenshot(page, testInfo.outputPath('landing-block-reason.png'));

      // 着地を放すと「未保存」になり、保存すると押せる
      await deriveHold.release();
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });
      await page.getByTestId('editor-save').click();
      await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み/, { timeout: 30_000 });
      await expect(button).toBeEnabled();
      await button.click();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('dragging a marker while the saved version arrives keeps the view and the drag lands', async ({}, testInfo) => {
    const gcps = [
      [[50, 250], [15552857, 4250950]],
      [[350, 250], [15560968, 4250950]],
      [[350, 50], [15560968, 4258826]],
    ];
    const { app, page, mapUid } = await start('maplat-plugin-actions-drag-keep-', {
      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      gcps,
    });
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });

      // 保存版の答えを止める
      const requestHold = await holdMainHandler(app, 'mapedit:request');
      await requestHold.arm();
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      await expect(headerButtons(page)).toBeEnabled();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);

      // 対応点編集のタブで、マーカーを掴んで少し動かす
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const point = await page.evaluate(() => {
        const info = (window as any).testDebug.illstMapInfo();
        const coord = info.source.xy2SysCoord([50, 250]);
        info.map.getView().setCenter(coord);
        info.map.renderSync();
        const pixel = info.map.getPixelFromCoordinate(coord);
        const rect = document.getElementById('illstMap')!.getBoundingClientRect();
        return { x: rect.left + pixel[0], y: rect.top + pixel[1] - 8 };
      });
      const readGcps = () => page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.mapData.value.gcps)));
      const gcpsBefore = await readGcps();
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await page.mouse.move(point.x + 10, point.y + 5, { steps: 4 });

      // 保存版を放す → 知らせは「残しました」
      await requestHold.release();
      const notice = await readOperationNotice(page);
      expect(notice.message).toBe(KEPT_NOTICE);
      await takeScreenshot(page, testInfo.outputPath('kept-notice-drag.png'));

      // 指を離すと座標が動き、対応点の数は変わらず「未保存」
      await page.mouse.up();
      await page.waitForTimeout(800);
      const gcpsAfter = await readGcps();
      expect(gcpsAfter.length).toBe(3);
      expect(gcpsAfter[0][0]).not.toEqual(gcpsBefore[0][0]);
      expect(gcpsAfter[1]).toEqual(gcpsBefore[1]);
      expect(gcpsAfter[2]).toEqual(gcpsBefore[2]);
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('an asset list row action shows the row title in the confirmation and in the notice, and keeps the row visible', async ({}, testInfo) => {
    const session = await start('maplat-plugin-actions-asset-title-');
    const { app, page, e2eRoot } = session;
    try {
      await setContentSize(app, page, { width: 1000, height: 610 });
      // 12 件のアセットを用意する
      const { Jimp } = await import('jimp');
      const imagePath = path.join(e2eRoot, 'sample.png');
      await new Jimp({ width: 64, height: 48, color: 0x3366ccff }).write(imagePath as `${string}.${string}`);
      await page.evaluate(() => { location.hash = '#/assets'; });
      await expect(page.locator('[data-master-detail="image-asset"]')).toBeVisible();
      for (let i = 1; i <= 12; i += 1) {
        const token = await pickImageToken(app, page, imagePath);
        const slug = `asset-title-${String(i).padStart(2, '0')}`;
        const seeded = await page.evaluate(async ({ pickedToken, slug, title }) => window.imageAssets.add({
          slug, title: { ja: title }, lang: 'ja', sourceName: 'sample.png', token: pickedToken,
        }), { pickedToken: token, slug, title: `試験アセット${i}` });
        expect(seeded.result).toBe('Success');
      }
      await page.reload();
      const row7 = page.getByTestId('asset-row-asset-title-07');
      await expect(row7).toBeAttached({ timeout: 30_000 });
      await registerExamplePlugin(page, { id: PLUGIN, actions: [rowAction], canRun: { '*': true }, run: { kind: 'wait' } });

      // 先に 1 行目を選んで詳細を開く（読み直しで一覧の送りが先頭へ戻るのは、この形の時）
      await page.getByTestId('asset-row-asset-title-01').click();
      await expect(page.getByTestId('asset-title')).toBeVisible();
      // 7 行目を、一覧の送りで上のほうへ寄せる
      await row7.evaluate((el) => {
        const box = document.querySelector('[data-testid="asset-list-scroll"]') as HTMLElement;
        box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 40;
      });
      const scroller = page.getByTestId('asset-list-scroll');
      const topBefore = await scroller.evaluate((el) => el.scrollTop);
      expect(topBefore).toBeGreaterThan(0);

      // 確かめの中身に detail が在り、その行の題と等しい（確かめの捕まえは、押す前に仕掛ける）
      const confirmation = await captureNativeConfirmation(app);
      await row7.locator('[data-resource-action-trigger]').click();
      const entry = page.locator(`[data-resource-action="plugin:${ACTION_NAME}"]`);
      await expect(entry).toBeVisible();
      await entry.click();
      const shown = await confirmation.wait();
      expect(shown.message).toBe(CONFIRM.ja);
      expect(shown.detail).toBe('試験アセット7');
      await takeScreenshot(page, testInfo.outputPath('asset-confirm-detail.png'));
      await confirmation.answer(0);
      await confirmation.restore();

      // 済んだ後、知らせの 2 行目がその題
      await expect(page.getByTestId('operation-progress-dialog')).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      const notice = await readOperationNotice(page);
      expect(notice.message).toBe('「外の置き場へ移す」が済みました。');
      expect(notice.detail).toBe('試験アセット7');

      // 一覧の送りは変わらず、押した行の全部が見える範囲に在る
      await page.waitForTimeout(500);
      expect(await scroller.evaluate((el) => el.scrollTop)).toBe(topBefore);
      await expect(row7).toBeInViewport({ ratio: 1 });
      await takeScreenshot(page, testInfo.outputPath('asset-notice-detail.png'));
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a kept run then saving shows a conflict text that says what each choice loses', async () => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-kept-conflict-');
    try {
      await openMap(page, mapUid);
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await expect(headerButtons(page)).toBeEnabled();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();

      // 実行している間に、同じ地図の保存版を進める（プラグインが地図を書き換えた形）
      const bumped = await page.evaluate(async (uid) => {
        const data = JSON.parse(JSON.stringify((window as any).testDebug.mapData.value));
        data.author = { ja: 'プラグインが書き換えた作者' };
        const saved = await window.mapedit.save({ mapObject: data, tins: [], uid, slug: data.mapID });
        return saved?.result;
      }, mapUid);
      expect(bumped).toBe('Success');
      // 題を変えて、表示を読み直さずに残す形にする
      await page.getByTestId('map-title').focus();
      await page.keyboard.press('End');
      await page.keyboard.type('（改）');
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      expect((await readOperationNotice(page)).message).toBe(KEPT_NOTICE);

      // 保存を押し、出る確かめを順に受ける（「上書き」を選べる確かめで、取り消して抜ける）
      const confirmation = await captureNativeConfirmation(app);
      await page.getByTestId('editor-save').click();
      const dialogs: Awaited<ReturnType<typeof confirmation.wait>>[] = [];
      for (let i = 0; i < 4; i += 1) {
        const shown = await confirmation.wait();
        dialogs.push(shown);
        if (shown.buttons.includes('上書き')) {
          await confirmation.answer(shown.cancelId ?? 0);
          break;
        }
        await confirmation.answer(0);
        await page.waitForTimeout(500);
      }
      await confirmation.restore();

      const last = dialogs.at(-1)!;
      expect(last.buttons).toEqual(['読み直す', '上書き']);
      expect(last.cancelId).toBe(0);
      expect(last.message).toBe('操作の後に表示を読み直していない間に、保存済みの内容が変わっています。「読み直す」を選ぶと、編集中の内容は失われます。「上書き」を選ぶと、保存済みの内容に加わった変更は失われます。');
      expect(dialogs.length).toBe(2);
      expect(dialogs[0].message).toMatch(/^変更を保存します。/);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a focused button does not scroll the form after the kept notice', async () => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-keep-button-');
    try {
      await autoAnswerDialogs(app);
      await setContentSize(app, page, { width: 1000, height: 610 });
      await openMap(page, mapUid);
      const requestHold = await holdMainHandler(app, 'mapedit:request');
      await requestHold.arm();
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await expect(headerButtons(page)).toBeEnabled();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);

      // 題を変えて Tab で出る（焦点は、隣の説明のボタンに移る）
      const title = page.getByTestId('map-title');
      await title.fill('待つ間に入れた字');
      await title.press('Tab');
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });

      // 入れ物を一番下へ送る（この後は、欄を見える所へ送る操作をしない）
      await page.evaluate(() => {
        const box = document.querySelector('[data-testid="map-tile-url"]')!.closest('.overflow-auto') as HTMLElement;
        box.scrollTop = box.scrollHeight;
      });
      const topBefore = await scrollerTopOf(page, 'map-tile-url');
      const focusedTag = await page.evaluate(() => document.activeElement?.tagName ?? '');

      await requestHold.release();
      expect((await readOperationNotice(page)).message).toBe(KEPT_NOTICE);

      // 焦点がボタンに在る時は、送り量が変わらない
      await page.waitForTimeout(800);
      const topAfter = await scrollerTopOf(page, 'map-tile-url');
      expect(focusedTag).toBe('BUTTON');
      expect(topBefore).toBeGreaterThan(0);
      expect(topAfter).toBe(topBefore);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a tile URL that lands while a save is in flight stays unsaved until the next save stores it', async () => {
    const { app, page, mapUid } = await start('maplat-plugin-actions-save-landing-');
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      const button = headerButtons(page);
      await expect(button).toBeEnabled();
      const deriveHold = await holdMainHandler(app, 'mapedit:deriveRuntimeTileUrl');
      const saveHold = await holdMainHandler(app, 'mapedit:save');
      const entered = (channel: string) =>
        evalMain(app, (_electron, name) => (globalThis as any)[`holdWait_${name}`] === null, channel);
      const typed = 'https://example.com/landing-in-save/{z}/{x}/{y}.png';
      const screenUrl = () => page.evaluate(() => (window as any).testDebug.mapData.value.url as string);
      const storeUrl = () => page.evaluate(async (uid) => ((await window.mapedit.request(uid)) as any).url as string, mapUid);
      const saveState = page.getByTestId('editor-save-state');

      // 題を変えて未保存にし、タイルの URL に打って、欄を出ないまま、マウスで保存を押す
      const title = page.getByTestId('map-title');
      await title.fill('送る題');
      await title.press('Tab');
      await expect(saveState).toHaveText(/未保存/, { timeout: 30_000 });
      await deriveHold.arm();
      await saveHold.arm();
      await page.getByTestId('map-tile-url').click();
      await page.keyboard.type(typed);
      const box = (await page.getByTestId('editor-save').boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

      // 保存は、URL が着地する前の文書を送っている
      await expect.poll(() => entered('mapedit:deriveRuntimeTileUrl'), { timeout: 15_000 }).toBe(true);
      await expect.poll(() => entered('mapedit:save'), { timeout: 15_000 }).toBe(true);
      expect(await screenUrl()).toBe('');

      // 保存の答えより先に URL が着地する
      await deriveHold.release();
      await expect.poll(screenUrl, { timeout: 15_000 }).toBe(typed);

      // 保存が済んでも、着地した URL は未保存のまま。操作のボタンは押せない
      await saveHold.release();
      await expect(saveState).toHaveText(/未保存/, { timeout: 15_000 });
      await expect(page.getByTestId('editor-save')).toBeEnabled();
      expect(await storeUrl()).toBe('');
      expect(((await page.evaluate(async (uid) => (await window.mapedit.request(uid)) as any, mapUid)).title as any).ja).toBe('送る題');
      await expect(button).toBeDisabled();

      // もう一度保存すると、保存版にも URL が入り、操作のボタンが押せる
      await page.getByTestId('editor-save').click();
      await expect(saveState).toHaveText(/保存済み/, { timeout: 30_000 });
      expect(await storeUrl()).toBe(typed);
      await expect(button).toBeEnabled();
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a marker grabbed while the reloaded tiles are still loading moves the point it shows', async () => {
    const gcps = [
      [[50, 250], [15552857, 4250950]],
      [[350, 250], [15560968, 4250950]],
      [[350, 50], [15560968, 4258826]],
    ];
    const { app, page, mapUid } = await start('maplat-plugin-actions-reload-markers-', {
      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      gcps,
    });
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      await expect(headerButtons(page)).toBeEnabled();

      // ほかの書き手が、対応点の並びを逆にして保存する（保存版だけが変わる）
      const rewritten = await page.evaluate(async (uid) => {
        const stored = (await window.mapedit.request(uid)) as any;
        const mapObject = { ...stored, gcps: [...stored.gcps].reverse() };
        const saved = await window.mapedit.save({ uid, slug: stored.mapID, mapObject, tins: [], expectedRevision: stored.revision } as any);
        return (saved as any)?.result as string;
      }, mapUid);
      expect(rewritten).toBe('Success');

      // 読み直しの中の、タイルの源を作る所（サムネイルの在り処の答え）を止めてから、操作を済ませる
      const thumbnailHold = await holdMainHandler(app, 'appassets:file-url');
      await thumbnailHold.arm();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      const reversed = [[350, 50], [350, 250], [50, 250]];
      const readGcps = () => page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.gcps.value)));
      await expect.poll(async () => (await readGcps()).map((gcp: any) => gcp[0]), { timeout: 15_000 }).toEqual(reversed);
      await expect
        .poll(() => evalMain(app, () => (globalThis as any)['holdWait_appassets:file-url'] === null), { timeout: 15_000 })
        .toBe(true);

      // タイルを待っている間も、地図の上のマーカーは、読み直した文書の番号と位置で出ている
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const markers = await page.evaluate(() => {
        const info = (window as any).testDebug.illstMapInfo();
        return info.map.getSource('marker').getFeatures()
          .map((ft: any) => ({
            gcpIndex: ft.get('gcpIndex') as number,
            xy: (info.source.sysCoord2Xy(ft.getGeometry().getCoordinates()) as number[]).map((value) => Math.round(value)),
          }))
          .sort((a: any, b: any) => a.gcpIndex - b.gcpIndex);
      });
      expect(markers).toEqual(reversed.map((xy, gcpIndex) => ({ gcpIndex, xy })));

      // (50, 250) に見えているマーカーを掴んで動かすと、その点（読み直した文書の 3 点目）だけが動く
      const adopted = await readGcps();
      const point = await page.evaluate(() => {
        const info = (window as any).testDebug.illstMapInfo();
        const coord = info.source.xy2SysCoord([50, 250]);
        info.map.getView().setCenter(coord);
        info.map.renderSync();
        const pixel = info.map.getPixelFromCoordinate(coord);
        const rect = document.getElementById('illstMap')!.getBoundingClientRect();
        return { x: rect.left + pixel[0], y: rect.top + pixel[1] - 8 };
      });
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await page.mouse.move(point.x + 10, point.y + 5, { steps: 4 });
      await page.mouse.up();
      await expect.poll(async () => (await readGcps())[2][0], { timeout: 10_000 }).not.toEqual([50, 250]);
      const moved = await readGcps();
      expect(moved[0]).toEqual(adopted[0]);
      expect(moved[1]).toEqual(adopted[1]);

      // タイルが届いた後も、点列は変わらない
      await thumbnailHold.release();
      await page.waitForTimeout(1000);
      expect(await readGcps()).toEqual(moved);
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a context menu opened before the saved version is adopted is closed, and a new one acts on the point it shows', async () => {
    const gcps = [
      [[50, 250], [15552857, 4250950]],
      [[350, 250], [15560968, 4250950]],
      [[350, 50], [15560968, 4258826]],
    ];
    const { app, page, mapUid } = await start('maplat-plugin-actions-stale-menu-', {
      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      gcps,
    });
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const readGcps = () => page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.gcps.value)));
      // 見えている所の中心は動かさずに（読み直しは中心だけを置き直す）、点が見える所まで引いて、その点の上を右クリックする
      const rightClickMarker = (xy: [number, number]) => rightClickIllstMarker(page, xy);

      // 1 点目（(50, 250)）の上でメニューを開いたままにする
      await rightClickMarker([50, 250]);
      await expect.poll(() => illstMenuTexts(page), { timeout: 10_000 }).toContain('マーカー削除');

      // ほかの書き手が、対応点の並びを逆にして保存する（保存版だけが変わる）
      const rewritten = await page.evaluate(async (uid) => {
        const stored = (await window.mapedit.request(uid)) as any;
        const mapObject = { ...stored, gcps: [...stored.gcps].reverse() };
        const saved = await window.mapedit.save({ uid, slug: stored.mapID, mapObject, tins: [], expectedRevision: stored.revision } as any);
        return (saved as any)?.result as string;
      }, mapUid);
      expect(rewritten).toBe('Success');

      // 操作を済ませて、保存版を読み直させる（操作のボタンはメタデータのタブの中）
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      await expect(headerButtons(page)).toBeEnabled();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      const reversed = [[350, 50], [350, 250], [50, 250]];
      await expect.poll(async () => (await readGcps()).map((gcp: any) => gcp[0]), { timeout: 15_000 }).toEqual(reversed);
      await expect(headerButtons(page)).toBeEnabled({ timeout: 30_000 });

      // 前の文書の上で開いたメニューは、もう出ていない（項目は、前の文書の点の番号を持っていた）
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      expect(await illstMenuTexts(page)).toEqual([]);
      expect((await readGcps()).map((gcp: any) => gcp[0])).toEqual(reversed);

      // 開き直したメニューは、見えている点（読み直した文書の 3 点目）に効く
      await rightClickMarker([50, 250]);
      await expect.poll(() => illstMenuTexts(page), { timeout: 10_000 }).toContain('マーカー削除');
      await clickIllstMenuItem(page, 'マーカー削除');
      await expect.poll(async () => (await readGcps()).map((gcp: any) => gcp[0]), { timeout: 10_000 }).toEqual([[350, 50], [350, 250]]);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a marker held while an image of another size is being prepared keeps the view, and lands on the document that is shown', async () => {
    const gcps = [
      [[50, 250], [15552857, 4250950]],
      [[350, 250], [15560968, 4250950]],
      [[350, 50], [15560968, 4258826]],
    ];
    const { app, page, mapUid } = await start('maplat-plugin-actions-held-resize-', {
      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      gcps,
    });
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      await expect(headerButtons(page)).toBeEnabled();

      // 保存版だけが変わる: 画像は 4 倍の大きさ・対応点も 4 倍の位置・並びは逆
      const rewritten = await page.evaluate(async (uid) => {
        const stored = (await window.mapedit.request(uid)) as any;
        const mapObject = {
          ...stored,
          width: 1600,
          height: 1200,
          gcps: [...stored.gcps].reverse().map((gcp: any) => [[gcp[0][0] * 4, gcp[0][1] * 4], gcp[1]]),
        };
        const saved = await window.mapedit.save({ uid, slug: stored.mapID, mapObject, tins: [], expectedRevision: stored.revision } as any);
        return (saved as any)?.result as string;
      }, mapUid);
      expect(rewritten).toBe('Success');

      // 読み直しの中の、新しい画像の源を作る所（サムネイルの在り処の答え）を止めてから、操作を済ませる
      const thumbnailHold = await holdMainHandler(app, 'appassets:file-url');
      await thumbnailHold.arm();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      await expect
        .poll(() => evalMain(app, () => (globalThis as any)['holdWait_appassets:file-url'] === null), { timeout: 15_000 })
        .toBe(true);
      const original = [[50, 250], [350, 250], [350, 50]];
      const readXy = () => page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.gcps.value)).map((gcp: any) => gcp[0]));
      const sourceMaxZoom = () => page.evaluate(() => (window as any).testDebug.illstMapInfo().source.maxZoom as number);
      const before = await sourceMaxZoom();

      // 源を作っている間は、文書も画像も前のまま。その間に 1 点目のマーカーを掴んで動かし、掴んだまま源を作り終えさせる
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      expect(await readXy()).toEqual(original);
      const held = await page.evaluate(() => {
        const info = (window as any).testDebug.illstMapInfo();
        const coord = info.source.xy2SysCoord([50, 250]);
        info.map.getView().setCenter(coord);
        info.map.renderSync();
        const pixel = info.map.getPixelFromCoordinate(coord);
        const rect = document.getElementById('illstMap')!.getBoundingClientRect();
        return { x: rect.left + pixel[0], y: rect.top + pixel[1] - 8 };
      });
      await page.mouse.move(held.x, held.y);
      await page.mouse.down();
      await page.mouse.move(held.x + 10, held.y + 5, { steps: 4 });
      await thumbnailHold.release();

      // 掴んでいる間は読み直さない: 「残しました」と知らせ、文書も画像も前のまま
      const notice = await readOperationNotice(page);
      expect(notice.message).toBe(KEPT_NOTICE);
      expect(await sourceMaxZoom()).toBe(before);
      expect(await readXy()).toEqual(original);

      // 離すと、掴んだ点だけが、掴んだ所の近くで動く（見えている文書と画像の上の値）
      await page.mouse.up();
      await expect.poll(async () => (await readXy())[0], { timeout: 10_000 }).not.toEqual([50, 250]);
      const moved = await readXy();
      expect(moved[1]).toEqual(original[1]);
      expect(moved[2]).toEqual(original[2]);
      expect(Math.abs(moved[0][0] - 50)).toBeLessThan(100);
      expect(Math.abs(moved[0][1] - 250)).toBeLessThan(100);
      expect(await sourceMaxZoom()).toBe(before);
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('an edit made while the reloaded tiles are still loading leaves a draft based on the reloaded revision', async () => {
    const gcps = [
      [[50, 250], [15552857, 4250950]],
      [[350, 250], [15560968, 4250950]],
      [[350, 50], [15560968, 4258826]],
    ];
    const { app, page, mapUid } = await start('maplat-plugin-actions-reload-draft-', {
      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      gcps,
    });
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      await expect(headerButtons(page)).toBeEnabled();

      // ほかの書き手が保存して、保存版の版が進む
      const storedRevision = await page.evaluate(async (uid) => {
        const stored = (await window.mapedit.request(uid)) as any;
        const mapObject = { ...stored, gcps: [...stored.gcps].reverse() };
        const saved = await window.mapedit.save({ uid, slug: stored.mapID, mapObject, tins: [], expectedRevision: stored.revision } as any);
        if ((saved as any)?.result !== 'Success') throw new Error(JSON.stringify(saved));
        return ((await window.mapedit.request(uid)) as any).revision as number;
      }, mapUid);

      const thumbnailHold = await holdMainHandler(app, 'appassets:file-url');
      await thumbnailHold.arm();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      const readXy = () => page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.gcps.value)).map((gcp: any) => gcp[0]));
      await expect.poll(readXy, { timeout: 15_000 }).toEqual([[350, 50], [350, 250], [50, 250]]);
      await expect
        .poll(() => evalMain(app, () => (globalThis as any)['holdWait_appassets:file-url'] === null), { timeout: 15_000 })
        .toBe(true);

      // タイルを待っている間に、マーカーを動かす（未保存の編集が着地する）
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const point = await page.evaluate(() => {
        const info = (window as any).testDebug.illstMapInfo();
        const coord = info.source.xy2SysCoord([50, 250]);
        info.map.getView().setCenter(coord);
        info.map.renderSync();
        const pixel = info.map.getPixelFromCoordinate(coord);
        const rect = document.getElementById('illstMap')!.getBoundingClientRect();
        return { x: rect.left + pixel[0], y: rect.top + pixel[1] - 8 };
      });
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await page.mouse.move(point.x + 10, point.y + 5, { steps: 4 });
      await page.mouse.up();
      await expect.poll(async () => (await readXy())[2], { timeout: 10_000 }).not.toEqual([50, 250]);
      const edited = await readXy();
      const draftOf = () => page.evaluate(async (uid) => {
        const draft = (await window.assetDrafts.get('map', uid)) as any;
        return draft ? { baseRevision: draft.baseRevision as number | null } : null;
      }, mapUid);
      // 下書きは、まず、読み直す前の基点で書かれる（読み直しはまだ済んでいない）
      await expect.poll(draftOf, { timeout: 15_000 }).not.toBeNull();

      // タイルが届いて読み直しが済むと、下書きは、読み直した版を基点にして書き直される（編集は残る）
      await thumbnailHold.release();
      await expect.poll(async () => (await draftOf())?.baseRevision, { timeout: 15_000 }).toBe(storedRevision);
      expect(await readXy()).toEqual(edited);
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a reload that brings another picture adopts the document and the picture together', async () => {
    const gcps = [
      [[50, 250], [15552857, 4250950]],
      [[350, 250], [15560968, 4250950]],
      [[350, 50], [15560968, 4258826]],
    ];
    const { app, page, mapUid } = await start('maplat-plugin-actions-other-picture-', { url: PICTURE_A, gcps });
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      await expect(headerButtons(page)).toBeEnabled();

      // 保存版だけが変わる: 同じ大きさの別の絵・対応点の並びは逆
      expect(await storeOtherPicture(page, mapUid)).toBe('Success');

      // 読み直しの中の、タイルの源を作る所（サムネイルの在り処の答え）を止めてから、操作を済ませる
      const thumbnailHold = await holdMainHandler(app, 'appassets:file-url');
      await thumbnailHold.arm();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      await expect
        .poll(() => evalMain(app, () => (globalThis as any)['holdWait_appassets:file-url'] === null), { timeout: 15_000 })
        .toBe(true);

      // 新しい絵の源ができるまで、画面の文書も絵も、前のまま（新しい文書の点が、前の絵の上に出ない）
      const original = [[50, 250], [350, 250], [350, 50]];
      const reversed = [[350, 50], [350, 250], [50, 250]];
      const shown = () => page.evaluate(() => ({
        xy: JSON.parse(JSON.stringify((window as any).testDebug.gcps.value)).map((gcp: any) => gcp[0]),
        key: (window as any).testDebug.tileSourceDebug().key as string,
      }));
      await page.waitForTimeout(1000);
      const waiting = await shown();
      expect(waiting.xy).toEqual(original);
      expect(waiting.key.startsWith(`${PICTURE_A}|`)).toBe(true);

      // 源ができると、文書と絵が一緒に替わる（文書が新しくなった時には、絵ももう新しい）
      await thumbnailHold.release();
      await expect.poll(async () => (await shown()).xy, { timeout: 30_000 }).toEqual(reversed);
      expect((await shown()).key.startsWith(`${PICTURE_B}|`)).toBe(true);
      const notice = await readOperationNotice(page);
      expect(notice.message).toBe('「外の置き場へ移す」が済みました。');
      await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み/, { timeout: 30_000 });
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a marker moved while another picture is being prepared stays on the document it was moved on, and the view is kept', async () => {
    const gcps = [
      [[50, 250], [15552857, 4250950]],
      [[350, 250], [15560968, 4250950]],
      [[350, 50], [15560968, 4258826]],
    ];
    const { app, page, mapUid } = await start('maplat-plugin-actions-moved-preparing-', { url: PICTURE_A, gcps });
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      await expect(headerButtons(page)).toBeEnabled();

      // 保存版だけが変わる: 同じ大きさの別の絵・対応点の並びは逆
      expect(await storeOtherPicture(page, mapUid)).toBe('Success');

      const thumbnailHold = await holdMainHandler(app, 'appassets:file-url');
      await thumbnailHold.arm();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      await expect
        .poll(() => evalMain(app, () => (globalThis as any)['holdWait_appassets:file-url'] === null), { timeout: 15_000 })
        .toBe(true);

      // 前の絵が出ている間に、(50, 250) に見えているマーカーを掴んで動かし、離す
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const readXy = () => page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.gcps.value)).map((gcp: any) => gcp[0]));
      const point = await page.evaluate(() => {
        const info = (window as any).testDebug.illstMapInfo();
        const coord = info.source.xy2SysCoord([50, 250]);
        info.map.getView().setCenter(coord);
        info.map.renderSync();
        const pixel = info.map.getPixelFromCoordinate(coord);
        const rect = document.getElementById('illstMap')!.getBoundingClientRect();
        return { x: rect.left + pixel[0], y: rect.top + pixel[1] - 8 };
      });
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await page.mouse.move(point.x + 10, point.y + 5, { steps: 4 });
      await page.mouse.up();
      await expect.poll(async () => (await readXy()).some((xy: number[]) => xy[0] === 50 && xy[1] === 250), { timeout: 10_000 }).toBe(false);

      // 源ができても、前の絵の上で動かした点を、新しい文書へ入れない: 表示は読み直さず、「残しました」と知らせる
      await thumbnailHold.release();
      const notice = await readOperationNotice(page);
      expect(notice.message).toBe(KEPT_NOTICE);
      await page.waitForTimeout(1000);
      const kept = await readXy();
      expect(kept[1]).toEqual([350, 250]);
      expect(kept[2]).toEqual([350, 50]);
      expect(Math.abs(kept[0][0] - 50)).toBeLessThan(100);
      expect(Math.abs(kept[0][1] - 250)).toBeLessThan(100);
      const key = await page.evaluate(() => (window as any).testDebug.tileSourceDebug().key as string);
      expect(key.startsWith(`${PICTURE_A}|`)).toBe(true);
      await expect(page.getByTestId('editor-save-state')).toHaveText(/未保存/, { timeout: 30_000 });

      // 保存版は、ほかの書き手が書いたまま（動かした点は入っていない）
      const stored = await page.evaluate(async (uid) => {
        const map = (await window.mapedit.request(uid)) as any;
        return { url: map.url as string, xy: map.gcps.map((gcp: any) => gcp[0]) };
      }, mapUid);
      expect(stored).toEqual({ url: PICTURE_B, xy: [[350, 50], [350, 250], [50, 250]] });
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('an image registered and undone while the reloaded tiles are still loading can be redone and saved after the reload', async () => {
    const gcps = [
      [[50, 250], [15552857, 4250950]],
      [[350, 250], [15560968, 4250950]],
      [[350, 50], [15560968, 4258826]],
    ];
    const session = await start('maplat-plugin-actions-redo-image-', { url: PICTURE_A, gcps });
    const { app, page, mapUid, e2eRoot } = session;
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      await expect(headerButtons(page)).toBeEnabled();

      // ほかの書き手が、対応点の並びを逆にして保存する（保存版の版が進む。絵は同じ）
      const rewritten = await page.evaluate(async (uid) => {
        const stored = (await window.mapedit.request(uid)) as any;
        const mapObject = { ...stored, gcps: [...stored.gcps].reverse() };
        const saved = await window.mapedit.save({ uid, slug: stored.mapID, mapObject, tins: [], expectedRevision: stored.revision } as any);
        return (saved as any)?.result as string;
      }, mapUid);
      expect(rewritten).toBe('Success');

      // 読み直しの中の、タイルの源を作る所を止めてから、操作を済ませる（文書は読み直した物になり、タイルを待つ）
      const thumbnailHold = await holdMainHandler(app, 'appassets:file-url');
      await thumbnailHold.arm();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);
      const readXy = () => page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.gcps.value)).map((gcp: any) => gcp[0]));
      await expect.poll(readXy, { timeout: 15_000 }).toEqual([[350, 50], [350, 250], [50, 250]]);
      await expect
        .poll(() => evalMain(app, () => (globalThis as any)['holdWait_appassets:file-url'] === null), { timeout: 15_000 })
        .toBe(true);

      // タイルを待っている間に、パソコンの画像を登録する（一時の置き場にタイルができる）
      const imagePath = path.join(e2eRoot, 'registered.png');
      const { Jimp } = await import('jimp');
      await new Jimp({ width: 800, height: 600, color: 0x3366ccff }).write(imagePath as `${string}.${string}`);
      await evalMain(app, ({ dialog }, selected) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selected] })) as typeof dialog.showOpenDialog;
      }, imagePath);
      const shownUrl = () => page.evaluate(() => (window as any).testDebug.mapData.value.url_ as string);
      const urlBefore = await shownUrl();
      await page.getByTestId('map-upload-image').click();
      const okButton = page.getByRole('button', { name: 'OK' });
      await expect(okButton).toBeEnabled({ timeout: 60_000 });
      await okButton.click();
      await expect.poll(shownUrl, { timeout: 30_000 }).not.toBe(urlBefore);
      const registeredUrl = await shownUrl();
      const saveState = page.getByTestId('editor-save-state');
      await expect(saveState).toHaveText(/未保存/, { timeout: 30_000 });

      // 「元に戻す」で保存済みの所へ戻る（「やり直す」は押せる）
      await page.getByTestId('editor-undo').click();
      await expect.poll(shownUrl, { timeout: 30_000 }).toBe(urlBefore);
      await expect(saveState).toHaveText(/保存済み/, { timeout: 30_000 });
      await expect(page.getByTestId('editor-redo')).toBeEnabled();

      // タイルが届いて、読み直しが済む
      await thumbnailHold.release();
      await expect(headerButtons(page)).toBeEnabled({ timeout: 30_000 });
      await page.waitForTimeout(1000);

      // 「やり直す」で登録した画像へ戻り、そのまま保存できる（一時の置き場のタイルが残っている）
      await page.getByTestId('editor-redo').click();
      await expect.poll(shownUrl, { timeout: 30_000 }).toBe(registeredUrl);
      await expect(saveState).toHaveText(/未保存/, { timeout: 30_000 });
      await page.getByTestId('editor-save').click();
      await expect(saveState).toHaveText(/保存済み/, { timeout: 60_000 });
      const stored = await page.evaluate(async (uid) => {
        const map = (await window.mapedit.request(uid)) as any;
        return { width: map.width as number, height: map.height as number };
      }, mapUid);
      expect(stored).toEqual({ width: 800, height: 600 });
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a decimal point typed into a coordinate field survives the saved version arriving', async () => {
    const gcps = [
      [[50, 250], [15552857, 4250950]],
      [[350, 250], [15560968, 4250950]],
      [[350, 50], [15560968, 4258826]],
    ];
    const { app, page, mapUid } = await start('maplat-plugin-actions-keep-point-', { url: PICTURE_A, gcps });
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });

      // 対応点を選ぶ（右クリックでメニューが出る時に、その対応点が選ばれる）
      await pressIllstXy(page, [50, 250], 'right', -8);
      await expect.poll(async () => (await illstMenuTexts(page)).length, { timeout: 10_000 }).toBeGreaterThan(0);
      await page.locator('select:has(option[value="coordinate"])').selectOption('coordinate');
      const xField = page.locator('div.col-md-2', { has: page.locator('label:text-is("X")') }).locator('input');
      await expect(xField).toBeEnabled();
      await expect(xField).toHaveValue('50');

      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      const requestHold = await holdMainHandler(app, 'mapedit:request');
      await requestHold.arm();
      const quiet: ExampleActionSpec = { id: 'move', title: TITLE, places: ['mapEdit.header'] };
      await registerExamplePlugin(page, { id: PLUGIN, actions: [quiet], canRun: { [mapUid]: true }, run: { kind: 'wait' } });
      await expect(headerButtons(page)).toBeEnabled();
      await headerButtons(page).click();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible();
      expect(await settleExampleRun(page, PLUGIN, { ok: true })).toBe(1);
      await expect(progress).toHaveCount(0);

      // 保存版が届くまでの間に、欄の末尾へ小数点だけを打つ（50.5 の打ちかけ。数に読めば、まだ 50 のまま）
      await page.getByTestId('map-tab-gcps').click();
      await expect(xField).toBeEnabled();
      await xField.click();
      await page.keyboard.press('End');
      await page.keyboard.type('.');
      await expect(xField).toHaveValue('50.');
      await requestHold.release();

      // 打ちかけを残す: 表示は読み直さず、欄の字も欄も、そのまま
      const notice = await readOperationNotice(page);
      expect(notice.message).toBe(KEPT_NOTICE);
      await expect(xField).toHaveValue('50.');
      await expect(xField).toBeEnabled();
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a context menu left open across an undo is closed, and a new one acts on the point it shows', async () => {
    const gcps = [
      [[50, 250], [15552857, 4250950]],
      [[350, 250], [15560968, 4250950]],
      [[350, 50], [15560968, 4258826]],
    ];
    const { app, page, mapUid } = await start('maplat-plugin-actions-menu-undo-', { url: PICTURE_A, gcps });
    try {
      await autoAnswerDialogs(app);
      await openMap(page, mapUid);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      const readXy = () => page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.gcps.value)).map((gcp: any) => gcp[0]));
      const rightClickMarker = (xy: [number, number]) => rightClickIllstMarker(page, xy);
      // 地図の移動（何の移動かは特定していない）が遅れて届くと、開いたメニューはその場で閉じる（製品の仕様）。
      // 負荷が高いと 1 回目の右クリックの直後に移動が届くことがあるので、メニューが出るまで右クリックをやり直す
      const openMarkerMenu = async (xy: [number, number]) => {
        for (let attempt = 0; attempt < 3; attempt++) {
          await rightClickMarker(xy);
          try {
            await expect.poll(() => illstMenuTexts(page), { timeout: 4_000 }).toContain('マーカー削除');
            return;
          } catch (error) {
            if (attempt === 2) throw error;
            // やり直すのは「開いてから地図の移動で閉じた」ときだけ。隠れたメニューに項目が無ければ、右クリックが効いていない
            const hidden = await page.locator('#illstMap .ol-ctx-menu-container.ol-ctx-menu-hidden > ul > li')
              .evaluateAll((items) => items.map((item) => (item as HTMLElement).textContent?.trim() ?? ''));
            expect(hidden).toContain('マーカー削除');
          }
        }
      };

      // 1 点目（(50, 250)）を消す → 並びは (350,250)・(350,50)
      await openMarkerMenu([50, 250]);
      await clickIllstMenuItem(page, 'マーカー削除');
      await expect.poll(readXy, { timeout: 10_000 }).toEqual([[350, 250], [350, 50]]);
      await page.waitForTimeout(1500);

      // 今の 1 点目（(350, 250)）の上でメニューを開いたまま、「元に戻す」を押す
      await openMarkerMenu([350, 250]);
      const undo = (await page.getByTestId('editor-undo').boundingBox())!;
      await page.mouse.click(undo.x + undo.width / 2, undo.y + undo.height / 2);
      await expect.poll(readXy, { timeout: 10_000 }).toEqual([[50, 250], [350, 250], [350, 50]]);
      await page.waitForTimeout(1000);

      // 戻す前の文書の上で開いたメニューは、もう出ていない（項目は、戻す前の点の番号を持っていた）。
      // 移動で閉じただけなら項目が残るので、隠れたものも含めて項目が消えていることを見る
      expect(await illstMenuTexts(page)).toEqual([]);
      expect(await page.locator('#illstMap .ol-ctx-menu-container > ul > li').count()).toBe(0);

      // 開き直したメニューは、見えている点（(350, 250)）に効く
      await openMarkerMenu([350, 250]);
      await clickIllstMenuItem(page, 'マーカー削除');
      await expect.poll(readXy, { timeout: 10_000 }).toEqual([[50, 250], [350, 50]]);
    } finally {
      await quitElectronApplication(app);
    }
  });
});
