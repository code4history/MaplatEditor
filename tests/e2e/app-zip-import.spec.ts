// アプリの ZIP のインポート（MaplatEditor#77）の E2E。
//
//   case 1  書き出した ZIP を、何も無い環境へインポートすると、同じアプリが再現される（往復）
//           アプリ・地図・ベースマップ・POI の参照が解決され、もう一度書き出すと同じ中身になる
//   case 2  同じ ID の地図・ベースマップ・アプリが手元にあるときの 3 つの扱い（別名・上書き・既存を使う）
//   case 3  参照が欠ける ZIP は、取り込む前に一覧で示し、「欠けたまま」を選ぶまで進めない
//   case 4  壊れた ZIP・危ないパス・件数の上限を超える ZIP は取り込まず、何も残さない
//   case 5  取り込みは途中で止められ、止めたら何も残らない
//
// 写真は APP_ZIP_IMPORT_SCREENSHOT_DIR を指定したときだけ撮る（操作の UI 点検用: 入口・確認・進み具合・結果）。
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import AdmZip from 'adm-zip';
import { mkdir, mkdtemp, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { baseMapMasterDoc, seedBaseMap } from './helpers/baseMapSeed';
import { PNG_B64, launch, openHash, saveFolderOf, seedFullMap, stubMessageBoxAutoOk } from './helpers/mapPackage';
import { readOperationNotice } from './helpers/operationNotice';
import { buildZip } from './helpers/zipCraft';
import { resolveTmpFolder } from '../../electron/utils/tmpFolder';

const SHOT_DIR = process.env.APP_ZIP_IMPORT_SCREENSHOT_DIR;
const exists = (p: string) => stat(p).then(() => true, () => false);

interface Seeded {
  appSlug: string;
  appUid: string;
  mapUid: string;
  mapSlug: string;
  baseSlug: string;
  baseUid: string;
  poiUid: string;
  zipPath: string;
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOT_DIR) {
    await mkdir(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
  }
}

/** 地図（POI・タイル・サムネイルつき）・ベースマップ・アプリを作り、アプリを ZIP に書き出す */
async function seedAndExport(app: ElectronApplication, page: Page, e2eRoot: string): Promise<Seeded> {
  await stubMessageBoxAutoOk(app);
  const saveFolder = await saveFolderOf(page);
  const map = await seedFullMap(app, page, saveFolder, e2eRoot, { prefix: 'azi', title: 'AZI 地図' });
  const stamp = Date.now();
  const baseSlug = `azi-base-${stamp}`;
  const baseUid = await seedBaseMap(page, baseSlug, baseMapMasterDoc({
    kind: 'tms', url: 'https://example.test/{z}/{x}/{y}.png', title: { ja: 'AZI ベース' }, label: { ja: 'AZI ベース' },
    attr: { ja: '© AZI' }, maxZoom: 18,
  }));
  // ベースマップのサムネイル（52px と 512px）。書き出しに入り、取り込むと新しい uid の名前で置かれる
  const thumbDir = path.join(saveFolder, 'tmbs');
  await mkdir(thumbDir, { recursive: true });
  await writeFile(path.join(thumbDir, `${baseUid}.png`), Buffer.from(PNG_B64, 'base64'));
  await writeFile(path.join(thumbDir, `${baseUid}_512.webp`), Buffer.from(PNG_B64, 'base64'));
  const withThumb = await page.evaluate(async ({ uid, slug }) => (await window.baseMaps.saveUser({
    uid, slug, tms: { ...(await window.baseMaps.list()).find((item) => item.uid === uid)!.data, thumbnail: `tmbs/${uid}.png` },
  })), { uid: baseUid, slug: baseSlug });
  expect(withThumb?.result).toBe('Success');
  const zipPath = path.join(e2eRoot, 'app-export.zip');
  await evalMain(app, async ({ dialog }, zip) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: zip })) as typeof dialog.showSaveDialog;
  }, zipPath);
  const appSlug = `azi-app-${stamp}`;
  const saved = await page.evaluate(async ({ slug, mapUid, baseUid, baseSlug, poiUid }) => {
    const baseMaps = await window.baseMaps.list();
    const osm = baseMaps.find((item) => item.mapID === 'osm');
    const result = await window.appedit.save({
      slug,
      document: {
        appID: slug,
        appName: { ja: 'AZI アプリ' }, title: { ja: 'AZI アプリ' }, description: { ja: 'AZI の説明' },
        keywords: {}, siteUrl: '', lang: 'ja',
        sources: [
          { sourceType: 'maplat', mapUid, role: 'maplat', startFrom: true, label: { ja: 'AZI ラベル' } },
          { sourceType: 'builtin', mapUid: 'osm', baseMapUid: osm?.uid, role: 'base', overrides: {} },
          { sourceType: 'tms', mapUid: baseSlug, baseMapUid: baseUid, role: 'overlay', overrides: {} },
        ],
        startFrom: mapUid,
        appSettings: { homeLng: 135.05, homeLat: 35.05, defaultZoom: 15, splash: '' },
        pois: [{ poiUid }],
        httpSettings: { pwaManifest: false }, manifestSettings: {},
      },
    });
    if (!result || result.result !== 'Success') throw new Error(`app: ${JSON.stringify(result)}`);
    const loaded = await window.appedit.request(result.uid);
    const exported = await window.appedit.export(loaded.document ?? loaded);
    if (exported?.result !== 'Success') throw new Error(`export: ${JSON.stringify(exported)}`);
    return { uid: result.uid as string };
  }, { slug: appSlug, mapUid: map.mapUid, baseUid, baseSlug, poiUid: map.poiUid });
  // 書き出しの進み具合の小窓は、終わっても OK を押すまで残る。次の操作をさえぎらないよう閉じる
  const ok = page.locator('.modal.d-block').getByRole('button', { name: 'OK' });
  await ok.click({ timeout: 30_000 }).catch(() => {});
  await expect(page.locator('.modal.d-block')).toHaveCount(0, { timeout: 20_000 });
  return { appSlug, appUid: saved.uid, mapUid: map.mapUid, mapSlug: map.mapSlug, baseSlug, baseUid, poiUid: map.poiUid, zipPath };
}

