// 利用範囲の小窓（多角形）の頂点の表・形の検査・キーボードと取り消しの境界。
//
//   1. 表の入力が存在範囲と重ならないとき、入れた値を消さず、行に赤枠と理由を出す。画面の外の値は地図を寄せる
//   2. 表で直した頂点の強調（地図の丸）が、今の位置に付く。× で消すと丸も消える
//   3. 一直線の形は「広さが無い」と出る（「辺が交わっています」ではない）。へこみの深い形は引き戻しの警告が出る
//   4. 頂点 256 の上限: 「頂点を追加」が押せず理由が出る。切り取りで 257 になる形は前の形へ戻る
//   5. 文字欄の Ctrl+Z は文字の取り消し（小窓の取り消しではない）。メニューの取り消しは小窓の中で働く
//   6. role="dialog"・aria-modal。Tab が小窓の外へ出ない
import { expect, test } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { historyPointer, launchApp, openSourceCard, savedEnvelope } from './helpers/appSourceCard';
import { PENTAGON, currentRing, modal, openModal, vertexRowCount } from './helpers/envelopeModal';

const circle = (n: number, cx = 131, cy = 33.1, rx = 0.6, ry = 0.5): [number, number][] =>
  Array.from({ length: n }, (_, i) => [
    Math.round((cx + rx * Math.cos((2 * Math.PI * i) / n)) * 1e6) / 1e6,
    Math.round((cy + ry * Math.sin((2 * Math.PI * i) / n)) * 1e6) / 1e6,
  ]);

test('表の入力が存在範囲と重ならないと、入れた値を消さず行に赤と理由を出す', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-t1-')), { width: 1280, height: 800 });
  try {
    // 存在範囲（九州北部）の外にある 3 頂点の保存済みの値。開くだけでは切り取らない
    const outside: [number, number][] = [[140, 35], [141, 35], [140.5, 36]];
    const { card } = await openSourceCard(page, 'polyt1', { envelopeLngLats: outside });
    await openModal(page, card);
    const diagnostics = page.getByTestId('envelope-coord-diagnostics');
    // 外のまま 1 欄を直す → 形全体が存在範囲と重ならないので反映できない。入れた文字は残り、行が赤になる
    await page.getByTestId('envelope-vertex-lng-0').fill('140.1');
    await page.getByTestId('envelope-vertex-lng-0').press('Enter');
    await expect(diagnostics).toContainText('存在範囲と重なっていません', { timeout: 15000 });
    await expect(page.getByTestId('envelope-vertex-lng-0')).toHaveValue('140.1');
    await expect(page.getByTestId('envelope-vertex-lng-0')).toHaveClass(/is-invalid/);
    await expect(page.getByTestId('envelope-vertex-lat-0')).toHaveClass(/is-invalid/);
    expect(await currentRing(page), '輪は前のまま').toEqual(outside);
  } finally {
    await quitElectronApplication(app);
  }
});

test('表で直した頂点の強調が今の位置に付き、× で消すと丸も消える', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-t2-')), { width: 1280, height: 800 });
  try {
    const { card } = await openSourceCard(page, 'polyt2', { envelopeLngLats: PENTAGON });
    await openModal(page, card);
    const highlight = () => page.evaluate(() => (window as any).envelopeModalDebug.highlight());
    // 行にフォーカスすると、その頂点に丸が付く
    await page.getByTestId('envelope-vertex-lng-2').focus();
    await expect.poll(highlight).toEqual([PENTAGON[2]]);
    // 欄を直して Enter → 丸は直した今の位置に付く
    await page.getByTestId('envelope-vertex-lng-2').fill('131.2');
    await page.getByTestId('envelope-vertex-lng-2').press('Enter');
    await expect.poll(highlight, { timeout: 15000 }).toEqual([[131.2, PENTAGON[2][1]]]);
    // × で別の行を消すと、古い位置の丸は残らない
    await page.getByTestId('envelope-vertex-lng-1').focus();
    await expect.poll(highlight).toHaveLength(1);
    await page.getByTestId('envelope-vertex-remove-1').click();
    await expect.poll(highlight, { timeout: 15000 }).toEqual([]);
  } finally {
    await quitElectronApplication(app);
  }
});

test('一直線の形は「広さが無い」と出る。へこみの深い形は引き戻しの警告が出る', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-t3-')), { width: 1280, height: 800 });
  try {
    // 同じ緯度に並んだ 3 頂点（面積 0）。保存済みの値でも、開くと理由が出る
    const line: [number, number][] = [[130.5, 33], [131, 33], [131.5, 33]];
    const { card } = await openSourceCard(page, 'polyt3', { envelopeLngLats: line });
    await openModal(page, card);
    const diagnostics = page.getByTestId('envelope-coord-diagnostics');
    await expect(diagnostics).toContainText('広さがありません', { timeout: 15000 });
    await expect(diagnostics).not.toContainText('辺が交わっています');
    await expect(page.getByTestId('envelope-confirm')).toBeDisabled();
    // 1 つを動かして広さを持たせると、理由が消えて確定できる
    await page.getByTestId('envelope-vertex-lat-1').fill('33.4');
    await page.getByTestId('envelope-vertex-lat-1').press('Enter');
    await expect(diagnostics).toHaveCount(0, { timeout: 15000 });
    await expect(page.getByTestId('envelope-confirm')).toBeEnabled();
  } finally {
    await quitElectronApplication(app);
  }

  const second = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-t3b-')), { width: 1280, height: 800 });
  try {
    // コの字（頂点の平均の点が形の外）: 確定はできるが、引き戻しの警告が出る
    const u: [number, number][] = [[130.3, 32.6], [131.7, 32.6], [131.7, 33.7], [131.3, 33.7], [131.3, 33.0], [130.7, 33.0], [130.7, 33.7], [130.3, 33.7]];
    const { card } = await openSourceCard(second.page, 'polyt3b', { envelopeLngLats: u });
    await openModal(second.page, card);
    await expect(second.page.getByTestId('envelope-coord-diagnostics')).toContainText('範囲の中へ戻らない向き', { timeout: 15000 });
    await expect(second.page.getByTestId('envelope-confirm')).toBeEnabled();
  } finally {
    await quitElectronApplication(second.app);
  }
});

