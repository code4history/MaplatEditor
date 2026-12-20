// 試験用の固定見本配信（パネル v2 の本文を配る）。試験用 main から使い、製品には入らない。
// - buildFixedPanelBody: SDK・要素・スタイルを単一 HTML にまとめる。親 origin・要素名はビルド入力で固定する。
// - createPanelDelivery: 一回用パス・期限・失効・Host 照合・転送遮断をもつ配信。要求からは何も書き込まない。
// 正常応答は Content-Security-Policy に script-src・style-src のビルド時のハッシュだけを載せ、
// 認証 cookie も転送も使わない。失敗応答は実行不能にする。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

const root = path.resolve(import.meta.dirname, '..', '..', '..');
const sdkPath = JSON.stringify(path.join(root, 'src/plugins/panelSdk.ts'));
const pointGuidePath = JSON.stringify(path.join(root, 'tests/fixtures/editor-panel/pointGuide.ts'));

const sha256Base64 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('base64');

/**
 * 許可する親 origin として、確かめた値を 1 つだけ受け付ける。
 * ワイルドカード・複数の origin・パスや資格情報を含む値は拒む。
 * ホスト名は scheme ごとに絞る（http・https は DNS の名前に使える文字だけ、app は bundle だけ）。
 * 通ったら正規形を返す。
 */
function validateParentOrigin(value) {
  if (typeof value !== 'string' || value === '') {
    throw new Error('the parent origin must be a non-empty string');
  }
  if (/\s/.test(value)) {
    throw new Error('the parent origin is a single origin without whitespace');
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('the parent origin must be a single parseable origin');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'app:') {
    throw new Error('the parent origin scheme must be http, https, or app');
  }
  if (parsed.hostname === '') {
    throw new Error('the parent origin needs a host');
  }
  if (parsed.protocol === 'app:') {
    // app の親 origin は host も port も固定の 1 つだけ
    if (parsed.hostname.toLowerCase() !== 'bundle' || parsed.port !== '') {
      throw new Error('an app parent origin is app://bundle only');
    }
  } else if (!/^[a-z0-9.-]+$/.test(parsed.hostname)) {
    // ホスト名にワイルドカードなど DNS の名前に使えない文字を混ぜさせない
    throw new Error('the parent origin host uses dns name characters only');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('the parent origin carries no credentials');
  }
  if (parsed.pathname !== '' && parsed.pathname !== '/') {
    throw new Error('the parent origin carries no path');
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error('the parent origin carries no query or fragment');
  }
  return `${parsed.protocol}//${parsed.host}`;
}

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

/** 一回用パスの期限の初期値（短命にする。実際の値は配備の側で決める） */
const DEFAULT_TTL_MS = 30000;

/**
 * 固定見本配信を起こす。issue は 1 回ごとに新しいパスを発行し、revoke は受け取った
 * lease を失効させる。パスは一回用で、期限が切れても失効しても、以後の要求には
 * 実行不能な 4xx を返す。Host が自身の物でない要求には応じない。
 */
