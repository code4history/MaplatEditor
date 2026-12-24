// エディタUIロケールの整合性チェック。
// public/locales/ 配下の全言語について、jaとのキー完全一致・空値なし・
// i18next補間プレースホルダ({{...}})の保持を検証する。
// 複数形（i18next の `キー_one` など）は、ja に `キー_other` があるキーについて、言語ごとに Intl.PluralRules の形を過不足なく持つ
// （英独は one/other・西仏は one/many/other・日本語など単数形の無い言語は other だけ）。足りない形も、使われない形（余分な _few・_zero など）も不合格。
// 複数形のキーのプレースホルダは other の部分集合でよい。
// 使い方: node scripts/editor-locale-parity.mjs
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const localesDir = path.resolve(new URL('..', import.meta.url).pathname, 'public/locales');
const langs = readdirSync(localesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

const load = (lang) => JSON.parse(readFileSync(path.join(localesDir, lang, 'translation.json'), 'utf8'));
const flatten = (obj, prefix = '') =>
  Object.entries(obj).flatMap(([key, value]) =>
    typeof value === 'object' && value !== null ? flatten(value, `${prefix}${key}.`) : [[`${prefix}${key}`, value]]
  );

const ja = new Map(flatten(load('ja')));
const jaKeys = [...ja.keys()].sort();
const placeholderList = (value) => (String(value).match(/\{\{[^}]+\}\}/g) ?? []).sort();
const placeholders = (value) => placeholderList(value).join(',');
const PLURAL_SUFFIX = /_(zero|one|two|few|many)$/;
// ja の `_other` のうち {{count}} を使うものが複数形（`label_other` や `load_error_reason_other` のような名前だけの _other は複数形ではない）
const pluralBases = [...ja.entries()]
  .filter(([key, value]) => key.endsWith('_other') && String(value).includes('{{count}}'))
  .map(([key]) => key.slice(0, -'_other'.length));
/** その言語で使われる複数形の形（Intl.PluralRules）。例: en は one,other・es は one,many,other・ja は other */
const pluralCategories = (lang) => new Intl.PluralRules(lang).resolvedOptions().pluralCategories;
/** 複数形の形のキー（`キー_one`）で、ja に同じキーの `_other` があるものか。ある場合の `_other` のキーを返す */
const pluralOtherKey = (key) => (PLURAL_SUFFIX.test(key) && ja.has(key.replace(PLURAL_SUFFIX, '_other')) ? key.replace(PLURAL_SUFFIX, '_other') : null);

let failed = false;
for (const lang of langs) {
  const entries = new Map(flatten(load(lang)));
  const keys = [...entries.keys()].sort();
  const missing = jaKeys.filter((key) => !entries.has(key));
  const extra = keys.filter((key) => !ja.has(key) && !pluralOtherKey(key));
  const empty = jaKeys.filter((key) => entries.has(key) && String(entries.get(key)).trim() === '');
  const brokenPlaceholders = jaKeys.filter(
    (key) => entries.has(key) && placeholders(ja.get(key)) !== placeholders(entries.get(key))
  );
  // 複数形の形のキーは、other と同じか、その一部のプレースホルダだけを持つ（単数形は「1 点」のように個数を書かなくてよい）
  const brokenPluralPlaceholders = keys.filter((key) => {
    const other = pluralOtherKey(key);
    if (!other || ja.has(key)) return false;
    const allowed = new Set(placeholderList(ja.get(other)));
    return !placeholderList(entries.get(key)).every((item) => allowed.has(item));
  });
  // 複数形の形: 必要な形が欠けている・その言語で使われない形が余分にある
  const required = new Set(pluralBases.flatMap((base) => pluralCategories(lang).map((category) => `${base}_${category}`)));
  const missingPlural = [...required].filter((key) => !entries.has(key));
  const unusedPlural = keys.filter((key) => !required.has(key) && pluralOtherKey(key) !== null && !ja.has(key));
  const problems = [];
  if (missingPlural.length) problems.push(`missing plural forms (${pluralCategories(lang).join('/')}): ${missingPlural.join(', ')}`);
  if (unusedPlural.length) problems.push(`unused plural forms (${pluralCategories(lang).join('/')}): ${unusedPlural.join(', ')}`);
  if (missing.length) problems.push(`missing: ${missing.join(', ')}`);
  if (extra.length) problems.push(`extra: ${extra.join(', ')}`);
  if (empty.length) problems.push(`empty: ${empty.join(', ')}`);
  if (brokenPlaceholders.length) problems.push(`placeholder mismatch: ${brokenPlaceholders.join(', ')}`);
  if (brokenPluralPlaceholders.length) problems.push(`plural placeholder mismatch: ${brokenPluralPlaceholders.join(', ')}`);
  if (problems.length) {
    failed = true;
    console.error(`NG ${lang}\n  ${problems.join('\n  ')}`);
  } else {
    console.log(`OK ${lang} (${keys.length} keys)`);
  }
}
if (failed) process.exit(1);
console.log(`Editor locale parity check passed for ${langs.length} languages`);
