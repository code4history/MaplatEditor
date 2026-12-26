// 特例保存の継続編集の E2E で使う、実 UI・実保存・実 ZIP の操作。
// 既存の helpers（launchIsolated / electronLifecycle / evalMain / mapPackage）を再利用し、
// 同じ手順は複製しない。
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { launch as launchIsolated } from './launchIsolated';
import { quitElectronApplication } from './electronLifecycle';
import { evalMain } from './evalMain';
import {
  openHash, saveFolderOf, snapshotDialogs, restoreDialogs,
  stubMessageBoxAutoOk, rewriteZipSlug,
} from './mapPackage';

export type Pair = [number, number];
export type Gcp = [Pair, Pair];
export type Compiled = Record<string, any>;
export interface PhaseOracle {
  compiled: Compiled;
  cleanCompiled?: Compiled;
}
export interface ExceptionFixture {
  schemaVersion: 1;
  manifest: Record<string, unknown>;
  map: {
    width: number; height: number;
    strictMode: 'strict'; vertexMode: 'plain'; yaxisMode: string;
    crs: { epsg: 3857 };
  };
  tinOptions: Record<string, unknown>;
  initial: { gcps: Gcp[]; edges: unknown[] };
  replay: { seed: number; count: number; span: number; steps: { step: number; edit: unknown }[] };
  exception: PhaseOracle & { evidence?: Record<string, any>; gcps: Gcp[]; edges: unknown[] };
  continuation: {
    pointIndex: number; field: 'x'; before: number; after: number;
    phases: { move: PhaseOracle; undo: PhaseOracle; redo: PhaseOracle };
  };
  recovery?: {
    method: string;
    edits: { pointIndex: number; before: Pair; after: Pair; edit?: unknown }[];
    compiled: Compiled; cleanCompiled: Compiled;
  };
}

export async function launchMeshApp(root: string, initialize = false, incrementalEdits = true) {
  const runtime = await launchIsolated(root);
  const { app, page } = runtime;
  await snapshotDialogs(app);
  await stubMessageBoxAutoOk(app);
  await page.evaluate(async ({ first, enabled }) => {
    await window.settings.set('lang', 'ja');
    if (first) await window.settings.set('incrementalEdits', enabled);
  }, { first: initialize, enabled: incrementalEdits });
  // 再起動では保存された設定を読む。ここで入れ直すと設定の永続化の不具合を隠す
  expect(await page.evaluate(() => window.settings.get('incrementalEdits'))).toBe(incrementalEdits);
  return runtime;
}

export async function restartMeshApp(app: ElectronApplication, root: string, incrementalEdits = true) {
  const child = app.process();
  await restoreDialogs(app);
  await quitElectronApplication(app);
  // 終了ヘルパーは SIGKILL を警告扱いにする。この試験では正常終了を要求する
  expect(child.signalCode, '再起動はプロセスの正常終了の後でなければならない').toBeNull();
  expect(child.exitCode, '再起動はプロセスの正常終了の後でなければならない').toBe(0);
  return launchMeshApp(root, false, incrementalEdits);
}

/** 試験の準備専用。検査するのは、その後の実 UI の保存である。 */
export async function seedExceptionMap(page: Page, f: ExceptionFixture, slug: string) {
  expect(f.exception.compiled.strict_status).toBe('strict');
  expect(f.exception.compiled.meshOrigin).toBe('incremental');
  expect(f.exception.evidence?.eligible).toBe(true);
  expect(f.exception.cleanCompiled?.strict_status).not.toBe('strict');
  const result = await page.evaluate(async ({ fixture, mapSlug }) => {
    return window.mapedit.save({
      slug: mapSlug,
      mapObject: {
        mapID: mapSlug, title: { ja: '館林城下町・特例保存の結合試験' },
        officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
        attr: { ja: '試験用の合成グリッド（座標は既存館林 fixture）' },
        dataAttr: {}, description: {}, license: 'PD', dataLicense: 'CC BY-SA',
        reference: '', url: '', lang: 'ja', imageExtension: 'png',
        width: fixture.map.width, height: fixture.map.height,
        gcps: fixture.exception.gcps, edges: fixture.exception.edges, sub_maps: [],
        strictMode: fixture.map.strictMode, vertexMode: fixture.map.vertexMode,
        yaxisMode: fixture.map.yaxisMode,
        crs: fixture.map.crs,
        status: 'New',
      },
      tins: [fixture.exception.compiled],
    });
  }, { fixture: f, mapSlug: slug });
  expect(result?.result).toBe('Success');
  if (!result?.uid) throw new Error('Seed が uid を返さなかった');
  return { uid: result.uid as string, slug };
}

/**
 * 見える格子の PNG を地図の寸法に合わせたピラミッドとして置く（実古地図の画像ではない）。
 * 層の構えは histmap の規約（256px タイル、maxZoom = ceil(log2(max(w,h)/256))、端は地図の範囲で切る）。
 */
