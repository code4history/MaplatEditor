// CRS 推定パネルを開いている間の下の帯（外郭判定モード・エラーモード・視点の変換モード・補完点）は、
// 全言語で 1000×640 に 1 行（40px 前後）で収まり、候補の表を 3 行見せること（#369）。
// 言語ごとに帯の高さ・見える候補の行数・重なりを測り、前後の写真を残す。
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { launch, openHash, PNG_B64, saveFolderOf, stubMessageBoxAutoOk } from './helpers/mapPackage';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const fixtureDir = path.join(projectRoot, 'tests', 'fixtures', 'j6-crs');
// 写真は EVIDENCE_DIR があればそこ、無ければ test-results/crs-panel-band-369 に残す
const shotDir = process.env.EVIDENCE_DIR ?? path.join(projectRoot, 'test-results', 'crs-panel-band-369');

/** public/locales/ にある全 UI 言語（editorLanguages の SUPPORTED_LANGUAGES と同じ並び） */
const LANGS = ['ja', 'en', 'de', 'fr', 'es', 'ko', 'zh', 'zh-TW', 'vi', 'th', 'id'] as const;

type Pair = [[number, number], [number, number]];

interface BandView {
  lang: string;
  barHeight: number;
  barBottom: number;
  visibleRows: number;
  totalRows: number;
  /** 帯の中の見出し（パネル開き中は省く方針なので、残っていればその高さ） */
  headingTexts: string[];
  /** 互いに重なる要素の組（例: "funcLabel x adopt"） */
  overlaps: string[];
  /** 候補の表の 3 行目の下端までに要する高さ（content-scroll の先頭から） */
  neededFor3Rows: number;
  /** content-scroll の見える高さ */
  contentScrollH: number;
  /** 副機能選択の見出しの高さ（折り返しが残っていれば大きい） */
  funcLabelH: number;
  /** 採用ボタンの並びの高さ（折り返していれば大きい） */
  adoptRowH: number;
  /** 帯の中身の必要幅と収まる幅（折り返しの余り） */
  barScrollW: number;
  barClientW: number;
  /** 窓の内寸とページの高さ（帯が窓に収まっているかの基準） */
  innerH: number;
  docScrollH: number;
}

async function shot(page: Page, name: string): Promise<void> {
  await mkdir(shotDir, { recursive: true });
  const size = page.viewportSize() ?? { width: 1000, height: 640 };
  await page.mouse.move(size.width / 2, size.height - 6);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shotDir, `${name}.png`) });
}

async function startApp(prefix: string, size: [number, number] = [1000, 640]): Promise<{ app: ElectronApplication; page: Page; root: string }> {
  const scratch = path.join(projectRoot, '.tmp-smoke');
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(path.join(scratch, prefix));
  const { app, page } = await launch(root);
  await page.route(/^https?:/, (route) => route.abort());
  await stubMessageBoxAutoOk(app);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await evalMain(app, ({ BrowserWindow }, [w, h]) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(w, h);
  }, size);
  return { app, page, root };
}

async function seedAndOpen(page: Page): Promise<void> {
  const fixture = JSON.parse(await readFile(path.join(fixtureDir, 'fixture-non3857.json'), 'utf8'));
  const map: {
    title: string; wh: [number, number]; gcps: Pair[]; edges: unknown[]; crs: unknown;
    strictMode: string; vertexMode: string;
  } = {
    title: '帯の言語', wh: fixture.wh, gcps: fixture.inputMap.gcps, edges: fixture.inputMap.edges ?? [],
    crs: fixture.inputMap.crs, strictMode: fixture.strictMode, vertexMode: fixture.vertexMode,
  };
  const slug = `crs-band-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const saveFolder = await saveFolderOf(page);
  const uid = await page.evaluate(async ({ m, mapSlug }) => {
    const r = await window.mapedit.save({
      slug: mapSlug,
      mapObject: {
        mapID: mapSlug, title: { ja: m.title }, officialTitle: {}, author: {}, era: {}, createdAt: {},
        contributor: {}, mapper: {}, attr: { ja: 'Band Locale Test' }, dataAttr: {}, description: {}, license: 'PD',
        dataLicense: 'CC BY-SA', reference: '', url: '', lang: 'ja', imageExtension: 'png',
        width: m.wh[0], height: m.wh[1], gcps: m.gcps, edges: m.edges, sub_maps: [],
        strictMode: m.strictMode, vertexMode: m.vertexMode, crs: m.crs, status: 'New',
      },
      tins: [],
    });
    if (!r || r.result !== 'Success') throw new Error(JSON.stringify(r));
    return r.uid as string;
  }, { m: map, mapSlug: slug });
  const gridBytes = await readFile(path.join(fixtureDir, 'assets', 'grid-256.png'));
  await mkdir(path.join(saveFolder, 'tmbs'), { recursive: true });
  await writeFile(path.join(saveFolder, 'tmbs', `${uid}.png`), gridBytes);
  await writeFile(path.join(saveFolder, 'tmbs', `${uid}_512.webp`), Buffer.from(PNG_B64, 'base64'));
  const tileDir = path.join(saveFolder, 'tiles', uid, '0', '0');
  await mkdir(tileDir, { recursive: true });
  await writeFile(path.join(tileDir, '0.png'), gridBytes);
  await openHash(page, `#/mapedit?uid=${uid}`);
  await waitForGcpTab(page);
}

