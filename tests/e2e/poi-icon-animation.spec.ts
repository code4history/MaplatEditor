// POI のピンの動き（iconAnimation）の欄の試験。
// 実際に欄を操作して、保存した値と書き出した中身を読む。
//
//  1. POI 1 件の欄: 既定は「レイヤの設定に従う」。種類を選ぶ・色・いつ動かすかを変えると、そのたびに 1 回の変更になり、
//     Undo 1 回で 1 つ戻る。保存すると iconAnimation が書かれる
//  2. コマ送り: 画像の大きさから初めの値を出す・合わないときは理由と直し方を出す・画像が無いと選べない
//  3. 編集できない値（知らない type）は触らなければそのまま保存される
//  4. レイヤの欄には「従う」が無い。レイヤの値は 1 件の欄の「いまは〇〇」に出る
//  5. 書き出し: GeoJSON に feature とレイヤの値が載る・CSV は落ちる項目として数える
//  6. アプリの書き出し: 参照要素に手で書いた iconAnimation の上書きが消えずに届く
//
// 画面の写真: ICON_ANIM_SHOT_DIR を指定すると、そこへ 3 つの大きさ・2 つの言語で撮る。
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { takeScreenshot } from './helpers/screenshot';

const projectRoot = path.resolve(import.meta.dirname, '../..');

// ---- 試験用の画像: 192 × 48 px の PNG（48 × 48 のコマが横に 4 つ）を data: URL にする ----
function crc32(buf: Buffer): number {
  let c: number;
  let crc = 0xffffffff;
  for (const byte of buf) {
    c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
function sheetDataUrl(width: number, height: number, frameWidth: number): string {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8 bit
  header[9] = 6; // RGBA
  const colors = [[220, 60, 60], [60, 160, 60], [60, 90, 220], [230, 180, 40]];
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 4);
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = colors[Math.floor(x / frameWidth) % colors.length];
      row.set([r, g, b, 255], 1 + x * 4);
    }
    rows.push(row);
  }
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}
const SHEET = sheetDataUrl(192, 48, 48);

async function launch(e2eRoot: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${e2eRoot}`],
    cwd: projectRoot,
    env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  return { app, page };
}

async function seedSource(page: Page, fc: unknown): Promise<string> {
  return page.evaluate(async (source) => {
    const slug = `icon-anim-${Date.now()}`;
    const created = await window.poiSources.createLocal({ slug, title: { ja: 'ピンの動き' }, lang: 'ja' });
    if (!created || created.result !== 'Success') throw new Error(`createLocal: ${JSON.stringify(created)}`);
    const saved = await window.poiSources.save(created.uid, { slug, title: { ja: 'ピンの動き' }, fc: source });
    if (!saved || saved.result !== 'Success') throw new Error(`save: ${JSON.stringify(saved)}`);
    return created.uid as string;
  }, fc);
}

async function openSource(page: Page, uid: string): Promise<void> {
  await page.evaluate((hash) => { location.hash = hash; }, `#/poisources/${uid}`);
  await expect(page.locator('.poi-side-pane')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('.poi-feature-row').first()).toBeVisible({ timeout: 20000 });
}

async function savedFc(page: Page, uid: string): Promise<any> {
  const detail = await page.evaluate((id) => window.poiSources.get(id), uid);
  return (detail as any).fc;
}

async function save(page: Page): Promise<void> {
  await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 20000 });
  await page.getByTestId('editor-save').click();
  await expect(page.getByTestId('editor-save-state')).toHaveText(/保存済み|saved/i, { timeout: 60000 });
}

const featureField = (page: Page) => page.getByTestId('icon-animation-feature');
const layerField = (page: Page) => page.getByTestId('icon-animation-layer');
const option = (field: ReturnType<typeof featureField>, kind: string) => field.getByTestId(`icon-animation-option-${kind}`).locator('input');

function point(n: number) {
  return { type: 'Point', coordinates: [139.76 + n / 100, 35.68] };
}

