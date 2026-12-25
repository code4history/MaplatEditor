// スモーク: ピンの動き（iconAnimation）の欄の純関数と文言。
// 値の読み方・上限・動き・コマの判定は @maplat/core/common のものを使い、写しを作っていないことも確かめる。
//
// Part A: 値の読み方（編集できる値と「編集できない値」の線引き）
// Part B: 欄の選択 → 書く値（最も短い形・往復で変わらない）
// Part C: コマ送りの入力欄の検査
// Part D: 画像の大きさとコマの並べ方（合う・合わない・直し方・初めの値）
// Part E: 編集画面の地図に出すコマ送りの 1 コマ目
// Part F: 文言が 11 言語すべてにあり、差し込みの名前が揃っている
// Part G: 動きの式・定数を Editor に写していない
// Part H: 表の取り込み（上書き）・セッションの patch・書き出しで値が落ちない / 消える（undefined は鍵ごと外す）
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
await mkdir(path.join(projectRoot, '.tmp-smoke'), { recursive: true });
const workDir = await makeSmokeScratch('icon-animation-edit-');
const entryFile = path.join(workDir, 'entry.ts');
await writeFile(entryFile, `
  export * from ${JSON.stringify(path.join(projectRoot, 'src/utils/iconAnimationEdit.ts'))};
  export * from ${JSON.stringify(path.join(projectRoot, 'src/utils/poiMarkerStyle.ts'))};
  export { planPoiMerge } from ${JSON.stringify(path.join(projectRoot, 'src/utils/poiMerge.ts'))};
  export { parsePoiImportFile } from ${JSON.stringify(path.join(projectRoot, 'src/utils/poiImportRows.ts'))};
  export { usePoiEditSession } from ${JSON.stringify(path.join(projectRoot, 'src/composables/usePoiEditSession.ts'))};
  export { toExportForm } from ${JSON.stringify(path.join(projectRoot, 'src/utils/poiGeoJson.ts'))};
`);
await build({
  configFile: false, logLevel: 'error',
  build: {
    outDir: path.join(workDir, 'dist'), emptyOutDir: true, ssr: true, target: 'node20', minify: false,
    rollupOptions: { input: entryFile, output: { entryFileNames: 'entry.mjs', format: 'es' } },
  },
});
const m = await import(pathToFileURL(path.join(workDir, 'dist', 'entry.mjs')).href);

const warnings = [];
const origWarn = console.warn;
console.warn = (...a) => warnings.push(a.join(' '));

// ---- Part A ----
{
  const r = m.readIconAnimation;
  assert.deepEqual(r(undefined), { state: 'unset' });
  assert.deepEqual(r(false), { state: 'off' });
  assert.deepEqual(r('pulse'), { state: 'pin', kind: 'pulse', when: 'always' });
  assert.deepEqual(r({ type: 'bounce', when: 'selected' }), { state: 'pin', kind: 'bounce', when: 'selected' });
  assert.deepEqual(r({ type: 'ripple', color: '#c0392b' }), { state: 'pin', kind: 'ripple', when: 'always', color: '#c0392b' });
  assert.deepEqual(r({ type: 'sprite', width: 32, height: 48, frames: 8, fps: 10 }),
    { state: 'sprite', when: 'always', sprite: { width: 32, height: 48, frames: 8, fps: 10 } });
  // 編集できない値: 知らない type・余計なキー・範囲外・形の違い。触らなければそのまま保存するので foreign
  for (const v of ['spin', 'Pulse', '', null, 3, [], { type: 'nope' }, { type: 'pulse', color: '#fff' },
    { type: 'pulse', extra: 1 }, { type: 'ripple', color: 'red' }, { type: 'pulse', when: 'never' },
    { type: 'sprite', width: 32, height: 48 }, { type: 'sprite', width: 0, height: 48, frames: 2 },
    { type: 'sprite', width: 32, height: 48, frames: 1001 }, { type: 'sprite', width: 32, height: 48, frames: 2, fps: 21 },
    { type: 'sprite', width: 32, height: 48, frames: 2, fps: -1 }, { type: 'sprite', width: 32.5, height: 48, frames: 2 },
    { type: 'sprite', width: 32, height: 48, frames: 2, speed: 3 }]) {
    assert.deepEqual(r(v), { state: 'foreign' }, `編集できない値のはず: ${JSON.stringify(v)}`);
  }
  console.log('ok: (A) readIconAnimation');
}

