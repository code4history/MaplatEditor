// アプリの「この地図について」（文書の最上位の about）。
//
// 形は書き出したアプリの設定（apps/<appID>.json）と同じで、{ body, links: [{ label, url }] }。
//   - 内部/DB の保存形: body・label は言語ごとのオブジェクト。画像は maplat-asset:<素材の UID>
//   - 交換形（書き出し）: 既定の言語だけなら文字列に畳む。画像は imgs/<名前>
// 本文の読み方と HTML への直し方は @maplat/core/about の 1 つの実装を使う（ここに写しを作らない）。
// 画面（renderer）と書き出し・取り込み（main）の両方から使う。electron・DB に依存しない。
import { resolveAbout } from "@maplat/core/about";
import { compactLangResource, normalizeLangResource, type LangResource } from "./langResource";

export interface AppAboutLink {
  label: Record<string, string>;
  url: string;
}
export interface AppAbout {
  body: Record<string, string>;
  links: AppAboutLink[];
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
export function composeViewerAbout(value: unknown, defaultLang: string): Record<string, unknown> | undefined {
  const about = readAppAbout(value, defaultLang);
  const body = compactLangResource(about.body, defaultLang);
  const links = about.links.flatMap((link) => {
    const label = compactLangResource(link.label, defaultLang);
    const url = link.url.trim();
    return label !== undefined && url !== "" ? [{ label, url }] : [];
  });
  const out = { ...(body !== undefined ? { body } : {}), ...(links.length > 0 ? { links } : {}) };
  // 画像だけの本文も「ある」と数えるため、まだ UID のままの画像を通す
  return resolveAbout({ about: out, lang: defaultLang }, { resolveImage: (src) => src }) ? out : undefined;
}

const PACKAGED_IMAGE_RE = /imgs\/[A-Za-z0-9._-]+\.[A-Za-z0-9]+/g;

/** 取り込む本文の中の imgs/<名前>（ZIP の中の画像）を集める */
export function collectAboutPackagedImages(about: AppAbout): string[] {
  return [...new Set(Object.values(about.body).flatMap((text) => text.match(PACKAGED_IMAGE_RE) ?? []))];
}

/** 本文の imgs/<名前> を、取り込んだ素材の参照（maplat-asset:<UID>）へ戻す。素材にしなかった物は字のまま */
export function restoreAboutImages(about: AppAbout, uidOf: ReadonlyMap<string, string>): AppAbout {
  const body = Object.fromEntries(
    Object.entries(about.body).map(([lang, text]) => [
      lang,
      text.replace(PACKAGED_IMAGE_RE, (path) => {
        const uid = uidOf.get(path);
        return uid ? `maplat-asset:${uid}` : path;
      }),
    ]),
  );
  return { ...about, body };
}
