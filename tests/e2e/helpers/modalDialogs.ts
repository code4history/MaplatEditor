// 窓（モーダル）のキーボード操作を、窓の表の 1 行ごとに同じ手順で確かめる共通の補助（modal-dialog-keyboard.spec.ts が使う）。
//
//   1. 開く（押すボタンにフォーカスがある所から）→ 窓が出て、フォーカスが窓の中にある
//   2. 裏の画面（押したボタン）がキーボードにもマウスにも反応しない（inert）
//   3. Tab を、窓の部品の数より多く押しても、フォーカスは窓の外へ出ない（Shift+Tab も）
//   4. フォーカスが窓の外（body）にあっても、Esc が窓に届く: 閉じる窓は閉じる、閉じない窓（進み具合）は閉じない
//   5. 閉じたら、押したボタンへフォーカスが戻る
import { expect, type Locator, type Page } from '@playwright/test';

export interface WindowCase {
  /** 表の行の名前（試験名にも使う） */
  name: string;
  /** 窓の data-testid */
  testId: string;
  /** 押すボタン。閉じたらここへフォーカスが戻る */
  opener: (page: Page) => Locator;
  /** 押すボタンが出るまでの準備（タブを替える・副機能を選ぶなど）。省けば何もしない */
  prepare?: (page: Page) => Promise<void>;
  /** opener を押して、窓が出るまで */
  open: (page: Page) => Promise<void>;
  /** 閉じる窓か（Esc で閉じる）、終わるまで閉じない窓か */
  escape: 'closes' | 'never';
  /** 'never' の窓を終わらせて閉じる（終わったらフォーカスが「OK」へ移ることも確かめる） */
  finish?: (page: Page) => Promise<void>;
  /** 閉じたあとフォーカスが戻る所。省くと opener */
  returnsTo?: (page: Page) => Locator;
}

export const OPENER_MARK = 'data-e2e-opener';

/** 窓の中にフォーカスがあるか */
export const insideWindow = (page: Page, testId: string): Promise<boolean> =>
  page.evaluate((id) => !!document.activeElement?.closest(`[data-testid="${id}"]`), testId);

