#!/usr/bin/env node
// 役ごとの「動かす行数」（宣言の前の注釈・空行を、その宣言に付けて数える）と、連続した塊の数を出す。
//   node role-lines.mjs out/MapEdit.analysis.json roles.MapEdit.json
import { readFileSync } from 'node:fs';
const [, , analysisPath, rolesPath] = process.argv;
const a = JSON.parse(readFileSync(analysisPath, 'utf8'));
const r = JSON.parse(readFileSync(rolesPath, 'utf8'));
const decls = a.decls.filter((d) => d.kind !== 'import').sort((x, y) => x.start - y.start);
const lastImportEnd = Math.max(...a.decls.filter((d) => d.kind === 'import').map((d) => d.end));
const roleOf = (line) => r.script.find(([s, e]) => line >= s && line <= e)?.[2];
const lineRole = new Map();
let prevEnd = lastImportEnd;
for (const d of decls) {
    const role = roleOf(d.start);
    for (let i = Math.min(prevEnd + 1, d.start); i <= d.end; i += 1) if (!lineRole.has(i)) lineRole.set(i, role);
    prevEnd = Math.max(prevEnd, d.end);
}
const tplRole = new Map();
for (const [s, e, k] of r.template ?? []) for (let i = s; i <= e; i += 1) tplRole.set(i, k);
const count = (map) => { const c = {}; for (const k of map.values()) c[k] = (c[k] ?? 0) + 1; return c; };
const chunks = (map) => { const c = {}; let prev = null; let prevLine = -2; for (const [line, k] of [...map].sort((x, y) => x[0] - y[0])) { if (k !== prev || line !== prevLine + 1) c[k] = (c[k] ?? 0) + 1; prev = k; prevLine = line; } return c; };
const sc = count(lineRole); const tc = count(tplRole); const ch = chunks(lineRole);
console.log('role\tscript\ttemplate\t計\tscript の塊');
let ts = 0; let tt = 0;
for (const k of Object.keys(r.labels)) { ts += sc[k] ?? 0; tt += tc[k] ?? 0; console.log([k, sc[k] ?? 0, tc[k] ?? 0, (sc[k] ?? 0) + (tc[k] ?? 0), ch[k] ?? 0].join('\t')); }
console.log(`計\t${ts}\t${tt}\t${ts + tt}\t（import ${lastImportEnd} 行・script の残り ${a.blocks.script.lines - lastImportEnd - ts} 行は末尾と区切り）`);
