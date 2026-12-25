// MBTiles の帰属表記を、renderer で洗って組み立てる（Editor#95）。
// 出典（attr・dataAttr）は Core の帰属表記と同じ許可表（sanitizeHtml の profile "iiif"。リンクなどの狭い許可表）で洗う。
// 許可表は Core が唯一の正本で、Editor は持たない（OL の帰属表示の textAttributions も同じ関数を使う）。
// 洗えるのは DOM のある renderer だけなので、洗って組み立てる所はここ、main は受け取った文字列の検査だけをする
// （isNarrowAttributionHtml / finalizeMbtilesAttribution）。
import { sanitizeHtml } from '@maplat/core/common';
import { LICENSE_VOCABULARY } from './licenseVocabulary';
import { composeMbtilesAttribution, type MbtilesAttributionParts } from './mbtilesAttribution';

/**
 * t は画面の翻訳関数。ライセンスは画面（ライセンスの選択）で使っている名前で書く。
 * 語彙に無い保存値はそのまま書く
 */
export function buildMbtilesAttributionHtml(
  parts: MbtilesAttributionParts,
  t: (key: string) => string,
): string {
  return composeMbtilesAttribution(parts, {
    sanitize: (html) => sanitizeHtml(html, { profile: 'iiif' }),
    licenseName: (value, kind) => {
      const option = LICENSE_VOCABULARY.find(
        (item) => item.value === value && (kind === 'image' ? item.forImage : item.forData),
      ) ?? LICENSE_VOCABULARY.find((item) => item.value === value);
      return option ? t(option.labelKey) : value;
    },
    dataPrefix: t('mbtiles.attribution_data_prefix'),
  });
}
