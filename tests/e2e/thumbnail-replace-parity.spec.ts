// E2E: サムネイル置換を undo / redo と保存ゲートの管制下に置く（issue #83）。
//
//   E1 ベースマップ K1（thumbnail が tmbs/…）: 置換は確定待ち（ファイル不変）・
//      保存と undo が活性化・undo で 1 段戻り redo で戻る・保存でだけファイルが変わる
//   E2 ベースマップ K2（thumbnail がプリセット）: 指し先の移動と置換結果が同じ履歴 1 段。
//      undo で指し先もプレビューも戻る・redo で戻る・保存 → 再オープンで残る
//   E3 地図管理: E1 と同じ見え方（置換は確定待ち・保存と undo が活性化・保存で書き出す）
//   E4 規則 writeTarget() が null のときだけ disabled＋理由。thumbnail 空でも
//      slug があれば enabled
//   E5 保存で確定・undo 可能の注記が両画面に同一文言で出る
//   E6 K2（指し先がプリセット）で derive52 が checked かつ disabled
//
// 参照実装は tests/e2e/basemap-thumbnail-512.spec.ts（fixture 作成手順を踏襲する）。
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdtemp, mkdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
// 512px は webp。符号化/復号の唯一の実装（宛先拡張子で選ぶ）へ委譲する
import { writeImageByExt } from '../../electron/utils/thumbnail512Codec';
import { thumb512PathFor } from '../../src/utils/thumbnailPaths';
import { evalMain } from './helpers/evalMain';

const projectRoot = path.resolve(import.meta.dirname, '../..');

// 注記（editor_ui.thumbnail_pending_note / ja）。両画面で同一文言であることを E5 が assert する
const PENDING_NOTE_JA = '置換した画像は保存で確定します。保存後も「元に戻す」で置換前の画像に戻せます。';
// 規則 T3 の理由（mapedit.thumbnail_requires_save / ja）
const MAP_REQUIRES_SAVE_JA = '地図を保存するとサムネイルを置換できます。';
// 規則 T3 の理由（basemap.errors.id_required / ja。既存キーの再利用）
const BASEMAP_ID_REQUIRED_JA = 'スラッグ (ID) を入力してください。';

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

async function installDialogHarness(app: ElectronApplication, imagePath: string): Promise<void> {
  await evalMain(app, async ({ dialog }, selectedImage) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selectedImage] })) as typeof dialog.showOpenDialog;
  }, imagePath);
}

async function saveFolderOf(page: Page): Promise<string> {
  return page.evaluate(() => window.settings.get('saveFolder'));
}

