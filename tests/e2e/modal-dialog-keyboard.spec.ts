// 窓（モーダル）のキーボード操作: アプリの窓ぜんぶを、同じ表で同じ手順で回す。
//
// 手順（helpers/modalDialogs.ts の exerciseWindow）: 開いたら中にフォーカス・裏は触れない（inert）・
// Tab を窓の部品の数より多く押しても外へ出ない・フォーカスが外にあっても Esc が届く（閉じる窓は閉じ、
// 進み具合の窓は終わるまで閉じない）・閉じたら押したボタンへ戻る。
// 表に載せた窓は scripts/modal-dialog-smoke.mjs の表と同じ（窓が増えたら、どちらにも足す）。
// あわせて、窓が 2 枚重なるとき（IIIF の取り込みの上に選ぶ画面）は手前だけが効き、閉じたら奥へ戻ること、
// 進み具合の窓が出ている間は取り込みを二重に始められないことを確かめる。
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { launch } from './helpers/launchIsolated';
import { baseMapMasterDoc, seedBaseMap } from './helpers/baseMapSeed';
import { exerciseWindow, insideWindow, markOpener, markedElementIsFocused, type WindowCase } from './helpers/modalDialogs';
import { registerExamplePlugin, unregisterExamplePlugin } from './helpers/pluginHost';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const fixtureDir = path.join(projectRoot, 'tests/fixtures/poi-io');
const SHOTS = process.env.MODAL_DIALOG_SHOTS;

// 1x1 の透明な PNG（外のタイルや下地の地図を取りに行かせない）
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG = `data:image/png;base64,${PNG_BASE64}`;
const TRANSPARENT_TILE = Buffer.from(PNG_BASE64, 'base64');

async function start(prefix: string): Promise<{ app: ElectronApplication; page: Page; root: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  const { app, page } = await launch(root);
  for (const pattern of ['**/tile.openstreetmap.org/**', '**/cyberjapandata.gsi.go.jp/**', '**/t.tilemap.jp/**', '**/basemaps.cartocdn.com/**', 'https://example.com/**']) {
    await page.route(pattern, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: TRANSPARENT_TILE }));
  }
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  return { app, page, root };
}

async function openHash(page: Page, hash: string): Promise<void> {
  await page.evaluate((next) => { location.hash = next; }, hash);
  await page.waitForLoadState('domcontentloaded');
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const exportButton = (page: Page) => page.locator('[data-editor-action="export"]');

/** 窓の表の行を、1 行 1 試験として回す */
function table(group: string, rows: WindowCase[], setup: (page: Page, app: ElectronApplication, root: string) => Promise<void>): void {
  test(`${group}: ${rows.map((row) => row.name).join('・')}`, async () => {
    test.setTimeout(420_000);
    const { app, page, root } = await start(`maplat-modal-${group}-`);
    try {
      await setup(page, app, root);
      for (const row of rows) {
        await test.step(row.name, async () => {
          await exerciseWindow(page, row, { afterOpen: (p) => shot(p, `window-${row.testId}`), afterFirstTab: (p) => shot(p, `window-${row.testId}-tab1`) });
        });
      }
    } finally {
      await quitElectronApplication(app);
    }
  });
}

// ---------------------------------------------------------------------------
// 地図の編集: エクスポートの中身の選択・タイルセットの選択・対応点の CSV の確認
// ---------------------------------------------------------------------------
async function seedStrictMap(page: Page, saveFolder: string): Promise<string> {
  const slug = `modal-map-${Date.now()}`;
  const toMerc = (x: number, y: number): number[] => [
    15551351.4 + (x / 400) * (15562483.3 - 15551351.4),
    4249117.8 + ((300 - y) / 300) * (4259837.2 - 4249117.8),
  ];
  const gcps = [[[50, 250], toMerc(50, 250)], [[350, 250], toMerc(350, 250)], [[350, 50], toMerc(350, 50)]];
  const seeded = await page.evaluate(async ({ slug: s, gcps: g }) => {
    const mapObject = {
      mapID: s, title: { ja: '窓の試験の地図' }, officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: '窓の試験' }, dataAttr: {}, description: {}, license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
      imageExtension: 'png', width: 400, height: 300, gcps: g, edges: [] as unknown[], sub_maps: [] as unknown[],
      strictMode: 'strict', vertexMode: 'plain', status: 'New',
    };
    const r1 = await window.mapedit.save({ slug: s, mapObject, tins: [] });
    if (!r1 || r1.result !== 'Success') throw new Error(`seed failed: ${JSON.stringify(r1)}`);
    return { uid: r1.uid as string, mapObject };
  }, { slug, gcps });
  await mkdir(path.join(saveFolder, 'originals'), { recursive: true });
  await writeFile(path.join(saveFolder, 'originals', `${seeded.uid}.png`), Buffer.from(PNG_BASE64, 'base64'));
  await page.evaluate(async ({ slug: s, uid, mapObject }) => {
    const tin = await window.mapedit.updateTin(mapObject.gcps, mapObject.edges, 0, [mapObject.width, mapObject.height], mapObject.strictMode, mapObject.vertexMode);
    if (!Array.isArray(tin) || !tin[1] || typeof tin[1] !== 'object') throw new Error(`TIN compile failed: ${JSON.stringify(tin)}`);
    const r2 = await window.mapedit.save({ slug: s, uid, mapObject, tins: [tin[1]] });
    if (!r2 || r2.result !== 'Success') throw new Error(`compiled save failed: ${JSON.stringify(r2)}`);
  }, { slug, uid: seeded.uid, mapObject: seeded.mapObject });
  return seeded.uid;
}

