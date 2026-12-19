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

/** 選び元の一覧の項目。省いた欄は、幅と高さが 100・公開できる・画像なし */
export interface ExampleSourceItem {
  id: string;
  title: string;
  /** プラグインが返す値そのまま（許されない値も渡せる） */
  thumbnailUrl?: string | null;
  width?: number;
  height?: number;
  publishable?: boolean;
}

/** list の答え。'fail' は拒否で終わる */
export type ExampleListAnswer = { items: ExampleSourceItem[]; next?: string; truncated?: boolean } | 'fail';

/** pick の答え（置き場ごとの値か、失敗の文）。地図画像の答えは、形の違う答えも作れるよう type を文字列にしてある */
export type ExamplePickAnswer =
  | { uid: string }
  | { url: string }
  | { err: ExampleText }
  | { delivery: { type: string; url: string }; width: number; height: number; warnings?: unknown[] };

export interface ExampleSourceSpec {
  id: string;
  title: ExampleText;
  /** 置き場の名前（"asset"・"iiifImport"・"mapImage"） */
  place: string;
  /** list がすぐ返す項目（list が 'wait' のときは使わない） */
  items?: ExampleSourceItem[];
  /** 'wait' は settleExampleList で答えるまで待つ。'fail' は拒否で終わる。省けば items をすぐ返す */
  list?: 'wait' | 'fail';
  /** すぐ返す答え。'wait' は settleExamplePick で答えるまで待つ。省けば 'wait' */
  pick?: ExamplePickAnswer | 'wait';
}

export interface ExamplePluginSpec {
  /** "@example/…" の形 */
  id: string;
  version?: string;
  /** 操作の宣言。選び元だけのプラグインでは省く */
  actions?: ExampleActionSpec[];
  /** 選び元の宣言と、その振る舞い */
  sources?: ExampleSourceSpec[];
  /** uid ごとの canRun の答え。"*" は、ほかの全部の uid。無い uid は false */
  canRun?: Record<string, ExampleAvailability>;
  /** canRun を待たせる（settleExampleCanRun で答える） */
  holdCanRun?: boolean;
  run?: ExampleRun;
}

