// 試験用の preload。通常の preload 機能（製品の electron/preload.ts）を保ったまま、
// 試験専用の IPC 4 本（設計 §4.1。panel-test:issue・panel-test:revoke・
// panel-test:arm-redirect・panel-test:download-count）だけを足す。
// やり取りする値は参照・ビルド ID・URL・lease・転送の注入・ダウンロードの試行数だけ。
// いずれも main の側で親の main frame からだけ受け付ける（electron/ipc/registry）。
import "../../../electron/preload";
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("__maplatPanelTest", {
  issue: (ref: unknown, buildId: string) => ipcRenderer.invoke("panel-test:issue", ref, buildId),
  revoke: (lease: string) => ipcRenderer.invoke("panel-test:revoke", lease),
  armRedirect: (injection: { status: number; location: string }) =>
    ipcRenderer.invoke("panel-test:arm-redirect", injection),
  downloadCount: () => ipcRenderer.invoke("panel-test:download-count"),
});
