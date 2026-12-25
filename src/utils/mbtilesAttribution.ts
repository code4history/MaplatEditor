// MBTiles の metadata の attribution（と name・description）を、ベースマップのマスタ（kind が merc のタイルセット）から作る。
// Vue / electron に依存しない純粋なモジュール（renderer・main・smoke のすべてから使う）。
//
// attribution は規格では HTML の文字列で、読み手（Leaflet・MapLibre など）は洗わずに画面へ入れる。
// ∴ 次の 2 段で、働く形のタグ・属性を入れない。
//   1. renderer が組み立てる（composeMbtilesAttribution）。出典（attr・dataAttr）は Core の帰属表記と同じ許可表
//      （@maplat/core の sanitizeHtml の "iiif"）で洗い、ライセンス・補足は文字として escape する。
//      許可表は Core が唯一の正本で、ここでは持たない（洗う関数は呼び出し側が渡す）
//   2. main が書く前に、受け取った文字列を検査する（isNarrowAttributionHtml・finalizeMbtilesAttribution）。
//      main には DOM が無く Core の関数を使えないので、洗った結果が「狭い形」に収まっていることだけを確かめる。
//      収まらなければ全体を文字として escape する（働くタグは 1 つも残らない）
//
// 画像とデータの区別: 画像の出典・ライセンスを先に、データの出典・ライセンスを「データ:」の後ろに書き、「 / 」で区切る。
// 画像の出典（attr）が空なら空の文字列を返す。呼び出し側は書き出しを止める（帰属表記の無いファイルを作らない）。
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

/** マスタの既定言語で引いた、帰属表記の素材（文字列だけ。renderer へ渡せる形） */
export interface MbtilesAttributionParts {
  /** 画像の出典（HTML を含み得る生の値） */
  image: string;
  imageLicense: string;
  imageNote: string;
  /** データの出典（HTML を含み得る生の値） */
  data: string;
  dataLicense: string;
  dataNote: string;
}

function text(value: LangResource | null | undefined, lang: string): string {
  return localizeTitle(value ?? undefined, lang).trim();
}

function plain(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 帰属表記の素材を、マスタの既定言語（lang）で引く。判定（hasMbtilesAttribution）も組み立ても、この値だけを見る */
export function resolveMbtilesAttributionParts(doc: MbtilesSourceDocument): MbtilesAttributionParts {
  const lang = plain(doc.lang) || "ja";
  return {
    image: text(doc.attr, lang),
    imageLicense: plain(doc.license),
    imageNote: text(doc.licenseNote, lang),
    data: text(doc.dataAttr, lang),
    dataLicense: plain(doc.dataLicense),
    dataNote: text(doc.dataLicenseNote, lang),
  };
}

/** 書き出せる帰属表記があるか（画像の出典が空でない）。画面の判定も main の判定も、これ 1 つ */
export function hasMbtilesAttribution(parts: MbtilesAttributionParts): boolean {
  return parts.image.trim() !== "";
}

/** 文字を HTML の文字として escape する（入れても要素にならない） */
export function escapeHtmlText(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** HTML から見える文字だけを取り出す（タグを落とす。空かどうかの判定に使う） */
export function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;/g, " ").trim();
}

export interface MbtilesAttributionDeps {
  /** 出典（HTML を含み得る）を洗う。Core の sanitizeHtml（profile "iiif"）を渡す */
  sanitize: (html: string) => string;
  /** ライセンスの保存値を、画面で使っている名前にする（知らない値はそのまま） */
  licenseName: (value: string, kind: "image" | "data") => string;
  /** データの組の頭に付ける語（「データ:」） */
  dataPrefix: string;
}

/** 「出典（ライセンス 補足）」の形に 1 つの組をまとめる。source は洗い済みの HTML、ライセンス・補足は文字として escape する */
function withLicense(source: string, license: string, note: string): string {
  const tail = [license, note].filter((part) => part !== "").map(escapeHtmlText).join(" ");
  if (!tail) return source;
  return source ? `${source} (${tail})` : tail;
}

