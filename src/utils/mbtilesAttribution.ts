// MBTiles の metadata（name・attribution・description）を、ベースマップのマスタ（kind が merc のタイルセット）から作る。
// Vue / electron に依存しない純粋なモジュール（main と smoke の両方から使う）。
//
// attribution は地図の出典とライセンスから作り、落とさない。
//   画像の出典（attr）と画像のライセンス（license とその補足）、データの出典（dataAttr）とデータのライセンス
//   のうち、入っている組を「 / 」で区切って並べる。言語はマスタの既定言語（lang）を先に引く。
// 出典（attr）が空なら空の文字列を返す。呼び出し側は書き出しを止める（帰属表記の無いファイルを作らない）。
import { localizeTitle, type LangResource } from "./langResource";

export interface MbtilesSourceDocument {
  kind?: unknown;
  lang?: unknown;
  title?: LangResource | null;
  label?: LangResource | null;
  attr?: LangResource | null;
  dataAttr?: LangResource | null;
  license?: unknown;
  licenseNote?: LangResource | null;
  dataLicense?: unknown;
  dataLicenseNote?: LangResource | null;
  description?: LangResource | null;
}

function text(value: LangResource | null | undefined, lang: string): string {
  return localizeTitle(value ?? undefined, lang).trim();
}

function plain(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 「出典（ライセンス 補足）」の形に 1 つの組をまとめる。出典が無く、ライセンスだけがあるときはライセンスだけを返す */
function withLicense(source: string, license: string, note: string): string {
  const tail = [license, note].filter((part) => part !== "").join(" ");
  if (!tail) return source;
  return source ? `${source} (${tail})` : tail;
}

export function composeMbtilesAttribution(doc: MbtilesSourceDocument): string {
  const lang = plain(doc.lang) || "ja";
  const image = text(doc.attr, lang);
  // 画像の出典が空なら、ほかの欄だけで attribution を埋めない（出典の無いデータを作らない）
  if (!image) return "";
  const parts = [
    withLicense(image, plain(doc.license), text(doc.licenseNote, lang)),
    withLicense(text(doc.dataAttr, lang), plain(doc.dataLicense), text(doc.dataLicenseNote, lang)),
  ].filter((part) => part !== "");
  return parts.join(" / ");
}

export function mbtilesName(doc: MbtilesSourceDocument, slug: string): string {
  const lang = plain(doc.lang) || "ja";
  return text(doc.title, lang) || text(doc.label, lang) || slug;
}

export function mbtilesDescription(doc: MbtilesSourceDocument): string {
  const lang = plain(doc.lang) || "ja";
  return text(doc.description, lang);
}
