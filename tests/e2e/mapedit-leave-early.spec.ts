// 地図の編集画面を開き、準備（ベースマップの読み込みなど）が終わる前に離れても、画面に例外が出ない。
// 取り込みの直後に一覧へ戻る・一覧で開き間違えてすぐ戻る、で起きる。
// 速い機械では準備が先に終わるので、ベースマップの一覧の応答を遅らせて、必ず準備の途中で離れる。
import { expect, test } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { launch } from './helpers/launchIsolated';

test('ベースマップを読み込んでいる間に一覧へ戻っても、例外が出ない', async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'maplat-leave-early-'));
  const { app, page } = await launch(root);
  try {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error?.stack ?? error)));
    // ベースマップを読む口を 600 ms 遅らせ、頼まれた回数を数える
    await evalMain(app, ({ ipcMain }) => {
      const state = globalThis as any;
      state.__baseMapReads = 0;
      const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: unknown[]) => unknown>;
      for (const name of [...handlers.keys()].filter((key) => /tms|basemaps:list/i.test(key))) {
        const original = handlers.get(name)!;
        ipcMain.removeHandler(name);
        ipcMain.handle(name, async (...args: unknown[]) => {
          state.__baseMapReads += 1;
          await new Promise((resolve) => setTimeout(resolve, 600));
          return original(...args);
        });
      }
    });
    const reads = () => evalMain(app, () => (globalThis as any).__baseMapReads as number);
    for (let i = 0; i < 3; i++) {
      const before = await reads();
      await page.evaluate((n) => { location.hash = `#/mapedit?new=1&n=${n}`; }, i);
      await expect(page.locator('#mercMap')).toBeAttached({ timeout: 30_000 });
      await expect.poll(reads, { timeout: 10_000 }).toBeGreaterThan(before); // 読み込みが始まった
      await page.evaluate(() => { location.hash = '#/maplist'; });
      await expect(page.locator('#mercMap')).toHaveCount(0, { timeout: 30_000 });
      await page.waitForTimeout(1500); // 遅らせた応答が、離れた後に届く
    }
    expect(errors).toEqual([]);
  } finally {
    await quitElectronApplication(app);
  }
});
