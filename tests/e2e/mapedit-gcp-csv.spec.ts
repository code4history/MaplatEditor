// 対応点（GCP）の CSV の読み込み（Editor#78）。
// 地図の編集の「CSV から対応点を読み込む」→ 確認の画面（文字コード・区切り・見出し・列の対応付け・見本・取り込める行と飛ばす行）→ 取り込み、
//  - 正しい CSV・見出しの別名（列の入れ替え・QGIS の形式）・Shift_JIS・タブ区切り
//  - 不正な行を含む CSV（その行だけ飛ばし、取り込んだ件数と飛ばした行の行番号・理由を知らせる）
//  - 列の対応付けを画面で直す・同じ列を重ねると取り込めない
//  - 取り込みは Undo/Redo 1 段・追加と置き換え・キャンセルでは何も変わらない・空のファイル・大きすぎるファイルの知らせ
// を固定する。ファイル選択のダイアログは main で差し替える（本物のダイアログは開かない）。
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { stubMessageBoxAutoOk } from './helpers/mapPackage';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const SHOTS = process.env.GCP_CSV_SHOTS;

async function launch(e2eRoot: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${e2eRoot}`],
    cwd: projectRoot, env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  await stubMessageBoxAutoOk(app); // 従来の方式の地図の移行の勧めには「そのまま」と答える
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  return { app, page };
}
async function openHash(page: Page, hash: string): Promise<void> {
  await page.evaluate((nextHash) => { location.hash = nextHash; }, hash);
  await page.waitForLoadState('domcontentloaded');
}
const SEED_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

// 三角形の GCP 3 点と対応線 [0,1] を持つ 400×300 の地図
async function seedMap(page: Page): Promise<{ uid: string }> {
  return page.evaluate(async () => {
    const width = 400; const height = 300;
    const slug = `gcp-csv-${Date.now()}`;
    const toMerc = (x: number, y: number): number[] => [
      15551351.4 + (x / width) * (15562483.3 - 15551351.4),
      4249117.8 + ((height - y) / height) * (4259837.2 - 4249117.8),
    ];
    const points: Array<[number, number]> = [[50, 250], [350, 250], [350, 50]];
    const mapObject = {
      mapID: slug, title: { ja: 'CSV の読み込みテスト' },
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
  });
}

const settle = (page: Page) => page.evaluate(() => new Promise((r) => setTimeout(r, 250)));

async function openMap(page: Page, uid: string): Promise<void> {
  await openHash(page, `#/mapedit?uid=${uid}`);
  await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60000 });
  await page.evaluate((png) => { (window as any).testDebug.mapData.value.url_ = png; }, SEED_PNG);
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
const gcps = (page: Page): Promise<Array<[[number, number], [number, number], number]>> =>
  page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.gcps.value)));
const edges = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify((window as any).testDebug.edges.value)));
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
async function resize(app: ElectronApplication, width: number, height: number): Promise<void> {
  await evalMain(app, ({ BrowserWindow }, size: { width: number; height: number }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

/** 球面メルカトル（層の CRS を決めていない地図の座標）。CSV の経緯度がこの座標になる */
const merc = (lng: number, lat: number): [number, number] => [
  lng * 20037508.342789244 / 180,
  Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 6378137,
];
const close = (a: number[], b: number[], eps = 1e-3) => a.every((v, i) => Math.abs(v - b[i]) < eps);

/** ファイル選択のダイアログを、この中身のファイルを選ぶものへ差し替える */
async function stubPick(app: ElectronApplication, dir: string, name: string, content: Buffer | string): Promise<void> {
  const file = path.join(dir, name);
  await writeFile(file, content);
  await evalMain(app, ({ dialog }, selected: string) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selected] })) as typeof dialog.showOpenDialog;
  }, file);
}
/** 「CSV から対応点を読み込む」を開く（副機能選択 → ファイルを選ぶ）。確認の画面が開くのを待つ */
async function startImport(page: Page): Promise<void> {
  await page.getByTestId('map-function-select').selectOption('csv');
  await page.getByTestId('map-edit-gcp-csv-pick').click();
  await expect(page.getByTestId('gcp-csv-dialog')).toBeVisible({ timeout: 20000 });
}
const notice = (page: Page) => page.getByTestId('operation-notice');
const BASE_CSV = [
  'pixel_x,pixel_y,lng,lat,name',
  '100,200,139.70,35.60,a',
  '120.5,210.25,139.71,35.61,b',
  '300,100,139.75,35.65,c',
].join('\n');

