// 編集メニューの切り取り・コピー・貼り付け・すべてを選択を、対応点（GCP）に効かせる（Editor#86）。
// キーボード（Ctrl/Cmd+X/C/V/A）とメニュー（main から届く menu:cut など）の両方で、
//  コピー→貼り付け・切り取り→貼り付け・すべてを選択・テキスト欄では文字の操作のまま・Undo/Redo で 1 段、を固定する。
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const SHOTS = process.env.GCP_CLIPBOARD_SHOTS;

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

// 三角形の GCP 3 点と対応線 [0,1] を持つ地図。画像の大きさを変えて、別の地図へ貼る試験にも使う
async function seedMap(page: Page, opts: { width: number; height: number; points: Array<[number, number]> }): Promise<{ uid: string }> {
  return page.evaluate(async ({ width, height, points }) => {
    const slug = `gcp-clipboard-${width}x${height}-${Date.now()}`;
    const toMerc = (x: number, y: number): number[] => [
      15551351.4 + (x / width) * (15562483.3 - 15551351.4),
      4249117.8 + ((height - y) / height) * (4259837.2 - 4249117.8),
    ];
    const mapObject = {
      mapID: slug, title: { ja: '対応点の貼り付けテスト' },
      officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: 'attribution' }, dataAttr: {}, description: {},
      license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
      imageExtension: 'png', width, height,
      url_: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      gcps: points.map(([x, y]) => [[x, y], toMerc(x, y)]),
      edges: [[[], [], [0, 1]]],
      sub_maps: [], strictMode: 'strict', vertexMode: 'plain', status: 'New',
    };
    const r1 = await window.mapedit.save({ slug, mapObject, tins: [] });
    if (!r1 || r1.result !== 'Success') throw new Error(`Map seed failed: ${JSON.stringify(r1)}`);
    const tin = await window.mapedit.updateTin(mapObject.gcps, mapObject.edges, 0, [width, height], 'strict', 'plain');
    if (!Array.isArray(tin) || !tin[1] || typeof tin[1] !== 'object') throw new Error(`TIN compile failed: ${JSON.stringify(tin)}`);
    const r2 = await window.mapedit.save({ slug, uid: r1.uid, mapObject, tins: [tin[1]] });
    if (!r2 || r2.result !== 'Success') throw new Error(`Compiled map save failed: ${JSON.stringify(r2)}`);
    return { uid: r2.uid };
  }, opts);
}

const settle = (page: Page) => page.evaluate(() => new Promise((r) => setTimeout(r, 250)));

async function openMap(page: Page, uid: string): Promise<void> {
  await openHash(page, `#/mapedit?uid=${uid}`);
  await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60000 });
  await page.evaluate(() => {
    (window as any).testDebug.mapData.value.url_ =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
  });
  const outcome = await page.evaluate(() => Promise.race([
    (window as any).testDebug.loadMapTiles().then(() => 'fulfilled', () => 'rejected'),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 30_000)),
  ]));
  expect(outcome).toBe('fulfilled');
  await page.waitForFunction(() => !!(window as any).testDebug.illstMapInfo().source, undefined, { timeout: 60000 });
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20000 });
  await settle(page);
}

const hist = (page: Page) => page.evaluate(() => (window as any).testDebug.historyDebug());
const dirty = (page: Page) => page.evaluate(() => (window as any).testDebug.isDirty.value);
const gcps = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.gcps.value)));
const edges = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.edges.value)));
const selection = (page: Page) => page.evaluate(() => (window as any).testDebug.selectedGcpIndices?.value ?? null);
const clipboardText = (app: ElectronApplication) => evalMain(app, ({ clipboard }) => clipboard.readText());
const sendMenu = (app: ElectronApplication, message: string) =>
  evalMain(app, ({ BrowserWindow }, m: string) => BrowserWindow.getAllWindows()[0].webContents.send('main-process-message', m), message);
async function key(page: Page, combo: string): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.keyboard.press(`ControlOrMeta+${combo}`);
  await settle(page);
}
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const TRI: Array<[number, number]> = [[50, 250], [350, 250], [350, 50]];

