// パネル（v2）の e2e 用の試験ホスト。worker 単位の fixture が試験ビルドを作る。
//
// CI（.github/workflows/test.yml）は製品 build 後に全 spec を shard 分割で直接実行するので、
// 試験ビルドはここで用意する: 最初の利用時に clone 内の .tmp/ 直下に mkdtemp で専用ルートを
// 作り、node tests/fixtures/editor-panel/build.mjs <専用ルート> を一度だけ実行して完了を待つ
// （ビルド専用の制限時間は 5 分。各テストの 60 秒とは分ける）。shard・並行実行・再試行で
// worker が別なら独立に作る。worker の終了時に自分の生成物だけを片付ける。
// テストごとに別の保存先を作り、専用ルートを args のアプリパスと cwd にして electron.launch
// する（launchIsolated.ts と同じく、保存先が外のデータを使わないことを照合する）。
import { test as base, _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quitElectronApplication } from './electronLifecycle';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const scratchRoot = path.join(repoRoot, '.tmp');
const buildScript = path.join(repoRoot, 'tests', 'fixtures', 'editor-panel', 'build.mjs');
const BUILD_TIMEOUT_MS = 5 * 60_000;

export interface PanelTestApp {
  app: ElectronApplication;
  page: Page;
  /** このテスト専用の保存先（MAPLAT_E2E_ROOT） */
  saveDir: string;
  /** 試験ビルドの専用ルート（アプリのパス・cwd） */
  root: string;
}

async function buildTestHost(root: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [buildScript, root],
      { cwd: repoRoot, timeout: BUILD_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`the panel test build failed: ${error.message}\n${stdout}\n${stderr}`));
          return;
        }
        resolve();
      },
    );
    child.stdout?.pipe(process.stdout);
    child.stderr?.pipe(process.stderr);
  });
}

/**
 * worker 単位の試験ビルド。最初の利用時に一度だけ作る（収集時や他の spec では作らない）。
 * ビルド失敗・出力不足ならテストを失敗させ、skip も製品への代替もしない。
 */
export const test = base.extend<{ panelTestBuild: string; panelTestApp: PanelTestApp }>({
  panelTestBuild: [
    // この fixture は他の fixture を使わない。Playwright は第 1 引数が分割代入である事を
    // 実行時に要求し、空の分割以外は受け付けない（rest 要素も拒まれる）
    // eslint-disable-next-line no-empty-pattern -- Playwright の fixture の引数の形の要求による
    async ({}, use) => {
      await mkdir(scratchRoot, { recursive: true });
      const root = await mkdtemp(path.join(scratchRoot, 'panel-host-'));
      try {
        await buildTestHost(root);
        // 出力不足なら作り直さずに失敗にする
        const outputs = ['dist/index.html', 'dist/assets/panel-test-driver.js', 'dist-electron/main.js', 'dist-electron/preload.mjs', 'dist-electron/crsEstimationProcess.js', 'dist-electron/panel-body.json', 'package.json'];
        const missing = outputs.filter((relative) => !existsSync(path.join(root, relative)));
        if (missing.length > 0) {
          throw new Error(`the panel test build is incomplete: missing ${missing.join(', ')}`);
        }
        await use(root);
      } finally {
        // worker の終了時に自分の生成物だけを片付ける（失敗時にも残さない）
        await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      }
    },
    // ビルドはテストの 60 秒とは別の制限時間で待つ（混んだ機械では 60 秒を超える）
    { scope: 'worker', timeout: BUILD_TIMEOUT_MS + 30_000 },
  ],
  panelTestApp: async ({ panelTestBuild }, use) => {
    // テストごとに別の保存先を作る
    const runDir = await mkdtemp(path.join(panelTestBuild, 'run-'));
    const saveDir = path.join(runDir, 'save');
    await mkdir(saveDir, { recursive: true });
    const app = await electron.launch({
      args: [panelTestBuild, `--user-data-dir=${path.join(runDir, 'user-data')}`],
      cwd: panelTestBuild,
      env: {
        ...process.env,
        VITE_DEV_SERVER_URL: '',
        MAPLAT_E2E_ROOT: saveDir,
        TMPDIR: runDir,
      },
    });
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    // 外部のデータを使わないことを照合する（launchIsolated.ts と同じ形）
    const saveFolder = await page.evaluate(() => window.settings.get('saveFolder'));
    if (!path.resolve(saveFolder).startsWith(path.resolve(saveDir) + path.sep)) {
      await quitElectronApplication(app);
      await rm(runDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      throw new Error(`Panel test storage isolation failed: ${saveFolder} is outside ${saveDir}`);
    }
    try {
      await use({ app, page, saveDir, root: panelTestBuild });
    } finally {
      // 各終了時にアプリと配信を閉じる（配信は main の中で動いている）。失敗時にも後始末する
      await quitElectronApplication(app);
      await rm(runDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  },
});

export { expect };
