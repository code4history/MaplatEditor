// プラグインの選び元（地図の編集の画面で、地図画像を選ぶ画面と、IIIF のまま配る地図の画像の差し替え）の e2e。
//
// ホストを模す: 試験のコードが renderer で window.maplatEditor.plugins.register(manifest, impl) を呼ぶ
// （helpers/pluginHost.ts）。何も登録しない窓は、デスクトップ版と同じ姿である。
// 取得は外へ出さない。IIIF の配信先（info.json とタイル）と下地の地図は route で差し替え、
// 一覧の項目の画像は data: の小さい PNG と、出してはいけない値だけを使う。
// OS のファイルの選択は開かない: main の showOpenDialog は、呼ばれた数を数えて取りやめを返す物に替える。
// 対応点の上書きの確かめ（showMessageBox）は、すぐ OK を返す物と、答えを後から決められる物を切り替える。
// 時間は page.clock（plugin-actions.spec.ts と同じ形）。
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { launch } from './helpers/launchIsolated';
import { readOperationNotice } from './helpers/operationNotice';
import {
  examplePluginCalls,
  registerExamplePlugin,
  settleExampleList,
  settleExamplePick,
  unregisterExamplePlugin,
  unregisterExamplePluginAndClick,
  type ExampleSourceItem,
  type ExampleSourceSpec,
} from './helpers/pluginHost';
import { takeScreenshot } from './helpers/screenshot';

const PLUGIN = '@example/maps';
const SOURCE_NAME = `${PLUGIN}/shelf`;
const SECOND_PLUGIN = '@example/atlas';
const SECOND_NAME = `${SECOND_PLUGIN}/shelf`;
const TITLE = { ja: '地図の棚', en: 'Map shelf' };
const SECOND_TITLE = { ja: '地図の目録', en: 'Map catalog' };
const PICK_FAILED_JA = '選んだものを使えませんでした。もう一度お試しください。';
const WITHDRAWN_JA = '選び元が使えなくなったので、取りやめました。';
const UNRESPONSIVE_JA = '応答がありません。閉じても、エディターの外の処理は止まりません。';

const SERVICE = 'https://dl.ndl.go.jp/api/iiif/948741/R0000003';
const REPLACED_SERVICE = 'https://dl.ndl.go.jp/api/iiif/948741/R0000004';
const SECOND_REPLACED_SERVICE = 'https://dl.ndl.go.jp/api/iiif/948741/R0000005';

// 1x1 の透明な PNG（外のタイルや下地の地図を取りに行かせない）
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG = `data:image/png;base64,${PNG_BASE64}`;
const TRANSPARENT_TILE = Buffer.from(PNG_BASE64, 'base64');

const ITEMS: ExampleSourceItem[] = [
  { id: 'one', title: '地図 1', thumbnailUrl: PNG },
  // 別のホストの http の画像は出さない（「画像なし」になる）
  { id: 'two', title: '地図 2', thumbnailUrl: 'http://img.example.test/blocked.png' },
];

interface Session {
  app: ElectronApplication;
  page: Page;
  plainUid: string;
  iiifUid: string;
}

const sourceSpec = (overrides: Partial<ExampleSourceSpec> = {}): ExampleSourceSpec => ({
  id: 'shelf',
  title: TITLE,
  place: 'mapImage',
  items: ITEMS,
  pick: 'wait',
  ...overrides,
});

const answerFor = (url: string, extra: Record<string, unknown> = {}) => ({
  delivery: { type: 'iiifImage', url },
  width: 2000,
  height: 1500,
  ...extra,
});

