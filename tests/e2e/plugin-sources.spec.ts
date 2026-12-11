// プラグインの選び元（アセットを選ぶ画面のタブと、IIIF から取り込む画面のボタン）の e2e。
//
// ホストを模す: 試験のコードが renderer で window.maplatEditor.plugins.register(manifest, impl) を呼ぶ
// （helpers/pluginHost.ts）。何も登録しない窓は、デスクトップ版と同じ姿である。
// 一覧の項目の画像は、外へ取りに行かない値（data: の小さい PNG と、出してはいけない値）だけを使う。
// IIIF の「調べる」の相手は、MAPLAT_E2E_ROOT の下の応答の表（iiif-import-dialog.spec.ts と同じ道）。
// 後ろに見える地図の下地も、外へ取りに行かせない（1x1 の透明な PNG を返す）。
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { launch } from './helpers/launchIsolated';
import {
  examplePluginCalls,
  registerExamplePlugin,
  reregisterExamplePlugin,
  settleExampleList,
  settleExamplePick,
  unregisterExamplePlugin,
  type ExamplePluginSpec,
  type ExampleSourceItem,
} from './helpers/pluginHost';
import { takeScreenshot } from './helpers/screenshot';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const fixtureDir = path.join(projectRoot, 'tests', 'fixtures', 'iiif');

const LIBRARY = '@example/library';
const SHELF_NAME = `${LIBRARY}/shelf`;
const SHELF_TITLE = { ja: '資料の棚', en: 'Shelf' };
const CATALOG_TITLE = { ja: '資料の目録', en: 'Catalog' };
const PICK_FAILED_JA = '選んだものを使えませんでした。もう一度お試しください。';

// 1x1 の透明な PNG
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const ITEMS: ExampleSourceItem[] = [
  { id: 'one', title: '資料 1', thumbnailUrl: PNG },
  // 別のホストの http の画像は出さない（「画像なし」になる）
  { id: 'two', title: '資料 2', thumbnailUrl: 'http://img.example.test/blocked.png' },
];
const ASSET_UID = '11111111-2222-4333-8444-555555555555';
const OTHER_ASSET_UID = '66666666-7777-4888-9999-000000000000';

const MANIFEST_URL = 'https://dl.ndl.go.jp/api/iiif/948741/manifest.json';
const DIRECT_INFO_URL = 'https://iiif.example.test/http-service/info.json';

// 下地の地図に返す 1x1 の透明な PNG（外のタイルを取りに行かせない）
const TRANSPARENT_TILE = Buffer.from(PNG.slice(PNG.indexOf(',') + 1), 'base64');

interface Session {
  app: ElectronApplication;
  page: Page;
}

/** 隔離した root で起動し、日本語にする。IIIF の「調べる」の相手（応答の表）も置く */
async function start(prefix: string): Promise<Session> {
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), prefix));
  const table = {
    [MANIFEST_URL]: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      file: path.join(fixtureDir, 'ndl-948741.manifest.json'),
    },
    [DIRECT_INFO_URL]: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      file: path.join(fixtureDir, 'http-service.info.json'),
    },
  };
  await writeFile(path.join(e2eRoot, 'iiif-responses.json'), JSON.stringify(table), 'utf8');
  const { app, page } = await launch(e2eRoot);
  for (const pattern of ['**/tile.openstreetmap.org/**', '**/cyberjapandata.gsi.go.jp/**', '**/t.tilemap.jp/**', '**/basemaps.cartocdn.com/**']) {
    await page.route(pattern, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: TRANSPARENT_TILE }));
  }
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

/** ポイントを 1 つ持つ POI の集まりを作り、その編集の画面でポイントを選ぶ（属性の入力が出る） */
async function openPointEditor(page: Page): Promise<void> {
  const uid = await page.evaluate(async () => {
    const slug = 'plugin-sources-points';
    const created = await window.poiSources.createLocal({ slug, title: { ja: slug }, lang: 'ja' });
    if (!created || created.result !== 'Success') throw new Error(`create failed: ${JSON.stringify(created)}`);
    const saved = await window.poiSources.save(created.uid, {
      slug,
      title: { ja: slug },
      fc: {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', id: 'a1', geometry: { type: 'Point', coordinates: [135.76, 35.01] }, properties: { name: 'A1' } }],
      },
      expectedRevision: created.revision,
    });
    if (!saved || saved.result !== 'Success') throw new Error(`save failed: ${JSON.stringify(saved)}`);
    return created.uid as string;
  });
  await page.evaluate((nextHash) => { location.hash = nextHash; }, `#/poisources/${uid}`);
  await expect(page.locator('.poi-side-pane')).toBeVisible({ timeout: 15_000 });
  await page.locator('.poi-feature-row').filter({ has: page.locator('.poi-feature-row-id', { hasText: /^a1$/ }) }).click();
  await expect(iconField(page)).toHaveCount(1);
}

