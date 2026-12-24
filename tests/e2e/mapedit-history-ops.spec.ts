// MapEdit の undo / redo 履歴の挙動を固定する E2E（Editor#79）。
// 操作 1 回 = 履歴 1 段、undo / redo で文書が完全に戻る、保存済み関門（isDirty）が履歴位置に追随する、を
// 実際の操作経路（入力欄・ラジオ・ボタン・地図の関数）で確かめる。履歴の導出方式（deep watch / 操作起点）に依らない契約。
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';

const projectRoot = path.resolve(import.meta.dirname, '../..');

async function launch(e2eRoot: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${e2eRoot}`],
    cwd: projectRoot, env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  return { app, page };
}
async function openHash(page: Page, hash: string): Promise<void> {
  await page.evaluate((nextHash) => { location.hash = nextHash; }, hash);
  await page.waitForLoadState('domcontentloaded');
}

// GCP3点（三角形）+ edge [0,1] 付きの地図を compiled tin 付きで seed する（型）。
// 右クリック対象の edge は画像境界の内側に置く（illstMap の beforeopen は
// 画像 bounds 外の contextmenu を抑制するため、境界上の edge では menu が出ない）
async function seedMapWithEdge(page: Page): Promise<{ uid: string; slug: string }> {
  return page.evaluate(async () => {
    const slug = `history-ops-map-${Date.now()}`;
    // geocoder-estimate の角座標から線形補間で内側 GCP を作る（x: 0-400 → 15551351.4-15562483.3、
    // y: 300-0 → 4249117.8-4259837.2）
    const toMerc = (x: number, y: number): number[] => [
      15551351.4 + (x / 400) * (15562483.3 - 15551351.4),
      4249117.8 + ((300 - y) / 300) * (4259837.2 - 4249117.8),
    ];
    const mapObject = {
      mapID: slug,
      title: { ja: '履歴テスト地図' },
      officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: 'attribution' }, dataAttr: {}, description: {},
      license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
      imageExtension: 'png', width: 400, height: 300,
      url_: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      gcps: [
        [[50, 250], toMerc(50, 250)],
        [[350, 250], toMerc(350, 250)],
        [[350, 50], toMerc(350, 50)],
      ],
      edges: [[[], [], [0, 1]]],
      sub_maps: [],
      strictMode: 'strict', vertexMode: 'plain', status: 'New',
    };
    const r1 = await window.mapedit.save({ slug, mapObject, tins: [] });
    if (!r1 || r1.result !== 'Success') throw new Error(`Map seed failed: ${JSON.stringify(r1)}`);
    const tinResult = await window.mapedit.updateTin(
      mapObject.gcps, mapObject.edges, 0, [mapObject.width, mapObject.height],
      mapObject.strictMode, mapObject.vertexMode,
    );
    if (!Array.isArray(tinResult) || !tinResult[1] || typeof tinResult[1] !== 'object') {
      throw new Error(`TIN compile failed: ${JSON.stringify(tinResult)}`);
    }
    const r2 = await window.mapedit.save({ slug, uid: r1.uid, mapObject, tins: [tinResult[1]] });
    if (!r2 || r2.result !== 'Success') throw new Error(`Compiled map save failed: ${JSON.stringify(r2)}`);
    return { uid: r2.uid, slug };
  });
}


// GCPタブを有効化するため url_ を page 側で設定する（backend の load 経路は url_ を
// json.url / tile thumbnail から再導出するため、seed 時の url_ は保持されない。geocoder-estimate と同型）
async function forceGcpsTabReady(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as any).testDebug.mapData.value.url_ =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
  });
  // mount 時点では url_ 未設定のため loadMapTiles が走っていない。source の初期化に加えて
  // 戻り値の Promise が決着することも直接確かめ、未決着を Promise GC の副作用で隠さない。
  const loadOutcome = await page.evaluate(() => Promise.race([
    (window as any).testDebug.loadMapTiles().then(() => 'fulfilled', () => 'rejected'),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 30_000)),
  ]));
  expect(loadOutcome).toBe('fulfilled');
  await page.waitForFunction(() => !!(window as any).testDebug.illstMapInfo().source, undefined, { timeout: 60000 });
}

const hist = (page: Page) => page.evaluate(() => (window as any).testDebug.historyDebug());
const doc = (page: Page) => page.evaluate(() => {
  const d = (window as any).testDebug;
  return JSON.parse(JSON.stringify({
    title: d.mapData.value.title, strictMode: d.strictMode?.value ?? d.mapData.value.strictMode,
    gcps: d.gcps.value, edges: d.edges.value, home: d.homePosition.value, zoom: d.mercZoom.value,
    layers: d.layerIds.value.length, sub_maps: d.sub_maps.value.length, layer: d.currentEditingLayer.value,
    mdStrict: d.mapData.value.strictMode,
  }));
});
const dirty = (page: Page) => page.evaluate(() => (window as any).testDebug.isDirty.value);
async function undo(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.keyboard.press('ControlOrMeta+z');
}
async function redo(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.keyboard.press('ControlOrMeta+Shift+z');
}
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((r) => setTimeout(r, 150)));
}

test.describe('MapEdit history (operation = one step)', () => {
  test('入力・ラジオ・対応点・ホーム・レイヤの各操作が 1 段ずつ積まれ、undo/redo と保存済み関門が追随する', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-history-ops-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await evalMain(app, async ({ dialog }) => {
        dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
      });
      const seeded = await seedMapWithEdge(page);
      await openHash(page, `#/mapedit?uid=${seeded.uid}`);
      await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60000 });
      await forceGcpsTabReady(page);
      await settle(page);

      // 試験側が url_ を直接書いた（forceGcpsTabReady）後の状態を出発点とする。この書き込みが履歴の 1 段になるかは
      // 導出方式の差で、操作の契約ではない。以降は「出発点からの差」だけを見る。
      await settle(page);
      const base = await hist(page);
      const dirty0 = await dirty(page);
      const d0 = await doc(page);

      // 1. 入力欄（タイトル）: 1 操作 = 1 段、undo で戻り、基点に戻れば保存済み
      await page.getByTestId('map-title').fill('履歴タイトルA');
      await settle(page);
      expect((await hist(page)).length).toBe(base.length + 1);
      expect(await dirty(page)).toBe(true);
      await undo(page);
      await settle(page);
      expect((await doc(page)).title).toEqual(d0.title);
      expect(await dirty(page)).toBe(dirty0);
      await redo(page);
      await settle(page);
      expect((await doc(page)).title.ja).toBe('履歴タイトルA');
      expect(await dirty(page)).toBe(true);

      // 2. ラジオ（誤差モード）
      const h2 = (await hist(page)).length;
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20000 });
      await page.getByTestId('map-error-mode-loose').click();
      await settle(page);
      expect((await hist(page)).length).toBe(h2 + 1);
      const afterMode = await doc(page);
      expect(afterMode.mdStrict).toBe('loose');
      await undo(page);
      await settle(page);
      expect((await doc(page)).mdStrict).toBe('strict');
      await redo(page);
      await settle(page);
      expect((await doc(page)).mdStrict).toBe('loose');

      // 3. 対応点追加 + 対応線分割（地図の関数）
      const h3 = (await hist(page)).length;
      const before3 = await doc(page);
      await page.evaluate(() => {
        const info = (window as any).testDebug.illstMapInfo();
        const edgeFeature = info.map.getSource('edges').getFeatures()[0];
        (window as any).testDebug.addMarkerOnEdge(
          { data: { edge: edgeFeature }, coordinate: info.source.xy2SysCoord([200, 250]) }, info.map);
      });
      await settle(page);
      expect((await hist(page)).length).toBe(h3 + 1);
      const after3 = await doc(page);
      expect(after3.gcps.length).toBe(before3.gcps.length + 1);
      expect(after3.edges.length).toBe(before3.edges.length + 1);
      await undo(page);
      await settle(page);
      expect(await doc(page)).toEqual(before3);
      await redo(page);
      await settle(page);
      expect(await doc(page)).toEqual(after3);

      // 4. ホームの推定（home と zoom を同時に変える 1 操作）
      const h4 = (await hist(page)).length;
      const before4 = await doc(page);
      await page.evaluate(() => (window as any).testDebug.estimateHomeFromGcps());
      await settle(page);
      expect((await hist(page)).length).toBe(h4 + 1);
      const after4 = await doc(page);
      expect(after4.home).not.toEqual(before4.home);
      await undo(page);
      await settle(page);
      expect(await doc(page)).toEqual(before4);
      await redo(page);
      await settle(page);
      expect(await doc(page)).toEqual(after4);

      // 5. レイヤ追加（addSubMap）
      const h5 = (await hist(page)).length;
      const before5 = await doc(page);
      await page.getByRole('button', { name: '追加', exact: true }).first().click();
      await settle(page);
      expect((await hist(page)).length).toBe(h5 + 1);
      const after5 = await doc(page);
      expect(after5.layers).toBe(before5.layers + 1);
      expect(after5.sub_maps).toBe(before5.sub_maps + 1);
      await undo(page);
      await settle(page);
      expect(await doc(page)).toEqual(before5);
      await redo(page);
      await settle(page);
      expect(await doc(page)).toEqual(after5);

      // 6. 保存すると保存済み・未編集になり、保存後の undo / 再 redo が成立する
      const lenBeforeSave = (await hist(page)).length;
      await page.getByTestId('editor-save').click();
      await expect.poll(async () => page.evaluate(() => (window as any).testDebug.mapData.value.status), { timeout: 30000 }).toBe('Update');
      await expect.poll(() => dirty(page), { timeout: 15000 }).toBe(false);
      await settle(page);
      // 保存は版（status・revision）の更新を履歴の段にしない。保存結果は編集ではないので、既存の段の版を
      // 書き換えて保存した段を指す（保存の直後の undo 1 回で保存前の編集へ戻り、redo で保存した段へ戻れる）
      expect((await hist(page)).length).toBe(lenBeforeSave);
      const saved = await doc(page);
      await undo(page);
      await settle(page);
      expect(await dirty(page)).toBe(true);
      await redo(page);
      await settle(page);
      expect(await dirty(page)).toBe(false);
      expect(await doc(page)).toEqual(saved);

      // 7. undo 後の新しい操作は redo の枝を切る
      await undo(page);
      await settle(page);
      expect((await hist(page)).canRedo).toBe(true);
      await page.getByTestId('map-tab-gcps').click();
      await page.getByTestId('map-error-mode-strict').click();
      await settle(page);
      expect((await hist(page)).canRedo).toBe(false);
    } finally {
      await quitElectronApplication(app);
    }
  });
  test('ライセンス・出典・編集中の層・視点の変換モードの各操作が 1 段ずつ積まれ、undo/redo で戻る', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-history-ops-entries-'));
    const { app, page } = await launch(e2eRoot);
    try {
      const seeded = await seedMapWithEdge(page);
      await openHash(page, `#/mapedit?uid=${seeded.uid}`);
      await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60000 });
      await forceGcpsTabReady(page);
      await settle(page);
      const md = (key: string) => page.evaluate((k) => JSON.parse(JSON.stringify((window as any).testDebug.mapData.value[k] ?? null)), key);
      const layer = () => page.evaluate(() => (window as any).testDebug.currentEditingLayer.value);

      // 1. ライセンスの選択（言語別でない欄の書き込み口）
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      const l1 = (await hist(page)).length;
      const license0 = await md('license');
      await page.getByTestId('mapedit-image-license').selectOption('CC BY');
      await settle(page);
      expect((await hist(page)).length).toBe(l1 + 1);
      expect(await md('license')).toBe('CC BY');
      await undo(page);
      await settle(page);
      expect(await md('license')).toBe(license0);
      await redo(page);
      await settle(page);
      expect(await md('license')).toBe('CC BY');

      // 2. 出典の入力
      const l2 = (await hist(page)).length;
      const reference0 = await md('reference');
      await page.getByTestId('map-reference').fill('出典の履歴試験');
      await settle(page);
      expect((await hist(page)).length).toBe(l2 + 1);
      expect(await md('reference')).toBe('出典の履歴試験');
      await undo(page);
      await settle(page);
      expect(await md('reference')).toBe(reference0);
      await redo(page);
      await settle(page);
      expect(await md('reference')).toBe('出典の履歴試験');

      // 3. 編集中の層の選択（層を 1 つ足してから、メインレイヤへ選び直す）
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20000 });
      await page.getByRole('button', { name: '追加', exact: true }).first().click();
      await settle(page);
      const layerSelect = page.locator('select:has(option:text-is("メインレイヤ"))').first();
      await layerSelect.selectOption({ label: 'メインレイヤ' });
      await settle(page);
      const l3 = (await hist(page)).length;
      const layerBefore = await layer();
      await layerSelect.selectOption({ index: 1 });
      await settle(page);
      expect((await hist(page)).length).toBe(l3 + 1);
      const layerAfter = await layer();
      expect(layerAfter).not.toBe(layerBefore);
      await undo(page);
      await settle(page);
      expect(await layer()).toBe(layerBefore);
      await redo(page);
      await settle(page);
      expect(await layer()).toBe(layerAfter);

      // 4. 視点の変換モード（selectViewpointMode）
      const l4 = (await hist(page)).length;
      const mode0 = await page.getByTestId('map-viewpoint-mode').inputValue();
      const mode1 = mode0 === 'grid' ? 'constant' : 'grid';
      await page.getByTestId('map-viewpoint-mode').selectOption(mode1);
      await settle(page);
      expect((await hist(page)).length).toBe(l4 + 1);
      expect(await page.getByTestId('map-viewpoint-mode').inputValue()).toBe(mode1);
      await undo(page);
      await settle(page);
      expect(await page.getByTestId('map-viewpoint-mode').inputValue()).toBe(mode0);
      await redo(page);
      await settle(page);
      expect(await page.getByTestId('map-viewpoint-mode').inputValue()).toBe(mode1);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('保存エラーの表示は、文書が実際に変わる編集（入力・層モデルの commit）で消え、値が変わらない書き込みでは消えない', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-history-ops-save-error-'));
    const { app, page } = await launch(e2eRoot);
    try {
      const seeded = await seedMapWithEdge(page);
      await openHash(page, `#/mapedit?uid=${seeded.uid}`);
      await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60000 });
      await forceGcpsTabReady(page);
      await settle(page);
      // 保存の IPC だけを失敗させる（保存の失敗として画面に出る経路）。seed の保存が済んだ後に差し替える
      await evalMain(app, async ({ dialog, ipcMain }) => {
        dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
        ipcMain.removeHandler('mapedit:save');
        ipcMain.handle('mapedit:save', async () => { throw new Error('forced save failure for e2e'); });
      });
      const banner = page.locator('.editor-diagnostic[data-diagnostic-scope="operation"][data-diagnostic-severity="danger"]');
      const showSaveError = async () => {
        await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 15000 });
        await page.getByTestId('editor-save').click();
        await expect(banner).toBeVisible({ timeout: 30000 });
      };

      // 1. 入力欄（操作の入口 documentEdited）の編集で消える
      await page.getByTestId('map-title').fill('保存エラー前');
      await settle(page);
      await showSaveError();
      await page.getByTestId('map-title').fill('保存エラー後');
      await expect(banner).toHaveCount(0);

      // 2. 値が変わらない書き込み（同じ値の再入力・文書を変えない入口）では消えない
      await showSaveError();
      await page.getByTestId('map-title').fill('保存エラー後');
      await page.getByTestId('map-title').press('Tab');
      await settle(page);
      await expect(banner).toBeVisible();

      // 3. 層モデルの commit を通る編集（対応点・対応線の追加）で消える
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20000 });
      await page.evaluate(() => {
        const info = (window as any).testDebug.illstMapInfo();
        const edgeFeature = info.map.getSource('edges').getFeatures()[0];
        (window as any).testDebug.addMarkerOnEdge(
          { data: { edge: edgeFeature }, coordinate: info.source.xy2SysCoord([200, 250]) }, info.map);
      });
      await expect(banner).toHaveCount(0, { timeout: 15000 });

      // 4. 誤差モード（ラジオ。層モデルの commit）でも消える
      await showSaveError();
      await page.getByTestId('map-error-mode-loose').click();
      await expect(banner).toHaveCount(0, { timeout: 15000 });
    } finally {
      await quitElectronApplication(app);
    }
  });
});
