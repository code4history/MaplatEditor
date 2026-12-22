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
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, mkdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
// 512px は webp。符号化/復号の唯一の実装（宛先拡張子で選ぶ）へ委譲する
import { writeImageByExt } from '../../electron/utils/thumbnail512Codec';
import { evalMain } from './helpers/evalMain';

const projectRoot = path.resolve(import.meta.dirname, '../..');

// 注記（editor_ui.thumbnail_pending_note / ja）。両画面で同一文言であることを E5 が assert する
const PENDING_NOTE_JA = '置換した画像は保存で確定します。保存するまでは「元に戻す」で置換前に戻せます。';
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
      await expect.poll(async () => (await readFile(path512)).equals(before512), { timeout: 30_000 }).toBe(false);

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
      await expect.poll(async () => (await readFile(path512)).equals(before512), { timeout: 30_000 }).toBe(false);

      console.log('  E3: PASS');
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
