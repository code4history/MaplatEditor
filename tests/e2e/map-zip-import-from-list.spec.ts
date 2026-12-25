// 地図データの ZIP のインポート（地図の一覧から）と、書き出しの失敗・取り消しの出方。
//
// 固定すること（アプリの ZIP のインポートと同じ形）:
//   (1) 選ぶ窓を取り消す … 何も出さず、一覧のまま（空の新規地図の画面へ移らない）
//   (2) 選び違い（アプリの ZIP）・壊れたファイル … 理由を一覧の上に出し、一覧のまま。何も登録しない
//   (3) 中断 … 進み具合の「中断」で止め、「何も登録していません」と出る。一覧のまま、地図・作業フォルダが何も残らない
//   (4) 同じ ID … 別の ID で登録し、結果に元の ID と新しい ID を書く。成功したときだけ編集画面へ移る
//   (5) ZIP の書き出しが書けない場所へ … 理由と次の手を出し、棒は出さず ⚠ と赤い文字。作業用の置き場に ZIP を残さない
//   (6) 書き出しの保存先を選ばずに閉じる … 何も出さず、元の画面に戻る（OK の要る窓を出さない）
// 写真は MAP_ZIP_IMPORT_SHOT_DIR を指定したときだけ撮る。
import { expect, test, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { resolveTmpFolder } from '../../electron/utils/tmpFolder';
import { launch, openHash, saveFolderOf, seedFullMap, stubMessageBoxAutoOk } from './helpers/mapPackage';

type Launched = Awaited<ReturnType<typeof launch>>;

const SUCCESS = /地図「.*」（ID: .+）をインポートしました。/;

async function stubOpenDialog(app: Launched['app'], filePath: string | null): Promise<void> {
  await evalMain(app, async ({ dialog }, picked) => {
    dialog.showOpenDialog = (async () => (picked
      ? { canceled: false, filePaths: [picked] }
      : { canceled: true, filePaths: [] })) as typeof dialog.showOpenDialog;
  }, filePath);
}

async function stubSaveDialog(app: Launched['app'], filePath: string | null): Promise<void> {
  await evalMain(app, async ({ dialog }, out) => {
    dialog.showSaveDialog = (async () => (out
      ? { canceled: false, filePath: out }
      : { canceled: true, filePath: undefined })) as typeof dialog.showSaveDialog;
  }, filePath);
}

/** 一覧に載っている地図の ID（slug）の並び */
async function listedSlugs(page: Page): Promise<string[]> {
  return page.evaluate(async () => (await window.maplist.request('', 1, 100)).docs.map((d: { mapID: string }) => d.mapID).sort());
}

/** 取り込みの作業用の置き場（tmpFolder/zip）に残っているもの */
async function tmpFolderOf(app: Launched['app']): Promise<string> {
  const userData = await evalMain(app, ({ app: electronApp }) => electronApp.getPath('userData'));
  return resolveTmpFolder({ platform: process.platform, getPath: (name) => (name === 'userData' ? userData : os.tmpdir()), appName: 'MaplatEditor' });
}
async function workFolderLeftovers(app: Launched['app']): Promise<string[]> {
  const dir = path.join(await tmpFolderOf(app), 'zip');
  return existsSync(dir) ? readdir(dir) : [];
}

async function exportMapZip(app: Launched['app'], page: Page, mapUid: string, outZip: string): Promise<void> {
  await stubSaveDialog(app, outZip);
  await openHash(page, `#/mapedit?uid=${mapUid}`);
  await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30000 });
  await page.locator('[data-editor-action="export"]').click();
  await page.getByTestId('map-export-options-confirm').click();
  await expect(page.locator('[data-editor-busy-overlay]')).toBeHidden({ timeout: 120000 });
  const ok = page.locator('.modal.d-block').getByRole('button', { name: 'OK' });
  await ok.click({ timeout: 30000 }).catch(() => {});
  await expect(page.locator('.modal.d-block')).toHaveCount(0, { timeout: 20000 });
}

async function startListImport(app: Launched['app'], page: Page, picked: string | null): Promise<void> {
  await stubOpenDialog(app, picked);
  await openHash(page, '#/maplist');
  const button = page.locator('[data-resource-import]');
  await expect(button).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('operation-progress-dialog')).toHaveCount(0);
  await button.click();
}

