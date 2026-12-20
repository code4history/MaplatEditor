// パネルの本文の配信元（台帳）と URL の検査（純粋な関数だけ）。
// 親の実 origin は Electron では app://bundle、SaaS では https、試験では
// 許可済みの http://localhost の別ポート。親と同じ origin・判定不能な origin は起動させない。
import type { EditorPanelDeclaration, PanelAsset, PanelHost, PanelRef } from "./contract";
import { foldPluginId } from "./contributions";

/**
 * origin を比えるための正規化した値（scheme + host + 既定でない port）。
 * 大小文字・既定ポート（https:443・http:80）の表記差を同一と見る。解釈できないときは null。
 */
export function normalizeOrigin(value: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase();
  if (host === "") return null;
  if (parsed.port === "") return `${scheme}//${host}`;
  if ((scheme === "https:" && parsed.port === "443") || (scheme === "http:" && parsed.port === "80")) {
    return `${scheme}//${host}`;
  }
  return `${scheme}//${host}:${parsed.port}`;
}

/** 行（列挙の 1 項目）から、台帳を引くための参照を作る。台帳キーの pluginId は畳み込み後 */
export function panelRefOf(row: {
  pluginId: string;
  version: string;
  declaration: EditorPanelDeclaration;
}): Readonly<PanelRef> {
  return Object.freeze({
    pluginId: foldPluginId(row.pluginId),
    version: row.version,
    panelId: row.declaration.id,
  });
}

/**
 * 台帳の再照合。正規化した origin、buildId、element、allowPointCount の値で比べる。
 * 毎回別の凍結オブジェクトでも同値なら一致する。
 */
export function samePanelAsset(a: Readonly<PanelAsset>, b: Readonly<PanelAsset>): boolean {
  const left = normalizeOrigin(a.origin);
  const right = normalizeOrigin(b.origin);
  if (left === null || right === null || left !== right) return false;
  return a.buildId === b.buildId && a.element === b.element && a.allowPointCount === b.allowPointCount;
}

/** 行の状態。非表示・無効・起動可の順で区別し、両理由が重なれば設定不備（invalid_asset）を優先する */
export type PanelRowStatus =
  | { kind: "hidden" }
  | { kind: "disabled"; reason: "invalid_asset" | "point_count_denied" }
  | { kind: "launchable"; asset: Readonly<PanelAsset> };

/**
 * 配信機能の有無と台帳を見て、列挙済みの行（active・既知の置き場）の状態を導く。
 * - 配信機能なし、または lookup が null → 非表示
 * - 配信元が親と同じ・判定不能、または要素名の不一致 → 無効な行（設定不備）
 * - point-count を宣言した行で点数の利用が不許可 → 無効な行（点数の許可がない）
 * - それ以外 → 起動可（台帳の値を添える）
 * この検査で issue は呼ばない。
 */
export function panelRowStatus(
  parentOrigin: string,
  host: PanelHost | null,
  row: { pluginId: string; version: string; declaration: EditorPanelDeclaration },
): PanelRowStatus {
  if (!host) return { kind: "hidden" };
  const asset = host.lookup(panelRefOf(row));
  if (!asset) return { kind: "hidden" };
  if (asset.element !== row.declaration.element) return { kind: "disabled", reason: "invalid_asset" };
  const parent = normalizeOrigin(parentOrigin);
  const origin = normalizeOrigin(asset.origin);
  if (parent === null || origin === null || parent === origin) return { kind: "disabled", reason: "invalid_asset" };
  if (row.declaration.context === "point-count" && !asset.allowPointCount) {
    return { kind: "disabled", reason: "point_count_denied" };
  }
  return { kind: "launchable", asset };
}

/** 発行された URL の検査結果。拒否した結果は URL を運ばない（DOM に渡る物が無い） */
export type PanelUrlCheck =
  | { ok: true; url: string }
  | { ok: false; code: "relative" | "origin" | "credentials" | "fragment" };

/**
 * issue が返した URL を、台帳の正規化した専用 origin と照らして検査する。
 * 相対・別 origin・親と同一の origin・資格情報・既存の fragment（空の # を含む）を拒否する。
 * 通ったときは正規化した絶対 URL だけを返す（iframe に読ませる URL のオブジェクト）。
 */
export function verifyIssuedPanelUrl(
  parentOrigin: string,
  url: string,
  asset: Readonly<PanelAsset>,
): PanelUrlCheck {
  if (typeof url !== "string" || url.includes("#")) return { ok: false, code: "fragment" };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, code: "relative" };
  }
  if (parsed.username !== "" || parsed.password !== "") return { ok: false, code: "credentials" };
  const origin = normalizeOrigin(parsed.href);
  const allowed = normalizeOrigin(asset.origin);
  if (origin === null || allowed === null || origin !== allowed) return { ok: false, code: "origin" };
  const parent = normalizeOrigin(parentOrigin);
  if (parent !== null && origin === parent) return { ok: false, code: "origin" };
  return { ok: true, url: parsed.href };
}
