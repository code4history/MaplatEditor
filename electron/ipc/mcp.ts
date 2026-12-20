// IPC for the local MCP server. Registered through the shared registry, so every call is checked for its
// sender frame. The token never crosses to the renderer: status carries only its last four characters, and
// the registration command reaches the clipboard only after the user presses "Copy" in a native dialog.
import { app, BrowserWindow, clipboard, dialog, type MessageBoxOptions } from 'electron';
import { ipc } from './registry';
import SettingsService from '../services/SettingsService';
import { getMcpController, type McpClientKind, type McpController } from '../mcp/controller';
import { mcpText } from '../mcp/messages';
import { DEFAULT_LIMITS, isValidPort, type McpLimits } from '../mcp/limits';
import { beginCopy, clearCopiedConnectionCommand, isLatestCopy, setActiveClipboard, writeCopiedCommand } from '../mcp/copiedCommand';

// Used by main.ts when quitting.
export { clearCopiedConnectionCommand, holdQuitUntilClipboardCleared, QUIT_CLEAR_TIMEOUT_MS } from '../mcp/copiedCommand';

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
  setActiveClipboard(deps.clipboard);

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
    const generation = beginCopy();
    // Wait for any clear in progress (it may still be reading the previous command) before writing the new one.
    await clearCopiedConnectionCommand();
    // A later copy was confirmed while waiting: that one writes, this one does not.
    if (!isLatestCopy(generation)) return { copied: false };
    const text = controller.connectionCommand(client as McpClientKind);
    // The write goes through the same queue as the clears (see writeCopiedCommand).
    const written = await writeCopiedCommand(text, generation, controller.limits.clipboardClearMs);
    return { copied: written };
  });

  return controller;
}