test.describe('対応点の CSV の読み込み', () => {
  test('正しい CSV: 見出しから列を当て、見本と件数を確かめて取り込む。履歴は 1 段で Undo/Redo できる', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-ok-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      const g0 = await gcps(page);
      const base = await hist(page);
      await stubPick(app, dir, 'points.csv', BASE_CSV);
      await startImport(page);

      // 確認の画面: 文字コード・区切り・見出し・列の対応付け（見出しから）・見本・件数
      await expect(page.getByTestId('gcp-csv-file')).toHaveText('points.csv');
      await expect(page.getByTestId('gcp-csv-encoding')).toHaveValue('utf-8');
      await expect(page.getByTestId('gcp-csv-delimiter')).toHaveValue(',');
      await expect(page.getByTestId('gcp-csv-has-header')).toBeChecked();
      await expect(page.getByTestId('gcp-csv-col-pixX')).toHaveValue('0');
      await expect(page.getByTestId('gcp-csv-col-pixY')).toHaveValue('1');
      await expect(page.getByTestId('gcp-csv-col-geoX')).toHaveValue('2');
      await expect(page.getByTestId('gcp-csv-col-geoY')).toHaveValue('3');
      await expect(page.getByTestId('gcp-csv-mapping-note')).toContainText('見出しから');
      await expect(page.getByTestId('gcp-csv-preview')).toContainText('120.5');
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('3 点をインポートできます');
      await expect(page.getByTestId('gcp-csv-skipped')).toHaveCount(0);
      await expect(page.getByTestId('gcp-csv-submit')).toHaveText('対応点 3 点をインポート');
      // 確認の間は文書が変わらない
      expect(await gcps(page)).toEqual(g0);
      expect((await hist(page)).length).toBe(base.length);
      await shot(page, 'dialog-ok');

      await page.getByTestId('gcp-csv-submit').click();
      await expect(page.getByTestId('gcp-csv-dialog')).toHaveCount(0);
      const g1 = await gcps(page);
      expect(g1).toHaveLength(6); // 既存 3 点に追加
      expect(g1.slice(0, 3)).toEqual(g0);
      expect(g1[3][0]).toEqual([100, 200]);
      expect(close(g1[3][1], merc(139.70, 35.60), 1e-3)).toBe(true);
      expect(g1[4][0]).toEqual([120.5, 210.25]);
      expect(g1[5][2]).toBe(0);
      // 知らせは 1 行（飛ばした行が無いので、成功の 1 行だけ）
      await expect(notice(page)).toContainText('対応点 3 点をインポートしました（番号 4–6）');
      await expect(notice(page).locator('li')).toHaveCount(1);
      expect((await hist(page)).length).toBe(base.length + 1);
      expect(await dirty(page)).toBe(true);
      await shot(page, 'imported-ok');

      await key(page, 'z');
      expect(await gcps(page)).toEqual(g0);
      await key(page, 'Shift+z');
      expect(await gcps(page)).toEqual(g1);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('見出しの別名と列の入れ替え・QGIS の形式（紙の Y が負）: 列を当て、紙の Y の反転を勧める', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-qgis-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      await stubPick(app, dir, 'qgis.points', [
        '#CRS: EPSG:3857',
        'mapX,mapY,sourceX,sourceY,enable,dX,dY,residual',
        '139.70,35.60,100,-200,1,0,0,0',
        '139.71,35.61,120,-210,1,0,0,0',
      ].join('\n'));
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-col-geoX')).toHaveValue('0');
      await expect(page.getByTestId('gcp-csv-col-geoY')).toHaveValue('1');
      await expect(page.getByTestId('gcp-csv-col-pixX')).toHaveValue('2');
      await expect(page.getByTestId('gcp-csv-col-pixY')).toHaveValue('3');
      await expect(page.getByTestId('gcp-csv-reverse-y')).toBeChecked();
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('2 点をインポートできます');
      await page.getByTestId('gcp-csv-submit').click();
      const g1 = await gcps(page);
      expect(g1).toHaveLength(5);
      expect(g1[3][0]).toEqual([100, 200]);
      expect(g1[4][0]).toEqual([120, 210]);

      // 別の名前（列の入れ替え）: 画像X・画像Y が後ろ、緯度が先
      await key(page, 'z');
      await stubPick(app, dir, 'swapped.csv', ['緯度,経度,画像Y,画像X', '35.60,139.70,200,100', '35.61,139.71,210,120'].join('\n'));
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-col-geoX')).toHaveValue('1');
      await expect(page.getByTestId('gcp-csv-col-geoY')).toHaveValue('0');
      await expect(page.getByTestId('gcp-csv-col-pixX')).toHaveValue('3');
      await expect(page.getByTestId('gcp-csv-col-pixY')).toHaveValue('2');
      await expect(page.getByTestId('gcp-csv-reverse-y')).not.toBeChecked();
      await page.getByTestId('gcp-csv-submit').click();
      const g2 = await gcps(page);
      expect(g2[3][0]).toEqual([100, 200]);
      expect(close(g2[3][1], merc(139.70, 35.60))).toBe(true);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('不正な行を含む CSV: その行だけ飛ばし、件数と飛ばした行（行番号と理由）を画面と取り込み後の知らせで見せる', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-bad-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      const g0 = await gcps(page);
      await stubPick(app, dir, 'bad.csv', [
        'pixel_x,pixel_y,lng,lat',
        '100,200,139.70,35.60', // 2: 正しい
        '110,210,139.71', // 3: 列が足りない
        'abc,220,139.72,35.62', // 4: 紙の X が数でない
        '130,230,239.73,35.63', // 5: 経度が範囲外
        '9000,240,139.74,35.64', // 6: 画像（幅 400）の外
        '150,250,139.75,35.65', // 7: 正しい
      ].join('\n'));
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('対応点 2 点をインポートできます');
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('4 行はインポートできません');
      const skipped = page.getByTestId('gcp-csv-skipped');
      // 見本の表の、取り込めない行には印（行の色）と短い理由が付く
      await expect(page.locator('[data-skipped-row]')).toHaveCount(4);
      await expect(page.getByTestId('gcp-csv-preview-reason')).toHaveCount(4);
      await expect(page.getByTestId('gcp-csv-preview-reason').first()).toContainText('列が足りません（4 列目が必要）');
      await expect(page.locator('[data-testid="gcp-csv-preview"] tbody tr:not([data-skipped-row]):not(.table-danger):not(.table-light)')).toHaveCount(1);
      // 件数の横の「理由を見る」は、飛ばす行の一覧へ移る
      await page.getByTestId('gcp-csv-see-reasons').click();
      await expect(skipped).toBeFocused();
      await expect(skipped).toContainText('行 3：列が足りません（4 列目が必要）');
      await expect(skipped).toContainText('行 4：1 列目が数ではありません（「abc」）');
      await expect(skipped).toContainText('行 5：経度・緯度の範囲外です');
      await expect(skipped).toContainText('行 6：紙の座標が画像の外です');
      await expect(page.getByTestId('gcp-csv-submit')).toHaveText('対応点 2 点をインポート');
      await shot(page, 'dialog-skipped');

      await page.getByTestId('gcp-csv-submit').click();
      const g1 = await gcps(page);
      expect(g1).toHaveLength(g0.length + 2);
      expect(g1[3][0]).toEqual([100, 200]);
      expect(g1[4][0]).toEqual([150, 250]);
      // 取り込み後の知らせは 2 行（成功の行と、飛ばした行の警告の行）。飛ばした行は「飛ばした行を見る」で開く
      await expect(notice(page)).toContainText('対応点 2 点をインポートしました');
      await expect(notice(page)).toContainText('4 行は飛ばしました');
      await expect(notice(page).locator('li')).toHaveCount(2);
      await expect(notice(page).locator('li').nth(0).locator('.bi-check-circle')).toHaveCount(1);
      await expect(notice(page).locator('li').nth(1).locator('.bi-exclamation-triangle')).toHaveCount(1);
      await expect(notice(page)).not.toContainText('行 3：列が足りません');
      await shot(page, 'imported-skipped');
      await notice(page).getByRole('button', { name: '飛ばした行を見る' }).click();
      await expect(notice(page)).toContainText('行 3：列が足りません');
      await expect(notice(page)).toContainText('行 6：紙の座標が画像の外です');
      await expect(notice(page).locator('li')).toHaveCount(2 + 4);
      await shot(page, 'imported-skipped-open');
      await notice(page).getByRole('button', { name: '飛ばした行を閉じる' }).click();
      await expect(notice(page).locator('li')).toHaveCount(2);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('Shift_JIS・タブ区切り・BOM 付き UTF-8: 文字コードと区切りを自動で判定する', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-enc-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      // 「画像X<TAB>画像Y<TAB>経度<TAB>緯度<TAB>名前」を Shift_JIS にしたもの + 本文 + 「東京駅」
      const head = Buffer.from('89e6919c580989e6919c59098c6f93780988dc93780996bc914f0a', 'hex');
      const TAB = String.fromCharCode(9);
      const row = (...cells: string[]) => cells.join(TAB);
      const body = Buffer.concat([Buffer.from(`${row('100', '200', '139.70', '35.60')}${TAB}`), Buffer.from('938c8b9e89770a', 'hex'), Buffer.from(`${row('300', '100', '139.75', '35.65', 'b')}\n`)]);
      await stubPick(app, dir, 'sjis-tab.txt', Buffer.concat([head, body]));
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-encoding')).toHaveValue('shift_jis');
      await expect(page.getByTestId('gcp-csv-delimiter')).toHaveValue(String.fromCharCode(9));
      await expect(page.getByTestId('gcp-csv-has-header')).toBeChecked();
      await expect(page.getByTestId('gcp-csv-mapping-note')).toContainText('見出しから');
      await expect(page.getByTestId('gcp-csv-preview')).toContainText('東京駅');
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('2 点をインポートできます');
      await shot(page, 'dialog-sjis-tab');
      await page.getByTestId('gcp-csv-submit').click();
      const g1 = await gcps(page);
      expect(g1).toHaveLength(5);
      expect(g1[4][0]).toEqual([300, 100]);

      // BOM 付き UTF-8・見出しなし・カンマ区切り。画面で区切りをタブに替えると、列が 1 つになって取り込めない
      await key(page, 'z');
      await stubPick(app, dir, 'bom.csv', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('100,200,139.70,35.60\n300,100,139.75,35.65\n')]));
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-encoding')).toHaveValue('utf-8');
      await expect(page.locator('[data-testid="gcp-csv-encoding"] option:checked')).toHaveText('UTF-8（BOM 付き）');
      await expect(page.getByTestId('gcp-csv-has-header')).not.toBeChecked();
      await expect(page.getByTestId('gcp-csv-mapping-note')).toContainText('左から順に');
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('2 点をインポートできます');
      await page.getByTestId('gcp-csv-delimiter').selectOption(String.fromCharCode(9));
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('インポートできる行がありません');
      await expect(page.getByTestId('gcp-csv-submit')).toBeDisabled();
      await page.getByTestId('gcp-csv-delimiter').selectOption(',');
      await expect(page.getByTestId('gcp-csv-submit')).toBeEnabled();
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('列の対応付けを画面で直す。同じ列を重ねると取り込めない。座標系・追加と置き換え・キャンセル', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-map-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      const g0 = await gcps(page);
      const base = await hist(page);
      // 見出しから決められない（a,b,c,d）。左から順に仮に当たる。経度と緯度を入れ替えて読ませる
      await stubPick(app, dir, 'plain.csv', ['a,b,c,d', '100,200,35.60,139.70', '300,100,35.65,139.75'].join('\n'));
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-mapping-note')).toContainText('左から順に');
      // 既定のままだと、経度の列が緯度（35.6）で、緯度の列が経度（139.7）なので、緯度が範囲外（139.7 > 90）で全部飛ぶ
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('インポートできる行がありません');
      await expect(page.getByTestId('gcp-csv-submit')).toBeDisabled();
      // 同じ列を 2 つに当てると、理由を出して取り込めない
      await page.getByTestId('gcp-csv-col-geoX').selectOption('3');
      await expect(page.getByTestId('gcp-csv-mapping-duplicate')).toBeVisible();
      await expect(page.getByTestId('gcp-csv-submit')).toBeDisabled();
      await page.getByTestId('gcp-csv-col-geoY').selectOption('2');
      await expect(page.getByTestId('gcp-csv-mapping-duplicate')).toHaveCount(0);
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('2 点をインポートできます');
      await shot(page, 'dialog-fixed');

      // キャンセルでは文書は何も変わらない
      await page.getByTestId('gcp-csv-cancel').click();
      await expect(page.getByTestId('gcp-csv-dialog')).toHaveCount(0);
      expect(await gcps(page)).toEqual(g0);
      expect((await hist(page)).length).toBe(base.length);
      // Esc でも閉じる
      await startImport(page);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('gcp-csv-dialog')).toHaveCount(0);

      // 置き換え: いまの対応点と対応線を消して、CSV の点だけにする。球面メルカトルの座標で読ませる
      const [mx, my] = merc(139.70, 35.60);
      await stubPick(app, dir, 'merc.csv', `100,200,${mx},${my}\n300,100,${merc(139.75, 35.65).join(',')}\n`);
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-mode-add')).toBeChecked();
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('インポートできる行がありません'); // 経緯度のままだと範囲外
      await page.getByTestId('gcp-csv-crs-mercator').check();
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('2 点をインポートできます');
      await page.getByTestId('gcp-csv-mode-replace').check();
      await page.getByTestId('gcp-csv-submit').click();
      const g1 = await gcps(page);
      expect(g1).toHaveLength(2);
      expect(g1[0][0]).toEqual([100, 200]);
      expect(close(g1[0][1], [mx, my], 1e-3)).toBe(true);
      expect(await edges(page)).toEqual([]);
      await expect(notice(page)).toContainText('対応点を CSV の 2 点に置き換えました');
      expect((await hist(page)).length).toBe(base.length + 1);
      // Undo で、元の 3 点と対応線に戻る
      await key(page, 'z');
      expect(await gcps(page)).toEqual(g0);
      expect((await edges(page)).length).toBe(1);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('読めないファイル: 空・大きすぎる・壊れた文字コード・行数の上限は、理由を知らせて何も変えない', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-err-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      const g0 = await gcps(page);
      const base = await hist(page);
      const expectRefused = async (message: string) => {
        await page.getByTestId('map-function-select').selectOption('csv');
        await page.getByTestId('map-edit-gcp-csv-pick').click();
        await expect(notice(page)).toContainText(message);
        await expect(page.getByTestId('gcp-csv-dialog')).toHaveCount(0);
        expect(await gcps(page)).toEqual(g0);
        expect((await hist(page)).length).toBe(base.length);
      };
      await stubPick(app, dir, 'empty.csv', '');
      await expectRefused('データの行がありません');
      await stubPick(app, dir, 'comment-only.csv', '#CRS: EPSG:4326\n');
      await expectRefused('データの行がありません');
      await stubPick(app, dir, 'huge.csv', Buffer.alloc(5 * 1024 * 1024 + 1, 0x31));
      await expectRefused('ファイルが大きすぎます（上限 5 MB）');
      await stubPick(app, dir, 'binary.csv', Buffer.from([0x31, 0x2c, 0x00, 0x32]));
      await expectRefused('テキストのファイルではありません');
      await stubPick(app, dir, 'utf16.csv', Buffer.from([0xff, 0xfe, 0x31, 0x00, 0x2c, 0x00]));
      await expectRefused('文字コードを読めません');
      await stubPick(app, dir, 'cols65.csv', `${'1,'.repeat(64)}1\n`);
      await expectRefused('列数が上限（64 列）を超えています');
      await stubPick(app, dir, 'many.csv', Array.from({ length: 10_002 }, (_, i) => `${i % 400},${i % 300},139.7,35.6`).join('\n'));
      await expectRefused('行数が上限（10000 行）を超えています');
      await shot(page, 'refused');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('キーボードだけ: 確認の画面は先頭の欄にフォーカスが入り、Tab で取り込むボタンへ届いて Enter で取り込める', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-kbd-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      const g0 = await gcps(page);
      await stubPick(app, dir, 'points.csv', BASE_CSV);
      await startImport(page);
      // 開いた直後のフォーカスは確認の画面の中（画面の外の欄に残らない）
      await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-testid="gcp-csv-dialog"]'))).toBe(true);
      const reached: string[] = [];
      for (let i = 0; i < 40; i += 1) {
        await page.keyboard.press('Tab');
        const id = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? '');
        if (id) reached.push(id);
        if (id === 'gcp-csv-submit') break;
      }
      expect(reached).toContain('gcp-csv-col-pixX');
      expect(reached[reached.length - 1]).toBe('gcp-csv-submit');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('gcp-csv-dialog')).toHaveCount(0);
      expect((await gcps(page)).length).toBe(g0.length + 3);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('列の上限: 64 列ちょうどは開けて見本は先頭の 8 列だけを描く・65 列は断る', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-cols-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      const wide = (n: number, x = 100, lng = '139.70') => [String(x), '200', lng, '35.60', ...Array.from({ length: n - 4 }, (_, i) => String(i))].join(',');
      await stubPick(app, dir, 'cols64.csv', `${wide(64)}\n${wide(64, 150, '139.80')}\n`);
      const started = Date.now();
      await startImport(page);
      expect(Date.now() - started).toBeLessThan(15_000);
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('2 点をインポートできます');
      await expect(page.locator('[data-testid="gcp-csv-col-geoX"] option')).toHaveCount(64);
      await expect(page.locator('[data-testid="gcp-csv-preview"] thead tr:first-child th')).toHaveCount(9); // 行番号の列 + 先頭の 8 列
      await expect(page.getByTestId('gcp-csv-hidden-columns')).toHaveText('ほか 56 列');
      // 右の列に当てても、その列は見本に出る（見本の列は、対応付けた列を左に寄せて 8 列のまま）
      await page.getByTestId('gcp-csv-col-geoY').selectOption('40');
      await expect(page.locator('[data-testid="gcp-csv-preview"] thead tr:first-child th')).toHaveCount(9);
      await expect(page.getByTestId('gcp-csv-hidden-columns')).toHaveText('ほか 56 列');
      // 対応付けた 4 列は、右にあっても左に寄って見本に出る（行番号の次から 紙の X・紙の Y・地理の X・地理の Y の順）
      await expect(page.locator('[data-testid="gcp-csv-preview"] thead tr:first-child th').nth(4)).toHaveAttribute('data-role-column', '41');
      await page.getByTestId('gcp-csv-cancel').click();
      await stubPick(app, dir, 'cols65.csv', `${wide(65)}\n`);
      await page.getByTestId('map-function-select').selectOption('csv');
      await page.getByTestId('map-edit-gcp-csv-pick').click();
      await expect(notice(page)).toContainText('列数が上限（64 列）を超えています');
      await expect(page.getByTestId('gcp-csv-dialog')).toHaveCount(0);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('キーボードに対してモーダル: Tab は画面の中で回る・どこにフォーカスがあっても Esc で閉じる・開いている間は Ctrl+Z などで文書が変わらない', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-modal-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      const g0 = await gcps(page);
      await stubPick(app, dir, 'points.csv', BASE_CSV);
      // 1 件取り込んで、元に戻せる履歴を作る
      await startImport(page);
      await page.getByTestId('gcp-csv-submit').click();
      await expect(page.getByTestId('gcp-csv-dialog')).toHaveCount(0);
      const g1 = await gcps(page);
      expect(g1).toHaveLength(g0.length + 3);
      const histLen = (await hist(page)).length;

      // 同じ CSV では全行が「同じ位置」になって取り込めないので、別の位置の CSV を開く
      await stubPick(app, dir, 'other.csv', ['pixel_x,pixel_y,lng,lat', '30,40,139.76,35.66', '60,80,139.77,35.67'].join('\n'));
      await startImport(page);
      const insideDialog = () => page.evaluate(() => !!document.activeElement?.closest('[data-testid="gcp-csv-dialog"]'));
      // Tab を回し続けても、フォーカスは画面の外へ出ない（最後のボタンの次は最初へ）
      const seen = new Set<string>();
      for (let i = 0; i < 40; i += 1) {
        await page.keyboard.press('Tab');
        expect(await insideDialog()).toBe(true);
        seen.add(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? ''));
      }
      expect(seen.has('gcp-csv-submit')).toBe(true);
      expect(seen.has('gcp-csv-delimiter')).toBe(true);
      // 先頭から Shift+Tab すると、最後のボタンへ回る
      await page.getByTestId('gcp-csv-delimiter').focus();
      await page.keyboard.press('Shift+Tab');
      expect(await insideDialog()).toBe(true);
      for (let i = 0; i < 3; i += 1) await page.keyboard.press('Shift+Tab');
      expect(await insideDialog()).toBe(true);

      // 開いている間は、フォーカスがどこにあっても文書の操作が効かない
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      for (const combo of ['ControlOrMeta+z', 'ControlOrMeta+Shift+z', 'ControlOrMeta+y', 'ControlOrMeta+s']) {
        await page.keyboard.press(combo);
        await settle(page);
        expect(await gcps(page)).toEqual(g1);
        expect((await hist(page)).length).toBe(histLen);
      }
      await expect(page.getByTestId('gcp-csv-dialog')).toBeVisible();
      // フォーカスが外（body）にあっても、Esc で閉じる
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('gcp-csv-dialog')).toHaveCount(0);
      expect(await gcps(page)).toEqual(g1);
      // 閉じたあとは、Ctrl+Z で取り込みを戻せる
      await key(page, 'z');
      expect(await gcps(page)).toEqual(g0);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('飛ばす行が 5 件ある状態でも、1280×800 で座標系・追加か置き換え・取り込むボタンが送らずに見える', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-fold-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      await resize(app, 1280, 800);
      await settle(page);
      const rows = ['pixel_x,pixel_y,lng,lat,name'];
      for (let i = 0; i < 12; i += 1) rows.push(`${20 + i * 8},${30 + i * 5},${139.70 + i * 0.001},${35.60 + i * 0.001},点${i + 1}`);
      rows.splice(3, 0, '100,abc,139.7,35.6,壊れた', '130,200,139.7', '9999,200,139.7,35.6,画像の外', '100,200,239.7,35.6,経度', '100,200,35.6,139.7,逆');
      await stubPick(app, dir, 'five-skipped.csv', rows.join('\n'));
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-skipped').locator('li')).toHaveCount(5);
      await settle(page);
      await shot(page, 'dialog-fold-1280');
      const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
      const body = await page.locator('[data-testid="gcp-csv-dialog"] .modal-body').boundingBox();
      for (const id of ['gcp-csv-crs-wgs84', 'gcp-csv-crs-other', 'gcp-csv-mode-add', 'gcp-csv-mode-replace', 'gcp-csv-reverse-y', 'gcp-csv-submit']) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box, id).not.toBeNull();
        expect(box!.y + box!.height, id).toBeLessThanOrEqual(viewport.height);
        // 本文のスクロールの内側でも、送らずに見える（本文の下端より上）
        if (id !== 'gcp-csv-submit') expect(box!.y + box!.height, id).toBeLessThanOrEqual(body!.y + body!.height);
      }
      // 飛ばす行は、件数が取り込むボタンのそばの要約に出る（理由の一覧は見本の下で、本文を送って読む）
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('5 行はインポートできません');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('同じ CSV を 2 回取り込んでも増えない: 同じ位置の行を数えて既定で飛ばし、見本に印を付け、選択を外せば取り込める', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-same-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      const g0 = await gcps(page);
      await stubPick(app, dir, 'points.csv', BASE_CSV);
      await startImport(page);
      // 最初は重なる行が無い。重なりの欄は出ない
      await expect(page.getByTestId('gcp-csv-overlap')).toHaveCount(0);
      await page.getByTestId('gcp-csv-submit').click();
      expect(await gcps(page)).toHaveLength(g0.length + 3);

      // 同じ CSV をもう一度: 3 行すべてが、いまの対応点と同じ位置。既定で飛ばすので、取り込める行が無い
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-skip-same')).toBeChecked();
      await expect(page.getByTestId('gcp-csv-overlap-counts')).toContainText('いまの対応点と同じ位置の行: 3');
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('インポートできる行がありません');
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('3 行はインポートできません');
      await expect(page.getByTestId('gcp-csv-submit')).toBeDisabled();
      await expect(page.locator('[data-skipped-row]')).toHaveCount(3);
      await expect(page.getByTestId('gcp-csv-skipped')).toContainText('行 2：いまの対応点（番号 4）と同じ位置です');
      await expect(page.getByTestId('gcp-csv-skipped')).toContainText('行 4：いまの対応点（番号 6）と同じ位置です');
      await shot(page, 'dialog-same-position');
      // 置き換えるときは、いまの対応点が消えるので重ならない（重なりの欄も消える）
      await page.getByTestId('gcp-csv-mode-replace').check();
      await expect(page.getByTestId('gcp-csv-overlap')).toHaveCount(0);
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('3 点をインポートできます');
      await page.getByTestId('gcp-csv-mode-add').check();
      await expect(page.getByTestId('gcp-csv-submit')).toBeDisabled();
      // 「同じ位置の行は飛ばす」を外すと、重なる行も取り込める
      await page.getByTestId('gcp-csv-skip-same').uncheck();
      await expect(page.getByTestId('gcp-csv-submit')).toHaveText('対応点 3 点をインポート');
      // 取り消すと、何も変わらない
      await page.getByTestId('gcp-csv-cancel').click();
      expect(await gcps(page)).toHaveLength(g0.length + 3);
      // 飛ばした結果、増えなかったことを、もう一度取り込んで確かめる（外さないまま取り込もうとしても進めない）
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-submit')).toBeDisabled();
      await page.getByTestId('gcp-csv-cancel').click();
      expect(await gcps(page)).toHaveLength(g0.length + 3);

      // ファイルの中で同じ位置が重なる行: 先にある行を残し、後ろの行を飛ばす
      await stubPick(app, dir, 'dup-in-file.csv', ['pixel_x,pixel_y,lng,lat', '200,100,139.72,35.62', '200,100,139.73,35.63', '250,120,139.74,35.64', '250.2,120.1,139.74,35.64'].join('\n'));
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-overlap-counts')).toContainText('ファイルの中で同じ位置が重なる行: 2');
      await expect(page.getByTestId('gcp-csv-overlap-counts')).not.toContainText('いまの対応点と同じ位置の行');
      await expect(page.getByTestId('gcp-csv-submit')).toHaveText('対応点 2 点をインポート');
      await expect(page.getByTestId('gcp-csv-skipped')).toContainText('行 3：行 2 と同じ位置です');
      await expect(page.getByTestId('gcp-csv-skipped')).toContainText('行 5：行 4 と同じ位置です');
      await page.getByTestId('gcp-csv-submit').click();
      expect(await gcps(page)).toHaveLength(g0.length + 3 + 2);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('取り込んだ後: 知らせは 2 行に畳まれ、両方の地図が取り込んだ点の範囲へ寄る（元に戻しても視点は戻らない）', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-fit-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      await resize(app, 1000, 640);
      await settle(page);
      const mapHeight = async () => (await page.locator('#illstMap').boundingBox())!.height;
      const heightBefore = await mapHeight();
      // 紙の 4 隅と中央（画像の 400×300 の内側）。地理は、この地図の範囲の内側
      const pixels: Array<[number, number]> = [[60, 60], [340, 60], [340, 260], [60, 260], [200, 150]];
      const lonLat = (x: number, y: number): [number, number] => {
        const mx = 15551351.4 + (x / 400) * (15562483.3 - 15551351.4);
        const my = 4249117.8 + ((300 - y) / 300) * (4259837.2 - 4249117.8);
        return [mx * 180 / 20037508.342789244, (Math.atan(Math.sinh(my / 6378137)) * 180) / Math.PI];
      };
      const rows = ['pixel_x,pixel_y,lng,lat', ...pixels.map(([x, y]) => `${x},${y},${lonLat(x, y).join(',')}`), '10,abc,139.7,35.6', '11,12,139.7', '9999,10,139.7,35.6'];
      await stubPick(app, dir, 'spread.csv', rows.join('\n'));
      await startImport(page);
      await page.getByTestId('gcp-csv-submit').click();
      await expect(notice(page)).toContainText('対応点 5 点をインポートしました（番号 4–8）');
      // 知らせは成功の 1 行と、飛ばした行の 1 行だけ。地図の高さは、取り込む前の 7 割以上残る
      await expect(notice(page).locator('li')).toHaveCount(2);
      await expect.poll(mapHeight, { timeout: 10_000 }).toBeGreaterThan(heightBefore * 0.7);
      // 両方の地図が、取り込んだ点の範囲へ寄る（範囲が見え、遠くから眺めているだけではない）
      const fit = async () => page.evaluate(({ pixels: pts, lngLats }) => {
        const info = (window as any).testDebug;
        const illst = info.illstMapInfo();
        const merc = info.mercMapInfo();
        const sys = pts.map(([x, y]: number[]) => illst.source.xy2SysCoord([x, y]));
        const mercPts = lngLats.map(([lng, lat]: number[]) => [lng * 20037508.342789244 / 180, Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 6378137]);
        const extentOf = (points: number[][]) => [Math.min(...points.map((p) => p[0])), Math.min(...points.map((p) => p[1])), Math.max(...points.map((p) => p[0])), Math.max(...points.map((p) => p[1]))];
        const view = (map: any) => map.getView().calculateExtent(map.getSize());
        const inside = (outer: number[], inner: number[]) => outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];
        const width = (e: number[]) => e[2] - e[0];
        const ie = extentOf(sys);
        const me = extentOf(mercPts);
        const iv = view(illst.map);
        const mv = view(merc.map);
        const height = (e: number[]) => e[3] - e[1];
        // 縦長・横長の枠では、どちらか一方の向きがちょうど詰まる。詰まる向きの、見えている範囲 ÷ 点の範囲
        const tight = (v: number[], e: number[]) => Math.min(width(v) / width(e), height(v) / height(e));
        return { illstInside: inside(iv, ie), mercInside: inside(mv, me), illstRatio: tight(iv, ie), mercRatio: tight(mv, me) };
      }, { pixels, lngLats: pixels.map(([x, y]) => lonLat(x, y)) });
      await expect.poll(async () => { const r = await fit(); return r.illstInside && r.mercInside; }, { timeout: 10_000 }).toBe(true);
      const settled = await fit();
      expect(settled.illstRatio).toBeLessThan(3);
      expect(settled.mercRatio).toBeLessThan(3);
      await shot(page, 'imported-fit');

      // 飛ばした行は、「飛ばした行を見る」で開く
      await expect(notice(page)).not.toContainText('行 2');
      const heightFolded = await mapHeight();
      await notice(page).getByRole('button', { name: '飛ばした行を見る' }).click();
      await expect(notice(page)).toContainText('紙の座標が画像の外です');
      // 一覧は帯の下に重なるだけで、地図の高さは変わらない
      await settle(page);
      expect(await mapHeight()).toBe(heightFolded);
      // 元に戻すと対応点は戻り、知らせは消える。視点は戻さない
      const before = await page.evaluate(() => (window as any).testDebug.illstMapInfo().map.getView().getCenter());
      await key(page, 'z');
      expect(await gcps(page)).toHaveLength(3);
      await expect(notice(page)).toHaveCount(0);
      await settle(page);
      const after = await page.evaluate(() => (window as any).testDebug.illstMapInfo().map.getView().getCenter());
      expect(Math.abs(after[0] - before[0]) + Math.abs(after[1] - before[1])).toBeLessThan(1e-6 + Math.abs(before[0]) * 1e-9);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('最小の窓（1000×640）で、重なる行・飛ばす行・いまの対応点があっても、主な操作が送らずに見える。飛ばす行の例も見本に出る', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-min-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      await resize(app, 1000, 640);
      await settle(page);
      // 先に 3 点を取り込んでおき、その 3 点に重なる行と、飛ばす行（見本の先頭の外）を含む CSV を開く
      await stubPick(app, dir, 'first.csv', BASE_CSV);
      await startImport(page);
      await page.getByTestId('gcp-csv-submit').click();
      const rows = ['pixel_x,pixel_y,lng,lat,name,memo,extra1,extra2,extra3'];
      for (let i = 0; i < 12; i += 1) rows.push(`${20 + i * 8},${30 + i * 5},${139.72 + i * 0.001},${35.62 + i * 0.001},点${i + 1},メモ,a,b,c`);
      rows.push('100,200,139.70,35.60,重なる行,,,,', '9999,200,139.7,35.6,画像の外,,,,', '100,abc,139.7,35.6,壊れた行,,,,');
      await stubPick(app, dir, 'second.csv', rows.join('\n'));
      await startImport(page);
      await settle(page);
      await shot(page, 'dialog-min-1000');
      const viewport = page.viewportSize() ?? { width: 1000, height: 640 };
      const body = await page.locator('[data-testid="gcp-csv-dialog"] .modal-body').boundingBox();
      for (const id of ['gcp-csv-skip-same', 'gcp-csv-mode-add', 'gcp-csv-crs-other', 'gcp-csv-submit', 'gcp-csv-see-reasons']) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box, id).not.toBeNull();
        expect(box!.y + box!.height, id).toBeLessThanOrEqual(viewport.height);
        if (!['gcp-csv-submit', 'gcp-csv-see-reasons'].includes(id)) expect(box!.y + box!.height, id).toBeLessThanOrEqual(body!.y + body!.height);
      }
      // 対応付けた 4 列は、横に送らなくても見本に出る
      const table = page.getByTestId('gcp-csv-preview');
      expect(await table.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      const tableBox = (await table.boundingBox())!;
      for (const column of ['1', '2', '3', '4']) {
        const th = await page.locator(`[data-testid="gcp-csv-preview"] thead [data-role-column="${column}"]`).boundingBox();
        expect(th!.x + th!.width).toBeLessThanOrEqual(tableBox.x + tableBox.width + 1);
      }
      // 飛ばす行は、見本の先頭の外にあっても例として出る。印と理由が付く
      await expect(page.getByText('インポートできない行の例')).toBeVisible();
      await expect(page.locator('[data-skipped-row]')).toHaveCount(3); // 先頭の 5 行の外にある、重なる行・画像の外・壊れた行が例として出る
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('文字コードを画面で選び直せる。読めない文字コードは選べず、理由を出す', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-recode-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      // UTF-8 の「東京駅」を含む CSV
      await stubPick(app, dir, 'utf8.csv', ['pixel_x,pixel_y,lng,lat,name', '100,200,139.70,35.60,東京駅', '300,100,139.75,35.65,上野駅'].join('\n'));
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-encoding')).toHaveValue('utf-8');
      await expect(page.getByTestId('gcp-csv-preview')).toContainText('東京駅');
      // Shift_JIS として読み直すと、本文が変わる（読めなければ理由が出て、元のまま）
      await page.getByTestId('gcp-csv-encoding').selectOption('shift_jis');
      const unreadable = await page.getByTestId('gcp-csv-encoding-unreadable').count();
      if (unreadable > 0) {
        await expect(page.getByTestId('gcp-csv-encoding')).toHaveValue('utf-8');
        await expect(page.getByTestId('gcp-csv-preview')).toContainText('東京駅');
      } else {
        await expect(page.getByTestId('gcp-csv-encoding')).toHaveValue('shift_jis');
        await expect(page.getByTestId('gcp-csv-preview')).not.toContainText('東京駅');
        await page.getByTestId('gcp-csv-encoding').selectOption('utf-8');
        await expect(page.getByTestId('gcp-csv-preview')).toContainText('東京駅');
      }
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('2 点をインポートできます');
      await page.getByTestId('gcp-csv-cancel').click();

      // Shift_JIS のファイルを UTF-8 として読むことはできない（理由を出して、選び直しを断る）
      const head = Buffer.from('89e6919c580989e6919c59098c6f93780988dc93780996bc914f0a', 'hex'); // 画像X画像Y経度緯度名前（Shift_JIS・タブ区切り）
      const TAB = String.fromCharCode(9);
      await stubPick(app, dir, 'sjis.txt', Buffer.concat([head, Buffer.from(['100', '200', '139.70', '35.60'].join(TAB) + TAB), Buffer.from('938c8b9e89770a', 'hex')]));
      await startImport(page);
      await expect(page.getByTestId('gcp-csv-encoding')).toHaveValue('shift_jis');
      await page.getByTestId('gcp-csv-encoding').selectOption('utf-8');
      await expect(page.getByTestId('gcp-csv-encoding-unreadable')).toContainText('この文字コードでは読めません');
      // 選択欄は、読めている文字コードのまま（見本も変わらない）
      await expect(page.getByTestId('gcp-csv-encoding')).toHaveValue('shift_jis');
      await expect(page.getByTestId('gcp-csv-preview')).toContainText('東京駅');
      await shot(page, 'dialog-encoding-unreadable');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('座標系の「その他」: 名前に番号か PROJ 文字列と書き、入力例と使える番号の一覧（ⓘ）が出る。EPSG:6674 の行を読める', async () => {
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-epsg-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      await stubPick(app, dir, 'plane.csv', ['pixel_x,pixel_y,x,y', '100,200,-8000,-9000', '300,100,-7000,-8000'].join('\n'));
      await startImport(page);
      await expect(page.getByText('その他（EPSG の番号か PROJ 文字列）')).toBeVisible();
      await page.getByTestId('gcp-csv-crs-other').check();
      await expect(page.getByTestId('gcp-csv-proj-text')).toHaveAttribute('placeholder', 'EPSG:6674');
      // 使える番号の一覧は、取り込みが受ける番号の表から作られる
      const help = page.getByTestId('gcp-csv-crs-other-help');
      await help.focus();
      await expect(page.locator('.popover')).toContainText('4326, 4269, 3857, 900913, 3785, 4612, 6668');
      await expect(page.locator('.popover')).toContainText('2443–2461, 6669–6687');
      await page.getByTestId('gcp-csv-proj-text').fill('EPSG:9999');
      await expect(page.getByTestId('gcp-csv-proj-invalid')).toContainText('この EPSG の番号は使えません。使える番号: 4326, 4269, 3857, 900913, 3785, 4612, 6668、平面直角座標系 2443–2461, 6669–6687');
      await page.getByTestId('gcp-csv-proj-text').fill('EPSG:6674');
      await expect(page.getByTestId('gcp-csv-proj-invalid')).toHaveCount(0);
      await expect(page.getByTestId('gcp-csv-summary')).toContainText('2 点をインポートできます');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('画面の写真（1280×800・390×844）: 確認の画面の操作が画面の中にある', async () => {
    test.skip(!SHOTS, 'GCP_CSV_SHOTS が無いときは写真を撮らない');
    test.setTimeout(300_000);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-shot-'));
    const { app, page } = await launch(await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-csv-root-')));
    try {
      const { uid } = await seedMap(page);
      await openMap(page, uid);
      const rows = ['pixel_x,pixel_y,lng,lat,name,note'];
      for (let i = 0; i < 40; i += 1) rows.push(`${20 + i * 8},${30 + i * 5},${139.70 + i * 0.001},${35.60 + i * 0.001},点${i + 1},${i % 7 === 3 ? '' : 'メモ'}`);
      rows.splice(5, 0, '100,abc,139.7,35.6,壊れた行,', '130,200,139.7', '9999,200,139.7,35.6,画像の外,');
      await stubPick(app, dir, 'many-points.csv', rows.join('\n'));
      for (const [w, h] of [[1280, 800], [390, 844]] as const) {
        await resize(app, w, h);
        await settle(page);
        await page.getByTestId('map-function-select').selectOption('csv');
        await shot(page, `entry-${w}`);
        await page.getByTestId('map-edit-gcp-csv-pick').click();
        await expect(page.getByTestId('gcp-csv-dialog')).toBeVisible({ timeout: 20000 });
        await settle(page);
        await shot(page, `dialog-${w}`);
        const submit = await page.getByTestId('gcp-csv-submit').boundingBox();
        expect(submit && submit.y + submit.height <= h).toBe(true);
        await page.getByTestId('gcp-csv-cancel').click();
      }
    } finally {
      await quitElectronApplication(app);
    }
  });
});
