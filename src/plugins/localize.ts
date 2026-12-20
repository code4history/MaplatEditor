// プラグインが出す文言（文字列か、言語ごとの文字列の組）を、今の言語の 1 つの文字列にする。
// 出す側は結果を文字として出す（HTML として解釈しない）。
import { localizeTitle } from "../utils/langResource";
import { PLUGIN_LIMITS } from "./limits";

/** 空でない文字列か、値が全部文字列の空でない組か */
export function isLocalizedValue(value: unknown): value is string | Record<string, string> {
  if (typeof value === "string") return value !== "";
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const values = Object.values(value);
  return values.length > 0 && values.every((item) => typeof item === "string");
}

/**
 * 符号位置で数えて、maxLength を超えた分を「…」にする。
 * 文の解決（resolveLocalized）と、一覧の項目の題がこの 1 つを通る。
 */
export function truncateText(text: string, maxLength: number = PLUGIN_LIMITS.textMaxLength): string {
  const points = Array.from(text);
  if (points.length <= maxLength) return text;
  return `${points.slice(0, maxLength).join("")}…`;
}

/**
 * 形の合う文言を lang で 1 つの文字列にする。言語の選び方は localizeTitle と同じ。
 * 空・形の違うものは fallback（ホストの標準の文言）にし、maxLength（符号位置）を超えた分は「…」にする。
 * どんな value でも例外を出さず、必ず文字列を返す（形を見ていない値を、ここを通して文字にしてよい）。
 */
export function resolveLocalized(
  value: unknown,
  lang: string,
  fallback: string,
  maxLength: number = PLUGIN_LIMITS.textMaxLength,
): string {
  try {
    if (!isLocalizedValue(value)) return fallback;
    // 選んだ結果が文字列とは限らない（継承した欄を拾うことがある）
    const text: unknown = localizeTitle(value, lang);
    if (typeof text !== "string" || text === "") return fallback;
    return truncateText(text, maxLength);
  } catch {
    // 読む途中の例外（投げる getter・Proxy）も標準の文言にする
    return fallback;
  }
}