/** 言語を変えたあとの reload 後に、対応点編集の画面へ戻る */
async function waitForGcpTab(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => Boolean((window as any).testDebug?.historyDebug()?.length)), { timeout: 30_000 }).toBe(true);
  await page.getByTestId('map-tab-gcps').click();
  await expect(page.locator('#mercMap')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => {
    const tin = (window as any).testDebug.tinObjects.value[0];
    return Boolean(tin && typeof tin === 'object');
  }), { timeout: 60_000 }).toBe(true);
}

/**
 * その言語の字を描けるフォントが、この計算機にあるか。
 * 字の形が描けないときは、どの字も同じ「豆腐」（字の無い印）になり、その幅は代わりのフォントの選び方
 * （LANG など）で変わる。そうした環境では、帯の幅を測っても、その言語の利用者の画面を表さない。
 * 違う 2 字を画面の文字の指定で描き、画素が同じなら、描けるフォントが無いとみなす。
 */
async function hasGlyphsFor(page: Page, a: string, b: string): Promise<boolean> {
  return page.evaluate(([x, y]) => {
    const font = `24px ${getComputedStyle(document.getElementById('app') ?? document.body).fontFamily}`;
    const draw = (ch: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = 48;
      canvas.height = 48;
      const ctx = canvas.getContext('2d')!;
      ctx.font = font;
      ctx.fillStyle = '#000';
      ctx.textBaseline = 'middle';
      ctx.fillText(ch, 8, 24);
      return Array.from(ctx.getImageData(0, 0, 48, 48).data).join(',');
    };
    return draw(x) !== draw(y);
  }, [a, b] as const);
}

/** 字を描けるかを確かめる 2 字（同じ文字体系の違う字） */
const GLYPH_PROBES: Partial<Record<(typeof LANGS)[number], [string, string]>> = {
  th: ['ก', 'ฮ'],
};