export async function installGridPyramid(
  page: Page, uid: string, wh: Pair, gridPng: string,
) {
  const saveFolder = await saveFolderOf(page);
  const bytes = await readFile(gridPng);
  const maxZoom = Math.max(0, Math.ceil(Math.log2(Math.max(...wh) / 256)));
  for (let z = 0; z <= maxZoom; z++) {
    const scale = 2 ** (maxZoom - z);
    const nx = Math.ceil(wh[0] / scale / 256);
    const ny = Math.ceil(wh[1] / scale / 256);
    for (let x = 0; x < nx; x++) {
      const dir = path.join(saveFolder, 'tiles', uid, String(z), String(x));
      await mkdir(dir, { recursive: true });
      for (let y = 0; y < ny; y++) await writeFile(path.join(dir, `${y}.png`), bytes);
    }
  }
  await mkdir(path.join(saveFolder, 'tmbs'), { recursive: true });
  // 搬出・同梱 viewer が読む実体（読み込みは uid キーの .jpg・512px と、imageExtension のもの）
  await writeFile(path.join(saveFolder, 'tmbs', `${uid}.jpg`), bytes);
  await writeFile(path.join(saveFolder, 'tmbs', `${uid}.png`), bytes);
  await writeFile(path.join(saveFolder, 'tmbs', `${uid}_512.webp`), bytes);
}

export async function openMeshMap(page: Page, uid: string) {
  await openHash(page, '#/maplist');
  await expect(page.locator('[data-resource-import]')).toBeVisible({ timeout: 30_000 });
  await openHash(page, `#/mapedit?uid=${encodeURIComponent(uid)}`);
  await expect.poll(() => page.evaluate(() => Boolean((window as any).testDebug?.historyDebug()?.length)),
    { timeout: 30_000 }).toBe(true);
  await expect(page.getByTestId('map-title')).toBeVisible({ timeout: 30_000 });
}

export async function openMeshGcps(page: Page) {
  await expect(page.getByTestId('map-tab-gcps')).toBeEnabled({ timeout: 30_000 });
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#illstMap')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => {
    const map = (window as any).testDebug?.illstMapInfo?.().map;
    return Boolean(map?.getSize?.()?.every((n: number) => n > 0));
  }), { timeout: 30_000 }).toBe(true);
}

/** 実 X/Y 入力の setter → syncLayerData → editLayer による、厳密な数値の編集 */
export async function editPaperCoordinate(
  page: Page, pointIndex: number, axis: 'x' | 'y', value: number,
) {
  await openMeshGcps(page);
  const selector = page.getByTestId('map-function-select');
  await selector.selectOption('coordinate');
  await expect.poll(() => page.evaluate((index) => {
    const map = (window as any).testDebug?.illstMapInfo?.().map;
    return Boolean(map?.getSource?.('marker')?.getFeatures?.()
      .some((f: any) => Number(f.get('gcpIndex')) === index));
  }, pointIndex), { timeout: 15_000 }).toBe(true);
  // 状態の読取りと視点の調整だけ。gcps/tinObjects を直接書き換えない
  await page.evaluate(async (index) => {
    const map = (window as any).testDebug.illstMapInfo().map;
    const features = map.getSource('marker').getFeatures();
    const marker = features.find((f: any) => Number(f.get('gcpIndex')) === index);
    if (!marker) throw new Error(`GCP ${index} が無い`);
    const p = marker.getGeometry().getCoordinates();
    let spacing = Infinity;
    for (const f of features) {
      if (f === marker || f.getGeometry()?.getType() !== 'Point') continue;
      const q = f.getGeometry().getCoordinates();
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (d > 0) spacing = Math.min(spacing, d);
    }
    map.updateSize();
    map.getView().setCenter(p);
    if (Number.isFinite(spacing)) {
      map.getView().setResolution(Math.min(map.getView().getResolution(), spacing / 60));
    }
    map.renderSync();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }, pointIndex);
  const hit = await page.evaluate((index) => {
    const map = (window as any).testDebug.illstMapInfo().map;
    const marker = map.getSource('marker').getFeatures()
      .find((f: any) => Number(f.get('gcpIndex')) === index);
    const p = map.getPixelFromCoordinate(marker.getGeometry().getCoordinates());
    const rect = document.getElementById('illstMap')!.getBoundingClientRect();
    return { x: rect.left + p[0], y: rect.top + p[1] - 10 };
  }, pointIndex);
  // 左ボタンの up は移動ゼロでも紙面座標を小数 2 桁へ丸める経路がある。右クリックで選ぶ
  await page.mouse.click(hit.x, hit.y, { button: 'right' });
  // 右クリックの文脈メニューを閉じる（次の操作を妨げない）
  await page.keyboard.press('Escape');
  const xInput = page.locator('label').filter({ hasText: /^X$/ }).locator('..').locator('input');
  const row = xInput.locator('xpath=../..');
  await expect(row.locator('input').first()).toHaveValue(String(pointIndex + 1));
  const field = axis === 'x' ? xInput
    : page.locator('label').filter({ hasText: /^Y$/ }).locator('..').locator('input');
  await expect(field).toBeEnabled();
  await field.fill(String(value));
  await field.blur();
  await expect.poll(() => page.evaluate(({ index, dimension }) =>
    (window as any).testDebug.gcps.value[index][0][dimension],
  { index: pointIndex, dimension: axis === 'x' ? 0 : 1 }), { timeout: 15_000 }).toBe(value);
}

