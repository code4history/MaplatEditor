// パネル（v2）の e2e 用の試験ビルドを作る。tests/e2e/helpers/panelHost.ts の worker 単位の
// fixture から `node tests/fixtures/editor-panel/build.mjs <専用ルート>` として一度だけ呼ぶ。
//
// 試験専用の設定で renderer・main・preload・worker・本文を作る:
// - renderer は製品の src/main.ts から束ね、Vite の変換で初回の設置呼出しにだけ
//   bootstrap の設定を渡す（対象が一か所でなければビルドを失敗にする）
// - main・preload は試験用の入口から束ね、出力は製品の dist / dist-electron を一切汚さない
//   専用ルートに置く（掃除範囲・キャッシュも専用ルートに限定する）
// - 本文は 2 つ: 既定（hello の送信先 app://bundle）と、送信先だけを別の親に変えた物。
//   ビルド入口で SDK に Editor 側と同じ純粋な値検査を渡す
// 失敗したら自分の出力先を片付けてから非 0 で終わる。
import { existsSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import electron from 'vite-plugin-electron/simple';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const targetRoot = path.resolve(process.argv[2] ?? '');

/**
 * 失敗時に削除してよいのは、helper が .tmp の直下に mkdtemp で作る「panel-host-」で始まる
 * 専用ルートだけ。ほかの絶対パスは誤って渡されても削除しない。
 */
function isPanelHostScratch(candidate) {
  return (
    path.dirname(candidate) === path.join(repoRoot, '.tmp') &&
    path.basename(candidate).startsWith('panel-host-')
  );
}

if (process.argv.length !== 3 || !targetRoot.startsWith(path.sep) || !isPanelHostScratch(targetRoot)) {
  // 専用ルートの形でなければ何も書かない（リポジトリのルートや製品の出力先を壊さない）
  console.error('usage: node tests/fixtures/editor-panel/build.mjs <.tmp/panel-host-* の専用ルート>');
  process.exit(1);
}

const sha256Base64 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('base64');

const distDir = path.join(targetRoot, 'dist');
const distElectronDir = path.join(targetRoot, 'dist-electron');
const bootstrapPath = path.join(repoRoot, 'tests/fixtures/editor-panel/bootstrap.ts');
const bodyPath = path.join(repoRoot, 'tests/fixtures/editor-panel/body.ts');
const pointGuidePath = path.join(repoRoot, 'tests/fixtures/editor-panel/pointGuide.ts');
const mainEntryPath = path.join(repoRoot, 'tests/fixtures/editor-panel/main.ts');
const preloadEntryPath = path.join(repoRoot, 'tests/fixtures/editor-panel/preload.ts');
const crsWorkerEntryPath = path.join(repoRoot, 'electron/workers/crsEstimationProcess.ts');
const channelPath = path.join(repoRoot, 'src/plugins/panelChannel.ts');

// 製品の vite.config.ts と同じ解決の設定（束ねた画面が同じ形で動くように）
const resolve = {
  dedupe: ['ol'],
  alias: [
    { find: '@maplat/core/src', replacement: path.join(repoRoot, 'node_modules/@maplat/core/src') },
    {
      find: 'i18next-http-backend',
      replacement: path.join(repoRoot, 'node_modules/i18next-http-backend/esm/index.js'),
    },
    { find: 'cross-fetch', replacement: path.join(repoRoot, 'src/utils/cross-fetch-sham.ts') },
  ],
};

const css = {
  preprocessorOptions: {
    scss: { silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'if-function'] },
  },
};

/** 製品の src/main.ts の初回の設置呼出しにだけ、試験の設定を渡す変換 */
function panelTestBootstrapTransform() {
  return {
    name: 'maplat-panel-test-bootstrap',
    transform(code, id) {
      if (id !== path.join(repoRoot, 'src/main.ts')) return null;
      const calls = [...code.matchAll(/installEditorPluginRegistry\(\)/g)];
      if (calls.length !== 1) {
        throw new Error(
          `the first install call must be exactly one place in src/main.ts (found ${calls.length})`,
        );
      }
      const replaced = code.replace('installEditorPluginRegistry()', 'installEditorPluginRegistry(editorPanelTestHost())');
      return `import { editorPanelTestHost } from ${JSON.stringify(bootstrapPath)};\n${replaced}`;
    },
  };
}

async function bundleLibrary(name, outDir, entrySource, define) {
  const scratch = path.join(targetRoot, `.build-${name}`);
  await mkdir(scratch, { recursive: true });
  const entryFile = path.join(scratch, 'entry.ts');
  await writeFile(entryFile, entrySource);
  await build({
    root: scratch,
    configFile: false,
    logLevel: 'silent',
    define,
    build: {
      outDir,
      lib: { entry: entryFile, formats: ['es'], fileName: () => `${name}.mjs` },
      minify: false,
      emptyOutDir: true,
    },
  });
  return path.join(outDir, `${name}.mjs`);
}