async function openMapEdit(page: Page, uid: string): Promise<void> {
  await openHash(page, `#/mapedit?uid=${uid}`);
  await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60_000 });
  await page.evaluate((png) => { (window as any).testDebug.mapData.value.url_ = png; }, PNG);
  const outcome = await page.evaluate(() => Promise.race([
    (window as any).testDebug.loadMapTiles().then(() => 'fulfilled', () => 'rejected'),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 30_000)),
  ]));
  expect(outcome).toBe('fulfilled');
  await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30_000 });
}

table('map', [
  {
    name: 'エクスポートの中身の選択', testId: 'map-export-options', escape: 'closes',
    opener: exportButton, open: async (page) => { await exportButton(page).click(); },
  },
  {
    name: 'タイルセットの選択', testId: 'merc-tile-set-modal', escape: 'closes',
    opener: (page) => page.getByTestId('merc-generate-button'),
    prepare: async (page) => {
      await page.getByTestId('map-tab-merc').click();
      await expect(page.getByTestId('merc-generate-button')).toBeEnabled({ timeout: 30_000 });
      // 帰属表記が空だと、作る前にタイルセットの選択が開く（保存できる地図は帰属表記を持つので、画面の中の値だけを空にする）
      await page.evaluate(() => { (window as any).testDebug.mapData.value.attr = { ja: '' }; });
    },
    open: async (page) => { await page.getByTestId('merc-generate-button').click(); },
  },
  {
    name: '対応点の CSV の確認', testId: 'gcp-csv-dialog', escape: 'closes',
    opener: (page) => page.getByTestId('map-edit-gcp-csv-pick'),
    prepare: async (page) => {
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('map-function-select').selectOption('csv');
    },
    open: async (page) => { await page.getByTestId('map-edit-gcp-csv-pick').click(); },
  },
  {
    name: '参考情報を足す', testId: 'reference-dialog', escape: 'closes',
    opener: (page) => page.getByTestId('reference-add'),
    prepare: async (page) => {
      await page.getByTestId('map-tab-gcps').click();
      await page.getByTestId('reference-toggle').click();
    },
    open: async (page) => { await page.getByTestId('reference-add').click(); },
  },
], async (page, app, root) => {
  const saveFolder = await page.evaluate(() => window.settings.get('saveFolder'));
  const csv = path.join(root, 'points.csv');
  await writeFile(csv, ['pixel_x,pixel_y,lng,lat,name', '100,200,139.70,35.60,a', '120.5,210.25,139.71,35.61,b', '300,100,139.75,35.65,c'].join('\n'));
  await evalMain(app, ({ dialog }, selected: string) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selected] })) as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  }, csv);
  await openMapEdit(page, await seedStrictMap(page, saveFolder));
});

