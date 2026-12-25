// アプリ編集のソースのカード（AppSourceEditor）の利用範囲の 4 つの入力欄の振る舞い。
// 小窓（EnvelopeEditorModal。tests/e2e/envelope-coord-input.spec.ts）と同じふるまいに揃えたので、
// 同じことを欄の側でも確かめる。
//
//   1. 正しくない値は保存されず、欄の近くに理由が出る（数字でない・経緯度の範囲外・
//      西≧東・南≧北・4 欄が揃わない）。欄から離れるまで反映されない
//   2. 存在範囲があるときは内側へ切り詰めて保存し、切ったことを知らせる。
//      重ならないときは保存済みの値を変えず、理由を出す
//   3. 全角の数字と小数点のコンマを受け付け、半角で欄に戻す。並びは小窓と同じ
//      経度（西・東）と緯度（南・北）の 2 組
//   4. 外からの操作（「地図で指定」の確定・「存在範囲からコピー」）で範囲が今と同じ値になっても、
//      欄は範囲から同期し直され、残っていた正しくない入力と理由が消える
//   5. 正しくない結果が出たら、前の「切り詰めました」の通知は下りる
//   6. 何も変えずに Enter・欄から離れても書き込まない（7 桁以上の値を変えず、undo の履歴も増やさない）
//   8. 矩形以外の形（多角形）の値では 4 欄を出さず、要約と外接の矩形を読み取り専用で出す。何も押さずに保存しても配列が変わらない。
//      壊れた値（頂点 2 つ）は赤の診断を出し、プレビューの sources から利用範囲が落ちる。平均の点が形の外なら黄の警告を出す
//   7. 正しくない入力では undo の履歴が増えない。全欄を空にすると × と同じクリアになる
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { baseMapMasterDoc, seedBaseMap } from './helpers/baseMapSeed';

const projectRoot = path.resolve(import.meta.dirname, '../..');

// 存在範囲のマスタの bbox（近似: 130.25, 32.5, 131.75, 33.8）
const COVERAGE_LNG_LATS: [number, number][] = [
  [130.25, 32.5],
  [131.75, 32.5],
  [131.75, 33.25],
  [130.9, 33.8],
  [130.25, 33.25],
];

async function launch(e2eRoot: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${e2eRoot}`],
    cwd: projectRoot,
    env: { ...process.env, VITE_DEV_SERVER_URL: '', MAPLAT_E2E_ROOT: e2eRoot },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => window.settings.set('lang', 'ja'));
  await page.route('**/tile.openstreetmap.org/**', (route) => route.fulfill({ status: 404, body: '' }));
  await page.route('https://example.com/**', (route) => route.fulfill({ status: 404, body: '' }));
  return { app, page };
}

async function seedApp(page: Page, appSlug: string, sources: unknown[]): Promise<string> {
  return await page.evaluate(async ({ slug, srcs }) => {
    const saved = await window.appedit.save({
      slug,
      document: {
        appID: slug, appName: { ja: 'Source Coord App' }, title: { ja: 'Source Coord App' },
        description: {}, keywords: '', siteUrl: '', lang: 'ja',
        sources: srcs, pois: [], httpSettings: {}, appSettings: {}, manifestSettings: {},
      },
    });
    if (!saved || saved.result !== 'Success') throw new Error(`app create failed: ${JSON.stringify(saved)}`);
    return saved.uid as string;
  }, { slug: appSlug, srcs: sources });
}

// マスタ（存在範囲つき）と、そのソースを持つアプリを作り、ソースのカードまで開く
async function openSourceCard(
  page: Page,
  prefix: string,
  overrides?: Record<string, unknown>,
): Promise<{ card: Locator; masterSlug: string }> {
  const masterSlug = `${prefix}-base-${Date.now()}`;
  await seedBaseMap(page, masterSlug, baseMapMasterDoc({
    kind: 'tms',
    maptype: null,
    url: 'https://example.com/{z}/{x}/{y}.png',
    title: { ja: 'Coord マスタ' },
    label: { ja: 'Coord マスタ' },
    coverageLngLats: COVERAGE_LNG_LATS,
  }));
  const appUid = await seedApp(page, `${prefix}-app-${Date.now()}`, [
    { sourceType: 'tms', mapUid: masterSlug, role: 'base', startFrom: true, ...(overrides ? { overrides } : {}) },
  ]);
  await page.evaluate((uid: string) => { location.hash = `#/appedit?uid=${uid}`; }, appUid);
  await expect(page.getByTestId('app-id')).toBeVisible({ timeout: 30000 });
  await page.getByTestId('app-sources-tab').click();
  const card = page.getByTestId(`app-selected-source-${masterSlug}`);
  await expect(card).toBeVisible({ timeout: 30000 });
  return { card, masterSlug };
}

