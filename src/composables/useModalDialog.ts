// 窓（モーダル）のキーボード操作の共通の部品。
//
// 開いたら窓の中へフォーカスが移り、Tab は窓の中で回り、フォーカスがどこにあっても Esc が窓に届き、
// 窓が出ている間は裏の画面がキーボードにもマウスにも反応しない（inert）。閉じたら、押したボタンへフォーカスが戻る。
// 窓が 2 枚重なったら、手前の 1 枚だけが効く。手前を閉じると奥の窓へ戻る。
// アプリの窓はすべてこの部品を使う（窓ごとに同じ処理を持たない）。
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue';

export interface ModalDialogOptions {
  /** 窓の根の要素。`role="dialog"` を付ける要素（フォーカスを受けられるよう、tabindex が無ければ -1 を付ける） */
  root: Ref<HTMLElement | null>;
  /** 窓が開いている間 true を返す。省くと、この部品を使う部品が出ている間（mount から unmount まで） */
  open?: () => boolean;
  /**
   * Esc を受けたときの動き。手前の窓にだけ届く。
   * 省くと、Esc は何もせず（窓を閉じず）、裏にも届かない（終わるまで閉じられない窓）
   */
  onEscape?: () => void;
  /** 開いたとき、最初にフォーカスを置く要素。省く（または null）と窓の根 */
  initialFocus?: () => HTMLElement | null | undefined;
  /** 閉じたとき、押したボタンがもう無い場合の戻り先（近い見出しか主な操作）。省くと、画面の最初の見出し */
  fallbackFocus?: () => HTMLElement | null | undefined;
}

interface Entry {
  root: Ref<HTMLElement | null>;
  onEscape?: () => void;
  fallbackFocus?: () => HTMLElement | null | undefined;
  /** 開いたときにフォーカスがあった要素（閉じたら戻る先） */
  trigger: HTMLElement | null;
}

interface ClosedRecord { root: HTMLElement | null; trigger: HTMLElement | null }

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"]), [contenteditable=""], [contenteditable="true"]';
const HEADING = 'main h1, h1, [role="heading"][aria-level="1"], h2';

const stack: Entry[] = [];
const openCount = ref(0);
/** 窓が 1 枚でも開いているか（画面側の、文書の操作を止める条件に使う） */
export const modalDialogOpen = computed(() => openCount.value > 0);
/** 直前に閉じた窓。続けて開く窓が、押したボタンを引き継ぐ（閉じた窓の中にフォーカスが残っていた場合） */
let recentlyClosed: ClosedRecord[] = [];

/** 窓の手前から奥まで、今開いている窓の数（試験が窓の重なりを確かめる） */
export function modalDialogDepth(): number {
  return stack.length;
}

function isUsable(element: Element | null | undefined): element is HTMLElement {
  return element instanceof HTMLElement && element.isConnected && !element.closest('[inert]');
}

function isVisible(element: HTMLElement): boolean {
  if (element.closest('[inert]')) return false;
  if (element.getClientRects().length === 0) return false;
  return getComputedStyle(element).visibility !== 'hidden';
}

/** Tab で回る要素（窓の中の、見えていて、押せるもの）。ラジオは、グループごとに 1 つ（選んだもの。無ければ先頭） */
export function tabbableIn(root: HTMLElement): HTMLElement[] {
  const found = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => {
    if ((element as HTMLButtonElement).disabled) return false;
    if (element.getAttribute('tabindex') === '-1') return false;
    return isVisible(element);
  });
  const radios = found.filter((element) => element instanceof HTMLInputElement && element.type === 'radio') as HTMLInputElement[];
  if (radios.length === 0) return found;
  const keep = new Set<HTMLElement>();
  const groups = new Map<string, HTMLInputElement[]>();
  for (const radio of radios) {
    const key = `${radio.form ? 'f' : ''}:${radio.name}`;
    if (!radio.name) { keep.add(radio); continue; }
    groups.set(key, [...(groups.get(key) ?? []), radio]);
  }
  for (const group of groups.values()) keep.add(group.find((radio) => radio.checked) ?? group[0]);
  return found.filter((element) => !radios.includes(element as HTMLInputElement) || keep.has(element));
}

