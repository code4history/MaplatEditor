// 対応点（GCP）の CSV の取り込みの、地図の編集の画面側（Editor#78）。
// 流れ: ファイルを選ぶ（main が文字コードを判定して本文を返す）→ 確認の画面（列の対応付け・見本・取り込める行と飛ばす行）→ 取り込む。
// 取り込みは層の編集 1 回（syncLayerData）＝ Undo/Redo 1 段。不正な行・同じ位置の行は飛ばし、取り込んだ件数を知らせる
// （飛ばした行は、知らせの「飛ばした行を見る」で開く）。取り込んだら、両方の地図を取り込んだ点の範囲へ寄せる（文書は変えない）。
import { nextTick, ref, type Ref } from 'vue';
import { boundingExtent } from 'ol/extent';
import type { CrsObject } from '@maplat/transform';
import type { GcpCsvImportPayload } from '../../components/mapedit/GcpCsvImportDialog.vue';
import { crsToMercator } from '../../utils/crsProjection';
import { formatGcpNumbers } from '../../utils/gcpClipboard';
import { GCP_CSV_MAX_BYTES, GCP_CSV_SKIPPED_LISTED, readGcpCsvTable } from '../../utils/gcpCsvImport';
import { skipLineText } from '../../utils/gcpCsvMessages';
import type { PoiCsvEncoding } from '../../utils/poiTableCodec';
import type { OperationNoticeInput } from '../../composables/useOperationNotice';
import type { MapEditRuntime } from './mapRuntime';

export const GCP_CSV_ORIGIN = 'gcp-csv';

type Pair = [number, number];

/**
 * 両方の地図を、対応点の範囲へ寄せる（紙の地図は紙の座標、地理の地図は経緯度の座標の範囲）。
 * 1 点だけのときは、その点を中心に決まった倍率にする。地図の大きさが知らせなどで変わった後に呼ぶ。
 */
export function fitMapsToGcps(rt: MapEditRuntime, gcps: ReadonlyArray<readonly [number[], number[], ...unknown[]]>, indices: readonly number[], crs: CrsObject | undefined): void {
    if (!rt.illstMap || !rt.mercMap || !rt.illstSource || indices.length === 0) return;
    rt.illstMap.updateSize();
    rt.mercMap.updateSize();
    const sys = indices.map((index) => rt.illstSource.xy2SysCoord(gcps[index][0]) as Pair);
    const merc = indices
        .map((index) => crsToMercator(gcps[index][1], crs))
        .filter((point): point is Pair => point !== false) as Pair[];
    // 余白は、小さい地図（最小の窓）では詰める（固定の余白だと、点が 1 か所に重なる倍率まで引いてしまう）
    const padding = (map: any): number[] => {
        const size: number[] = map.getSize() ?? [0, 0];
        const pad = Math.max(8, Math.min(60, Math.round(Math.min(size[0], size[1]) * 0.12)));
        return [pad, pad, pad, pad];
    };
    rt.illstMap.getView().fit(boundingExtent(sys), { padding: padding(rt.illstMap), duration: 0, maxZoom: rt.illstSource.maxZoom - 1 });
    if (merc.length > 0) rt.mercMap.getView().fit(boundingExtent(merc), { padding: padding(rt.mercMap), duration: 0, maxZoom: 17 });
}

export interface GcpCsvImportDeps {
    t: (key: string, options?: Record<string, unknown>) => string;
    rt: MapEditRuntime;
    documentEditsBlocked: Readonly<Ref<boolean>>;
    /** 切り取り・貼り付けなど、ほかの対応点の命令の最中か（その間は始めない） */
    gcpCommandBusy: () => boolean;
    notifyOperation: (notice: OperationNoticeInput) => void;
    clearOperationNotice: (origin?: string) => void;
    gcps: Ref<any[]>;
    edges: Ref<any[]>;
    currentEditingLayer: Readonly<Ref<number>>;
    editingID: Ref<string>;
    multiSelectedGcps: Ref<number[] | null>;
    crs: () => CrsObject | undefined;
    gcpsToMarkers: () => void;
    syncLayerData: () => void;
}