function coordInput(card: Locator, field: string): Locator {
  return card.getByTestId(`app-source-envelope-${field}`);
}

function envelopeDiagnostics(card: Locator): Locator {
  return card.getByTestId('app-source-envelope-diagnostics');
}

// 保存される前の値（アプリ文書のソースの overrides）を見る
async function savedEnvelope(page: Page, mapUid: string): Promise<unknown> {
  return await page.evaluate((uid: string) => {
    const data = (window as any).testDebug.appData.value;
    const source = (data.sources ?? []).find((s: any) => s.mapUid === uid);
    return source ? source.overrides?.envelopeLngLats ?? null : null;
  }, mapUid);
}

// 欄の値を小窓と同じ並び（西・東・南・北 = DOM 順）で取る
async function fieldValues(card: Locator): Promise<string[]> {
  const inputs = card.locator('.envelope-input input');
  await expect(inputs).toHaveCount(4);
  return Promise.all([0, 1, 2, 3].map((i) => inputs.nth(i).inputValue()));
}

// undo の履歴の位置（書き込みが 1 つ増えると 1 進む）
async function historyPointer(page: Page): Promise<number | null> {
  return await page.evaluate(() => (window as any).testDebug.historyPointer());
}

async function fillCoord(card: Locator, field: string, value: string): Promise<void> {
  await coordInput(card, field).fill(value);
}

test('正しくない値は保存されず理由が出る（数字でない・範囲外・西≧東・南≧北・4欄が揃わない）', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-coord-1-'));
  const { app, page } = await launch(e2eRoot);
  try {
    const { card, masterSlug } = await openSourceCard(page, 'srccoord1');
    const diagnostics = envelopeDiagnostics(card);

    // 欄から離れるまで反映されない
    await fillCoord(card, 'west', '131');
    expect(await savedEnvelope(page, masterSlug), '反映前は保存されない').toBeNull();

    // 4 欄そろわない（西だけ）→ 保存せず理由を出す。空の欄に印が付く
    await coordInput(card, 'west').press('Tab');
    await expect(diagnostics).toContainText('4 つすべてを入力', { timeout: 15000 });
    await expect(coordInput(card, 'south')).toHaveClass(/is-invalid/);
    await expect(coordInput(card, 'west')).not.toHaveClass(/is-invalid/);
    expect(await savedEnvelope(page, masterSlug), '4 欄そろわないときは保存されない').toBeNull();

    // まず正しくない値の状態を残すため、4 欄そろえて一度だけ保存する
    await fillCoord(card, 'south', '32.6');
    await fillCoord(card, 'east', '131.5');
    await fillCoord(card, 'north', '33');
    await coordInput(card, 'north').press('Enter');
    await expect.poll(async () => savedEnvelope(page, masterSlug), { timeout: 15000 }).not.toBeNull();
    const before = await savedEnvelope(page, masterSlug);
    expect(before).toEqual([[131, 32.6], [131.5, 32.6], [131.5, 33], [131, 33]]);

    // 数字でない
    await fillCoord(card, 'west', 'abc');
    await coordInput(card, 'west').press('Enter');
    await expect(diagnostics).toContainText('数字で入力', { timeout: 15000 });
    await expect(coordInput(card, 'west')).toHaveClass(/is-invalid/);
    expect(await savedEnvelope(page, masterSlug), '数字でない値は保存されない').toEqual(before);

    // 経緯度の範囲の外
    await fillCoord(card, 'west', '300');
    await coordInput(card, 'west').press('Enter');
    await expect(diagnostics).toContainText('座標が範囲外', { timeout: 15000 });
    await expect(diagnostics).not.toContainText('数字で入力');
    expect(await savedEnvelope(page, masterSlug), '範囲外の値は保存されない').toEqual(before);

    // 西が東以上（保存済みの値を変えない）
    await fillCoord(card, 'west', '131');
    await fillCoord(card, 'east', '130');
    await coordInput(card, 'east').press('Enter');
    await expect(diagnostics).toContainText('西は東より小さい値', { timeout: 15000 });
    expect(await savedEnvelope(page, masterSlug)).toEqual(before);

    // 南が北以上（保存済みの値を変えない）
    await fillCoord(card, 'east', '131.5');
    await fillCoord(card, 'north', '32');
    await coordInput(card, 'north').press('Enter');
    await expect(diagnostics).toContainText('南は北より小さい値', { timeout: 15000 });
    expect(await savedEnvelope(page, masterSlug)).toEqual(before);

    // 正しい値へ直すと理由が消える
    await fillCoord(card, 'north', '33');
    await coordInput(card, 'north').press('Tab');
    await expect(envelopeDiagnostics(card)).toHaveCount(0, { timeout: 15000 });
    expect(await savedEnvelope(page, masterSlug)).toEqual(before);
  } finally {
    await quitElectronApplication(app);
  }
});

