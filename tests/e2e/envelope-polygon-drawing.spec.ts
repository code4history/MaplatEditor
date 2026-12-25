// 利用範囲の小窓（多角形）の「描いている途中」と「何も変えない」の振る舞い。
//
//   1. 形が無い間は、地図の下に 1 行の案内が出る。置き始めると、描く手が見える
//   2. 描いている途中で「確定」: 3 つ以上なら形を閉じて確定し、3 つ未満の間は押せず、理由が出る
//   3. Esc で描画を中止、Backspace で 1 点戻す。二重クリックでも閉じる
//   4. キャンセル・× で閉じても、アプリ文書と履歴は変わらず、その後のアプリ編集の取り消しが働く
//   5. 何も変えずに確定すると、閉じるだけ（7 桁以上の値・閉じた輪でも、値も履歴も変わらない）
import { expect, test } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { historyPointer, launchApp, openSourceCard, savedEnvelope } from './helpers/appSourceCard';
import { PENTAGON, clickMap, currentRing, modal, openModal, placeVertices, vertexRowCount } from './helpers/envelopeModal';

test('形が無い間は案内が出る。描いている途中の「確定」は、3 つ以上なら閉じて確定し、3 つ未満の間は押せず理由が出る', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-d1-')), { width: 1280, height: 800 });
  try {
    const { card, masterSlug } = await openSourceCard(page, 'polyd1');
    const start = await historyPointer(page);
    await openModal(page, card);
    await page.getByTestId('envelope-shape-polygon').click();
    // 形が無い間の案内（1 行）
    await expect(page.getByTestId('envelope-polygon-draw-hint')).toContainText('最初の頂点をクリックすると形が閉じます');

    // 2 つ置いた間は「確定」が押せず、理由が出る
    await placeVertices(page, PENTAGON.slice(0, 2));
    await expect(page.getByTestId('envelope-confirm')).toBeDisabled();
    await expect(page.getByTestId('envelope-coord-diagnostics')).toContainText('頂点を 3 つ以上');
    // 3 つ目を置くと押せる。押すと形を閉じて確定する（黙って閉じて何も残らない、にならない）
    await clickMap(page, PENTAGON[2][0], PENTAGON[2][1]);
    await expect(page.getByTestId('envelope-confirm')).toBeEnabled();
    await page.getByTestId('envelope-confirm').click();
    await expect(modal(page)).not.toBeVisible({ timeout: 15000 });
    const saved = (await savedEnvelope(page, masterSlug)) as number[][];
    expect(saved.length, '置いた 3 つの頂点で閉じた形が保存される').toBe(3);
    expect(await historyPointer(page)).toBe((start as number) + 1);
  } finally {
    await quitElectronApplication(app);
  }
});

test('Esc で描画を中止し、Backspace で 1 点戻す。二重クリックでも閉じる', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-d2-')), { width: 1280, height: 800 });
  try {
    const { card } = await openSourceCard(page, 'polyd2');
    await openModal(page, card);
    await page.getByTestId('envelope-shape-polygon').click();

    // Backspace で 1 点戻す: 3 つ置いて 1 つ戻すと、まだ閉じられない（押せない）
    await placeVertices(page, PENTAGON.slice(0, 3));
    await expect(page.getByTestId('envelope-confirm')).toBeEnabled();
    await page.keyboard.press('Backspace');
    await expect(page.getByTestId('envelope-confirm')).toBeDisabled();
    // Esc で中止: 何も残らず、案内が戻る
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('envelope-polygon-draw-hint')).toBeVisible();
    await expect(page.getByTestId('envelope-confirm')).toBeEnabled();
    expect(await currentRing(page)).toBeNull();
    // 中止の後は、また描ける。二重クリックで閉じる
    await placeVertices(page, PENTAGON.slice(0, 3));
    await clickMap(page, PENTAGON[3][0], PENTAGON[3][1], { dblclick: true });
    await expect.poll(() => currentRing(page), { timeout: 15000 }).not.toBeNull();
    expect((await currentRing(page))!.length).toBeGreaterThanOrEqual(3);
    // 閉じた後は頂点を動かす道具だけ（描く道具は止まる）
    await expect(vertexRowCount(page)).not.toHaveCount(0);
  } finally {
    await quitElectronApplication(app);
  }
});

test('キャンセル・× で閉じてもアプリ文書と履歴は変わらず、その後のアプリ編集の取り消しが働く', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-d3-')), { width: 1280, height: 800 });
  try {
    const { card, masterSlug } = await openSourceCard(page, 'polyd3', { envelopeLngLats: PENTAGON });
    const start = await historyPointer(page);
    // 小窓で形を変えてキャンセル
    await openModal(page, card);
    await page.getByTestId('envelope-vertex-add').click();
    await expect(vertexRowCount(page)).toHaveCount(6);
    await modal(page).getByRole('button', { name: 'キャンセル' }).click();
    await expect(modal(page)).not.toBeVisible();
    expect(await savedEnvelope(page, masterSlug)).toEqual(PENTAGON);
    expect(await historyPointer(page)).toBe(start);
    // × で閉じても同じ
    await openModal(page, card);
    await page.getByTestId('envelope-vertex-add').click();
    await modal(page).locator('.btn-close').click();
    await expect(modal(page)).not.toBeVisible();
    expect(await savedEnvelope(page, masterSlug)).toEqual(PENTAGON);
    expect(await historyPointer(page)).toBe(start);

    // 小窓が閉じた後は、アプリ編集の取り消しが働く: 範囲を × で外し → 取り消しで戻る
    await card.getByTestId('app-source-clear-envelopeLngLats').click();
    expect(await savedEnvelope(page, masterSlug)).toBeNull();
    await page.getByTestId('editor-undo').click();
    await expect.poll(() => savedEnvelope(page, masterSlug), { timeout: 15000 }).toEqual(PENTAGON);
  } finally {
    await quitElectronApplication(app);
  }
});

test('何も変えずに確定すると閉じるだけ: 7 桁以上の値・閉じた輪でも、値も履歴も変わらない', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-d4-')), { width: 1280, height: 800 });
  try {
    // 7 桁以上の 5 頂点
    const precise: [number, number][] = PENTAGON.map(([x, y]) => [x + 0.00000012, y + 0.00000034]);
    const first = await openSourceCard(page, 'polyd4', { envelopeLngLats: precise });
    const start = await historyPointer(page);
    await openModal(page, first.card);
    await page.getByTestId('envelope-confirm').click();
    await expect(modal(page)).not.toBeVisible({ timeout: 15000 });
    expect(await savedEnvelope(page, first.masterSlug), '7 桁以上の値のまま').toEqual(precise);
    expect(await historyPointer(page), '履歴は増えない').toBe(start);
  } finally {
    await quitElectronApplication(app);
  }

  const second = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-d4b-')), { width: 1280, height: 800 });
  try {
    // 閉じた輪の矩形（5 つ目が 1 つ目と同じ）
    const closed: [number, number][] = [[130.5, 32.6], [131.4, 32.6], [131.4, 33.2], [130.5, 33.2], [130.5, 32.6]];
    const { card, masterSlug } = await openSourceCard(second.page, 'polyd4b', { envelopeLngLats: closed });
    const start = await historyPointer(second.page);
    await openModal(second.page, card);
    await second.page.getByTestId('envelope-confirm').click();
    await expect(modal(second.page)).not.toBeVisible({ timeout: 15000 });
    expect(await savedEnvelope(second.page, masterSlug), '閉じた輪のまま').toEqual(closed);
    expect(await historyPointer(second.page)).toBe(start);
  } finally {
    await quitElectronApplication(second.app);
  }
});
