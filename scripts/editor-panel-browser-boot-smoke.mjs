// パネル（v2）の本文の起動を実 Chromium で確かめる smoke。
// 模擬環境ではなく実際の挙動が対象: src の無い iframe を DOM に足すと about:blank の
// load が起き、その後の本文の load を二度目と誤る問題を、試験用の固定見本配信
// （tests/fixtures/editor-panel/delivery.mjs）と本文 SDK・Editor 側の通信を実際に
// つなぐ事で捕まえる。ready → mounted まで進む事と、その後の再読込で失効する事を確かめる。
// Chromium は、このリポジトリが使う Electron に入っているものを使う（Playwright の
// ブラウザは CI に入れない）。Electron の窓を出すので画面（Linux は DISPLAY）が要る。
// 画面の無い Linux では xvfb-run -a を付けて起動する。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { mkdir, writeFile as writeFileAsync } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { _electron as electron } from '@playwright/test';
import { makeSmokeScratch } from './smoke-scratch.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (file) => JSON.stringify(path.join(root, 'src/plugins', file));
const fixtureDir = path.join(root, 'tests/fixtures/editor-panel');

// 実ブラウザの一時領域は worktree の中の実行ごとのフォルダに置き、終了時にその中だけを消す
await mkdir(path.join(root, '.tmp'), { recursive: true });
const browserTmp = mkdtempSync(path.join(root, '.tmp', 'boot-'));
process.env.TMPDIR = browserTmp;
const removeBrowserTmp = () => {
  try {
    rmSync(browserTmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // 消し損ねても処理を続ける
  }
};
process.on('exit', removeBrowserTmp);

const ELEMENT = 'sample-point-guide';
const INIT_STATE = { locale: 'ja', theme: 'light', revision: 1, context: { pointCount: 3 } };

const workDir = await makeSmokeScratch('editor-panel-browser-boot-');

// ---------------------------------------------------------------------------
// 束ねる（Editor 側の通信）
// ---------------------------------------------------------------------------
async function bundle(name, entrySource) {
  const entryFile = path.join(workDir, `${name}.entry.ts`);
  const outDir = path.join(workDir, `dist-${name}`);
  await writeFileAsync(entryFile, entrySource);
  await build({
    root: workDir,
    configFile: false,
    logLevel: 'silent',
    build: {
      outDir,
      lib: { entry: entryFile, formats: ['es'], fileName: () => 'bundle.mjs' },
      minify: false,
      emptyOutDir: true,
    },
  });
  return path.join(outDir, 'bundle.mjs');
}

// ---------------------------------------------------------------------------
// 親ページ（配信とは別ポートの http://localhost）
// ---------------------------------------------------------------------------
const parentHtml = `<!doctype html>
<html lang="ja">
<head><meta charset="utf-8"><title>Panel parent</title></head>
<body>
<div id="container"></div>
<script type="module">
const params = new URLSearchParams(location.search);
const log = [];
window.__panelLog = log;
const record = (entry) => {
  log.push(entry);
  const marker = document.createElement('div');
  marker.dataset.event = entry;
  document.body.appendChild(marker);
};
const { openPanelChannel } = await import('./channel.mjs');
const channel = openPanelChannel({
  container: document.getElementById('container'),
  url: params.get('url'),
  element: params.get('element'),
  events: {
    onReady: () => {
      record('ready');
      channel.sendInit(${JSON.stringify(INIT_STATE)});
    },
    onMounted: () => record('mounted'),
    onClose: () => record('close'),
    onError: (code) => record('error:' + code),
    onFailure: (code) => record('failure:' + code),
  },
});
window.__panelChannel = channel;
record('opened');
</script>
</body>
</html>
`;

function startParentServer(channelScript) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      if (request.url === '/channel.mjs') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        response.end(channelScript);
        return;
      }
      if (request.url === '/' || request.url.startsWith('/?')) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(parentHtml);
        return;
      }
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('not found\n');
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        origin: `http://localhost:${port}`,
        close: () => new Promise((resolveClose) => server.close(resolveClose)),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// 準備（本文のビルド・配信・親・通信の束ね）
// ---------------------------------------------------------------------------
const delivery = await import(pathToFileURL(path.join(fixtureDir, 'delivery.mjs')).href);
const channelBundleFile = await bundle('channel', `export * from ${src('panelChannel.ts')};\n`);
const channelScript = readFileSync(channelBundleFile, 'utf8');

const parent = await startParentServer(channelScript);
const built = await delivery.buildFixedPanelBody({
  scratchDir: path.join(workDir, 'body'),
  parentOrigin: parent.origin,
  element: ELEMENT,
});
const server = await delivery.createPanelDelivery({ body: built, parentOrigin: parent.origin, ttlMs: 120000 });
const REF = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };

