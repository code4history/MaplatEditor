// 補完点で代わりがきく、手で打った対応点の検査（MaplatEditor#322・MaplatTin#89 設計 §6.2）。
// 画面を開かずに確かめられることを固定する。
//   1. 候補は紙の面の凸包の頂点だけ。対応線の端点は候補にしない
//   2. 食い込みは、補助頂点を含む三角形が対応点の凸包に入る面積の割合
//   3. 補完点を格上げした対応点は、外すと同じ辺に補完点が戻るので「代わりがきく」に挙がる
//   4. 検査は文書（gcps・edges）を変えない
import assert from 'node:assert/strict';
import { test } from 'node:test';
import Tin from '@maplat/tin';

const {
    convexHullIndices, intrusionFraction, replaceableCandidates, withoutGcp, judgeReplaceable, findReplaceableGcps,
} = await import('../src/utils/replaceableGcps.ts');
const { supplementPointsFromCompiled, supplementPointToGcp } = await import('../src/utils/supplementPoints.ts');

const supplementTin = typeof Tin.prototype.applyEdits === 'function';
// 補完点（MaplatTin#89）は未公開の Tin にだけある。公開済みの Tin では、補完点が出る試験を飛ばす
const itest = (name, fn) => test(name, { skip: supplementTin ? false : '@maplat/tin に補完点（applyEdits）が無い' }, fn);

const V3 = { useV2Algorithm: false, yaxisMode: 'invert', outerTransform: 'extrapolate', strictMode: 'strict' };
const clone = (value) => globalThis.structuredClone(value);

function lcg(seed) {
    let state = seed;
    return () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}
function gridGcps(seed, cols = 7, rows = 6) {
    const rnd = lcg(seed);
    const gcps = [];
    for (let i = 0; i < cols; i++) {
        for (let j = 0; j < rows; j++) {
            const x = 40 + i * 90 + (rnd() - 0.5) * 40;
            const y = 40 + j * 85 + (rnd() - 0.5) * 40;
            gcps.push([[x, y], [15000000 + 100 * x + (rnd() - 0.5) * 30, 4000000 - 100 * y + (rnd() - 0.5) * 30]]);
        }
    }
    return gcps;
}
/** supplement-points-smoke.mjs と同じ、凸包の辺 1 本に補完点が付く入力 */
function supplementInput() {
    const gcps = gridGcps(7);
    const [x, y] = gcps[0][1];
    gcps[0] = [[...gcps[0][0]], [x, y - 2000]];
    return gcps;
}

async function rebuildCompiled(gcps, edges = []) {
    const tin = new Tin({ ...V3, wh: [700, 560] });
    tin.setPoints(clone(gcps));
    if (edges.length) tin.setEdges(clone(edges));
    await tin.updateTinAsync();
    return tin.getCompiled();
}

test('凸包の頂点（同一直線上の点は頂点にしない）', () => {
    const points = [[0, 0], [10, 0], [5, 0], [10, 10], [0, 10], [5, 5]];
    assert.deepEqual(new Set(convexHullIndices(points)), new Set([0, 1, 3, 4]));
});

test('候補は凸包の頂点だけで、対応線の端点を除く', () => {
    const gcps = [[[0, 0], [0, 0]], [[10, 0], [1, 0]], [[10, 10], [1, 1]], [[0, 10], [0, 1]], [[5, 5], [0.5, 0.5]]];
    assert.deepEqual(replaceableCandidates(gcps).map((c) => c.gcpIndex).sort(), [0, 1, 2, 3]);
    const edges = [[[], [], [0, 4]]];
    assert.deepEqual(replaceableCandidates(gcps, edges).map((c) => c.gcpIndex).sort(), [1, 2, 3]);
    // 凸包が 3 点なら、1 点外すと三角網にならないので候補なし
    assert.deepEqual(replaceableCandidates(gcps.slice(0, 3)), []);
});

test('1 点外すと、対応線の端点の番号を詰める', () => {
    const gcps = [[[0, 0], [0, 0]], [[1, 0], [1, 0]], [[2, 0], [2, 0]], [[3, 0], [3, 0]]];
    const edges = [[[], [], [2, 3]]];
    const out = withoutGcp(gcps, edges, 1);
    assert.equal(out.gcps.length, 3);
    assert.deepEqual(out.edges[0][2], [1, 2]);
    assert.deepEqual(edges[0][2], [2, 3], '元の入力は変えない');
});