// ---- Part B ----
{
  assert.equal(m.buildPinAnimation('pulse', 'always'), 'pulse');
  assert.deepEqual(m.buildPinAnimation('pulse', 'selected'), { type: 'pulse', when: 'selected' });
  assert.equal(m.buildPinAnimation('ripple', 'always', m.RIPPLE_DEFAULT_COLOR), 'ripple', '既定の色は書かない');
  assert.equal(m.buildPinAnimation('ripple', 'always', m.RIPPLE_DEFAULT_COLOR.toUpperCase()), 'ripple');
  assert.deepEqual(m.buildPinAnimation('ripple', 'selected', '#c0392b'), { type: 'ripple', when: 'selected', color: '#c0392b' });
  assert.equal(m.buildPinAnimation('bounce', 'always', '#c0392b'), 'bounce', 'ripple 以外に色は書かない');
  assert.deepEqual(m.buildSpriteAnimation({ width: 32, height: 48, frames: 8 }, 'always'),
    { type: 'sprite', width: 32, height: 48, frames: 8 });
  assert.deepEqual(m.buildSpriteAnimation({ width: 32, height: 48, frames: 8, columns: 8, fps: 12 }, 'selected'),
    { type: 'sprite', width: 32, height: 48, frames: 8, fps: 12, when: 'selected' }, '行の数が frames と同じなら columns は書かない');
  assert.deepEqual(m.buildSpriteAnimation({ width: 8, height: 8, frames: 12, columns: 4 }, 'always'),
    { type: 'sprite', width: 8, height: 8, frames: 12, columns: 4 });
  // 往復: 読んだ値を同じ選択で組み直すと、最も短い形に正規化される（最短形の値は 1 文字も変わらない）
  const same = ['pulse', 'ripple', 'bounce', { type: 'pulse', when: 'selected' }, { type: 'ripple', color: '#c0392b' },
    { type: 'sprite', width: 32, height: 48, frames: 8 }, { type: 'sprite', width: 8, height: 8, frames: 12, columns: 4, fps: 5, when: 'selected' }];
  for (const v of same) {
    const r = m.readIconAnimation(v);
    const back = r.state === 'pin' ? m.buildPinAnimation(r.kind, r.when, r.color) : m.buildSpriteAnimation(r.sprite, r.when);
    assert.equal(JSON.stringify(back), JSON.stringify(v), `往復で変わらないはず: ${JSON.stringify(v)}`);
  }
  assert.equal(m.sameAnimationValue(undefined, undefined), true);
  assert.equal(m.sameAnimationValue(false, undefined), false, 'false（動かさない）と無いは別の値');
  assert.equal(m.sameAnimationValue('pulse', { type: 'pulse' }), false);
  console.log('ok: (B) build values and round trip');
}

// ---- Part C ----
{
  const ok = m.parseSpriteFields({ width: '32', height: '48', frames: '8', columns: '', fps: '' });
  assert.deepEqual(ok, { ok: true, value: { width: 32, height: 48, frames: 8 } });
  const full = m.parseSpriteFields({ width: ' 8 ', height: '8', frames: '12', columns: '4', fps: '0' });
  assert.deepEqual(full, { ok: true, value: { width: 8, height: 8, frames: 12, columns: 4, fps: 0 } });
  const bad = m.parseSpriteFields({ width: '', height: '1.5', frames: '1001', columns: '0', fps: '21' });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.errors, { width: 'required', height: 'integer', frames: 'range', columns: 'range', fps: 'range' });
  assert.equal(m.parseSpriteFields({ width: '-1', height: '1', frames: '1', columns: '', fps: '' }).errors.width, 'integer');
  assert.deepEqual(m.spriteFieldLimits().fps, [0, 20]);
  assert.deepEqual(m.spriteFieldsFromNumbers({ width: 32, height: 48, frames: 8, fps: 10 }), { width: '32', height: '48', frames: '8', columns: '', fps: '10' });
  console.log('ok: (C) parseSpriteFields');
}

