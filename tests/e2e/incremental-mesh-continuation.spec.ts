/**
 * 特例保存した三角網の継続編集（E2E-1 一連・E2E-2 保存と清書の順・E2E-3 局所更新の設定が切）。
 *
 * fixture: tests/fixtures/incremental-mesh/tatebayashi-exception.json
 *   （scripts/generate-tatebayashi-exception.mjs が実館林 fixture から生成。MAPLAT_INCREMENTAL_FIXTURE で差し替え可）
 * 通常清書が strict_error・局所更新が strict で、証拠に合格した局所網を特例として保存した状態。
 * 保存・Electron の終了と再起動・Undo/Redo・ZIP の書き出しと再取込・Maplat の表示まで、
 * 保存対象に選ばれた網と変換結果が失われないことを固定する。
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { restoreDialogs } from './helpers/mapPackage';
import { assertMeshAndTransforms } from './helpers/incrementalMeshOracle';
import { verifyIncrementalMapInViewer } from './helpers/incrementalViewerJourney';
import {
  installMeshObserver, waitForMeshSettled, takeMeshState,
  readMeshTrace, assertFirstEditRestored,
} from './helpers/incrementalMeshObserver';
import {
  type ExceptionFixture, launchMeshApp, restartMeshApp, seedExceptionMap,
  installGridPyramid, openMeshMap, editPaperCoordinate, saveMeshViaUi,
  storedMap, persistedCompiled, exportMeshZip, importMeshZipAsCopy,
} from './helpers/incrementalMeshUi';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const defaultFixture = path.resolve(projectRoot, 'tests/fixtures/incremental-mesh/tatebayashi-exception.json');
const fixturePath = process.env.MAPLAT_INCREMENTAL_FIXTURE ?? defaultFixture;

// OperationNotice の test ID と、確認済みの日本語の文言。この 1 件だけに一致させる
const SPECIAL_MESH_NOTICE = 'この三角網は、編集の履歴に依る特例の保存です。同じ対応点から作り直すと、厳密な三角網（strict）になりません。編集を続けても、保存の前に確かめ直します。';
async function expectSpecialMeshNotice(page: Page, present: boolean) {
  const notice = page.getByTestId('operation-notice').filter({ hasText: SPECIAL_MESH_NOTICE });
  if (present) await expect(notice).toBeVisible({ timeout: 15_000 });
  else await expect(notice).toHaveCount(0);
}

/**
 * 清書（finalize）の応答が現れて、その判断が指定と一致することを待つ。
 * アイドル清書のタイマーは描画などに遅れることがあるので、静かな区間で推測せず、
 * 応答そのものを待つ（実際の清書を観測していないことにはならない）。
 */
async function expectFinalizedSince(
  page: Page, traceStart: number, source: 'incremental' | 'rebuild', reason: string,
) {
  await expect.poll(async () => {
    const finalizers = (await readMeshTrace(page)).slice(traceStart)
      .filter(e => e.direction === 'response' && e.type === 'finalize');
    return finalizers.at(-1)?.result?.decision ?? null;
  }, { timeout: 120_000, intervals: [250, 500, 1000] })
    .toMatchObject({ source, reason });
}

async function loadFixture(): Promise<ExceptionFixture> {
  try {
    return JSON.parse(await readFile(fixturePath, 'utf8')) as ExceptionFixture;
  } catch {
    throw new Error(`fixture が読めない: ${fixturePath}（scripts/generate-tatebayashi-exception.mjs で生成する）`);
  }
}