test.describe('地図データの ZIP のインポート（一覧から）', () => {
  test('取り消し・選び違い・中断・同じ ID の 4 つの道で、一覧と置き場に何も残らず、成功したときだけ編集画面へ移る', async () => {
    test.setTimeout(420_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-mapzip-list-'));
    const shotDir = process.env.MAP_ZIP_IMPORT_SHOT_DIR;
    if (shotDir) await mkdir(shotDir, { recursive: true });
    const { app, page } = await launch(e2eRoot);
    const shot = async (name: string) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); };
    try {
      await stubMessageBoxAutoOk(app);
      const seeded = await seedFullMap(app, page, await saveFolderOf(page), e2eRoot, { prefix: 'ml', title: 'ML 地図' });
      const zipPath = path.join(e2eRoot, 'ml-map.zip');
      await exportMapZip(app, page, seeded.mapUid, zipPath);

      const slugsBefore = await listedSlugs(page);
      expect(slugsBefore).toEqual([seeded.mapSlug]);
      const saveFolder = await saveFolderOf(page);
      const tilesBefore = await readdir(path.join(saveFolder, 'tiles')).catch(() => [] as string[]);

      // ---- (1) 選ぶ窓を取り消す: 何も出さず、一覧のまま ----
      await startListImport(app, page, null);
      await expect(page.locator('.resource-list__toolbar')).toBeVisible();
      await expect(page.getByTestId('operation-progress-dialog')).toHaveCount(0);
      await expect(page.getByTestId('operation-notice')).toHaveCount(0);
      expect(await page.evaluate(() => location.hash)).toContain('#/maplist');
      await expect(page.getByTestId('map-title')).toHaveCount(0);
      await shot('1-cancel-file-dialog');

      // ---- (2a) アプリの ZIP を選び違えた: 理由を一覧の上に出す ----
      const { default: AdmZip } = await import('adm-zip');
      const appZip = new AdmZip();
      appZip.addFile('apps/sample-app.json', Buffer.from(JSON.stringify({ appName: { ja: '見本アプリ' } })));
      const appZipPath = path.join(e2eRoot, 'mistaken-app.zip');
      appZip.writeZip(appZipPath);
      await startListImport(app, page, appZipPath);
      await expect(page.getByTestId('operation-notice')).toContainText('この ZIP はアプリのデータです', { timeout: 30000 });
      await expect(page.getByTestId('operation-notice')).toHaveAttribute('data-diagnostic-severity', 'danger');
      expect(await page.evaluate(() => location.hash)).toContain('#/maplist');
      await expect(page.getByTestId('map-title')).toHaveCount(0);
      await shot('2-app-zip-mistaken');

      // ---- (2b) 壊れたファイル ----
      const brokenPath = path.join(e2eRoot, 'broken.zip');
      await writeFile(brokenPath, 'これは ZIP ではありません');
      await startListImport(app, page, brokenPath);
      await expect(page.getByTestId('operation-notice')).toContainText('壊れている', { timeout: 30000 });
      expect(await page.evaluate(() => location.hash)).toContain('#/maplist');
      expect(await listedSlugs(page)).toEqual(slugsBefore);
      expect(await workFolderLeftovers(app)).toEqual([]);

      // ---- (3) 中断: 小さなファイルを大量に含む ZIP（展開に時間がかかる）で、進み具合の「中断」を押す ----
      const many = new AdmZip(zipPath);
      for (let i = 0; i < 40_000; i++) many.addFile(`tiles/${seeded.mapSlug}/19/${i}/0.png`, Buffer.from([i & 255]));
      const manyPath = path.join(e2eRoot, 'many-files.zip');
      many.writeZip(manyPath);
      await startListImport(app, page, manyPath);
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toBeVisible({ timeout: 30000 });
      await expect(progress).toContainText('地図データをインポートしています');
      const cancel = progress.getByTestId('operation-progress-cancel');
      await expect(cancel).toBeEnabled();
      await shot('3-progress');
      await cancel.click();
      await expect(progress).toBeHidden({ timeout: 120000 });
      await expect(page.getByTestId('operation-notice')).toContainText('地図データのインポートを中断しました。何も登録していません。', { timeout: 30000 });
      expect(await page.evaluate(() => location.hash)).toContain('#/maplist');
      await expect(page.getByTestId('map-title')).toHaveCount(0);
      expect(await listedSlugs(page)).toEqual(slugsBefore);
      expect(await readdir(path.join(saveFolder, 'tiles')).catch(() => [] as string[])).toEqual(tilesBefore);
      expect(await workFolderLeftovers(app)).toEqual([]);
      await shot('3-interrupted');

      // ---- (4) 同じ ID: 別の ID で登録し、元の ID と新しい ID を結果に書く。成功したときだけ編集画面へ移る ----
      await startListImport(app, page, zipPath);
      await expect(page.getByTestId('map-title')).toHaveValue('ML 地図', { timeout: 120000 });
      const expectedSlug = `${seeded.mapSlug}-2`;
      const notice = page.getByTestId('operation-notice');
      await expect(notice).toContainText(`ID: ${expectedSlug}`);
      await expect(notice).toContainText(`同じ ID「${seeded.mapSlug}」の地図が既存にあるため、「${expectedSlug}」の ID で登録しました。既存の地図は変えていません。`);
      await expect(notice.locator('.editor-diagnostic__item--success')).toHaveCount(1);
      await expect(notice.locator('.editor-diagnostic__item--warning')).toHaveCount(0);
      await expect(page.getByText(SUCCESS)).toBeVisible();
      expect(await page.evaluate(() => location.hash)).toContain('#/mapedit?uid=');
      expect(await listedSlugs(page)).toEqual([seeded.mapSlug, expectedSlug].sort());
      expect(await workFolderLeftovers(app)).toEqual([]);
      await shot('4-imported');
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('ZIP の書き出しが書けない場所へ向かうと、理由と次の手が出て、棒は出ない。保存先を選ばずに閉じると何も出ない', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-zip-export-fail-'));
    const shotDir = process.env.MAP_ZIP_IMPORT_SHOT_DIR;
    if (shotDir) await mkdir(shotDir, { recursive: true });
    const { app, page } = await launch(e2eRoot);
    const shot = async (name: string) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); };
    try {
      await stubMessageBoxAutoOk(app);
      const seeded = await seedFullMap(app, page, await saveFolderOf(page), e2eRoot, { prefix: 'ze', title: 'ZE 地図' });
      await openHash(page, `#/mapedit?uid=${seeded.mapUid}`);
      await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30000 });

      // (6) 保存先を選ばずに閉じる: OK の要る窓を出さず、元の画面に戻る
      await stubSaveDialog(app, null);
      await page.locator('[data-editor-action="export"]').click();
      await page.getByTestId('map-export-options-confirm').click();
      await expect(page.getByTestId('map-export-options')).toBeHidden();
      await expect(page.getByTestId('operation-progress-dialog')).toHaveCount(0, { timeout: 30000 });
      await expect(page.locator('.modal.d-block')).toHaveCount(0);
      await expect(page.getByText('キャンセルされました。')).toHaveCount(0);
      await expect(page.getByTestId('operation-notice')).toHaveCount(0);

      // (5) 書けない場所: ファイルの下にフォルダを作れない（ENOTDIR）
      const blocker = path.join(e2eRoot, 'blocker');
      await writeFile(blocker, 'file');
      await stubSaveDialog(app, path.join(blocker, 'sub', 'out.zip'));
      await page.locator('[data-editor-action="export"]').click();
      await page.getByTestId('map-export-options-confirm').click();
      const dialog = page.getByTestId('operation-progress-dialog');
      await expect(dialog).toContainText('保存先のフォルダに書き込めません', { timeout: 60000 });
      // 失敗は、棒を出さず、⚠ と赤い文字で出す（端まで伸びた青い棒は成功と同じに見える）
      await expect(dialog.locator('[data-failed="true"]')).toHaveCount(1);
      await expect(dialog.locator('.progress')).toHaveCount(0);
      await expect(dialog.locator('.bi-exclamation-octagon')).toHaveCount(1);
      await shot('5-zip-export-not-writable');
      // 作業用の置き場に、完成した ZIP を残さない
      const tmpFolder = await tmpFolderOf(app);
      // （置き場の名前の決め方は OS ごとに違う。見つからないときは、残りも無い）
      expect((await readdir(tmpFolder).catch(() => [] as string[])).filter((name) => name.endsWith('.zip'))).toEqual([]);
      await dialog.getByRole('button', { name: 'OK' }).click();
      await expect(page.locator('.modal.d-block')).toHaveCount(0, { timeout: 20000 });
    } finally {
      await quitElectronApplication(app);
    }
  });
});
