// 試験用の固定見本配信（パネル v2 の本文を配る）。試験用 main から使い、製品には入らない。
// - buildFixedPanelBody: SDK・要素・スタイルを単一 HTML にまとめる。親 origin・要素名はビルド入力で固定する。
// - createPanelDelivery: 再輸出。定義は deliveryRuntime.mjs に一か所だけ（設計 §4.1）。
// 正常応答は Content-Security-Policy に script-src・style-src のビルド時のハッシュだけを載せ、
// 認証 cookie も転送も使わない。失敗応答は実行不能にする。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { validateParentOrigin, createPanelDelivery } from './deliveryRuntime.mjs';

const root = path.resolve(import.meta.dirname, '..', '..', '..');
const sdkPath = JSON.stringify(path.join(root, 'src/plugins/panelSdk.ts'));
const pointGuidePath = JSON.stringify(path.join(root, 'tests/fixtures/editor-panel/pointGuide.ts'));

const sha256Base64 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('base64');

/**
 * 通信契約の型に沿う受信検査（この配信だけの仮の実装。実機の試験ビルドは Editor 側の共通の値検査を渡す）。
 * 文字列型 → 文字数 → バイト数 → JSON 解析の順は共通の形と同じ。
 * この原文がそのまま本文の HTML に入るので、試験はここに境界値を通す。
 */
export const BODY_CHECKS_SOURCE = `
const CHECK_MAX_UTF16_UNITS = 4096;
const CHECK_MAX_BYTES = 4096;
const checks = {
  parsePortMessage(value) {
    if (typeof value !== 'string') return { ok: false };
    if (value.length > CHECK_MAX_UTF16_UNITS) return { ok: false };
    if (new TextEncoder().encode(value).length > CHECK_MAX_BYTES) return { ok: false };
    try {
      return { ok: true, value: JSON.parse(value) };
    } catch {
      return { ok: false };
    }
  },
  checkEditorToPanel(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false };
    if (value.type === 'start') {
      if (typeof value.element !== 'string' || value.element === '') return { ok: false };
      if (Object.keys(value).length !== 2) return { ok: false };
      return { ok: true, message: { type: 'start', element: value.element } };
    }
    if (value.type === 'init' || value.type === 'update') {
      if (
        typeof value.locale !== 'string' ||
        value.locale === '' ||
        value.theme !== 'light' ||
        !Number.isSafeInteger(value.revision) ||
        value.revision < 1 ||
        !Object.hasOwn(value, 'context')
      ) {
        return { ok: false };
      }
      const context = value.context;
      if (context !== null) {
        if (typeof context !== 'object' || Array.isArray(context)) return { ok: false };
        if (!Object.hasOwn(context, 'pointCount') || Object.keys(context).length !== 1) return { ok: false };
        if (!Number.isSafeInteger(context.pointCount) || context.pointCount < 0) return { ok: false };
      }
      if (Object.keys(value).length !== 5) return { ok: false };
      const state = {
        locale: value.locale,
        theme: 'light',
        revision: value.revision,
        context: context === null ? null : { pointCount: context.pointCount },
      };
      return { ok: true, message: value.type === 'init' ? { type: 'init', ...state } : { type: 'update', ...state } };
    }
    return { ok: false };
  },
};
`;

async function buildEntry(scratchDir, name, entrySource) {
  const entryFile = path.join(scratchDir, `${name}.entry.mjs`);
  await writeFile(entryFile, entrySource);
  await build({
    root: scratchDir,
    configFile: false,
    logLevel: 'silent',
    build: {
      outDir: scratchDir,
      lib: { entry: entryFile, formats: ['es'], fileName: () => `${name}.mjs` },
      minify: false,
      emptyOutDir: false,
    },
  });
  return path.join(scratchDir, `${name}.mjs`);
}

/**
 * 固定 SDK・見本要素・スタイルを単一 HTML にまとめ、応答に載せるハッシュを計算する。
 * 親 origin（hello の送信先）と要素名はここで固定する。親 origin は確かめた値を
 * 1 つだけ受け付け、正規形を結果に載せて返す（配信の応答と本文で共有するため）。
 */
export async function buildFixedPanelBody(options) {
  const { scratchDir, parentOrigin, element } = options;
  const canonicalParentOrigin = validateParentOrigin(parentOrigin);
  assert.ok(typeof element === 'string' && element !== '', 'the element name is a build input');
  await mkdir(scratchDir, { recursive: true });
  const stylesModule = await buildEntry(
    scratchDir,
    'styles',
    `import { POINT_GUIDE_STYLES } from ${pointGuidePath};\nexport default POINT_GUIDE_STYLES;\n`,
  );
  const styles = (await import(pathToFileURL(stylesModule).href)).default;
  assert.ok(typeof styles === 'string' && styles !== '', 'the sample styles are built');
  const bodyModule = await buildEntry(
    scratchDir,
    'body',
    [
      `import { startPanelSdk } from ${sdkPath};`,
      `import { pointGuideElementFactory } from ${pointGuidePath};`,
      BODY_CHECKS_SOURCE,
      `startPanelSdk({ parentOrigin: ${JSON.stringify(canonicalParentOrigin)}, element: ${JSON.stringify(element)}, elementFactory: pointGuideElementFactory, checks });`,
      '',
    ].join('\n'),
  );
  const script = await readFile(bodyModule, 'utf8');
  const styleBlock = `\n${styles.trim()}\n`;
  const scriptBlock = `\n${script.trim()}\n`;
  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<title>Sample panel</title>',
    `<style>${styleBlock}</style>`,
    '</head>',
    '<body>',
    `<script>${scriptBlock}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
  return {
    html,
    scriptHashes: [sha256Base64(scriptBlock)],
    styleHashes: [sha256Base64(styleBlock)],
    buildId: crypto.createHash('sha256').update(html, 'utf8').digest('hex'),
    /** 本文の SDK が hello を送る、確かめた親 origin 1 つ。配信の応答と共有する */
    parentOrigin: canonicalParentOrigin,
  };
}

// 配信の規則は deliveryRuntime.mjs に一か所だけ（設計 §4.1）。単体試験はこの再輸出を通す
export { createPanelDelivery };
