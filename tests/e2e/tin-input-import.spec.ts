// 三角網の計算に渡せない対応点・必須エッジを含む地図は、取り込みの時点で
// 「どの層のどの対応点・どの必須エッジか」を利用者の言葉で示して止まることを固定する（MaplatEditor#375）。
//
// smoke（tin-input-validation）が検査の挙動を画面なしで見ているのに対し、ここは
// 取り込みの UI 経路で「止まる・知らせが出る・地図が作られない」ことだけを見る。
import { expect, test } from '@playwright/test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { launch, openHash, stubMessageBoxAutoOk } from './helpers/mapPackage';

/** 合わない対応点（紙の面の x が文字列）を持つ地図の ZIP を作る */
async function buildBadMapZip(dest: string, slug: string): Promise<void> {
  const { default: AdmZip } = await import('adm-zip');
  const zip = new AdmZip();
  zip.addFile(`maps/${slug}.json`, Buffer.from(JSON.stringify({
    title: slug,
    attr: 'test',
    license: 'All right reserved',
    dataLicense: 'CC BY-SA',
    reference: '',
    url: '',
    lang: 'ja',
    imageExtension: 'png',
    // 1 番目の対応点の紙の面の x が文字列（有限の数の組でない）
    gcps: [
      [['12.5', 0], [135.0, 35.0]],
      [[100, 0], [135.1, 35.0]],
      [[0, 100], [135.0, 35.1]],
    ],
    edges: [],
    sub_maps: [],
  })));
  zip.addFile(`tmbs/${slug}.jpg`, Buffer.from('THUMB'));
  zip.addFile(`tiles/${slug}/0/0/0.jpg`, Buffer.from('TILE'));
  await writeFile(dest, zip.toBuffer());
}

test('対応点が合わない地図は取り込みで止まり、どの層のどの対応点かを示す', async () => {
  test.setTimeout(240_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-ed375-import-'));
  const zipPath = path.join(e2eRoot, 'bad-tin-input.zip');
  const slug = 'badtininput';
  await buildBadMapZip(zipPath, slug);

  const { app, page } = await launch(e2eRoot);
  page.on('dialog', (d) => void d.accept());
  try {
    await stubMessageBoxAutoOk(app);
    await evalMain(app, async ({ dialog }, inZip) => {
      dialog.showOpenDialog = (async () => {
        return { canceled: false, filePaths: [inZip] };
      }) as typeof dialog.showOpenDialog;
    }, zipPath);

    await openHash(page, '#/maplist');
    await expect(page.locator('.resource-list__toolbar')).toBeVisible({ timeout: 30000 });

    // 実 UI の取込導線（/mapedit?new=1&import=1 で取込が自動起動する）
    await page.locator('[data-resource-import]').click();

    // どの層のどの対応点が合わないかを利用者の言葉（日本語 UI）で出して止まる
    await expect(page.getByText('メインレイヤの対応点 1 が正しくありません。')).toBeVisible({ timeout: 120000 });

    // 取り込みは止まる（地図は作られない）
    const created = await page.evaluate(async (s) => {
      try {
        const data = await (window as any).mapedit.request(s);
        return data ? 'exists' : 'missing';
      } catch {
        return 'missing';
      }
    }, slug);
    expect(created, '合わない地図は取り込まれない').toBe('missing');
  } finally {
    await quitElectronApplication(app);
  }
});