// ---- Part D ----
{
  const sprite = { width: 32, height: 48, frames: 8 };
  const fit = m.checkSprite(sprite, { width: 256, height: 48 });
  assert.equal(fit.fits, true);
  const miss = m.checkSprite(sprite, { width: 256, height: 96 });
  assert.equal(miss.fits, false);
  assert.deepEqual(miss.expected, { width: 256, height: 48 });
  assert.deepEqual(miss.suggestion, { width: 32, height: 96 }, '画像の大きさを列数・行数で割った 1 コマの大きさを直し方にする');
  const grid = m.checkSprite({ width: 8, height: 8, frames: 12, columns: 4 }, { width: 32, height: 24 });
  assert.equal(grid.fits, true);
  assert.equal(grid.rows, 3);
  const none = m.checkSprite({ width: 8, height: 8, frames: 7 }, { width: 100, height: 8 });
  assert.equal(none.suggestion, null, '割り切れないときは提案なし');
  assert.deepEqual(m.suggestSpriteSize({ width: 256, height: 48 }, 8, 8), { width: 32, height: 48 });
  assert.equal(m.suggestSpriteSize({ width: 5000, height: 48 }, 2, 2), null, '上限（1024）を超える提案はしない');
  // 初めの値
  assert.deepEqual(m.initialSpriteFor({ width: 256, height: 32 }), { width: 32, height: 32, frames: 8, columns: undefined });
  assert.deepEqual(m.initialSpriteFor({ width: 32, height: 96 }), { width: 32, height: 32, frames: 3, columns: 1 });
  const odd = m.initialSpriteFor({ width: 100, height: 60 });
  assert.equal(odd.frames, 4);
  assert.equal(odd.width, 25);
  assert.equal(odd.height, 60);
  assert.equal(m.checkSprite({ width: odd.width, height: odd.height, frames: odd.frames, columns: odd.columns }, { width: 100, height: 60 }).fits, true, '初めの値は画像に合う');
  console.log('ok: (D) sprite size checks and suggestions');
}

// ---- Part E ----
{
  const layer = { icon: 'x.png', iconAnimation: { type: 'sprite', width: 32, height: 48, frames: 8 } };
  const own = m.resolveSpriteAnimation({ iconAnimation: 'pulse' }, layer);
  assert.equal(own, null, 'POI 自身の値が勝つ（コマ送りでなければ切り出さない）');
  // false がレイヤのコマ送りを打ち消すと、Core は fps 0 のコマ送りにする（画像の全体ではなく 1 コマ目を出す）
  const stopped = m.resolveSpriteAnimation({ iconAnimation: false }, layer);
  assert.equal(stopped.type, 'sprite');
  assert.equal(stopped.fps, 0);
  assert.equal(m.resolveSpriteAnimation({ iconAnimation: false }, { icon: 'x.png' }), null, 'false だけなら動かさない（切り出さない）');
  const inherited = m.resolveSpriteAnimation({}, layer);
  assert.equal(inherited.type, 'sprite');
  assert.deepEqual(m.spriteFirstFrame(inherited, 256, 48), { x: 0, y: 0, width: 32, height: 48 }, '合う画像は 1 コマ目だけ出す');
  assert.equal(m.spriteFirstFrame(inherited, 256, 96), null, '合わない画像は 1 枚の画像のまま');
  assert.equal(m.resolveSpriteAnimation(undefined, undefined), null);
  assert.equal(m.resolveSpriteAnimation({ iconAnimation: { type: 'sprite', width: 0, height: 1, frames: 1 } }, undefined), null, '読めない値は切り出さない');
  console.log('ok: (E) first frame for the map');
}

