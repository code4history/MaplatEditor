// MBTiles の書き出し（Editor#95）の実 UI。
//
//   (a) メルカトルタイルがまだ無い地図: 形式で MBTiles を選ぶと理由が出て、エクスポートは押せない。
//       「メルカトルタイルを生成する」で窓が閉じ、メルカトルタイルのタブへ移る
//   (b) タイルのある地図: MBTiles を選んで書き出すと、規格どおりの 1 ファイルができる。
//       読む側の視点（z/x/y で引く）で、元のタイルのファイルと byte で一致する。metadata に出典とライセンスが入る
//   (c) 書き出しの途中で中断すると、ファイルも作業用のファイルも残らない（前からあった同名のファイルは触らない）
//   (d) 帰属表記の無いタイルセットは、選べるが書き出せない（理由が出る）。タイルセットが複数あれば選べる
//   (e) 既定の ZIP の書き出しは、形式の選択を足しても従来どおり（形式は ZIP が既定で、開き直すと ZIP へ戻る）
//   (f) 窓から「メルカトルタイルを生成する」でタブへ移り、そこで実際に生成して、書き出しまで終えられる。
//       ベースマップを消してタイルが無くなっても、地図が変わっていなくても作り直せる（押せない理由は「対応点が未完了」と「生成済み」を分けて出す）
//   (g) 細工した出典（img onerror・script・javascript: のリンク・閉じていないタグ）は、働く形で attribution に入らない。
//       ライセンスは画面で使っている名前で書き、データのライセンスだけでも区別が付く
//   (h) 失敗の理由を画面に出す（書けないフォルダ）。置き場に不完全・壊れたタイルがあれば、保存先を選ぶ前に理由と作り直しの入口を出す。
//       帰属表記が無いときも、直す場所へ移るボタンを出す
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

