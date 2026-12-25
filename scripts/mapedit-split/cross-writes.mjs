#!/usr/bin/env node
// 役の外から書かれる状態（ref・reactive・let）を、役ごとに並べる。分ける前に「口」に替える必要がある所。
//   node cross-writes.mjs out/MapEdit.analysis.json roles.MapEdit.json
import { readFileSync } from 'node:fs';
const [, , analysisPath, rolesPath] = process.argv;
const a = JSON.parse(readFileSync(analysisPath, 'utf8'));
const r = JSON.parse(readFileSync(rolesPath, 'utf8'));
const roleOfLine = (line) => r.script.find(([s, e]) => line >= s && line <= e)?.[2];
const decls = a.decls.filter((d) => d.kind !== 'import');
const owner = new Map(); const kind = new Map();
for (const d of decls) for (const n of d.names) { owner.set(n, roleOfLine(d.start)); kind.set(n, d.kind); }
const table = new Map(); // owner role -> name -> Set(writer role:decl)
let total = 0; const names = new Set();
for (const d of decls) {
    const w = roleOfLine(d.start);
    for (const n of d.writes) {
        const o = owner.get(n);
        if (!o || o === w) continue;
        const byName = table.get(o) ?? new Map();
        const set = byName.get(n) ?? new Set();
        set.add(`${w}:${d.names[0] ?? `${d.kind}@${d.start}`}`);
        byName.set(n, set); table.set(o, byName); total += 1; names.add(n);
    }
}
for (const [o, byName] of [...table].sort((x, y) => y[1].size - x[1].size)) {
    console.log(`\n[${o}] 外から書かれる名前 ${byName.size}`);
    for (const [n, set] of byName) console.log(`  ${n} (${kind.get(n)}) ← ${[...set].join(', ')}`);
}
console.log(`\n合計: 役の外から書かれる名前 ${names.size}・書き込みの組（宣言×名前） ${total}`);
// let（反応しない寿命つきの変数）の一覧
const lets = decls.filter((d) => d.kind === 'let');
const byRole = new Map();
for (const d of lets) byRole.set(roleOfLine(d.start), [...(byRole.get(roleOfLine(d.start)) ?? []), d.names[0]]);
console.log(`\nlet ${lets.length} 個:`);
for (const [k, v] of byRole) console.log(`  ${k} (${v.length}): ${v.join(' ')}`);