/** main の dialog を、数えて、取りやめや答えを後から決められる物に替える */
async function installDialogs(app: ElectronApplication): Promise<void> {
  await evalMain(app, ({ dialog }) => {
    const g = globalThis as any;
    g.__MAP_IMAGE_E2E__ = { confirm: 0, open: 0, hold: false, pending: [] as Array<(value: unknown) => void> };
    dialog.showMessageBox = ((..._args: unknown[]) => {
      const state = g.__MAP_IMAGE_E2E__;
      state.confirm += 1;
      if (!state.hold) return Promise.resolve({ response: 0, checkboxChecked: false });
      return new Promise((resolve) => {
        state.pending.push(resolve);
      });
    }) as unknown as typeof dialog.showMessageBox;
    dialog.showOpenDialog = (async () => {
      g.__MAP_IMAGE_E2E__.open += 1;
      return { canceled: true, filePaths: [] };
    }) as unknown as typeof dialog.showOpenDialog;
  });
}

const dialogCounts = (app: ElectronApplication) =>
  evalMain(app, () => {
    const state = (globalThis as any).__MAP_IMAGE_E2E__;
    return { confirm: state.confirm as number, open: state.open as number, pending: state.pending.length as number };
  });

const holdConfirm = (app: ElectronApplication, hold: boolean) =>
  evalMain(app, (_electron, value) => {
    (globalThis as any).__MAP_IMAGE_E2E__.hold = value;
  }, hold);

/** 待たせている確かめに OK（先頭のボタン）を返す。返した数を返す */
const answerConfirm = (app: ElectronApplication) =>
  evalMain(app, () => {
    const state = (globalThis as any).__MAP_IMAGE_E2E__;
    const waiting = state.pending.splice(0) as Array<(value: unknown) => void>;
    for (const resolve of waiting) resolve({ response: 0, checkboxChecked: false });
    return waiting.length;
  });

/** 隔離した root で起動し、日本語にして、取得を差し替え、ふつうの地図と IIIF のまま配る地図を 1 件ずつ用意する */
async function start(prefix: string): Promise<Session> {
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), prefix));
  const { app, page } = await launch(e2eRoot);
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  // IIIF の配信先（info.json とタイル）。どの配信先の info.json にも、その配信先の @id で答える
  await page.route('https://dl.ndl.go.jp/api/iiif/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/info.json')) {
      const id = url.slice(0, -'/info.json'.length);
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          '@context': 'http://iiif.io/api/image/2/context.json',
          '@id': id,
          protocol: 'http://iiif.io/api/image',
          width: 4074,
          height: 2705,
          tiles: [{ width: 512, scaleFactors: [1, 2, 4, 8] }],
          profile: ['http://iiif.io/api/image/2/level1.json'],
        }),
      });
      return;
    }
    await route.fulfill({ status: 200, headers: { 'content-type': 'image/png', 'access-control-allow-origin': '*' }, body: TRANSPARENT_TILE });
  });
  for (const pattern of ['**/tile.openstreetmap.org/**', '**/cyberjapandata.gsi.go.jp/**', '**/t.tilemap.jp/**', '**/basemaps.cartocdn.com/**']) {
    await page.route(pattern, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: TRANSPARENT_TILE }));
  }
  await installDialogs(app);
  const uids = await page.evaluate(async ({ service }) => {
    const base = {
      title: { ja: '試験用の地図' }, label: {}, officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: '© 試験' }, dataAttr: {}, description: {}, license: 'PD', dataLicense: 'CC BY-SA',
      reference: '', url: '', lang: 'ja', gcps: [], edges: [], sub_maps: [], strictMode: 'loose', vertexMode: 'plain', status: 'New',
    } as any;
    const plainSlug = 'map-image-plain';
    const plain = await window.mapedit.save({ slug: plainSlug, mapObject: { ...base, mapID: plainSlug, imageExtension: 'png', width: 400, height: 300 }, tins: [] });
    if (!plain || plain.result !== 'Success') throw new Error(`seed plain failed: ${JSON.stringify(plain)}`);
    const iiifSlug = 'map-image-iiif';
    const iiif = await window.mapedit.save({
      slug: iiifSlug,
      mapObject: { ...base, mapID: iiifSlug, title: { ja: 'IIIF のまま配る地図' }, width: 4074, height: 2705, delivery: { type: 'iiifImage', url: service }, iiif: { image: service } },
      tins: [],
    });
    if (!iiif || iiif.result !== 'Success') throw new Error(`seed iiif failed: ${JSON.stringify(iiif)}`);
    return { plainUid: plain.uid as string, iiifUid: iiif.uid as string };
  }, { service: SERVICE });
  return { app, page, ...uids };
}

