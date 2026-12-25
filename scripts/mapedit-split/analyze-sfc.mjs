#!/usr/bin/env node
// Vue の単一ファイルコンポーネント（<script setup>）の最上位の宣言を数え、互いの依存とテンプレートからの参照を出す。
// 使い方:
//   node analyze-sfc.mjs --repo <clone> --ref <git の ref> --file src/views/MapEdit.vue --out <出力先のディレクトリ>
// checkout は変えない（git show で読む）。typescript と @vue/compiler-sfc は <clone>/node_modules から借りる。
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';

const args = Object.fromEntries(
    process.argv.slice(2).reduce((acc, cur, i, arr) => {
        if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1]]);
        return acc;
    }, []),
);
const repo = args.repo;
const ref = args.ref;
const file = args.file;
const outDir = args.out;
if (!repo || !ref || !file || !outDir) {
    console.error('usage: analyze-sfc.mjs --repo <clone> --ref <ref> --file <path> --out <dir>');
    process.exit(2);
}

const require = createRequire(join(repo, 'package.json'));
const ts = require('typescript');
const pnpmDir = join(repo, 'node_modules/.pnpm');
const sfcDir = readdirSync(pnpmDir).find((name) => name.startsWith('@vue+compiler-sfc@'));
const { parse: parseSfc } = createRequire(join(pnpmDir, sfcDir, 'node_modules/@vue/compiler-sfc/package.json'))('@vue/compiler-sfc');