export async function storedMap(page: Page, uidOrSlug: string): Promise<any> {
  return page.evaluate((id) => window.mapedit.request(id), uidOrSlug);
}

export function persistedCompiled(doc: any): Compiled {
  // MapEditService.request は compiledTins を付けて返す。ZIP の文書では compiled
  const compiled = doc?.compiledTins?.[0] ?? doc?.compiled;
  if (!compiled || typeof compiled !== 'object') throw new Error('保存済みの主網が無い');
  return compiled;
}

export async function saveMeshViaUi(page: Page, uid: string, previousRevision?: number) {
  const beforeRevision = previousRevision ?? (await storedMap(page, uid)).revision;
  const saveButton = page.getByTestId('editor-save');
  await expect(saveButton).toBeEnabled({ timeout: 30_000 });
  // force: 描画の安定待ち（rAF）に時間を使うと、アイドル清書（1 秒）より先に押せないことがある。
  // ボタンの有効は上で確かめており、押すのは実 toolbar のボタン
  await saveButton.click({ force: true }); // ちょうど 1 回。poll の中で保存を繰り返さない
  await expect.poll(async () => (await storedMap(page, uid))?.revision,
    { timeout: 60_000 }).toBeGreaterThan(beforeRevision);
  await expect.poll(() => page.evaluate(() => (window as any).testDebug.isDirty.value),
    { timeout: 30_000 }).toBe(false);
  return storedMap(page, uid);
}

export async function exportMeshZip(app: ElectronApplication, page: Page, slug: string, zipPath: string) {
  await evalMain(app, ({ dialog }, outZip) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: outZip })) as typeof dialog.showSaveDialog;
  }, zipPath);
  await page.locator('[data-editor-action="export"]').click();
  await page.getByTestId('map-export-options-confirm').click();
  await expect.poll(async () => {
    try { return Boolean(new AdmZip(zipPath).getEntry(`maps/${slug}.json`)); }
    catch { return false; }
  }, { timeout: 120_000 }).toBe(true);
  await expect(page.locator('[data-editor-busy-overlay]')).toBeHidden({ timeout: 120_000 });
  const progress = page.getByTestId('operation-progress-dialog');
  await expect(progress.getByRole('button', { name: 'OK', exact: true })).toBeEnabled({ timeout: 30_000 });
  await progress.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(progress).toBeHidden();
  const entry = new AdmZip(zipPath).getEntry(`maps/${slug}.json`);
  if (!entry) throw new Error('搬出された地図の項が無い');
  return JSON.parse(entry.getData().toString('utf8'));
}

export async function importMeshZipAsCopy(
  app: ElectronApplication, page: Page, zipPath: string, copyZip: string,
  slug: string, copySlug: string,
) {
  await rewriteZipSlug(zipPath, copyZip, slug, copySlug);
  // 書き換えは mapID/パスだけを変える。取込前に網そのものが変わらないことを確かめる
  const src = JSON.parse(new AdmZip(zipPath).getEntry(`maps/${slug}.json`)!.getData().toString('utf8'));
  const dst = JSON.parse(new AdmZip(copyZip).getEntry(`maps/${copySlug}.json`)!.getData().toString('utf8'));
  expect(dst.compiled).toEqual(src.compiled);
  await evalMain(app, ({ dialog }, inZip) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [inZip] })) as typeof dialog.showOpenDialog;
  }, copyZip);
  await openHash(page, '#/maplist');
  await expect(page.locator('[data-resource-import]')).toBeVisible({ timeout: 30_000 });
  await page.locator('[data-resource-import]').click();
  // 成功したときだけ編集画面（取り込んだ地図）へ移る。画面上部の通知は、特例保存の地図のように読み込み直後に自動で保存が走る
  // 地図では、保存の始まりで消える（操作の開始で前の通知を消す決まり）ので、ここでは移ったことと、保存された地図で確かめる
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 120_000 }).toContain('#/mapedit?uid=');
  await expect(page.getByTestId('operation-progress-dialog')).toBeHidden();
  const result = await storedMap(page, copySlug);
  expect(result?.uid).toBeTruthy();
  return result;
}
