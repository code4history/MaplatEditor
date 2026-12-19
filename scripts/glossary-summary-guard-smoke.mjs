// Run with: node scripts/glossary-summary-guard-smoke.mjs
//
// The glossary summary comment is written with a token that can edit PR comments, while the
// summary text itself comes from a report produced by the PR's own run. This smoke pins the
// two guards on that path: only comments this workflow authored are rewritten, and the body
// has a length cap.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeSmokeScratch } from './smoke-scratch.mjs';
import {
  COMMENT_AUTHOR, MARKER, MAX_BODY_CHARS, clampSummaryBody, postGlossarySummary,
} from './ci/post-editor-glossary-summary.mjs';

const workDir = await makeSmokeScratch('glossary-summary-guard-');
const env = { GITHUB_TOKEN: 'fixture-token', GITHUB_REPOSITORY: 'code4history/fixture', PR_NUMBER: '7' };
let passed = 0;

function writeReport(glossaryChangeSummary) {
  const reportPath = path.join(workDir, `report-${passed}.json`);
  writeFileSync(reportPath, JSON.stringify({ glossaryChangeSummary }));
  return reportPath;
}

function fakeFetch(calls, comments) {
  return async (url, options = {}) => {
    const method = options.method ?? 'GET';
    calls.push({ url, method, body: options.body ?? null });
    if (method === 'GET') return { ok: true, status: 200, json: async () => comments };
    return { ok: true, status: 201, json: async () => ({ id: 999 }) };
  };
}

async function check(name, run) {
  await run();
  passed += 1;
  console.log(`ok ${passed}: ${name}`);
}

await check('a comment written by someone else is never rewritten', async () => {
  const calls = [];
  await postGlossarySummary({
    reportPath: writeReport(`${MARKER}\nsummary text`),
    env,
    fetchImpl: fakeFetch(calls, [{ id: 7, user: { login: 'someone-else' }, body: `${MARKER}\ntheir text` }]),
  });
  assert.deepEqual(calls.map((c) => c.method), ['GET', 'POST'], 'the human comment must not be PATCHed');
  const posted = JSON.parse(calls.at(-1).body);
  assert.ok(posted.body.includes('summary text'));
  assert.ok(posted.body.startsWith(MARKER));
});

await check('a comment this workflow wrote is rewritten in place', async () => {
  const calls = [];
  await postGlossarySummary({
    reportPath: writeReport(`${MARKER}\nsummary text`),
    env,
    fetchImpl: fakeFetch(calls, [{ id: 7, user: { login: COMMENT_AUTHOR }, body: `${MARKER}\nold text` }]),
  });
  assert.deepEqual(calls.map((c) => c.method), ['GET', 'PATCH']);
  assert.ok(calls.at(-1).url.endsWith('/issues/comments/7'));
  assert.ok(JSON.parse(calls.at(-1).body).body.includes('summary text'));
});

await check('when both exist, only the authored comment is rewritten', async () => {
  const calls = [];
  await postGlossarySummary({
    reportPath: writeReport(`${MARKER}\nsummary text`),
    env,
    fetchImpl: fakeFetch(calls, [
      { id: 3, user: { login: 'someone-else' }, body: `${MARKER}\ntheir text` },
      { id: 7, user: { login: COMMENT_AUTHOR }, body: `${MARKER}\nold text` },
    ]),
  });
  assert.deepEqual(calls.map((c) => c.method), ['GET', 'PATCH']);
  assert.ok(calls.at(-1).url.endsWith('/issues/comments/7'));
});

await check('an authored comment without the marker is left alone', async () => {
  const calls = [];
  await postGlossarySummary({
    reportPath: writeReport(`${MARKER}\nsummary text`),
    env,
    fetchImpl: fakeFetch(calls, [{ id: 7, user: { login: COMMENT_AUTHOR }, body: 'plain text' }]),
  });
  assert.deepEqual(calls.map((c) => c.method), ['GET', 'POST']);
});

await check('an overlong summary is cut to the body cap', async () => {
  const calls = [];
  const long = `${MARKER}\n${'x'.repeat(MAX_BODY_CHARS * 3)}`;
  await postGlossarySummary({ reportPath: writeReport(long), env, fetchImpl: fakeFetch(calls, []) });
  const body = JSON.parse(calls.at(-1).body).body;
  assert.ok(body.length <= MAX_BODY_CHARS, `body is ${body.length} chars`);
  assert.ok(body.endsWith('(長すぎるため末尾を省略しました)'));
});

await check('a summary without the marker gets it prefixed, within the cap', async () => {
  const calls = [];
  await postGlossarySummary({ reportPath: writeReport('plain summary'), env, fetchImpl: fakeFetch(calls, []) });
  const body = JSON.parse(calls.at(-1).body).body;
  assert.equal(body, `${MARKER}\nplain summary`);
});

await check('without a token or PR number nothing is fetched', async () => {
  const calls = [];
  await postGlossarySummary({
    reportPath: writeReport(`${MARKER}\nsummary text`),
    env: {},
    fetchImpl: fakeFetch(calls, []),
  });
  assert.deepEqual(calls, []);
});

await check('an empty summary posts nothing', async () => {
  const calls = [];
  await postGlossarySummary({ reportPath: writeReport(''), env, fetchImpl: fakeFetch(calls, []) });
  assert.deepEqual(calls, []);
});

await check('a marker past the body cap survives truncation at the front', async () => {
  const calls = [];
  const long = `${'x'.repeat(MAX_BODY_CHARS + 100)}${MARKER}\nlate summary`;
  await postGlossarySummary({ reportPath: writeReport(long), env, fetchImpl: fakeFetch(calls, []) });
  const body = JSON.parse(calls.at(-1).body).body;
  assert.ok(body.length <= MAX_BODY_CHARS, `body is ${body.length} chars`);
  assert.ok(body.startsWith(MARKER), 'the marker must stay findable after truncation');
  assert.ok(body.endsWith('(長すぎるため末尾を省略しました)'));
});

await check('a non-string summary is refused before anything is fetched', async () => {
  for (const value of [42, { text: 'summary text' }, true]) {
    const calls = [];
    await postGlossarySummary({ reportPath: writeReport(value), env, fetchImpl: fakeFetch(calls, []) });
    assert.deepEqual(calls, [], `summary ${JSON.stringify(value)} must not reach the API`);
  }
});

await check('clampSummaryBody boundary', () => {
  assert.equal(clampSummaryBody('x'.repeat(MAX_BODY_CHARS)), 'x'.repeat(MAX_BODY_CHARS));
  assert.ok(clampSummaryBody('x'.repeat(MAX_BODY_CHARS + 1)).length <= MAX_BODY_CHARS);
  assert.ok(clampSummaryBody('x'.repeat(MAX_BODY_CHARS * 2)).endsWith('(長すぎるため末尾を省略しました)'));
});

console.log(`glossary summary guard smoke: ${passed} cases PASS`);
