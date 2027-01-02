// 参考情報（地図の編集の地理の面に重ねる、読むだけのデータ）の計算と取得。
//   - タイルの切り出し: 余白を落とす・切り口に印・タイルの縁に沿う辺を捨てる
//   - OSM の答え・GeoJSON・対応点の変換（元の座標のまま・元の番号と名前を残す）
//   - 取得の守り: 知らない提供元・広すぎる範囲・混雑・取り消し
//   - 吸着: 点 → 頂点 → 線の順・切り口には吸着しない・同じ座標系なら元とまったく同じ値
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
await mkdir(path.join(projectRoot, '.tmp-smoke'), { recursive: true });
const workDir = await makeSmokeScratch('reference-data-');
const from = (file) => JSON.stringify(path.join(projectRoot, file));
await writeFile(path.join(workDir, 'entry.ts'), [
  `export * from ${from('src/utils/referenceData.ts')};`,
  `export * from ${from('src/utils/referenceSnap.ts')};`,
  `export * from ${from('src/utils/crsProjection.ts')};`,
  `export * from ${from('electron/services/referenceVector/index.ts')};`,
  `export * from ${from('electron/services/referenceVector/osm.ts')};`,
  `export * from ${from('electron/services/referenceVector/tileClip.ts')};`,
  `export { installFetchTransport } from ${from('electron/services/fetchTransport.ts')};`,
].join('\n'));
await build({
  root: projectRoot, configFile: false, logLevel: 'error',
  build: { ssr: path.join(workDir, 'entry.ts'), outDir: path.join(workDir, 'dist'), emptyOutDir: true, rollupOptions: { output: { entryFileNames: 'm.mjs' } } },
  ssr: { noExternal: true, external: ['@maplat/transform', 'geographiclib-geodesic'] },
});
const m = await import(pathToFileURL(path.join(workDir, 'dist/m.mjs')).href);

// ---- タイルの切り出し ----
{
  // 右へ抜ける線: 中の点はそのまま、縁で切った端に印
  assert.deepEqual(m.clipPath([[10, 10], [50, 10], [120, 10]], 100, false), [{ points: [[10, 10], [50, 10], [100, 10]], cut: 2 }]);
  // 余白から入って余白へ出る線
  assert.deepEqual(m.clipPath([[-10, 50], [110, 50]], 100, false), [{ points: [[0, 50], [100, 50]], cut: 3 }]);
  // 余白だけの線は捨てる。出て戻る線は 2 本になる
  assert.deepEqual(m.clipPath([[-10, 5], [-5, 90]], 100, false), []);
  assert.deepEqual(m.clipPath([[90, 10], [110, 10], [110, 20], [90, 20]], 100, false).map(({ cut }) => cut), [2, 1]);
  // 中で終わる線の端は本物
  assert.deepEqual(m.clipPath([[10, 10], [20, 20]], 100, false), [{ points: [[10, 10], [20, 20]], cut: 0 }]);
  // タイルからはみ出す面: 余白の辺も、ちょうど縁の上の辺も残さず、中の輪郭が 1 本につながる
  for (const edge of [110, 100]) {
    const pieces = m.clipPath([[50, 20], [edge, 20], [edge, 60], [50, 60], [50, 20]], 100, true);
    assert.equal(pieces.length, 1, `縁 ${edge}`);
    assert.deepEqual(pieces[0], { points: [[100, 60], [50, 60], [50, 20], [100, 20]], cut: 3 });
  }
  const tile = { z: 1, x: 1, y: 0 };
  const [inside] = m.tileGeometryToFeatures('Polygon', [[[10, 10], [20, 10], [20, 20], [10, 10]]], 4096, tile, { category: 'building' });
  assert.equal(inside.geometry.type, 'Polygon');
  assert.deepEqual(m.tileGeometryToFeatures('Point', [-3, 5], 4096, tile, {}), []);
  const [west, north] = m.tileToLonLat({ z: 0, x: 0, y: 0 }, 4096, [0, 0]);
  assert.ok(Math.abs(west + 180) < 1e-9 && Math.abs(north - 85.0511287798) < 1e-9);
  assert.deepEqual(m.tilesOfBbox([139.53, 36.24, 139.54, 36.25], 16).length > 0, true);
}

