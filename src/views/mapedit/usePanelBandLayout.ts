import { computed, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import type { i18n } from 'i18next';
import type { MapEditRuntime } from './mapRuntime';

export interface PanelBandLayoutDeps { panelFrame: Ref<unknown>; activeTab: Ref<string>; rt: MapEditRuntime; i18next: i18n }

export function usePanelBandLayout({ panelFrame, activeTab, rt, i18next }: PanelBandLayoutDeps) {

    // パネルの枠の並び。本文（枠）320px とその余白を引いても地図側の列に 480px が残る
    // 容器の内幅なら右に置き、未満なら縦に並べて下に容器の高さの 45% を割り当てる
    const PANEL_FRAME_WIDTH = 320;
    const PANEL_SIDE_GAP = 8;
    const PANEL_SIDE_MIN_BODY = 480 + PANEL_FRAME_WIDTH + PANEL_SIDE_GAP;
    const mapEditBodyRef = ref<HTMLElement | null>(null);
    const panelSideByWidth = ref(true);
    let panelMeasureScheduled = false;
    let panelResizeObserver: ResizeObserver | null = null;
    const measurePanelSide = () => {
        const el = mapEditBodyRef.value;
        if (el !== null) panelSideByWidth.value = el.clientWidth >= PANEL_SIDE_MIN_BODY;
    };
    // 描画が確定してから（レイアウトが固まってから）容器の内幅を読み直し、対応点タブの帯の
    // 配分（パネルを開いている間だけ）をしてから、両側の地図を再計測する
    const schedulePanelRemeasure = () => {
        if (panelFrame.value === null || panelMeasureScheduled) return;
        panelMeasureScheduled = true;
        window.requestAnimationFrame(() => {
            panelMeasureScheduled = false;
            if (panelFrame.value === null) return;
            measurePanelSide();
            remeasureWithPanelBands();
        });
    };
    // 容器の大きさの監視はパネルを開いている間だけ行う。入口・枠が無いときは
    // 何も足さない（プラグインを登録しない画面の動きは変えない）
    watch(
        () => [mapEditBodyRef.value, panelFrame.value !== null] as const,
        ([el, open]) => {
            panelResizeObserver?.disconnect();
            panelResizeObserver = null;
            if (!open || el === null || typeof ResizeObserver === 'undefined') return;
            const observer = new ResizeObserver(() => { schedulePanelRemeasure(); });
            observer.observe(el);
            panelResizeObserver = observer;
        },
        { flush: 'post' },
    );
    const remeasureMapsAfterPanelClose = () => {
        void nextTick(() => {
            if (panelFrame.value !== null || activeTab.value !== 'gcps') return;
            rt.illstMap?.updateSize?.();
            rt.mercMap?.updateSize?.();
        });
    };
    // 開閉で並びを測り直し、閉じた後は帯の制限と並びのクラスを戻して地図を一度だけ再計測する
    watch(
        () => panelFrame.value !== null,
        (open, wasOpen) => {
            if (open) {
                measurePanelSide();
                schedulePanelRemeasure();
            } else if (wasOpen) {
                clearPanelBandLayout();
                panelSideByWidth.value = true;
                remeasureMapsAfterPanelClose();
            }
        },
    );
    // 開いている間に境界を越えたら再計測する
    watch(
        panelSideByWidth,
        () => {
            if (panelFrame.value !== null) schedulePanelRemeasure();
        },
    );
    // 対応点タブの上下の帯の配分。パネルの枠を開いている間だけ、高さが足りなければ帯を縮めて
    // 中を縦に送る。閉じたら帯の制限と枠用の寸法を戻す。未登録・枠が無いときは何も足さない
    const GCP_BAND_BASE_TOP = 80;        // 上帯の基準の高さ
    const GCP_BAND_BASE_BOTTOM = 96;     // 下帯の基準の高さ
    const GCP_BAND_TARGET_TOP = 144;     // 上帯の目標の高さ（編集レイヤ選択を見せる余地）
    const GCP_BAND_TARGET_BOTTOM = 128;  // 下帯の目標の高さ（一覧と設定を見渡す余地）
    const GCP_MAP_MIN_HEIGHT = 160;      // 地図の行に境界線を除いて残す最小高
    const GCP_MAP_ROW_BORDER = 1;       // 地図の行の下境界線（行の box のみに載る。clientHeight には含めない）
    const GCP_FRAME_MIN_HEIGHT = 160;    // 枠（見出し・閉じる・見本の現在値）の最小高
    // 地図の行の box の高さ（最小高と下境界線）。帯と枠の配分はこの box 高を引いて行う
    const GCP_MAP_ROW_MIN_BOX = GCP_MAP_MIN_HEIGHT + GCP_MAP_ROW_BORDER;
    const gcpTopBandRef = ref<HTMLElement | null>(null);
    const gcpBottomBandRef = ref<HTMLElement | null>(null);
    // 配分の結果。null は「制限なし」（帯は並びの外のまま）
    const panelBandTop = ref<number | null>(null);
    const panelBandBottom = ref<number | null>(null);
    // 下置きの枠の高さ。null は容器の高さの 45% の既定のまま
    const panelStackFrame = ref<number | null>(null);
    // 最小寸法の合計が容器に収まらないときの退避（容器内を縦に送る）
    const panelBandEscape = ref(false);
    // 対応点タブで枠が開いていて配分を適用した間だけ真
    const panelBandApplied = ref(false);
    // 測定の間だけ帯の制限を外す（paint には最終状態だけが映る）
    const panelBandMeasuring = ref(false);
    // 退避時は地図の行を 161px に固定し、子の高さを確定させる（通常時は 160px の最小高のみ）
    const gcpMapsRowStyle = computed(() => {
        if (panelBandEscape.value) {
            return {
                flex: `0 0 ${GCP_MAP_ROW_MIN_BOX}px`,
                height: `${GCP_MAP_ROW_MIN_BOX}px`,
                minHeight: `${GCP_MAP_ROW_MIN_BOX}px`,
                overflow: 'hidden',
            };
        }
        return {
            minHeight: panelBandApplied.value ? `${GCP_MAP_ROW_MIN_BOX}px` : '0',
            overflow: 'hidden',
        };
    });

    // 帯の配分の計算。収まるかどうかは帯の制限を外した自然高で判定するので、
    // 再計測のたびに配分が行き来しない
    const computePanelBandLayout = (input: {
        containerHeight: number;
        fixedHeight: number;
        topNatural: number;
        bottomNatural: number;
        topGroup: number;
        bottomGroup: number;
        sideByWidth: boolean;
    }): { top: number | null; bottom: number | null; frameHeight: number | null; escape: boolean } => {
        const { containerHeight: H, fixedHeight: T } = input;
        // 帯に使える高さ。下置きは枠と地図の行の最小高を、右置きは地図の行の最小高を先に確保する
        const pool = input.sideByWidth
            ? H - T - GCP_MAP_ROW_MIN_BOX
            : H - T - GCP_MAP_ROW_MIN_BOX - GCP_FRAME_MIN_HEIGHT - PANEL_SIDE_GAP;
        const naturalSum = input.topNatural + input.bottomNatural;
        if (naturalSum <= pool) {
            // 収まればそのまま使う。下置きの枠は余りを取り、45% と地図の最小高の上限に従う
            return {
                top: null,
                bottom: null,
                frameHeight: input.sideByWidth
                    ? null
                    : Math.max(
                        GCP_FRAME_MIN_HEIGHT,
                        Math.min(0.45 * H, H - T - naturalSum - GCP_MAP_ROW_MIN_BOX - PANEL_SIDE_GAP),
                    ),
                escape: false,
            };
        }
        // 超えたときだけ縮める。最低高は基準と「一度に見せる一組」の高い方（自然高を上限とする）
        const topMin = Math.min(input.topNatural, Math.max(GCP_BAND_BASE_TOP, Math.ceil(input.topGroup)));
        const bottomMin = Math.min(input.bottomNatural, Math.max(GCP_BAND_BASE_BOTTOM, Math.ceil(input.bottomGroup)));
        // 両帯の最低高を引いた残りから、まず上帯を目標まで、次に下帯を目標まで広げる
        const spreadTop = Math.max(0, pool - topMin - bottomMin);
        const top = Math.min(input.topNatural, Math.max(topMin, Math.min(GCP_BAND_TARGET_TOP, topMin + spreadTop)));
        const spreadBottom = Math.max(0, pool - top - bottomMin);
        const bottom = Math.min(
            input.bottomNatural,
            Math.max(bottomMin, Math.min(GCP_BAND_TARGET_BOTTOM, bottomMin + spreadBottom)),
        );
        const frameHeight = input.sideByWidth
            ? null
            : Math.max(
                GCP_FRAME_MIN_HEIGHT,
                Math.min(0.45 * H, H - T - top - bottom - GCP_MAP_ROW_MIN_BOX - PANEL_SIDE_GAP),
            );
        // 地図の最小高を残せなければ、最小寸法を保って容器内を縦に送る（通常倍率では起きない退避）
        const escape = !input.sideByWidth &&
            H - T - top - bottom - GCP_MAP_ROW_MIN_BOX - PANEL_SIDE_GAP < GCP_FRAME_MIN_HEIGHT;
        return { top, bottom, frameHeight, escape };
    };

    // 各帯で一度に見せる必要がある一組のうち最も高いものを、余白・境界線・行間込みで測る。
    // 列（col）のうち更に行（.row）を含むものは複数の組を持つので除外する
    const verticalChrome = (el: HTMLElement | null): number => {
        if (!el) return 0;
        const style = getComputedStyle(el);
        return (
            (Number.parseFloat(style.paddingTop) || 0) +
            (Number.parseFloat(style.paddingBottom) || 0) +
            (Number.parseFloat(style.borderTopWidth) || 0) +
            (Number.parseFloat(style.borderBottomWidth) || 0)
        );
    };
    const verticalMargins = (el: HTMLElement | null): number => {
        if (!el) return 0;
        const style = getComputedStyle(el);
        return (Number.parseFloat(style.marginTop) || 0) + (Number.parseFloat(style.marginBottom) || 0);
    };
    const gcpBandGroupHeight = (band: HTMLElement, isTop: boolean): number => {
        const cols = Array.from(band.querySelectorAll<HTMLElement>('.container-fluid .row > [class*="col-"]'))
            .filter((el) => el.querySelector(':scope > .row') === null);
        let max = 0;
        for (const col of cols) {
            const section = col.closest<HTMLElement>(isTop ? '.bg-white.border-bottom' : '.gcp-status-bar');
            max = Math.max(max, col.getBoundingClientRect().height + verticalChrome(section));
        }
        if (isTop) {
            const diagnostic = band.querySelector<HTMLElement>('.editor-diagnostic');
            if (diagnostic) {
                max = Math.max(max, diagnostic.getBoundingClientRect().height + verticalMargins(diagnostic));
            }
        } else {
            const details = band.querySelector<HTMLElement>('.map-supplement-list');
            const detailsChrome = verticalChrome(details);
            const itemsBox = band.querySelector<HTMLElement>('.map-supplement-list__items');
            const itemsChrome = itemsBox
                ? verticalMargins(itemsBox) + (Number.parseFloat(getComputedStyle(itemsBox).rowGap) || 0)
                : 0;
            const item = band.querySelector<HTMLElement>('.map-supplement-list__items > div');
            if (item) {
                max = Math.max(max, item.getBoundingClientRect().height + detailsChrome + itemsChrome);
            }
            const summary = band.querySelector<HTMLElement>('[data-testid="map-supplement-list-summary"]');
            if (summary) {
                max = Math.max(max, summary.getBoundingClientRect().height + detailsChrome);
            }
        }
        return max;
    };

    // 隠れた内容のある側の縁に、操作を覆わない送りの目印を出す
    const updateBandOverflowMarker = (band: HTMLElement) => {
        if (!band.classList.contains('mapedit-gcp-band--clamped')) {
            band.removeAttribute('data-overflow-top');
            band.removeAttribute('data-overflow-bottom');
            return;
        }
        const max = band.scrollHeight - band.clientHeight;
        band.setAttribute('data-overflow-top', band.scrollTop > 1 ? 'true' : 'false');
        band.setAttribute('data-overflow-bottom', max - band.scrollTop > 1 ? 'true' : 'false');
    };
    const onGcpBandScroll = (event: Event) => { updateBandOverflowMarker(event.target as HTMLElement); };

    // 更新した部分の最初の有効な操作・新しい診断・開いた一覧の先頭項目を、手で送る前に
    // 該当の帯内に見せる。焦点は奪わない。配分の適用が済んだ後に送る
    let pendingGcpBandReveal: Array<{ band: 'top' | 'bottom'; pick: (band: HTMLElement) => HTMLElement | null }> = [];
    const revealInGcpBand = (band: 'top' | 'bottom', pick: (band: HTMLElement) => HTMLElement | null) => {
        if (panelFrame.value === null || activeTab.value !== 'gcps') return;
        pendingGcpBandReveal.push({ band, pick });
        schedulePanelRemeasure();
    };
    const revealElementInsideBand = (band: HTMLElement, target: HTMLElement) => {
        const bandRect = band.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const viewTop = bandRect.top + band.clientTop;
        const viewBottom = viewTop + band.clientHeight;
        if (targetRect.top < viewTop) {
            band.scrollTop = Math.max(0, band.scrollTop - (viewTop - targetRect.top));
        } else if (targetRect.bottom > viewBottom) {
            const maxReveal = Math.max(0, targetRect.top - viewTop);
            const needed = targetRect.bottom - viewBottom;
            band.scrollTop += Math.min(needed, maxReveal);
        }
    };
    const flushGcpBandReveal = () => {
        const reveals = pendingGcpBandReveal.splice(0);
        for (const { band, pick } of reveals) {
            const clamped = band === 'top' ? panelBandTop.value : panelBandBottom.value;
            const el = band === 'top' ? gcpTopBandRef.value : gcpBottomBandRef.value;
            if (clamped !== null && el !== null) {
                const target = pick(el);
                if (target) revealElementInsideBand(el, target);
            }
        }
        // 新しい診断などを見せた時はそれを優先する。見せる物が無い測り直しでは、
        // 配分の付け直しで動いた焦点先を帯の中に戻す（焦点先を隠さない）
        if (reveals.length > 0) return;
        const focused = document.activeElement;
        for (const [clamped, el] of [[panelBandTop.value, gcpTopBandRef.value], [panelBandBottom.value, gcpBottomBandRef.value]] as const) {
            if (clamped !== null && el !== null && focused instanceof HTMLElement && el.contains(focused)) {
                revealElementInsideBand(el, focused);
            }
        }
    };

    const clearPanelBandLayout = () => {
        pendingGcpBandReveal = [];
        panelBandMeasuring.value = false;
        panelBandTop.value = null;
        panelBandBottom.value = null;
        panelStackFrame.value = null;
        panelBandEscape.value = false;
        panelBandApplied.value = false;
    };

    const applyPanelBandLayout = async () => {
        const body = mapEditBodyRef.value;
        const top = gcpTopBandRef.value;
        const bottom = gcpBottomBandRef.value;
        // 対応点タブで枠が開いている間だけ配分する。それ以外は制限・退避・枠の高さを戻す
        if (body === null || top === null || bottom === null ||
            panelFrame.value === null || activeTab.value !== 'gcps') {
            clearPanelBandLayout();
            return;
        }
        const main = body.querySelector<HTMLElement>(':scope > .mapedit-body__main');
        const contentViewport = main?.querySelector<HTMLElement>(':scope > .mapedit-body__content') ?? null;
        if (main === null || contentViewport === null) {
            clearPanelBandLayout();
            return;
        }
        // 測定の間だけ帯の制限を外して自然高を測る（一覧は元の内部スクロールのまま）
        panelBandMeasuring.value = true;
        panelBandTop.value = null;
        panelBandBottom.value = null;
        try {
            await nextTick();
            if (panelFrame.value === null || activeTab.value !== 'gcps') {
                clearPanelBandLayout();
                return;
            }
            const measureOnce = (minTopGroup = 0, minBottomGroup = 0) => {
                const H = body.clientHeight;
                const T = Math.max(0, main.clientHeight - contentViewport.clientHeight);
                const topNatural = top.offsetHeight;
                const bottomNatural = bottom.offsetHeight;
                const topGroup = Math.max(minTopGroup, gcpBandGroupHeight(top, true));
                const bottomGroup = Math.max(minBottomGroup, gcpBandGroupHeight(bottom, false));
                const layout = computePanelBandLayout({
                    containerHeight: H,
                    fixedHeight: T,
                    topNatural,
                    bottomNatural,
                    topGroup,
                    bottomGroup,
                    sideByWidth: panelSideByWidth.value,
                });
                return { layout, topGroup, bottomGroup };
            };
            let { layout, topGroup, bottomGroup } = measureOnce();
            if (layout.escape !== panelBandEscape.value) {
                // 退避切替で縦スクロールバーが出入りすると横幅と折返し高が変わるため、切替後の幅で測り直す
                panelBandEscape.value = layout.escape;
                await nextTick();
                if (panelFrame.value === null || activeTab.value !== 'gcps') {
                    clearPanelBandLayout();
                    return;
                }
                ({ layout, topGroup, bottomGroup } = measureOnce(topGroup, bottomGroup));
            }
            panelBandMeasuring.value = false;
            panelBandTop.value = layout.top;
            panelBandBottom.value = layout.bottom;
            panelStackFrame.value = layout.frameHeight;
            panelBandEscape.value = layout.escape;
            panelBandApplied.value = true;
            await nextTick();
            if (panelFrame.value === null || activeTab.value !== 'gcps') {
                clearPanelBandLayout();
                return;
            }
            // 帯内スクロールバーの出現で文字が折り返した時は、折返し後の高さで配分を補正する
            const clampedTopGroup = layout.top !== null ? gcpBandGroupHeight(top, true) : 0;
            const clampedBottomGroup = layout.bottom !== null ? gcpBandGroupHeight(bottom, false) : 0;
            if (
                (layout.top !== null && Math.ceil(clampedTopGroup) > layout.top) ||
                (layout.bottom !== null && Math.ceil(clampedBottomGroup) > layout.bottom)
            ) {
                panelBandMeasuring.value = true;
                panelBandTop.value = null;
                panelBandBottom.value = null;
                await nextTick();
                if (panelFrame.value === null || activeTab.value !== 'gcps') {
                    clearPanelBandLayout();
                    return;
                }
                const adjusted = measureOnce(
                    Math.max(topGroup, clampedTopGroup),
                    Math.max(bottomGroup, clampedBottomGroup),
                ).layout;
                panelBandMeasuring.value = false;
                panelBandTop.value = adjusted.top;
                panelBandBottom.value = adjusted.bottom;
                panelStackFrame.value = adjusted.frameHeight;
                panelBandEscape.value = adjusted.escape;
                panelBandApplied.value = true;
                await nextTick();
                if (panelFrame.value === null || activeTab.value !== 'gcps') {
                    clearPanelBandLayout();
                    return;
                }
            }
            flushGcpBandReveal();
            updateBandOverflowMarker(top);
            updateBandOverflowMarker(bottom);
        } finally {
            panelBandMeasuring.value = false;
        }
    };
    // 対応点タブで枠が開いている間だけ、帯の配分を測って適用し、両側の地図を再計測する
    const remeasureWithPanelBands = () => {
        void applyPanelBandLayout().finally(() => {
            if (panelFrame.value === null || activeTab.value !== 'gcps') return;
            void nextTick(() => {
                if (panelFrame.value === null || activeTab.value !== 'gcps') return;
                rt.illstMap?.updateSize?.();
                rt.mercMap?.updateSize?.();
            });
        });
    };

    // 補完点の一覧を開閉したら帯を再計測し、開いた時は先頭の説明が見える所まで下帯を送る
    const onSupplementListToggle = (event: Event) => {
        if (panelFrame.value === null || activeTab.value !== 'gcps') return;
        const details = event.target as HTMLDetailsElement;
        if (details.open) {
            revealInGcpBand('bottom', (band) => band.querySelector<HTMLElement>('[data-testid="map-supplement-info"]'));
        } else {
            schedulePanelRemeasure();
        }
    };
    // UI の言語が変わると帯の中身の高さが変わる。枠が開いている間だけ受け取る
    let panelLanguageHandler: (() => void) | null = null;
    watch(
        () => panelFrame.value !== null,
        (open, wasOpen) => {
            if (open && !wasOpen && panelLanguageHandler === null) {
                panelLanguageHandler = () => { schedulePanelRemeasure(); };
                i18next.on('languageChanged', panelLanguageHandler);
            } else if (!open && wasOpen && panelLanguageHandler !== null) {
                i18next.off('languageChanged', panelLanguageHandler);
                panelLanguageHandler = null;
            }
        },
    );
    onBeforeUnmount(() => {
        panelResizeObserver?.disconnect();
        panelResizeObserver = null;
        if (panelLanguageHandler !== null) {
            i18next.off('languageChanged', panelLanguageHandler);
            panelLanguageHandler = null;
        }
    });

    return {
        mapEditBodyRef, panelSideByWidth, gcpTopBandRef, gcpBottomBandRef,
        panelBandTop, panelBandBottom, panelStackFrame, panelBandEscape, panelBandMeasuring, gcpMapsRowStyle,
        onGcpBandScroll, onSupplementListToggle, clearPanelBandLayout, revealInGcpBand, schedulePanelRemeasure,
    };
}

export interface PanelBandWatchDeps {
    panelFrame: Ref<unknown>; activeTab: Ref<string>; mappingUIRow: Ref<string>; crsDiagnosticItems: Ref<Array<{ key: string }>>;
    errorStatus: Ref<unknown>; gcpErrorStatusMessage: Ref<unknown>; clearPanelBandLayout: () => void; schedulePanelRemeasure: () => void;
    revealInGcpBand: (band: 'top' | 'bottom', pick: (band: HTMLElement) => HTMLElement | null) => void;
}

export function watchPanelBandLayout({
    panelFrame, activeTab, mappingUIRow, crsDiagnosticItems, errorStatus, gcpErrorStatusMessage,
    clearPanelBandLayout, revealInGcpBand, schedulePanelRemeasure,
}: PanelBandWatchDeps) {

    // 診断の署名（診断は件数が同じままで中身が入れ替わる。例: 採用の知らせが消えて
    // GCP 変更の案内に変わる。中身が変われば配分も見せる処理も要る）
    const crsDiagnosticSignature = () => crsDiagnosticItems.value.map((item) => item.key).join('|');
    // 枠が開いている間だけ、タブ・副機能・診断・下帯エラー表示の変化で配分を計算し直す
    // （crsDiagnosticItems / gcpErrorStatusMessage は上で定義済み。Vue 3.5 は watch 作成時に
    // すぐ源を評価するため、この位置にまとめる）
    watch(
        () => [
            panelFrame.value !== null,
            activeTab.value,
            mappingUIRow.value,
            crsDiagnosticSignature(),
            errorStatus.value,
            gcpErrorStatusMessage.value,
        ] as const,
        ([open, tab, row, sig, errStatus, errMsg], [, prevTab, prevRow, prevSig, prevErrStatus, prevErrMsg]) => {
            if (!open) return;
            if (tab !== 'gcps') {
                clearPanelBandLayout();
                return;
            }
            if (prevTab === 'gcps') {
                if (row !== prevRow) {
                    revealInGcpBand('top', (band) => {
                        const control = band.querySelector<HTMLElement>('.col-md-10 select, .col-md-10 button, .col-md-10 input');
                        return control?.closest<HTMLElement>('[class*="col-"]') ?? control;
                    });
                }
                if (sig !== prevSig && sig !== '') {
                    revealInGcpBand('top', (band) => band.querySelector<HTMLElement>('[data-testid="map-crs-diagnostics"]'));
                }
                if ((errStatus !== prevErrStatus || errMsg !== prevErrMsg) && (errMsg !== null || errStatus === 'strict_error')) {
                    revealInGcpBand('bottom', (band) => {
                        const actions = band.querySelector<HTMLElement>('[data-testid="gcp-status-bar"] .gcp-error-actions');
                        if (actions && actions.getBoundingClientRect().height <= band.clientHeight) {
                            return actions;
                        }
                        return band.querySelector<HTMLElement>('[data-testid="gcp-status-bar"] .editor-diagnostic')
                            ?? band.querySelector<HTMLElement>('[data-testid="gcp-status-bar"] .gcp-error-actions > button')
                            ?? actions;
                    });
                }
            }
            schedulePanelRemeasure();
        },
        { flush: 'post' },
    );
}
