/* global URL, console, setImmediate */
/**
 * #346・#347: 更新の文面（利用者が読む文）と、ダウンロード中の進み具合の小窓の受け入れ検査。
 *
 *   [1] #347 小窓の中身（progressView）: 始め・進み・Windows の確かめの各段階の文・棒・取り消しの可否（11 言語で差し込みが残らない）
 *   [2] #347 nextProgressState: Windows は 100% で確かめの段階へ。他の OS は進みのまま。数でない知らせは無視
 *   [3] #347 runDownloadWithProgress（偽の更新器）: 進み → 終わり／失敗／取り消し／Windows の確かめ中の取り消し。
 *       どの結果でも、結果を返す前に小窓を閉じ、購読をやめ、OS の棒を消す
 *   [4] #347 小窓の頁（update-progress.html）は script・インラインの style を持たず、UpdateProgressWindow は IPC を持たない。
 *       UpdateController は結果のダイアログより前に runDownloadWithProgress を待つ
 *   [5] #346 文面: 作る側の約束の文・内部の名前（Releases・エラーの原文）を出さない。メニューの名前は {menu} で差し込む
 *
 * 実行: node --experimental-strip-types scripts/update-progress-smoke.mjs（rtk を付けない）
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (rel) => readFileSync(path.join(projectRoot, rel), 'utf8');

let step = 0;
const TOTAL = 5;
const pass = (label) => console.log(`  [${++step}/${TOTAL}] ${label}: PASS`);

const view = await import('../electron/utils/updateProgressView.ts');
const messages = await import('../electron/services/updateMessages.ts');
const { progressView, nextProgressState, runDownloadWithProgress, formatBytes } = view;
const { UPDATE_MESSAGES, updateText } = messages;
const LANGS = Object.keys(UPDATE_MESSAGES);
const tFor = (lang) => (key, vars) => updateText(lang, key, vars);
const base = { version: '9.0.0', percent: null, transferred: null, total: null };
const MB = 1024 * 1024;

// ───────────────────────────────────────────────
// [1] progressView
// ───────────────────────────────────────────────
{
  const ja = tFor('ja');
  const starting = progressView(ja, { ...base, phase: 'starting' });
  assert.equal(starting.heading, 'ダウンロードを始めています…');
  assert.equal(starting.value, null, '始めは不定の棒');
  assert.equal(starting.amount, '');
  assert.equal(starting.cancelEnabled, true);
  assert.equal(starting.cancelLabel, 'ダウンロードをやめる');

  const mid = progressView(ja, { ...base, phase: 'downloading', percent: 42.7, transferred: 63 * MB, total: 150 * MB });
  assert.equal(mid.heading, '新しい版 9.0.0 をダウンロードしています');
  assert.equal(mid.amount, '63.0 MB／150.0 MB（42%）');
  assert.ok(Math.abs(mid.value - 0.427) < 1e-9);
  assert.equal(mid.cancelEnabled, true);
  assert.equal(mid.cancelReason, '');

  const en = progressView(tFor('en'), { ...base, phase: 'downloading', percent: 5, transferred: 512 * 1024, total: 150 * MB });
  assert.equal(en.amount, '512 KB of 150.0 MB (5%)');
  assert.equal(en.heading, 'Downloading MaplatEditor 9.0.0');

  const noTotal = progressView(ja, { ...base, phase: 'downloading', percent: 10, transferred: null, total: null });
  assert.equal(noTotal.amount, '10%', '量が分からないときは割合だけ');

  const verifying = progressView(ja, { ...base, phase: 'verifying', percent: 100 });
  assert.equal(verifying.value, null, '確かめの間は不定の棒');
  assert.equal(verifying.cancelEnabled, false);
  assert.equal(verifying.cancelReason, '確かめている間はやめられません。', '押せない理由を同じ場所に出す');
  assert.match(verifying.heading, /確かめています/);

  for (const lang of LANGS) {
    for (const state of [{ ...base, phase: 'starting' }, { ...base, phase: 'downloading', percent: 50, transferred: 75 * MB, total: 150 * MB }, { ...base, phase: 'verifying', percent: 100 }]) {
      const v = progressView(tFor(lang), state);
      for (const [k, s] of Object.entries(v)) {
        if (typeof s !== 'string') continue;
        assert.doesNotMatch(s, /\{[a-z]+\}/, `${lang}.${state.phase}.${k} に差し込みが残る: ${s}`);
      }
      assert.ok(v.title && v.heading && v.cancelLabel && v.note, `${lang}.${state.phase} に空の文`);
    }
  }
  assert.equal(formatBytes(0), '0 KB');
  assert.equal(formatBytes(1536 * 1024), '1.5 MB');
  assert.equal(formatBytes(-1), '');
  pass(`#347 progressView（始め・進み・確かめ × ${LANGS.length} 言語）`);
}

// ───────────────────────────────────────────────
// [2] nextProgressState
// ───────────────────────────────────────────────
{
  const s0 = { ...base, phase: 'starting' };
  const s1 = nextProgressState(s0, { percent: 30, transferred: 30, total: 100 }, 'darwin');
  assert.equal(s1.phase, 'downloading');
  assert.equal(s1.percent, 30);
  assert.equal(nextProgressState(s0, { percent: 100, transferred: 100, total: 100 }, 'darwin').phase, 'downloading', 'macOS は 100% でも進みのまま');
  const w = nextProgressState(s0, { percent: 100, transferred: 100, total: 100 }, 'win32');
  assert.equal(w.phase, 'verifying', 'Windows は 100% で確かめの段階');
  assert.equal(nextProgressState(w, { percent: 50 }, 'win32'), w, '確かめの段階から戻らない');
  assert.equal(nextProgressState(s1, { percent: 'x' }, 'darwin'), s1, '数でない知らせは無視');
  assert.equal(nextProgressState(s1, undefined, 'darwin'), s1);
  pass('#347 nextProgressState（Windows の確かめの待ち）');
}

// ───────────────────────────────────────────────
// [3] runDownloadWithProgress（偽の更新器）
// ───────────────────────────────────────────────
function fakeRun({ platform = 'darwin', script }) {
  const log = [];
  const listeners = new Set();
  let cancelHandler = null;
  let unsubscribed = 0;
  const token = { cancelled: false, cancel() { this.cancelled = true; log.push('token.cancel'); token.onCancel?.(); } };
  const deps = {
    version: '9.0.0',
    platform,
    token,
    start: () => new Promise((resolve, reject) => {
      const emit = (...args) => { for (const l of listeners) l('download-progress', ...args); };
      token.onCancel = () => reject(Object.assign(new Error('cancelled'), { name: 'CancellationError' }));
      script({ emit, resolve, reject, cancel: () => cancelHandler(), log });
    }),
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); unsubscribed += 1; log.push('unsubscribe'); }; },
    ui: { show: (state) => log.push(`show:${state.phase}:${state.percent ?? '-'}`), close: () => log.push('close') },
    onCancelRequest: (handler) => { cancelHandler = handler; },
    onProgressBar: (v) => log.push(`bar:${v}`),
  };
  return { run: runDownloadWithProgress(deps), log, unsubscribed: () => unsubscribed };
}
const tick = () => new Promise((r) => setImmediate(r));
{
  // 進み → 終わり
  const ok = fakeRun({ script: async ({ emit, resolve }) => { await tick(); emit({ percent: 10, transferred: 10, total: 100 }); emit({ percent: 100, transferred: 100, total: 100 }); resolve(['x']); } });
  const outcome = await ok.run;
  assert.deepEqual(outcome, { kind: 'done' });
  assert.deepEqual(ok.log, ['show:starting:-', 'bar:2', 'bar:0.1', 'show:downloading:10', 'bar:1', 'show:downloading:100', 'unsubscribe', 'bar:-1', 'close']);

  // 失敗（sha512 の不一致など）: 失敗を返す前に閉じる
  const err = new Error('sha512 checksum mismatch');
  const bad = fakeRun({ script: async ({ emit, reject }) => { await tick(); emit({ percent: 60, transferred: 60, total: 100 }); reject(err); } });
  const badOutcome = await bad.run;
  assert.equal(badOutcome.kind, 'failed');
  assert.equal(badOutcome.error, err);
  assert.deepEqual(bad.log.slice(-3), ['unsubscribe', 'bar:-1', 'close']);

  // 取り消し: 札を取り消し、取り消しとして返す（失敗のダイアログに進まない）
  const cancel = fakeRun({ script: async ({ emit, cancel }) => { await tick(); emit({ percent: 20, transferred: 20, total: 100 }); cancel(); } });
  const cancelOutcome = await cancel.run;
  assert.deepEqual(cancelOutcome, { kind: 'cancelled' });
  assert.ok(cancel.log.includes('token.cancel'));
  assert.deepEqual(cancel.log.slice(-3), ['unsubscribe', 'bar:-1', 'close']);

  // Windows: 100% で確かめの段階（不定の棒）。その間の「やめる」は効かない。終われば閉じる
  const win = fakeRun({ platform: 'win32', script: async ({ emit, cancel, resolve }) => { await tick(); emit({ percent: 50, transferred: 50, total: 100 }); emit({ percent: 100, transferred: 100, total: 100 }); cancel(); await tick(); resolve(['x']); } });
  const winOutcome = await win.run;
  assert.deepEqual(winOutcome, { kind: 'done' });
  assert.ok(win.log.includes('show:verifying:100'));
  assert.ok(!win.log.includes('token.cancel'), '確かめの間に取り消した');
  const verIdx = win.log.indexOf('show:verifying:100');
  assert.equal(win.log[verIdx - 1], 'bar:2', '確かめの間の OS の棒は不定');
  assert.deepEqual(win.log.slice(-3), ['unsubscribe', 'bar:-1', 'close']);

  // Windows の確かめで失敗（署名が合わない）
  const winBad = fakeRun({ platform: 'win32', script: async ({ emit, reject }) => { await tick(); emit({ percent: 100, transferred: 100, total: 100 }); reject(new Error('not signed')); } });
  assert.equal((await winBad.run).kind, 'failed');
  assert.deepEqual(winBad.log.slice(-3), ['unsubscribe', 'bar:-1', 'close']);
  pass('#347 runDownloadWithProgress（終わり・失敗・取り消し・Windows の確かめ・確かめ中の失敗）');
}

// ───────────────────────────────────────────────
// [4] 頁・窓・結線
// ───────────────────────────────────────────────
{
  const html = read('public/update-progress.html');
  assert.doesNotMatch(html, /<script/i, 'update-progress.html に script がある（CSP）');
  assert.doesNotMatch(html, /\sstyle=|<style/i, 'update-progress.html にインラインの style がある（CSP）');
  assert.match(html, /href="update-progress\.css"/);
  for (const id of ['heading', 'bar', 'amount', 'note', 'cancel', 'reason']) assert.match(html, new RegExp(`id="${id}"`), `#${id} が無い`);
  assert.match(html, /id="cancel"[^>]*href="#cancel"|href="#cancel"[^>]*id="cancel"/);
  const pw = read('electron/services/UpdateProgressWindow.ts');
  assert.doesNotMatch(pw, /ipcMain|ipcRenderer|webContents\.send|contextBridge|preload:/, 'UpdateProgressWindow が IPC・preload を持つ');
  assert.match(pw, /installNavigationGuard\(/);
  assert.match(pw, /JSON\.stringify\(view\)/, '値を JSON で渡していない');
  assert.doesNotMatch(pw, /innerHTML|insertAdjacentHTML/);
  const ctl = read('electron/services/UpdateController.ts');
  const runAt = ctl.indexOf('await runDownloadWithProgress(');
  assert.ok(runAt > 0, 'UpdateController が runDownloadWithProgress を待たない');
  const failedAt = ctl.indexOf("'dialog.download_failed.message'", runAt);
  const doneAt = ctl.indexOf("'dialog.downloaded.message'", runAt);
  assert.ok(failedAt > runAt && doneAt > runAt, '結果のダイアログが小窓の後にない');
  assert.match(ctl.slice(runAt, failedAt), /outcome\.kind === 'cancelled'\) return/, '取り消しのあとに失敗のダイアログへ進む');
  assert.doesNotMatch(ctl, /setProgressBar\(/.source.includes('x') ? /win\?\.setProgressBar\(process\.platform/ : /$^/, '古い棒の処理が残る');
  pass('#347 小窓の頁（script なし）・窓（IPC なし）・結果のダイアログより先に閉じる結線');
}

// ───────────────────────────────────────────────
// [5] 文面
// ───────────────────────────────────────────────
{
  const forbidden = {
    ja: [/選ばない限り/, /Releases/, /Release の/],
    en: [/unless you choose/i, /\bReleases\b/],
  };
  for (const [lang, patterns] of Object.entries(forbidden)) {
    for (const [k, s] of Object.entries(UPDATE_MESSAGES[lang])) {
      for (const re of patterns) assert.doesNotMatch(s, re, `${lang}.${k} に ${re}: ${s}`);
    }
  }
  for (const lang of LANGS) {
    for (const [k, s] of Object.entries(UPDATE_MESSAGES[lang])) {
      assert.doesNotMatch(s, /\bReleases?\b/, `${lang}.${k} に内部の名前 Release: ${s}`);
    }
    for (const k of ['dialog.check_failed.detail', 'dialog.download_failed.detail']) {
      const text = updateText(lang, k, { menu: updateText(lang, 'menu.check_updates') });
      assert.ok(text.includes(UPDATE_MESSAGES[lang]['menu.check_updates']), `${lang}.${k} がメニューの名前を含まない`);
    }
  }
  const ctl = read('electron/services/UpdateController.ts');
  assert.doesNotMatch(ctl, /error\.message\.split/, 'エラーの原文を利用者に出している');
  // Linux（配布ページを開く）と、ダウンロードする OS で、説明の文を分ける
  assert.match(ctl, /'dialog\.update_available\.detail_releases'/);
  const settings = JSON.parse(read('public/locales/ja/translation.json')).settings.update_check_desc;
  assert.doesNotMatch(settings, /選んだときだけ|Release/, '設定画面の説明に作る側の約束・内部の名前が残る');
  pass(`#346 文面（${LANGS.length} 言語・作る側の約束と内部の名前を出さない・メニューの名前を差し込む）`);
}

console.log('update-progress smoke: PASS');
