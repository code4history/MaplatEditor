#!/usr/bin/env node
// 役の割り当て（roles.*.json）と解析の結果（*.analysis.json）から、役ごとの行数・宣言の数・役をまたぐ依存を出す。
//   node role-stats.mjs out/MapEdit.analysis.json roles.MapEdit.json [--matrix] [--detail <role>]
import { readFileSync } from 'node:fs';
const [, , analysisPath, rolesPath, ...flags] = process.argv;
const a = JSON.parse(readFileSync(analysisPath, 'utf8'));
const r = JSON.parse(readFileSync(rolesPath, 'utf8'));
const roleOfLine = (line) => r.script.find(([s, e]) => line >= s && line <= e)?.[2];
const decls = a.decls.filter((d) => d.kind !== 'import');
const unassigned = decls.filter((d) => !roleOfLine(d.start));
if (unassigned.length) console.error('未割り当て:', unassigned.map((d) => `${d.start}:${d.names[0] ?? d.kind}`).join(' '));
const roleOfName = new Map();
for (const d of decls) for (const n of d.names) roleOfName.set(n, roleOfLine(d.start));
const kindOfName = new Map();
for (const d of decls) for (const n of d.names) kindOfName.set(n, d.kind);
const roles = Object.keys(r.labels);
const stat = Object.fromEntries(roles.map((k) => [k, {
    lines: 0, decls: 0, state: 0, computed: 0, watch: 0, func: 0, let: 0, other: 0,
    readsOut: new Set(), writesOut: new Set(), usedByOthers: new Set(), tplNames: new Set(), ranges: [],
}]));
for (const [s, e, k] of r.script) stat[k].ranges.push(`${s}–${e}`);
for (const d of decls) {
    const k = roleOfLine(d.start);
    if (!k) continue;
    const st = stat[k];
    st.decls += 1;
    if (d.kind === 'state') st.state += d.names.length;
    else if (d.kind === 'computed') st.computed += 1;
    else if (d.kind === 'watch') st.watch += 1;
    else if (d.kind === 'function' || d.kind === 'class') st.func += 1;
    else if (d.kind === 'let') st.let += 1;
    else st.other += 1;
    for (const n of d.reads) { const o = roleOfName.get(n); if (o && o !== k) { st.readsOut.add(n); stat[o].usedByOthers.add(n); } }
    for (const n of d.writes) { const o = roleOfName.get(n); if (o && o !== k) { st.writesOut.add(n); stat[o].usedByOthers.add(n); } }
    if (d.templateUseCount > 0) for (const n of d.names) if (a.templateUses[n]) st.tplNames.add(n);
}
// 行数は、文の行の範囲の和（同じ文の複数の宣言は 1 回だけ数える）
const seen = new Set();
for (const d of decls) {
    const key = `${d.start}-${d.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const k = roleOfLine(d.start);
    if (k) stat[k].lines += d.lines;
}
// テンプレートの行数
const tpl = Object.fromEntries(roles.map((k) => [k, 0]));
const tplLineRole = new Map();
for (const [s, e, k] of r.template ?? []) for (let i = s; i <= e; i += 1) tplLineRole.set(i, k); // 後の範囲が勝つ
for (const k of tplLineRole.values()) tpl[k] += 1;

console.log('role\tlines\ttemplate\tdecls\tstate\tcomputed\twatch\tfunc\tlet\treadsOut\twritesOut\tusedByOthers\ttplNames');
let sum = 0;
for (const k of roles) {
    const s = stat[k];
    sum += s.lines;
    console.log([k, s.lines, tpl[k], s.decls, s.state, s.computed, s.watch, s.func, s.let, s.readsOut.size, s.writesOut.size, s.usedByOthers.size, s.tplNames.size].join('\t'));
}
console.log(`合計 script の宣言の行: ${sum} / template の行: ${[...tplLineRole.keys()].length}`);

if (flags.includes('--matrix')) {
    console.log('\n役 → 役の参照（名前の数。W は書き込みの数）');
    for (const k of roles) {
        const row = new Map();
        for (const d of decls) {
            if (roleOfLine(d.start) !== k) continue;
            for (const n of d.reads) { const o = roleOfName.get(n); if (o && o !== k) { const c = row.get(o) ?? { r: new Set(), w: new Set() }; c.r.add(n); row.set(o, c); } }
            for (const n of d.writes) { const o = roleOfName.get(n); if (o && o !== k) { const c = row.get(o) ?? { r: new Set(), w: new Set() }; c.w.add(n); row.set(o, c); } }
        }
        console.log(`${k}: ${[...row].sort((x, y) => (y[1].r.size + y[1].w.size) - (x[1].r.size + x[1].w.size)).map(([o, c]) => `${o} ${c.r.size}${c.w.size ? `/W${c.w.size}` : ''}`).join(', ')}`);
    }
}
const di = flags.indexOf('--detail');
if (di >= 0) {
    const k = flags[di + 1];
    const s = stat[k];
    console.log(`\n[${k}] ${r.labels[k]}\n 範囲: ${s.ranges.join(' ')}`);
    const group = (set) => {
        const m = new Map();
        for (const n of set) { const o = roleOfName.get(n); m.set(o, [...(m.get(o) ?? []), `${n}${kindOfName.get(n) === 'state' ? '*' : ''}`]); }
        return [...m].map(([o, ns]) => `\n   ${o}: ${ns.join(' ')}`).join('');
    };
    console.log(` 外を読む(${s.readsOut.size}):${group(s.readsOut)}`);
    console.log(` 外へ書く(${s.writesOut.size}):${group(s.writesOut)}`);
    console.log(` 外から使われる(${s.usedByOthers.size}): ${[...s.usedByOthers].join(' ')}`);
    console.log(` テンプレートが使う(${s.tplNames.size}): ${[...s.tplNames].join(' ')}`);
}
