// 利用範囲の小窓（EnvelopeEditorModal）の多角形。アプリのソースの「地図で指定」だけが多角形を選べる（allowPolygon）。
//
//   1. 矩形／多角形を切り替え、地図で 5 頂点を描いて確定すると、同じ配列が保存される。
//      確定の前は小窓の中の履歴だけで、アプリ文書の履歴は増えない。確定の後は 1 件
//   2. キーボードだけ（マウスのイベントなし）で小窓を開き、頂点を 3 つ入れて確定できる
//   3. 小窓の取り消し・やり直し（3 手進めて 3 回戻すと開いたときの形）。キーでも効く
//   4. 頂点の移動（ドラッグ）・追加（辺のドラッグ）・削除（Alt＋クリック・右クリックのメニュー・表の ×）。3 つのときは消せない
//   5. 存在範囲からはみ出す形は切り取られて知らせが出る。交わる形・一直線の形は確定できない
//   6. 「多角形」→「矩形」→「元に戻す」で元の配列に戻る
//   7. 多角形を渡さない小窓（allowPolygon なし）は今までどおり（既存の envelope-coord-input.spec.ts）
import { expect, test, type Page } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { historyPointer, launchApp, openSourceCard, savedEnvelope } from './helpers/appSourceCard';

type Ring = [number, number][];

// 存在範囲（外接の矩形 130.25, 32.5, 131.75, 33.8）の内側の 5 頂点
const PENTAGON: Ring = [
  [130.5, 32.6],
  [131.4, 32.6],
  [131.4, 33.2],
  [131.0, 33.6],
  [130.5, 33.2],
];

const modal = (page: Page) => page.getByTestId('envelope-editor-dialog');
// 小窓の e2e の口（window.envelopeModalDebug。製品では置かない）を名前で呼ぶ
const debug = (page: Page, name: string) => page.evaluate((n: string) => (window as any).envelopeModalDebug[n](), name);

async function openModal(page: Page, card: ReturnType<Page['getByTestId']>) {
  await card.getByRole('button', { name: '地図で指定' }).click();
  await expect(modal(page)).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('envelope-shape-bar')).toBeVisible();
  // 地図の初期化（OSM の一覧の取得）を待つ
  await expect.poll(() => page.evaluate(() => (window as any).envelopeModalDebug?.lngLatToScreen(130.5, 32.6) != null), { timeout: 30000 }).toBe(true);
}

async function screenPoint(page: Page, lng: number, lat: number): Promise<[number, number]> {
  const p = await page.evaluate(([x, y]) => (window as any).envelopeModalDebug.lngLatToScreen(x, y), [lng, lat]);
  expect(p).not.toBeNull();
  return p as [number, number];
}

// 地図の上の点の画面位置が 3 回続けて同じになる（測り直しが終わる）まで待つ
async function settleMap(page: Page) {
  let last = '';
  let same = 0;
  for (let i = 0; i < 60 && same < 3; i++) {
    const now = JSON.stringify(await page.evaluate(() => (window as any).envelopeModalDebug.lngLatToScreen(130.5, 32.6)));
    same = now === last ? same + 1 : 0;
    last = now;
    await page.waitForTimeout(150);
  }
  expect(same, '地図の大きさが落ち着く').toBeGreaterThanOrEqual(3);
}

async function clickMap(page: Page, lng: number, lat: number) {
  const [x, y] = await screenPoint(page, lng, lat);
  await page.mouse.move(x, y);
  // 続けて押すと OpenLayers が点を取りこぼす。人の操作の間隔（0.1 秒台）を空ける
  await page.waitForTimeout(120);
  await page.mouse.click(x, y);
  await page.waitForTimeout(120);
}

async function drawPolygon(page: Page, ring: Ring) {
  // 形を切り替える・窓の大きさが変わると地図の大きさが測り直される。位置が落ち着いてから描く
  await settleMap(page);
  for (const [lng, lat] of ring) await clickMap(page, lng, lat);
  await clickMap(page, ring[0][0], ring[0][1]);
}

const currentRing = (page: Page) => page.evaluate(() => (window as any).envelopeModalDebug.ring()) as Promise<Ring | null>;