// ---- Part F ----
{
  const langs = (await readdir(path.join(projectRoot, 'public/locales'))).sort();
  assert.equal(langs.length, 11);
  const data = {};
  for (const lang of langs) data[lang] = JSON.parse(await readFile(path.join(projectRoot, 'public/locales', lang, 'translation.json'), 'utf8'));
  const keys = Object.keys(data.ja.poiedit).filter((k) => k.startsWith('icon_anim_'));
  assert.ok(keys.length >= 34, `icon_anim_ のキーが足りない: ${keys.length}`);
  const slots = (s) => [...String(s).matchAll(/\{\{(\w+)\}\}/g)].map((x) => x[1]).sort().join(',');
  for (const lang of langs) {
    for (const k of keys) {
      const v = data[lang].poiedit[k];
      assert.ok(typeof v === 'string' && v.trim() !== '', `${lang}: poiedit.${k} が無い`);
      assert.equal(slots(v), slots(data.ja.poiedit[k]), `${lang}: poiedit.${k} の差し込みが ja と違う`);
    }
    assert.ok(data[lang].poiio.label_icon_animation, `${lang}: poiio.label_icon_animation が無い`);
  }
  // 使っているキーが全部ある
  const used = new Set();
  for (const file of ['src/components/IconAnimationField.vue']) {
    const text = await readFile(path.join(projectRoot, file), 'utf8');
    for (const x of text.matchAll(/t\(\s*["'`](poiedit\.icon_anim_[a-z_]+)["'`]/g)) used.add(x[1]);
  }
  for (const key of used) assert.ok(data.ja.poiedit[key.replace('poiedit.', '')], `使っているキーが無い: ${key}`);
  console.log('ok: (F) locale keys in 11 languages');
}

// ---- Part G ----
{
  for (const file of ['src/utils/iconAnimationEdit.ts', 'src/components/IconAnimationField.vue', 'src/components/IconAnimationPreview.vue',
    'src/composables/useIconAnimationStep.ts', 'src/utils/poiMarkerStyle.ts']) {
    const text = await readFile(path.join(projectRoot, file), 'utf8');
    for (const forbidden of ['periodSteps', 'maxScale', 'Math.cos', 'Math.sin', 'requestAnimationFrame', 'matchMedia']) {
      assert.ok(!text.includes(forbidden), `${file}: ${forbidden} を書いていない（Core の関数・時計を使う）`);
    }
  }
  console.log('ok: (G) no copy of the animation formulas');
}

// ---- Part H ----
{
  const sprite = { type: 'sprite', width: 32, height: 48, frames: 8, fps: 10 };
  const existing = [{
    type: 'Feature', id: 'a1', geometry: { type: 'Point', coordinates: [139.7, 35.6] },
    properties: { _maplatUid: 'uid-a1', name: { ja: '旧名' }, iconAnimation: sprite },
  }];
  const csv = new TextEncoder().encode('id,name,lat,lng\na1,新しい名前,35.6,139.7\n');
  const parsed = m.parsePoiImportFile({ format: 'csv', bytes: csv, defaultLang: 'ja' });
  const plan = m.planPoiMerge({ existing, rows: parsed.rows, mode: 'overwrite', defaultLang: 'ja' });
  assert.equal(plan.summary.updated, 1);
  assert.deepEqual(plan.features[0].properties.name, { ja: '新しい名前' }, '名前は更新される');
  assert.deepEqual(plan.features[0].properties.iconAnimation, sprite, '表（CSV）の取り込みで iconAnimation は消えない');

  const session = m.usePoiEditSession();
  session.load({ lang: 'ja', slug: 's', title: { ja: 't' }, fc: { type: 'FeatureCollection', lang: 'ja', icon: 'x.png', features: existing } });
  session.patchFeatureProperties('uid-a1', { iconAnimation: undefined });
  assert.equal('iconAnimation' in session.state.value.features[0].properties, false, 'undefined は鍵ごと外す');
  session.undo();
  assert.deepEqual(session.state.value.features[0].properties.iconAnimation, sprite, '元に戻す 1 回で 1 つの変更');
  session.patchLayerMeta({ iconAnimation: 'pulse' });
  assert.equal(session.state.value.layerMeta.iconAnimation, 'pulse');
  session.patchLayerMeta({ iconAnimation: undefined });
  assert.equal('iconAnimation' in session.state.value.layerMeta, false, 'レイヤの値も鍵ごと外す');
  const out = m.toExportForm(session.toSaveFc(), 'slug', { ja: 't' }, { defaultLang: 'ja' });
  assert.deepEqual(out.properties, { icon: 'x.png' }, 'レイヤの値を消したあと、空の鍵を書き出さない');
  session.patchLayerMeta({ icon: undefined });
  assert.equal(m.toExportForm(session.toSaveFc(), 'slug', { ja: 't' }, { defaultLang: 'ja' }).properties, undefined, '空の properties を書かない');
  console.log('ok: (H) merge import, session patch and export keep or drop the key cleanly');
}

console.warn = origWarn;
// 警告は Part E の「読めないコマ送り」を Core に渡した 1 回だけ。欄が組む値・読む値は Core に警告させない
assert.equal(warnings.length, 1, `警告は想定の 1 回だけのはず: ${warnings.join(' / ')}`);
assert.match(warnings[0], /needs whole numbers/);
console.log('icon-animation-edit smoke: all passed');
