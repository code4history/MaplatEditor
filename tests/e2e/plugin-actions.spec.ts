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

interface Session {
  app: ElectronApplication;
  page: Page;
  e2eRoot: string;
  mapUid: string;
}

/** 隔離した root で起動し、日本語にして、保存済みの地図を 1 件用意する */
async function start(prefix: string): Promise<Session> {
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), prefix));
  const { app, page } = await launch(e2eRoot);
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  const mapUid = await page.evaluate(async (slug) => {
    const saved = await window.mapedit.save({ slug, mapObject: {
      mapID: slug, title: { ja: '試験用の地図' }, label: {},
      officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: '© 試験' }, dataAttr: {}, description: {}, license: 'PD', dataLicense: 'CC BY-SA',
      reference: '', url: '', lang: 'ja', imageExtension: 'png', width: 400, height: 300,
      gcps: [], edges: [], sub_maps: [], strictMode: 'loose', vertexMode: 'plain', status: 'New',
    } as any, tins: [] });
    if (!saved || saved.result !== 'Success') throw new Error(`map seed failed: ${JSON.stringify(saved)}`);
    return saved.uid as string;
  }, MAP_SLUG);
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
      expect(notice.message).toBe(
        '「外の置き場へ移す」は済みましたが、保存していない変更があるため、表示を読み直していません。',
      );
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
      expect(notice.message).toBe(
        '「外の置き場へ移す」は済みましたが、保存していない変更があるため、表示を読み直していません。',
      );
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
});
