/**
 * 交差が 0 件の strict_error（片方の面でつぶれた三角形が残った網）で、理由と場所が画面に出ること（MaplatEditor#394）。
 *
 * fixture: tests/fixtures/tin/collapsed-ring-side-strict-error.compiled.json
 *   （strict 指定・交差 0 件・strict_error の compiled。対応点 7 点。保存済みの三角網をそのまま開く）
 * - 「エラー 0 件」ではなく、理由と直し方の案内が出る
 * - つぶれた三角形が、両面の地図に印として描かれる（件数は Tin の診断と同じ）
 * - 「次のエラー表示」で、両面の地図がその三角形へ寄る
 * - 案内どおりエラーモードを「自動」にすると、案内と印が消える
 * 局所更新の設定（incrementalEdits）が切・入のどちらでも同じ。
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { restoreDialogs } from './helpers/mapPackage';
import { launchMeshApp, installGridPyramid, openMeshMap, openMeshGcps } from './helpers/incrementalMeshUi';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const fixturePath = path.resolve(projectRoot, 'tests/fixtures/tin/collapsed-ring-side-strict-error.compiled.json');
const shotDir = process.env.MAPLAT_COLLAPSED_SHOTS;

const COLLAPSED_MESSAGE = '片方の面でつぶれた三角形が残っています（地図で示しています）。近くの対応点か対応線の折れ点を少し動かすか、エラーモードを「自動」にしてください。';

type Extent = [number, number, number, number];
type Marks = { forw: Extent | null; bakw: Extent | null }[];

async function seedCollapsedMap(page: Page, compiled: Record<string, any>, slug: string) {
  const result = await page.evaluate(async ({ c, mapSlug }) => {
    return window.mapedit.save({
      slug: mapSlug,
      mapObject: {
        mapID: mapSlug, title: { ja: 'つぶれた三角形の表示の確認' },
        officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
        attr: { ja: '試験用の合成グリッド' },
        dataAttr: {}, description: {}, license: 'PD', dataLicense: 'CC BY-SA',
        reference: '', url: '', lang: 'ja', imageExtension: 'png',
        width: c.wh[0], height: c.wh[1],
        gcps: c.points, edges: [], sub_maps: [],
        strictMode: 'strict', vertexMode: 'plain', yaxisMode: 'invert',
        crs: { epsg: 3857 },
        status: 'New',
      },
      tins: [c],
    });
  }, { c: compiled, mapSlug: slug });
  expect(result?.result).toBe('Success');
  if (!result?.uid) throw new Error('Seed が uid を返さなかった');
  return result.uid as string;
}

const marksOf = (page: Page) =>
  page.evaluate(() => (window as any).testDebug.collapsedTriangleMarks() as Marks);

/** 地図の今の表示範囲（地図の座標） */
const viewExtent = (page: Page, which: 'illstMapInfo' | 'mercMapInfo') =>
  page.evaluate((name) => {
    const map = (window as any).testDebug[name]().map;
    return map.getView().calculateExtent(map.getSize()) as Extent;
  }, which);

const contains = (outer: Extent, inner: Extent) =>
  outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];

for (const incrementalEdits of [false, true]) {
  test(`交差 0 件の strict_error で、つぶれた三角形の理由と場所が出る（局所更新 ${incrementalEdits ? '入' : '切'}）`,
    async ({}, testInfo) => {
      test.setTimeout(180_000);
      const compiled = JSON.parse(await readFile(fixturePath, 'utf8'));
      expect(compiled.strict_status).toBe('strict_error');
      expect(compiled.kinks_points ?? []).toHaveLength(0);

      const root = testInfo.outputPath('app-profile');
      await mkdir(root, { recursive: true });
      const runtime = await launchMeshApp(root, true, incrementalEdits);
      const { page } = runtime;
      const shot = async (name: string) => {
        const file = shotDir
          ? path.join(shotDir, `${incrementalEdits ? 'incremental' : 'default'}-${name}.png`)
          : testInfo.outputPath(`${name}.png`);
        await page.screenshot({ path: file });
        await testInfo.attach(name, { path: file, contentType: 'image/png' });
      };
      try {
        const uid = await seedCollapsedMap(page, compiled, `collapsed-triangle-${incrementalEdits ? 'on' : 'off'}`);
        await installGridPyramid(page, uid, [compiled.wh[0], compiled.wh[1]],
          path.join(projectRoot, 'tests/fixtures/j6-crs/assets/grid-256.png'));
        await openMeshMap(page, uid);
        await openMeshGcps(page);

        // 理由と直し方の案内（「エラー 0 件」と出さない）
        const status = page.getByTestId('gcp-error-status');
        await expect(status).toBeVisible({ timeout: 30_000 });
        await expect(status).toContainText(COLLAPSED_MESSAGE);
        await expect(status).not.toContainText('エラー0件');

        // 場所: Tin の診断と同じ件数の印が、両面に描かれている
        const expectedCount = await page.evaluate(() =>
          (window as any).testDebug.tinObjects.value[0].collapsedTriangles.length as number);
        expect(expectedCount).toBe(3);
        await expect.poll(async () => (await marksOf(page)).length, { timeout: 30_000 }).toBe(expectedCount);
        const marks = await marksOf(page);
        for (const mark of marks) {
          expect(mark.forw?.every(Number.isFinite)).toBe(true);
          expect(mark.bakw?.every(Number.isFinite)).toBe(true);
        }
        await shot('1-opened');

        // 「次のエラー表示」: 両面の地図が、その三角形へ寄る。押すたびに次の印へ進み、最後の次は最初へ戻る
        const next = page.getByTestId('gcp-error-next');
        await expect(next).toBeVisible();
        // 番号と件数（交差のエラーと同じ部品）。まだ押していないので「–」
        const counter = page.getByTestId('gcp-error-counter');
        await expect(counter).toHaveText(`– / ${expectedCount}`);
        for (const index of [0, 1, 2, 0]) {
          await next.click();
          await expect(counter).toHaveText(`${index + 1} / ${expectedCount}`);
          await expect.poll(async () => contains(await viewExtent(page, 'illstMapInfo'), marks[index].forw!),
            { timeout: 10_000 }).toBe(true);
          expect(contains(await viewExtent(page, 'mercMapInfo'), marks[index].bakw!)).toBe(true);
          // 寄った後の表示範囲は、印の 40 倍より狭い（遠くから全体を見ているだけ、ではない）
          const paper = await viewExtent(page, 'illstMapInfo');
          const markWidth = Math.max(marks[index].forw![2] - marks[index].forw![0], marks[index].forw![3] - marks[index].forw![1]);
          expect(Math.max(paper[2] - paper[0], paper[3] - paper[1])).toBeLessThan(markWidth * 40);
          if (index === 0) await shot('2-next-error');
        }

        // 案内どおり、エラーモードを「自動」にする: 案内と印が消える
        await page.locator('#errAuto').check();
        await expect(status).toHaveCount(0, { timeout: 60_000 });
        await expect.poll(async () => (await marksOf(page)).length, { timeout: 30_000 }).toBe(0);
        await expect(next).toBeHidden();
        await expect(counter).toHaveCount(0);
        await shot('3-auto');
      } finally {
        try { await restoreDialogs(runtime.app); } catch { /* 後始末のみ */ }
        await quitElectronApplication(runtime.app);
      }
    });
}