// ---------------------------------------------------------------------------
// 地図画像の取り込み: 進み具合の窓（終わるまで閉じない）・地図画像を選ぶ画面（プラグインの選び元があるとき）
// ---------------------------------------------------------------------------
const uploadButton = (page: Page) => page.getByTestId('map-upload-image');

async function holdOpenDialog(app: ElectronApplication): Promise<void> {
  await evalMain(app, ({ dialog }) => {
    const g = globalThis as any;
    g.__MODAL_E2E__ = { open: 0, release: null as null | ((value: unknown) => void) };
    dialog.showOpenDialog = ((..._args: unknown[]) => {
      g.__MODAL_E2E__.open += 1;
      return new Promise((resolve) => { g.__MODAL_E2E__.release = resolve; });
    }) as unknown as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
}
const openCalls = (app: ElectronApplication): Promise<number> => evalMain(app, () => (globalThis as any).__MODAL_E2E__.open as number);
const releaseOpenDialog = (app: ElectronApplication, filePath: string): Promise<void> => evalMain(app, (_electron, selected: string) => {
  const state = (globalThis as any).__MODAL_E2E__;
  state.release?.({ canceled: false, filePaths: [selected] });
  state.release = null;
}, filePath);

test('map image: 進み具合の窓（終わるまで閉じない）と、取り込みを二重に始めない', async () => {
  test.setTimeout(300_000);
  const { app, page, root } = await start('maplat-modal-progress-');
  try {
    const badImage = path.join(root, 'not-an-image.png');
    await writeFile(badImage, 'これは画像ではありません');
    await holdOpenDialog(app);
    await openHash(page, '#/mapedit');
    await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('map-title').fill('modal test');
    await page.getByTestId('map-slug').fill(`modal-test-${Date.now()}`);
    await page.getByTestId('map-attr').fill('modal test');

    await exerciseWindow(page, {
      name: '進み具合', testId: 'operation-progress-dialog', escape: 'never',
      opener: uploadButton,
      open: async (p) => {
        await uploadButton(p).click();
        // 開いたら、フォーカスは「中断」にある
        await expect(p.getByTestId('operation-progress-cancel')).toBeFocused({ timeout: 30_000 });
        await shot(p, 'progress-open');
      },
      finish: async (p) => {
        // 進み具合の窓が出ている間は、取り込みを 2 つ目に始められない（画面のボタンを押す形でも、入口でも止まる）
        for (let i = 0; i < 3; i += 1) await uploadButton(p).evaluate((el) => (el as HTMLButtonElement).click());
        await p.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        expect(await openCalls(app), 'ファイルを選ぶ窓は 1 回しか開かない').toBe(1);
        expect(await p.getByTestId('operation-progress-dialog').count()).toBe(1);
        // 終わる（選んだファイルが画像でなく、取り込みが失敗する）→ 「OK」だけが出て、フォーカスはそこへ移る
        await releaseOpenDialog(app, badImage);
        const ok = p.getByTestId('operation-progress-close');
        await expect(ok).toBeVisible({ timeout: 60_000 });
        await expect(ok).toBeFocused();
        await expect(p.getByTestId('operation-progress-cancel')).toHaveCount(0);
        await shot(p, 'progress-finished');
        await p.keyboard.press('Enter');
      },
    });
    // 閉じたあとは、また取り込める
    await markOpener(uploadButton(page));
    expect(await markedElementIsFocused(page)).toBe(true);
  } finally {
    await quitElectronApplication(app);
  }
});

test('map image: プラグインの選び元があるとき、地図画像を選ぶ画面も同じ手順で回る', async () => {
  test.setTimeout(300_000);
  const { app, page } = await start('maplat-modal-image-picker-');
  try {
    await holdOpenDialog(app);
    await openHash(page, '#/mapedit');
    await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30_000 });
    await registerExamplePlugin(page, {
      id: '@example/maps',
      sources: [{ id: 'shelf', title: { ja: '地図の棚' }, place: 'mapImage', items: [{ id: 'one', title: '地図 1', thumbnailUrl: PNG }], pick: 'wait' }],
    });
    await exerciseWindow(page, {
      name: '地図画像を選ぶ画面', testId: 'map-image-picker-dialog', escape: 'closes',
      opener: uploadButton, open: async (p) => { await uploadButton(p).click(); },
    });
    await unregisterExamplePlugin(page, '@example/maps');
  } finally {
    await quitElectronApplication(app);
  }
});

