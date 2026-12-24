// MBTiles の書き出し（Editor#95）の実 UI。
//
//   (a) メルカトルタイルがまだ無い地図: 形式で MBTiles を選ぶと理由が出て、エクスポートは押せない。
//       「メルカトルタイルを作る」で窓が閉じ、メルカトルタイルのタブへ移る
//   (b) タイルのある地図: MBTiles を選んで書き出すと、規格どおりの 1 ファイルができる。
//       読む側の視点（z/x/y で引く）で、元のタイルのファイルと byte で一致する。metadata に出典とライセンスが入る
//   (c) 書き出しの途中で中断すると、ファイルも作業用のファイルも残らない（前からあった同名のファイルは触らない）
//   (d) 帰属表記の無いタイルセットは、選べるが書き出せない（理由が出る）。タイルセットが複数あれば選べる
//   (e) 既定の ZIP の書き出しは、形式の選択を足しても従来どおり（形式は ZIP が既定で、開き直すと ZIP へ戻る）
//
// 保存先のネイティブダイアログは差し替える（前例 tests/e2e/export-options.spec.ts）。
// MBTILES_SHOT_DIR を付けると、操作の UI 点検の写真（1280×800・390×844）をそこへ撮る。
import { expect, test, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { launch, openHash, saveFolderOf, stubMessageBoxAutoOk } from './helpers/mapPackage';
import { evalMain } from './helpers/evalMain';

type Launched = Awaited<ReturnType<typeof launch>>;

const TILES: Array<[number, number, number]> = [
  [14, 14550, 6452], [14, 14551, 6452], [14, 14550, 6453],
  [13, 7275, 3226], [13, 7275, 3227],
  [12, 3637, 1613],
];

async function seedMapWithMercSet(page: Page, saveFolder: string, options: { withTiles: boolean; attr: string }): Promise<{ mapUid: string; setUid: string; setSlug: string; tiles: Array<{ z: number; x: number; y: number; data: Buffer }> }> {
  const slug = `mb-${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
  const seeded = await page.evaluate(async ({ slug, attr }) => {
    const saved = await window.mapedit.save({ slug, mapObject: {
      mapID: slug, title: { ja: '見本の古地図' }, label: {},
      officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: '見本博物館' }, dataAttr: {}, description: {}, license: 'PD', dataLicense: 'CC BY-SA',
      reference: '', url: '', lang: 'ja', imageExtension: 'png', width: 400, height: 300,
      gcps: [[[0, 0], [135.0, 35.1]], [[400, 0], [135.1, 35.1]], [[200, 300], [135.05, 35.0]]], edges: [], sub_maps: [], strictMode: 'loose', vertexMode: 'plain', status: 'New',
    }, tins: [] });
    if (!saved || saved.result !== 'Success') throw new Error(`map seed failed: ${JSON.stringify(saved)}`);
    const setSlug = `${slug}-merc`;
    const set = await window.baseMaps.saveUser({
      slug: setSlug, create: true, uid: crypto.randomUUID(),
      tms: {
        kind: 'merc', lang: 'ja', title: { ja: '見本の古地図 メルカトルタイル' }, label: { ja: '見本の古地図 メルカトルタイル' },
        attr: { ja: attr || 'placeholder' }, dataAttr: {}, license: 'CC BY 4.0', dataLicense: '',
        licenseNote: { ja: '館蔵' }, dataLicenseNote: {}, url: '', minZoom: 12, maxZoom: 14,
        thumbnail: '', coverageLngLats: null, tileJsonSourceUrl: null, sourceMapUid: saved.uid,
      },
    });
    if (!set?.uid) throw new Error(`merc set seed failed: ${JSON.stringify(set)}`);
    return { mapUid: saved.uid as string, setUid: set.uid as string, setSlug };
  }, { slug, attr: options.attr });

  if (!options.attr) {
    // 以前の版で作られた、帰属表記の無いベースマップ。今の保存の入口は空の出典を断るので、保存済みの行を直接書き換える
    const db = new DatabaseSync(path.join(saveFolder, 'maplat.sqlite'));
    db.exec('PRAGMA busy_timeout = 10000');
    // 検索用の索引を更新する仕掛け（保存の入口が登録する関数を使う）が働くので、この接続では何もしない関数を足す
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        db.prepare("UPDATE base_maps SET data_json = json_set(data_json, '$.attr', json('{}')) WHERE uid = ?").run(seeded.setUid);
        break;
      } catch (error) {
        const missing = /no such function: (\w+)/.exec(String((error as Error).message))?.[1];
        if (!missing) throw error;
        db.function(missing, { varargs: true }, () => '');
      }
    }
    db.close();
  }
  const tiles: Array<{ z: number; x: number; y: number; data: Buffer }> = [];
  if (options.withTiles) {
    const { Jimp } = await import('jimp');
    const root = path.join(saveFolder, 'merc', seeded.setUid);
    let i = 0;
    for (const [z, x, y] of TILES) {
      const file = path.join(root, String(z), String(x), `${y}.png`);
      await mkdir(path.dirname(file), { recursive: true });
      // 色が違えば中身も違う（取り違えると byte が合わない）
      await new Jimp({ width: 256, height: 256, color: ((40 + i * 37) << 24 | (200 - i * 25) << 16 | (90 + i * 11) << 8 | 0xff) >>> 0 }).write(file as `${string}.png`);
      tiles.push({ z, x, y, data: await readFile(file) });
      i++;
    }
    await writeFile(path.join(root, 'tilejson.json'), JSON.stringify({ tilejson: '3.0.0', tiles: ['{z}/{x}/{y}.png'], minzoom: 12, maxzoom: 14 }));
  }
  return { ...seeded, tiles };
}

async function stubSaveDialog(app: Launched['app'], file: string): Promise<void> {
  await evalMain(app, async ({ dialog }, out) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: out })) as typeof dialog.showSaveDialog;
  }, file);
}

async function openExport(page: Page, mapUid: string): Promise<void> {
  // 一覧を経由して開き直す（前の地図で開いたタブを引き継がない）
  await openHash(page, '#/maplist');
  await expect(page.locator('[data-resource-import]')).toBeVisible({ timeout: 30000 });
  await openHash(page, `#/mapedit?uid=${mapUid}`);
  await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30000 });
  await page.locator('[data-editor-action="export"]').click();
  await expect(page.getByTestId('map-export-options')).toBeVisible({ timeout: 30000 });
}

