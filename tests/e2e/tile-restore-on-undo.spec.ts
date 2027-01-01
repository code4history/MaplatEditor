// undo で地図タイルが元の地図へ戻らない不具合の回帰 E2E。
//
//   case 1: 既存地図 A に画像 B をアップロードした後、undo でタイル表示が A に戻り redo で B に戻る。
//        判定は DOM 目視ではなく illstMapInfo().source の実体（OL XYZ の urls）で行う。
//   case 2: タイル同一性キーが変わらない undo/redo（GCP 追加の undo）では exchangeTileSource() が
//        呼ばれない＝ tileSourceDebug().exchangeCount の増分が 0。
//        あわせて case 1 側でタイル切替時の増分が 1 であることを確認し、カウンタ自体が
//        動いていること（増分0が「カウンタが死んでいるだけ」ではないこと）を担保する。
//
// 【測定区間の注意】保存成功ハンドラ（`src/views/MapEdit.vue:189`）も exchangeTileSource() を
// 呼ぶため、case 2 の増分測定区間に保存操作を入れてはならない。case 2 のテストは保存を一切行わない。
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { stubMessageBoxAutoOk } from './helpers/mapPackage';

const projectRoot = path.resolve(import.meta.dirname, '../..');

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

async function openHash(page: Page, hash: string): Promise<void> {
  await page.evaluate((nextHash) => { location.hash = nextHash; }, hash);
  await page.waitForLoadState('domcontentloaded');
}

// ダイアログ差し替え（upload-tile-refresh・thumbnail-512 と同型のアップロードハーネス）
async function installDialogHarness(app: ElectronApplication, imagePath: string): Promise<void> {
  await evalMain(app, async ({ dialog }, selectedImage) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selectedImage] })) as typeof dialog.showOpenDialog;
  }, imagePath);
}

async function stubMessageBoxOk(app: ElectronApplication): Promise<void> {
  await evalMain(app, async ({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
}

// 実 imageCutter を走らせる画像アップロード操作（upload-tile-refresh の同名ヘルパと同型）
async function uploadImageViaUi(page: Page, app: ElectronApplication, imagePath: string): Promise<void> {
  await installDialogHarness(app, imagePath);
  await page.getByRole('button', { name: '地図画像をインポート' }).click();
  const okButton = page.getByRole('button', { name: 'OK' });
  await expect(okButton).toBeEnabled({ timeout: 60_000 });
  await okButton.click();
}

// ---- 診断口（testDebug）------------------------------------------------------

async function tileSourceDebug(page: Page): Promise<{ exchangeCount: number; key: string | null }> {
  return page.evaluate(() => (window as any).testDebug.tileSourceDebug());
}

// illstMapInfo().source の実体から現在のタイル URL テンプレートを取り出す。
// source は MaplatCore の HistMap_tin（ol/source/XYZ 派生）で、mapSourceFactory へ渡した
// options.url が UrlTile#setUrl 経由で urls[0] に入る（node_modules/ol/source/UrlTile.js:84）。
async function sourceTileUrl(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const source = (window as any).testDebug?.illstMapInfo?.().source;
    if (!source) return null;
    const urls = typeof source.getUrls === 'function' ? source.getUrls() : source.urls;
    return Array.isArray(urls) && urls.length > 0 ? urls[0] : null;
  });
}

// source オブジェクトそのものの同一性（再構築されたかどうか）を page 内の WeakMap で番号化する
async function sourceIdentity(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as any;
    const source = w.testDebug?.illstMapInfo?.().source;
    if (!source) return -1;
    if (!w.__hf2SourceIds) w.__hf2SourceIds = new WeakMap();
    if (!w.__hf2SourceIds.has(source)) {
      w.__hf2SourceIds.set(source, (w.__hf2SourceCounter = (w.__hf2SourceCounter || 0) + 1));
    }
    return w.__hf2SourceIds.get(source);
  });
}

async function mapUrl(page: Page): Promise<string | undefined> {
  return page.evaluate(() => (window as any).testDebug?.mapData?.value?.url_);
}