// ---- OSM の答え ----
{
  const query = m.overpassQuery(['road', 'building'], [139.5, 36.2, 139.6, 36.3]);
  assert.match(query, /\[bbox:36\.2,139\.5,36\.3,139\.6\]/);
  assert.match(query, /way\["highway"\];/);
  const point = (lon, lat) => ({ lon, lat });
  const answer = { elements: [
    { type: 'way', id: 1, nodes: [11, 12], geometry: [point(139.5331324, 36.2454803), point(139.5336669, 36.2454312)], tags: { highway: 'footway', bridge: 'yes', name: '堀の橋' } },
    { type: 'way', id: 2, nodes: [1, 2, 3, 1], geometry: [point(1, 1), point(2, 1), point(2, 2), point(1, 1)], tags: { building: 'yes' } },
    { type: 'node', id: 3 },
  ] };
  const [bridge, house, ...rest] = m.overpassFeatures(answer, ['road', 'building']);
  assert.equal(rest.length, 0);
  assert.deepEqual(bridge.properties, { source: 'osm', sourceId: 'way/1', category: 'road', nodes: [11, 12], class: 'footway', label: '堀の橋', bridge: true });
  assert.deepEqual(bridge.geometry.coordinates[0], [139.5331324, 36.2454803], '座標を丸めない');
  assert.equal(house.geometry.type, 'Polygon');
  assert.equal(m.overpassFeatures({}, ['road']), null);
  assert.equal(m.overpassFeatures({ elements: [], remark: 'runtime error: Query timed out' }, ['road']), 'busy');
}

// ---- 取得の守り ----
{
  const bbox = [139.53, 36.24, 139.54, 36.25];
  const go = (input, signal = new AbortController().signal) => m.loadReferenceVector(input, signal);
  const asked = [];
  let reply = () => new Response('{"elements":[]}');
  m.installFetchTransport(async (url, init) => { asked.push(url); return reply(url, init); });
  assert.deepEqual(await go({ provider: 'https://evil.example/', categories: ['road'], bbox }), { ok: false, code: 'invalid-request' });
  assert.deepEqual(await go({ provider: 'osm', categories: ['nothing'], bbox }), { ok: false, code: 'invalid-request' });
  assert.deepEqual(await go({ provider: 'osm', categories: ['road'], bbox: [139, 36, 140, 37] }), { ok: false, code: 'too-wide' });
  assert.equal(asked.length, 0, '断る頼みでは、外へ取りに行かない');
  const empty = await go({ provider: 'osm', categories: ['road'], bbox });
  assert.equal(empty.ok, true);
  assert.ok(asked.every((url) => url.startsWith('https://overpass.private.coffee/')), '編集者向けの公開サーバー（overpass-api.de）は使わない');
  reply = () => new Response('x', { status: 500 });
  assert.deepEqual(await go({ provider: 'gsi', categories: ['road'], bbox }), { ok: false, code: 'http-status' });
  reply = () => new Response('', { status: 404 });
  assert.equal((await go({ provider: 'gsi', categories: ['road'], bbox })).collection.features.length, 0, 'タイルの無い所は空');
  const stop = new AbortController();
  reply = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const waiting = go({ provider: 'gsi', categories: ['road'], bbox }, stop.signal);
  setTimeout(() => stop.abort(), 50);
  assert.deepEqual(await waiting, { ok: false, code: 'canceled' });
  m.installFetchTransport(null);
}

