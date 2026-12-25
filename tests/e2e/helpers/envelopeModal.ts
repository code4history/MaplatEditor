// 利用範囲の小窓（EnvelopeEditorModal）の e2e 共通の補助（envelope-polygon*.spec.ts が使う）。
import { expect, type Locator, type Page } from '@playwright/test';

export type Ring = [number, number][];

// 存在範囲（外接の矩形 130.25, 32.5, 131.75, 33.8）の内側の 5 頂点
export const PENTAGON: Ring = [
  [130.5, 32.6],
  [131.4, 32.6],
  [131.4, 33.2],
  [131.0, 33.6],
  [130.5, 33.2],
];

export const modal = (page: Page) => page.getByTestId('envelope-editor-dialog');

/** 小窓の e2e の口（window.envelopeModalDebug。製品では置かない）を名前で呼ぶ */
export const debug = (page: Page, name: string) => page.evaluate((n: string) => (window as any).envelopeModalDebug[n](), name);

export const currentRing = (page: Page) => debug(page, 'ring') as Promise<Ring | null>;

export async function openModal(page: Page, card: Locator) {
  await card.getByTestId('app-source-envelope-pick').click();
  await expect(modal(page)).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('envelope-shape-bar')).toBeVisible();
  // 地図の初期化（OSM の一覧の取得）を待つ
  await expect.poll(() => page.evaluate(() => (window as any).envelopeModalDebug?.lngLatToScreen(130.5, 32.6) != null), { timeout: 30000 }).toBe(true);
}

export async function screenPoint(page: Page, lng: number, lat: number): Promise<[number, number]> {
  const p = await page.evaluate(([x, y]) => (window as any).envelopeModalDebug.lngLatToScreen(x, y), [lng, lat]);
  expect(p).not.toBeNull();
  return p as [number, number];
}

/** 地図の上の点の画面位置が 3 回続けて同じになる（測り直しが終わる）まで待つ */
export async function settleMap(page: Page) {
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

export async function clickMap(page: Page, lng: number, lat: number, options?: { dblclick?: boolean }) {
  const [x, y] = await screenPoint(page, lng, lat);
  await page.mouse.move(x, y);
  // 続けて押すと OpenLayers が点を取りこぼす。人の操作の間隔（0.1 秒台）を空ける
  await page.waitForTimeout(120);
  if (options?.dblclick) await page.mouse.dblclick(x, y);
  else await page.mouse.click(x, y);
  await page.waitForTimeout(120);
}

/** 頂点を順にクリックして置く（閉じない） */
export async function placeVertices(page: Page, points: Ring) {
  await settleMap(page);
  for (const [lng, lat] of points) await clickMap(page, lng, lat);
}

/** 頂点を置き、最初の頂点をクリックして閉じる */
export async function drawPolygon(page: Page, ring: Ring) {
  await placeVertices(page, ring);
  await clickMap(page, ring[0][0], ring[0][1]);
}

export const vertexRowCount = (page: Page) => page.getByTestId('envelope-vertex-rows').locator('.envelope-vertex-row');
