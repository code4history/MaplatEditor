// The registration command copied to the clipboard contains the token. This module remembers it and removes it
// after a delay, before a new copy, before an update restarts the app and before the app quits.
// Electron 44 and later read and write the main-process clipboard asynchronously, so the clears are queued and
// a copy confirmed while a clear is reading is never wiped by that clear.

/** The part of Electron's clipboard used here (tests pass a synchronous one). */
export interface CopiedCommandClipboard {
  writeText(text: string): Promise<void> | void;
  readText(): Promise<string> | string;
  clear(): void;
}

let pendingClipboard: { text: string; timer: ReturnType<typeof setTimeout>; generation: number } | null = null;
let activeClipboard: CopiedCommandClipboard | null = null;
/** Bumped by every confirmed copy, before it waits for anything. A clear that started earlier must not touch a newer copy. */
let copyGeneration = 0;
/** The clears run one after another: a copy and the quit wait for a clear that is still reading the clipboard. */
let clearChain: Promise<void> = Promise.resolve();
let clearsInFlight = 0;

async function clearOnce(): Promise<void> {
  const pending = pendingClipboard;
  const target = activeClipboard;
  if (!pending || !target) return;
  clearTimeout(pending.timer);
  // Electron 44 and later read the clipboard asynchronously. Keep the entry until the read returns, so that the
  // quit still sees that a command may be on the clipboard.
  const current = await target.readText();
  if (pendingClipboard === pending) pendingClipboard = null;
  // A copy confirmed while reading owns the clipboard now: leave it alone.
  if (pending.generation !== copyGeneration) return;
  if (current === pending.text) target.clear();
}

/**
 * Clears the copied command if the clipboard still holds it. Called by the timer, before a new copy, before an
 * update restarts the app and before the app quits. Calls are queued, so a caller also waits for a clear in progress.
 */
export function clearCopiedConnectionCommand(): Promise<void> {
  clearsInFlight += 1;
  const run = clearChain.then(clearOnce).finally(() => { clearsInFlight -= 1; });
  // Keep the chain alive after a failed read; the failure goes to this caller.
  clearChain = run.catch(() => undefined);
  return run;
}

/** How long quitting waits for the copied command to be cleared. */
export const QUIT_CLEAR_TIMEOUT_MS = 1000;
let quitHeldForClipboard = false;

/**
 * Called first in `before-quit`. While a copied command may still be on the clipboard (or a clear is still reading
 * it), it stops this quit once, waits for the clear and quits again. Waits at most one second. Returns true when it
 * stopped the quit; the caller then returns at once.
 */
export function holdQuitUntilClipboardCleared(event: { preventDefault(): void }, quit: () => void): boolean {
  if (quitHeldForClipboard || !activeClipboard || (!pendingClipboard && clearsInFlight === 0)) return false;
  quitHeldForClipboard = true;
  event.preventDefault();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, QUIT_CLEAR_TIMEOUT_MS); });
  void Promise.race([clearCopiedConnectionCommand(), timeout])
    .catch((error) => console.warn('[mcp] could not clear the copied command before quitting:', error))
    .finally(() => {
      clearTimeout(timer);
      quit();
    });
  return true;
}

function clearCopiedConnectionCommandLater(): void {
  clearCopiedConnectionCommand().catch((error) => console.warn('[mcp] could not clear the copied command:', error));
}

export function setActiveClipboard(clipboard: CopiedCommandClipboard): void {
  activeClipboard = clipboard;
}

/** Called when a copy is confirmed, before it waits for anything. Returns the copy's generation. */
export function beginCopy(): number {
  copyGeneration += 1;
  return copyGeneration;
}

export function isLatestCopy(generation: number): boolean {
  return generation === copyGeneration;
}

/** Remembers the written command and schedules its removal. */
function rememberCopied(text: string, generation: number, delayMs: number): void {
  if (pendingClipboard) clearTimeout(pendingClipboard.timer);
  pendingClipboard = { text, generation, timer: setTimeout(clearCopiedConnectionCommandLater, delayMs) };
}

/**
 * Writes the command and remembers it, in the same queue as the clears: a write starts only after the previous
 * write or clear has finished, so the clipboard and the remembered command cannot end up as two different copies.
 * A copy that is no longer the latest when its turn comes does not write. Resolves to whether it wrote.
 */
export function writeCopiedCommand(text: string, generation: number, delayMs: number): Promise<boolean> {
  clearsInFlight += 1;
  const run = clearChain.then(async () => {
    const target = activeClipboard;
    if (!target || !isLatestCopy(generation)) return false;
    await target.writeText(text);
    rememberCopied(text, generation, delayMs);
    return true;
  }).finally(() => { clearsInFlight -= 1; });
  clearChain = run.then(() => undefined, () => undefined);
  return run;
}