test('特例保存の三角網を、再起動・再編集・履歴・ZIP経由で維持し、清書回復後は通常保存へ戻る',
  async ({}, testInfo) => {
    test.setTimeout(1_200_000);
    const f = await loadFixture();
    expect(f.schemaVersion).toBe(1);
    expect(f.map.crs).toEqual({ epsg: 3857 });
    expect(f.exception.evidence?.eligible).toBe(true);
    expect(f.exception.cleanCompiled?.strict_status).toBe('strict_error');
    expect(f.exception.compiled.meshOrigin).toBe('incremental');
    expect(f.continuation.phases.move.cleanCompiled?.strict_status).not.toBe('strict');

    const root = testInfo.outputPath('app-profile');
    await mkdir(root, { recursive: true });
    const slug = 'tatebayashi-incremental';
    let runtime = await launchMeshApp(root, true);
    const checkpoints: Record<string, unknown> = {};
    const stage = (name: string) => console.log(`[stage] ${name} ${Date.now()}`);
    const capture = async (label: string) => {
      stage(label);
      const state = await takeMeshState(runtime.page);
      checkpoints[label] = {
        ...state,
        trace: state.trace.map(({ seq, at, worker, id, direction, type, payload, result, error }) => ({
          seq, at, worker, id, direction, type, error,
          layerKey: payload?.layerKey ?? payload?.request?.layerKey,
          base: payload?.base, status: result?.status, reason: result?.reason, stamp: result?.stamp,
          decision: result?.decision, patchMode: result?.patch?.mode,
        })),
      };
      return state;
    };
    try {
      await installMeshObserver(runtime.page); // MapEdit を開く前
      const seeded = await seedExceptionMap(runtime.page, f, slug);
      stage('grid');
      await installGridPyramid(runtime.page, seeded.uid,
        [f.map.width, f.map.height],
        path.join(projectRoot, 'tests/fixtures/j6-crs/assets/grid-256.png'));
      await openMeshMap(runtime.page, seeded.uid);
      await waitForMeshSettled(runtime.page, f.exception.compiled.points);
      assertMeshAndTransforms((await capture('opened-exception')).compiled, f.exception.compiled);
      await expectSpecialMeshNotice(runtime.page, true);

      // 実 toolbar の保存が有効になるよう、書誌を変える（最初の保存は幾何を変えない）
      await runtime.page.getByTestId('map-title').fill('館林城下町・保存再起動確認');
      await runtime.page.getByTestId('map-title').blur();
      stage('before-save0');
      const s0 = await saveMeshViaUi(runtime.page, seeded.uid);
      stage('after-save0');
      assertMeshAndTransforms(persistedCompiled(s0), f.exception.compiled);

      // 実プロセス境界: 同じ profile。再 seed はせず、page.reload の近道も使わない
      stage('before-restart1');
      runtime = await restartMeshApp(runtime.app, root);
      await installMeshObserver(runtime.page);
      stage('after-restart1');
      const s0Reopened = await storedMap(runtime.page, seeded.uid);
      assertMeshAndTransforms(persistedCompiled(s0Reopened), persistedCompiled(s0));
      await openMeshMap(runtime.page, seeded.uid);
      await waitForMeshSettled(runtime.page, f.exception.compiled.points);
      const beforeEdit = await capture('cold-reopen');
      assertMeshAndTransforms(beforeEdit.compiled, f.exception.compiled);
      await expectSpecialMeshNotice(runtime.page, true);
      const traceStart = (await readMeshTrace(runtime.page)).length;

      // 紙面 X の 1 点を実数値欄で編集。raw な gcps の代入も、ドラッグ経路の丸めも使わない
      stage('before-edit');
      await editPaperCoordinate(runtime.page, f.continuation.pointIndex, 'x', f.continuation.after);
      stage('after-edit');
      await waitForMeshSettled(runtime.page, f.continuation.phases.move.compiled.points);
      stage('after-edit-settled');
      await assertFirstEditRestored(runtime.page, traceStart);
      await expectFinalizedSince(runtime.page, traceStart, 'incremental', 'specialSave');
      const moved = await capture('edited-and-finalized');
      assertMeshAndTransforms(moved.compiled, f.continuation.phases.move.compiled);
      expect(moved.history.length).toBe(beforeEdit.history.length + 1);
      expect(moved.isDirty).toBe(true);
      // 下書きもアイドル清書も、明示の保存の前に保存先を書き換えない
      assertMeshAndTransforms(persistedCompiled(await storedMap(runtime.page, seeded.uid)), persistedCompiled(s0));

      await expect(runtime.page.getByTestId('editor-undo')).toBeEnabled();
      const undoTraceStart = (await readMeshTrace(runtime.page)).length;
      await runtime.page.getByTestId('editor-undo').click();
      await waitForMeshSettled(runtime.page, f.continuation.phases.undo.compiled.points);
      await expectFinalizedSince(runtime.page, undoTraceStart, 'incremental', 'specialSave');
      const undone = await capture('undo-and-finalized');
      assertMeshAndTransforms(undone.compiled, f.continuation.phases.undo.compiled);
      expect(undone.history.length).toBe(moved.history.length);
      expect(undone.history.pointer).toBe(beforeEdit.history.pointer);
      expect(undone.history.canRedo).toBe(true);

      const redoTraceStart = (await readMeshTrace(runtime.page)).length;
      await runtime.page.getByTestId('editor-redo').click();
      await waitForMeshSettled(runtime.page, f.continuation.phases.redo.compiled.points);
      await expectFinalizedSince(runtime.page, redoTraceStart, 'incremental', 'specialSave');
      const redone = await capture('redo-and-finalized');
      assertMeshAndTransforms(redone.compiled, f.continuation.phases.redo.compiled);
      expect(redone.history.length).toBe(moved.history.length);
      expect(redone.history.pointer).toBe(moved.history.pointer);
      const s1 = await saveMeshViaUi(runtime.page, seeded.uid);
      assertMeshAndTransforms(persistedCompiled(s1), redone.compiled);
      expect(persistedCompiled(s1).meshOrigin).toBe('incremental');

      // アイドル清書で needsFinalize は済んでいる。その結果を保存・再起動で保つ
      runtime = await restartMeshApp(runtime.app, root);
      await installMeshObserver(runtime.page);
      await openMeshMap(runtime.page, seeded.uid);
      await waitForMeshSettled(runtime.page, persistedCompiled(s1).points);
      assertMeshAndTransforms((await capture('second-cold-reopen')).compiled, persistedCompiled(s1));

      stage('before-export');
      const zipPath = testInfo.outputPath('incremental-original.zip');
      const exported = await exportMeshZip(runtime.app, runtime.page, slug, zipPath);
      assertMeshAndTransforms(exported.compiled, persistedCompiled(s1));
      expect(exported.compiled.meshOrigin).toBe('incremental');

      stage('before-import');
      const copySlug = `${slug}-copy`;
      const imported = await importMeshZipAsCopy(runtime.app, runtime.page, zipPath,
        testInfo.outputPath('incremental-copy.zip'), slug, copySlug);
      expect(imported.uid).not.toBe(seeded.uid);
      assertMeshAndTransforms(persistedCompiled(imported), exported.compiled);
      await openMeshMap(runtime.page, imported.uid);
      await waitForMeshSettled(runtime.page, exported.compiled.points);
      assertMeshAndTransforms((await capture('reimported-exception')).compiled, exported.compiled);
      await expectSpecialMeshNotice(runtime.page, true);

      // 実 Maplat プレビュー・実アプリ ZIP・HTTP 配信した Maplat の表示と再読込
      stage('before-viewer');
      const viewer = await verifyIncrementalMapInViewer({
        app: runtime.app, page: runtime.page,
        mapUid: imported.uid, mapSlug: copySlug,
        expectedCompiled: persistedCompiled(imported),
        artifactRoot: testInfo.outputPath('viewer-after-reimport'),
      });
      await testInfo.attach('viewer-observations', { path: viewer.reportPath, contentType: 'application/json' });
      await testInfo.attach('viewer-preview-grid', { path: viewer.previewScreenshot, contentType: 'image/png' });
      await testInfo.attach('viewer-exported-grid', { path: viewer.screenshot, contentType: 'image/png' });
      await testInfo.attach('viewer-exported-grid-reloaded', { path: viewer.reloadScreenshot, contentType: 'image/png' });

      // 回復の編集は、Redo の清書後の状態から始まる。ZIP 取込後の実編集と、通常の strict への清書を通す
      stage('before-recovery');
      const recovery = f.recovery;
      if (!recovery || recovery.edits.length !== 1) {
        throw new Error('fixture が 1 点の回復編集を提供すること（飛ばさない）');
      }
      const recoveryEdit = recovery.edits[0];
      expect(recoveryEdit.after[1]).toBe(recoveryEdit.before[1]);
      const importTraceStart = (await readMeshTrace(runtime.page)).length;
      await editPaperCoordinate(runtime.page, recoveryEdit.pointIndex, 'x', recoveryEdit.after[0]);
      await waitForMeshSettled(runtime.page, recovery.compiled.points);
      await assertFirstEditRestored(runtime.page, importTraceStart);
      await expectFinalizedSince(runtime.page, importTraceStart, 'rebuild', 'rebuildStrict');
      const recovered = await capture('normal-strict-recovered');
      assertMeshAndTransforms(recovered.compiled, recovery.cleanCompiled);
      expect(recovered.compiled.strict_status).toBe('strict');
      expect(recovered.compiled.meshOrigin).toBeUndefined();
      // 保存の開始時の通知の消去と区別するため、rebuildStrict の直後・保存前に確かめる
      await expectSpecialMeshNotice(runtime.page, false);
      stage('before-save2');
      const s2 = await saveMeshViaUi(runtime.page, imported.uid);
      assertMeshAndTransforms(persistedCompiled(s2), recovery.cleanCompiled);

      runtime = await restartMeshApp(runtime.app, root);
      await installMeshObserver(runtime.page);
      await openMeshMap(runtime.page, imported.uid);
      await waitForMeshSettled(runtime.page, recovery.compiled.points);
      assertMeshAndTransforms((await capture('recovered-cold-reopen')).compiled, recovery.cleanCompiled);
      expect(persistedCompiled(await storedMap(runtime.page, imported.uid)).meshOrigin).toBeUndefined();
      await expectSpecialMeshNotice(runtime.page, false);
      // コピーの操作と後の worker の世代が、元の地図に混ざらないこと
      assertMeshAndTransforms(persistedCompiled(await storedMap(runtime.page, seeded.uid)), persistedCompiled(s1));
    } finally {
      try { await capture('final'); } catch { /* 既に閉じていることがある */ }
      const resultPath = testInfo.outputPath('mesh-checkpoints.json');
      await writeFile(resultPath, JSON.stringify({ manifest: f.manifest, checkpoints }, null, 2));
      await testInfo.attach('mesh-checkpoints', { path: resultPath, contentType: 'application/json' });
      try { await restoreDialogs(runtime.app); } catch { /* 後始末のみ。検査の主張にしない */ }
      await quitElectronApplication(runtime.app);
    }
  });