// ---- 裏の画面を触れなくする（inert）----
// 手前の窓の根から body まで、祖先ごとの「兄弟」をすべて inert にする。窓を描く場所（親の中・Teleport 先）に依らない。
const inerted = new Set<Element>();
let observers: MutationObserver[] = [];

function releaseObservers(): void {
  for (const observer of observers) observer.disconnect();
  observers = [];
}

function applyInert(): void {
  releaseObservers();
  const top = stack[stack.length - 1];
  const root = top?.root.value;
  const wanted = new Set<Element>();
  const path: Element[] = [];
  if (root && root.isConnected) {
    for (let node: Element = root; node.parentElement; node = node.parentElement) {
      path.push(node.parentElement);
      for (const sibling of node.parentElement.children) if (sibling !== node) wanted.add(sibling);
    }
  }
  for (const element of [...inerted]) {
    if (wanted.has(element)) continue;
    element.removeAttribute('inert');
    inerted.delete(element);
  }
  for (const element of wanted) {
    if (inerted.has(element) || element.hasAttribute('inert')) continue;
    element.setAttribute('inert', '');
    inerted.add(element);
  }
  // 窓が出ている間に増えた裏の要素も、同じように止める
  for (const parent of path) {
    const observer = new MutationObserver(() => applyInert());
    observer.observe(parent, { childList: true });
    observers.push(observer);
  }
}

// ---- キーボード ----
// 窓の中の部品（i の吹き出しなど）が先に受けて使った Esc・Tab（stopPropagation・preventDefault 済み）には、窓は反応しない。
// 窓の動きは document の「バブリング」で受ける（部品が先、窓が次、裏の画面の window の受け口は最後。窓が受けたら止める）
function onKeydown(event: KeyboardEvent): void {
  const top = stack[stack.length - 1];
  const root = top?.root.value;
  if (!top || !root || event.defaultPrevented) return;
  if (event.key === 'Escape') {
    // IME の変換を取り消す Esc では閉じない
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    top.onEscape?.();
    return;
  }
  if (event.key !== 'Tab') return;
  const items = tabbableIn(root);
  if (items.length === 0) {
    event.preventDefault();
    root.focus();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (!(active instanceof Element) || !root.contains(active) || active === root) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

function syncListener(): void {
  if (typeof document === 'undefined') return;
  document.removeEventListener('keydown', onKeydown);
  if (stack.length > 0) document.addEventListener('keydown', onKeydown);
}

// 窓の外で最後にフォーカスがあった要素。押したボタンは、処理が始まると押せなくなって（disabled）フォーカスを失うことがあり、
// 窓が開く時点では activeElement が body になっている。窓を続けて開くときも（確認 → 鍵の入力など、間に時間が空く）、
// 最初に押したボタンへ戻れるよう、窓の中のフォーカスは数えない
let lastFocused: HTMLElement | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || target === document.body) return;
    if (stack.some((entry) => entry.root.value?.contains(target))) return;
    lastFocused = target;
  }, true);
}

function currentTrigger(): HTMLElement | null {
  const active = document.activeElement;
  const inClosed = recentlyClosed.find((record) => record.root && active instanceof Node && record.root.contains(active));
  if (inClosed) return inClosed.trigger;
  if (active instanceof HTMLElement && active !== document.body && active.isConnected) return active;
  if (lastFocused?.isConnected && !lastFocused.closest('[inert]')) return lastFocused;
  // 閉じた窓から続けて開く窓は、最初の押したボタンを引き継ぐ
  return recentlyClosed.length > 0 ? recentlyClosed[recentlyClosed.length - 1].trigger : null;
}

function focusableHeading(): HTMLElement | null {
  const heading = [...document.querySelectorAll<HTMLElement>(HEADING)].find((element) => isUsable(element) && isVisible(element));
  if (!heading) return null;
  if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
  return heading;
}

/** フォーカスを置けたら true（押せない・見えない要素には置けない） */
function tryFocus(candidate: HTMLElement | null | undefined, allowed: (element: HTMLElement) => boolean): boolean {
  if (!isUsable(candidate) || !allowed(candidate) || (candidate as HTMLButtonElement).disabled) return false;
  candidate.focus({ preventScroll: true });
  return document.activeElement === candidate;
}