/** 一覧のインポートを押す。ZIP を選ぶダイアログは、渡した ZIP を返すものに差し替える */
async function startImport(app: ElectronApplication, page: Page, zipPath: string): Promise<void> {
  await evalMain(app, async ({ dialog }, zip) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [zip] })) as typeof dialog.showOpenDialog;
  }, zipPath);
  await openHash(page, '#/applist');
  const button = page.locator('[data-resource-import]');
  await expect(button).toBeVisible({ timeout: 30_000 });
  await button.click();
}

const dialogOf = (page: Page) => page.getByTestId('app-import-dialog');

async function chooseAndImport(page: Page): Promise<{ message: string; detail: string }> {
  await expect(dialogOf(page)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('app-import-submit').click();
  return readOperationNotice(page, { timeout: 120_000 });
}

async function appsOf(page: Page): Promise<Array<{ uid: string; appID: string; title: string }>> {
  return page.evaluate(async () => (await window.applist.request('', 1, 100)).docs);
}

async function loadApp(page: Page, uid: string): Promise<any> {
  const loaded = await page.evaluate((u) => window.appedit.request(u), uid);
  return loaded?.document ?? loaded;
}

/** 書き出した ZIP の中身（アプリ JSON・地図 JSON・ファイルの名前）を、比べられる形にする */
function exportedShape(zipPath: string): { app: any; maps: Record<string, any>; names: string[] } {
  const zip = new AdmZip(zipPath);
  const names = zip.getEntries().filter((e) => !e.isDirectory).map((e) => e.entryName)
    .filter((name) => /^(apps|maps|tiles|tmbs|pois|imgs)\//.test(name)).sort();
  const app = JSON.parse(zip.getEntries().find((e) => /^apps\/.+\.json$/.test(e.entryName))!.getData().toString('utf8'));
  const maps: Record<string, any> = {};
  for (const entry of zip.getEntries()) {
    if (/^maps\/.+\.json$/.test(entry.entryName)) maps[entry.entryName] = JSON.parse(entry.getData().toString('utf8'));
  }
  return { app, maps, names };
}

async function exportAgain(app: ElectronApplication, page: Page, appUid: string, zipPath: string): Promise<void> {
  await evalMain(app, async ({ dialog }, zip) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: zip })) as typeof dialog.showSaveDialog;
  }, zipPath);
  const exported = await page.evaluate(async (uid) => {
    const loaded = await window.appedit.request(uid);
    return window.appedit.export(loaded.document ?? loaded);
  }, appUid);
  expect(exported?.result).toBe('Success');
}

