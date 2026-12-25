#!/usr/bin/env node
// 名前を使っている最上位の宣言を出す:  node who-uses.mjs out/MapEdit.analysis.json name1 name2 …
import { readFileSync } from 'node:fs';
const [, , json, ...names] = process.argv;
const a = JSON.parse(readFileSync(json, 'utf8'));
for (const n of names) {
    const users = a.decls.filter((d) => d.reads.includes(n) || d.writes.includes(n))
        .map((d) => `${d.start}${d.writes.includes(n) ? 'W' : ''}:${d.names[0] ?? d.kind + '(' + d.sub + ')'}`);
    const tpl = a.templateUses[n]?.length ?? 0;
    console.log(`${n}: [${users.length}] ${users.join(' ')}${tpl ? `  | template ${tpl}: ${[...new Set(a.templateUses[n])].slice(0, 12).join(',')}` : ''}`);
}
