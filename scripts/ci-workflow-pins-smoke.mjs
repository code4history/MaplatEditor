// Run with: node scripts/ci-workflow-pins-smoke.mjs
//
// Pins on the CI workflows: push runs only from master (so a parked branch cannot
// reach the signing secrets), the Apple keychain import makes the private key
// non-extractable, and every pnpm install names --frozen-lockfile. Each rule is proved by a
// mutation that must be flagged.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOWS = ['build.yml', 'test.yml', 'test-linux.yml', 'test-windows.yml'];
const load = (name) => yaml.load(readFileSync(path.join(root, '.github/workflows', name), 'utf8'));
const clone = (x) => JSON.parse(JSON.stringify(x));

function stepsOf(wf) {
  return Object.values(wf.jobs ?? {}).flatMap((job) => job?.steps ?? []);
}

/** 3 つの固定を検査する。返り値: 違反の文言の配列 */
export function workflowPinViolations(workflows) {
  const v = [];
  for (const [name, wf] of Object.entries(workflows)) {
    const branches = wf?.on?.push?.branches;
    if (!Array.isArray(branches) || branches.length !== 1 || branches[0] !== 'master') {
      v.push(`${name}: push の枝が master だけではない（${JSON.stringify(branches)}）`);
    }
    for (const step of stepsOf(wf)) {
      const run = typeof step?.run === 'string' ? step.run : '';
      if (run.includes('security import certificate.p12')) {
        if (!/\n\s+-x\s/.test(run)) v.push(`${name}: security import に -x が付いていない（秘密鍵を書き出せるまま）`);
      }
      for (const line of run.split('\n')) {
        if (/\bpnpm install\b/.test(line) && !/--frozen-lockfile/.test(line)) {
          v.push(`${name}: pnpm install に --frozen-lockfile が付いていない: ${line.trim()}`);
        }
      }
    }
  }
  return v;
}

const real = Object.fromEntries(WORKFLOWS.map((name) => [name, load(name)]));
assert.deepEqual(workflowPinViolations(real), [], '実物の workflow が 3 つの固定を満たさない');
console.log('ok 1: push の枝・security import -x・pnpm install --frozen-lockfile が揃っている');

let passed = 1;
const expectFlagged = (name, mutate) => {
  const wfs = clone(real);
  mutate(wfs);
  const v = workflowPinViolations(wfs);
  assert.ok(v.length > 0, `自己検査: ${name} の変異が検出されない`);
  passed += 1;
  console.log(`ok ${passed}: ${name} の変異は落ちる`);
};

expectFlagged('push の枝を 2 本に増やす', (wfs) => { wfs['test.yml'].on.push.branches.push('other'); });
expectFlagged('push の枝を空にする', (wfs) => { wfs['build.yml'].on.push.branches = []; });
expectFlagged('security import の -x を外す', (wfs) => {
  const step = stepsOf(wfs['build.yml']).find((s) => String(s.run).includes('security import certificate.p12'));
  step.run = step.run.replace(/\n\s+-x\s*\\\n/, '\n');
});
expectFlagged('pnpm install の --frozen-lockfile を外す', (wfs) => {
  const step = stepsOf(wfs['build.yml']).find((s) => /\bpnpm install\b/.test(String(s.run)) && /--frozen-lockfile/.test(String(s.run)));
  step.run = step.run.split('--frozen-lockfile').join('');
});

{
  const v = workflowPinViolations({ 'build.yml': { on: { push: { branches: ['master'] } }, jobs: {} } });
  assert.deepEqual(v, [], '最小の workflow（固定を満たす形）が検出される');
  passed += 1;
  console.log(`ok ${passed}: 枝・install・import の無い最小の workflow は通る`);
}

console.log(`ci workflow pins smoke: ${passed} cases PASS`);