test('存在範囲の内側へ切り詰めて保存し、重ならないときは変えず理由を出す', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-coord-2-'));
  const { app, page } = await launch(e2eRoot);
  try {
    const { card, masterSlug } = await openSourceCard(page, 'srccoord2');

    // 東が存在範囲の外に来る → 内側へ切り詰めて保存し、切った後の値を欄に出して知らせる
    await fillCoord(card, 'west', '131');
    await fillCoord(card, 'south', '32.6');
    await fillCoord(card, 'east', '133');
    await fillCoord(card, 'north', '33');
    await coordInput(card, 'north').press('Enter');
    await expect.poll(async () => savedEnvelope(page, masterSlug), { timeout: 15000 }).not.toBeNull();
    // 切り詰めた結果（東が存在範囲の東端 131.75）が保存される
    expect(await savedEnvelope(page, masterSlug)).toEqual([
      [131, 32.6], [131.75, 32.6], [131.75, 33], [131, 33],
    ]);
    // 小窓と同じ並び（西・東・南・北）で、切ったあとの値が欄に出る
    await expect.poll(() => fieldValues(card), { timeout: 15000 }).toEqual(['131', '131.75', '32.6', '33']);
    await expect(envelopeDiagnostics(card)).toContainText('切り詰めました', { timeout: 15000 });

    // 存在範囲と重ならない → 保存済みの値を変えず、入れた値は欄に残して理由を出す
    await fillCoord(card, 'west', '140.5');
    await fillCoord(card, 'south', '35.5');
    await fillCoord(card, 'east', '141');
    await fillCoord(card, 'north', '36');
    await coordInput(card, 'north').press('Enter');
    await expect(envelopeDiagnostics(card)).toContainText('重なっていません', { timeout: 15000 });
    expect(await savedEnvelope(page, masterSlug)).toEqual([
      [131, 32.6], [131.75, 32.6], [131.75, 33], [131, 33],
    ]);
    expect(await fieldValues(card), '入れた値は欄に残る').toEqual(['140.5', '141', '35.5', '36']);
  } finally {
    await quitElectronApplication(app);
  }
});

test('全角の数字と小数点のコンマを受け付け、半角で欄に戻す。並びは経度（西・東）と緯度（南・北）', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-coord-3-'));
  const { app, page } = await launch(e2eRoot);
  try {
    const { card, masterSlug } = await openSourceCard(page, 'srccoord3');

    // 小窓と同じ並びの 2 組（経度: 西・東 / 緯度: 南・北）
    await expect(card.getByTestId('app-source-override-envelopeLngLats')).toContainText('経度');
    await expect(card.getByTestId('app-source-override-envelopeLngLats')).toContainText('緯度');

    // 全角の数字・小数点のコンマを入れる（存在範囲の内側なので切り詰めない）
    await fillCoord(card, 'west', '１３０．４５');
    await fillCoord(card, 'south', '３２．６');
    await fillCoord(card, 'east', '131,5');
    await fillCoord(card, 'north', '３３．５');
    await coordInput(card, 'north').press('Enter');
    await expect.poll(async () => savedEnvelope(page, masterSlug), { timeout: 15000 }).not.toBeNull();
    expect(await savedEnvelope(page, masterSlug)).toEqual([
      [130.45, 32.6], [131.5, 32.6], [131.5, 33.5], [130.45, 33.5],
    ]);
    // 半角で欄に戻り、並びは小窓と同じ（西・東・南・北）
    await expect.poll(() => fieldValues(card), { timeout: 15000 }).toEqual(['130.45', '131.5', '32.6', '33.5']);
    await expect(envelopeDiagnostics(card)).toHaveCount(0);
  } finally {
    await quitElectronApplication(app);
  }
});

