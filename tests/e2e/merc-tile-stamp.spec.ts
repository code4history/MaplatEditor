// メルカトルタイルを作った後に地図を変えたかどうかの印（保存して開き直しても残る）の e2e。
//
//   (a) 作って保存し、開き直しても「生成し直していません」と出ない（書き出しの窓にも、タブにも）。タブは「最新の状態で生成済み」
//   (b) 対応点を変えると「生成し直していません」と出る。元に戻すと、また出ない（結果が同じ三角網のときは「古い」と言わない）
//   (c) 印を残す前に作った地図（印が無い）では、変えたかどうかは分からないと言い、作った日時を添える。「生成し直していません」とは言わない。作り直せる
//   (d) 配る地図 JSON（ZIP の maps/）には印を書かない
//
// 保存のネイティブの確認・保存先の窓は差し替える。タイルの生成は実物（小さな地図）。
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import AdmZip from 'adm-zip';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { launch } from './helpers/launchIsolated';

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
const PNG = `data:image/png;base64,${PNG_BASE64}`;
const STALE_JA = '地図を変えたあと、メルカトルタイルを生成し直していません';
const UNKNOWN_JA = 'このタイルを生成した後に、地図を変えたかどうかは分かりません';

async function seedStrictMap(page: Page, saveFolder: string): Promise<string> {
  const slug = `tile-stamp-${Date.now()}`;
  const toMerc = (x: number, y: number): number[] => [
    15551351.4 + (x / 400) * (15562483.3 - 15551351.4),
    4249117.8 + ((300 - y) / 300) * (4259837.2 - 4249117.8),
  ];
  const gcps = [[[50, 250], toMerc(50, 250)], [[350, 250], toMerc(350, 250)], [[350, 50], toMerc(350, 50)]];
  const seeded = await page.evaluate(async ({ slug: s, gcps: g }) => {
    const mapObject = {
      mapID: s, title: { ja: 'タイルの印の試験' }, officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: '帰属' }, dataAttr: {}, description: {}, license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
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

/** 地図の編集画面を開く（読み込みが済み、対応点の地図が使える所まで） */
async function openMap(page: Page, uid: string): Promise<void> {
  await page.evaluate((target) => { location.hash = `#/mapedit?uid=${target}`; }, uid);
  await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60_000 });
  await page.evaluate((png) => { (window as any).testDebug.mapData.value.url_ = png; }, PNG);
  const outcome = await page.evaluate(() => Promise.race([
    (window as any).testDebug.loadMapTiles().then(() => 'fulfilled', () => 'rejected'),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 30_000)),
  ]));
  expect(outcome).toBe('fulfilled');
  await page.waitForFunction(() => !!(window as any).testDebug.illstMapInfo().source, undefined, { timeout: 60_000 });
}

/** 保存して、保存済みになるまで待つ */
async function saveAndWait(page: Page): Promise<void> {
  await page.getByTestId('editor-save').click();
  await expect.poll(() => page.evaluate(() => (window as any).testDebug.isDirty.value), { timeout: 60_000 }).toBe(false);
}

/** 開き直す: 一覧へ出て、同じ地図をもう一度開く（保存した文書から読み直す） */
async function reopen(page: Page, uid: string): Promise<void> {
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await openMap(page, uid);
}

/** 書き出しの窓を開いて MBTiles を選び、書き出す所の知らせ（あれば）を返す。窓は閉じる */
async function stampNoticeInExport(page: Page): Promise<{ text: string; stamp: string | null } | null> {
  await page.locator('[data-editor-action="export"]').click();
  const choice = page.getByTestId('map-export-options');
  await expect(choice).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('map-export-format-mbtiles').check();
  await expect(page.getByTestId('map-export-mbtiles-loading')).toHaveCount(0, { timeout: 30_000 });
  const notice = page.getByTestId('map-export-mbtiles-stale');
  const found = (await notice.count()) > 0
    ? { text: (await notice.innerText()).replace(/\s+/g, ' '), stamp: await notice.getAttribute('data-tile-stamp') }
    : null;
  await page.getByTestId('map-export-options-cancel').click();
  await expect(choice).toHaveCount(0);
  return found;
}

async function generateTiles(page: Page): Promise<void> {
  await page.getByTestId('map-tab-merc').click();
  const generate = page.getByTestId('merc-generate-button');
  await expect(generate).toBeEnabled({ timeout: 30_000 });
  await generate.click();
  const ok = page.getByTestId('operation-progress-dialog').getByRole('button', { name: 'OK' });
  await expect(ok).toBeEnabled({ timeout: 120_000 });
  await ok.click();
  await expect(page.getByTestId('operation-progress-dialog')).toHaveCount(0);
}