test.describe('アプリの ZIP のインポート', () => {
  test('case 1: 書き出した ZIP を何も無い環境へインポートすると、同じアプリが再現される', async () => {
    test.setTimeout(300_000);
    const rootA = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-a-'));
    const rootB = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-b-'));
    const a = await launch(rootA);
    let seeded: Seeded;
    try {
      seeded = await seedAndExport(a.app, a.page, rootA);
    } finally {
      await quitElectronApplication(a.app);
    }
    const original = exportedShape(seeded.zipPath);
    // 規定配置: アプリ JSON・地図 JSON（地図とベースマップ）・タイル・サムネイル・POI の文書・画像
    expect(original.names).toEqual(expect.arrayContaining([
      `apps/${seeded.appSlug}.json`, `maps/${seeded.mapSlug}.json`, `maps/${seeded.baseSlug}.json`, 'maps/osm.json',
      `tmbs/${seeded.mapSlug}.jpg`, `tmbs/${seeded.baseSlug}.png`, `tmbs/${seeded.baseSlug}_512.webp`,
    ]));
    expect(original.names.some((n) => n.startsWith(`tiles/${seeded.mapSlug}/`))).toBe(true);
    expect(original.names.some((n) => /^pois\/.+\.geojson$/.test(n))).toBe(true);
    console.log('  exported entries:', original.names.join(', '));

    const b = await launch(rootB);
    try {
      await stubMessageBoxAutoOk(b.app);
      await startImport(b.app, b.page, seeded.zipPath);
      const dialog = dialogOf(b.page);
      await expect(dialog).toBeVisible({ timeout: 30_000 });
      // 確認の一覧: アプリ・地図 1 件・ベースマップ 2 件（組み込みの osm は手元のものを使う）
      await expect(b.page.getByTestId('app-import-file')).toHaveText('app-export.zip');
      await expect(b.page.getByTestId(`app-import-item-map:${seeded.mapSlug}`)).toHaveAttribute('data-status', 'new');
      await expect(b.page.getByTestId(`app-import-item-basemap:${seeded.baseSlug}`)).toHaveAttribute('data-status', 'new');
      await expect(b.page.getByTestId('app-import-item-basemap:osm')).toHaveAttribute('data-status', 'local');
      await expect(b.page.getByTestId('app-import-missing')).toHaveCount(0);
      await expect(b.page.getByTestId('app-import-poi')).toContainText('1');
      await shot(b.page, 'case1-confirm');
      // キーボードだけで進める: フォーカスはダイアログの中から始まり、Tab 2 回で「インポート」に届き、Enter で取り込む
      await b.page.keyboard.press('Tab');
      await b.page.keyboard.press('Tab');
      await expect(b.page.getByTestId('app-import-submit')).toBeFocused();
      await b.page.keyboard.press('Enter');
      const notice = await readOperationNotice(b.page, { timeout: 120_000 });
      expect(notice.message).toContain('AZI アプリ');
      expect(notice.message).toContain(seeded.appSlug);
      expect(notice.detail).toContain('地図 1 件');
      await shot(b.page, 'case1-result');

      // 一覧にアプリが載る
      const apps = await appsOf(b.page);
      expect(apps.map((x) => x.appID)).toContain(seeded.appSlug);
      const imported = apps.find((x) => x.appID === seeded.appSlug)!;
      const doc = await loadApp(b.page, imported.uid);
      expect(doc.appName.ja).toBe('AZI アプリ');
      expect(doc.description.ja).toBe('AZI の説明');
      expect(doc.appSettings.homeLng).toBe(135.05);
      expect(doc.appSettings.defaultZoom).toBe(15);
      expect(doc.sources).toHaveLength(3);

      // 地図の参照が解決される（uid で持ち、タイル・サムネイルが置かれる）
      const map = await b.page.evaluate((slug) => window.mapedit.request(slug), seeded.mapSlug);
      const mapDoc = map.mapData ?? map;
      expect(doc.sources[0].mapUid).toBe(mapDoc.uid);
      expect(doc.startFrom).toBe(mapDoc.uid);
      const saveB = await saveFolderOf(b.page);
      expect(await exists(path.join(saveB, 'tiles', mapDoc.uid, '0', '0', '0.jpg'))).toBe(true);
      expect(await exists(path.join(saveB, 'tmbs', `${mapDoc.uid}.jpg`))).toBe(true);

      // ベースマップの参照が解決される（組み込みはそのまま・ユーザーのものは登録される）
      const baseMaps = await b.page.evaluate(() => window.baseMaps.list());
      const osm = baseMaps.find((item) => item.mapID === 'osm')!;
      const userBase = baseMaps.find((item) => item.mapID === seeded.baseSlug)!;
      expect(userBase.scope).toBe('user');
      expect(userBase.data.kind).toBe('tms');
      expect(userBase.data.url).toBe('https://example.test/{z}/{x}/{y}.png');
      // サムネイルは新しい uid の名前で置かれる（52px と 512px）
      expect(userBase.data.thumbnail).toBe(`tmbs/${userBase.uid}.png`);
      expect(await exists(path.join(saveB, 'tmbs', `${userBase.uid}.png`))).toBe(true);
      expect(await exists(path.join(saveB, 'tmbs', `${userBase.uid}_512.webp`))).toBe(true);
      expect(doc.sources[1].baseMapUid).toBe(osm.uid);
      expect(doc.sources[2].baseMapUid).toBe(userBase.uid);
      expect(doc.sources[2].role).toBe('overlay');

      // POI の参照が解決される。アプリと地図が同じ文書を参照していても、POI ソースは 1 つ
      const poiList = await b.page.evaluate(() => window.poiSources.list({ query: '', page: 1, pageSize: 50 }));
      expect(poiList.items).toHaveLength(1);
      const poiUid = poiList.items[0].uid;
      expect(doc.pois[0].poiUid).toBe(poiUid);
      expect(mapDoc.pois[0].poiUid).toBe(poiUid);

      // もう一度書き出すと、元と同じ中身になる（往復）
      const zipB = path.join(rootB, 'app-export-again.zip');
      await exportAgain(b.app, b.page, imported.uid, zipB);
      const again = exportedShape(zipB);
      expect(again.names).toEqual(original.names);
      expect(again.app).toEqual(original.app);
      expect(again.maps).toEqual(original.maps);
    } finally {
      await quitElectronApplication(b.app);
    }
  });

  test('case 2: 同じ ID が手元にあるとき、別名・上書き・既存を使うを選べる', async () => {
    test.setTimeout(420_000);
    const rootA = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-conflict-'));
    const { app, page } = await launch(rootA);
    try {
      const seeded = await seedAndExport(app, page, rootA);
      // 手元の地図の名前を変えておく（上書きされたか・手元のままかを見分けるため）
      const rename = async (title: string) => page.evaluate(async ({ uid, title }) => {
        const loaded = await window.mapedit.request(uid);
        const mapData = loaded.mapData ?? loaded;
        const saved = await window.mapedit.save({ uid, slug: mapData.slug, expectedRevision: mapData.revision, mapObject: { ...mapData, title: { ja: title } }, tins: [] });
        if (saved?.result !== 'Success') throw new Error(JSON.stringify(saved));
      }, { uid: seeded.mapUid, title });
      await rename('手元で変えた名前');

      // (a) 既定（別名）: 手元の物は変えず、別の ID で登録する
      await startImport(app, page, seeded.zipPath);
      await expect(dialogOf(page)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId(`app-import-item-map:${seeded.mapSlug}`)).toHaveAttribute('data-status', 'conflict');
      await expect(page.getByTestId('app-import-app-conflict')).toBeVisible();
      await expect(page.getByTestId('app-import-app-choice')).toHaveValue('alias');
      await expect(page.getByTestId(`app-import-choice-map:${seeded.mapSlug}`)).toHaveValue('alias');
      await shot(page, 'case2-confirm');
      const noticeA = await chooseAndImport(page);
      expect(noticeA.detail).toContain(`「${seeded.appSlug}-2」`);
      expect(noticeA.detail).toContain(`「${seeded.mapSlug}-2」`);
      const apps = await appsOf(page);
      expect(apps.map((x) => x.appID)).toEqual(expect.arrayContaining([seeded.appSlug, `${seeded.appSlug}-2`]));
      const aliasMap = await page.evaluate((slug) => window.mapedit.request(slug), `${seeded.mapSlug}-2`);
      expect((aliasMap.mapData ?? aliasMap).title.ja).toBe('AZI 地図');
      const localMap = await page.evaluate((uid) => window.mapedit.request(uid), seeded.mapUid);
      expect((localMap.mapData ?? localMap).title.ja).toBe('手元で変えた名前');
      const aliasDoc = await loadApp(page, apps.find((x) => x.appID === `${seeded.appSlug}-2`)!.uid);
      expect(aliasDoc.sources[0].mapUid).toBe((aliasMap.mapData ?? aliasMap).uid);

      // (b) 上書き: 手元の地図・アプリの uid は変えず、中身を ZIP のものへ差し替える
      await startImport(app, page, seeded.zipPath);
      await expect(dialogOf(page)).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('app-import-app-choice').selectOption('overwrite');
      await page.getByTestId(`app-import-choice-map:${seeded.mapSlug}`).selectOption('overwrite');
      await page.getByTestId(`app-import-choice-basemap:${seeded.baseSlug}`).selectOption('overwrite');
      const noticeB = await chooseAndImport(page);
      expect(noticeB.detail).toContain(`「${seeded.mapSlug}」を上書きしました`);
      const overwritten = await page.evaluate((uid) => window.mapedit.request(uid), seeded.mapUid);
      expect((overwritten.mapData ?? overwritten).title.ja).toBe('AZI 地図');
      expect((overwritten.mapData ?? overwritten).mapID).toBe(seeded.mapSlug);
      const appsAfter = await appsOf(page);
      expect(appsAfter.filter((x) => x.appID === seeded.appSlug)).toHaveLength(1);
      expect(appsAfter.find((x) => x.appID === seeded.appSlug)!.uid).toBe(seeded.appUid);
      // 上書きで退けた古い物は残らない
      const saveFolder = await saveFolderOf(page);
      expect((await readdir(path.join(saveFolder, 'tiles'))).filter((n) => n.includes('importretired'))).toEqual([]);
      expect((await readdir(path.join(saveFolder, 'tmbs'))).filter((n) => n.includes('importretired'))).toEqual([]);

      // (c) 手元のものを使う: 新しく地図を作らず、手元の地図を参照する
      await rename('また手元で変えた名前');
      const mapsBefore = await page.evaluate(async () => (await window.search.maps({ q: '', page: 1, pageSize: 100 })) as any);
      await startImport(app, page, seeded.zipPath);
      await expect(dialogOf(page)).toBeVisible({ timeout: 30_000 });
      await page.getByTestId(`app-import-choice-map:${seeded.mapSlug}`).selectOption('existing');
      await page.getByTestId(`app-import-choice-basemap:${seeded.baseSlug}`).selectOption('existing');
      const noticeC = await chooseAndImport(page);
      expect(noticeC.detail).toContain(`「${seeded.mapSlug}」は手元のものを使いました`);
      const mapsAfter = await page.evaluate(async () => (await window.search.maps({ q: '', page: 1, pageSize: 100 })) as any);
      expect((mapsAfter.docs ?? mapsAfter.items).length).toBe((mapsBefore.docs ?? mapsBefore.items).length);
      const stillLocal = await page.evaluate((uid) => window.mapedit.request(uid), seeded.mapUid);
      expect((stillLocal.mapData ?? stillLocal).title.ja).toBe('また手元で変えた名前');
      const apps3 = await appsOf(page);
      const third = apps3.find((x) => x.appID === `${seeded.appSlug}-3`);
      expect(third, '3 回目の別名のアプリ').toBeTruthy();
      expect((await loadApp(page, third!.uid)).sources[0].mapUid).toBe(seeded.mapUid);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('case 3: 参照が欠ける ZIP は、取り込む前に一覧で示し、欠けたままを選ぶまで進めない', async () => {
    test.setTimeout(300_000);
    const rootA = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-miss-a-'));
    const rootB = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-miss-b-'));
    const a = await launch(rootA);
    let seeded: Seeded;
    try {
      seeded = await seedAndExport(a.app, a.page, rootA);
    } finally {
      await quitElectronApplication(a.app);
    }
    // 地図の実体・ベースマップの定義・POI の文書を ZIP から抜く
    const source = new AdmZip(seeded.zipPath);
    const poiName = source.getEntries().find((e) => /^pois\/.+\.geojson$/.test(e.entryName))!.entryName;
    const lacking = new AdmZip();
    for (const entry of source.getEntries()) {
      if (entry.isDirectory) continue;
      const name = entry.entryName;
      if (name === `maps/${seeded.mapSlug}.json` || name.startsWith(`tiles/${seeded.mapSlug}/`) || name.startsWith(`tmbs/${seeded.mapSlug}`)) continue;
      if (name === `maps/${seeded.baseSlug}.json` || name === poiName) continue;
      lacking.addFile(name, entry.getData());
    }
    const lackingZip = path.join(rootB, 'lacking.zip');
    lacking.writeZip(lackingZip);

    const b = await launch(rootB);
    try {
      await startImport(b.app, b.page, lackingZip);
      await expect(dialogOf(b.page)).toBeVisible({ timeout: 30_000 });
      const missing = b.page.getByTestId('app-import-missing');
      await expect(missing).toBeVisible();
      // 欠けている参照が名前つきで並ぶ（地図・ベースマップ・POI の文書）
      await expect(missing).toContainText(seeded.mapSlug);
      await expect(missing).toContainText(seeded.baseSlug);
      await expect(missing).toContainText(poiName);
      await expect(missing).toContainText('3 件');
      await expect(b.page.getByTestId(`app-import-item-map:${seeded.mapSlug}`)).toHaveAttribute('data-status', 'missing');
      // 「欠けたまま」を選ぶまで進めない。押せない理由が操作のそばにある
      await expect(b.page.getByTestId('app-import-submit')).toBeDisabled();
      await expect(b.page.getByTestId('app-import-blocked')).toBeVisible();
      await shot(b.page, 'case3-missing');
      // 取り込まない（Esc でも閉じられる）: 何も作られない
      await b.page.keyboard.press('Escape');
      await expect(dialogOf(b.page)).toHaveCount(0);
      expect(await appsOf(b.page)).toEqual([]);

      // 欠けたまま取り込む: 参照は名前のまま残り、地図やベースマップを足せば元に戻る
      await startImport(b.app, b.page, lackingZip);
      await expect(dialogOf(b.page)).toBeVisible({ timeout: 30_000 });
      await b.page.getByTestId('app-import-allow-missing').check();
      await expect(b.page.getByTestId('app-import-submit')).toBeEnabled();
      const notice = await chooseAndImport(b.page);
      expect(notice.detail).toContain('3 件');
      const apps = await appsOf(b.page);
      expect(apps.map((x) => x.appID)).toEqual([seeded.appSlug]);
      const doc = await loadApp(b.page, apps[0].uid);
      expect(doc.sources[0].mapUid).toBe(seeded.mapSlug);
      expect(doc.sources[2].mapUid).toBe(seeded.baseSlug);
      expect(doc.pois ?? []).toEqual([]);
    } finally {
      await quitElectronApplication(b.app);
    }
  });

  test('case 4: 壊れた ZIP・危ないパス・件数の上限を超える ZIP は取り込まず、何も残さない', async () => {
    test.setTimeout(300_000);
    const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-bad-'));
    const { app, page } = await launch(root);
    try {
      const appJson = Buffer.from(JSON.stringify({ appName: 'bad', lang: 'ja', sources: [] }));
      const cases: Array<{ label: string; file: string; zip: Buffer; error: string }> = [
        { label: 'ZIP ではないファイル', file: 'not-a-zip.zip', zip: Buffer.from('this is not a zip file at all'), error: '壊れているか' },
        { label: '../ で外へ出るパス', file: 'traversal.zip', zip: buildZip([{ name: 'apps/bad.json', data: appJson }, { name: '../evil.txt', data: Buffer.from('x') }]), error: '安全でないパス' },
        { label: '絶対パス', file: 'absolute.zip', zip: buildZip([{ name: 'apps/bad.json', data: appJson }, { name: '/tmp/evil.txt', data: Buffer.from('x') }]), error: '安全でないパス' },
        { label: 'symlink', file: 'symlink.zip', zip: buildZip([{ name: 'apps/bad.json', data: appJson }, { name: 'tiles/link', data: Buffer.from('/etc/passwd'), mode: 0o120777 }]), error: '安全でないパス' },
        { label: 'アプリのデータが無い', file: 'no-app.zip', zip: buildZip([{ name: 'index.html', data: Buffer.from('<html></html>') }]), error: 'アプリのデータがありません' },
        { label: 'アプリのデータが複数', file: 'two-apps.zip', zip: buildZip([{ name: 'apps/a.json', data: appJson }, { name: 'apps/b.json', data: appJson }]), error: '複数入っています' },
        { label: '壊れたアプリ JSON', file: 'bad-json.zip', zip: buildZip([{ name: 'apps/bad.json', data: Buffer.from('{ not json') }]), error: '壊れているか' },
        {
          label: 'ファイルの数の上限（50,000）を超える',
          file: 'too-many.zip',
          zip: buildZip([{ name: 'apps/bad.json', data: appJson }, ...Array.from({ length: 50_001 }, (_, i) => ({ name: `tiles/x/${i}.png` }))]),
          error: 'ファイルの数を超えています',
        },
      ];
      const saveFolder = await saveFolderOf(page);
      const before = await snapshotFolders(saveFolder);
      for (const item of cases) {
        const zipPath = path.join(root, item.file);
        await writeFile(zipPath, item.zip);
        await startImport(app, page, zipPath);
        const notice = await readOperationNotice(page, { timeout: 60_000 });
        expect(notice.message, item.label).toContain(item.error);
        await expect(dialogOf(page)).toHaveCount(0);
        expect(await appsOf(page), item.label).toEqual([]);
        expect(await snapshotFolders(saveFolder), `${item.label}: 保存フォルダに何も増えない`).toEqual(before);
        expect(await exists(path.join(root, 'evil.txt'))).toBe(false);
        await page.getByTestId('operation-notice').locator('[data-diagnostic-dismiss]').click();
      }
      await shot(page, 'case4-error');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('case 5: 取り込みは途中で止められ、止めたら何も残らない', async () => {
    test.setTimeout(300_000);
    const rootA = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-cancel-a-'));
    const rootB = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-cancel-b-'));
    const a = await launch(rootA);
    let seeded: Seeded;
    try {
      seeded = await seedAndExport(a.app, a.page, rootA);
    } finally {
      await quitElectronApplication(a.app);
    }
    // タイルを大量に足して、展開に時間がかかる ZIP にする（止める余裕を作る）
    const big = new AdmZip(seeded.zipPath);
    const tile = Buffer.from('x');
    for (let i = 0; i < 40_000; i++) big.addFile(`tiles/${seeded.mapSlug}/9/${i % 200}/${Math.floor(i / 200)}.jpg`, tile);
    const bigZip = path.join(rootB, 'big.zip');
    big.writeZip(bigZip);

    const b = await launch(rootB);
    try {
      const saveFolder = await saveFolderOf(b.page);
      const before = await snapshotFolders(saveFolder);
      const userData = await evalMain(b.app, ({ app }) => app.getPath('userData'));
      const tmpFolder = resolveTmpFolder({ platform: process.platform, getPath: (name) => (name === 'userData' ? userData : os.tmpdir()), appName: 'MaplatEditor' });
      await startImport(b.app, b.page, bigZip);
      await expect(dialogOf(b.page)).toBeVisible({ timeout: 60_000 });
      await b.page.getByTestId('app-import-submit').click();
      // 進み具合の下に「中断」がある。押すと、その場で押せなくなる
      const cancel = b.page.getByTestId('operation-progress-cancel');
      await expect(cancel).toBeVisible({ timeout: 30_000 });
      await expect(cancel).toBeEnabled();
      await shot(b.page, 'case5-progress');
      await cancel.click();
      await expect(b.page.locator('[data-testid="operation-progress-cancel"]:enabled')).toHaveCount(0);
      const notice = await readOperationNotice(b.page, { timeout: 120_000 });
      expect(notice.message).toContain('中断しました');
      expect(notice.message).toContain('何も登録していません');
      await shot(b.page, 'case5-canceled');
      // 何も残らない: アプリ・地図・ベースマップ・POI ソース・ファイル・作業フォルダ
      expect(await appsOf(b.page)).toEqual([]);
      expect(await snapshotFolders(saveFolder)).toEqual(before);
      const maps = await b.page.evaluate(async () => (await window.search.maps({ q: '', page: 1, pageSize: 50 })) as any);
      expect((maps.docs ?? maps.items ?? []).length).toBe(0);
      const baseMaps = await b.page.evaluate(() => window.baseMaps.list());
      expect(baseMaps.filter((item) => item.scope === 'user')).toEqual([]);
      const pois = await b.page.evaluate(() => window.poiSources.list({ query: '', page: 1, pageSize: 50 }));
      expect(pois.items).toHaveLength(0);
      expect(await readdir(path.join(tmpFolder, 'zip')).catch(() => [])).toEqual([]);
    } finally {
      await quitElectronApplication(b.app);
    }
  });

  test('case 6: 取り込みの途中で失敗したら、それまでに登録した地図・POI・画像を戻して、何も残さない', async () => {
    test.setTimeout(300_000);
    const rootA = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-rollback-a-'));
    const rootB = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-rollback-b-'));
    const a = await launch(rootA);
    let seeded: Seeded;
    try {
      seeded = await seedAndExport(a.app, a.page, rootA);
    } finally {
      await quitElectronApplication(a.app);
    }
    // ベースマップの帰属表記を抜く。地図・POI・画像を登録したあと、ベースマップの保存で止まる（確定の前）
    const source = new AdmZip(seeded.zipPath);
    const broken = new AdmZip();
    for (const entry of source.getEntries()) {
      if (entry.isDirectory) continue;
      if (entry.entryName === `maps/${seeded.baseSlug}.json`) {
        const json = JSON.parse(entry.getData().toString('utf8'));
        delete json.attr;
        broken.addFile(entry.entryName, Buffer.from(JSON.stringify(json)));
      } else {
        broken.addFile(entry.entryName, entry.getData());
      }
    }
    const brokenZip = path.join(rootB, 'broken-base.zip');
    broken.writeZip(brokenZip);

    const b = await launch(rootB);
    try {
      const saveFolder = await saveFolderOf(b.page);
      const before = await snapshotFolders(saveFolder);
      await startImport(b.app, b.page, brokenZip);
      const notice = await chooseAndImport(b.page);
      expect(notice.message).toContain('帰属表記');
      expect(await appsOf(b.page)).toEqual([]);
      // 画像のアセットは、取り消すと実体が assets/_trash/ へ退く（エディタの削除と同じ。利用者のデータの保全）。それ以外は何も増えない
      expect((await snapshotFolders(saveFolder)).filter((name) => !name.startsWith('assets/_trash/'))).toEqual(before);
      const maps = await b.page.evaluate(async () => (await window.search.maps({ q: '', page: 1, pageSize: 50 })) as any);
      expect(maps.docs).toHaveLength(0);
      expect((await b.page.evaluate(() => window.baseMaps.list())).filter((item) => item.scope === 'user')).toEqual([]);
      expect((await b.page.evaluate(() => window.poiSources.list({ query: '', page: 1, pageSize: 50 }))).items).toHaveLength(0);
      expect(await b.page.evaluate(() => window.imageAssets.list())).toEqual([]);
      const userData = await evalMain(b.app, ({ app }) => app.getPath('userData'));
      const tmpFolder = resolveTmpFolder({ platform: process.platform, getPath: (name) => (name === 'userData' ? userData : os.tmpdir()), appName: 'MaplatEditor' });
      expect(await readdir(path.join(tmpFolder, 'zip')).catch(() => [])).toEqual([]);
    } finally {
      await quitElectronApplication(b.app);
    }
  });

  // 操作の UI 点検（docs/ui-operation-review.md）の写真と計測。APP_ZIP_IMPORT_SCREENSHOT_DIR を指定したときだけ走る
  test('case 7: 操作の UI 点検の写真と計測（1280×800・390×844）', async () => {
    test.skip(!SHOT_DIR, 'APP_ZIP_IMPORT_SCREENSHOT_DIR を指定したときだけ');
    test.setTimeout(420_000);
    const rootA = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-ui-a-'));
    const rootB = await mkdtemp(path.join(os.tmpdir(), 'maplat-azi-ui-b-'));
    const a = await launch(rootA);
    let seeded: Seeded;
    try {
      seeded = await seedAndExport(a.app, a.page, rootA);
    } finally {
      await quitElectronApplication(a.app);
    }
    const source = new AdmZip(seeded.zipPath);
    const poiName = source.getEntries().find((e) => /^pois\/.+\.geojson$/.test(e.entryName))!.entryName;
    const lacking = new AdmZip();
    const big = new AdmZip(seeded.zipPath);
    for (const entry of source.getEntries()) {
      if (entry.isDirectory) continue;
      const name = entry.entryName;
      if (name === `maps/${seeded.mapSlug}.json` || name.startsWith(`tiles/${seeded.mapSlug}/`) || name.startsWith(`tmbs/${seeded.mapSlug}`)) continue;
      if (name === `maps/${seeded.baseSlug}.json` || name === poiName) continue;
      lacking.addFile(name, entry.getData());
    }
    for (let i = 0; i < 40_000; i++) big.addFile(`tiles/${seeded.mapSlug}/9/${i % 200}/${Math.floor(i / 200)}.jpg`, Buffer.from('x'));
    const lackingZip = path.join(rootB, 'lacking.zip');
    const bigZip = path.join(rootB, 'big.zip');
    lacking.writeZip(lackingZip);
    big.writeZip(bigZip);

    // 窓の最小の寸法を外してから、中身の寸法を合わせる（390×844 を作るため）
    const setSize = (app: ElectronApplication, width: number, height: number) => evalMain(app, ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setMinimumSize(1, 1);
      win.setContentSize(size.width, size.height);
    }, { width, height });
    const rect = (page: Page, testid: string) => page.getByTestId(testid).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) };
    });
    const horizontalShake = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    const measure: Record<string, unknown> = {};

    // 同じ ID が手元にある（A）
    const aa = await launch(rootA);
    try {
      await stubMessageBoxAutoOk(aa.app);
      for (const [label, width, height] of [['pc', 1280, 800], ['sp', 390, 844]] as const) {
        await setSize(aa.app, width, height);
        await startImport(aa.app, aa.page, seeded.zipPath);
        await expect(dialogOf(aa.page)).toBeVisible({ timeout: 30_000 });
        await shot(aa.page, `conflict-${label}`);
        measure[`conflict-${label}`] = { dialog: await rect(aa.page, 'app-import-dialog'), submit: await rect(aa.page, 'app-import-submit'), shake: await horizontalShake(aa.page) };
        await aa.page.getByTestId('app-import-cancel').click();
      }
    } finally {
      await quitElectronApplication(aa.app);
    }

    const b = await launch(rootB);
    try {
      await stubMessageBoxAutoOk(b.app);
      for (const [label, width, height] of [['pc', 1280, 800], ['sp', 390, 844]] as const) {
        await setSize(b.app, width, height);
        await openHash(b.page, '#/applist');
        await expect(b.page.locator('[data-resource-import]')).toBeVisible({ timeout: 30_000 });
        await shot(b.page, `list-${label}`);
        measure[`list-${label}`] = { importButton: await b.page.locator('[data-resource-import]').evaluate((el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left) }; }), shake: await horizontalShake(b.page) };
        // 欠けた参照
        await startImport(b.app, b.page, lackingZip);
        await expect(dialogOf(b.page)).toBeVisible({ timeout: 30_000 });
        await shot(b.page, `missing-${label}`);
        measure[`missing-${label}`] = { submit: await rect(b.page, 'app-import-submit'), allow: await rect(b.page, 'app-import-allow-missing'), shake: await horizontalShake(b.page) };
        await b.page.getByTestId('app-import-allow-missing').check();
        await shot(b.page, `missing-allowed-${label}`);
        await b.page.getByTestId('app-import-cancel').click();
      }
      // 進み具合（中断）と結果
      await setSize(b.app, 1280, 800);
      await startImport(b.app, b.page, bigZip);
      await expect(dialogOf(b.page)).toBeVisible({ timeout: 60_000 });
      await shot(b.page, 'confirm-pc');
      await b.page.getByTestId('app-import-submit').click();
      await expect(b.page.getByTestId('operation-progress-cancel')).toBeVisible({ timeout: 30_000 });
      await shot(b.page, 'progress-pc');
      measure['progress-pc'] = { cancel: await rect(b.page, 'operation-progress-cancel') };
      await b.page.getByTestId('operation-progress-cancel').click();
      await readOperationNotice(b.page, { timeout: 120_000 });
      await shot(b.page, 'canceled-pc');
      await startImport(b.app, b.page, lackingZip);
      await expect(dialogOf(b.page)).toBeVisible({ timeout: 30_000 });
      await b.page.getByTestId('app-import-allow-missing').check();
      await b.page.getByTestId('app-import-submit').click();
      await readOperationNotice(b.page, { timeout: 120_000 });
      await shot(b.page, 'result-pc');
      measure['result-pc'] = { notice: await rect(b.page, 'operation-notice') };
      await setSize(b.app, 390, 844);
      await shot(b.page, 'result-sp');
    } finally {
      await quitElectronApplication(b.app);
    }
    await mkdir(SHOT_DIR!, { recursive: true });
    await writeFile(path.join(SHOT_DIR!, 'measure.json'), JSON.stringify(measure, null, 2));
  });
});

/** 保存フォルダの下のファイルの一覧（取り込みで何も増えていないことを見る） */
async function snapshotFolders(saveFolder: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, rel: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.name === 'maplat.sqlite' || entry.name.startsWith('maplat.sqlite')) continue;
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), next);
      else out.push(next);
    }
  };
  await walk(saveFolder, '');
  return out.sort();
}
