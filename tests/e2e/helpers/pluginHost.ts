// ホストを模して、登録の表（window.maplatEditor.plugins）にプラグインを登録する e2e の土台。
//
// 製品の bundle には何も足さない。試験のコードが renderer で register(manifest, impl) を呼ぶ
// （本物のホストの起動のコードがすることと同じ）。実装の関数は値として渡せないので、page.evaluate の
// 中で組み立てる。手綱（解除の関数・呼ばれた記録・待たせている呼び出し）は
// window.__examplePluginHost[<プラグインの id>] に置く。
import type { Page } from '@playwright/test';

/** 文言（文字列か、言語ごとの文字列の組） */
export type ExampleText = string | Record<string, string>;

export interface ExampleActionSpec {
  id: string;
  title: ExampleText;
  places: string[];
  requireClean?: boolean;
  confirm?: { message: ExampleText; destructive?: boolean };
  refreshAfter?: 'none';
}

export type ExampleAvailability = boolean | { disabled: ExampleText };

/** run の振る舞い。wait は settleExampleRun で終わらせるまで待つ。never は答えない */
export type ExampleRun =
  | { kind: 'ok' }
  | { kind: 'err'; err: ExampleText }
  | { kind: 'wait' }
  | { kind: 'never' };

export interface ExamplePluginSpec {
  /** "@example/…" の形 */
  id: string;
  version?: string;
  actions: ExampleActionSpec[];
  /** uid ごとの canRun の答え。"*" は、ほかの全部の uid。無い uid は false */
  canRun?: Record<string, ExampleAvailability>;
  /** canRun を待たせる（settleExampleCanRun で答える） */
  holdCanRun?: boolean;
  run?: ExampleRun;
}

export interface ExamplePluginCalls {
  canRun: Array<{ action: string; targets: Array<{ kind: string; uid: string }> }>;
  run: Array<{ action: string; args: { invocationId: string; targets: Array<{ kind: string; uid: string }>; locale: string } }>;
}

/**
 * renderer の中で動く。spec から manifest と実装を組み立てて登録し、手綱を置く。
 * replace が true のときは、同じ id の前の登録を、同じ同期の処理の中で先に外す。
 */
function installInPage({ spec, replace }: { spec: ExamplePluginSpec; replace: boolean }): void {
  const scope = window as unknown as {
    maplatEditor?: { plugins: { register(manifest: unknown, impl: unknown): () => void } };
    __examplePluginHost?: Record<string, any>;
  };
  const registry = scope.maplatEditor?.plugins;
  if (!registry) throw new Error('the plugin entry point is not installed');
  const hosts = (scope.__examplePluginHost ??= {});
  if (replace) hosts[spec.id]?.off();
  else if (hosts[spec.id]?.registered) throw new Error(`${spec.id} is already registered`);

  const handle: any = {
    registered: true,
    answers: spec.canRun ?? {},
    holdCanRun: spec.holdCanRun === true,
    run: spec.run ?? { kind: 'ok' },
    calls: { canRun: [], run: [] },
    pendingCanRun: [],
    pendingRuns: [],
    lastInvocationId: '',
  };
  const answerFor = (targets: Array<{ uid: string }>, answers: Record<string, unknown>) =>
    Object.fromEntries(targets.map((target) => [target.uid, answers[target.uid] ?? answers['*'] ?? false]));
  const impl: { actions: Record<string, unknown> } = { actions: {} };
  for (const action of spec.actions) {
    impl.actions[action.id] = {
      canRun(targets: Array<{ kind: string; uid: string }>) {
        handle.calls.canRun.push({ action: action.id, targets: targets.map((target) => ({ ...target })) });
        if (!handle.holdCanRun) return Promise.resolve(answerFor(targets, handle.answers));
        return new Promise((resolve) => {
          handle.pendingCanRun.push((answers: Record<string, unknown>) => resolve(answerFor(targets, answers)));
        });
      },
      run(args: { invocationId: string; targets: Array<{ kind: string; uid: string }>; locale: string }) {
        handle.calls.run.push({
          action: action.id,
          args: { invocationId: args.invocationId, targets: args.targets.map((target) => ({ ...target })), locale: args.locale },
        });
        handle.lastInvocationId = args.invocationId;
        const behaviour = handle.run;
        if (behaviour.kind === 'ok') return Promise.resolve({ ok: true });
        if (behaviour.kind === 'err') return Promise.resolve({ err: behaviour.err });
        if (behaviour.kind === 'never') return new Promise(() => {});
        return new Promise((resolve) => {
          handle.pendingRuns.push(resolve);
        });
      },
    };
  }
  const manifest = {
    manifestVersion: 1,
    id: spec.id,
    version: spec.version ?? '1.0.0',
    name: 'Example plugin',
    kind: 'editor',
    license: 'LicenseRef-Example-Internal',
    requires: { host: { 'maplat-editor': '>=1.3' } },
    contributes: { editor: { actions: spec.actions } },
  };
  const off = registry.register(manifest, impl);
  handle.off = () => {
    handle.registered = false;
    off();
  };
  hosts[spec.id] = handle;
}