const source = execFileSync('git', ['-C', repo, 'show', `${ref}:${file}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const { descriptor } = parseSfc(source, { filename: file });
const scriptBlock = descriptor.scriptSetup ?? descriptor.script;
const scriptOffsetLine = scriptBlock.loc.start.line; // <script> の開始タグの行。内容の 1 行目は、この行の続き
const sf = ts.createSourceFile('script.ts', scriptBlock.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + scriptOffsetLine;

const REACTIVE = new Set(['ref', 'shallowRef', 'reactive', 'shallowReactive', 'computed', 'toRef', 'toRefs', 'customRef']);
const LIFECYCLE = new Set(['onMounted', 'onBeforeUnmount', 'onUnmounted', 'onBeforeMount', 'onActivated', 'onDeactivated', 'onBeforeRouteLeave', 'onBeforeRouteUpdate']);
const WATCH = new Set(['watch', 'watchEffect', 'watchPostEffect', 'watchSyncEffect']);

function calleeName(expr) {
    let cur = expr;
    while (cur && (ts.isAsExpression(cur) || ts.isParenthesizedExpression(cur) || ts.isNonNullExpression(cur) || ts.isAwaitExpression(cur))) cur = cur.expression;
    if (cur && ts.isCallExpression(cur)) {
        if (ts.isIdentifier(cur.expression)) return cur.expression.text;
        if (ts.isPropertyAccessExpression(cur.expression)) return cur.expression.getText(sf);
    }
    return null;
}

function bindingNames(name, out = []) {
    if (ts.isIdentifier(name)) out.push(name.text);
    else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
        for (const el of name.elements) if (ts.isBindingElement(el)) bindingNames(el.name, out);
    }
    return out;
}

function isFunctionInit(init) {
    return !!init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
}

const decls = []; // { id, names, kind, sub, start, end, lines, uses:Set }
let nextId = 0;
function addDecl(node, names, kind, sub) {
    const start = lineOf(node.getStart(sf));
    const end = lineOf(node.getEnd());
    decls.push({ id: nextId++, names, kind, sub: sub ?? '', start, end, lines: end - start + 1, node });
}

for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) {
        const names = [];
        const clause = st.importClause;
        if (clause) {
            if (clause.name) names.push(clause.name.text);
            if (clause.namedBindings) {
                if (ts.isNamespaceImport(clause.namedBindings)) names.push(clause.namedBindings.name.text);
                else for (const el of clause.namedBindings.elements) names.push(el.name.text);
            }
        }
        addDecl(st, names, 'import', st.moduleSpecifier.text);
    } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
            const names = bindingNames(d.name);
            const callee = calleeName(d.initializer);
            let kind = 'const';
            let sub = '';
            if (isFunctionInit(d.initializer)) kind = 'function';
            else if (callee && REACTIVE.has(callee)) { kind = callee === 'computed' ? 'computed' : 'state'; sub = callee; }
            else if (callee && /^use[A-Z]/.test(callee)) { kind = 'composable'; sub = callee; }
            else if (callee && WATCH.has(callee)) { kind = 'watch'; sub = callee; }
            else if (callee === 'defineProps' || callee === 'defineEmits' || callee === 'withDefaults') { kind = 'props-emits'; sub = callee; }
            else if (st.declarationList.flags & ts.NodeFlags.Let) { kind = 'let'; }
            else if (callee) { sub = callee; }
            // 宣言 1 つごとに、文の全体の行の範囲を持たせる（1 文に複数の宣言があるのはまれ）
            const start = lineOf(st.getStart(sf));
            const end = lineOf(st.getEnd());
            decls.push({ id: nextId++, names, kind, sub, start, end, lines: end - start + 1, node: d });
        }
    } else if (ts.isFunctionDeclaration(st)) {
        addDecl(st, [st.name?.text ?? '(anonymous)'], 'function', st.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? 'async' : '');
    } else if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isEnumDeclaration(st)) {
        addDecl(st, [st.name.text], 'type');
    } else if (ts.isClassDeclaration(st)) {
        addDecl(st, [st.name?.text ?? '(anonymous)'], 'class');
    } else if (ts.isExpressionStatement(st)) {
        const callee = calleeName(st.expression);
        let kind = 'statement';
        if (callee && WATCH.has(callee)) kind = 'watch';
        else if (callee && LIFECYCLE.has(callee)) kind = 'lifecycle';
        else if (callee === 'defineExpose' || callee === 'defineOptions') kind = 'props-emits';
        addDecl(st, [], kind, callee ?? '');
    } else {
        addDecl(st, [], 'statement', ts.SyntaxKind[st.kind]);
    }
}

// 名前 → 宣言
const byName = new Map();
for (const d of decls) for (const n of d.names) if (!byName.has(n)) byName.set(n, d);

// 宣言の本体から、最上位の名前への参照を拾う（局所の同名の変数による隠蔽は見ない。近似）
function collectUses(node, self) {
    const uses = new Map(); // name -> { read:boolean, write:boolean }
    const visit = (n) => {
        if (ts.isIdentifier(n)) {
            const p = n.parent;
            const isPropName = (ts.isPropertyAccessExpression(p) && p.name === n)
                || (ts.isPropertyAssignment(p) && p.name === n)
                || (ts.isPropertySignature(p) && p.name === n)
                || (ts.isMethodDeclaration(p) && p.name === n)
                || (ts.isBindingElement(p) && p.propertyName === n)
                || (ts.isQualifiedName(p) && p.right === n);
            if (!isPropName && byName.has(n.text) && !self.names.includes(n.text)) {
                const info = uses.get(n.text) ?? { read: false, write: false };
                // 書き込み: `x = …` / `x.value = …` / `x.value.a = …` / `x.a = …` の左辺の根
                let top = n;
                let cur = n.parent;
                while (cur && (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur) || ts.isNonNullExpression(cur)) && cur.expression === top) {
                    top = cur;
                    cur = cur.parent;
                }
                const isAssign = cur && ts.isBinaryExpression(cur) && cur.left === top
                    && cur.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && cur.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
                const isUpdate = cur && (ts.isPostfixUnaryExpression(cur) || ts.isPrefixUnaryExpression(cur))
                    && (cur.operator === ts.SyntaxKind.PlusPlusToken || cur.operator === ts.SyntaxKind.MinusMinusToken);
                const isDelete = cur && ts.isDeleteExpression(cur);
                if (isAssign || isUpdate || isDelete) info.write = true;
                else info.read = true;
                uses.set(n.text, info);
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(node);
    return uses;
}

for (const d of decls) {
    if (d.kind === 'import' || d.kind === 'type') { d.uses = new Map(); continue; }
    d.uses = collectUses(d.node, d);
}

// テンプレートからの参照
const templateUses = new Map(); // name -> [lines]
const templateBlock = descriptor.template;
let templateInfo = null;
if (templateBlock) {
    const identRe = /[A-Za-z_$][A-Za-z0-9_$]*/g;
    const addExpr = (content, line) => {
        // 文字列リテラルを落としてから識別子を拾う。`.name` の形（プロパティ）は外す
        const stripped = content.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");
        let m;
        while ((m = identRe.exec(stripped))) {
            const before = stripped[m.index - 1];
            if (before === '.' && stripped[m.index - 2] !== '.') continue;
            if (byName.has(m[0])) {
                const arr = templateUses.get(m[0]) ?? [];
                arr.push(line);
                templateUses.set(m[0], arr);
            }
        }
    };
    const toKebab = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
    const componentTags = new Map();
    for (const d of decls) if (d.kind === 'import') for (const n of d.names) { componentTags.set(n, n); componentTags.set(toKebab(n), n); }
    const walk = (node) => {
        if (node.type === 1) { // ELEMENT
            if (componentTags.has(node.tag)) {
                const n = componentTags.get(node.tag);
                const arr = templateUses.get(n) ?? [];
                arr.push(node.loc.start.line);
                templateUses.set(n, arr);
            }
            for (const p of node.props) {
                if (p.type === 7) { // DIRECTIVE
                    if (p.exp?.content) addExpr(p.exp.content, p.loc.start.line);
                    if (p.arg && p.arg.isStatic === false && p.arg.content) addExpr(p.arg.content, p.loc.start.line);
                    if (p.name === 'for' && p.forParseResult?.source?.content) addExpr(p.forParseResult.source.content, p.loc.start.line);
                } else if (p.type === 6 && p.name === 'ref' && p.value?.content) {
                    addExpr(p.value.content, p.loc.start.line);
                }
            }
        } else if (node.type === 5) { // INTERPOLATION
            if (node.content?.content) addExpr(node.content.content, node.loc.start.line);
        }
        if (node.children) for (const c of node.children) walk(c);
    };
    walk(templateBlock.ast);
    templateInfo = {
        start: templateBlock.loc.start.line,
        end: templateBlock.loc.end.line,
    };
}

// 逆向きの依存
const usedBy = new Map(); // name -> Set(decl id)
for (const d of decls) for (const [n] of d.uses) {
    const s = usedBy.get(n) ?? new Set();
    s.add(d.id);
    usedBy.set(n, s);
}

const counts = {};
const linesByKind = {};
for (const d of decls) {
    counts[d.kind] = (counts[d.kind] ?? 0) + 1;
    linesByKind[d.kind] = (linesByKind[d.kind] ?? 0) + d.lines;
}

const totalLines = source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
const blocks = {
    total: totalLines,
    script: { start: scriptBlock.loc.start.line, end: scriptBlock.loc.end.line, lines: scriptBlock.loc.end.line - scriptBlock.loc.start.line + 1 },
    template: templateBlock ? { start: templateBlock.loc.start.line, end: templateBlock.loc.end.line, lines: templateBlock.loc.end.line - templateBlock.loc.start.line + 1 } : null,
    styles: descriptor.styles.map((s) => ({ start: s.loc.start.line, end: s.loc.end.line, lines: s.loc.end.line - s.loc.start.line + 1, scoped: !!s.scoped })),
};

const out = {
    file, ref, blocks, counts, linesByKind,
    decls: decls.map((d) => ({
        id: d.id, names: d.names, kind: d.kind, sub: d.sub, start: d.start, end: d.end, lines: d.lines,
        reads: [...d.uses].filter(([, v]) => v.read).map(([k]) => k),
        writes: [...d.uses].filter(([, v]) => v.write).map(([k]) => k),
        usedByCount: d.names.reduce((acc, n) => acc + (usedBy.get(n)?.size ?? 0), 0),
        templateUseCount: d.names.reduce((acc, n) => acc + (templateUses.get(n)?.length ?? 0), 0),
    })),
    templateUses: Object.fromEntries([...templateUses].map(([k, v]) => [k, v])),
};

mkdirSync(outDir, { recursive: true });
const stem = basename(file).replace(/\.vue$/, '');
writeFileSync(join(outDir, `${stem}.analysis.json`), JSON.stringify(out, null, 1));

// 人が読む一覧（タブ区切り）
const rows = ['start\tend\tlines\tkind\tsub\tnames\tusedBy\ttemplate\twrites'];
for (const d of out.decls) {
    if (d.kind === 'import') continue;
    rows.push([d.start, d.end, d.lines, d.kind, d.sub, d.names.join(','), d.usedByCount, d.templateUseCount, d.writes.join(',')].join('\t'));
}
writeFileSync(join(outDir, `${stem}.outline.tsv`), rows.join('\n') + '\n');

console.log(JSON.stringify({ file, ref, blocks, counts, linesByKind }, null, 1));
