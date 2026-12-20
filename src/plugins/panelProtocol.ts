// パネル（v2）の port 上の通信の値検査（Editor と本文 SDK の共用）。
// port には JSON 文字列で載せる（UTF-8 で各 4 KiB 以下）。hello は窓間の組で port の移譲と一緒に届く。
// 受け取る側の順は、文字列型 → UTF-16 の length → TextEncoder の結果のバイト数 → JSON 解析。
// 巨大文字列では符号化も解析も呼ばず、文字数内でもバイト超過なら解析を呼ばない。
// 各メッセージは type と規定欄のみで、余分な欄・未知の命令は拒む。
import type { EditorToPanel, PanelHello, PanelStateValue, PanelToEditor } from "./contract";

export const PORT_MESSAGE_MAX_UTF16_UNITS = 4096;
export const PORT_MESSAGE_MAX_BYTES = 4096;

export type PortMessageCode = "not-string" | "too-long" | "too-large" | "not-json";
export type PanelProtocolCode = PortMessageCode | "not-object" | "unknown-command" | "extra-field" | "bad-field";

export type PortMessageParseResult = { ok: true; value: unknown } | { ok: false; code: PortMessageCode };

/** port 上の値 1 つの受信検査。JSON にできたときだけ value を返す */
export function parsePortMessage(value: unknown): PortMessageParseResult {
  if (typeof value !== "string") return { ok: false, code: "not-string" };
  if (value.length > PORT_MESSAGE_MAX_UTF16_UNITS) return { ok: false, code: "too-long" };
  const bytes = new TextEncoder().encode(value).length;
  if (bytes > PORT_MESSAGE_MAX_BYTES) return { ok: false, code: "too-large" };
  try {
    return { ok: true, value: JSON.parse(value) };
  } catch {
    return { ok: false, code: "not-json" };
  }
}

export type PortMessageSerializeResult = { ok: true; text: string } | { ok: false };

/**
 * port に載せる JSON 文字列の送信側の検査。受信側と同じ上限に収まらなければ
 * text を返さない（送らない）。値の形は各メッセージの検査に任せる。
 */
export function serializePortMessage(value: unknown): PortMessageSerializeResult {
  const text = JSON.stringify(value);
  if (typeof text !== "string" || text.length > PORT_MESSAGE_MAX_UTF16_UNITS) return { ok: false };
  if (new TextEncoder().encode(text).length > PORT_MESSAGE_MAX_BYTES) return { ok: false };
  return { ok: true, text };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 規定欄が過不足なく揃っているか（余分な欄は拒む） */
function exactFields(object: Record<string, unknown>, expected: readonly string[]): boolean {
  return Object.keys(object).length === expected.length && expected.every((key) => Object.hasOwn(object, key));
}

export type PanelHelloCheck = { ok: true; hello: PanelHello } | { ok: false; code: PanelProtocolCode };

/** hello（窓間の組）の検査。nonce は Editor が fragment に設定した 32 桁の十六進 */
const NONCE_PATTERN = /^[0-9a-f]{32}$/;

export function checkPanelHello(value: unknown): PanelHelloCheck {
  if (!isPlainObject(value)) return { ok: false, code: "not-object" };
  if (value.type !== "hello") return { ok: false, code: "unknown-command" };
  if (value.v !== 1) return { ok: false, code: "bad-field" };
  if (typeof value.nonce !== "string" || !NONCE_PATTERN.test(value.nonce)) return { ok: false, code: "bad-field" };
  if (!exactFields(value, ["type", "v", "nonce"])) return { ok: false, code: "extra-field" };
  return { ok: true, hello: { type: "hello", v: 1, nonce: value.nonce } };
}

export type PanelToEditorCheck = { ok: true; message: PanelToEditor } | { ok: false; code: PanelProtocolCode };

/** 本文 → Editor（port 上）の検査。error の code は定義失敗・描画失敗・手順違反の固定値だけ */
export function checkPanelToEditor(value: unknown): PanelToEditorCheck {
  if (!isPlainObject(value)) return { ok: false, code: "not-object" };
  const type = value.type;
  if (type === "ready" || type === "mounted" || type === "close") {
    if (!exactFields(value, ["type"])) return { ok: false, code: "extra-field" };
    return { ok: true, message: { type } };
  }
  if (type === "error") {
    const code = value.code;
    if (code !== "definition" && code !== "render" && code !== "protocol") return { ok: false, code: "bad-field" };
    if (!exactFields(value, ["type", "code"])) return { ok: false, code: "extra-field" };
    return { ok: true, message: { type: "error", code } };
  }
  return { ok: false, code: "unknown-command" };
}

/** init・update の全量（差分を蓄積せず、毎回すべてを置き換える）の検査 */
function checkStateValue(object: Record<string, unknown>): { ok: true; state: PanelStateValue } | { ok: false; code: PanelProtocolCode } {
  // 規定欄の欠落・不正な値は bad-field、余分な欄は extra-field
  if (!["locale", "theme", "revision", "context"].every((key) => Object.hasOwn(object, key))) {
    return { ok: false, code: "bad-field" };
  }
  if (typeof object.locale !== "string" || object.locale === "") return { ok: false, code: "bad-field" };
  if (object.theme !== "light") return { ok: false, code: "bad-field" }; // dark は予約
  if (typeof object.revision !== "number" || !Number.isSafeInteger(object.revision) || object.revision < 1) {
    return { ok: false, code: "bad-field" }; // 世代内で単調増加する正の安全整数
  }
  const context = object.context;
  if (context === null) {
    if (Object.keys(object).length !== 5) return { ok: false, code: "extra-field" }; // type と 4 欄だけ
    return { ok: true, state: { locale: object.locale, theme: "light", revision: object.revision, context: null } };
  }
  if (!isPlainObject(context)) return { ok: false, code: "bad-field" };
  const pointCount = context.pointCount;
  if (!Object.hasOwn(context, "pointCount")) return { ok: false, code: "bad-field" };
  if (typeof pointCount !== "number" || !Number.isSafeInteger(pointCount) || pointCount < 0) {
    return { ok: false, code: "bad-field" }; // 非負の安全整数
  }
  if (Object.keys(object).length !== 5) return { ok: false, code: "extra-field" };
  if (Object.keys(context).length !== 1) return { ok: false, code: "extra-field" };
  return {
    ok: true,
    state: { locale: object.locale, theme: "light", revision: object.revision, context: { pointCount } },
  };
}

export type EditorToPanelCheck = { ok: true; message: EditorToPanel } | { ok: false; code: PanelProtocolCode };

/** Editor → 本文（port 上）の検査。start の要素名とビルドの対応は本文 SDK が確かめる */
export function checkEditorToPanel(value: unknown): EditorToPanelCheck {
  if (!isPlainObject(value)) return { ok: false, code: "not-object" };
  const type = value.type;
  if (type === "start") {
    if (typeof value.element !== "string" || value.element === "") return { ok: false, code: "bad-field" };
    if (!exactFields(value, ["type", "element"])) return { ok: false, code: "extra-field" };
    return { ok: true, message: { type: "start", element: value.element } };
  }
  if (type === "init" || type === "update") {
    const state = checkStateValue(value);
    if (!state.ok) return state;
    const message: EditorToPanel = type === "init" ? { type: "init", ...state.state } : { type: "update", ...state.state };
    return { ok: true, message };
  }
  return { ok: false, code: "unknown-command" };
}
