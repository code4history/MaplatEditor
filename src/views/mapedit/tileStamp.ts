// メルカトルタイルを作った後に、地図を変えたかどうかを、書き出しの窓で言うための判定と文。
//
// 作ったときの三角網の印（地図に保存する wmtsHash）と、今の三角網の印を比べる。
//   fresh   : 同じ。変えていない（何も出さない）
//   stale   : 違う。作った後に三角網が変わった（「作り直していません」と言う）
//   unknown : 印が無い（印を残す前に作った地図・印を残さずに作ったタイル）。変えたかどうかは分からないので、言い切らない
//   none    : タイルが無い、または今の三角網が作れない（何も出さない）
// 印は三角網の結果から作るので、対応点を動かしても元の位置に戻せば同じ印になり、「古い」とは言わない。
import type { DiagnosticItem } from '../../components/editor-ui/editorUiTypes';

export type TileStampState = 'fresh' | 'stale' | 'unknown' | 'none';

export interface TileStamp {
  state: TileStampState;
  /** 出す知らせ（何も出さないときは空） */
  items: DiagnosticItem[];
}

export function tileStampState(hasTiles: boolean, savedHash: string | undefined, currentHash: string | undefined): TileStampState {
  if (!hasTiles || !currentHash) return 'none';
  if (!savedHash) return 'unknown';
  return savedHash === currentHash ? 'fresh' : 'stale';
}

/** 作った日時の文（今の言語の、日付と時刻）。読めない値は空 */
export function formatTileCreatedAt(createdAt: number | undefined, language: string): string {
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return '';
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(createdAt);
  } catch {
    return new Date(createdAt).toISOString();
  }
}

export function tileStampOf(
  hasTiles: boolean,
  savedHash: string | undefined,
  currentHash: string | undefined,
  createdAt: number | undefined,
  t: (key: string, params?: Record<string, unknown>) => string,
  language: string,
): TileStamp {
  const state = tileStampState(hasTiles, savedHash, currentHash);
  if (state === 'stale') return { state, items: [{ key: 'mbtiles-stale', severity: 'warning', message: t('mbtiles.tiles_stale') }] };
  if (state === 'unknown') {
    const date = formatTileCreatedAt(createdAt, language) || '—';
    return { state, items: [{ key: 'mbtiles-unknown', severity: 'info', message: t('mbtiles.tiles_unknown', { date }) }] };
  }
  return { state, items: [] };
}
