// 読み込み経路（store2HistMap）での対応点・必須エッジの検査（MaplatEditor#375）。
//   1. compiled を使う層は、raw の対応点・必須エッジを三角網へ渡さないので確かめない
//      （この PR より前に取り込まれた、compiled と文字列座標の raw を併せ持つ地図が開ける）
//   2. compiled が無く対応点・必須エッジから計算する層は確かめる。合わない物があっても
//      読み込みは止めず、その層の計算だけを止める（tins の 'invalidInput' の印）
//   3. 止まった層では、GCP タブのエラーバナーと同じ作り方で、どの層のどの対応点かを
//      言う具体的な文（利用者の言葉）が出る
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import Tin from '@maplat/tin';

const { store2HistMap } = await import('../electron/utils/store_handler.ts');
const {
  validateTinInputs, tinInputIssueMessage, tinInputLayerLabel,
} = await import('../src/utils/tinInputValidation.ts');

const ja = JSON.parse(await readFile(new URL('../public/locales/ja/translation.json', import.meta.url), 'utf8'));

/** i18next の {{…}} の補間だけを再現して、画面に出る文そのものを確かめる */
function localize(key, params) {
  const template = key.split('.').reduce((node, part) => (node == null ? node : node[part]), ja);
  assert.equal(typeof template, 'string', `ja locale に ${key} があること`);
  return template.replace(/\{\{(\w+)\}\}/g, (_, name) => String(params[name] ?? ''));
}

/** GCP タブのエラーバナー（invalidInput）と同じ作り方で、読み込んだ層の合わない点を文にする */
function bannerTextOf(ret, layerIndex) {
  const layer = layerIndex === 0 ? ret : ret.sub_maps[layerIndex - 1];
  const issues = validateTinInputs([{ layerIndex, gcps: layer.gcps, edges: layer.edges }]);
  const message = tinInputIssueMessage(issues[0], tinInputLayerLabel((key) => localize(key, {}), layerIndex));
  return localize(message.key, message.params);
}

/** 試験用の compiled（真の Tin から書き出したもの） */
async function compiledTin() {
  const exterior = { xScale: 2, xSkew: 0, xOrigin: 1000, ySkew: 0, yScale: -2, yOrigin: 2000 };
  const inCrs = ([x, y]) => [exterior.xOrigin + 2 * (x - 0.5), exterior.yOrigin - 2 * (y - 0.5)];
  const tin = new Tin({
    useV2Algorithm: false, yaxisMode: 'follow', strictMode: 'loose', vertexMode: 'plain', wh: [100, 80],
  });
  tin.setPoints([[20, 20], [75, 25], [25, 55], [78, 60]].map((xy) => [xy, inCrs(xy)]));
  await tin.updateTinAsync();
  return JSON.parse(JSON.stringify(tin.getCompiled()));
}

// 1 番目の対応点の紙の面の x が文字列（有限の数の組でない）
const badGcps = [
  [['12.5', 0], [135.0, 35.0]],
  [[100, 0], [135.1, 35.0]],
  [[0, 100], [135.0, 35.1]],
];
const goodGcps = [
  [[0, 0], [135.0, 35.0]],
  [[100, 0], [135.1, 35.0]],
  [[0, 100], [135.0, 35.1]],
  [[100, 100], [135.1, 35.1]],
];
const json = (doc) => JSON.parse(JSON.stringify(doc));
const map = (layer, subMaps = []) => ({
  title: 'load試験', attr: '試験', lang: 'ja', ...layer, sub_maps: subMaps,
});

test('compiled を使う層は raw の対応点が文字列座標でも開ける（byCompiled=true）', async () => {
  const compiled = await compiledTin();
  // raw の対応点は合わないが、層は compiled を使う
  assert.ok(validateTinInputs([{ layerIndex: 0, gcps: badGcps, edges: [] }]).length > 0, 'raw は検査に当たる形');
  const doc = map({ width: 100, height: 80, gcps: badGcps, edges: [], compiled });
  const [ret, tins] = await store2HistMap(json(doc), true);
  assert.deepEqual(tins[0], compiled, 'tins は compiled を渡す');
  assert.deepEqual(ret.gcps, compiled.points, 'gcps は compiled の対応点に置き換わる');
  assert.notDeepEqual(ret.gcps, badGcps, 'raw の文字列座標は残らない');
});

test('compiled を使う層は byCompiled=false（Transform 経由）でも確かめない', async () => {
  const compiled = await compiledTin();
  const doc = map({ width: 100, height: 80, gcps: badGcps, edges: [], compiled });
  const [ret, tins] = await store2HistMap(json(doc), false);
  assert.equal(typeof tins[0], 'object', 'tins は Transform（compiled 由来）');
  assert.deepEqual(ret.gcps, compiled.points);
});

test('compiled が無く合わない地図は、開けるまま計算だけを止める', async () => {
  const doc = map({ width: 100, height: 80, gcps: badGcps, edges: [] });
  const [ret, tins] = await store2HistMap(json(doc), true);
  assert.deepEqual(ret.gcps, badGcps, '利用者が直せるよう、読み込んだ対応点はそのまま開く');
  assert.equal(tins[0], 'invalidInput', 'この層の三角網の計算だけを止める');
});

test('止まった層では、どの対応点が合わないかを具体的な文で出す', async () => {
  const doc = map({ width: 100, height: 80, gcps: badGcps, edges: [] });
  const [ret, tins] = await store2HistMap(json(doc), true);
  assert.equal(tins[0], 'invalidInput');
  // GCP タブのエラーバナーと同じ作り方の文（利用者の言葉）
  assert.equal(bannerTextOf(ret, 0), 'メインレイヤの対応点 1 が正しくありません。');
});

test('副層の合わない物は副層の番号で具体的な文を出す', async () => {
  const sub = {
    importance: 1, priority: 1, gcps: badGcps, edges: [],
    bounds: [[10, 10], [90, 10], [90, 70], [10, 70]],
  };
  const doc = map({ width: 100, height: 80, gcps: goodGcps, edges: [] }, [sub]);
  const [ret, tins] = await store2HistMap(json(doc), true);
  assert.notEqual(tins[0], 'invalidInput', '主図の計算は通る');
  assert.equal(tins[1], 'invalidInput', '副層の計算だけを止める');
  assert.equal(bannerTextOf(ret, 1), 'サブレイヤ1の対応点 1 が正しくありません。');
});

test('対応点が合う層は従来どおり計算の印を返す（invalidInput ではない）', async () => {
  const doc = map({ width: 100, height: 80, gcps: goodGcps, edges: [] });
  const [ret, tins] = await store2HistMap(json(doc), true);
  assert.equal(tins[0], 'compiledRequired', 'compiled の無い層の従来の印');
  assert.deepEqual(ret.gcps, goodGcps);
  const few = map({ width: 100, height: 80, gcps: goodGcps.slice(0, 2), edges: [] });
  assert.equal((await store2HistMap(json(few), true))[1][0], 'tooLessGcps');
});
