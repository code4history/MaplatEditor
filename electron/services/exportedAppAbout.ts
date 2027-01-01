// 書き出したアプリの index.html に入れる「この地図について」。
//
// 地図の画面の「この地図について」と同じ中身（アプリ JSON の about と description）を、JavaScript が無くても読める字で
// body に入れる。検索の結果に載るのも、この字である。JavaScript が動くときは <head> の 1 行で隠し、地図を見せる
// （隠さないと、地図の裏のリンクへキーボードで移れてしまい、読み上げでも二重に読まれる）。
// 中身が無いアプリでは何も足さない（index.html は今までとバイト単位で同じ）。
//
// 読み方と HTML への直し方は @maplat/core/about の 1 つの実装。electron・DB に依存しない。
import { renderAboutHtml, resolveAbout } from '@maplat/core/about';
import { escapeHtml } from './exportedViewerOption';

const STYLE = [
  '    html.maplat-js #maplat-about { display: none; }',
  '    html:not(.maplat-js) .mainview { display: none; }',
  '    #maplat-about { box-sizing: border-box; max-width: 44em; margin: 0 auto; padding: 1.5em 1em; font-family: sans-serif; line-height: 1.7; overflow-wrap: anywhere; }',
  '    #maplat-about img { max-width: 100%; height: auto; }',
].join('\n');

/** @param appJson 書き出したアプリ JSON（画像の参照は imgs/… へ直した後の物） */
export function renderAboutPageParts(appJson: unknown): { head: string; body: string } {
  const about = resolveAbout(appJson);
  if (!about) return { head: '', body: '' };
  const lang = (appJson as { lang?: unknown }).lang;
  return {
    head: `  <style>\n${STYLE}\n  </style>\n  <script>document.documentElement.classList.add('maplat-js');</script>\n`,
    body: `  <section id="maplat-about"${typeof lang === 'string' ? ` lang="${escapeHtml(lang)}"` : ''}>\n${renderAboutHtml(about, { newTab: false })}\n  </section>\n`,
  };
}