// ---------------------------------------------------------------------------
// アプリの編集: 利用範囲・ホームポジション・エクスポートの中身の選択・鍵の入力
// ---------------------------------------------------------------------------
test('app: 利用範囲の小窓・ホームポジションの小窓・エクスポートの中身の選択・鍵の入力・アプリの取り込みの確認', async () => {
  test.setTimeout(420_000);
  const { app, page, root } = await start('maplat-modal-app-');
  try {
    const stamp = Date.now();
    const tmsSlug = `modal-tms-${stamp}`;
    const googleSlug = `modal-google-${stamp}`;
    await seedBaseMap(page, tmsSlug, baseMapMasterDoc({
      kind: 'tms', maptype: null, url: 'https://example.com/{z}/{x}/{y}.png', title: { ja: '窓の試験の下地' }, label: { ja: '窓の試験の下地' },
      coverageLngLats: [[130.25, 32.5], [131.75, 32.5], [131.75, 33.25], [130.9, 33.8], [130.25, 33.25]],
    }));
    await seedBaseMap(page, googleSlug, baseMapMasterDoc({ kind: 'google', maptype: 'google_roadmap', url: '', title: { ja: '窓の試験の Google' } }));
    const saveApp = (slug: string, sources: unknown[]) => page.evaluate(async ({ slug: s, srcs }) => {
      const saved = await window.appedit.save({
        slug: s,
        document: {
          appID: s, appName: { ja: '窓の試験のアプリ' }, title: { ja: '窓の試験のアプリ' }, description: {}, keywords: '', siteUrl: '', lang: 'ja',
          sources: srcs, pois: [], httpSettings: {}, appSettings: {}, manifestSettings: {},
        },
      });
      if (!saved || saved.result !== 'Success') throw new Error(`app create failed: ${JSON.stringify(saved)}`);
      return saved.uid as string;
    }, { slug, srcs: sources });
    // 書き出して ZIP を作るアプリ（鍵の要らない下地だけ）と、鍵の入力が要る Google の下地を持つアプリ
    const plainUid = await saveApp(`modal-plain-${stamp}`, [{ sourceType: 'tms', mapUid: tmsSlug, role: 'base', startFrom: true }]);
    const zip = path.join(root, 'app-export.zip');
    await evalMain(app, ({ dialog }, out: string) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: out })) as typeof dialog.showSaveDialog;
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    }, zip);
    const exported = await page.evaluate(async (uid) => {
      const loaded = await window.appedit.request(uid);
      return window.appedit.export(loaded.document ?? loaded);
    }, plainUid);
    expect(exported?.result, JSON.stringify(exported)).toBe('Success');
    // 書き出しの進み具合の窓は、終わっても「OK」を押すまで残る。「OK」へフォーカスが移っているので、Enter で閉じる
    await expect(page.getByTestId('operation-progress-close')).toBeFocused({ timeout: 60_000 });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('operation-progress-dialog')).toHaveCount(0);
    const googleUid = await saveApp(`modal-google-app-${stamp}`, [
      { sourceType: 'tms', mapUid: tmsSlug, role: 'base', startFrom: true },
      { sourceType: 'google', mapUid: googleSlug, role: 'overlay' },
    ]);

    await openHash(page, `#/appedit?uid=${googleUid}`);
    await expect(page.getByTestId('app-id')).toBeVisible({ timeout: 30_000 });
    const rows: WindowCase[] = [
      {
        name: 'ホームポジションの小窓', testId: 'home-position-dialog', escape: 'closes',
        opener: (p) => p.getByTestId('app-home-pick'), open: async (p) => { await p.getByTestId('app-home-pick').click(); },
      },
      {
        name: 'エクスポートの中身の選択（アプリ）', testId: 'app-export-options', escape: 'closes',
        opener: exportButton, open: async (p) => { await exportButton(p).click(); },
      },
      {
        name: '鍵の入力', testId: 'export-key-prompt-modal', escape: 'closes',
        opener: exportButton,
        open: async (p) => {
          await exportButton(p).click();
          await expect(p.getByTestId('app-export-options')).toBeVisible({ timeout: 30_000 });
          await p.getByTestId('app-export-options-confirm').click();
        },
      },
    ];
    for (const row of rows) await test.step(row.name, () => exerciseWindow(page, row, { afterOpen: (p) => shot(p, `window-${row.testId}`), afterFirstTab: (p) => shot(p, `window-${row.testId}-tab1`) }));

    // 利用範囲の小窓は、ソースのカードから（地図で指定）
    await page.getByTestId('app-sources-tab').click();
    const card = page.getByTestId(`app-selected-source-${tmsSlug}`);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await test.step('利用範囲の小窓', () => exerciseWindow(page, {
      name: '利用範囲の小窓', testId: 'envelope-editor-dialog', escape: 'closes',
      opener: () => card.getByTestId('app-source-envelope-pick'), open: async () => { await card.getByTestId('app-source-envelope-pick').click(); },
    }));

    // アプリの取り込みの確認（一覧の「インポート」）
    await evalMain(app, ({ dialog }, selected: string) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selected] })) as typeof dialog.showOpenDialog;
    }, zip);
    await openHash(page, '#/applist');
    await expect(page.locator('[data-resource-import]')).toBeVisible({ timeout: 30_000 });
    await test.step('アプリの取り込みの確認', () => exerciseWindow(page, {
      name: 'アプリの取り込みの確認', testId: 'app-import-dialog', escape: 'closes',
      opener: (p) => p.locator('[data-resource-import]'),
      open: async (p) => { await p.locator('[data-resource-import]').click(); },
    }));
    // 取り込みの確認が閉じても、取り込みは始まらない
    await expect(page.getByTestId('operation-progress-dialog')).toHaveCount(0);
  } finally {
    await quitElectronApplication(app);
  }
});