// ---------------------------------------------------------------------------
// Electron（最小の main。窓は出すが前面に出さない）
// ---------------------------------------------------------------------------
const electronAppDir = path.join(workDir, 'electron-app');
await mkdir(electronAppDir, { recursive: true });
await writeFileAsync(path.join(electronAppDir, 'package.json'), JSON.stringify({ name: 'panel-boot-smoke', main: 'main.cjs' }));
await writeFileAsync(
  path.join(electronAppDir, 'main.cjs'),
  `const { app, BrowserWindow } = require('electron');
if (process.platform === 'darwin') app.setActivationPolicy('accessory');
app.whenReady().then(() => {
  const win = new BrowserWindow({ show: false, width: 900, height: 700 });
  win.loadURL('about:blank');
  win.showInactive();
});
app.on('window-all-closed', () => app.quit());
`,
);

async function launchElectron() {
  const args = [electronAppDir, `--user-data-dir=${path.join(browserTmp, 'user-data')}`];
  if (process.platform === 'linux') args.push('--no-sandbox');
  const app = await electron.launch({ args, cwd: electronAppDir, env: { ...process.env, TMPDIR: browserTmp } });
  const page = await app.firstWindow();
  return { app, page };
}

/** 親ページを開き、起動が mounted か失敗かに落ち着くのを待つ。開いたページとその時点の記録を返す */
async function bootUntilSettled(page) {
  const issued = await server.issue(REF, built.buildId);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  const target = `${parent.origin}/?url=${encodeURIComponent(issued.url)}&element=${encodeURIComponent(ELEMENT)}`;
  await page.goto(target);
  await page.waitForFunction(
    () => {
      const log = window.__panelLog;
      return log && (log.includes('mounted') || log.some((entry) => entry.startsWith('failure:')));
    },
    null,
    { timeout: 30000 },
  );
  const log = await page.evaluate(() => window.__panelLog);
  return { page, issued, log, pageErrors };
}

// ---------------------------------------------------------------------------
// 道具（節の登録）
// ---------------------------------------------------------------------------
const sections = [];
const section = (title, fn) => sections.push([title, fn]);

// ---------------------------------------------------------------------------
section('the fixed body boots in real chromium: ready, init, mounted, and the rendered values', async () => {
  const { app: browser, page: firstPage } = await launchElectron();
  try {
    const { page, issued, log, pageErrors } = await bootUntilSettled(firstPage);
    try {
      assert.ok(log.includes('mounted'), `the boot must reach mounted, got ${JSON.stringify(log)}`);
      assert.deepEqual(log, ['opened', 'ready', 'mounted'], 'the boot follows the fixed sequence');
      // 本文は配信元から別オリジン・sandbox 付きで読めている
      const frame = page.frames().find((candidate) => candidate.url().startsWith(issued.url));
      assert.ok(frame, 'the panel frame is attached');
      assert.equal(frame.url().startsWith(server.origin), true, 'the frame points at the delivery origin');
      const inside = await frame.evaluate(() => ({
        lang: document.documentElement.lang,
        text: document.body ? document.body.textContent : '',
      }));
      assert.equal(inside.lang, 'ja', 'the body language follows the initial locale');
      assert.ok(
        inside.text.includes('現在の対応点: 3 点'),
        `the element renders the point count: ${JSON.stringify(inside.text)}`,
      );
      assert.deepEqual(pageErrors, [], 'no page errors in the parent');
    } finally {
      await page.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
});

section('a reload of the body fires a second load and invalidates the generation', async () => {
  const { app: browser, page: firstPage } = await launchElectron();
  try {
    const { page, log } = await bootUntilSettled(firstPage);
    try {
      assert.ok(log.includes('mounted'), `the boot must reach mounted first, got ${JSON.stringify(log)}`);
      const frame = page.frames().find((candidate) => candidate.url().startsWith(server.origin));
      assert.ok(frame, 'the panel frame is attached before the reload');
      await frame.evaluate(() => {
        location.reload();
      }).catch(() => {
        // 再読込で実行文脈が消える事がある
      });
      await page.waitForFunction(
        () => window.__panelLog && window.__panelLog.includes('failure:document'),
        null,
        { timeout: 30000 },
      );
      const after = await page.evaluate(() => ({
        log: window.__panelLog,
        children: document.getElementById('container').childElementCount,
      }));
      assert.equal(after.log[after.log.length - 1], 'failure:document', 'the reload reports the fixed document code');
      assert.equal(after.children, 0, 'the failed generation removes the iframe');
    } finally {
      await page.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// 1 つ落ちても残りを流す（どの確かめが落ちたかを全部見せる）
// ---------------------------------------------------------------------------
try {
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
  await server.close();
  await parent.close();
  if (failures.length > 0) {
    console.error(`editor-panel-browser-boot smoke: ${failures.length} of ${sections.length} checks failed`);
    process.exitCode = 1;
  } else {
    console.log(`editor-panel-browser-boot smoke: ok (${sections.length} checks)`);
  }
} finally {
  removeBrowserTmp();
}
