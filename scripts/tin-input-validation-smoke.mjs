// 三角網の計算へ渡す前に対応点・必須エッジの形と数を確かめる検査（MaplatEditor#375）。
// 画面を開かずに、合わない入力の挙動を固定する。
//   1. 対応点の両面の座標は、有限の数の組で、絶対値が上限（@maplat/tin の MAX_ABS_COORDINATE）以内
//   2. 必須エッジの両端は対応点の添字、折れ点の座標は同じ上限の有限の数の組
//   3. 必須エッジ 1 本の片側の折れ点は、上限（@maplat/tin の MAX_EDGE_BENDS）以内
//   4. 合わない物は、どの層のどの対応点・どの必須エッジかが分かる形で返す
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_ABS_COORDINATE, MAX_EDGE_BENDS } from '@maplat/tin';

const {
  validateTinInputs, tinInputIssueMessage, TinInputError, tinInputIssuesFromError,
} = await import('../src/utils/tinInputValidation.ts');

const gcp = (x, y) => [[x, 0], [y, 0]];
const validGcps = [gcp(0, 10), gcp(100, 10), gcp(0, 100), gcp(100, 100)];
const layer = (gcps, edges = []) => ({ layerIndex: 0, gcps, edges });

test('上限の値は @maplat/tin と同じ', () => {
  assert.equal(MAX_ABS_COORDINATE, 1e12);
  assert.equal(MAX_EDGE_BENDS, 500);
});

test('正しい対応点・必須エッジは通る', () => {
  assert.deepEqual(validateTinInputs([layer(validGcps, [
    [[ [1, 1] ], [], [0, 1]],
    [[], [[2, 2], [3, 3]], [2, 3]],
  ])]), []);
});

test('対応点の座標が NaN なら、その対応点が合わない', () => {
  const gcps = [...validGcps];
  gcps[2] = [[NaN, 0], [10, 10]];
  assert.deepEqual(validateTinInputs([layer(gcps)]), [
    { layerIndex: 0, target: 'gcp', index: 2, problem: 'gcp' },
  ]);
});

test('対応点の座標が Infinity なら、その対応点が合わない', () => {
  const gcps = [...validGcps];
  gcps[0] = [[0, Infinity], [1, 1]];
  assert.deepEqual(validateTinInputs([layer(gcps)]), [
    { layerIndex: 0, target: 'gcp', index: 0, problem: 'gcp' },
  ]);
});

test('対応点の座標が文字列なら、その対応点が合わない', () => {
  const gcps = [...validGcps];
  gcps[1] = [['12.5', 0], [1, 1]];
  assert.deepEqual(validateTinInputs([layer(gcps)]), [
    { layerIndex: 0, target: 'gcp', index: 1, problem: 'gcp' },
  ]);
});

test('対応点の座標が絶対値の上限を超えたら合わない。上限ちょうどは通る', () => {
  const over = [...validGcps];
  over[3] = [[MAX_ABS_COORDINATE + 1, 0], [1, 1]];
  assert.deepEqual(validateTinInputs([layer(over)]), [
    { layerIndex: 0, target: 'gcp', index: 3, problem: 'gcp' },
  ]);
  const atLimit = [...validGcps];
  atLimit[3] = [[-MAX_ABS_COORDINATE, MAX_ABS_COORDINATE], [1, 1]];
  assert.deepEqual(validateTinInputs([layer(atLimit)]), []);
});

test('対応点が組でない（片側だけ・対応点そのものが数）なら合わない', () => {
  assert.deepEqual(validateTinInputs([layer([[0, 0], validGcps[1], validGcps[2]])]), [
    { layerIndex: 0, target: 'gcp', index: 0, problem: 'gcp' },
  ]);
  assert.deepEqual(validateTinInputs([layer([123, ...validGcps.slice(1)])]), [
    { layerIndex: 0, target: 'gcp', index: 0, problem: 'gcp' },
  ]);
});

