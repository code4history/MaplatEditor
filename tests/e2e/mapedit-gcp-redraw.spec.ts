// 対応点（GCP）の編集の後の描き直し（Editor#475）。
// 点の多い地図で、1 点動かすたびに全部の印を消して置き直すと、画面が止まる。違う印だけを直すことと、
// 直した後の両面の印・対応線・折れ点・重なりの順が、文書と食い違わないことを固定する。
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdtemp, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
const COLUMNS = 24;
const ROWS = 20;

/** 両面に描いてある物と、文書から決まるはずの物を、同じ形で返す */
const surfaces = (page: Page) => page.evaluate(() => {
  const debug = (window as any).testDebug;
  const { map: illst, source } = debug.illstMapInfo();
  const { map: merc } = debug.mercMapInfo();
  const layers = (map: any) => map.getLayers().getArray().flatMap((l: any) => (l.getLayers ? l.getLayers().getArray() : [l]));
  const inOrder = (map: any, name: string) => layers(map).find((l: any) => l.get('name') === name).getSource().getFeatures()
    .sort((a: any, b: any) => Number(a.ol_uid) - Number(b.ol_uid));
  const round = (value: any): any => (Array.isArray(value) ? value.map(round) : Math.round(value * 1e4) / 1e4);
  const drawn = (map: any) => ({
    marks: inOrder(map, 'marker').filter((f: any) => f.get('gcpIndex') !== 'home').map((f: any) => [f.get('gcpIndex'), round(f.getGeometry().getCoordinates())]),
    last: inOrder(map, 'marker').at(-1)?.get('gcpIndex'),
    lines: inOrder(map, 'edges').map((f: any) => [[...f.get('startEnd')], round(f.getGeometry().getCoordinates())]),
    bends: inOrder(map, 'bendPoint').map((f: any) => round(f.getGeometry().getCoordinates())),
  });
  const gcps = JSON.parse(JSON.stringify(debug.gcps.value)) as any[];
  const edges = JSON.parse(JSON.stringify(debug.edges.value)) as any[];
  const wanted = (side: 0 | 1, place: (point: number[]) => number[]) => ({
    marks: gcps.map((gcp, index) => [index, round(place(gcp[side]))]),
    last: 'home',
    lines: edges.map((edge) => [edge[2], round([gcps[edge[2][0]][side], ...edge[side], gcps[edge[2][1]][side]].map(place))]),
    bends: edges.flatMap((edge) => edge[side]).map((point: number[]) => round(place(point))),
  });
  return {
    drawn: { illst: drawn(illst), merc: drawn(merc) },
    wanted: { illst: wanted(0, (p) => source.xy2SysCoord(p)), merc: wanted(1, (p) => p) },
  };
});
const expectInStep = async (page: Page, what: string) => {
  const { drawn, wanted } = await surfaces(page);
  expect(drawn, what).toEqual(wanted);
};

/** 紙の面の印の、吹き出しの上寄りの画面の位置（根元に近いと、対応線の端では線をつかむ） */
const markAt = (page: Page, index: number) => page.evaluate((i) => {
  const debug = (window as any).testDebug;
  const { map, source } = debug.illstMapInfo();
  const pixel = map.getPixelFromCoordinate(source.xy2SysCoord(debug.gcps.value[i][0]));
  const rect = map.getTargetElement().getBoundingClientRect();
  return { x: rect.left + pixel[0], y: rect.top + pixel[1] - 14 };
}, index);
const docPoint = (page: Page, index: number) => page.evaluate((i) => [...(window as any).testDebug.gcps.value[i][0]] as number[], index);
const tinSettled = (page: Page) => expect.poll(() => page.evaluate(() =>
  (window as any).testDebug.tinObjects.value[0] !== (window as any).__tin), { timeout: 30_000 }).toBe(true);
const rememberTin = (page: Page) => page.evaluate(() => { (window as any).__tin = (window as any).testDebug.tinObjects.value[0]; });