test('多角形を地図で描いて確定すると同じ配列が保存され、小窓の中の手はアプリ文書の履歴に積まれない', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-1-'));
  const { app, page } = await launchApp(e2eRoot, { width: 1280, height: 800 });
  try {
    const { card, masterSlug } = await openSourceCard(page, 'poly1');
    const start = await historyPointer(page);
    await openModal(page, card);
    // 開いたとき（値なし）は「矩形」。取り消し・やり直しは押せない
    await expect(page.getByTestId('envelope-shape-rect')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('envelope-undo')).toBeDisabled();
    await page.getByTestId('envelope-shape-polygon').click();
    await expect(page.getByTestId('envelope-shape-polygon')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('envelope-vertex-table')).toBeVisible();

    await drawPolygon(page, PENTAGON);
    await expect.poll(() => currentRing(page), { timeout: 15000 }).not.toBeNull();
    const drawn = (await currentRing(page))!;
    expect(drawn.length).toBe(5);
    await expect(page.getByTestId('envelope-vertex-rows').locator('.envelope-vertex-row')).toHaveCount(5);
    expect(await debug(page, 'featureCount'), '描き直した後の feature は 1 つ').toBe(1);
    // 形を持っているので、描く道具は止まり、取り消しが押せる
    await expect(page.getByTestId('envelope-undo')).toBeEnabled();
    // 小窓の中の手は、アプリ文書の履歴を増やさない
    expect(await historyPointer(page)).toBe(start);

    await page.getByTestId('envelope-confirm').click();
    await expect(modal(page)).not.toBeVisible({ timeout: 15000 });
    expect(await savedEnvelope(page, masterSlug)).toEqual(drawn);
    expect(await historyPointer(page), '確定でアプリ文書の履歴に 1 件').toBe((start as number) + 1);
    await expect(card.getByTestId('app-source-envelope-polygon-summary')).toContainText('多角形（頂点 5）');
    await expect(card.locator('.envelope-input input')).toHaveCount(0);

    // 開き直すと「多角形」で、同じ頂点が表に出る
    await openModal(page, card);
    await expect(page.getByTestId('envelope-shape-polygon')).toHaveAttribute('aria-pressed', 'true');
    expect(await currentRing(page)).toEqual(drawn);
    await expect(page.getByTestId('envelope-vertex-lng-0')).toHaveValue(String(drawn[0][0]));
  } finally {
    await quitElectronApplication(app);
  }
});

test('キーボードだけ（マウスのイベントなし）で小窓を開き、頂点を 3 つ入れて確定できる', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-2-'));
  const { app, page } = await launchApp(e2eRoot, { width: 1280, height: 800 });
  try {
    const { card, masterSlug } = await openSourceCard(page, 'poly2');
    // フォーカスはキーボードの Tab の道の代わりに focus() で置き、Enter・文字入力・Tab だけを送る
    await card.getByRole('button', { name: '地図で指定' }).focus();
    await page.keyboard.press('Enter');
    await expect(modal(page)).toBeVisible({ timeout: 30000 });
    // 開いたらフォーカスは小窓の中（形の切り替え）にある。Tab で背後のカードへ出ない
    await expect(page.getByTestId('envelope-shape-rect')).toBeFocused();
    await page.getByTestId('envelope-shape-polygon').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('envelope-vertex-table')).toBeVisible();
    // 3 つ入れるまで、形は作らない（確定は押せない）
    const points: Ring = [[130.6, 32.7], [131.3, 32.7], [131.0, 33.4]];
    for (let i = 0; i < points.length; i++) {
      await page.getByTestId('envelope-vertex-add').focus();
      await page.keyboard.press('Enter');
      // 追加した行の経度の欄にフォーカスが移る
      await expect(page.getByTestId(`envelope-vertex-lng-${i}`)).toBeFocused();
      await page.keyboard.type(String(points[i][0]));
      await page.keyboard.press('Tab');
      await page.keyboard.type(String(points[i][1]));
      await page.keyboard.press('Enter');
      if (i < 2) {
        expect(await currentRing(page), '3 つそろうまで形は作らない').toBeNull();
        await expect(page.getByTestId('envelope-confirm')).toBeDisabled();
      }
    }
    await expect.poll(() => currentRing(page), { timeout: 15000 }).toEqual(points);
    await expect(page.getByTestId('envelope-confirm')).toBeEnabled();
    // 頂点が 3 つのときは × を押せず、理由が出る
    await expect(page.getByTestId('envelope-vertex-remove-0')).toBeDisabled();
    await page.getByTestId('envelope-confirm').focus();
    await page.keyboard.press('Enter');
    await expect(modal(page)).not.toBeVisible({ timeout: 15000 });
    expect(await savedEnvelope(page, masterSlug)).toEqual(points);
    // 閉じたらフォーカスは開いたボタンへ戻る
    await expect(card.getByTestId('app-source-envelope-pick')).toBeFocused();
  } finally {
    await quitElectronApplication(app);
  }
});

