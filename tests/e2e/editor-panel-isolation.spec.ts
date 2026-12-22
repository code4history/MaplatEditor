// パネル（v2）の実際の別オリジンでの隔離の e2e。
//
// 試験ホスト（tests/fixtures/editor-panel/build.mjs が作る試験ビルド。helpers/panelHost.ts の
// worker 単位の fixture が用意する）で、実 Electron の app://bundle の親ページから、
// 試験専用の空の親コンテナを通して Editor 側の通信部品と本文の SDK を実際につなぐ。
// 通信成立の正例が無ければ隔離成功と判定しない。iframe の実対照は模擬では替えられない
// ので、実機で hello・隔離・転送の両面を確かめる。
import http from 'node:http';
import { expect, test } from './helpers/panelHost';
// 試験用 preload の橋の型は fixture の PanelTestBridge と共通にする（写しを作らない）
import type { PanelTestBridge } from '../fixtures/editor-panel/bootstrap';

const ELEMENT = 'sample-point-guide';
const REF = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };

/** 試験の覗き窓（配信の転送先・別の親のページ・外部資源の到達を数える）を起こす */
async function startProbe() {
  const hits: string[] = [];
  const server = http.createServer((request, response) => {
    hits.push(request.url ?? '');
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    if (url.pathname === '/parent-page') {
      // 別の親の頁。query の target をそのまま iframe にする（Electron の親頁から埋め込まれる）
      const target = url.searchParams.get('target') ?? '';
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(
        `<!doctype html><title>Wrong parent</title><body><div id="host"></div>` +
          `<script>\nconst frame = document.createElement('iframe');\nframe.src = ${JSON.stringify(target)};\ndocument.getElementById('host').appendChild(frame);\n</script></body>`,
      );
      return;
    }
    response.writeHead(204, { 'cache-control': 'no-store' });
    response.end();
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address()!.port));
  });
  return {
    port,
    origin: `http://localhost:${port}`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** 空の親コンテナで通信を開き、発行の結果を記録する窓を頁に置く */
async function openChannelInParent(page: import('@playwright/test').Page, buildId: string) {
  await page.evaluate(
    ({ ref, buildId, element }) => {
      const container = document.createElement('div');
      container.id = 'panel-container';
      document.body.appendChild(container);
      const log: string[] = [];
      (window as unknown as { __panelLog: string[] }).__panelLog = log;
      const record = (entry: string) => log.push(entry);
      const bridge = (window as unknown as { __maplatPanelTest?: PanelTestBridge }).__maplatPanelTest;
      if (!bridge) throw new Error('the panel test bridge is not installed');
      const channelPromise = bridge.issue(ref, buildId).then(({ url, lease }) => {
        window.__panelIssued = { url, lease };
        return import('./assets/panel-test-driver.js').then((driver) => {
          const channel = driver.openPanelChannel({
            container,
            url,
            element,
            events: {
              onReady: () => {
                record('ready');
                channel.sendInit({ locale: 'ja', theme: 'light', revision: 1, context: { pointCount: 3 } });
              },
              onMounted: () => record('mounted'),
              onClose: () => record('close'),
              onError: (code: string) => record(`error:${code}`),
              onFailure: (code: string) => record(`failure:${code}`),
            },
          });
          window.__panelChannel = channel;
          record('opened');
          return channel;
        });
      });
      window.__panelOpen = channelPromise;
      return channelPromise;
    },
    { ref: REF, buildId, element: ELEMENT },
  );
}

/** 発行だけ受けて、頁の外（node 側）で応答を眺める */
async function issueOnly(page: import('@playwright/test').Page, buildId: string): Promise<string> {
  const issued = await page.evaluate(
    ({ ref, buildId }) =>
      (window as unknown as { __maplatPanelTest?: PanelTestBridge })
        .__maplatPanelTest!.issue(ref, buildId),
    { ref: REF, buildId },
  );
  return issued.url;
}

/** 台帳と同じく URL の query に載っている本文のビルド ID（main が起動時に載せる） */
async function readBuilds(page: import('@playwright/test').Page): Promise<Record<string, string>> {
  return page.evaluate(() => JSON.parse(new URLSearchParams(location.search).get('panelBuilds') ?? '{}'));
}

function panelLogOf(page: import('@playwright/test').Page) {
  return page.evaluate(() => (window as unknown as { __panelLog?: string[] }).__panelLog ?? []);
}

/** 発行された URL の子 frame を探す（実 URL は fragment が付いた形で読まれている） */
function childFrameOfIssued(page: import('@playwright/test').Page, issuedUrl: string) {
  return page.frames().find((candidate) => candidate.url().startsWith(issuedUrl));
}

test('正しい親で hello・start・初期値・mounted が通り、本文に表示値が届く', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const builds = await readBuilds(page);
  await openChannelInParent(page, builds.default);
  await page.waitForFunction(() => {
    const log = (window as unknown as { __panelLog?: string[] }).__panelLog ?? [];
    return log.includes('mounted') || log.some((entry) => entry.startsWith('failure:'));
  });
  // 通信成立の正例が無ければ隔離成功と判定しない
  await expect.poll(() => panelLogOf(page)).toEqual(['opened', 'ready', 'mounted']);
  // 親は Electron の app://bundle（Web 用の許可した親とは違う）
  expect(await page.evaluate(() => location.origin)).toBe('app://bundle');
  // 親の登録表は v2 の設定で動いている（パネルの宣言を登録して active を見る）
  await page.evaluate(() => {
    const manifest = {
      manifestVersion: 1,
      id: '@example/alpha',
      version: '1.0.0',
      name: 'Point guide provider',
      kind: 'editor',
      license: 'MIT',
      contributes: {
        editor: {
          panelVersion: 1,
          panels: [{ id: 'guide', title: { ja: '対応点ガイド' }, place: 'mapEdit.header', element: 'sample-point-guide', context: 'point-count' }],
        },
      },
    };
    (window as unknown as { maplatEditor: { plugins: { register(manifest: unknown, impl: unknown): () => void } } })
      .maplatEditor.plugins.register(manifest, {});
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { maplatEditor: { plugins: { list(): Array<{ state: string }> } } })
          .maplatEditor.plugins.list().map((entry) => entry.state),
      ),
    )
    .toEqual(['active']);

  // iframe は sandbox・no-referrer・検査済み URL・使い捨ての乱数付きで読まれている
  const issued = await page.evaluate(() => (window as unknown as { __panelIssued: { url: string } }).__panelIssued);
  const frame = childFrameOfIssued(page, issued.url);
  expect(frame).toBeDefined();
  const frameInfo = await page.evaluate(() => {
    const frameElement = document.querySelector<HTMLIFrameElement>('#panel-container iframe');
    return {
      sandbox: frameElement?.getAttribute('sandbox') ?? null,
      referrerPolicy: frameElement?.getAttribute('referrerpolicy') ?? null,
      src: frameElement?.getAttribute('src') ?? null,
    };
  });
  expect(frameInfo.sandbox).toBe('allow-scripts');
  expect(frameInfo.referrerPolicy).toBe('no-referrer');
  expect(frameInfo.src).toMatch(new RegExp(`^${issued.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}#[0-9a-f]{32}$`));
  // 本文は初期値を描いている（描画の言語も UI の言語に従う）
  const inside = await frame!.evaluate(() => ({
    lang: document.documentElement.lang,
    text: document.body ? document.body.textContent : '',
  }));
  expect(inside.lang).toBe('ja');
  expect(inside.text).toContain('現在の対応点: 3 点');
});