test('外からの操作で同じ値になっても欄を同期し直し、正しくない入力・理由・切り詰めの通知が消える', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-coord-4-'));
  const { app, page } = await launch(e2eRoot);
  try {
    const { card, masterSlug } = await openSourceCard(page, 'srccoord4');
    const diagnostics = envelopeDiagnostics(card);
    const copyButton = card.getByTestId('app-source-copy-coverage-envelopeLngLats');

    // 存在範囲の外接の矩形（4 隅）を欄に入れて反映する
    await fillCoord(card, 'west', '130.25');
    await fillCoord(card, 'south', '32.5');
    await fillCoord(card, 'north', '33.8');
    await fillCoord(card, 'east', '131.75');
    await coordInput(card, 'east').press('Enter');
    await expect.poll(async () => savedEnvelope(page, masterSlug), { timeout: 15000 })
      .toEqual([[130.25, 32.5], [131.75, 32.5], [131.75, 33.8], [130.25, 33.8]]);

    // 正しくない入力で理由が出たあと、「存在範囲からコピー」を押す → 理由が消える。
    // 存在範囲は矩形でない形（5 頂点）なので、4 欄の代わりに多角形の要約が出る
    await fillCoord(card, 'west', 'abc');
    await coordInput(card, 'west').press('Enter');
    await expect(diagnostics).toContainText('数字で入力', { timeout: 15000 });
    await copyButton.click();
    await expect(diagnostics).toHaveCount(0, { timeout: 15000 });
    await expect(card.getByTestId('app-source-envelope-polygon-summary')).toContainText('多角形（頂点 5）');
    expect(await savedEnvelope(page, masterSlug)).toEqual(COVERAGE_LNG_LATS);
    // × で外すと、4 欄が空で戻る
    await card.getByTestId('app-source-clear-envelopeLngLats').click();
    expect(await fieldValues(card)).toEqual(['', '', '', '']);

    // 矩形の値を入れ、切り詰めの通知を出す（欄から離れるたびに反映されるので、
    // いったん東を内側の 131.5 で反映してから、存在範囲の外へ出る 133 を入れる）
    await fillCoord(card, 'west', '131');
    await fillCoord(card, 'south', '32.6');
    await fillCoord(card, 'north', '33');
    await fillCoord(card, 'east', '131.5');
    await coordInput(card, 'east').press('Enter');
    await expect.poll(async () => savedEnvelope(page, masterSlug), { timeout: 15000 })
      .toEqual([[131, 32.6], [131.5, 32.6], [131.5, 33], [131, 33]]);
    await fillCoord(card, 'east', '133');
    await coordInput(card, 'east').press('Enter');
    await expect(diagnostics).toContainText('切り詰めました', { timeout: 15000 });
    const rect = [[131, 32.6], [131.75, 32.6], [131.75, 33], [131, 33]];
    await expect.poll(async () => savedEnvelope(page, masterSlug), { timeout: 15000 }).toEqual(rect);

    // 正しくない結果が出たら、前の切り詰めの通知は下りる（理由だけが出る）
    await fillCoord(card, 'west', 'abc');
    await coordInput(card, 'west').press('Enter');
    await expect(diagnostics).toContainText('数字で入力', { timeout: 15000 });
    await expect(diagnostics).not.toContainText('切り詰めました');

    // 値を変えずに「地図で指定」の小窓を確定する → 欄が戻り理由が消える
    await card.getByRole('button', { name: '地図で指定' }).click();
    await expect(page.getByTestId('envelope-editor-dialog')).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('envelope-confirm')).toBeEnabled({ timeout: 15000 });
    await page.getByTestId('envelope-confirm').click();
    await expect(page.getByTestId('envelope-editor-dialog')).not.toBeVisible({ timeout: 15000 });
    await expect(diagnostics).toHaveCount(0, { timeout: 15000 });
    await expect(coordInput(card, 'west')).not.toHaveClass(/is-invalid/);
    expect(await fieldValues(card)).toEqual(['131', '131.75', '32.6', '33']);
    expect(await savedEnvelope(page, masterSlug)).toEqual(rect);
  } finally {
    await quitElectronApplication(app);
  }
});

