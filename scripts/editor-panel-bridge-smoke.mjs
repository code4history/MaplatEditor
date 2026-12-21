// パネル（v2）の試験専用の IPC 4 本（panel-test:*）の一致を確かめる smoke。
// 設計 §4.1「IPC は 4 本に限定」のとおり、橋の型（bootstrap.ts の PanelTestBridge）・
// preload の公開する関数（preload.ts）・main の受け口（main.ts）・試験側の利用型が
// 同じ 4 本・同じ引数の形であることを機械的に照合する。台帳・ビルドの一覧は URL の
// query の固定データであって橋の型には載せない。試験の制御・観測を PanelHost・子・
// 製品版に公開しない。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = path.join(root, 'tests/fixtures/editor-panel');
const read = (file) => fs.readFileSync(path.join(fixtureDir, file), 'utf8');

/** 設計 §4.1 の 4 本。それぞれの IPC の通路の名前と引数の形 */
const CHANNELS = [
  { member: 'issue', channel: 'panel-test:issue' },
  { member: 'revoke', channel: 'panel-test:revoke' },
  { member: 'armRedirect', channel: 'panel-test:arm-redirect' },
  { member: 'downloadCount', channel: 'panel-test:download-count' },
];

const sections = [];
const section = (title, fn) => sections.push([title, fn]);

section('the bridge type carries exactly the four members of the design', () => {
  const source = read('bootstrap.ts');
  const match = /export interface PanelTestBridge \{([\s\S]*?)\n\}/.exec(source);
  assert.ok(match, 'bootstrap.ts declares PanelTestBridge');
  const members = [...match[1].matchAll(/^  (\w+)\(/gm)].map((found) => found[1]);
  assert.deepEqual(
    [...members].sort(),
    CHANNELS.map((channel) => channel.member).sort(),
    'PanelTestBridge has exactly issue, revoke, armRedirect, and downloadCount',
  );
  // メンバーはメソッドだけ。`foo: string` のような欄が混ざっていても見逃さない
  // （ledger|builds だけの禁止に頼らない）。欄は型に載せないのが設計 §4.1 の前提
  const memberLines = match[1]
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('/') && !line.startsWith('*'));
  for (const line of memberLines) {
    assert.ok(
      !/^(readonly\s+)?\w+\s*:(?!:)/.test(line),
      `the bridge type must not carry a non-method member: ${line}`,
    );
  }
  assert.ok(!/^\s+(ledger|builds):/m.test(match[1]), 'the bridge type carries no ledger or build list');
});

section('the preload exposes exactly the same four functions over the same channels', () => {
  const source = read('preload.ts');
  const bridge = /contextBridge\.exposeInMainWorld\(['"]__maplatPanelTest['"], \{([\s\S]*?)\}\);/.exec(source);
  assert.ok(bridge, 'preload.ts exposes the test bridge');
  const members = [...bridge[1].matchAll(/^  (\w+):/gm)].map((found) => found[1]);
  assert.deepEqual(
    [...members].sort(),
    CHANNELS.map((channel) => channel.member).sort(),
    'the preload exposes exactly the four members',
  );
  for (const { member, channel } of CHANNELS) {
    const call = new RegExp(`${member}:\\s*\\([^)]*\\)\\s*=>\\s*ipcRenderer\\.invoke\\(['"\`]${channel}['"\`]`).exec(bridge[1]);
    assert.ok(call, `the ${member} member invokes the ${channel} channel`);
  }
  // 4 本以外の panel-test:* の通路は露出しない
  const channels = [...source.matchAll(/panel-test:[a-z-]+/g)].map((found) => found[0]);
  assert.deepEqual(
    [...new Set(channels)].sort(),
    CHANNELS.map((channel) => channel.channel).sort(),
    'the preload carries no other panel-test channel',
  );
});

section('the test main accepts exactly the same four channels and no other', () => {
  const source = read('main.ts');
  const channels = [...source.matchAll(/ipc\.handle\('(panel-test:[a-z-]+)'/g)].map((found) => found[1]);
  assert.deepEqual(
    [...new Set(channels)].sort(),
    CHANNELS.map((channel) => channel.channel).sort(),
    'the main registers exactly the four panel-test channels',
  );
});

section('the e2e specs use the shared bridge type and no divergent copy', () => {
  const specDir = path.join(root, 'tests/e2e');
  for (const name of fs.readdirSync(specDir).filter((file) => file.startsWith('editor-panel-') && file.endsWith('.spec.ts'))) {
    const source = fs.readFileSync(path.join(specDir, name), 'utf8');
    if (!source.includes('__maplatPanelTest')) continue;
    assert.ok(
      /import type \{ PanelTestBridge \} from '\.\.\/fixtures\/editor-panel\/bootstrap'/.test(source),
      `${name} imports the shared PanelTestBridge type`,
    );
    // 手書きの写しを残さない（型は橋から読む）。省略形（?: {）の写しも同じく禁じる
    assert.ok(
      !/__maplatPanelTest\??:\s*\{/.test(source),
      `${name} declares no inline copy of the bridge type`,
    );
  }
});

// ---------------------------------------------------------------------------
const failures = [];
for (const [title, fn] of sections) {
  try {
    await fn();
    console.log(`ok - ${title}`);
  } catch (error) {
    failures.push(title);
    console.error(`FAILED - ${title}`);
    console.error(error);
  }
}
if (failures.length > 0) {
  console.error(`editor-panel-bridge smoke: ${failures.length} of ${sections.length} checks failed`);
} else {
  console.log(`editor-panel-bridge smoke: ok (${sections.length} checks)`);
}
process.exit(failures.length > 0 ? 1 : 0);
