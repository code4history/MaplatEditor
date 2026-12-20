/**
 * 保存した特例の地図を、実 Maplat で表示するまでの道のり。
 *   1. 実 AppEdit のプレビュー（同梱 viewer）
 *   2. 実 AppEdit の操作からアプリ ZIP を書き出す（地図パッケージ ZIP ではない）
 *   3. その ZIP を HTTP 配信し、書き出されたアプリの表示と再読込を確かめる
 * 画面の状態は見ない（網は保存・搬出されたものを読む）。使った後は元の地図の画面へ戻す。
 */
import { expect, type ElectronApplication, type Frame, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { evalMain } from './evalMain';
import { openHash } from './mapPackage';
import { serveExportedZip, openInWindow } from './exportedApp';
import { assertMeshAndTransforms, type CompiledMesh } from './incrementalMeshOracle';
import { viewerOracle, assertViewerMesh, assertViewerRendered } from './incrementalViewer';
import { storedMap, persistedCompiled, openMeshMap } from './incrementalMeshUi';
import { waitForMeshSettled } from './incrementalMeshObserver';

export interface IncrementalViewerJourneyInput {
  app: ElectronApplication;
  page: Page;
  mapUid: string;
  mapSlug: string;
  /** 保存・再取込の後に実際に保存された網（編集直後の raw 網ではない） */
  expectedCompiled: CompiledMesh;
  /** testInfo.outputPath(...) などの作業場所 */
  artifactRoot: string;
}

async function previewFrame(page: Page): Promise<Frame> {
  await expect(page.locator('iframe.preview-map')).toBeVisible({ timeout: 60_000 });
  const element = await page.locator('iframe.preview-map').elementHandle();
  const frame = await element?.contentFrame();
  if (!frame) throw new Error('プレビューの iframe が無い');
  return frame;
}

async function closeSuccessfulExport(page: Page): Promise<void> {
  await expect(page.locator('[data-editor-busy-overlay]')).toBeHidden({ timeout: 120_000 });
  const dialog = page.getByTestId('operation-progress-dialog');
  if (await dialog.count() === 0) return;
  const ok = dialog.getByRole('button', { name: 'OK', exact: true });
  if (await ok.count() === 0) return;
  await expect(ok).toBeEnabled({ timeout: 120_000 });
  await ok.click();
  await expect(dialog).toBeHidden();
}

export async function verifyIncrementalMapInViewer(input: IncrementalViewerJourneyInput) {
  const stage = (name: string) => console.log(`[stage] viewer:${name} ${Date.now()}`);
  const { app, page, mapUid, mapSlug, expectedCompiled, artifactRoot } = input;
  await mkdir(artifactRoot, { recursive: true });
  assertMeshAndTransforms(persistedCompiled(await storedMap(page, mapUid)), expectedCompiled);
  const reference = viewerOracle(mapSlug, expectedCompiled);
  const created = await page.evaluate(async ({ mapUid, mapSlug }) => {
    const uid = crypto.randomUUID();
    const slug = 'incremental-viewer-' + uid.slice(0, 8);
    const result = await window.appedit.save({
      uid, slug, create: true,
      document: {
        appID: slug, appName: { ja: '特例保存・Maplat表示試験' },
        title: { ja: '特例保存・Maplat表示試験' },
        description: {}, keywords: '', siteUrl: '', lang: 'ja',
        sources: [{ sourceType: 'maplat', mapUid, mapSlug }],
        startFrom: mapSlug, pois: [], appSettings: {}, manifestSettings: {},
        // 書き出しの設定: 遠隔のベースマップなし・サービスワーカーなし
        httpSettings: { overlay: false, enableCache: false },
      },
    });
    if (!result || result.result !== 'Success') throw new Error(JSON.stringify(result));
    return { uid, slug };
  }, { mapUid, mapSlug });

  stage('open-appedit');
  await openHash(page, '#/appedit?uid=' + encodeURIComponent(created.uid));
  await expect(page.getByTestId('app-id')).toBeVisible({ timeout: 30_000 });

  // 保存済みの地図を、実 Editor のプレビューで確かめる
  await page.locator('[role="tab"]').filter({ hasText: /プレビュー/ }).click();
  stage('preview');
  const preview = await previewFrame(page);
  await assertViewerMesh(preview, reference);
  const previewPixels = await assertViewerRendered(preview, mapSlug);
  const previewScreenshot = path.join(artifactRoot, 'preview-grid.png');
  await preview.locator('maplat-ui').screenshot({ path: previewScreenshot });
  await page.locator('[role="tab"]').filter({ hasText: /メタデータ編集/ }).click();

  // アプリ ZIP は実 toolbar + 小窓の確認で作る
  stage('app-export');
  const appZip = path.join(artifactRoot, 'incremental-viewer-app.zip');
  await evalMain(app, ({ dialog }, out) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: out })) as typeof dialog.showSaveDialog;
  }, appZip);
  await page.locator('[data-editor-action="export"]').click();
  await expect(page.getByTestId('app-export-options')).toBeVisible();
  await expect(page.getByTestId('app-export-option-tiles')).toBeChecked();
  await page.getByTestId('app-export-options-confirm').click();
  // poll はファイルの完成だけを見る。書き出しの操作を繰り返さない
  await expect.poll(() => {
    try { return Boolean(new AdmZip(appZip).getEntry('index.html')); }
    catch { return false; }
  }, { timeout: 120_000 }).toBe(true);
  await closeSuccessfulExport(page);
  const zip = new AdmZip(appZip);
  expect(zip.getEntry('index.html')).toBeTruthy();
  expect(zip.getEntry('assets/maplat_ui.umd.js')).toBeTruthy();
  expect(zip.getEntry('apps/' + created.slug + '.json')).toBeTruthy();
  const mapEntry = zip.getEntry('maps/' + mapSlug + '.json');
  if (!mapEntry) throw new Error('書き出されたアプリに地図の JSON が無い');
  const appMapJson = JSON.parse(mapEntry.getData().toString('utf8'));
  assertMeshAndTransforms(appMapJson.compiled, expectedCompiled);
  expect(appMapJson.compiled.meshOrigin).toBe('incremental');
  // JSON だけのアプリではなく、画像の実体があること
  const tileNames = zip.getEntries().filter(entry =>
    !entry.isDirectory && entry.entryName.startsWith('tiles/') &&
    /\.(png|jpe?g|webp)$/i.test(entry.entryName)).map(entry => entry.entryName);
  expect(tileNames.length).toBeGreaterThan(0);

  stage('serve');
  const served = await serveExportedZip(appZip, path.join(artifactRoot, 'served-app'));
  let viewer: Awaited<ReturnType<typeof openInWindow>> | undefined;
  let firstPixels: unknown, reloadedPixels: unknown;
  let knownNoiseCount = 0;
  const screenshot = path.join(artifactRoot, 'exported-grid.png');
  const reloadScreenshot = path.join(artifactRoot, 'exported-grid-reloaded.png');
  try {
    stage('open-exported');
    viewer = await openInWindow(app, served.origin + '/index.html');
    await assertViewerMesh(viewer.win, reference);
    firstPixels = await assertViewerRendered(viewer.win, mapSlug);
    await expect.poll(() => served.requests.filter(request =>
      request.path.startsWith('/tiles/') && request.status === 200).length,
    { timeout: 60_000 }).toBeGreaterThan(0);
    expect(served.requests.some(request =>
      request.path.startsWith('/maps/') && request.status === 200)).toBe(true);
    expect(served.requests.filter(request =>
      /^\/(maps|tiles|assets)\//.test(request.path) && request.status >= 400)).toEqual([]);
    await viewer.win.screenshot({ path: screenshot });

    // 書き出したアプリの再読込。地図も網も注入しない
    stage('reload');
    await viewer.win.reload();
    await assertViewerMesh(viewer.win, reference);
    reloadedPixels = await assertViewerRendered(viewer.win, mapSlug);
    await viewer.win.screenshot({ path: reloadScreenshot });
    // 背景地図の無いアプリでは、同梱 viewer の視点の変換が毎描画で例外を出す（既知の行）。
    // 資源の読込の失敗は要求の記録（下）で道ごとに検査する。それ以外の JS エラーは 0 件を要求する
    const knownViewerNoise = (text: string) => text.includes('mercs2ViewpointAsync');
    const resourceNoise = (text: string) => text.startsWith('Failed to load resource');
    expect(viewer.pageErrors.filter(t => !knownViewerNoise(t) && !resourceNoise(t))).toEqual([]);
    const unexpected = viewer.consoleLines.filter(line => line.type === 'error'
      && !knownViewerNoise(line.text) && !resourceNoise(line.text));
    expect(unexpected.map(line => line.text)).toEqual([]);
    // 配信した内容の読込の失敗は 0 件。
    // favicon の既定要求と、同梱 viewer が読むが書き出しが作らないメニューサムネイル（tmbs/{slug}_menu.jpg）は除く
    const missing = served.requests.filter(r => r.status >= 400
      && r.path !== '/favicon.ico' && !r.path.endsWith('_menu.jpg'));
    expect(missing).toEqual([]);
    knownNoiseCount = viewer.pageErrors.filter(knownViewerNoise).length
      + viewer.consoleLines.filter(line => line.type === 'error' && knownViewerNoise(line.text)).length;
  } finally {
    if (viewer) await viewer.win.close();
    await served.close();
  }
  stage('done');
  // 続きの編集のために、元の地図の画面へ戻す（プレビューの iframe を畳んでから確かめる）
  await openMeshMap(page, mapUid);
  await waitForMeshSettled(page, expectedCompiled.points);
  // アプリの作成と書き出しで、元に保存された網が変わらないこと
  assertMeshAndTransforms(persistedCompiled(await storedMap(page, mapUid)), expectedCompiled);
  const report = {
    appUid: created.uid, appSlug: created.slug, mapUid, mapSlug,
    fixtureImagery: '既存の合成格子。座標と三角網は実館林 fixture',
    appZip, tileFileCount: tileNames.length, requests: served.requests,
    probeCount: reference.probes.length,
    previewPixels, firstPixels, reloadedPixels,
    previewScreenshot, screenshot, reloadScreenshot,
    knownViewerNoiseCount: knownNoiseCount,
    pageErrors: viewer?.pageErrors ?? [], console: viewer?.consoleLines ?? [],
  };
  const reportPath = path.join(artifactRoot, 'viewer-observations.json');
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  return { ...report, reportPath };
}