const picker = (page: Page) => page.getByTestId('asset-picker-dialog');
const sourceTabs = (page: Page) => page.getByTestId('asset-picker-external-tab');
const sourceTab = (page: Page, name: string) => picker(page).locator(`[data-plugin-source="${name}"]`);
const browser = (page: Page) => picker(page).getByTestId('external-item-browser');
const items = (page: Page) => picker(page).getByTestId('external-item');
const pickError = (page: Page) => page.getByTestId('asset-picker-external-error');
const localTab = (page: Page, label: string) => picker(page).locator('.nav-link', { hasText: new RegExp(`^\\s*${label}\\s*$`) });

// 「選択」のボタンは同じ名前で並ぶ（アイコン・選択時アイコン・画像の行）ので、ラベルの入った塊で絞る
const iconField = (page: Page) =>
  page.locator('.icon-ref-field').filter({ has: page.locator('label', { hasText: /^アイコン$/ }) });
const imagesBlock = (page: Page) => page.locator('div.mb-2').filter({ has: page.locator('> label', { hasText: /^画像$/ }) });

/** アイコンの欄の「選択」から、アセットを選ぶ画面（アイコンの時）を開く */
async function openIconPicker(page: Page): Promise<void> {
  await iconField(page).getByRole('button', { name: '選択', exact: true }).click();
  await expect(picker(page)).toBeVisible();
  await expect(picker(page).locator('.modal-title')).toHaveText('アイコンを選択');
}

/** 「画像を追加」で足した行の「選択」から、アセットを選ぶ画面（画像の時）を開く */
async function openImagePicker(page: Page): Promise<void> {
  const rowButtons = imagesBlock(page).getByRole('button', { name: '選択', exact: true });
  if ((await rowButtons.count()) === 0) await page.getByRole('button', { name: '画像を追加', exact: true }).click();
  await rowButtons.first().click();
  await expect(picker(page)).toBeVisible();
  await expect(picker(page).locator('.modal-title')).toHaveText('画像を選択');
}

async function closePicker(page: Page): Promise<void> {
  await picker(page).locator('.modal-footer button').click();
  await expect(picker(page)).toHaveCount(0);
}

async function openIiifDialog(page: Page): Promise<void> {
  await page.evaluate(() => { location.hash = '#/maplist'; });
  await page.locator('[data-resource-list="map"]').waitFor({ state: 'visible', timeout: 30_000 });
  await page.getByTestId('map-import-iiif').click();
  await expect(page.getByTestId('iiif-import-dialog')).toBeVisible();
}

const iiifSourceButtons = (page: Page) => page.getByTestId('iiif-import-external');
const sourcePicker = (page: Page) => page.getByTestId('external-item-picker-dialog');

/** 一覧の部品の DOM の要素に印を付ける（作り直されたら印は消える） */
async function markBrowser(page: Page, mark: string): Promise<void> {
  await browser(page).evaluate((el, value) => { (el as HTMLElement & { __mark?: string }).__mark = value; }, mark);
}
const browserMark = (page: Page) => browser(page).evaluate((el) => (el as HTMLElement & { __mark?: string }).__mark ?? null);