test('食い込みは補助頂点を含む三角形が対応点の凸包に入る割合', () => {
    // 対応点の正方形 0..10。補助頂点 b0 が内側 (5,5) に入り、三角形 0-1-b0 が面積 25 だけ食い込む
    const compiled = {
        points: [[[0, 0], [0, 0]], [[10, 0], [0, 0]], [[10, 10], [0, 0]], [[0, 10], [0, 0]]],
        vertices_points: [[[5, 5], [0, 0]]],
        tins_points: [[[0, 1, 'b0'], [2, 3, 0]]],
    };
    assert.ok(Math.abs(intrusionFraction(compiled) - 0.25) < 1e-12);
    // 補助頂点が外にあれば食い込みは 0（凸包の外の部分は数えない）
    compiled.vertices_points = [[[5, -5], [0, 0]]];
    assert.equal(intrusionFraction(compiled), 0);
});

test('計算し直しに失敗・strict が変わる・補完点が別の辺なら、代わりはきかない', () => {
    const gcps = [[[0, 0], [0, 0]], [[10, 0], [0, 0]], [[10, 10], [0, 0]], [[0, 10], [0, 0]], [[5, 5], [0, 0]]];
    const candidate = { gcpIndex: 2, prev: 1, next: 3 };
    const baseline = { strict_status: 'strict', points: gcps, tins_points: [[]] };
    assert.equal(judgeReplaceable(gcps, candidate, baseline, 'strict_error'), null);
    assert.equal(judgeReplaceable(gcps, candidate, baseline, { ...baseline, strict_status: 'loose' }), null);
    const reduced = { strict_status: 'strict', points: gcps.filter((_, i) => i !== 2), tins_points: [[]] };
    // 外した後の番号で 0–1 の辺（元の 0–1）は、2 の両隣 1–3 の弧ではない
    assert.equal(judgeReplaceable(gcps, candidate, baseline, { ...reduced, supplementPairs: [{ node: 0, kind: 'hullEdge', edge: [0, 1] }] }), null);
    // 外した後の 1–2（元の 1–3）に補完点があれば、代わりがきく
    assert.deepEqual(
        judgeReplaceable(gcps, candidate, baseline, { ...reduced, supplementPairs: [{ node: 0, kind: 'hullEdge', edge: [1, 2] }] }),
        { gcpIndex: 2, edge: [1, 3] },
    );
});

itest('補完点を格上げした対応点は、外すと同じ辺に補完点が戻るので「代わりがきく」に挙がる', async () => {
    const gcps = supplementInput();
    const views = supplementPointsFromCompiled(await rebuildCompiled(gcps));
    assert.ok(views.length >= 1, '補完点が付く入力を使う');
    const [paper, geo] = supplementPointToGcp(views[0], 0, 'invert');
    const promoted = [...clone(gcps), [paper, geo]];
    const promotedIndex = promoted.length - 1;

    const baseline = await rebuildCompiled(promoted);
    assert.equal((baseline.supplementPairs ?? []).length, 0, '格上げした辺に補完点は付かない');
    const before = clone(promoted);
    const progress = [];
    const found = await findReplaceableGcps(
        { gcps: promoted, edges: [], baseline },
        (g, e) => rebuildCompiled(g, e),
        { onProgress: (p) => progress.push(p) },
    );
    assert.ok(found, '最後まで走る');
    assert.ok(found.some((item) => item.gcpIndex === promotedIndex), `格上げした対応点 ${promotedIndex} が挙がる: ${JSON.stringify(found)}`);
    assert.deepEqual(promoted, before, '検査は文書を変えない');
    assert.equal(progress.at(-1).done, progress.at(-1).total, '進み具合が最後まで届く');
});

itest('補完点が付かない入力では、何も挙がらない', async () => {
    const gcps = gridGcps(3);
    const baseline = await rebuildCompiled(gcps);
    const found = await findReplaceableGcps({ gcps, edges: [], baseline }, (g, e) => rebuildCompiled(g, e));
    assert.deepEqual(found, []);
});

test('途中で古くなったら、やめて null を返す', async () => {
    const gcps = [[[0, 0], [0, 0]], [[10, 0], [0, 0]], [[10, 10], [0, 0]], [[0, 10], [0, 0]], [[5, 5], [0, 0]]];
    let calls = 0;
    const result = await findReplaceableGcps(
        { gcps, edges: [], baseline: { strict_status: 'strict' } },
        async () => { calls++; return 'x'; },
        { isCurrent: () => calls < 1 },
    );
    assert.equal(result, null);
    assert.equal(calls, 1);
});
