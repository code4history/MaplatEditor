#!/usr/bin/env node
// テンプレートの塊ごとに、使っている script の名前を役で分けて数える（子コンポーネントにするときに要る口）。
//   node template-deps.mjs out/MapEdit.analysis.json roles.MapEdit.json [--names]
import { readFileSync } from 'node:fs';
const [, , analysisPath, rolesPath, flag] = process.argv;
const a = JSON.parse(readFileSync(analysisPath, 'utf8'));
const r = JSON.parse(readFileSync(rolesPath, 'utf8'));
const roleOfLine = (line) => r.script.find(([s, e]) => line >= s && line <= e)?.[2];
const owner = new Map(); const kind = new Map();
for (const d of a.decls) for (const n of d.names) { owner.set(n, d.kind === 'import' ? 'import' : roleOfLine(d.start)); kind.set(n, d.kind); }
const blocks = r.templateBlocks;
for (const [name, s, e] of blocks) {
    const byRole = new Map();
    let uses = 0;
    for (const [n, linesUsed] of Object.entries(a.templateUses)) {
        const hit = linesUsed.filter((l) => l >= s && l <= e).length;
        if (!hit) continue;
        uses += hit;
        const o = owner.get(n);
        byRole.set(o, [...(byRole.get(o) ?? []), n]);
    }
    const total = [...byRole].filter(([o]) => o !== 'import').reduce((acc, [, ns]) => acc + ns.length, 0);
    console.log(`\n${name} ${s}–${e}（${e - s + 1} 行）: script の名前 ${total}・部品 ${byRole.get('import')?.length ?? 0}・参照 ${uses}`);
    for (const [o, ns] of [...byRole].sort((x, y) => y[1].length - x[1].length)) {
        if (o === 'import') continue;
        console.log(`  ${o} ${ns.length}${flag === '--names' ? `: ${ns.join(' ')}` : ''}`);
    }
}