test('何も変えずに Enter・欄から離れても書き込まず、正しくない入力でも履歴が増えない。全欄を空にすると × と同じクリアになる', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-coord-5-'));
  const { app, page } = await launch(e2eRoot);
  try {
    // 小数 7 桁以上の矩形（4 隅）の保存済みの値。非矩形の形（多角形）は 4 欄を出さない（次の試験）
    const stored: [number, number][] = [
      [130.51234567, 32.61234567],
      [131.41234567, 32.61234567],
      [131.41234567, 33.71234567],
      [130.51234567, 33.71234567],
    ];
    const { card, masterSlug } = await openSourceCard(page, 'srccoord5', { envelopeLngLats: stored });
    await expect.poll(() => fieldValues(card), { timeout: 15000 })
      .toEqual(['130.512346', '131.412346', '32.612346', '33.712346']);
    const start = await historyPointer(page);
    expect(start).not.toBeNull();

    // 何も変えずに Enter → 書き込まない（値も形も履歴もそのまま）
    await coordInput(card, 'west').press('Enter');
    await coordInput(card, 'west').press('Tab');
    await coordInput(card, 'north').focus();
    await coordInput(card, 'north').press('Enter');
    expect(await savedEnvelope(page, masterSlug), '7 桁以上の値を変えない').toEqual(stored);
    expect(await historyPointer(page), '何も変えないと履歴は増えない').toBe(start);

    // 同じ 6 桁の値を書き直しただけでも書き込まない
    await fillCoord(card, 'west', '130.5123460');
    await coordInput(card, 'west').press('Enter');
    expect(await savedEnvelope(page, masterSlug)).toEqual(stored);
    expect(await historyPointer(page)).toBe(start);
    await expect(envelopeDiagnostics(card)).toHaveCount(0);

    // 正しくない入力では保存せず、履歴も増えない
    await fillCoord(card, 'west', 'abc');
    await coordInput(card, 'west').press('Enter');
    await expect(envelopeDiagnostics(card)).toContainText('数字で入力', { timeout: 15000 });
    await fillCoord(card, 'west', '132');
    await coordInput(card, 'west').press('Tab');
    await expect(envelopeDiagnostics(card)).toContainText('西は東より小さい値', { timeout: 15000 });
    expect(await savedEnvelope(page, masterSlug)).toEqual(stored);
    expect(await historyPointer(page), '正しくない入力では履歴が増えない').toBe(start);

    // 全欄を空にすると × と同じクリア（値が消え、× が消え、理由も出ず、履歴は 1 つ増える）
    for (const field of ['west', 'south', 'east', 'north']) await fillCoord(card, field, '');
    await coordInput(card, 'north').press('Enter');
    await expect.poll(async () => savedEnvelope(page, masterSlug), { timeout: 15000 }).toBeNull();
    await expect(card.getByTestId('app-source-clear-envelopeLngLats')).toHaveCount(0);
    await expect(envelopeDiagnostics(card)).toHaveCount(0);
    expect(await fieldValues(card)).toEqual(['', '', '', '']);
    expect(await historyPointer(page)).toBe((start as number) + 1);
    // × で消したときと同じく、overrides からキーごと外れる
    const hasKey = await page.evaluate((uid: string) => {
      const data = (window as any).testDebug.appData.value;
      const source = (data.sources ?? []).find((s: any) => s.mapUid === uid);
      return Object.prototype.hasOwnProperty.call(source?.overrides ?? {}, 'envelopeLngLats');
    }, masterSlug);
    expect(hasKey).toBe(false);
  } finally {
    await quitElectronApplication(app);
  }
});

test('多角形の利用範囲は 4 欄を出さず要約を出し、触らなければ配列が変わらない。壊れた値は赤の診断を出し、書き出しから落ちる', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-coord-poly-'));
  const { app, page } = await launch(e2eRoot);
  try {
    // 存在範囲の内側の 5 頂点（へこみの浅い凸の形）
    const pentagon: [number, number][] = [
      [130.5, 32.6],
      [131.4, 32.6],
      [131.4, 33.2],
      [131.0, 33.7],
      [130.5, 33.2],
    ];
    const { card, masterSlug } = await openSourceCard(page, 'srcpoly', { envelopeLngLats: pentagon });
    const summary = card.getByTestId('app-source-envelope-polygon-summary');
    await expect(summary).toBeVisible({ timeout: 15000 });
    await expect(summary).toContainText('多角形（頂点 5）');
    await expect(card.getByTestId('app-source-envelope-polygon-bbox')).toContainText('130.5');
    // 4 欄を出さない（1 欄を直しただけで矩形に置き換わるのを防ぐ）
    await expect(card.locator('.envelope-input input')).toHaveCount(0);
    await expect(card.getByTestId('app-source-override-envelopeLngLats')).toBeVisible();
    // 凸の形は警告を出さない。× と「地図で指定」は使える
    await expect(envelopeDiagnostics(card)).toHaveCount(0);
    await expect(card.getByTestId('app-source-clear-envelopeLngLats')).toBeVisible();
    // 何も押さなければ配列も履歴も変わらない
    const start = await historyPointer(page);
    expect(await savedEnvelope(page, masterSlug)).toEqual(pentagon);
    expect(await historyPointer(page)).toBe(start);
    // × で外すと 4 欄が空で戻る
    await card.getByTestId('app-source-clear-envelopeLngLats').click();
    await expect(card.locator('.envelope-input input')).toHaveCount(4);
    await expect(summary).toHaveCount(0);
    expect(await savedEnvelope(page, masterSlug)).toBeNull();
  } finally {
    await quitElectronApplication(app);
  }
});

