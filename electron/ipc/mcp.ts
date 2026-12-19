// IPC for the local MCP server. Registered through the shared registry, so every call is checked for its
// sender frame. The token never crosses to the renderer: status carries only its last four characters, and
// the registration command reaches the clipboard only after the user presses "Copy" in a native dialog.
import { app, BrowserWindow, clipboard, dialog, type MessageBoxOptions } from 'electron';
import { ipc } from './registry';
import SettingsService from '../services/SettingsService';
import { getMcpController, type McpClientKind, type McpController } from '../mcp/controller';
import { mcpText } from '../mcp/messages';
import { DEFAULT_LIMITS, isValidPort, type McpLimits } from '../mcp/limits';

export interface McpIpcDeps {
  controller: McpController;
  showMessageBox: (parent: BrowserWindow | null, options: MessageBoxOptions) => Promise<{ response: number }>;
  // Electron 44 から main の clipboard の読み書きは Promise を返す（W3C の Clipboard API に揃えた）。
  // 試験の差し替えは同期のままでよい
  clipboard: { writeText(text: string): Promise<void> | void; readText(): Promise<string> | string; clear(): void };
  lang: () => string | undefined;
  windowFor: (event: Electron.IpcMainInvokeEvent) => BrowserWindow | null;
  broadcast: (channel: string, payload: unknown) => void;
}

const CLIENTS: readonly McpClientKind[] = ['claude-code', 'mcp-remote'];

function invalidArgument(): never {
  throw new Error('invalid argument');
}

function assertFeatureEnabled(controller: McpController): void {
  if (!controller.featureEnabled) throw new Error('feature disabled');
}

let pendingClipboard: { text: string; timer: ReturnType<typeof setTimeout> } | null = null;
let activeClipboard: McpIpcDeps['clipboard'] | null = null;

/** Clears the copied command if the clipboard still holds it. Called by the timer and before the app quits. */
export async function clearCopiedConnectionCommand(): Promise<void> {
  if (!pendingClipboard || !activeClipboard) return;
  const pending = pendingClipboard;
  const target = activeClipboard;
  clearTimeout(pending.timer);
  // Forget it before the asynchronous read: a copy made meanwhile sets its own pending entry and timer.
  pendingClipboard = null;
  if ((await target.readText()) === pending.text) target.clear();
}

/** How long quitting waits for the copied command to be cleared. */
const QUIT_CLEAR_TIMEOUT_MS = 1000;
let quitHeldForClipboard = false;

/**
 * Called first in `before-quit`. While a copied command may still be on the clipboard, it stops this quit once,
 * clears the command (the read is asynchronous since Electron 44, so it cannot finish inside the event) and quits
 * again. Waits at most one second. Returns true when it stopped the quit; the caller then returns at once.
 */
export function holdQuitUntilClipboardCleared(event: { preventDefault(): void }, quit: () => void): boolean {
  if (quitHeldForClipboard || !pendingClipboard || !activeClipboard) return false;
  quitHeldForClipboard = true;
  event.preventDefault();
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, QUIT_CLEAR_TIMEOUT_MS));
  void Promise.race([clearCopiedConnectionCommand(), timeout])
    .catch((error) => console.warn('[mcp] could not clear the copied command before quitting:', error))
    .finally(quit);
  return true;
}

function clearCopiedConnectionCommandLater(): void {
  clearCopiedConnectionCommand().catch((error) => console.warn('[mcp] could not clear the copied command:', error));
}

/**
 * End-to-end tests run the development build and cannot wait a minute for the clipboard to be cleared.
 * Only an isolated test run of an unpackaged build may shorten that delay.
 */
function testLimits(): McpLimits | undefined {
  const raw = process.env['MAPLAT_E2E_MCP_CLIPBOARD_CLEAR_MS'];
  if (!raw || !process.env['MAPLAT_E2E_ROOT'] || app.isPackaged) return undefined;
  const ms = Number(raw);
  // Never longer than the normal delay: the variable can only shorten it.
  return Number.isInteger(ms) && ms > 0
    ? { ...DEFAULT_LIMITS, clipboardClearMs: Math.min(ms, DEFAULT_LIMITS.clipboardClearMs) }
    : undefined;
}

function defaultDeps(): McpIpcDeps {
  return {
    controller: getMcpController(() => app.getVersion(), testLimits()),
    showMessageBox: (parent, options) => (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)),
    clipboard,
    lang: () => SettingsService.get('lang') as string | undefined,
    windowFor: (event) => BrowserWindow.fromWebContents(event.sender),
    broadcast: (channel, payload) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(channel, payload);
      }
    },
  };
}

export function registerMcpHandlers(overrides: Partial<McpIpcDeps> = {}): McpController {
  const deps: McpIpcDeps = { ...defaultDeps(), ...overrides };
  const { controller } = deps;
  activeClipboard = deps.clipboard;

  controller.onStatusChange((status) => deps.broadcast('mcp:status', status));

  ipc.handle('mcp:get-status', () => controller.status());

  ipc.handle('mcp:set-enabled', async (event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') invalidArgument();
    assertFeatureEnabled(controller);
    if (!enabled) return controller.disable();
    if (controller.status().enabled && controller.status().listening) return controller.status();
    const lang = deps.lang();
    // Both defaultId and cancelId point at "Cancel": Enter, Esc and closing the dialog do not turn it on.
    const { response } = await deps.showMessageBox(deps.windowFor(event), {
      type: 'warning',
      title: mcpText(lang, 'enable.title'),
      message: mcpText(lang, 'enable.message'),
      detail: mcpText(lang, 'enable.detail'),
      buttons: [mcpText(lang, 'enable.ok'), mcpText(lang, 'cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return controller.status();
    return controller.enable();
  });

  ipc.handle('mcp:set-port', (_event, port: unknown) => {
    if (!isValidPort(port)) invalidArgument();
    assertFeatureEnabled(controller);
    return controller.setPort(port);
  });

  ipc.handle('mcp:regenerate-token', () => {
    assertFeatureEnabled(controller);
    return controller.regenerateToken();
  });

  ipc.handle('mcp:copy-connection-command', async (event, client: unknown) => {
    if (typeof client !== 'string' || !CLIENTS.includes(client as McpClientKind)) invalidArgument();
    assertFeatureEnabled(controller);
    const lang = deps.lang();
    const { response } = await deps.showMessageBox(deps.windowFor(event), {
      type: 'question',
      title: mcpText(lang, 'copy.title'),
      message: mcpText(lang, 'copy.message'),
      detail: mcpText(lang, 'copy.detail'),
      buttons: [mcpText(lang, 'copy.ok'), mcpText(lang, 'cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return { copied: false };
    await clearCopiedConnectionCommand();
    const text = controller.connectionCommand(client as McpClientKind);
    await deps.clipboard.writeText(text);
    pendingClipboard = { text, timer: setTimeout(clearCopiedConnectionCommandLater, controller.limits.clipboardClearMs) };
    return { copied: true };
  });

  return controller;
}
