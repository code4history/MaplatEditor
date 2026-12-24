// smoke: 方角と縮尺を比べる道具の純粋な計算（tests/e2e/helpers/bearingScale.ts。Editor#97）。
// 画面を使う口（measurePaperToGeo・readDisplay）は tests/e2e/mapedit-bearing-scale.spec.ts が確かめる。
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const t = await import(pathToFileURL(path.join(root, 'tests/e2e/helpers/bearingScale.ts')).href);
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

// 角度の畳み込み
near(t.normalizeDeg(190), -170);
near(t.normalizeDeg(-190), 170);
near(t.normalizeDeg(360), 0);
near(t.angleDiffDeg(359, 1), -2);
near(t.angleDiffDeg(1, 359), 2);

// 紙の向き（上が 0・右が 90）と、地理の向き（北が 0・東が 90）
near(t.paperBearingDeg([0, 0], [0, -10]), 0);
near(t.paperBearingDeg([0, 0], [10, 0]), 90);
near(t.paperBearingDeg([0, 0], [0, 10]), 180);
near(t.mercBearingDeg([0, 0], [0, 10]), 0);
near(t.mercBearingDeg([0, 0], [10, 0]), 90);
near(t.mercBearingDeg([0, 0], [-10, 0]), -90);

// 緯度と地上距離（赤道では 1、北緯 60° では約 0.5）
near(t.mercYToLatDeg(0), 0);
near(t.groundPerMercUnit(0), 1);
const y60 = 6378137 * Math.log(Math.tan(Math.PI / 4 + (60 * Math.PI) / 360));
near(t.mercYToLatDeg(y60), 60, 1e-9);
near(t.groundPerMercUnit(y60), 0.5, 1e-9);
near(t.groundDistance([0, 0], [100, 0]), 100);

// 方角と縮尺: 紙の上（0,-10）が北東（45°）の向きに 20 メルカトル単位 → 方角 45°・紙 1 px = 2
const r = t.rotationAndScale([[0, 0], [0, -10]], [[0, 0], [Math.SQRT2 * 10, Math.SQRT2 * 10]]);
near(r.rotationDeg, 45);
near(r.groundPerPaperPx, 2);
// 紙の右（10,0）が真北の向き → 地理の向き 0 − 紙の向き 90 = -90
near(t.rotationAndScale([[0, 0], [10, 0]], [[0, 0], [0, 30]]).rotationDeg, -90);

// 許し
assert.equal(t.angleWithin(359.95, 0, 0.1), true);
assert.equal(t.angleWithin(0.2, 0, 0.1), false);
assert.equal(t.scaleWithin(100.9, 100, 0.01), true);
assert.equal(t.scaleWithin(102, 100, 0.01), false);
assert.equal(t.scaleWithin(1, 0, 0.5), false);
assert.throws(() => t.assertAngle('x', 10, 0, 1), /方角/);
assert.throws(() => t.assertScale('x', 120, 100, 0.1), /縮尺/);
t.assertAngle('x', 0.5, 0, 1);
t.assertScale('x', 105, 100, 0.1);

console.log('  bearing-scale smoke: PASS');
