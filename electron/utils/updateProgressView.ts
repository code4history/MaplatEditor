// #347: 更新のダウンロード中の小窓に出す中身を決める純関数と、ダウンロードの流れ。electron を import しない
// （smoke が node で直接読む。前例: updatePolicy.ts・updateFeed.ts）。
//
// 小窓の段階:
//   starting    「更新をダウンロード」を押した直後（まだ進み具合の知らせが来ていない）
//   downloading 進み具合の知らせ（download-progress）が来ている。割合と、取得した量／全体の量を出す
//   verifying   Windows だけ。全部を受け取った後、入れ替え用のファイルの署名を確かめている間。割合は出さない（不定の棒）
// 取り消しは downloading と starting の間だけ。verifying の間は、押せない理由を同じ場所に出す。

export type ProgressPhase = 'starting' | 'downloading' | 'verifying';

export type ProgressState = {
  phase: ProgressPhase;
  version: string;
  /** 0〜100。不明なら null */
  percent: number | null;
  transferred: number | null;
  total: number | null;
};

export type ProgressView = {
  title: string;
  heading: string;
  /** 割合と量の行。量が分からないときは空 */
  amount: string;
  /** progress 要素の値（0〜1）。不定のときは null */
  value: number | null;
  note: string;
  cancelLabel: string;
  cancelEnabled: boolean;
  /** 取り消せないときの理由（取り消せるときは空） */
  cancelReason: string;
};

/** バイト数を人が読む形にする（1 MB = 1024 × 1024）。0〜999 KB は KB、それ以上は MB */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(0, Math.round(bytes / 1024))} KB`;
}

function clampPercent(percent: number | null): number | null {
  if (percent == null || !Number.isFinite(percent)) return null;
  return Math.max(0, Math.min(100, percent));
}

/** 文は t から引く（updateMessages.ts の updateText を言語で包んだもの。smoke が node で直接読めるよう import しない） */
export type TextFn = (key: string, vars?: Record<string, string>) => string;

export function progressView(t: TextFn, state: ProgressState): ProgressView {
  const percent = clampPercent(state.percent);
  const base = {
    title: t('progress.title'),
    note: t('progress.note'),
    cancelLabel: t('button.cancel_download'),
  };
  if (state.phase === 'verifying') {
    return { ...base, heading: t('progress.verifying'), amount: '', value: null, cancelEnabled: false, cancelReason: t('progress.cancel_unavailable') };
  }
  if (state.phase === 'starting' || percent == null) {
    return { ...base, heading: t('progress.starting'), amount: '', value: null, cancelEnabled: true, cancelReason: '' };
  }
  const hasAmount = typeof state.transferred === 'number' && typeof state.total === 'number' && state.total > 0;
  const amount = hasAmount
    ? t('progress.amount', { transferred: formatBytes(state.transferred as number), total: formatBytes(state.total as number), percent: String(Math.floor(percent)) })
    : `${Math.floor(percent)}%`;
  return {
    ...base,
    heading: t('progress.downloading', { version: state.version }),
    amount,
    value: percent / 100,
    cancelEnabled: true,
    cancelReason: '',
  };
}

/** download-progress の知らせから次の段階を決める。Windows は 100% に届いたら verifying（署名の確かめの待ち） */
export function nextProgressState(
  prev: ProgressState,
  progress: unknown,
  platform: NodeJS.Platform,
): ProgressState {
  const p = (progress ?? {}) as { percent?: unknown; transferred?: unknown; total?: unknown };
  const percent = typeof p.percent === 'number' && Number.isFinite(p.percent) ? p.percent : null;
  if (percent == null) return prev;
  if (prev.phase === 'verifying') return prev;
  const transferred = typeof p.transferred === 'number' ? p.transferred : null;
  const total = typeof p.total === 'number' ? p.total : null;
  if (platform === 'win32' && percent >= 100) {
    return { ...prev, phase: 'verifying', percent: 100, transferred, total };
  }
  return { ...prev, phase: 'downloading', percent, transferred, total };
}

/** 小窓の口（UpdateProgressWindow が実装する。smoke は偽物を渡す） */
export type ProgressUi = {
  show(state: ProgressState): void;
  close(): void;
};

/** 取り消しの札（electron-updater の CancellationToken と同じ形の一部） */
export type CancelToken = { cancel(): void; readonly cancelled: boolean };

export type DownloadOutcome =
  | { kind: 'done' }
  | { kind: 'cancelled' }
  | { kind: 'failed'; error: unknown };

/**
 * 進み具合の小窓を出しながらダウンロードする。結果を返す前に、必ず小窓を閉じて購読をやめる
 * （「終わりました」と「失敗しました」のどちらの小窓よりも先に閉じる）。
 *   start: ダウンロードを始める（取り消しの札を受け取る）
 *   subscribe: 更新器の知らせを購読する（戻り値で購読をやめる）
 *   onCancelRequest: 利用者が「ダウンロードをやめる」を押したら呼ばれる口を登録する
 *   onProgressBar: OS の進み具合の棒（タスクバー・Dock）。0〜1、不定は 2、消すのは -1
 */
export async function runDownloadWithProgress(deps: {
  version: string;
  platform: NodeJS.Platform;
  token: CancelToken;
  start: (token: CancelToken) => Promise<unknown>;
  subscribe: (listener: (event: string, ...args: unknown[]) => void) => () => void;
  ui: ProgressUi;
  onCancelRequest: (handler: () => void) => void;
  onProgressBar?: (value: number) => void;
}): Promise<DownloadOutcome> {
  const { ui, token } = deps;
  let state: ProgressState = { phase: 'starting', version: deps.version, percent: null, transferred: null, total: null };
  ui.show(state);
  deps.onProgressBar?.(2);
  const unsubscribe = deps.subscribe((event, ...args) => {
    if (event !== 'download-progress') return;
    const next = nextProgressState(state, args[0], deps.platform);
    if (next === state) return;
    state = next;
    deps.onProgressBar?.(state.phase === 'verifying' || state.percent == null ? 2 : state.percent / 100);
    ui.show(state);
  });
  deps.onCancelRequest(() => {
    // 署名の確かめの間は取り消さない（小窓の側でも押せない）
    if (state.phase === 'verifying' || token.cancelled) return;
    token.cancel();
  });
  let outcome: DownloadOutcome;
  try {
    await deps.start(token);
    outcome = token.cancelled ? { kind: 'cancelled' } : { kind: 'done' };
  } catch (error) {
    outcome = token.cancelled ? { kind: 'cancelled' } : { kind: 'failed', error };
  }
  unsubscribe();
  deps.onProgressBar?.(-1);
  ui.close();
  return outcome;
}