export async function createPanelDelivery(options) {
  const { body, parentOrigin, ttlMs = DEFAULT_TTL_MS, avoidPorts = [] } = options;
  assert.ok(body && typeof body.html === 'string' && typeof body.buildId === 'string', 'the built body is required');
  const canonicalParentOrigin = validateParentOrigin(parentOrigin);
  // 本文の SDK の送り先と応答の frame-ancestors は同じ親 origin 1 つでなければならない
  if (body.parentOrigin !== canonicalParentOrigin) {
    throw new Error('the delivery parent origin must match the one the body was built for');
  }
  const leases = new Map();
  let armed = null;

  const failureBody = 'The panel document is not available.\n';
  const failureCsp =
    "default-src 'none'; script-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

  const serveFailure = (response, status = 404) => {
    response.writeHead(status, {
      'content-type': 'text/plain; charset=utf-8',
      'content-security-policy': failureCsp,
      'cache-control': 'no-store',
    });
    response.end(failureBody);
  };

  const server = http.createServer((request, response) => {
    // Host を先に照合する（要求の Host の値を URL の解析に使わない）
    const host = request.headers.host ?? '';
    if (host !== `localhost:${server.address().port}`) {
      serveFailure(response, 403);
      return;
    }
    // 解析は既知の自分の origin を基準にする。解析できない要求も実行できない 4xx に揃える
    let url;
    try {
      url = new URL(request.url ?? '/', `http://localhost:${server.address().port}`);
    } catch {
      serveFailure(response, 400);
      return;
    }
    const match = /^\/panel\/([0-9a-f]+)$/.exec(url.pathname);
    if (!match || request.method !== 'GET') {
      serveFailure(response);
      return;
    }
    const lease = leases.get(match[1]);
    if (!lease || lease.used || Date.now() > lease.expiresAt) {
      serveFailure(response);
      return;
    }
    // 送出する応答を組み立てる。注入がある時はその内容を、無い時は本文を返す
    let prepared;
    if (armed !== null) {
      prepared = armed;
      armed = null;
    } else {
      prepared = {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': [
            "default-src 'none'",
            `script-src ${body.scriptHashes.map((hash) => `'sha256-${hash}'`).join(' ')}`,
            `style-src ${body.styleHashes.map((hash) => `'sha256-${hash}'`).join(' ')}`,
            "base-uri 'none'",
            "form-action 'none'",
            `frame-ancestors ${canonicalParentOrigin}`,
          ].join('; '),
          'cache-control': 'no-store',
        },
        body: body.html,
      };
    }
    // 最後の検査。通常・注入を問わず、3xx か Location 付きの応答は出さずに配信権を失効させ、
    // Location の無い実行できない 4xx にする（失敗応答は最初からこの形）
    const headers = prepared.headers ?? {};
    if ((prepared.status >= 300 && prepared.status < 400) || headers.location !== undefined) {
      leases.delete(lease.id);
      serveFailure(response, 409);
      return;
    }
    lease.used = true;
    response.writeHead(prepared.status, headers);
    response.end(prepared.body);
  });

  let port = 0;
  let attempts = 0;
  while (port === 0 || avoidPorts.includes(port)) {
    attempts += 1;
    if (attempts > 5) throw new Error('could not find a port away from the ones to avoid');
    port = await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        resolve(server.address().port);
      });
    });
    if (avoidPorts.includes(port)) {
      await new Promise((resolve) => server.close(resolve));
      port = 0;
    }
  }

  const api = {
    port,
    origin: `http://localhost:${port}`,
    avoidedPorts: avoidPorts,
    close: () => new Promise((resolve) => server.close(resolve)),
    /** 発行する。buildId が本文と一致しなければ拒む */
    issue(ref, buildId) {
      if (buildId !== body.buildId) {
        return Promise.reject(new Error('the build id does not match the delivered body'));
      }
      // 本文を取る一回限りの値（URL に入れる）と、親が失効に使う値（lease）は別の値にする
      const pathToken = crypto.randomBytes(16).toString('hex');
      let leaseId = crypto.randomBytes(16).toString('hex');
      while (leaseId === pathToken) {
        leaseId = crypto.randomBytes(16).toString('hex');
      }
      leases.set(pathToken, {
        id: pathToken,
        leaseId,
        used: false,
        ref: { ...ref },
        expiresAt: Date.now() + ttlMs,
      });
      return Promise.resolve({ url: `${api.origin}/panel/${pathToken}`, lease: leaseId });
    },
    /** 受け取った lease に対応する発行を失効させる（無い lease でも例外にしない） */
    revoke(lease) {
      for (const [token, record] of leases) {
        if (record.leaseId === lease) leases.delete(token);
      }
      return Promise.resolve();
    },
    /** 次の有効な要求の送出直前に応答を注入する（転送遮断の試験用。任意の status と任意の Location を入れられる） */
    armResponse(injection) {
      armed = {
        status: injection.status,
        headers: injection.location ? { location: injection.location } : {},
        body: '',
      };
    },
  };
  return api;
}