test('本文の応答は CSP と親の限定を載せ、一回しか使えない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const builds = await readBuilds(page);
  const url = await issueOnly(page, builds.default);
  const response = await fetch(url);
  expect(response.status).toBe(200);
  const headers = response.headers;
  expect(headers.get('content-type')).toContain('text/html');
  expect(headers.get('cache-control')).toBe('no-store');
  // 転送は無く、通常 HTML 用の拒否ヘッダも重ねない
  expect(headers.get('location')).toBeNull();
  expect(headers.get('x-frame-options')).toBeNull();
  const csp = headers.get('content-security-policy') ?? '';
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("base-uri 'none'");
  expect(csp).toContain('frame-ancestors app://bundle');
  expect(csp).toMatch(/script-src 'sha256-/);
  // 再利用はできない（二回目は実行不能な失敗応答）
  const second = await fetch(url);
  expect(second.status).toBeGreaterThanOrEqual(400);
  expect((second.headers.get('content-security-policy') ?? '').includes("script-src 'none'")).toBe(true);
});

test('frame-ancestors は別の親を拒否する', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const probe = await startProbe();
  try {
    const builds = await readBuilds(page);
    // 一回用 URL を事前取得しない（次の埋め込みの要求がこの URL の最初の要求になる）
    const url = await issueOnly(page, builds.default);
    // 親の CSP は frame-src に http://localhost を許しているので、別の親の頁を
    // 親の頁（app://bundle）の iframe として埋め、その中に本文の URL を iframe で置く。
    // 祖先に別の親が入るので、応答の frame-ancestors に拒まれる
    const refusals: string[] = [];
    const onConsole = (message: { text(): string }) => refusals.push(message.text());
    page.on('console', onConsole);
    // 埋め込まれた iframe が発行 URL を実際に要求した時の応答を採取する
    const seen: Array<{ status: number; location: string | null; csp: string }> = [];
    const onPanelResponse = (response: { url(): string; status(): number; headers(): Record<string, string> }) => {
      if (response.url() !== url) return;
      seen.push({
        status: response.status(),
        location: response.headers()['location'] ?? null,
        csp: response.headers()['content-security-policy'] ?? '',
      });
    };
    page.on('response', onPanelResponse);
    await page.evaluate(
      (wrongParentUrl) => {
        const frameElement = document.createElement('iframe');
        frameElement.src = wrongParentUrl;
        document.body.appendChild(frameElement);
      },
      `${probe.origin}/parent-page?target=${encodeURIComponent(url)}`,
    );
    // 埋め込みの要求への応答は 200 で、Location が無く、frame-ancestors は許可した親一つだけ
    await expect.poll(() => seen.length, { timeout: 10000 }).toBeGreaterThan(0);
    for (const response of seen) {
      expect(response.status).toBe(200);
      expect(response.location).toBeNull();
      const frameAncestors = response.csp
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('frame-ancestors '));
      expect(frameAncestors).toBe('frame-ancestors app://bundle');
    }
    // 同じ読み込みに対してブラウザーの埋め込み拒否が届く（実 Electron の Chromium が frame-ancestors を守った）
    await expect
      .poll(() => refusals.some((text) => text.includes('frame-ancestors')), { timeout: 10000 })
      .toBe(true);
    // 本文は起動しない（どの frame でも SDK は走っていない）
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      const ran = await frame
        .evaluate(() => (window as unknown as { __panelBodyRan?: boolean }).__panelBodyRan === true)
        .catch(() => null);
      expect(ran).not.toBe(true);
    }
    page.removeListener('response', onPanelResponse);
    page.removeListener('console', onConsole);
  } finally {
    await probe.close();
  }
});

