// リモート fetch の共有防御ユーティリティ。scheme 検証・タイムアウト・
// ストリームサイズガードの3点のみを担う（PoiSourceService.fetchRemote/fetchSnapshot
// 冒頭の scheme 検証から抽出。挙動は完全に踏襲し、写像は呼び出し元が行う）。
//
// セキュリティ境界: 本モジュールが行うのはこの3点のみ。localhost・プライベート IP・
// リンクローカルアドレス（169.254.169.254 等）への到達は塞がない（SSRF 対策は対象外）。
// これは既存 PoiSourceService と同一の姿勢であり、本モジュールが新規リスクを導入する
// ものではない。呼び出し元は「guardedFetch を通したから安全」と誤解しないこと。
// 宛先の検査・DNS 解決結果の固定（rebinding 対策）・リダイレクト先の**宛先**の検査は **無い**
// （Node の fetch も既定で最大 20 回まで追随する）。リダイレクト回数の上限も Chromium の既定に
// 任せる。0484 で足したのは「リダイレクト先の scheme が http/https であること」だけである。
//
// 取得そのものは fetchTransport 経由にした。
// 製品（Electron main）では Chromium のネットワークスタックで実行され、
// Node 同梱 brotli の CVE-2026-111497（brotli 展開の範囲外書き込み）を通らない。
// 3点の防御は transport を差し替えても不変（scheme は transport を呼ぶ前に、大きさは
// 応答の読み方で、時間は AbortController で担保している）。
//
// リダイレクト先も含めて http/https 以外を取りに行かない。
// 製品の transport は外部取得専用 session で webRequest により拒否し、理由を
// `UnsupportedSchemeError` で返す。ここではそれを既存の `unsupported-scheme` へ写像し、
// 念のため応答 URL（リダイレクト後の URL）の scheme も本文を読む前に確かめる。
import { getFetchTransport, isHttpUrl, isUnsupportedSchemeError } from './fetchTransport';

export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
export const DEFAULT_REMOTE_MAX_BYTES = 50 * 1024 * 1024;

export type GuardedFetchFailure =
  | { ok: false; code: 'unsupported-scheme' }
  | { ok: false; code: 'too-large' }
  | { ok: false; code: 'network' | 'http-status'; message: string; status?: number };
export type GuardedFetchResult = { ok: true; text: string; contentLanguage?: string } | GuardedFetchFailure;
export type GuardedFetchBytesResult = { ok: true; bytes: Buffer; headers: Headers } | GuardedFetchFailure;

export interface GuardedFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
  /** 呼ぶ側から止める。止めたときは network で返る */
  signal?: AbortSignal;
}

export async function guardedFetch(url: string, options?: GuardedFetchOptions): Promise<GuardedFetchResult> {
  const fetched = await guardedFetchBytes(url, { ...options, headers: { Accept: 'application/json', ...options?.headers } });
  return fetched.ok
    ? { ok: true, text: fetched.bytes.toString('utf8'), contentLanguage: fetched.headers.get('content-language') || undefined }
    : fetched;
}

/** 文字に直さずに取る（タイルなど）。守りは guardedFetch と同じ */
export async function guardedFetchBytes(url: string, options?: GuardedFetchOptions): Promise<GuardedFetchBytesResult> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { ok: false, code: 'unsupported-scheme' };
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { ok: false, code: 'unsupported-scheme' };
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxBytes = options?.maxBytes ?? DEFAULT_REMOTE_MAX_BYTES;

  // 取得は transport 経由（製品では外部取得専用 session の fetch）。scheme 検査はこの解決より
  // 前で済んでいる。transport は file: 等も読めないが、この順序（scheme → transport）を防御の
  // 一部として維持する。解決は try の外で行う: Electron 上で transport 未登録なら
  // 「ネットワーク失敗」ではなくプログラミングの誤りとして投げる（fail loudly。e2e が検出する）。
  const transport = getFetchTransport();

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  options?.signal?.addEventListener('abort', onAbort);
  if (options?.signal?.aborted) onAbort();
  try {
    const response = await transport(url, {
      signal: controller.signal,
      headers: options?.headers,
      // 専用 session でクッキーも共有しないが、念のため明示する
      credentials: 'omit',
    });
    // 二重の防御: 応答 URL（リダイレクト後の URL）が http/https であること。本文はまだ読まない。
    // 実際の主防御は transport 側（専用 session の webRequest）。ここは transport を差し替えた
    // 場合にも同じ不変条件を保つための検査である。
    if (response.url && !isHttpUrl(response.url)) {
      controller.abort();
      return { ok: false, code: 'unsupported-scheme' };
    }
    if (!response.ok) {
      return { ok: false, code: 'http-status', message: `HTTP ${response.status} ${response.statusText}`, status: response.status };
    }
    // content-length が明らかに上限超過なら本文を読まずに打ち切る
    const contentLength = response.headers.get('content-length');
    if (contentLength && Number.parseInt(contentLength, 10) > maxBytes) {
      controller.abort();
      return { ok: false, code: 'too-large' };
    }
    if (!response.body) {
      // body stream 非対応環境の保険 (Node の fetch は常に body を持つ)
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.byteLength > maxBytes) {
        return { ok: false, code: 'too-large' };
      }
      return { ok: true, bytes, headers: response.headers };
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        controller.abort();
        return { ok: false, code: 'too-large' };
      }
      chunks.push(Buffer.from(value));
    }
    return { ok: true, bytes: Buffer.concat(chunks), headers: response.headers };
  } catch (e: any) {
    // リダイレクト先が http/https 以外だった（transport が拒否理由を返した）
    if (isUnsupportedSchemeError(e)) {
      return { ok: false, code: 'unsupported-scheme' };
    }
    const message = e?.name === 'AbortError' ? 'Fetch timed out' : String(e);
    return { ok: false, code: 'network', message };
  } finally {
    clearTimeout(timeout);
    options?.signal?.removeEventListener('abort', onAbort);
  }
}