/** 要素の矩形（見えていなければ null） */
interface Rect { name: string; x: number; y: number; w: number; h: number }

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** パネルを開いた状態で、帯の高さ・見える候補・重なりを測る */
async function measureBand(page: Page, lang: string): Promise<BandView> {
  const data = await page.evaluate(() => {
    const rectOf = (el: Element | null): { x: number; y: number; w: number; h: number } | null => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    };
    const scroll = document.querySelector('.crs-estimation-panel__content-scroll')!.getBoundingClientRect();
    const rows = [...document.querySelectorAll('[data-testid^="crs-panel-candidate-row-"]')].map((row) => row.getBoundingClientRect());
    const bar = document.querySelector('[data-testid="gcp-status-bar"]')!;
    // 帯の見出し（compact 中は省く方針の対象）。数え方を固定するため 4 つの枠を名前で拾う
    const barHeadings = [...bar.querySelectorAll('.fw-bold')].map((el) => ({
      text: (el.textContent ?? '').trim().slice(0, 40),
      ...rectOf(el),
    })).filter((h): h is { text: string } & NonNullable<ReturnType<typeof rectOf>> => h !== null && Boolean((h as { text: string }).text));
    const funcLabel = rectOf(document.querySelector('[data-testid="map-function-select"]')?.previousElementSibling ?? null);
    const estimateBtn = rectOf(document.querySelector('[data-testid="map-edit-estimate-crs"]'));
    const adoptRecommended = rectOf(document.querySelector('[data-testid="crs-adopt-recommended"]'));
    const adopt = rectOf(document.querySelector('[data-testid="crs-adopt-button"]'));
    const setupCards = [...document.querySelectorAll('[data-testid^="crs-setup-card-"]')].map((el, i) => ({
      name: `setup${i}`, ...rectOf(el),
    })).filter((r): r is { name: string } & NonNullable<ReturnType<typeof rectOf>> => r !== null);
    return {
      total: rows.length,
      visible: rows.filter((r) => r.height > 0 && r.top >= scroll.top && r.bottom <= scroll.bottom).length,
      barHeight: bar.getBoundingClientRect().height,
      barBottom: bar.getBoundingClientRect().bottom,
      headingTexts: barHeadings.map((h) => h.text),
      funcLabel, estimateBtn, adoptRecommended, adopt, setupCards,
      contentScrollH: scroll.height,
      neededFor3Rows: rows.length >= 3 ? rows[2].bottom - scroll.top : Number.POSITIVE_INFINITY,
      funcLabelH: funcLabel ? funcLabel.h : 0,
      adoptRowH: ((): number => {
        const row = document.querySelector('[data-testid="crs-adopt-recommended"]')?.parentElement;
        return row ? row.getBoundingClientRect().height : 0;
      })(),
      barScrollW: ((): number => {
        const grid = bar.querySelector('.gcp-status-grid') as HTMLElement | null;
        if (!grid) return 0;
        // 折り返さない場合に要する幅を測る（測定だけの一時的な変更で、その場で元に戻す）
        const children = [...grid.children] as HTMLElement[];
        const wrap = grid.style.flexWrap;
        const shrinks = children.map((el) => el.style.flexShrink);
        grid.style.flexWrap = 'nowrap';
        for (const el of children) el.style.flexShrink = '0';
        const width = grid.scrollWidth;
        grid.style.flexWrap = wrap;
        children.forEach((el, i) => { el.style.flexShrink = shrinks[i]; });
        return width;
      })(),
      barClientW: ((): number => {
        const grid = bar.querySelector('.gcp-status-grid') as HTMLElement | null;
        return grid ? grid.clientWidth : 0;
      })(),
      innerH: window.innerHeight,
      docScrollH: document.documentElement.scrollHeight,
      controls: ['#outlinePlain', '#errStrict', '#errLoose', '#viewpointModeSelect', '#supplementPairsToggle'].map((selector) => {
        const el = document.querySelector(selector);
        const r = el?.getBoundingClientRect();
        return Boolean(r && r.height > 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth && r.left >= 0);
      }),
    };
  });
  const named: Rect[] = [
    ...(data.funcLabel ? [{ name: 'funcLabel', ...data.funcLabel }] : []),
    ...(data.estimateBtn ? [{ name: 'estimateBtn', ...data.estimateBtn }] : []),
    ...(data.adoptRecommended ? [{ name: 'adoptRecommended', ...data.adoptRecommended }] : []),
    ...(data.adopt ? [{ name: 'adopt', ...data.adopt }] : []),
    ...data.setupCards.map((r) => ({ name: r.name, x: r.x, y: r.y, w: r.w, h: r.h })),
  ];
  const overlaps: string[] = [];
  for (let i = 0; i < named.length; i += 1) {
    for (let j = i + 1; j < named.length; j += 1) {
      if (intersects(named[i], named[j])) overlaps.push(`${named[i].name} x ${named[j].name}`);
    }
  }
  return {
    lang,
    barHeight: data.barHeight,
    barBottom: data.barBottom,
    visibleRows: data.visible,
    totalRows: data.total,
    headingTexts: data.headingTexts,
    overlaps,
    neededFor3Rows: Math.round(data.neededFor3Rows),
    contentScrollH: Math.round(data.contentScrollH),
    funcLabelH: Math.round(data.funcLabelH),
    adoptRowH: Math.round(data.adoptRowH),
    barScrollW: Math.round(data.barScrollW),
    barClientW: Math.round(data.barClientW),
    innerH: data.innerH,
    docScrollH: data.docScrollH,
  };
}