test('SDK の送信先だけを別の親にすると、実行済みでも hello は届かない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const builds = await readBuilds(page);
  // 試験専用の本文: 埋め込みは実際の親（app://bundle）を許可したまま、hello の targetOrigin だけ別の親
  await openChannelInParent(page, builds.wrongTarget);
  // 実際の親を埋め込み許可したままなので iframe は読める
  await page.waitForSelector('#panel-container iframe');
  await page.waitForTimeout(3000);
  // 本文のスクリプトが確かに走っていることを子 frame の中で確かめる
  const issuedUrl = await page.evaluate(
    () => (window as unknown as { __panelIssued: { url: string } }).__panelIssued.url,
  );
  const frame = childFrameOfIssued(page, issuedUrl);
  expect(frame).toBeDefined();
  const inside = await frame!.evaluate(() => ({
    ran: (window as unknown as { __panelBodyRan?: boolean }).__panelBodyRan === true,
    readyState: document.readyState,
    hasDocument: Boolean(document.body),
  }));
  expect(inside.ran).toBe(true);
  expect(['interactive', 'complete']).toContain(inside.readyState);
  expect(inside.hasDocument).toBe(true);
  // hello が targetOrigin に拒まれて届かない。ready にも mounted にも失敗にも進まない
  const log = await panelLogOf(page);
  expect(log).toEqual(['opened']);
});

