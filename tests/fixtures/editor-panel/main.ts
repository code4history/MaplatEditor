// 試験用の Electron main。製品の main は変えない。この main が持つのは:
// - app:// スキームで隔離ルートの dist を配る（製品と同じ枠組み・CSP）
// - 設定（settings:get / settings:set）を製品の SettingsService で（保存先は MAPLAT_E2E_ROOT 隔離）
// - 固定見本配信（本文の配信と同じ規則: 一回用パス・期限・失効・Host 照合・転送遮断・frame-ancestors）
// - 試験専用の IPC 4 本（設計 §4.1。発行・失効・転送注入・ダウンロードの計上。
//   electron/ipc/registry 経由。親の main frame だけ）
// - 地図の編集の画面（MapEdit）をこの main でも動かすための製品の IPC（保存・下書き・予約・
//   CRS 推定・ZIP 取り込み。registerMapHandlers らの製品の登録。新しい IPC も配信も足さない）。保存先は MAPLAT_E2E_ROOT の
//   隔離ルートに従う。isolation の試験はこの main を共有するが、本文の iframe からは
//   sandbox と権限の既定（拒否）で届かない
// 台帳（2 件。同一の本文で別のプラグイン）と本文のビルド ID は親頁の URL の query に固定で
// 載せる（bootstrap と試験が読む）。
import { app, BrowserWindow, Menu, dialog, net, protocol, session } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installNavigationGuard } from '../../../electron/navigation-guard';
import { ipc } from '../../../electron/ipc/registry';
import { decidePermission } from '../../../electron/utils/permissionPolicy';
import {
  APP_SCHEME,
  appSchemePrivileges,
  createAppSchemeHandler,
} from '../../../electron/utils/appScheme';
import SettingsService from '../../../electron/services/SettingsService';
import { assertRendererSettingsKey, validateRendererSettingsValue } from '../../../electron/services/settingsKeys';
import { registerMapHandlers } from '../../../electron/ipc/maps';
import { registerMapEditHandlers } from '../../../electron/ipc/mapedit';
import { registerCrsHandlers } from '../../../electron/ipc/crs';
import { registerAssetDraftHandlers } from '../../../electron/ipc/assetDrafts';
import { registerAssetHandlers } from '../../../electron/ipc/assets';
import { registerSlugReservationHandlers } from '../../../electron/ipc/slugReservations';
// 地図データの ZIP 取り込み（importMap）も製品の登録のまま動かす（配信・追加 IPC は足さない）
import { registerDataUploadHandlers } from '../../../electron/ipc/dataupload';
// 配信の規則は deliveryRuntime.mjs に一か所だけ（設計 §4.1）。この main はビルドの選択と
// IPC を担当し、配信の判定を持ち込まない
import { createPanelDelivery } from './deliveryRuntime.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
process.env.APP_ROOT = path.join(__dirname, '..');

const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron');
const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist');
process.env.VITE_PUBLIC = RENDERER_DIST;

// #105 と同じ形で app:// を特権スキームとして登録（ready の前に一度だけ）
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: appSchemePrivileges(null) },
]);

// パネルの宣言（試験に固定。2 つ目は同一の本文で別のプラグインとして台帳に載せる）
const PANEL_REF = { pluginId: '@example/alpha', version: '1.0.0', panelId: 'guide' };
const SECOND_REF = { pluginId: '@example/beta', version: '1.0.0', panelId: 'guide' };
const PANEL_ELEMENT = 'sample-point-guide';
/** 見本配信の一回用パスの期限（試験はすぐ読むので短命にする） */
const PANEL_TTL_MS = 10 * 60_000;

interface PanelBody {
  html: string;
  scriptHashes: string[];
  styleHashes: string[];
  buildId: string;
}

// ---------------------------------------------------------------------------
// main の組み立て
// ---------------------------------------------------------------------------

const bodyFile = path.join(MAIN_DIST, 'panel-body.json');
if (!existsSync(bodyFile)) {
  // 起動時に試験ホスト未設置なら fail-closed に終わる
  console.error(`[panel-test] the built panel body is missing: ${bodyFile}`);
  app.exit(1);
}
const bodyManifest = JSON.parse(readFileSync(bodyFile, 'utf8')) as {
  bodies: { default: PanelBody; wrongTarget: PanelBody };
};
// 配信は共通の実装（deliveryRuntime.mjs）。この main はビルドの選択・起動と IPC だけを担当する
const delivery = await createPanelDelivery({
  bodies: bodyManifest.bodies,
  parentOrigin: 'app://bundle',
  ttlMs: PANEL_TTL_MS,
});

