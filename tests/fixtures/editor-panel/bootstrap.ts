// 試験ビルド限定の設定（renderer 側）。製品の src/main.ts の初回の設置呼出しに、build.mjs の
// Vite の変換でこの部品を渡す（起動後に設定を差し替える方法は使わない）。
// 台帳は試験用 main が URL の query に固定で載せる。lookup は同期で凍結値を返し、
// 発行と失効は試験用 preload を経る（main frame からだけ受け付ける）。
import type { PanelAsset, PanelHost, PanelRef } from "../../../src/plugins/contract";

/**
 * 試験用 preload が載せる橋。試験専用の IPC は設計 §4.1 の 4 本
 * （panel-test:issue・panel-test:revoke・panel-test:arm-redirect・
 * panel-test:download-count）だけ。いずれも親の main frame からだけ使える。
 * やり取りする値は参照・ビルド ID・URL・lease・転送の注入・ダウンロードの試行数だけ。
 * 台帳とビルド ID は URL の query の固定データであって、橋の型には載せない。
 */
export interface PanelTestBridge {
  /** 発行（PanelRef と buildId → URL と lease） */
  issue(ref: PanelRef, buildId: string): Promise<{ url: string; lease: string }>;
  /** 失効（lease → 戻り値なし） */
  revoke(lease: string): Promise<void>;
  /** 転送の遮断を試す注入（{status, location} → 戻り値なし）。次の有効な応答一回に限る */
  armRedirect(injection: { status: number; location: string }): Promise<void>;
  /** ダウンロードの試行を数える（引数なし → 非負整数。読み取りのみ） */
  downloadCount(): Promise<number>;
}

declare global {
  interface Window {
    __maplatPanelTest?: PanelTestBridge;
  }
}

function readBridge(): PanelTestBridge | null {
  return (window as unknown as { __maplatPanelTest?: PanelTestBridge }).__maplatPanelTest ?? null;
}

/** origin として使える形だけを通す（資格情報・パス・query・fragment を運ぶ値は拒む） */
function pureOriginShape(value: unknown): value is string {
  if (typeof value !== "string" || value === "") return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.hostname === "") return false;
  return parsed.username === "" && parsed.password === "" && parsed.pathname === "/" && parsed.search === "" && parsed.hash === "";
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** 台帳として置ける形: 参照の 3 欄と資産の 4 欄がすべて宣言どおりの型であること */
function ledgerShape(value: { ref?: unknown; asset?: unknown }): { ref: PanelRef; asset: PanelAsset } | null {
  const { ref, asset } = value;
  if (ref === null || typeof ref !== "object") return null;
  const refRecord = ref as Record<string, unknown>;
  if (!nonEmptyString(refRecord.pluginId) || !nonEmptyString(refRecord.version) || !nonEmptyString(refRecord.panelId)) {
    return null;
  }
  if (asset === null || typeof asset !== "object") return null;
  const assetRecord = asset as Record<string, unknown>;
  if (!pureOriginShape(assetRecord.origin)) return null;
  if (!nonEmptyString(assetRecord.buildId) || !nonEmptyString(assetRecord.element)) return null;
  if (typeof assetRecord.allowPointCount !== "boolean") return null;
  return {
    ref: { pluginId: refRecord.pluginId, version: refRecord.version, panelId: refRecord.panelId },
    asset: { origin: assetRecord.origin, buildId: assetRecord.buildId, element: assetRecord.element, allowPointCount: assetRecord.allowPointCount },
  };
}

/** 台帳は設置時に一度だけ読み、形を確かめて凍結する（試験の途中で query を変えても台帳は動かない）。
    query の panelLedger と panelLedger2 の 2 件を読む（2 つ目は同一の本文で別のプラグイン） */
const LEDGER: { ref: PanelRef; asset: PanelAsset }[] = (() => {
  const entries: { ref: PanelRef; asset: PanelAsset }[] = [];
  for (const key of ["panelLedger", "panelLedger2"]) {
    try {
      const raw = new URLSearchParams(window.location.search).get(key);
      if (typeof raw !== "string" || raw === "") continue;
      const parsed = JSON.parse(raw) as { ref?: unknown; asset?: unknown };
      if (parsed === null || typeof parsed !== "object") continue;
      const ledger = ledgerShape(parsed);
      if (ledger === null) continue;
      entries.push({
        ref: Object.freeze(ledger.ref),
        asset: Object.freeze(ledger.asset),
      });
    } catch {
      // 読めない台帳の分は載せない
    }
  }
  return Object.freeze(entries);
})();

/**
 * 設置呼出しに渡す設定。台帳は固定で、lookup は毎回凍結した同値を返す。
 * 発行と失効は橋（preload 経由）に流し、橋が無い環境では発行を拒む。
 */
export function editorPanelTestHost(): { panels: PanelHost } {
  const panels: PanelHost = {
    lookup(ref: PanelRef): Readonly<PanelAsset> | null {
      const entry = LEDGER.find(
        (candidate) =>
          candidate.ref.pluginId === ref.pluginId &&
          candidate.ref.version === ref.version &&
          candidate.ref.panelId === ref.panelId,
      );
      return entry?.asset ?? null;
    },
    issue(ref: PanelRef, buildId: string): Promise<{ url: string; lease: string }> {
      const bridge = readBridge();
      if (!bridge) return Promise.reject(new Error("the panel test bridge is not installed"));
      return bridge.issue(ref, buildId);
    },
    async revoke(lease: string): Promise<void> {
      const bridge = readBridge();
      if (!bridge) return;
      await bridge.revoke(lease);
    },
    subscribe(): () => void {
      // 台帳は試験の間は固定なので、知らせは無い
      return () => {};
    },
  };
  return { panels };
}