test('1000×640: CRS 推定パネルを開いている間、全言語で帯は 1 行・候補 3 行が見える', async () => {
  test.setTimeout(1_800_000);
  const { app, page, root } = await startApp('crs-band-');
  const results: BandView[] = [];
  const noGlyphs: string[] = [];
  try {
    await seedAndOpen(page);
    for (const lang of LANGS) {
      await page.evaluate((l) => window.settings.set('lang', l), lang);
      await page.reload();
      await page.waitForLoadState('domcontentloaded');
      await waitForGcpTab(page);
      await page.getByTestId('map-function-select').selectOption('crs');
      await page.getByTestId('map-edit-estimate-crs').click();
      await expect(page.getByTestId('crs-panel-candidates')).toBeVisible({ timeout: 60_000 });
      // 推定の結果が並ぶまで少し待つ（行数が安定してから測る）
      await expect.poll(() => page.evaluate(() => document.querySelectorAll('[data-testid^="crs-panel-candidate-row-"]').length), { timeout: 30_000 })
        .toBeGreaterThanOrEqual(3);
      await page.waitForTimeout(300);
      const view = await measureBand(page, lang);
      results.push(view);
      const probe = GLYPH_PROBES[lang];
      if (probe && !(await hasGlyphsFor(page, probe[0], probe[1]))) noGlyphs.push(lang);
      await shot(page, `band-${lang}`);
      await page.getByTestId('crs-panel-close').click();
      await expect(page.getByTestId('crs-estimation-panel')).toHaveCount(0);
      // 閉じたら帯の見出しは文字に戻る（アイコンは消える）
      for (const icon of ['map-outline-band-icon', 'map-error-band-icon', 'viewpoint-mode-band-icon', 'supplement-band-icon']) {
        await expect(page.getByTestId(icon)).toHaveCount(0);
      }
    }
    test.info().annotations.push({ type: 'band-by-language', description: JSON.stringify(results, null, 1) });
    // eslint-disable-next-line no-console
    console.log('BAND_BY_LANGUAGE', JSON.stringify(results, null, 1));
    if (noGlyphs.length > 0) {
      // 字を描けるフォントが無い言語は、幅を測っても意味がないので、行数と幅の判定から外す（記録は残す）
      test.info().annotations.push({ type: 'no-glyphs', description: `この計算機には ${noGlyphs.join(', ')} の字を描けるフォントが無いので、その言語の帯の判定を省いた` });
      // eslint-disable-next-line no-console
      console.log('NO_GLYPHS', noGlyphs.join(','));
    }
    // GitHub Actions の計算機（macOS）には全言語の字体がある。そこで外れたら判定が黙って抜けたことになるので落とす
    // （手元の CI=1 の走行は字体の無い計算機のこともあるので、CI ではなく GITHUB_ACTIONS で見る）
    if (process.env.GITHUB_ACTIONS) expect(noGlyphs, 'GitHub Actions では全言語の字を描けること').toEqual([]);
    for (const r of results.filter((v) => !noGlyphs.includes(v.lang))) {
      // 窓は最小の 1000×640 前後（環境で 1〜2px 揺れる）
      expect(r.innerH, `${r.lang}: 窓の高さ`).toBeGreaterThanOrEqual(638);
      expect(r.innerH, `${r.lang}: 窓の高さ`).toBeLessThanOrEqual(644);
      expect(r.visibleRows, `${r.lang}: 見える候補の行`).toBeGreaterThanOrEqual(3);
      expect(r.barHeight, `${r.lang}: 帯の高さ`).toBeLessThanOrEqual(44);
      // fr で折り返していた副機能の見出しと採用ボタンが 1 行に収まること（#369）
      expect(r.funcLabelH, `${r.lang}: 副機能の見出しの高さ`).toBeLessThanOrEqual(24);
      expect(r.adoptRowH, `${r.lang}: 採用ボタンの並びの高さ`).toBeLessThanOrEqual(40);
      // 帯が窓の内に収まり、送らずに見えること（窓の内寸は環境で 1〜2px 揺れるので内寸と比べる）
      expect(r.barBottom, `${r.lang}: 帯の下端`).toBeLessThanOrEqual(r.innerH);
      expect(r.overlaps, `${r.lang}: 重なり`).toEqual([]);
    }
  } finally {
    await quitElectronApplication(app);
    await rm(root, { recursive: true, force: true });
  }
});
