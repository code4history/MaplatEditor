// strict にならない理由の場所の案内（交差・つぶれた三角形）の、画面に依らない部分の固定。
//   1. 件数（「3 / 13」の 13）は、交差があれば紙の面と地理の面の合計、無ければつぶれた三角形の数
//   2. 交差の点は、その点を辺の上に持つ三角形（両面で同じ番号が対応する）から、もう片方の面の場所が求まる
//   3. 三角網が無い・一覧を出さない Tin では 0 件
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import Tin from '@maplat/tin';

const { strictErrorTotal, trianglesTouchingPoint } = await import('../src/utils/strictErrorSpots.ts');

const V3 = { useV2Algorithm: false, yaxisMode: 'invert', outerTransform: 'extrapolate', strictMode: 'strict' };

/** 5×5 の格子の対応点のうち、中ほどの 2 点の地理の位置を入れ替えて、三角形を交差させる */
function crossedInput() {
  const gcps = [];
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) {
      const x = 40 + i * 120;
      const y = 40 + j * 110;
      gcps.push([[x, y], [15000000 + 100 * x, 4000000 - 100 * y]]);
    }
  }
  const a = gcps[7];
  const b = gcps[17];
  [a[1], b[1]] = [b[1], a[1]];
  return gcps;
}

async function crossedTin() {
  const tin = new Tin({ ...V3, wh: [700, 560] });
  tin.setPoints(structuredClone(crossedInput()));
  await tin.updateTinAsync();
  return tin;
}

test('交差の件数: 紙の面と地理の面の合計。つぶれた三角形は交差が無いときだけ数える', async () => {
  const tin = await crossedTin();
  assert.equal(tin.strict_status, 'strict_error');
  const forw = tin.kinks?.forw?.features?.length ?? 0;
  const bakw = tin.kinks?.bakw?.features?.length ?? 0;
  assert.ok(forw + bakw > 0, '交差が 1 つは出る入力');
  assert.equal(strictErrorTotal(tin), forw + bakw);
  const collapsed = JSON.parse(readFileSync(new URL('../tests/fixtures/tin/collapsed-ring-side-strict-error.compiled.json', import.meta.url), 'utf8'));
  const restored = new Tin({ ...V3 });
  restored.setCompiled(structuredClone(collapsed));
  assert.equal(strictErrorTotal(restored), restored.collapsedTriangles.length);
  for (const none of ['worldFile', 'tooLessGcps', undefined, null, {}]) assert.equal(strictErrorTotal(none), 0);
});

test('交差の点は、辺の上に持つ三角形が 2 つ以上あり、もう片方の面にも同じ番号の三角形がある', async () => {
  const tin = await crossedTin();
  let checked = 0;
  for (const direction of ['bakw', 'forw']) {
    const other = direction === 'bakw' ? 'forw' : 'bakw';
    const rings = tin.tins[direction].features.map((tri) => tri.geometry.coordinates[0]);
    for (const kink of tin.kinks?.[direction]?.features ?? []) {
      const found = trianglesTouchingPoint(rings, kink.geometry.coordinates);
      assert.ok(found.length >= 2, `${direction} の交差の点は、2 辺（2 つの三角形）の交点: ${found.length}`);
      for (const index of found) assert.ok(tin.tins[other].features[index], `${other} に同じ番号の三角形がある`);
      checked++;
    }
  }
  assert.ok(checked > 0);
});

test('辺から離れた点は、どの三角形にも属さない', () => {
  const rings = [[[0, 0], [10, 0], [0, 10], [0, 0]], [[20, 20], [30, 20], [20, 30], [20, 20]]];
  assert.deepEqual(trianglesTouchingPoint(rings, [5, 5.0000001]), [0]);
  assert.deepEqual(trianglesTouchingPoint(rings, [3, 3]), []);
  assert.deepEqual(trianglesTouchingPoint(rings, [25, 20]), [1]);
  assert.deepEqual(trianglesTouchingPoint([undefined, []], [0, 0]), []);
});