export function composeMbtilesAttribution(parts: MbtilesAttributionParts, deps: MbtilesAttributionDeps): string {
  if (!hasMbtilesAttribution(parts)) return "";
  const cleaned = (raw: string): string => {
    if (raw.trim() === "") return "";
    const washed = deps.sanitize(raw);
    // 洗うと何も見えなくなるもの（画像だけの値など）は無いものとして扱う
    return visibleText(washed) === "" ? "" : washed;
  };
  const image = cleaned(parts.image);
  // 画像の出典が洗うと空になるなら、ほかの欄だけで attribution を埋めない（出典の無いデータを作らない）
  if (!image) return "";
  const imageBody = withLicense(
    image,
    parts.imageLicense ? deps.licenseName(parts.imageLicense, "image") : "",
    parts.imageNote,
  );
  const dataBody = withLicense(
    cleaned(parts.data),
    parts.dataLicense ? deps.licenseName(parts.dataLicense, "data") : "",
    parts.dataNote,
  );
  const result = [imageBody, dataBody ? `${escapeHtmlText(deps.dataPrefix)} ${dataBody}` : ""].filter((part) => part !== "");
  return result.join(" / ");
}

// ---- main 側の検査 ----

/**
 * 洗い済みの帰属表記が「狭い形」に収まっているか。収まる形は次だけ（Core の許可表の出力の、さらに部分集合）:
 *   - 文字（< > は escape 済みで、生の山括弧が 1 つも無い）
 *   - 属性の無い a・b・i・p・small・span・sub・sup と、その閉じ（入れ子が合っている）。br
 *     （属性の無い a は、飛び先が許されずに href を落とされたリンクの残り。文字だけになる）
 *   - href が http(s) だけで、target="_blank"・rel="noopener noreferrer" を持つリンク a
 * これは許可表の写しではなく、受け取った値が許可表を通っていることの確認で、狭く保つ。
 * img・script・on…属性・javascript: のリンク・閉じていないタグは、どれも収まらない。
 */
export function isNarrowAttributionHtml(html: string): boolean {
  const stack: string[] = [];
  const token = /<[^<>]*>|[<>]/g;
  for (let match = token.exec(html); match; match = token.exec(html)) {
    const tag = match[0];
    if (tag === "<" || tag === ">") return false;
    let found: RegExpExecArray | null;
    if ((found = /^<(a|b|i|p|small|span|sub|sup)>$/.exec(tag))) {
      stack.push(found[1]);
    } else if (tag === "<br>") {
      // 閉じの無い要素
    } else if (/^<a href="https?:\/\/[^"<>\s]*" target="_blank" rel="noopener noreferrer">$/.test(tag)) {
      stack.push("a");
    } else if ((found = /^<\/(a|b|i|p|small|span|sub|sup)>$/.exec(tag))) {
      if (stack.pop() !== found[1]) return false;
    } else {
      return false;
    }
  }
  return stack.length === 0;
}

/**
 * main が受け取った帰属表記（renderer が洗って組み立てたもの）を、書いてよい文字列にする。
 *   - 何も受け取っていない（文字列でない・空）ときは、素材を文字として escape して組み立てる（出典は文字としてだけ入る）
 *   - 狭い形に収まらないときは、全体を文字として escape する（働くタグが 1 つも残らない）
 *   - 見える文字が無ければ空を返す（呼び出し側が書き出しを止める）
 */
export function finalizeMbtilesAttribution(received: unknown, parts: MbtilesAttributionParts): string {
  if (!hasMbtilesAttribution(parts)) return "";
  let candidate = typeof received === "string" ? received.trim() : "";
  if (!candidate) {
    candidate = composeMbtilesAttribution(parts, {
      sanitize: escapeHtmlText,
      licenseName: (value) => value,
      dataPrefix: "Data:",
    });
  }
  if (!isNarrowAttributionHtml(candidate)) candidate = escapeHtmlText(candidate);
  return visibleText(candidate) === "" ? "" : candidate;
}

export function mbtilesName(doc: MbtilesSourceDocument, slug: string): string {
  const lang = plain(doc.lang) || "ja";
  return text(doc.title, lang) || text(doc.label, lang) || slug;
}

/** 説明。空なら空の文字列（呼び出し側は metadata に書かない） */
export function mbtilesDescription(doc: MbtilesSourceDocument): string {
  const lang = plain(doc.lang) || "ja";
  return text(doc.description, lang);
}