/** 対応点の CSV で、対応点を入れ替える（同じ画像上の位置で、経緯度をずらす）。確認の画面で「置き換え」を選ぶ */
async function replaceGcpsWithShiftedCsv(page: Page, app: ElectronApplication, dir: string, lngShift: number): Promise<void> {
  const rows = [
    ['pixel_x', 'pixel_y', 'lng', 'lat'],
    [50, 250, 139.70 + lngShift, 35.60],
    [350, 250, 139.80 + lngShift, 35.60],
    [350, 50, 139.80 + lngShift, 35.70],
  ];
  const file = path.join(dir, `shift-${lngShift}.csv`);
  await writeFile(file, rows.map((row) => row.join(',')).join('\n'));
  await evalMain(app, ({ dialog }, selected: string) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selected] })) as typeof dialog.showOpenDialog;
  }, file);
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('map-function-select').selectOption('csv');
  await page.getByTestId('map-edit-gcp-csv-pick').click();
  await expect(page.getByTestId('gcp-csv-dialog')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('gcp-csv-mode-replace').check();
  await page.getByTestId('gcp-csv-submit').click();
  await expect(page.getByTestId('gcp-csv-dialog')).toHaveCount(0);
}

test('タイルの印: 作って保存し開き直しても「生成し直していません」と出ない。対応点を変えると出る。印が無い地図では言い切らない。配る地図 JSON には書かない', async () => {
  test.setTimeout(480_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-tile-stamp-'));
  const { app, page } = await launch(root);
  try {
    await page.evaluate(() => window.settings.set('lang', 'ja'));
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await evalMain(app, ({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    });
    const saveFolder = await page.evaluate(() => window.settings.get('saveFolder'));
    const uid = await seedStrictMap(page, saveFolder);
    await openMap(page, uid);

    // (a) 作って保存し、開き直す
    await generateTiles(page);
    await saveAndWait(page);
    expect(await page.evaluate(() => typeof (window as any).testDebug.mapData.value.wmtsHash)).toBe('string');
    await reopen(page, uid);
    expect(await page.evaluate(() => typeof (window as any).testDebug.mapData.value.wmtsHash), '保存した文書に印が残っている').toBe('string');
    await page.getByTestId('map-tab-merc').click();
    await expect(page.getByTestId('merc-generate-button')).toBeDisabled();
    await expect(page.getByTestId('merc-generate-reason-up-to-date')).toBeVisible();
    expect(await stampNoticeInExport(page), '開き直しても、変えていない地図には何も出ない').toBeNull();
    expect(await page.evaluate(() => (window as any).testDebug.isDirty.value), '開き直しただけでは未保存にならない').toBe(false);

    // (b) 対応点を入れ替える → 生成し直していません。元に戻す → 出ない
    await replaceGcpsWithShiftedCsv(page, app, root, 0.05);
    const stale = await stampNoticeInExport(page);
    expect(stale?.stamp).toBe('stale');
    expect(stale?.text).toContain(STALE_JA);
    await page.getByTestId('map-tab-gcps').click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await stampNoticeInExport(page)) === null, { timeout: 30_000 }).toBe(true);

    // (d) 配る ZIP の map JSON に、印を書かない（保存した文書には印がある）
    const zip = path.join(root, 'out.zip');
    await evalMain(app, ({ dialog }, out: string) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: out })) as typeof dialog.showSaveDialog;
    }, zip);
    await page.locator('[data-editor-action="export"]').click();
    await expect(page.getByTestId('map-export-options')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('map-export-options-confirm').click();
    const exportOk = page.getByTestId('operation-progress-dialog').getByRole('button', { name: 'OK' });
    await expect(exportOk).toBeEnabled({ timeout: 120_000 });
    await exportOk.click();
    const entries = new AdmZip(zip).getEntries().filter((entry) => /^maps\/.+\.json$/.test(entry.entryName));
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) expect(JSON.parse(entry.getData().toString('utf8')), entry.entryName).not.toHaveProperty('wmtsHash');
    const savedHash = await page.evaluate(async (target) => (await window.mapedit.request(target))?.wmtsHash, uid);
    expect(typeof savedHash, '保存した文書（配らない側）には印が残っている').toBe('string');

    // (c) 印が無い地図: 印を消して保存し、開き直す
    await page.evaluate(() => { (window as any).testDebug.mapData.value.wmtsHash = undefined; (window as any).testDebug.documentEdited(); });
    await saveAndWait(page);
    await reopen(page, uid);
    expect(await page.evaluate(() => (window as any).testDebug.mapData.value.wmtsHash ?? null)).toBeNull();
    const unknown = await stampNoticeInExport(page);
    expect(unknown?.stamp).toBe('unknown');
    expect(unknown?.text).toContain(UNKNOWN_JA);
    expect(unknown?.text, '作った日時を添える').toMatch(/生成した日時: \d{4}/);
    expect(unknown?.text, '印が無いときに「生成し直していません」と言い切らない').not.toContain(STALE_JA);
    await page.getByTestId('map-tab-merc').click();
    await expect(page.getByTestId('merc-generate-button'), '印が無い地図でも、作り直せる').toBeEnabled();
  } finally {
    await quitElectronApplication(app);
  }
});
