// 選び元の一覧の項目が持つ画像の URL（プラグインが返した値）を、<img> に出してよい URL にする。
// 見るのは、ページの URL を基準に解決した後の URL で、先頭の文字では見ない
// （URL の解釈はタブと改行を取り除くので、先頭の文字で見ると別のホストを指す値を通してしまう）。

/** ラスターの画像（png・jpeg・gif・webp）の data: URL。種類の後ろは、省ける引数と「,」 */
const RASTER_DATA_URL = /^data:image\/(?:png|jpeg|gif|webp)(?:;[^,]*)?,/i;

/** 基準にするページの URL を読む。読めなければ「基準なし」 */
function readPage(pageHref: string | undefined): URL | null {
  if (typeof pageHref !== "string") return null;
  try {
    return new URL(pageHref);
  } catch {
    return null;
  }
}

/**
 * 一覧の項目の thumbnailUrl を、<img> に出してよい URL にする。出してはいけない値は null。
 * pageHref は基準にするページの URL（無ければ、絶対の URL だけを見る）。例外を出さない。
 *
 * 出してよいのは次の 3 つ。返すのは、どれも解決した後の URL（検査した値と、使う値を同じにする）。
 * - https: の URL
 * - ページと同じスキーム・同じホスト（ポートを含む）の URL。ページが http: か https: の時だけ
 *   （デスクトップ版のページのように、オリジンを持たないスキームでは、同じホストと見なせるものが無い）
 * - ラスターの画像の data: URL（SVG は出さない）
 */
export function checkedThumbnailUrl(value: unknown, pageHref?: string): string | null {
  try {
    // 空の値はページ自身の URL に解決されるので、解決に掛けない（ページ自身を画像として取りに行かせない）
    if (typeof value !== "string" || value.trim() === "") return null;
    const page = readPage(pageHref);
    const url = page ? new URL(value, page) : new URL(value);
    if (url.protocol === "https:") return url.href;
    if (
      page &&
      (page.protocol === "http:" || page.protocol === "https:") &&
      url.protocol === page.protocol &&
      url.host === page.host
    ) {
      return url.href;
    }
    if (url.protocol === "data:" && RASTER_DATA_URL.test(url.href)) return url.href;
    return null;
  } catch {
    // 解決できない値
    return null;
  }
}