async function expectThumbnailColor(
  page: Page, width: 52 | 512, channel: 'red' | 'green' | 'blue',
): Promise<void> {
  let latest: unknown = null;
  try {
    await expect.poll(async () => {
      latest = await page.locator(`img[alt="${width}px"]`).evaluate((img: HTMLImageElement, expected) => {
        if (!img.complete || img.naturalWidth === 0) {
          return { match: false, src: img.src, width: img.naturalWidth };
        }
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.drawImage(img, img.naturalWidth / 2, img.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        const match = expected.channel === 'red' ? r > 200 && g < 80 && b < 80
          : expected.channel === 'green' ? g > 200 && r < 80 && b < 80
            : b > 200 && r < 80 && g < 80;
        return { match, src: img.src, width: img.naturalWidth, r, g, b };
      }, { width, channel });
      return (latest as { match: boolean }).match;
    }).toBe(true);
  } catch (error) {
    console.log('thumbnail color mismatch', width, channel, latest);
    throw error;
  }
}

async function expectThumbnailFileColor(
  page: Page, saveFolder: string, uid: string, width: 52 | 512, channel: 'red' | 'green' | 'blue',
): Promise<void> {
  const file = path.join(saveFolder, 'tmbs', width === 52 ? `${uid}.jpg` : `${uid}_512.webp`);
  const mime = width === 52 ? 'image/jpeg' : 'image/webp';
  let latest: unknown = null;
  try {
    await expect.poll(async () => {
      const bytes = await readFile(file).catch(() => null);
      if (!bytes) {
        latest = 'missing';
        return false;
      }
      latest = await page.evaluate(async (dataUrl) => {
        const img = new Image();
        const loaded = await new Promise<boolean>((resolve) => {
          img.onload = () => resolve(true);
          img.onerror = () => resolve(false);
          img.src = dataUrl;
        });
        if (!loaded || img.naturalWidth === 0) return { match: false };
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.drawImage(img, img.naturalWidth / 2, img.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        return { r, g, b };
      }, `data:${mime};base64,${bytes.toString('base64')}`);
      const color = latest as { r?: number; g?: number; b?: number };
      const { r = 0, g = 0, b = 0 } = color;
      return channel === 'red' ? r > 200 && g < 80 && b < 80
        : channel === 'green' ? g > 200 && r < 80 && b < 80
          : b > 200 && r < 80 && g < 80;
    }, { timeout: 30_000 }).toBe(true);
  } catch (error) {
    console.log('thumbnail file color mismatch', file, channel, latest);
    throw error;
  }
}

async function expectSavedThumbnails(
  page: Page, saveFolder: string, uid: string, channel: 'red' | 'green' | 'blue',
): Promise<void> {
  await expect(page.getByTestId('editor-save-state')).toHaveText('保存済み', { timeout: 30_000 });
  for (const width of [52, 512] as const) {
    await expectThumbnailFileColor(page, saveFolder, uid, width, channel);
    await expectThumbnailColor(page, width, channel);
  }
}

async function saveAndExpectThumbnails(
  page: Page, saveFolder: string, uid: string, channel: 'red' | 'green' | 'blue',
): Promise<void> {
  await page.getByTestId('editor-save').click();
  await expectSavedThumbnails(page, saveFolder, uid, channel);
  await waitHistoryQuiet(page);
}

async function historyDebug(page: Page): Promise<any> {
  return page.evaluate(() => (window as any).testDebug?.historyDebug?.() ?? null);
}

async function historyJournal(page: Page): Promise<any[]> {
  return page.evaluate(() => (window as any).testDebug?.historyJournal?.() ?? []);
}

/**
 * 履歴スタックが静止する（＝デバウンス中のスナップショットが出揃う）まで待つ。
 *
 * 固定スリープではなく「履歴長が quietMs の間変化しない」という状態条件で待つ。
 * これを挟まずに undo すると、直前の編集の push が未着地のまま pointer を動かすことになり、
 * 復元先が意図した状態と変わってしまう（map-poi-hide-override で同種の待ちを入れているのと同じ理由）。
 */
async function waitHistoryQuiet(page: Page, quietMs = 700, timeoutMs = 30_000): Promise<number> {
  const start = Date.now();
  let last = -1;
  let lastChangedAt = Date.now();
  for (;;) {
    const len = (await historyDebug(page))?.length ?? -1;
    if (len !== last) {
      last = len;
      lastChangedAt = Date.now();
    } else if (Date.now() - lastChangedAt >= quietMs) {
      return len;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(`履歴長が ${timeoutMs}ms 以内に静止しませんでした (last=${last})`);
    }
    await page.waitForTimeout(100);
  }
}

// MapEdit の onHistoryKeydown は isEditableElement（nativeTextUndo.ts）で INPUT/TEXTAREA 上の
// グローバル undo を抑止する。実利用者と同じくフォーカスを外してから押す（map-poi-hide-override と同型）
const UNDO_KEY = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
const REDO_KEY = process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z';

async function pressUndo(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press(UNDO_KEY);
}

async function pressRedo(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press(REDO_KEY);
}

// ---- seed --------------------------------------------------------------------

// 画像未アップロードの既存地図を IPC 直叩きで seed する（upload-tile-refresh の seedBareMap と同型）
async function seedBareMap(page: Page): Promise<{ uid: string; slug: string }> {
  return page.evaluate(async () => {
    const mapSlug = `hf2-existing-${Date.now()}`;
    const mapR = await window.mapedit.save({
      slug: mapSlug,
      mapObject: {
        mapID: mapSlug, title: { ja: 'hf2 existing map' },
        officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
        attr: { ja: 'attr' }, dataAttr: {}, description: {},
        license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
        imageExtension: 'jpg', width: 400, height: 300,
        gcps: [], edges: [], sub_maps: [], strictMode: 'strict', vertexMode: 'plain', status: 'New',
      },
      tins: [],
    });
    if (!mapR || mapR.result !== 'Success') throw new Error(JSON.stringify(mapR));
    return { uid: mapR.uid, slug: mapSlug };
  });
}

// GCP3点 + edge 1本 + compiled tin 付きの地図を seed する（edge-split の seedMapWithEdge と同型）。
// case 2 では保存を一切行わないため、タイルは data URL のままで足りる
async function seedMapWithEdge(page: Page): Promise<{ uid: string; slug: string }> {
  return page.evaluate(async () => {
    const slug = `hf2-gcp-${Date.now()}`;
    const toMerc = (x: number, y: number): number[] => [
      15551351.4 + (x / 400) * (15562483.3 - 15551351.4),
      4249117.8 + ((300 - y) / 300) * (4259837.2 - 4249117.8),
    ];
    const mapObject = {
      mapID: slug,
      title: { ja: 'hf2 GCP undo 用地図' },
      officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: 'hf2 attribution' }, dataAttr: {}, description: {},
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

// backend の load 経路は url_ を再導出するため seed 時の url_ は保持されない。
// GCP タブを使える状態にするため page 側で url_ を設定して loadMapTiles を起動する（edge-split と同型）
async function forceGcpsTabReady(page: Page): Promise<void> {
  // 初期化が終わる前に URL を注入すると、初回のタイル読み込みと試験の読み込みが重なる。
  await page.waitForFunction(() => {
    const debug = (window as any).testDebug;
    return Boolean(debug?.illstMapInfo().map && debug?.mercMapInfo().map);
  });
  await page.evaluate(() => {
    (window as any).testDebug.mapData.value.url_ =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
    // 試験が直接書いた url_ を 1 つの編集として履歴に積む（以降の undo はこの状態へ戻る）。参照の直接書き込みは履歴を導出しない
    (window as any).testDebug.documentEdited();
  });
  await page.evaluate(() => {
    const state: { promise: Promise<unknown>; done: boolean; error: string | null } = {
      promise: Promise.resolve(), done: false, error: null,
    };
    state.promise = Promise.resolve((window as any).testDebug.loadMapTiles());
    state.promise.then(
      () => { state.done = true; },
      (error) => { state.error = String(error); state.done = true; },
    );
    (window as any).__hf2LoadMapTiles = state;
  });
  await page.waitForFunction(() => (window as any).__hf2LoadMapTiles?.done, undefined, { timeout: 60_000 });
  const loadError = await page.evaluate(() => (window as any).__hf2LoadMapTiles.error as string | null);
  expect(loadError, 'loadMapTiles が成功すること').toBeNull();
  await page.evaluate(() => { delete (window as any).__hf2LoadMapTiles; });
  await page.waitForFunction(() => !!(window as any).testDebug.illstMapInfo().source, undefined, { timeout: 60000 });
}

// 窓が小さい環境（#123: GitHub runner の画面 1024x768 で content が 1024x645 に縮む）では
// 対象点が illst 地図の表示範囲の外に出て地図外の要素を右クリックしてしまうため、
// 先に対象点を地図の中心へ寄せて描画を同期させ、表示範囲内にあることを確かめてから座標を取る（edge-split と同型）
async function rightClickOnIllstMap(page: Page, xy: [number, number]): Promise<void> {
  const probe = await page.evaluate((target) => {
    const info = (window as any).testDebug.illstMapInfo();
    const coord = info.source.xy2SysCoord(target);
    info.map.getView().setCenter(coord);
    info.map.renderSync();
    const pixel = info.map.getPixelFromCoordinate(coord);
    const rect = document.getElementById('illstMap')!.getBoundingClientRect();
    return { pixel, size: info.map.getSize(), x: rect.left + pixel[0], y: rect.top + pixel[1] };
  }, xy);
  expect(probe.pixel[0]).toBeGreaterThanOrEqual(0);
  expect(probe.pixel[1]).toBeGreaterThanOrEqual(0);
  expect(probe.pixel[0]).toBeLessThan(probe.size[0]);
  expect(probe.pixel[1]).toBeLessThan(probe.size[1]);
  await page.mouse.click(probe.x, probe.y, { button: 'right' });
}

async function contextMenuTexts(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('.ol-ctx-menu-container li')).map((el) => (el as HTMLElement).innerText.trim()),
  );
}

async function gcpCount(page: Page): Promise<number> {
  return page.evaluate(() => (window as any).testDebug.gcps.value.length);
}

test.describe('undo/redo でのタイルソース復元', () => {
  test('画像差し替え後の undo でタイルソースが元の地図へ戻り、redo で新画像へ戻る（切替時の増分は 1）', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-hf2-tile-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await stubMessageBoxOk(app);
      const { uid } = await seedBareMap(page);

      const { Jimp } = await import('jimp');
      const imageA = path.join(e2eRoot, 'image-a.png');
      const imageB = path.join(e2eRoot, 'image-b.png');
      await new Jimp({ width: 400, height: 300, color: 0xff0000ff }).write(imageA);
      await new Jimp({ width: 500, height: 250, color: 0x00ff00ff }).write(imageB);

      await openHash(page, `#/mapedit?uid=${uid}`);
      await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 15_000 });

      // --- 地図 A を確定させる（画像 A をアップロードして保存し、恒久タイルにする）---
      //
      // 恒久パス判定は「`tiles/<uid>` を含むこと」で行ってはならない。既存地図の
      // アップロード staging は `draft-tiles/<uid>/…`で、これは `tiles/<uid>` を
      // 部分文字列として含むため、staging のまま条件が成立してしまう。
      // staging root を含まないことを直接見る（upload-tile-refresh と同じ判定）。
      const draftTileRoot = path.join(e2eRoot, 'draft-tiles');
      await uploadImageViaUi(page, app, imageA);
      const stagingUrlA = await mapUrl(page);
      expect(stagingUrlA, 'アップロード直後は staging パスを指すこと').toContain(draftTileRoot);
      await page.getByTestId('editor-save').click();
      await expect
        .poll(async () => await mapUrl(page), { timeout: 120_000 })
        .not.toContain(draftTileRoot);
      const saveFolder: string = await page.evaluate(() => window.settings.get('saveFolder'));
      expect((await mapUrl(page))!.replace(/\\/g, '/'), '保存後は恒久タイルパスを指すこと')
        .toContain(encodeURI(path.join(saveFolder, 'tiles', uid).replace(/\\/g, '/')));
      // 保存成功ハンドラ（MapEdit.vue:189）による恒久 URL へのソース差し替えが着地するまで待つ
      await expect
        .poll(async () => await sourceTileUrl(page), { timeout: 30_000 })
        .toBe(await mapUrl(page));

      const urlA = (await mapUrl(page))!;
      const sourceUrlA = await sourceTileUrl(page);
      const keyA = (await tileSourceDebug(page)).key;
      const identityA = await sourceIdentity(page);
      expect(sourceUrlA, 'A のタイル source URL が取得できること').toBeTruthy();
      await waitHistoryQuiet(page);

      // --- 画像 B へ差し替える（保存はしない）---
      await uploadImageViaUi(page, app, imageB);
      await expect.poll(async () => await mapUrl(page), { timeout: 60_000 }).not.toBe(urlA);
      await expect
        .poll(async () => await sourceTileUrl(page), { timeout: 30_000 })
        .toBe(await mapUrl(page));
      const urlB = (await mapUrl(page))!;
      const sourceUrlB = await sourceTileUrl(page);
      const keyB = (await tileSourceDebug(page)).key;
      expect(urlB, 'B の url_ が A と異なること').not.toBe(urlA);
      expect(keyB, 'B のタイル同一性キーが A と異なること').not.toBe(keyA);
      await waitHistoryQuiet(page);

      // --- case 1 前半: undo でタイルが A へ戻る ---
      const countBeforeUndo = (await tileSourceDebug(page)).exchangeCount;
      const historyBeforeUndo = await historyDebug(page);
      await pressUndo(page);
      try {
        await expect
          .poll(async () => await sourceTileUrl(page), { timeout: 30_000 })
          .toBe(sourceUrlA);
      } catch (e) {
        console.log('[tile-restore-on-undo] UNDO FAILED historyBeforeUndo=' + JSON.stringify(historyBeforeUndo));
        console.log('[tile-restore-on-undo] mapData.url_=' + (await mapUrl(page)));
        console.log('[tile-restore-on-undo] tileSourceDebug=' + JSON.stringify(await tileSourceDebug(page)));
        console.log('[tile-restore-on-undo] JOURNAL=' + JSON.stringify(await historyJournal(page)));
        throw e;
      }
      expect(await mapUrl(page), 'undo で url_ が A へ戻ること').toBe(urlA);
      expect((await tileSourceDebug(page)).key, 'undo 後の同一性キーが A のもの').toBe(keyA);
      const identityAfterUndo = await sourceIdentity(page);
      expect(identityAfterUndo, 'source は再構築された別インスタンスであること').not.toBe(identityA);
      // case 2 の裏面: タイル切替が起きる undo では exchangeCount がちょうど 1 増える
      const countAfterUndo = (await tileSourceDebug(page)).exchangeCount;
      expect(countAfterUndo - countBeforeUndo, 'タイル切替を伴う undo の exchangeCount 増分は 1').toBe(1);

      // --- case 1 後半: redo でタイルが B へ戻る ---
      await pressRedo(page);
      await expect
        .poll(async () => await sourceTileUrl(page), { timeout: 30_000 })
        .toBe(sourceUrlB);
      expect(await mapUrl(page), 'redo で url_ が B へ戻ること').toBe(urlB);
      expect((await tileSourceDebug(page)).key, 'redo 後の同一性キーが B のもの').toBe(keyB);
      const countAfterRedo = (await tileSourceDebug(page)).exchangeCount;
      expect(countAfterRedo - countAfterUndo, 'タイル切替を伴う redo の exchangeCount 増分は 1').toBe(1);

      console.log('  case 1 (tile restore on undo/redo): PASS');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('タイル同一性キーが変わらない undo/redo（GCP 追加）では exchangeTileSource が呼ばれない', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-hf2-gcp-'));
    const { app, page } = await launch(e2eRoot);
    try {
      // 地図は従来の方式で作ってある。移行すると履歴が 1 件増えるので、移行しない
      await stubMessageBoxAutoOk(app);
      const seeded = await seedMapWithEdge(page);
      await openHash(page, `#/mapedit?uid=${seeded.uid}`);
      await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60_000 });
      await forceGcpsTabReady(page);
      await page.getByTestId('map-tab-gcps').click();
      await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(async () => page.evaluate(() => (window as any).testDebug.edges.value.length), { timeout: 15_000 })
        .toBe(1);

      // GCP を実 UI 操作で1点追加する（対応線上に対応点を追加。edge-split の実績経路）
      await rightClickOnIllstMap(page, [200, 250]);
      await expect.poll(async () => (await contextMenuTexts(page)).join('|'), { timeout: 10_000 })
        .toContain('対応線上に対応点を追加');
      await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('.ol-ctx-menu-container li')) as HTMLElement[];
        items.find((el) => el.innerText.includes('対応線上に対応点を追加'))?.click();
      });
      await expect.poll(async () => await gcpCount(page), { timeout: 10_000 }).toBe(4);
      await waitHistoryQuiet(page);

      // 測定区間の開始。ここから redo 完了までの間に保存操作を一切挟まない
      // （保存成功ハンドラ MapEdit.vue:189 も exchangeTileSource を呼ぶため）
      const before = await tileSourceDebug(page);
      const keyBefore = before.key;
      expect(keyBefore, 'タイル同一性キーが確立していること').toBeTruthy();

      await pressUndo(page);
      await expect.poll(async () => await gcpCount(page), { timeout: 15_000 }).toBe(3);
      await expect
        .poll(async () => page.evaluate(() => (window as any).testDebug.edges.value.length), { timeout: 15_000 })
        .toBe(1);
      const afterUndo = await tileSourceDebug(page);
      expect(afterUndo.exchangeCount - before.exchangeCount, 'GCP undo で exchangeCount は増えない').toBe(0);
      expect(afterUndo.key, 'GCP undo でタイル同一性キーは変わらない').toBe(keyBefore);

      await pressRedo(page);
      await expect.poll(async () => await gcpCount(page), { timeout: 15_000 }).toBe(4);
      const afterRedo = await tileSourceDebug(page);
      expect(afterRedo.exchangeCount - before.exchangeCount, 'GCP redo でも exchangeCount は増えない').toBe(0);
      expect(afterRedo.key, 'GCP redo でもタイル同一性キーは変わらない').toBe(keyBefore);

      console.log('  case 2 (no rebuild without identity change): PASS');
    } finally {
      await quitElectronApplication(app);
    }
  });
});