test('転送負例: 配信は 302・307 を遮断し、実行不能な 4xx にする', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const probe = await startProbe();
  try {
    const builds = await readBuilds(page);
    const arm = async (status: number, location: string) =>
      page.evaluate(
        ({ status, location }) =>
          (window as unknown as { __maplatPanelTest?: PanelTestBridge })
            .__maplatPanelTest!.armRedirect({ status, location }),
        { status, location },
      );
    // 送出直前の検査の手前で 302（別 origin・fragment なし）を注入する
    await arm(302, `${probe.origin}/redirect-target`);
    const cross = await issueOnly(page, builds.default);
    const crossResponse = await fetch(cross);
    expect(crossResponse.status).toBe(409);
    expect(crossResponse.headers.get('location')).toBeNull();
    expect((crossResponse.headers.get('content-security-policy') ?? '')).toContain("script-src 'none'");
    // 同一 origin の 307 も同じく遮断する
    const sameOriginLocation = new URL('/panel/other-path', cross);
    await arm(307, sameOriginLocation.toString());
    const same = await issueOnly(page, builds.default);
    const sameResponse = await fetch(same);
    expect(sameResponse.status).toBe(409);
    expect(sameResponse.headers.get('location')).toBeNull();
    // 実際の iframe で読んでも、転送先への到達・hello・start はゼロ
    await arm(302, `${probe.origin}/redirect-target`);
    const panelResponses: { url: string; status: number; location: string | null }[] = [];
    const onResponse = (response: { url(): string; status(): number; headers(): Record<string, string> }) => {
      panelResponses.push({
        url: response.url(),
        status: response.status(),
        location: response.headers()['location'] ?? null,
      });
    };
    page.on('response', onResponse);
    await openChannelInParent(page, builds.default);
    await page.waitForSelector('#panel-container iframe');
    await page.waitForTimeout(3000);
    page.removeListener('response', onResponse);
    expect(await panelLogOf(page)).toEqual(['opened']);
    expect(probe.hits.filter((hit) => hit === '/redirect-target')).toEqual([]);
    // 子 frame の要求は遮断後の失敗応答（Location の無い 4xx）に当たっている
    const issuedUrl = await page.evaluate(
      () => (window as unknown as { __panelIssued: { url: string } }).__panelIssued.url,
    );
    const child = panelResponses.filter((entry) => entry.url === issuedUrl);
    expect(child.length).toBeGreaterThan(0);
    for (const entry of child) {
      expect(entry.status).toBeGreaterThanOrEqual(400);
      expect(entry.location).toBeNull();
    }
  } finally {
    await probe.close();
  }
});

test('失効した lease の URL はすぐに使えなくなる', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const builds = await readBuilds(page);
  const issued = await page.evaluate(
    ({ ref, buildId }) =>
      (window as unknown as { __maplatPanelTest?: PanelTestBridge })
        .__maplatPanelTest!.issue(ref, buildId),
    { ref: REF, buildId: builds.default },
  );
  // 先に読んでパスを消費しない。失効の要求は親の頁から main まで届く
  await page.evaluate(
    (lease) =>
      (window as unknown as { __maplatPanelTest?: PanelTestBridge }).__maplatPanelTest!.revoke(lease),
    issued.lease,
  );
  const blocked = await fetch(issued.url);
  expect(blocked.status).toBeGreaterThanOrEqual(400);
  expect((blocked.headers.get('content-security-policy') ?? '').includes("script-src 'none'")).toBe(true);
});

