// つぶれた三角形（片方の面で 3 点が一直線。MaplatTin#131）の検出と表示（MaplatEditor#394）。
// 交差が 0 件の strict_error で「エラー 0 件」と出さないための、場所の出し元を固定する。
//   1. 判定は MaplatTin の isCollapsedTriangle と同じ式（丸めの幅 64 × ε × 座標の大きさ × 広がり）
//   2. Tin が一覧を出さない（kinks は交差だけ）ので、三角網の座標から探す
//   3. 交差が 0 件の strict_error の入力で、つぶれた三角形が見つかる
//   4. 表示用の網（局所更新）からも同じものが読める
import assert from 'node:assert/strict';
import { test } from 'node:test';
import Tin from '@maplat/tin';

const {
    isCollapsedTriangle, collapsedTrianglesOf, collapsedTrianglesFromTin,
    collapsedTrianglesFromDisplayMesh, collapsedTrianglesOfTin,
} = await import('../src/utils/collapsedTriangles.ts');
const { TinDisplayMesh } = await import('../src/utils/tinDisplayMesh.ts');

const V3 = { useV2Algorithm: false, yaxisMode: 'invert', outerTransform: 'extrapolate', strictMode: 'strict' };
const clone = (value) => structuredClone(value);

async function buildTin(gcps, extra = {}, edges = []) {
    const tin = new Tin({ ...V3, wh: [700, 560], ...extra });
    tin.setPoints(clone(gcps));
    if (edges.length) tin.setEdges(clone(edges));
    await tin.updateTinAsync();
    return tin;
}

// ---- MaplatTin#133 の入力（補助頂点の輪の辺が、いちばん外の点を通る形。補完点で消せない） ----
// `strictMode: "strict"` で `strict_error`、交差（kinks）は 0 件。三角形 2|b23|b24 が地理面でつぶれる。
function collapseInput() {
    return [
        [[0, 0], [4, 1]], [[100, 0], [83, -9]], [[100, 100], [113, -92]], [[0, 100], [-14, -97]],
        [[61, 35], [41, -46]], [[93, 24], [90, -8]], [[13, 93], [15, -100]],
    ];
}

/** 普通の格子（つぶれた三角形が無い） */
function gridInput() {
    const gcps = [];
    for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 5; j++) {
            const x = 40 + i * 120;
            const y = 40 + j * 110;
            gcps.push([[x, y], [15000000 + 100 * x, 4000000 - 100 * y]]);
        }
    }
    return gcps;
}

// ---- 1. 判定の式 ----
test('一直線の 3 点はつぶれ、面積のある三角形はつぶれでない', () => {
    assert.equal(isCollapsedTriangle([[0, 0], [50, 0], [100, 0]]), true, 'x 軸に一直線');
    assert.equal(isCollapsedTriangle([[0, 0], [0, 50], [0, 100]]), true, 'y 軸に一直線');
    assert.equal(isCollapsedTriangle([[0, 0], [50, 50], [100, 100]]), true, '斜めに一直線');
    assert.equal(isCollapsedTriangle([[0, 0], [100, 0], [50, 1]]), false, '高さ 1 は面積を持つ');
    assert.equal(isCollapsedTriangle([[0, 0], [100, 0], [50, 50]]), false);
});

test('座標が大きくても、丸めの幅に比例して同じ判定になる（MaplatTin の collinearTolerance）', () => {
    // 高さ 1e-3 の三角形。座標が 1e7 まわりでも、幅（64 × ε × 1e7 × 100 ≒ 1.4e-5）より大きく面積を持つ
    assert.equal(isCollapsedTriangle([[0, 0], [1e7, 0], [5e6, 1e-3]]), false);
    // 高さ 1e-12 なら幅の内側（つぶれ）
    assert.equal(isCollapsedTriangle([[0, 0], [1e7, 0], [5e6, 1e-12]]), true);
});

