/* global console */
// 「この地図について」（アプリの文書の about）の、electron に依存しない部分のスモーク。
//   (a) 読み取り: 形の合わない値を捨て、文字列は既定の言語の値にする
//   (b) 書き出しの形: 既定の言語だけなら文字列に畳む・書きかけのリンクは載せない・見せる物が無ければ undefined
//   (c) index.html: 中身が無ければ何も足さない。あれば題・紹介・本文・リンクが字で入り、HTML は文字のまま
//   (d) index.html に本文があっても、取り込みが Viewer の設定を読み戻せる（本文に設定の形の文を書いても、まねられない）
//   (e) 取り込み: 本文の imgs/… を素材の参照へ戻す。素材にならなかった物は字のまま
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const workDir = await makeSmokeScratch('app-about-');
await mkdir(workDir, { recursive: true });
const entry = path.join(workDir, 'entry.ts');
await writeFile(entry, ['src/utils/appAbout.ts', 'electron/services/exportedAppAbout.ts', 'electron/services/exportedViewerOption.ts', 'electron/services/appImportPlan.ts']
  .map((file) => `export * from ${JSON.stringify(path.join(root, file))};`).join('\n'));
await build({
  root, configFile: false, logLevel: 'error',
  build: { ssr: entry, outDir: path.join(workDir, 'dist'), rollupOptions: { output: { entryFileNames: 'entry.mjs' } } },
  ssr: { noExternal: true },
});
const m = await import(pathToFileURL(path.join(workDir, 'dist/entry.mjs')).href);

// (a)
for (const bad of [undefined, null, 'x', [], { body: 3, links: {} }, { links: [null, 'a', 1] }])
  assert.deepEqual(m.readAppAbout(bad, 'ja'), { body: {}, links: [] });
assert.deepEqual(m.readAppAbout({ body: '本文', links: [{ label: { ja: 'あ', en: '' }, url: 5 }] }, 'ja'), {
  body: { ja: '本文' }, links: [{ label: { ja: 'あ' }, url: '' }],
});
console.log('ok (a): 読み取り');

// (b)
const uid = '11111111-2222-4333-8444-555555555555';
assert.equal(m.composeViewerAbout({ body: { ja: ' ' }, links: [{ label: { ja: '題だけ' }, url: '' }, { label: {}, url: 'https://a/' }] }, 'ja'), undefined);
assert.equal(m.composeViewerAbout({ links: [{ label: 'x', url: 'javascript:alert(1)' }] }, 'ja'), undefined);
assert.deepEqual(
  m.composeViewerAbout({ body: { ja: '本文' }, links: [{ label: { ja: 'あ', en: 'A' }, url: ' https://a.example/ ' }, { label: { ja: '題だけ' }, url: '' }] }, 'ja'),
  { body: '本文', links: [{ label: { ja: 'あ', en: 'A' }, url: 'https://a.example/' }] },
);
assert.deepEqual(m.composeViewerAbout({ body: { ja: `![](maplat-asset:${uid})` } }, 'ja'), { body: `![](maplat-asset:${uid})` }, '画像だけの本文も「ある」');
assert.deepEqual(m.composeViewerAbout({ body: { ja: '##', en: 'Hello' } }, 'ja'), { body: { ja: '##', en: 'Hello' } }, '既定でない言語にだけ中身があっても落とさない');
assert.equal(m.composeViewerAbout({ body: { ja: '##', en: '- ' } }, 'ja'), undefined);
console.log('ok (b): 書き出しの形');

// (c)
assert.deepEqual(m.renderAboutPageParts({ appName: '題', description: '紹介だけ', lang: 'ja' }), { head: '', body: '' });
const app = {
  appName: { ja: '見本<町>', en: 'Sample' }, description: '短い紹介', lang: 'ja',
  about: { body: '## 見出し\n\n![絵](imgs/a.png)<script>alert(1)</script>\n    var option = {\n    };\n<link rel="canonical" href="https://evil.example/">', links: [{ label: '問い合わせ', url: 'mailto:a@example.com' }] },
};
const parts = m.renderAboutPageParts(app);
assert.match(parts.body, /<section id="maplat-about" lang="ja">/);
for (const text of ['<h1 class="about-title">見本&lt;町&gt;</h1>', '短い紹介', '<h2>見出し</h2>', '<img src="imgs/a.png"', '<a href="mailto:a@example.com">問い合わせ</a>', '&lt;script&gt;'])
  assert.ok(parts.body.includes(text), text);
assert.equal(parts.body.includes('<script'), false);
console.log('ok (c): index.html の字');

// (d)
const flags = m.composeViewerOptionFlags({ overlay: true, enableShare: true }, true);
const html = `<head>\n${parts.head}</head>\n<body>\n${parts.body}\n<script>\n${m.renderViewerOptionAssignment({ appid: 'x', ...flags })}\n</script>\n</body>`;
assert.deepEqual(m.readViewerSettingsFromIndexHtml(html), {
  flags: { overlay: true, enableHideMarker: false, enableMarkerList: false, enableBorder: false, enableCache: false, stateUrl: false, enableShare: true }, siteUrl: '',
});
for (const [real, text, want] of [['5.6.2', 'maplibre-gl@6.0', undefined], ['6.16.0', 'maplibre-gl@5.0', 6], ['5.6.2', '[a](https://cdn.jsdelivr.net/npm/maplibre-gl@6.16.0/dist/maplibre-gl.mjs)', undefined], ['6.16.0', '[a](https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.2/dist/maplibre-gl.js)', 6], [null, '"https://cdn.example/npm/maplibre-gl@6.0/x"', undefined]]) {
  const about = m.renderAboutPageParts({ ...app, description: text, about: { body: text } });
  const tag = real ? `<script src="https://cdn.jsdelivr.net/npm/maplibre-gl@${real}/dist/maplibre-gl.js"></script>` : '';
  assert.equal(m.readViewerSettingsFromIndexHtml(html.replace(parts.body, about.body + tag)).maplibreMajorVersion, want, text);
}
console.log('ok (d): Viewer の設定の読み戻し');

// (e)
const parsed = m.parseAppZipJson({ appName: '題', lang: 'ja', sources: ['osm'], about: { body: { ja: '![a](imgs/a.png) ![b](imgs/none.png)', en: '![a](imgs/a.png)' }, links: app.about.links } }, 'x');
assert.deepEqual(m.collectAboutPackagedImages(parsed.about), ['imgs/a.png', 'imgs/none.png']);
const doc = m.composeImportedAppDocument({ parsed, slug: 'x', resolved: [null], pois: [], pwaManifest: false, aboutImages: new Map([['imgs/a.png', uid]]) });
assert.deepEqual(doc.about, {
  body: { ja: `![a](maplat-asset:${uid}) ![b](imgs/none.png)`, en: `![a](maplat-asset:${uid})` },
  links: [{ label: { ja: '問い合わせ' }, url: 'mailto:a@example.com' }],
});
const mixed = m.readAppAbout({ body: '![城](imgs/a.png) と imgs/a.png\n[資料](https://example.org/imgs/a.png)' }, 'ja');
assert.deepEqual(m.restoreAboutImages(mixed, new Map([['imgs/a.png', uid]])).body, { ja: `![城](maplat-asset:${uid}) と imgs/a.png\n[資料](https://example.org/imgs/a.png)` }, '画像の行き先だけを戻す');
assert.deepEqual(m.collectAboutAssetUids(`![a](maplat-asset:${uid.toUpperCase()}) [b](maplat-asset:${uid}x) maplat-asset:22222222-2222-4333-8444-555555555555`), [uid]);
console.log('ok (e): 取り込み');