test('必須エッジの両端が対応点の添字の範囲外なら合わない', () => {
  assert.deepEqual(validateTinInputs([layer(validGcps, [[[], [], [0, 99]]])]), [
    { layerIndex: 0, target: 'edge', index: 0, problem: 'edgeEndpoint' },
  ]);
});

test('必須エッジの両端が整数でない・組でないなら合わない', () => {
  assert.deepEqual(validateTinInputs([layer(validGcps, [[[], [], [0.5, 1]]])]), [
    { layerIndex: 0, target: 'edge', index: 0, problem: 'edgeEndpoint' },
  ]);
  assert.deepEqual(validateTinInputs([layer(validGcps, [[[], [], [0]]])]), [
    { layerIndex: 0, target: 'edge', index: 0, problem: 'edgeEndpoint' },
  ]);
  assert.deepEqual(validateTinInputs([layer(validGcps, [[[], [], undefined]])]), [
    { layerIndex: 0, target: 'edge', index: 0, problem: 'edgeEndpoint' },
  ]);
});

test('折れ点の座標が NaN・文字列なら、その折れ点が合わない', () => {
  assert.deepEqual(validateTinInputs([layer(validGcps, [[[ [0, 0], [NaN, 1] ], [], [0, 1]]])]), [
    { layerIndex: 0, target: 'edge', index: 0, problem: 'edgeBend', bendIndex: 1 },
  ]);
  assert.deepEqual(validateTinInputs([layer(validGcps, [[[], [['x', 1]], [0, 1]]])]), [
    { layerIndex: 0, target: 'edge', index: 0, problem: 'edgeBend', bendIndex: 0 },
  ]);
});

test('折れ点の数が上限を超えたら合わない。上限ちょうどは通る', () => {
  const bends = Array.from({ length: MAX_EDGE_BENDS + 1 }, (_, i) => [i, 0]);
  assert.deepEqual(validateTinInputs([layer(validGcps, [[bends, [], [0, 1]]])]), [
    { layerIndex: 0, target: 'edge', index: 0, problem: 'edgeBendCount', count: MAX_EDGE_BENDS + 1 },
  ]);
  const atLimit = Array.from({ length: MAX_EDGE_BENDS }, (_, i) => [i, 0]);
  assert.deepEqual(validateTinInputs([layer(validGcps, [[atLimit, [], [0, 1]]])]), []);
});

test('合わない物はどの層の物かが分かる', () => {
  const bad = [...validGcps];
  bad[1] = [[NaN, 0], [1, 1]];
  const issues = validateTinInputs([
    layer(validGcps),
    { layerIndex: 1, gcps: validGcps, edges: [[[], [], [0, 9]]] },
    { layerIndex: 2, gcps: bad, edges: [] },
  ]);
  assert.deepEqual(issues, [
    { layerIndex: 1, target: 'edge', index: 0, problem: 'edgeEndpoint' },
    { layerIndex: 2, target: 'gcp', index: 1, problem: 'gcp' },
  ]);
});

test('副層（layerIndex 1 以降）の問題は副層の番号で返す', () => {
  const gcps = [...validGcps];
  gcps[0] = [['bad', 0], [1, 1]];
  assert.deepEqual(validateTinInputs([{ layerIndex: 3, gcps, edges: [] }]), [
    { layerIndex: 3, target: 'gcp', index: 0, problem: 'gcp' },
  ]);
});

test('対応点に 3 要素目（層の番号）があっても 2 つの面だけを確かめる', () => {
  const gcps = [[[0, 0], [1, 1], 1], [[1, 1], [2, 2], 1], [[2, 2], [3, 3], 1]];
  assert.deepEqual(validateTinInputs([layer(gcps)]), []);
});

test('旧形の必須エッジ（illstNodes・mercNodes・startEnd）も確かめる', () => {
  const legacyOk = [{ illstNodes: [[1, 1]], mercNodes: [[2, 2]], startEnd: [0, 1] }];
  assert.deepEqual(validateTinInputs([layer(validGcps, legacyOk)]), []);
  const legacyBad = [{ illstNodes: [[1, 1]], mercNodes: [[NaN, 2]], startEnd: [0, 1] }];
  assert.deepEqual(validateTinInputs([layer(validGcps, legacyBad)]), [
    { layerIndex: 0, target: 'edge', index: 0, problem: 'edgeBend', bendIndex: 0 },
  ]);
});