async function closeFinishedModals(page: Page): Promise<void> {
  const dialog = page.getByTestId('operation-progress-dialog');
  if (await dialog.count()) {
    await dialog.getByRole('button', { name: 'OK' }).click({ timeout: 30000 }).catch(() => {});
  }
  await expect(page.getByTestId('operation-progress-dialog')).toHaveCount(0, { timeout: 20000 });
}

async function resize(app: Launched['app'], width: number, height: number): Promise<void> {
  await evalMain(app, ({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

test.describe('MBTiles の書き出し', () => {
  test('(a)〜(e) タイルが無い案内・書き出し（規格どおり）・中断・帰属表記なし・ZIP は従来どおり', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-mbtiles-'));
    const shotDir = process.env.MBTILES_SHOT_DIR;
    if (shotDir) await mkdir(shotDir, { recursive: true });
    const { app, page } = await launch(e2eRoot);
    const shot = async (name: string) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); };
    try {
      await stubMessageBoxAutoOk(app);
      const saveFolder = await saveFolderOf(page);

      // ---- (a) タイルがまだ無い地図 ----
      const none = await seedMapWithMercSet(page, saveFolder, { withTiles: false, attr: '見本博物館' });
      await openExport(page, none.mapUid);
      // 形式の既定は ZIP。中身の選択（従来の窓）がそのまま見える
      await expect(page.getByTestId('map-export-format-zip')).toBeChecked();
      await expect(page.getByTestId('map-export-option-tiles')).toBeVisible();
      await expect(page.getByTestId('map-export-mbtiles')).toHaveCount(0);
      await shot('1280-1-dialog-default');
      await page.getByTestId('map-export-format-mbtiles').check();
      await expect(page.getByTestId('map-export-option-tiles')).toBeHidden();
      const noTiles = page.getByTestId('map-export-mbtiles-no-tiles');
      await expect(noTiles).toBeVisible();
      await expect(noTiles).toContainText('メルカトルタイルをまだ作っていません');
      await expect(page.getByTestId('map-export-options-confirm')).toBeDisabled();
      await shot('1280-2-dialog-no-tiles');
      await page.getByTestId('map-export-mbtiles-make-tiles').click();
      await expect(page.getByTestId('map-export-options')).toBeHidden();
      await expect(page.getByTestId('merc-generate-button')).toBeVisible({ timeout: 10000 });
      await shot('1280-3-merc-tab');

      // ---- (b) タイルのある地図 ----
      const seeded = await seedMapWithMercSet(page, saveFolder, { withTiles: true, attr: '見本博物館' });
      const outFile = path.join(e2eRoot, 'out', 'sample.mbtiles');
      await mkdir(path.dirname(outFile), { recursive: true });
      await stubSaveDialog(app, outFile);
      await openExport(page, seeded.mapUid);
      // マウスを使わず、矢印キーで形式を選び、Tab だけでエクスポートへ届いて Enter で実行できる
      await page.getByTestId('map-export-format-zip').focus();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('map-export-format-mbtiles')).toBeChecked();
      await expect(page.getByTestId('map-export-mbtiles-source-name')).toContainText('見本の古地図 メルカトルタイル');
      await expect(page.getByTestId('map-export-options-confirm')).toBeEnabled();
      // 地図を変えていない（タイルは最新）ので、作り直しの注意は出ない
      await expect(page.getByTestId('map-export-mbtiles-stale')).toHaveCount(0);
      await shot('1280-4-dialog-ready');
      let reached = false;
      for (let i = 0; i < 8 && !reached; i++) {
        await page.keyboard.press('Tab');
        reached = await page.getByTestId('map-export-options-confirm').evaluate((el) => el === document.activeElement);
      }
      expect(reached, 'Tab だけでエクスポートのボタンへ届く').toBe(true);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('operation-progress-dialog')).toContainText('MBTiles にエクスポートしました（タイル 6 枚）。', { timeout: 60000 });
      await shot('1280-5-done');
      await closeFinishedModals(page);

      expect(existsSync(outFile)).toBe(true);
      expect(await readdir(path.dirname(outFile))).toEqual(['sample.mbtiles']);
      const db = new DatabaseSync(outFile, { readOnly: true });
      const read = (z: number, x: number, y: number) => {
        const row = db.prepare('SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?').get(z, x, 2 ** z - 1 - y) as { tile_data: Uint8Array } | undefined;
        return row ? Buffer.from(row.tile_data) : null;
      };
      for (const t of seeded.tiles) {
        const got = read(t.z, t.x, t.y);
        expect(got, `${t.z}/${t.x}/${t.y} が z/x/y で引ける`).not.toBeNull();
        expect(got!.equals(t.data), `${t.z}/${t.x}/${t.y} は元のファイルと byte で一致`).toBe(true);
      }
      expect((db.prepare('SELECT count(*) AS n FROM tiles').get() as { n: number }).n).toBe(TILES.length);
      const meta = Object.fromEntries((db.prepare('SELECT name, value FROM metadata').all() as Array<{ name: string; value: string }>).map((r) => [r.name, r.value]));
      expect(meta.name).toBe('見本の古地図 メルカトルタイル');
      expect(meta.format).toBe('png');
      expect(meta.minzoom).toBe('12');
      expect(meta.maxzoom).toBe('14');
      expect(meta.type).toBe('overlay');
      // 出典とライセンスから作る（落とさない）
      expect(meta.attribution).toBe('見本博物館 (CC BY 4.0 館蔵)');
      const bounds = meta.bounds.split(',').map(Number);
      expect(bounds).toHaveLength(4);
      // z=14 の x 14550〜14551・y 6452〜6453 の外枠（標準のタイル座標→経緯度）
      const lon = (x: number, z: number) => x / 2 ** z * 360 - 180;
      const lat = (y: number, z: number) => { const n = Math.PI - 2 * Math.PI * y / 2 ** z; return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))); };
      expect(bounds[0]).toBeCloseTo(lon(14550, 14), 5);
      expect(bounds[2]).toBeCloseTo(lon(14552, 14), 5);
      expect(bounds[3]).toBeCloseTo(lat(6452, 14), 5);
      expect(bounds[1]).toBeCloseTo(lat(6454, 14), 5);
      expect((db.prepare('PRAGMA application_id').get() as { application_id: number }).application_id).toBe(0x4d504258);
      db.close();

      // ---- (c) 書き出しの途中で中断する（保存先の選択で止めておき、その間に「中断」を押す） ----
      const cancelOut = path.join(e2eRoot, 'out', 'cancel.mbtiles');
      await writeFile(cancelOut, 'before');
      await evalMain(app, async ({ dialog }, out) => {
        dialog.showSaveDialog = (async () => {
          await new Promise<void>((resolve) => { (globalThis as any).__mbtilesRelease = resolve; });
          return { canceled: false, filePath: out };
        }) as typeof dialog.showSaveDialog;
      }, cancelOut);
      await openExport(page, seeded.mapUid);
      await page.getByTestId('map-export-format-mbtiles').check();
      await page.getByTestId('map-export-options-confirm').click();
      const cancelButton = page.getByTestId('operation-progress-cancel');
      await expect(cancelButton).toBeVisible({ timeout: 15000 });
      await expect(cancelButton).toHaveText('中断');
      await shot('1280-6-progress');
      await cancelButton.click();
      await expect(page.locator('[data-testid="operation-progress-cancel"]:enabled')).toHaveCount(0);
      await evalMain(app, () => { (globalThis as any).__mbtilesRelease?.(); });
      await expect(page.getByTestId('operation-progress-dialog')).toContainText('MBTiles のエクスポートを中断しました。ファイルは作っていません。', { timeout: 30000 });
      await shot('1280-7-interrupted');
      await closeFinishedModals(page);
      expect(await readdir(path.dirname(cancelOut))).toEqual(['cancel.mbtiles', 'sample.mbtiles']);
      expect(await readFile(cancelOut, 'utf8')).toBe('before');

      // ---- (d) 帰属表記の無いタイルセット（あわせて、タイルセットが複数あれば選べる） ----
      const noAttr = await seedMapWithMercSet(page, saveFolder, { withTiles: true, attr: '' });
      await openExport(page, noAttr.mapUid);
      await page.getByTestId('map-export-format-mbtiles').check();
      await expect(page.getByTestId('map-export-mbtiles-no-attribution')).toBeVisible();
      await expect(page.getByTestId('map-export-mbtiles-no-attribution')).toContainText('帰属表記がありません');
      await expect(page.getByTestId('map-export-options-confirm')).toBeDisabled();
      await shot('1280-8-dialog-no-attribution');
      await page.getByTestId('map-export-options-cancel').click();
      await expect(page.getByTestId('map-export-options')).toBeHidden();
      // 2 つ目のタイルセット（同じ地図から）を足すと選択肢が出る
      await page.evaluate(async ({ mapUid }) => {
        const set = await window.baseMaps.saveUser({
          slug: `second-${Date.now()}`, create: true, uid: crypto.randomUUID(),
          tms: {
            kind: 'merc', lang: 'ja', title: { ja: '二つ目のタイルセット' }, label: { ja: '二つ目のタイルセット' },
            attr: { ja: '二つ目の出典' }, dataAttr: {}, license: '', dataLicense: '', licenseNote: {}, dataLicenseNote: {},
            url: '', minZoom: 12, maxZoom: 14, thumbnail: '', coverageLngLats: null, tileJsonSourceUrl: null, sourceMapUid: mapUid,
          },
        });
        if (!set?.uid) throw new Error('second set failed');
      }, { mapUid: noAttr.mapUid });
      await openExport(page, noAttr.mapUid);
      await page.getByTestId('map-export-format-mbtiles').check();
      await expect(page.getByTestId('map-export-mbtiles-source')).toBeVisible();
      await expect(page.getByTestId('map-export-mbtiles-source').locator('option')).toHaveCount(2);
      await page.getByTestId('map-export-options-cancel').click();

      // ---- (e) ZIP は従来どおり。開き直すと形式は ZIP へ戻る ----
      const zipOut = path.join(e2eRoot, 'out', 'plain.zip');
      await stubSaveDialog(app, zipOut);
      await openExport(page, seeded.mapUid);
      await expect(page.getByTestId('map-export-format-zip')).toBeChecked();
      await expect(page.getByTestId('map-export-option-tiles')).toBeChecked();
      await page.getByTestId('map-export-options-confirm').click();
      await expect(page.locator('[data-editor-busy-overlay]')).toBeHidden({ timeout: 120000 });
      await expect(page.getByTestId('operation-progress-dialog')).toContainText('エクスポートに成功しました。', { timeout: 30000 });
      await closeFinishedModals(page);
      expect(existsSync(zipOut)).toBe(true);

      // ---- 狭い画面（390×844）でも窓の操作が最後まで届く ----
      if (shotDir) {
        await resize(app, 390, 844);
        await openExport(page, seeded.mapUid);
        await page.getByTestId('map-export-format-mbtiles').check();
        await shot('390-1-dialog-ready');
        const box = await page.getByTestId('map-export-options-confirm').boundingBox();
        expect(box && box.y + box.height <= 844).toBe(true);
        await page.getByTestId('map-export-options-cancel').click();
        await openExport(page, none.mapUid);
        await page.getByTestId('map-export-format-mbtiles').check();
        await shot('390-2-dialog-no-tiles');
      }
    } finally {
      await quitElectronApplication(app);
    }
  });
});