export function useGcpCsvImport(deps: GcpCsvImportDeps) {
    const { t, rt } = deps;
    const gcpCsvDialog = ref<{ fileName: string; text: string; encoding: PoiCsvEncoding; bytes?: Uint8Array } | null>(null);
    const gcpCsvBusy = ref(false);
    const notice = (type: 'info' | 'success' | 'warning' | 'error', message: string) => deps.notifyOperation({ origin: GCP_CSV_ORIGIN, type, message });

    const pickGcpCsv = async (): Promise<void> => {
        if (deps.documentEditsBlocked.value || gcpCsvBusy.value) return;
        if (deps.gcpCommandBusy()) {
            notice('warning', t('mapedit.gcp_clipboard_busy'));
            return;
        }
        // 操作を始めるときに前の通知を消す（成功と後の失敗が並ばないように）
        deps.clearOperationNotice();
        gcpCsvBusy.value = true;
        try {
            const picked = await window.mapedit.pickGcpCsv(t('gcpcsv.file_filter'));
            if (rt.unmounted || deps.documentEditsBlocked.value) return;
            if (picked.result === 'Canceled') {
                notice('info', t('mapedit.imexport_canceled'));
                return;
            }
            if (picked.result === 'Error') {
                const key = { 'file-too-large': 'err_file_too_large', 'read-failed': 'err_read', 'not-text': 'err_not_text', 'encoding-unsupported': 'err_encoding' }[picked.code];
                notice('error', t(`gcpcsv.${key}`, { max: GCP_CSV_MAX_BYTES / (1024 * 1024) }));
                return;
            }
            const read = readGcpCsvTable(picked.text);
            if (!read.ok) {
                notice('error', read.code === 'csv-too-many-rows' ? t('gcpcsv.err_too_many_rows', { max: read.max })
                    : read.code === 'csv-too-many-columns' ? t('gcpcsv.err_too_many_columns', { max: read.max }) : t('gcpcsv.err_empty'));
                return;
            }
            gcpCsvDialog.value = { fileName: picked.fileName, text: picked.text, encoding: picked.encoding, bytes: picked.bytes };
        } finally {
            gcpCsvBusy.value = false;
        }
    };

    /** 取り込んだ後の知らせ。成功の行と、飛ばした行の行（［飛ばした行を見る］で一覧を開く）を、別の印で出す */
    const showImportNotice = (payload: GcpCsvImportPayload, importedCount: number, numbers: string, expanded: boolean): void => {
        const replace = payload.mode === 'replace';
        const skipped = payload.skipped;
        const listed = skipped.slice(0, GCP_CSV_SKIPPED_LISTED);
        deps.notifyOperation({
            origin: GCP_CSV_ORIGIN,
            type: 'success',
            message: t(replace ? 'gcpcsv.done_replace' : 'gcpcsv.done', { count: importedCount, numbers }),
            lines: skipped.length === 0 ? [] : [
                {
                    type: 'warning',
                    message: t('gcpcsv.skipped_notice', { count: skipped.length }),
                    action: { label: t(expanded ? 'gcpcsv.hide_skipped' : 'gcpcsv.view_skipped'), run: () => showImportNotice(payload, importedCount, numbers, !expanded) },
                },
                ...(expanded ? [
                    ...listed.map((skip) => ({ type: 'info' as const, message: skipLineText(skip, t as never), overlay: true })),
                    ...(skipped.length > listed.length ? [{ type: 'info' as const, message: t('gcpcsv.skipped_more', { count: skipped.length - listed.length }), overlay: true }] : []),
                ] : []),
            ],
        });
    };

    const onGcpCsvImport = async (payload: GcpCsvImportPayload): Promise<void> => {
        if (deps.documentEditsBlocked.value) { gcpCsvDialog.value = null; return; }
        gcpCsvDialog.value = null;
        // 確認の画面を開いている間に、画面が外れた場合は取り込まない
        if (rt.unmounted || payload.rows.length === 0) return;
        const layerIndex = deps.currentEditingLayer.value;
        const replace = payload.mode === 'replace';
        const before = replace ? 0 : deps.gcps.value.length;
        if (replace) {
            deps.gcps.value = [];
            deps.edges.value = [];
        }
        for (const row of payload.rows) deps.gcps.value.push([row.pixel, row.native, layerIndex]);
        const importedIndices = payload.rows.map((_, k) => before + k);
        deps.editingID.value = '';
        deps.multiSelectedGcps.value = importedIndices.length === 1 ? null : importedIndices;
        if (importedIndices.length === 1) deps.editingID.value = String(importedIndices[0] + 1);
        deps.gcpsToMarkers();
        deps.syncLayerData();
        showImportNotice(payload, importedIndices.length, formatGcpNumbers(importedIndices.map((index) => index + 1)), false);
        // 知らせが出て地図の大きさが決まってから、取り込んだ点の範囲へ寄せる
        await nextTick();
        if (rt.unmounted) return;
        fitMapsToGcps(rt, deps.gcps.value, importedIndices, deps.crs());
    };

    return { gcpCsvDialog, gcpCsvBusy, pickGcpCsv, onGcpCsvImport };
}