// ---------------------------------------------------------------------------
// POI の編集: エクスポートの中身の選択・取り込みの確認・アセットを選ぶ画面
// ---------------------------------------------------------------------------
test('poi: エクスポートの中身の選択・取り込みの確認・アセットを選ぶ画面', async () => {
  test.setTimeout(300_000);
  const { app, page } = await start('maplat-modal-poi-');
  try {
    const fc = JSON.parse(await readFile(path.join(fixtureDir, 'merge-existing.json'), 'utf8'));
    const uid = await page.evaluate(async (source) => {
      const slug = `modal-poi-${Date.now()}`;
      const created = await window.poiSources.createLocal({ slug, title: { ja: '窓の試験' }, lang: 'ja' });
      if (!created || created.result !== 'Success') throw new Error(`create failed: ${JSON.stringify(created)}`);
      const saved = await window.poiSources.save(created.uid, { slug, title: { ja: '窓の試験' }, fc: source });
      if (!saved || saved.result !== 'Success') throw new Error(`save failed: ${JSON.stringify(saved)}`);
      return created.uid as string;
    }, fc);
    await evalMain(app, ({ dialog }, selected: string) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selected] })) as typeof dialog.showOpenDialog;
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    }, path.join(fixtureDir, 'demo-merge.csv'));
    await openHash(page, `#/poisources/${uid}`);
    await page.waitForSelector('.editor-action-header', { timeout: 30_000 });
    await expect(page.locator('[data-editor-action="poi-merge-import"]')).toBeEnabled({ timeout: 30_000 });
    const rows: WindowCase[] = [
      {
        name: 'エクスポートの中身の選択（POI）', testId: 'poi-export-options', escape: 'closes',
        opener: exportButton, open: async (p) => { await exportButton(p).click(); },
      },
      {
        name: '取り込みの確認（POI）', testId: 'poi-merge-import-dialog', escape: 'closes',
        opener: (p) => p.locator('[data-editor-action="poi-merge-import"]'),
        open: async (p) => { await p.locator('[data-editor-action="poi-merge-import"]').click(); },
      },
    ];
    for (const row of rows) await test.step(row.name, () => exerciseWindow(page, row, { afterOpen: (p) => shot(p, `window-${row.testId}`), afterFirstTab: (p) => shot(p, `window-${row.testId}-tab1`) }));

    // アセットを選ぶ画面: ポイントを 1 つ選ぶと、属性の欄にアイコンの「選択」が出る
    await page.locator('.poi-feature-row').first().click();
    const iconField = page.locator('.icon-ref-field').filter({ has: page.locator('label', { hasText: /^アイコン$/ }) });
    await expect(iconField).toHaveCount(1, { timeout: 30_000 });
    await test.step('アセットを選ぶ画面', () => exerciseWindow(page, {
      name: 'アセットを選ぶ画面', testId: 'asset-picker-dialog', escape: 'closes',
      opener: () => iconField.getByRole('button', { name: '選択', exact: true }),
      open: async () => { await iconField.getByRole('button', { name: '選択', exact: true }).click(); },
    }));
  } finally {
    await quitElectronApplication(app);
  }
});