test('アイドル清書前の実保存が清書を待ち、特例の三角網を永続化する',
  async ({}, testInfo) => {
    test.setTimeout(300_000);
    const f = await loadFixture();
    const root = testInfo.outputPath('immediate-save-profile');
    await mkdir(root, { recursive: true });
    let runtime = await launchMeshApp(root, true);
    try {
      await installMeshObserver(runtime.page);
      const seeded = await seedExceptionMap(runtime.page, f, 'tatebayashi-immediate-save');
      await installGridPyramid(runtime.page, seeded.uid, [f.map.width, f.map.height],
        path.join(projectRoot, 'tests/fixtures/j6-crs/assets/grid-256.png'));
      await openMeshMap(runtime.page, seeded.uid);
      await waitForMeshSettled(runtime.page, f.exception.compiled.points);
      const baseline = await storedMap(runtime.page, seeded.uid);
      // 書誌を先に変える。これで保存ボタンが先に有効になり、編集の直後のクリックが
      // アイドル清書（1 秒）の前に届く（幾何は変えないので、編集は E1 の 1 件だけ）
      await runtime.page.getByTestId('map-title').fill('館林城下町・保存と清書の順');
      await runtime.page.getByTestId('map-title').blur();
      await expect(runtime.page.getByTestId('editor-save')).toBeEnabled({ timeout: 30_000 });
      const traceStart = (await readMeshTrace(runtime.page)).length;
      // 受動のイベント監視で、renderer の時計での実クリックの境界を作る
      await runtime.page.evaluate(() => {
        const button = document.querySelector('[data-testid="editor-save"]');
        if (!button) throw new Error('保存ボタンが無い');
        button.addEventListener('click', () => {
          const g = window as any;
          g.__incrementalSaveClick = {
            at: Date.now(), traceLength: g.__incrementalMeshObserver.trace.length,
          };
        }, { capture: true, once: true });
      });
      await editPaperCoordinate(runtime.page, f.continuation.pointIndex, 'x', f.continuation.after);
      // ここでは清書を待たない。保存自身が今の編集と清書を待つこと
      const saved = await saveMeshViaUi(runtime.page, seeded.uid, baseline.revision);
      await waitForMeshSettled(runtime.page, f.continuation.phases.move.compiled.points);
      const clicked = await runtime.page.evaluate(() => (window as any).__incrementalSaveClick);
      expect(clicked, '実 toolbar のクリックがあること').toBeTruthy();
      const trace = await readMeshTrace(runtime.page);
      const beforeClick = trace.slice(traceStart, clicked.traceLength);
      await writeFile(testInfo.outputPath('before-click-trace.json'), JSON.stringify({ clicked, traceStart, beforeClick }, null, 2));
      expect(beforeClick.filter(e => e.direction === 'request' && e.type === 'finalize'),
        '前提不成立: クリック前にアイドル清書が始まっており、保存時の経路の検査にならない')
        .toEqual([]);
      const finalizer = trace.slice(clicked.traceLength).find(e =>
        e.direction === 'response' && e.type === 'finalize');
      expect(finalizer?.result?.decision).toEqual({ source: 'incremental', reason: 'specialSave' });
      expect(finalizer?.result?.result?.[1]?.strict_status).toBe('strict');
      expect(finalizer?.result?.result?.[1]?.meshOrigin).toBe('incremental');
      await assertFirstEditRestored(runtime.page, traceStart);
      assertMeshAndTransforms(persistedCompiled(saved), f.continuation.phases.move.compiled);
      runtime = await restartMeshApp(runtime.app, root);
      await installMeshObserver(runtime.page);
      await openMeshMap(runtime.page, seeded.uid);
      await waitForMeshSettled(runtime.page, persistedCompiled(saved).points);
      assertMeshAndTransforms((await takeMeshState(runtime.page)).compiled, persistedCompiled(saved));
      await writeFile(testInfo.outputPath('save-time-trace.json'), JSON.stringify({
        clicked,
        trace: trace.map(({ seq, at, worker, id, direction, type, payload, result, error }) => ({
          seq, at, worker, id, direction, type, error,
          base: payload?.base, status: result?.status, stamp: result?.stamp,
          decision: result?.decision, patchMode: result?.patch?.mode,
        })),
      }, null, 2));
    } finally {
      try { await restoreDialogs(runtime.app); } catch { /* 後始末のみ */ }
      await quitElectronApplication(runtime.app);
    }
  });