async function buildBody(parentOrigin) {
  // 本文のビルド入口（SDK に Editor 側と同じ純粋な値検査を渡す。親 origin はここで固定する）
  const scriptFile = await bundleLibrary(
    'panel-body-script',
    path.join(targetRoot, '.body'),
    `import ${JSON.stringify(bodyPath)};\n`,
    { PANEL_BODY_PARENT_ORIGIN: JSON.stringify(parentOrigin) },
  );
  const script = await readFile(scriptFile, 'utf8');
  const stylesFile = await bundleLibrary(
    'panel-body-styles',
    path.join(targetRoot, '.body'),
    `export { POINT_GUIDE_STYLES } from ${JSON.stringify(pointGuidePath)};\n`,
  );
  const stylesModule = await import(pathToFileURL(stylesFile).href);
  const styles = stylesModule.POINT_GUIDE_STYLES ?? stylesModule.default;
  const styleBlock = `\n${String(styles).trim()}\n`;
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
  };
}

async function buildAll() {
  // 1) renderer（製品の src/main.ts から）と main・preload。キャッシュも掃除範囲も専用ルートに限定する
  await build({
    root: repoRoot,
    configFile: false,
    base: './',
    css,
    resolve,
    publicDir: path.join(repoRoot, 'public'),
    cacheDir: path.join(targetRoot, '.vite'),
    plugins: [
      vue(),
      panelTestBootstrapTransform(),
      electron({
        main: {
          entry: { main: path.relative(repoRoot, mainEntryPath) },
          vite: {
            root: repoRoot,
            build: {
              outDir: distElectronDir,
              rollupOptions: { output: { entryFileNames: '[name].js' } },
            },
          },
        },
        preload: {
          input: path.relative(repoRoot, preloadEntryPath),
          vite: { root: repoRoot, build: { outDir: distElectronDir } },
        },
      }),
    ],
    build: { outDir: distDir, emptyOutDir: true },
  });

  // 2) CRS 推定の worker（electron/workers/crsEstimationProcess.ts）。対応点タブで推定・採用を
  //    通す試験（layout）に要る。重い依存は製品の vite.config.ts と同じ物を外部に残し、
  //    実行時は専用ルートから上の位の node_modules へ解決させる
  await build({
    root: repoRoot,
    configFile: false,
    resolve,
    build: {
      outDir: distElectronDir,
      emptyOutDir: false,
      lib: { entry: crsWorkerEntryPath, formats: ['es'], fileName: () => 'crsEstimationProcess.js' },
      minify: false,
      rollupOptions: {
        external: ['@c4h/atlas', '@c4h/teiresias', '@c4h/daedalus', 'proj-wasm', '@maplat/transform'],
      },
    },
  });

  // 3) 親頁から動的に読む Editor 側の通信部品の束ね。親の CSP が許す assets の下に置く
  //    （親の CSP は変えない）
  const driverFile = await bundleLibrary(
    'panel-test-driver',
    path.join(targetRoot, '.driver'),
    `export { openPanelChannel } from ${JSON.stringify(channelPath)};\n`,
  );
  await mkdir(path.join(distDir, 'assets'), { recursive: true });
  await writeFile(path.join(distDir, 'assets', 'panel-test-driver.js'), await readFile(driverFile, 'utf8'));

  // 4) 本文を 2 つ作る。既定は hello の送信先が app://bundle。もう一つは
  //    実際の親を埋め込み許可したまま、SDK の送信先だけを別の親に変える
  const defaultBody = await buildBody('app://bundle');
  const wrongTargetBody = await buildBody('http://localhost:9');
  await writeFile(
    path.join(distElectronDir, 'panel-body.json'),
    `${JSON.stringify({ bodies: { default: defaultBody, wrongTarget: wrongTargetBody } }, null, 2)}\n`,
  );

  // 5) 専用ルートの package.json に製品と同じモジュール種別と試験 main の入口を置く
  await writeFile(
    path.join(targetRoot, 'package.json'),
    `${JSON.stringify({ type: 'module', main: 'dist-electron/main.js' }, null, 2)}\n`,
  );

  // 6) 出力の点検。不足があれば作り直さずに失敗にする
  const outputs = [
    path.join(distDir, 'index.html'),
    path.join(distDir, 'assets', 'panel-test-driver.js'),
    path.join(distElectronDir, 'main.js'),
    path.join(distElectronDir, 'preload.mjs'),
    path.join(distElectronDir, 'crsEstimationProcess.js'),
    path.join(distElectronDir, 'panel-body.json'),
    path.join(targetRoot, 'package.json'),
  ];
  const missing = outputs.filter((file) => !existsSync(file));
  if (missing.length > 0) {
    throw new Error(`the panel test build is incomplete: missing ${missing.join(', ')}`);
  }
}

try {
  await buildAll();
  console.log(`panel test host build: ok (${targetRoot})`);
} catch (error) {
  // 失敗時に片付けるのは helper が作る形の専用ルートだけ
  console.error('panel test host build failed:', error);
  if (isPanelHostScratch(targetRoot)) {
    rmSync(targetRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
  process.exit(1);
}
