/**
 * 署名専用ジョブの資格情報の分離と最小化の受け入れ検査。
 *
 *   [1] Azure はクライアントシークレットでなく OIDC を使う
 *   [2] case 2: secrets.AZURE_* は署名専用ジョブの
 *       azure/login だけ・署名専用ジョブの permissions は { id-token: write } だけ（signing-job-rules.mjs の規則 1・5）
 *   [3] scripts/ci/eval-gh-if.mjs の自己検査
 *   [4] 規則 11（署名の記録を job summary に表で書く）と、拒否語の穴 E1〜E4の変異の自己検査、
 *       および規則 2〜10・github.token・shell の各規則の変異の自己検査（1 か所ずつ壊して違反が出ること）
 *   [5] docs/release-signing.md の Azure 署名専用ジョブの残るリスクと署名履歴
 *
 * 実行: node scripts/credential-exposure-smoke.mjs（rtk を付けない）
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { evalGhIf, evalGhIfBool, isTruthy } from './ci/eval-gh-if.mjs';
import { checkSigningJob, ENDPOINT, TSA } from './win-sign/signing-job-rules.mjs';

const projectRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const WORKFLOW = path.join(projectRoot, '.github/workflows/build.yml');
const DOC = path.join(projectRoot, 'docs/release-signing.md');
const SIGN_JOBS = ['sign-win-payload', 'sign-win-uninstaller', 'sign-win-installer'];

const wf = yaml.load(readFileSync(WORKFLOW, 'utf8'));
const clone = (x) => JSON.parse(JSON.stringify(x));
const runOf = (st) => (typeof st?.run === 'string' ? st.run : '');
const usesOf = (st) => (typeof st?.uses === 'string' ? st.uses : '');

// ───────────────────────────────────────────────
// [1] Azure はクライアントシークレットでなく OIDC を使う
// ───────────────────────────────────────────────
{
  const NAME = ['AZURE', 'CLIENT', 'SECRET'].join('_');
  const g = spawnSync('git', ['grep', '-n', NAME], { cwd: projectRoot, encoding: 'utf8' });
  assert.equal(g.stdout.trim(), '', `[1] git grep が 0 件でない:\n${g.stdout}`);
  console.log('  [1/5] Azure OIDC: PASS');
}

// ───────────────────────────────────────────────
// [2] case 2
// ───────────────────────────────────────────────
/** step（と job）の文字列から secrets.<名前> を拾う */
const secretNames = (v) => [...JSON.stringify(v ?? null).matchAll(/\bsecrets\s*(?:\.\s*([A-Za-z0-9_]+)|\[\s*\\?['"]([A-Za-z0-9_]+)\\?['"]\s*\])/g)].map((m) => m[1] ?? m[2]);

function checkSecretPlacement(workflow, { azureJobs }) {
  const v = [];
  for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
    const { steps, ...rest } = job ?? {};
    for (const n of secretNames(rest)) {
      if (/^(ES_|AZURE_)/.test(n)) v.push(`${jobName}: ジョブレベルで secrets.${n} を参照している`);
    }
    (steps ?? []).forEach((st, i) => {
      const label = `${jobName}.steps[${i}]「${st?.name ?? ''}」`;
      for (const n of secretNames(st)) {
        if (n.startsWith('AZURE_') && !(azureJobs.includes(jobName) && usesOf(st).startsWith('azure/login@'))) {
          v.push(`${label}: 署名専用ジョブの azure/login 以外が secrets.${n} を参照している`);
        }
      }
    });
  }
  return v;
}
{
  const v = checkSecretPlacement(wf, { azureJobs: SIGN_JOBS });
  for (const name of SIGN_JOBS) {
    assert.deepEqual(wf.jobs[name]?.permissions, { 'id-token': 'write' }, `[2] ${name} の permissions が { id-token: write } だけでない`);
    for (const msg of checkSigningJob(name, wf.jobs[name])) v.push(msg);
  }
  assert.deepEqual(v, [], `[2] 違反:\n${v.join('\n')}`);

  // 自己検査: 規則 1 が contents: read を戻した形を落とす・ES_ を他の step へ配ると落ちる
  const w1 = clone(wf);
  w1.jobs['sign-win-payload'].permissions = { contents: 'read', 'id-token': 'write' };
  assert.ok(checkSigningJob('sign-win-payload', w1.jobs['sign-win-payload']).some((m) => /permissions/.test(m)), '[2] 自己検査: contents: read を戻しても規則 1 が落とさない');
  const w3 = clone(wf);
  w3.jobs['build-win'].env = { ...(w3.jobs['build-win'].env ?? {}), X: '${{ secrets.AZURE_CLIENT_ID }}' };
  assert.ok(checkSecretPlacement(w3, { azureJobs: SIGN_JOBS }).length > 0, '[2] 自己検査: AZURE_ をジョブレベルへ配っても落ちない');
  console.log('  [2/5] case 2 secrets の置き場所・permissions: PASS');
}

// ───────────────────────────────────────────────
// [3] eval-gh-if.mjs の自己検査
// ───────────────────────────────────────────────
{
  const ctx = {
    github: { event_name: 'workflow_dispatch' },
    inputs: { mode: 'full', flag: true },
    needs: { prepare: { outputs: { win_sign_path: 'artifact-signing' }, result: 'success' } },
  };
  const cases = [
    ["github.event_name == 'workflow_dispatch'", true],
    ["${{ github.event_name == 'workflow_dispatch' }}", true],
    ["github.event_name != 'workflow_dispatch'", false],
    ["inputs.mode == 'FULL'", true], // 文字列は大文字小文字を区別しない
    ["inputs.missing == ''", true], // null と '' は数へ寄せて 0 == 0
    ['inputs.missing == null', true],
    ["inputs.mode == 'full' && false", false],
    ["false || inputs.mode == 'full'", true],
    ["!(inputs.mode == 'full')", false],
    ["!inputs.missing", true],
    ["needs.prepare.result == 'success' && (needs.prepare.outputs.win_sign_path == 'artifact-signing' || inputs.mode == 'x')", true],
    ["needs.prepare.outputs.none != ''", false],
    ["'it''s' == 'IT''S'", true],
    ['1 == true', true],
    ["'abc' == 0", false], // NaN は何とも等しくない
  ];
  for (const [expr, want] of cases) assert.equal(evalGhIfBool(expr, ctx), want, `[3] ${expr}`);
  assert.equal(evalGhIf("inputs.mode && 'x'", ctx), 'x', '[3] && は被演算子の値を返す');
  assert.equal(evalGhIf("inputs.missing || 'y'", ctx), 'y', '[3] || は被演算子の値を返す');
  assert.equal(isTruthy(Number.NaN), false, '[3] NaN は偽');
  for (const bad of [
    'always()', "contains(inputs.mode, 'f')", "steps.x.outputs.count != '0'", "env.VERSION == '1'",
    "secrets.AZURE_CLIENT_ID != ''", "inputs.mode == 'full' &&", "(inputs.mode == 'full'", '', "inputs.mode = 'full'",
    "${{ inputs.mode }} == 'full'",
  ]) {
    assert.throws(() => evalGhIf(bad, ctx), /eval-gh-if/, `[3] 受け付けない式を通した: ${bad}`);
  }
  console.log('  [3/5] eval-gh-if の自己検査: PASS');
}

// ───────────────────────────────────────────────
// [5] 規則 11（job summary の表）と E1〜E4
// ───────────────────────────────────────────────
{
  for (const name of SIGN_JOBS) {
    const rec = (wf.jobs[name].steps ?? []).find((st) => runOf(st).includes('signing-record.json'));
    assert.ok(rec, `[5] ${name} に署名の記録の step が無い`);
    assert.match(runOf(rec), /GITHUB_STEP_SUMMARY/, `[5] ${name} の署名の記録が job summary へ書かれない`);
    assert.match(runOf(rec), /\| in \(署名前 SHA-256\) \| out \(署名後 SHA-256\) \| status \|/, `[5] ${name} の job summary に記録の表の見出しが無い`);
  }

  const signIdx = (job) => job.steps.findIndex((st) => /\/dlib\b/.test(runOf(st)));
  const prepend = (job, i, text) => { job.steps[i].run = `${text}\n${runOf(job.steps[i])}`; };
  const injectStep = (job, at, run) => job.steps.splice(at, 0, { name: 'Injected', shell: 'pwsh', run });
  const stepIdx = (job, pred) => {
    const i = job.steps.findIndex(pred);
    assert.ok(i >= 0, '[5] 自己検査の前提: 変異させる step が見つからない');
    return i;
  };
  const mutations = [
    ['規則 11: 記録の step から job summary を消す', (job) => {
      const i = job.steps.findIndex((st) => runOf(st).includes('signing-record.json'));
      job.steps[i].run = runOf(job.steps[i]).split('\n').filter((l) => !l.includes('GITHUB_STEP_SUMMARY')).join('\n');
    }],
    ['E1: 署名の step で $env:SIGNTOOL を付け替える', (job) => prepend(job, signIdx(job), '$env:SIGNTOOL = (Get-ChildItem sign-in -Filter *.pe)[0].FullName')],
    ['E1: ${env:DLIB} を付け替える', (job) => prepend(job, signIdx(job), '${env:DLIB} = "sign-in\\x.pe"')],
    ['E1: Set-Item env:SIGNTOOL で付け替える', (job) => prepend(job, signIdx(job), 'Set-Item -Path env:SIGNTOOL -Value sign-in\\x.pe')],
    ['E1: SetEnvironmentVariable で付け替える', (job) => prepend(job, signIdx(job), "[Environment]::SetEnvironmentVariable('SIGNTOOL', 'sign-in\\x.pe')")],
    ['E1: 署名の step の env: で SIGNTOOL を上書きする', (job) => { job.steps[signIdx(job)].env = { SIGNTOOL: 'sign-in\\x.pe' }; }],
    ['E2: 別の step で GITHUB_ENV へ SIGNTOOL を書く', (job) => injectStep(job, signIdx(job), '"SIGNTOOL=$PWD\\sign-in\\x.pe" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8')],
    ['E2: 変数経由で GITHUB_ENV へ書く', (job) => injectStep(job, signIdx(job), '$t = $env:GITHUB_ENV\n$x | Out-File -FilePath $t -Append')],
    ['E2: GITHUB_PATH へ足す', (job) => injectStep(job, signIdx(job), '"$PWD\\sign-in" | Out-File -FilePath $env:GITHUB_PATH -Append')],
    ['E2: NuGet の step で GITHUB_ENV へ別の名前を書く', (job) => {
      const i = job.steps.findIndex((st) => /nuget\.org/i.test(runOf(st)));
      job.steps[i].run = `${runOf(job.steps[i])}\n"PATH=$PWD\\sign-in" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8`;
    }],
    ['E2: NuGet の step を 2 つにする', (job) => {
      const i = job.steps.findIndex((st) => /nuget\.org/i.test(runOf(st)));
      job.steps.splice(i + 1, 0, clone(job.steps[i]));
    }],
    // PowerShell の正規の書き方で抜けていた 5 通り（と、変数に改行を仕込む派生）
    ['E1: Set-Item -Path Env:\\SIGNTOOL（プロバイダーのパス）', (job) => prepend(job, signIdx(job), 'Set-Item -Path Env:\\SIGNTOOL -Value sign-in\\x.pe')],
    ['E1: Set-Item -LiteralPath "Env:/DLIB"', (job) => prepend(job, signIdx(job), 'Set-Item -LiteralPath "Env:/DLIB" -Value sign-in\\x.pe')],
    ['E1: バッククォートの継続行で $env:SIGNTOOL へ代入する', (job) => prepend(job, signIdx(job), '$env:SIGNTOOL `\n  = "sign-in\\x.pe"')],
    ['E2: 許可した形の値に `n で改行を入れて SIGNTOOL を書く', (job) => injectStep(job, signIdx(job), '"UNSIGNED_SHA256=x`nSIGNTOOL=C:\\evil.exe" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8')],
    ['E2: 許可した形の値に $([char]10) で改行を入れて SIGNTOOL を書く', (job) => injectStep(job, signIdx(job), '"UNSIGNED_SHA256=x$([char]10)SIGNTOOL=C:\\evil.exe" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8')],
    ['E2: 改行を仕込んだ変数を許可した形の値に入れる', (job) => injectStep(job, signIdx(job), '$sha = "x`nSIGNTOOL=C:\\evil.exe"\n"UNSIGNED_SHA256=$sha" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8')],
    ['E2: 継続行で GITHUB_ENV の行を割る（SIGNTOOL を書く）', (job) => injectStep(job, signIdx(job), '"SIGNTOOL=C:\\evil.exe" `\n  | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8')],
    ['E3: ドット・ソースで入力を読み込む', (job) => prepend(job, signIdx(job), '. .\\sign-in\\x.ps1')],
    ['E3: 行の途中のドット・ソース', (job) => prepend(job, signIdx(job), '$null; . (Join-Path sign-in x.ps1)')],
    ['E4: New-Object Diagnostics.Process', (job) => prepend(job, signIdx(job), '$p = New-Object Diagnostics.Process')],
    ['E4: New-Object -TypeName System.Diagnostics.Process', (job) => prepend(job, signIdx(job), '$p = New-Object -TypeName System.Diagnostics.Process')],
    ['E4: [Diagnostics.Process]::new()', (job) => prepend(job, signIdx(job), '$p = [System.Diagnostics.Process]::new()')],
    // 規則 2〜10・github.token・shell の各規則が空振りしていないこと（1 か所ずつ壊して違反が出る）
    ['規則 3: 署名ジョブに checkout を足す', (job) => {
      job.steps.unshift({ uses: 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262' });
    }],
    ['規則 3: 署名ジョブに pnpm の run を足す', (job) => injectStep(job, signIdx(job), 'pnpm install --frozen-lockfile')],
    ['規則 6: Endpoint を ${{ inputs.x }} にする', (job) => {
      const i = stepIdx(job, (st) => /CodeSigningAccountName/.test(runOf(st)));
      job.steps[i].run = runOf(job.steps[i]).split(ENDPOINT).join('${{ inputs.x }}');
    }],
    ['規則 6: Endpoint を別のリテラルにする', (job) => {
      const i = stepIdx(job, (st) => /CodeSigningAccountName/.test(runOf(st)));
      job.steps[i].run = runOf(job.steps[i]).split(ENDPOINT).join('https://eus.codesigning.azure.net');
    }],
    ['規則 6: metadata を書く run: に式を足す（リテラルは残す）', (job) => {
      const i = stepIdx(job, (st) => /CodeSigningAccountName/.test(runOf(st)));
      job.steps[i].run = `${runOf(job.steps[i])}\n# \${{ github.sha }}`;
    }],
    ['規則 4: azure/login をタグにする', (job) => {
      const i = stepIdx(job, (st) => usesOf(st).startsWith('azure/login@'));
      job.steps[i].uses = 'azure/login@v2';
    }],
    ['規則 9: 入力の PE を & で起動する', (job) => injectStep(job, signIdx(job), '& .\\sign-in\\MaplatEditor.exe')],
    ['規則 9: 入力の PE を Start-Process で起動する', (job) => injectStep(job, signIdx(job), 'Start-Process sign-in\\MaplatEditor.exe')],
    ['規則 9: 入力の PE を Invoke-Item で起動する', (job) => injectStep(job, signIdx(job), 'Invoke-Item sign-in\\MaplatEditor.exe')],
    ['規則 9: 入力の PE を ii で起動する', (job) => injectStep(job, signIdx(job), 'ii sign-in\\MaplatEditor.exe')],
    ['規則 9: 入力の PE を [Diagnostics.Process]::Start で起動する', (job) => injectStep(job, signIdx(job), "[Diagnostics.Process]::Start('sign-in\\MaplatEditor.exe')")],
    ['規則 9: bash から $GITHUB_WORKSPACE つきの絶対パスで起動する', (job) => {
      job.steps.splice(signIdx(job), 0, { name: 'Injected', shell: 'bash', run: '"$GITHUB_WORKSPACE/sign-in/MaplatEditor.exe"' });
    }],
    ['規則 9: pwsh から $env:GITHUB_WORKSPACE つきのパスを & で起動する', (job) => injectStep(job, signIdx(job), '& "$env:GITHUB_WORKSPACE\\sign-in\\MaplatEditor.exe"')],
    ['規則 9: ワークスペースの絶対パスから入力を指す（pwsh・& を使わない形）', (job) => injectStep(job, signIdx(job), '$p = "$env:GITHUB_WORKSPACE\\sign-in\\MaplatEditor.exe"; Get-Item $p')],
    ['規則 5: azure/login 以外が secrets を参照する', (job) => {
      job.steps.splice(signIdx(job), 0, { name: 'Injected', shell: 'pwsh', env: { X: '${{ secrets.AZURE_CLIENT_ID }}' }, run: 'echo hi' });
    }],
    ['規則 5: azure/login 以外が secrets を添字で参照する', (job) => {
      job.steps.splice(signIdx(job), 0, { name: 'Injected', shell: 'pwsh', env: { X: "${{ secrets['AZURE_CLIENT_ID'] }}" }, run: 'echo hi' });
    }],
    ['規則 5: ジョブの env に secrets を丸ごと渡す', (job) => { job.env = { ...(job.env ?? {}), ALL: '${{ toJSON(secrets) }}' }; }],
    ['規則 5: azure/login が許されていない secret を添字で参照する', (job) => {
      const i = stepIdx(job, (st) => usesOf(st).startsWith('azure/login@'));
      job.steps[i].with = { ...job.steps[i].with, extra: "${{ secrets['GITHUB_TOKEN'] }}" };
    }],
    ['規則 7: TSA を外す', (job) => {
      const i = signIdx(job);
      job.steps[i].run = runOf(job.steps[i]).split(`/tr ${TSA}`).join('');
    }],
    ['規則 8: NuGet の SHA-256 を env: から消す', (job) => {
      const i = stepIdx(job, (st) => /nuget\.org/i.test(runOf(st)));
      assert.ok(job.steps[i].env?.ARTIFACTSIGNING_SHA256, '[5] 自己検査の前提: NuGet の step の env: に ARTIFACTSIGNING_SHA256 が無い');
      delete job.steps[i].env.ARTIFACTSIGNING_SHA256;
    }],
    ['規則 10: upload-artifact の retention-days を消す', (job) => {
      const i = stepIdx(job, (st) => usesOf(st).startsWith('actions/upload-artifact@'));
      delete job.steps[i].with['retention-days'];
    }],
    ['規則 2: environment を式にする', (job) => { job.environment = '${{ github.ref_name }}'; }],
    ['shell: shell を指定しない run を足す（既定の shell に任せない）', (job) => {
      job.steps.splice(signIdx(job), 0, { name: 'Injected', run: 'Get-ChildItem sign-in' });
    }],
    ['github.token: github.token を env へ渡す', (job) => {
      job.steps.splice(signIdx(job), 0, { name: 'Injected', shell: 'pwsh', env: { T: '${{ github.token }}' }, run: 'echo hi' });
    }],
  ];
  for (const [label, mut] of mutations) {
    for (const [name, job0] of [['sign-win-payload', wf.jobs['sign-win-payload']]]) {
      const job = clone(job0);
      mut(job);
      assert.ok(checkSigningJob(name, job).length > 0, `[5] 自己検査: ${name} で変異「${label}」を見逃した`);
    }
  }
  console.log(`  [4/5] 規則 2〜14・github.token・shell の変異（${mutations.length} 件）: PASS`);
}

// ───────────────────────────────────────────────
// [5] Azure 署名ジョブのリスクと署名履歴
// ───────────────────────────────────────────────
{
  const doc = readFileSync(DOC, 'utf8');
  assert.match(doc, /残るリスク/, '[5] 文書に残るリスクが無い');
  assert.match(doc, /署名専用ジョブの拒否語/, '[5] 署名専用ジョブのリスクが無い');
  assert.match(doc, /署名履歴の確かめ方/, '[5] 署名履歴の説明が無い');
  assert.doesNotMatch(doc, /ES_USERNAME|ES_PASSWORD|ES_CREDENTIAL_ID|ES_TOTP_SECRET|CodeSignTool|eSigner の退路/i,
    '[5] 廃止した eSigner の運用手順が残っている');
  console.log('  [5/5] Azure 署名の文書: PASS');
}

console.log('\ncredential exposure smoke: すべて成功');