test.describe('対応点の切り取り・コピー・貼り付け・すべてを選択', () => {
  test('コピー→貼り付け: 同じ位置に重ねずずらして足し、Undo/Redo で 1 段ずつ戻る', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-copy-')));
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const g0 = await gcps(page);
      expect(g0).toHaveLength(3);
      const base = await hist(page);
      const dirty0 = await dirty(page);

      // 地図の上の対応点 2 をクリックして選ぶ（実際の操作経路）。選んだ点は色が変わり、表示にも出る
      const probe = await page.evaluate((xy) => {
        const info = (window as any).testDebug.illstMapInfo();
        const coord = info.source.xy2SysCoord(xy);
        info.map.getView().setCenter(coord);
        info.map.renderSync();
        const pixel = info.map.getPixelFromCoordinate(coord);
        const rect = document.getElementById('illstMap')!.getBoundingClientRect();
        return { x: rect.left + pixel[0], y: rect.top + pixel[1] };
      }, [350, 50]);
      // 対応線の端点（Modify の掴み代）と離れた対応点 3 を、吹き出しの上寄りでクリックする
      await page.mouse.click(probe.x, probe.y - 14);
      await settle(page);
      expect(await selection(page)).toEqual([2]);
      await expect(page.getByTestId('map-gcp-selection')).toContainText('3');
      const selectedIndices = await page.evaluate(() => {
        const info = (window as any).testDebug.illstMapInfo();
        return info.map.getSource('marker').getFeatures()
          .filter((f: any) => decodeURIComponent(f.getStyle().getImage().getSrc()).includes('#FFD84D'))
          .map((f: any) => f.get('gcpIndex'));
      });
      expect(selectedIndices).toEqual([2]);
      await shot(page, 'selected-one');

      // コピー: 履歴は積まれず、OS のクリップボードに対応点の中身が入る
      await key(page, 'c');
      await expect.poll(() => clipboardText(app)).toContain('maplat-editor/gcps');
      expect((await hist(page)).length).toBe(base.length);
      expect(await gcps(page)).toEqual(g0);

      // 貼り付け: 同じ位置（紙の座標）に重ねず、選択が貼った点に移り、履歴 1 段・未保存になる
      await key(page, 'v');
      const g1 = await gcps(page);
      expect(g1).toHaveLength(4);
      expect(g1[3][0]).not.toEqual(g0[2][0]);
      expect(g1[3][1]).not.toEqual(g0[2][1]);
      expect(Math.hypot(g1[3][0][0] - g0[2][0][0], g1[3][0][1] - g0[2][0][1])).toBeGreaterThan(1);
      expect(g1[3][2]).toBe(0);
      expect(await selection(page)).toEqual([3]);
      expect((await hist(page)).length).toBe(base.length + 1);
      expect(await dirty(page)).toBe(true);
      await shot(page, 'pasted-one');

      // もう一度貼ると、さらにずらして重ならない
      await key(page, 'v');
      const g2 = await gcps(page);
      expect(g2).toHaveLength(5);
      expect(g2[4][0]).not.toEqual(g1[3][0]);

      // Undo/Redo は貼り付けごとに 1 段
      await key(page, 'z');
      expect(await gcps(page)).toEqual(g1);
      await key(page, 'z');
      expect(await gcps(page)).toEqual(g0);
      expect(await dirty(page)).toBe(dirty0);
      await key(page, 'Shift+z');
      expect(await gcps(page)).toEqual(g1);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('すべてを選択→切り取り→貼り付け: 元の位置へ戻り、対応線も戻る。切り取り・貼り付けは Undo 1 段', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-cut-')));
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const g0 = await gcps(page);
      const e0 = await edges(page);
      const base = await hist(page);

      await key(page, 'a');
      expect(await selection(page)).toEqual([0, 1, 2]);
      await expect(page.getByTestId('map-gcp-selection')).toContainText('1–3');
      await shot(page, 'select-all');

      await key(page, 'x');
      expect(await gcps(page)).toEqual([]);
      expect(await edges(page)).toEqual([]);
      expect(await selection(page)).toEqual([]);
      expect((await hist(page)).length).toBe(base.length + 1);

      await key(page, 'v');
      const g1 = await gcps(page);
      expect(g1.map((g: any) => g[0])).toEqual(g0.map((g: any) => g[0]));
      expect(g1.map((g: any) => g[1])).toEqual(g0.map((g: any) => g[1]));
      expect(await edges(page)).toEqual(e0);
      expect(await selection(page)).toEqual([0, 1, 2]);
      expect((await hist(page)).length).toBe(base.length + 2);

      await key(page, 'z');
      expect(await gcps(page)).toEqual([]);
      await key(page, 'z');
      expect(await gcps(page)).toEqual(g0);
      expect(await edges(page)).toEqual(e0);
      await key(page, 'Shift+z');
      await key(page, 'Shift+z');
      expect((await gcps(page)).map((g: any) => g[0])).toEqual(g0.map((g: any) => g[0]));
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('メニュー（menu:*）でも同じに効く。選んでいない・貼れない中身のときは何も変えず理由を出す', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-menu-')));
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const g0 = await gcps(page);
      const base = await hist(page);
      await evalMain(app, ({ clipboard }) => clipboard.writeText('ただの文字列'));

      // 何も選んでいないコピー・切り取り: 変えず、クリップボードも上書きしない
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      await sendMenu(app, 'menu:copy');
      await settle(page);
      await expect(page.getByText('対応点が選ばれていません')).toBeVisible();
      await sendMenu(app, 'menu:cut');
      await settle(page);
      expect(await clipboardText(app)).toBe('ただの文字列');
      expect(await gcps(page)).toEqual(g0);

      // 対応点ではない中身の貼り付け
      await sendMenu(app, 'menu:paste');
      await settle(page);
      await expect(page.getByText('貼り付けられる対応点がありません')).toBeVisible();
      expect(await gcps(page)).toEqual(g0);
      expect((await hist(page)).length).toBe(base.length);

      // すべてを選択 → コピー → 貼り付け（メニュー）
      await sendMenu(app, 'menu:selectAll');
      await settle(page);
      expect(await selection(page)).toEqual([0, 1, 2]);
      await sendMenu(app, 'menu:copy');
      await expect.poll(() => clipboardText(app)).toContain('maplat-editor/gcps');
      await sendMenu(app, 'menu:paste');
      await settle(page);
      expect(await gcps(page)).toHaveLength(6);
      expect(await edges(page)).toHaveLength(2);
      await expect(page.getByText('貼り付けました')).toBeVisible();
      expect((await hist(page)).length).toBe(base.length + 1);

      // 地図の画面以外（メタデータ）では対応点に効かず、選択も変わらない
      const before = await selection(page);
      expect(before).toHaveLength(3);
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      await page.evaluate(() => { (window as any).testDebug.multiSelectedGcps.value = null; });
      await sendMenu(app, 'menu:selectAll');
      await settle(page);
      expect(await selection(page)).toEqual([]);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('テキスト欄にフォーカスがあるときは文字の操作のまま（対応点は選ばれない・変わらない）', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-text-')));
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const g0 = await gcps(page);
      // 座標の欄（テキスト入力）を開き、対応点 1 を選ぶ
      await page.getByTestId('map-function-select').selectOption('coordinate');
      await page.evaluate(() => { (window as any).testDebug.editingID.value = '1'; });
      await settle(page);
      const input = page.locator('[data-pending-entry="editingX"]');
      await input.click();
      expect(await selection(page)).toEqual([0]);
      const allSelected = () => input.evaluate((el: HTMLInputElement) => el.selectionStart === 0 && el.selectionEnd === el.value.length && el.value.length > 0);

      // キー: Ctrl/Cmd+A は欄の文字を全部選び、対応点の選択は増えない
      await page.keyboard.press('ControlOrMeta+a');
      await settle(page);
      expect(await allSelected()).toBe(true);
      expect(await selection(page)).toEqual([0]);

      // メニュー: すべてを選択・コピー・貼り付けは、フォーカス中の欄の文字に効き、対応点には効かない
      await input.evaluate((el: HTMLInputElement) => { el.setSelectionRange(0, 0); });
      await sendMenu(app, 'menu:selectAll');
      await settle(page);
      expect(await allSelected()).toBe(true);
      expect(await selection(page)).toEqual([0]);
      await sendMenu(app, 'menu:copy');
      await expect.poll(async () => (await clipboardText(app)) === (await input.inputValue())).toBe(true);
      expect(await clipboardText(app)).not.toContain('maplat-editor/gcps');
      await sendMenu(app, 'menu:paste');
      await settle(page);
      expect(await gcps(page)).toEqual(g0);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('別の地図へ貼る: 貼り先の画像の外に出る点は貼らず、貼らなかった件数を知らせる', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-other-')));
    try {
      const a = await seedMap(page, { width: 400, height: 300, points: TRI });
      const b = await seedMap(page, { width: 400, height: 120, points: [[50, 100], [350, 100], [350, 20]] });
      await openMap(page, a.uid);
      await key(page, 'a');
      await key(page, 'c');
      await expect.poll(() => clipboardText(app)).toContain('maplat-editor/gcps');

      await openHash(page, '#/');
      await page.waitForFunction(() => !(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 30000 }).catch(() => undefined);
      await openMap(page, b.uid);
      const g0 = await gcps(page);
      expect(g0).toHaveLength(3);
      await key(page, 'v');
      const g1 = await gcps(page);
      // コピー元の (50,250)(350,250) は高さ 120 の画像の外。(350,50) だけが入る
      expect(g1).toHaveLength(4);
      expect(g1[3][0][1]).toBeLessThanOrEqual(120);
      expect(g1[3][0][0]).toBeLessThanOrEqual(400);
      expect(await selection(page)).toEqual([3]);
      await expect(page.getByText('2 点は、この地図の画像の外')).toBeVisible();
      await shot(page, 'paste-other-map');
    } finally {
      await quitElectronApplication(app);
    }
  });
});