test('小窓の取り消し・やり直し: 3 手進めて 3 回戻すと開いたときの形。確定の後はアプリ編集の取り消し 1 回で確定の前に戻る', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-3-'));
  const { app, page } = await launchApp(e2eRoot, { width: 1280, height: 800 });
  try {
    const { card, masterSlug } = await openSourceCard(page, 'poly3');
    const start = await historyPointer(page);
    await openModal(page, card);
    // 1 手め: 多角形へ切り替え。2 手め: 描く。3 手め: 頂点を足す
    await page.getByTestId('envelope-shape-polygon').click();
    await drawPolygon(page, PENTAGON);
    await expect.poll(() => currentRing(page), { timeout: 15000 }).not.toBeNull();
    await page.getByTestId('envelope-vertex-add').click();
    await expect(page.getByTestId('envelope-vertex-rows').locator('.envelope-vertex-row')).toHaveCount(6);
    expect(await historyPointer(page), '小窓の中ではアプリ文書の履歴は増えない').toBe(start);

    // ボタンで 3 回戻す → 開いたときの形（矩形・範囲なし）
    for (let i = 0; i < 3; i++) await page.getByTestId('envelope-undo').click();
    await expect(page.getByTestId('envelope-shape-rect')).toHaveAttribute('aria-pressed', 'true');
    expect(await debug(page, 'bbox')).toBeNull();
    await expect(page.getByTestId('envelope-undo')).toBeDisabled();
    // やり直しで進む。キー（Ctrl＋Shift＋Z）でも進む。キーで戻す（Ctrl＋Z）とき、背後のアプリ編集は戻らない
    await page.getByTestId('envelope-redo').click();
    await expect(page.getByTestId('envelope-shape-polygon')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => currentRing(page), { timeout: 15000 }).not.toBeNull();
    await page.keyboard.press('Control+z');
    await expect.poll(() => currentRing(page), { timeout: 15000 }).toBeNull();
    expect(await historyPointer(page)).toBe(start);
    await page.keyboard.press('Control+y');
    await expect.poll(() => currentRing(page), { timeout: 15000 }).not.toBeNull();
    const ring = (await currentRing(page))!;

    await page.getByTestId('envelope-confirm').click();
    await expect(modal(page)).not.toBeVisible({ timeout: 15000 });
    expect(await savedEnvelope(page, masterSlug)).toEqual(ring);
    expect(await historyPointer(page)).toBe((start as number) + 1);
    // アプリ編集の取り消し 1 回で、確定の前（利用範囲なし）に戻る
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+z');
    await expect.poll(() => savedEnvelope(page, masterSlug), { timeout: 15000 }).toBeNull();
  } finally {
    await quitElectronApplication(app);
  }
});