/** 窓を閉じたあと、押したボタンへフォーカスを戻す。続けて別の窓が開いたら、その窓の外へは戻さない */
function restoreFocus(entry: Entry): void {
  const top = stack[stack.length - 1];
  const topRoot = top?.root.value ?? null;
  const allowed = (element: HTMLElement) => !topRoot || topRoot.contains(element);
  const fallbacks = (): Array<HTMLElement | null | undefined> => [entry.fallbackFocus?.(), topRoot ? null : focusableHeading()];
  const settle = (useFallback: boolean): boolean => {
    if (tryFocus(entry.trigger, allowed)) return true;
    // 押したボタンがもう無いときは、すぐ近い見出しか主な操作へ
    if (useFallback || !entry.trigger?.isConnected) return fallbacks().some((candidate) => tryFocus(candidate, allowed));
    return false;
  };
  if (settle(false)) return;
  // 奥の窓があるときは、戻り先が見つかるまでの間も、奥の窓の中にフォーカスを置く
  if (topRoot) {
    topRoot.focus({ preventScroll: true });
    return;
  }
  // 押したボタンが、処理の終わりまで押せない（書き出しの間など）ときは、押せるようになるまで描画のたびに試す。
  // その間に利用者が別の所へフォーカスを移したら、やめる。2 秒待っても戻せなければ、近い見出しへ
  let frames = 0;
  const retry = (): void => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    if (settle(++frames > 120)) return;
    if (frames <= 121) requestAnimationFrame(retry);
  };
  requestAnimationFrame(retry);
}

/**
 * 窓のキーボード操作を、この部品に渡す。窓の部品の setup（`<script setup>`）で呼ぶ。
 * 返す `focusInside` は、窓の中の別の要素へフォーカスを移したいとき（進み具合の「中断」→「OK」など）に使う。
 */
export function useModalDialog(options: ModalDialogOptions): { focusInside: (element?: HTMLElement | null) => void } {
  const entry: Entry = { root: options.root, onEscape: options.onEscape, fallbackFocus: options.fallbackFocus, trigger: null };
  let active = false;
  /** 今の開き方で、裏を止めて最初のフォーカスを置いた窓の要素（同じ要素に 2 回しない） */
  let settledRoot: HTMLElement | null = null;

  /** 窓の要素ができたら（開いた直後の描画の後）、裏を止めて、フォーカスを窓の中へ移す */
  function settle(): void {
    if (!active) return;
    const root = options.root.value;
    if (!root || root === settledRoot) return;
    settledRoot = root;
    if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
    applyInert();
    const target = options.initialFocus?.();
    (isUsable(target) && root.contains(target) ? target : root).focus({ preventScroll: true });
  }

  function activate(): void {
    if (active) return;
    active = true;
    entry.trigger = currentTrigger();
    stack.push(entry);
    openCount.value = stack.length;
    syncListener();
    // 窓の要素は、開いた値が変わった後の描画で作られる。作られたときに settle する（nextTick の順に頼らない）
    void nextTick(settle);
  }

  function deactivate(): void {
    if (!active) return;
    active = false;
    settledRoot = null;
    const index = stack.indexOf(entry);
    if (index >= 0) stack.splice(index, 1);
    openCount.value = stack.length;
    syncListener();
    const record: ClosedRecord = { root: options.root.value, trigger: entry.trigger };
    recentlyClosed.push(record);
    applyInert();
    // 窓の要素が消えた後に、押したボタンへ戻す
    void nextTick(() => {
      restoreFocus(entry);
      recentlyClosed = recentlyClosed.filter((item) => item !== record);
    });
  }

  function focusInside(element?: HTMLElement | null): void {
    void nextTick(() => {
      if (!active) return;
      const root = options.root.value;
      if (!root) return;
      const target = element ?? options.initialFocus?.();
      (isUsable(target) && root.contains(target) ? target : root).focus({ preventScroll: true });
    });
  }

  watch(() => (options.open ? options.open() : true), (value) => { if (value) activate(); else deactivate(); }, { immediate: true, flush: 'sync' });
  watch(options.root, () => settle(), { flush: 'post' });
  if (getCurrentInstance()) onBeforeUnmount(deactivate);
  return { focusInside };
}
