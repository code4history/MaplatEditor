// 書き出したアプリの index.html に書く Viewer の設定と、それを読み戻す関数（対で持つ）。
//
// index.html にしか入らない値（Viewer の設定 overlay・マーカーを隠す・マーカー一覧・境界・状態 URL・共有・キャッシュ、
// サイト URL、MapLibre の版）は、アプリ JSON にも地図 JSON にも出ない。ZIP のインポートがそれらを復元できるよう、
// 書き出しの形（renderViewerOptionAssignment・renderSiteUrlHeadLines・renderProviderGlCdnTags）を、ここで読み戻す。
// 書き出しの形を変えたら、このファイルの読み戻しも変える（smoke の app-import-plan-smoke が対で試験する）。
//
// electron・DB に依存しない（smoke が node から直接 import できる）。
import { jsonForScript } from '../utils/scriptJson';

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
}

function unescapeHtml(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|#39);/g, (_m, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[name]!));
}

export function joinUrl(base: string, rest: string): string {
  if (rest.startsWith('?')) return base.replace(/\/?$/, '/') + rest;
  return base.replace(/\/?$/, '/') + rest.replace(/^\.?\//, '');
}

/** Viewer の option のうち、アプリの httpSettings から決まる真偽の値（出力の順序は書き出しの形そのもの） */
export const VIEWER_FLAG_KEYS = ['overlay', 'enableHideMarker', 'enableMarkerList', 'enableBorder', 'enableCache', 'stateUrl', 'enableShare'] as const;
export type ViewerFlagKey = (typeof VIEWER_FLAG_KEYS)[number];

/** index.html の option の、httpSettings から決まる部分。overlay はベースマップが無いと偽にする（Viewer の初期化が落ちるため） */
export function composeViewerOptionFlags(
  httpSettings: Record<string, unknown>,
  hasBasemap: boolean,
): { pwaManifest: boolean } & Record<ViewerFlagKey, boolean> {
  return {
    pwaManifest: Boolean(httpSettings.pwaManifest),
    overlay: Boolean(httpSettings.overlay) && hasBasemap,
    enableHideMarker: Boolean(httpSettings.enableHideMarker),
    enableMarkerList: Boolean(httpSettings.enableMarkerList),
    enableBorder: Boolean(httpSettings.enableBorder),
    enableCache: Boolean(httpSettings.enableCache),
    stateUrl: Boolean(httpSettings.stateUrl),
    enableShare: Boolean(httpSettings.enableShare),
  };
}

/** `<script>` の中の `var option = …;`（字下げは生成器の <script> の中の 4 桁） */
export function renderViewerOptionAssignment(option: Record<string, unknown>): string {
  return `    var option = ${jsonForScript(option, 2).replace(/\n/g, '\n    ')};`;
}

/** サイト URL を持つアプリの head の行（canonical・og:url・言語別の alternate） */
export function renderSiteUrlHeadLines(siteUrl: string): string[] {
  const escaped = escapeHtml(siteUrl);
  return [
    `  <link rel="canonical" href="${escaped}">`,
    `  <meta property="og:url" content="${escaped}">`,
    `  <link rel="alternate" href="${escapeHtml(joinUrl(siteUrl, '?lang=ja'))}" hreflang="ja">`,
    `  <link rel="alternate" href="${escapeHtml(joinUrl(siteUrl, '?lang=en'))}" hreflang="en">`,
  ];
}

export interface ViewerSettingsReadback {
  /** Viewer の option の真偽の値（読めたものだけ） */
  flags: Partial<Record<ViewerFlagKey, boolean>>;
  /** サイト URL（canonical の href。無ければ空） */
  siteUrl: string;
  /** MapLibre の系列。6 の読み込みがあるときだけ 6。読めない（MapLibre を使わない・5 系）ときは未設定 */
  maplibreMajorVersion?: 6;
}

const OPTION_ASSIGNMENT = /\n {4}var option = (\{[\s\S]*?\n {4}\});\n/;
const CANONICAL_LINK = /<link rel="canonical" href="([^"]*)">/;
// 生成したタグ・import map の中の URL（providerGlCdn.ts の形）だけを見る
const MAPLIBRE_VERSION = /"https:\/\/cdn\.jsdelivr\.net\/npm\/maplibre-gl@(\d+)\.[^"/]*\/dist\//;
// 「この地図について」の文。書いた人のリンクに同じ形の URL があっても、設定として読まない（中の字はエスケープ済みで、閉じタグは書けない）
const ABOUT_SECTION = /<section id="maplat-about"[\s\S]*?<\/section>/;

/**
 * 書き出した index.html から、Viewer の設定を読み戻す。option が読めなければ null（呼び出し側は既定にして知らせる）。
 * API キー（mapboxToken・googleApiKey）は読まない（書き出しの時点の公開用の既定の鍵が入ることがあり、アプリの設定ではないため）
 */
export function readViewerSettingsFromIndexHtml(html: string): ViewerSettingsReadback | null {
  const match = OPTION_ASSIGNMENT.exec(html);
  if (!match) return null;
  let option: unknown;
  try {
    option = JSON.parse(match[1]);
  } catch {
    return null;
  }
  if (!option || typeof option !== 'object' || Array.isArray(option)) return null;
  const flags: Partial<Record<ViewerFlagKey, boolean>> = {};
  for (const key of VIEWER_FLAG_KEYS) {
    const value = (option as Record<string, unknown>)[key];
    if (typeof value === 'boolean') flags[key] = value;
  }
  if (Object.keys(flags).length === 0) return null;
  const canonical = CANONICAL_LINK.exec(html);
  const maplibre = MAPLIBRE_VERSION.exec(html.replace(ABOUT_SECTION, ''));
  return {
    flags,
    siteUrl: canonical ? unescapeHtml(canonical[1]) : '',
    ...(maplibre && maplibre[1] === '6' ? { maplibreMajorVersion: 6 as const } : {}),
  };
}