test('局所更新がオフなら特例を流用せず、再編集後の通常のstrict_errorを保存し、GCPを残す',
  async ({}, testInfo) => {
    test.setTimeout(300_000);
    const f = await loadFixture();
    const root = testInfo.outputPath('off-app-profile');
    await mkdir(root, { recursive: true });
    let runtime = await launchMeshApp(root, true, false);
    try {
      await installMeshObserver(runtime.page);
      const seeded = await seedExceptionMap(runtime.page, f, 'tatebayashi-incremental-off');
      await installGridPyramid(runtime.page, seeded.uid,
        [f.map.width, f.map.height],
        path.join(projectRoot, 'tests/fixtures/j6-crs/assets/grid-256.png'));
      await openMeshMap(runtime.page, seeded.uid);
      await waitForMeshSettled(runtime.page, f.exception.compiled.points);
      // 設定が切でも、読込みだけでは保存済みの網を保つ
      assertMeshAndTransforms((await takeMeshState(runtime.page)).compiled, f.exception.compiled);
      const traceStart = (await readMeshTrace(runtime.page)).length;
      await editPaperCoordinate(runtime.page, f.continuation.pointIndex, 'x', f.continuation.after);
      const expected = f.continuation.phases.move.cleanCompiled;
      if (!expected) throw new Error('独立した全部組み直しの参照が無い');
      await waitForMeshSettled(runtime.page, expected.points);
      const changed = await takeMeshState(runtime.page);
      const trace = (await readMeshTrace(runtime.page)).slice(traceStart);
      const requests = trace.filter(e => e.direction === 'request');
      expect(requests.some(e => e.type === 'rebuild' || e.type === 'updateTin')).toBe(true);
      expect(requests.filter(e => ['restore', 'applyEdits'].includes(e.type))).toEqual([]);
      expect(changed.compiled).toEqual(expected);
      expect(changed.compiled.strict_status).toBe('strict_error');
      expect(changed.compiled.meshOrigin).toBeUndefined();
      expect(changed.gcps).toEqual(expected.points);
      expect(changed.edges).toEqual(f.exception.edges);
      // strict_error は今の Editor では編集・保存できる。拒否されるのはプレビューだけ
      const saved = await saveMeshViaUi(runtime.page, seeded.uid);
      expect(persistedCompiled(saved)).toEqual(expected);
      runtime = await restartMeshApp(runtime.app, root, false);
      await installMeshObserver(runtime.page);
      const persisted = await storedMap(runtime.page, seeded.uid);
      expect(persistedCompiled(persisted)).toEqual(expected);
      expect(persisted.gcps.map((g: any) => [g[0], g[1]])).toEqual(expected.points);
      expect(persisted.edges).toEqual(f.exception.edges);
      const preview = await runtime.page.evaluate(async (uid) => {
        try { await window.mapedit.previewSource(uid); return { rejected: false, message: '' }; }
        catch (e) { return { rejected: true, message: String(e) }; }
      }, seeded.uid);
      expect(preview.rejected).toBe(true);
      expect(preview.message).toContain('appedit.preview.strict_error');
      await writeFile(testInfo.outputPath('negative-state.json'), JSON.stringify({ trace, persisted }, null, 2));
    } finally {
      try { await restoreDialogs(runtime.app); } catch { /* 後始末のみ */ }
      await quitElectronApplication(runtime.app);
    }
  });