/** プラグインを登録する */
export async function registerExamplePlugin(page: Page, spec: ExamplePluginSpec): Promise<void> {
  await page.evaluate(installInPage, { spec, replace: false });
}

/** 同じ同期の処理の中で、外して登録し直す（表の知らせは 1 回になる） */
export async function reregisterExamplePlugin(page: Page, id: string, spec: ExamplePluginSpec): Promise<void> {
  if (spec.id !== id) throw new Error('reregisterExamplePlugin: the id must stay the same');
  await page.evaluate(installInPage, { spec, replace: true });
}

export async function unregisterExamplePlugin(page: Page, id: string): Promise<void> {
  await page.evaluate((pluginId) => {
    (window as any).__examplePluginHost?.[pluginId]?.off();
  }, id);
}

/** canRun・run が受けた引数の記録（今の登録の分） */
export async function examplePluginCalls(page: Page, id: string): Promise<ExamplePluginCalls> {
  return page.evaluate((pluginId) => {
    const calls = (window as any).__examplePluginHost?.[pluginId]?.calls;
    return JSON.parse(JSON.stringify(calls ?? { canRun: [], run: [] }));
  }, id);
}

/** この後の canRun の答えを替える（登録はそのまま。画面が聞き直した時に効く） */
export async function setExampleAnswers(page: Page, id: string, canRun: Record<string, ExampleAvailability>): Promise<void> {
  await page.evaluate(({ pluginId, answers }) => {
    (window as any).__examplePluginHost[pluginId].answers = answers;
  }, { pluginId: id, answers: canRun });
}

/** この後の run の振る舞いを替える */
export async function setExampleRun(page: Page, id: string, run: ExampleRun): Promise<void> {
  await page.evaluate(({ pluginId, behaviour }) => {
    (window as any).__examplePluginHost[pluginId].run = behaviour;
  }, { pluginId: id, behaviour: run });
}

/** 待たせている canRun に答えを返す（答えの形は ExamplePluginSpec.canRun と同じ） */
export async function settleExampleCanRun(page: Page, id: string, answer: Record<string, ExampleAvailability>): Promise<number> {
  return page.evaluate(({ pluginId, answers }) => {
    const handle = (window as any).__examplePluginHost[pluginId];
    const pending = handle.pendingCanRun.splice(0);
    for (const settle of pending) settle(answers);
    return pending.length;
  }, { pluginId: id, answers: answer });
}

/** 待たせている run を終わらせる */
export async function settleExampleRun(page: Page, id: string, result: { ok: true } | { err: ExampleText }): Promise<number> {
  return page.evaluate(({ pluginId, value }) => {
    const handle = (window as any).__examplePluginHost[pluginId];
    const pending = handle.pendingRuns.splice(0);
    for (const settle of pending) settle(value);
    return pending.length;
  }, { pluginId: id, value: result });
}

/** いちばん新しい実行の進み具合を、ホストの口（host.reportProgress）で知らせる */
export async function reportExampleProgress(
  page: Page,
  id: string,
  progress: { message: ExampleText; percent?: number },
): Promise<void> {
  await page.evaluate(({ pluginId, value }) => {
    const handle = (window as any).__examplePluginHost[pluginId];
    (window as any).maplatEditor.plugins.host.reportProgress(handle.lastInvocationId, value);
  }, { pluginId: id, value: progress });
}