// ---- 変換と吸着 ----
{
  const wgs = { epsg: 4326 };
  const native = [139.53884901234567, 36.24561234567891];
  const features = m.gcpReferenceFeatures([{ gcps: [[[0, 0], native], [[1, 1], [native[0] + 0.01, native[1]]]], edges: [[[], [[native[0] + 0.005, native[1] + 0.002]], [0, 1]]], crs: wgs, labelPrefix: '2-' }]);
  assert.deepEqual(features.map(({ geometry, label }) => [geometry.type, label]), [['LineString', undefined], ['Point', '2-1'], ['Point', '2-2']]);
  assert.equal(features[0].geometry.coordinates.length, 3, '折れ点を含む');
  const candidates = (list) => list.map((feature) => ({ feature, referenceId: 'r', paths: m.nativePaths(feature).map((path) => path.map((point) => m.crsToMercator(point, feature.crs))) }));
  const near = ([x, y], dx, dy) => [x + dx, y + dy];
  const target = m.crsToMercator(native, wgs);
  const snap = m.snapToReference(near(target, 5, 5), candidates(features), 1);
  assert.deepEqual(snap.coordinate, target);
  assert.deepEqual(m.referencePointInCrs(snap.vertex.native, snap.vertex.crs, { epsg: 4326 }), native, '同じ座標系なら元とまったく同じ値');
  assert.deepEqual(m.referencePointInCrs(snap.vertex.native, snap.vertex.crs, undefined), target);
  assert.equal(m.snapToReference(near(target, 30, 30), candidates([features[1]]), 1), null, '遠ければ吸着しない');
  assert.ok(m.snapToReference(near(target, 30, 30), candidates([features[1]]), 4), '近さは画面の px で測る');
  assert.equal(m.snapToReference(target, candidates([features[1]]), 1, () => true), null, '断られた位置へは吸着しない');

  const plain = (geometry, extra) => ({ geometry, ...extra });
  const line = plain({ type: 'LineString', coordinates: [[0, 0], [100, 0]] });
  const at = (position, list) => m.snapToReference(position, candidates(list), 1);
  assert.deepEqual(at([50, 5], [line]), { coordinate: [50, 0], referenceId: 'r' }, '線の途中');
  assert.deepEqual(at([3, 3], [line]).coordinate, [0, 0], '端の頂点を優先');
  assert.deepEqual(at([11, 1], [line]).coordinate, [11, 0], '線のすぐ上なら、遠い頂点へ引き戻さない');
  assert.deepEqual(at([3, 1], [line, plain({ type: 'Point', coordinates: [9, 1] })]).coordinate, [9, 1], '点の参考情報が先');
  const cut = plain(line.geometry, { cut: 1 });
  assert.equal(at([3, 3], [cut]).vertex, undefined, '切り口は頂点ではない');
  assert.ok(at([98, 2], [cut]).vertex, '切っていない端は頂点');

  const read = m.geoJsonReferenceFeatures({ type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { name: { ja: '城', en: 'Castle' } }, geometry: { type: 'Point', coordinates: [139.5, 36.2] } },
    { type: 'Feature', properties: null, geometry: { type: 'MultiLineString', coordinates: [[[1, 1], [2, 2]], [[3, 3], [4, 4]]] } },
    { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [15551351, 4259837] } },
    { type: 'Feature', properties: {}, geometry: null },
  ] });
  assert.deepEqual(read.map(({ geometry, label }) => [geometry.type, label]), [['Point', '城'], ['LineString', undefined], ['LineString', undefined]]);
  const marked = { type: 'Feature', properties: { cut: 1 }, geometry: { type: 'LineString', coordinates: [[1, 1], [2, 2]] } };
  assert.equal(m.geoJsonReferenceFeatures(marked)[0].cut, undefined, '利用者のデータの cut は切り口の印ではない');
  assert.equal(m.geoJsonReferenceFeatures(marked, 'ja', true)[0].cut, 1);
  assert.equal(m.geoJsonReferenceFeatures({ type: 'Topology' }), null);
  assert.equal(m.sameCrs(undefined, { epsg: 3857 }), true);
  assert.equal(m.sameCrs({ epsg: 6677 }, { epsg: 6678 }), false);
}
console.log('reference-data smoke: OK');
