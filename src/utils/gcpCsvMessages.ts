// 対応点の CSV の取り込みで、飛ばした行の理由を文にする（画面の一覧と、取り込み後の知らせで同じ文を使う）。
import type { GcpCsvSkip } from './gcpCsvImport.ts';

export type Translate = (key: string, options?: Record<string, unknown>) => string;

const fmt = (value: number | undefined): string => (value === undefined ? '' : String(Math.round(value * 1e6) / 1e6));

/** 飛ばした理由。行番号は含めない */
export function skipReasonText(skip: GcpCsvSkip, t: Translate): string {
  switch (skip.code) {
    case 'too-few-columns': return t('gcpcsv.reason_too_few', { column: skip.column });
    case 'not-a-number': return t('gcpcsv.reason_not_number', { column: skip.column, value: skip.value ?? '' });
    case 'lnglat-range': return t('gcpcsv.reason_lnglat_range', { x: fmt(skip.x), y: fmt(skip.y) });
    case 'lnglat-swapped': return t('gcpcsv.reason_lnglat_swapped', { x: fmt(skip.x), y: fmt(skip.y) });
    case 'lat-mercator-range': return t('gcpcsv.reason_lat_mercator', { x: fmt(skip.x), y: fmt(skip.y) });
    case 'unclosed-quote': return t('gcpcsv.reason_unclosed_quote');
    case 'convert-failed': return t('gcpcsv.reason_convert_failed', { x: fmt(skip.x), y: fmt(skip.y) });
    case 'same-as-existing': return t('gcpcsv.reason_same_existing', { number: skip.sameAs });
    case 'same-in-file': return t('gcpcsv.reason_same_in_file', { line: skip.sameAs });
    case 'outside-image': return t('gcpcsv.reason_outside_image', { x: fmt(skip.x), y: fmt(skip.y) });
  }
}

/** 「行 7: …」の 1 件 */
export function skipLineText(skip: GcpCsvSkip, t: Translate): string {
  return t('gcpcsv.skipped_line', { line: skip.line, reason: skipReasonText(skip, t) });
}