async function seedMapWithMercSet(page: Page, saveFolder: string, options: { withTiles: boolean; attr: string; tms?: Record<string, unknown>; tilejson?: Record<string, unknown> }): Promise<{ mapUid: string; setUid: string; setSlug: string; tiles: Array<{ z: number; x: number; y: number; data: Buffer }> }> {
  const slug = `mb-${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
  const seeded = await page.evaluate(async ({ slug, attr, tmsExtra }) => {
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
        ...tmsExtra,
      },
    });
    if (!set?.uid) throw new Error(`merc set seed failed: ${JSON.stringify(set)}`);
    return { mapUid: saved.uid as string, setUid: set.uid as string, setSlug };
  }, { slug, attr: options.attr, tmsExtra: options.tms ?? {} });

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
    await writeFile(path.join(root, 'tilejson.json'), JSON.stringify(options.tilejson ?? { tilejson: '3.0.0', tiles: ['{z}/{x}/{y}.png'], minzoom: 12, maxzoom: 14 }));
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
      await expect(noTiles).toContainText('メルカトルタイルをまだ生成していません');
      await expect(page.getByTestId('map-export-options-confirm')).toBeDisabled();
      await shot('1280-2-dialog-no-tiles');
      await page.getByTestId('map-export-mbtiles-make-tiles').click();
      await expect(page.getByTestId('map-export-options')).toBeHidden();
      await expect(page.getByTestId('merc-generate-button')).toBeVisible({ timeout: 10000 });
      // タブの色の移り変わり（transition）が終わってから撮る
      await page.waitForFunction(() => document.getAnimations().length === 0);
      await page.waitForTimeout(300);
      // この地図は対応点・画像が足りず（三角網が無い）、押せない理由は「対応点が未完了」の 1 つだけが出る
      await expect(page.getByTestId('merc-generate-button')).toBeDisabled();
      await expect(page.getByTestId('merc-generate-reason-gcp')).toBeVisible();
      await expect(page.getByTestId('merc-generate-reason-up-to-date')).toHaveCount(0);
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

      // ---- (c) 書き出しの途中で中断する ----
      // 保存先を選んでいる間は「書いています」を出さない（選び終えて書き始めてから窓を出す）。
      // 書き始めたあと、最初のタイルを読む所で止めておき、その間に「中断」を押す
      const cancelOut = path.join(e2eRoot, 'out', 'cancel.mbtiles');
      await writeFile(cancelOut, 'before');
      await evalMain(app, async ({ dialog }, out) => {
        dialog.showSaveDialog = (async () => {
          await new Promise<void>((resolve) => { (globalThis as any).__mbtilesRelease = resolve; });
          return { canceled: false, filePath: out };
        }) as typeof dialog.showSaveDialog;
        const fs = process.getBuiltinModule('node:fs');
        const real = fs.promises.readFile;
        (globalThis as any).__mbtilesRealRead = real;
        fs.promises.readFile = (async (file: any, ...rest: any[]) => {
          // 最初の 1 枚だけ止める（外すのは 1 回だけ）
          if (!(globalThis as any).__mbtilesGateUsed && typeof file === 'string' && file.includes('/merc/') && file.endsWith('.png')) {
            (globalThis as any).__mbtilesGateUsed = true;
            await new Promise<void>((resolve) => { (globalThis as any).__mbtilesReleaseRead = resolve; });
          }
          return (real as any).call(fs.promises, file, ...rest);
        }) as typeof fs.promises.readFile;
      }, cancelOut);
      await openExport(page, seeded.mapUid);
      await page.getByTestId('map-export-format-mbtiles').check();
      await page.getByTestId('map-export-options-confirm').click();
      // 保存先を選んでいる間（ダイアログが返らない間）は、「書いています」の窓を出さない
      await expect(page.getByTestId('map-export-options')).toBeHidden();
      await page.waitForTimeout(1200);
      await expect(page.getByTestId('operation-progress-dialog')).toHaveCount(0);
      await evalMain(app, () => { (globalThis as any).__mbtilesRelease?.(); });
      const cancelButton = page.getByTestId('operation-progress-cancel');
      await expect(cancelButton).toBeVisible({ timeout: 15000 });
      await expect(cancelButton).toHaveText('中断');
      await expect(page.getByTestId('operation-progress-dialog')).toContainText('MBTiles にタイルを書いています');
      await shot('1280-6-progress');
      await cancelButton.click();
      await expect(page.locator('[data-testid="operation-progress-cancel"]:enabled')).toHaveCount(0);
      await evalMain(app, () => { (globalThis as any).__mbtilesReleaseRead?.(); });
      await expect(page.getByTestId('operation-progress-dialog')).toContainText('MBTiles のエクスポートを中断しました。ファイルは作っていません。', { timeout: 30000 });
      await shot('1280-7-interrupted');
      await closeFinishedModals(page);
      await evalMain(app, () => {
        const fs = process.getBuiltinModule('node:fs');
        fs.promises.readFile = (globalThis as any).__mbtilesRealRead;
      });
      expect(await readdir(path.dirname(cancelOut))).toEqual(['cancel.mbtiles', 'sample.mbtiles']);
      expect(await readFile(cancelOut, 'utf8')).toBe('before');

      // ---- (d) 帰属表記の無いタイルセット（あわせて、タイルセットが複数あれば選べる） ----
      const noAttr = await seedMapWithMercSet(page, saveFolder, { withTiles: true, attr: '' });
      await openExport(page, noAttr.mapUid);
      await page.getByTestId('map-export-format-mbtiles').check();
      await expect(page.getByTestId('map-export-mbtiles-no-attribution')).toBeVisible();
      await expect(page.getByTestId('map-export-mbtiles-no-attribution')).toContainText('帰属表記がありません');
      await expect(page.getByTestId('map-export-options-confirm')).toBeDisabled();
      // 直す場所へ移るボタンが、タイルが無いときと同じ作りで出る
      await expect(page.getByTestId('map-export-mbtiles-fix-attribution')).toBeVisible();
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

// GCP3点（三角形）付きの strict コンパイル済み地図を、実体の originals/{uid}.png を Node fs で直接書き込んだうえで seed する
// （tests/e2e/merc-tile-set.spec.ts の seedStrictMap と同型）。メルカトルタイルを実際に生成できる地図
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
async function seedStrictMap(page: Page, saveFolder: string): Promise<{ uid: string; slug: string }> {
  const slug = `mb-strict-${Date.now()}`;
  const toMerc = (x: number, y: number): number[] => [
    15551351.4 + (x / 400) * (15562483.3 - 15551351.4),
    4249117.8 + ((300 - y) / 300) * (4259837.2 - 4249117.8),
  ];
  const gcps = [[[50, 250], toMerc(50, 250)], [[350, 250], toMerc(350, 250)], [[350, 50], toMerc(350, 50)]];
  const seedResult = await page.evaluate(async ({ slug, gcps }) => {
    const mapObject = {
      mapID: slug, title: { ja: '生成できる古地図' },
      officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
      attr: { ja: '見本博物館' }, dataAttr: {}, description: {},
      license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
      imageExtension: 'png', width: 400, height: 300,
      gcps, edges: [] as unknown[], sub_maps: [] as unknown[],
      strictMode: 'strict', vertexMode: 'plain', status: 'New',
    };
    const r1 = await window.mapedit.save({ slug, mapObject, tins: [] });
    if (!r1 || r1.result !== 'Success') throw new Error(`seed failed: ${JSON.stringify(r1)}`);
    return { uid: r1.uid as string, mapObject };
  }, { slug, gcps });
  const { uid, mapObject } = seedResult;
  await mkdir(path.join(saveFolder, 'originals'), { recursive: true });
  await writeFile(path.join(saveFolder, 'originals', `${uid}.png`), Buffer.from(TINY_PNG_BASE64, 'base64'));
  await page.evaluate(async ({ slug, uid, mapObject }) => {
    const tinResult = await window.mapedit.updateTin(
      mapObject.gcps, mapObject.edges, 0, [mapObject.width, mapObject.height], mapObject.strictMode, mapObject.vertexMode,
    );
    if (!Array.isArray(tinResult) || !tinResult[1] || typeof tinResult[1] !== 'object') throw new Error(`TIN compile failed: ${JSON.stringify(tinResult)}`);
    const r2 = await window.mapedit.save({ slug, uid, mapObject, tins: [tinResult[1]] });
    if (!r2 || r2.result !== 'Success') throw new Error(`compiled save failed: ${JSON.stringify(r2)}`);
  }, { slug, uid, mapObject });
  return { uid, slug };
}

async function readMbtilesMeta(file: string): Promise<{ meta: Record<string, string>; tiles: number }> {
  const db = new DatabaseSync(file, { readOnly: true });
  const meta = Object.fromEntries((db.prepare('SELECT name, value FROM metadata').all() as Array<{ name: string; value: string }>).map((r) => [r.name, r.value]));
  const tiles = (db.prepare('SELECT count(*) AS n FROM tiles').get() as { n: number }).n;
  db.close();
  return { meta, tiles };
}

test.describe('MBTiles の書き出し（レビューの直し）', () => {
  test('(f) 窓から「メルカトルタイルを生成する」でそのまま生成でき、枚数と書き出しへ戻るボタンが出る。ベースマップを消してもタブから作り直せる', async () => {
    test.setTimeout(420_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-mbtiles-gen-'));
    const shotDir = process.env.MBTILES_SHOT_DIR;
    if (shotDir) await mkdir(shotDir, { recursive: true });
    const { app, page } = await launch(e2eRoot);
    const shot = async (name: string) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); };
    const settle = async () => { await page.waitForFunction(() => document.getAnimations().length === 0); await page.waitForTimeout(300); };
    const finishGeneration = async () => {
      const ok = page.getByRole('button', { name: 'OK' });
      await expect(ok).toBeEnabled({ timeout: 90_000 });
      await ok.click();
      await expect(page.locator('.modal.d-block')).toHaveCount(0, { timeout: 20_000 });
    };
    try {
      await stubMessageBoxAutoOk(app);
      const saveFolder = await saveFolderOf(page);
      const { uid: mapUid } = await seedStrictMap(page, saveFolder);
      const out1 = path.join(e2eRoot, 'out', 'first.mbtiles');
      const out2 = path.join(e2eRoot, 'out', 'second.mbtiles');
      await mkdir(path.dirname(out1), { recursive: true });

      // 窓 →「メルカトルタイルを生成する」→ そのまま作り始める（タブの生成ボタンをもう一度押さなくてよい）。
      // 作り終えると、作った枚数と、書き出しへ戻る「MBTiles にエクスポートする」が出る
      await openExport(page, mapUid);
      await page.getByTestId('map-export-format-mbtiles').check();
      await page.getByTestId('map-export-mbtiles-make-tiles').click();
      await expect(page.getByTestId('map-export-options')).toBeHidden();
      const progress = page.getByTestId('operation-progress-dialog');
      await expect(progress).toContainText(/メルカトルタイルを \d+ 枚生成しました。/, { timeout: 90_000 });
      const next = progress.getByTestId('operation-progress-next');
      await expect(next).toHaveText('MBTiles にエクスポートする');
      await shot('1280-9-generated-next-step');
      // 続けて書き出す: 書き出しの窓が MBTiles を選んだ形で開く（保存していない変更があるので、保存してから）
      await stubSaveDialog(app, out1);
      await next.click();
      await expect(page.getByTestId('map-export-options')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('map-export-format-mbtiles')).toBeChecked();
      await expect(page.getByTestId('map-export-options-confirm')).toBeEnabled({ timeout: 30_000 });
      await page.getByTestId('map-export-options-confirm').click();
      await expect(page.getByTestId('operation-progress-dialog')).toContainText('MBTiles にエクスポートしました', { timeout: 60_000 });
      await closeFinishedModals(page);
      // タブでは、最新の状態で生成済みの理由が出て、もう押せない
      const generate = page.getByTestId('merc-generate-button');
      await page.getByTestId('map-tab-merc').click();
      await expect(generate).toBeVisible({ timeout: 10_000 });
      await expect(generate).toBeDisabled();
      await expect(page.getByTestId('merc-generate-reason-up-to-date')).toContainText('既に最新の状態で生成済みです');
      await expect(page.getByTestId('merc-generate-reason-gcp')).toHaveCount(0);
      await settle();
      await shot('1280-9-merc-tab-after');

      const first = await readMbtilesMeta(out1);
      expect(first.tiles).toBeGreaterThan(0);
      // metadata は置き場の tilejson.json と揃う
      const setUid = (await readdir(path.join(saveFolder, 'merc')))[0];
      const tilejson = JSON.parse(await readFile(path.join(saveFolder, 'merc', setUid, 'tilejson.json'), 'utf8'));
      expect(first.meta.minzoom).toBe(String(tilejson.minzoom));
      expect(first.meta.maxzoom).toBe(String(tilejson.maxzoom));
      expect(first.meta.bounds.split(',').map(Number)).toEqual(tilejson.bounds.map((v: number) => Number(parseFloat(v.toFixed(7)))));

      // ベースマップを消す（タイルも消える）。地図は変えていないが、タイルのあるセットが無いので、作り直せる
      await page.evaluate(async (uid) => { await window.baseMaps.deleteUser(uid); }, setUid);
      expect(existsSync(path.join(saveFolder, 'merc', setUid, 'tilejson.json'))).toBe(false);
      await openHash(page, '#/maplist');
      await expect(page.locator('[data-resource-import]')).toBeVisible({ timeout: 30000 });
      await openHash(page, `#/mapedit?uid=${mapUid}`);
      await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30000 });
      await page.getByTestId('map-tab-merc').click();
      await expect(generate).toBeVisible();
      await expect(generate).toBeEnabled({ timeout: 15_000 });
      await expect(page.getByTestId('merc-generate-reason-gcp')).toHaveCount(0);
      await expect(page.getByTestId('merc-generate-reason-up-to-date')).toHaveCount(0);
      await generate.click();
      await finishGeneration();
      await expect(generate).toBeDisabled();
      await stubSaveDialog(app, out2);
      await openExport(page, mapUid);
      await page.getByTestId('map-export-format-mbtiles').check();
      await page.getByTestId('map-export-options-confirm').click();
      await expect(page.getByTestId('operation-progress-dialog')).toContainText('MBTiles にエクスポートしました', { timeout: 60_000 });
      await closeFinishedModals(page);
      expect((await readMbtilesMeta(out2)).tiles).toBe(first.tiles);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('(g) 細工した出典は働く形で入らず、ライセンスは画面の名前で、画像とデータが区別できる', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-mbtiles-attr-'));
    const { app, page } = await launch(e2eRoot);
    try {
      await stubMessageBoxAutoOk(app);
      const saveFolder = await saveFolderOf(page);
      const hostile = '<a href="https://example.org/museum">見本博物館</a><img src=x onerror=alert(1)><script>alert(2)</script><a href="javascript:alert(3)">悪いリンク</a><b>閉じていない';
      const seeded = await seedMapWithMercSet(page, saveFolder, {
        withTiles: true, attr: hostile,
        tms: {
          dataAttr: { ja: '<img src=x onerror=alert(4)>見本研究会' },
          license: 'PD', licenseNote: { ja: '<b>館蔵</b>' },
          dataLicense: 'CC BY-SA', dataLicenseNote: {},
        },
      });
      const out = path.join(e2eRoot, 'out', 'attr.mbtiles');
      await mkdir(path.dirname(out), { recursive: true });
      await stubSaveDialog(app, out);
      await openExport(page, seeded.mapUid);
      await page.getByTestId('map-export-format-mbtiles').check();
      await page.getByTestId('map-export-options-confirm').click();
      await expect(page.getByTestId('operation-progress-dialog')).toContainText('MBTiles にエクスポートしました', { timeout: 60_000 });
      await closeFinishedModals(page);
      const { meta } = await readMbtilesMeta(out);
      const attribution = meta.attribution;
      // 読み手（画面）が HTML として入れたときの姿を、Chromium で調べる
      const parsed = await page.evaluate((html) => {
        const template = document.createElement('template');
        template.innerHTML = html;
        return [...template.content.querySelectorAll('*')].map((el) => ({
          tag: el.tagName.toLowerCase(),
          attrs: [...el.attributes].map((a) => `${a.name}=${a.value}`),
        }));
      }, attribution);
      const allowedTags = new Set(['a', 'b', 'br', 'i', 'p', 'small', 'span', 'sub', 'sup']);
      for (const el of parsed) {
        expect(allowedTags.has(el.tag), `働く形の要素が無い: ${el.tag} (${attribution})`).toBe(true);
        for (const attr of el.attrs) expect(/^(href|target|rel)=/.test(attr), `働く形の属性が無い: ${attr} (${attribution})`).toBe(true);
        // リンクの飛び先は http(s) だけ（飛び先が許されないリンクは href ごと落ち、文字だけが残る）
        for (const attr of el.attrs.filter((a) => a.startsWith('href='))) expect(attr).toMatch(/^href=https?:\/\//);
      }
      // 無害なリンクは残り、画像・スクリプトは落ち、リンクの文字は残る（危険なリンクは文字だけになる）
      expect(attribution).toContain('<a href="https://example.org/museum" target="_blank" rel="noopener noreferrer">見本博物館</a>');
      expect(attribution).not.toMatch(/<img|<script|onerror|href="javascript/i);
      expect(attribution).toContain('悪いリンク');
      // ライセンス・補足は文字として escape される。ライセンスは画面で使っている名前で書く
      expect(attribution).toContain('パブリックドメイン &lt;b&gt;館蔵&lt;/b&gt;');
      // データの組は「データ:」で区別する。データのライセンスだけでなく出典もある
      expect(attribution).toMatch(/ \/ データ: 見本研究会 \(クリエイティブ・コモンズ 表示-継承\)$/);
    } finally {
      await quitElectronApplication(app);
    }
  });

  test('(h) 書き出しの失敗の理由・不完全なタイルの案内・帰属表記を直す入口が画面に出る', async () => {
    test.setTimeout(300_000);
    const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-mbtiles-fail-'));
    const shotDir = process.env.MBTILES_SHOT_DIR;
    if (shotDir) await mkdir(shotDir, { recursive: true });
    const { app, page } = await launch(e2eRoot);
    const shot = async (name: string) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); };
    try {
      await stubMessageBoxAutoOk(app);
      const saveFolder = await saveFolderOf(page);

      // 書けないフォルダ（保存先の親が、フォルダではなくファイル）
      const ok = await seedMapWithMercSet(page, saveFolder, { withTiles: true, attr: '見本博物館' });
      const blocker = path.join(e2eRoot, 'blocker');
      await writeFile(blocker, 'file');
      await stubSaveDialog(app, path.join(blocker, 'sub', 'x.mbtiles'));
      await openExport(page, ok.mapUid);
      await page.getByTestId('map-export-format-mbtiles').check();
      await page.getByTestId('map-export-options-confirm').click();
      await expect(page.getByTestId('operation-progress-dialog')).toContainText('保存先のフォルダに書き込めません', { timeout: 30_000 });
      // 失敗は、棒を出さず、⚠ と赤い文字で出す
      await expect(page.getByTestId('operation-progress-dialog').locator('[data-failed="true"]')).toHaveCount(1);
      await expect(page.getByTestId('operation-progress-dialog').locator('.progress')).toHaveCount(0);
      await shot('1280-10-error-not-writable');
      await closeFinishedModals(page);

      // 置き場が不完全（tilejson.json は z11〜14 だが、z11 のタイルが無い）: 保存先を選ぶ前に、理由と作り直しの入口を出す
      const incomplete = await seedMapWithMercSet(page, saveFolder, {
        withTiles: true, attr: '見本博物館',
        tilejson: { tilejson: '3.0.0', tiles: ['{z}/{x}/{y}.png'], minzoom: 11, maxzoom: 14 },
      });
      await openExport(page, incomplete.mapUid);
      await page.getByTestId('map-export-format-mbtiles').check();
      await expect(page.getByTestId('map-export-mbtiles-tiles-problem')).toContainText('ズーム 11 のタイルが 1 枚のうち 0 枚しかありません');
      await expect(page.getByTestId('map-export-options-confirm')).toBeDisabled();
      await expect(page.getByTestId('map-export-mbtiles-remake-tiles')).toBeVisible();
      await shot('1280-11-dialog-tiles-incomplete');
      await page.getByTestId('map-export-mbtiles-remake-tiles').click();
      await expect(page.getByTestId('merc-generate-button')).toBeVisible({ timeout: 10_000 });

      // 帰属表記が無い: 直す場所（ベースマップの編集）へ移るボタン
      const noAttr = await seedMapWithMercSet(page, saveFolder, { withTiles: true, attr: '' });
      await openExport(page, noAttr.mapUid);
      await page.getByTestId('map-export-format-mbtiles').check();
      await page.getByTestId('map-export-mbtiles-fix-attribution').click();
      await expect(page.getByTestId('map-export-options')).toBeHidden();
      await expect.poll(() => page.evaluate(() => location.hash)).toContain('/basemaps');
      await expect.poll(() => page.evaluate(() => location.hash)).toContain(noAttr.setUid);
    } finally {
      await quitElectronApplication(app);
    }
  });
});
