// 切り取り・コピー・貼り付け・すべて選択を、対応点（GCP）に効かせる（Editor#86）。
// キーボード（Ctrl/Cmd+X/C/V/A）と、右クリックのメニュー（対応点の印・地図の地）の両方で、
//  コピー→貼り付け・切り取り→貼り付け・すべて選択・テキスト欄や選んだ画面の文字では文字の操作のまま・Undo/Redo で 1 段、
//  紙と地理のずれの対応・値の範囲・点数の上限・CRS が違う貼り付け・片端だけの対応線は運ばない、を固定する。
// 編集メニューの 4 項目は Electron の役割（role）のまま。押したときも、ブラウザが画面へ出すイベントを受けて対応点に効かせる。
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { stubMessageBoxAutoOk } from './helpers/mapPackage';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const SHOTS = process.env.GCP_CLIPBOARD_SHOTS;

async function launch(e2eRoot: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${e2eRoot}`],
    cwd: projectRoot, env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  // 従来の方式の地図は、最初の対応点の編集で移行を勧める。履歴が 1 段増えるので「そのまま」と答える
  await stubMessageBoxAutoOk(app);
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
const writeClipboard = (app: ElectronApplication, text: string) => evalMain(app, ({ clipboard }, value: string) => clipboard.writeText(value), text);
const SEED_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

// 右クリックのメニュー（ol-contextmenu）。面ごとの、開いているメニューの項目
const menuSelector = (face: 'illst' | 'merc') => `#${face === 'illst' ? 'illstMap' : 'mercMap'} .ol-ctx-menu-container:not(.ol-ctx-menu-hidden) > ul > li`;
const menuTexts = (page: Page, face: 'illst' | 'merc') =>
  page.evaluate((sel) => Array.from(document.querySelectorAll(sel)).map((el) => (el as HTMLElement).innerText.trim()), menuSelector(face));
async function clickMenuItem(page: Page, face: 'illst' | 'merc', label: string): Promise<void> {
  const clicked = await page.evaluate(({ sel, text }) => {
    const target = (Array.from(document.querySelectorAll(sel)) as HTMLElement[]).find((el) => el.innerText.trim() === text);
    target?.click();
    return Boolean(target);
  }, { sel: menuSelector(face), text: label });
  expect(clicked, `メニュー項目「${label}」が ${face} 面に見つからない`).toBe(true);
  await settle(page);
}
/** 紙の面の座標（紙の画像の座標）を右クリックする。印のときは吹き出しの上寄りを押す */
async function rightClickIllst(page: Page, xy: [number, number], opts: { marker?: boolean } = {}): Promise<void> {
  await page.evaluate(({ target }) => {
    const info = (window as any).testDebug.illstMapInfo();
    info.map.getView().setCenter(info.source.xy2SysCoord(target));
    info.map.renderSync();
  }, { target: xy });
  // 動かした先で印の画像が読まれ、当たり判定の描画が追いつくのを待つ（利用者がマウスを動かす間に済む時間）
  await page.waitForTimeout(500);
  const point = await page.evaluate(({ target }) => {
    const info = (window as any).testDebug.illstMapInfo();
    const coord = info.source.xy2SysCoord(target);
    info.map.renderSync();
    const pixel = info.map.getPixelFromCoordinate(coord);
    const rect = document.getElementById('illstMap')!.getBoundingClientRect();
    return { x: rect.left + pixel[0], y: rect.top + pixel[1] };
  }, { target: xy });
  await page.mouse.click(point.x, opts.marker ? point.y - 16 : point.y, { button: 'right' });
  await settle(page);
}
/** 地理の地図の大きさが、枠の大きさと合い、続けて 3 回変わらなくなるまで待つ */
async function waitMapSizeSettled(page: Page): Promise<void> {
  let last = '';
  let same = 0;
  await expect.poll(async () => {
    const now = await page.evaluate(() => {
      const map = (window as any).testDebug.mercMapInfo().map;
      const element = map.getTargetElement() as HTMLElement;
      const size = map.getSize() as number[];
      return { size: size.join(','), fits: Math.abs(size[0] - element.clientWidth) <= 1 && Math.abs(size[1] - element.clientHeight) <= 1 };
    });
    same = now.fits && now.size === last ? same + 1 : 0;
    last = now.size;
    return same;
  }, { timeout: 15_000, intervals: [150] }).toBeGreaterThanOrEqual(3);
}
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

test.describe('対応点の切り取り・コピー・貼り付け・すべて選択', () => {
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
        const fill = (window as any).testDebug.gcpFills.selected;
        const info = (window as any).testDebug.illstMapInfo();
        return info.map.getSource('marker').getFeatures()
          .filter((f: any) => {
            // 印は canvas の絵。字（左から 5 px）と縁に掛からない、左端の内側の地の色を読む
            const icon = f.getStyle().getImage();
            const canvas = icon.getImage(1) as HTMLCanvasElement;
            const ratio = canvas.height / 20;
            const [r, g, b] = canvas.getContext('2d')!.getImageData(Math.round(3 * ratio), Math.round(8 * ratio), 1, 1).data;
            return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toLowerCase() === fill.toLowerCase();
          })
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

  test('すべて選択→切り取り→貼り付け: 元の位置へ戻り、対応線も戻る。切り取り・貼り付けは Undo 1 段', async () => {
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

  test('編集メニューの 4 項目は role のまま。選んでいない・貼れない中身はキーで何も変えず理由を出す', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-menu-')));
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const g0 = await gcps(page);
      const base = await hist(page);

      // 編集メニューの切り取り・コピー・貼り付け・すべて選択は Electron の役割（自前の命令にしない）
      const roles = await evalMain(app, ({ Menu }) => {
        const edit = Menu.getApplicationMenu()!.items.find((item) => item.submenu?.items.some((sub) => sub.role === 'cut'))!;
        return edit.submenu!.items.filter((item) => ['cut', 'copy', 'paste', 'selectall'].includes(String(item.role).toLowerCase()))
          .map((item) => ({ role: String(item.role).toLowerCase(), custom: typeof (item as any).click === 'function' && !(item as any).role }));
      });
      expect(roles.map((r: any) => r.role).sort()).toEqual(['copy', 'cut', 'paste', 'selectall']);

      await writeClipboard(app, 'ただの文字列');
      // 何も選んでいないコピー・切り取り: 変えず、クリップボードも上書きしない
      await key(page, 'c');
      await expect(page.getByText('対応点が選ばれていません')).toBeVisible();
      await key(page, 'x');
      expect(await clipboardText(app)).toBe('ただの文字列');
      expect(await gcps(page)).toEqual(g0);

      // 対応点ではない中身の貼り付け
      await key(page, 'v');
      await expect(page.getByText('貼り付けられる対応点がありません')).toBeVisible();
      expect(await gcps(page)).toEqual(g0);
      expect((await hist(page)).length).toBe(base.length);

      // 地図の画面以外（メタデータ）では対応点に効かず、選択も変わらない
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      await page.keyboard.press('ControlOrMeta+a');
      await settle(page);
      expect(await selection(page)).toEqual([]);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('編集メニューの項目を押しても対応点に効く。元に戻すと、前の操作の知らせは消える', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-menuclick-')));
    // 編集メニューの項目を、利用者が押したのと同じ道で動かす。Linux・Windows では role の実行、macOS では項目を OS が
    // 受け持つ（click() では動かない）ので、OS が画面へ送るのと同じ編集の命令を webContents へ直に送る
    const chooseMenu = async (role: 'cut' | 'copy' | 'paste' | 'selectall'): Promise<void> => {
      await evalMain(app, ({ Menu, BrowserWindow }, name: string) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (process.platform === 'darwin') {
          const contents = win.webContents;
          if (name === 'cut') contents.cut();
          else if (name === 'copy') contents.copy();
          else if (name === 'paste') contents.paste();
          else contents.selectAll();
          return;
        }
        const items = Menu.getApplicationMenu()!.items.flatMap((item) => item.submenu?.items ?? []);
        const item = items.find((sub) => String(sub.role).toLowerCase() === name)!;
        (item as any).click({}, win, win.webContents);
      }, role);
    };
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const g0 = await gcps(page);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());

      await chooseMenu('selectall');
      await expect.poll(() => selection(page)).toEqual([0, 1, 2]);
      expect(await page.evaluate(() => window.getSelection()?.toString() ?? ''), '画面の文字は選ばれない').toBe('');
      await chooseMenu('copy');
      await expect.poll(() => clipboardText(app)).toContain('maplat-editor/gcps');
      await chooseMenu('paste');
      await expect.poll(async () => (await gcps(page)).length).toBe(6);
      const pasted = page.getByText(/を貼り付けました/);
      await expect(pasted).toBeVisible();

      // 取り消した操作の知らせは残らない
      await key(page, 'z');
      expect(await gcps(page)).toEqual(g0);
      await expect(pasted).toHaveCount(0);

      await chooseMenu('selectall');
      await expect.poll(() => selection(page)).toEqual([0, 1, 2]);
      await chooseMenu('cut');
      await expect.poll(() => gcps(page)).toEqual([]);
      const cut = page.getByText(/を切り取りました/);
      await expect(cut).toBeVisible();
      await key(page, 'z');
      expect(await gcps(page)).toEqual(g0);
      await expect(cut).toHaveCount(0);

      // 文字の欄にフォーカスがあるときは、文字の操作のまま
      await page.getByRole('tab', { name: 'メタデータ編集' }).click();
      const title = page.locator('input[type="text"]').first();
      await title.click();
      await chooseMenu('selectall');
      await expect.poll(() => title.evaluate((el: HTMLInputElement) => (el.selectionEnd ?? 0) - (el.selectionStart ?? 0) === el.value.length && el.value.length > 0)).toBe(true);
      await chooseMenu('copy');
      await expect.poll(() => clipboardText(app)).toBe(await title.inputValue());
      expect(await gcps(page)).toEqual(g0);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('ラジオを選んだ直後も元に戻せる。メニューは Esc で閉じ、開いている間は選択の札を出さない。対応点のクリックでは変換テストをしない', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-focus-')));
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const g0 = await gcps(page);

      // ラジオにフォーカスが残っていても、画面の元に戻す・すべて選択が効く
      await key(page, 'a');
      await key(page, 'x');
      expect(await gcps(page)).toEqual([]);
      await page.locator('#outlinePlain').focus();
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(() => gcps(page)).toEqual(g0);
      await page.locator('#outlinePlain').focus();
      await page.keyboard.press('ControlOrMeta+a');
      await expect.poll(() => selection(page)).toEqual([0, 1, 2]);

      // 選択の札は、右クリックのメニューの間だけ引っ込む。Esc でメニューが閉じ、選択は残る
      const label = page.getByTestId('map-gcp-selection');
      await expect(label).toBeVisible();
      await rightClickIllst(page, [350, 50], { marker: true });
      expect((await menuTexts(page, 'illst')).length).toBeGreaterThan(0);
      await expect(label).toHaveCount(0);
      await shot(page, 'context-marker-without-label');
      await page.keyboard.press('Escape');
      await expect.poll(async () => (await menuTexts(page, 'illst')).length).toBe(0);
      await expect(label).toBeVisible();
      expect(await selection(page)).toEqual([0, 1, 2]);

      // 地図の外を押しても閉じる（開いたまま残って、ほかの画面の Esc を奪わない）
      await rightClickIllst(page, [350, 50], { marker: true });
      expect((await menuTexts(page, 'illst')).length).toBeGreaterThan(0);
      await page.getByText('対応点の貼り付けテスト').first().click();
      await expect.poll(async () => (await menuTexts(page, 'illst')).length).toBe(0);
      await expect(label).toBeVisible();

      // 対応点の印を左クリックすると選ばれるだけで、地理の地図の中心は動かない。何も無い所のクリックでは動く（変換テスト）
      const groundCenter = () => page.evaluate(() => (window as any).testDebug.mercMapInfo().map.getView().getCenter());
      const clickIllst = async (xy: [number, number], dy: number): Promise<void> => {
        const point = await page.evaluate((target) => {
          const info = (window as any).testDebug.illstMapInfo();
          info.map.renderSync();
          const pixel = info.map.getPixelFromCoordinate(info.source.xy2SysCoord(target));
          const rect = document.getElementById('illstMap')!.getBoundingClientRect();
          return { x: rect.left + pixel[0], y: rect.top + pixel[1] };
        }, xy);
        await page.mouse.click(point.x, point.y + dy);
        await settle(page);
      };
      const before = await groundCenter();
      await clickIllst([350, 50], -16);
      expect(await selection(page)).toEqual([2]);
      expect(await groundCenter()).toEqual(before);
      await clickIllst([330, 120], 0);
      await expect.poll(groundCenter).not.toEqual(before);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('右クリックのメニュー: 印では切り取り・コピー、地の上では貼り付け・すべて選択。メニューの項目が見える・Undo 1 段', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-ctx-')));
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const g0 = await gcps(page);
      const e0 = await edges(page);
      const base = await hist(page);

      // 地の上（対応点・対応線から離れた所）: 貼り付け・すべての対応点を選ぶ が「対応点を追加」の並びにある
      await rightClickIllst(page, [100, 120]);
      const ground = await menuTexts(page, 'illst');
      expect(ground).toEqual(expect.arrayContaining(['対応点を追加', '対応点を貼り付ける', 'すべての対応点を選ぶ']));
      await shot(page, 'context-ground');
      await clickMenuItem(page, 'illst', 'すべての対応点を選ぶ');
      expect(await selection(page)).toEqual([0, 1, 2]);

      // 選んでいる点の 1 つを右クリックしても選択は保たれ、切り取り・コピーが出る。コピー → クリップボードへ
      await rightClickIllst(page, [350, 50], { marker: true });
      const onMarker = await menuTexts(page, 'illst');
      expect(onMarker).toEqual(expect.arrayContaining(['対応点を切り取る', '対応点をコピーする', '対応点を削除']));
      expect(await selection(page)).toEqual([0, 1, 2]);
      await shot(page, 'context-marker');
      await clickMenuItem(page, 'illst', '対応点をコピーする');
      await expect.poll(() => clipboardText(app)).toContain('maplat-editor/gcps');
      expect(JSON.parse(await clipboardText(app)).gcps).toHaveLength(3);
      expect((await hist(page)).length).toBe(base.length);

      // 切り取り（メニュー）→ 履歴 1 段・点も対応線も消える。貼り付け（地の上のメニュー）→ 元の位置へ戻り、Undo 1 段
      await rightClickIllst(page, [350, 50], { marker: true });
      await clickMenuItem(page, 'illst', '対応点を切り取る');
      expect(await gcps(page)).toEqual([]);
      expect(await edges(page)).toEqual([]);
      expect((await hist(page)).length).toBe(base.length + 1);
      await rightClickIllst(page, [100, 120]);
      await clickMenuItem(page, 'illst', '対応点を貼り付ける');
      const g1 = await gcps(page);
      expect(g1.map((g: any) => g[0])).toEqual(g0.map((g: any) => g[0]));
      expect(await edges(page)).toEqual(e0);
      expect((await hist(page)).length).toBe(base.length + 2);
      await key(page, 'z');
      expect(await gcps(page)).toEqual([]);

      // 地図の面（地理側）の地の上にも同じ項目がある
      await page.evaluate(() => {
        const info = (window as any).testDebug.mercMapInfo();
        info.map.getView().setCenter([15556800, 4254500]);
        info.map.renderSync();
      });
      // 元に戻すと前の知らせが消えて地図が広がる。大きさが変わるとメニューは閉じるので、落ち着いてから押す
      await waitMapSizeSettled(page);
      const mercPoint = await page.evaluate(() => {
        const info = (window as any).testDebug.mercMapInfo();
        const pixel = info.map.getPixelFromCoordinate([15556800, 4254500]);
        const rect = document.getElementById('mercMap')!.getBoundingClientRect();
        return { x: rect.left + pixel[0], y: rect.top + pixel[1] };
      });
      await page.mouse.click(mercPoint.x, mercPoint.y, { button: 'right' });
      await settle(page);
      expect(await menuTexts(page, 'merc')).toEqual(expect.arrayContaining(['対応点を貼り付ける', 'すべての対応点を選ぶ']));
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('位置合わせ・対応線の作図の途中は、キーでも右クリックのメニューでも対応点を動かさず、理由を出す', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-busy-')));
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const g0 = await gcps(page);
      const base = await hist(page);
      await page.evaluate(() => { (window as any).testDebug.multiSelectedGcps.value = [0, 1, 2]; });

      // 位置合わせの途中
      await page.evaluate(() => { (window as any).testDebug.alignPhase.value = 'P1'; });
      await key(page, 'x');
      await expect(page.getByText('位置合わせ・対応点の入力・対応線の作図の途中は')).toBeVisible();
      expect(await gcps(page)).toEqual(g0);
      await page.evaluate(() => { (window as any).testDebug.alignPhase.value = 'P0'; });

      // 対応線の作図の途中（右クリックのメニューの「対応線開始」から）
      await rightClickIllst(page, [350, 50], { marker: true });
      expect(await menuTexts(page, 'illst')).toContain('対応線開始マーカー指定');
      await clickMenuItem(page, 'illst', '対応線開始マーカー指定');
      expect(await page.evaluate(() => (window as any).testDebug.newlyAddEdge.value)).not.toBeUndefined();
      await key(page, 'v');
      await key(page, 'x');
      expect(await gcps(page)).toEqual(g0);
      expect((await hist(page)).length).toBe(base.length);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('テキスト欄にフォーカスがあるときは文字の操作のまま（対応点は選ばれない・変わらない）。画面の文字を選んだコピーも文字のまま', async () => {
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
      await page.keyboard.press('ControlOrMeta+c');
      await expect.poll(async () => (await clipboardText(app)) === (await input.inputValue())).toBe(true);
      expect(await clipboardText(app)).not.toContain('maplat-editor/gcps');
      expect(await gcps(page)).toEqual(g0);

      // 画面の文字（欄ではない見出しなど）を選んでいるとき: Ctrl/Cmd+C・X は文字のものとして扱い、対応点を運ばない
      await writeClipboard(app, 'SENTINEL');
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      const label = await page.evaluate(() => {
        const el = Array.from(document.querySelectorAll('label, h5, h6, span')).find((node) => (node as HTMLElement).innerText?.trim().length > 1 && !(node as HTMLElement).closest('#illstMap, #mercMap')) as HTMLElement;
        const range = document.createRange();
        range.selectNodeContents(el);
        const selectionApi = window.getSelection()!;
        selectionApi.removeAllRanges();
        selectionApi.addRange(range);
        return el.innerText.trim();
      });
      expect(label.length).toBeGreaterThan(0);
      await page.keyboard.press('ControlOrMeta+c');
      await settle(page);
      expect(await clipboardText(app)).not.toContain('maplat-editor/gcps');
      expect(await gcps(page)).toEqual(g0);
      await expect(page.getByText('をコピーしました')).toHaveCount(0);
      await page.keyboard.press('ControlOrMeta+x');
      await settle(page);
      expect(await gcps(page)).toEqual(g0);
      // 文字の選びを外せば、またキーは対応点に効く
      await page.evaluate(() => window.getSelection()!.removeAllRanges());
      await page.evaluate(() => { (window as any).testDebug.editingID.value = '1'; });
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      await page.keyboard.press('ControlOrMeta+c');
      await expect.poll(() => clipboardText(app)).toContain('maplat-editor/gcps');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('ずらして貼ると、紙のずれと地理のずれが対応する（片方の地図だけ拡大していても）。ずらしたことを知らせる', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-shift-')));
    try {
      const width = 400;
      const height = 300;
      const { uid } = await seedMap(page, { width, height, points: TRI });
      await openMap(page, uid);
      // 種の地図は、紙 → 地理が 1 次式（東西 kx・南北 ky）。紙の右へ dx・下へ dy ずれたら、地理は (dx*kx, -dy*ky)
      const kx = (15562483.3 - 15551351.4) / width;
      const ky = (4259837.2 - 4249117.8) / height;
      const pasteAfterZoom = async (mercZoomDelta: number, illstZoomDelta: number) => {
        await page.evaluate(({ m, i }) => {
          const merc = (window as any).testDebug.mercMapInfo().map.getView();
          const illst = (window as any).testDebug.illstMapInfo().map.getView();
          merc.setZoom(merc.getZoom() + m);
          illst.setZoom(illst.getZoom() + i);
        }, { m: mercZoomDelta, i: illstZoomDelta });
        await page.evaluate(() => { (window as any).testDebug.editingID.value = '3'; });
        await key(page, 'c');
        const before = await gcps(page);
        await key(page, 'v');
        const after = await gcps(page);
        expect(after).toHaveLength(before.length + 1);
        const added = after[after.length - 1];
        const dx = added[0][0] - before[2][0][0];
        const dy = added[0][1] - before[2][0][1];
        expect(Math.hypot(dx, dy)).toBeGreaterThan(1);
        const gx = added[1][0] - before[2][1][0];
        const gy = added[1][1] - before[2][1][1];
        expect(Math.abs(gx - dx * kx)).toBeLessThan(Math.max(1, Math.abs(dx * kx) * 0.01));
        expect(Math.abs(gy - -dy * ky)).toBeLessThan(Math.max(1, Math.abs(dy * ky) * 0.01));
      };
      // 地図の面だけ 3 段拡大 → 次に紙の面だけ 2 段拡大して、地図の面を 4 段戻す
      await pasteAfterZoom(3, 0);
      await expect(page.getByText('同じ位置に対応点があったので、ずらして貼りました')).toBeVisible();
      await shot(page, 'paste-shifted');
      await pasteAfterZoom(-4, 2);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('点が 1 点だけの層でも、同じ位置に重ねずに貼る（地理は地図の面の表示の縮尺でずらし、知らせる）', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-few-')));
    try {
      const width = 400;
      const height = 300;
      const { uid } = await seedMap(page, { width, height, points: TRI });
      await openMap(page, uid);
      // 3 点のうち 2 点を切り取り、残る 1 点（参照が 1 点だけで局所の縮尺が作れない）をコピーして 2 回貼る
      await page.evaluate(() => {
        const debug = (window as any).testDebug;
        debug.editingID.value = '';
        debug.multiSelectedGcps.value = [0, 1];
      });
      await key(page, 'x');
      expect(await gcps(page)).toHaveLength(1);
      await page.evaluate(() => { (window as any).testDebug.editingID.value = '1'; });
      await key(page, 'c');
      await key(page, 'v');
      // 1 回目: 参照が 1 点だけなので、地図の面の表示の縮尺でずらしたことを知らせる
      await expect(page.getByText('局所の縮尺が決められないため')).toBeVisible();
      await key(page, 'v');
      const after = await gcps(page);
      expect(after).toHaveLength(3);
      for (let i = 0; i < after.length; i++) {
        expect(after[i][0][0]).toBeGreaterThanOrEqual(0);
        expect(after[i][0][0]).toBeLessThanOrEqual(width);
        expect(after[i][0][1]).toBeGreaterThanOrEqual(0);
        expect(after[i][0][1]).toBeLessThanOrEqual(height);
        for (let j = i + 1; j < after.length; j++) {
          // 紙も地理も、同じ座標の点が無い
          expect(Math.hypot(after[i][0][0] - after[j][0][0], after[i][0][1] - after[j][0][1])).toBeGreaterThan(1);
          expect(Math.hypot(after[i][1][0] - after[j][1][0], after[i][1][1] - after[j][1][1])).toBeGreaterThan(1);
        }
      }
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('画面の文字を選んだまま地図で対応点を選ぶと（右クリック・すべて選択）、文字の選択が外れ、コピーは対応点に効く', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-sel-')));
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const selectLabelText = () => page.evaluate(() => {
        const el = Array.from(document.querySelectorAll('label, h5, h6, span')).find((node) => (node as HTMLElement).innerText?.trim().length > 1 && !(node as HTMLElement).closest('#illstMap, #mercMap')) as HTMLElement;
        const range = document.createRange();
        range.selectNodeContents(el);
        const selectionApi = window.getSelection()!;
        selectionApi.removeAllRanges();
        selectionApi.addRange(range);
        return selectionApi.toString().length;
      });
      const selectedTextLength = () => page.evaluate(() => window.getSelection()!.toString().length);

      // 右クリックで対応点を選ぶ
      expect(await selectLabelText()).toBeGreaterThan(0);
      await rightClickIllst(page, [350, 50], { marker: true });
      expect(await selection(page)).toEqual([2]);
      expect(await selectedTextLength()).toBe(0);
      await page.keyboard.press('Escape');

      // すべて選択（右クリックのメニュー）
      expect(await selectLabelText()).toBeGreaterThan(0);
      await rightClickIllst(page, [100, 120]);
      await clickMenuItem(page, 'illst', 'すべての対応点を選ぶ');
      expect(await selection(page)).toEqual([0, 1, 2]);
      expect(await selectedTextLength()).toBe(0);
      // 文字の選択が残っていないので、コピーのキーは対応点に効く
      await key(page, 'c');
      await expect.poll(() => clipboardText(app)).toContain('maplat-editor/gcps');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('貼れない中身: 値が桁違い・画像の外・上限超え・片端だけの対応線・CRS が違う層（経緯度経由）', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-values-')));
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const g0 = await gcps(page);
      const base = await hist(page);
      const payload = (gcpsIn: unknown[], extra: Record<string, unknown> = {}) =>
        JSON.stringify({ type: 'maplat-editor/gcps', version: 1, gcps: gcpsIn, edges: [], ...extra });

      // 桁違いの座標（native が 1e300）・画像の外の紙の座標は貼らない（貼らなかった件数を知らせる）
      await writeClipboard(app, payload([{ pixel: [10, 10], native: [1e300, -1e300] }]));
      await key(page, 'v');
      expect(await gcps(page)).toEqual(g0);
      await expect(page.getByText('すべて、この地図の画像の外か座標を変換できないため貼り付けませんでした')).toBeVisible();
      await writeClipboard(app, payload([{ pixel: [-5, 99999], native: [15556800, 4254500] }, { pixel: [10, 10], native: [1e300, -1e300] }]));
      await key(page, 'v');
      expect(await gcps(page)).toEqual(g0);

      // 点数の上限（500 点）を超える中身は貼らずに知らせる
      const many = Array.from({ length: 501 }, (_, k) => ({ pixel: [(k % 380) + 5, 10 + (k % 250)], native: [15551400 + k * 10, 4249200 + k * 10] }));
      await writeClipboard(app, payload(many));
      await key(page, 'v');
      expect(await gcps(page)).toEqual(g0);
      await expect(page.getByText('上限 500')).toBeVisible();
      expect((await hist(page)).length).toBe(base.length);

      // 別の CRS の層から（経緯度を持つ）: 貼り先は層の座標へ経緯度経由で変換する（コピー元の native の値をそのまま入れない）
      const lon = 139.74;
      const lat = 35.6;
      const mercX = (lon * 20037508.342789244) / 180;
      const mercY = Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) * 6378137;
      await writeClipboard(app, payload([{ pixel: [100, 100], native: [1000, 2000], lonLat: [lon, lat] }], { crs: { epsg: 6677 } }));
      await key(page, 'v');
      const g1 = await gcps(page);
      expect(g1).toHaveLength(4);
      expect(g1[3][0]).toEqual([100, 100]);
      expect(Math.abs(g1[3][1][0] - mercX)).toBeLessThan(1);
      expect(Math.abs(g1[3][1][1] - mercY)).toBeLessThan(1);

      // 片端だけが選ばれた対応線は運ばない（0 と 2 を選ぶ。対応線 0-1 の端 1 は選ばない）
      await page.evaluate(() => { (window as any).testDebug.multiSelectedGcps.value = [0, 2]; });
      await key(page, 'c');
      await expect.poll(() => clipboardText(app)).toContain('maplat-editor/gcps');
      const carried = JSON.parse(await clipboardText(app));
      expect(carried.gcps).toHaveLength(2);
      expect(carried.edges).toEqual([]);
      const edgesBefore = await edges(page);
      await key(page, 'v');
      expect(await edges(page)).toEqual(edgesBefore);
      // 両端を選べば運ぶ
      await page.evaluate(() => { (window as any).testDebug.multiSelectedGcps.value = [0, 1]; });
      await key(page, 'c');
      await expect.poll(async () => JSON.parse(await clipboardText(app)).edges.length).toBe(1);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('多数の対応点（300 点）を貼っても、紙と地図の両方の面の吹き出しが欠けず、見える範囲の画像が読み込まれている', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-clip-many-')));
    try {
      const { uid } = await seedMap(page, { width: 400, height: 300, points: TRI });
      await openMap(page, uid);
      const toMerc = (x: number, y: number) => [15551351.4 + (x / 400) * (15562483.3 - 15551351.4), 4249117.8 + ((300 - y) / 300) * (4259837.2 - 4249117.8)];
      const many = Array.from({ length: 300 }, (_, k) => {
        const x = 120 + (k % 20) * 10;
        const y = 120 + Math.floor(k / 20) * 8;
        return { pixel: [x, y], native: toMerc(x, y) };
      });
      await writeClipboard(app, JSON.stringify({ type: 'maplat-editor/gcps', version: 1, gcps: many, edges: [] }));
      const started = Date.now();
      await key(page, 'v');
      const elapsed = Date.now() - started;
      console.log(`300 点の貼り付け: ${elapsed} ms（キーを押してから、状態の安定まで）`);
      expect(await gcps(page)).toHaveLength(303);
      // 画面を貼った点の真ん中へ寄せ、画像の読み込みと描画が落ち着くのを待つ
      await page.evaluate(() => {
        const debug = (window as any).testDebug;
        const illst = debug.illstMapInfo();
        illst.map.getView().setCenter(illst.source.xy2SysCoord([215, 140]));
        illst.map.getView().setZoom(illst.map.getView().getZoom() + 2);
        const merc = debug.mercMapInfo();
        merc.map.getView().setCenter([15557000, 4254500]);
        merc.map.getView().setZoom(15);
      });
      await page.waitForTimeout(2500);
      const report = await page.evaluate(() => {
        const debug = (window as any).testDebug;
        return (['illstMapInfo', 'mercMapInfo'] as const).map((name) => {
          const { map } = debug[name]();
          map.renderSync();
          const extent = map.getView().calculateExtent(map.getSize());
          const inView = map.getSource('marker').getFeatures().filter((f: any) => {
            const [x, y] = f.getGeometry().getCoordinates();
            return x >= extent[0] && x <= extent[2] && y >= extent[1] && y <= extent[3];
          });
          return {
            total: map.getSource('marker').getFeatures().length,
            inView: inView.length,
            notLoaded: inView.filter((f: any) => f.getStyle().getImage().getImageState() !== 2).length,
          };
        });
      });
      expect(report[0].total).toBe(303);
      expect(report[1].total).toBe(303);
      expect(report[0].inView).toBeGreaterThan(20);
      expect(report[1].inView).toBeGreaterThan(0);
      expect(report[0].notLoaded).toBe(0);
      expect(report[1].notLoaded).toBe(0);
      await shot(page, 'paste-300');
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
