/**
 * クライアント証明書を送らない処理の検査（静的と単体）。
 *
 *   [1] electron/utils/clientCertificatePolicy.ts: select-client-certificate に応じ、preventDefault の後に
 *       引数なしで callback を呼ぶ（webContents が null の net・utilityProcess の要求でも同じ）
 *   [2] electron/main.ts: 最上位で installClientCertificatePolicy(app) を呼ぶ（ready を待たず、要求より先に置く）
 *
 * 実物の main での確かめは tests/e2e/client-certificate-policy.spec.ts。
 * 実行: node --experimental-strip-types scripts/client-certificate-policy-smoke.mjs
 */
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import assert from 'node:assert/strict';

const projectRoot = path.resolve(new URL('..', import.meta.url).pathname);
const { installClientCertificatePolicy } = await import(path.join(projectRoot, 'electron/utils/clientCertificatePolicy.ts'));

// [1]
{
  const app = new EventEmitter();
  installClientCertificatePolicy(app);
  assert.equal(app.listenerCount('select-client-certificate'), 1);
  for (const webContents of [null, {}]) {
    let prevented = false;
    const answers = [];
    app.emit('select-client-certificate', { preventDefault: () => { prevented = true; } }, webContents,
      'https://example.invalid/', [{ subjectName: 'CN=test' }], (...args) => answers.push(args));
    assert.equal(prevented, true, '[1]: preventDefault を呼ばない（Electron が最初の一致を自動で送る）');
    assert.deepEqual(answers, [[]], '[1]: 証明書を選んで返している（引数なしで呼ぶこと）');
  }
  console.log('  [1/2] 証明書を送らない（preventDefault・引数なしの callback・webContents が null でも同じ）: PASS');
}

// [2]
{
  const main = readFileSync(path.join(projectRoot, 'electron/main.ts'), 'utf8');
  assert.match(main, /^import \{ installClientCertificatePolicy \} from '\.\/utils\/clientCertificatePolicy'$/m, '[2]: main.ts が import しない');
  assert.match(main, /^installClientCertificatePolicy\(app\)$/m, '[2]: main.ts の最上位で installClientCertificatePolicy(app) を呼ばない');
  console.log('  [2/2] main.ts の最上位で入れる: PASS');
}

console.log('client-certificate-policy smoke: PASS');