// 登録 API は変えない。試験専用の IPC は設計 §4.1 の 4 本
// （panel-test:issue・panel-test:revoke・panel-test:arm-redirect・
// panel-test:download-count）で、ipc（electron/ipc/registry）を通して親の main frame
// からだけ受け付ける。発行の参照は固定の宣言（2 件）と照合する
ipc.handle('panel-test:issue', (_event, ref: { pluginId: string; version: string; panelId: string }, buildId: string) => {
  const known =
    (ref.pluginId === PANEL_REF.pluginId || ref.pluginId === SECOND_REF.pluginId) &&
    ref.version === PANEL_REF.version &&
    ref.panelId === PANEL_REF.panelId;
  if (!known) {
    throw new Error('the panel ref does not match the test registry');
  }
  return delivery.issue(ref, buildId);
});
ipc.handle('panel-test:revoke', (_event, lease: string) => {
  delivery.revoke(lease);
});
ipc.handle('panel-test:arm-redirect', (_event, injection: { status: number; location: string }) => {
  delivery.armRedirect(injection);
});
// ダウンロードの拒否の証拠: 本文の iframe からのダウンロードが main まで届かないことを数える
let downloadAttempts = 0;
ipc.handle('panel-test:download-count', () => downloadAttempts);
// 設定は製品の SettingsService で（保存先は MAPLAT_E2E_ROOT の隔離ルート）
ipc.handle('settings:get', (_event, key: string) => {
  assertRendererSettingsKey(key);
  return SettingsService.get(key);
});
ipc.handle('settings:set', (_event, key: string, value: unknown) => {
  assertRendererSettingsKey(key);
  validateRendererSettingsValue(key, value);
  SettingsService.set(key, value as never);
});
// 保存の確かめ（showMessageBox）は製品の main と同じ形で、この main の窓に対して出す。
// 試験は main 側の dialog を evalMain で差し替えて自動で答える。
ipc.handle('dialog:showMessageBox', async (event, options) => {
  return await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender)!, options);
});

const isE2E = Boolean(process.env['MAPLAT_E2E_ROOT']);

/** 台帳の 1 件分（参照と本文の資産）を query に載せる形にする */
function ledgerEntryOf(ref: { pluginId: string; version: string; panelId: string }): string {
  return encodeURIComponent(
    JSON.stringify({
      ref,
      asset: {
        origin: delivery.origin,
        buildId: bodyManifest.bodies.default.buildId,
        element: PANEL_ELEMENT,
        allowPointCount: true,
      },
    }),
  );
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: !isE2E,
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
    },
  });
  installNavigationGuard(win.webContents, null);
  win.webContents.on('did-finish-load', () => {
    win?.webContents.send('main-process-message', new Date().toLocaleString());
  });
  // 台帳（2 件）と本文のビルド ID は親頁の URL の query に固定で載せる
  const builds = encodeURIComponent(
    JSON.stringify({
      default: bodyManifest.bodies.default.buildId,
      wrongTarget: bodyManifest.bodies.wrongTarget.buildId,
    }),
  );
  win.loadURL(
    `app://bundle/index.html?panelLedger=${ledgerEntryOf(PANEL_REF)}&panelLedger2=${ledgerEntryOf(SECOND_REF)}&panelBuilds=${builds}`,
  );
}

app.whenReady().then(() => {
  // ダウンロードの試行を数える（本文の iframe から来た物かどうかは試験側で見る）
  session.defaultSession.on('will-download', () => {
    downloadAttempts += 1;
  });
  // 既定の session の権限は拒否が既定（製品と同じ判定）
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(decidePermission(permission, details.requestingUrl, null));
  });
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
    return decidePermission(permission, details.requestingUrl ?? requestingOrigin, null);
  });
  // #105 と同じ形で app:// の要求ハンドラを登録する（隔離ルートの dist だけを配る）
  protocol.handle(APP_SCHEME, createAppSchemeHandler({
    getRoots: () => ({ bundleRoots: [RENDERER_DIST], localRoots: [] }),
    fetchFile: (filePath: string) => net.fetch(pathToFileURL(filePath).toString()),
    warn: (...args: unknown[]) => console.warn(...args),
  }));
  // 地図編集の画面がこの main でも動くように、保存と下書きと予約に使う製品の登録を足す
  // （配信・追加 IPC は載せない。パネルの試験はここまでで足りる）。保存先は
  // MAPLAT_E2E_ROOT の隔離ルートに従う（AssetDraftService・SettingsService と同じ）。
  registerMapHandlers();
  registerMapEditHandlers();
  registerCrsHandlers();
  registerAssetDraftHandlers();
  registerAssetHandlers();
  registerSlugReservationHandlers();
  registerDataUploadHandlers();
  Menu.setApplicationMenu(null);
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
