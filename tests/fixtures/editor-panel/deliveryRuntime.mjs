// パネル（v2）の配信の規則を一か所で持つ実行部（設計 §4.1「配信規則は一か所で判定する」）。
// 単体の smoke（delivery.mjs から再輸出）も Electron の試験用 main もこの createPanelDelivery を
// 使う。二つの実装が別々に合格するのを防ぐため、ここ以外に配信の判定を置かない。
// - Host は先に自身の物と照合する（要求の Host の値を URL の解析に使わない）
// - 一回用パス・期限・失効。失敗応答は実行不能（script-src 'none'）にする
// - 最後の検査: 3xx か Location 付きの応答は出さずに配信権を失効させる
// - 成功応答の CSP は default-src 'none'・本文のビルド時のハッシュのみ・
//   frame-ancestors は許可済み親 origin 一つ（ワイルドカードなし）
// 複数の固定ビルドを buildId で選べる（試験用 main 用）。親 origin の検査と正規形は
// buildFixedPanelBody（delivery.mjs）と共有する。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

/**
 * 許可する親 origin として、確かめた値を 1 つだけ受け付ける。
 * ワイルドカード・複数の origin・パスや資格情報を含む値は拒む。
 * ホスト名は scheme ごとに絞る（http・https は DNS の名前に使える文字だけ、app は bundle だけ）。
 * 通ったら正規形を返す。
 */
export function validateParentOrigin(value) {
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

/** 一回用パスの期限の初期値（短命にする。実際の値は配備の側で決める） */
const DEFAULT_TTL_MS = 30000;

/** 渡された本文の一覧を配列に整える（単独の本文は { body } でも渡せる） */
function bodiesOf(options) {
  if (options.bodies !== undefined) {
    assert.ok(options.bodies !== null && typeof options.bodies === 'object', 'the bodies are a record of builds');
    return Object.values(options.bodies);
  }
  assert.ok(options.body !== undefined, 'either bodies or a single body is required');
  return [options.body];
}

/**
 * 固定見本配信を起こす。issue は 1 回ごとに新しいパスを発行し、buildId で本文を選ぶ。
 * revoke は受け取った lease を失効させる。パスは一回用で、期限が切れても失効しても、
 * 以後の要求には実行不能な 4xx を返す。Host が自身の物でない要求には応じない。
 */
export async function createPanelDelivery(options) {
  const { parentOrigin, ttlMs = DEFAULT_TTL_MS, avoidPorts = [] } = options;
  const bodies = bodiesOf(options);
  assert.ok(bodies.length >= 1, 'at least one built body is required');
  for (const body of bodies) {
    assert.ok(body && typeof body.html === 'string' && typeof body.buildId === 'string', 'the built body is required');
  }
  const canonicalParentOrigin = validateParentOrigin(parentOrigin);
  // 単独の本文が自分の親 origin（buildFixedPanelBody の結果）を運ぶときは、
  // 本文の SDK の送り先と応答の frame-ancestors が同じ親 origin 1 つであることを検査する
  if (options.bodies === undefined && options.body.parentOrigin !== undefined) {
    if (options.body.parentOrigin !== canonicalParentOrigin) {
      throw new Error('the delivery parent origin must match the one the body was built for');
    }
  }
  const bodyOf = (buildId) => bodies.find((candidate) => candidate.buildId === buildId);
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
            `script-src ${lease.body.scriptHashes.map((hash) => `'sha256-${hash}'`).join(' ')}`,
            `style-src ${lease.body.styleHashes.map((hash) => `'sha256-${hash}'`).join(' ')}`,
            "base-uri 'none'",
            "form-action 'none'",
            `frame-ancestors ${canonicalParentOrigin}`,
          ].join('; '),
          'cache-control': 'no-store',
        },
        body: lease.body.html,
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
    /** 待受は既に済んでいる（この関数は待受の後で返る） */
    ready: () => Promise.resolve(),
    close: () => new Promise((resolve) => server.close(resolve)),
    /** 発行する。buildId が既知の本文と一致しなければ拒む */
    issue(ref, buildId) {
      const body = bodyOf(buildId);
      if (!body) {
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
        body,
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
    armRedirect(injection) {
      armed = {
        status: injection.status,
        headers: injection.location ? { location: injection.location } : {},
        body: '',
      };
    },
  };
  return api;
}