/** 地図の編集の画面を開く（一覧を経由する。同じ画面の中での uid の替えでは読み直されない） */
async function openMap(page: Page, uid: string): Promise<void> {
  await page.evaluate(() => { location.hash = '#/maplist'; });
  await page.locator('[data-resource-list="map"]').waitFor({ state: 'visible', timeout: 30_000 });
  await page.evaluate((target) => { location.hash = `#/mapedit?uid=${target}`; }, uid);
  await expect(page.getByTestId('map-upload-image')).toBeVisible({ timeout: 60_000 });
  await page.waitForFunction((target) => (window as any).testDebug?.mapData?.value?.uid === target, uid, { timeout: 60_000 });
}

const uploadButton = (page: Page) => page.getByTestId('map-upload-image');
const reasonIcon = (page: Page) => page.getByTestId('map-upload-image-iiif-reason');
const pickerDialog = (page: Page) => page.getByTestId('map-image-picker-dialog');
const externalTabs = (page: Page) => pickerDialog(page).getByTestId('map-image-picker-external-tab');
const itemButtons = (page: Page) => pickerDialog(page).getByTestId('external-item');
const progress = (page: Page) => page.getByTestId('operation-progress-dialog');

const mapDelivery = (page: Page) =>
  page.evaluate(() => {
    const data = (window as any).testDebug.mapData.value;
    return { delivery: data.delivery ?? null, width: data.width, height: data.height };
  });

/** 画面が描き直しを 2 回終えるまで待つ（「起きていないこと」を見る前に、続きの処理を流す。時間は待たない） */
const settleFrames = (page: Page) =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

/** 「地図画像をインポート」を押して、選ぶ画面を出す */
async function openPicker(page: Page): Promise<void> {
  await uploadButton(page).click();
  await expect(pickerDialog(page)).toBeVisible({ timeout: 30_000 });
}

/** 選ぶ画面で、n 番目の選び元のタブを開き、一覧が出るのを待つ */
async function openSourceTab(page: Page, index: number): Promise<void> {
  await externalTabs(page).nth(index).click();
  await expect(itemButtons(page).first()).toBeVisible({ timeout: 15_000 });
}