test('ワールドファイルだけの層（tinEnabled:false）は確かめない', () => {
  const gcps = [...validGcps];
  gcps[0] = [[NaN, 0], [1, 1]];
  assert.deepEqual(validateTinInputs([{ layerIndex: 1, gcps, edges: [], tinEnabled: false }]), []);
});

test('対応点・必須エッジが無ければ問題なし。一覧でない形だけは問題', () => {
  assert.deepEqual(validateTinInputs([{ layerIndex: 0, gcps: undefined, edges: undefined }]), []);
  assert.deepEqual(validateTinInputs([{ layerIndex: 0, gcps: null, edges: null }]), []);
  assert.deepEqual(validateTinInputs([layer('garbage')]), [
    { layerIndex: 0, target: 'gcp', index: 0, problem: 'gcp' },
  ]);
  assert.deepEqual(validateTinInputs([layer(validGcps, 'garbage')]), [
    { layerIndex: 0, target: 'edge', index: 0, problem: 'edgeEndpoint' },
  ]);
});

test('複数の合わない物は全部返す', () => {
  const gcps = [[['a', 0], [1, 1]], validGcps[1], [[NaN, 0], [2, 2]]];
  const issues = validateTinInputs([layer(gcps, [[[], [], [0, 7]]])]);
  assert.deepEqual(issues.map((issue) => [issue.target, issue.index, issue.problem]), [
    ['gcp', 0, 'gcp'],
    ['gcp', 2, 'gcp'],
    ['edge', 0, 'edgeEndpoint'],
  ]);
});

test('画面に出す文は、どの層のどの対応点・どの必須エッジかを言う', () => {
  const gcpMsg = tinInputIssueMessage({ layerIndex: 0, target: 'gcp', index: 2, problem: 'gcp' }, 'メインレイヤ');
  assert.equal(gcpMsg.key, 'mapedit.tin_input_gcp');
  assert.deepEqual(gcpMsg.params, { layer: 'メインレイヤ', index: 3 });

  const endpointMsg = tinInputIssueMessage(
    { layerIndex: 1, target: 'edge', index: 4, problem: 'edgeEndpoint' }, 'サブレイヤ1');
  assert.equal(endpointMsg.key, 'mapedit.tin_input_edge_endpoint');
  assert.deepEqual(endpointMsg.params, { layer: 'サブレイヤ1', index: 5 });

  const bendMsg = tinInputIssueMessage(
    { layerIndex: 0, target: 'edge', index: 0, problem: 'edgeBend', bendIndex: 3 }, 'メインレイヤ');
  assert.equal(bendMsg.key, 'mapedit.tin_input_edge_bend');
  assert.deepEqual(bendMsg.params, { layer: 'メインレイヤ', index: 1, bend: 4 });

  const countMsg = tinInputIssueMessage(
    { layerIndex: 2, target: 'edge', index: 1, problem: 'edgeBendCount', count: 501 }, 'サブレイヤ2');
  assert.equal(countMsg.key, 'mapedit.tin_input_edge_bend_count');
  assert.deepEqual(countMsg.params, { layer: 'サブレイヤ2', index: 2, count: 501, limit: MAX_EDGE_BENDS });
});

test('合わない入力の例外は、別の場所でも中身を取り出せる', () => {
  const issues = validateTinInputs([layer([[['x', 0], [1, 1]]])]);
  const error = new TinInputError(issues);
  assert.equal(tinInputIssuesFromError(error)?.length, 1);
  // 別プロセスから届いた同じ文面（メッセージだけが残る）からも取り出せる
  assert.deepEqual(tinInputIssuesFromError(new Error(`wrapper: ${error.message}`)), issues);
  assert.equal(tinInputIssuesFromError(new Error('別の失敗')), null);
});
