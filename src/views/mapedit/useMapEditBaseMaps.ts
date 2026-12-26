import { computed, ref, watch, type Ref } from 'vue';
import type { TFunction } from 'i18next';
import noImage from '../../assets/img/no_image.png';
import osmThumb from '../../assets/img/osm.png';
import gsiThumb from '../../assets/img/gsi.png';
import gsiOrthoThumb from '../../assets/img/gsi_ortho.png';
import { envelopeToBbox, resolveBaseMapSelectorText } from '../../utils/appSourceModel';
import { expandBboxByRatio } from '../../utils/geoEstimate';
import { isProviderBaseMapData, isGoogleEditorBasemap, baseMapProviderKindOf, googleTileLocaleOf, resolveBaseMapLayerMetadata, toBaseMapLayerData } from '../../utils/baseMapEditorDocument';
import { resolveSourceThumbnail } from '../../utils/sourceThumbnail';
import type { SelectorSpatialContextView, ResourceListItemViewModel } from '../../components/resource-list/resourceListTypes';
import { createBaseMapVisibilityListAdapter } from '../../views/resource-adapters/baseMapVisibilityListAdapter';
import type { BaseMapVisibilityItem } from '../../../electron/services/SqliteDataService';
// @ts-ignore
import { mapSourceFactory } from '@maplat/core/src/source_ex';
import { escapeHtmlText, textAttributions } from '../../utils/mapOverlayTools';
import GoogleSource from 'ol/source/Google';
import { localizeTitle } from '../../utils/langResource';
import { Tile, Group } from 'ol/layer';
import type { useGcpAutoRange } from '../../composables/useGcpAutoRange';
import type { LangCode } from '../../utils/editorLanguages';
import type { MapEditRuntime } from './mapRuntime';

export interface MapEditBaseMapsDeps {
    rt: MapEditRuntime; t: TFunction; mapData: Ref<any>; mapUid: Ref<string | undefined>; mapID: Ref<string>; currentLang: Ref<LangCode>;
    baseMapList: Ref<any[]>; currentBaseMapID: Ref<string>; gcpAutoRange: ReturnType<typeof useGcpAutoRange>;
    getBaseMapLayerCollection: (group?: any) => any; alignPhase: Ref<'P0' | 'P1' | 'P2'>; alignTargetMapID: Ref<string | null>;
    loadBaseMapShifts: () => Promise<void>; applyBaseMapShifts: (group?: any) => void;
}