test('対応点を動かすと、違う印だけを直し、両面の印・対応線は文書と食い違わない', async () => {
  test.setTimeout(180_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-gcp-redraw-'));
  await mkdir(path.join(e2eRoot, 'maplat'), { recursive: true });
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${e2eRoot}`],
    cwd: projectRoot, env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.evaluate(() => window.settings.set('lang', 'ja'));
    const uid = await page.evaluate(async ({ png, columns, rows }) => {
      const gcps = Array.from({ length: columns * rows }, (_, i) => {
        const x = 100 + (i % columns) * 160 + (i % 7) * 3;
        const y = 100 + Math.floor(i / columns) * 160 + (i % 5) * 3;
        return [[x, y], [15551351 + x * 2.5, 4259837 - y * 2.5]];
      });
      const mapObject = {
        mapID: 'gcp-redraw', title: { ja: '描き直しの試験' },
        officialTitle: {}, author: {}, era: {}, createdAt: {}, contributor: {}, mapper: {},
        attr: { ja: 'attribution' }, dataAttr: {}, description: {},
        license: 'PD', dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja',
        imageExtension: 'png', width: 4000, height: 3300, url_: png, crs: { epsg: 3857 }, homePosition: [139.72, 35.67], mercZoom: 14,
        // 対応線は、紙の面に折れ点を 1 つ持つ
        gcps, edges: [[[[180, 130]], [], [0, 1]]],
        sub_maps: [], strictMode: 'loose', vertexMode: 'plain', status: 'New',
      };
      const saved = await window.mapedit.save({ slug: 'gcp-redraw', mapObject, tins: [] });
      if (!saved || saved.result !== 'Success') throw new Error(JSON.stringify(saved));
      return saved.uid as string;
    }, { png: PNG, columns: COLUMNS, rows: ROWS });
    await page.evaluate((next) => { location.hash = `#/mapedit?uid=${next}`; }, uid);
    await page.waitForFunction(() => !!(window as any).testDebug?.mapData?.value?.mapID, undefined, { timeout: 60_000 });
    await page.evaluate(async (png) => {
      (window as any).testDebug.mapData.value.url_ = png;
      await (window as any).testDebug.loadMapTiles();
    }, PNG);
    await page.waitForFunction(() => !!(window as any).testDebug.illstMapInfo().source, undefined, { timeout: 60_000 });
    await page.getByTestId('map-tab-gcps').click();
    await expect(page.locator('#illstMap canvas')).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => page.evaluate(() => typeof (window as any).testDebug.tinObjects.value[0]), { timeout: 30_000 }).toBe('object');
    await page.evaluate(() => {
      const debug = (window as any).testDebug;
      debug.homePosition.value ??= [139.72, 35.67];
      const { map, source } = debug.illstMapInfo();
      const view = map.getView();
      // 左上の 6 列ほどが、吹き出しの重ならない大きさで見える所へ寄せる
      const [a, b] = [source.xy2SysCoord([0, 0]), source.xy2SysCoord([1000, 0])];
      view.setResolution((b[0] - a[0]) / map.getSize()[0]);
      view.setCenter(source.xy2SysCoord([500, 300]));
      map.renderSync();
      (window as any).__marks = [map, debug.mercMapInfo().map].map((m: any) => m.getSource('marker').getFeatures());
      (window as any).__clears = 0;
      for (const m of [map, debug.mercMapInfo().map]) m.getSource('marker').on('clear', () => { (window as any).__clears += 1; });
    });
    await page.waitForTimeout(500);
    const drag = async (index: number, dx: number, dy: number, hold = false) => {
      const from = await markAt(page, index);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + dx / 2, from.y + dy / 2);
      await page.mouse.move(from.x + dx, from.y + dy);
      if (!hold) await page.mouse.up();
    };

    // 1 点を動かす。ほかの印は、そのままの物が残る
    const before = await docPoint(page, 26);
    await rememberTin(page);
    await drag(26, 18, 12);
    await tinSettled(page);
    expect(await docPoint(page, 26)).not.toEqual(before);
    await expectInStep(page, '1 点を動かした後');
    expect(await page.evaluate(() => {
      const debug = (window as any).testDebug;
      return {
        clears: (window as any).__clears,
        kept: [debug.illstMapInfo().map, debug.mercMapInfo().map].map((map: any, side: number) => {
          const now = new Set(map.getSource('marker').getFeatures());
          return (window as any).__marks[side].filter((f: any) => f.get('gcpIndex') !== 'home' && !now.has(f)).length;
        }),
      };
    }), '全部を消して置き直さない').toEqual({ clears: 0, kept: [0, 0] });

    // 対応線の端の点を動かすと、線もついてくる
    await rememberTin(page);
    await drag(1, 14, 20);
    await tinSettled(page);
    await expectInStep(page, '対応線の端を動かした後');

    // 点をつかんで動かしている間に三角網が届いても、つかんだ印は戻らない（速く続けて編集すると起きる）。
    // 時期を確かにするため、つかんだ後に、マウスを使わずにエラーモードを替えて三角網を作り直させる
    const start = await docPoint(page, 50);
    const from = await markAt(page, 50);
    await drag(50, 30, 24, true);
    await rememberTin(page);
    await page.evaluate(() => {
      const radio = [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((input) => input.value === 'auto');
      radio!.click();
    });
    await tinSettled(page);
    await page.waitForTimeout(200);
    await page.mouse.up();
    const travelled = await page.evaluate(({ from, start }) => {
      const debug = (window as any).testDebug;
      const { map, source } = debug.illstMapInfo();
      const rect = map.getTargetElement().getBoundingClientRect();
      const at = (point: number[]) => map.getPixelFromCoordinate(source.xy2SysCoord(point));
      const now = at(debug.gcps.value[50][0]);
      return [Math.round(now[0] + rect.left - from.x), Math.round(now[1] + rect.top - 14 - from.y), start.length];
    }, { from, start });
    expect(travelled.slice(0, 2), 'ポインタの動いた分だけ動く').toEqual([30, 24]);
    await expectInStep(page, 'つかんでいる間に三角網が届いた後');

    const gcpsNow = () => page.evaluate(() => JSON.stringify((window as any).testDebug.gcps.value));
    const expectGcps = async (wanted: string, what: string) => {
      await expect.poll(async () => (await gcpsNow()) === wanted, { message: what }).toBe(true);
      await expectInStep(page, what);
    };
    const press = async (combo: string) => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      await page.keyboard.press(`ControlOrMeta+${combo}`);
    };
    const count = () => page.evaluate(() => (window as any).testDebug.gcps.value.length as number);

    // つかんでいる間の切り取りは受けない（番号が繰り上がり、離したときに別の点を書き換える）
    const beforeHold = await gcpsNow();
    await drag(28, 10, 8, true);
    await press('x');
    await page.waitForTimeout(300);
    expect(await count(), 'つかんでいる間は切り取らない').toBe(COLUMNS * ROWS);
    await page.mouse.up();
    await expect.poll(async () => (await gcpsNow()) !== beforeHold).toBe(true);
    const [then, now] = [JSON.parse(beforeHold), JSON.parse(await gcpsNow())] as any[][];
    expect(now.flatMap((gcp, i) => (JSON.stringify(gcp) === JSON.stringify(then[i]) ? [] : [i])), 'つかんだ点だけが動く').toEqual([28]);
    await expectInStep(page, 'つかんでいる間に切り取りを押した後');

    // 点の数が変わる編集（切り取り・貼り付け）と、元に戻す・やり直し
    const whole = await gcpsNow();
    const click = await markAt(page, 29);
    await page.mouse.click(click.x, click.y);
    await expect.poll(() => page.evaluate(() => [...(window as any).testDebug.selectedGcpIndices.value])).toEqual([29]);
    await press('x');
    await expect.poll(count).toBe(COLUMNS * ROWS - 1);
    const cut = await gcpsNow();
    await expectInStep(page, '切り取った後');
    await press('v');
    await expect.poll(count).toBe(COLUMNS * ROWS);
    const pasted = await gcpsNow();
    await expectInStep(page, '貼り付けた後');
    for (const [combo, wanted] of [['z', cut], ['z', whole], ['Shift+z', cut], ['Shift+z', pasted]]) {
      await press(combo);
      await expectGcps(wanted, `${combo} の後`);
    }

    // 折れ点を Alt+クリックで消すと、線だけでなく折れ点の印も消える
    const bendAt = () => page.evaluate(() => {
      const debug = (window as any).testDebug;
      const { map, source } = debug.illstMapInfo();
      const pixel = map.getPixelFromCoordinate(source.xy2SysCoord(debug.edges.value[0][0][0]));
      const rect = map.getTargetElement().getBoundingClientRect();
      return { x: rect.left + pixel[0], y: rect.top + pixel[1] };
    });
    // 前の操作の知らせが消えると地図の位置が下がるので、押す直前に毎回測る
    await expect(async () => {
      const bend = await bendAt();
      await page.mouse.move(bend.x + 40, bend.y + 40);
      await page.mouse.move(bend.x, bend.y);
      await page.waitForTimeout(150);
      await page.keyboard.down('Alt');
      await page.mouse.click(bend.x, bend.y);
      await page.keyboard.up('Alt');
      await page.waitForTimeout(600);
      expect(await page.evaluate(() => (window as any).testDebug.edges.value[0][0].length)).toBe(0);
    }, '折れ点が文書から消える').toPass({ timeout: 20_000 });
    await page.waitForTimeout(300);
    await expectInStep(page, '折れ点を消した後');

    // 置きかけの点の色は、ほかの点を動かして描き直しても変わらない
    const empty = await page.evaluate(() => {
      const { map, source } = (window as any).testDebug.illstMapInfo();
      const pixel = map.getPixelFromCoordinate(source.xy2SysCoord([500, 335]));
      const rect = map.getTargetElement().getBoundingClientRect();
      return { x: rect.left + pixel[0], y: rect.top + pixel[1] };
    });
    await page.mouse.click(empty.x, empty.y, { button: 'right' });
    await page.locator('#illstMap .ol-ctx-menu-container:not(.ol-ctx-menu-hidden) > ul > li').filter({ hasText: '対応点を追加' }).click();
    const pendingStyle = () => page.evaluate(() => {
      const feature = (window as any).testDebug.illstMapInfo().map.getSource('marker').getFeatures().find((f: any) => f.get('gcpIndex') === 'new');
      const canvas = feature?.getStyle().getImage().getImage(1) as HTMLCanvasElement | undefined;
      const ratio = (canvas?.height ?? 0) / 20;
      return canvas ? [...canvas.getContext('2d')!.getImageData(3 * ratio, 8 * ratio, 1, 1).data].slice(0, 3) : null;
    });
    expect(await pendingStyle()).toEqual([255, 204, 204]);
    await rememberTin(page);
    await drag(26, 8, 6);
    await tinSettled(page);
    expect(await pendingStyle()).toEqual([255, 204, 204]);
  } finally {
    await quitElectronApplication(app);
  }
});