/** 描画が 1 回済むまで待つ（「変わっていない」を見る前に、遅れて届いた物が描かれる間を置く） */
async function nextFrame(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

const listCalls = async (page: Page, id: string) => (await examplePluginCalls(page, id)).list;
const pickCalls = async (page: Page, id: string) => (await examplePluginCalls(page, id)).pick;

function assetSource(overrides: Partial<ExamplePluginSpec> & { title?: Record<string, string>; items?: ExampleSourceItem[]; list?: 'wait' | 'fail' } = {}): ExamplePluginSpec {
  const { title, items: sourceItems, list, ...rest } = overrides;
  return {
    id: LIBRARY,
    sources: [{ id: 'shelf', title: title ?? SHELF_TITLE, place: 'asset', items: sourceItems ?? ITEMS, list, pick: 'wait' }],
    ...rest,
  };
}

test.describe('plugin sources', () => {
  test('a window with no plugin registered shows no source tab and no source button', async ({}, testInfo) => {
    test.setTimeout(240_000);
    const { app, page } = await start('maplat-plugin-sources-none-');
    try {
      await openPointEditor(page);
      const check = async (shots: boolean) => {
        await openIconPicker(page);
        await expect(sourceTabs(page)).toHaveCount(0);
        await expect(picker(page).locator('.nav-link')).toHaveText(['アイコンセット', 'アセット', 'URL']);
        await expect(browser(page)).toHaveCount(0);
        if (shots) await takeScreenshot(page, testInfo.outputPath('no-plugin-asset-picker.png'));
        await closePicker(page);
        await openImagePicker(page);
        await expect(sourceTabs(page)).toHaveCount(0);
        await expect(picker(page).locator('.nav-link')).toHaveText(['アセット', 'URL']);
        await closePicker(page);
      };
      await check(true);
      // 入口を消した窓でも同じ（再読み込みはしない）
      await page.evaluate(() => { delete (window as { maplatEditor?: unknown }).maplatEditor; });
      await check(false);

      await openIiifDialog(page);
      await expect(iiifSourceButtons(page)).toHaveCount(0);
      await expect(page.getByTestId('iiif-import-inspect')).toBeVisible();
      await takeScreenshot(page, testInfo.outputPath('no-plugin-iiif-import.png'));
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('the asset picker lists a registered source in a tab and uses what the source returns', async ({}, testInfo) => {
    test.setTimeout(240_000);
    const { app, page } = await start('maplat-plugin-sources-asset-');
    try {
      await openPointEditor(page);
      await registerExamplePlugin(page, assetSource());
      await openIconPicker(page);

      // タブは 1 つ。名前は宣言の題の日本語。押すまで一覧は読まない
      await expect(sourceTabs(page)).toHaveCount(1);
      await expect(sourceTabs(page)).toHaveText('資料の棚');
      await expect(sourceTabs(page)).toHaveAttribute('data-plugin-source', SHELF_NAME);
      await expect(picker(page).locator('.nav-link')).toHaveText(['アイコンセット', 'アセット', '資料の棚', 'URL']);
      expect(await listCalls(page, LIBRARY)).toEqual([]);

      await sourceTab(page, SHELF_NAME).click();
      await expect(items(page)).toHaveCount(2);
      expect(await listCalls(page, LIBRARY)).toEqual([{ source: 'shelf', args: { q: '', locale: 'ja' } }]);
      // 出してよい画像はそのまま、出してはいけない画像は「画像なし」
      await expect(items(page).nth(0).locator('img')).toHaveAttribute('src', PNG);
      await expect(items(page).nth(1).locator('img')).toHaveAttribute('src', /no_image/);
      await expect(items(page).nth(1).locator('img')).not.toHaveAttribute('src', /img\.example\.test/);

      // 手元のタブへ行って戻る・同じタブをもう一度押す: 一覧は読み直さず、同じ DOM の要素のまま
      await markBrowser(page, 'kept');
      await localTab(page, 'アセット').click();
      await expect(browser(page)).toBeHidden();
      await sourceTab(page, SHELF_NAME).click();
      await expect(browser(page)).toBeVisible();
      await sourceTab(page, SHELF_NAME).click();
      await expect(items(page)).toHaveCount(2);
      expect(await browserMark(page)).toBe('kept');
      expect(await listCalls(page, LIBRARY)).toHaveLength(1);

      // 選ぶ → プラグインが失敗の文を返す: その文（日本語）が出て、画面は開いたまま
      await items(page).nth(0).click();
      await expect(items(page).nth(0)).toBeDisabled();
      expect(await pickCalls(page, LIBRARY)).toEqual([{ source: 'shelf', id: 'one', context: { locale: 'ja' } }]);
      expect(await settleExamplePick(page, LIBRARY, 'shelf', { err: { ja: '今は選べません', en: 'Not available now' } })).toBe(1);
      await expect(pickError(page)).toContainText('今は選べません');
      await expect(picker(page)).toBeVisible();
      await expect(items(page).nth(0)).toBeEnabled();
      await takeScreenshot(page, testInfo.outputPath('asset-picker-source-failure.png'));

      // 選んだ答えを待たせたまま、手元のタブへ行き、選び元のタブを押して戻る
      await items(page).nth(1).click();
      await expect(items(page).nth(1)).toBeDisabled();
      await localTab(page, 'アセット').click();
      await expect(browser(page)).toBeHidden();
      await sourceTab(page, SHELF_NAME).click();
      await expect(browser(page)).toBeVisible();
      await expect(sourceTab(page, SHELF_NAME)).toHaveClass(/active/);
      expect(await browserMark(page)).toBe('kept');
      expect(await listCalls(page, LIBRARY)).toHaveLength(1);
      // その後に答えが届くと、ふつうに選ばれる: 画面が閉じ、欄に返した uid が入る
      expect(await settleExamplePick(page, LIBRARY, 'shelf', { uid: ASSET_UID })).toBe(1);
      await expect(picker(page)).toHaveCount(0);
      await expect(iconField(page).locator('input')).toHaveValue(ASSET_UID);

      // 選んだ答えを待たせたまま画面を閉じる: 後から届いた答えで、欄は変わらない
      await openIconPicker(page);
      await sourceTab(page, SHELF_NAME).click();
      await expect(items(page)).toHaveCount(2);
      await items(page).nth(0).click();
      await expect(items(page).nth(0)).toBeDisabled();
      await closePicker(page);
      expect(await settleExamplePick(page, LIBRARY, 'shelf', { uid: OTHER_ASSET_UID })).toBe(1);
      await nextFrame(page);
      await expect(iconField(page).locator('input')).toHaveValue(ASSET_UID);
      await expect(picker(page)).toHaveCount(0);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('the asset picker switches between two sources', async ({}, testInfo) => {
    test.setTimeout(240_000);
    const { app, page } = await start('maplat-plugin-sources-two-');
    const ALPHA = '@example/alpha';
    const BETA = '@example/beta';
    try {
      await openPointEditor(page);
      // 並びは登録の順でなく、プラグインの id の順
      await registerExamplePlugin(page, assetSource({ id: BETA, title: { ja: 'B の棚', en: 'Shelf B' }, items: [{ id: 'b1', title: 'B の資料' }] }));
      await registerExamplePlugin(page, assetSource({ id: ALPHA, title: { ja: 'A の棚', en: 'Shelf A' }, list: 'wait' }));
      await openImagePicker(page);
      await expect(sourceTabs(page)).toHaveText(['A の棚', 'B の棚']);

      // A の一覧を待たせたまま B へ切り替える。A の答えが後から届いても、B の一覧は変わらない
      await sourceTab(page, `${ALPHA}/shelf`).click();
      await expect.poll(async () => (await listCalls(page, ALPHA)).length).toBe(1);
      await sourceTab(page, `${BETA}/shelf`).click();
      await expect(items(page)).toHaveText(['B の資料']);
      await expect(sourceTab(page, `${BETA}/shelf`)).toHaveClass(/active/);
      await expect(sourceTab(page, `${ALPHA}/shelf`)).not.toHaveClass(/active/);
      expect(await settleExampleList(page, ALPHA, 'shelf', { items: [{ id: 'a-late', title: 'A の遅い資料' }] })).toBe(1);
      await nextFrame(page);
      await expect(items(page)).toHaveText(['B の資料']);

      // A へ戻ると、A の一覧をもう 1 回読む
      await sourceTab(page, `${ALPHA}/shelf`).click();
      await expect.poll(async () => (await listCalls(page, ALPHA)).length).toBe(2);
      expect(await settleExampleList(page, ALPHA, 'shelf', { items: [{ id: 'a1', title: 'A の資料' }] })).toBe(1);
      await expect(items(page)).toHaveText(['A の資料']);

      // A で失敗の行を出し、B へ切り替えると、その行は消える
      await items(page).first().click();
      expect(await settleExamplePick(page, ALPHA, 'shelf', { err: { ja: 'A では選べません', en: 'Not in A' } })).toBe(1);
      await expect(pickError(page)).toContainText('A では選べません');
      await sourceTab(page, `${BETA}/shelf`).click();
      await expect(items(page)).toHaveText(['B の資料']);
      await expect(pickError(page)).toHaveCount(0);

      // B で選んだ答えを待つ間、A のタブは押せない
      await items(page).first().click();
      await expect(items(page).first()).toBeDisabled();
      await expect(sourceTab(page, `${ALPHA}/shelf`)).toBeDisabled();
      await expect(sourceTab(page, `${BETA}/shelf`)).toBeEnabled();
      await takeScreenshot(page, testInfo.outputPath('asset-picker-two-sources.png'));
      expect(await settleExamplePick(page, BETA, 'shelf', { uid: ASSET_UID })).toBe(1);
      await expect(picker(page)).toHaveCount(0);
      await expect(imagesBlock(page).locator('input').first()).toHaveValue(ASSET_UID);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('sources follow registrations while a screen is open', async () => {
    test.setTimeout(240_000);
    const { app, page } = await start('maplat-plugin-sources-follow-');
    try {
      await openPointEditor(page);
      await registerExamplePlugin(page, assetSource());
      await openIconPicker(page);
      await sourceTab(page, SHELF_NAME).click();
      await expect(items(page)).toHaveText(['資料 1', '資料 2']);
      const search = browser(page).locator('input');
      await search.fill('abc');
      await expect.poll(async () => (await listCalls(page, LIBRARY)).at(-1)?.args.q).toBe('abc');
      await markBrowser(page, 'kept');

      // 同じ宣言での登録し直し: 一覧は同じ DOM の要素のままで、検索語も残る。続きの検索は新しい実装を呼ぶ
      await reregisterExamplePlugin(page, LIBRARY, assetSource({ items: [{ id: 'n1', title: '新しい資料' }] }));
      await nextFrame(page);
      await expect(sourceTabs(page)).toHaveCount(1);
      expect(await browserMark(page)).toBe('kept');
      await expect(search).toHaveValue('abc');
      expect(await listCalls(page, LIBRARY)).toEqual([]);
      await search.fill('abcd');
      await expect.poll(async () => listCalls(page, LIBRARY)).toEqual([{ source: 'shelf', args: { q: 'abcd', locale: 'ja' } }]);
      await expect(items(page)).toHaveText(['新しい資料']);

      // 開いている選び元を外す: ポインタを動かさなくても、タブと一覧が消え、手元のタブへ戻る
      await unregisterExamplePlugin(page, LIBRARY);
      await expect(sourceTabs(page)).toHaveCount(0);
      await expect(browser(page)).toHaveCount(0);
      await expect(localTab(page, 'アイコンセット')).toHaveClass(/active/);
      await expect(picker(page)).toBeVisible();
      await closePicker(page);

      // IIIF から取り込む画面でも、登録・解除でボタンが出入りする（ポインタもフォーカスも動かさない）
      await openIiifDialog(page);
      await expect(iiifSourceButtons(page)).toHaveCount(0);
      await registerExamplePlugin(page, {
        id: LIBRARY,
        sources: [{ id: 'catalog', title: CATALOG_TITLE, place: 'iiifImport', items: ITEMS }],
      });
      await expect(iiifSourceButtons(page)).toHaveText(['資料の目録']);
      await unregisterExamplePlugin(page, LIBRARY);
      await expect(iiifSourceButtons(page)).toHaveCount(0);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('the IIIF import dialog inspects the URL a source returns', async ({}, testInfo) => {
    test.setTimeout(300_000);
    const { app, page } = await start('maplat-plugin-sources-iiif-');
    try {
      await registerExamplePlugin(page, {
        id: LIBRARY,
        sources: [{ id: 'catalog', title: CATALOG_TITLE, place: 'iiifImport', items: ITEMS, pick: 'wait' }],
      });
      await openIiifDialog(page);
      const sourceButton = iiifSourceButtons(page);
      const inspect = page.getByTestId('iiif-import-inspect');
      const cancel = page.getByTestId('iiif-cancel');
      const urlField = page.getByTestId('iiif-import-url');
      const pickOne = async () => {
        await sourceButton.click();
        await expect(sourcePicker(page)).toBeVisible();
        await expect(sourcePicker(page).locator('.modal-title')).toHaveText('資料の目録');
        await sourcePicker(page).getByTestId('external-item').first().click();
        await expect(sourcePicker(page)).toHaveCount(0);
      };

      await expect(sourceButton).toHaveText(['資料の目録']);
      await expect(sourceButton).toHaveAttribute('data-plugin-source', `${LIBRARY}/catalog`);
      await pickOne();
      expect(await pickCalls(page, LIBRARY)).toEqual([{ source: 'catalog', id: 'one', context: { locale: 'ja' } }]);
      // 答えを待つ間: 「調べる」と選び元のボタンは押せず、「やめる」は押せる
      await urlField.fill(MANIFEST_URL);
      await expect(inspect).toBeDisabled();
      await expect(sourceButton).toBeDisabled();
      await expect(cancel).toBeEnabled();
      // その間に URL の欄で Enter を押しても、「調べる」は走らない。同じ相手へ試験から 1 回聞いて、
      // その答えが戻った後（Enter で走っていれば、その結果がもう出ている）でも、canvas も判定も出ていない
      await urlField.press('Enter');
      const probe = await page.evaluate((manifestUrl) => window.iiifImport.inspect({ manifestUrl }), MANIFEST_URL);
      expect(probe.ok).toBe(true);
      await nextFrame(page);
      await expect(page.getByTestId('iiif-canvas-option')).toHaveCount(0);
      await expect(page.getByTestId('iiif-verdict')).toHaveCount(0);
      await expect(cancel).toBeEnabled();

      // 答えが届く: 欄が選んだ URL になり、今の「調べる」の結果（選んだ URL の判定）が出る
      expect(await settleExamplePick(page, LIBRARY, 'catalog', { url: DIRECT_INFO_URL })).toBe(1);
      await expect(urlField).toHaveValue(DIRECT_INFO_URL);
      await expect(page.getByTestId('iiif-verdict-kind')).toHaveText('書誌だけ IIIF から');
      await expect(page.getByTestId('iiif-canvas-option')).toHaveCount(0);
      await expect(inspect).toBeEnabled();

      // プラグインが失敗の文を返す
      await pickOne();
      expect(await settleExamplePick(page, LIBRARY, 'catalog', { err: { ja: 'この資料は取り込めません', en: 'Cannot import this' } })).toBe(1);
      await expect(page.getByTestId('iiif-import-external-error')).toContainText('この資料は取り込めません');
      await takeScreenshot(page, testInfo.outputPath('iiif-import-source-failure.png'));

      // 答えを待たせたまま「やめる」: 画面が閉じ、後から答えが届いても何も起きない
      await pickOne();
      await cancel.click();
      await expect(page.getByTestId('iiif-import-dialog')).toHaveCount(0);
      expect(await settleExamplePick(page, LIBRARY, 'catalog', { url: DIRECT_INFO_URL })).toBe(1);
      await nextFrame(page);
      await expect(page.getByTestId('iiif-import-dialog')).toHaveCount(0);

      // 答えを待たせたまま選び元を外す: ボタンが消え、標準の失敗の文が出る
      await page.getByTestId('map-import-iiif').click();
      await expect(page.getByTestId('iiif-import-dialog')).toBeVisible();
      await pickOne();
      await unregisterExamplePlugin(page, LIBRARY);
      await expect(page.getByTestId('iiif-import-external-error')).toContainText(PICK_FAILED_JA);
      await expect(sourceButton).toHaveCount(0);
      await expect(cancel).toBeEnabled();
      await expect(urlField).toHaveValue('');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('an older list answer does not replace the answer to a newer search', async () => {
    test.setTimeout(240_000);
    const { app, page } = await start('maplat-plugin-sources-search-');
    try {
      await openPointEditor(page);
      await registerExamplePlugin(page, assetSource({ list: 'wait' }));
      await openIconPicker(page);
      await sourceTab(page, SHELF_NAME).click();
      await expect.poll(async () => (await listCalls(page, LIBRARY)).length).toBe(1);
      await browser(page).locator('input').fill('abc');
      await expect.poll(async () => (await listCalls(page, LIBRARY)).map((call) => call.args.q)).toEqual(['', 'abc']);

      // 2 回目（新しい検索）に先に答え、その後で 1 回目に答える
      expect(await settleExampleList(page, LIBRARY, 'shelf', { items: [{ id: 'second', title: '二回目の資料' }] }, 1)).toBe(1);
      await expect(items(page)).toHaveText(['二回目の資料']);
      expect(await settleExampleList(page, LIBRARY, 'shelf', { items: [{ id: 'first', title: '一回目の資料' }] }, 0)).toBe(1);
      await nextFrame(page);
      await expect(items(page)).toHaveText(['二回目の資料']);
    } finally {
      await quitElectronApplication(app);
    }
  });
});
