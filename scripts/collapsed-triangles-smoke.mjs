// 残ったつぶれた三角形（片方の面で 3 点が一直線。MaplatTin#131）の表示の出し元（MaplatEditor#394）。
// 交差が 0 件の strict_error で「エラー 0 件」と出さないための、理由と場所の読み方を固定する。
//   1. つぶれているかの判定は MaplatTin が持つ。Editor は Tin の診断（Tin#collapsedTriangles）を読むだけ
//   2. 保存してある compiled（交差 0 件・strict_error）を読み込んだ Tin から、一覧がそのまま読める
//   3. strict と報告された網では空（strict_error の報告と食い違わない）
//   4. Plan A・エラーの層・一覧を出さない Tin では空
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import Tin from '@maplat/tin';

const { collapsedTrianglesOfTin } = await import('../src/utils/collapsedTriangles.ts');

const V3 = { useV2Algorithm: false, yaxisMode: 'invert', outerTransform: 'extrapolate', strictMode: 'strict' };
const clone = (value) => structuredClone(value);
const nameOf = (vertices) => vertices.map(String).sort().join('|');

/**
 * 保存してある compiled（strict 指定・交差 0 件・strict_error・対応点 7 点）。補助頂点の輪の辺が、地理面で
 * いちばん外の対応点 2 をちょうど通り、その点と輪の上の補助頂点が一直線に並ぶ。MaplatTin の試験の
 * fixture（tests/fixtures/collapsed_ring_side_strict_error.json）と同じもの。読み込むだけで、三角形分割はしない
 * （Tin の組み方が変わっても、この compiled の三角網は変わらない）。
 */
const savedCompiled = () => JSON.parse(readFileSync(
    new URL('../tests/fixtures/tin/collapsed-ring-side-strict-error.compiled.json', import.meta.url), 'utf8'));

/** 画面が三角網を持つ形（worker の結果の compiled を、主スレッドの Tin に読み込む） */
function restoredTin(compiled, extra = {}) {
    const tin = new Tin({ ...V3, ...extra });
    tin.setCompiled(clone(compiled));
    return tin;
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

// ---- 1. 判定は Tin が持つ ----
test('Editor は判定の式を持たない（Tin の診断を読むだけ）', () => {
    const source = readFileSync(new URL('../src/utils/collapsedTriangles.ts', import.meta.url), 'utf8')
        // 注記は除いて、実行される部分だけを見る
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const word of ['EPSILON', 'orient2d', 'Math.abs', 'Math.hypot']) {
        assert.ok(!source.includes(word), `src/utils/collapsedTriangles.ts に ${word} がある（判定を写していないか）`);
    }
    const tin = restoredTin(savedCompiled());
    assert.ok(Array.isArray(tin.collapsedTriangles), 'Tin が一覧（collapsedTriangles）を出す');
    assert.deepEqual(collapsedTrianglesOfTin(tin), tin.collapsedTriangles, 'Editor の読み取りは Tin の一覧そのまま');
});

// ---- 2. 交差が 0 件の strict_error の網から、理由と場所が読める ----
test('交差が 0 件の strict_error の compiled から、つぶれた三角形の頂点と両面の座標が読める', () => {
    const tin = restoredTin(savedCompiled());
    assert.equal(tin.strict_status, 'strict_error');
    assert.equal(tin.kinks?.bakw?.features?.length ?? 0, 0, '交差は 0 件');

    const collapsed = collapsedTrianglesOfTin(tin);
    assert.deepEqual(collapsed.map(({ vertices }) => nameOf(vertices)).sort(),
        ['2|b22|b23', '2|b23|b24', '2|b24|b25'], '対応点 2 と、同じ輪の辺の上の補助頂点');
    for (const triangle of collapsed) {
        assert.equal(triangle.forw.length, 3);
        assert.equal(triangle.bakw.length, 3);
        assert.deepEqual(triangle.planes, ['bakw'], '地理の面だけでつぶれている');
        for (const point of [...triangle.forw, ...triangle.bakw]) {
            assert.ok(point.length >= 2 && point.every(Number.isFinite), '座標は有限の数の組');
        }
    }
});

test('worker から主スレッドへ渡した compiled（structuredClone）でも同じ一覧になる', () => {
    const worker = restoredTin(savedCompiled());
    const main = restoredTin(clone(worker.getCompiled()));
    assert.equal(main.strict_status, 'strict_error');
    assert.deepEqual(collapsedTrianglesOfTin(main), collapsedTrianglesOfTin(worker));
});

// ---- 3. strict の報告と食い違わない ----
test('strict と報告された網（普通の格子）では空', async () => {
    const tin = new Tin({ ...V3, wh: [700, 560] });
    tin.setPoints(clone(gridInput()));
    await tin.updateTinAsync();
    assert.equal(tin.strict_status, 'strict');
    assert.deepEqual(collapsedTrianglesOfTin(tin), []);
});

test('同じ入力を auto で組み直すと strict_error ではなくなり、一覧は空になる', async () => {
    const compiled = savedCompiled();
    const tin = new Tin({ ...V3, strictMode: 'auto', wh: compiled.wh });
    tin.setPoints(clone(compiled.points));
    await tin.updateTinAsync();
    assert.notEqual(tin.strict_status, 'strict_error', 'auto は strict_error にしない');
    assert.deepEqual(collapsedTrianglesOfTin(tin), [], '案内どおり「自動」にすると、印は消える');
});

// ---- 4. 三角網が無い・一覧を出さないとき ----
test('Plan A（ワールドファイルだけ）・エラーの層・一覧を出さない Tin では空', () => {
    for (const tinLike of ['worldFile', 'tooLessGcps', 'unknownError', undefined, null, {}, { collapsedTriangles: 'x' }]) {
        assert.deepEqual(collapsedTrianglesOfTin(tinLike), [], `${JSON.stringify(tinLike)} では空`);
    }
});