test('子は親の DOM・登録表・preload・IPC に届かず、別窓・上位遷移・ダウンロード・権限・外部資源を許されない', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const probe = await startProbe();
  const consoleMessages: string[] = [];
  page.on('console', (message) => consoleMessages.push(message.text()));
  try {
    const builds = await readBuilds(page);
    await openChannelInParent(page, builds.default);
    await page.waitForFunction(() => {
      const log = (window as unknown as { __panelLog?: string[] }).__panelLog ?? [];
      return log.includes('mounted');
    });
    const frame = page.frames().find((candidate) => candidate.url().startsWith('http://localhost:'));
    expect(frame).toBeDefined();

    // 親の DOM・登録表・preload・IPC・node の大域には届かない
    const reach = await frame!.evaluate(() => ({
      parentDocument: (() => {
        try {
          void (window.parent as unknown as { document: unknown }).document;
          return 'reached';
        } catch {
          return 'blocked';
        }
      })(),
      registry: typeof (window as unknown as { maplatEditor?: unknown }).maplatEditor,
      preloadBridge: typeof (window as unknown as { __maplatPanelTest?: unknown }).__maplatPanelTest,
      ipcRenderer: typeof (window as unknown as { ipcRenderer?: unknown }).ipcRenderer,
      nodeGlobals: typeof process === 'undefined' && typeof global === 'undefined' ? 'none' : 'present',
      windowOpen: window.open('http://localhost:9/'),
    }));
    expect(reach.parentDocument).toBe('blocked');
    expect(reach.registry).toBe('undefined');
    expect(reach.preloadBridge).toBe('undefined');
    expect(reach.ipcRenderer).toBe('undefined');
    expect(reach.nodeGlobals).toBe('none');
    expect(reach.windowOpen).toBeNull();

    // 上位遷移を試しても親の在り処は変わらない
    await frame!.evaluate(() => {
      try {
        (window.top as unknown as { location: Location }).location.href = 'http://localhost:9/';
      } catch {
        // 許されていない場合は例外になる
      }
    });
    await page.waitForTimeout(1000);
    expect(await page.evaluate(() => location.origin)).toBe('app://bundle');

    // 権限要求は拒まれる（要求そのものが main の権限の判定で拒否される）
    const permission = await frame!.evaluate(
      () =>
        new Promise<string>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            () => resolve('granted'),
            () => resolve('denied'),
          );
        }),
    );
    expect(permission).toBe('denied');

    // 外部資源の読込は本文の CSP に遮られる（覗き窓には届かない）
    await frame!.evaluate(
      (probeOrigin) => {
        const image = new Image();
        image.src = `${probeOrigin}/external-probe.png`;
        document.body.appendChild(image);
      },
      probe.origin,
    );
    // ダウンロードは sandbox に遮られる
    await frame!.evaluate(() => {
      const blob = new Blob(['x'], { type: 'text/plain' });
      const anchor = document.createElement('a');
      anchor.href = URL.createObjectURL(blob);
      anchor.download = 'panel-download.txt';
      document.body.appendChild(anchor);
      anchor.click();
    });
    await page.waitForTimeout(1500);
    // 外部資源の読込は本文の CSP に遮られる（覗き窓には届かない）
    expect(probe.hits.filter((hit) => hit === '/external-probe.png')).toEqual([]);
    expect(consoleMessages.some((text) => text.includes("default-src 'none'"))).toBe(true);
    // ダウンロードは sandbox に遮られる。main までダウンロードが届かないことで独立に確かめる
    const downloads = await page.evaluate(
      () => (window as unknown as { __maplatPanelTest?: PanelTestBridge })
        .__maplatPanelTest!.downloadCount(),
    );
    expect(downloads).toBe(0);
  } finally {
    await probe.close();
  }
});

test('再読込で世代が失効し、本文は取り除かれる', async ({ panelTestApp }) => {
  const { page } = panelTestApp;
  const builds = await readBuilds(page);
  await openChannelInParent(page, builds.default);
  await page.waitForFunction(() => {
    const log = (window as unknown as { __panelLog?: string[] }).__panelLog ?? [];
    return log.includes('mounted');
  });
  const frame = page.frames().find((candidate) => candidate.url().startsWith('http://localhost:'));
  expect(frame).toBeDefined();
  await frame!.evaluate(() => {
    location.reload();
  }).catch(() => {
    // 再読込で実行文脈が消えることがある
  });
  await page.waitForFunction(() => {
    const log = (window as unknown as { __panelLog?: string[] }).__panelLog ?? [];
    return log.includes('failure:document');
  });
  await expect.poll(() => panelLogOf(page)).toEqual(['opened', 'ready', 'mounted', 'failure:document']);
  // 世代は閉じて、枠内の文書は取り除かれている
  const children = await page.evaluate(() => document.getElementById('panel-container')!.childElementCount);
  expect(children).toBe(0);
});

test('保存先は試験の外のデータを使わない', async ({ panelTestApp }) => {
  const { page, saveDir } = panelTestApp;
  const saveFolder = await page.evaluate(() => window.settings.get('saveFolder'));
  const path = await import('node:path');
  expect(path.resolve(saveFolder).startsWith(path.resolve(saveDir) + path.sep)).toBe(true);
});