test('画像を保存した直後に両サイズを表示し、差し替えの保存後も undo・redo で記録と実ファイルを戻す', async () => {
  test.setTimeout(300_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-saved-tiles-'));
  let { app, page } = await launch(root);
  try {
    await stubMessageBoxOk(app);
    const { uid } = await seedBareMap(page);
    const folder: string = await page.evaluate(() => window.settings.get('saveFolder'));
    const { Jimp } = await import('jimp');
    const a = path.join(root, 'a.png');
    const b = path.join(root, 'b.png');
    const custom = path.join(root, 'custom.png');
    await new Jimp({ width: 400, height: 300, color: 0xff0000ff }).write(a);
    await new Jimp({ width: 600, height: 450, color: 0x00ff00ff }).write(b);
    await new Jimp({ width: 800, height: 400, color: 0xff00ffff }).write(custom);
    await openHash(page, `#/mapedit?uid=${uid}`);
    await expect(page.getByTestId('map-title')).toBeVisible();
    const save = async (width: number, height: number) => {
      await page.getByTestId('editor-save').click();
      await expect(page.getByTestId('editor-save-state')).toHaveText('保存済み', { timeout: 30_000 });
      expect(await page.evaluate(id => window.mapedit.request(id), uid)).toMatchObject({ width, height });
      const tile = await readFile(path.join(folder, 'tiles', uid, '0', '0', '0.png'));
      const original = await readFile(path.join(folder, 'originals', uid + '.png'));
      const small = await readFile(path.join(folder, 'tmbs', uid + '.jpg'));
      const large = await readFile(path.join(folder, 'tmbs', uid + '_512.webp'));
      return { tile, original, small, large };
    };
    await uploadImageViaUi(page, app, a);
    const first = await save(400, 300);
    for (const size of [52, 512]) {
      const preview = page.locator(`img[alt="${size}px"]`);
      await expect.soft.poll(() => preview.evaluateAll(images =>
        images.some(img => (img as HTMLImageElement).naturalWidth > 0))).toBe(true);
    }
    await uploadImageViaUi(page, app, b);
    const second = await save(600, 450);
    expect(second.tile.equals(first.tile)).toBe(false);
    await installDialogHarness(app, custom);
    await page.getByTestId('thumbnail-replace-52').click();
    const third = await save(600, 450);
    expect(third.small.equals(second.small)).toBe(false);
    expect(third.large.equals(second.large)).toBe(true);
    const expectSmallPreview = async (bytes: Buffer) => {
      await expect(page.locator('img[alt="52px"]')).toHaveAttribute(
        'src', `data:image/jpeg;base64,${bytes.toString('base64')}`,
      );
    };
    await page.getByTestId('editor-undo').click();
    await expectSmallPreview(second.small);
    await page.getByTestId('editor-undo').click();
    await expectSmallPreview(first.small);
    const restored = await save(400, 300);
    expect(restored).toEqual(first);
    await expect(page.getByTestId('editor-redo')).toBeEnabled();
    await page.getByTestId('editor-redo').click();
    await expectSmallPreview(second.small);
    expect(await save(600, 450)).toEqual(second);
    await page.getByTestId('editor-redo').click();
    await expectSmallPreview(third.small);
    expect(await save(600, 450)).toEqual(third);
    expect(await readdir(path.join(folder, 'tiles'))).toEqual([uid]);
    expect(await readdir(path.join(root, 'draft-tiles'))).toHaveLength(1);
    await page.getByTestId('editor-undo').click();
    await page.getByTestId('editor-undo').click();
    await expect.poll(() => page.evaluate(async id => {
      const draft = await window.assetDrafts.get('map', id);
      return (draft?.payload as { mapData?: { width?: number } })?.mapData?.width;
    }, uid), { timeout: 15_000 }).toBe(400);
    await quitElectronApplication(app);
    ({ app, page } = await launch(root));
    await stubMessageBoxOk(app);
    await openHash(page, `#/mapedit?uid=${uid}`);
    await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 20_000 });
    expect(await save(400, 300)).toEqual(first);
    await openHash(page, '#/maplist');
    await expect.poll(() => readdir(path.join(root, 'draft-tiles'))).toEqual([]);
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('別ドライブで旧タイルを退避できなかった保存は、その段を履歴の起点にして警告する', async () => {
  test.skip(process.platform !== 'linux', '別ファイルシステムとして /dev/shm を使う');
  test.setTimeout(300_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-backup-failure-'));
  const shm = await mkdtemp('/dev/shm/maplat-backup-failure-');
  await mkdir(path.join(shm, 'save-folder'));
  await symlink(path.join(shm, 'save-folder'), path.join(root, 'save-folder'), 'dir');
  const { app, page } = await launch(root);
  const draftTiles = path.join(root, 'draft-tiles');
  try {
    await stubMessageBoxOk(app);
    const { uid } = await seedBareMap(page);
    const folder: string = await page.evaluate(() => window.settings.get('saveFolder'));
    const { Jimp } = await import('jimp');
    const a = path.join(root, 'a.png');
    const b = path.join(root, 'b.png');
    await new Jimp({ width: 400, height: 300, color: 0xff0000ff }).write(a);
    await new Jimp({ width: 600, height: 450, color: 0x00ff00ff }).write(b);
    await openHash(page, `#/mapedit?uid=${uid}`);
    await expect(page.getByTestId('map-title')).toBeVisible();
    const save = async (width: number, height: number) => {
      await page.getByTestId('editor-save').click();
      await expect(page.getByTestId('editor-save-state')).toHaveText('保存済み', { timeout: 30_000 });
      expect(await page.evaluate(id => window.mapedit.request(id), uid)).toMatchObject({ width, height });
      return {
        tile: await readFile(path.join(folder, 'tiles', uid, '0', '0', '0.png')),
        original: await readFile(path.join(folder, 'originals', uid + '.png')),
      };
    };

    await uploadImageViaUi(page, app, a);
    const first = await save(400, 300);
    await uploadImageViaUi(page, app, b);
    await chmod(draftTiles, 0o555);
    let second: { tile: Buffer; original: Buffer };
    try {
      second = await save(600, 450);
    } finally {
      await chmod(draftTiles, 0o755);
    }
    expect(second.tile.equals(first.tile)).toBe(false);
    expect(second.original.equals(first.original)).toBe(false);

    await pressUndo(page);
    await expect(page.getByTestId('editor-undo')).toBeDisabled();
    await expect(page.getByTestId('editor-redo')).toBeDisabled();
    expect(await page.evaluate(id => window.mapedit.request(id), uid)).toMatchObject({ width: 600, height: 450 });
    expect(await readFile(path.join(folder, 'tiles', uid, '0', '0', '0.png'))).toEqual(second.tile);
    expect(await readFile(path.join(folder, 'originals', uid + '.png'))).toEqual(second.original);
    await expect(page.getByTestId('operation-notice')).toHaveAttribute('data-diagnostic-severity', 'warning');
    await expect(page.getByTestId('operation-notice')).toContainText(
      '地図画像は保存しましたが、以前の画像を残せなかったため、今回の保存より前の状態には元に戻せません（やり直しもできません）。',
    );
  } finally {
    await chmod(draftTiles, 0o755).catch(() => undefined);
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
    await rm(shm, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('画面を開き直した後の画像保存では、両サムネイルが新しい画像の色で表示される', async () => {
  test.setTimeout(300_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-thumbnail-cache-'));
  const { app, page } = await launch(root);
  try {
    await stubMessageBoxOk(app);
    const { uid } = await seedBareMap(page);
    const { Jimp } = await import('jimp');
    const images = [
      ['a.png', 0xff0000ff, 'red'],
      ['b.png', 0x00ff00ff, 'green'],
      ['c.png', 0x0000ffff, 'blue'],
    ] as const;
    const paths = [] as string[];
    for (const [name, color] of images) {
      const file = path.join(root, name);
      await new Jimp({ width: 400, height: 300, color }).write(file);
      paths.push(file);
    }
    const open = async () => {
      await openHash(page, `#/mapedit?uid=${uid}`);
      await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 20_000 });
    };
    const save = async (index: number, channel: 'red' | 'green' | 'blue') => {
      await uploadImageViaUi(page, app, paths[index]);
      await page.getByTestId('editor-save').click();
      await expect(page.getByTestId('editor-save-state')).toHaveText('保存済み', { timeout: 30_000 });
      await expectThumbnailColor(page, 52, channel);
      await expectThumbnailColor(page, 512, channel);
    };
    await open();
    await save(0, 'red');
    await save(1, 'green');
    await openHash(page, '#/maplist');
    await open();
    await save(2, 'blue');
    await save(0, 'red');
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

async function makeThumbnailRegressionImages(root: string): Promise<{ a: string; b: string; c: string }> {
  const { Jimp } = await import('jimp');
  const a = path.join(root, 'regression-a.png');
  const b = path.join(root, 'regression-b.png');
  const c = path.join(root, 'regression-c.png');
  await new Jimp({ width: 400, height: 300, color: 0xff0000ff }).write(a);
  await new Jimp({ width: 600, height: 450, color: 0x00ff00ff }).write(b);
  await new Jimp({ width: 800, height: 400, color: 0x0000ffff }).write(c);
  return { a, b, c };
}

test('U1: undo した画像の段で別画像を保存し、その後の undo・redo でも両サムネイルが対応する', async () => {
  test.setTimeout(600_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-thumbnail-history-u1-'));
  const { app, page } = await launch(root);
  try {
    await stubMessageBoxOk(app);
    const { uid } = await seedBareMap(page);
    const saveFolder: string = await page.evaluate(() => window.settings.get('saveFolder'));
    const images = await makeThumbnailRegressionImages(root);
    await openHash(page, `#/mapedit?uid=${uid}`);
    await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 20_000 });

    await uploadImageViaUi(page, app, images.a);
    await saveAndExpectThumbnails(page, saveFolder, uid, 'red');
    await uploadImageViaUi(page, app, images.b);
    await saveAndExpectThumbnails(page, saveFolder, uid, 'green');

    await page.getByTestId('editor-undo').click();
    await waitHistoryQuiet(page);
    await expectThumbnailColor(page, 52, 'red');
    await expectThumbnailColor(page, 512, 'red');
    await uploadImageViaUi(page, app, images.c);
    await saveAndExpectThumbnails(page, saveFolder, uid, 'blue');

    await page.getByTestId('editor-undo').click();
    await waitHistoryQuiet(page);
    await expectThumbnailColor(page, 52, 'red');
    await expectThumbnailColor(page, 512, 'red');
    await saveAndExpectThumbnails(page, saveFolder, uid, 'red');

    await expect(page.getByTestId('editor-redo')).toBeEnabled();
    await page.getByTestId('editor-redo').click();
    await waitHistoryQuiet(page);
    await expectThumbnailColor(page, 52, 'blue');
    await expectThumbnailColor(page, 512, 'blue');
    await saveAndExpectThumbnails(page, saveFolder, uid, 'blue');
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('U3: undo・保存・redo した画像の段で別画像を保存すると両サムネイルが新しい画像になる', async () => {
  test.setTimeout(600_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-thumbnail-history-u3-'));
  const { app, page } = await launch(root);
  try {
    await stubMessageBoxOk(app);
    const { uid } = await seedBareMap(page);
    const saveFolder: string = await page.evaluate(() => window.settings.get('saveFolder'));
    const images = await makeThumbnailRegressionImages(root);
    await openHash(page, `#/mapedit?uid=${uid}`);
    await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 20_000 });

    await uploadImageViaUi(page, app, images.a);
    await saveAndExpectThumbnails(page, saveFolder, uid, 'red');
    await uploadImageViaUi(page, app, images.b);
    await saveAndExpectThumbnails(page, saveFolder, uid, 'green');

    await page.getByTestId('editor-undo').click();
    await waitHistoryQuiet(page);
    await saveAndExpectThumbnails(page, saveFolder, uid, 'red');
    await expect(page.getByTestId('editor-redo')).toBeEnabled();
    await page.getByTestId('editor-redo').click();
    await waitHistoryQuiet(page);
    await expectThumbnailColor(page, 52, 'green');
    await expectThumbnailColor(page, 512, 'green');

    await uploadImageViaUi(page, app, images.c);
    await saveAndExpectThumbnails(page, saveFolder, uid, 'blue');
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('復元した画像の下書きに別画像を登録して保存すると両サムネイルが新しい画像になる', async () => {
  test.setTimeout(600_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-thumbnail-history-draft-'));
  let { app, page } = await launch(root);
  try {
    await stubMessageBoxOk(app);
    const { uid } = await seedBareMap(page);
    const saveFolder: string = await page.evaluate(() => window.settings.get('saveFolder'));
    const images = await makeThumbnailRegressionImages(root);
    await openHash(page, `#/mapedit?uid=${uid}`);
    await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 20_000 });

    await uploadImageViaUi(page, app, images.a);
    await saveAndExpectThumbnails(page, saveFolder, uid, 'red');
    await uploadImageViaUi(page, app, images.b);
    await saveAndExpectThumbnails(page, saveFolder, uid, 'green');
    await page.getByTestId('editor-undo').click();
    await waitHistoryQuiet(page);
    await expectThumbnailColor(page, 52, 'red');
    await expectThumbnailColor(page, 512, 'red');
    await expect.poll(() => page.evaluate(async id => {
      const draft = await window.assetDrafts.get('map', id);
      return (draft?.payload as { mapData?: { width?: number } })?.mapData?.width;
    }, uid), { timeout: 15_000 }).toBe(400);

    await quitElectronApplication(app);
    ({ app, page } = await launch(root));
    await stubMessageBoxOk(app);
    await openHash(page, `#/mapedit?uid=${uid}`);
    await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('editor-save-state')).toHaveText('下書きから復元', { timeout: 20_000 });
    await expectThumbnailColor(page, 52, 'red');
    await expectThumbnailColor(page, 512, 'red');

    await uploadImageViaUi(page, app, images.c);
    await saveAndExpectThumbnails(page, saveFolder, uid, 'blue');
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
