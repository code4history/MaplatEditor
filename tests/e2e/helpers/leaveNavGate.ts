import type { Page } from '@playwright/test';

export interface LeaveNavGate {
  /** ゲートが一覧への遷移を止めたか */
  hit: () => Promise<boolean>;
  /** 止めた遷移を先へ進める */
  release: () => Promise<void>;
}

/**
 * 一覧への遷移を「開始したまま確定しない」状態で止めておく。
 *
 * 保存後の URL 直し（new の印を外す・uid を保存結果へ揃える）が、確定前の遷移
 * （履歴の戻る・clearSelection() など）をキャンセルしないことを確かめる試験用。
 * route の値は遷移の確定まで編集画面のままなので、遷移を途中で止めないと
 * 「読み直しの完了が遷移の確定より先に来る」順序を作れない。
 *
 * router は Vue のアプリ実体（`#app` の `__vue_app__`）から取る。窓の URL から
 * 一覧へ戻る遷移のうち、uid が無い行き先への最初の 1 回だけを止める。
 */
export async function installLeaveNavGate(page: Page, listPath: string): Promise<LeaveNavGate> {
  await page.evaluate((path) => {
    const host = document.querySelector('#app') as unknown as {
      __vue_app__?: { config?: { globalProperties?: { $router?: { beforeEach: (g: unknown) => void } } } };
    };
    const router = host?.__vue_app__?.config?.globalProperties?.$router;
    if (!router) throw new Error('router が見つからない（#__vue_app__）');
    const state = { hit: false, armed: true, release: null as null | (() => void) };
    (window as unknown as Record<string, unknown>).__leaveNavGate = state;
    router.beforeEach(async (to: { path: string; query: Record<string, unknown> }, from: { path: string; query: Record<string, unknown> }) => {
      if (!state.armed) return;
      if (to.path !== path) return;
      if (to.query.uid != null) return;
      // すでに一覧なら対象外（空振りの遷移で消費しない）
      if (from.path === path && from.query.uid == null) return;
      state.armed = false;
      state.hit = true;
      await new Promise<void>((resolve) => { state.release = resolve; });
    });
  }, listPath);
  return {
    hit: () => page.evaluate(() => (window as unknown as Record<string, { hit: boolean }>).__leaveNavGate.hit),
    release: () => page.evaluate(() => {
      const state = (window as unknown as Record<string, { release: null | (() => void) }>).__leaveNavGate;
      state.release?.();
    }),
  };
}
