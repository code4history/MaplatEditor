// クライアント証明書を求められても送らないこと（Electron 44 以降）。
//
// Electron 44 から、`select-client-certificate` に応じる処理が無いと、net モジュールや utilityProcess の通信でも
// OS の証明書ストアの最初の一致を自動で送るようになった。Editor は main で応じる処理を置き、どの要求にも
// 「証明書なしで続ける」（preventDefault の後に引数なしの callback）と答える。ここでは実 main で、
// 応じる処理がちょうど 1 つあり、webContents が null（net・utilityProcess の要求の形）でも証明書を選ばないことを見る。
import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { quitElectronApplication } from './helpers/electronLifecycle';
import { evalMain } from './helpers/evalMain';
import { launch } from './helpers/launchIsolated';

const projectRoot = path.resolve(import.meta.dirname, '../..');

test('select-client-certificate: 応じる処理が 1 つあり、証明書を送らない', async () => {
  const base = path.join(projectRoot, '.tmp-smoke');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, 'client-certificate-e2e-'));
  const { app } = await launch(root);
  try {
    const result = await evalMain(app, ({ app: electronApp }) => {
      const listeners = electronApp.listenerCount('select-client-certificate');
      let prevented = false;
      const answers: unknown[][] = [];
      const event = { preventDefault: () => { prevented = true; } };
      const fakeCertificate = { subjectName: 'CN=test', issuerName: 'CN=test', fingerprint: 'sha256/test' };
      for (const webContents of [null, {}]) {
        electronApp.emit('select-client-certificate', event, webContents, 'https://example.invalid/', [fakeCertificate],
          (...args: unknown[]) => { answers.push(args); });
      }
      return { listeners, prevented, answers: answers.map((a) => a.length) };
    });
    expect(result.listeners).toBe(1);
    expect(result.prevented).toBe(true);
    // 2 回とも、引数なし（証明書を選ばない）で答えた
    expect(result.answers).toEqual([0, 0]);
  } finally {
    await quitElectronApplication(app);
  }
});
