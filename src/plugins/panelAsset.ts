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
 * origin を構成する値（scheme・host・port）に分ける。解釈できないときは null。
 * パス・query・fragment・資格情報を運ぶ値は origin とは判定しない（null を返して拒む）。
 */
function originParts(value: string): { scheme: string; host: string; port: string } | null {
  // 空の query・fragment・資格情報も URL では空になるので、字面で先に拒む
  if (/[?#@]/.test(value)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.pathname !== "" && parsed.pathname !== "/") return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;
  return { scheme: parsed.protocol.toLowerCase(), host, port: parsed.port };
}

/**
 * 親と配信元の origin の組が許されるか。行の判定と発行の後の検査で共用する。
 * - https の親（SaaS）は https の配信元だけを許す
 * - app://bundle か http://localhost の親（試験用ホスト）は http://localhost の配信元だけを許す
 * - どちらも判定できなければ拒む。親と同一の配信元も拒む
 */
export function allowedPanelOrigins(parentOrigin: string, assetOrigin: string): boolean {
  const parent = originParts(parentOrigin);
  const asset = originParts(assetOrigin);
  if (parent === null || asset === null) return false;
  if (normalizeOrigin(parentOrigin) === normalizeOrigin(assetOrigin)) return false;
  if (parent.scheme === "https:") return asset.scheme === "https:";
  const isTestParent =
    (parent.scheme === "app:" && parent.host === "bundle" && parent.port === "") ||
    (parent.scheme === "http:" && parent.host === "localhost");
  if (!isTestParent) return false;
  return asset.scheme === "http:" && asset.host === "localhost";
}

/**
 * 台帳の再照合。正規化した origin、buildId、element、allowPointCount の値で比べる。
 * 毎回別の凍結オブジェクトでも同値なら一致する。
 */
export function samePanelAsset(a: Readonly<PanelAsset>, b: Readonly<PanelAsset>): boolean {
  // パスなどを運ぶ値は、正規化で捨てる前に判定できない物として扱う
  if (originParts(a.origin) === null || originParts(b.origin) === null) return false;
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
  if (!allowedPanelOrigins(parentOrigin, asset.origin)) return { kind: "disabled", reason: "invalid_asset" };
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
 * 相対・別 origin・資格情報・既存の fragment（空の # を含む）を拒否する。
 * 親との組は行の判定と同じ共用検査に通す（親と同一・種類違い・判定不能は拒む）。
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
  // 共用検査には origin の形だけで渡す（URL そのものはパスを運ぶため判定できない形になる）
  if (!allowedPanelOrigins(parentOrigin, origin)) return { ok: false, code: "origin" };
  // 台帳の配信元そのものも、正規化で捨てる前の形で確かめる（パスなどを運ぶ値は拒む）
  if (!allowedPanelOrigins(parentOrigin, asset.origin)) return { ok: false, code: "origin" };
  return { ok: true, url: parsed.href };
}