export interface ExamplePluginCalls {
  canRun: Array<{ action: string; targets: Array<{ kind: string; uid: string }> }>;
  run: Array<{ action: string; args: { invocationId: string; targets: Array<{ kind: string; uid: string }>; locale: string } }>;
  list: Array<{ source: string; args: { q?: string; cursor?: string; locale?: string } }>;
  pick: Array<{ source: string; id: string; context: { locale?: string; mapUid?: string } }>;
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
    calls: { canRun: [], run: [], list: [], pick: [] },
    pendingCanRun: [],
    pendingRuns: [],
    pendingLists: [],
    pendingPicks: [],
    lastInvocationId: '',
  };
  const answerFor = (targets: Array<{ uid: string }>, answers: Record<string, unknown>) =>
    Object.fromEntries(targets.map((target) => [target.uid, answers[target.uid] ?? answers['*'] ?? false]));
  const impl: { actions: Record<string, unknown>; sources: Record<string, unknown> } = { actions: {}, sources: {} };
  for (const action of spec.actions ?? []) {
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
  // 選び元: list は { items, next?, truncated? } を、pick は置き場ごとの値か { err } を返す
  const listAnswer = (answer: any) => {
    if (answer === 'fail') return Promise.reject(new Error('the example source failed to list'));
    const items = (answer.items as Array<Record<string, unknown>>).map((entry) => ({
      thumbnailUrl: null,
      width: 100,
      height: 100,
      publishable: true,
      ...entry,
    }));
    return Promise.resolve({ ...answer, items });
  };
  for (const source of spec.sources ?? []) {
    impl.sources[source.id] = {
      list(args: { q?: string; cursor?: string; locale?: string }) {
        handle.calls.list.push({ source: source.id, args: { ...args } });
        if (source.list === 'fail') return listAnswer('fail');
        if (source.list !== 'wait') return listAnswer({ items: source.items ?? [] });
        return new Promise((resolve) => {
          handle.pendingLists.push({ source: source.id, settle: (answer: unknown) => resolve(listAnswer(answer)) });
        });
      },
      pick(pickedId: string, context: { locale?: string; mapUid?: string }) {
        handle.calls.pick.push({ source: source.id, id: pickedId, context: { ...context } });
        const behaviour = source.pick ?? 'wait';
        if (behaviour !== 'wait') return Promise.resolve(behaviour);
        return new Promise((resolve) => {
          handle.pendingPicks.push({ source: source.id, settle: resolve });
        });
      },
    };
  }
  const editor: { actions?: unknown; sources?: unknown } = {};
  if (spec.actions) editor.actions = spec.actions;
  if (spec.sources) editor.sources = spec.sources.map(({ id, title, place }) => ({ id, title, place }));
  const manifest = {
    manifestVersion: 1,
    id: spec.id,
    version: spec.version ?? '1.0.0',
    name: 'Example plugin',
    kind: 'editor',
    license: 'LicenseRef-Example-Internal',
    requires: { host: { 'maplat-editor': '>=1.3' } },
    contributes: { editor },
  };
  // 実装の組には、宣言した側だけを入れる
  const off = registry.register(manifest, {
    ...(spec.actions ? { actions: impl.actions } : {}),
    ...(spec.sources ? { sources: impl.sources } : {}),
  });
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

/**
 * 登録を外す関数と、DOM の要素の click() を、同じ同期の処理の中で続けて呼ぶ。
 * 外した知らせ（マイクロタスク）が画面へ届く前に押すので、画面の見え方（押せるか・数）は古いまま
 */
export async function unregisterExamplePluginAndClick(page: Page, id: string, selector: string): Promise<void> {
  await page.evaluate(({ pluginId, css }) => {
    (window as any).__examplePluginHost?.[pluginId]?.off();
    const target = document.querySelector<HTMLElement>(css);
    if (!target) throw new Error(`nothing matches ${css}`);
    target.click();
  }, { pluginId: id, css: selector });
}

/** canRun・run・list・pick が受けた引数の記録（今の登録の分） */
export async function examplePluginCalls(page: Page, id: string): Promise<ExamplePluginCalls> {
  return page.evaluate((pluginId) => {
    const calls = (window as any).__examplePluginHost?.[pluginId]?.calls;
    return JSON.parse(JSON.stringify(calls ?? { canRun: [], run: [], list: [], pick: [] }));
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

/**
 * 待たせている list に答える。index を渡せば、その選び元の待ちのうち index 番目（0 始まり。古い順）だけに、
 * 省けば全部に答える。答えた数を返す
 */
export async function settleExampleList(
  page: Page,
  id: string,
  sourceId: string,
  answer: ExampleListAnswer,
  index?: number,
): Promise<number> {
  return page.evaluate(({ pluginId, source, value, at }) => {
    const handle = (window as any).__examplePluginHost[pluginId];
    const waiting = handle.pendingLists.filter((entry: any) => entry.source === source);
    const chosen = at === null ? waiting : waiting.slice(at, at + 1);
    handle.pendingLists = handle.pendingLists.filter((entry: any) => !chosen.includes(entry));
    for (const entry of chosen) entry.settle(value);
    return chosen.length;
  }, { pluginId: id, source: sourceId, value: answer, at: index ?? null });
}

/** 待たせている pick に答える。答えた数を返す */
export async function settleExamplePick(page: Page, id: string, sourceId: string, answer: ExamplePickAnswer): Promise<number> {
  return page.evaluate(({ pluginId, source, value }) => {
    const handle = (window as any).__examplePluginHost[pluginId];
    const chosen = handle.pendingPicks.filter((entry: any) => entry.source === source);
    handle.pendingPicks = handle.pendingPicks.filter((entry: any) => !chosen.includes(entry));
    for (const entry of chosen) entry.settle(value);
    return chosen.length;
  }, { pluginId: id, source: sourceId, value: answer });
}