test('頂点 256 の上限: 「頂点を追加」が押せず理由が出る。切り取りで 257 になる形は前の形へ戻る', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-t4-')), { width: 1280, height: 800 });
  try {
    // 256 頂点の円（存在範囲の中。西の端は 130.4）
    const ring256 = circle(256);
    const { card } = await openSourceCard(page, 'polyt4', { envelopeLngLats: ring256 });
    await openModal(page, card);
    await expect(vertexRowCount(page)).toHaveCount(256);
    await expect(page.getByTestId('envelope-vertex-add')).toBeDisabled();
    await expect(page.getByTestId('envelope-vertex-add-reason')).toBeVisible();
    // 西の端の頂点を存在範囲の外（西 130.25 の外）へ動かす: 切り取りで頂点が 1 つ増えて 257 になる → 前の形へ戻り、理由が出る
    const before = await currentRing(page);
    await page.getByTestId('envelope-vertex-lng-128').fill('129.5');
    await page.getByTestId('envelope-vertex-lng-128').press('Enter');
    await expect(page.getByTestId('envelope-coord-diagnostics')).toContainText('256', { timeout: 15000 });
    expect(await currentRing(page), '壊れた値は持たず、前の輪のまま').toEqual(before);
    // 入れた文字は残り、行が赤になる
    await expect(page.getByTestId('envelope-vertex-lng-128')).toHaveValue('129.5');
    await expect(page.getByTestId('envelope-vertex-lng-128')).toHaveClass(/is-invalid/);
  } finally {
    await quitElectronApplication(app);
  }
});

test('文字欄の Ctrl+Z は文字の取り消し。メニューの取り消しは小窓の中で働き、背後のアプリ編集は戻らない', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-t5-')), { width: 1280, height: 800 });
  try {
    const { card, masterSlug } = await openSourceCard(page, 'polyt5', { envelopeLngLats: PENTAGON });
    const start = await historyPointer(page);
    await openModal(page, card);
    await page.getByTestId('envelope-vertex-add').click();
    await expect(vertexRowCount(page)).toHaveCount(6);
    // 文字欄で打った文字は、Ctrl+Z（Mac は ⌘Z）で文字として取り消される（小窓の取り消しは動かない）
    const field = page.getByTestId('envelope-vertex-lng-0');
    await field.focus();
    await page.keyboard.type('9');
    await page.keyboard.press('ControlOrMeta+z');
    expect((await currentRing(page))!.length, '小窓の取り消しは動かない').toBe(6);
    // メニューの取り消し（欄の外）→ 小窓の手が 1 つ戻る。背後のアプリ編集は戻らない
    await page.getByTestId('envelope-shape-bar').click({ position: { x: 5, y: 5 } });
    await evalMain(app, ({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('main-process-message', 'menu:undo');
    });
    await expect.poll(async () => (await currentRing(page))!.length, { timeout: 15000 }).toBe(5);
    expect(await historyPointer(page)).toBe(start);
    // ヘッダーの取り消しボタンも、小窓が開いている間はアプリ文書を戻さない
    expect(await savedEnvelope(page, masterSlug)).toEqual(PENTAGON);
  } finally {
    await quitElectronApplication(app);
  }
});

test('role="dialog"・aria-modal。Tab が小窓の外へ出ない', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp(await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-t6-')), { width: 1280, height: 800 });
  try {
    const { card, masterSlug } = await openSourceCard(page, 'polyt6', { envelopeLngLats: PENTAGON });
    await openModal(page, card);
    await expect(modal(page)).toHaveAttribute('role', 'dialog');
    await expect(modal(page)).toHaveAttribute('aria-modal', 'true');
    const title = await modal(page).getAttribute('aria-labelledby');
    await expect(page.locator(`#${title}`)).toContainText('利用範囲を指定');
    // Tab を何度押しても、フォーカスは小窓の中にある（最後の次は最初へ、Shift＋Tab は逆）
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="envelope-editor-dialog"]'))).toBe(true);
    }
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Shift+Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="envelope-editor-dialog"]'))).toBe(true);
    }
    // 小窓を閉じると、取り消しの札が外れ、アプリ編集の取り消しが働く
    await modal(page).getByRole('button', { name: 'キャンセル' }).click();
    await expect(modal(page)).not.toBeVisible();
    await card.getByTestId('app-source-clear-envelopeLngLats').click();
    expect(await savedEnvelope(page, masterSlug)).toBeNull();
    await page.getByTestId('editor-undo').click();
    await expect.poll(() => savedEnvelope(page, masterSlug), { timeout: 15000 }).toEqual(PENTAGON);
  } finally {
    await quitElectronApplication(app);
  }
});
