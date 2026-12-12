#!/usr/bin/env node
// エディタの用語集の検査（scripts/editor-glossary-check.mjs）の回帰検証。
// 設計「MaplatEditor 全言語用語集・CI検査 タスク設計書」の fixture を、実データを壊さずに一時ディレクトリで確かめる。
//
// - 照合・結び付けの単体: 検査 script の evaluateKey / matchForm を、実物の正本で呼ぶ
// - #237 型の場合 A〜E・E′・#241 相当と関門 1・2: 実物の正本と locale を一時の git リポジトリに写し、値を変えて CLI を走らせる
// - CI: run-smokes → judge-test-results を通して、検査の失敗がジョブの失敗に伝わることを確かめる
// - 実物: このリポジトリの正本と locale で検査が緑・使われない例外は文の変更で失効したもの（後の正本だけの PR で消す）だけであること
//
// 使い方: node scripts/editor-glossary-check-smoke.mjs
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checker = path.join(root, 'scripts', 'editor-glossary-check.mjs');
const LANGS = ['de', 'en', 'es', 'fr', 'id', 'ja', 'ko', 'th', 'vi', 'zh', 'zh-TW'];

let failures = 0;
let passes = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passes += 1;
    console.log(`ok   ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
  }
}

const tmpRoots = [];
function tmp(prefix) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), `editor-glossary-${prefix}-`));
  tmpRoots.push(dir);
  return dir;
}

const env = { ...process.env };
delete env.EDITOR_GLOSSARY_BASE;
delete env.GITHUB_STEP_SUMMARY;

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** 実物の正本・locale・検査 script を一時の git リポジトリに写す。withGlossary=false なら正本を写さない（初版 PR の base） */
function makeRepo(prefix, { withGlossary = true } = {}) {
  const dir = tmp(prefix);
  mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  cpSync(path.join(root, 'public', 'locales'), path.join(dir, 'public', 'locales'), { recursive: true });
  cpSync(checker, path.join(dir, 'scripts', 'editor-glossary-check.mjs'));
  cpSync(path.join(root, 'scripts', 'editor-locale-parity.mjs'), path.join(dir, 'scripts', 'editor-locale-parity.mjs'));
  if (withGlossary) cpSync(path.join(root, 'docs', 'i18n'), path.join(dir, 'docs', 'i18n'), { recursive: true });
  writeJson(path.join(dir, 'package.json'), { name: 'fixture', private: true, scripts: { 'smoke:editor-glossary': 'node scripts/editor-glossary-check.mjs', 'smoke:other': 'node -e 0' } });
  mkdirSync(path.join(dir, 'ci'), { recursive: true });
  writeJson(path.join(dir, 'ci', 'test-exclusions.json'), { schema: 1, policy: 'fixture', smoke: [], e2e: [] });
  mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  writeFileSync(path.join(dir, '.github', 'workflows', 'test.yml'), 'name: Tests\n');
  git(dir, 'init', '-q', '-b', 'master');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  return dir;
}

function commitAll(dir, msg) {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', msg);
  return git(dir, 'rev-parse', 'HEAD');
}

const localePath = (dir, lang) => path.join(dir, 'public', 'locales', lang, 'translation.json');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

function setValue(dir, lang, dotted, value) {
  const file = localePath(dir, lang);
  const data = readJson(file);
  const parts = dotted.split('.');
  let node = data;
  for (const p of parts.slice(0, -1)) node = node[p] ??= {};
  if (value === undefined) delete node[parts.at(-1)];
  else node[parts.at(-1)] = value;
  writeJson(file, data);
}

function editGlossary(dir, fn) {
  const file = path.join(dir, 'docs', 'i18n', 'editor-glossary.json');
  const g = readJson(file);
  fn(g);
  writeJson(file, g);
}

function editExceptions(dir, fn) {
  const file = path.join(dir, 'docs', 'i18n', 'editor-glossary.exceptions.json');
  const e = readJson(file);
  fn(e);
  writeJson(file, e);
}

/** 検査を CLI で走らせ、終了コード・標準出力・報告を返す */
function run(dir, args = [], extraEnv = {}) {
  const report = path.join(tmp('report'), 'report.json');
  const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'editor-glossary-check.mjs'), '--report', report, ...args], {
    encoding: 'utf8',
    env: { ...env, ...extraEnv },
  });
  let rep;
  try {
    rep = readJson(report);
  } catch {
    rep = null;
  }
  return { status: r.status, out: `${r.stdout}${r.stderr}`, report: rep };
}

const findings = (r, pred) => (r.report?.violations ?? []).filter(pred);
const summarize = (r) => `exit=${r.status} ${r.out.split('\n').slice(-12).join(' | ')}`;

/**
 * 使われない例外（unused-exception の警告）を、警告が載せる例外の添字で例外に引き当てる。
 * 同じ鍵（type・concept・key・locale）に文違いの例外が並ぶと、鍵だけの引き当ては別の例外を拾う。
 * still は記録した文が今の文と一致するもの（消し待ちでも locale の変更待ちでもない）。
 */
// 本物の木に元からある「消し待ち」の例外（locale を直した後、正本だけの PR で消すまでの間の警告）。
// 試験が足した例外の警告だけを数えるため、元の木の警告を除く（本物の木の状態に試験が左右されないように）
let baselineUnused;
const unusedSig = (w) => `${w.type}|${w.concept}|${w.locale ?? '-'}|${w.key}`;
function freshUnused(r) {
  baselineUnused ??= new Set((run(makeRepo('baseline-unused')).report?.warnings ?? [])
    .filter((w) => w.kind === 'unused-exception').map(unusedSig));
  return (r.report?.warnings ?? []).filter((w) => w.kind === 'unused-exception' && !baselineUnused.has(unusedSig(w)));
}

function matchUnusedExceptions(dir, r) {
  const unused = freshUnused(r);
  const exList = readJson(path.join(dir, 'docs', 'i18n', 'editor-glossary.exceptions.json')).exceptions;
  const localeCache = {};
  const cur = (lang, key) => key.split('.').reduce((n, p) => n?.[p], (localeCache[lang] ??= readJson(path.join(dir, 'public', 'locales', lang, 'translation.json'))));
  const expired = (x) => (x.type === 'anchorExclusion'
    ? x.ja !== cur('ja', x.key) || x.en !== cur('en', x.key)
    : x.value !== cur(x.locale, x.key) || (x.type === 'untranslated' && x.value !== cur('en', x.key)));
  const matched = unused.map((w) => exList[w.index]);
  return { unused, matched, still: matched.filter((x) => !x || !expired(x)) };
}

const PR237 = {
  de: ['Verweise auf Asset-Bilder sind unverändert enthalten: {{items}}. In einer anderen Umgebung haben sie keine Bedeutung.', 'Asset-Bilder', 'Asset-Symbole'],
  en: ['Asset image references are included as they are: {{items}}. They have no meaning in another environment.', 'Asset images', 'Asset icons'],
  es: ['Las referencias de imágenes de recursos se incluyen tal cual: {{items}}. No tienen significado en otro entorno.', 'Imágenes de recursos', 'Iconos de recursos'],
  fr: ['Les références d’images d’actifs sont incluses telles quelles : {{items}}. Elles n’ont aucun sens dans un autre environnement.', 'Images d’actifs', 'Icônes d’actifs'],
  id: ['Referensi gambar aset disertakan apa adanya: {{items}}. Referensi ini tidak bermakna di lingkungan lain.', 'Gambar aset', 'Ikon aset'],
  ja: ['画像の参照（資産）がそのまま入っています: {{items}}。別の環境では意味を持ちません。', '資産の画像', '資産のアイコン'],
  ko: ['자산 이미지 참조가 그대로 들어 있습니다: {{items}}. 다른 환경에서는 의미가 없습니다.', '자산 이미지', '자산 아이콘'],
  th: ['การอ้างอิงรูปภาพของแอสเซ็ตรวมอยู่ตามเดิม: {{items}} ซึ่งไม่มีความหมายในสภาพแวดล้อมอื่น', 'รูปภาพแอสเซ็ต', 'ไอคอนแอสเซ็ต'],
  vi: ['Tham chiếu hình ảnh tài nguyên được giữ nguyên: {{items}}. Chúng không có ý nghĩa ở môi trường khác.', 'Hình ảnh tài nguyên', 'Biểu tượng tài nguyên'],
  zh: ['资源图片的引用已原样包含：{{items}}。在其他环境中没有意义。', '资源图片', '资源图标'],
  'zh-TW': ['資源圖片的參照已原樣包含：{{items}}。在其他環境中沒有意義。', '資源圖片', '資源圖示'],
};
const PR237_KEYS = ['poiio.asset_json', 'poiio.label_image_asset', 'poiio.label_icon_asset'];

function apply237(dir, lang) {
  PR237_KEYS.forEach((k, i) => setValue(dir, lang, k, PR237[lang][i]));
}

try {
  // ───────────── 実物の状態 ─────────────
  {
    const r = run(root);
    check('実物: 検査が緑（exit 0・違反 0 件）', r.status === 0 && r.report?.violations?.length === 0, summarize(r));
    const declared = new Set(readJson(path.join(root, 'docs', 'i18n', 'editor-glossary.json')).concepts.flatMap((c) => c.pendingKeys ?? []));
    const pendingWarnings = (r.report?.warnings ?? []).filter((w) => w.kind === 'pending-key');
    check('実物: pending-key の警告は先行登録したキーだけ', pendingWarnings.every((w) => declared.has(w.key)), JSON.stringify(pendingWarnings.filter((w) => !declared.has(w.key))));
    // Text edits make an exception stop matching. AGENTS.md removes the old exception in a later
    // guarded-side-only PR, so between the locale PR and that PR the real tree may carry unused
    // exceptions. They must stay warnings (exit 0, checked above); this only lists them.
    // Only an exception whose recorded text no longer equals the current text may be unused:
    // it is either waiting for its removal (the text changed under it) or waiting for the locale
    // change it was written for (AGENTS.md two-step flow, not yet in effect). An unused exception
    // that still matches the current text suppresses nothing, which AGENTS.md forbids
    // ("only for a row that actually violates").
    const { unused, still } = matchUnusedExceptions(root, r);
    check('実物: 使われない例外は文の変更で失効したものだけ（消すのは後の正本だけの PR）', still.length === 0,
      still.map((x) => (x ? `${x.type} ${x.concept} ${x.key}` : '(照合できない警告)')).join(', '));
    for (const w of unused) console.log(`note 消し待ちか locale の変更待ちの例外: ${w.type} ${w.concept} ${w.key}`);
    check('実物: 生成物（bindings.json・md）が再生成と一致', !findings(r, (v) => v.kind === 'generated').length, summarize(r));
    const parity = spawnSync(process.execPath, [path.join(root, 'scripts', 'editor-locale-parity.mjs')], { encoding: 'utf8' });
    check('実物: 11 言語の parity が成功', parity.status === 0, parity.stdout + parity.stderr);
  }

  // ───────────── 照合・結び付けの単体（実物の正本） ─────────────
  const mod = await import(pathToFileURL(checker).href);
  const { glossary } = mod.loadCanonical(root);
  const evaluate = (values) => {
    const full = {};
    for (const l of LANGS) full[l] = values[l] ?? values.en;
    return mod.evaluateKey(glossary, full, 'fixture.key');
  };
  const has = (res, cid) => Object.prototype.hasOwnProperty.call(res.bindings, cid);
  const langFindings = (res, cid, lang) => res.findings.filter((f) => f.concept === cid && f.lang === lang);

  check('照合: fr「filtre actif」は禁止形 d’actifs に当たらない', !mod.matchForm('word', 'filtre actif', 'd’actifs') && mod.matchForm('word', 'Images d’actifs', 'd’actifs'));
  {
    const res = evaluate({ en: 'Active asset filter', ja: 'アセットの有効フィルタ', fr: 'filtre actif des ressources' });
    check('誤検出なし: fr「filtre actif」（asset の結び付け）', has(res, 'asset') && langFindings(res, 'asset', 'fr').length === 0, JSON.stringify(res.findings.filter((f) => f.lang === 'fr')));
  }
  check('誤検出なし: ja「コマンド」は canvas に結び付かない', !has(evaluate({ en: 'Run the command', ja: 'コマンドを実行' }), 'canvas'));
  check('誤検出なし: ja「スタイル」は tile に結び付かない', !has(evaluate({ en: 'Choose a style', ja: 'スタイルを選ぶ' }), 'tile'));
  check('誤検出なし: en「import map」は import に結び付かない', !has(evaluate({ en: 'Requires import map support', ja: 'import map への対応が要ります' }), 'import'));
  check('誤検出なし: vi「Nhập tiêu đề」は import の錨にならない', !has(evaluate({ en: 'Enter the title', ja: 'タイトルを入力', vi: 'Nhập tiêu đề' }), 'import'));
  {
    const res = evaluate({ en: 'Asset images', ja: 'アセットの画像', th: 'รูปภาพทรัพยากร' });
    check('誤検出なし: th「รูปภาพทรัพยากร」は asset を満たす', has(res, 'asset') && langFindings(res, 'asset', 'th').length === 0);
    const res2 = evaluate({ en: 'Asset images', ja: 'アセットの画像', th: 'รูปภาพ' });
    check('th「รูปภาพ」単独は asset を満たさない', langFindings(res2, 'asset', 'th').some((f) => f.kind === 'required'));
  }
  {
    const res = evaluate({ en: 'Map list', ja: '地図一覧', de: 'Kartenliste' });
    check('照合モード: de「Kartenliste」は map を満たす', has(res, 'map') && langFindings(res, 'map', 'de').length === 0);
    const res2 = evaluate({ en: 'Base map list', ja: 'ベースマップ一覧', de: 'Basiskartenliste' });
    check('照合モード: de「Basiskarte」は map ではなく basemap に結び付く', has(res2, 'basemap') && !has(res2, 'map') && langFindings(res2, 'basemap', 'de').length === 0);
    for (const word of ['diimpor', 'mengimpor']) {
      const res3 = evaluate({ en: 'Import the data', ja: 'データをインポート', id: `Data ${word}` });
      check(`照合モード: id「${word}」は import を満たす`, langFindings(res3, 'import', 'id').length === 0);
    }
  }
  {
    const res = evaluate({ en: 'Replace the values', ja: '値を上書き' });
    check('共有形: ja「上書き」があり en に overwrite も override も無いと赤', res.findings.some((f) => f.kind === 'shared'), JSON.stringify(res.findings.slice(0, 3)));
    const res3 = evaluate({ en: 'Open the source folder', ja: '出所のフォルダを開く' });
    check('共有形: en「source」があり ja に「ソース」も「典拠」も無いと赤（振り分けない）', res3.findings.some((f) => f.kind === 'shared') && !has(res3, 'source') && !has(res3, 'citation'), JSON.stringify(res3.findings.slice(0, 3)));
    const res2 = evaluate({ en: 'Source', ja: '典拠' });
    check('共有形: ja「典拠」のキーは source でなく citation に結び付く', has(res2, 'citation') && !has(res2, 'source'));
  }
  {
    const res = evaluate({ en: 'Open the settings page', ja: '設定ページを開く', fr: 'Ouvrir la page Réglages' });
    check('configure: screen の役割で fr「page Réglages」は赤', res.bindings.configure?.role === 'screen' && langFindings(res, 'configure', 'fr').some((f) => f.kind === 'former'));
    const res2 = evaluate({ en: 'Please configure a value', ja: '値を設定してください', de: 'Bitte einen Wert angeben' });
    check('configure: item の役割の「設定してください」は必須形を求めない', !res2.findings.some((f) => f.concept === 'configure' && f.kind === 'required'));
  }
  {
    const setup = evaluate({ en: 'Adopt this setup and save the settings file', ja: 'この変換の形を採用し、設定ファイルで値を設定する' });
    check('禁止形: 単独の settings・設定ファイル・設定するは変換の形で赤にしない', has(setup, 'transform-setup') && !setup.findings.some((f) => f.concept === 'transform-setup' && f.kind === 'forbidden'), JSON.stringify(setup.findings));
    const world = evaluate({ en: 'A: World file only; save the settings file', ja: 'A: ワールドファイルのみ。設定ファイルを保存する' });
    check('禁止形: 単独の settings・設定ファイルは world file で赤にしない', has(world, 'world-file') && !world.findings.some((f) => ['world-file', 'transform-setup-a'].includes(f.concept) && f.kind === 'forbidden'), JSON.stringify(world.findings));
    const setupBad = evaluate({ en: 'Adopt this setup; do not call it transform settings', ja: 'この変換の形を「変換の設定」と呼ばない' });
    check('禁止形: 変換の設定・transform settings は赤', ['ja', 'en'].every((l) => setupBad.findings.some((f) => f.concept === 'transform-setup' && f.lang === l && f.kind === 'forbidden')), JSON.stringify(setupBad.findings));
    const worldBad = evaluate({ en: 'A: World file only; do not call it world file settings', ja: 'A: ワールドファイルのみ。「ワールドファイル設定」と呼ばない' });
    check('禁止形: ワールドファイル設定・world file settings は赤', ['ja', 'en'].every((l) => worldBad.findings.some((f) => f.concept === 'world-file' && f.lang === l && f.kind === 'forbidden')), JSON.stringify(worldBad.findings));
  }
  {
    const r1 = evaluate({ en: 'Layer list', ja: 'レイヤ一覧', de: 'die angegebenen Werte' });
    check('誤一致なし: de「angegebenen」は layer を満たさない', langFindings(r1, 'layer', 'de').some((f) => f.kind === 'required'));
    const r2 = evaluate({ en: 'Save the map', ja: '地図を保存', de: 'Arbeitsspeicher der Karte' });
    check('誤一致なし: de「Arbeitsspeicher」は save を満たさない', langFindings(r2, 'save', 'de').some((f) => f.kind === 'required'));
    const r3 = evaluate({ en: 'Advanced settings', ja: '詳細設定', id: 'teratur' });
    check('誤一致なし: id「teratur」は configure を満たさない', r3.bindings.configure?.role === 'screen' && langFindings(r3, 'configure', 'id').some((f) => f.kind === 'required'));
    const r4 = evaluate({ en: 'Layer', ja: 'レイヤ', de: 'Player-Ebene' });
    check('誤一致なし: de「Player」は統一前の形「layer」に当たらない', !langFindings(r4, 'layer', 'de').some((f) => f.kind === 'former'));
  }

  // ───────────── #237 型（場合 A〜E・E′・#241 相当） ─────────────
  {
    const dir = makeRepo('case-a');
    for (const l of LANGS) apply237(dir, l);
    const r = run(dir);
    check('場合 A: #237 の 3 キーを足し正本に何も足さない → 赤（生成物の不一致・禁止形）',
      r.status === 1 && findings(r, (v) => v.kind === 'generated').length > 0 && findings(r, (v) => v.kind === 'forbidden').length > 0, summarize(r));

    run(dir, ['--write']);
    const rb = run(dir);
    const forb = findings(rb, (v) => v.kind === 'forbidden' && PR237_KEYS.includes(v.key));
    const forbPairs = new Set(forb.map((v) => `${v.lang}/${v.key}`));
    check('場合 B: #237 の 3 言語×3 キー → 赤（9 件とも禁止形）', rb.status === 1 && ['ja', 'ko', 'fr'].every((l) => PR237_KEYS.every((k) => forbPairs.has(`${l}/${k}`))), summarize(rb));
    const bindings = readJson(path.join(dir, 'docs', 'i18n', 'editor-glossary.bindings.json'));
    check('場合 C: additionalBindings に何も書かなくても en "Asset images" が錨に当たり結び付く',
      PR237_KEYS.every((k) => bindings.asset?.[k]?.by?.includes('en')), JSON.stringify(PR237_KEYS.map((k) => bindings.asset?.[k])));
  }
  {
    const dir = makeRepo('case-d');
    for (const l of LANGS) apply237(dir, l);
    // 禁止形に無い別の語に替え、ほかの言語は直した訳にする
    const alt = {
      ja: ['画像の参照（アセット）がそのまま入っています: {{items}}。別の環境では意味を持ちません。', '素材の画像', 'アセットのアイコン'],
      ko: ['에셋 이미지 참조가 그대로 들어 있습니다: {{items}}. 다른 환경에서는 의미가 없습니다.', '리소스 이미지', '에셋 아이콘'],
      fr: ['Les références d’images de ressources sont incluses telles quelles : {{items}}. Elles n’ont aucun sens dans un autre environnement.', 'Images des biens', 'Icônes de ressources'],
      th: ['การอ้างอิงรูปภาพทรัพยากรรวมอยู่ตามเดิม: {{items}} ซึ่งไม่มีความหมายในสภาพแวดล้อมอื่น', 'รูปภาพทรัพยากร', 'ไอคอนทรัพยากร'],
      zh: ['素材图片的引用已原样包含：{{items}}。在其他环境中没有意义。', '素材图片', '素材图标'],
      'zh-TW': ['素材圖片的參照已原樣包含：{{items}}。在其他環境中沒有意義。', '素材圖片', '素材圖示'],
    };
    for (const [l, vals] of Object.entries(alt)) PR237_KEYS.forEach((k, i) => setValue(dir, l, k, vals[i]));
    run(dir, ['--write']);
    const r = run(dir);
    const at = (l, k, kind) => findings(r, (v) => v.lang === l && v.key === k && v.kind === kind).length > 0;
    check('場合 D: ja「素材の画像」は統一前の形で赤', at('ja', 'poiio.label_image_asset', 'former'), summarize(r));
    check('場合 D: ko「리소스 이미지」・fr「Images des biens」は必須形の不足で赤',
      at('ko', 'poiio.label_image_asset', 'required') && at('fr', 'poiio.label_image_asset', 'required') && r.status === 1, summarize(r));
    const assetOther = findings(r, (v) => PR237_KEYS.includes(v.key) && !(['ja', 'ko', 'fr'].includes(v.lang) && v.key === 'poiio.label_image_asset'));
    check('場合 D: 直した訳の行は違反にならない', assetOther.length === 0, JSON.stringify(assetOther.slice(0, 5)));
  }
  {
    // 場合 E: 正本の ko 許容形に「리소스」を足し、同じ PR で locale も変える → 関門 1 で赤
    const dir = makeRepo('case-e');
    const base = git(dir, 'rev-parse', 'HEAD');
    for (const l of LANGS) apply237(dir, l);
    PR237_KEYS.forEach((k, i) => setValue(dir, 'ko', k, ['리소스 이미지 참조가 그대로 들어 있습니다: {{items}}. 다른 환경에서는 의미가 없습니다.', '리소스 이미지', '리소스 아이콘'][i]));
    editGlossary(dir, (g) => g.concepts.find((c) => c.id === 'asset').locales.ko.acceptedForms.push('리소스'));
    run(dir, ['--write']);
    commitAll(dir, 'case E');
    const r = run(dir, ['--base', base]);
    check('場合 E: 正本と locale を同じ PR で変える → 赤（関門 1）', r.status === 1 && findings(r, (v) => v.kind === 'gate').length === 1, summarize(r));

    const dir2 = makeRepo('case-e2');
    const base2 = git(dir2, 'rev-parse', 'HEAD');
    editGlossary(dir2, (g) => g.concepts.find((c) => c.id === 'asset').locales.ko.acceptedForms.push('자산'));
    commitAll(dir2, 'case E jasan');
    const r2 = run(dir2, ['--base', base2]);
    check('場合 E: 許容形「자산」は禁止形との重なりで赤', r2.status === 1 && findings(r2, (v) => v.kind === 'structure' && /자산/.test(v.message ?? '')).length > 0, summarize(r2));
  }
  {
    // 場合 E′: 正本の変更だけを別 PR にする → 緑。PR に変更の要約が出る（関門 2）
    const dir = makeRepo('case-e-prime');
    const base = git(dir, 'rev-parse', 'HEAD');
    editGlossary(dir, (g) => g.concepts.find((c) => c.id === 'asset').locales.ko.acceptedForms.push('리소스'));
    run(dir, ['--write']);
    commitAll(dir, 'glossary only');
    const summaryFile = path.join(tmp('summary'), 'step-summary.md');
    writeFileSync(summaryFile, '');
    const r = run(dir, ['--base', base], { GITHUB_STEP_SUMMARY: summaryFile });
    const md = r.report?.glossaryChangeSummary ?? '';
    check('場合 E′: 正本だけの PR は緑', r.status === 0, summarize(r));
    check('場合 E′: 変更の要約に「足した許容形 ko 리소스」が緩める変更として出る', /緩める変更/.test(md) && /許容形を足した.*ko.*리소스/.test(md), md);
    check('場合 E′: 要約がジョブの要約（GITHUB_STEP_SUMMARY）にも出る', readFileSync(summaryFile, 'utf8').includes('리소스'));
  }
  {
    // #241 相当: #237 の 3 キーを消した状態 → 緑
    const dir = makeRepo('case-241');
    for (const l of LANGS) apply237(dir, l);
    run(dir, ['--write']);
    commitAll(dir, '#237');
    for (const l of LANGS) PR237_KEYS.forEach((k) => setValue(dir, l, k, undefined));
    run(dir, ['--write']);
    const r = run(dir);
    check('#241 相当: 3 キーを削除 → 緑', r.status === 0, summarize(r));
  }

  // ───────────── 例外 ─────────────
  {
    const dir = makeRepo('exceptions');
    const ex = readJson(path.join(dir, 'docs', 'i18n', 'editor-glossary.exceptions.json')).exceptions;
    const u = ex.find((e) => e.type === 'untranslated');
    const o = ex.find((e) => e.type === 'omission');
    // 値を変えると例外は失効する（全文一致）
    setValue(dir, o.locale, o.key, `${o.value} (x)`);
    const r1 = run(dir);
    check('例外: 全文が違う omission の例外は抑止しない（赤）', r1.status === 1 && findings(r1, (v) => v.lang === o.locale && v.key === o.key && v.kind === 'required').length > 0, summarize(r1));
    check('例外: 抑止しなかった例外は警告になる', (r1.report?.warnings ?? []).some((w) => w.kind === 'unused-exception' && w.key === o.key));
    setValue(dir, o.locale, o.key, o.value);
    // untranslated は en の値が変わると成り立たない
    setValue(dir, 'en', u.key, `${u.value} (changed)`);
    run(dir, ['--write']);
    const r2 = run(dir);
    check('例外: untranslated の例外は en の値を変えると成り立たず赤', r2.status === 1 && findings(r2, (v) => v.lang === u.locale && v.key === u.key && v.kind === 'required').length > 0, summarize(r2));
  }
  {
    const dir = makeRepo('exceptions2');
    // 違反の無い行に例外を書く（正本だけの変更）→ 警告で緑
    editExceptions(dir, (e) => e.exceptions.push({ type: 'omission', concept: 'asset', locale: 'ja', key: 'navbar.assets', value: 'アセット管理', reason: 'fixture' }));
    run(dir, ['--write']); // md は例外の件数を載せる
    const r = run(dir);
    check('例外: 違反を抑えなかった例外は警告で、赤にはしない', r.status === 0 && (r.report?.warnings ?? []).some((w) => w.kind === 'unused-exception' && w.key === 'navbar.assets'), summarize(r));
    // キーが違う例外は抑止しない
    editExceptions(dir, (e) => {
      const x = e.exceptions.find((y) => y.type === 'omission');
      x.key = 'navbar.edit_map';
    });
    const r2 = run(dir);
    check('例外: キーが違う例外は抑止しない（赤）', r2.status === 1, summarize(r2));
  }
  {
    // 文の変更の手順（AGENTS.md）で新旧の例外が並ぶ時点: 同じ type・concept・key で記録した文だけ違う 2 件
    const dir = makeRepo('exceptions-text');
    const ex = readJson(path.join(dir, 'docs', 'i18n', 'editor-glossary.exceptions.json')).exceptions;
    const u = ex.find((e) => e.type === 'untranslated');
    const o = ex.find((e) => e.type === 'omission');
    const a = ex.find((e) => e.type === 'anchorExclusion');
    editExceptions(dir, (e) => {
      e.exceptions.push({ ...u, value: `${u.value}（新）`, reason: 'fixture: 文の変更の新' });
      e.exceptions.push({ ...o, value: `${o.value}（新）`, reason: 'fixture: 文の変更の新' });
      e.exceptions.push({ ...a, ja: `${a.ja}（新）`, reason: 'fixture: 文の変更の新' });
    });
    run(dir, ['--write']); // md は例外の件数を載せる
    const r = run(dir);
    const stale = freshUnused(r);
    check('例外: 同じ type・concept・key で文だけ違う 2 件は重複にならない（合わない方は失効した例外として警告で済む）',
      r.status === 0 && findings(r, (v) => v.kind === 'structure').length === 0 && stale.length === 3
        && [u.key, o.key, a.key].every((k) => stale.some((w) => w.key === k)), summarize(r));
    setValue(dir, o.locale, o.key, `${o.value}（新）`);
    run(dir, ['--write']);
    const r2 = run(dir);
    const stale2 = freshUnused(r2);
    check('例外: 文を変えると旧い例外が失効した例外として警告で済む', r2.status === 0 && stale2.length === 3 && stale2.some((w) => w.key === o.key && w.type === o.type), summarize(r2));
  }
  {
    // 記録した文まで同じ 2 件（reason だけ違う）は、今までどおり重複
    const dir = makeRepo('exceptions-same-text');
    const o = readJson(path.join(dir, 'docs', 'i18n', 'editor-glossary.exceptions.json')).exceptions.find((e) => e.type === 'omission');
    editExceptions(dir, (e) => e.exceptions.push({ ...o, reason: 'fixture: 文まで同じ' }));
    const r = run(dir);
    check('例外: 文まで同じ 2 件は今までどおり重複で赤', r.status === 1 && findings(r, (v) => v.kind === 'structure' && /例外の重複/.test(v.message ?? '')).length === 1, summarize(r));
  }
  {
    // AGENTS.md の文の変更の手順 1: 同じ鍵の例外に「今の文と違う新しい文の例外」を 1 件後ろに足す正本だけの PR
    const dir = makeRepo('exceptions-step1');
    const o = readJson(path.join(dir, 'docs', 'i18n', 'editor-glossary.exceptions.json')).exceptions.find((e) => e.type === 'omission');
    const next = `${o.value}（新）`;
    editExceptions(dir, (e) => e.exceptions.push({ ...o, value: next, reason: 'fixture: 手順 1（今の文と違う新しい文）' }));
    run(dir, ['--write']); // md は例外の件数を載せる
    const r = run(dir);
    check('例外: 手順 1（今の文と違う新しい文の例外を後ろに足す）は検査が緑', r.status === 0 && r.report?.violations?.length === 0, summarize(r));
    const { unused, matched, still } = matchUnusedExceptions(dir, r);
    check('例外: 手順 1 の新しい例外は警告で済み、使われない例外の試験も緑', unused.length === 1 && matched[0]?.value === next && still.length === 0, summarize(r));
  }
  {
    // 逆: 「今の文と一致するのに何も抑えない例外」（AGENTS.md が禁じる）を 1 件後ろに足した木では同じ試験が赤
    const dir = makeRepo('exceptions-nothing-to-suppress');
    const ja = readJson(localePath(dir, 'ja'));
    const value = 'navbar.assets'.split('.').reduce((n, p) => n?.[p], ja);
    editExceptions(dir, (e) => e.exceptions.push({ type: 'omission', concept: 'asset', locale: 'ja', key: 'navbar.assets', value, reason: 'fixture: 何も抑えない' }));
    run(dir, ['--write']); // md は例外の件数を載せる
    const r = run(dir);
    const { matched, still } = matchUnusedExceptions(dir, r);
    check('例外: 今の文と一致するのに何も抑えない例外は使われない例外の試験を赤にする', r.status === 0 && matched.length === 1 && matched[0]?.value === value && still.length === 1, summarize(r));
  }

  // ───────────── 関門 1・2 ─────────────
  {
    const dir = makeRepo('gate-glossary-only');
    const base = git(dir, 'rev-parse', 'HEAD');
    editGlossary(dir, (g) => g.concepts.find((c) => c.id === 'map').locales.de.acceptedForms.push('landkarte'));
    run(dir, ['--write']);
    commitAll(dir, 'glossary');
    const r = run(dir, ['--base', base]);
    check('関門: 正本だけの PR は関門 1 を通り、要約が出る', r.status === 0 && /landkarte/.test(r.report?.glossaryChangeSummary ?? ''), summarize(r));
  }
  {
    const dir = makeRepo('gate-locale-only');
    const base = git(dir, 'rev-parse', 'HEAD');
    setValue(dir, 'ja', 'common.save', '保存');
    setValue(dir, 'de', 'common.save', 'Speichern!');
    commitAll(dir, 'locale');
    const r = run(dir, ['--base', base]);
    check('関門: locale だけの PR は関門 1 を通り、要約は出ない', r.status === 0 && !r.report?.glossaryChangeSummary, summarize(r));
  }
  {
    const dir = makeRepo('gate-both');
    const base = git(dir, 'rev-parse', 'HEAD');
    setValue(dir, 'de', 'common.save', 'Speichern!');
    editGlossary(dir, (g) => g.concepts.find((c) => c.id === 'map').locales.de.acceptedForms.push('landkarte'));
    commitAll(dir, 'both');
    const r = run(dir, ['--base', base]);
    check('関門: 正本と locale を両方変える PR は赤', r.status === 1 && findings(r, (v) => v.kind === 'gate').length === 1, summarize(r));
    const r2 = run(dir, ['--base', 'f'.repeat(40)]);
    check('関門: base を解決できなければ赤（fail-closed）', r2.status === 1, summarize(r2));
  }
  {
    const dir = makeRepo('gate-script');
    const base = git(dir, 'rev-parse', 'HEAD');
    setValue(dir, 'de', 'common.save', 'Speichern!');
    writeFileSync(path.join(dir, 'scripts', 'editor-glossary-check.mjs'), `${readFileSync(path.join(dir, 'scripts', 'editor-glossary-check.mjs'), 'utf8')}\n// 緩める変更\n`);
    commitAll(dir, 'script and locale');
    const r = run(dir, ['--base', base]);
    check('関門: 検査 script と locale を同じ PR で変えると赤', r.status === 1 && findings(r, (v) => v.kind === 'gate').length === 1, summarize(r));
  }
  {
    const dir = makeRepo('gate-first', { withGlossary: false });
    const base = git(dir, 'rev-parse', 'HEAD');
    cpSync(path.join(root, 'docs', 'i18n'), path.join(dir, 'docs', 'i18n'), { recursive: true });
    setValue(dir, 'de', 'common.save', 'Speichern!');
    commitAll(dir, 'first PR');
    const r = run(dir, ['--base', base]);
    check('関門: base に正本が無い PR（初版）は関門 1 をかけない', r.status === 0 && findings(r, (v) => v.kind === 'gate').length === 0, summarize(r));
  }
  {
    const dir = makeRepo('gate-generated');
    const base = git(dir, 'rev-parse', 'HEAD');
    setValue(dir, 'ja', 'common.ok_new_key_for_fixture', 'アセットを開く');
    for (const l of LANGS.filter((x) => x !== 'ja')) setValue(dir, l, 'common.ok_new_key_for_fixture', { en: 'Open asset', de: 'Asset öffnen', es: 'Abrir recurso', fr: 'Ouvrir la ressource', id: 'Buka aset', ko: '에셋 열기', th: 'เปิดทรัพยากร', vi: 'Mở tài nguyên', zh: '打开素材', 'zh-TW': '開啟素材' }[l]);
    run(dir, ['--write']);
    commitAll(dir, 'locale and generated');
    const changed = git(dir, 'diff', '--name-only', base, 'HEAD');
    const r = run(dir, ['--base', base]);
    check('関門: 生成物と locale を一緒に変える PR は通る', r.status === 0 && changed.includes('editor-glossary.bindings.json'), summarize(r));
  }

  // ───────────── 新しいキーに例外が要るとき（2 段の PR） ─────────────
  {
    const dir = makeRepo('two-step');
    const base1 = git(dir, 'rev-parse', 'HEAD');
    const KEY = 'poiio.fixture_new_map_key';
    const vals = { de: 'Karte öffnen', en: 'Open map', es: 'Abrir mapa', fr: 'Ouvrir la carte', id: 'Buka peta', ja: '地図を開く', ko: 'Open map', th: 'เปิดแผนที่', vi: 'Mở bản đồ', zh: '打开地图', 'zh-TW': '開啟地圖' };
    // 1 段目: 正本だけの PR で、まだ無いキーへの例外を足す → 警告で緑
    editExceptions(dir, (e) => e.exceptions.push({ type: 'untranslated', concept: 'map', locale: 'ko', key: KEY, value: 'Open map', reason: 'fixture: 未翻訳' }));
    run(dir, ['--write']);
    const c1 = commitAll(dir, 'glossary first');
    const r1 = run(dir, ['--base', base1]);
    check('2 段: 正本だけの PR で、まだ無いキーへの例外を足すと緑（警告）', r1.status === 0 && (r1.report?.warnings ?? []).some((w) => w.kind === 'pending-key' && w.key === KEY) && /例外を足した/.test(r1.report?.glossaryChangeSummary ?? ''), summarize(r1));
    // 2 段目: locale の PR でキーを足す → 例外が使われて緑・警告なし
    for (const l of LANGS) setValue(dir, l, KEY, vals[l]);
    run(dir, ['--write']);
    commitAll(dir, 'locale second');
    const r2 = run(dir, ['--base', c1]);
    check('2 段: locale の PR でキーを足すと緑（例外が使われ、警告なし）', r2.status === 0 && (r2.report?.warnings ?? []).filter((w) => w.key === KEY).length === 0 && (r2.report?.counts?.suppressedByType?.untranslated ?? 0) > 0, summarize(r2));
    // 例外なしでキーだけ足すと赤（ko の必須形の不足）
    const dir2 = makeRepo('two-step-missing');
    for (const l of LANGS) setValue(dir2, l, KEY, vals[l]);
    run(dir2, ['--write']);
    const r3 = run(dir2);
    check('2 段: 例外を先に足さずにキーを足すと赤', r3.status === 1 && findings(r3, (v) => v.key === KEY && v.lang === 'ko' && v.kind === 'required').length === 1, summarize(r3));
  }

  // ───────────── 関門で守る対象（検査を外せるファイル） ─────────────
  for (const [label, mutate] of [
    ['package.json の smoke:editor-glossary', (dir) => { const f = path.join(dir, 'package.json'); const p = readJson(f); delete p.scripts['smoke:editor-glossary']; writeJson(f, p); }],
    ['ci/test-exclusions.json', (dir) => { const f = path.join(dir, 'ci', 'test-exclusions.json'); const p = readJson(f); p.smoke.push({ name: 'editor-glossary', kind: 'excluded', reason: 'x', issue: '#0' }); writeJson(f, p); }],
    ['検査を動かす workflow', (dir) => writeFileSync(path.join(dir, '.github', 'workflows', 'test.yml'), 'name: Tests\non: workflow_dispatch\n')],
  ]) {
    const dir = makeRepo('gate-runner');
    const base = git(dir, 'rev-parse', 'HEAD');
    mutate(dir);
    setValue(dir, 'de', 'common.save', 'Speichern!');
    commitAll(dir, 'runner and locale');
    const r = run(dir, ['--base', base]);
    check(`関門: ${label} と locale を同じ PR で変えると赤`, r.status === 1 && findings(r, (v) => v.kind === 'gate').length === 1, summarize(r));
    const dir2 = makeRepo('gate-runner-only');
    const base2 = git(dir2, 'rev-parse', 'HEAD');
    mutate(dir2);
    commitAll(dir2, 'runner only');
    const r2 = run(dir2, ['--base', base2]);
    check(`関門: ${label} だけを変えた PR は緑で、要約が出る`, r2.status === 0 && /検査を動かす側/.test(r2.report?.glossaryChangeSummary ?? ''), summarize(r2));
  }
  {
    const dir = makeRepo('gate-pkg-other');
    const base = git(dir, 'rev-parse', 'HEAD');
    const f = path.join(dir, 'package.json');
    const p = readJson(f);
    p.scripts['smoke:new-feature'] = 'node -e 0';
    writeJson(f, p);
    setValue(dir, 'de', 'common.save', 'Speichern!');
    commitAll(dir, 'other script and locale');
    const r = run(dir, ['--base', base]);
    check('関門: package.json の検査と関係ない script と locale を一緒に変える PR は通る', r.status === 0 && !r.report?.glossaryChangeSummary, summarize(r));
  }

  // ───────────── 代表語・構造 ─────────────
  {
    const dir = makeRepo('representative');
    setValue(dir, 'ja', 'navbar.assets', 'アイテム管理');
    run(dir, ['--write']);
    const r = run(dir);
    check('代表語: 根拠キーの値から代表語を消すと赤', r.status === 1 && findings(r, (v) => v.kind === 'representative' && v.concept === 'asset' && v.lang === 'ja').length === 1, summarize(r));
  }
  {
    const addFutureConcept = (dir, { declare = true, key = 'common.future_asset', oldTexts = null } = {}) => {
      editGlossary(dir, (g) => {
        const asset = g.concepts.find((c) => c.id === 'asset');
        const locales = {
          ja: { preferred: '将来', acceptedForms: ['将来'] },
          en: { preferred: 'Future', acceptedForms: ['Future'] },
        };
        g.concepts.push({ ...asset, id: 'future-asset', rootKey: key, requiredLocales: ['ja', 'en'], anchors: { disabled: ['ja', 'en'] }, locales, additionalBindings: [], ...(declare ? { pendingKeys: [key] } : {}), ...(oldTexts ? { pendingTexts: { [key]: oldTexts } } : {}) });
      });
    };
    const dir = makeRepo('pending-root-key');
    addFutureConcept(dir);
    run(dir, ['--write']);
    const r = run(dir);
    check('代表語: 先行登録した未導入の根拠キーは pending-key の警告で緑', r.status === 0 && (r.report?.warnings ?? []).some((w) => w.kind === 'pending-key' && w.type === 'rootKey' && w.concept === 'future-asset' && w.key === 'common.future_asset'), summarize(r));
    setValue(dir, 'ja', 'common.future_asset', '将来');
    const partial = run(dir);
    check('代表語: 先行登録キーが一部の言語だけに現れたら赤', partial.status === 1 && findings(partial, (v) => v.kind === 'structure' && /future-asset.*common\.future_asset.*11 言語/.test(v.message ?? '')).length === 1, summarize(partial));
    const futureValues = { de: 'Zukunft', en: 'Future', es: 'Futuro', fr: 'Avenir', id: 'Masa depan', ja: '将来', ko: '미래', th: 'อนาคต', vi: 'Tương lai', zh: '未来', 'zh-TW': '未來' };
    for (const l of LANGS) setValue(dir, l, 'common.future_asset', futureValues[l]);
    run(dir, ['--write']);
    const r2 = run(dir);
    check('代表語: 先行登録キーを 11 言語へ足すと警告が消えて代表語を検査する', r2.status === 0 && !(r2.report?.warnings ?? []).some((w) => w.kind === 'pending-key' && w.key === 'common.future_asset'), summarize(r2));
    check('代表語: 11 言語にそろった先行登録キーは消し待ち（unused-pending-key）の警告を出す', (r2.report?.warnings ?? []).some((w) => w.kind === 'unused-pending-key' && w.concept === 'future-asset' && w.key === 'common.future_asset'), summarize(r2));

    // 先行登録した根拠キーが locale に既にあって文言が旧い間: 旧文言の全文を pendingTexts に記録したときだけ、記録どおりのあいだ警告にとどめる
    const oldTexts = { de: 'Alt', en: 'Old wording', es: 'Viejo', fr: 'Ancien', id: 'Lama', ja: '旧文言', ko: '옛 문구', th: 'เก่า', vi: 'Cũ', zh: '旧文', 'zh-TW': '舊文' };
    const setAll = (d, texts) => { for (const l of LANGS) setValue(d, l, 'common.future_asset', texts[l]); };
    const wrongTexts = { ...oldTexts, ja: '的外れ', en: 'Wrong wording' };
    const wrongAll = Object.fromEntries(LANGS.map((l) => [l, `誤り ${l}`]));
    const frozen = makeRepo('pending-text-frozen');
    addFutureConcept(frozen, { oldTexts });
    setAll(frozen, oldTexts);
    run(frozen, ['--write']);
    const rf = run(frozen);
    const staleWarn = (rf.report?.warnings ?? []).filter((w) => w.kind === 'pending-key' && w.type === 'rootKeyText' && w.concept === 'future-asset' && w.key === 'common.future_asset');
    check('旧文言: 記録どおり 11 言語が旧文言のままなら警告（rootKeyText）で緑', rf.status === 0 && staleWarn.length === 1, summarize(rf));
    check('旧文言: 記録どおりのあいだは消し待ち（unused-pending-key）にしない', !(rf.report?.warnings ?? []).some((w) => w.kind === 'unused-pending-key' && w.key === 'common.future_asset'), summarize(rf));
    setValue(frozen, 'ja', 'common.future_asset', wrongTexts.ja);
    const rw = run(frozen);
    check('旧文言: 旧文言から別の誤った文言に変えると赤（11 言語で代表語を検査）', rw.status === 1 && findings(rw, (v) => v.kind === 'representative' && v.concept === 'future-asset' && v.lang === 'ja').length === 1 && findings(rw, (v) => v.kind === 'representative' && v.concept === 'future-asset' && v.lang === 'en').length === 1, summarize(rw));
    check('旧文言: 変えた後は警告（rootKeyText）に逃がさない', !(rw.report?.warnings ?? []).some((w) => w.type === 'rootKeyText' && w.concept === 'future-asset'), summarize(rw));
    setAll(frozen, futureValues);
    setValue(frozen, 'en', 'common.future_asset', oldTexts.en);
    const rp = run(frozen);
    check('旧文言: 10 言語だけ直して 1 言語が旧文言のままなら赤', rp.status === 1 && findings(rp, (v) => v.kind === 'representative' && v.concept === 'future-asset' && v.lang === 'en').length === 1, summarize(rp));
    setAll(frozen, futureValues);
    run(frozen, ['--write']);
    const rd = run(frozen);
    check('旧文言: 11 言語とも直すと緑で、消し待ち（unused-pending-key）の警告を出す', rd.status === 0 && (rd.report?.warnings ?? []).some((w) => w.kind === 'unused-pending-key' && w.concept === 'future-asset') && !(rd.report?.warnings ?? []).some((w) => w.type === 'rootKeyText' && w.concept === 'future-asset'), summarize(rd));
    // 記録のない新しい先行登録キーを誤った文言で足すと赤
    const wrong = makeRepo('pending-text-new-wrong');
    addFutureConcept(wrong);
    setAll(wrong, wrongAll);
    run(wrong, ['--write']);
    const rn = run(wrong);
    check('旧文言: 記録のない先行登録キーを誤った文言で 11 言語へ足すと赤', rn.status === 1 && findings(rn, (v) => v.kind === 'representative' && v.concept === 'future-asset').length === 2 && !(rn.report?.warnings ?? []).some((w) => w.type === 'rootKeyText' && w.concept === 'future-asset'), summarize(rn));
    // 記録した旧文言が 11 言語そろっていない・pendingKeys に無いキーは構造エラー
    const bad = makeRepo('pending-text-incomplete');
    addFutureConcept(bad, { oldTexts: { ja: '旧文言' } });
    const rb = run(bad);
    check('旧文言: pendingTexts に 11 言語の全文が無ければ構造エラー', rb.status === 1 && findings(rb, (v) => v.kind === 'structure' && /pendingTexts common\.future_asset に旧文言が無い言語/.test(v.message ?? '')).length === 1, summarize(rb));

    // locale にまだ無いキーの文言は記録できない（未来の文言が検査されなくなるため）
    const futureKey = makeRepo('pending-text-future-key');
    addFutureConcept(futureKey, { oldTexts: wrongAll });
    const rfk = run(futureKey);
    check('旧文言: locale のどの言語にも無いキーを pendingTexts に記録すると構造エラー', rfk.status === 1 && findings(rfk, (v) => v.kind === 'structure' && /pendingTexts common\.future_asset が locale のどの言語にも無い/.test(v.message ?? '')).length === 1, summarize(rfk));
    // pendingKeys に無いキーの記録は構造エラー
    const notPending = makeRepo('pending-text-not-pending');
    addFutureConcept(notPending);
    editGlossary(notPending, (g) => { g.concepts.find((c) => c.id === 'future-asset').pendingTexts = { 'common.save': wrongAll }; });
    const rnp = run(notPending);
    check('旧文言: pendingKeys に無いキーを pendingTexts に記録すると構造エラー', rnp.status === 1 && findings(rnp, (v) => v.kind === 'structure' && /pendingTexts common\.save は pendingKeys に無い/.test(v.message ?? '')).length === 1, summarize(rnp));
    // 文言が誤っていて赤のときは、消し待ち（unused-pending-key）の案内を出さない
    check('旧文言: 誤った文言で赤のときは unused-pending-key を出さない（記録なし）', !(rn.report?.warnings ?? []).some((w) => w.kind === 'unused-pending-key' && w.concept === 'future-asset'), summarize(rn));
    check('旧文言: 誤った文言で赤のときは unused-pending-key を出さない（記録あり）', !(rw.report?.warnings ?? []).some((w) => w.kind === 'unused-pending-key' && w.concept === 'future-asset'), summarize(rw));
    // 新しい概念の先行登録・旧文言の記録も、関門の要約（緩める変更）に出る
    const gateNew = makeRepo('pending-text-gate-summary');
    const baseNew = git(gateNew, 'rev-parse', 'HEAD');
    addFutureConcept(gateNew, { key: 'common.save', oldTexts });
    run(gateNew, ['--write']);
    commitAll(gateNew, 'glossary new concept');
    const rgs = run(gateNew, ['--base', baseNew]);
    const sum = rgs.report?.glossaryChangeSummary ?? '';
    check('旧文言: 新しい概念の pendingKeys・pendingTexts が関門の要約に出る', /pendingKeys に先行登録した: future-asset: common\.save/.test(sum) && /旧文言のまま先行登録できるようにした（pendingTexts）: future-asset: common\.save ja: 旧文言/.test(sum), summarize(rgs) + sum.slice(0, 400));

    const undeclared = makeRepo('pending-root-key-undeclared');
    addFutureConcept(undeclared, { declare: false });
    const r3 = run(undeclared);
    check('代表語: 先行登録のない未導入の根拠キーは構造エラー', r3.status === 1 && findings(r3, (v) => v.kind === 'structure' && /future-asset: rootKey common\.future_asset が locale に無い/.test(v.message ?? '')).length === 1 && !(r3.report?.warnings ?? []).some((w) => w.key === 'common.future_asset'), summarize(r3));

    const missing = makeRepo('existing-root-key-missing-one-locale');
    const deFile = localePath(missing, 'de');
    const deJson = readJson(deFile);
    delete deJson.navbar.assets;
    writeJson(deFile, deJson);
    const r5 = run(missing);
    check('代表語: 既存の根拠キーが 1 言語だけ欠けたら、その言語の代表語の違反として赤', r5.status === 1 && findings(r5, (v) => v.kind === 'representative' && v.concept === 'asset' && v.lang === 'de').length === 1, summarize(r5));

    const typo = makeRepo('existing-root-key-typo');
    editGlossary(typo, (g) => { g.concepts.find((c) => c.id === 'asset').rootKey = 'navbar.asssets'; });
    const r4 = run(typo);
    check('代表語: 既存の根拠キーの誤記は警告にせず構造エラー', r4.status === 1 && findings(r4, (v) => v.kind === 'structure' && /asset: rootKey navbar\.asssets が locale に無い/.test(v.message ?? '')).length === 1 && !(r4.report?.warnings ?? []).some((w) => w.key === 'navbar.asssets'), summarize(r4));
  }
  {
    const dir = makeRepo('missing-lang');
    rmSync(path.join(dir, 'public', 'locales', 'th'), { recursive: true });
    const r = run(dir);
    check('構造: 11 言語の脱落は赤', r.status === 1 && findings(r, (v) => v.kind === 'structure' && /th/.test(v.message)).length > 0, summarize(r));
  }
  {
    const dir = makeRepo('dup-key');
    const file = localePath(dir, 'de');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/^\{\n/, '{\n  "navbar": {},\n'));
    const r = run(dir);
    check('構造: locale の重複キーは赤', r.status === 1 && findings(r, (v) => v.kind === 'structure' && /duplicate/i.test(v.message)).length > 0, summarize(r));
  }
  {
    const dir = makeRepo('dup-key-glossary');
    const file = path.join(dir, 'docs', 'i18n', 'editor-glossary.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/^\{\n/, '{\n  "version": 1,\n'));
    const r = run(dir);
    check('構造: 正本の重複キーは赤', r.status === 1 && findings(r, (v) => v.kind === 'structure' && /duplicate/i.test(v.message)).length > 0, summarize(r));
  }
  {
    const dir = makeRepo('non-string');
    setValue(dir, 'fr', 'common.save', 42);
    const r = run(dir);
    check('構造: 文字列でない leaf は赤', r.status === 1 && findings(r, (v) => v.kind === 'structure' && /common\.save/.test(v.message)).length > 0, summarize(r));
  }
  {
    const dir = makeRepo('schema');
    editGlossary(dir, (g) => g.concepts.find((c) => c.id === 'map').locales.de.acceptedForms.push(''));
    const r = run(dir);
    check('構造: 正本の空語は赤', r.status === 1 && findings(r, (v) => v.kind === 'structure' && /空の文字列/.test(v.message)).length === 1, summarize(r));
    const dir2 = makeRepo('concept-dup');
    editGlossary(dir2, (g) => g.concepts.push({ ...g.concepts[0] }));
    const r2 = run(dir2);
    check('構造: 概念 ID の重複は赤', r2.status === 1 && findings(r2, (v) => v.kind === 'structure' && /概念 ID の重複/.test(v.message)).length === 1, summarize(r2));
    const dir3 = makeRepo('exception-glob');
    editExceptions(dir3, (e) => e.exceptions.push({ type: 'omission', concept: 'map', locale: 'de', key: 'mapedit.*', value: 'x', reason: 'fixture' }));
    const r3 = run(dir3);
    check('構造: glob の例外は赤', r3.status === 1 && findings(r3, (v) => v.kind === 'structure' && /glob/.test(v.message)).length === 1, summarize(r3));
  }
  {
    const dir = makeRepo('stale');
    const file = path.join(dir, 'docs', 'i18n', 'editor-glossary.md');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n手で足した行\n`);
    const r = run(dir);
    check('構造: 生成物の古さ（md の手編集）は赤', r.status === 1 && findings(r, (v) => v.kind === 'generated').length === 1, summarize(r));
    run(dir, ['--write']);
    const r2 = run(dir);
    check('構造: --write で生成物を書き直すと緑（locale と正本には書かない）', r2.status === 0 && git(dir, 'status', '--porcelain').split('\n').filter(Boolean).every((l) => !/locales|editor-glossary\.json|exceptions/.test(l)), summarize(r2));
  }
  {
    const dir = makeRepo('parity');
    setValue(dir, 'ko', 'common.save', '');
    setValue(dir, 'vi', 'common.cancel', undefined);
    const p = spawnSync(process.execPath, [path.join(dir, 'scripts', 'editor-locale-parity.mjs')], { encoding: 'utf8' });
    check('構造: 空値・キーの脱落は parity で赤', p.status === 1 && /empty: common\.save/.test(p.stderr) && /missing: common\.cancel/.test(p.stderr), p.stderr);
  }

  // ───────────── CI の最終判定への伝播 ─────────────
  {
    const dir = makeRepo('ci');
    writeJson(path.join(dir, 'package.json'), { name: 'fixture', private: true, scripts: { 'smoke:editor-glossary': 'node scripts/editor-glossary-check.mjs' } });
    mkdirSync(path.join(dir, 'ci'), { recursive: true });
    writeJson(path.join(dir, 'ci', 'test-exclusions.json'), { schema: 1, policy: 'fixture', smoke: [], e2e: [] });
    const smokes = (tag) => {
      const rep = path.join(dir, `smoke-report-${tag}.json`);
      const a = spawnSync(process.execPath, [path.join(root, 'scripts', 'ci', 'run-smokes.mjs'), '--root', dir, '--report', rep], { encoding: 'utf8', env });
      const b = spawnSync(process.execPath, [path.join(root, 'scripts', 'ci', 'judge-test-results.mjs'), 'smoke', '--root', dir, '--report', rep], { encoding: 'utf8', env });
      return { run: a, judge: b };
    };
    const green = smokes('green');
    check('CI: 緑の状態では最終判定が緑', green.judge.status === 0, green.judge.stdout + green.judge.stderr);
    setValue(dir, 'ja', 'navbar.assets', '資産管理');
    const red = smokes('red');
    check('CI: 用語検査の失敗が最終判定の失敗に伝わる', red.run.status === 0 && red.judge.status !== 0, red.judge.stdout + red.judge.stderr);
  }
} finally {
  for (const d of tmpRoots) rmSync(d, { recursive: true, force: true });
}

console.log(`\neditor-glossary fixtures: ${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
