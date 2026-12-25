// メルカトルタイルを作った後に地図を変えたかどうかの印（wmtsHash）の smoke。
//   ・判定の表: 同じ印は何も言わない・違う印は「古い」・印が無いときは言い切らない・タイルが無いときは何も言わない
//   ・印は保存する項目に入っている（保存で消えない）。配る地図 JSON（ZIP・アプリの書き出し）には書かない
//   ・文は全言語にある。日時は今の言語で組む
// 画面に出る様子（保存して開き直す・対応点を変える・元に戻す）は tests/e2e/merc-tile-stamp.spec.ts が確かめる。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { formatTileCreatedAt, tileStampOf, tileStampState } from '../src/views/mapedit/tileStamp.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// 判定の表
assert.equal(tileStampState(false, 'a', 'a'), 'none', 'タイルが無いときは何も言わない');
assert.equal(tileStampState(true, 'a', undefined), 'none', '今の三角網が作れないときは何も言わない');
assert.equal(tileStampState(true, 'a', 'a'), 'fresh');
assert.equal(tileStampState(true, 'a', 'b'), 'stale');
assert.equal(tileStampState(true, undefined, 'b'), 'unknown', '印が無い（古い地図）');
assert.equal(tileStampState(true, '', 'b'), 'unknown');

// 文: 古い → 作り直していません（警告）／分からない → 言い切らない（info）に作った日時を添える
const t = (key, params) => `${key}${params ? JSON.stringify(params) : ''}`;
const stale = tileStampOf(true, 'a', 'b', 1_700_000_000_000, t, 'ja');
assert.equal(stale.state, 'stale');
assert.equal(stale.items.length, 1);
assert.equal(stale.items[0].severity, 'warning');
assert.equal(stale.items[0].message, 'mbtiles.tiles_stale');
const unknown = tileStampOf(true, undefined, 'b', Date.UTC(2026, 11, 25, 3, 47), t, 'ja');
assert.equal(unknown.state, 'unknown');
assert.equal(unknown.items[0].severity, 'info', '言い切らないので警告にしない');
assert.match(unknown.items[0].message, /^mbtiles\.tiles_unknown\{"date":"[^"]+"\}$/);
assert.equal(tileStampOf(true, 'a', 'a', 1, t, 'ja').items.length, 0);
assert.equal(tileStampOf(false, undefined, 'a', undefined, t, 'ja').items.length, 0);
assert.equal(tileStampOf(true, undefined, 'b', undefined, t, 'ja').items[0].message, 'mbtiles.tiles_unknown{"date":"—"}', '日時が読めなくても、文は壊れない');
assert.notEqual(formatTileCreatedAt(Date.UTC(2026, 11, 25, 3, 47), 'ja'), formatTileCreatedAt(Date.UTC(2026, 11, 25, 3, 47), 'en'), '日時は今の言語で組む');
assert.equal(formatTileCreatedAt(undefined, 'ja'), '');

// 保存する項目に入っている。配る JSON には書かない
const store = read('electron/utils/store_handler.ts');
assert.match(store, /const keys: \(keyof HistMapStore\)\[\] = \[[\s\S]*?"wmtsHash",[\s\S]*?\];/, 'wmtsHash は保存する項目');
assert.match(store, /wmtsHash\?: string;/);
assert.match(read('electron/utils/mapDownloadZip.ts'), /delete \(compiled as any\)\.wmtsHash;/, 'ZIP の map JSON に書かない');
assert.match(read('electron/services/AppExportService.ts'), /delete \(mapJson as any\)\.wmtsHash;/, 'アプリの書き出しの map JSON に書かない');

// 作った日時は、タイルの置き場の tilejson.json を書いた時刻
assert.match(read('electron/services/MbtilesExportService.ts'), /createdAt/);

// 文は全言語にある（日時の差し込み口つき）
const locales = fs.readdirSync(path.join(root, 'public/locales'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
assert.equal(locales.length, 11);
for (const locale of locales) {
  const data = JSON.parse(read(`public/locales/${locale}/translation.json`));
  assert.ok(data.mbtiles?.tiles_stale, `${locale}: tiles_stale`);
  assert.match(String(data.mbtiles?.tiles_unknown ?? ''), /\{\{date\}\}/, `${locale}: tiles_unknown に日時の差し込み口がある`);
}

console.log('tile-stamp smoke: ok');