/** 窓の中の、Tab で回る部品の数（見えていて、押せるもの） */
export const tabbableCount = (page: Page, testId: string): Promise<number> =>
  page.evaluate((id) => {
    const root = document.querySelector(`[data-testid="${id}"]`);
    if (!root) return 0;
    const items = [...root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => !(el as HTMLButtonElement).disabled && el.getAttribute('tabindex') !== '-1' && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
    return items.length;
  }, testId);

/** 押したボタンに印を付ける（閉じたあとの戻り先を見分けるため） */
export async function markOpener(locator: Locator): Promise<void> {
  await locator.evaluate((el, attr) => {
    for (const other of document.querySelectorAll(`[${attr}]`)) other.removeAttribute(attr);
    el.setAttribute(attr, '1');
  }, OPENER_MARK);
}

export const markedElementIsFocused = (page: Page): Promise<boolean> =>
  page.evaluate((attr) => document.activeElement?.hasAttribute(attr) ?? false, OPENER_MARK);

/** 窓の表の 1 行を、1 から 5 まで通す */
export async function exerciseWindow(page: Page, spec: WindowCase, hooks?: { afterOpen?: (page: Page) => Promise<void>; afterFirstTab?: (page: Page) => Promise<void> }): Promise<void> {
  const win = page.getByTestId(spec.testId);
  await spec.prepare?.(page);
  await markOpener(spec.opener(page));
  await spec.open(page);
  await expect(win, `${spec.name}: 窓が出る`).toBeVisible({ timeout: 30_000 });

  // 1. 開いたら中にフォーカス
  await expect.poll(() => insideWindow(page, spec.testId), { message: `${spec.name}: 開いたら窓の中にフォーカス` }).toBe(true);
  await hooks?.afterOpen?.(page);

  // 2. 裏は触れない
  expect(
    await page.evaluate((attr) => !!document.querySelector(`[${attr}]`)?.closest('[inert]'), OPENER_MARK),
    `${spec.name}: 押したボタンが inert（裏が触れない）`,
  ).toBe(true);

  // 3. Tab を窓の部品の数より多く押しても、外へ出ない
  const count = await tabbableCount(page, spec.testId);
  for (let i = 0; i < count + 4; i += 1) {
    await page.keyboard.press('Tab');
    expect(await insideWindow(page, spec.testId), `${spec.name}: Tab ${i + 1} 回目でも窓の中（部品 ${count} 個）`).toBe(true);
    if (i === 0) await hooks?.afterFirstTab?.(page);
  }
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press('Shift+Tab');
    expect(await insideWindow(page, spec.testId), `${spec.name}: Shift+Tab ${i + 1} 回目でも窓の中`).toBe(true);
  }

  // 4. フォーカスが窓の外（body）にあっても、Esc は窓に届く
  // （閉じたあとのフォーカスの動きを記録しておく。戻らなかったときに、失敗の文へ付ける）
  await page.evaluate((attr) => {
    const log: string[] = [];
    (window as any).__focusLog = log;
    const name = (el: EventTarget | null) => (el instanceof HTMLElement ? `${el.tagName.toLowerCase()}[${el.getAttribute('data-testid') ?? el.getAttribute('data-editor-action') ?? el.id}]` : String(el));
    const at = () => Math.round(performance.now() % 100000);
    document.addEventListener('focusin', (event) => log.push(`${at()} focusin ${name(event.target)}`), true);
    document.addEventListener('focusout', (event) => log.push(`${at()} focusout ${name(event.target)}`), true);
    const opener = document.querySelector(`[${attr}]`);
    if (opener) new MutationObserver((records) => { for (const r of records) log.push(`${at()} opener ${r.attributeName}=${(opener as HTMLElement).hasAttribute(r.attributeName ?? '') ? 'set' : 'removed'}`); }).observe(opener, { attributes: true });
  }, OPENER_MARK);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.keyboard.press('Escape');
  if (spec.escape === 'closes') {
    await expect(win, `${spec.name}: Esc で閉じる`).toHaveCount(0);
  } else {
    await expect(win, `${spec.name}: Esc では閉じない`).toBeVisible();
    // 閉じない窓は、Esc のあとに Tab を押すと、また窓の中へ入る
    await page.keyboard.press('Tab');
    expect(await insideWindow(page, spec.testId), `${spec.name}: Esc のあとも窓の中`).toBe(true);
    await spec.finish!(page);
    await expect(win, `${spec.name}: 終わって閉じる`).toHaveCount(0);
  }

  // 5. 閉じたら押したボタンへ戻る
  if (spec.returnsTo) await expect(spec.returnsTo(page), `${spec.name}: 閉じたら戻り先へフォーカス`).toBeFocused();
  else {
    try {
      await expect.poll(() => markedElementIsFocused(page), { message: `${spec.name}: 閉じたら押したボタンへフォーカス` }).toBe(true);
    } catch (error) {
      const active = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}[${el.getAttribute('data-testid') ?? el.getAttribute('data-editor-action') ?? ''}] ${(el.textContent ?? '').trim().slice(0, 30)}` : 'none';
      });
      const opener = await spec.opener(page).evaluate((el, attr) => `connected=${el.isConnected} marked=${el.hasAttribute(attr)} disabled=${(el as HTMLButtonElement).disabled}`, OPENER_MARK).catch(() => 'opener 不明');
      const log = await page.evaluate(() => ((window as any).__focusLog as string[] | undefined)?.join('\n') ?? '');
      throw new Error(`${(error as Error).message}\nフォーカスは ${active}／押したボタンは ${opener}\n${log}`);
    }
  }
  // 窓が閉じたら、裏は元どおり触れる
  expect(await page.evaluate(() => document.querySelectorAll('[inert]').length), `${spec.name}: 閉じたら inert が残らない`).toBe(0);
}
