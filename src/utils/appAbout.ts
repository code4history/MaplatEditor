// アプリの「この地図について」（文書の最上位の about）。
//
// 形は書き出したアプリの設定（apps/<appID>.json）と同じで、{ body, links: [{ label, url }] }。
//   - 内部/DB の保存形: body・label は言語ごとのオブジェクト。画像は maplat-asset:<素材の UID>
//   - 交換形（書き出し）: 既定の言語だけなら文字列に畳む。画像は imgs/<名前>
// 本文の読み方と HTML への直し方は @maplat/core/about の 1 つの実装を使う（ここに写しを作らない）。
// 画面（renderer）と書き出し・取り込み（main）の両方から使う。electron・DB に依存しない。
import { mapAboutImages, resolveAbout } from "@maplat/core/about";
import { compactLangResource, normalizeLangResource, type LangResource } from "./langResource";

export interface AppAboutLink {
  label: Record<string, string>;
  url: string;
}
export interface AppAbout {
  body: Record<string, string>;
  links: AppAboutLink[];
}

/** 書き出したアプリの設定（apps/<appID>.json）の about */
export interface ViewerAbout {
  body?: string | Record<string, string>;
  links?: { label: string | Record<string, string>; url: string }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const langRecord = (value: unknown, lang: string): Record<string, string> =>
  normalizeLangResource((typeof value === "string" || isRecord(value) ? value : undefined) as LangResource | undefined, lang);

/** 保存した文書・取り込んだ設定の about を、内部の形へそろえる（無い・形の合わない物は空） */
export function readAppAbout(value: unknown, defaultLang: string): AppAbout {
  const about = isRecord(value) ? value : {};
  return {
    body: langRecord(about.body, defaultLang),
    links: (Array.isArray(about.links) ? about.links : []).filter(isRecord).map((link) => ({
      label: langRecord(link.label, defaultLang),
      url: typeof link.url === "string" ? link.url : "",
    })),
  };
}

/**
 * 書き出しの設定に載せる形。見せる物が 1 つも無ければ undefined（設定に about を足さない）。
 * 題か行き先の無い書きかけのリンクは載せない。
 */
export function composeViewerAbout(value: unknown, defaultLang: string): ViewerAbout | undefined {
  const about = readAppAbout(value, defaultLang);
  const body = compactLangResource(about.body, defaultLang);
  const links = about.links.flatMap((link) => {
    const label = compactLangResource(link.label, defaultLang);
    const url = link.url.trim();
    return label !== undefined && url !== "" ? [{ label, url }] : [];
  });
  const out = { ...(body !== undefined ? { body } : {}), ...(links.length > 0 ? { links } : {}) };
  // どれか 1 つの言語に見せる物があれば載せる。画像だけの本文も「ある」と数えるため、まだ UID のままの画像を通す
  const langs = new Set([defaultLang, ...Object.keys(about.body), ...about.links.flatMap((link) => Object.keys(link.label))]);
  const shown = [...langs].some((lang) => resolveAbout({ about: out, lang: defaultLang }, { lang, resolveImage: (src) => src }));
  return shown ? out : undefined;
}

/** 本文（文字列か言語ごとのオブジェクト）の画像の行き先だけを替える。ふつうの文字とリンクの行き先は触らない */
export function mapAboutBodyImages<T extends string | Record<string, string>>(body: T, replace: (src: string) => string | undefined): T {
  if (typeof body === "string") return mapAboutImages(body, replace) as T;
  return Object.fromEntries(Object.entries(body).map(([lang, text]) => [lang, mapAboutImages(text, replace)])) as T;
}

const ASSET_IMAGE_RE = /^maplat-asset:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const PACKAGED_IMAGE_RE = /^imgs\/[^/]+\.[A-Za-z0-9]+$/;

/** 画像の行き先が素材の参照なら、その UID（小文字） */
export const assetUidOfAboutImage = (src: string): string | undefined => ASSET_IMAGE_RE.exec(src)?.[1].toLowerCase();

const collectImages = (body: string | Record<string, string>, pick: (src: string) => string | undefined): string[] => {
  const found = new Set<string>();
  mapAboutBodyImages(body, (src) => {
    const value = pick(src);
    if (value !== undefined) found.add(value);
    return undefined;
  });
  return [...found];
};

/** 本文の画像に使っている素材の UID */
export const collectAboutAssetUids = (body: string | Record<string, string>): string[] => collectImages(body, assetUidOfAboutImage);

/** 取り込む本文の画像のうち、ZIP の中の画像（imgs/<名前>）を指す物 */
export const collectAboutPackagedImages = (about: AppAbout): string[] =>
  collectImages(about.body, (src) => (PACKAGED_IMAGE_RE.test(src) ? src : undefined));

/** 本文の画像の imgs/<名前> を、取り込んだ素材の参照（maplat-asset:<UID>）へ戻す。素材にしなかった物はそのまま */
export function restoreAboutImages(about: AppAbout, uidOf: ReadonlyMap<string, string>): AppAbout {
  const body = mapAboutBodyImages(about.body, (src) => {
    const uid = uidOf.get(src);
    return uid ? `maplat-asset:${uid}` : undefined;
  });
  return { ...about, body };
}