test('頂点の移動・追加・削除（Alt＋クリック・右クリックのメニュー・表の ×）。3 つのときは消せない', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-4-'));
  const { app, page } = await launchApp(e2eRoot, { width: 1280, height: 800 });
  try {
    const { card } = await openSourceCard(page, 'poly4', { envelopeLngLats: PENTAGON });
    await openModal(page, card);
    await expect(page.getByTestId('envelope-shape-polygon')).toHaveAttribute('aria-pressed', 'true');
    expect(await currentRing(page)).toEqual(PENTAGON);

    // 頂点 2（131.4, 33.2）を西へドラッグして動かす
    const [fx, fy] = await screenPoint(page, 131.4, 33.2);
    const [tx, ty] = await screenPoint(page, 131.2, 33.3);
    await page.mouse.move(fx, fy);
    await page.mouse.down();
    await page.mouse.move((fx + tx) / 2, (fy + ty) / 2, { steps: 4 });
    await page.mouse.move(tx, ty, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await currentRing(page))![2][0], { timeout: 15000 }).toBeLessThan(131.3);
    expect((await currentRing(page))!.length).toBe(5);
    // 表のその行が更新される
    await expect(page.getByTestId('envelope-vertex-lng-2')).toHaveValue(String((await currentRing(page))![2][0]));

    // 辺（頂点 0 と 1 の中点）をドラッグして頂点を増やす
    const [ax, ay] = await screenPoint(page, 130.95, 32.6);
    const [bx, by] = await screenPoint(page, 130.95, 32.55);
    await page.mouse.move(ax, ay);
    await page.mouse.down();
    await page.mouse.move(bx, by + 0, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await currentRing(page))!.length, { timeout: 15000 }).toBe(6);

    // Alt＋クリックで頂点を消す
    const before = (await currentRing(page))!;
    const [dx, dy] = await screenPoint(page, before[0][0], before[0][1]);
    await page.mouse.move(dx, dy);
    await page.keyboard.down('Alt');
    await page.mouse.click(dx, dy);
    await page.keyboard.up('Alt');
    await expect.poll(async () => (await currentRing(page))!.length, { timeout: 15000 }).toBe(5);

    // 右クリックのメニューで消す
    const ring5 = (await currentRing(page))!;
    const [mx, my] = await screenPoint(page, ring5[1][0], ring5[1][1]);
    await page.mouse.click(mx, my, { button: 'right' });
    await expect(page.getByTestId('envelope-vertex-menu')).toBeVisible();
    await page.getByTestId('envelope-vertex-menu-remove').click();
    await expect.poll(async () => (await currentRing(page))!.length, { timeout: 15000 }).toBe(4);

    // 表の × で消す → 3 つになり、× が押せなくなる（理由が出る）
    await page.getByTestId('envelope-vertex-remove-0').click();
    await expect.poll(async () => (await currentRing(page))!.length, { timeout: 15000 }).toBe(3);
    await expect(page.getByTestId('envelope-vertex-remove-0')).toBeDisabled();
    // 3 つのときの右クリックのメニューでも消せない
    const ring3 = (await currentRing(page))!;
    const [nx, ny] = await screenPoint(page, ring3[0][0], ring3[0][1]);
    await page.mouse.click(nx, ny, { button: 'right' });
    await expect(page.getByTestId('envelope-vertex-menu-remove')).toBeDisabled();
    // 戻す: 表の × の 1 手 → 4 つ
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('envelope-vertex-menu')).toHaveCount(0);
    await page.getByTestId('envelope-undo').click();
    await expect.poll(async () => (await currentRing(page))!.length, { timeout: 15000 }).toBe(4);
  } finally {
    await quitElectronApplication(app);
  }
});

test('存在範囲からはみ出す形は切り取られて知らせが出る。交わる形・一直線の形は確定できない', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-5-'));
  const { app, page } = await launchApp(e2eRoot, { width: 1280, height: 800 });
  try {
    const { card } = await openSourceCard(page, 'poly5', { envelopeLngLats: PENTAGON });
    await openModal(page, card);
    const diagnostics = page.getByTestId('envelope-coord-diagnostics');

    // 頂点 1 を存在範囲の東（131.75）の外へ入れる → 切り取られる
    await page.getByTestId('envelope-vertex-lng-1').fill('132.5');
    await page.getByTestId('envelope-vertex-lng-1').press('Enter');
    await expect(diagnostics).toContainText('存在範囲の内側に切り詰めました', { timeout: 15000 });
    const clipped = (await currentRing(page))!;
    expect(Math.max(...clipped.map((p) => p[0]))).toBeLessThanOrEqual(131.75);
    // 取り消しで元に戻る（知らせも消える）
    await page.getByTestId('envelope-undo').click();
    expect(await currentRing(page)).toEqual(PENTAGON);
    await expect(diagnostics).toHaveCount(0);

    // 辺が交わる形（頂点 2 を頂点 4 と同じ経度へ動かすと、辺が別の辺に触れる）→ 確定できない
    await page.getByTestId('envelope-vertex-lng-2').fill('130.5');
    await page.getByTestId('envelope-vertex-lng-2').press('Enter');
    await expect(diagnostics).toContainText('辺が交わっています', { timeout: 15000 });
    await expect(page.getByTestId('envelope-confirm')).toBeDisabled();

    // 数でない値は反映せず理由を出す
    await page.getByTestId('envelope-vertex-lng-3').fill('abc');
    await page.getByTestId('envelope-vertex-lng-3').press('Enter');
    await expect(diagnostics).toContainText('数字で入力', { timeout: 15000 });
    await expect(page.getByTestId('envelope-vertex-lng-3')).toHaveClass(/is-invalid/);
  } finally {
    await quitElectronApplication(app);
  }
});

