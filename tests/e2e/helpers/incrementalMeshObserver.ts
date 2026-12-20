/**
 * 実 Web Worker プロトコルの受動観測。要求と応答はそのまま通し、結果を差し替えない。
 * restore → applyEdits → finalize（清書の判断）を、worker の返事そのもので確かめる。
 */
import { expect, type Page } from '@playwright/test';

export interface MeshTraceEntry {
  seq: number; at: number; worker: number; id: number;
  direction: 'request' | 'response'; type: string;
  payload?: any; result?: any; error?: string;
}
export interface MeshState {
  compiled: any; gcps: any[]; edges: any[]; diagnostics: any;
  history: any; generation: number; isDirty: boolean;
  trace: MeshTraceEntry[];
}

/** MapEdit を開く前に仕込む（renderer の再読込後も残る） */
export async function installMeshObserver(page: Page): Promise<void> {
  const install = () => {
    const g = window as any;
    if (g.__incrementalMeshObserver) return;
    const state = g.__incrementalMeshObserver = {
      trace: [] as any[], pending: 0, lastActivity: Date.now(), overflow: false,
    };
    const requests = new WeakMap<Worker, Map<number, string>>();
    const ids = new WeakMap<Worker, number>();
    let nextWorker = 0, seq = 0;
    const copy = (v: any) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    const record = (entry: any) => {
      state.lastActivity = Date.now();
      if (state.trace.length >= 3000) { state.overflow = true; return; }
      state.trace.push({ seq: ++seq, at: state.lastActivity, ...entry });
    };
    const method = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, ...rest: any[]) {
      const supported = ['rebuild', 'restore', 'applyEdits', 'getCompiled',
        'getSnapshot', 'finalize', 'disposeLayer', 'updateTin'];
      if (message && typeof message.id === 'number' && supported.includes(message.type)) {
        let pending = requests.get(this);
        if (!pending) {
          pending = new Map(); requests.set(this, pending); ids.set(this, ++nextWorker);
          this.addEventListener('message', (event: MessageEvent) => {
            const r = event.data;
            const map = requests.get(this)!;
            if (!r || !map.has(r.id)) return;
            const type = map.get(r.id)!; map.delete(r.id); state.pending--;
            record({ direction: 'response', worker: ids.get(this), id: r.id, type,
              result: copy(r.result), ...(r.error ? { error: String(r.error) } : {}) });
          });
          this.addEventListener('error', (event: ErrorEvent) => {
            // worker の失敗を表面化させる。捨てられた依頼が済んだことにしない
            for (const [id, type] of requests.get(this)!) {
              record({ direction: 'response', worker: ids.get(this), id, type,
                error: event.message || 'worker error' });
            }
          });
        }
        pending.set(message.id, message.type); state.pending++;
        record({ direction: 'request', worker: ids.get(this), id: message.id,
          type: message.type, payload: copy(message.payload) });
      }
      return Reflect.apply(method, this, [message, ...rest]);
    } as typeof Worker.prototype.postMessage;
  };
  await page.addInitScript(install);
  await page.evaluate(install);
}

export async function readMeshTrace(page: Page): Promise<MeshTraceEntry[]> {
  return page.evaluate(() => {
    const o = (window as any).__incrementalMeshObserver;
    if (!o || o.overflow) throw new Error('mesh observer が無い・溢れた');
    return o.trace;
  });
}

/**
 * 読み取りだけの待機。1.25 秒の静かな区間が、実際の 1 秒のアイドル清書の締切をまたぐ。
 * 時間切れは失敗であって、黙って飛ばさない。保存のような変更を expect.poll の中に入れない。
 * 編集の後は、期待する両面の対応点を渡す。
 */
export async function waitForMeshSettled(page: Page, expectedPoints?: any[]): Promise<void> {
  await expect.poll(() => page.evaluate((expected) => {
    const g = window as any, d = g.testDebug, o = g.__incrementalMeshObserver;
    if (!o || o.overflow) return false;
    const t = d?.tinObjects?.value?.[0];
    if (!t || typeof t !== 'object' || !t.strict_status || !d.historyDebug()?.length) return false;
    if (o.trace.some((x: any) => x.error)) throw new Error('実 worker がエラーを返した');
    if (expected) {
      // 画面側の gcps は層の添字が付く。座標の組 2 つだけを比べる
      const pairs = d.gcps.value.map((p: any) => [p[0], p[1]]);
      if (JSON.stringify(pairs) !== JSON.stringify(expected)) return false;
      // この fixture は軸反転（invert）。follow は専用の読み替えが要る
      if (JSON.stringify(t.points) !== JSON.stringify(expected)) return false;
    }
    return o.pending === 0 && Date.now() - o.lastActivity >= 1250;
  }, expectedPoints), { timeout: 120_000, intervals: [50, 100, 250] }).toBe(true);
}

export async function takeMeshState(page: Page): Promise<MeshState> {
  return page.evaluate(() => {
    const g = window as any, d = g.testDebug, o = g.__incrementalMeshObserver;
    const t = d?.tinObjects?.value?.[0];
    if (!t || typeof t !== 'object') throw new Error('動いている Tin が無い');
    if (!o || o.overflow) throw new Error('mesh observer が無い・溢れた');
    return {
      compiled: t.getCompiled(), gcps: d.gcps.value.map((p: any) => [p[0], p[1]]),
      edges: d.edges.value, diagnostics: d.tinDiagnostics.value.main ?? null,
      history: d.historyDebug(), generation: d.editGeneration.value,
      isDirty: d.isDirty.value, trace: o.trace,
    };
  });
}

/**
 * プロセス再起動後の最初の編集が、保存済みの三角網を戻すこと（restoreMesh の証拠）。
 * 依頼と応答の対応は版（stamp）の一致で見る。観測の seq は依頼の記録と応答の記録が
 * 別の呼び出しの順で入るため、要求→応答の前後関係の証拠にはしない。
 */
export async function assertFirstEditRestored(page: Page, traceStart = 0): Promise<void> {
  const trace = (await readMeshTrace(page)).slice(traceStart);
  const restored = trace.find(e => e.direction === 'response' && e.type === 'restore');
  expect(restored?.result?.status,
    `restoreMesh の応答（result=${JSON.stringify(restored?.result)}）`)
    .toBe('ok');
  const request = trace.find(e => e.direction === 'request' && e.type === 'applyEdits');
  expect(request, '最初の編集が実 applyEdits に届く').toBeTruthy();
  expect(request!.payload.base, '編集が復元した網の版を前提にしている').toEqual(restored!.result.stamp);
  const response = trace.find(e => e.direction === 'response' && e.type === 'applyEdits'
    && e.worker === request!.worker && e.id === request!.id);
  expect(response?.result?.status).toBe('patched');
  expect(response?.result?.patch?.mode).toBe('local');
  expect(response?.result?.full).toBeUndefined();
  expect(trace.filter(e => e.direction === 'request' &&
    (e.type === 'rebuild' || e.type === 'updateTin'))).toEqual([]);
}