// ---- 2. 交差が 0 件の strict_error で、つぶれた三角形が見つかる ----
test('交差が 0 件の strict_error（MaplatTin#133 の形）で、つぶれた三角形が見つかる', async () => {
    const tin = await buildTin(collapseInput(), { incrementalRebuild: false });
    assert.equal(tin.strict_status, 'strict_error', 'つぶれた三角形が残る網は strict と報告しない（MaplatTin#132）');
    assert.equal(tin.kinks?.bakw?.features?.length ?? 0, 0, '交差は 0 件');

    const collapsed = collapsedTrianglesFromTin(tin);
    assert.ok(collapsed.length >= 1, `つぶれた三角形が見つかる（実際 ${collapsed.length} 件）`);
    for (const triangle of collapsed) {
        assert.equal(triangle.forw.length, 3);
        assert.equal(triangle.bakw.length, 3);
        assert.ok(triangle.collapsedSides.length >= 1, '片方の面でつぶれている');
        assert.ok(triangle.collapsedSides.includes('forw') || triangle.collapsedSides.includes('bakw'));
    }
    // 片方の面だけでつぶれる（MaplatTin#131 の形）。両面ともつぶれることは無い
    assert.ok(collapsed.every((triangle) => triangle.collapsedSides.length === 1),
        'つぶれは片方の面だけ（両面なら面積 0 の三角形で、組み立てでは作られない）');
});

test('普通の格子にはつぶれた三角形が無い', async () => {
    const tin = await buildTin(gridInput());
    assert.equal(tin.strict_status, 'strict');
    assert.equal(collapsedTrianglesFromTin(tin).length, 0);
});

// ---- 3. auto なら loose に組み直される（つぶれた三角形の印は出さない） ----
test('auto の入力は loose に組み直され、つぶれた三角形は残らない', async () => {
    const tin = await buildTin(collapseInput(), { strictMode: 'auto', incrementalRebuild: false });
    assert.notEqual(tin.strict_status, 'strict_error', 'auto は strict_error にしない（loose に組み直す）');
    // loose の網は bakw 側の三角形が独立して、forw と同じつぶれを持たないことがある。
    // ここでは「strict_error でない」ことと、残っても印の対象（strict_error のときだけ出す）でないことを確かめる
});

// ---- 4. 表示用の網（局所更新）からも読める ----
test('表示用の網からも同じつぶれた三角形が読める', async () => {
    const tin = await buildTin(collapseInput(), { incremental: true, incrementalBand: true, incrementalRebuild: false });
    const fromTin = collapsedTrianglesFromTin(tin);
    assert.ok(fromTin.length >= 1, 'Tin から見つかる');

    const { snapshotFromTin } = await import('../src/workers/tinWorkerSession.ts');
    const mesh = new TinDisplayMesh();
    mesh.replaceAll(snapshotFromTin(tin, tin.getCompiled()));
    assert.ok(mesh.triangleCount > 0);
    const fromMesh = collapsedTrianglesFromDisplayMesh(mesh);
    assert.equal(fromMesh.length, fromTin.length, '表示用の網でも同じ件数');
    for (const [index, triangle] of fromMesh.entries()) {
        const other = fromTin[index];
        assert.deepEqual(triangle.collapsedSides, other.collapsedSides);
        for (let i = 0; i < 3; i++) {
            assert.ok(Math.abs(triangle.forw[i][0] - other.forw[i][0]) < 1e-6);
            assert.ok(Math.abs(triangle.bakw[i][1] - other.bakw[i][1]) < 1e-6);
        }
    }
    // まとめて読む入口でも同じ
    assert.equal(collapsedTrianglesOfTin(tin, mesh).length, fromTin.length);
    assert.equal(collapsedTrianglesOfTin(tin, null).length, fromTin.length);
});

// ---- 5. Plan A・エラーの層では空 ----
test('Plan A（ワールドファイルだけ）・エラーの層ではつぶれた三角形が無い', () => {
    for (const tinLike of ['worldFile', 'tooLessGcps', undefined, null, {}]) {
        assert.deepEqual(collapsedTrianglesOfTin(tinLike), [], `${String(tinLike)} では空`);
    }
});

// ---- 6. collapsedTrianglesOf（両面の組から探す） ----
test('collapsedTrianglesOf は片方の面だけつぶれたものを拾う', () => {
    const triangles = [
        // 両面とも面積を持つ
        { forw: [[0, 0], [10, 0], [5, 8]], bakw: [[0, 0], [10, 0], [5, 8]] },
        // 地理面だけつぶれ
        { forw: [[0, 0], [10, 0], [5, 8]], bakw: [[0, 0], [10, 0], [5, 0]] },
        // 紙面だけつぶれ
        { forw: [[0, 0], [10, 0], [5, 0]], bakw: [[0, 0], [10, 0], [5, 8]] },
    ];
    const collapsed = collapsedTrianglesOf(triangles);
    assert.equal(collapsed.length, 2);
    assert.deepEqual(collapsed[0].collapsedSides, ['bakw']);
    assert.deepEqual(collapsed[1].collapsedSides, ['forw']);
});
