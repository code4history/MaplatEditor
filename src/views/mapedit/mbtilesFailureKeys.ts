// MBTiles の書き出しの失敗の種類ごとの文のキー（保存先を選ぶ前の検査と、書き出しの失敗の両方で使う）
import type { MbtilesFailureInfo } from '../../electron';

export const MBTILES_FAILURE_KEYS: Record<MbtilesFailureInfo['kind'], string> = {
    'tiles-incomplete': 'mbtiles.error_tiles_incomplete',
    'tiles-bad-tilejson': 'mbtiles.error_tiles_bad_tilejson',
    'tiles-invalid': 'mbtiles.error_tiles_invalid',
    'tile-broken': 'mbtiles.error_tile_broken',
    'disk-full': 'mbtiles.error_disk_full',
    'not-writable': 'mbtiles.error_not_writable',
    'target-busy': 'mbtiles.error_target_busy',
    unknown: 'mbtiles.error_unknown',
};

// ZIP の書き出しが書けなかったときの文のキー。書けない場所・ディスク不足・保存先が使用中は、MBTiles と同じ文を使う
// （理由と次の手が同じ。どちらも書き出しの途中のファイルは残さない）。ここに無い失敗は共通の文
export const ZIP_EXPORT_FAILURE_KEYS: Record<string, string | undefined> = {
    DiskFull: MBTILES_FAILURE_KEYS['disk-full'],
    NotWritable: MBTILES_FAILURE_KEYS['not-writable'],
    TargetBusy: MBTILES_FAILURE_KEYS['target-busy'],
};