// 地図の保存は最初に確認ダイアログを出す（BaseMapEdit には無い）。OK 扱いにする
async function stubMessageBoxOk(app: ElectronApplication): Promise<void> {
  await evalMain(app, async ({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
}

// 置換ソース画像（長辺 800 の緑）
async function makeSourceImage(dir: string, name: string): Promise<string> {
  const target = path.join(dir, name);
  const { Jimp } = await import('jimp');
  await new Jimp({ width: 800, height: 400, color: 0x00ff00ff }).write(target as `${string}.${string}`);
  return target;
}

// uid を指定して保存済みユーザーベースマップを作る（thumbnail は呼び出し元が決める）
async function seedSavedBaseMap(page: Page, thumbnailOf: (uid: string) => string): Promise<{ uid: string; slug: string }> {
  return page.evaluate(async (thumbTemplate) => {
    const uid = crypto.randomUUID();
    const slug = `fx-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`;
    const result = await window.baseMaps.saveUser({
      uid, slug, create: true,
      tms: {
        kind: 'tms', lang: 'ja',
        title: { ja: `${slug}` }, label: { ja: slug },
        attr: { ja: 'attr' }, dataAttr: {}, license: 'CC BY', dataLicense: 'ODbL',
        licenseNote: {}, dataLicenseNote: {},
        url: 'https://tiles.example.test/{z}/{x}/{y}.png',
        minZoom: 0, maxZoom: 18,
        thumbnail: thumbTemplate.replace('{uid}', uid),
        // 範囲属性は与えない（未指定は fromBaseMapCatalogItem が null へ正規化する）。
        // range-vocabulary-smoke の凍結契約は当該属性名の出現数を tests/ 込みで数えるため、
        // 本タスクの fixture が不要にその件数を動かさないようにしている（range-vocabulary-smoke の実装先例）。
        tileJsonSourceUrl: null, sourceMapUid: null,
      },
    } as any);
    if (!result || result.result !== 'Success') throw new Error(`base map seed failed: ${JSON.stringify(result)}`);
    return { uid, slug };
  }, thumbnailOf('{uid}'));
}

// saveFolder/tmbs/{key}.png と {key}_512.webp を直接配置する
async function placeThumbnails(saveFolder: string, key: string): Promise<void> {
  const tmbs = path.join(saveFolder, 'tmbs');
  await mkdir(tmbs, { recursive: true });
  const { Jimp } = await import('jimp');
  await new Jimp({ width: 52, height: 26, color: 0xff0000ff }).write(path.join(tmbs, `${key}.png`) as `${string}.${string}`);
  await writeImageByExt(new Jimp({ width: 512, height: 256, color: 0xff0000ff }), path.join(tmbs, `${key}_512.webp`));
}

const exists = (p: string) => stat(p).then(() => true).catch(() => false);

// 「サムネイル管理」カード（両画面とも card-header が同じ見出しを持つ）
const thumbnailCard = (page: Page) =>
  page.getByText('サムネイル管理').locator('xpath=ancestor::div[contains(@class,"card")][1]');

async function readBaseMapThumbnail(page: Page, uid: string): Promise<string> {
  return page.evaluate(async (targetUid) => {
    const rows = await window.baseMaps.list();
    const row = rows.find((r) => r.uid === targetUid);
    if (!row) throw new Error(`base map ${targetUid} not found`);
    return String(row.data?.thumbnail ?? '');
  }, uid);
}

// 保存後は data URL からファイルに切り替わり、同じ URL の旧画像も表示されないこと。
async function expectSavedPreview(page: Page, uid: string, ext: 'jpg' | 'png'): Promise<void> {
  await expect(page.getByTestId('editor-save-state')).toHaveText('保存済み', { timeout: 30_000 });
  const image = ext === 'jpg' ? page.locator('img[alt="52px"]') : page.locator('img.base-map-icon');
  await expect(image).toHaveAttribute('src', new RegExp(`${uid}\\.${ext}(?:\\?|$)`));
  await expectGreenPreview(image, 52);
}

async function expectGreenPreview(image: Locator, width: 52 | 512): Promise<void> {
  await expect.poll(() => image.evaluate((img: HTMLImageElement, size) => {
    if (!img.complete || img.naturalWidth !== size) return false;
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.drawImage(img, img.naturalWidth / 2, img.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return r < 10 && g > 245 && b < 10;
  }, width)).toBe(true);
}

// 地図側の fixture（tests/e2e/thumbnail-512.spec.ts と同型）
async function seedMap(page: Page): Promise<{ uid: string; slug: string }> {
  return page.evaluate(async () => {
    const mapSlug = `fx-map-${Date.now().toString(36)}`;
    const mapR = await window.mapedit.save({
      slug: mapSlug,
      mapObject: {
        mapID: mapSlug, title: { ja: 'map' },
        officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
        attr: { ja: 'attr' }, dataAttr: {}, description: {},
        license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
        imageExtension: 'jpg', width: 400, height: 300,
        gcps: [[[0, 0], [15550000, 4160000]], [[400, 0], [15560000, 4160000]], [[400, 300], [15560000, 4150000]]],
        edges: [], sub_maps: [], strictMode: 'strict', vertexMode: 'plain', status: 'New',
      },
      tins: [],
    } as any);
    if (!mapR || mapR.result !== 'Success') throw new Error(JSON.stringify(mapR));
    return { uid: mapR.uid, slug: mapSlug };
  });
}

test('地図のタイトルだけを保存した直後に 1 回で戻り、再保存後もやり直せる', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-title-history-'));
  const { app, page } = await launch(root);
  try {
    const { uid } = await seedMap(page);
    await stubMessageBoxOk(app);
    await openHash(page, `#/mapedit?uid=${uid}`);
    const title = page.getByTestId('map-title');
    const saveTitle = async (expected: string) => {
      await page.getByTestId('editor-save').click();
      await expect(page.getByTestId('editor-save-state')).toHaveText('保存済み', { timeout: 30_000 });
      expect(await page.evaluate(async id => (await window.mapedit.request(id)).title.ja, uid)).toBe(expected);
    };
    await expect(title).toHaveValue('map');
    await title.fill('変更後の題');
    await title.press('Tab');
    await saveTitle('変更後の題');
    await page.getByTestId('editor-undo').click();
    await expect(title).toHaveValue('map');
    await saveTitle('map');
    await expect(page.getByTestId('editor-redo')).toBeEnabled();
    await page.getByTestId('editor-redo').click();
    await expect(title).toHaveValue('変更後の題');
    await saveTitle('変更後の題');
  } finally {
    await quitElectronApplication(app);
  }
});

test.describe('サムネイル置換の undo / redo と保存ゲート', () => {
  test('E1: ベースマップ K1 の 512px 置換は確定待ちで、保存と undo が活性化し undo/redo で戻る', async () => {
    test.setTimeout(240_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-fx-e1-'));
    const { app, page } = await launch(e2eRoot);
    try {
      const { uid } = await seedSavedBaseMap(page, (u) => `tmbs/${u}.png`);
      const saveFolder = await saveFolderOf(page);
      await placeThumbnails(saveFolder, uid);
      await installDialogHarness(app, await makeSourceImage(e2eRoot, 'replace.png'));

      await openHash(page, `#/basemaps?uid=${uid}`);
      await expect(page.getByTestId('basemap-editor')).toBeVisible({ timeout: 15000 });

      // 前提: 開いた直後は保存も undo も非活性
      await expect(page.getByTestId('editor-save')).toBeDisabled();
      await expect(page.getByTestId('editor-undo')).toBeDisabled();

      const path512 = path.join(saveFolder, 'tmbs', `${uid}_512.webp`);
      const before512 = await readFile(path512);
      await page.getByTestId('basemap-thumbnail-replace-512').click();

      // (1) 確定待ち: プレビューは置換結果（data URL）になるが、ファイルは変わらない
      const img512 = page.locator('img[alt="512px"]');
      await expect(img512).toHaveAttribute('src', /^data:image\//, { timeout: 15000 });
      expect((await readFile(path512)).equals(before512)).toBe(true);
      // (2) 他の編集と同じ保存ゲート: 保存と undo が活性化
      await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 15000 });
      await expect(page.getByTestId('editor-undo')).toBeEnabled({ timeout: 15000 });
      // (3) 指し先は動かない（K1。規則 U の同値ガード）
      expect(await readBaseMapThumbnail(page, uid)).toBe(`tmbs/${uid}.png`);

      // (4) undo で 1 段戻る（プレビューもクリーンに戻る）
      await page.getByTestId('editor-undo').click();
      await expect(page.getByTestId('editor-save')).toBeDisabled({ timeout: 15000 });
      await expect(img512).not.toHaveAttribute('src', /^data:image\//, { timeout: 15000 });

      // (5) redo で戻る
      await page.getByTestId('editor-redo').click();
      await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 15000 });
      await expect(img512).toHaveAttribute('src', /^data:image\//, { timeout: 15000 });

      // (6) 保存でだけファイルが書き換わる
      await page.getByTestId('editor-save').click();
      await expectSavedPreview(page, uid, 'png');
      expect((await readFile(path512)).equals(before512)).toBe(false);
      console.log('  E1: PASS');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('E2: ベースマップ K2 は指し先の移動と置換結果が同じ履歴 1 段。保存 → 再オープンで残る', async () => {
    test.setTimeout(240_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-fx-e2-'));
    const { app, page } = await launch(e2eRoot);
    try {
      // 指し先がプリセット（basemap_icons/*.png）。tmbs/ 配下には何も無い
      const { uid, slug } = await seedSavedBaseMap(page, () => 'basemap_icons/maplibre.png');
      const saveFolder = await saveFolderOf(page);
      await installDialogHarness(app, await makeSourceImage(e2eRoot, 'replace.png'));

      await openHash(page, `#/basemaps?uid=${uid}`);
      await expect(page.getByTestId('basemap-editor')).toBeVisible({ timeout: 15000 });

      await page.getByTestId('basemap-thumbnail-replace-512').click();

      // (1) 確定待ちなので tmbs/ には何も書かれない（孤児画像を作らない）
      await expect
        .poll(async () => (await exists(path.join(saveFolder, 'tmbs', `${uid}_512.webp`))), { timeout: 15000 })
        .toBe(false);
      // (2) 保存ゲート: 保存までは DB の指し先もプリセットのまま（未保存の編集）
      expect(await readBaseMapThumbnail(page, uid)).toBe('basemap_icons/maplibre.png');
      const img512 = page.locator('img[alt="512px"]');
      await expect(img512).toHaveAttribute('src', /^data:image\//, { timeout: 15000 });
      // (3) 保存が有効（置換 = 履歴 1 段の編集）
      await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 15000 });

      // (4) undo 1 段で指し先もプレビューも戻る
      // （指し先が tmbs/ のままだったら 512px プレビューは実体の無いファイルを解決して空になる。
      //   プリセット 512 に戻ること自体が、指し先が同じ段で戻った証拠）
      await page.getByTestId('editor-undo').click();
      await expect(page.getByTestId('editor-save')).toBeDisabled({ timeout: 15000 });
      await expect(img512).toHaveAttribute('src', /basemap_icons_512\//, { timeout: 15000 });

      // (5) redo で戻る（プレビューは確定待ちの実体）
      await page.getByTestId('editor-redo').click();
      await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 15000 });
      await expect(img512).toHaveAttribute('src', /^data:image\//, { timeout: 15000 });

      // (6) 保存 → 一覧 → 再オープンで指し先と画像が永続化される
      await page.getByTestId('editor-save').click();
      await expect.poll(async () => readBaseMapThumbnail(page, uid), { timeout: 30_000 }).toBe(`tmbs/${uid}.png`);
      await expect
        .poll(async () => (await exists(path.join(saveFolder, 'tmbs', `${uid}_512.webp`))), { timeout: 30_000 })
        .toBe(true);
      await expectSavedPreview(page, uid, 'png');
      // 一覧が検索層から読むため、検索層が保存内容を返すまで待ってから開き直す。
      // 検索層が古いまま再オープンすると編集画面が保存前の内容で作り直される（合間の既知の挙動）
      await expect
        .poll(async () => page.evaluate(async (targetSlug) => {
          const result = await window.search.baseMaps({ q: targetSlug, page: 1, pageSize: 20 });
          if (!('docs' in result)) return '';
          const row = (result.docs as any[]).find((r) => r.mapID === targetSlug);
          return String(row?.data?.thumbnail ?? '');
        }, slug), { timeout: 30_000 })
        .toBe(`tmbs/${uid}.png`);
      await openHash(page, '#/basemaps');
      await openHash(page, `#/basemaps?uid=${uid}`);
      await expect(page.getByTestId('basemap-editor')).toBeVisible({ timeout: 15000 });
      await expect(page.locator('img.base-map-icon')).toHaveAttribute('src', new RegExp(`${uid}\\.png`), { timeout: 30_000 });
      await expect(page.locator('img[alt="512px"]')).toHaveAttribute('src', new RegExp(`${uid}_512\\.webp`), { timeout: 30_000 });

      console.log('  E2: PASS');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('E3: 地図管理の 512px 置換も確定待ちで、保存と undo が活性化（E1 と同一の見え方）', async () => {
    test.setTimeout(240_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-fx-e3-'));
    const { app, page } = await launch(e2eRoot);
    try {
      const { uid } = await seedMap(page);
      const saveFolder = await saveFolderOf(page);
      await placeThumbnails(saveFolder, uid);
      await installDialogHarness(app, await makeSourceImage(e2eRoot, 'replace.png'));

      await openHash(page, `#/mapedit?uid=${uid}`);
      await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('editor-save')).toBeDisabled({ timeout: 15000 });
      await expect(page.getByTestId('editor-undo')).toBeDisabled();

      const path512 = path.join(saveFolder, 'tmbs', `${uid}_512.webp`);
      const before512 = await readFile(path512);
      await page.getByTestId('thumbnail-replace-512').click();

      // (1) 確定待ち: プレビューは data URL、ファイルは不変
      const img512 = page.locator('img[alt="512px"]');
      await expect(img512).toHaveAttribute('src', /^data:image\//, { timeout: 15000 });
      expect((await readFile(path512)).equals(before512)).toBe(true);
      // (2) 保存ゲート: 保存と undo が活性化（E1 と同じ）
      await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 15000 });
      await expect(page.getByTestId('editor-undo')).toBeEnabled({ timeout: 15000 });

      // (3) undo で戻り、redo で戻る
      await page.getByTestId('editor-undo').click();
      await expect(page.getByTestId('editor-save')).toBeDisabled({ timeout: 15000 });
      await page.getByTestId('editor-redo').click();
      await expect(page.getByTestId('editor-save')).toBeEnabled({ timeout: 15000 });

      // (4) 保存でだけファイルが書き換わる（地図の保存は確認ダイアログが先に出る）
      await stubMessageBoxOk(app);
      await page.getByTestId('editor-save').click();
      await expectSavedPreview(page, uid, 'jpg');
      expect((await readFile(path512)).equals(before512)).toBe(false);
      console.log('  E3: PASS');
    } finally {
      await quitElectronApplication(app);
    }
  });

  for (const kind of ['map', 'K1', 'K2'] as const) {
    test(`${kind}: 保存後の undo → 保存 → redo → 保存でプレビューと両ファイルが各段に従う`, async () => {
      test.setTimeout(180_000);
      const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-thumb-history-'));
      const { app, page } = await launch(root);
      try {
        const map = kind === 'map';
        const preset = 'basemap_icons/maplibre.png';
        const { uid } = map ? await seedMap(page) : await seedSavedBaseMap(page,
          (u) => kind === 'K1' ? `tmbs/${u}.png` : preset);
        const folder = await saveFolderOf(page);
        const ext = map ? 'jpg' : 'png';
        const rel = `tmbs/${uid}.${ext}`;
        const paths = [rel, thumb512PathFor(rel)!].map((file) => path.join(folder, file));
        const files = () => Promise.all(paths.map(exists));
        const readPair = () => Promise.all(paths.map((file) => readFile(file)));
        const small = page.locator(map ? 'img[alt="52px"]' : 'img.base-map-icon');
        const large = page.locator('img[alt="512px"]');
        const save = page.getByTestId('editor-save');
        const undo = page.getByTestId('editor-undo');
        const expectSavedPair = async () => {
          await expectSavedPreview(page, uid, ext);
          await expect(large).toHaveAttribute('src', new RegExp(`${uid}_512\\.webp`));
          await expectGreenPreview(large, 512);
        };
        const expectOriginal = async () => {
          if (kind === 'K2') {
            await expect(small).toHaveAttribute('src', /basemap_icons\/maplibre\.png/);
            await expect(large).toHaveAttribute('src', /basemap_icons_512\/maplibre\.webp/);
            for (const img of [small, large]) await expect.poll(() => img.evaluate(
              (el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
          } else {
            await expect(small).toHaveCount(0);
            await expect(large).toHaveCount(0);
          }
          if (!map) await expect(page.getByTestId('basemap-thumbnail-derive-52')).toBeDisabled();
        };
        await installDialogHarness(app, await makeSourceImage(root, 'replace.png'));
        if (map) await stubMessageBoxOk(app);
        await openHash(page, `#/${map ? 'mapedit' : 'basemaps'}?uid=${uid}`);
        const replace = page.getByTestId(map ? 'thumbnail-replace-512' : 'basemap-thumbnail-replace-512');
        await expect(replace).toBeEnabled({ timeout: 30_000 });
        await expectOriginal();
        expect(await files()).toEqual([false, false]);
        await replace.click();
        for (const img of [small, large]) await expect(img).toHaveAttribute('src', /^data:image\//);
        await expectGreenPreview(small, 52);
        await expectGreenPreview(large, 512);
        expect(await files()).toEqual([false, false]);
        await save.click();
        await expectSavedPair();
        const saved = await readPair();

        await undo.click();
        await expect(save).toBeEnabled();
        await expectOriginal();
        expect(await readPair()).toEqual(saved);
        await save.click();
        await expect(page.getByTestId('editor-save-state')).toHaveText('保存済み', { timeout: 30_000 });
        await expectOriginal();
        expect(await files()).toEqual([false, false]);
        if (!map) expect(await readBaseMapThumbnail(page, uid)).toBe(kind === 'K2' ? preset : rel);

        await expect(page.getByTestId('editor-redo')).toBeEnabled();
        await page.getByTestId('editor-redo').click();
        for (const img of [small, large]) await expect(img).toHaveAttribute('src', /^data:image\//);
        await expectGreenPreview(small, 52);
        await expectGreenPreview(large, 512);
        expect(await files()).toEqual([false, false]);
        await save.click();
        await expectSavedPair();
        expect(await readPair()).toEqual(saved);
        if (!map) expect(await readBaseMapThumbnail(page, uid)).toBe(rel);

        if (kind === 'K2') {
          await undo.click();
          await expectOriginal();
          await page.getByTestId('basemap-thumbnail-replace-52').click();
          await expect(small).toHaveAttribute('src', /^data:image\//);
          await expect(large).toHaveCount(0);
          expect(await readPair()).toEqual(saved);
          await save.click();
          await expectSavedPreview(page, uid, ext);
          await expect(large).toHaveCount(0);
          expect(await files()).toEqual([true, false]);
        }
      } finally {
        await quitElectronApplication(app);
      }
    });

    test(`${kind}: 元画像なしで置換を保存し、タイトルだけ再保存しても両サイズが残る`, async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-resave-'));
      const { app, page } = await launch(root);
      try {
        const map = kind === 'map';
        const { uid } = map ? await seedMap(page) : await seedSavedBaseMap(page,
          (u) => kind === 'K1' ? `tmbs/${u}.png` : 'basemap_icons/maplibre.png');
        const saveFolder = await saveFolderOf(page);
        const ext = map ? 'jpg' : 'png';
        const rel = `tmbs/${uid}.${ext}`;
        const paths = [rel, thumb512PathFor(rel)!].map((file) => path.join(saveFolder, file));
        const readPair = () => Promise.all(paths.map((file) => readFile(file)));
        expect(await Promise.all(paths.map(exists))).toEqual([false, false]);
        await installDialogHarness(app, await makeSourceImage(root, 'replace.png'));
        if (map) await stubMessageBoxOk(app);
        await openHash(page, `#/${map ? 'mapedit' : 'basemaps'}?uid=${uid}`);
        const save = page.getByTestId('editor-save');
        await page.getByTestId(map ? 'thumbnail-replace-512' : 'basemap-thumbnail-replace-512').click();
        await save.click();
        await expectSavedPreview(page, uid, ext);
        const saved = await readPair();

        const title = page.getByTestId(map ? 'map-title' : 'basemap-title');
        await title.fill('タイトルのみ変更');
        await title.press('Tab');
        await save.click();
        await expect(page.getByTestId('editor-save-state')).toHaveText('保存済み', { timeout: 30_000 });
        await expect.poll(() => page.evaluate(async ({ map, uid }) => {
          const data = map ? await window.mapedit.request(uid)
            : (await window.baseMaps.list()).find((row) => row.uid === uid)?.data;
          return data?.title?.ja;
        }, { map, uid })).toBe('タイトルのみ変更');
        if (!map) expect(await readBaseMapThumbnail(page, uid)).toBe(rel);
        expect(await readPair()).toEqual(saved);
      } finally {
        await quitElectronApplication(app);
      }
    });
  }

  for (const first of ['52', '512'] as const) {
    test(`複製後に ${first}px を保存して戻し、52px だけ置換し直しても複製元の 512px が残る`, async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-copy-history-'));
      const { app, page } = await launch(root);
      try {
        const { uid: source } = await seedSavedBaseMap(page, id => `tmbs/${id}.png`);
        const folder = await saveFolderOf(page);
        await placeThumbnails(folder, source);
        const largePath = (id: string) => path.join(folder, thumb512PathFor(`tmbs/${id}.png`)!);
        const original = await readFile(largePath(source));
        const uid = await page.evaluate(() => crypto.randomUUID());
        await installDialogHarness(app, await makeSourceImage(root, 'replace.png'));
        await openHash(page, `#/basemaps?uid=${source}`);
        const large = page.locator('img[alt="512px"]');
        await expect(large).toHaveAttribute('src', new RegExp(source));
        await openHash(page, `#/basemaps?uid=${uid}&new=1&duplicateFrom=${source}&slug=copy-test`);
        await expect(page.getByTestId('basemap-slug')).toHaveValue('copy-test');
        const save = page.getByTestId('editor-save');
        const small = page.locator('img.base-map-icon');
        const inherited = `data:image/webp;base64,${original.toString('base64')}`;
        await page.getByTestId(`basemap-thumbnail-replace-${first}`).click();
        await expect(small).toHaveAttribute('src', /^data:image/);
        if (first === '52') await expect(large).toHaveAttribute('src', inherited);
        else await expectGreenPreview(large, 512);
        expect(await exists(largePath(uid))).toBe(false);
        await save.click();
        await expectSavedPreview(page, uid, 'png');
        const saved = await readFile(largePath(uid));
        if (first === '52') expect(saved).toEqual(original);
        else expect(saved).not.toEqual(original);

        await page.getByTestId('editor-undo').click();
        await expect(large).toHaveAttribute('src', new RegExp(source));
        await page.getByTestId('basemap-thumbnail-replace-52').click();
        await expect(small).toHaveAttribute('src', /^data:image/);
        await expect(large).toHaveAttribute('src', inherited);
        expect(await readFile(largePath(uid))).toEqual(saved);
        await save.click();
        await expectSavedPreview(page, uid, 'png');
        expect(await readFile(largePath(uid))).toEqual(original);
        expect(await readFile(largePath(source))).toEqual(original);
        await page.reload();
        await expect(large).toHaveAttribute('src', new RegExp(uid));
        await expect.poll(() => large.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(512);
      } finally {
        await quitElectronApplication(app);
      }
    });
  }

  test('revision conflict で両方の原本を戻し、置換は下書きに残す', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-conflict-'));
    const { app, page } = await launch(root);
    try {
      const { uid, slug } = await seedSavedBaseMap(page, (u) => `tmbs/${u}.png`);
      const saveFolder = await saveFolderOf(page);
      await placeThumbnails(saveFolder, uid);
      const rel = `tmbs/${uid}.png`;
      const readPair = () => Promise.all([rel, thumb512PathFor(rel)!].map((file) => readFile(path.join(saveFolder, file))));
      const original = await readPair();
      await installDialogHarness(app, await makeSourceImage(root, 'replace.png'));
      await openHash(page, `#/basemaps?uid=${uid}`);
      await page.getByTestId('basemap-thumbnail-replace-512').click();
      const image = page.locator('img.base-map-icon');
      await expect(image).toHaveAttribute('src', /^data:image/);
      const draft = await image.getAttribute('src');
      // 同じ行を画面の外から更新して、実 DB の revision を進める。
      const other = await page.evaluate(async ({ uid, slug }) => {
        const row = (await window.baseMaps.list()).find((r) => r.uid === uid)!;
        return window.baseMaps.saveUser({ uid, slug, expectedRevision: row.revision, tms: row.data });
      }, { uid, slug });
      expect(other).toMatchObject({ result: 'Success' });
      await page.getByTestId('editor-save').click();
      await expect(page.getByTestId('basemap-revision-conflict')).toBeVisible();
      expect((await readPair()).map((bytes, i) => bytes.equals(original[i]))).toEqual([true, true]);
      await expect(image).toHaveAttribute('src', draft!);
      await stubMessageBoxOk(app);
      await page.getByTestId('basemap-revision-conflict').locator('button.btn-warning').click();
      await page.getByTestId('editor-save').click();
      await expectSavedPreview(page, uid, 'png');
      expect((await readPair()).map((bytes, i) => bytes.equals(original[i]))).toEqual([false, false]);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('E4: 規則 T3 — writeTarget() が null のときだけ disabled＋理由。thumbnail 空でも slug があれば enabled', async () => {
    test.setTimeout(240_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-fx-e4-'));
    const { app, page } = await launch(e2eRoot);
    try {
      // (a) ベースマップ: 新規で slug 未入力 ⇒ writeTarget() の K0 が null ⇒ disabled＋理由
      //     （iconFileKey() は uid を返すようになったが、K0 は slug 未入力で null を返す）
      await openHash(page, '#/basemaps');
      await page.getByTestId('basemap-new').click();
      await page.getByTestId('basemap-kind-tms').click();
      await expect(page.getByTestId('basemap-thumbnail-replace-512')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('basemap-thumbnail-replace-512')).toBeDisabled();
      await expect(page.getByTestId('basemap-thumbnail-replace-52')).toBeDisabled();
      // 理由はサムネイル管理カードの中に出ること（slug フィールドの検証メッセージで代用しない）
      await expect(thumbnailCard(page).getByText(BASEMAP_ID_REQUIRED_JA)).toBeVisible({ timeout: 15000 });

      // (b) slug を入れると thumbnail が空のままでも enabled（T4。T8 の前提）
      const slug = `fx-e4-${Date.now().toString(36)}`;
      await page.getByTestId('basemap-slug').fill(slug);
      await page.getByTestId('basemap-slug').press('Tab');
      await expect(page.getByTestId('basemap-thumbnail-replace-512')).toBeEnabled({ timeout: 15000 });
      await expect(page.getByTestId('basemap-thumbnail-replace-52')).toBeEnabled();

      // (c) 地図: 未保存の新規地図 ⇒ mapUid 未確定 ⇒ disabled＋理由（無言の no-op をやめる）
      await openHash(page, '#/mapedit?new=1');
      await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('thumbnail-replace-512')).toBeDisabled({ timeout: 15000 });
      await expect(page.getByTestId('thumbnail-replace-52')).toBeDisabled();
      await expect(thumbnailCard(page).getByText(MAP_REQUIRES_SAVE_JA)).toBeVisible({ timeout: 15000 });

      console.log('  E4: PASS');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('E5: 保存で確定・undo 可能の注記が両画面のサムネイル管理カードへ同一文言で出る', async () => {
    test.setTimeout(240_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-fx-e5-'));
    const { app, page } = await launch(e2eRoot);
    try {
      const { uid: baseMapUid } = await seedSavedBaseMap(page, (u) => `tmbs/${u}.png`);
      await placeThumbnails(await saveFolderOf(page), baseMapUid);

      await openHash(page, `#/basemaps?uid=${baseMapUid}`);
      await expect(page.getByTestId('basemap-editor')).toBeVisible({ timeout: 15000 });
      const baseMapNote = page.getByTestId('thumbnail-pending-note');
      await expect(baseMapNote).toBeVisible({ timeout: 15000 });
      const baseMapText = ((await baseMapNote.textContent()) ?? '').trim();
      expect(baseMapText).toContain(PENDING_NOTE_JA);

      const { uid: mapUid } = await seedMap(page);
      await placeThumbnails(await saveFolderOf(page), mapUid);
      await openHash(page, `#/mapedit?uid=${mapUid}`);
      await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 15000 });
      const mapNote = page.getByTestId('thumbnail-pending-note');
      await expect(mapNote).toBeVisible({ timeout: 15000 });
      const mapText = ((await mapNote.textContent()) ?? '').trim();

      // 同一の i18n キーから引くため、文言は字義どおり一致する
      expect(mapText).toBe(baseMapText);

      console.log('  E5: PASS');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('E6: K2（指し先がプリセット）で derive52 が checked かつ disabled（孤児 512px の再発防止）', async () => {
    test.setTimeout(240_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-fx-e6-'));
    const { app, page } = await launch(e2eRoot);
    try {
      // 指し先はプリセット（同梱リソースなので fileUrl は truthy を返す）。
      // K1 判定の連言を落として exists52 だけで判定すると「実体あり」と誤判定して
      // 強制 ON が外れ、derive52 OFF の 512px 単独置換で孤児 512px が生じる。
      const { uid } = await seedSavedBaseMap(page, () => 'basemap_icons/maplibre.png');
      await openHash(page, `#/basemaps?uid=${uid}`);
      await expect(page.getByTestId('basemap-editor')).toBeVisible({ timeout: 15000 });

      // 前提の確認: プリセットは 512px プレビューを同梱リソースから解決できている
      await expect(page.locator('img[alt="512px"]')).toHaveAttribute('src', /basemap_icons_512\//, { timeout: 15000 });

      const derive = page.getByTestId('basemap-thumbnail-derive-52');
      await expect(derive).toBeChecked();
      await expect(derive).toBeDisabled();

      console.log('  E6: PASS');
    } finally {
      await quitElectronApplication(app);
    }
  });
});
