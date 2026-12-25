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