test.describe('map image sources', () => {
  test('a window with nothing registered keeps the local way and the stopped entrance', async ({}, testInfo) => {
    const { app, page, plainUid, iiifUid } = await start('maplat-map-image-none-');
    try {
      // ふつうの地図: 押せる。理由の i は無い
      await openMap(page, plainUid);
      await expect(uploadButton(page)).toBeEnabled();
      await expect(reasonIcon(page)).toHaveCount(0);
      await takeScreenshot(page, testInfo.outputPath('map-image-row-plain.png'));
      // IIIF のまま配る地図: 押せない。理由の i が在る
      await openMap(page, iiifUid);
      await expect(uploadButton(page)).toBeDisabled();
      await expect(reasonIcon(page)).toHaveCount(1);
      // 登録の入口を消した後に開き直しても同じ（ページは読み込み直さない）
      await page.evaluate(() => { delete (window as any).maplatEditor; });
      await openMap(page, iiifUid);
      await expect(uploadButton(page)).toBeDisabled();
      await expect(reasonIcon(page)).toHaveCount(1);
      await takeScreenshot(page, testInfo.outputPath('map-image-row-iiif.png'));
      await openMap(page, plainUid);
      await expect(uploadButton(page)).toBeEnabled();
      await expect(reasonIcon(page)).toHaveCount(0);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a source opens the entrance of a map delivered over IIIF, and its pick replaces the image', async ({}, testInfo) => {
    const { app, page, iiifUid } = await start('maplat-map-image-replace-');
    try {
      await openMap(page, iiifUid);
      await expect(uploadButton(page)).toBeDisabled();
      // ポインタもフォーカスも動かさずに、登録だけで入口が開き、理由の i が消える
      await registerExamplePlugin(page, { id: PLUGIN, sources: [sourceSpec()] });
      await expect(uploadButton(page)).toBeEnabled();
      await expect(reasonIcon(page)).toHaveCount(0);
      // 押す → 確かめ（すぐ OK） → 選ぶ画面に、「パソコンから」と選び元のタブ
      await uploadButton(page).click();
      await expect(pickerDialog(page)).toBeVisible({ timeout: 30_000 });
      expect((await dialogCounts(app)).confirm).toBe(1);
      await expect(pickerDialog(page).locator('.nav-tabs .nav-link')).toHaveText(['パソコンから', '地図の棚']);
      await expect(externalTabs(page)).toHaveCount(1);
      await expect(externalTabs(page)).toHaveAttribute('data-plugin-source', SOURCE_NAME);
      // タブを押すまで list は呼ばれない
      expect((await examplePluginCalls(page, PLUGIN)).list).toHaveLength(0);
      await openSourceTab(page, 0);
      expect((await examplePluginCalls(page, PLUGIN)).list).toEqual([{ source: 'shelf', args: { q: '', locale: 'ja' } }]);
      await expect(itemButtons(page)).toHaveCount(2);
      // 出してよい画像はそのまま、出してはいけない画像は「画像なし」
      await expect(itemButtons(page).nth(0).locator('img')).toHaveAttribute('src', PNG);
      await expect(itemButtons(page).nth(1).locator('img')).toHaveAttribute('src', /no_image/);
      await takeScreenshot(page, testInfo.outputPath('map-image-picker-tabs.png'));
      // 項目を押す → 選ぶ画面が閉じ、進み具合の画面 → pick は (id, { mapUid, locale })
      await itemButtons(page).nth(0).click();
      await expect(pickerDialog(page)).toHaveCount(0);
      await expect(progress(page)).toContainText('地図画像をインポートしていますです。');
      await expect.poll(async () => (await examplePluginCalls(page, PLUGIN)).pick.length).toBe(1);
      expect((await examplePluginCalls(page, PLUGIN)).pick[0]).toEqual({
        source: 'shelf',
        id: 'one',
        context: { mapUid: iiifUid, locale: 'ja' },
      });
      // 答え（注意の文つき）→ 成功の文 → OK → 地図に、2 つの欄だけの配信先と、大きさ
      await takeScreenshot(page, testInfo.outputPath('map-image-progress.png'));
      expect(await settleExamplePick(page, PLUGIN, 'shelf', answerFor(REPLACED_SERVICE, { warnings: [{ ja: '画像の向きを確かめてください。', en: 'Check the orientation.' }] }))).toBe(1);
      await expect(progress(page)).toContainText('地図画像をインポートしました。');
      await progress(page).getByRole('button').click();
      await expect(progress(page)).toHaveCount(0);
      expect(await mapDelivery(page)).toEqual({ delivery: { type: 'iiifImage', url: REPLACED_SERVICE }, width: 2000, height: 1500 });
      expect(await readOperationNotice(page)).toEqual({ message: '画像の向きを確かめてください。', detail: '' });
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a failure, an answer of the wrong shape and a source that goes away write nothing', async ({}, testInfo) => {
    const { app, page, iiifUid } = await start('maplat-map-image-failure-');
    try {
      await openMap(page, iiifUid);
      const original = await mapDelivery(page);
      await registerExamplePlugin(page, { id: PLUGIN, sources: [sourceSpec()] });
      await expect(uploadButton(page)).toBeEnabled();

      const pickFirst = async () => {
        await openPicker(page);
        await openSourceTab(page, 0);
        await itemButtons(page).nth(0).click();
        await expect(progress(page)).toBeVisible();
      };

      // 失敗の文: 進み具合の画面が閉じ、知らせに文。地図は前のまま
      await pickFirst();
      expect(await settleExamplePick(page, PLUGIN, 'shelf', { err: { ja: '今は使えません。', en: 'Not available now.' } })).toBe(1);
      await expect(progress(page)).toHaveCount(0);
      expect(await readOperationNotice(page)).toEqual({ message: '今は使えません。', detail: '' });
      expect(await mapDelivery(page)).toEqual(original);

      // 形の違う答え（配信の種類が違う）: 標準の文。地図は前のまま
      await pickFirst();
      expect(await settleExamplePick(page, PLUGIN, 'shelf', { delivery: { type: 'url', url: REPLACED_SERVICE }, width: 10, height: 10 })).toBe(1);
      await expect(progress(page)).toHaveCount(0);
      await expect(page.getByTestId('operation-notice')).toContainText(PICK_FAILED_JA);
      expect(await mapDelivery(page)).toEqual(original);

      // 選んでいる最中に登録が外れる: 画面が閉じ、取りやめの知らせ。後から答えが来ても前のまま。入口が止まる
      await pickFirst();
      await unregisterExamplePlugin(page, PLUGIN);
      await expect(progress(page)).toHaveCount(0);
      await expect(page.getByTestId('operation-notice')).toContainText(WITHDRAWN_JA);
      expect(await settleExamplePick(page, PLUGIN, 'shelf', answerFor(REPLACED_SERVICE))).toBe(1);
      await expect(uploadButton(page)).toBeDisabled();
      await expect(reasonIcon(page)).toHaveCount(1);
      expect(await mapDelivery(page)).toEqual(original);
      await takeScreenshot(page, testInfo.outputPath('map-image-withdrawn.png'));

      // 選ぶ画面を開いたまま登録を外す: 選ぶ画面が閉じる
      await registerExamplePlugin(page, { id: PLUGIN, sources: [sourceSpec()] });
      await expect(uploadButton(page)).toBeEnabled();
      await openPicker(page);
      await openSourceTab(page, 0);
      await unregisterExamplePlugin(page, PLUGIN);
      await expect(pickerDialog(page)).toHaveCount(0);

      // 選び元が 2 つ: 開いている方だけを外すと、選ぶ画面は残り、「パソコンから」のタブへ戻る
      await registerExamplePlugin(page, { id: PLUGIN, sources: [sourceSpec()] });
      await registerExamplePlugin(page, { id: SECOND_PLUGIN, sources: [sourceSpec({ title: SECOND_TITLE })] });
      await expect(uploadButton(page)).toBeEnabled();
      await openPicker(page);
      await expect(externalTabs(page)).toHaveCount(2);
      await expect(externalTabs(page).nth(0)).toHaveAttribute('data-plugin-source', SECOND_NAME);
      await openSourceTab(page, 1);
      await expect(externalTabs(page).nth(1)).toHaveClass(/active/);
      await unregisterExamplePlugin(page, PLUGIN);
      await expect(pickerDialog(page)).toBeVisible();
      await expect(externalTabs(page)).toHaveCount(1);
      await expect(pickerDialog(page).locator('.nav-tabs .nav-link.active')).toHaveText('パソコンから');
      await takeScreenshot(page, testInfo.outputPath('map-image-picker-back-to-local.png'));
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('a source that stops answering can be closed after the time limit, and the entrance works again', async ({}, testInfo) => {
    const { app, page, iiifUid } = await start('maplat-map-image-silent-');
    try {
      await openMap(page, iiifUid);
      const original = await mapDelivery(page);
      await registerExamplePlugin(page, { id: PLUGIN, sources: [sourceSpec()] });
      await expect(uploadButton(page)).toBeEnabled();
      await page.clock.install();
      await openPicker(page);
      await openSourceTab(page, 0);
      await itemButtons(page).nth(0).click();
      await expect(progress(page)).toBeVisible();
      // 119 秒では閉じられない。121 秒で、応答が無い旨の文と、押せる「閉じる」
      await expect(progress(page).getByRole('button')).toHaveCount(0);
      await page.clock.fastForward(119_000);
      await expect(progress(page).getByRole('button')).toHaveCount(0);
      await expect(progress(page)).not.toContainText(UNRESPONSIVE_JA);
      await page.clock.fastForward(2_000);
      await expect(progress(page)).toContainText(UNRESPONSIVE_JA);
      await expect(progress(page).getByRole('button')).toBeEnabled();
      await expect(progress(page).getByRole('button')).toHaveText('閉じる');
      await takeScreenshot(page, testInfo.outputPath('map-image-unresponsive.png'));
      // 押すと、画面が閉じ、知らせは出ない。後から答えが来ても、地図は前のまま
      await progress(page).getByRole('button').click();
      await expect(progress(page)).toHaveCount(0);
      await expect(page.getByTestId('operation-notice')).toHaveCount(0);
      expect(await settleExamplePick(page, PLUGIN, 'shelf', answerFor(REPLACED_SERVICE))).toBe(1);
      await expect(page.getByTestId('operation-notice')).toHaveCount(0);
      expect(await mapDelivery(page)).toEqual(original);
      // もう一度、「地図画像をインポート」から選べる（選んでいる最中の印が残っていない）
      await openPicker(page);
      await openSourceTab(page, 0);
      await itemButtons(page).nth(1).click();
      await expect(progress(page)).toBeVisible();
      await expect.poll(async () => (await examplePluginCalls(page, PLUGIN)).pick.map((call) => call.id)).toEqual(['one', 'two']);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('two sources of an ordinary map show as tabs, the late list of one never replaces the other, and the pick makes the map delivered over IIIF', async () => {
    const { app, page, plainUid } = await start('maplat-map-image-two-');
    try {
      await openMap(page, plainUid);
      await expect(uploadButton(page)).toBeEnabled();
      const waiting = (title: typeof TITLE) => sourceSpec({ title, items: undefined, list: 'wait' });
      await registerExamplePlugin(page, { id: PLUGIN, sources: [waiting(TITLE)] });
      await registerExamplePlugin(page, { id: SECOND_PLUGIN, sources: [waiting(SECOND_TITLE)] });
      await openPicker(page);
      // 手元のタブと、選び元 2 つ。並びはプラグインの id の順
      await expect(pickerDialog(page).locator('.nav-tabs .nav-link')).toHaveText(['パソコンから', '地図の目録', '地図の棚']);
      await expect(externalTabs(page).nth(0)).toHaveAttribute('data-plugin-source', SECOND_NAME);
      await expect(externalTabs(page).nth(1)).toHaveAttribute('data-plugin-source', SOURCE_NAME);
      // A の一覧を待たせたまま、B へ切り替える
      await externalTabs(page).nth(0).click();
      await expect.poll(async () => (await examplePluginCalls(page, SECOND_PLUGIN)).list.length).toBe(1);
      await externalTabs(page).nth(1).click();
      await expect.poll(async () => (await examplePluginCalls(page, PLUGIN)).list.length).toBe(1);
      expect(await settleExampleList(page, PLUGIN, 'shelf', { items: [{ id: 'b-one', title: '棚の地図' }] })).toBe(1);
      await expect(itemButtons(page)).toHaveCount(1);
      await expect(itemButtons(page).first()).toHaveAttribute('title', '棚の地図');
      // A に答えを返しても、B の一覧は変わらない
      expect(await settleExampleList(page, SECOND_PLUGIN, 'shelf', { items: [{ id: 'a-one', title: '目録の地図' }] })).toBe(1);
      await settleFrames(page);
      await expect(itemButtons(page)).toHaveCount(1);
      await expect(itemButtons(page).first()).toHaveAttribute('title', '棚の地図');
      // B から選ぶ → 地図に配信先が入り、IIIF のまま配る地図の形になる（タイルの URL・拡張子の欄が消える）
      await expect(page.getByTestId('map-image-extension')).toHaveCount(1);
      await itemButtons(page).first().click();
      await expect.poll(async () => (await examplePluginCalls(page, PLUGIN)).pick.length).toBe(1);
      expect(await settleExamplePick(page, PLUGIN, 'shelf', answerFor(SECOND_REPLACED_SERVICE))).toBe(1);
      await expect(progress(page)).toContainText('地図画像をインポートしました。');
      await progress(page).getByRole('button').click();
      expect(await mapDelivery(page)).toEqual({ delivery: { type: 'iiifImage', url: SECOND_REPLACED_SERVICE }, width: 2000, height: 1500 });
      await expect(page.getByTestId('map-image-extension')).toHaveCount(0);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('the entrance is judged from a fresh read of the table, not from the count the button shows', async () => {
    const { app, page, iiifUid } = await start('maplat-map-image-fresh-');
    try {
      await openMap(page, iiifUid);
      await registerExamplePlugin(page, { id: PLUGIN, sources: [sourceSpec()] });
      await expect(uploadButton(page)).toBeEnabled();
      const none = { confirm: 0, open: 0, pending: 0 };

      // (a) 登録を外した同じ同期の区間で「地図画像をインポート」を押す: 確かめも手元の選択も出ず、選ぶ画面も出ない
      await unregisterExamplePluginAndClick(page, PLUGIN, '[data-testid="map-upload-image"]');
      await expect(uploadButton(page)).toBeDisabled();
      await expect(reasonIcon(page)).toHaveCount(1);
      expect(await dialogCounts(app)).toEqual(none);
      await expect(pickerDialog(page)).toHaveCount(0);

      // (b) 登録し直して、選ぶ画面を開く。登録を外した同じ同期の区間で「パソコンから」を押す: 手元の選択は始まらず、選ぶ画面は閉じる
      await registerExamplePlugin(page, { id: PLUGIN, sources: [sourceSpec()] });
      await expect(uploadButton(page)).toBeEnabled();
      await openPicker(page);
      const before = await dialogCounts(app);
      expect(before.confirm).toBe(1);
      await unregisterExamplePluginAndClick(page, PLUGIN, '[data-testid="map-image-picker-dialog"] .btn.btn-primary');
      await expect(pickerDialog(page)).toHaveCount(0);
      await expect(uploadButton(page)).toBeDisabled();
      expect(await dialogCounts(app)).toEqual({ confirm: 1, open: 0, pending: 0 });

      // (c) 登録し直して「地図画像をインポート」を押し、確かめを待たせたまま、登録を外す → 確かめに OK: 選ぶ画面も手元の選択も開かず、入口が止まっている
      await registerExamplePlugin(page, { id: PLUGIN, sources: [sourceSpec()] });
      await expect(uploadButton(page)).toBeEnabled();
      await holdConfirm(app, true);
      await uploadButton(page).click();
      await expect.poll(async () => (await dialogCounts(app)).pending).toBe(1);
      await unregisterExamplePlugin(page, PLUGIN);
      await expect(uploadButton(page)).toBeDisabled();
      expect(await answerConfirm(app)).toBe(1);
      await settleFrames(page);
      await expect(pickerDialog(page)).toHaveCount(0);
      expect(await dialogCounts(app)).toEqual({ confirm: 2, open: 0, pending: 0 });
      await expect(reasonIcon(page)).toHaveCount(1);

      // (d) 対照: 登録が在るまま、確かめに OK → 選ぶ画面が開く（確かめ 1 回・手元の選択 0 回）
      await holdConfirm(app, false);
      await registerExamplePlugin(page, { id: PLUGIN, sources: [sourceSpec()] });
      await expect(uploadButton(page)).toBeEnabled();
      await uploadButton(page).click();
      await expect(pickerDialog(page)).toBeVisible({ timeout: 30_000 });
      expect(await dialogCounts(app)).toEqual({ confirm: 3, open: 0, pending: 0 });
    } finally {
      await quitElectronApplication(app);
    }
  });
});