// ---------------------------------------------------------------------------
// IIIF の取り込み: 窓の上に選ぶ画面が重なる（手前だけが効き、閉じたら奥へ戻る）
// ---------------------------------------------------------------------------
test('iiif: 取り込みの窓・その上の選ぶ画面は、手前だけが効き、閉じたら奥へ戻る', async () => {
  test.setTimeout(300_000);
  const { app, page } = await start('maplat-modal-iiif-');
  try {
    const PLUGIN = '@example/library';
    await openHash(page, '#/maplist');
    const open = page.getByTestId('map-import-iiif');
    await expect(open).toBeVisible({ timeout: 30_000 });
    await registerExamplePlugin(page, {
      id: PLUGIN,
      sources: [{ id: 'shelf', title: { ja: '資料の棚' }, place: 'iiifImport', items: [{ id: 'one', title: '資料 1', thumbnailUrl: PNG }], pick: 'wait' }],
    });

    // 取り込みの窓は表の 1 行として回す（外の選び元があっても、表の手順は同じ）
    await test.step('IIIF から取り込む窓', () => exerciseWindow(page, {
      name: 'IIIF から取り込む窓', testId: 'iiif-import-dialog', escape: 'closes',
      opener: () => open, open: async () => { await open.click(); },
    }));

    // 重なり: 窓の上に選ぶ画面
    await markOpener(open);
    await open.click();
    const iiif = page.getByTestId('iiif-import-dialog');
    await expect(iiif).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => insideWindow(page, 'iiif-import-dialog')).toBe(true);
    const external = page.getByTestId('iiif-import-external');
    await expect(external).toBeVisible({ timeout: 30_000 });
    await external.evaluate((el) => el.setAttribute('data-e2e-second', '1'));
    await external.click();
    const picker = page.getByTestId('external-item-picker-dialog');
    await expect(picker).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => insideWindow(page, 'external-item-picker-dialog')).toBe(true);
    // 奥の窓（IIIF の取り込み）は触れない。Tab は手前の窓の中で回る
    expect(await page.evaluate(() => !!document.querySelector('[data-testid="iiif-import-url"]')?.closest('[inert]'))).toBe(true);
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      expect(await insideWindow(page, 'external-item-picker-dialog'), `Tab ${i + 1} 回目でも手前の窓の中`).toBe(true);
    }
    await shot(page, 'stack-two-windows');
    // Esc は手前の窓だけを閉じる。奥の窓は残り、押したボタンへフォーカスが戻る
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(iiif).toBeVisible();
    await expect(external).toBeFocused();
    expect(await page.evaluate(() => !!document.querySelector('[data-testid="iiif-import-url"]')?.closest('[inert]'))).toBe(false);
    // 次の Esc で奥の窓が閉じ、最初に押したボタンへ戻る
    await page.keyboard.press('Escape');
    await expect(iiif).toHaveCount(0);
    await expect.poll(() => markedElementIsFocused(page)).toBe(true);
    expect(await page.evaluate(() => document.querySelectorAll('[inert]').length)).toBe(0);
  } finally {
    await quitElectronApplication(app);
  }
});
