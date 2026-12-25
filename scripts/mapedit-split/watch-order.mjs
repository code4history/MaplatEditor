#!/usr/bin/env node
// 監視（watch）と寿命のフック（onMounted など）の登録の順を、役つきで並べる。
// 役の塊を 1 つの composable にまとめると、登録の順が入れ替わる組（同じ名前を読む・役が違う）を出す。
//   node watch-order.mjs out/MapEdit.analysis.json roles.MapEdit.json
import { readFileSync } from 'node:fs';
const [, , analysisPath, rolesPath] = process.argv;
const a = JSON.parse(readFileSync(analysisPath, 'utf8'));
const r = JSON.parse(readFileSync(rolesPath, 'utf8'));
const roleOf = (line) => r.script.find(([s, e]) => line >= s && line <= e)?.[2];
const kindOf = new Map();
for (const d of a.decls) for (const n of d.names) kindOf.set(n, d.kind);
const reactive = (n) => ['state', 'computed', 'composable'].includes(kindOf.get(n));
const ws = a.decls.filter((d) => d.kind === 'watch' || d.kind === 'lifecycle').sort((x, y) => x.start - y.start);
for (const w of ws) console.log(`${w.start}-${w.end}\t${w.kind}(${w.sub})\t${roleOf(w.start)}\t読む: ${w.reads.filter(reactive).slice(0, 8).join(' ')}`);
const watches = ws.filter((w) => w.kind === 'watch');
console.log('\n同じ反応する名前を読む監視の組（役が違うもの）:');
let pairs = 0;
for (let i = 0; i < watches.length; i += 1) for (let j = i + 1; j < watches.length; j += 1) {
    const x = watches[i]; const y = watches[j];
    if (roleOf(x.start) === roleOf(y.start)) continue;
    const shared = x.reads.filter((n) => reactive(n) && y.reads.includes(n) && !['t', 'i18next'].includes(n));
    if (!shared.length) continue;
    pairs += 1;
    console.log(`  ${x.start}(${roleOf(x.start)}) と ${y.start}(${roleOf(y.start)}): ${shared.join(' ')}`);
}
console.log(`計 ${pairs} 組 / 監視 ${watches.length} 個`);