export function useMapEditBaseMaps({
    rt, t, mapData, mapUid, mapID, currentLang, baseMapList, currentBaseMapID, gcpAutoRange,
    getBaseMapLayerCollection, alignPhase, alignTargetMapID, loadBaseMapShifts, applyBaseMapShifts,
}: MapEditBaseMapsDeps) {
    const baseMapVisibilityList = ref<BaseMapVisibilityItem[]>([]);
    const baseMapVisibilityLoading = ref(false);
    const baseMapVisibilityError = ref('');
    // google-editor-basemap: 編集用ベースマップに google を出すための 4 つの状態。
    // - editorGoogleKey: エディタで使える Google Maps API キー（未解決は null）
    // - editorGoogleKeyResolved: 「まだ読んでいない」と「読んだがキーが無い」を区別する
    // - rawBaseMapVisibility: フィルタ前の IPC 生返却。キー未設定で隠した google の存在を注記に使う
    // - googleBaseMapFailure: Google 源の読込失敗の文言（空なら非表示）
    const editorGoogleKey = ref<string | null>(null);
    const editorGoogleKeyResolved = ref(false);
    const rawBaseMapVisibility = ref<BaseMapVisibilityItem[]>([]);
    const googleBaseMapFailure = ref('');
    // ベースマップ表示選択の検索/絞り込み(文字列・GCP範囲・地域指定)
    const baseMapSearchText = ref('');
    const baseMapFilterRegion = ref<[number, number][] | null>(null);
    const showBaseMapRegionModal = ref(false);

    // builtin ベースマップアイコン（OSM/GSI/GSI_ORTHO）の同梱リソース。
    // IPC が basemap_icons/ を resolveBaseMapListImage で解決済みだが、
    // 同梱リソースは vite import で確実にロードできるためフォールバックとして併用（AppEdit.vue:136-140 と同形式）
    const builtinThumbnails: Record<string, string> = {
        osm: osmThumb,
        gsi: gsiThumb,
        gsi_ortho: gsiOrthoThumb,
    };

    // selector の spatial context。EnvelopeEditorModal で設定した baseMapFilterRegion を使う。
    // 無ければ GCP auto range を fallback（現状の filteredBaseMapVisibilityList と同一方針）。
    // adapter の bbox 絞り込みに使う。UI は ResourceRangeFilterButton へ一本化（spatial-toggle は #range-filter slot で排他）。
    const baseMapSpatialContext = computed<SelectorSpatialContextView>(() => {
        const manual = envelopeToBbox(baseMapFilterRegion.value);
        if (manual) {
            return { bbox: manual, enabled: true };
        }
        const auto = gcpAutoRange.bbox.value;
        const expanded = auto ? expandBboxByRatio(auto, 0.05) : null;
        return {
            bbox: expanded,
            enabled: !!expanded,
        };
    });
    // stable インスタンス（computed で再生成しない）。source() が reactive に最新を返すため、
    // ResourceSelectorList の spatialContext / query watch で再 load される。
    // 楽観更新で baseMapVisibilityList の item.enabled を in-place 更新するため、
    // adapter の source() は常に最新の reactivity を返す（remount なし）。
    const baseMapVisibilityListAdapter = createBaseMapVisibilityListAdapter({
        source: () => baseMapVisibilityList.value,
        hasDraft: () => false,
        activeLang: () => mapData.value.lang || 'ja',
    });

    // 右ペイン（選択済み）= enabled なベースマップ一覧
    const enabledBaseMaps = computed(() => baseMapVisibilityList.value.filter((item) => item.enabled));

    // 右ペインの thumbnail。IPC が resolveBaseMapListImage で thumbnailUrl を付与済み。
    // builtin の同梱リソースは builtinThumbnails で確実に解決（AppEdit.vue:1042-1044 と同形式）
    function baseMapThumbnail(item: BaseMapVisibilityItem): string {
        return builtinThumbnails[item.mapID] || item.thumbnailUrl || noImage;
    }

    // 右ペインの title。resolveBaseMapSelectorText で表示用タイトルを解決（AppEdit.vue:1035-1040 と同形式）
    function baseMapTitleForSelected(item: BaseMapVisibilityItem): string {
        return resolveBaseMapSelectorText(
            { mapID: item.mapID, ...(item.data || {}) },
            mapData.value.lang || 'ja',
        );
    }

    // 楽観更新。旧 setBaseMapVisible と同型（in-place で item.enabled を更新、scroll 保持）。
    // :key remount・baseMapReloadNonce は廃止。エラー時のみ loadBaseMapVisibility() で再取得。
    async function setBaseMapEnabled(item: BaseMapVisibilityItem, enabled: boolean): Promise<void> {
        if (item.locked || !baseMapVisibilityMapRef()) return;
        item.enabled = enabled;  // 楽観更新（reactivity で行が即時に added/disabled 切替。scroll 不変）
        try {
            await (window as any).mapedit.setBaseMapVisibilityForMapID(baseMapVisibilityMapRef(), item.uid, enabled);
            await refreshBaseMapLayers();
        } catch (e: any) {
            item.enabled = !enabled;  // ロールバック
            baseMapVisibilityError.value = e?.message || String(e);
            await loadBaseMapVisibility();  // エラー時のみ再取得で整合
        }
    }

    // baseMapVisibilityList が IPC で読み込まれたら ResourceSelectorList を再 load させる。
    // :key remount は廃止。代わりに ref から ResourceSelectorList.reload() を直接呼ぶ（scroll 保持）。
    // ※ 楽観更新中（item.enabled 変更のみ）は配列参照が不変のため watch は発火せず、in-place で更新される。
    //   初回 IPC 読込完了時のみ配列参照が差し替わり watch が発火。
    const baseMapSelectorListRef = ref<{ reload: () => Promise<void> } | null>(null);
    watch(() => baseMapVisibilityList.value, () => {
        // 初回ロード完了時に ResourceSelectorList.reload() を呼んで items を更新（scroll 保持）
        void baseMapSelectorListRef.value?.reload();
    }, { deep: false });

    // ResourceMasterRow variant="selector" へ渡す ViewModel へ変換。
    // adapter.toViewModel と同一ロジックだが、template 内で直接呼ぶため host 側にも用意。
    // provider 種別は loadBaseMapVisibility の単一投入点で除外済みのため、
    // ここでの個別 disabled 制御は持たない
    function asResourceListRowFromVisibility(item: BaseMapVisibilityItem): ResourceListItemViewModel {
        return baseMapVisibilityListAdapter.toViewModel(item, mapData.value.lang || 'ja');
    }

    // 範囲コントロールの状態。manual 設定時 'manual' / GCP auto 存在時 'auto' / それ以外 'none'
    const baseMapRangeState = computed<"none" | "auto" | "manual">(() => {
        if (baseMapFilterRegion.value) return "manual";
        if (gcpAutoRange.bbox.value) return "auto";
        return "none";
    });

    // auto 状態の有効範囲を地域指定モーダルにガイド表示するための bbox（+5% buffer 済み）
    const baseMapRegionFallbackBbox = computed(() => {
        const raw = gcpAutoRange.bbox.value;
        return raw ? expandBboxByRatio(raw, 0.05) : null;
    });

    const getVisibleBaseMapID = (): string | null => {
        if (!rt.mercMap) return null;
        const rootLayer = rt.mercMap.getLayers().item(0);
        const layers = rootLayer?.get?.('layers') || rootLayer?.getLayers?.();
        if (!layers?.getArray) return null;
        const visibleLayer = layers.getArray().find((layer: any) => layer.getVisible?.());
        return visibleLayer?.get?.('mapID') || null;
    };

    // 表示設定APIの地図参照 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): 保存済みならuid、未保存はslug(暫定キー。
    // 初回保存時にmain側がuidキーへ引き継ぐ)
    const baseMapVisibilityMapRef = (): string => mapUid.value || mapID.value;

    // google-editor-basemap: エディタ用 Google Maps API キーの解決。
    // 地図管理はアプリに属さないため、main の resolvePreviewKey の 3 段から「アプリ単位」を除いた
    // 2 段（editorGoogleApiKey → defaultPublishGoogleApiKey）で解決する。空文字・空白のみは未設定
    // とみなす（electron/services/providerKeyResolution.ts:36-38 の asNonEmpty と同じ規則）。
    // キーの値はログへ出さない
    const asNonEmptyKey = (value: unknown): string | null =>
        typeof value === 'string' && value.trim() ? value.trim() : null;

    const loadEditorGoogleKey = async () => {
        const settings = (window as any).settings;
        if (!settings?.get) {
            editorGoogleKey.value = null;
            editorGoogleKeyResolved.value = true;
            return;
        }
        try {
            editorGoogleKey.value = asNonEmptyKey(await settings.get('editorGoogleApiKey'))
                ?? asNonEmptyKey(await settings.get('defaultPublishGoogleApiKey'));
        } catch {
            // 例外の中身にキーは載らない（IPC 失敗）が、念のためオブジェクトは出さない
            console.error('[loadEditorGoogleKey] Failed to resolve the editor Google API key');
            editorGoogleKey.value = null;
        } finally {
            editorGoogleKeyResolved.value = true;
        }
    };

    // キー未設定で選択肢から隠している google があるか（理由の注記を出す条件）
    const googleHiddenByMissingKey = computed(() =>
        !editorGoogleKey.value
        && rawBaseMapVisibility.value.some((item) => baseMapProviderKindOf(item?.data) === 'google'));

    const loadBaseMapVisibility = async () => {
        if (!baseMapVisibilityMapRef() || !(window as any).mapedit?.getBaseMapVisibilityOfMapID) return;
        // 入場時に未解決なら先に読む。タブ切替では呼び出し側が読み直す
        if (!editorGoogleKeyResolved.value) await loadEditorGoogleKey();
        baseMapVisibilityLoading.value = true;
        baseMapVisibilityError.value = '';
        try {
            const list = await (window as any).mapedit.getBaseMapVisibilityOfMapID(baseMapVisibilityMapRef());
            // provider 種別（google/mapbox/maplibre）はエディタ背景に使えないため
            // 単一投入点で除外する（人間判断 2026-08-05「選択肢に非表示」）。
            // 左右両ペイン（adapter / enabledBaseMaps）と背景レイヤ生成（enabledBaseMapData）の
            // 3消費者すべてにここで効かせる。adapter 側には置かない（二重適用防止）
            //
            // google-editor-basemap（人間依頼 2026-10-21）: 上の人間判断の前提（エディタ背景に使えない）が
            // Google については解消したため、規則を「mapbox/maplibre は除外のまま・google はキーが
            // 解決できるときだけ通す」へ改める。除外を 1 か所に閉じる形は変えない
            const raw = Array.isArray(list) ? list : [];
            rawBaseMapVisibility.value = raw;
            baseMapVisibilityList.value = raw
                .filter((item: BaseMapVisibilityItem) =>
                    // 旧い保存形（kind が無く maptype が google_*）は
                    // isProviderBaseMapData に当たらないので、google は provider の判定と別に、キーの条件だけで通す
                    (!isProviderBaseMapData(item?.data) && baseMapProviderKindOf(item?.data) !== 'google')
                    || isGoogleEditorBasemap(item?.data, !!editorGoogleKey.value));
        } catch (e: any) {
            console.error('[loadBaseMapVisibility] Failed:', e);
            baseMapVisibilityError.value = e?.message || String(e);
        } finally {
            baseMapVisibilityLoading.value = false;
        }
    };

    // 実行時専用の url_ は item レベルに来るため、data だけを取り出すと落ちる。
    // 載せ替えは共通ヘルパー（PoiEditMap.vue と同一実装）に寄せる。
    const enabledBaseMapData = () => baseMapVisibilityList.value
        .filter((item) => item.enabled)
        .map(toBaseMapLayerData);

    // ベースマップ切替候補の制御は title 退避 + renderPanel() の単一機構に寄せる。
    // ol-layerswitcher の renderLayers_ は if (l.get('title')) で偽値タイトルの層をスキップする
    // （dist/ol-layerswitcher.js:503 実測）∴ title を空にすればラジオごと消える。
    // disabled クラスは見た目にすぎず input を無効化しない（案 γ の却下理由）
    const baseMapTitleStash: Record<string, string> = {};
    const setSwitchableBaseMaps = (allowed: 'all' | 'none' | { exclude: string }) => {
        const layers = getBaseMapLayerCollection();
        if (!layers) return;
        layers.getArray().forEach((layer: any) => {
            const mapID = layer.get?.('mapID');
            if (!mapID) return;
            const deny = allowed === 'none' || (typeof allowed === 'object' && allowed.exclude === mapID);
            if (deny) {
                const title = layer.get('title');
                if (title) baseMapTitleStash[mapID] = title;
                layer.set('title', '');
            } else if (baseMapTitleStash[mapID] !== undefined) {
                layer.set('title', baseMapTitleStash[mapID]);
                delete baseMapTitleStash[mapID];
            }
        });
        rt.baseMapSwitcher?.control.renderPanel();
    };

    // 帰属表示とベースマップの名前を、地図の著作権表示の欄の書き換えと言語の切り替えに追随させる。
    // OL の帰属表示と ol-layerswitcher のレイヤ名は innerHTML で描かれる。帰属表示は Core の
    // 許可表で安全な HTML にし、ベースマップ名は escape して文字で出す。
    const illstAttributions = (): string[] =>
        textAttributions(localizeTitle(mapData.value.attr, currentLang.value));

    const applyIllstAttribution = () => {
        rt.illstSource?.setAttributions?.(illstAttributions());
    };

    const applyBaseMapTexts = () => {
        const layers = getBaseMapLayerCollection();
        if (!layers) return;
        layers.getArray().forEach((layer: any) => {
            const mapID = layer.get?.('mapID');
            if (!mapID) return;
            const tms = baseMapList.value.find((x: any) => x.mapID === mapID);
            if (!tms) return;
            const meta = resolveBaseMapLayerMetadata(tms, currentLang.value);
            const source = layer.getSource?.();
            if (source && !(source instanceof GoogleSource)) {
                source.setAttributions?.(textAttributions(meta.attr));
            }
            const title = escapeHtmlText(meta.title);
            // 切り替えを止めている間（title 退避中）は退避先を書き換え、ラジオを出さないままにする
            if (baseMapTitleStash[mapID] !== undefined) baseMapTitleStash[mapID] = title;
            else layer.set('title', title);
        });
        rt.baseMapSwitcher?.control.renderPanel();
        rt.baseMapSwitcher?.refreshLabel();
    };

    watch(() => [mapData.value.attr, currentLang.value], applyIllstAttribution, { deep: true });
    watch(currentLang, applyBaseMapTexts);

    // 現在の相に応じた切替候補（P0=全許可 / P1=全禁止 / P2=対象以外許可）。
    // setupBaseMaps 末尾からも呼び直す（P1/P2 中の再構築で
    // title 退避が失われ切替禁止が解けるのを防ぐ。C-4 と同型の結線）
    const applySwitchableBaseMapsForPhase = () => {
        setSwitchableBaseMaps(
            alignPhase.value === 'P0' ? 'all'
            : alignPhase.value === 'P1' ? 'none'
            : { exclude: alignTargetMapID.value || '' });
    };

    const refreshBaseMapLayers = async () => {
        baseMapList.value = enabledBaseMapData();
        await setupBaseMaps();
    };

    // google-editor-basemap（設計レビュー 2026-10-21 指示2）: ol/source/Google は constructor から
    // createSession_() を await せずに開始し、失敗を setState('error') で非同期に扱う
    // （node_modules/ol/source/Google.js:244-252）。∴ createSession_ 内の fetch が reject すると
    // 誰も受け取らず未処理 reject になる（オフライン時にプロセスを汚す）。fetchSessionToken を
    // 差し替えて reject を「ok:false の応答」へ変換し、ol の既存の失敗経路（state='error' /
    // error_）へ載せる。これでオフラインでも下の change 購読から注記が出る
    const fetchGoogleSessionTokenSafely = async (url: string, config: RequestInit): Promise<Response> => {
        try {
            return await fetch(url, config);
        } catch {
            // ネットワーク断の内訳は出さない（URL を含み得る）。文言は注記側の i18n が担う
            return {
                ok: false,
                json: async () => ({ error: { message: '' } }),
            } as unknown as Response;
        }
    };

    // 失敗文言からキーと URL を伏せる（指示2）。Google の API 応答本文にはキーの値は
    // 載らないが、fetch の失敗メッセージには URL が載り得るため機械的に落とす
    const sanitizeGoogleError = (value: unknown): string =>
        String((value as any)?.message ?? value ?? '')
            .replace(/https?:\/\/\S+/gi, ' ')
            .replace(/\bkey=[^\s&]+/gi, 'key=***')
            .replace(/\s+/g, ' ')
            .trim();

    // Google 源の失敗を購読する。change で state が error になったときだけ注記を出す
    // （getError() の文言は出してよいが、キーと URL は sanitizeGoogleError で伏せる）
    const watchGoogleSourceState = (source: any, mapID: string) => {
        const onStateChange = () => {
            if (source?.getState?.() !== 'error') return;
            const detail = sanitizeGoogleError(source.getError?.());
            // コンソールにもキー・URL を出さない
            console.warn(`[setupBaseMaps] Google base map failed: ${mapID}${detail ? ` (${detail})` : ''}`);
            googleBaseMapFailure.value = `${t('mapedit.base_map_google_failed')}${detail ? ` ${detail}` : ''}`;
        };
        source?.on?.('change', onStateChange);
        onStateChange();  // 構築直後に既に error のとき（同期失敗）も拾う
    };

    const setupBaseMaps = async () => {
        if (!rt.mercMap) return;

        const existingVisibleBaseMapID = getVisibleBaseMapID();
        if (existingVisibleBaseMapID) currentBaseMapID.value = existingVisibleBaseMapID;

        if (baseMapVisibilityList.value.length === 0 && baseMapVisibilityMapRef()) {
            await loadBaseMapVisibility();
            await loadBaseMapShifts();  // 入場時に編集環境ストアから保持値を読み込む（visibility と並置）
        }

        if (baseMapVisibilityList.value.length > 0) {
            baseMapList.value = enabledBaseMapData();
        }

        if (!baseMapList.value.some((tms) => tms.mapID === currentBaseMapID.value)) {
            currentBaseMapID.value = baseMapList.value[0]?.mapID || 'osm';
        }

        // baseMapList が空の場合に取得する
        if (baseMapList.value.length === 0) {

            // 1. IPCを通じてTMSリストを取得（settings/tmsList.json と settings/tmsList.[mapID].json を参照）
            if ((window as any).mapedit && (window as any).mapedit.getTmsListOfMapID && baseMapVisibilityMapRef()) {
                try {
                    // @ts-ignore
                    const list = await (window as any).mapedit.getTmsListOfMapID(baseMapVisibilityMapRef());
                    if (list && list.length > 0) {
                        baseMapList.value = list;
                    }
                } catch (e) {
                    console.error("Failed to fetch base map list via legacy API:", e);
                }
            }
        
            // 2. 常時表示ベースマップへフォールバック（PoiEditMap setupBaseMaps の1段目と同一実装。
            //    旧2段目の dev 専用 fetch（ルート直下の一覧 JSON・file:// 配布物で常に死ぬ）は撤去
            //    （決着: mapID 無し時の出るべきものは always 一覧＝osm/gsi/gsi_ortho。
            //    恒久指示『同一扱いの処理は共通実装へ徹底』に従い preload API baseMaps.list() を共有）
            if (baseMapList.value.length === 0) {
                try {
                    const list = await window.baseMaps.list();
                    baseMapList.value = list
                        .filter((item) => item.alwaysVisible)
                        .map(toBaseMapLayerData);
                } catch (e) {
                    console.error("[setupBaseMaps] Failed to fetch always-visible base maps via IPC:", e);
                }
            }
        
            // 3. 最終フォールバック: デフォルトベースマップ
            if (baseMapList.value.length === 0) {
                baseMapList.value = [
                    { mapID: 'osm', title: 'OpenStreetMap', maxZoom: 18 },
                    { mapID: 'gsi', title: 'GSI Maps', maxZoom: 18 },
                    { mapID: 'gsi_ortho', title: 'GSI Ortho', maxZoom: 18 }
                ];
            }
        }

        // google-editor-basemap: レイヤを作り直すので前回の失敗表示は捨てる（新しい源の失敗で再び立つ）
        googleBaseMapFailure.value = '';

        const layers = await Promise.all([...baseMapList.value].reverse().map(async (tms) => {
            let source;
            const localizedMeta = resolveBaseMapLayerMetadata(tms, currentLang.value);
            try {
                if (['osm', 'gsi', 'gsi_ortho'].includes(tms.mapID)) {
                    source = await mapSourceFactory(tms.mapID, {});
                } else if (isGoogleEditorBasemap(tms, !!editorGoogleKey.value)) {
                    // google-editor-basemap: Google はタイル URL を持たない。
                    // maptype（google_*）とキーを渡し、ol/source/Google に createSession を開始させる。
                    // url を渡すと baseUrl が汚染され createSession が別ホストへ出る（source_ex.ts:110-116）。
                    // thumbnail も渡さない（Google 源は相対 thumbnail 補完の対象外）
                    const googleLocale = googleTileLocaleOf(currentLang.value);
                    source = await mapSourceFactory({
                        mapID: tms.mapID || 'custom',
                        maptype: tms.maptype || 'google_roadmap',
                        key: editorGoogleKey.value,
                        // attr は渡さない（Google の地図の帰属表記は Google が返す表示を使う。
                        // 以前の版で入れた値がマスタに残っていても使わない）
                        // Google タイルの上限（ol/source/Google.js:12 maxZoom=22）
                        maxZoom: 22,
                        minZoom: 0,
                        // MINOR(c): ol の既定（en-US/US）ではなく今の表示言語を渡す
                        language: googleLocale.language,
                        ...(googleLocale.region ? { region: googleLocale.region } : {}),
                        // 未処理 reject を作らないための差し替え（下の定義）
                        fetchSessionToken: fetchGoogleSessionTokenSafely,
                    }, {});
                    watchGoogleSourceState(source, tms.mapID);
                } else {
                     source = await mapSourceFactory({
                         mapID: tms.mapID || 'custom',
                         // merc は url が空で保存される。実行時専用の url_ があればそれを使う
                         // （空だと MaplatCore が tiles/{mapID}/…jpg を誤補完して 404 になる）
                         url: tms.url_ || tms.url,
                         attr: localizedMeta.attr,
                         maptype: 'base',
                         maxZoom: tms.maxZoom || 18,
                         minZoom: tms.minZoom || 0,
                         // thumbnail 未指定だと mixin の相対仮置き fetch が発火するため注入。
                         // osm/gsi/gsi_ortho 経由（上の分岐）は source_ex 側で thumbnail 同梱のため不要
                         thumbnail: await resolveSourceThumbnail(tms.mapID)
                     }, {});
                }
            } catch (e) {
                console.error(`Failed to create source for ${tms.mapID}:`, e);
                return null;
            }

            if (!source) return null;

            // ui-map-overlay-proposal §5-8: 帰属をソースに載せないと OL の帰属表示が空になり、コントロールごと消える。
            // 旧実装の source.setAttributions(attr) は「mapSourceFactory 側で通常処理される」と
            // 注記して消されていたが、@maplat/core は attr を metadata として持つだけで
            // ol/source の attributions には載せない（source_ex.ts / source/mixin.ts を確認）。
            // 帰属表示は innerHTML で描かれるので Core の許可表でサニタイズして渡す。
            // Google の源には載せない: ol/source/Google は session の後に帰属（利用条件で必須）を
            // 自分で設定するため、ここで上書きするとそれが消え得る
            if (!(source instanceof GoogleSource)) {
                source.setAttributions?.(textAttributions(localizedMeta.attr));
            }

            const tileLayer = new Tile({
                source: source,
                properties: {
                    // ol-layerswitcher はレイヤ名を innerHTML で描くので escape して渡す
                    title: escapeHtmlText(localizedMeta.title),
                    mapID: tms.mapID,
                    type: 'base'
                },
                visible: tms.mapID === (currentBaseMapID.value || 'osm')
            });
            // LayerSwitcher による切替を currentBaseMapID へ追随させる。
            // これは currentBaseMapID の意味を「setupBaseMaps 時点の値」から「現在値」へ変える是正であり、
            // 既存の読み手 2 箇所（再構築時のフォールバック判定・初期 visible 判定）にも現在値のほうが正しい
            tileLayer.on('change:visible', () => {
                if (tileLayer.getVisible()) currentBaseMapID.value = tileLayer.get('mapID');
            });
            return tileLayer;
        }));

        // 源を作るのを待つ間に画面を離れると、地図はもう無い（取り込みの直後に一覧へ戻るなど）
        if (rt.unmounted || !rt.mercMap) return;

        const validLayers = layers.filter(l => l !== null);

        const layerGroup = new Group({
            properties: {
                title: escapeHtmlText(t('mapedit.control_basemap') || 'Base Maps'),
            },
            layers: validLayers
        });

        // シフトの実効値を setAt より前に載せる（設計レビューで決めた形は
        // 「代入した後で setAt する」。差し替え初回の renderFrame が
        // 既に値の載ったソースを読むため、この経路は refresh() の revision 機構に依存しない。
        // レビュアー実測ではどちらの順でも同一同期ブロック内で renderFrame は挟まらないが、
        // 依存を消せる側へ寄せた）
        applyBaseMapShifts(layerGroup);

        const mapLayers = rt.mercMap.getLayers();
        // インデックス0（デフォルトベースレイヤー）をグループに置き換え
        mapLayers.setAt(0, layerGroup);

        // レイヤ再構築は title を新たに載せ直す ∴ P1/P2 中に
        // 再構築が起きると切替禁止が解ける。相に応じて呼び直す
        applySwitchableBaseMapsForPhase();
        rt.baseMapSwitcher?.refreshLabel();
    };

    return {
        baseMapVisibilityMapRef, applySwitchableBaseMapsForPhase, baseMapFilterRegion, refreshBaseMapLayers,
        showBaseMapRegionModal, loadEditorGoogleKey, loadBaseMapVisibility, setupBaseMaps,
        illstAttributions, baseMapSelectorListRef, baseMapSearchText, baseMapVisibilityListAdapter,
        baseMapSpatialContext, baseMapRangeState, asResourceListRowFromVisibility, setBaseMapEnabled,
        baseMapVisibilityLoading, baseMapVisibilityError, googleHiddenByMissingKey, googleBaseMapFailure,
        enabledBaseMaps, baseMapThumbnail, baseMapTitleForSelected, baseMapRegionFallbackBbox,
    };
}