async function resizeWindow(app: ElectronApplication, width: number, height: number): Promise<void> {
  await evalMain(app, ({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setMinimumSize(300, 300);
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

test.describe('POI のピンの動き', () => {
  test('1 件の欄・コマ送り・編集できない値・レイヤの欄・Undo・保存', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-icon-anim-'));
    const shotDir = process.env.ICON_ANIM_SHOT_DIR;
    const { app, page } = await launch(e2eRoot);
    try {
      const uid = await seedSource(page, {
        type: 'FeatureCollection',
        properties: { icon: SHEET },
        features: [
          { type: 'Feature', id: 'p1', geometry: point(1), properties: { name: { ja: '受付' } } },
          { type: 'Feature', id: 'p2', geometry: point(2), properties: { name: { ja: '手書きの値' }, iconAnimation: 'spin' } },
          { type: 'Feature', id: 'p3', geometry: point(3), properties: { name: { ja: '休止中' }, iconAnimation: false } },
          { type: 'Feature', id: 'p4', geometry: point(4), properties: { name: { ja: '輪の色つき' }, iconAnimation: { type: 'ripple', color: '#c0392b' } } },
        ],
      });
      await openSource(page, uid);
      const rows = page.locator('.poi-feature-row');
      await rows.nth(0).click();

      // ---- 既定: 「レイヤの設定に従う（いまは動かさない）」 ----
      const field = featureField(page);
      await expect(field).toBeVisible();
      await expect(option(field, 'inherit')).toBeChecked();
      await expect(field.getByTestId('icon-animation-option-inherit')).toContainText('レイヤの設定に従う（いまは動かさない）');
      // 詳しい欄は、種類を選ぶまで出ない
      await expect(field.locator('[data-testid^="icon-animation-detail-"]')).toHaveCount(0);

      // ---- 輪が広がる → 詳しい欄（いつ動かすか・輪の色）が出る ----
      await field.getByTestId('icon-animation-option-ripple').click();
      await expect(option(field, 'ripple')).toBeChecked();
      await expect(field.getByTestId('icon-animation-detail-ripple')).toBeVisible();
      await expect(field.getByTestId('icon-animation-width')).toHaveCount(0);
      await expect(field.getByTestId('icon-animation-preview')).toBeVisible();
      await save(page);
      expect((await savedFc(page, uid)).features[0].properties.iconAnimation).toBe('ripple');

      // ---- いつ動かすか・色: 1 つ変えるたびに 1 回の変更。Undo 1 回で 1 つ戻る ----
      await field.getByTestId('icon-animation-when').selectOption('selected');
      await field.getByTestId('icon-animation-color').fill('#c0392b');
      await save(page);
      expect((await savedFc(page, uid)).features[0].properties.iconAnimation)
        .toEqual({ type: 'ripple', when: 'selected', color: '#c0392b' });
      await page.locator('[data-editor-action="undo"]').click();
      await expect(field.getByTestId('icon-animation-color-reset')).toBeDisabled(); // 色だけ戻った
      await expect(field.getByTestId('icon-animation-when')).toHaveValue('selected'); // いつ動かすかは残る
      await page.locator('[data-editor-action="undo"]').click();
      await expect(field.getByTestId('icon-animation-when')).toHaveValue('always');
      await page.locator('[data-editor-action="redo"]').click();
      await page.locator('[data-editor-action="redo"]').click();
      await expect(field.getByTestId('icon-animation-color-reset')).toBeEnabled();

      // ---- 動かさない（false）と「従う」（キーなし）は別の値 ----
      await field.getByTestId('icon-animation-option-off').click();
      await save(page);
      expect((await savedFc(page, uid)).features[0].properties.iconAnimation).toBe(false);
      await field.getByTestId('icon-animation-option-inherit').click();
      await save(page);
      expect('iconAnimation' in (await savedFc(page, uid)).features[0].properties).toBe(false);

      // ---- コマ送り: 画像（192 × 48 px）の大きさから初めの値を出す ----
      await field.getByTestId('icon-animation-option-sprite').click();
      await expect(option(field, 'sprite')).toBeChecked();
      await expect(field.getByTestId('icon-animation-width')).toHaveValue('48');
      await expect(field.getByTestId('icon-animation-height')).toHaveValue('48');
      await expect(field.getByTestId('icon-animation-frames')).toHaveValue('4');
      await expect(field.getByTestId('icon-animation-sprite-check')).toContainText('合っています');
      await save(page);
      expect((await savedFc(page, uid)).features[0].properties.iconAnimation)
        .toEqual({ type: 'sprite', width: 48, height: 48, frames: 4 });

      // 合わないとき: 理由と直し方（何 px × 何 px なら合うか）をその欄に出す。それでも値は書く
      await field.getByTestId('icon-animation-width').fill('40');
      await field.getByTestId('icon-animation-width').press('Tab');
      const check = field.getByTestId('icon-animation-sprite-check');
      await expect(check).toContainText('192 × 48 px');
      await expect(check).toContainText('160 × 48 px');
      await expect(check).toContainText('48 × 48 px にすると合います');
      await field.getByTestId('icon-animation-fit').click();
      await expect(field.getByTestId('icon-animation-width')).toHaveValue('48');
      await expect(check).toContainText('合っています');

      // 入力の誤り: 範囲外は理由を出し、値は変えない
      await field.getByTestId('icon-animation-frames').fill('1001');
      await field.getByTestId('icon-animation-frames').press('Tab');
      await expect(field.getByTestId('icon-animation-frames')).toHaveAttribute('aria-invalid', 'true');
      await expect(field.getByText('1〜1000 の整数で入力してください。')).toBeVisible();
      await field.getByTestId('icon-animation-frames').fill('4');
      await field.getByTestId('icon-animation-frames').press('Tab');
      await expect(field.getByTestId('icon-animation-frames')).not.toHaveAttribute('aria-invalid', 'true');

      // 速さ・1 行の数・選んだときだけ
      await field.getByTestId('icon-animation-fps').fill('12');
      await field.getByTestId('icon-animation-fps').press('Tab');
      await field.getByTestId('icon-animation-when').selectOption('selected');
      await save(page);
      expect((await savedFc(page, uid)).features[0].properties.iconAnimation)
        .toEqual({ type: 'sprite', width: 48, height: 48, frames: 4, fps: 12, when: 'selected' });

      // ---- 編集できない値（知らない type）は触らなければそのまま保存される ----
      await rows.nth(1).click();
      await expect(featureField(page).getByTestId('icon-animation-foreign')).toContainText('このエディタで編集できない値');
      await expect(featureField(page).getByTestId('icon-animation-foreign')).toContainText('"spin"');
      await expect(featureField(page).locator('input[type="radio"]:checked')).toHaveCount(0);
      // p3（false）・p4（輪の色つき）を開いても値は変わらない
      await rows.nth(2).click();
      await expect(option(featureField(page), 'off')).toBeChecked();
      await rows.nth(3).click();
      await expect(option(featureField(page), 'ripple')).toBeChecked();
      await expect(featureField(page).getByTestId('icon-animation-color')).toHaveValue('#c0392b');
      const afterOpening = (await savedFc(page, uid)).features.map((f: any) => f.properties.iconAnimation);
      expect(afterOpening).toEqual([{ type: 'sprite', width: 48, height: 48, frames: 4, fps: 12, when: 'selected' }, 'spin', false, { type: 'ripple', color: '#c0392b' }]);

      // ---- レイヤの欄: 「従う」が無い。選ぶと POI 1 件の欄の「いまは〇〇」に出る ----
      await rows.nth(0).click();
      // 最小の窓でも、レイヤの欄を開いたまま POI 1 件の欄を押せる（開いた欄が下の画面を押しつぶさない）
      await resizeWindow(app, 1000, 640);
      const layer = layerField(page);
      await layer.scrollIntoViewIfNeeded();
      // レイヤの欄は、値が無いあいだは閉じている。開いて選ぶ
      await expect(layer.getByTestId('icon-animation-summary')).toContainText('動かさない');
      // 閉じている間は、見えない見本のために時計を回さないよう、中身を作らない
      await expect(layer.locator('.icon-anim-preview')).toHaveCount(0);
      await layer.getByTestId('icon-animation-summary').click();
      await expect(layer.getByTestId('icon-animation-option-inherit')).toHaveCount(0);
      await expect(option(layer, 'off')).toBeChecked();
      await layer.getByTestId('icon-animation-option-pulse').click();
      await save(page);
      expect((await savedFc(page, uid)).iconAnimation).toBe('pulse'); // レイヤの値は FC の layer metadata
      await expect(layer.getByTestId('icon-animation-option-pulse')).toBeVisible(); // 開いたまま
      if (shotDir) { await mkdir(shotDir, { recursive: true }); await takeScreenshot(page, path.join(shotDir, 'poi-layer-open-1000x640-ja.png')); }
      await featureField(page).getByTestId('icon-animation-option-inherit').click();
      await expect(featureField(page).getByTestId('icon-animation-option-inherit')).toContainText('レイヤの設定に従う（いまは脈打つ）');
      await expect(layerField(page).getByTestId('icon-animation-summary')).toContainText('脈打つ');
      await save(page);

      // 写真（ICON_ANIM_SHOT_DIR があるときだけ）。ja と de・3 つの大きさ。コマ送りの合わない状態と、レイヤの欄を開いた状態を撮る
      if (shotDir) {
        await mkdir(shotDir, { recursive: true });
        for (const lang of ['ja', 'de']) {
          await resizeWindow(app, 1280, 800);
          await page.evaluate((l) => window.settings.set('lang', l), lang);
          await page.reload();
          await expect(page.locator('.poi-feature-row').first()).toBeVisible({ timeout: 20000 });
          await page.locator('.poi-feature-row').first().click();
          await expect(featureField(page)).toBeVisible();
          await featureField(page).getByTestId('icon-animation-option-sprite').click();
          await featureField(page).getByTestId('icon-animation-width').fill('40');
          await featureField(page).getByTestId('icon-animation-width').press('Tab');
          await expect(featureField(page).getByTestId('icon-animation-sprite-check')).toBeVisible();
          for (const [w, h] of [[1280, 800], [1000, 640], [390, 844]]) {
            await resizeWindow(app, w, h);
            await page.waitForTimeout(600);
            await takeScreenshot(page, path.join(shotDir, `poi-top-${w}x${h}-${lang}.png`));
            await featureField(page).evaluate((el) => el.scrollIntoView({ block: 'start' }));
            await takeScreenshot(page, path.join(shotDir, `poi-feature-field-${w}x${h}-${lang}.png`));
            await featureField(page).evaluate((el) => el.scrollIntoView({ block: 'end' }));
            await takeScreenshot(page, path.join(shotDir, `poi-feature-field-end-${w}x${h}-${lang}.png`));
          }
          // レイヤの欄を開いた状態（1280 × 800）
          await resizeWindow(app, 1280, 800);
          await page.waitForTimeout(400);
          await layerField(page).getByTestId('icon-animation-summary').click();
          await layerField(page).getByTestId('icon-animation-option-sprite').click();
          await page.waitForTimeout(1200); // 地図のピンが 1 コマ目へ描き直されるのを待つ
          await takeScreenshot(page, path.join(shotDir, `poi-layer-field-open-1280x800-${lang}.png`));
          await layerField(page).getByTestId('icon-animation-summary').click();
        }
        await resizeWindow(app, 1280, 800);
        await page.evaluate(() => window.settings.set('lang', 'ja'));
      }
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('画像が無いとコマ送りは選べず、理由を出す。画像が読めないときも同じ', async () => {
    test.setTimeout(180_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-icon-anim-noimg-'));
    const { app, page } = await launch(e2eRoot);
    try {
      const uid = await seedSource(page, {
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', id: 'p1', geometry: point(1), properties: { name: { ja: '画像なし' } } },
          { type: 'Feature', id: 'p2', geometry: point(2), properties: { name: { ja: '読めない画像' }, icon: 'data:image/png;base64,AAAA' } },
        ],
      });
      await openSource(page, uid);
      await page.locator('.poi-feature-row').nth(0).click();
      const field = featureField(page);
      await expect(option(field, 'sprite')).toBeDisabled();
      await expect(field.getByTestId('icon-animation-sprite-reason')).toContainText('フレーム送りには画像が要ります');
      // 動かすだけの種類は画像が無くても選べる
      await expect(option(field, 'bounce')).toBeEnabled();
      // レイヤの欄も同じ（開いて見る）
      await layerField(page).getByTestId('icon-animation-summary').click();
      await expect(option(layerField(page), 'sprite')).toBeDisabled();
      await expect(layerField(page).getByTestId('icon-animation-sprite-reason')).toContainText('レイヤ アイコン');

      await page.locator('.poi-feature-row').nth(1).click();
      await expect(option(featureField(page), 'sprite')).toBeDisabled();
      await expect(featureField(page).getByTestId('icon-animation-sprite-reason')).toContainText('読み込めない');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('書き出し: GeoJSON に feature とレイヤの値が載り、CSV は落ちる項目として数える', async () => {
    test.setTimeout(180_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-icon-anim-export-'));
    const outGeo = path.join(e2eRoot, 'out.geojson');
    const outCsv = path.join(e2eRoot, 'out.csv');
    const { app, page } = await launch(e2eRoot);
    try {
      const sprite = { type: 'sprite', width: 48, height: 48, frames: 4, fps: 12, when: 'selected' };
      const uid = await seedSource(page, {
        type: 'FeatureCollection',
        properties: { iconAnimation: 'pulse' },
        features: [
          { type: 'Feature', id: 'p1', geometry: point(1), properties: { name: { ja: '受付' }, iconAnimation: sprite } },
          { type: 'Feature', id: 'p2', geometry: point(2), properties: { name: { ja: '手書き' }, iconAnimation: 'spin' } },
          { type: 'Feature', id: 'p3', geometry: point(3), properties: { name: { ja: '止める' }, iconAnimation: false } },
        ],
      });
      await evalMain(app, ({ dialog }, paths) => {
        let n = 0;
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: paths[n++] ?? paths[paths.length - 1] })) as typeof dialog.showSaveDialog;
        dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
      }, [outGeo, outCsv]);
      const geo = await page.evaluate((id) => window.poiSources.exportFile(id, { includeImages: false }), uid);
      expect((geo as any).result).toBe('Success');
      const parsed = JSON.parse(await readFile(outGeo, 'utf8'));
      expect(parsed.properties.iconAnimation).toBe('pulse');
      expect(parsed.features.map((f: any) => f.properties.iconAnimation)).toEqual([sprite, 'spin', false]);

      const csv = await page.evaluate((id) => window.poiSources.exportTable(id, 'csv'), uid);
      expect((csv as any).result).toBe('Success');
      // 値を持つのは 3 件（コマ送り・手書き・false）。表には出ないので、落ちる項目として数える
      expect((csv as any).omitted.iconAnimation).toBe(3);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('アプリの書き出し: 参照要素へ手で書いた iconAnimation の上書きが消えずに届く', async () => {
    test.setTimeout(240_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-icon-anim-app-'));
    const zipPath = path.join(e2eRoot, 'app.zip');
    const { app, page } = await launch(e2eRoot);
    try {
      const poiUid = await seedSource(page, {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', id: 'p1', geometry: point(1), properties: { name: { ja: '受付' } } }],
      });
      await evalMain(app, ({ dialog }, zip) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: zip })) as typeof dialog.showSaveDialog;
        dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
      }, zipPath);
      const override = { type: 'ripple', color: '#c0392b', when: 'selected' };
      const exported = await page.evaluate(async ({ slug, poiUid, override }) => {
        const saved = await window.appedit.save({
          slug,
          document: {
            appID: slug, appName: { ja: 'ピンの動き' }, title: { ja: 'ピンの動き' }, description: {}, keywords: {}, siteUrl: '', lang: 'ja',
            sources: ['osm'],
            appSettings: { homeLng: 139.77, homeLat: 35.68, defaultZoom: 12 },
            pois: [{ poiUid, iconAnimation: override }],
            httpSettings: { pwaManifest: false }, manifestSettings: {},
          },
        });
        if (!saved || saved.result !== 'Success') throw new Error(`app: ${JSON.stringify(saved)}`);
        // 保存して読み直しても、手で書いた上書きは残る
        const loaded = await window.appedit.request(saved.uid);
        const document = (loaded as any).document ?? loaded;
        const exportedResult = await window.appedit.export(document);
        return { pois: document.pois, result: exportedResult?.result };
      }, { slug: `icon-anim-app-${Date.now()}`, poiUid, override });
      expect(exported.result).toBe('Success');
      expect(exported.pois[0].iconAnimation).toEqual(override);

      const zip = new AdmZip(zipPath);
      const names = zip.getEntries().map((entry) => entry.entryName);
      const appJson = names.find((name) => /^apps\/[^/]+\.json$/.test(name));
      expect(appJson, `app JSON が見つからない: ${names.join(', ')}`).toBeTruthy();
      const body = JSON.parse(zip.readAsText(appJson!));
      const wrapper = (Array.isArray(body.pois) ? body.pois : [body.pois]).find((entry: any) => entry && typeof entry === 'object' && 'iconAnimation' in entry);
      expect(wrapper?.iconAnimation).toEqual(override);
    } finally {
      await quitElectronApplication(app);
    }
  });
});
