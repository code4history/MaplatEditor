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
 * 形の合う文言を lang で 1 つの文字列にする。言語の選び方は localizeTitle と同じ。
 * 空・形の違うものは fallback（ホストの標準の文言）にし、maxLength（符号位置）を超えた分は「…」にする。
 */
export function resolveLocalized(
  value: unknown,
  lang: string,
  fallback: string,
  maxLength: number = PLUGIN_LIMITS.textMaxLength,
): string {
  if (!isLocalizedValue(value)) return fallback;
  const text = localizeTitle(value, lang);
  if (text === "") return fallback;
  const points = Array.from(text);
  if (points.length <= maxLength) return text;
  return `${points.slice(0, maxLength).join("")}…`;
}