test('壊れた利用範囲（頂点 2 つ）は赤の診断を出し、閉じた輪の矩形は 4 欄のまま。平均の点が形の外の多角形は黄の警告を出す', async () => {
  test.setTimeout(300_000);
  const e2eRoot = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-coord-broken-'));
  const { app, page } = await launch(e2eRoot);
  try {
    // 頂点 2 つ（壊れた値）
    const broken = await openSourceCard(page, 'srcbroken', { envelopeLngLats: [[130.5, 32.6], [131.4, 33.2]] });
    await expect(envelopeDiagnostics(broken.card)).toContainText('利用範囲の形が正しくありません', { timeout: 15000 });
    await expect(broken.card.getByTestId('app-source-envelope-polygon-summary')).toHaveCount(0);
    await expect(broken.card.locator('.envelope-input input')).toHaveCount(0);
    // 壊れた値は保存済みのまま消えず、× で外せる
    expect(await savedEnvelope(page, broken.masterSlug)).toEqual([[130.5, 32.6], [131.4, 33.2]]);
    // プレビューへ渡す sources には利用範囲が出ない（壊れた出力を作らない）
    await page.locator('[role="tab"]').filter({ hasText: /プレビュー/ }).click();
    await expect(page.locator('iframe.preview-map')).toBeVisible({ timeout: 60000 });
    const previewSrc = (await page.locator('iframe.preview-map').getAttribute('src'))!;
    const token = previewSrc.match(/\/preview\/([^/]+)\//)![1];
    const appJson: any = await page.evaluate(async (u: string) => (await fetch(u)).json(), `${previewSrc.replace(/\/$/, '')}/apps/${token}.json`);
    const element = appJson.sources.find((src: any) => src && typeof src === 'object' && src.mapID === broken.masterSlug);
    expect(element, 'ソースは出る').toBeTruthy();
    expect(element.envelopeLngLats, '壊れた利用範囲は出ない').toBeUndefined();
    await page.getByTestId('app-sources-tab').click();
    await broken.card.getByTestId('app-source-clear-envelopeLngLats').click();
    await expect(broken.card.locator('.envelope-input input')).toHaveCount(4);
    await expect(envelopeDiagnostics(broken.card)).toHaveCount(0);
  } finally {
    await quitElectronApplication(app);
  }

  const e2eRoot2 = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-coord-closed-'));
  const second = await launch(e2eRoot2);
  try {
    // 閉じた輪の矩形（最初の点を末尾に繰り返す）は矩形として扱う
    const closed = await openSourceCard(second.page, 'srcclosed', {
      envelopeLngLats: [[130.5, 32.6], [131.4, 32.6], [131.4, 33.2], [130.5, 33.2], [130.5, 32.6]],
    });
    await expect(closed.card.locator('.envelope-input input')).toHaveCount(4);
    await expect(closed.card.getByTestId('app-source-envelope-polygon-summary')).toHaveCount(0);
  } finally {
    await quitElectronApplication(second.app);
  }

  const e2eRoot3 = await mkdtemp(path.join(os.tmpdir(), 'maplat-source-coord-u-'));
  const third = await launch(e2eRoot3);
  try {
    // コの字（頂点の平均の点が形の外）
    const u: [number, number][] = [[130.3, 32.6], [131.7, 32.6], [131.7, 33.7], [131.3, 33.7], [131.3, 33.0], [130.7, 33.0], [130.7, 33.7], [130.3, 33.7]];
    const { card } = await openSourceCard(third.page, 'srcu', { envelopeLngLats: u });
    await expect(card.getByTestId('app-source-envelope-polygon-summary')).toContainText('多角形（頂点 8）');
    await expect(envelopeDiagnostics(card)).toContainText('範囲の中へ戻らない向き', { timeout: 15000 });
  } finally {
    await quitElectronApplication(third.app);
  }
});