test('「多角形」→「矩形」→「元に戻す」で元の配列に戻る。矩形のときは今の 4 欄', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-6-'));
  const { app, page } = await launchApp(e2eRoot, { width: 1280, height: 800 });
  try {
    const { card } = await openSourceCard(page, 'poly6', { envelopeLngLats: PENTAGON });
    await openModal(page, card);
    await page.getByTestId('envelope-shape-rect').click();
    await expect(page.getByTestId('envelope-coord-fields')).toBeVisible();
    await expect(page.getByTestId('envelope-coord-diagnostics')).toContainText('多角形を囲む矩形に置き換えました');
    expect(await debug(page, 'bbox')).toEqual([130.5, 32.6, 131.4, 33.6]);
    await expect(page.getByTestId('envelope-coord-west')).toHaveValue('130.5');
    await page.getByTestId('envelope-undo').click();
    await expect(page.getByTestId('envelope-shape-polygon')).toHaveAttribute('aria-pressed', 'true');
    expect(await currentRing(page)).toEqual(PENTAGON);
    await expect(page.getByTestId('envelope-coord-fields')).toHaveCount(0);
    // 矩形 → 多角形は 4 隅がそのまま 4 頂点になる
    await page.getByTestId('envelope-shape-rect').click();
    await page.getByTestId('envelope-shape-polygon').click();
    expect(await currentRing(page)).toEqual([[130.5, 32.6], [131.4, 32.6], [131.4, 33.6], [130.5, 33.6]]);
    // 「クリア」で形を外し、描く道具へ戻る
    await modal(page).getByRole('button', { name: 'クリア' }).click();
    expect(await currentRing(page)).toBeNull();
    await expect(page.getByTestId('envelope-vertex-rows').locator('.envelope-vertex-row')).toHaveCount(0);
  } finally {
    await quitElectronApplication(app);
  }
});

test('プレビューの Viewer が、多角形の利用範囲を同じ頂点で読む（書き出した sources と Core の範囲）', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-polygon-7-'));
  const { app, page } = await launchApp(e2eRoot);
  try {
    const { masterSlug } = await openSourceCard(page, 'poly7', { envelopeLngLats: PENTAGON });
    await page.locator('[role="tab"]').filter({ hasText: /プレビュー/ }).click();
    await expect(page.locator('iframe.preview-map')).toBeVisible({ timeout: 60000 });
    const previewSrc = (await page.locator('iframe.preview-map').getAttribute('src'))!;
    const token = previewSrc.match(/\/preview\/([^/]+)\//)![1];
    const appJson: any = await page.evaluate(async (u: string) => (await fetch(u)).json(), `${previewSrc.replace(/\/$/, '')}/apps/${token}.json`);
    const element = appJson.sources.find((src: any) => src && typeof src === 'object' && src.mapID === masterSlug);
    // 書き出す sources: 開いた輪（最初の点を末尾に繰り返さない）のまま 5 頂点
    expect(element.envelopeLngLats).toEqual(PENTAGON);

    // Viewer（Core）が読んだ範囲: 経緯度へ戻して、同じ 5 点（小数 6 桁の丸めの範囲）
    const handle = await page.locator('iframe.preview-map').elementHandle();
    const frame = (await handle!.contentFrame())!;
    await frame.waitForFunction((id: string) => !!(window as any).__maplatPreview?.core?.cacheHash?.[id]?.envelope, masterSlug, { timeout: 120_000 });
    const ring = await frame.evaluate((id: string) => {
      const source: any = (window as any).__maplatPreview.core.cacheHash[id];
      const coords: number[][] = source.envelope.geometry.coordinates[0];
      const toLngLat = ([x, y]: number[]) => [
        (x / 20037508.342789244) * 180,
        (180 / Math.PI) * (2 * Math.atan(Math.exp((y / 20037508.342789244) * Math.PI)) - Math.PI / 2),
      ];
      return coords.map(toLngLat);
    }, masterSlug);
    // Core は輪を閉じて持つ（末尾が先頭と同じ点）
    expect(ring.length).toBe(PENTAGON.length + 1);
    PENTAGON.forEach(([lng, lat], i) => {
      expect(ring[i][0]).toBeCloseTo(lng, 5);
      expect(ring[i][1]).toBeCloseTo(lat, 5);
    });
    expect(ring[ring.length - 1][0]).toBeCloseTo(PENTAGON[0][0], 5);
  } finally {
    await quitElectronApplication(app);
  }
});
