<script setup lang="ts">
import OperationNotice from "../components/editor-ui/OperationNotice.vue";
import { useOperationNotice } from "../composables/useOperationNotice";
import { ref, onMounted, onBeforeUnmount, computed, watch, nextTick, shallowRef, reactive } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { isEqual, cloneDeep } from 'lodash-es';
import ProgressModal from '../components/ProgressModal.vue';
import EnvelopeEditorModal from '../components/EnvelopeEditorModal.vue';
import PoiReferenceEditor from '../components/PoiReferenceEditor.vue';
import ResourceSelector from '../components/ResourceSelector.vue';
import ResourceSelectorList from '../components/ResourceSelectorList.vue';
import ResourceMasterRow from '../components/resource-list/ResourceMasterRow.vue';
import ResourceRangeFilterButton from '../components/resource-list/ResourceRangeFilterButton.vue';
import ResourceEmptyState from '../components/resource-list/ResourceEmptyState.vue';
import DraftConflictDialog from '../components/editor-ui/DraftConflictDialog.vue';
import EditorActionHeader from '../components/editor-ui/EditorActionHeader.vue';
import EditorBusyOverlay from '../components/editor-ui/EditorBusyOverlay.vue';
import LangValueChips from '../components/editor-ui/LangValueChips.vue';
import LicenseSelect from '../components/editor-ui/LicenseSelect.vue';
import SlugField from '../components/editor-ui/SlugField.vue';
import EditorTabs from '../components/editor-ui/EditorTabs.vue';
import DiagnosticFeedback from '../components/editor-ui/DiagnosticFeedback.vue';
import ContextHelp from '../components/editor-ui/ContextHelp.vue';
import noImage from '../assets/img/no_image.png';
import osmThumb from '../assets/img/osm.png';
import gsiThumb from '../assets/img/gsi.png';
import gsiOrthoThumb from '../assets/img/gsi_ortho.png';
import { envelopeToBbox, resolveBaseMapSelectorText, bboxToEnvelope } from '../utils/appSourceModel';
import { hasPendingFieldEntry, watchFieldEntries } from '../utils/pendingFieldEntry';
import { revealInScroller } from '../utils/revealInScroller';
import MercTileSetModal, { type MercExistingEntry } from '../components/mapedit/MercTileSetModal.vue';
import GcpCsvImportDialog, { type GcpCsvImportPayload } from '../components/mapedit/GcpCsvImportDialog.vue';
import { GCP_CSV_MAX_BYTES, GCP_CSV_SKIPPED_IN_NOTICE, readGcpCsvTable } from '../utils/gcpCsvImport';
import { skipLineText } from '../utils/gcpCsvMessages';
import type { PoiCsvEncoding } from '../utils/poiTableCodec';
import IiifBindingPanel from '../components/mapedit/IiifBindingPanel.vue';
import IiifMetadataTable from '../components/mapedit/IiifMetadataTable.vue';
import PluginPanelChooser from '../components/mapedit/PluginPanelChooser.vue';
import PluginPanelFrame from '../components/mapedit/PluginPanelFrame.vue';
import MapImagePicker from '../components/MapImagePicker.vue';
import { usePluginActions } from '../composables/usePluginActions';
import { usePluginSources } from '../composables/usePluginSources';
import { usePluginPanels } from '../composables/usePluginPanels';
import {
    applyIiifCopy,
    applyIiifRecopy,
    applyIiifValues,
    copyIiifForMap,
    fetchIiifCopyReply,
    planIiifRecopy,
    type IiifRecopyPlanSuccess
} from '../utils/iiifMetadataCopy';
import { isNonReferenceObjectEntry } from '../utils/poiReferenceUi';
import { acceptDocumentPois, writeDocumentPois } from '../utils/appPoisFormat';
import { usePoisFormatGuard } from '../composables/usePoisFormatGuard';
import { computeBboxAndCentroid, estimateZoomForBbox, expandBboxByRatio } from '../utils/geoEstimate';
import { isProviderBaseMapData, isGoogleEditorBasemap, baseMapProviderKindOf, googleTileLocaleOf, resolveBaseMapLayerMetadata, toBaseMapLayerData } from '../utils/baseMapEditorDocument';
import { computeMercatorShift, applyShiftOverwrite, effectiveShiftOf, isZeroShift, type MercatorShift } from '../utils/basemapAlign';
import { reserveSequencedSlug } from '../composables/useResourceDuplicate';
import { isEditableElement } from '../utils/nativeTextUndo';
import { editCommandOfKey, leavesToNative, type EditCommand } from '../utils/editCommands';
import {
    GCP_PASTE_MAX_POINTS, GCP_PASTE_STEP_PX, buildGcpPayload, findPasteStep, formatGcpNumbers, isUsableLonLat,
    localDelta, normalizeIndices, parseGcpPayload, removeGcpsAt, serializeGcpPayload, type GcpRefPair, type GcpSpot,
} from '../utils/gcpClipboard';
// Source 生成時に MaplatCore へ渡す thumbnail の単一解決実装（契約表）。
// 未指定だと mixin が相対仮置き fetch を行い file:// 配布物で必ず死ぬため
import { resolveSourceThumbnail } from '../utils/sourceThumbnail';
// 更新前の版の下書きに残る旧形 url_（file:// / app://local）を、タイル源に渡すときだけ現行形へ
import { displayTileUrl } from '../utils/appUrl';
import { DEFAULT_MAP_EXPORT_OPTIONS, hasAnyMapExportContent, type MapExportOptions } from '../utils/exportOptions';
import { isTranslationMode } from '../utils/editorLanguageMode';
import { MAP_LANG_ATTRS } from '../utils/langResource';
import { lacksRequiredAttribution } from '../utils/attributionRequirement';
import { thumb52PathFor } from '../utils/thumbnailPaths';
// サムネイル置換はベースマップ管理と共有する単一実装を通す
import { useThumbnailReplace } from '../composables/useThumbnailReplace';
import {
    fillThumbnailEditState,
    type ThumbnailCommitRecord,
    type ThumbnailEditPair,
} from '../composables/thumbnailEditState';
import {
    SUPPORTED_LANGUAGES,
    resolveEditorLanguage,
    type LangCode,
} from '../utils/editorLanguages';
import { UndoStack } from '../services/editorUndoStack';
import { useHistorySuppression } from '../composables/useHistorySuppression';
import { buildEditorLayerTin, editorComputeBackend, finalizeEditorLayerTin, tinRequestOf } from '../services/editorComputeBackend';
import { findReplaceableGcps, type CompiledForReplaceable, type ReplaceableGcp } from '../utils/replaceableGcps';
import { normalizeIncrementalEdits } from '../utils/incrementalEditsSetting';
import { sameSignature } from '../utils/transformSignature';
import { TinMeshRenderer } from '../utils/tinMeshRenderer';
import { createIdleRunner } from '../utils/idleRunner';
import { createSpecialMeshLayers } from '../utils/specialMeshLayers';
import type { TinMeshSide } from '../utils/tinMeshRenderer';
import { useRevisionedAssetSave } from '../composables/useRevisionedAssetSave';
import { useAssetDraftLifecycle } from '../composables/useAssetDraftLifecycle';
import { useInitialDraftPersist } from '../composables/useInitialDraftPersist';
import type { SlugFieldState } from '../composables/useSlugAvailability';
import type { SelectorSpatialContextView, ResourceListItemViewModel } from '../components/resource-list/resourceListTypes';
import { createBaseMapVisibilityListAdapter } from '../views/resource-adapters/baseMapVisibilityListAdapter';
import type { BaseMapVisibilityItem } from '../../electron/services/SqliteDataService';
import { runEditorExportDecision } from '../composables/useEditorExportDecision';
import type { EditorSaveState, DiagnosticItem } from '../components/editor-ui/editorUiTypes';
import type { MapSaveResult, MbtilesFailureInfo, MbtilesSourceInfo } from '../electron';
import { buildMbtilesAttributionHtml } from '../utils/mbtilesAttributionHtml';
// @ts-ignore
import { useTranslation } from 'i18next-vue';
import { sha1 } from 'js-sha1';
// @ts-ignore
import Geocoder from '../libs/ol-geocoder/base';
// @ts-ignore
import ContextMenu from '../libs/ol-contextmenu/main';
// @ts-ignore
import { MaplatMap } from '@maplat/core/src/map_ex';
// @ts-ignore
import { mapSourceFactory } from '@maplat/core/src/source_ex';
// @ts-ignore
import type { IiifBindings } from '@maplat/core/src/iiif/manifest';
import type { Tin, BoundaryDiagnostics } from '@maplat/tin';
import { WorldFileSurface, type CrsObject, type StrictMode, type VertexMode } from '@maplat/transform';
import { crsToLonLat, crsToMercator, mercatorToCrs, lonLatToCrs, CrsReprojectionError } from '../utils/crsProjection';
import {
    transformMercatorToXy as transformMercatorToXyIn, transformXyToMercator as transformXyToMercatorIn,
    type LayerCoordTarget,
} from '../utils/layerCoordTransform';
import { compiledGeoJsonToMercator, compiledPointToExternalCrs, compiledPointToMercator, projectionEngineForCrs } from '../utils/compiledGeo';
import {
    supplementPointToGcp, supplementVertexText, supplementDisplayOf, proportionalPositionsOnSide,
    type SupplementPointView, type SupplementDisplay,
} from '../utils/supplementPoints';
import {
    collapsedTrianglesOfTin, COLLAPSED_TRIANGLE_COLOR, COLLAPSED_TRIANGLE_FILL, COLLAPSED_TRIANGLE_WIDTH,
    type CollapsedTriangle,
} from '../utils/collapsedTriangles';
import {
    BEND_POINT_COLOR, BEND_POINT_RADIUS, CORRESPONDING_LINE_COLOR, CORRESPONDING_LINE_WIDTH, GCP_EDGE_START_FILL,
    GCP_LABEL_FONT, GCP_MARKER_FILL, GCP_PENDING_FILL, GCP_SELECTED_FILL, HOME_MARKER_SVG, PROPORTIONAL_POINT_RADIUS,
    PROPORTIONAL_POINT_STROKE, SUPPLEMENT_POINT_COLOR, SUPPLEMENT_POINT_RADIUS, TIN_AUXILIARY_VERTEX_RADIUS,
    MAP_OUTLINE_COLOR, MAP_OUTLINE_DASH, MAP_OUTLINE_WIDTH,
    TIN_DECOR_COLOR, TIN_EDGE_COLOR, TIN_EDGE_WIDTH, TIN_FACE_FILL, TIN_QUADRILATERAL_DASH, TIN_QUADRILATERAL_WIDTH,
    TRANSFORM_TEST_PIN_SVG, gcpMarkerSvg, svgDataUrl,
} from '../utils/mapLegend';
import MapLegend from '../components/mapedit/MapLegend.vue';
import { tinForViewpointRecommendation, useLayerTransformState, type LayerTinRequest, type LayerTransformIntent, type LayerTransformSnapshot, type TransformLayer } from '../composables/useLayerTransformState';
import {
    compiledYaxisMismatch, layerYaxisMode, seedCompiledTin, shouldRebuildTin, transformLayerFromDocument,
} from '../utils/layerTransformIntent';
import {
    tinInputIssueMessage, tinInputIssuesFromError, tinInputLayerLabel, validateTinInputs, type TinInputIssue, type TinInputIssueMessage,
} from '../utils/tinInputValidation';
import { prepareCrsAdoption, type CrsAdoptionSelection } from '../utils/crsAdoption';
import { currentCrsLabel, estimateGcpsFromLayer, residualArrows, setupLabelKey, type ResidualRow, type ResidualScaleMode } from '../utils/crsEstimationPanel';
import { createCrsPreviewRasterSource, type CrsPreviewEventPayload, type CrsRasterPreviewSpec } from '../utils/crsRasterOverlay';
import CrsEstimationPanel from '../components/mapedit/CrsEstimationPanel.vue';
import { GeoJSON } from 'ol/format';
import { edgeSplit } from '../utils/edgeSplitMath';
import { isAllowedDeliveryUrl } from '../utils/ipClassify';
import {
    effectiveViewpointMode, isViewpointMode, writeViewpointModeSelection, type ViewpointMode,
} from '../utils/viewpointMode';
import {
    createHomeViewpointTransform, createViewpointTransformCache, homeFromImageView, imageViewFromHome,
    recommendedViewpointModeFor, recommendedViewpointModeForMap,
} from '../utils/viewpointTransform';
import { layoutMapOverlayControls, mapOverlayControlDefaults, createBaseMapSwitcher, haloLineStyles, haloPointStyles, editSketchStyleFunction, escapeHtmlText, textAttributions } from '../utils/mapOverlayTools';
import GoogleSource from 'ol/source/Google';
import { localizeTitle } from '../utils/langResource';
import type { BaseMapSwitcher } from '../utils/mapOverlayTools';

import { defaults as interactionDefaults, DragRotateAndZoom, Modify, Snap, Pointer } from 'ol/interaction';
import { altKeyOnly } from 'ol/events/condition';
import { Tile, Group } from 'ol/layer';
import { Vector as VectorLayer } from 'ol/layer';
import { Vector as VectorSource } from 'ol/source';
import { Style, Icon, Stroke, Fill, Text, RegularShape } from 'ol/style';
import { containsCoordinate } from 'ol/extent';
import { LineString, Point, Polygon } from 'ol/geom';
import OlFeature from 'ol/Feature';
import { transform } from 'ol/proj';
import { useGcpAutoRange } from '../composables/useGcpAutoRange';
import { navigateBackToList } from '../utils/listBackNavigation';
// import { getCenter } from 'ol/extent';
// import { Projection } from 'ol/proj';
// import { XYZ } from 'ol/source';
import type { MapBrowserEvent } from 'ol';
import Feature from 'ol/Feature';
import type { SimpleGeometry } from 'ol/geom';

const { t, i18next } = useTranslation();
const { notifyOperation, clearOperationNotice } = useOperationNotice();
const router = useRouter();
const route = useRoute();

// 旧実装 mapedit.js と同じ定数
const MERC_MAX = 20037508.342789244;

// 保存済みslug (基盤設定など旧slugキーのIPCが参照する)。表示中のslug編集値は mapData.mapID
const mapID = ref('');
// 保存フロー (revision 楽観ロック) は useRevisionedAssetSave に共通化 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。
// 以下の3値の正本は handle の ref に一本化する:
//   uid(=mapUid): 不変の正本キー。undefined = 未保存の新規地図
//   revision: 楽観ロック用。保存時に expectedRevision として送り、保存結果で更新する
//   confirmedSlug: 現在DBに永続化されているslug。mapID欄がこの値に戻ったら再チェック不要
// saveMap が組み立てた送信内容を send クロージャへ渡す一時変数。
// copy 保存では handle.uid(旧uid) ではなく saveMap が決めた sendUid=undefined /
// copyFromUid=旧uid を使う必要があるため、send は ctx.uid を参照しない
let pendingSave: {
    saveValue: any;
    sentDocument: any;
    tins: any[];
    sendUid: string | undefined;
    copyFromUid: string | undefined;
} | null = null;
// プラグインの操作の後、読み直さずに編集中の内容を残した印。保存か読み直しが済んだら下ろす。
// 立っている間は、保存の時の「保存済みの内容が変わっています」の確かめを、この道に合う文で出す
let keptSinceAction = false;

const saveHandle = useRevisionedAssetSave<MapSaveResult>({
    // 保存を始めるときに前の通知を消す（前の成功と今回の失敗が並ばないように。ui-grammar §5.3）
    onStart: clearOperationNotice,
    send: async ({ expectedRevision }) => {
        const { saveValue, tins, sendUid, copyFromUid } = pendingSave!;
        // UID 維持改名は明示フィールド renameFromSlug で原本(slugキー)改名の
        // 残作業を引き継ぐ。起点は「最後に完全成功した保存の slug」(mapID ref = applySuccess
        // でのみ更新)であり、DBコミット後のファイル操作失敗→再試行でも失われない。
        const renameFromSlug =
            sendUid && mapID.value && mapID.value !== saveValue.mapID ? mapID.value : undefined;
        // JSON ラウンドトリップで Vue リアクティブプロキシ・非シリアライズ可能値を除去してから送信
        const result = await window.mapedit.save({
            mapObject: JSON.parse(JSON.stringify(saveValue)),
            tins: JSON.parse(JSON.stringify(tins)),
            // 新規は事前採番 uid + create 明示合図(b)で create 経路へ。
            // 複製(copyFromUid)も同じ create 経路に乗せる。一覧側の slug 予約は
            // asset_uid=newMapUid 帰属のため、uid を送らない旧 copy 経路(server採番)だと
            // 自分の予約に isSlugAvailable が弾かれて Exist になる(複製保存の自己衝突)。
            uid: sendUid ?? (newMapUid || undefined),
            slug: saveValue.mapID,
            expectedRevision,
            copyFromUid,
            renameFromSlug,
            keepPreviousTiles: true,
            ...(sendUid == null && newMapUid ? { create: true } : {}),
        });
        if (!result) {
            // IPC が結果を返さなかった: エラーを operation 診断へ
            console.error('[saveMap] Save error:', result);
            saveOperationError.value = t('mapedit.error_saving');
            return null;
        }
        // 旧実装の result.slug ?? saveValue.mapID フォールバックを維持
        // (composable は Success の slug をそのまま confirmedSlug に採用するため)
        if ('result' in result && result.result === 'Success' && result.slug == null) {
            result.slug = saveValue.mapID;
        }
        return result;
    },
    applySuccess: async (result) => {
        // 送った後・答えが届く前に画面の文書へ着地した編集（待っていたタイルの URL など）は、保存版に入っていない
        const editedSinceSent = !isEqual(mapData.value, pendingSave!.sentDocument);
        // 画像の交換は DB と一緒に確定済み。個別サムネイルの書き込みを再試行する場合にも、
        // すでに移動した下書きではなく保存後の URL と revision から続ける。
        // uid/revision/confirmedSlug は composable が保存結果から反映済み。以下は画面固有処理
        mapID.value = confirmedSlug.value!;
        if (!mapData.value.mapID) mapData.value.mapID = pendingSave!.saveValue.mapID;
        mapData.value.uid = result.uid;
        mapData.value.revision = result.revision;
        mapData.value.status = 'Update';
        if (result.url) mapData.value.url_ = result.url;
        originalMapData.value = cloneDeep(mapData.value);
        // 保存結果は編集ではない。undo / redo のどの段に移っても同じ版を参照する。
        // 保存した画像の段には恒久 URL を、そこを使っていた前の画像の段には退避先を割り当てる。
        const snapshot = historyStack.value?.snapshot();
        if (result.previousTileBackupFailed) {
            cancelPendingSnapshot();
            historyStack.value = new UndoStack<MapEditHistoryState>(captureHistoryState());
        } else if (snapshot) {
            const { uid, revision, status } = mapData.value;
            const sentUrl = pendingSave!.sentDocument.url_;
            const previous = result.previousTiles;
            // 保存した段から見た現物は新しいサムネイルなので、replaced/missing も committed 基準へ組み替える。
            // 保存前の replaced のままだと、この段を undo/redo した後の保存で旧画像を書き戻してしまう。
            const currentThumbnailCommit = previous?.thumbnailCommit ? {
                ...previous.thumbnailCommit,
                replaced52: previous.thumbnailCommit.committed52 ?? null,
                replaced512: previous.thumbnailCommit.committed512 ?? null,
                missing52: previous.thumbnailCommit.committed52 == null,
                missing512: previous.thumbnailCommit.committed512 == null,
            } : undefined;
            if (previous) tileHistory.add(previous.historyUrl);
            const savedUrl = (url: string | undefined) => {
                if (result.url && sentUrl && url === sentUrl) return result.url;
                if (previous && url === previous.url) return previous.historyUrl;
                return url;
            };
            historyStack.value = UndoStack.fromSnapshot<MapEditHistoryState>({
                ...snapshot,
                history: snapshot.history.map(state => {
                    const stateUrl = state.mapData.url_;
                    // 保存した段は新しい現物で正規化し、ほかの段はすべて入れ替え前の現物で埋める
                    const thumbnailCommit = result.url && sentUrl && stateUrl === sentUrl
                        ? currentThumbnailCommit : previous?.thumbnailCommit;
                    return {
                        ...state,
                        thumbEdit: thumbnailCommit
                            ? fillThumbnailEditState(state.thumbEdit, thumbnailCommit) : state.thumbEdit,
                        mapData: {
                            ...state.mapData, uid, revision, status,
                            ...(stateUrl ? { url_: savedUrl(stateUrl) } : {}),
                        },
                    };
                }),
            });
            thumbnailReplace.restoreState(historyStack.value.current().thumbEdit ?? null);
        }
        // サムネイル置換の確定書き込み（issue #83）。保存が成功した文書と同じ checkpoint にだけ
        // 書き出す。失敗したら保存済みにせず、置換は確定待ちのまま残す（次の保存で再試行できる）
        cancelPendingSnapshot();
        try {
            await thumbnailReplace.commitPending();
        } catch (cause) {
            console.error('[saveMap] thumbnail commit failed:', cause);
            saveOperationError.value = t('mapedit.error_saving');
            return;
        }
        // 画像登録では uid を変えずに両サイズの実体が替わる。初回の空欄もここで解消する。
        if (result.url) {
            thumbnailReplace.thumbnailNonce.value++;
            await refreshThumbnails();
        }
        mapSaveSucceeded = true;
        notifyOperation({
            type: result.previousTileBackupFailed ? 'warning' : 'success',
            message: t(result.previousTileBackupFailed ? 'mapedit.previous_tile_backup_failed' : 'mapedit.success_save')
        });
        markHistorySaved();
        // その編集は未保存のまま残す（保存済みと読まない）
        if (editedSinceSent) historyStack.value?.markDirty();
        keptSinceAction = false;
        await draftLifecycle.markSaved();
        // 複製・新規作成で result.uid が事前採番 draftUid と異なるとき、
        // identity を保存済み行の (uid, revision) へ再構成しないと、その後の編集が
        // 旧 draftUid で persist され、正式データと同一 slug のドラフトが取り残される。
        // PoiEdit.vue で確立した markSaved → rebase → flush パターンと同一。
        draftLifecycle.rebase(result.uid, result.revision);
        await draftLifecycle.flush();
        // 新規作成・複製で編集対象uidが変わった場合、リロード時に正しい地図を
        // 再オープンできるようURLのクエリを追随させる (履歴は汚さない)
        if (route.query.uid !== result.uid) {
            router.replace({ query: { ...route.query, uid: result.uid } });
        }
        // タイル参照が恒久URLへ切り替わったので、タイルソースのみを再生成して
        // 表示に反映する(loadMapTiles() 全体は使わない。exchangeTileSource() の理由は
        // 定義側コメント参照)。url_ 代入・cloneDeep・markHistorySaved 完了後なので dirty 判定は汚さない
        if (result.url) await exchangeTileSource();
        // 保存で実行できるかが変わることがある（同じ uid のままでも）。プラグインの操作に聞き直す
        mapActions.requery();
    },
    reloadFromStore: async () => { await reloadFromStore(); },
    isDirty: () => isDirty.value,
    onFailure: async (result) => {
        if (result.result === 'Exist') {
            // 保存レースで slug を先取りされた(field 表示は SlugField が担う)。
            // operation 診断へ(旧 info ダイアログ撤去)
            saveOperationError.value = t('mapedit.error_duplicate_id');
        } else if ('errorKey' in result && result.errorKey) {
            // originals 未対応拡張子など、main 側が
            // 契約した errorKey を優先して専用メッセージを表示する(DB未到達の reject はこの分岐)
            console.error('[saveMap] Save error:', result);
            saveOperationError.value = t(result.errorKey);
        } else {
            // DBコミット後のファイル操作失敗 (Error{revision付き}, 資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり) は composable が
            // uid/revision/confirmedSlug を取り込み済み(偽のrevision-conflict防止)。ここでは通知のみ。
            // 原本改名の残作業は mapID ref(applySuccess でのみ更新)由来の renameFromSlug が
            // 再試行に引き継ぐ
            console.error('[saveMap] Save error:', result);
            saveOperationError.value = t('mapedit.error_saving');
        }
    },
    // ダイアログ表示時点の言語で t() されるよう getter で渡す (旧実装と同じタイミングで翻訳)
    messages: {
        get conflict() {
            return keptSinceAction
                ? t('plugin_action.conflict_after_kept', { reload: t('common.reload'), overwrite: t('common.overwrite') })
                : t('common.revision_conflict');
        },
        get discard() { return t('mapedit.confirm_no_save'); },
        get reload() { return t('common.reload'); },
        get overwrite() { return t('common.overwrite'); },
    },
});
// 既存の参照箇所を最小変更で handle 経由にするための別名
// (revision は保存フロー移行後 MapEdit 内に直接の読み書きが残らないため別名不要)
const { uid: mapUid, revision, confirmedSlug, adoptLoaded, performSave, saving } = saveHandle;
/**
 * 旧実装 defaultMap 相当: 新規作成時の初期値
 * map.js defaultMap に完全準拠
 */
const defaultMapData = () => ({
    title: '',
    label: '',
    attr: '',
    dataAttr: '',
    strictMode: 'strict',   // 旧実装デフォルトは 'strict'
    vertexMode: 'plain',
    gcps: [],
    edges: [],
    sub_maps: [],
    status: 'New',
    author: '',
    era: '',
    createdAt: '',
    license: 'All right reserved',
    dataLicense: 'CC BY-SA',
    licenseNote: '',
    dataLicenseNote: '',
    contributor: '',
    mapper: '',
    reference: '',
    description: '',
    url: '',
    width: undefined as number | undefined,
    height: undefined as number | undefined,
    url_: '',
    lang: 'ja',
    imageExtension: undefined as string | undefined,
    wmtsHash: undefined as string | undefined,
    wmtsFolder: '',
    homePosition: undefined as number[] | undefined,
    mercZoom: undefined as number | undefined,
    mapID: '',
});
const mapData = ref<any>({});
const originalMapData = ref<any>({}); // isDirty 比較用ディープクローン

// Map 側の文書受け入れ関所。外部 (DB / ファイル / 複製元) から来た文書はすべてここを通す。
// 現時点で Map は文書の正規化を行わないが、将来ここに正規化を挟んでも pois の温存は
// acceptDocumentPois が保証する (AppEdit の normalizeAppDocument と同一の関数)。
// 履歴復帰 (restoreHistoryState) は受け入れ済み文書の内部クローンなのでここを通さない
// — AppEdit の performUndo/performRedo が normalizeAppDocument を通らないのと対称であり、
// その経路の判定漏れは下の poisGuard (computed) が塞ぐ。
function setMapDocument(incoming: any): void {
    mapData.value = acceptDocumentPois(incoming, incoming);
    // 前の文書の上で始まった地図の入力（開いたままの右クリックのメニュー・掴んだままの操作）は、ここで無効にする
    invalidateMapInput('both');
    // 外部文書の受け入れでパネルの読込世代を進める（次の描画や送信より前に旧本文を閉じる）
    mapLoadGeneration.value += 1;
    // main 側で導出済みの url_ と対になる url を記録する（初期化）
    markRuntimeTileUrlDerived();
}

// pois がエディタ正準形式 (配列) でないかどうか。判定・表示・read-only・書き込み可否は
// AppEdit と共通の usePoisFormatGuard が唯一の実装
const poisGuard = usePoisFormatGuard(() => mapData.value);
const { unsupported: poisUnsupported, pois: poisForEditor } = poisGuard;
// mapID 欄は共通 SlugField(可用性・予約 lifecycle 内蔵)。旧 onlyOne の手動一意性
// 確認機構は撤去し、保存時 confirmForSave(予約再確認)へ機構置換した。
const slugField = ref<InstanceType<typeof SlugField> | null>(null);
const slugFieldState = ref<SlugFieldState>('idle');
// 保存 operation エラー(ID 重複/予約 conflict/保存失敗)。旧 error ダイアログから
// DiagnosticFeedback scope="operation" へ移行。編集(履歴 snapshot)で自動的に解消する(F4 同型)
const saveOperationError = ref<string | null>(null);
// 新規地図の事前採番 uid : draft キーと保存 create uid を兼ねる。既存 draftUid が
// route にあれば引き継ぐ(hot exit 復元で予約 claim も同じ帰属になる)
const newMapUid = (typeof route.query.uid === 'string' && route.query.uid && route.query.uid !== 'new')
    ? ''
    : (typeof route.query.draftUid === 'string' ? route.query.draftUid : crypto.randomUUID());
const copyFromUidSource = ref<string | undefined>(undefined); // 複製元UID
const mappingUIRow = ref('layer');
// ベースマップ位置合わせモードの状態。
// baseMapShifts（保持値）は編集環境ストア map_base_map_shift と同期する（
// 以前の「非永続」の方針は人間の判断で逆転された）: 入場時に loadBaseMapShifts が読み込み、
// 確定・リセットの 2 箇所だけが persistBaseMapShift 経由で即時書き込む（Save 不要）。
// 相・対象・基準点・Ground Truth はセッション限りのメモリのまま。
// MapEditHistoryState へは追加しない（undo。redo の対象にしない）。
const baseMapShifts = ref<Record<string, MercatorShift>>({});     // 保持値。未計測は未登録＝ 0 扱い
const alignPhase = ref<'P0' | 'P1' | 'P2'>('P0');                 // 相（P0 通常 / P1 基準点 / P2 Ground Truth）
const alignTargetMapID = ref<string | null>(null);                // P1/P2 の対象ベースマップ
const alignReferencePoint = ref<number[] | null>(null);           // EPSG:3857
const alignGroundTruth = ref<number[] | null>(null);              // EPSG:3857
const currentEditingLayer = ref(0);
const editingID = ref('');
// 対応点の選択（Editor#86）。ふつうは編集中の 1 点（editingID）だけ。「すべて選択」と貼り付けの直後だけ、
// 複数の番号（0 起点）をここに持つ。別の点をつかむ・層や文書が替わる・editingID が変わると 1 点の選択に戻る
const multiSelectedGcps = ref<number[] | null>(null);
/** 地図で対応点を選んだとき、残っている画面の文字の選択を外す（残すと Ctrl/Cmd+C が対応点ではなく文字へ回ってしまう） */
const clearTextSelection = (): void => { window.getSelection()?.removeAllRanges(); };
watch(editingID, () => { multiSelectedGcps.value = null; }, { flush: 'sync' });
const createCoordinateComputed = (isX: boolean, isIllst: boolean) => computed({
    get: () => {
        if (!editingID.value) return '';
        const idInt = Number(editingID.value);
        let pt;
        if (newGcp.value && idInt === newGcp.value[2]) {
            pt = newGcp.value[isIllst ? 0 : 1];
        } else {
            const gcp = gcps.value[idInt - 1];
            if (gcp) pt = gcp[isIllst ? 0 : 1];
        }
        if (!pt) return '';
        
        if (isIllst) {
            return pt[isX ? 0 : 1];
        } else {
            const lonlat = crsToLonLat(pt, activeLayerCrs.value);
            return lonlat === false ? '' : arrayRoundTo(lonlat, 6)[isX ? 0 : 1];
        }
    },
    set: (val: number | string) => {
        if (documentEditsBlocked.value || !editingID.value || val === '') return;
        const numVal = Number(val);
        if (!Number.isFinite(numVal)) return;
        const isNew = newGcp.value && Number(editingID.value) === newGcp.value[2];
        
        if (isNew) {
             if (!newGcp.value[isIllst ? 0 : 1]) newGcp.value[isIllst ? 0 : 1] = [0, 0];
        }
        
        const targetPoint = isNew ? newGcp.value[isIllst ? 0 : 1] : gcps.value[Number(editingID.value) - 1]?.[isIllst ? 0 : 1];
        if (!targetPoint) return;
        
        if (isIllst) {
            targetPoint[isX ? 0 : 1] = numVal;
        } else {
            const lonlat = crsToLonLat(targetPoint, activeLayerCrs.value);
            if (lonlat === false) return;
            lonlat[isX ? 0 : 1] = numVal;
            const native = lonLatToCrs(lonlat, activeLayerCrs.value);
            if (native === false) return;
            targetPoint[0] = native[0];
            targetPoint[1] = native[1];
        }
        
        if (!isNew) syncLayerData();

        // OpenLayers マーカー座標を更新（旧実装の Vue Event Bus 相当）
        const map = isIllst ? illstMap : mercMap;
        const source = map?.getSource('marker');
        if (source) {
            const feature = source.getFeatures().find((f: any) => f.get('gcpIndex') === (isNew ? 'new' : Number(editingID.value) - 1));
            if (feature) {
                const geom = feature.getGeometry();
                const mercator = isIllst ? targetPoint : crsToMercator(targetPoint, activeLayerCrs.value);
                const coords = (isIllst && illstSource) ? illstSource.xy2SysCoord(targetPoint) : mercator;
                if (geom && coords) geom.setCoordinates(coords);
            }
        }
    }
});

const editingX = createCoordinateComputed(true, true);
const editingY = createCoordinateComputed(false, true);
const editingLong = createCoordinateComputed(true, false);
const editingLat = createCoordinateComputed(false, false);
const sub_maps = ref<any[]>([]);
const importance = computed(() => {
    if (currentEditingLayer.value === 0) return 0;
    return sub_maps.value[currentEditingLayer.value - 1]?.importance ?? 0;
});
const priority = computed(() => {
    // 旧実装 map.js L.337 に準拠
    if (currentEditingLayer.value === 0) return 0;
    return sub_maps.value[currentEditingLayer.value - 1]?.priority ?? 0;
});
const baseMapList = ref<any[]>([]);
const currentBaseMapID = ref('osm');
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

// サムネイル管理（512px/52px の置換 + 512px→52px 流用）。
// プレビューは appAssets.fileUrl で 52px / 512px の各所在を解決する（存在しなければ placeholder）。
// 拡張子は非対称（52px は地図の .jpg 規約のまま / 512px は THUMB_512_EXT が決める）。
//
// 実装本体は useThumbnailReplace（ベースマップ管理と共有する**単一実装**）へ移した。
// ここが持つのは注入値だけである。地図は「指し先」を持たない（52px の所在は mapUid からの
// 規約パス）ため、指し先の移動（onEdited の pointer52）は常に無視する。
//   - 規則 置換は他の編集と同じ下書き編集。履歴 1 段（thumbEdit）に載り、保存でだけ
//              tmbs/ へ書き出す。undo / redo で戻せる。保存せずに破棄すれば置換も破棄される
//   - 規則 mapUid 未確定（未保存の新規地図）は書き込み先が決まらないため、無言 return を
//              やめて disabled + 理由表示にする
const thumbnailReplace = useThumbnailReplace({
    rel52: () => (mapUid.value ? thumb52PathFor(mapUid.value, 'jpg') : null),
    writeTarget: () => (mapUid.value ? { fileKey: mapUid.value, ext: 'jpg' } : null),
    disabledReason: () => t('mapedit.thumbnail_requires_save'),
    // 地図は 52px の実体有無に関わらず強制しない（現行どおり）
    forceDerive52: () => false,
    // 置換 1 回 = 履歴 1 段（captureHistoryState が thumbEdit を載せる）。地図に指し先は無い
    onEdited: () => { commitHistorySnapshot(); },
    // 保存の確定書き込み後、履歴の「ファイルの現物」を書き換えた前の実体へ埋め戻す
    onCommitted: (record: ThumbnailCommitRecord) => {
        const stack = historyStack.value;
        if (!stack) return;
        const snapshot = stack.snapshot();
        historyStack.value = UndoStack.fromSnapshot<MapEditHistoryState>({
            ...snapshot,
            history: snapshot.history.map((state) => ({
                ...state,
                thumbEdit: fillThumbnailEditState(state.thumbEdit, record),
            })),
        });
        // 現在の段の埋め戻し後も、プレビューと次の capture が同じ内容を持つようにする
        thumbnailReplace.restoreState(historyStack.value.current().thumbEdit ?? null);
    },
});
const {
    thumbnail512Url,
    thumbnail52Url,
    thumbnailError,
    derive52Model,
    replaceDisabled: thumbnailReplaceDisabled,
    replaceDisabledReason: thumbnailReplaceDisabledReason,
    refreshThumbnails,
    replaceThumbnail,
} = thumbnailReplace;
watch(mapUid, () => { void refreshThumbnails(); }, { immediate: true });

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

// POI 選択の範囲コントロール（ベースマップ選択と同一方針）
const poiFilterRegion = ref<[number, number][] | null>(null);
const showPoiRegionModal = ref(false);
const poiSpatialContext = computed<SelectorSpatialContextView>(() => {
    const manual = envelopeToBbox(poiFilterRegion.value);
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
const poiRangeState = computed<"none" | "auto" | "manual">(() => {
    if (poiFilterRegion.value) return "manual";
    if (gcpAutoRange.bbox.value) return "auto";
    return "none";
});

const activeTab = ref('metadata');

const gcps = ref<any[]>([]);
/** 選ばれている対応点の番号（0 起点・昇順）。切り取り・コピーの対象 */
const selectedGcpIndices = computed<number[]>(() => {
    const length = gcps.value.length;
    if (multiSelectedGcps.value) return normalizeIndices(multiSelectedGcps.value, length);
    const index = Number(editingID.value) - 1;
    return editingID.value && Number.isInteger(index) && index >= 0 && index < length ? [index] : [];
});
const selectedGcpSet = computed(() => new Set(selectedGcpIndices.value));
const selectedGcpNumbers = computed(() => formatGcpNumbers(selectedGcpIndices.value.map((index) => index + 1)));
const activeLayerCrs = computed<CrsObject | undefined>(() =>
    currentEditingLayer.value === 0 ? mapData.value.crs : sub_maps.value[currentEditingLayer.value - 1]?.crs);
/** 編集中の層の今の CRS の名前（CRS の推定の行に出す）。識別子が無く proj4・WKT の定義だけの CRS は「独自の定義」と出す */
const activeLayerCrsLabel = computed(() => {
    const label = currentCrsLabel(activeLayerCrs.value);
    return label.kind === 'id' ? label.label : t('mapedit.crs_custom_definition', { format: label.format });
});
/** 層の番号（0 が主層）から、画面に出す層の名前を作る（対応点・必須エッジの検査の知らせ用。MaplatEditor#375） */
const layerLabelOf = (layerIndex: number) => tinInputLayerLabel(t, layerIndex);
/** 編集中の層の名前（CRS の推定の行に出す。推定と採用はこの層だけに効く） */
const activeLayerName = computed(() => layerLabelOf(currentEditingLayer.value));
/** 合わない対応点・必須エッジ 1 件を、画面に出す文の鍵と引数にする。無ければ共通の文 */
const tinInputIssueMessageOf = (issue: TinInputIssue | undefined): TinInputIssueMessage =>
    issue ? tinInputIssueMessage(issue, layerLabelOf(issue.layerIndex))
        : { key: 'mapedit.map_error_input', params: {} };
/**
 * 編集中の層の対応点・必須エッジから、合わない点をもう一度確かめて、画面に出す文にする。
 * GCP タブのエラーバナーと地図クリックの変換試験で同じ文を使う（MaplatEditor#375）
 */
const currentLayerTinInputMessageText = (): string => {
    const issues = validateTinInputs([{
        layerIndex: currentEditingLayer.value,
        gcps: gcps.value,
        edges: edges.value,
    }]);
    const message = tinInputIssueMessageOf(issues[0]);
    return t(message.key, message.params);
};
/** CRS の推定の行に出す「今の値」の文言。折り返さず省略して出すので、全文は title にも持つ */
const crsCurrentStateText = computed(() => t('mapedit.crs_current_state', {
    layer: activeLayerName.value,
    crs: activeLayerCrsLabel.value,
    setup: t(setupLabelKey(crsCurrentSetup.value)),
}));
const gcpAutoRange = useGcpAutoRange({ gcps, crs: activeLayerCrs });
const newGcp = ref<any>(undefined);
const homePosition = ref<any>(undefined);
const mercZoom = ref<number | undefined>(undefined);
const edges = ref<any[]>([]);
const newlyAddEdge = ref<number | undefined>(undefined);
/**
 * 旧実装 vueMap.tinObjects 相当
 * インデックス 0 = メインレイヤー, 1以降 = サブマップ
 * tinObject は currentEditingLayer に対応するスロットへのアクセサ
 */
const tinObject = computed(() => tinObjects.value[currentEditingLayer.value]);

const errorNumber = ref<number | null>(null);
// 座標変換テスト用レイヤーの VectorSource 参照（モジュールレベル）
let illstCheckSource: VectorSource | null = null;
let mercCheckSource: VectorSource | null = null;
// errorStatus: TIN の strict_status 文字列
// strict_status は Transform クラスの直接プロパティ（getCompiled() の中ではなく setCompiled() 後に設定される）
const errorStatus = computed(() => {
    const tin = tinObject.value;
    if (!tin || typeof tin !== 'object') return tin as string | undefined;
    return tin.strict_status as string | undefined;
});

// kinksCount: kinks のエラー点数（strict_error 時に使用）
const kinksCount = computed(() => {
    const tin = tinObject.value;
    if (!tin || typeof tin !== 'object') return 0;
    return tin.kinks?.bakw?.features?.length ?? 0;
});

// 残ったつぶれた三角形（片方の面で 3 点が一直線。MaplatTin#131）の一覧。判定は Tin が持ち、Editor は
// 三角網の診断（Tin#collapsedTriangles）を読むだけ（utils/collapsedTriangles.ts）。computed にすることで、
// エラー文言（gcpErrorStatusMessage）と同じ更新のまとまりで読む（描画より先に文言が古い値を出さない）。
const collapsedTriangles = computed(() => collapsedTrianglesOfTin(tinObject.value));
/** 交差が 0 件で、つぶれた三角形が見つかる strict_error（MaplatTin#132。エラー 0 件と出さない） */
const isCollapsedStrictError = computed(() =>
    errorStatus.value === 'strict_error' && kinksCount.value === 0 && collapsedTriangles.value.length > 0);

// GCP タブ footer のエラーステータス文言。「エラーなし」(strict) は null で非表示。
// 文言キーは旧 span 表示のものをそのまま DF section バナーへ移す
const gcpErrorStatusMessage = computed(() => {
    switch (errorStatus.value) {
        case 'tooLessGcps': return t('mapedit.map_error_too_short');
        case 'tooLinear': return t('mapedit.map_error_linear');
        case 'pointsOutside': return t('mapedit.map_error_outside');
        case 'edgeError': return t('mapedit.map_error_crossing');
        // 対応点・必須エッジの形が合わない（MaplatEditor#375）。今の編集状態から、どの点かをもう一度確かめて出す
        case 'invalidInput':
            return currentLayerTinInputMessageText();
        // 交差が 0 件で、つぶれた三角形が残る strict_error（MaplatTin#132）。「エラー 0 件」と出さず、
        // 理由と直し方の案内を出す（場所は地図のつぶれた三角形の印）
        case 'strict_error':
            return isCollapsedStrictError.value
                ? t('mapedit.map_error_collapsed')
                : t('mapedit.map_error_number', { num: kinksCount.value });
        case 'loose': return t('mapedit.map_loose_by_error');
        default: return null; // 'strict' (エラーなし)・未確定
    }
});

watch(sub_maps, (newVal) => {
    mapData.value.sub_maps = newVal;
}, { deep: true });

watch(currentEditingLayer, () => {
    // 層が変わったら前の層の推定結果を残さない
    if (crsPanelVisible.value) closeCrsPanel();
    reflectActiveLayer();
    editingID.value = '';
    newGcp.value = undefined;
    newlyAddEdge.value = undefined;
    multiSelectedGcps.value = null;
    void nextTick(() => {
        if (historyRestoring.value || !illstSource) return;
        gcpsToMarkers();
        void updateTin();
    });
});

const strictMode = computed(() => layerTransformState.value.layers.value[0].buildOptions.strictMode);
const vertexMode = computed(() => layerTransformState.value.layers.value[0].buildOptions.vertexMode);

const currentLang = ref<LangCode>('ja');
const selectEditorLanguage = (language: LangCode) => {
    currentLang.value = language;
};

type MapEditHistoryState = {
    // 複製元UID (undefined=複製ではない)。保存時のタイル/サムネイル複製と
    // draft 復元後の複製継続の両方が依存する
    copyFromUid?: string;
    mapData: any;
    sub_maps: any[];
    gcps: any[];
    edges: any[];
    homePosition: any;
    mercZoom: number | undefined;
    strictMode: StrictMode;
    vertexMode: VertexMode;
    currentEditingLayer: number;
    layerIds?: string[];
    layerTransformIntents?: Record<string, LayerTransformIntent>;
    layerBuildOptions?: Record<string, TransformLayer['buildOptions']>;
    layerSnapshot?: LayerTransformSnapshot;
    // サムネイル置換の確定待ち状態（issue #83）。null/欠落 = 置換なし（ファイルの現物）。
    // 他の編集と同じ履歴 1 段に載り、保存でのみ tmbs/ へ書き出す
    thumbEdit?: ThumbnailEditPair | null;
};

const historyStack = ref<UndoStack<MapEditHistoryState> | null>(null);
// 分岐編集・履歴上限・読み直しで参照が切れた退避先を回収する。保存済みのタイルは対象外。
const tileHistory = new Set<string>();
function releaseUnusedTiles(used: Set<string>) {
    for (const url of tileHistory) {
        if (used.has(url)) continue;
        tileHistory.delete(url);
        void window.mapedit.setTileHistoryActive(url, false).catch(cause => console.warn('[MapEdit] tile cleanup failed', cause));
    }
}
watch(() => historyStack.value?.snapshot().history.map(state => state.mapData.url_), urls => {
    if (tileHistory.size) releaseUnusedTiles(new Set(urls));
});
const historyReady = ref(false);
let restoringHistoryDocuments = false;

// 履歴診断（E2E 専用）。製品実行時はコストを持ち込まない
// 露出ゲートは testDebug（:987）と同じ window.isE2E に揃える。
// preload.ts:242 が MAPLAT_E2E_ROOT の有無で立てるため、製品実行時は常に false になる。
const historyDiagEnabled = Boolean(import.meta.env.DEV)
    || (typeof window !== 'undefined' && Boolean((window as any).isE2E));
const HISTORY_JOURNAL_LIMIT = 200;
type HistoryJournalEntry = Record<string, unknown>;
const historyJournalBuf: HistoryJournalEntry[] = [];
let historyPhase = 'init';
// changedFields 算出用の影スナップショット（監視9項目のみ）
let historyShadow: Record<string, unknown> | null = null;

const WATCHED_FIELDS = [
    'mapData', 'sub_maps', 'gcps', 'edges', 'homePosition',
    'mercZoom', 'strictMode', 'vertexMode', 'currentEditingLayer',
    'layerIds', 'layerTransformIntents', 'layerBuildOptions', 'thumbEdit',
] as const;

const watchedSnapshotForDiag = (): Record<string, unknown> => ({
    mapData: cloneDeep(mapData.value),
    sub_maps: cloneDeep(sub_maps.value),
    gcps: cloneDeep(gcps.value),
    edges: cloneDeep(edges.value),
    homePosition: cloneDeep(homePosition.value),
    mercZoom: mercZoom.value,
    strictMode: strictMode.value,
    vertexMode: vertexMode.value,
    currentEditingLayer: currentEditingLayer.value,
    layerIds: [...layerIds.value],
    layerTransformIntents: cloneDeep(layerTransformIntents.value),
    layerBuildOptions: cloneDeep(layerBuildOptions.value),
    // サムネイル置換の確定待ち状態（data URL は不変の文字列。clone は不要）
    thumbEdit: thumbnailReplace.captureState(),
});

/**
 * 履歴ジャーナルへ1件記録する。
 * 記録主体は常に MapEdit 側であり、useHistorySuppression は onDiagnostic で
 * 事実を報告するだけで journal を直接書かない（INV-6）。
 */
const journal = (kind: string, originTags: string[] | null, extra: Record<string, unknown> = {}) => {
    if (!historyDiagEnabled) return;
    const now = watchedSnapshotForDiag();
    const changedFields = historyShadow
        ? WATCHED_FIELDS.filter((k) => !isEqual((historyShadow as any)[k], (now as any)[k]))
        : [...WATCHED_FIELDS];
    let mapDataDiffKeys: string[] = [];
    if (changedFields.includes('mapData')) {
        const before = (historyShadow?.mapData ?? {}) as Record<string, unknown>;
        const after = (now.mapData ?? {}) as Record<string, unknown>;
        const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
        mapDataDiffKeys = [...keys].filter((k) => !isEqual(before[k], after[k]));
    }
    historyShadow = now;
    const snap = historyStack.value?.snapshot();
    historyJournalBuf.push({
        kind,
        originTags,
        changedFields,
        mapDataDiffKeys,
        suppressed: historySuppression.suppressed.value,
        scopeTag: historySuppression.currentTag.value,
        scopeStack: (extra.scopeStack as string[] | undefined) ?? undefined,
        pointer: snap?.pointer ?? null,
        length: snap?.history.length ?? null,
        at: typeof performance !== 'undefined' ? performance.now() : 0,
        phase: historyPhase,
        ...extra,
    });
    if (historyJournalBuf.length > HISTORY_JOURNAL_LIMIT) historyJournalBuf.shift();
};

// route query からの初期無効タグ注入（「初期無効タグの注入経路」）。
// setup 時点で解決するため W3/W4（onMounted 内で走る）にも間に合う。
// 製品実行時は診断が無効なので query に何が付いていても無視する。
const initialDisabledScopeTags = (() => {
    if (!historyDiagEnabled) return [];
    const raw = route.query.noHistorySuppress;
    const text = typeof raw === 'string' ? raw : Array.isArray(raw) ? String(raw[0] ?? '') : '';
    return text.split(',').map((s) => s.trim()).filter(Boolean);
})();

const historySuppression = useHistorySuppression({
    disabledTags: initialDisabledScopeTags,
    // 有効スコープ push の直前に保留中の編集を確定させる（a）。
    // ここで catch してはならない（composable が捕捉して onDiagnostic で返す契約）。
    onBeforeFirstScope: () => {
        const pending = historySuppression.cancelPendingSnapshot();
        if (!pending) return;
        recordHistorySnapshot(historySuppression.mergeOrigin(pending, ['(flush)']));
        journal('flush', pending);
    },
    // composable → MapEdit の唯一の報告経路。journal を書くのはこちら側
    onDiagnostic: (e) => {
        if (e.type === 'schedule') {
            journal('schedule', e.origin, { scopeStack: e.scopeStack });
        } else if (e.type === 'discard-suppressed') {
            journal('skip-suppressed', historySuppression.mergeOrigin(e.origin, e.scopeStack), { scopeStack: e.scopeStack });
        } else if (e.type === 'flush-error') {
            journal('flush-error', historySuppression.mergeOrigin(null, e.scopeStack), {
                scopeStack: e.scopeStack,
                error: String((e.error as any)?.message ?? e.error),
            });
        }
    },
});
const { withoutHistory, withoutHistoryAsync, cancelPendingSnapshot, mergeOrigin, snapshotScope } = historySuppression;
const historyRestoring = historySuppression.suppressed;

const captureHistoryState = (): MapEditHistoryState => ({
    layerSnapshot: layerTransformState.value.capture(),
    // 複製元UID。draft 経由(hot-exit→復元→保存)でもタイル/サムネイル複製を失わない
    copyFromUid: copyFromUidSource.value,
    mapData: cloneDeep(mapData.value),
    sub_maps: cloneDeep(sub_maps.value),
    gcps: cloneDeep(gcps.value),
    edges: cloneDeep(edges.value),
    homePosition: cloneDeep(homePosition.value),
    mercZoom: mercZoom.value,
    strictMode: strictMode.value,
    vertexMode: vertexMode.value,
    currentEditingLayer: currentEditingLayer.value,
    layerIds: [...layerIds.value],
    layerTransformIntents: cloneDeep(layerTransformIntents.value),
    layerBuildOptions: cloneDeep(layerBuildOptions.value),
    // サムネイル置換の確定待ち状態も同じ履歴 1 段に載る（issue #83）
    thumbEdit: thumbnailReplace.captureState(),
});

function snapshotForHistoryState(state: MapEditHistoryState): LayerTransformSnapshot {
    return state.layerSnapshot ?? [state.mapData, ...state.sub_maps].map((document, index) => {
        const layerId = index === 0 ? 'main' : state.layerIds?.[index] ?? `sub:${crypto.randomUUID()}`;
        const source = index === state.currentEditingLayer
            ? { ...document, gcps: state.gcps ?? document.gcps, edges: state.edges ?? document.edges }
            : document;
        const layer = transformLayerFromDocument(layerId, source, document.compiled, {
            strictMode: state.strictMode, vertexMode: state.vertexMode, yaxisMode: state.mapData.yaxisMode,
            supplementPairs: state.mapData.supplementPairs,
            width: state.mapData.width, height: state.mapData.height, bounds: state.mapData.bounds,
        });
        layer.intent = state.layerTransformIntents?.[layerId] ?? layer.intent;
        // 古い下書きの buildOptions に残る yaxisMode は読まない（y 軸の向きは crs から導く）。
        const savedOptions = state.layerBuildOptions?.[layerId];
        if (savedOptions) {
            layer.buildOptions = {
                strictMode: savedOptions.strictMode,
                vertexMode: savedOptions.vertexMode,
                // 古い下書きの buildOptions に補完点の切り替えが無いときは、地図最上位の値に従う
                supplementPairs: savedOptions.supplementPairs ?? layer.buildOptions.supplementPairs,
            };
        }
        return layer;
    });
}

function restoreHistoryDocuments(state: MapEditHistoryState): void {
    copyFromUidSource.value = state.copyFromUid;
    mapData.value = cloneDeep(state.mapData);
    sub_maps.value = cloneDeep(state.sub_maps);
    homePosition.value = cloneDeep(state.homePosition);
    mercZoom.value = state.mercZoom;
    // サムネイル置換の確定待ち状態も同じ段から戻す（undo/redo/下書き復元でプレビューが追随する）
    thumbnailReplace.restoreState(state.thumbEdit ?? null);
    // 採用の Undo 中は通知を保持し、層の intent が採用状態へ戻る Redo で再表示する。
    if (crsAdoptionDiagnostic.value?.code !== 'setup_fallback') crsAdoptionDiagnostic.value = null;
    const snapshot = layerTransformState.value.capture();
    documentLayerIds = snapshot.map(({ layerId }) => layerId);
    currentEditingLayer.value = Math.min(state.currentEditingLayer, snapshot.length - 1);
    applyLayerSnapshotToDocuments(snapshot);
    const notice = crsAdoptedNotice.value;
    const restoredNoticeLayer = notice && layerTransformState.value.layers.value.find((item) => item.layerId === notice.layerId);
    if (notice && restoredNoticeLayer && sameSignature(roundedSignature(restoredNoticeLayer.intent), notice.intentSignature)) {
        notice.geometrySignature = layerEditFingerprint(notice.layerId);
        notice.generation = editGeneration.value;
    }
    editingID.value = '';
    newGcp.value = undefined;
    multiSelectedGcps.value = null;
    newlyAddEdge.value = undefined;
    // 履歴・下書きから文書を戻した時も、戻す前の文書の上で始まった地図の入力（開いたままの右クリックの
    // メニュー・掴んだままの操作）を無効にする（項目は、戻す前の点の番号を持っている）
    invalidateMapInput('both');
}

async function syncRestoredTiles() {
    // 起動中の下書き復元は、後続の地図初期化で描画する。
    if (!illstMap || !mercMap || !illstSource) return;
    const model = layerTransformState.value;
    const generation = model.editGeneration.value;
    const layerId = layerIds.value[currentEditingLayer.value];
    const stillCurrent = () => !isUnmounted && layerTransformState.value === model &&
        model.editGeneration.value === generation && layerIds.value[currentEditingLayer.value] === layerId;
    await withoutHistoryAsync('W1', async () => {
        await refreshRuntimeTileUrl(mapData.value.url ?? '', { applyUrl: false, exchange: false });
        if (stillCurrent() && tileIdentityKey(mapData.value) !== illstSourceKey) await exchangeTileSource();
    });
    if (stillCurrent()) {
        gcpsToMarkers();
        tinResultUpdate();
        void updateTin();
    }
}

const restoreHistoryState = async (state: MapEditHistoryState) => {
    if (documentEditsBlocked.value) return;
    await withoutHistoryAsync('W1', () => {
        restoringHistoryDocuments = true;
        try {
            // 文書を入れ替える前に閉じる（開いていたパネルの通信へ、新しい文書の値を送らない）
            panels.close();
            const result = layerTransformState.value.restoreDraft(snapshotForHistoryState(state));
            if (!result.restored) return;
            restoreHistoryDocuments(state);
            // 下書きの復元で文書を入れ替えたので、パネルの読込世代を進める
            mapLoadGeneration.value += 1;
        } finally {
            restoringHistoryDocuments = false;
        }
    });
    await syncRestoredTiles();
};

const initializeHistoryStack = () => {
    historyStack.value = new UndoStack<MapEditHistoryState>(captureHistoryState());
    historyReady.value = true;
};

const resetHistoryBase = () => {
    // 終端廃棄。履歴世代を作り直すため前世代の origin を持ち越さない
    cancelPendingSnapshot();
    // 読み直し・取り込みで文書ごと入れ替わる。確定待ちのサムネイル置換もこの世代では落とす
    // （保存していない置換は破棄される。確定までファイルを作っていないため残渣も無い）
    thumbnailReplace.restoreState(null);
    initializeHistoryStack();
    if (historyStack.value) historyStack.value.save();
};

/**
 * 履歴スナップショットを記録する。
 * origin は呼び出し側が確定させて渡す（取得と消費の責務分離 = INV-3）。
 * 本関数は composable のタイマー origin を一切参照しない。
 * すべての early return もジャーナルへ記録する（origin は take 済みで残留しえないため、
 * 記録しないと「どこへ消えたか」が追えなくなる）。
 */
const recordHistorySnapshot = (origin: string[]): boolean => {
    if (!historyReady.value) { journal('skip-not-ready', origin); return false; }
    if (historyRestoring.value) { journal('skip-suppressed', origin); return false; }
    if (!historyStack.value) { journal('skip-no-stack', origin); return false; }
    const nextState = captureHistoryState();
    if (isEqual(historyStack.value.current(), nextState)) { journal('skip-equal', origin); return false; }
    historyStack.value.push(nextState);
    journal('push', origin);
    return true;
};

/**
 * 非同期に着地した編集を、デバウンスを待たずにその場で確定させる。
 * スコープ内から呼んではならない（recordHistorySnapshot は suppressed を尊重するため）。
 */
const commitHistorySnapshot = () => {
    const pending = cancelPendingSnapshot();   // clear と take を同時に行う
    // 文書が実際に変わった（履歴に 1 段積んだ）ときだけ、保存時の診断を解消する
    if (recordHistorySnapshot(mergeOrigin(pending, ['(direct)', ...snapshotScope()]))) clearSaveOperationError();
    journal('commit', mergeOrigin(pending, ['(direct)']));
    scheduleDraftSync();
};

// ---- 三角網の差分更新（設定 incrementalEdits。MaplatTin#100）----
// 局所更新の網から書き出した三角網（保存の前に清書が要るもの）を持つ層。全部組み直した結果が入ると外れる。
// 反応式にして、清書（外れる）をほかの層の推奨の印（crsOtherLayersMark）が拾えるようにする
const incrementalOrigins = reactive(new Set<string>());
// 編集が止まってから清書するまでの時間
const INCREMENTAL_FINALIZE_IDLE_MS = 1000;
const displaySubscriptions = new Map<string, () => void>();
// 特例の保存（局所更新の網をそのまま保存したもの）の層。Tin の証拠が合格しても、表示用の Tin に印は付かないので、Editor が持つ。
// 次の清書が全部組み直しの結果になったら外す。
const specialMeshLayers = createSpecialMeshLayers();
const finalizeDecisions = new Map<string, { source: 'rebuild' | 'incremental'; reason: string }>();
function noticeSpecialMesh() {
    notifyOperation({ origin: 'mesh-origin', type: 'info', message: t('mapedit.mesh_origin_incremental_notice') });
}
// 開いた地図の層ごとの保存済みの三角網。網を持たない層の最初の編集で、全部組み直す代わりに、restoreMesh で網を戻す。
// 使ったら外すのは consume（種を使い切った知らせ。失効した依頼では呼ばれないので、その種は次の編集でも使える）。
const restoreSeeds = new Map<string, { tin: Tin; layer: TransformLayer }>();
// 設定 incrementalEdits は、画面を開いたときに 1 回だけ読んで持つ（依頼のたびに IPC で読まない）。設定画面での切り替えは、
// 設定画面から戻ってこの画面を開き直したときに効く。
const incrementalEditsSetting: Promise<boolean> = readIncrementalEditsSetting();
// 三角網の網を描く部品。表示用の網（worker が持つ網の写し）の差分を、地図の上の三角形へ当てる
const meshTriangleStyle = haloLineStyles(TIN_EDGE_COLOR, TIN_EDGE_WIDTH, { fill: TIN_FACE_FILL, outline: false });
const meshRenderer = new TinMeshRenderer<OlFeature>({
    forwToMap: (position) => illstSource ? illstSource.xy2SysCoord(position) as number[] : false,
    bakwToMap: (position) => {
        const tin = tinObject.value;
        return compiledPointToMercator(position, typeof tin === 'object' && tin ? tin.yaxisMode : undefined, activeLayerCrs.value);
    },
    createPolygon: (_side: TinMeshSide, ring) => {
        const feature = new OlFeature({ geometry: new Polygon([ring]) });
        feature.setStyle(meshTriangleStyle);
        return feature;
    },
    add: (side, features) => (side === 'forw' ? illstJsonSource : mercJsonSource)?.addFeatures(features),
    remove: (side, features) => {
        const source = side === 'forw' ? illstJsonSource : mercJsonSource;
        for (const feature of features) source?.removeFeature(feature);
    },
});

async function finalizeIncrementalLayer(layer: TransformLayer, layerId: string, isCurrent: () => boolean) {
    const { tin, diagnostics, decision } = await finalizeEditorLayerTin(
        { layer, layerId, isCurrent }, layerIds.value.indexOf(layerId),
        (input, current) => editorComputeBackend.finalize(input, current), { incrementalEdits: true },
    );
    // 清書の判断は、結果が文書へ入った（onFinalized）ときだけ使う（失効して捨てた結果で、印を動かさない）
    finalizeDecisions.set(layerId, decision);
    return { tin, diagnostics };
}

/** 層が文書から無くなった（削除・履歴の復元）。worker の網と、表示用の網の購読を捨てる。 */
function releaseLayerTin(layerId: string) {
    incrementalOrigins.delete(layerId);
    // 特例の層が外れたら、特例の保存の知らせも消す（見ている特例の層が無くなれば、もう関係ない）
    const specialCleared = specialMeshLayers.clear(layerId);
    if (specialCleared && specialMeshLayers.size === 0) clearOperationNotice('mesh-origin');
    finalizeDecisions.delete(layerId);
    restoreSeeds.delete(layerId);
    displaySubscriptions.get(layerId)?.();
    displaySubscriptions.delete(layerId);
    void editorComputeBackend.disposeLayer(layerId);
}

/** 地図を開き直したとき: 前の地図の層の網（同じ層の id で残っている）を、全部捨てる。 */
function releaseAllLayerTins() {
    incrementalOrigins.clear();
    restoreSeeds.clear();
    specialMeshLayers.clearAll();
    clearOperationNotice('mesh-origin');
    finalizeDecisions.clear();
    for (const unsubscribe of displaySubscriptions.values()) unsubscribe();
    displaySubscriptions.clear();
    meshRenderer.forget();
    void editorComputeBackend.disposeAllLayers();
}

type MapEditTin = Tin | string;
type MapEditTinSeed = ReadonlyMap<string, { tin: MapEditTin; diagnostics?: BoundaryDiagnostics }>;

function createLayerTransformState(snapshot: LayerTransformSnapshot, initialTins?: MapEditTinSeed) {
    releaseAllLayerTins();
    return useLayerTransformState<MapEditTin, BoundaryDiagnostics, CrsAdoptionSelection>(snapshot, {
        history: {
            commit: (layers) => {
                applyLayerSnapshotToDocuments(layers);
                commitHistorySnapshot();
            },
            undo: () => moveHistoryPointer('undo'),
            redo: () => moveHistoryPointer('redo'),
            withoutHistoryAsync: (apply) => withoutHistoryAsync('adopt-crs', () => {
                apply();
                applyLayerSnapshotToDocuments(layerTransformState.value.capture());
            }),
        },
        buildTin: buildTinForLayerRequest,
        prepareAdoption: prepareCrsAdoption,
        // 地図全体に推奨する視点の変換モードで上書きする（MaplatEditor#335）。どの層で採用しても全層の推奨を出し直し、
        // 1 層でもグリッドならグリッド。「推奨のまま採用」も「この変換の形を採用」もここを通る。B から C へ自動で
        // 降格したときは、降格した後の三角網で推奨を出す。反映は採用と同じ 1 件の履歴になる
        onAdoptionApplied: (layers) => {
            mapData.value.viewpointMode = recommendedViewpointModeForMap(layers);
        },
        // 三角網の差分更新（設定 incrementalEdits）: 局所更新で済ませた層は、編集が止まって 1 秒後と保存の前に清書する
        finalize: ({ layer, layerId, isCurrent }) => finalizeIncrementalLayer(layer, layerId, isCurrent),
        needsFinalize: (layerId) => incrementalOrigins.has(layerId),
        onFinalized: (layerId) => {
            incrementalOrigins.delete(layerId);
            const decision = finalizeDecisions.get(layerId);
            finalizeDecisions.delete(layerId);
            if (!decision) return;
            const change = specialMeshLayers.observeFinalize(layerId, decision);
            if (change === 'marked') noticeSpecialMesh();
            else if (change === 'cleared' && specialMeshLayers.size === 0) clearOperationNotice('mesh-origin');
        },
        onLayerRemoved: (layerId) => releaseLayerTin(layerId),
        // Plan A（ワールドファイルだけ）に切り替わった・復元された層の、古い三角網（補完点の印の元）を捨てる（MaplatEditor#321）
        onTinDiscarded: (layerId) => releaseLayerTin(layerId),
    }, initialTins);
}

const layerTransformState = shallowRef(createLayerTransformState([
    transformLayerFromDocument('main', defaultMapData(), undefined),
]));
let documentLayerIds = ['main'];
let navigationRestoreState: MapEditHistoryState | undefined;

function moveHistoryPointer(direction: 'undo' | 'redo') {
    const stack = historyStack.value;
    if (!stack || !(direction === 'undo' ? stack.canUndo() : stack.canRedo())) return undefined;
    stack[direction]();
    navigationRestoreState = stack.current();
    return snapshotForHistoryState(navigationRestoreState);
}

const layerIds = computed(() => layerTransformState.value.layers.value.map(({ layerId }) => layerId));
const layerTransformIntents = computed(() => Object.fromEntries(
    layerTransformState.value.layers.value.map(({ layerId, intent }) => [layerId, intent])));
const layerBuildOptions = computed(() => Object.fromEntries(
    layerTransformState.value.layers.value.map(({ layerId, buildOptions }) => [layerId, buildOptions])));
const editGeneration = computed(() => layerTransformState.value.editGeneration.value);
const adoptionInProgress = computed(() => layerTransformState.value.adoptionInProgress.value);
const saveWriting = computed(() => layerTransformState.value.saveWriting.value);
const documentEditsBlocked = computed(() => adoptionInProgress.value || saveWriting.value || historyRestoring.value);
const tinStates = computed(() => layerIds.value.map((layerId) => layerTransformState.value.getTinState(layerId)));
const tinObjects = computed(() => tinStates.value.map((state) =>
    state?.status === 'failed' ? 'unknownError' : state?.tin));
const tinDiagnostics = computed(() => Object.fromEntries(tinStates.value.flatMap((state, index) =>
    state && 'diagnostics' in state && state.diagnostics ? [[layerIds.value[index], state.diagnostics]] : [])));
const crsAdoptionDiagnostic = ref<Record<string, unknown> | null>(null);
// 読み込みで見つけた層ごとの診断（揮発）。食い違った y 軸の向きなど。
const layerLoadDiagnostics = ref<Record<string, unknown>[]>([]);

// CRS 推定パネル（推定・比較・残差はすべて揮発の表示状態。文書へ書き込むのは adoptCrsEstimation だけ）
const crsPanelVisible = ref(false);
const crsPanelEstimating = ref(false);
// パネルで推定を中止した回数（試験で、推定の完了と中止を見分けるため。画面には出さない）
const crsPanelCancelCount = ref(0);
const crsPanelRef = ref<InstanceType<typeof CrsEstimationPanel> | null>(null);

// --- パネル（v2）: 地図の編集に独自のパネルを重ねる ---
// 読込世代は外部文書の受け入れ（setMapDocument）と下書きの復元でだけ進める。
// 点の編集・取り消し・やり直し・層切替・保存成功では進めない
const mapLoadGeneration = ref(0);
// 初期の文書・下書きの読み込みが済むまで、パネルの候補を出さない
const mapPanelInitialLoadDone = ref(false);
const panels = usePluginPanels({
    // 親の実 origin（Electron では app://bundle、Web では http://localhost の別ポート）
    parentOrigin: () => window.location.origin,
    mapLoadGeneration: () => mapLoadGeneration.value,
    pointCount: () => {
        // 選択中の層の確定済み対応点の組の数（未確定の片側・ドラッグ途中・未採用の補完点は含まない）
        const layer = layerTransformState.value.layers.value[currentEditingLayer.value];
        return Array.isArray(layer?.gcps) ? layer.gcps.length : 0;
    },
    // UI の言語（文書編集用の currentLang とは別に従う）
    locale: () => i18next.language,
    initialLoadDone: () => mapPanelInitialLoadDone.value,
    crsVisible: () => crsPanelVisible.value,
});
const panelRows = computed(() => panels.rows.value);
const panelSelectedName = computed(() => panels.selectedName.value);
const panelFrame = computed(() => panels.frame.value);
const pluginPanelChooserRef = ref<InstanceType<typeof PluginPanelChooser> | null>(null);
const pluginPanelFrameRef = ref<InstanceType<typeof PluginPanelFrame> | null>(null);
const editorActionHeaderRef = ref<InstanceType<typeof EditorActionHeader> | null>(null);

// 行を選ぶ。開いたら枠の閉じるボタンへ、開けなければ（選択時に状態が変わっていれば）入口へ焦点を移す
const onPluginPanelSelect = (name: string) => {
    if (!panels.select(name)) {
        pluginPanelChooserRef.value?.focusTrigger();
        return;
    }
    void nextTick(() => { pluginPanelFrameRef.value?.focusClose(); });
};

// 通常の終了は入口へ焦点を戻す（本文の中の Escape は SDK から close として届き、同じ道を通る）
const onPluginPanelClose = () => {
    panels.close();
    pluginPanelChooserRef.value?.focusTrigger();
};

// 失敗した時の手動の再試行だけが新しい世代を開く
const onPluginPanelRetry = () => { panels.retry(); };

// 枠が容器を用意した・片付けた（iframe を入れるのは通信部品）
const onPluginPanelContainer = (element: HTMLElement | null) => { panels.setContainer(element); };

// パネルの枠が閉じたとき・入口が消えたときは、行き所を失った焦点を入口へ
// （入口も消えたら画面の見出しへ）戻す。どの閉じ方（明示の閉じる・本文の中の Escape で
// SDK から届く close・権利や解除での消滅）でも同じ道を通る。ほかに焦点があれば奪わない
watch(
    () => [panels.frame.value !== null, panels.rows.value.length] as const,
    ([open, rowsNow], [wasOpen, rowsBefore]) => {
        const frameClosed = wasOpen && !open;
        const triggerGone = rowsBefore > 0 && rowsNow === 0;
        if (open || (!frameClosed && !triggerGone)) return;
        void nextTick(() => {
            if (document.activeElement !== document.body && document.activeElement !== null) return;
            if (rowsNow > 0) pluginPanelChooserRef.value?.focusTrigger();
            else editorActionHeaderRef.value?.focusTitle();
        });
    },
);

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
        illstMap?.updateSize?.();
        mercMap?.updateSize?.();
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
            illstMap?.updateSize?.();
            mercMap?.updateSize?.();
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
// changedViewpointMode は、採用で視点の変換モードが変わったときの、変わった後の値
const crsAdoptedNotice = ref<{
    crs: string;
    setupKey: string;
    changedViewpointMode?: ViewpointMode;
    fallback?: boolean;
    layerId: string;
    intentSignature: string;
    geometrySignature: string;
    generation: number;
} | null>(null);
const crsAdoptedNoticeVisible = computed(() => {
    const notice = crsAdoptedNotice.value;
    if (!notice) return false;
    const layer = layerTransformState.value.layers.value.find((item) => item.layerId === notice.layerId);
    return !!layer && sameSignature(roundedSignature(layer.intent), notice.intentSignature)
        && sameSignature(layerEditFingerprint(notice.layerId), notice.geometrySignature);
});
const planAAdoptedLayerId = ref<string | null>(null);
const planAFingerprint = ref<string | null>(null);
const planAEditNotice = ref(false);
const crsResidualState = ref<{ rows: ResidualRow[]; scaleMode: ResidualScaleMode }>({ rows: [], scaleMode: '1x' });
let crsResidualSource: VectorSource | null = null;
let crsPreviewSource: VectorSource | null = null;
let crsPreviewLayer: any = null;
let mercPreviewOverlayLayer: any = null;
let lastAppliedRasterSpec: CrsRasterPreviewSpec | null = null;
let crsPreviewRasterToken = 0;

// 推定の入力は WGS84 [lon, lat]（(b)）。層の座標のまま渡さない。
const crsGcpsForEstimate = computed(() => estimateGcpsFromLayer(gcps.value, activeLayerCrs.value));
const crsCurrentSetup = computed(() =>
    layerTransformIntents.value[layerIds.value[currentEditingLayer.value]]?.setup ?? 'legacyV2');
// 試し表示の層以外の、推奨に使ってよい三角網（採用の差し込みと同じ規則）。層ごとに、取れれば三角網・取れなければ undefined。
// 清書や三角網の完成は編集の世代を進めないので、世代とは別の印としてパネルへ渡す（MaplatEditor#335）
const crsOtherLayers = computed(() => {
    const model = layerTransformState.value;
    const editingId = layerIds.value[currentEditingLayer.value];
    return model.layers.value
        .filter((layer) => layer.layerId !== editingId)
        .map((layer) => ({
            layer: layer as TransformLayer,
            tin: tinForViewpointRecommendation(model.getTinState(layer.layerId), incrementalOrigins.has(layer.layerId)),
        }));
});
const crsOtherLayersMark = computed(() => crsOtherLayers.value.map(({ tin }) => tin));
// ほかの層の今の構成での推奨。パネルが、印か世代が変わったときだけ呼ぶ（編集のたびには走らせない）
function crsOtherLayerModes(): ViewpointMode[] {
    return crsOtherLayers.value.map(({ layer, tin }) => recommendedViewpointModeFor(layer, tin));
}
const crsLayerGeometry = computed(() => {
    const layer = layerDocumentAt(currentEditingLayer.value);
    return currentEditingLayer.value === 0
        ? { width: Number(layer?.width) || 0, height: Number(layer?.height) || 0, bounds: undefined }
        : { width: 0, height: 0, bounds: layer?.bounds as number[][] | undefined };
});
const estimateCrsDisabled = computed(() => !crsPanelEstimating.value
    && (gcps.value.length < 3 || !crsGcpsForEstimate.value || !gcpsEditReady.value || alignPhase.value !== 'P0'
        || documentEditsBlocked.value || adoptionInProgress.value));

async function onEstimateCrsClick() {
    if (crsPanelEstimating.value) {
        await crsPanelRef.value?.cancelEstimate();
        return;
    }
    crsPanelVisible.value = true;
    await nextTick();
    await crsPanelRef.value?.runEstimate();
}

function closeCrsPanel() {
    crsPanelVisible.value = false;
    crsPanelEstimating.value = false;
    clearCrsOverlays();
    void nextTick(() => illstMap?.updateSize?.());
}

// 採用は座標と world file を投影し直すので、同じ CRS を採用し直して Undo すると、浮動小数の丸め（相対 1e-12 ほど）
// だけ違う値へ戻る。それを利用者の編集や別の採用と取り違えないよう、署名は許容差つきで比べる（sameSignature）
function roundedSignature(value: unknown): string {
    return JSON.stringify(value);
}
function layerEditFingerprint(layerId: string): string {
    const layer = layerTransformState.value.layers.value.find((item) => item.layerId === layerId);
    return roundedSignature({ gcps: layer?.gcps ?? [], edges: layer?.edges ?? [] });
}

// Plan A 採用後の GCP・対応線編集は自動再計算しない（(d).6）。案内だけ出す。
watch(editGeneration, () => {
    const notice = crsAdoptedNotice.value;
    if (!restoringHistoryDocuments && notice
        && !sameSignature(layerEditFingerprint(notice.layerId), notice.geometrySignature)) {
        clearCrsAdoptionFeedback();
    }
    const layerId = planAAdoptedLayerId.value;
    if (!layerId) {
        planAEditNotice.value = false;
        return;
    }
    const layer = layerTransformState.value.layers.value.find((item) => item.layerId === layerId);
    if (!layer || layer.intent.setup !== 'A') {
        planAEditNotice.value = false;
        return;
    }
    planAEditNotice.value = planAFingerprint.value !== null
        && !sameSignature(layerEditFingerprint(layerId), planAFingerprint.value);
}, { flush: 'sync' });

function clearCrsAdoptionFeedback() {
    crsAdoptedNotice.value = null;
    crsAdoptionDiagnostic.value = null;
    clearOperationNotice('crs-adoption');
}

/** 採用の失敗の理由だけを消す（別の候補・変換の形を選び直したとき。前の対象の失敗を、新しい対象のそばに残さない）。成功の知らせは残す */
function clearCrsAdoptionFailure() {
    const code = crsAdoptionDiagnostic.value?.code;
    if (code === undefined || code === 'setup_fallback') return;
    crsAdoptionDiagnostic.value = null;
    clearOperationNotice('crs-adoption');
}

const crsDiagnosticItems = computed<DiagnosticItem[]>(() => {
    const items: DiagnosticItem[] = [];
    if (crsAdoptedNoticeVisible.value && crsAdoptedNotice.value) {
        items.push({
            key: 'crs-adopted',
            severity: 'success',
            message: t(crsAdoptedNotice.value.fallback ? 'mapedit.crs_adopted_fallback_notice' : 'mapedit.crs_adopted_notice', {
                crs: crsAdoptedNotice.value.crs,
                setup: t(crsAdoptedNotice.value.setupKey),
            }),
        });
        const changed = crsAdoptedNotice.value.changedViewpointMode;
        if (changed) {
            items.push({
                key: 'crs-adopted-viewpoint',
                severity: 'success',
                message: t('mapedit.crs_adopted_viewpoint_mode', {
                    mode: t(changed === 'constant' ? 'mapedit.viewpoint_mode_constant' : 'mapedit.viewpoint_mode_grid'),
                }),
            });
        }
    }
    const diagnostic = crsAdoptionDiagnostic.value;
    if (diagnostic && (diagnostic.code !== 'setup_fallback' || crsAdoptedNoticeVisible.value)) {
        const code = String(diagnostic.code ?? '');
        if (code === 'setup_fallback') {
            items.push({ key: 'crs-fallback', severity: 'warning', message: t('mapedit.crs_setup_fallback_notice') });
        } else if (code === 'core_incompatible' || code === 'unsupported_axis') {
            items.push({ key: 'crs-core', severity: 'danger', message: t('mapedit.crs_core_incompatible') });
        } else {
            items.push({ key: 'crs-reproject', severity: 'danger', message: t('mapedit.crs_reproject_error') });
        }
    }
    for (const entry of layerLoadDiagnostics.value) {
        if (entry?.code === 'yaxis_mismatch') {
            items.push({
                key: `crs-yaxis-${String(entry.layerId ?? '')}`,
                severity: 'warning',
                message: t('mapedit.crs_yaxis_mismatch_rebuild'),
            });
        }
    }
    if (planAEditNotice.value) {
        items.push({ key: 'crs-gcp-edited', severity: 'info', message: t('mapedit.crs_gcp_edited_after_adopt') });
    }
    return items;
});
// パネル内には採用の結果だけを置く。読み込み時の y 軸警告や GCP 編集の案内は全体欄に残す。
const crsPanelAdoptionFeedbackItems = computed(() => crsDiagnosticItems.value.filter((item) =>
    item.key.startsWith('crs-adopted') || item.key === 'crs-fallback'
        || item.key === 'crs-core' || item.key === 'crs-reproject'));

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

function drawCrsResiduals() {
    if (!crsResidualSource || !mercMap) return;
    crsResidualSource.clear();
    const resolution = Number(mercMap.getView?.()?.getResolution?.()) || 1;
    const arrows = residualArrows(crsResidualState.value.rows, crsResidualState.value.scaleMode, resolution);
    for (const arrow of arrows) {
        const line = new Feature({
            geometry: new LineString([arrow.from, arrow.to]),
        });
        line.setStyle(new Style({
            stroke: new Stroke({ color: '#d63384', width: 2 }),
        }));
        crsResidualSource.addFeature(line);
        const dx = arrow.to[0] - arrow.from[0];
        const dy = arrow.to[1] - arrow.from[1];
        const head = new Feature({ geometry: new Point(arrow.to) });
        head.setStyle(new Style({
            image: new RegularShape({
                points: 3,
                radius: 6,
                fill: new Fill({ color: '#d63384' }),
                rotation: Math.atan2(dy, dx) + Math.PI / 2,
                // 矢印の頭は間引かない（札だけを間引く。層は declutter）
                declutterMode: 'none',
            }),
            text: new Text({
                text: t('mapedit.crs_residual_label', {
                    index: arrow.index,
                    meters: arrow.distanceMeters.toFixed(1),
                }),
                font: labelFontStyle,
                offsetY: -12,
                fill: new Fill({ color: '#d63384' }),
                stroke: new Stroke({ color: '#ffffff', width: 3 }),
            }),
        }));
        crsResidualSource.addFeature(head);
    }
}

function onCrsResiduals(payload: { rows: ResidualRow[]; scaleMode: ResidualScaleMode }) {
    crsResidualState.value = payload;
    drawCrsResiduals();
}

async function applyCrsPreviewRaster(spec: CrsRasterPreviewSpec, token: number) {
    if (!mercPreviewOverlayLayer || isUnmounted) return;
    const width = Number(mapData.value.width) || 0;
    const height = Number(mapData.value.height) || 0;
    const delivery = deliveryForSource(mapData.value);
    const url = delivery ? undefined : displayTileUrl(mapData.value.url_);
    if (width <= 0 || height <= 0 || (!delivery && !url)) {
        if (token === crsPreviewRasterToken) mercPreviewOverlayLayer?.setSource?.(null);
        return;
    }
    try {
        const thumbnail = await resolveSourceThumbnail(mapUid.value || mapID.value);
        if (isUnmounted || token !== crsPreviewRasterToken || !mercPreviewOverlayLayer) return;
        const result = await createCrsPreviewRasterSource({
            spec,
            width,
            height,
            url,
            delivery,
            imageExtension: resolveImageExtension(mapData.value),
            attr: mapData.value.attr,
            thumbnail,
        });
        if (isUnmounted || token !== crsPreviewRasterToken || !mercPreviewOverlayLayer) return;
        mercPreviewOverlayLayer.setExtent(result?.extent);
        mercPreviewOverlayLayer.setSource(result?.source ?? null);
    } catch (error) {
        if (token !== crsPreviewRasterToken) return;
        console.warn('[MapEdit] CRS ラスター比較プレビューの生成に失敗しました', error);
        mercPreviewOverlayLayer?.setSource?.(null);
    }
}

function onCrsPreview(payload: CrsPreviewEventPayload) {
    if (!crsPreviewSource || !crsPreviewLayer) return;
    crsPreviewSource.clear();
    crsPreviewLayer.setOpacity(payload.opacity);
    mercPreviewOverlayLayer?.setOpacity?.(payload.opacity);
    if (payload.mode === 'original' || !payload.rasterSpec) {
        crsPreviewRasterToken += 1;
        lastAppliedRasterSpec = null;
        mercPreviewOverlayLayer?.setSource?.(null);
    } else if (payload.rasterSpec !== lastAppliedRasterSpec) {
        const token = ++crsPreviewRasterToken;
        lastAppliedRasterSpec = payload.rasterSpec;
        void applyCrsPreviewRaster(payload.rasterSpec, token);
    }
    if (!payload.geojson) return;
    try {
        const features = new GeoJSON().readFeatures(payload.geojson, { dataProjection: 'EPSG:3857' });
        features.forEach((feature: Feature) => {
            feature.setStyle(new Style({
                fill: new Fill({ color: 'rgba(13, 110, 253, 0.25)' }),
                stroke: new Stroke({ color: '#0d6efd', width: 2 }),
            }));
            crsPreviewSource?.addFeature(feature);
        });
    } catch (error) {
        console.warn('[MapEdit] CRS 比較プレビューの描画に失敗しました', error);
    }
}

function onCrsPanResidual(merc: number[]) {
    mercMap?.getView?.()?.setCenter?.(merc);
}

function clearCrsOverlays() {
    crsPreviewRasterToken += 1;
    lastAppliedRasterSpec = null;
    crsResidualSource?.clear();
    crsPreviewSource?.clear();
    crsPreviewLayer?.setOpacity(0.7);
    mercPreviewOverlayLayer?.setSource?.(null);
    mercPreviewOverlayLayer?.setOpacity?.(0.7);
}

watch([
    tinObject,
    () => tinObjects.value[0],
    () => layerTransformState.value.layers.value[currentEditingLayer.value],
], () => {
    if (historyRestoring.value || !illstSource) return;
    tinResultUpdate();
    gcpsToMarkers();
}, { flush: 'post' });

function reflectActiveLayer(): void {
    const layer = layerTransformState.value.layers.value[currentEditingLayer.value];
    gcps.value = cloneDeep([...(layer?.gcps ?? [])]);
    edges.value = cloneDeep([...(layer?.edges ?? [])]);
}

function selectTinBuildOption<K extends 'strictMode' | 'vertexMode'>(
    key: K, value: TransformLayer['buildOptions'][K], event?: Event,
) {
    const applied = !documentEditsBlocked.value
        && layerTransformState.value.editLayers(layerTransformState.value.layers.value.map(({ layerId, buildOptions }) => ({
            layerId, edit: { buildOptions: { ...buildOptions, [key]: value } },
        })));
    // `:checked` は文書の値が変わらないと描き直されない。拒否されたときは、ブラウザが切り替えた見た目を文書の値へ戻す。
    const input = event?.target;
    if (!applied && input instanceof HTMLInputElement && input.name) {
        const current = layerTransformState.value.layers.value[0]?.buildOptions[key];
        for (const radio of document.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
            if (radio.name === input.name) radio.checked = radio.value === current;
        }
    }
}

const selectEditingLayer = computed({
    get: () => currentEditingLayer.value,
    set: (index: number) => {
        if (documentEditsBlocked.value || !layerIds.value[index]) return;
        const changed = currentEditingLayer.value !== index;
        currentEditingLayer.value = index;
        if (changed) documentEdited();
    },
});

function applyIntentToDocument(document: any, intent: LayerTransformIntent): void {
    delete document.compiled;
    if (intent.setup === 'legacyV2') {
        delete document.crs;
        delete document.tinEnabled;
        delete document.worldFile;
        delete document.outerTransform;
        return;
    }
    document.crs = cloneDeep(intent.crs);
    if (intent.setup === 'A') {
        document.tinEnabled = false;
        document.worldFile = cloneDeep(intent.worldFile);
    } else {
        delete document.tinEnabled;
        // B は大域の world file を層の直下にも控える。保存では、三角網が作れないときだけ書かれる（作れたら compiled が正本）
        if (intent.setup === 'B') document.worldFile = cloneDeep(intent.worldFile);
        else delete document.worldFile;
        delete document.outerTransform;
    }
}

function applyLayerSnapshotToDocuments(snapshot: LayerTransformSnapshot): void {
    const [main, ...sublayers] = snapshot;
    const previous = new Map(sub_maps.value.map((document, index) => [documentLayerIds[index + 1], document]));
    applyIntentToDocument(mapData.value, main.intent);
    mapData.value.gcps = cloneDeep(main.gcps);
    mapData.value.edges = cloneDeep(main.edges);
    mapData.value.strictMode = main.buildOptions.strictMode;
    mapData.value.vertexMode = main.buildOptions.vertexMode;
    // 補完点の地図ごとの切り替え（MaplatEditor#321）は、false のときだけ地図 JSON の最上位に書く
    if (main.buildOptions.supplementPairs === false) mapData.value.supplementPairs = false;
    else delete mapData.value.supplementPairs;
    // 地図最上位の向きは、主図の crs から導いた値（crs の無い旧 V2 は保存されていた値）で書く。
    if (mapData.value.yaxisMode !== undefined) mapData.value.yaxisMode = layerYaxisMode(main);
    sub_maps.value = sublayers.map((layer) => {
        const document = previous.get(layer.layerId) ?? {};
        applyIntentToDocument(document, layer.intent);
        document.gcps = cloneDeep(layer.gcps);
        document.edges = cloneDeep(layer.edges);
        if (layer.bounds !== undefined) document.bounds = cloneDeep(layer.bounds);
        if (layer.importance !== undefined) document.importance = layer.importance;
        if (layer.priority !== undefined) document.priority = layer.priority;
        return document;
    });
    documentLayerIds = snapshot.map(({ layerId }) => layerId);
    mapData.value.sub_maps = sub_maps.value;
    if (currentEditingLayer.value >= snapshot.length) currentEditingLayer.value = 0;
    reflectActiveLayer();
}

// 三角網の差分更新（設定 incrementalEdits。試験段階で既定は切）。切れていれば、保存される三角網は今までと同じ。
async function readIncrementalEditsSetting(): Promise<boolean> {
    const settings = (window as any).settings;
    if (!settings?.get) return false;
    try {
        return normalizeIncrementalEdits(await settings.get('incrementalEdits'));
    } catch {
        return false;
    }
}

// 局所更新の差分が届いたら、描いてある三角形を差分で描き直す（compiled の書き出しと三角網の再構築を待たない）。
function watchLayerDisplay(layerId: string) {
    if (displaySubscriptions.has(layerId)) return;
    displaySubscriptions.set(layerId, editorComputeBackend.onDisplayChange(layerId, (change) => {
        if (change.kind !== 'patch' || layerIds.value[currentEditingLayer.value] !== layerId) return;
        const mesh = editorComputeBackend.displayMesh(layerId);
        if (mesh && meshRenderer.isOneBehind(mesh)) meshRenderer.applyChange(mesh, change.change);
        // 補完点が差分（movedVertices）で動いたときも印を作り直す（未保存の変更には数えない）
        updateSupplementDisplay();
    }));
}

// 編集が止まって一定時間（INCREMENTAL_FINALIZE_IDLE_MS）後に、局所更新で済ませた層を清書する。編集のたびに延ばす。
const incrementalFinalizeIdle = createIdleRunner(() => {
    if (!isUnmounted) void layerTransformState.value.finalizeAll();
}, INCREMENTAL_FINALIZE_IDLE_MS);
function scheduleIncrementalFinalize() {
    if (incrementalOrigins.size === 0 || isUnmounted) incrementalFinalizeIdle.cancel();
    else incrementalFinalizeIdle.schedule();
}
watch([tinStates, editGeneration], scheduleIncrementalFinalize);

async function buildTinForLayerRequest(request: LayerTinRequest): ReturnType<typeof buildEditorLayerTin> {
    const incrementalEdits = await incrementalEditsSetting;
    if (incrementalEdits) watchLayerDisplay(request.layerId);
    return buildEditorLayerTin(request, layerIds.value.indexOf(request.layerId),
        (input, isCurrent) => editorComputeBackend.updateTin(input, isCurrent), {
            incrementalEdits,
            refresh: (input, isCurrent, seed) => editorComputeBackend.refreshTin(input, isCurrent, seed),
            restoreSeed: (layerId) => {
                const seed = restoreSeeds.get(layerId);
                // 外すのは consume（restore を試した結果で種を使い切ったとき。失効した依頼では、次の編集でもう一度使える）
                return seed && { compiled: seed.tin.getCompiled(), layer: seed.layer, consume: () => restoreSeeds.delete(layerId) };
            },
            releaseCandidate: (layerKey) => { void editorComputeBackend.disposeLayer(layerKey); },
            onBuilt: (layerId, origin) => {
                if (origin === 'incremental') incrementalOrigins.add(layerId); else incrementalOrigins.delete(layerId);
                specialMeshLayers.observeBuilt(layerId, origin);
                // 全部組み直した結果で特例が外れ、見ている特例の層が無くなったら、特例の保存の知らせも消す
                if (origin === 'rebuild' && specialMeshLayers.size === 0) clearOperationNotice('mesh-origin');
            },
        });
}

async function adoptCrsEstimation(selection: CrsAdoptionSelection) {
    if (documentEditsBlocked.value || saving.value || preparingSave.value || exporting.value || modalVisible.value) return { status: 'rejected' as const };
    (document.activeElement as HTMLElement | null)?.blur?.();
    clearOperationNotice('crs-adoption');
    crsAdoptionDiagnostic.value = null;
    crsAdoptedNotice.value = null;
    commitPendingBeforeNavigate();
    const targetLayerId = layerIds.value[currentEditingLayer.value];
    const viewpointModeBefore = viewpointModeSelected.value;
    const outcome = await layerTransformState.value.startAdoption(targetLayerId, selection);
    if (outcome.status === 'failed') {
        notifyOperation({ origin: 'crs-adoption', type: 'error', message: t('dataio.error_occurs') });
        crsAdoptionDiagnostic.value = {
            code: outcome.error instanceof CrsReprojectionError
                ? outcome.error.code
                : (outcome.error instanceof Error && (outcome.error.message === 'core_incompatible' || outcome.error.message === 'unsupported_axis')
                    ? outcome.error.message
                    : 'adoption_failed'),
            cause: outcome.error,
        };
        await nextTick();
        crsPanelRef.value?.focusAdoptionFeedback();
        return outcome;
    }
    if (outcome.status === 'adopted') {
        const adoptedLayer = layerTransformState.value.layers.value.find((item) => item.layerId === targetLayerId);
        crsAdoptedNotice.value = {
            crs: `${selection.selected.authority}:${selection.selected.code}`,
            setupKey: setupLabelKey(selection.setup),
            layerId: targetLayerId,
            intentSignature: roundedSignature(adoptedLayer?.intent ?? null),
            geometrySignature: layerEditFingerprint(targetLayerId),
            generation: editGeneration.value,
            ...(viewpointModeSelected.value !== viewpointModeBefore
                ? { changedViewpointMode: viewpointModeSelected.value } : {}),
        };
        if (selection.setup === 'A') {
            planAAdoptedLayerId.value = targetLayerId;
            planAFingerprint.value = layerEditFingerprint(targetLayerId);
        } else {
            planAAdoptedLayerId.value = null;
            planAFingerprint.value = null;
        }
        planAEditNotice.value = false;
        const volatile = layerTransformState.value.getTinState(targetLayerId);
        const diagnostics = volatile && 'diagnostics' in volatile ? volatile.diagnostics : undefined;
        if (diagnostics?.requestedOuterTransform === 'worldFile' && diagnostics?.outerTransform === 'extrapolate') {
            crsAdoptedNotice.value.setupKey = setupLabelKey('C');
            crsAdoptedNotice.value.fallback = true;
            crsAdoptionDiagnostic.value = {
                code: 'setup_fallback', requestedOuterTransform: 'worldFile',
                outerTransform: 'extrapolate', fallbackReason: diagnostics.fallbackReason,
            };
        }
        const finalAdoptedLayer = layerTransformState.value.layers.value.find((item) => item.layerId === targetLayerId);
        if (finalAdoptedLayer && crsAdoptedNotice.value) {
            crsAdoptedNotice.value.intentSignature = roundedSignature(finalAdoptedLayer.intent);
            crsAdoptedNotice.value.geometrySignature = layerEditFingerprint(targetLayerId);
            crsAdoptedNotice.value.generation = editGeneration.value;
        }
        await nextTick();
        crsPanelRef.value?.focusAdoptionFeedback();
    }
    return outcome;
}

const markHistorySaved = () => {
    // 直接確定。保留 origin は破棄せず引き継ぐ
    const pending = cancelPendingSnapshot();
    recordHistorySnapshot(mergeOrigin(pending, ['(direct)', ...snapshotScope()]));
    if (historyStack.value) historyStack.value.save();
};

const draftLifecycle = useAssetDraftLifecycle<MapEditHistoryState>({
    kind: 'map',
    serialize: captureHistoryState,
    shouldPersist: () => isDirty.value,
    apply: restoreHistoryState,
    onRestored: async () => {
        initializeHistoryStack();
        historyStack.value?.markDirty();
        scheduleDraftSync();
        const url = mapData.value.url_;
        if (url) {
            tileHistory.add(url);
            await window.mapedit.setTileHistoryActive(url, true);
        }
    },
});

// 復元時ガード。draft 復元完了後に mapedit:stagingStatus を照会し、
// タイル参照先（staging/tmp）が実在しなければ警告ダイアログを表示する。
// 文言は分岐: savedTilesExist かつ conflict 分岐適用 → draft_already_saved（保存確定直後
// クラッシュでは保存成功済みのため喪失警告は誤誘導）/ それ以外 → draft_tiles_lost（断定形を
// 避けた喪失告知 + 再アップロード誘導）。**mapData は書き換えない**（表示のみ。
// 読み込み側でのデータ改変はしない。下書き自体も破棄しない — GCP・メタデータは再アップロードで
// 完全復旧できる。「黙って消えない」原則）
const warnIfDraftTilesLost = async (viaConflictApply: boolean) => {
    const url_ = mapData.value?.url_ as string | undefined;
    if (!url_) return;
    try {
        const status = await window.mapedit.stagingStatus(url_, mapUid.value || newMapUid || undefined);
        if (!status || status.alive) return;
        const key = viaConflictApply && status.savedTilesExist
            ? 'mapedit.draft_already_saved'
            : 'mapedit.draft_tiles_lost';
        notifyOperation({
            type: 'warning',
            message: t(key),
        });
    } catch (e) {
        console.warn('[MapEdit] stagingStatus check failed:', e);
    }
};

// conflict 分岐の適用は復元時ガードを viaConflictApply=true で通す
const applyConflictDraft = async () => {
    if (documentEditsBlocked.value) return;
    await draftLifecycle.resolveConflict('apply');
    void warnIfDraftTilesLost(true);
};

// 新規 asset の slug 予約成功時に初期 draft を即時保存し、予約のGC保護を確立する。
useInitialDraftPersist({
    slugState: slugFieldState,
    isNewAsset: () => !mapUid.value,
    flushDraft: () => draftLifecycle.flush(),
});

/** F4 同型: 文書の変更で保存時 operation 診断を解消する。復元（履歴の抑止中）の書き込みでは解消しない。 */
function clearSaveOperationError(): void {
    if (!historyRestoring.value && saveOperationError.value) saveOperationError.value = null;
}

const scheduleHistorySnapshot = () => {
    clearSaveOperationError();
    // 抑止中は scheduleWithOrigin が終端廃棄として処理し fn を呼ばない
    // 抑止中の終端廃棄と、非抑止時の再スケジュール（origin 合成）は
    // composable 側が担う。発火時に take-and-clear 済みの origin が届く
    historySuppression.scheduleWithOrigin((origin) => recordHistorySnapshot(origin));
};

/** 下書きの保存の予約。履歴の記録より先に isDirty を評価する点は、従来の watch と同じ。 */
function scheduleDraftSync(): void {
    void nextTick(() => draftLifecycle.schedule(isDirty.value));
}

/**
 * 文書を編集した操作の終端で呼ぶ。履歴 1 段の記録（同じ操作の書き込みは 1 段に畳む）と下書きの保存を予約する。
 * 読み込み・復元・再同期の書き込みでは呼ばない（抑止中に呼ばれたものは scheduleHistorySnapshot が捨てる）。
 */
function documentEdited(): void {
    scheduleHistorySnapshot();
    scheduleDraftSync();
}

const canUndo = computed(() => historyStack.value?.canUndo() ?? false);
const canRedo = computed(() => historyStack.value?.canRedo() ?? false);

// const onOffAttr = ['license', 'dataLicense', 'reference', 'url'];
const langAttr = [...MAP_LANG_ATTRS];

const arrayRoundTo = (array: number[], decimal: number) => {
    const factor = Math.pow(10, decimal);
    return array.map((item) => Math.round(item * factor) / factor);
};

// 地図の上で、掴んで動かしている最中の操作（マーカーの移動・対応線や枠の変形）。掴んでから離すまでは
// 文書に映らないので、プラグインの操作の後の読み直しは、これが空になるまで待たずに「残す」を選ぶ
const activeMapGestures = new Set<object>();
// 文書を丸ごと差し替えた時・古地図の画像の座標の系が替わった時に、その前に始まった地図の上の入力を無効にする。
// 開いたままの右クリックのメニュー（項目は、開いた時の点の番号・線・座標を持つ）は閉じて項目を消し、
// 掴んだままの操作（マーカー・対応線・枠）には印を付けて、離した時に文書へ書かせない
const staleMapGestures = new WeakSet<object>();
const invalidateMapInput = (face: 'both' | 'illst') => {
    for (const menu of face === 'illst' ? [illstContextMenu] : [illstContextMenu, mercContextMenu]) {
        if (!menu) continue;
        menu.closeMenu();
        menu.clear();
    }
    for (const gesture of activeMapGestures) {
        if (face === 'both' || (gesture as any).getMap?.() === illstMap) staleMapGestures.add(gesture);
    }
};
// 2 つの源が、画像の座標と地図の上の座標を同じに対応づけるか（画像の大きさが同じなら同じ）
const sameIllstCoords = (a: any, b: any) =>
    isEqual(a.xy2SysCoord([0, 0]), b.xy2SysCoord([0, 0])) && isEqual(a.xy2SysCoord([1, 1]), b.xy2SysCoord([1, 1]));

// カスタムドラッグインタラクション（旧MaplatEditorの動作を再現）
class Drag extends Pointer {
    coordinate_: number[] | null = null;
    cursor_: string = 'pointer';
    feature_: Feature | null = null;
    previousCursor_: string | undefined = undefined;
    layerFilter: string = 'marker';

    constructor() {
        super({
            handleDownEvent: Drag.prototype.handleDownEvent,
            handleDragEvent: Drag.prototype.handleDragEvent,
            handleMoveEvent: Drag.prototype.handleMoveEvent,
            handleUpEvent: Drag.prototype.handleUpEvent
        });
    }

    handleDownEvent(evt: MapBrowserEvent<any>) {
        if (documentEditsBlocked.value || evt.originalEvent.button === 2) return false;
        const map = evt.map;
        const this_ = this;
        let feature = map.forEachFeatureAtPixel(evt.pixel, (f) => f as Feature, {
            layerFilter(layer) {
                return layer.get('name') === this_.layerFilter;
            }
        });

        if (feature) {
            const geom = feature.getGeometry();
            if (geom && geom.getType() === 'LineString') {
                feature = undefined;
            } else if (feature.get('gcpIndex') === 'home') {
                feature = undefined;
            } else {
                this.coordinate_ = evt.coordinate;
                this.feature_ = feature;
                activeMapGestures.add(this);
                staleMapGestures.delete(this);
                const gcpIndex = feature.get('gcpIndex');
                if (gcpIndex !== 'new') {
                    // リアクティブな状態更新を直接行う（旧実装の vueMap プロパティ経由ではなく）
                    editingID.value = String(Number(gcpIndex) + 1);
                    // 同じ点をもう一度つかんだときも、複数の選択を 1 点の選択に戻す
                    multiSelectedGcps.value = null;
                    clearTextSelection();
                }
            }
        }
        return !!feature;
    }

    handleDragEvent(evt: MapBrowserEvent<any>) {
        if (documentEditsBlocked.value || evt.originalEvent.button === 2 || !this.coordinate_ || !this.feature_) return;

        const deltaX = evt.coordinate[0] - this.coordinate_[0];
        const deltaY = evt.coordinate[1] - this.coordinate_[1];

        const geometry = this.feature_.getGeometry() as SimpleGeometry;
        if (geometry) {
             geometry.translate(deltaX, deltaY);
        }

        this.coordinate_[0] = evt.coordinate[0];
        this.coordinate_[1] = evt.coordinate[1];
    }

    handleMoveEvent(evt: MapBrowserEvent<any>) {
        if (evt.originalEvent.button === 2) return;
        
        // カーソルのポインタスタイル制御
        if (this.cursor_) {
            const map = evt.map;
            const this_ = this;
            const feature = map.forEachFeatureAtPixel(evt.pixel, (f) => f as Feature, {
                layerFilter(layer) {
                    return layer.get('name') === this_.layerFilter;
                }
            });

            const element = evt.map.getTargetElement();
            if (!element) return;
            if (feature) {
                if (element.style.cursor !== this.cursor_) {
                    this.previousCursor_ = element.style.cursor;
                    element.style.cursor = this.cursor_;
                }
            } else if (this.previousCursor_ !== undefined) {
                element.style.cursor = this.previousCursor_;
                this.previousCursor_ = undefined;
            }
        }
    }

    handleUpEvent(evt: MapBrowserEvent<any>) {
        activeMapGestures.delete(this);
        // 掴んでいる間に、文書か座標の系が替わった。掴んだ物は前の物なので、何も書かずに、今の文書の形で描き直す
        if (staleMapGestures.delete(this)) {
            this.coordinate_ = null as any;
            this.feature_ = null;
            gcpsToMarkers();
            return false;
        }
        if (documentEditsBlocked.value || evt.originalEvent.button === 2 || !this.feature_) return false;
        const map = evt.map;
        const isIllst = map === illstMap;
        const feature = this.feature_;
        const geom = feature.getGeometry() as SimpleGeometry;
        
        if (!geom) return false;
        
        let xy = geom.getCoordinates();
        xy = isIllst && illstSource ? arrayRoundTo(illstSource.sysCoord2Xy(xy as number[]) as number[], 2) : arrayRoundTo(xy as number[], 6);
        if (!isIllst) {
            const native = mercatorToCrs(xy, activeLayerCrs.value);
            if (native === false) return false;
            xy = native;
        }

        const gcpIndex = feature.get('gcpIndex');
        if (gcpIndex !== 'new') {
            const index = Number(gcpIndex);
            if (gcps.value[index]) {
                const gcp = gcps.value[index];
                gcp[isIllst ? 0 : 1] = xy;
                gcps.value.splice(index, 1, gcp);
                gcpsToMarkers();
                syncLayerData();
            }
        } else {
            if (newGcp.value) {
                newGcp.value.splice(isIllst ? 0 : 1, 1, xy);
            }
        }
        
        this.coordinate_ = null as any;
        this.feature_ = null;
        return false;
    }
}

// 言語別フィールドの内部表現は常にオブジェクト {lang: text} (多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まり)。
// ロード/保存側(SqliteDataService)で正規化されるが、新規作成直後の初期値や
// 旧形式データに備えてプレーン文字列(=デフォルト言語の値)も防御的に受容する
const localedGet = (key: string, locale: string = currentLang.value) => {
    const lang = mapData.value.lang || 'ja';
    const val = mapData.value[key];
    if (typeof val !== 'object' || val === null) {
        return lang === locale ? (val || '') : '';
    }
    return val[locale] != null ? val[locale] : '';
};

const localedSet = (key: string, value: string) => {
    const lang = mapData.value.lang || 'ja';
    const locale = currentLang.value;
    const current = mapData.value[key];
    if (value == null) value = '';

    // プレーン文字列だった場合もオブジェクト形へ正規化してから編集する
    const val: any =
        typeof current === 'object' && current !== null
            ? current
            : current ? { [lang]: current } : {};
    // 値が変わらない呼び出し（同じ値の再入力）は編集ではない。形の正規化（旧プレーン文字列）は変更に数える
    const changed = val !== current || (value === '' ? locale in val : val[locale] !== value);
    if (value === '') {
        delete val[locale];
    } else {
        val[locale] = value;
    }
    mapData.value[key] = val;
    if (changed) documentEdited();
};

/** 言語別でない欄（ライセンス・出典）の書き込み口。 */
function onMapFieldInput(key: 'license' | 'dataLicense' | 'reference', value: unknown): void {
    if (mapData.value[key] === value) return;
    mapData.value[key] = value;
    documentEdited();
}
const referenceEntry = computed<string>({
    get: () => mapData.value.reference,
    set: (value) => onMapFieldInput('reference', value),
});

const createLangComputed = (key: string) => computed({
    get: () => localedGet(key),
    set: (val: string) => localedSet(key, val)
});

// ローカライズフィールドの computed プロパティ
const title = createLangComputed('title');
const label = createLangComputed('label');
const author = createLangComputed('author');
const era = createLangComputed('era');
const createdAt = createLangComputed('createdAt');
const contributor = createLangComputed('contributor'); // テンプレートでは 'owner' として参照される
const mapper = createLangComputed('mapper');
const attr = createLangComputed('attr');
const dataAttr = createLangComputed('dataAttr');
const licenseNote = createLangComputed('licenseNote');
const dataLicenseNote = createLangComputed('dataLicenseNote');
const description = createLangComputed('description');

// --- IIIF の書誌の写し（Manifest が結び付いている地図だけ） ---
/**
 * 写しの結果（新しい地図データ）を、今の地図データへ鍵ごとに反映する。
 * 地図データそのものは差し替えない（文書の差し替えは setMapDocument だけが行う）。
 * 変わった鍵だけを書き、新しい側で消えた鍵（ライセンスの注記など）は消す。
 */
const patchMapDataFrom = (next: Record<string, any>): void => {
    const current = mapData.value as Record<string, any>;
    let changed = false;
    for (const key of Object.keys(current)) {
        if (!(key in next)) { delete current[key]; changed = true; }
    }
    for (const [key, value] of Object.entries(next)) {
        if (current[key] !== value) { current[key] = value; changed = true; }
    }
    if (changed) documentEdited();
};

const iiifCopyError = ref<string | null>(null);

/** 結び付けの変更は地図のデータを変えるだけ（保存は利用者の「保存」で行う）。 */
const onIiifBindingsChange = (bindings: IiifBindings) => {
    mapData.value.iiif.bindings = bindings;
    documentEdited();
};

/** 写し・写し直しで理由として出せる語（これ以外は共通の文にする）。 */
const IIIF_COPY_FAILURE_REASONS = [
    'fetch-failed',
    'timeout',
    'too-large',
    'not-https',
    'blocked-address',
    'bad-url',
    'not-json',
    'not-manifest',
    'unsupported-version',
    'canvas-not-found',
    'image-service-unavailable',
    'size-mismatch'
];

/**
 * 写し・写し直しの失敗の理由を i18n の鍵にする。
 * 写しは配信ではないので、取り込みの判定の文（配信できません）は使わない。
 */
const iiifCopyFailureKey = (reason: string): string =>
    'iiif_metadata.copy_failed.' + (IIIF_COPY_FAILURE_REASONS.includes(reason) ? reason : 'unknown');

/**
 * Manifest を取り直し、選んだ結び付けで Core に解かせて地図の metadata へ写す。
 * 配信の地図は画像サービスの実画素数も確かめる（画像が差し替わると打った GCP が合わなくなるため）。
 * 写しただけでは保存しない。取得や解決が失敗したら何も変えず、理由を 1 行だけ出す。
 */
const copyIiifFromManifest = async (): Promise<void> => {
    iiifCopyError.value = null;
    const lang = (mapData.value.lang || 'ja') as string;
    try {
        const result = await fetchIiifCopyReply(
            await window.iiifImport.recopy({ manifestUrl: mapData.value.iiif.manifest }),
            mapData.value,
            (args) => window.iiifImport.inspect(args),
        );
        const copied = copyIiifForMap(result, mapData.value);
        if (!copied.ok) {
            iiifCopyError.value = iiifCopyFailureKey(copied.reason);
            return;
        }
        // 写した値と写した時点の控えを、同じ 1 つの新しい地図データに入れる。
        patchMapDataFrom(applyIiifCopy(mapData.value, copied, lang));
    } catch (_error) {
        iiifCopyError.value = 'iiif_metadata.copy_failed.unknown';
    }
};

// --- IIIF の書誌の写し直し ---
const iiifRecopyPlan = ref<IiifRecopyPlanSuccess | null>(null);

/**
 * Manifest を取り直して、いまの値・写した時点の値・新しい値を比べる。
 * 比べるだけで地図は変えない。比べられなかったら理由を 1 行だけ出し、一覧は残さない。
 */
const compareIiifWithManifest = async (): Promise<void> => {
    iiifCopyError.value = null;
    iiifRecopyPlan.value = null;
    try {
        const result = await fetchIiifCopyReply(
            await window.iiifImport.recopy({ manifestUrl: mapData.value.iiif.manifest }),
            mapData.value,
            (args) => window.iiifImport.inspect(args),
        );
        const plan = planIiifRecopy(result, mapData.value);
        if (!plan.ok) {
            iiifCopyError.value = iiifCopyFailureKey(plan.reason);
            return;
        }
        iiifRecopyPlan.value = plan;
    } catch (_error) {
        iiifCopyError.value = 'iiif_metadata.copy_failed.unknown';
    }
};

/** 利用者が選んだ行だけを上書きする（地図を変えるだけで、保存は利用者の「保存」で行う）。 */
const applyIiifRecopied = (selected: Array<{ key: string; lang: string }>): void => {
    if (!iiifRecopyPlan.value) return;
    patchMapDataFrom(applyIiifRecopy(mapData.value, iiifRecopyPlan.value, selected));
    iiifRecopyPlan.value = null;
};

// テンプレート変数名とlangAttrキー名のマッピング
// テンプレート: title, label, author, createAt(=createdAt), era, owner(=contributor), mapper
// v-model="mapData.createAt" → langAttr の createdAt に対応
// v-model="mapData.owner"    → langAttr の contributor に対応

const translationMode = computed(
    () => isTranslationMode(currentLang.value, mapData.value.lang || 'ja'),
);

const setDocumentLanguage = (newLang: LangCode) => {
    const oldLang = (mapData.value.lang || 'ja') as LangCode;
    if (oldLang === newLang) return;
    // 旧プレーン文字列を旧既定言語の値として保全してから、文書既定言語だけを変更する。
    for (const attr of langAttr) {
        const value = mapData.value[attr];
        if (typeof value !== 'object' || value === null) {
            mapData.value[attr] = value ? { [oldLang]: value } : {};
        }
    }
    mapData.value.lang = newLang;
    documentEdited();
};
const isDirty = computed(() => {
    if (historyStack.value) return historyStack.value.isDirty();
    return !isEqual(mapData.value, originalMapData.value);
});
const exporting = ref(false);
const saveState = computed<EditorSaveState>(() => {
    if (saving.value) return 'saving';
    if (draftLifecycle.draftRestored.value) return 'draft-restored';
    return isDirty.value ? 'dirty' : 'saved';
});

if (typeof window !== 'undefined' && (window as any).isE2E) {
    (window as any).testDebug = {
        mapData,
        sub_maps,
        tinObjects,
        isDirty,
        homePosition,
        mercZoom,
        gcps,
        // edge 分割 E2E の状態検証と右クリック座標計算用
        edges,
        illstMapInfo: () => ({ map: illstMap, source: illstSource }),
        // 描いてある、つぶれた三角形の印（両面の範囲。地図の座標）
        collapsedTriangleMarks: () => collapsedTriangleFeatures.map(({ forw, bakw }) => ({
            forw: forw ? [...forw.getGeometry().getExtent()] : null,
            bakw: bakw ? [...bakw.getGeometry().getExtent()] : null,
        })),
        mercMapInfo: () => ({ map: mercMap, source: illstSource }),
        // url_ を E2E 側で設定した後に illstSource を初期化するための再実行口
        loadMapTiles: async () => loadMapTiles(),
        // edge 分割のエラー経路（衝突・edge 未検出）は marker が hit を遮るため UI 右クリックでは
        // 到達不能。実関数を直接駆動して検証するための公開口（実経路そのものを呼ぶ）
        addMarkerOnEdge: (arg: any, map: any) => addMarkerOnEdge(arg, map),
        currentEditingLayer,
        layerIds,
        layerTransformIntents,
        layerBuildOptions,
        editGeneration,
        adoptionInProgress,
        crsPanelCancelCount,
        tinDiagnostics,
        crsAdoptionDiagnostic,
        layerLoadDiagnostics,
        adoptCrsEstimation,
        showHomePosition: () => showHomePosition(),
        changeUiLanguage: (lang: string) => i18next.changeLanguage(lang),
        createCrsPreviewRasterSource,
        saveMapAfterConfirm: () => saveMapAfterConfirm(),
        // 地図データの ZIP 取り込みの入口（実経路そのものを呼ぶ。UI からの自動起動は
        // 新規地図として開き直す道しかないため、開いたままの取り込みはここから駆動する）
        importMap: () => importMap(),
        baseMapFilterRegion,
        estimateHomeFromGcps,
        // タイルソース診断（a）
        tileSourceDebug: () => ({ exchangeCount: illstSourceExchangeCount, key: illstSourceKey }),
        // 試験が testDebug の参照へ直接書いて「利用者の編集」を作るときの履歴の入口（実際の編集操作が呼ぶ documentEdited と同じ）
        documentEdited: () => documentEdited(),
        // 対応点の選択（Editor#86）。選択は画面の状態そのもの。命令は、メニュー・ショートカットが呼ぶ受け手そのもの
        selectedGcpIndices,
        multiSelectedGcps,
        editingID,
        alignPhase,
        newlyAddEdge,
        // 選んだ点の色の判定に使う、描画と同じ定数（色の文字列を試験に写さない）
        gcpFills: { selected: GCP_SELECTED_FILL, normal: GCP_MARKER_FILL },
        handleGcpEditCommand: (command: EditCommand) => handleGcpEditCommand(command),
        // --- 履歴診断 ---
        // UndoStack の pointer/history は private のため、公開 API snapshot() から導出する
        historySnapshot: () => historyStack.value?.snapshot() ?? null,
        historyDebug: () => {
            const snap = historyStack.value?.snapshot();
            return snap
                ? {
                      pointer: snap.pointer,
                      length: snap.history.length,
                      basePointer: snap.basePointer,
                      canUndo: canUndo.value,
                      canRedo: canRedo.value,
                  }
                : null;
        },
        historyJournal: () => historyJournalBuf.map((e) => ({ ...e })),
        historyJournalClear: () => { historyJournalBuf.length = 0; },
        historyMark: (label: string) => { historyPhase = label; },
        // 注入結果の検証用（基点測定前にアサートする）
        historyScopeState: () => ({
            W1: historySuppression.isScopeEnabled('W1'),
            W2: historySuppression.isScopeEnabled('W2'),
            W3: historySuppression.isScopeEnabled('W3'),
            W4: historySuppression.isScopeEnabled('W4'),
            diagEnabled: historyDiagEnabled,
            diagnosticErrors: historySuppression.diagnosticErrorCount(),
        }),
        // mount 後の補助切り替え。基点測定の主経路ではない（W3/W4 には間に合わない）
        setHistoryScopeEnabled: (tag: string, enabled: boolean) =>
            historySuppression.setScopeEnabled(tag, enabled),
        // --- ベースマップ位置合わせの E2E 検証用（読み取りスナップショット） ---
        basemapAlignDebug: () => {
            const rootLayer = mercMap?.getLayers?.()?.item?.(0);
            const layers = rootLayer?.get?.('layers') || rootLayer?.getLayers?.();
            const alignSrc = mercMap?.getSource?.('basemapAlign');
            return {
                phase: alignPhase.value,
                targetMapID: alignTargetMapID.value,
                shifts: JSON.parse(JSON.stringify(baseMapShifts.value)),
                referencePoint: alignReferencePoint.value ? [...alignReferencePoint.value] : null,
                groundTruth: alignGroundTruth.value ? [...alignGroundTruth.value] : null,
                baseLayers: layers?.getArray
                    ? layers.getArray().filter((l: any) => l.get?.('mapID')).map((l: any) => ({
                          mapID: l.get('mapID'),
                          title: l.get('title'),
                          visible: l.getVisible(),
                          mercatorXShift: (l.getSource() as any)?.mercatorXShift || 0,
                          mercatorYShift: (l.getSource() as any)?.mercatorYShift || 0,
                      }))
                    : [],
                alignFeatures: alignSrc
                    ? alignSrc.getFeatures().map((ft: any) => ({
                          kind: ft.get('alignKind'),
                          coord: ft.getGeometry().getCoordinates(),
                      }))
                    : [],
            };
        },
        // 保持値の seed（e2e での分離観測用。表示・適用経路は本物を通る）
        seedBaseMapShifts: (shifts: Record<string, { x: number; y: number }>) => {
            baseMapShifts.value = { ...shifts };
        },
        // レイヤ再構築駆動用
        refreshBaseMapLayers: () => refreshBaseMapLayers(),
    };
}

// 履歴・下書きは、文書の状態の deep watch から導出しない。編集した操作が documentEdited() を呼んで積む
// （参照実装 AppEdit の recordHistory と同じ向き）。対応点・対応線・層の編集は層モデルの commit が積む。

// slug(mapID欄) の live 入力。可用性確認・予約 lifecycle は SlugField 内蔵
// (excludeUid=自 uid で自分の現 slug は「空き」判定 = 資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まりの継承)。履歴・draft は
// documentEdited が積む。
function onMapIDLiveInput(value: string): void {
    if (mapData.value.mapID === value) return;
    mapData.value.mapID = value;
    documentEdited();
}

// --- POIデータタブ配線  ---
// 器は mapData.pois 配列 (無ければ undefined)。順番変更/上書き/解除/追加は
// PoiReferenceEditor が配列ごと差し替えの update:pois で返す。書き込みは onPoisChange が
// documentEdited で履歴を積む。
// undo/redo/reload による mapData 差し替えは :pois prop 経由で表示へそのまま反映される
const poiRefEditor = ref<InstanceType<typeof PoiReferenceEditor> | null>(null);
// mapCanonicalBbox / refreshMapCanonicalBbox は dead code として削除
// （POI spatial は poiSpatialContext へ移行済み、consumer なし）

// 冒頭のガードは AppEdit と同一形。read-only は UI の入口を閉じるだけなので、
// 書き込みの唯一の出口であるここでも未対応形式を弾く (二重防御)。
// 保存形の決定は AppEdit と完全に同一なので、書き込み側の関所 writeDocumentPois
// へ寄せた (恒久指示: 同一扱い処理は共通実装へ徹底)。
function onPoisChange(next: unknown[]) {
    if (documentEditsBlocked.value || !poisGuard.acceptsWrite()) return;
    writeDocumentPois(mapData.value, next, mapData.value.pois);
    documentEdited();
}

// 保留中の編集は「ポインタを動かす前」に確定させる。
// onBeforeFirstScope は W1 スコープ進入直前に flush するが、undo/redo 経路では
// その時点で既に historyStack.undo()/redo() がポインタを動かしているため、flush が
// 移動後の枝へ push して redo 枝を切り捨ててしまう（基点測定で実測）。
// ここで先に確定させれば、undo は「確定済みの直前状態」へ正しく戻る。
const commitPendingBeforeNavigate = () => {
    commitHistorySnapshot();
};

const restoreHistoryNavigation = async (direction: 'undo' | 'redo') => {
    if (documentEditsBlocked.value || !historyStack.value) return;
    commitPendingBeforeNavigate();
    navigationRestoreState = undefined;
    let restored: boolean;
    restoringHistoryDocuments = true;
    try {
        restored = await withoutHistoryAsync('W1', () => {
            const result = layerTransformState.value[direction]();
            if (!result.restored || !navigationRestoreState) return false;
            restoreHistoryDocuments(navigationRestoreState);
            return true;
        });
    } finally {
        restoringHistoryDocuments = false;
    }
    // 履歴の位置が動いたので、下書きの保存の要否を取り直す（undo で振出しに戻れば下書きを外す）
    if (restored) scheduleDraftSync();
    if (restored) await syncRestoredTiles();
};

const performUndo = () => restoreHistoryNavigation('undo');
const performRedo = () => restoreHistoryNavigation('redo');

const onHistoryKeydown = (event: KeyboardEvent) => {
    // CSV の確認の画面を開いている間は、文書の操作（元に戻す・やり直す・保存・コピーなど）を止める。
    // 画面の中の欄のテキストの編集（元に戻すなど）は、ブラウザの動きのまま
    if (gcpCsvDialog.value) return;
    if (documentEditsBlocked.value) {
        if (event.metaKey || event.ctrlKey || event.key === 'Tab') event.preventDefault();
        return;
    }
    if (poiRefEditor.value?.pickerOpen || mapImagePickerVisible.value) return; // 選択画面表示中はグローバルキーを抑止
    if (!(event.metaKey || event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
        event.preventDefault();
        if (!saving.value && !exporting.value && isDirty.value && !saveError.value) void saveMap();
        return;
    }
    if (isEditableElement(event.target as Element | null)) return;
    // 切り取り・コピー・貼り付け・すべて選択: 地図の画面では対応点に効かせる（キー入力はここ、右クリックのメニューは handleGcpEditCommand へ）。
    // 受けないとき（地図の画面以外・モーダルの表示中など）は何もせず、メニューの役割（role）によるネイティブの編集へ回る。
    // 画面の文字が選ばれているあいだのコピー・切り取りも、画面の文字のものとしてネイティブへ回す（ラベルや説明文をコピーできるように）
    const editCommand: EditCommand | undefined = !event.shiftKey && !event.altKey ? editCommandOfKey(key) : undefined;
    if (editCommand && gcpCommandsClaimed() && !leavesToNative(editCommand, window.getSelection())) {
        event.preventDefault();
        void handleGcpEditCommand(editCommand);
        return;
    }
    if (saving.value || exporting.value) return;
    if (key === 'z' && event.shiftKey) {
        event.preventDefault();
        performRedo();
    } else if (key === 'z') {
        event.preventDefault();
        performUndo();
    } else if (key === 'y') {
        event.preventDefault();
        performRedo();
    }
};

let removeMainProcessListener: (() => void) | undefined;
let stopWatchingFieldEntries: (() => void) | undefined;

const onMainProcessMessage = (message: string) => {
    if (documentEditsBlocked.value) return;
    if (gcpCsvDialog.value) return; // CSV の確認の画面を開いている間は、メニューからの元に戻す・やり直すも止める
    if (poiRefEditor.value?.pickerOpen || mapImagePickerVisible.value) return; // 選択画面表示中はグローバルキーを抑止
    // 編集可能フィールドにフォーカス中はネイティブのテキスト undo が対象
    // (App.vue のグローバルリスナーが実行済み。セッション undo は発動しない)
    if (isEditableElement(document.activeElement)) return;
    if (saving.value || exporting.value) return;
    if (message === 'menu:undo') {
        performUndo();
    } else if (message === 'menu:redo') {
        performRedo();
    }
};

/**
 * 旧実装 computed.displayTitle 相当（map.js L.123）
 * タイトル空のフォールバックは EditorActionHeader 共通(editor_ui.untitled)へ一元化
 */
const displayTitle = computed(() => {
    const title = mapData.value.title;
    if (!title) return '';
    if (typeof title !== 'object') return title;
    const lang = mapData.value.lang || 'ja';
    return title[lang] || '';
});

// 旧実装由来の zenHankakuLength（全角=2/半角=1 で最大30=全角15文字）は削除した。
// 1.0.0 の凍結契約 によりタイトルの文字数制限を撤廃したため参照が 0 になる。

/**
 * 旧実装 computed.blockingGcpsError 相当（map.js L.289）
 * いずれかのレイヤーで tooLinear / pointsOutside の場合 true
 */
const blockingGcpsError = computed(() =>
    tinObjects.value.reduce((prev: boolean, tin: any) =>
        tin === 'tooLinear' || tin === 'pointsOutside' || prev, false)
);

/**
 * 旧実装 computed.error 相当（map.js L.268）
 * 保存ボタン無効化の判定に使う。null = エラーなし、object = エラーあり
 * 旧実装: error || !dirty → 保存ボタン disabled
 */
const saveError = computed(() => {
    const err: Record<string, string> = {};

    // --- mapID (一意性は SlugField + 保存時 confirmForSave が担う。ここは形式検証のみ) ---
    const id = mapData.value.mapID as string | undefined;
    if (id == null || id === '') {
        err['mapID'] = 'mapedit.error_set_mapid';
    } else if (!id.match(/^[\d\w_-]+$/)) {
        err['mapID'] = 'mapedit.error_mapid_character';
    }

    // --- title（タイトル必須）---
    // 長さ制限（全角15文字）は 1.0.0 の凍結契約 により撤廃した。必須検証のみ残す。
    // 表示ラベル(label)は任意項目であり検証しない
    const rawTitle = mapData.value.title;
    if (rawTitle == null || rawTitle === '') {
        err['title'] = t('mapmodel.no_title');
    }

    // --- attr（地図画像コピーライト必須）---
    // 旧データの既存欠落は警告扱いで編集を許す。新規保存または保存済み値を空にする操作は拒否。
    if (lacksRequiredAttribution(mapData.value) && (!mapUid.value || !lacksRequiredAttribution(originalMapData.value))) {
        err['attr'] = t('mapmodel.image_copyright');
    }

    // --- GCPブロッキングエラー（tooLinear / pointsOutside）---
    if (blockingGcpsError.value) {
        err['blockingGcpsError'] = 'blockingGcpsError';
    }

    return Object.keys(err).length > 0 ? err : null;
});
const legacyAttributionWarning = computed(() =>
    !!mapUid.value && lacksRequiredAttribution(originalMapData.value) && lacksRequiredAttribution(mapData.value)
);

// 旧実装 map.js L.169-171
// IIIF から配信する地図は url_ を持たない ∴ 配信先（検査を通ったもの）でも表示できる。
const hasAllowedDelivery = (md: any): boolean =>
    !!md?.delivery && typeof md.delivery.url === 'string' && isAllowedDeliveryUrl(md.delivery.url);
// IIIF のまま配る地図か（delivery を持つ）。この地図の画像・大きさ・タイルは IIIF の配信先（info.json）で
// 決まるので、タイルの URL・画像の登録・拡張子は入力させない（理由は i で出す）
const iiifDeliveryMap = computed(() => typeof mapData.value?.delivery?.url === 'string');
// プラグインが登録の表に載せた、地図画像の選び元。表は合成部品の中からだけ読む（登録の出入りは表の知らせで届く）
const mapImageSources = usePluginSources({ place: 'mapImage', mapUid: () => mapUid.value || newMapUid });
// IIIF のまま配る地図の画像の差し替えは、選び元が 1 つ以上ある時だけ許す。この値は、ボタンの見え方のための物
// （表の知らせまで古い）。関数の中で入口を判断する時は、直前に mapImageSources.open() で読み直す
const mapUploadBlocked = computed(() => iiifDeliveryMap.value && mapImageSources.sources.value.length === 0);
const mapImagePickerVisible = ref(false);
// 選び元が 0 になったら、選ぶ画面ごと閉じる
watch(() => mapImageSources.sources.value.length === 0, (none) => {
    if (none) mapImagePickerVisible.value = false;
});
// 欄ごとの、今、結びついた値（欄の data-pending-entry の名前と同じ）。字として結んだ欄は字を、
// 数として結んだ欄（v-model.number）は値そのものを返す（数なら、欄の字を数に読んで比べる）。
// 読み直しの「入れてよいか」で、欄を出るまで確定しない欄に打っている字が残っていないかを見る
const committedFieldText: Record<string, () => string | number> = {
    tileUrl: () => String(mapData.value?.url ?? ''),
    editingX: () => editingX.value ?? '',
    editingY: () => editingY.value ?? '',
    editingLong: () => editingLong.value ?? '',
    editingLat: () => editingLat.value ?? '',
};
// プラグインが登録の表に載せた、この画面のヘッダーの操作（登録があるときだけ出る）。保存済みの地図
// （uid がある）だけを聞く。登録の出入りは表の知らせで届くので、ここでは読み直さない
const mapActions = usePluginActions({
    place: 'mapEdit.header',
    targetKind: 'map',
    // 保存していない変更・保存の用意と途中・確定して着地を待っているタイルの URL が在る間は、
    // 実行で失わせない（先に保存させる）
    isClean: () => !(isDirty.value || saving.value || preparingSave.value || pendingTileUrlCommits.value > 0),
    isSameTarget: (uid) => mapUid.value === uid,
    // 保存していない変更は無く、置きかけの対応点・対応線だけを残した時は、何が残っているかと次の手を言う
    // （その時、この画面の保存の状態は「保存済み」で、置きかけはほかのタブに在る）
    keptDetail: () =>
        !isDirty.value && !saving.value && (newGcp.value !== undefined || newlyAddEdge.value !== undefined)
            ? t('plugin_action.kept_pending_placement', { tab: t('editor_ui.tabs.gcps') })
            : undefined,
    // 済んだら、保存版を読み直す道（reloadFromStore）で地図を開き直す（操作で画像の配り方が変わることがある）
    refresh: async (uid) => {
        // 実行の間に画面を離れたら、離れた先で読み直さない
        if (isUnmounted) return 'kept';
        // 読み直してよいか。記録を待っている編集を先に履歴へ確定させてから、編集中の状態なら読み直さない
        const canInsert = () => {
            if (isUnmounted || mapUid.value !== uid) return false;
            // 記録を待っている編集を、先に履歴へ確定させる（Undo の前と同じ）
            commitHistorySnapshot();
            // 保存していない変更・保存の途中・履歴の復帰中は、読み直さない
            if (isDirty.value || saving.value || preparingSave.value || documentEditsBlocked.value) return false;
            // 置きかけの対応点・引きかけの対応線がある時も、読み直さない
            if (newGcp.value !== undefined || newlyAddEdge.value !== undefined) return false;
            // マーカーを掴んで動かしている・対応線や枠を変形している最中も、読み直さない
            if (activeMapGestures.size > 0) return false;
            // 確定したタイルの URL が着地するまで待っている間も、読み直さない
            if (pendingTileUrlCommits.value > 0) return false;
            // 欄を出るまで確定しない欄に打っている字がある時も、読み直さない（見るだけで、確定も書き込みもしない）
            return !hasPendingFieldEntry(document.activeElement, committedFieldText);
        };
        // 読み直せなかったら投げる（usePluginActions が、済んだことと読み直せなかったことを知らせる）
        const result = await reloadFromStore(canInsert);
        if (!result) throw new Error('reload after the action failed');
        // 編集中の状態を残した時は、下書きの基点も動かさない
        if (result === 'kept') {
            keptSinceAction = true;
            // この後に出る知らせは中身を押し下げる。打っていた欄（字を打てる要素）が見える範囲の外へ出たら、
            // 知らせが描かれた後に見える所へ戻す。ボタンなどに焦点が在る時は、送らない
            setTimeout(() => {
                const focused = document.activeElement;
                if (!isUnmounted && isEditableElement(focused)) revealInScroller(focused);
            }, 0);
            return 'kept';
        }
        // 操作でホストが保存版を書き換え、revision が進むことがある。下書きの基点を読み直した版へ
        // 進めないと、次の編集の下書きが古い基点で残り、開き直しで競合の画面が出る
        // （保存の成功の後と同じ rebase。実行の前は保存済みで下書きは無い）
        if (isUnmounted || mapUid.value !== uid) return 'reloaded';
        draftLifecycle.rebase(uid, revision.value ?? null);
        // タイルを待つ間に着地した編集の下書きは、前の基点で書かれている。新しい基点で書き直す。
        // 未保存の変更が無い時は flush しない: その時の flush は下書きの後始末で、「元に戻す」で
        // 保存済みの所へ戻った後の「やり直す」が使う、登録した画像の一時の置き場まで消す
        if (isDirty.value) await draftLifecycle.flush();
        return 'reloaded';
    },
});
watch(mapUid, (uid) => mapActions.setVisible(uid ? [uid] : []), { immediate: true });
// ヘッダーに出す操作（出さないものを除く）。押せないものは、理由を 1 つ持つ
const mapHeaderActions = computed(() => {
    const uid = mapUid.value;
    return mapActions.actions.value.flatMap((action) => {
        const state = mapActions.stateOf(action.name, uid);
        return state.shown ? [{ ...action, state }] : [];
    });
});
const gcpsEditReady = computed(() =>
    !!(mapData.value.width && mapData.value.height && (mapData.value.url_ || hasAllowedDelivery(mapData.value)))
);

// 旧実装 map.js L.165-168
const imageExtensionCalc = computed(() => {
    if (mapData.value.imageExtension) return mapData.value.imageExtension;
    if (mapData.value.width && mapData.value.height) return 'jpg';
    return undefined;
});

// mainLayerHash: 旧実装 map.js L.248-254 に準拠（crypto-browserify polyfill 経由で SHA1）
// 休眠パネル専用（削除禁止・地図からのタイル生成へ転用予定）
const mainLayerHash = computed(() => {
    const tin = tinObjects.value[0];
    if (!tin || typeof tin === 'string') return undefined;
    try {
        return sha1(JSON.stringify(tin.getCompiled()));
    } catch {
        return undefined;
    }
});

// 旧実装 map.js L.211-213
// 休眠パネル専用（削除禁止・地図からのタイル生成へ転用予定）
const wmtsDirty = computed(() => mapData.value.wmtsHash !== mainLayerHash.value);

// 対応点（GCP）から、生成に使える三角網ができているか（生成できない理由の 1 つめ）
const mercTinReady = computed(() => {
    const tin = tinObjects.value[0];
    if (mapData.value.tinEnabled === false) return false;
    return !!(mainLayerHash.value && tin && typeof tin === 'object' && tin.strict_status === 'strict');
});
// この地図から作ったメルカトルタイルのセットで、タイルの実体があるもの（使えるもの）が 1 つ以上あるか。null は確認中
// （ベースマップを削除するとタイルは消えるが、地図の wmtsHash は残る。「最新の状態で生成済み」だけで止めると、
//  タイルが 1 つも無いのに作り直せなくなる）
const mercHasUsableSet = ref<boolean | null>(null);
// 生成できない理由。無ければ null。対応点が未完了と、最新の状態で生成済みは、別の理由として分けて出す
const mercGenerateBlockReason = computed<'gcp' | 'up-to-date' | null>(() => {
    if (!mercTinReady.value) return 'gcp';
    // タイルのあるセットが無いときは、地図が変わっていなくても作れる
    if (!wmtsDirty.value && mercHasUsableSet.value !== false) return 'up-to-date';
    return null;
});

// 旧実装 map.js L.172-175 (Tin.STATUS_STRICT = 'strict')
// 休眠パネル専用（削除禁止・地図からのタイル生成へ転用予定）
const wmtsEditReady = computed(() => mercGenerateBlockReason.value === null);

const normalizeImportance = (arr: any[]) => {
    const zeroIndex = arr.indexOf(0);
    arr.forEach((item, index) => {
        if (index === zeroIndex) return;
        item.importance = zeroIndex - index;
    });
};

const normalizePriority = (arr: any[]) => {
    arr.forEach((item, index) => {
        item.priority = arr.length - index;
    });
};

// --- Submap Computeds ---
const importanceSortedSubMaps = computed(() => {
    const array = [...sub_maps.value];
    array.push(0 as any); // 0 represents the main map
    return array.sort((a, b) => {
        const ac = a === 0 ? 0 : a.importance;
        const bc = b === 0 ? 0 : b.importance;
        return (ac < bc ? 1 : -1);
    });
});

const prioritySortedSubMaps = computed(() => {
    const array = [...sub_maps.value];
    return array.sort((a, b) => (a.priority < b.priority ? 1 : -1));
});

const canUpImportance = computed(() => {
    // 旧実装 map.js L.314-318 に準拠（メインレイヤーも含めて判定）
    const most = importanceSortedSubMaps.value[0];
    const mostImportance = most === 0 ? 0 : most.importance;
    return importance.value !== mostImportance;
});

const canDownImportance = computed(() => {
    // 旧実装 map.js L.319-323 に準拠
    const least = importanceSortedSubMaps.value[importanceSortedSubMaps.value.length - 1];
    const leastImportance = least === 0 ? 0 : least.importance;
    return importance.value !== leastImportance;
});

const canUpPriority = computed(() => {
    if (currentEditingLayer.value === 0) return false;
    const mostPriority = prioritySortedSubMaps.value[0]?.priority;
    const currentMap = sub_maps.value[currentEditingLayer.value - 1];
    return currentMap && currentMap.priority !== mostPriority;
});

const canDownPriority = computed(() => {
    if (currentEditingLayer.value === 0) return false;
    const leastPriority = prioritySortedSubMaps.value[prioritySortedSubMaps.value.length - 1]?.priority;
    const currentMap = sub_maps.value[currentEditingLayer.value - 1];
    return currentMap && currentMap.priority !== leastPriority;
});

let illstMap: any = null;
let illstSource: any = null;
let mercMap: any = null;
// let mercSource: any = null;
// 地図面の contextmenu とベースマップの切り替えはモード制御で
// 実行時に enable/disable・renderPanel を呼ぶため、インスタンス参照を保持する
let illstContextMenu: any = null;
let mercContextMenu: any = null;
let baseMapSwitcher: BaseMapSwitcher | null = null;

// 札に出す名前（今の選択）
const currentBaseMapLabel = (): string => {
    const tms = baseMapList.value.find((x: any) => x.mapID === currentBaseMapID.value);
    if (!tms) return String(currentBaseMapID.value || '');
    return resolveBaseMapLayerMetadata(tms, currentLang.value).title || String(tms.mapID);
};

// 選択が変わったら札の名前を書き直す（切り替えは change:visible から currentBaseMapID が追随する）
watch(currentBaseMapID, () => baseMapSwitcher?.refreshLabel());

// json/bounds レイヤーの VectorSource 参照キャッシュ（MaplatMap.getSource() 経由では取得できない）
let illstJsonSource: VectorSource | null = null;
let illstBoundsSource: VectorSource | null = null;
let mercJsonSource: VectorSource | null = null;
let mercBoundsSource: VectorSource | null = null;
// 補完点の印の VectorSource（MaplatEditor#321）。GCP の marker 層と分け、選択・ドラッグ・削除の対象にしない
let illstSupplementSource: VectorSource | null = null;
let mercSupplementSource: VectorSource | null = null;
// 三角網の表示部品（外挿四辺形・補助頂点・内分点）の VectorSource（MaplatEditor#321）。同じく選択・ドラッグの対象外
let illstTinDecorSource: VectorSource | null = null;
let mercTinDecorSource: VectorSource | null = null;
// 折れ点（人が打つ・対応線の頂点。用語集 bend-point）の印の VectorSource。対応線の Modify の対象（edges）とは分ける
let illstBendPointSource: VectorSource | null = null;
let mercBendPointSource: VectorSource | null = null;
/** 折れ点の印。対応線と同じ色の不透明の点に、白の halo と濃い灰の細線（凡例と同じ出どころ） */
const bendPointStyle = haloPointStyles(BEND_POINT_COLOR, BEND_POINT_RADIUS);
// 補完点のツールチップを消す viewport の pointerleave リスナーの後始末（ol@10 は Map の 'pointerleave' を流さない）
let supplementLeaveCleanups: Array<() => void> = [];

const labelFontStyle = GCP_LABEL_FONT;

const getTextWidth = ( _text: string | number, _fontStyle: string ) => {
  const canvas = document.createElement( "canvas" );
  const context = canvas.getContext( "2d" );
  if (!context) return 0;
  context.font = _fontStyle;
  const metrics = context.measureText( String(_text) );
  return metrics.width;
}

const edgesClear = () => {
    if (illstMap && illstMap.getSource('edges')) {
        illstMap.getSource('edges').clear();
    }
    if (mercMap && mercMap.getSource('edges')) {
        mercMap.getSource('edges').clear();
    }
    illstBendPointSource?.clear();
    mercBendPointSource?.clear();
};

function worldFileSurfaceAt(index: number): WorldFileSurface | null {
    const layer = layerDocumentAt(index);
    if (layer?.tinEnabled !== false || !layer.crs || !layer.worldFile) return null;
    try {
        const crs: CrsObject = layer.crs;
        return new WorldFileSurface({
            crs, worldFile: layer.worldFile, projectionEngine: projectionEngineForCrs(crs),
            ...(index === 0
                ? { wh: [Number(layer.width) || 0, Number(layer.height) || 0] }
                : { bounds: layer.bounds }),
        });
    } catch {
        return null;
    }
}

function layerCoordTargetAt(index: number): LayerCoordTarget {
    return { surface: worldFileSurfaceAt(index), tin: tinObjects.value[index], crs: layerDocumentAt(index)?.crs };
}

function transformMercatorToXy(mercator: number[], index: number): number[] | false {
    return transformMercatorToXyIn(mercator, layerCoordTargetAt(index));
}

function transformXyToMercator(xy: number[], index: number): number[] | false {
    return transformXyToMercatorIn(xy, layerCoordTargetAt(index));
}

const gcpsToMarkers = () => {
    edgesClear();

    // 既存マーカーをクリア
    const illstSourceMarker = illstMap?.getSource('marker') as VectorSource;
    const mercSourceMarker = mercMap?.getSource('marker') as VectorSource;

    if (illstSourceMarker) illstSourceMarker.clear();
    if (mercSourceMarker) mercSourceMarker.clear();

    const addMarkerToMap = (pt1: number[] | undefined, pt2: number[] | undefined, index: number | string, _isCurrentEditing: boolean) => {
        const _isEditing = typeof index === 'number' && currentEditingLayer.value !== 0 && currentEditingLayer.value !== (gcps.value[index] ? gcps.value[index][2] : 0);
        if (_isEditing) { /* console.log("Currently editing this layer"); */ }
        
        let iconStyle: Style;
        if (index === 'home') {
             // ホームマーカー（赤い家のアイコン。凡例と同じ SVG）
             iconStyle = new Style({ image: new Icon({ src: svgDataUrl(HOME_MARKER_SVG), anchor: [0.5, 1] }) });
        } else {
             // 通常 GCP マーカー（ラベル付き吹き出し形状。凡例と同じ SVG）
             const isEdgeStart = index === newlyAddEdge.value;
             const fillColor = isEdgeStart ? GCP_EDGE_START_FILL
                 : (typeof index === 'number' && selectedGcpSet.value.has(index)) ? GCP_SELECTED_FILL : GCP_MARKER_FILL;
             const label = String(typeof index === 'number' ? index + 1 : (newGcp.value ? newGcp.value[2] : 'New'));
             iconStyle = gcpMarkerStyle(label, fillColor);
        }

        if (illstSourceMarker && pt1 && illstMap && illstSource) {
            illstMap.setMarker(illstSource.xy2SysCoord(pt1), { gcpIndex: index }, iconStyle, 'marker');
        }

        if (mercSourceMarker && pt2 && mercMap) {
            mercMap.setMarker(pt2, { gcpIndex: index }, iconStyle, 'marker');
        }
    };

    // 既存の全 GCP をマーカーとして追加
    gcps.value.forEach((gcp, index) => {
        const mercator = crsToMercator(gcp[1], activeLayerCrs.value);
        addMarkerToMap(gcp[0], mercator === false ? undefined : mercator, index, currentEditingLayer.value === gcp[2]);
    });

    // 未確定 GCP（新規追加中）があれば追加
    if (newGcp.value) {
        const native = newGcp.value[1];
        const mercator = native ? crsToMercator(native, activeLayerCrs.value) : undefined;
        addMarkerToMap(newGcp.value[0], mercator === false ? undefined : mercator, 'new', true);
    }
    
    // ホームポジションマーカーを追加
    // 旧実装 homeToMarkers() に準拠: mercMap は常に表示、illstMap は TIN が valid な場合のみ逆変換で表示
    if (homePosition.value) {
        const merc = transform(homePosition.value, 'EPSG:4326', 'EPSG:3857');
        const transformed = transformMercatorToXy(merc, 0);
        const illstXy = transformed === false ? undefined : transformed;
        addMarkerToMap(illstXy as any, merc, 'home', false);
    }

    // エッジ（ドロネー境界線）を描画
    edges.value.forEach((edge, _i) => {
        const gcp1 = gcps.value[edge[2][0]];
        const gcp2 = gcps.value[edge[2][1]];
        if (!gcp1 || !gcp2) return;
        
        const illst1 = illstSource.xy2SysCoord(gcp1[0]);
        const illst2 = illstSource.xy2SysCoord(gcp2[0]);
        // ui-map-overlay-proposal §5-7: 対応線（編集中の図形）に縁取りを付ける
        const style = haloLineStyles(CORRESPONDING_LINE_COLOR, CORRESPONDING_LINE_WIDTH);

        const nativeCoords = [gcp1[1], ...edge[1], gcp2[1]];
        const mercCoords = nativeCoords.map((node: number[]) => crsToMercator(node, activeLayerCrs.value));
        if (mercCoords.some((coord: number[] | false) => coord === false)) return;
        const mercLine = {
            geometry: new LineString(mercCoords as number[][]),
            startEnd: edge[2]
        };

        const illstCoords = [illst1];
        edge[0].forEach((node: any) => illstCoords.push(illstSource.xy2SysCoord(node)));
        illstCoords.push(illst2);
        const illstLine = {
            geometry: new LineString(illstCoords),
            startEnd: edge[2]
        };

        if (illstMap && illstMap.setFeature) illstMap.setFeature(illstLine, style, 'edges');
        if (mercMap && mercMap.setFeature) mercMap.setFeature(mercLine, style, 'edges');

        // 折れ点（人が打った面だけに出す。相手の面の位置は内分点として updateSupplementDisplay が描く）
        const addBendPoint = (source: VectorSource | null, coord: number[]) => {
            const feature = new OlFeature({ geometry: new Point(coord) });
            feature.setStyle(bendPointStyle);
            source?.addFeature(feature);
        };
        illstCoords.slice(1, -1).forEach((coord: number[]) => addBendPoint(illstBendPointSource, coord));
        (mercCoords as number[][]).slice(1, -1).forEach((coord) => addBendPoint(mercBendPointSource, coord));
    });
};

// 旧実装 map.js L.413-415: errorStatus が strict/loose かつ homePosition が未設定の場合のみ
const enableSetHomeIllst = computed(() =>
    !homePosition.value && (mapData.value.tinEnabled === false
        ? worldFileSurfaceAt(0) !== null
        : errorStatus.value === 'strict' || errorStatus.value === 'loose')
);

// 旧実装 map.js L.416-418: homePosition が未設定の場合のみ
const enableSetHomeMerc = computed(() => !homePosition.value);

// ---- ホーム位置（視点の変換。MaplatEditor#335） ----
// 層 0（主図）を指定した MaplatTransform の視点の変換で求める。作り置きは、編集の世代・清書の済み・視点の変換モード・
// 主図の三角網がすべて同じ間だけ使い回す（編集のたびには作らない）。
const homeViewpointTransforms = createViewpointTransformCache();

/** 主図の三角網が、いま保存してよい形でそろっているか（作り直しの途中・清書の前ではないか）。 */
function homeTinSettled(): boolean {
    return layerTransformState.value.getTinState('main')?.status !== 'stale' && !incrementalOrigins.has('main');
}

/** 主図の三角網の作り直しと清書を待つ。待つ間に地図を開き直したら false。 */
async function settleHomeTin(): Promise<boolean> {
    const model = layerTransformState.value;
    // 作り直しの途中なら、その依頼の完了を待つ（同じ世代の依頼は 1 つにまとまる）
    if (model.getTinState('main')?.status === 'stale') await model.requestTin('main');
    if (incrementalOrigins.has('main')) await model.finalizeLayer('main');
    return !isUnmounted && layerTransformState.value === model && homeTinSettled();
}

function homeViewpointTransform() {
    const model = layerTransformState.value;
    const state = model.getTinState('main');
    if (state?.status !== 'ready' || !homeTinSettled()) return undefined;
    const viewpointMode = viewpointModeSelected.value;
    const maxxy = Number(illstSource?._maxxy) || undefined;
    return homeViewpointTransforms.get({
        model, editGeneration: model.editGeneration.value,
        finalized: layerIds.value.map((layerId) => !incrementalOrigins.has(layerId)),
        viewpointMode, tin: state.tin, maxxy,
    }, () => createHomeViewpointTransform(model.capture()[0], state.tin, viewpointMode, maxxy));
}

// 旧実装 mapedit.js L.366-392: ホームポジションの位置へ両地図のビューを移動する
const showHomePosition = async () => {
    if (!homePosition.value || !mercMap) return;
    const mercView = mercMap.getView();
    const merc = transform(homePosition.value, 'EPSG:4326', 'EPSG:3857');
    const zoom = mercZoom.value ?? 14;
    mercView.setCenter(merc);
    mercView.setZoom(zoom);

    if ((worldFileSurfaceAt(0) || errorStatus.value === 'strict' || errorStatus.value === 'loose') && illstSource && illstMap) {
        if (!homeTinSettled() && !await settleHomeTin()) return;
        const map = homeViewpointTransform();
        if (!map) return;
        const view = imageViewFromHome(map, { center: merc, zoom }, mercMap.getSize());
        if (!view) return;
        const illstView = illstMap.getView();
        illstView.setCenter(view.center);
        illstView.setZoom(view.zoom);
        illstView.setRotation(0);
        mercView.setRotation(-view.rotation);
    }
};

// 旧実装 mapedit.js L.349-353: ホームポジションを削除する
const removeHomePosition = () => {
    if (documentEditsBlocked.value) return;
    homePosition.value = undefined;
    mercZoom.value = undefined;
    mapData.value.homePosition = undefined;
    mapData.value.mercZoom = undefined;
    documentEdited();
    gcpsToMarkers();
};

// 旧実装 mapedit.js L.1423-1441: イラストマップの現在表示領域をホームポジションとして設定
const setHomeIllst = async () => {
    if (documentEditsBlocked.value) return;
    if (!illstMap || !illstSource || (!worldFileSurfaceAt(0) && (!tinObjects.value[0] || typeof tinObjects.value[0] === 'string'))) return;
    // 押したときの表示を使う（三角網を待つ間に画面を動かしても変えない）
    const illstView = illstMap.getView();
    const view = { center: illstView.getCenter() as number[], zoom: illstView.getZoom() as number };
    const size = illstMap.getSize() as number[] | undefined;
    if (!homeTinSettled()) {
        if (!await settleHomeTin() || documentEditsBlocked.value) return;
    }
    const map = homeViewpointTransform();
    if (!map) return;
    const home = homeFromImageView(map, view, size);
    if (!home) return;

    const longlat = transform(home.center, 'EPSG:3857', 'EPSG:4326');
    homePosition.value = longlat;
    mapData.value.homePosition = cloneDeep(longlat);
    mercZoom.value = home.zoom;
    mapData.value.mercZoom = home.zoom;
    documentEdited();
    gcpsToMarkers();
};

const setHomeMerc = () => {
    if (documentEditsBlocked.value) return;
    const view = mercMap.getView();
    const longlat = transform(view.getCenter(), 'EPSG:3857', 'EPSG:4326');
    const zoom = view.getZoom();
    
    homePosition.value = longlat;
    mercZoom.value = zoom;
    
    // mapData に反映して isDirty を確実に発火させる
    mapData.value.homePosition = cloneDeep(longlat);
    mapData.value.mercZoom = zoom;
    documentEdited();
    gcpsToMarkers();
};

// GCP 重心と bbox fit zoom を homePosition / mercZoom に一発設定する推定アクション
function estimateHomeFromGcps() {
    if (documentEditsBlocked.value) return;
    if (!gcps.value || gcps.value.length === 0) return;
    const points: [number, number][] = [];
    for (const gcp of gcps.value) {
        const native = gcp?.[1];
        if (Array.isArray(native) && typeof native[0] === 'number' && typeof native[1] === 'number') {
            const lonLat = crsToLonLat(native, activeLayerCrs.value);
            if (lonLat !== false) points.push(lonLat);
        }
    }
    const result = computeBboxAndCentroid(points);
    if (!result) return;
    const { bbox, centroid } = result;
    const zoom = estimateZoomForBbox(bbox);
    homePosition.value = centroid;
    mercZoom.value = zoom;
    mapData.value.homePosition = cloneDeep(centroid);
    mapData.value.mercZoom = zoom;
    documentEdited();
    gcpsToMarkers();
}

const syncLayerData = () => {
    if (documentEditsBlocked.value) return;
    const layerId = layerIds.value[currentEditingLayer.value];
    if (layerId) layerTransformState.value.editLayer(layerId, { gcps: gcps.value, edges: edges.value });
};

const addNewMarker = (arg: any, map: any) => {
  if (documentEditsBlocked.value) return;
  const number = gcps.value.length + 1;
  const coord = arg.coordinate;
  const isIllst = map === illstMap;

  if (isIllst) {
    const boundsFeature = illstBoundsSource?.getFeatures()[0];
    if (boundsFeature) {
        const geom = boundsFeature.getGeometry();
        if (geom && !geom.intersectsCoordinate(coord)) {
            return;
        }
    }
  }

  let xy = isIllst ? arrayRoundTo(illstSource.sysCoord2Xy(coord), 2) : arrayRoundTo(coord, 6);
  if (!isIllst) {
    const native = mercatorToCrs(xy, activeLayerCrs.value);
    if (native === false) return;
    xy = native;
  }

  if (!newGcp.value) {
    const labelWidth = getTextWidth( number, labelFontStyle ) + 10;
    const iconSVG = gcpMarkerSvg(String(number), labelWidth, GCP_PENDING_FILL);

    const iconStyle = new Style({
      "image": new Icon({
        "src": `data:image/svg+xml,${encodeURIComponent(iconSVG)}`,
        "anchor": [0.5, 1]
      })
    });

    map.setMarker(coord, { gcpIndex: 'new' }, iconStyle);

    if (isIllst) {
       newGcp.value = [xy, undefined, number];
    } else {
       newGcp.value = [undefined, xy, number];
    }
  } else if ((isIllst && !newGcp.value[0]) || (!isIllst && !newGcp.value[1])) {
    if (isIllst) { newGcp.value[0] = xy; } else { newGcp.value[1] = xy; }
    const newPoint = [newGcp.value[0], newGcp.value[1], currentEditingLayer.value];
    gcps.value.push(newPoint);
    
    // 再描画前に保留中のマーカーをクリア
    newGcp.value = undefined;
    editingID.value = String(gcps.value.length);
    gcpsToMarkers();
    syncLayerData();
  }
};

// 未確定 GCP（gcpIndex === 'new'）の待機解除を、面に依存しない共通実装 1 本へ寄せる。
// 未確定マーカーは片面にしか存在しない（gcpsToMarkers の addMarkerToMap は座標が入っている面にしか
// setMarker しない）ため、待っている側の面で map.getSource('marker') から 'new' を引くと undefined が
// 返り、removeMarker 先頭の marker.get('gcpIndex') が TypeError になっていた。
// gcpsToMarkers() は両面の marker ソースを clear して状態から置き直すため、newGcp を落としてから
// 呼べば removeFeature を面ごとに呼ぶ必要がない ∴ 面非依存になる。
// 終状態は現行 removeMarker の 'new' 経路と同一（newGcp / editingID / newlyAddEdge / 再描画）。
const cancelPendingNewGcp = () => {
    newGcp.value = undefined;
    editingID.value = '';
    newlyAddEdge.value = undefined;
    gcpsToMarkers();
};

// 旧実装 old/frontend/src/mapedit.js:328-343 pairingMarker の parity 復元。
// 両面のビューを当該 GCP の対応点へセンタリングする（ズームは illst = maxZoom - 1 / merc = 17）。
// 表示専用であり GCP データを変更しない（既存前例: showHomePosition）。
const pairingMarker = (arg: any) => {
    const marker = arg.data.marker;
    const gcpIndex = marker.get('gcpIndex');
    if (gcpIndex === 'new' || gcpIndex === 'home') return;
    const gcp = gcps.value[Number(gcpIndex)];
    if (!gcp || !illstMap || !mercMap || !illstSource) return;
    const illstView = illstMap.getView();
    const mercView = mercMap.getView();
    const mercator = crsToMercator(gcp[1], activeLayerCrs.value);
    if (mercator === false) return;
    illstView.setCenter(illstSource.xy2SysCoord(gcp[0]));
    mercView.setCenter(mercator);
    illstView.setZoom(illstSource.maxZoom - 1);
    mercView.setZoom(17);
};

const removeMarker = (arg: any) => {
  if (documentEditsBlocked.value) return;
  const marker = arg.data.marker;
  const gcpIndex = marker.get('gcpIndex');
  if (gcpIndex === 'new') {
    // 改修後、この分岐へ到達する UI 経路は無い（マーカー削除は F0 × 確定済みマーカーに
    // しか出ず、'new' は必ず F1 / F2 に入る）。黙って消さず、共通実装への委譲として残す。
    cancelPendingNewGcp();
    return;
  }
  // 接続エッジを削除し、インデックスを繰り下げる（切り取りと同じ実装）
  removeGcpsAt(gcps.value, edges.value, [Number(gcpIndex)]);

  gcpsToMarkers();
  syncLayerData();
  editingID.value = '';
  newlyAddEdge.value = undefined;
};

// --- 対応点の選択・切り取り・コピー・貼り付け（Editor#86） ---
// 編集メニューの 4 命令（とそのショートカット）が、地図の編集の画面では対応点に効く。
//  - 運ぶもの: 選んだ対応点と、選んだ点どうしを結ぶ対応線（折れ点つき）。入れ物は OS のクリップボードの文字列（JSON）。
//  - 貼り付け先: 同じ地図の同じ層・別の層・別の地図（別の窓）。編集中の層の末尾に足す。層の CRS が違えば経緯度を経由して変換し、
//    貼り先の画像の外に出る点・変換できない点は貼らない（件数を知らせる）。
//  - 位置: 貼り先に同じ位置（紙の座標）の対応点がある間は、画面で右下へ GCP_PASTE_STEP_PX ずつずらす（同じ位置に重ねない）。
//    切り取りのあとは元の点が無いので、元の位置に戻る。
//  - 切り取り・貼り付けは層の編集 1 回（syncLayerData）＝ Undo/Redo 1 段。保存済みの判定・下書きは層の編集に乗る。
const GCP_CLIPBOARD_ORIGIN = 'gcp-clipboard';
const gcpNotice = (type: 'info' | 'success' | 'warning', message: string) =>
    notifyOperation({ origin: GCP_CLIPBOARD_ORIGIN, type, message });

/**
 * 対応点の吹き出しの Style。ラベル（番号）と色ごとに 1 つを使い回す（貼り付けのたびに全部の印を作り直しても、
 * SVG と Icon を点の数だけ作り直さない。同じ Style は同じ画像として 1 回だけ読み込まれる）
 */
const gcpMarkerStyleCache = new Map<string, Style>();
const gcpMarkerStyle = (label: string, fill: string): Style => {
    const key = `${label}\u0000${fill}`;
    let style = gcpMarkerStyleCache.get(key);
    if (!style) {
        if (gcpMarkerStyleCache.size > 4000) gcpMarkerStyleCache.clear();
        style = new Style({
            image: new Icon({ src: svgDataUrl(gcpMarkerSvg(label, getTextWidth(label, labelFontStyle) + 10, fill)), anchor: [0.5, 1] }),
        });
        gcpMarkerStyleCache.set(key, style);
    }
    return style;
};

/** 選択を表す吹き出しの色を、地図の上の既存の印へ今の選択どおりに付け替える（印は作り直さない。つかんでいる最中の印を壊さない）。色が同じ印は触らない */
const restyleGcpMarkers = () => {
    for (const map of [illstMap, mercMap]) {
        const source = map?.getSource('marker') as VectorSource | undefined;
        if (!source) continue;
        for (const feature of source.getFeatures()) {
            const index = feature.get('gcpIndex');
            if (typeof index !== 'number') continue;
            const fill = index === newlyAddEdge.value ? GCP_EDGE_START_FILL
                : selectedGcpSet.value.has(index) ? GCP_SELECTED_FILL : GCP_MARKER_FILL;
            const style = gcpMarkerStyle(String(index + 1), fill);
            if (feature.getStyle() !== style) feature.setStyle(style);
        }
    }
};
watch(selectedGcpIndices, restyleGcpMarkers);

/** この画面が編集メニューの命令を受けられるか。地図の画面で、位置合わせ・対応点の置きかけ・対応線の作図の途中ではないとき */
const gcpCommandsClaimed = () =>
    !isUnmounted && activeTab.value === 'gcps' && !crsPanelVisible.value && !saving.value && !exporting.value
    && !modalVisible.value && !mercModalVisible.value && !gcpCsvDialog.value && !showBaseMapRegionModal.value && !showPoiRegionModal.value
    && !mapExportOptionsVisible.value && !(poiRefEditor.value?.pickerOpen || mapImagePickerVisible.value);
const gcpCommandBusyReason = (): boolean =>
    alignPhase.value !== 'P0' || newGcp.value !== undefined || newlyAddEdge.value !== undefined;

const selectAllGcps = (): void => {
    if (gcps.value.length === 0) {
        gcpNotice('info', t('mapedit.gcp_select_none'));
        return;
    }
    editingID.value = '';
    multiSelectedGcps.value = gcps.value.map((_, index) => index);
    clearTextSelection();
    gcpNotice('success', t('mapedit.gcp_select_all_done', { count: gcps.value.length }));
};

/** 選んだ対応点を OS のクリップボードへ入れる。入れた点の番号（0 起点）を返す。選んでいなければ知らせて null */
const copySelectedGcps = async (): Promise<number[] | null> => {
    const indices = selectedGcpIndices.value;
    if (indices.length === 0) {
        gcpNotice('info', t('mapedit.gcp_nothing_selected'));
        return null;
    }
    const crs = activeLayerCrs.value;
    const payload = buildGcpPayload(gcps.value, edges.value, indices, crs, (native) => crsToLonLat(native, crs));
    if (payload.gcps.length === 0) {
        gcpNotice('info', t('mapedit.gcp_nothing_selected'));
        return null;
    }
    await window.editCommands.writeClipboardText(serializeGcpPayload(payload));
    return indices;
};

const copyGcps = async (): Promise<void> => {
    const indices = await copySelectedGcps();
    if (indices) gcpNotice('success', t('mapedit.gcp_copy_done', { count: indices.length, numbers: formatGcpNumbers(indices.map((i) => i + 1)) }));
};

const cutGcps = async (): Promise<void> => {
    if (documentEditsBlocked.value) return;
    const indices = await copySelectedGcps();
    if (!indices) return;
    // クリップボードへ書く間に、画面が替わった・編集できなくなった・選択が変わったときは消さない（貼り付けと同じ確かめ）
    if (documentEditsBlocked.value || !gcpCommandsClaimed() || gcpCommandBusyReason()
        || !isEqual(selectedGcpIndices.value, indices)) return;
    const numbers = formatGcpNumbers(indices.map((i) => i + 1));
    removeGcpsAt(gcps.value, edges.value, indices);
    editingID.value = '';
    multiSelectedGcps.value = null;
    newlyAddEdge.value = undefined;
    gcpsToMarkers();
    syncLayerData();
    gcpNotice('success', t('mapedit.gcp_cut_done', { count: indices.length, numbers }));
};

/** 紙の座標を、画面で px 右下へずらす（地図が無いときはそのまま） */
const shiftIllstXy = (xy: number[], px: number): [number, number] => {
    const view = illstMap?.getView();
    if (!view || !illstSource || px === 0) return [xy[0], xy[1]];
    const res = view.getResolution() || 1;
    const sys = illstSource.xy2SysCoord(xy);
    const moved = illstSource.sysCoord2Xy([sys[0] + px * res, sys[1] - px * res]);
    return Number.isFinite(moved[0]) && Number.isFinite(moved[1]) ? arrayRoundTo(moved, 2) as [number, number] : [xy[0], xy[1]];
};
/** 貼った点が今の表示範囲に 1 つも入らないとき、両方の地図を貼った点の真ん中へ動かして見えるようにする（文書は変えない） */
const revealPastedGcps = (indices: number[]) => {
    if (!illstMap || !mercMap || !illstSource || indices.length === 0) return;
    const sums = { illst: [0, 0], merc: [0, 0] };
    let mercCount = 0;
    const inView = { illst: false, merc: false };
    for (const index of indices) {
        const gcp = gcps.value[index];
        const sys = illstSource.xy2SysCoord(gcp[0]);
        sums.illst[0] += sys[0]; sums.illst[1] += sys[1];
        const size = illstMap.getSize();
        if (size && containsCoordinate(illstMap.getView().calculateExtent(size), sys)) inView.illst = true;
        const merc = crsToMercator(gcp[1], activeLayerCrs.value);
        if (merc === false) continue;
        sums.merc[0] += merc[0]; sums.merc[1] += merc[1]; mercCount++;
        const mercSize = mercMap.getSize();
        if (mercSize && containsCoordinate(mercMap.getView().calculateExtent(mercSize), merc)) inView.merc = true;
    }
    if (!inView.illst) illstMap.getView().setCenter([sums.illst[0] / indices.length, sums.illst[1] / indices.length]);
    if (!inView.merc && mercCount > 0) mercMap.getView().setCenter([sums.merc[0] / mercCount, sums.merc[1] / mercCount]);
};

const pasteGcps = async (): Promise<void> => {
    if (documentEditsBlocked.value) return;
    const text = await window.editCommands.readClipboardText().catch(() => '');
    const payload = parseGcpPayload(text);
    if (!payload) {
        gcpNotice('info', t('mapedit.gcp_paste_empty'));
        return;
    }
    if (payload.gcps.length > GCP_PASTE_MAX_POINTS) {
        gcpNotice('warning', t('mapedit.gcp_paste_too_many', { total: payload.gcps.length, max: GCP_PASTE_MAX_POINTS }));
        return;
    }
    // クリップボードを読む間に、画面が替わった・編集できなくなった場合は貼らない
    if (documentEditsBlocked.value || !gcpCommandsClaimed() || gcpCommandBusyReason()) return;
    const crs = activeLayerCrs.value;
    const layerIndex = currentEditingLayer.value;
    const sameCrs = isEqual(payload.crs, crs);
    /** 貼り先の層の座標へ。変換できない点・経緯度として桁違いの値（1e300 など）は false */
    const nativeOf = (native: [number, number], lonLat: [number, number] | null): [number, number] | false => {
        const converted = sameCrs ? native : lonLat ? lonLatToCrs(lonLat, crs) : false;
        return converted !== false && isUsableLonLat(crsToLonLat(converted, crs)) ? converted : false;
    };
    const width = Number(mapData.value.width);
    const height = Number(mapData.value.height);
    const insideImage = (xy: [number, number]) =>
        !(Number.isFinite(width) && width > 0 && (xy[0] < 0 || xy[0] > width))
        && !(Number.isFinite(height) && height > 0 && (xy[1] < 0 || xy[1] > height));

    // 貼り先の層へ変換した座標（ずらす前）。貼れない点は null
    const base = payload.gcps.map((item) => {
        const native = nativeOf(item.native, item.lonLat);
        return native === false || !insideImage(item.pixel) ? null : { pixel: item.pixel, native };
    });
    const pastable = base.filter((item): item is { pixel: [number, number]; native: [number, number] } => item !== null);
    const skipped = base.length - pastable.length;
    if (pastable.length === 0) {
        gcpNotice('warning', t('mapedit.gcp_paste_skipped_all', { count: skipped }));
        return;
    }

    // 紙のずれ（画面で px）に対する地理のずれは、元の点のまわりの局所の縮尺（いちばん近い参照の対から作る写像）で求める。
    // 地図の面の表示（拡大・位置）には依らない。ただし参照が 1 点しか無い・同じ位置の点ばかりのとき（点が 0〜1 点の層）は
    // 局所の写像が作れないので、地理のずれは地図の面の今の表示の縮尺（画面 1 px あたりの地理の量）で決める（ずらしたことを知らせる）。
    // 対応点が一直線の層は相似に落ちるので、縦横の縮尺が違う地図では紙と地理のずれが厳密には対応しないことがある。
    // 参照は、この層の既存の対応点と、貼る点そのもの。層の三角網は使わない（三角網の外へずらすと外側の補間になり、ずれが対応しなくなる）
    const mercOfNative = (native: number[]) => {
        const merc = crsToMercator(native, crs);
        return merc === false ? null : merc as [number, number];
    };
    const refs: GcpRefPair[] = [];
    for (const gcp of gcps.value) {
        const geo = (gcp[2] ?? 0) === layerIndex ? mercOfNative(gcp[1]) : null;
        if (geo) refs.push({ pixel: gcp[0] as [number, number], geo });
    }
    for (const item of pastable) {
        const geo = mercOfNative(item.native);
        if (geo) refs.push({ pixel: item.pixel, geo });
    }
    const fits = pastable.map((item) => localDelta(refs, item.pixel));
    let usedViewScale: boolean;
    /** 紙の座標 pixel と、層の座標 native の対を、shiftPx（画面の px）ずらしたときの位置。求められなければ null。
     * 局所の写像（fit）が無いときは、地理を地図の面の表示の縮尺で右下（画面）へずらす */
    const moveBy = (pixel: [number, number], native: [number, number], shiftPx: number, fit: ReturnType<typeof localDelta>) => {
        if (shiftPx === 0) return { pixel, native, merc: mercOfNative(native) };
        const movedPixel = shiftIllstXy(pixel, shiftPx);
        const merc = mercOfNative(native);
        if (!merc) return null;
        if (!fit) usedViewScale = true;
        const delta = fit
            ? fit([movedPixel[0] - pixel[0], movedPixel[1] - pixel[1]])
            : [shiftPx * (mercMap?.getView().getResolution() || 1), -shiftPx * (mercMap?.getView().getResolution() || 1)];
        const movedMerc: [number, number] = [merc[0] + delta[0], merc[1] + delta[1]];
        const movedNative = mercatorToCrs(movedMerc, crs);
        if (movedNative === false || !isUsableLonLat(crsToLonLat(movedNative, crs))) return null;
        return { pixel: movedPixel, native: movedNative as [number, number], merc: movedMerc };
    };
    const placeAt = (step: number) => {
        const placed = pastable.map((item, k) => moveBy(item.pixel, item.native, step * GCP_PASTE_STEP_PX, fits[k]));
        return placed.every((item) => item !== null) ? placed as NonNullable<(typeof placed)[number]>[] : null;
    };

    // 同じ位置（紙・地理のどちらでも）に既存の対応点が無い段を決める。重なりの許容は画面で 2px 分
    const probe = shiftIllstXy(pastable[0].pixel, 2);
    const mercResolution = mercMap?.getView().getResolution() || 1;
    const spotsOf = (item: { pixel: [number, number]; merc: [number, number] | null }): GcpSpot => ({ pixel: item.pixel, geo: item.merc });
    const step = findPasteStep(
        gcps.value.map((gcp): GcpSpot => ({ pixel: gcp[0] as [number, number], geo: mercOfNative(gcp[1]) })),
        (n) => placeAt(n)?.map(spotsOf) ?? null,
        {
            pixel: Math.max(0.5, Math.abs(probe[0] - pastable[0].pixel[0]), Math.abs(probe[1] - pastable[0].pixel[1])),
            geo: 2 * mercResolution,
        },
        insideImage,
    );
    const shift = step * GCP_PASTE_STEP_PX;
    usedViewScale = false;
    const placed = placeAt(step) ?? placeAt(0)!;
    const pointsUsedViewScale = usedViewScale;

    const newIndexOf = new Map<number, number>();
    let droppedBends = 0;
    let order = 0;
    base.forEach((item, sourceIndex) => {
        if (!item) return;
        newIndexOf.set(sourceIndex, gcps.value.length);
        const moved = placed[order++];
        gcps.value.push([moved.pixel, moved.native, layerIndex]);
    });
    for (const edge of payload.edges) {
        const from = newIndexOf.get(edge.from);
        const to = newIndexOf.get(edge.to);
        if (from === undefined || to === undefined) continue;
        const [a, b] = from < to ? [from, to] : [to, from];
        if (edges.value.some((existing) => existing[2][0] === a && existing[2][1] === b)) continue;
        // 折れ点は紙と地理の対。1 つでも変換できない・ずらせない・ずらした先が画像の外に出る対応線は、折れ点なしの直線として貼る
        const bends = edge.pixelBends.length === edge.nativeBends.length
            ? edge.pixelBends.map((pixelBend, k) => {
                const native = nativeOf(edge.nativeBends[k].native, edge.nativeBends[k].lonLat);
                if (native === false) return null;
                const moved = moveBy(pixelBend, native, shift, localDelta(refs, pixelBend));
                return moved && insideImage(moved.pixel) ? moved : null;
            })
            : [null];
        const keepBends = bends.every((bend) => bend !== null);
        if (!keepBends && edge.pixelBends.length > 0) droppedBends++;
        const flip = from > to;
        const pixelBends = keepBends ? bends.map((bend) => bend!.pixel) : [];
        const geoBends = keepBends ? bends.map((bend) => bend!.native) : [];
        edges.value.push([flip ? pixelBends.reverse() : pixelBends, flip ? geoBends.reverse() : geoBends, [a, b]]);
    }

    const pastedIndices = [...newIndexOf.values()];
    editingID.value = '';
    multiSelectedGcps.value = pastedIndices.length === 1 ? null : pastedIndices;
    if (pastedIndices.length === 1) editingID.value = String(pastedIndices[0] + 1);
    gcpsToMarkers();
    syncLayerData();
    revealPastedGcps(pastedIndices);
    const numbers = formatGcpNumbers(pastedIndices.map((index) => index + 1));
    const message = [
        t('mapedit.gcp_paste_done', { count: pastedIndices.length, numbers }),
        step !== 0 ? t(pointsUsedViewScale ? 'mapedit.gcp_paste_shifted_view' : 'mapedit.gcp_paste_shifted') : '',
        droppedBends > 0 ? t('mapedit.gcp_paste_bends_dropped') : '',
        skipped > 0 ? t('mapedit.gcp_paste_skipped', { count: skipped }) : '',
    ].filter(Boolean).join(' ');
    gcpNotice(skipped > 0 ? 'warning' : 'success', message);
};

/** 対応点への命令（切り取り・コピー・貼り付け・すべて選択）を受ける。キー入力と右クリックのメニューから呼ばれる。受けられない画面（地図の画面以外・選択画面の表示中など）は false を返してネイティブの編集へ戻す */
const handleGcpEditCommand = async (command: EditCommand): Promise<boolean> => {
    if (!gcpCommandsClaimed()) return false;
    if (gcpCommandBusyReason()) {
        gcpNotice('warning', t('mapedit.gcp_clipboard_busy'));
        return true;
    }
    if (command === 'selectAll') selectAllGcps();
    else if (command === 'copy') await copyGcps();
    else if (command === 'cut') await cutGcps();
    else await pasteGcps();
    return true;
};

const edgeStartMarker = (arg: any) => {
    if (documentEditsBlocked.value) return;
    const marker = arg.data.marker;
    const gcpIndex = marker.get('gcpIndex');
    if (gcpIndex !== 'new') {
        newlyAddEdge.value = Number(gcpIndex);
        gcpsToMarkers();
    }
};

const edgeEndMarker = (arg: any) => {
    if (documentEditsBlocked.value) return;
    const marker = arg.data.marker;
    const gcpIndex = Number(marker.get('gcpIndex'));
    if (newlyAddEdge.value !== undefined) {
        const edgeIndices = [newlyAddEdge.value, gcpIndex].sort((a, b) => a - b);
        newlyAddEdge.value = undefined;
        // 同じエッジが既に存在しないか確認
        const exists = edges.value.some(e => e[2][0] === edgeIndices[0] && e[2][1] === edgeIndices[1]);
        if (!exists) {
            edges.value.push([[], [], edgeIndices]);
            gcpsToMarkers();
            syncLayerData();
        } else {
            console.warn("Edge already exists");
        }
    }
};

const removeEdge = (arg: any) => {
    if (documentEditsBlocked.value) return;
    const startEnd = arg.data.startEnd;
    if (!startEnd) return;
    const idx = edges.value.findIndex(e => e[2][0] === startEnd[0] && e[2][1] === startEnd[1]);
    if (idx >= 0) {
        edges.value.splice(idx, 1);
        gcpsToMarkers();
        syncLayerData();
    }
};

// 対応線上への対応点作成（旧版 mapedit.js:405-489 addMarkerOnEdge の移植）。
// 計算部は src/utils/edgeSplitMath.ts の純粋関数へ分離し、ここでは座標丸め・
// エラー診断・gcps/edges mutation・再描画を担う。現行契約への適合差分:
// (a) gcps は3要素 [illst, mercator, layer]、(b) syncLayerData() で永続化、
// (c) エラー診断（EDGE_NOT_FOUND/ZERO_LENGTH/GCP_COLLISION/INVALID_COORDINATE_ARRAY）
const edgeOperationError = ref<string | null>(null);

const addMarkerOnEdge = (arg: any, map: any) => {
    if (documentEditsBlocked.value) return;
    edgeOperationError.value = null;
    const edgeGeom = arg.data.edge;
    const isIllst = map === illstMap;
    const coord = edgeGeom.getGeometry().getClosestPoint(arg.coordinate);
    // 座標丸めは旧版と同じ式（illst: 小数2桁 / mercator: 小数6桁）
    let xy = isIllst ? arrayRoundTo(illstSource.sysCoord2Xy(coord), 2) : arrayRoundTo(coord, 6);
    if (!isIllst) {
        const native = mercatorToCrs(xy, activeLayerCrs.value);
        if (native === false) return;
        xy = native;
    }
    const startEnd = edgeGeom.get('startEnd');
    const edgeIndex = edges.value.findIndex(e => e[2][0] === startEnd[0] && e[2][1] === startEnd[1]);
    if (edgeIndex < 0) {
        console.warn('[edge-split] EDGE_NOT_FOUND', startEnd);
        edgeOperationError.value = t('mapedit.edge_error_not_found');
        return;
    }
    const edge = edges.value[edgeIndex];
    const gcp1 = gcps.value[startEnd[0]];
    const gcp2 = gcps.value[startEnd[1]];
    const result = edgeSplit({
        thisNodes: isIllst ? edge[0] : edge[1],
        thatNodes: isIllst ? edge[1] : edge[0],
        thisEnd1: gcp1[isIllst ? 0 : 1],
        thisEnd2: gcp2[isIllst ? 0 : 1],
        thatEnd1: gcp1[isIllst ? 1 : 0],
        thatEnd2: gcp2[isIllst ? 1 : 0],
        xy,
    });
    if (!result.ok) {
        if (result.code === 'EDGE_ZERO_LENGTH') {
            console.warn('[edge-split] EDGE_ZERO_LENGTH', startEnd);
            edgeOperationError.value = t('mapedit.edge_error_zero_length');
        } else {
            console.error('[edge-split] INVALID_COORDINATE_ARRAY', startEnd);
        }
        return;
    }
    const newGcpPoint: [number[], number[]] = [
        isIllst ? xy : result.thatXy,
        isIllst ? result.thatXy : xy,
    ];
    // 座標丸め衝突: 丸め後の新 GCP が既存 GCP と同座標なら mutation なし
    const collision = gcps.value.some((gcp) =>
        Math.hypot(gcp[0][0] - newGcpPoint[0][0], gcp[0][1] - newGcpPoint[0][1]) < 1e-8 &&
        Math.hypot(gcp[1][0] - newGcpPoint[1][0], gcp[1][1] - newGcpPoint[1][1]) < 1e-8,
    );
    if (collision) {
        console.warn('[edge-split] GCP_COLLISION', newGcpPoint[0], newGcpPoint[1]);
        return;
    }
    gcps.value.push([newGcpPoint[0], newGcpPoint[1], currentEditingLayer.value]);
    const newGcpIndex = gcps.value.length - 1;
    editingID.value = String(newGcpIndex + 1);
    edges.value.splice(edgeIndex, 1, [
        isIllst ? result.thisPrevNodes : result.thatPrevNodes,
        isIllst ? result.thatPrevNodes : result.thisPrevNodes,
        [startEnd[0], newGcpIndex],
    ]);
    edges.value.push([
        isIllst ? result.thisLastNodes : result.thatLastNodes,
        isIllst ? result.thatLastNodes : result.thisLastNodes,
        [newGcpIndex, startEnd[1]],
    ]);
    gcpsToMarkers();
    syncLayerData();
};

const createContextMenu = (map: any) => {
  const contextmenu = new ContextMenu({
    width: 170,
    defaultItems: false,
    items: [],
    clampWithinVisibleBounds: () => panelFrame.value !== null,
  });
  
  contextmenu.on('beforeopen', (evt: any) => {
    // 領域外でのコンテキストメニュー抑制 (オリジナルの動作)
    if (map === illstMap) {
        const boundsFeature = illstBoundsSource?.getFeatures()[0];
        if (boundsFeature) {
            const geom = boundsFeature.getGeometry();
            if (geom && !geom.intersectsCoordinate(evt.coordinate)) {
                return false; 
            }
        }
    }
  });

  contextmenu.on('open', (evt: any) => {
    contextmenu.clear();

    // P1 / P2 の間は地理面の右クリックが F0 / F1 / F2 のいずれよりも優先する。
    // GCP マーカー・対応線に命中した場合も 1 項目のみ ∴ フィーチャ判定より前に早期 return する
    // （要件の「のみ」）。地図面は位置合わせ中は操作不可 ∴ 項目を出さない
    if (alignPhase.value !== 'P0') {
      if (map !== mercMap) return;
      contextmenu.push({
        text: alignPhase.value === 'P1'
          ? t('mapedit.context_select_reference_point')
          : t('mapedit.context_select_ground_truth'),
        callback: (e: any) => selectAlignPoint(e.coordinate)
      });
      return;
    }

    // contextmenu インスタンスの map プロパティは厳密に型付けされないため、引数の map を直接使用する
    const feature = map.forEachFeatureAtPixel(evt.pixel, (ft: any) => ft as Feature, {
      layerFilter(layer: any) {
        return layer.get('name') === 'marker' || layer.get('name') === 'edges';
      },
      hitTolerance: 5
    });


     // フィーチャ命中時の項目構成は、設計の相別契約表に従う。相の判定順は旧実装（old/frontend/src/mapedit.js:1016, 1025, 1027）と同じく
     // F1（対応線作図中）→ F2（対応点待機中）→ F0（通常）。F1 / F2 はフィーチャ種別を問わず 1 項目。
     if (feature) {
       const isLine = feature.getGeometry()?.getType() === 'LineString';
       const gcpIndex = isLine ? undefined : feature.get('gcpIndex');
       // 数値 gcpIndex を持つ確定済みマーカーか（home / 未確定 'new' / 対応線は偽）
       const isFixedMarker = !isLine && gcpIndex !== 'home' && gcpIndex !== 'new';

       // 編集中 ID の設定は相に依らず行う（改修前の挙動をそのまま維持する）。
       // 右クリックでこれを設定する経路はここだけである（Drag.handleDownEvent は button === 2 を弾く）。
       // すべて選択・貼り付けで選んだ複数の点のうちの 1 つを右クリックしたときは、選択を保つ（切り取り・コピーをまとめて効かせるため）
       if (isFixedMarker) clearTextSelection();
       if (isFixedMarker && !(multiSelectedGcps.value && selectedGcpSet.value.has(Number(gcpIndex)))) {
         editingID.value = String(Number(gcpIndex) + 1);
         multiSelectedGcps.value = null;
       }

       if (newlyAddEdge.value !== undefined) {
          // F1: 対応線作図中
          if (isFixedMarker && newlyAddEdge.value !== Number(gcpIndex)) {
              contextmenu.push({ text: t('mapedit.context_correspond_line_end') || 'Set End Point', data: { marker: feature }, callback: (e: any) => edgeEndMarker(e) });
          } else {
              // 起点自身・home・対応線・未確定マーカーはいずれも対応線キャンセル 1 項目。
              // home を「対応線終了」に含めないのは意図した正規化である（旧実装は home にも
              // 終了を出し、edgeEndMarker が ['home', 数値] を edges へ push しえた）。
              contextmenu.push({ text: t('mapedit.context_correspond_line_cancel') || 'Cancel Edge', callback: () => { newlyAddEdge.value = undefined; gcpsToMarkers(); } });
          }
       } else if (newGcp.value !== undefined) {
          // F2: 対応点待機中 — フィーチャ種別を問わずキャンセル 1 項目（Q3 の人間回答＝旧実装 parity）
          contextmenu.push({ text: t('mapedit.context_cancel_add_marker'), callback: () => cancelPendingNewGcp() });
       } else if (isLine) {
          // F0 × 対応線
          const edgeStartEnd = feature.get('startEnd');
          contextmenu.push({
              text: t('mapedit.context_correspond_line_remove') || 'Remove Edge',
              data: { startEnd: edgeStartEnd },
              callback: (e: any) => removeEdge(e)
          });
          // 対応線上への対応点作成（旧版は removeEdge と両方 push していた）
          contextmenu.push({
              text: t('mapedit.context_marker_on_line'),
              data: { edge: feature },
              callback: (e: any) => addMarkerOnEdge(e, map)
          });
       } else if (gcpIndex === 'home') {
          // F0 × home マーカー
          contextmenu.push({ text: t('mapedit.context_home_remove'), callback: () => removeHomePosition() });
          contextmenu.push({ text: t('mapedit.context_home_show'),   callback: () => showHomePosition() });
       } else if (isFixedMarker) {
          // F0 × 確定済みマーカー。対応マーカー表示は対応線開始より前（旧実装 :1047 と同じ位置）
          contextmenu.push({ text: t('mapedit.context_correspond_marker'), data: { marker: feature }, callback: (e: any) => pairingMarker(e) });
          contextmenu.push({ text: t('mapedit.context_correspond_line_start') || 'Add Edge', data: { marker: feature }, callback: (e: any) => edgeStartMarker(e) });
          // 切り取り・コピーは、選んでいる対応点（右クリックした点か、複数の選択）に効く。編集メニューと同じ実装
          contextmenu.push({ text: t('mapedit.context_gcp_cut'), callback: () => { void handleGcpEditCommand('cut'); } });
          contextmenu.push({ text: t('mapedit.context_gcp_copy'), callback: () => { void handleGcpEditCommand('copy'); } });
          contextmenu.push({ text: t('mapedit.context_remove_marker'), data: { marker: feature }, callback: (e: any) => removeMarker(e) });
       }
       // F0 × 未確定マーカー（'new'）は到達不能である。'new' フィーチャは newGcp が
       // 立っているときにしか置かれない ∴ 必ず F1 か F2 のどちらかに入る。
    } else if (newGcp.value !== undefined && newGcp.value[map === illstMap ? 0 : 1] !== undefined) {
      // 保留中のマーカー追加操作のキャンセルメニュー（面非依存の共通実装を通す）
      contextmenu.push({ text: t('mapedit.context_cancel_add_marker'), callback: () => cancelPendingNewGcp() });
    } else {
      contextmenu.push({ text: t('mapedit.context_add_marker'), callback: (e: any) => addNewMarker(e, map) });
      if (newlyAddEdge.value !== undefined) {
          contextmenu.push({ text: t('mapedit.context_correspond_line_cancel') || 'Cancel Edge', callback: () => { newlyAddEdge.value = undefined; gcpsToMarkers(); } });
      } else {
          // 対応線の作図中でなければ、対応点の貼り付け・すべて選択（編集メニューと同じ実装）
          contextmenu.push({ text: t('mapedit.context_gcp_paste'), callback: () => { void handleGcpEditCommand('paste'); } });
          contextmenu.push({ text: t('mapedit.context_gcp_select_all'), callback: () => { void handleGcpEditCommand('selectAll'); } });
      }
    }
  });
  
  return contextmenu;
};

// request が添付する compiled 由来の tins を mapData から切り離して取り出す
const extractCompiledTins = (data: any): any[] | null => {
    const tins = Array.isArray(data?.compiledTins) ? data.compiledTins : null;
    if (data && 'compiledTins' in data) delete data.compiledTins;
    return tins;
};
const layerDocumentAt = (index: number) =>
    index === 0 ? mapData.value : sub_maps.value[index - 1];

function seedTinObjects(snapshot: LayerTransformSnapshot, tins: any[] | null = null): MapEditTinSeed {
    const seeds = new Map<string, { tin: MapEditTin }>();
    snapshot.forEach((layer, index) => {
        if (layer.intent.setup === 'A') {
            seeds.set(layer.layerId, { tin: 'worldFile' });
            return;
        }
        const compiled = tins?.[index] ?? layerDocumentAt(index)?.compiled;
        // 読み込みで「対応点・必須エッジが合わない」層の印（invalidInput）は、そのまま種にする。
        // 計算は止まったまま、GCP タブのエラーバナーが今の対応点・必須エッジからどの点かを出す（MaplatEditor#375）
        if (compiled === 'invalidInput') {
            seeds.set(layer.layerId, { tin: compiled });
            return;
        }
        if (!compiled || typeof compiled !== 'object') return;
        // crs から導いた向きと食い違う compiled は鏡像になるので種にせず、診断を残して作り直す。
        const mismatch = compiledYaxisMismatch(layer, compiled);
        if (mismatch) {
            layerLoadDiagnostics.value = [...layerLoadDiagnostics.value,
                { code: 'yaxis_mismatch', layerId: layer.layerId, ...mismatch }];
            console.warn(`[MapEdit] compiled の yaxisMode(${mismatch.stored}) が crs から導いた値(${mismatch.derived})と食い違うため作り直します:`, layer.layerId);
            return;
        }
        seeds.set(layer.layerId, { tin: seedCompiledTin(layer, compiled) });
    });
    return seeds;
}

function initializeLayerTransformState(tins: any[] | null) {
    layerLoadDiagnostics.value = [];
    // 地図の入れ替えで前回の採用済み通知・診断を残さない
    crsAdoptedNotice.value = null;
    crsAdoptionDiagnostic.value = null;
    sub_maps.value = cloneDeep(mapData.value.sub_maps ?? []);
    currentEditingLayer.value = 0;
    homePosition.value = mapData.value.homePosition;
    mercZoom.value = mapData.value.mercZoom;
    const snapshot = [mapData.value, ...sub_maps.value].map((document, index) =>
        transformLayerFromDocument(index === 0 ? 'main' : `sub:${crypto.randomUUID()}`, document, tins?.[index], mapData.value));
    const next = createLayerTransformState(snapshot, seedTinObjects(snapshot, tins));
    // 保存した三角網（compiled）から網を戻せるように覚える。特例の保存（meshOrigin）の地図は、これが無いと、
    // 編集のたびに全部組み直して strict でなくなる。印のある地図には、そのことを知らせる
    let specialSave = false;
    for (const layer of snapshot) {
        const seed = next.getTinState(layer.layerId)?.tin;
        if (typeof seed !== 'object' || seed === null) continue;
        restoreSeeds.set(layer.layerId, { tin: seed, layer });
        if (seed.meshOrigin === 'incremental') specialSave = specialMeshLayers.mark(layer.layerId) || specialSave;
    }
    if (specialSave) noticeSpecialMesh();
    layerTransformState.value.dispose();
    layerTransformState.value = next;
    documentLayerIds = snapshot.map(({ layerId }) => layerId);
    applyLayerSnapshotToDocuments(snapshot);
}

// 開き直しで地図の源に渡す delivery を決める。URL の文字列の検査を通らないものは
// 「配れない」として渡さない（renderer は取得しない）。
const deliveryForSource = (mapData: any): any | undefined => {
    const delivery = mapData?.delivery;
    if (!delivery || typeof delivery.url !== 'string') return undefined;
    if (!isAllowedDeliveryUrl(delivery.url)) {
        console.warn('[MapEdit] delivery ignored: the url is not an allowed https address');
        return undefined;
    }
    return delivery;
};

// onMounted は async で、await の途中に画面を離れる（unmount される）ことがある。そのまま続きを
// 実行すると、離れた先の URL へ router.replace で draftUid を付け、onBeforeUnmount の後に
// keydown・main-process のリスナーを登録して残してしまう。onBeforeUnmount で立てるこのフラグを
// await の後で見て、unmount 済みなら続き（URL 書き換え・下書きの open・リスナー登録・地図の初期化）をしない。
let isUnmounted = false;
// onMounted の await の後で作る watch は component に紐付かないため、onBeforeUnmount で明示的に止める
let stopActiveTabWatch: (() => void) | undefined;

onMounted(async () => {
    // 地図編集はuid正準で開く (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり): /mapedit?uid=<uid>。uid未指定は新規作成
    const uid = route.query.uid as string | undefined;
    const isNew = !uid || uid === 'new';
    let requestCompiledTins: any[] | null = null;
    // IIIF の取り込みで中身を入れた（未保存として扱い、預かりの警告を 1 回出す）
    let iiifImportApplied = false;
    const iiifImportWarnings: string[] = [];
    // 書誌だけの道で、地図の画像の選択を開く（地図データの ZIP の選択ではない）
    let openImagePickerAfterMount = false;

    if (isNew) {
        // 新規地図: defaultMap で初期化
        // duplicateFrom がある場合は元地図から内容を複製
        const dupFrom = route.query.duplicateFrom as string | undefined;
        if (dupFrom) {
          try {
            const source = await (window as any).mapedit.request(dupFrom);
            if (source) {
              // 複製元の compiled tins を種付け用に確保(再計算なしで即保存可能に)
              requestCompiledTins = extractCompiledTins(source);
              // 複製浄化: uid/revision 除去、予約slugで上書き
              delete source.uid;
              delete source.revision;
              if (route.query.slug) source.mapID = route.query.slug as string;
              if (!source.status) source.status = 'New';
              const fresh = source;
              fresh.lang = fresh.lang || resolveEditorLanguage(i18next.language);
              // W4: mount 時の初期状態構築（S3）
              withoutHistory('W4', () => {
                setMapDocument(fresh);
                originalMapData.value = cloneDeep(mapData.value);
              });
              // copyFromUid を保持: 保存時に tiles/thumbnail 複製
              copyFromUidSource.value = dupFrom;
            } else {
              // fallback to default
              const fresh: any = defaultMapData();
              fresh.lang = resolveEditorLanguage(i18next.language);
              // W4: mount 時の初期状態構築（S3）
              withoutHistory('W4', () => {
                setMapDocument(fresh);
                originalMapData.value = cloneDeep(mapData.value);
              });
            }
          } catch (e) {
            console.error("Failed to duplicate map", e);
            const fresh: any = defaultMapData();
            fresh.lang = resolveEditorLanguage(i18next.language);
            // W4: mount 時の初期状態構築（S3）
            withoutHistory('W4', () => {
              setMapDocument(fresh);
              originalMapData.value = cloneDeep(mapData.value);
            });
          }
        } else {
          // IIIF の取り込みから来た新規の道: 預かり所から中身を 1 回だけ受け取る。
          // 画像を切り出さず（タイルを作らず）、配信先・大きさ・結び付きを地図のデータへ入れる。
          const draftId = typeof route.query.draft === 'string' ? route.query.draft : '';
          // 配信の道（import=iiif）と、書誌だけの道（import=iiif-image）。地図データの ZIP の
          // 取り込み（import=1）は別の道で、預かりを使わない。
          const importMode = route.query.import === 'iiif'
            ? 'delivery'
            : route.query.import === 'iiif-image' ? 'metadata-only' : null;
          let draftPayload: any = null;
          if (importMode && draftId) {
            draftPayload = await window.iiifImport.takeDraft(draftId, newMapUid);
          }
          // 期限切れなどで受け取れない: 画像の無い地図を開かず、理由を出して一覧へ戻る
          if (importMode && !draftPayload) {
            notifyOperation({
              type: 'warning',
              message: t('iiif_import.error.stage_failed'),
              // 直後に一覧へ戻る: 遷移先で読めるよう 1 回だけ越えて残す
              keepAcrossNavigation: true,
            });
            if (isUnmounted) return;
            await router.push({ name: 'MapList' });
            return;
          }
          const fresh: any = defaultMapData();
          fresh.lang = resolveEditorLanguage(i18next.language);
          // 取り込みの中身を入れる前の、空の新規地図を保存済み判定の基準にする。
          // 取り込んだだけでは何も保存していない ∴ 未保存として扱う。
          // W4: mount 時の初期状態構築（S3）
          withoutHistory('W4', () => {
            setMapDocument(fresh);
            originalMapData.value = cloneDeep(mapData.value);
          });
          if (importMode === 'delivery' && draftPayload) {
            const delivery = deliveryForSource(draftPayload);
            if (!delivery) {
              notifyOperation({
                type: 'warning',
                message: t('iiif_import.reason.blocked-address'),
                // 直後に一覧へ戻る: 遷移先で読めるよう 1 回だけ越えて残す
                keepAcrossNavigation: true,
              });
              if (isUnmounted) return;
              await router.push({ name: 'MapList' });
              return;
            }
            if (typeof draftPayload.width === 'number') mapData.value.width = draftPayload.width;
            if (typeof draftPayload.height === 'number') mapData.value.height = draftPayload.height;
            mapData.value.delivery = delivery;
            if (draftPayload.iiif && typeof draftPayload.iiif === 'object') mapData.value.iiif = draftPayload.iiif;
          } else if (importMode === 'metadata-only' && draftPayload?.iiif && typeof draftPayload.iiif === 'object') {
            // 書誌だけの道: 画像はこのあと利用者が選ぶ ∴ ここでは結び付きと書誌だけを入れる
            mapData.value.iiif = draftPayload.iiif;
          }
          // 取り込みのときに写した書誌を、地図の metadata の同じ鍵へ入れる。
          // 欄への入れ方は編集画面の「写す」と同じ関数（applyIiifValues）に任せる。
          if (draftPayload?.metadata && typeof draftPayload.metadata === 'object') {
            const applied = applyIiifValues({}, draftPayload.metadata, mapData.value.lang || 'ja');
            for (const [key, value] of Object.entries(applied)) {
              mapData.value[key] = value;
            }
          }
          if (importMode && draftPayload) {
            // 取り込んだ直後は未保存（保存ボタンを押せる）
            iiifImportApplied = true;
            // 預かりに載っている警告（サムネイルを作れなかった等）は、編集画面の側で 1 回だけ出す
            if (Array.isArray(draftPayload.warnings) && draftPayload.warnings.length > 0) {
              iiifImportWarnings.push(...draftPayload.warnings);
            }
          }
          // MapList のインポート導線から遷移した場合、
          // 新規初期化後に既存の importMap フロー(ファイル選択→展開)を自動起動する
          if (route.query.import === '1') {
            void nextTick(() => { void importMap(); });
          }
          // 書誌だけの道: 画像のファイルの選択を自動で開く（地図データの ZIP の選択ではない）
          if (importMode === 'metadata-only') {
            openImagePickerAfterMount = true;
          }
        }
    } else {
        // 既存地図: バックエンドからuidで読み込み
        try {
            const data = await (window as any).mapedit.request(uid);
            if (data) {
                // compiled tins を種付け用に確保(compiled 持ちは初回再計算を省く)
                requestCompiledTins = extractCompiledTins(data);
                // 配れない配信先は地図の源に渡さない（配れない地図として扱う）
                const delivery = deliveryForSource(data);
                if (delivery) data.delivery = delivery;
                else delete data.delivery;
                // バックエンドが mapID(=slug)/uid/revision/status を設定してくれている
                if (!data.status) data.status = 'Update';
                adoptLoaded({ uid: data.uid ?? uid, slug: data.mapID, revision: data.revision });
                mapID.value = data.mapID;
                // W4: 永続化済み内容の読み込み（S3）
                withoutHistory('W4', () => {
                    setMapDocument(data);
                    originalMapData.value = cloneDeep(mapData.value);
                });
            }
        } catch (e) {
            console.error("Failed to load map data:", e);
            // 対応点・必須エッジが三角網に合わない地図は、どの層のどの対応点・どの必須エッジかを出して止める（MaplatEditor#375）
            const issues = tinInputIssuesFromError(e);
            if (issues) {
                const message = tinInputIssueMessageOf(issues[0]);
                notifyOperation({ type: 'error', message: t(message.key, message.params) });
            }
        }
    }

    if (isUnmounted) return;
    // IIIF の取り込みの預かりに載っていた警告を、ここで 1 回だけ出す。
    // 取り込みのダイアログはすぐ閉じるので、そちらに出しても読まれない。
    if (iiifImportWarnings.length > 0) {
        notifyOperation({
            type: 'info',
            message: t('iiif_import.thumbnail_unavailable'),
        });
        if (isUnmounted) return;
    }
    // 編集言語の初期値は地図のデフォルト言語(未設定の旧データはja)
    currentLang.value = (mapData.value.lang || 'ja') as LangCode;

    // wmtsフォルダパスをバックエンドから取得
    // NOTE: mapData と originalMapData 両方に設定しないと isDirty が常に true になる
    try {
        const wmtsFolder = await (window as any).mapedit.getWmtsFolder();
        // W3: 実行環境のパス注入。originalMapData も同時更新している
        // ことがコード上の signature S1（＝編集ではない）である
        withoutHistory('W3', () => {
            mapData.value.wmtsFolder = wmtsFolder;
            originalMapData.value.wmtsFolder = wmtsFolder;
        });
    } catch (_e) { /* 取得失敗時はデフォルト空文字のまま */ }
    if (isUnmounted) return;

    // W4: mount 時の初期状態構築。起点にユーザ操作が無い（S3）
    withoutHistory('W4', () => initializeLayerTransformState(requestCompiledTins));
    initializeHistoryStack();
    // 複製内容はどこにも永続化されていないため dirty 扱いにする
    // (即保存可能・放棄時は hot-exit で下書き化され、slug 予約が draft に紐付いて可視化される)
    if (copyFromUidSource.value) historyStack.value?.markDirty();
    // IIIF の取り込みで中身を入れた新規の地図は、まだ何も保存していない ∴ 未保存として扱う
    // (履歴の起点は取り込む前の空の新規地図。保存するまで保存ボタンを押せる)
    if (iiifImportApplied) historyStack.value?.markDirty();
    // 新規の draft キー = 事前採番 uid(newMapUid)。予約帰属・create uid と一致させる
    const draftUid = uid && uid !== 'new' ? uid : newMapUid;
    if (isNew && route.query.draftUid !== draftUid) {
        await router.replace({ query: { ...route.query, draftUid } });
        if (isUnmounted) return;
    }
    // open の await 中に unmount された場合は、閉じた画面への下書きの復元適用もしない（PoiEdit と同じ shouldApply）
    const restoreDecision = await draftLifecycle.open(draftUid, revision.value ?? null, { shouldApply: () => !isUnmounted });
    if (isUnmounted) return;
    // auto-apply で復元された場合の復元時ガード（conflict 分岐は
    // applyConflictDraft が担う）。表示のみのため mount 続行をブロックしない
    if (restoreDecision === 'auto-apply') void warnIfDraftTilesLost(false);
    window.addEventListener('keydown', onHistoryKeydown);
    stopWatchingFieldEntries = watchFieldEntries(document);
    removeMainProcessListener = window.appEvents.onMainProcessMessage(onMainProcessMessage);

    initMaps();
    if (mapData.value.url_ || deliveryForSource(mapData.value)) {
        setTimeout(() => loadMapTiles(), 100);
    }
    // 書誌だけの道: 画像のファイルの選択を自動で開く（地図データの ZIP の選択ではない）。
    // mapUpload は url_ と大きさだけを足すので、写した書誌と iiif の結び付きは残る。
    if (openImagePickerAfterMount) {
        void nextTick(() => { void mapUpload(); });
    }

    // GCP タブへの切り替えを監視: v-show でマップコンテナが非表示の間は
    // OpenLayers が高さ 0 の div にレンダリングするため、updateSize() で強制再描画する
    stopActiveTabWatch = watch(activeTab, (newTab) => {
        if (newTab === 'gcps') {
            nextTick(() => {
                illstMap?.updateSize();
                mercMap?.updateSize();
            });
        } else if (newTab === 'settings') {
            // google-editor-basemap: キーは設定画面（設定 > ベースマップ）で変わるため、タブ切替の
            // たびに解決してから一覧を作る（既存 site と同じ契機に並置する）
            void (async () => {
                await loadEditorGoogleKey();
                await loadBaseMapVisibility();
            })();
            void loadBaseMapShifts();  // visibility と同じ site から並置で再読込
        }
        // pois タブの refreshMapCanonicalBbox 呼出は dead code のため削除
    });

    // 初期の文書・下書きの読み込みが済んだので、パネルの候補を出してよい
    mapPanelInitialLoadDone.value = true;
});

onBeforeUnmount(() => {
    isUnmounted = true;
    releaseUnusedTiles(new Set());
    stopActiveTabWatch?.();
    stopActiveTabWatch = undefined;
    // 終端廃棄
    cancelPendingSnapshot();
    window.removeEventListener('keydown', onHistoryKeydown);
    stopWatchingFieldEntries?.();
    stopWatchingFieldEntries = undefined;
    removeMainProcessListener?.();
    removeMainProcessListener = undefined;
    // Map/OpenLayers runtime is module-scoped. Clear it before a subsequent
    // MapEdit mount applies a draft, otherwise restoreHistoryState() can draw
    // through a detached source left by the previous screen.
    crsPreviewRasterToken += 1;
    lastAppliedRasterSpec = null;
    mercPreviewOverlayLayer?.setSource?.(null);
    mercPreviewOverlayLayer = null;
    for (const cleanup of supplementLeaveCleanups) cleanup();
    supplementLeaveCleanups = [];
    illstMap?.setTarget(undefined);
    mercMap?.setTarget(undefined);
    illstSource = null;
    illstMap = null;
    mercMap = null;
    illstCheckSource = null;
    mercCheckSource = null;
    incrementalFinalizeIdle.cancel();
    for (const unsubscribe of displaySubscriptions.values()) unsubscribe();
    displaySubscriptions.clear();
    layerTransformState.value.dispose();
    editorComputeBackend.dispose();
});

let edgeRevisionBuffer: number[] = [];

const edgeModifyStart = (evt: any) => {
    activeMapGestures.add(evt.target);
    staleMapGestures.delete(evt.target);
    edgeRevisionBuffer = [];
    evt.features.forEach((f: any) => {
        edgeRevisionBuffer.push(f.getRevision());
    });
};

const edgeModifyEnd = (evt: any) => {
    activeMapGestures.delete(evt.target);
    // 掴んでいる間に、文書か座標の系が替わった時は、何も書かずに、今の文書の形で描き直す
    if (staleMapGestures.delete(evt.target)) { gcpsToMarkers(); return; }
    if (documentEditsBlocked.value) return;
    const isIllust = evt.target.getMap() === illstMap;
    let feature: any = null;
    evt.features.forEach((f: any, i: number) => {
        if (f.getRevision() !== edgeRevisionBuffer[i]) feature = f;
    });
    if (!feature) return;

    const startEnd = feature.get('startEnd');
    if (!startEnd) return;

    const edgeIndex = edges.value.findIndex(e => e[2][0] === startEnd[0] && e[2][1] === startEnd[1]);
    if (edgeIndex < 0) return;

    const edge = edges.value[edgeIndex];
    const rawCoords = feature.getGeometry().getCoordinates();
    const rawPoints = rawCoords.filter((_item: any, index: number, array: any[]) => !(index === 0 || index === array.length - 1));

    if (isIllust) {
        edge[0] = rawPoints.map((pt: number[]) => arrayRoundTo(illstSource.sysCoord2Xy(pt), 2));
    } else {
        const converted = rawPoints.map((pt: number[]) => mercatorToCrs(arrayRoundTo(pt, 6), activeLayerCrs.value));
        if (converted.some((point: number[] | false) => point === false)) return;
        edge[1] = converted;
    }
    
    edges.value.splice(edgeIndex, 1, edge);
    syncLayerData();
};

const edgeModifyCondition = (e: any) => {
    if (documentEditsBlocked.value || e.originalEvent.button === 2) return false;
    const map = e.map;
    const f = map.getFeaturesAtPixel(e.pixel, {
        layerFilter(layer: any) {
            const name = layer.get('name');
            return name === 'edges' || name === 'marker';
        }
    });
    if (f && f.length > 0 && f[0].getGeometry()?.getType() === 'LineString') {
        const coordinates = f[0].getGeometry().getCoordinates();
        const p0 = e.pixel;
        let p1 = map.getPixelFromCoordinate(coordinates[0]);
        let dx = p0[0] - p1[0];
        let dy = p0[1] - p1[1];
        if (Math.sqrt(dx * dx + dy * dy) <= 10) return false;
        
        p1 = map.getPixelFromCoordinate(coordinates.slice(-1)[0]);
        dx = p0[0] - p1[0];
        dy = p0[1] - p1[1];
        if (Math.sqrt(dx * dx + dy * dy) <= 10) return false;
        
        return true;
    }
    return false;
};

const tinStyle = (feature: any) => {
    const type = feature.getGeometry()?.getType();
    if (type === 'Polygon') {
        // ui-map-overlay-proposal §5-7: TIN の網（参考の図形）。線を 1.5px 以上にして白の縁取りだけを付ける（濃い灰の外線は編集中の図形だけ）
        return haloLineStyles(TIN_EDGE_COLOR, TIN_EDGE_WIDTH, { fill: TIN_FACE_FILL, outline: false });
    } else if (type === 'LineString') {
        // ui-map-overlay-proposal §5-7: 対対応線（編集中の図形）に縁取りを付ける
        return haloLineStyles(CORRESPONDING_LINE_COLOR, CORRESPONDING_LINE_WIDTH);
    }
    // Point: kinks（交差エラー点）を黄色ダイヤ型アイコンで表示
    // 旧実装 mapedit.js L.731-743 に準拠
    const iconSVG = `<svg version="1.1" id="Layer_1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
x="0px" y="0px" width="6px" height="6px" viewBox="0 0 6 6" enable-background="new 0 0 6 6" xml:space="preserve">
<polygon x="0" y="0" points="3,0 6,3 3,6 0,3 3,0" stroke="#FF0000" fill="#FFFF00" stroke-width="2"></polygon></svg>`;
    return new Style({
        image: new Icon({
            src: `data:image/svg+xml,${encodeURIComponent(iconSVG)}`,
            anchor: [0.5, 0.5]
        })
    });
};

const jsonClear = () => {
    illstJsonSource?.clear();
    mercJsonSource?.clear();
};

const boundsClear = () => {
    illstBoundsSource?.clear();
    mercBoundsSource?.clear();
};

const checkClear = () => {
    illstCheckSource?.clear();
    mercCheckSource?.clear();
};

// 三角網の差分更新（設定 incrementalEdits）が入っているとき、編集中の層の表示用の網（三角形が 1 つ以上あるもの）。
// あれば、三角形はこれで描く（compiled を GeoJSON に直して全部描き直さない）。
const incrementalDisplayMesh = () => {
    const layerId = layerIds.value[currentEditingLayer.value];
    const mesh = layerId === undefined ? undefined : editorComputeBackend.displayMesh(layerId);
    return mesh && mesh.triangleCount > 0 ? mesh : undefined;
};

// 描いてある三角形（meshRenderer が出し入れしたもの）は残し、それ以外の図形（交差の点など）だけを外す。
const clearExceptMeshTriangles = () => {
    for (const source of [illstJsonSource, mercJsonSource]) {
        if (!source) continue;
        for (const feature of source.getFeatures()) if (!meshRenderer.owns(feature)) source.removeFeature(feature);
    }
};

const tinResultUpdate = () => {
    if (!illstMap || !mercMap || !illstSource) return;

    // 補完点の印と一覧（MaplatEditor#321）。三角網の結果のたびに作り直す
    updateSupplementDisplay();

    const displayMesh = incrementalDisplayMesh();
    // 描いてある三角形が今の網と同じなら、描き直さない（差分で描き直し済み）
    const keepTriangles = !!displayMesh && meshRenderer.isCurrentFor(displayMesh);
    if (keepTriangles) {
        clearExceptMeshTriangles();
    } else {
        jsonClear();
        meshRenderer.forget();
    }
    boundsClear();
    checkClear();
    errorNumber.value = null;

    const forProj = `ZOOM:${illstSource.maxZoom}`;
    const jsonReader = new GeoJSON();

    // illstMap に有効領域（bounds）を描画
    let bboxPoints: number[][];
    if (currentEditingLayer.value === 0) {
        bboxPoints = [
            [0, 0], [mapData.value.width, 0],
            [mapData.value.width, mapData.value.height],
            [0, mapData.value.height], [0, 0]
        ];
    } else {
        const subMap = sub_maps.value[currentEditingLayer.value - 1];
        const bd = subMap?.bounds || [];
        bboxPoints = bd.length > 0 ? [...bd, bd[0]] : [];
    }
    if (bboxPoints && bboxPoints.length > 1) {
        const bboxGeoJson = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [bboxPoints] }, properties: {} };
        const bboxFeatures = jsonReader.readFeatures(bboxGeoJson, { dataProjection: forProj, featureProjection: 'EPSG:3857' });
        if (illstBoundsSource) illstBoundsSource.addFeatures(bboxFeatures);
    }

    const tin = tinObject.value;
    if (!tin) return;
    if (tin === 'worldFile') {
        const surface = worldFileSurfaceAt(currentEditingLayer.value);
        if (!surface) return;
        const corners = bboxPoints
            .map((xy) => surface.transform(xy, false));
        if (corners.some((coord) => coord === false)) return;
        const outline = jsonReader.readFeatures({
            type: 'Feature', geometry: { type: 'Polygon', coordinates: [corners] }, properties: {},
        }, { dataProjection: 'EPSG:3857' });
        outline.forEach((feature) => feature.setStyle(tinStyle(feature)));
        mercJsonSource?.addFeatures(outline);
        return;
    }
    if (typeof tin === 'string') return;

    // 両地図にTINメッシュを描画
    // tins は Tin インスタンスの直接プロパティ（getCompiled() の中ではない）
    // 旧実装: tinObject.tins.forw / tinObject.tins.bakw
    try {
        const yaxisMode = tin.yaxisMode;
        const crs = activeLayerCrs.value;
        if (displayMesh) {
            // 三角網の差分更新: 表示用の網から描く
            if (!keepTriangles) meshRenderer.renderAll(displayMesh);
        } else {
            const forTin = tin.tins?.forw;
            const bakTin = compiledGeoJsonToMercator(tin.tins?.bakw, yaxisMode, crs);
            if (forTin) {
                const forFeatures = jsonReader.readFeatures(forTin, { dataProjection: forProj, featureProjection: 'EPSG:3857' });
                forFeatures.forEach((f: any) => f.setStyle(tinStyle(f)));
                if (illstJsonSource) illstJsonSource.addFeatures(forFeatures);
            }
            if (bakTin) {
                const bakFeatures = jsonReader.readFeatures(bakTin, { dataProjection: 'EPSG:3857' });
                bakFeatures.forEach((f: any) => f.setStyle(tinStyle(f)));
                if (mercJsonSource) mercJsonSource.addFeatures(bakFeatures);
            }
        }
        // A-2: kinks（交差エラー点）の表示 - strict_errorの場合のみ
        // 旧実装 mapedit.js L.706-709 に準拠
        // つぶれた三角形の表示（MaplatEditor#394）: 交差が 0 件の strict_error は、片方の面でつぶれた
        // 三角形が残ったとき（MaplatTin#132）。Tin の診断の一覧を両面に示す。エラー文言（「地図で示して
        // います」）を出す条件と同じときだけ描く（交差のエラー・strict・loose の網には描かない）。
        // strict_error かどうかは、交差の表示と同じ 1 箇所で判定する（判定を増やさない）
        collapsedTriangleFeatures = [];
        let collapsed: CollapsedTriangle[] = [];
        if (tin.strict_status === 'strict_error') {
            if (tin.kinks?.bakw) {
                const mercatorKinks = compiledGeoJsonToMercator(tin.kinks.bakw, yaxisMode, crs);
                if (mercatorKinks !== false) {
                    const kinkFeatures = jsonReader.readFeatures(mercatorKinks, { dataProjection: 'EPSG:3857' });
                    kinkFeatures.forEach((f: any) => f.setStyle(tinStyle(f)));
                    if (mercJsonSource) mercJsonSource.addFeatures(kinkFeatures);
                }
            }
            if (!(tin.kinks?.bakw?.features?.length)) collapsed = collapsedTrianglesOfTin(tin);
        }
        for (const triangle of collapsed) {
            const drawn: { forw?: any; bakw?: any } = {};
            const forRing = [...triangle.forw, triangle.forw[0]];
            const bakRing = [...triangle.bakw, triangle.bakw[0]];
            const forFeature = jsonReader.readFeatures({
                type: 'Feature', geometry: { type: 'Polygon', coordinates: [forRing] }, properties: {},
            }, { dataProjection: forProj, featureProjection: 'EPSG:3857' });
            forFeature.forEach((f: any) => f.setStyle(collapsedTriangleStyle));
            if (illstJsonSource) illstJsonSource.addFeatures(forFeature);
            drawn.forw = forFeature[0];
            const mercator = compiledGeoJsonToMercator({
                type: 'Feature', geometry: { type: 'Polygon', coordinates: [bakRing] }, properties: {},
            }, yaxisMode, crs);
            if (mercator !== false) {
                const bakFeature = jsonReader.readFeatures(mercator, { dataProjection: 'EPSG:3857' });
                bakFeature.forEach((f: any) => f.setStyle(collapsedTriangleStyle));
                if (mercJsonSource) mercJsonSource.addFeatures(bakFeature);
                drawn.bakw = bakFeature[0];
            }
            collapsedTriangleFeatures.push(drawn);
        }
    } catch (e) {
        console.error('[tinResultUpdate] Failed to render TIN:', e);
    }
};

// ---- 補完点（supplementPairs。MaplatEditor#321） ----
// 補完点は Tin が作るもので、対応点の表（gcps）には入れない。位置や数が変わっても文書を変えないので、
// 履歴・下書き・isDirty には数えない。文書へ書き込むのは格上げ（promoteSupplement）だけ。
const supplementPoints = ref<SupplementPointView[]>([]);
const supplementTip = ref<{ side: 'illst' | 'merc'; text: string; x: number; y: number } | null>(null);

/** 地図の凡例を開いているか（左右の地図で同じ。画面を開いた直後は畳む） */
const legendOpen = ref(false);
/** 凡例に三角網の印（システムが置くもの）を出すか（三角網を持つ層を編集中のとき） */
const tinLegendVisible = computed(() => {
    const tin = tinObject.value;
    return !!tin && typeof tin === 'object';
});

/** 補完点の印。対応点（吹き出しラベル）と違う形と色（菱形・ティール）で、選択・ドラッグ・削除はできない */
const supplementMarkerStyle = new Style({
    image: new RegularShape({
        points: 4,
        radius: SUPPLEMENT_POINT_RADIUS,
        // angle は付けない（RegularShape の既定が菱形。付けると四角になる。凡例の菱形とそろえる）
        fill: new Fill({ color: SUPPLEMENT_POINT_COLOR }),
        stroke: new Stroke({ color: '#ffffff', width: 2 }),
    }),
});

// つぶれた三角形（片方の面で 3 点が一直線。MaplatEditor#394）の印。片方の面では線分になるので、
// 輪（3 辺）を太い線で描く。対応線（赤）と見分けるため、塗りと太さで区別する
// 描いた印（「次のエラー表示」で、両面の地図をその場所へ寄せるのに使う。tinResultUpdate が作り直す）
let collapsedTriangleFeatures: { forw?: any; bakw?: any }[] = [];
const collapsedTriangleStyle = new Style({
    stroke: new Stroke({ color: COLLAPSED_TRIANGLE_COLOR, width: COLLAPSED_TRIANGLE_WIDTH }),
    fill: new Fill({ color: COLLAPSED_TRIANGLE_FILL }),
    // 三角網の辺（後から差分で描き直される）の下に隠れないようにする
    zIndex: 10,
});

// 三角網の表示部品（外挿四辺形・補助頂点・内分点）の印。色と形は凡例と同じ出どころ（utils/mapLegend.ts）
// 外挿四辺形は三角網の辺（青の実線）と見分けるため破線にする
const tinQuadrilateralStyle = new Style({
    stroke: new Stroke({ color: TIN_DECOR_COLOR, width: TIN_QUADRILATERAL_WIDTH, lineDash: [...TIN_QUADRILATERAL_DASH] }),
});
const tinAuxiliaryVertexStyle = new Style({
    image: new RegularShape({
        points: 4,
        radius: TIN_AUXILIARY_VERTEX_RADIUS,
        angle: Math.PI / 4,
        fill: new Fill({ color: TIN_DECOR_COLOR }),
        stroke: new Stroke({ color: '#ffffff', width: 1 }),
    }),
});
const tinProportionalPointStyle = new Style({
    image: new RegularShape({
        points: 16,
        radius: PROPORTIONAL_POINT_RADIUS,
        fill: new Fill({ color: '#ffffff' }),
        stroke: new Stroke({ color: TIN_DECOR_COLOR, width: PROPORTIONAL_POINT_STROKE }),
    }),
});

/**
 * 補完点と表示部品を読む（MaplatEditor#321）。Plan A（ワールドファイルだけ）・エラーの層では空。
 * 局所更新が入っているときは表示用の網（VertexRef）から、切のときは compiled から取る。
 */
function readSupplementDisplay(): SupplementDisplay {
    return supplementDisplayOf(tinObject.value, incrementalDisplayMesh());
}

/** 補完点の理由（どの凸包の辺に、どの対応点のために置かれたか）。kind で文言を選ぶ。 */
const SUPPLEMENT_REASON_KEYS: Record<string, { withAnchor: string; withoutAnchor: string }> = {
    hullEdge: {
        withAnchor: 'mapedit.tin_supplement_reason_hull_edge',
        withoutAnchor: 'mapedit.tin_supplement_reason_hull_edge_no_anchor',
    },
    collapsedTriangle: {
        withAnchor: 'mapedit.tin_supplement_reason_collapsed_triangle',
        withoutAnchor: 'mapedit.tin_supplement_reason_collapsed_triangle_no_anchor',
    },
};

function supplementReasonText(view: SupplementPointView): string {
    const edge = `${supplementVertexText(view.edge[0])} – ${supplementVertexText(view.edge[1])}`;
    const anchor = view.anchor ? supplementVertexText(view.anchor) : undefined;
    // kind は足した理由（compiled の supplementPairs）。`"hullEdge"`（凸包の辺）と
    // `"collapsedTriangle"`（つぶれた三角形。MaplatTin#132）の 2 種類。未知の kind は凸包の辺の文言にする
    const keys = SUPPLEMENT_REASON_KEYS[view.kind] ?? SUPPLEMENT_REASON_KEYS.hullEdge;
    return anchor !== undefined
        ? t(keys.withAnchor, { edge, anchor })
        : t(keys.withoutAnchor, { edge });
}

const supplementPointDescription = (view: SupplementPointView): string =>
    `${t('mapedit.tin_supplement_point')}: ${supplementReasonText(view)}`;

/** 補完点の印・一覧と、三角網の表示部品を作り直す（三角網の結果のたび。変化は未保存に数えない）。 */
function updateSupplementDisplay() {
    const display = readSupplementDisplay();
    supplementPoints.value = display.points;
    supplementTip.value = null;
    if (!illstMap || !mercMap || !illstSource) return;
    illstSupplementSource?.clear();
    mercSupplementSource?.clear();
    illstTinDecorSource?.clear();
    mercTinDecorSource?.clear();
    const tin = tinObject.value;
    const yaxisMode = tin && typeof tin === 'object' ? tin.yaxisMode : undefined;

    // 三角網の表示部品（外挿四辺形の線・補助頂点の四角・内分点の白抜きの丸）。Plan A の層では空
    const addDecor = (side: 'forw' | 'bakw', style: Style) => (position: number[]) => {
        const mapped = side === 'forw'
            ? illstSource.xy2SysCoord(position) as number[] | false
            : compiledPointToMercator(position, yaxisMode, activeLayerCrs.value);
        if (mapped === false || !mapped) return;
        const feature = new OlFeature({ geometry: new Point(mapped) });
        feature.setStyle(style);
        (side === 'forw' ? illstTinDecorSource : mercTinDecorSource)?.addFeature(feature);
    };
    for (const point of display.decor.auxiliaryVertices) {
        addDecor('forw', tinAuxiliaryVertexStyle)(point.forw);
        addDecor('bakw', tinAuxiliaryVertexStyle)(point.bakw);
    }
    // 内分点は Tin が求めた相手の面の位置だけ。人が打った折れ点の面には出さない（折れ点の印が別にある）
    const illstBends = edges.value.flatMap((edge) => edge[0] as number[][]);
    const mercBends = edges.value.flatMap((edge) => edge[1] as number[][]);
    for (const position of proportionalPositionsOnSide(display.decor.proportionalPoints, 'forw', illstBends)) {
        addDecor('forw', tinProportionalPointStyle)(position);
    }
    for (const position of proportionalPositionsOnSide(display.decor.proportionalPoints, 'bakw', mercBends,
        (position) => compiledPointToExternalCrs(position, yaxisMode))) {
        addDecor('bakw', tinProportionalPointStyle)(position);
    }
    const quad = display.decor.quadrilateral;
    if (quad) {
        for (const side of ['forw', 'bakw'] as const) {
            const mapped: Array<number[] | false> = (side === 'forw' ? quad.forw : quad.bakw)
                .map((position) => side === 'forw'
                    ? (illstSource.xy2SysCoord(position) as number[] | false)
                    : compiledPointToMercator(position, yaxisMode, activeLayerCrs.value));
            if (mapped.some((position) => !Array.isArray(position) || position.length < 2)) continue;
            const feature = new OlFeature({ geometry: new LineString(mapped as number[][]) });
            feature.setStyle(tinQuadrilateralStyle);
            (side === 'forw' ? illstTinDecorSource : mercTinDecorSource)?.addFeature(feature);
        }
    }

    for (const view of display.points) {
        const forw = illstSource.xy2SysCoord(view.forw) as number[] | false;
        if (forw) {
            const feature = new OlFeature({ geometry: new Point(forw) });
            feature.set('supplementKey', view.key);
            feature.setStyle(supplementMarkerStyle);
            illstSupplementSource?.addFeature(feature);
        }
        const bakw = compiledPointToMercator(view.bakw, yaxisMode, activeLayerCrs.value);
        if (bakw !== false) {
            const feature = new OlFeature({ geometry: new Point(bakw) });
            feature.set('supplementKey', view.key);
            feature.setStyle(supplementMarkerStyle);
            mercSupplementSource?.addFeature(feature);
        }
    }
}

/** ポインタを合わせると、どの凸包の辺に、どの対応点のために置かれたかを出す */
function supplementPointerMove(side: 'illst' | 'merc', evt: any) {
    const map = side === 'illst' ? illstMap : mercMap;
    if (!map) return;
    const feature = map.forEachFeatureAtPixel(evt.pixel, (f: any) => f, {
        layerFilter: (layer: any) => layer.get('name') === 'supplement',
        hitTolerance: 6,
    });
    const view = feature ? supplementPoints.value.find((p) => p.key === feature.get('supplementKey')) : undefined;
    supplementTip.value = view
        ? { side, text: supplementPointDescription(view), x: evt.pixel[0], y: evt.pixel[1] }
        : null;
}

/** ポインタが地図から出たらツールチップを消す（ol@10 は Map の 'pointerleave' を流さないので viewport で受ける。解除は unmount で） */
function watchSupplementLeave(map: any) {
    const viewport = typeof map?.getViewport === 'function' ? map.getViewport() : undefined;
    if (!viewport?.addEventListener) return;
    const onLeave = () => { supplementTip.value = null; };
    viewport.addEventListener('pointerleave', onLeave);
    supplementLeaveCleanups.push(() => viewport.removeEventListener('pointerleave', onLeave));
}

/** 格上げ（補完点を対応点にする）。[紙, 地理] が gcps に入り、以後は人間の対応点（履歴は 1 件・Undo 1 回）。 */
const promoteSupplement = (view: SupplementPointView) => {
    if (documentEditsBlocked.value) return;
    const tin = tinObject.value;
    const yaxisMode = tin && typeof tin === 'object' ? tin.yaxisMode : undefined;
    gcps.value.push(supplementPointToGcp(view, currentEditingLayer.value, yaxisMode));
    editingID.value = String(gcps.value.length);
    gcpsToMarkers();
    syncLayerData();
};

/** 補完点の地図ごとの切り替え（map JSON 最上位の `supplementPairs: false`）。全層に同じ値を置く。 */
const supplementPairsEnabled = computed(() => layerTransformState.value.layers.value[0].buildOptions.supplementPairs !== false);

function selectSupplementPairs(enabled: boolean, event?: Event) {
    const applied = !documentEditsBlocked.value
        && layerTransformState.value.editLayers(layerTransformState.value.layers.value.map(({ layerId, buildOptions }) => ({
            layerId, edit: { buildOptions: { ...buildOptions, supplementPairs: enabled } },
        })));
    // `:checked` は文書の値が変わらないと描き直されない。拒否されたときは、ブラウザが切り替えた見た目を戻す。
    const input = event?.target;
    if (!applied && input instanceof HTMLInputElement) input.checked = !enabled;
}

// ---- 補完点で代わりがきく、手で打った対応点の検査（MaplatEditor#322） ----
// 頼まれたときだけ走らせる（1 点につき三角網 1 回分）。知らせるだけで、文書は変えない。消すのは人間。
const replaceableCheck = ref<
    | { status: 'running'; done: number; total: number }
    | { status: 'done'; items: ReplaceableGcp[]; checked: number }
    | { status: 'failed' }
    | null
>(null);
let replaceableGeneration = 0;

/** 今の層の入力で、検査を始められるか（三角網を持つ層で、文書を書き換え中でない） */
const replaceableCheckAvailable = computed(() => tinLegendVisible.value && !documentEditsBlocked.value);

async function checkReplaceableGcps() {
    if (!replaceableCheckAvailable.value) return;
    const index = currentEditingLayer.value;
    const layer = layerTransformState.value.layers.value[index];
    if (!layer) return;
    const generation = ++replaceableGeneration;
    const isCurrent = () => generation === replaceableGeneration;
    // 層の網とは別の鍵で計算し、層の網（局所更新の網）を汚さない
    const layerKey = `${layer.layerId}#replaceable`;
    // worker へ渡すので、reactive の proxy を外した素の値にする（proxy は postMessage で複製できない）
    const plainLayer = JSON.parse(JSON.stringify(layer)) as Parameters<typeof tinRequestOf>[0];
    const rebuild = async (gcpsIn: any[], edgesIn: any[]) => {
        const request = tinRequestOf({ ...plainLayer, gcps: gcpsIn, edges: edgesIn } as Parameters<typeof tinRequestOf>[0], layerKey, index);
        const [, compiled] = await editorComputeBackend.updateTin(request, isCurrent);
        return compiled as CompiledForReplaceable | string;
    };
    replaceableCheck.value = { status: 'running', done: 0, total: 0 };
    try {
        const layerGcps = (plainLayer.gcps ?? []).map(([pixel, geo]: any) => [pixel, geo]) as any[];
        const layerEdges = [...(plainLayer.edges ?? [])] as any[];
        const baseline = await rebuild(layerGcps, layerEdges);
        if (!isCurrent()) return;
        if (typeof baseline === 'string') {
            replaceableCheck.value = { status: 'failed' };
            return;
        }
        let total = 0;
        const items = await findReplaceableGcps({ gcps: layerGcps, edges: layerEdges, baseline }, rebuild, {
            isCurrent,
            onProgress: (progress) => {
                total = progress.total;
                if (isCurrent()) replaceableCheck.value = { status: 'running', ...progress };
            },
        });
        if (!isCurrent() || !items) return;
        replaceableCheck.value = { status: 'done', items, checked: total };
    } catch (error) {
        console.error('[replaceableGcps] check failed:', error);
        if (isCurrent()) replaceableCheck.value = { status: 'failed' };
    } finally {
        void editorComputeBackend.disposeLayer(layerKey);
    }
}

/** 検査の結果を閉じる（走っている検査もやめる） */
function closeReplaceableCheck() {
    replaceableGeneration++;
    replaceableCheck.value = null;
}

/** 一覧の対応点を選ぶ（地図の上の印と表の行が選ばれる。消すのは人間） */
function selectReplaceableGcp(item: ReplaceableGcp) {
    editingID.value = String(item.gcpIndex + 1);
    gcpsToMarkers();
    // 押した結果が目の前で分かるよう、両方の地図をその対応点へ寄せる（縮尺は変えない）
    const gcp = gcps.value[item.gcpIndex];
    if (!gcp) return;
    if (illstMap && illstSource) illstMap.getView().setCenter(illstSource.xy2SysCoord(gcp[0]) as number[]);
    const mercator = crsToMercator(gcp[1], activeLayerCrs.value);
    if (mercMap && mercator) mercMap.getView().setCenter(mercator as number[]);
}

// 対応点・層が変わったら、結果は古くなるので閉じる（走っている検査もやめる）
watch([() => layerTransformState.value.layers.value[currentEditingLayer.value]?.gcps, currentEditingLayer], () => {
    if (replaceableCheck.value) closeReplaceableCheck();
});

/**
 * 視点の変換モード（MaplatEditor#335）。地図全体で 1 つの値で、地図 JSON 最上位の `viewpointMode` に持つ。
 * 層の変換の状態（LayerTransformIntent）には入れない。selectViewpointMode が documentEdited() で Undo/Redo・isDirty・下書きに乗せる。
 */
const viewpointModeSelected = computed(() => effectiveViewpointMode(mapData.value.viewpointMode));

function selectViewpointMode(event: Event) {
    const select = event.target as HTMLSelectElement;
    if (documentEditsBlocked.value || !isViewpointMode(select.value)) {
        // 反映しないときは、ブラウザが切り替えた見た目を文書の値へ戻す。
        select.value = viewpointModeSelected.value;
        return;
    }
    writeViewpointModeSelection(mapData.value, originalMapData.value, select.value);
    documentEdited();
}

// 対象の層 ID はモデルが固定し、成功・失敗の両方で世代と現存性を照合する。
// updateTin は文書の編集ではない。読み込み直後（W2 の履歴の抑止中）にも計算を依頼する必要があるので、
// 履歴の復元の抑止は見ない。採用中・保存中は requestTin も自分で断る。
const updateTin = async (): Promise<boolean> => {
    if (adoptionInProgress.value || saveWriting.value || !illstSource) return false;
    const targetLayerId = layerIds.value[currentEditingLayer.value];
    if (!targetLayerId) return false;
    const model = layerTransformState.value;
    // 想定外の生成エラー（unknownError）は、次の機会に依頼し直す。
    if (!shouldRebuildTin(model.getTinState(targetLayerId))) {
        tinResultUpdate();
        return true;
    }
    return await model.requestTin(targetLayerId);
};

const boundsModifyEnd = (evt: any) => {
    activeMapGestures.delete(evt.target);
    // 掴んでいる間に、文書か座標の系が替わった時は、何も書かずに、今の文書の形で描き直す
    if (staleMapGestures.delete(evt.target)) { tinResultUpdate(); return; }
    // 枠は掴んだ形のまま画面に残るので、反映しない（主図・拒否・変化なし）ときは文書の形で描き直す。
    if (documentEditsBlocked.value) { tinResultUpdate(); return; }
    const feature = evt.features.getArray()[0];
    if (!feature || !illstSource) return;
    const geom = feature.getGeometry();
    if (!geom || geom.getType() !== 'Polygon') return;
    
    const coords = (geom as any).getCoordinates()[0]; // 外周リングを取得
    coords.pop(); // 末尾の重複点を除去して保存

    // 画像座標系に変換
    const imageCoords = coords.map((c: number[]) => {
        return arrayRoundTo(illstSource.sysCoord2Xy(c) as number[], 2);
    });

    const layerId = layerIds.value[currentEditingLayer.value];
    // 再計算が走る編集では、結果の到着で枠も描き直される。反映されないときは自分で戻す。
    if (!layerId || layerId === 'main' || !layerTransformState.value.editLayer(layerId, { bounds: imageCoords })) {
        tinResultUpdate();
    }
};

// A-1: 座標変換テスト（クリックした地点を相手地図に対応点で表示）
// 旧実装 mapedit.js onClick (L.581-649) に準拠
const onMapClick = async (evt: MapBrowserEvent<PointerEvent>) => {
    if (documentEditsBlocked.value || evt.originalEvent.altKey) return;
    if (!illstMap || !mercMap || !illstSource) return;
    // 試しのクリックごとに、前の試しのクリックの通知だけを消す（失敗の赤が次の成功の後まで残らないように。
    // 下書きの復元や保存の通知は消さない）
    clearOperationNotice('map-test');

    const isIllst = (evt.map ?? (evt as any).target) === illstMap;
    const distMap = isIllst ? mercMap : illstMap;
    const srcMarkerLoc = evt.coordinate;

    // 前回のテストピンをクリア
    illstCheckSource?.clear();
    mercCheckSource?.clear();

    const tin = tinObject.value;
    if (tin !== 'worldFile' && (typeof tin === 'string' || !tin)) {
        // TIN エラー状態（文字列が返された場合）
        const msg =
            tin === 'tooLessGcps' ? t('mapedit.testerror_too_short') :
            tin === 'tooLinear'   ? t('mapedit.testerror_too_linear') :
            tin === 'pointsOutside' ? t('mapedit.testerror_outside') :
            tin === 'edgeError'   ? t('mapedit.testerror_line') :
            // 対応点・必須エッジの形が合わない（MaplatEditor#375）は GCP タブのエラーバナーと同じ具体的な文を出す
            tin === 'invalidInput' ? currentLayerTinInputMessageText() :
                                    t('mapedit.testerror_unknown');
        notifyOperation({ origin: 'map-test', type: 'error', message: msg });
        return;
    }
    if (tin !== 'worldFile' && tin.strict_status === 'strict_error' && !isIllst) {
        notifyOperation({ origin: 'map-test',
            type: 'error', message: t('mapedit.testerror_valid_error')
        });
        return;
    }

    // srcXy: TIN 座標空間の入力点（illst 側: [illst_x, illst_y]、merc 側: [merc_x, merc_y]）
    const srcXy = isIllst
        ? illstSource.sysCoord2Xy(srcMarkerLoc)
        : srcMarkerLoc;

    // Plan A は WorldFileSurface、B/C は Tin と層の CRS を通す。
    const distXy = isIllst
        ? transformXyToMercator(srcXy, currentEditingLayer.value)
        : transformMercatorToXy(srcXy, currentEditingLayer.value);

    if (!distXy) {
        notifyOperation({ origin: 'map-test',
            type: 'error', message: t('mapedit.testerror_outside_map')
        });
        return;
    }

    const distMarkerLoc = isIllst ? distXy : illstSource.xy2SysCoord(distXy);
    distMap.getView().setCenter(distMarkerLoc);

    const style = new Style({
        image: new Icon({
            // 変換テストの点（凡例と同じ SVG）
            src: svgDataUrl(TRANSFORM_TEST_PIN_SVG),
            anchor: [0.5, 1]
        })
    });

    const { Feature } = await import('ol');
    const { Point: OlPoint } = await import('ol/geom');
    const srcFeature = new Feature({ geometry: new OlPoint(srcMarkerLoc) });
    const distFeature = new Feature({ geometry: new OlPoint(distMarkerLoc) });
    srcFeature.setStyle(style);
    distFeature.setStyle(style);
    (isIllst ? illstCheckSource : mercCheckSource)?.addFeature(srcFeature);
    (isIllst ? mercCheckSource : illstCheckSource)?.addFeature(distFeature);
};

const initMaps = async () => {

    // 地図の上の部品の名前（aria-label / title）を i18n で渡す
    const controlLabels = {
        zoomIn: t('mapedit.control_zoom_in'),
        zoomOut: t('mapedit.control_zoom_out'),
        resetRotation: t('mapedit.control_reset_rotation'),
    };

    // 1. Initialize Illustrated Map (LEFT side)
    illstMap = new MaplatMap({
        div: 'illstMap',
        interactions: interactionDefaults().extend([
            new DragRotateAndZoom({
                condition: altKeyOnly
            }),
            new Drag()
        ]),
        controls: mapOverlayControlDefaults(controlLabels)
    });
    // P1/P2 で contextmenu.disable() を呼ぶためインスタンスを保持する
    illstContextMenu = createContextMenu(illstMap);
    illstMap.addControl(illstContextMenu);

    // bounds 表示レイヤー（有効領域を赤ポリゴンで表示）
    const illstBoundsVSrc = new VectorSource({ wrapX: false });
    illstBoundsSource = illstBoundsVSrc;
    const illstBoundsLayer = new VectorLayer({
        source: illstBoundsVSrc,
        // ui-map-overlay-proposal §5-7: 地図の外形は縁取り付き（白 1.5px の halo と濃い灰の細線）。
        // 対応線（赤の実線）と見分けるため破線にする（凡例と同じ出どころ utils/mapLegend.ts）
        style: haloLineStyles(MAP_OUTLINE_COLOR, MAP_OUTLINE_WIDTH, { fill: 'rgba(0,0,0,0)', dash: MAP_OUTLINE_DASH })
    });
    illstBoundsLayer.set('name', 'bounds');
    // json レイヤー（TIN 三角形メッシュ）
    const illstJsonVSrc = new VectorSource({ wrapX: false });
    illstJsonSource = illstJsonVSrc;
    const illstJsonLayer = new VectorLayer({
        source: illstJsonVSrc
    });
    illstJsonLayer.set('name', 'json');
    // check レイヤー（座標変換テスト用ピン）
    const illstCheckVSrc = new VectorSource({ wrapX: false });
    illstCheckSource = illstCheckVSrc;
    const illstCheckLayer = new VectorLayer({ source: illstCheckVSrc });
    illstCheckLayer.set('name', 'check');
    const illstEdgesVSrc = new VectorSource({ wrapX: false });
    const illstEdgesLayer = new VectorLayer({
        source: illstEdgesVSrc
    });
    illstEdgesLayer.set('name', 'edges');
    // 補完点の印（MaplatEditor#321）。GCP の marker 層と分け、Drag・右クリック・選択の対象にしない
    const illstSupplementVSrc = new VectorSource({ wrapX: false });
    illstSupplementSource = illstSupplementVSrc;
    const illstSupplementLayer = new VectorLayer({ source: illstSupplementVSrc });
    illstSupplementLayer.set('name', 'supplement');
    // 三角網の表示部品（MaplatEditor#321）。同じく選択・ドラッグの対象にしない
    const illstTinDecorVSrc = new VectorSource({ wrapX: false });
    illstTinDecorSource = illstTinDecorVSrc;
    const illstTinDecorLayer = new VectorLayer({ source: illstTinDecorVSrc });
    illstTinDecorLayer.set('name', 'tinDecor');
    // 折れ点の印（人が打つ）。対応線の上に描き、選択・ドラッグは対応線の Modify に任せる
    const illstBendPointVSrc = new VectorSource({ wrapX: false });
    illstBendPointSource = illstBendPointVSrc;
    const illstBendPointLayer = new VectorLayer({ source: illstBendPointVSrc });
    illstBendPointLayer.set('name', 'bendPoint');
    const illstOverlay = illstMap.getLayer('overlay');
    if (illstOverlay && illstOverlay.getLayers) {
        illstOverlay.getLayers().push(illstBoundsLayer);
        illstOverlay.getLayers().push(illstJsonLayer);
        illstOverlay.getLayers().push(illstEdgesLayer);
        illstOverlay.getLayers().push(illstTinDecorLayer);
        illstOverlay.getLayers().push(illstBendPointLayer);
        illstOverlay.getLayers().push(illstSupplementLayer);
    }
    // check レイヤーはトップレベルに追加（overlay グループではない）
    illstMap.getLayers().push(illstCheckLayer);
    // クリックイベント: 座標変換テスト
    illstMap.on('click', onMapClick);
    // 補完点を指すと理由を出す（MaplatEditor#321）。地図から外れたら・地図が動いたら消す
    illstMap.on('pointermove', (evt: any) => supplementPointerMove('illst', evt));
    watchSupplementLeave(illstMap);
    illstMap.on('movestart', () => { supplementTip.value = null; });

    const illstEdgeModify = new Modify({
        source: illstEdgesVSrc as VectorSource,
        condition: edgeModifyCondition,
        // ui-map-overlay-proposal §5-7: 取っ手を編集中の図形の色（赤）にそろえ、縁取りを付ける
        style: editSketchStyleFunction('red')
    });
    illstEdgeModify.on('modifystart', edgeModifyStart);
    illstEdgeModify.on('modifyend', edgeModifyEnd);
    const illstEdgeSnap = new Snap({ source: illstEdgesVSrc as VectorSource });
    illstMap.addInteraction(illstEdgeModify);
    illstMap.addInteraction(illstEdgeSnap);

    const illstBoundsModify = new Modify({
        source: illstBoundsVSrc,
        style: editSketchStyleFunction('red')
    });
    illstBoundsModify.on('modifystart', (evt: any) => { activeMapGestures.add(evt.target); });
    illstBoundsModify.on('modifystart', (evt: any) => { staleMapGestures.delete(evt.target); });
    illstBoundsModify.on('modifyend', boundsModifyEnd);
    const illstBoundsSnap = new Snap({ source: illstBoundsVSrc });
    illstMap.addInteraction(illstBoundsModify);
    illstMap.addInteraction(illstBoundsSnap);

    // 2. Initialize Mercator Map (RIGHT side)
    mercMap = new MaplatMap({
        div: 'mercMap',
        interactions: interactionDefaults().extend([
            new DragRotateAndZoom({
                condition: altKeyOnly
            }),
            new Drag()
        ]),
        controls: mapOverlayControlDefaults(controlLabels).extend([
            // setSwitchableBaseMaps が renderPanel() を呼ぶためインスタンスを保持する。
            // ui-map-overlay-proposal §5-4: 今の選択の名前を札に出し、クリックで開く
            (baseMapSwitcher = createBaseMapSwitcher({
                tipLabel: t('mapedit.control_basemap'),
                labelOf: currentBaseMapLabel
            })).control
        ])
    });
    mercContextMenu = createContextMenu(mercMap);
    mercMap.addControl(mercContextMenu);

    // bounds 表示レイヤー（有効領域を赤ポリゴンで表示）
    const mercBoundsVSrc = new VectorSource({ wrapX: false });
    mercBoundsSource = mercBoundsVSrc;
    const mercBoundsLayer = new VectorLayer({
        source: mercBoundsVSrc,
        // ui-map-overlay-proposal §5-7: 地図の外形は縁取り付き（白 1.5px の halo と濃い灰の細線）。
        // 対応線（赤の実線）と見分けるため破線にする（凡例と同じ出どころ utils/mapLegend.ts）
        style: haloLineStyles(MAP_OUTLINE_COLOR, MAP_OUTLINE_WIDTH, { fill: 'rgba(0,0,0,0)', dash: MAP_OUTLINE_DASH })
    });
    mercBoundsLayer.set('name', 'bounds');
    // json レイヤー（TIN 三角形メッシュ）
    const mercJsonVSrc = new VectorSource({ wrapX: false });
    mercJsonSource = mercJsonVSrc;
    const mercJsonLayer = new VectorLayer({
        source: mercJsonVSrc
    });
    mercJsonLayer.set('name', 'json');
    // check レイヤー（座標変換テスト用ピン）
    const mercCheckVSrc = new VectorSource({ wrapX: false });
    mercCheckSource = mercCheckVSrc;
    const mercCheckLayer = new VectorLayer({ source: mercCheckVSrc });
    mercCheckLayer.set('name', 'check');
    const mercEdgesVSrc = new VectorSource({ wrapX: false });
    const mercEdgesLayer = new VectorLayer({
        source: mercEdgesVSrc
    });
    mercEdgesLayer.set('name', 'edges');
    // 補完点の印（MaplatEditor#321）。GCP の marker 層と分け、Drag・右クリック・選択の対象にしない
    const mercSupplementVSrc = new VectorSource({ wrapX: false });
    mercSupplementSource = mercSupplementVSrc;
    const mercSupplementLayer = new VectorLayer({ source: mercSupplementVSrc });
    mercSupplementLayer.set('name', 'supplement');
    // 三角網の表示部品（MaplatEditor#321）。同じく選択・ドラッグの対象にしない
    const mercTinDecorVSrc = new VectorSource({ wrapX: false });
    mercTinDecorSource = mercTinDecorVSrc;
    const mercTinDecorLayer = new VectorLayer({ source: mercTinDecorVSrc });
    mercTinDecorLayer.set('name', 'tinDecor');
    const mercBendPointVSrc = new VectorSource({ wrapX: false });
    mercBendPointSource = mercBendPointVSrc;
    const mercBendPointLayer = new VectorLayer({ source: mercBendPointVSrc });
    mercBendPointLayer.set('name', 'bendPoint');
    const mercOverlay = mercMap.getLayer('overlay');
    if (mercOverlay && mercOverlay.getLayers) {
        mercOverlay.getLayers().push(mercBoundsLayer);
        mercOverlay.getLayers().push(mercJsonLayer);
        mercOverlay.getLayers().push(mercEdgesLayer);
        mercOverlay.getLayers().push(mercTinDecorLayer);
        mercOverlay.getLayers().push(mercBendPointLayer);
        mercOverlay.getLayers().push(mercSupplementLayer);
    }
    // checkレイヤーはトップレベルに追加
    mercMap.getLayers().push(mercCheckLayer);
    // 補完点を指すと理由を出す（MaplatEditor#321）。地図から外れたら・地図が動いたら消す
    mercMap.on('pointermove', (evt: any) => supplementPointerMove('merc', evt));
    watchSupplementLeave(mercMap);
    mercMap.on('movestart', () => { supplementTip.value = null; });
    // C-8: 位置合わせマーカー専用レイヤ（check レイヤと同じくトップレベル）。
    // createContextMenu の layerFilter は marker/edges のみを拾う ∴ このレイヤ上の
    // マーカーを右クリックしても GCP 分岐へ落ちない
    const mercAlignVSrc = new VectorSource({ wrapX: false });
    const mercAlignLayer = new VectorLayer({ source: mercAlignVSrc });
    mercAlignLayer.set('name', 'basemapAlign');
    mercMap.getLayers().push(mercAlignLayer);
    // CRS 推定の残差矢印とベクタ比較プレビューの専用レイヤ（表示のみ。文書は変えない）
    const mercResidualVSrc = new VectorSource({ wrapX: false });
    crsResidualSource = mercResidualVSrc;
    // 残差の札「GCP #n: 〇 m」は、GCP が多い地図で重なり合って読めなくなる。重なる札は間引く（矢印の頭は残す）。
    // 札を間引いた GCP の値は、パネルの残差の表と、ズームして重ならなくなったときの札で読める
    const mercResidualLayer = new VectorLayer({ source: mercResidualVSrc, declutter: true });
    mercResidualLayer.set('name', 'crsResidual');
    mercMap.getLayers().push(mercResidualLayer);
    mercPreviewOverlayLayer = new Tile({ opacity: 0.7 });
    mercPreviewOverlayLayer.set('name', 'crsPreviewRaster');
    mercMap.getLayers().insertAt(1, mercPreviewOverlayLayer);
    const mercPreviewVSrc = new VectorSource({ wrapX: false });
    crsPreviewSource = mercPreviewVSrc;
    crsPreviewLayer = new VectorLayer({ source: mercPreviewVSrc, opacity: 0.7 });
    crsPreviewLayer.set('name', 'crsPreviewVector');
    mercMap.getLayers().push(crsPreviewLayer);
    // クリックイベント: 座標変換テスト
    mercMap.on('click', onMapClick);
    // 残差矢印の自動拡大は表示解像度で決めるので、拡縮で描き直す
    mercMap.getView().on('change:resolution', drawCrsResiduals);
    const mercEdgeModify = new Modify({
        source: mercEdgesVSrc as VectorSource,
        condition: edgeModifyCondition,
        style: editSketchStyleFunction('red')
    });
    mercEdgeModify.on('modifystart', edgeModifyStart);
    mercEdgeModify.on('modifyend', edgeModifyEnd);
    const mercEdgeSnap = new Snap({ source: mercEdgesVSrc as VectorSource });
    mercMap.addInteraction(mercEdgeModify);
    mercMap.addInteraction(mercEdgeSnap);

    // 旧実装 mapedit.js L.1283-1296 相当: 未移植のため一時コメントアウト
    // 地図の描画ごとにextentを送信し、表示範囲に重なる地図リストを取得する機能
    //
    // mercMap.on('postrender', () => {
    //     // 地図の描画ごとにextentを送信
    //     const extent = mercMap.getView().calculateExtent();
    //     (window as any).mapedit.checkExtentMap(extent);
    // });
    // // 表示範囲に重なる地図リストをVueに格納
    // (window as any).ipcRenderer.on('mapedit:extentMapList', (_event: any, mapIDs: string[]) => {
    //     // templateMaps に相当する ref を定義し、UIに反映する
    //     console.log('[checkExtentMap] overlapping mapIDs:', mapIDs);
    // });
    // // 1秒以内に新しいextentが来ていた場合のリトライ処理
    // (window as any).ipcRenderer.on('mapedit:checkExtentMapRetry', (_event: any, extent: number[]) => {
    //     (window as any).mapedit.checkExtentMap(extent);
    // });

    const geocoder = new Geocoder('nominatim', {
        provider: 'osm',
        lang: 'en-US',
        placeholder: t('mapedit.control_put_address'),
        limit: 5,
        keepOpen: false
    });
    
    // 住所検索時はジオコーダーのピンマーカーを非表示にする
    geocoder.on('addresschosen', () => {
        if (geocoder.getLayer && geocoder.getLayer()) {
            geocoder.getLayer().getSource().clear();
        }
    });
    
    mercMap.addControl(geocoder);
    
    // メルカトル地図のデフォルトビューを設定
    const mercView = mercMap.getView();
    mercView.setCenter([15545266.36, 4253560.83]); // 東京付近
    mercView.setZoom(5);

    // ベースマップの初期設定
    await setupBaseMaps();

    // 地図の上に重ねる部品を 配置へ並べる（左上の一列・右下の帰属表示）
    const overlayLabels = { searchAddress: t('mapedit.control_search_address') };
    layoutMapOverlayControls(document.getElementById('illstMap'), document.querySelector('[data-testid="map-overlay-tools-illst"]'), overlayLabels);
    layoutMapOverlayControls(document.getElementById('mercMap'), document.querySelector('[data-testid="map-overlay-tools-merc"]'), overlayLabels);
};

// ... (imports)

// mapSourceFactory + exchangeSource のみを行う軽量ヘルパー。
// loadMapTiles() 全体はこの後 gcps/edges/homePosition 等を「レイヤー0のデータ」として
// mapData.value から無条件に再代入する(2566行以降、syncLayerData 参照)。保存成功時の
// タイル参照リフレッシュ(applySuccess)はレイヤー文脈を保ったまま呼ばれる初のケースであり、
// loadMapTiles() をそのまま使うとサブレイヤー編集中(currentEditingLayer > 0)の gcps.value を
// レイヤー0データで意図せず上書きしてしまう。タイルソースの差し替えだけが目的の呼び出しは
// 本ヘルパーを使う(gcps/edges/ビュー中心/updateTin 等には一切触れない)
// タイルソースの同一性管理
// 拡張子の解決を1関数へ集約する。旧実装は mapData.extension を読んでいたが、
// 当該キーはどこからも書かれず常に undefined だった（latent な死引数）。
const resolveImageExtension = (md: any): string => md?.imageExtension || 'jpg';

// タイル実体の同一性を決めるキー。mapID（スラッグ）と attr（帰属表示）は含めない。
// 拡張子成分は url_ がある通常経路では冗長だが、url_ 不在で tiles/{mapID}/… を
// 組み立てる経路では独立した同一性要素になるため残す（注記）。
// IIIF から配信する地図のキー（url_ を混ぜない。IIIF でなければ null）
const iiifTileIdentityKey = (md: any): string | null => {
    const delivery = deliveryForSource(md);
    return delivery ? ['iiif', delivery.url, md?.width, md?.height].join('|') : null;
};
const tileIdentityKey = (md: any): string =>
    iiifTileIdentityKey(md) ?? [md?.url_, md?.width, md?.height, resolveImageExtension(md)].join('|');

// 現在 illstSource が構築された時点のキー。exchangeTileSource() の成功時のみ更新する
// （呼び出し元は :189 保存成功。loadMapTiles 冒頭。restoreHistoryState の3経路）
let illstSourceKey: string | null = null;
// E2E 診断用の成功回数カウンタ（a）
let illstSourceExchangeCount = 0;

// 作った源を、今の文書（mapData）の源として地図に入れる。await を挟まない
const installIllstSource = (source: any): void => {
    // 編集中の地図自身の帰属（mapedit.map_copyright）もソースに載せる
    // （innerHTML で描かれるので textAttributions でサニタイズする）
    source.setAttributions?.(illstAttributions());
    // 画像の座標と地図の上の座標の対応が替わる（画像の大きさが替わった）時は、前の源の上で始まった入力を無効にする
    if (illstSource && !sameIllstCoords(illstSource, source)) invalidateMapInput('illst');
    illstSource = source;
    illstMap.exchangeSource(source);
    // 成功時のみ更新する。失敗時は key を据え置き、次回の復元で再試行させる
    illstSourceKey = tileIdentityKey(mapData.value);
    illstSourceExchangeCount++;
};
// prepareFor（これから入れる文書）を渡した時は、その文書の源を作って返すだけで、地図には入れない
// （入れるのは、文書を入れたのと同じ同期の区間の installIllstSource）
const exchangeTileSource = async (prepareFor?: any): Promise<any> => {
    if (!illstMap) return null;
    const doc = prepareFor ?? mapData.value;
    const docMapID = prepareFor ? prepareFor.mapID : mapID.value;
    // IIIF から配信する地図はタイルの実体（url_）を持たない ∴ url を渡さず、
    // 配信先と大きさを渡して Core の 1 つの関数にタイルの URL を作らせる。
    const delivery = deliveryForSource(doc);
    const options: any = {
        mapID: docMapID,
        width: doc.width,
        height: doc.height,
        attr: doc.attr,
        noload: true, // HistMap/HistMap_tin を直接生成するためのフラグ
        imageExtension: resolveImageExtension(doc),
        // thumbnail 未指定だと MaplatCore mixin が相対仮置き fetch を行う
        // （file:// では dist/tmbs/ 宛に解決され必ず失敗）。絶対 URL / noImage を渡して通さない。
        // 同一性キー（tileIdentityKey）には含めない — 同一性は url_/width/height/imageExtension
        // で決まる現行契約を維持（資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり・地図の定義を maps/<slug>.json の設定ファイルに置き、アプリの sources にはその参照と上書きする値だけを書くという決まり・ベースマップのマスタを正本とし、アプリのソースは上書き差分だけを保存する決まり）
        thumbnail: await resolveSourceThumbnail(mapUid.value || docMapID)
    };
    if (delivery) {
        options.delivery = delivery;
    } else {
        // 旧版の未保存下書き（file://）や旧形式（app://local）の url_ は renderer から読めず、
        // 保存するまで左ペインが真っ白になった。表示のときだけ現行形へ写す（url_ は書き換えない。保存時の正規化は main）。
        // 同一性キー（tileIdentityKey）は生の url_ のまま
        options.url = displayTileUrl(doc.url_);
    }
    try {
        const source = await mapSourceFactory(options, {});
        if (!prepareFor) installIllstSource(source);
        return source;
    } catch (e) {
        console.error('[exchangeTileSource] mapSourceFactory でタイル読み込み失敗:', e);
        return null;
    }
};

// url（交換形）→ url_（ランタイム専用）の再導出。
//
// なぜ main へ問い合わせるか: url が空のとき url_ はタイル実体から組み立てる
// 必要があり、renderer に持ち込むと、URL の導出の統一で1本化した deriveRuntimeTileUrl が3箇所目として
// 復活する。∴ 導出は main（mapedit:deriveRuntimeTileUrl）に閉じたまま呼ぶ。
//
// lastDerivedUrl は「url_ を最後に導出したときの url」であって「入力欄の直前値」ではない。
// 入力欄基準にすると履歴復元で失効し、同じ値を再入力したときに早期 return して
// url と url_ が食い違う ＝ 本タスクが直すはずの症状を新経路で再導入してしまう。
// ∴ 更新は本関数の中だけで行い、経路 (a)(b) のどちらを通っても必ず更新される形にする。
let lastDerivedUrl: string | null = null;

/** 地図文書を丸ごと受け入れた直後に呼ぶ（url と url_ が対になっている状態の記録） */
const markRuntimeTileUrlDerived = () => {
    lastDerivedUrl = (mapData.value?.url ?? '') as string;
};

// 地図のタイルの持ち主（登録した画像・その最初の保存）が替わった回数。
// 「地図タイル URL」欄の確定は、着手時に見た回数と着地時の回数が違うとき、
// 登録した画像に負けて書き込まない（保存されるものと表示が一致するように）。
let tileOwnerEpoch = 0;
// 登録した画像の、最初の保存の途中。この間に着地する欄の URL の確定も、登録した画像に負ける
let imageFirstSaveInFlight = false;
// 登録した画像の一時の置き場の URL。その画像の最初の保存を見分ける印
let registeredImageTileUrl: string | null = null;

/**
 * url に対応する url_ を main から取り直して mapData へ反映する。
 *
 * @param requested 反映したい url。確定経路では入力値、復元経路では復元後の mapData.url
 * @param applyUrl  true なら mapData.url も requested で上書きする（確定経路）
 * @param exchange  true なら同一性キーが変わったときにタイル源を交換する
 * @returns **反映したか**（url_ ないし url を書いたか）。交換の有無ではない
 */
const refreshRuntimeTileUrl = async (
    requested: string,
    { applyUrl, exchange }: { applyUrl: boolean; exchange: boolean },
): Promise<boolean> => {
    if (requested === lastDerivedUrl) return false;

    // mapUpload と同じ作法: mapData への書き込みは **await の後にまとめて**行う。
    // await より前に書くと、その時点で履歴スナップショットが着地して
    // 「url は新しいが url_ は古い」中間エントリができ、Undo が1回で編集前へ戻らない（実測）。
    const captured = mapData.value;
    const whReady = !!(captured?.width && captured?.height);
    const ownerEpochAtStart = tileOwnerEpoch;

    let derived: string | undefined;
    if (whReady) {
        derived = await (window as any).mapedit.deriveRuntimeTileUrl(
            requested,
            mapUid.value || newMapUid,
        );
        // await を跨いで mapData が差し替わっていたら破棄する（後着の処理が正しい状態を作る）
        if (mapData.value !== captured) return false;
        // 欄の URL の確定は、着地までに地図の画像の登録・その最初の保存に競うと負ける
        // （登録した画像が勝つ。保存されるものと表示が一致するように、負けた確定は何も書かない）
        if (applyUrl && (tileOwnerEpoch !== ownerEpochAtStart || imageFirstSaveInFlight)) return false;
        lastDerivedUrl = requested;
    }

    if (applyUrl) {
        mapData.value.url = requested;
        documentEdited();
    }
    // 寸法未確定（＝タイルがまだ無い）なら url_ は触らない。
    // 入力値そのものは捨てずに保持する（利用者の編集を失わせない）
    if (!whReady) return applyUrl;

    mapData.value.url_ = derived;
    if (exchange && tileIdentityKey(mapData.value) !== illstSourceKey) {
        await exchangeTileSource();
    }
    return true;
};

// 確定したタイルの URL が、main からの導出の答えを待って着地するまでの数（読み直しの「入れてよいか」で見る。
// ボタンの見え方も読むので反応式）
const pendingTileUrlCommits = ref(0);

/**
 * タイルURL欄の確定（blur / Enter）。
 *
 * 入力欄は `v-model.lazy`（書きは空。下の tileUrlEntry）と `@change` で結んであり、確定はこの
 * `@change` の受け口だけが行う。既定の `v-model` は `input` イベントで**キー入力ごとに
 * mapData.url を書く**ため、確定前に履歴エントリが1つ着地してしまう（そのエントリは url_ が
 * 追随する前の中間状態になる）。mapUpload が1回の Undo で戻せるのは、mapData への書き込みが
 * await の後にまとめて起きるからであり、ここも同じ形に揃えた。
 */
const onTileUrlCommitted = async (event: Event) => {
    // IIIF のまま配る地図はタイルの URL を持たない（欄は入力できない形で出る）
    if (iiifDeliveryMap.value) return;
    pendingTileUrlCommits.value += 1;
    try {
        const next = (event.target as HTMLInputElement).value;
        const ownerEpochAtStart = tileOwnerEpoch;
        if (await refreshRuntimeTileUrl(next, { applyUrl: true, exchange: true })) {
            // await を跨いで着地した編集なので明示確定する（mapUpload と同型）
            commitHistorySnapshot();
        } else if (tileOwnerEpoch !== ownerEpochAtStart || imageFirstSaveInFlight) {
            // 登録した画像（の最初の保存）に負けた確定は、欄も文書の値へ戻す
            // （負けた字を欄に残すと、保存されるものと欄が食い違う）
            (event.target as HTMLInputElement).value = tileUrlEntry.value;
        }
    } finally {
        pendingTileUrlCommits.value -= 1;
    }
};

// 欄に出す値。確定は @change の受け口（onTileUrlCommitted）が行うので、ここでは書かない。
// v-model.lazy は、打ちかけの字を描き直しから守るためだけに使う（:value で結ぶと、
// 焦点が欄に在っても、描き直しのたびに確定前の字が消える）
const tileUrlEntry = computed<string>({
    get: () => mapData.value.url ?? '',
    set: () => {},
});

// installed: 呼び手がもう地図に入れた源（読み直しが、文書と同じ同期の区間で入れた時）。在れば作り直さない
const loadMapTiles = async (installed?: any) => {
    // 旧実装 reflectIllstMap に準拠: mapSourceFactory を使用
    // 非正方形タイル（HistMap）などの設定を適切に処理する
    const source = installed ?? await exchangeTileSource();
    if (!source) return;

    try {
        // illstMapのビュー中心を設定（旧実装 reflectIllstMap に完全準拠）
        // 旧実装は illstView.setCenter(initialCenter) のみ実行し、ビューのプロジェクションは変更しない
        const initialCenter = source.xy2SysCoord([mapData.value.width / 2, mapData.value.height / 2]);
        const illstView = illstMap.getView();
        illstView.setCenter(initialCenter);

        // 旧実装の mapDataCommon フロー（vueMap.setInitialMap(json) 相当）:
        // mapData から gcps/edges/homePosition を反映
        // W2: 源が mapData・宛先が ref の再同期（S2）。編集ではない。
        // setTimeout(...,100) 起動 + タイル source 待ちで着地時刻が不定なため、
        // 抑止しないと undo と redo の間に割り込んで redo 枝を破棄しうる（本不具合の主火種）
        withoutHistory('W2', () => {
            reflectActiveLayer();
            if (mapData.value.homePosition) homePosition.value = mapData.value.homePosition;
            if (mapData.value.mercZoom) mercZoom.value = mapData.value.mercZoom;
        });

        // mercMapのビューをGCPのバウンディングボックスに合わせて設定（旧実装 reflectIllstMap に準拠）
        // gcp[1] は既に EPSG:3857 座標（mercMap のクリックで記録）
        const gcpList = gcps.value.map((gcp) => [gcp[0], crsToMercator(gcp[1], activeLayerCrs.value)])
            .filter((gcp) => gcp[1] !== false);
        if (gcpList && gcpList.length > 0) {
            let center: number[], zoom: number;
            if (gcpList.length === 1) {
                center = gcpList[0][1];
                zoom = 16;
            } else {
                const results = gcpList.reduce((prev: any, curr: any, index: number) => {
                    const merc = curr[1];
                    prev[0][0] += merc[0];
                    prev[0][1] += merc[1];
                    if (merc[0] > prev[1][0]) prev[1][0] = merc[0];
                    if (merc[1] > prev[1][1]) prev[1][1] = merc[1];
                    if (merc[0] < prev[2][0]) prev[2][0] = merc[0];
                    if (merc[1] < prev[2][1]) prev[2][1] = merc[1];
                    if (index === gcpList.length - 1) {
                        const c = [prev[0][0] / gcpList.length, prev[0][1] / gcpList.length];
                        const deltax = prev[1][0] - prev[2][0];
                        const z = Math.log(600 / 256 * MERC_MAX * 2 / deltax) / Math.log(2);
                        return [c, z];
                    }
                    return prev;
                }, [[0, 0], [-MERC_MAX, -MERC_MAX], [MERC_MAX, MERC_MAX]]);
                center = results[0];
                zoom = results[1];
            }
            mercMap.getView().setCenter(center);
            mercMap.getView().setZoom(zoom);
        } else if (homePosition.value) {
            // GCPがない場合はhomePosition（EPSG:3857）を使用
            mercMap.getView().setCenter(transform(homePosition.value, 'EPSG:4326', 'EPSG:3857'));
            if (mercZoom.value) mercMap.getView().setZoom(mercZoom.value);
        }

        // マーカーを描画しTINを計算・表示（旧実装の gcpsToMarkers() + tinResultUpdate() 相当）
        gcpsToMarkers();
        // compiled 種付け済みレイヤーは再計算せず描画のみ行う
        // (compiled は再計算を省くための保存形式。無い/素体文字列のときだけ計算する)
        if (!tinObject.value || typeof tinObject.value === 'string') updateTin();
        else tinResultUpdate();

    } catch (e) {
        console.error('[loadMapTiles] mapSourceFactory でタイル読み込み失敗:', e);
    }
};

// auto 状態の有効範囲を地域指定モーダルにガイド表示するための bbox（+5% buffer 済み）
const baseMapRegionFallbackBbox = computed(() => {
    const raw = gcpAutoRange.bbox.value;
    return raw ? expandBboxByRatio(raw, 0.05) : null;
});

const getVisibleBaseMapID = (): string | null => {
    if (!mercMap) return null;
    const rootLayer = mercMap.getLayers().item(0);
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

// =========================================================
// ベースマップ位置合わせモード（〜）
// モード遷移・ボタン文言・バー表示値の正本はマイルストーン/
// =========================================================

// 地理面ベースマップ Group のレイヤ Collection を返す（group 指定時は未装着の Group を走査できる）
const getBaseMapLayerCollection = (group?: any) => {
    const rootLayer = group ?? mercMap?.getLayers?.()?.item?.(0);
    const layers = rootLayer?.get?.('layers') || rootLayer?.getLayers?.();
    return layers?.getArray ? layers : null;
};

// C-4: シフトのソースへの適用は単一実装へ集約する。呼び出し元は
// (1) setupBaseMaps 末尾（レイヤ再生成後） (2) 確定時 (3) 相遷移時 のすべて。
// P1/P2 では対象ベースマップの「実効値」だけを 0 にする。保持値 baseMapShifts は変えない
const applyBaseMapShifts = (group?: any) => {
    const layers = getBaseMapLayerCollection(group);
    if (!layers) return;
    layers.getArray().forEach((layer: any) => {
        const mapID = layer.get?.('mapID');
        if (!mapID) return;
        // google-editor-basemap（設計レビュー 2026-10-21 MINOR b）: Google 源は
        // ol/source/Google がタイル URL を組む（カスタムタイル関数ではない）ため、
        // mercatorXShift を書いても位置は変わらない。11 月は「シフトが効かない」を受け入れ、
        // 保持値を源へ書き込まない（効かない値を載せて「効いている」と誤読させない）
        const baseMapTms = baseMapList.value.find((tms: any) => tms.mapID === mapID);
        if (baseMapTms && baseMapProviderKindOf(baseMapTms) === 'google') return;
        const source: any = layer.getSource?.();
        if (!source) return;
        const shift = effectiveShiftOf(baseMapShifts.value, mapID, alignPhase.value, alignTargetMapID.value);
        const curX = source.mercatorXShift || 0;
        const curY = source.mercatorYShift || 0;
        if (curX === shift.x && curY === shift.y) return;  // 変わっていなければ再取得しない
        source.mercatorXShift = shift.x;
        source.mercatorYShift = shift.y;
        // refresh() は revision を進めるだけで、タイル破棄は renderer 側の revision 比較で起きる
        // （マイルストーン4 段機構。MaplatCore は変更しない = C-7）
        source.refresh();
    });
};

// 編集環境ストア map_base_map_shift から保持値を読み込む（前例 loadBaseMapVisibility の相似形。
// 呼び出し site も loadBaseMapVisibility と同じ 2 箇所に並置する）。行が無いベースマップは未登録 = 0 扱い
const loadBaseMapShifts = async () => {
    if (!baseMapVisibilityMapRef() || !(window as any).mapedit?.getBaseMapShiftsOfMapID) return;
    try {
        const rows = await (window as any).mapedit.getBaseMapShiftsOfMapID(baseMapVisibilityMapRef());
        baseMapShifts.value = Object.fromEntries(
            (Array.isArray(rows) ? rows : []).map((r: any) => [String(r.mapID), { x: Number(r.x), y: Number(r.y) }]));
        applyBaseMapShifts();
    } catch (e) {
        // 逸脱宣言: エラー UI は足さない（メモリ値は失敗しても正しい。次回入場時に最後の成功値へ戻るだけ）
        console.error('[loadBaseMapShifts] Failed:', e);
    }
};

// 即時書込。書く side は「確定」と「リセット」の 2 箇所だけ。
// メモリ更新（applyShiftOverwrite）が先・IPC は後の楽観更新で、0,0 は main 側が行 DELETE で表現する
const persistBaseMapShift = (baseMapID: string, shift: MercatorShift) => {
    if (!baseMapVisibilityMapRef() || !(window as any).mapedit?.setBaseMapShiftForMapID) return;
    void (window as any).mapedit.setBaseMapShiftForMapID(baseMapVisibilityMapRef(), baseMapID, shift.x, shift.y)
        .catch((e: any) => console.error('[persistBaseMapShift] Failed:', e));
};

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
    baseMapSwitcher?.control.renderPanel();
};

// 帰属表示とベースマップの名前を、地図の著作権表示の欄の書き換えと言語の切り替えに追随させる。
// OL の帰属表示と ol-layerswitcher のレイヤ名は innerHTML で描かれる。帰属表示は Core の
// 許可表で安全な HTML にし、ベースマップ名は escape して文字で出す。
const illstAttributions = (): string[] =>
    textAttributions(localizeTitle(mapData.value.attr, currentLang.value));

const applyIllstAttribution = () => {
    illstSource?.setAttributions?.(illstAttributions());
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
    baseMapSwitcher?.control.renderPanel();
    baseMapSwitcher?.refreshLabel();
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

// 地図面の操作不可（要件の文字どおりの読み: パン・ズームも止める）。
// 前例: PoiEditMap.vue の readOnly 処理（modify.setActive(false) + contextmenu.disable()）。
// MapEdit.vue に setActive の既存呼び出しは無く illstMap の interaction はすべて既定 active
// ∴ forEach(setActive(true)) で正しく戻る。
// 呼び出し相（設計レビューで決めた形）: P0→P1 で無効化し、P2 でも解除せず、
// P0 復帰（確定時）で再有効化する。要件の逐語「完了まで」と
// マイルストーンモード表（P2 の地図面 = 操作不可）に整合させた
const setIllstMapInteractive = (on: boolean) => {
    if (!illstMap) return;
    illstMap.getInteractions().forEach((i: any) => i.setActive(on));
    if (illstContextMenu) {
        if (on) illstContextMenu.enable(); else illstContextMenu.disable();
    }
};

// 位置合わせマーカー。同じ alignKind の既存フィーチャを消してから置く
// ∴ 常に最後の 1 点のみが残る
const alignMarkerStyle = (kind: 'reference' | 'groundTruth') => {
    const color = kind === 'reference' ? '#1E64C8' : '#C81E1E';
    const svg = `<svg version="1.1" xmlns="http://www.w3.org/2000/svg" x="0px" y="0px" width="20px" height="24px" viewBox="0 0 20 24" xml:space="preserve">
<line x1="10" y1="12" x2="10" y2="24" stroke="${color}" stroke-width="2"></line>
<circle cx="10" cy="8" r="7" fill="${color}" stroke="#FFFFFF" stroke-width="2"></circle></svg>`;
    return new Style({
        image: new Icon({ src: `data:image/svg+xml,${encodeURIComponent(svg)}`, anchor: [0.5, 1] })
    });
};

const placeAlignMarker = (kind: 'reference' | 'groundTruth', coord: number[]) => {
    if (!mercMap) return;
    const src = mercMap.getSource('basemapAlign');
    if (!src) return;
    src.getFeatures()
        .filter((ft: any) => ft.get('alignKind') === kind)
        .forEach((ft: any) => src.removeFeature(ft));
    mercMap.setMarker(coord, { alignKind: kind }, alignMarkerStyle(kind), 'basemapAlign');
};

const clearAlignMarkers = () => {
    if (!mercMap) return;
    mercMap.getSource('basemapAlign')?.clear();
};

// P1/P2 の地理面右クリックメニュー（1 項目のみ）から呼ばれる
const selectAlignPoint = (coordinate: number[]) => {
    const point = [coordinate[0], coordinate[1]];
    if (alignPhase.value === 'P1') {
        alignReferencePoint.value = point;
        placeAlignMarker('reference', point);
    } else if (alignPhase.value === 'P2') {
        alignGroundTruth.value = point;
        placeAlignMarker('groundTruth', point);
    }
};

// ベースマップの可視レイヤをプログラム的に切り替える（OSM 強制と確定時の復帰に使う）。
// setVisible は OL レイヤの change:visible 購読を発火させ currentBaseMapID が追随する
const setVisibleBaseMapLayer = (mapID: string) => {
    const layers = getBaseMapLayerCollection();
    if (!layers) return;
    layers.getArray().forEach((layer: any) => {
        if (!layer.get?.('mapID')) return;
        layer.setVisible(layer.get('mapID') === mapID);
    });
};

// バー表示: 常に「対象ベースマップの保持値」を出す。実効値は出さない。
// P0 では表示中のベースマップ、P1/P2 では対象ベースマップのもの
const alignBarMapID = computed(() =>
    alignPhase.value === 'P0' ? currentBaseMapID.value : alignTargetMapID.value);
const alignShiftDisplay = computed(() => {
    const id = alignBarMapID.value;
    const held = (id && baseMapShifts.value[id]) || { x: 0, y: 0 };
    // 表示は toFixed(2)（前例: アプリソース override の step="0.01"）。内部の保持値は丸めない
    return { x: held.x.toFixed(2), y: held.y.toFixed(2) };
});
const alignPhaseButtonLabel = computed(() =>
    alignPhase.value === 'P0' ? t('mapedit.basemap_align_start')
    : alignPhase.value === 'P1' ? t('mapedit.basemap_align_reference_done')
    : t('mapedit.basemap_align_ground_truth_done'));
// Q1（人間回答）: 対象ベースマップが OSM 自身のときは編集開始を無効化する。
// P1/P2 では基準点 / Ground Truth を置くまで完了ボタンを無効にする
// （置かずに完了すると確定式 GT − 基準点 が成立しないため。最小の防御であり相は増やさない）
const alignPhaseButtonDisabled = computed(() =>
    alignPhase.value === 'P0' ? currentBaseMapID.value === 'osm'
    : alignPhase.value === 'P1' ? alignReferencePoint.value === null
    : alignGroundTruth.value === null);

const startBasemapAlign = () => {                       // P0 → P1
    if (currentBaseMapID.value === 'osm') return;       // Q1: ボタン disabled と二重の防御
    alignTargetMapID.value = currentBaseMapID.value;    // P0→P1 遷移で現在値を写す（「その時のベースマップ」）
    alignReferencePoint.value = null;
    alignGroundTruth.value = null;
    alignPhase.value = 'P1';
    setIllstMapInteractive(false);
    applySwitchableBaseMapsForPhase();
    applyBaseMapShifts();                               // 対象の実効値を 0 へ
};

const finishReferencePhase = () => {                    // P1 → P2
    if (alignReferencePoint.value === null) return;
    alignPhase.value = 'P2';
    setVisibleBaseMapLayer('osm');                      // osm は強制常時有効 ∴ 必ず存在する
    applySwitchableBaseMapsForPhase();                  // 対象以外へは切替可
    applyBaseMapShifts();                               // 非対象には保持値・対象は 0 のまま
};

// P1/P2 を離れて P0 へ戻る後始末の単一実装。
// 確定（finishGroundTruthPhase）とキャンセル（cancelBasemapAlign）の両方がこの 1 本を呼ぶ。
// 内容は位置合わせモード導入時の finishGroundTruthPhase 後半（P0 復帰 8 要素）をそのまま関数抽出したもの
const leaveAlignEditPhases = (restoreMapID: string | null) => {
    alignPhase.value = 'P0';
    clearAlignMarkers();                                // 両マーカーを消す
    alignReferencePoint.value = null;
    alignGroundTruth.value = null;
    setIllstMapInteractive(true);                       // P0 復帰で再有効化
    applySwitchableBaseMapsForPhase();
    if (restoreMapID) setVisibleBaseMapLayer(restoreMapID);  // 対象ベースマップへ表示を戻す（P2 の OSM から）
    applyBaseMapShifts();                               // 保持値の実効値を反映
    alignTargetMapID.value = null;
};

const finishGroundTruthPhase = () => {                  // P2 → P0（確定）
    const reference = alignReferencePoint.value;
    const groundTruth = alignGroundTruth.value;
    const target = alignTargetMapID.value;
    if (!reference || !groundTruth || !target) return;
    // C-2: shift = P_groundTruth − P_reference。合成は上書きであり加算しない
    const shift = computeMercatorShift(reference, groundTruth);
    baseMapShifts.value = applyShiftOverwrite(baseMapShifts.value, target, shift);
    leaveAlignEditPhases(target);
    persistBaseMapShift(target, shift);                 // 確定で即時永続化（メモリが先・IPC は後）
};

// 編集中（P1/P2）のキャンセル。基準点指定作業を終了して P0 へ戻るだけで、
// シフトの計算・上書き・永続化は一切行わない（保持値不変）
const cancelBasemapAlign = () => {
    if (alignPhase.value === 'P0') return;
    leaveAlignEditPhases(alignTargetMapID.value);
};

// 非編集時（P0）のリセット。表示中ベースマップの保持値を 0,0 へ（メモリ上書き →
// 単一適用 → 即時永続化。0,0 の永続化は main 側で行 DELETE になる = 再入場後も 0）
const resetBaseMapShift = () => {
    const target = alignBarMapID.value;
    if (alignPhase.value !== 'P0' || !target) return;
    baseMapShifts.value = applyShiftOverwrite(baseMapShifts.value, target, { x: 0, y: 0 });
    applyBaseMapShifts();
    persistBaseMapShift(target, { x: 0, y: 0 });
};

const onAlignPhaseButton = () => {
    if (alignPhase.value === 'P0') startBasemapAlign();
    else if (alignPhase.value === 'P1') finishReferencePhase();
    else finishGroundTruthPhase();
};

// 第 2 ボタン（相ボタンの一つ左隣）。P0 = リセット / P1・P2 = キャンセル（表が正本）
const alignSecondButtonLabel = computed(() =>
    alignPhase.value === 'P0' ? t('mapedit.basemap_align_reset') : t('mapedit.basemap_align_cancel'));
// P0 では保持値 0,0（未登録含む）なら無効。P1/P2 のキャンセルは常に押せる
// （相ボタンが disabled でも独立して効く）
const alignSecondButtonDisabled = computed(() => {
    if (alignPhase.value !== 'P0') return false;
    const id = alignBarMapID.value;
    if (!id) return true;
    const held = baseMapShifts.value[id];
    return !held || isZeroShift(held);
});
const onAlignSecondButton = () => {
    if (alignPhase.value === 'P0') resetBaseMapShift();
    else cancelBasemapAlign();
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
    if (!mercMap) return;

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

    const mapLayers = mercMap.getLayers();
    // インデックス0（デフォルトベースレイヤー）をグループに置き換え
    mapLayers.setAt(0, layerGroup);

    // レイヤ再構築は title を新たに載せ直す ∴ P1/P2 中に
    // 再構築が起きると切替禁止が解ける。相に応じて呼び直す
    applySwitchableBaseMapsForPhase();
    baseMapSwitcher?.refreshLabel();
};

/*
const changeBaseMap = async () => {
    // 廃止: LayerSwitcher がベースマップ切り替えを処理する
};
*/

// =========================================================
// ProgressModal: 旧実装の vueModal 相当
// vueModal.show() / .progress() / .finish() / .hide() を
// Vue 3 のリアクティブ state として再実装
// =========================================================
const modalVisible = ref(false);
const modalText = ref('');
// modalText と対になる i18n 補間パラメータ。
// 更新は必ず**オブジェクトごと差し替える**（プロパティ単位で書き換えると ref の参照が
// 変わらず ProgressModal 側の computed が再評価されない）
const modalTextParams = ref<Record<string, unknown> | undefined>(undefined);
const modalPercent = ref(0);
const modalProgressText = ref('');
const modalEnableClose = ref(false);
// 中断ボタンの有無。地図画像の取り込みの間だけ立てる（エクスポート・タイル生成では出さない）
const modalCancelable = ref(false);
// 中断の宛先。地図画像の取り込み（既定）か、MBTiles の書き出し
const modalCancelTarget = ref<'import' | 'mbtiles'>('import');
// 中断を要求したあと（その場の応答。ボタンを押せなくして、結果を待つ）
const modalCancelPending = ref(false);
// 中断を頼んでから結果が届くまでの間。進み具合の文を「中断しています…」に替える
// （原寸デコードの最中は割り込めず、結果まで時間がかかることがある。その間も頼んだことが見える）
const modalCancelWaiting = computed(() => modalCancelPending.value && !modalEnableClose.value);

/** vueModal.show(text) 相当。cancelable を付けると進み具合の下に中断ボタンが出る */
const modalShow = (textKey: string, params?: Record<string, unknown>, opts?: { cancelable?: boolean; cancelTarget?: 'import' | 'mbtiles' }) => {
    modalText.value = textKey;
    modalTextParams.value = params;
    modalPercent.value = 0;
    modalProgressText.value = '';
    modalEnableClose.value = false;
    modalCancelable.value = opts?.cancelable === true;
    modalCancelTarget.value = opts?.cancelTarget ?? 'import';
    modalCancelPending.value = false;
    modalVisible.value = true;
};
/** vueModal.progress(text, percent, progressText) 相当 — IPC progress イベントから呼ぶ */
const modalProgress = (textKey: string, percent: number, progressText: string, params?: Record<string, unknown>) => {
    modalText.value = textKey;
    modalTextParams.value = params;
    modalPercent.value = percent;
    modalProgressText.value = progressText;
};
/** vueModal.finish(text) 相当 — 処理完了時に呼ぶ */
const modalFinish = (textKey: string, params?: Record<string, unknown>) => {
    modalText.value = textKey;
    // オブジェクトごと差し替える（リアクティビティ設計）
    modalTextParams.value = params;
    modalEnableClose.value = true;
};
/** vueModal.hide() 相当 — OK ボタンクリック or 自動非表示 */
const modalHide = () => {
    modalVisible.value = false;
};

/**
 * 旧実装: $emit('mapUpload') → vueMap.$on('mapUpload') 相当
 * GCPが存在する場合は確認ダイアログを表示してからアップロード
 *
 * 旧実装の処理:
 * 1. GCPがある場合: 上書き確認ダイアログ
 * 2. vueModal.show(t('mapedit.image_uploading'))
 * 3. window.mapupload.showMapSelectDialog(t('mapupload.map_image'))
 * 4. 結果受信後: mapData更新 → loadMapTiles() → gcpsToMarkers() → updateTin()
 */
const applyMapImageResult = async (arg: any): Promise<void> => {
    // 画像の登録は両サイズのサムネイルを作り直すので、前の段から引き継いだ確定待ちは持ち越さない
    thumbnailReplace.restoreState(null);
    if (arg.delivery) {
        mapData.value.delivery = arg.delivery;
        mapData.value.width = arg.width;
        mapData.value.height = arg.height;
        delete mapData.value.url_;
        // delivery は地図画像の配信先そのものを表すため、手入力タイル URL は残さない。
        delete mapData.value.url;
        delete mapData.value.imageExtension;
        if (Array.isArray(arg.warnings) && arg.warnings.length > 0) {
            notifyOperation({ type: 'info', message: t('mapedit.picker.thumbnail_unavailable') });
        }
    } else {
        mapData.value.width = arg.width;
        mapData.value.height = arg.height;
        mapData.value.url_ = arg.url;
        // jpg は地図の既定拡張子なので保存時の値を省略する（従来どおり）。
        if (arg.imageExtension === 'jpg') {
            mapData.value.imageExtension = undefined;
        } else {
            mapData.value.imageExtension = arg.imageExtension;
        }
        delete mapData.value.delivery;
        // 登録した画像が地図の画像そのものなので、手入力タイル URL は残さない
        // （配信先から画像を選んだときと同じ扱い。残すと保存後の読み込みで欄の URL から
        // 表示用の URL が導かれ、保存のときに見えていた登録した画像と食い違う）
        mapData.value.url = '';
        if (Array.isArray(arg.warnings) && arg.warnings.length > 0) {
            notifyOperation({ type: 'info', message: t('mapedit.picker.thumbnail_unavailable') });
        }
    }
    // 登録で地図のタイルの持ち主が替わる。着手済みの欄の URL の確定は、これより後で負ける
    tileOwnerEpoch++;
    registeredImageTileUrl = arg.delivery ? null : (arg.url ?? null);
    // 欄の URL を消した（あるいは替えた）ので、同じ URL の再入力が早期 return で無視されないようにする
    markRuntimeTileUrlDerived();
    // await を跨いで着地した編集を履歴に確定してから、地図の源と対応点を作り直す。
    // U17: await を跨いで着地した編集。直後に W2 を内包する loadMapTiles() へ入るため、
    // ここで明示確定しないと履歴に残らない。
    if (!layerTransformState.value.editLayer('main', { bounds: [arg.width, arg.height] })) commitHistorySnapshot();
    await loadMapTiles();
    gcpsToMarkers();
    updateTin();
};

const runLocalUpload = async (): Promise<void> => {
    if (isUnmounted || documentEditsBlocked.value) return;
    // 取り込みのあいだだけ中断ボタンを出す（生成物を残さず取り込み前の状態へ戻せる）
    modalShow('mapedit.image_uploading', undefined, { cancelable: true });
    const unsubscribe = window.mapedit.onProgress((progress) => {
        modalProgress(progress.text, progress.percent, progress.progress);
    });
    try {
        // 旧実装: window.mapupload.showMapSelectDialog(t('mapupload.map_image'))
        // 下書きの asset uid（3529行の asset-uid / 1988行の draft キーと同一値）を
        // 渡し、staging を <draftTileRoot>/<assetUid> に per-draft 化する
        const invokeUpload = (confirmed?: boolean) =>
            window.mapupload!.showMapSelectDialog(
                t('mapupload.map_image'),
                mapUid.value || newMapUid,
                confirmed,
            );
        let arg = await invokeUpload();

        // 取り込み前の確認。**同じ IPC へ confirmed を載せて再送**する
        // （useRevisionedAssetSave の revision 衝突と同形）。main が選択を保持しているため
        // ファイル選択ダイアログは再表示されない。この時点でデコードもタイル化も、
        // staging dir のクリアすらまだ起きていないので、キャンセルの後始末は不要である。
        if (arg.needsConfirmation === 'long_import') {
            const confirmLong = await (window as any).dialog.showMessageBox({
                type: 'info',
                buttons: ['OK', 'Cancel'],
                cancelId: 1,
                message: t('mapedit.confirm_long_image_import', {
                    megapixels: Math.round(arg.megapixels),
                }),
            });
            if (confirmLong.response === 1 || isUnmounted || documentEditsBlocked.value) {
                modalHide();
                return;
            }
            arg = await invokeUpload(true);
        }
        if (isUnmounted || documentEditsBlocked.value) {
            modalHide();
            return;
        }

        if (arg.err) {
            if (arg.err === 'Canceled') {
                modalHide();
                return;
            }
            if (arg.err === 'Interrupted') {
                // 利用者が中断した。生成途中のタイル・一時ファイルは残さず、
                // 取り込み前の状態へ戻してからこの応答が届く（結果はこの文で見える）
                modalFinish('mapedit.import_interrupted');
                return;
            }
            console.error('[mapUpload] Error:', arg.err);
            // 分岐鍵は arg.prediction の有無。
            // prediction は「全部入りか無しか」なので、あれば数値は揃っている。
            // 無い場合（予測できなかった失敗）は従来どおり汎用文言へ落とす。
            // 英文メッセージの文字列 parse は renderer では行わない（main 側で errorCode 化済み）。
            if (arg.errorCode === 'jpeg_machine_limit') {
                // この機械では構造的に扱えない。machine は「全部入りか無しか」で
                // あり、この errorCode のときは必ず揃っている
                modalFinish('mapedit.error_image_machine_limit', {
                    megapixels: Math.round(arg.machine.megapixels),
                    required: arg.machine.requiredHeapMB,
                    available: arg.machine.availableHeapMB,
                });
            } else if (arg.errorCode === 'jpeg_memory_limit' && arg.prediction) {
                modalFinish('mapedit.error_image_memory_limit', {
                    required: arg.prediction.requiredMemoryMB,
                    configured: arg.configuredMB,
                    recommended: arg.prediction.recommendedMemoryMB,
                });
            } else if (arg.errorCode === 'jpeg_resolution_limit' && arg.prediction) {
                modalFinish('mapedit.error_image_resolution_limit', {
                    megapixels: Math.round(arg.prediction.megapixels),
                    configured: arg.configuredMP,
                    recommended: arg.prediction.recommendedResolutionMP,
                });
            } else {
                modalFinish('mapedit.error_image_upload');
            }
            return;
        }

        // 旧実装どおり、成功文言を先に出してから地図データを書き換える。
        modalFinish('mapedit.success_image_upload');
        await applyMapImageResult(arg);
    } finally {
        unsubscribe();
    }
};

const applyExternalPick = async (id: string): Promise<void> => {
    if (isUnmounted || documentEditsBlocked.value) return;
    if (mapImageSources.picking.value || !mapImageSources.selected.value) return;
    // 選んでいる間に、今の地図の uid が変わっていないかを、答えが届いた時に見る
    const target = mapUid.value || newMapUid;
    modalShow('mapedit.image_uploading');
    const outcome = await mapImageSources.pick(id);
    if (isUnmounted || documentEditsBlocked.value) {
        mapImageSources.close();
        modalHide();
        return;
    }
    // 閉じた・開き直した後の答えは捨てる。何も書かず、何も出さない
    if (outcome.kind === 'dropped') {
        modalHide();
        return;
    }
    // 呼んだ時の地図と違う地図になった。答えは別の地図のために作られた物なので、書かずに知らせる
    if ((mapUid.value || newMapUid) !== target) {
        mapImageSources.close();
        modalHide();
        notifyOperation({ type: 'error', message: t('plugin_source.pick_failed') });
        return;
    }
    if (outcome.kind === 'gone') {
        modalHide();
        notifyOperation({ type: 'error', message: t('plugin_source.pick_withdrawn') });
        return;
    }
    if (outcome.kind === 'failed') {
        mapImageSources.close();
        modalHide();
        notifyOperation({ type: 'error', message: outcome.message });
        return;
    }
    // 検査は合成部品が済ませた。ここから先は書き始めた後で、例外を利用者向けの失敗表示へ置き換えない。
    mapImageSources.close();
    modalFinish('mapedit.success_image_upload');
    try {
        const { delivery, width, height, warnings } = outcome.value;
        if (warnings.length > 0) {
            notifyOperation({ type: 'info', message: warnings[0], detail: warnings.slice(1).join('\n') });
        }
        await applyMapImageResult({ delivery, width, height });
    } catch (error) {
        console.error('[mapUpload] External image selection failed:', error);
    }
};

const mapUpload = async () => {
    if (documentEditsBlocked.value) return;
    // 選んでいる最中に呼ばれたら何もしない（開き直しは、待っている選択を捨てる）
    if (mapImageSources.picking.value) return;
    // 入口は、表を同期に読み直した値で判断する（ボタンの見え方の値は、表の知らせまで古い）
    mapImageSources.open();
    // 配信先がある地図は、選び元がある時に限って差し替えを許す。
    if (mapUploadBlocked.value) return;
    // GCPが存在する場合は、選択画面を開く前に上書き確認する。
    if (gcpsEditReady.value) {
        const confirm = await (window as any).dialog.showMessageBox({
            type: 'info',
            buttons: ['OK', 'Cancel'],
            cancelId: 1,
            message: t('mapedit.confirm_override_image')
        });
        if (confirm.response === 1 || isUnmounted || documentEditsBlocked.value) return;
    }
    // 確かめの間に選択が始まっていたら、何もしない
    if (mapImageSources.picking.value) return;
    // 確かめの間に選び元が外れていないかを、もう一度、表を同期に読み直して見る
    if (mapImageSources.open()) {
        mapImagePickerVisible.value = true;
        return;
    }
    if (mapUploadBlocked.value) return;
    await runLocalUpload();
};

// 選ぶ画面の「パソコンから」。選ぶ画面は、この後すぐ閉じる
const onPickLocal = (): void => {
    if (mapImageSources.picking.value) return;
    mapImageSources.open();
    if (mapUploadBlocked.value) return;
    void runLocalUpload();
};

// 選ぶ画面は、選んだ時は external の後に close を出す。選んだ時には合成部品を閉じず（選択が走っている）、
// やめた時・手元を選んだ時にだけ閉じる
const onMapImagePickerClose = (): void => {
    mapImagePickerVisible.value = false;
    if (!mapImageSources.picking.value) mapImageSources.close();
};

// 進み具合の画面の閉じるは、選んでいる間は、応答が無い印が立っている時だけ押せる。押されたら答えを捨てる
const onProgressModalClose = (): void => {
    if (mapImageSources.picking.value) mapImageSources.close();
    modalHide();
};

/**
 * 進み具合の下の「中断」。地図画像の取り込みの間だけ出る。
 *
 * 押したその場でボタンを押せなくし（送らず届く・その場）、main に中断を頼む。
 * 結果は走っている showMapSelectDialog の応答として届き、
 * `{ err: 'Interrupted' }` なら「中断しました」、確定の方が先に勝ったら成功の文が
 * そのまま出る（済んだ取り込みを捨てない）。どちらでもモーダルの文に結果が見える。
 */
const onProgressCancel = async (): Promise<void> => {
    if (!modalCancelable.value || modalCancelPending.value || modalEnableClose.value) return;
    modalCancelPending.value = true;
    try {
        if (modalCancelTarget.value === 'mbtiles') await window.mbtiles.cancel();
        else await window.mapupload?.cancelMapImport();
    } catch (error) {
        // 中断の要求が届かなかった。走っている取り込み（書き出し）は続き、結果は通常どおり出る
        console.error('[mapupload] cancel failed:', error);
    }
};

/**
 * 旧実装: vueMap.$on('saveMap') 相当 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり: uid正準 + revision楽観ロック)
 * 1. 確認ダイアログ
 * 2. 予約再確認 (confirmForSave。改名は UID 維持の slug 付け替え =、
 *    複製化確認ダイアログは撤去。複製は T10 の専用導線が copyFromUid 経路を再利用する)
 * 3. mapedit:save IPC を { mapObject, tins, uid?, slug, expectedRevision?, copyFromUid?,
 *    renameFromSlug?, create? } で呼ぶ
 * 4. 成功反映・revision-conflict(読み直す/上書き)・部分成功 Error{revision} の引き継ぎは
 *    useRevisionedAssetSave (saveHandle) が共通処理する
 */
let mapSaveSucceeded = false;
// 確認後〜performSave 開始までの準備区間(予約再確認・TIN計算待ち)も
// Busy カバー対象にする。saving(useRevisionedAssetSave) は performSave 中しか立たないため
const preparingSave = ref(false);
const saveMap = async (): Promise<boolean> => {
    if (documentEditsBlocked.value || preparingSave.value || saving.value || saveError.value) return false; // 判定は通常保存と保存してエクスポートで共有
    preparingSave.value = true;
    try {
        saveOperationError.value = null;
        const confirmResult = await (window as any).dialog.showMessageBox({
            type: 'info',
            buttons: ['OK', 'Cancel'],
            cancelId: 1,
            message: t('mapedit.confirm_save')
        });
        if (confirmResult.response === 1) return false;
        return await saveMapAfterConfirm();
    } finally {
        preparingSave.value = false;
    }
};

const saveMapAfterConfirm = async (): Promise<boolean> => {
    if (documentEditsBlocked.value) return false;
    const model = layerTransformState.value;
    const result = await model.save(async ({ layers, tins: latestTins }) => {
        // 保存直前の予約再確認も採用と保存を排他するモデルの内側で行う。
        const slugOk = await slugField.value?.confirmForSave() ?? true;
        if (!slugOk) {
            saveOperationError.value = t('mapedit.error_duplicate_id');
            return false;
        }
        const saveValue = cloneDeep(mapData.value);
        const sentDocument = cloneDeep(saveValue);
        saveValue.strictMode = layers[0].buildOptions.strictMode;
        saveValue.vertexMode = layers[0].buildOptions.vertexMode;
        const sendUid: string | undefined = mapUid.value ?? undefined;
        const copyFromUid: string | undefined = copyFromUidSource.value || undefined;
        // 永続化するのは意図ではなく実結果。B から C へ降格していれば C の compiled を書く。
        const tins = latestTins.map((tin) => typeof tin === 'string' ? tin : tin.getCompiled());
        pendingSave = { saveValue, sentDocument, tins, sendUid, copyFromUid };
        mapSaveSucceeded = false;
        // 登録した画像の最初の保存。この保存が地図のタイルを確定させるまでの間、
        // 着地する欄の URL の確定は登録した画像に負け（保存されるものと表示が一致する）
        if (registeredImageTileUrl && saveValue.url_ === registeredImageTileUrl) {
            imageFirstSaveInFlight = true;
        }
        try {
            if (sendUid) await performSave();
            else await performSave({ expectedRevision: undefined });
            return mapSaveSucceeded;
        } catch (error) {
            console.error('[saveMap]', error);
            saveOperationError.value = t('mapedit.error_saving');
            return false;
        } finally {
            if (imageFirstSaveInFlight) {
                imageFirstSaveInFlight = false;
                registeredImageTileUrl = null;
                // 保存の前後に着手した欄の URL の確定より、登録した画像（のタイル）を勝たせる
                tileOwnerEpoch++;
            }
            pendingSave = null;
        }
    });
    if (!result.ok && (result.reason === 'generationChanged' || result.reason === 'buildFailed')) {
        saveOperationError.value = t('mapedit.error_saving');
    }
    return result.ok;
};

/**
 * revision-conflict 後の「読み直す」: 最新の保存済み状態をuidで再取得して編集状態を置き換える。
 * 読み直したら 'reloaded'。canInsert が「入れてよいか」でなければ、何も書かずに 'kept'。
 * 読み直せなかったら false（「外の置き場へ移す」の後に、読み直せなかったことを知らせるため）。
 * canInsert は、保存版を取りに行く前と、届いた直後の 2 回だけ尋ねる（省けば常に読み直す）。
 */
const reloadFromStore = async (canInsert?: () => boolean): Promise<'reloaded' | 'kept' | false> => {
    if (!mapUid.value) return false;
    try {
        if (canInsert && !canInsert()) return 'kept';
        const data = await (window as any).mapedit.request(mapUid.value);
        if (!data || isUnmounted) return false;
        // 届いた直後にもう一度尋ね、だめなら何も書かずに残す（ここから書き込みまでの間に await を置かない）
        if (canInsert && !canInsert()) return 'kept';
        const reloadCompiledTins = extractCompiledTins(data);
        // 開くとき（onMounted）と同じく、配れない配信先は地図の源に渡さない
        const delivery = deliveryForSource(data);
        if (delivery) data.delivery = delivery;
        else delete data.delivery;
        if (!data.status) data.status = 'Update';
        // 入れてよいかを尋ねる呼び手（利用者が編集を続けている間に読み直す道）で、保存版の画像が、出ている画像と
        // 別の物の時は、先に新しい画像の源を作り、文書と源を同じ同期の区間で入れる。文書だけを先に入れると、
        // 源ができるまでの間、新しい文書の点を、前の画像の絵の上で動かせてしまう（絵の中身が違えば、点は目印から外れる）。
        // 作っている間に始まった編集は、前の文書と前の画像の上の物 ∴ もう一度尋ね、だめなら何も書かずに残す。
        // 作れなければ、何も入れずに、読み直せなかったと返す
        let prepared: any = null;
        if (canInsert && illstMap && illstSource && (data.url_ || delivery) && tileIdentityKey(data) !== illstSourceKey) {
            prepared = await exchangeTileSource(data);
            if (!prepared || isUnmounted) return false;
            if (!canInsert()) return 'kept';
        }
        // wmtsFolder は request 結果に含まれないため現在値を引き継ぐ
        data.wmtsFolder = mapData.value.wmtsFolder;
        adoptLoaded({ uid: data.uid ?? mapUid.value, slug: data.mapID, revision: data.revision });
        mapID.value = data.mapID;
        setMapDocument(data);
        keptSinceAction = false;
        originalMapData.value = cloneDeep(mapData.value);
        withoutHistory('W4', () => initializeLayerTransformState(reloadCompiledTins));
        editingID.value = '';
        newGcp.value = undefined;
        newlyAddEdge.value = undefined;
        multiSelectedGcps.value = null;
        // 先に作った源は、文書と同じ同期の区間で入れる（入れられなければ、今までどおり後で作り直す）
        if (prepared) {
            try {
                installIllstSource(prepared);
            } catch (e) {
                console.error('[reloadFromStore] failed to install the prepared tile source:', e);
                prepared = null;
            }
        }
        resetHistoryBase();
        // 前の文書のマーカー・対応線を、タイルの読み込みを待つ間、地図の上に残さない（掴むと、同じ番号の別の点へ書く）
        if (illstSource) gcpsToMarkers();
        await nextTick();
        // 開くとき（onMounted）と同じく、IIIF のまま配る地図もタイルを読む（先に入れた源が在れば、作り直さない）
        if (prepared) await loadMapTiles(prepared);
        else if (data.url_ || deliveryForSource(data)) await loadMapTiles();
        gcpsToMarkers();
        // compiled 種付け済みなら再計算せず描画のみ
        if (!tinObject.value || typeof tinObject.value === 'string') updateTin();
        else tinResultUpdate();
        return 'reloaded';
    } catch (e) {
        console.error('[reloadFromStore] Failed to reload map data:', e);
        return false;
    }
};

/**
 * プラグインの操作（ヘッダーのボタン）。確かめ・見直し・進み具合・読み直し・知らせ・終わった後の
 * 聞き直しは usePluginActions が持つ。ここでは地図を書き換えない。
 */
const runMapAction = async (name: string) => {
    const uid = mapUid.value;
    if (!uid) return;
    await mapActions.run(name, uid);
};

const discardRestoredDraft = async () => {
    if (documentEditsBlocked.value || !draftLifecycle.draftRestored.value) return;
    // 新規(未保存)地図の下書き: 破棄=完全削除でセーブポイントが存在しないため、
    // 削除後は編集対象が無くなり一覧へ戻る(hot-exit flush を通すと下書きが
    // 再保存されるため、flush せず直接遷移する。AppEdit と同型)
    if (!mapUid.value) {
        const name = displayTitle.value || mapData.value.mapID || t('editor_ui.draft_badge');
        const result = await (window as any).dialog.showMessageBox({
            type: 'warning',
            buttons: [t('editor_ui.delete_draft'), t('common.cancel')],
            defaultId: 1,
            cancelId: 1,
            message: t('editor_ui.delete_draft_confirm', { name }),
        });
        if (result.response !== 0) return;
        // endSession: 遷移で unmount するまでの間の文書の変化で下書きを書き戻さない（#117 E3）
        await draftLifecycle.discard({ endSession: true });
        await router.push({ name: 'MapList' });
        return;
    }
    const result = await (window as any).dialog.showMessageBox({
        type: 'warning',
        buttons: [t('editor_ui.discard_draft'), t('common.cancel')],
        defaultId: 1,
        cancelId: 1,
        message: t('editor_ui.discard_draft_confirm'),
    });
    if (result.response !== 0) return;
    await draftLifecycle.discard();
    await reloadFromStore();
    // 保存版を読み直し履歴の基点を戻し終えたので、破棄済みの印を解く（以後の最初の 1 回の編集も
    // 下書きに残す）
    draftLifecycle.endDiscardGuard();
};

// A-3: エラー点の順送り表示
// 旧実装 mapedit.js L.1686-1700 に準拠
const viewError = () => {
    const tin = tinObject.value;
    if (!tin || typeof tin !== 'object') return;
    const kinks = tin.kinks?.bakw?.features;
    // 交差が 0 件の strict_error は、つぶれた三角形の残り（MaplatTin#132）。印の順送りで、両面の地図を
    // その三角形へ寄せる（つぶれた面では線分に見えるので、面積のある面も一緒に見せる）
    if (!kinks || kinks.length === 0) {
        const marks = collapsedTriangleFeatures;
        if (marks.length === 0) return;
        if (errorNumber.value === null) {
            errorNumber.value = 0;
        } else {
            errorNumber.value = (errorNumber.value + 1) % marks.length;
        }
        const mark = marks[errorNumber.value];
        const fitOptions = { padding: [80, 80, 80, 80], duration: 0 };
        if (mark.forw && illstMap) {
            illstMap.getView().fit(mark.forw.getGeometry().getExtent(), fitOptions);
        }
        if (mark.bakw && mercMap) {
            mercMap.getView().fit(mark.bakw.getGeometry().getExtent(), { ...fitOptions, maxZoom: 19 });
        }
        return;
    }
    if (errorNumber.value === null) {
        errorNumber.value = 0;
    } else {
        errorNumber.value = (errorNumber.value + 1) % kinks.length;
    }
    const errorPoint = kinks[errorNumber.value].geometry.coordinates;
    const converted = compiledGeoJsonToMercator({
        type: 'Feature', geometry: { type: 'Point', coordinates: errorPoint }, properties: {},
    }, tin.yaxisMode, activeLayerCrs.value);
    if (converted === false) return;
    const view = mercMap.getView();
    view.setCenter(converted.geometry.coordinates);
    view.setZoom(17);
};

// --- サブマップ操作メソッド ---
const addSubMap = () => {
    if (documentEditsBlocked.value) return;
    const width = Number(mapData.value.width) || 0;
    const height = Number(mapData.value.height) || 0;
    const document = {
        gcps: [], edges: [], priority: sub_maps.value.length + 1, importance: sub_maps.value.length + 1,
        bounds: [[0, 0], [width, 0], [width, height], [0, height]],
    };
    const candidates = [...sub_maps.value.map(cloneDeep), document];
    normalizeImportance([...candidates, 0 as any].sort((a, b) => ((a === 0 ? 0 : a.importance) < (b === 0 ? 0 : b.importance) ? 1 : -1)));
    normalizePriority([...candidates].sort((a, b) => a.priority < b.priority ? 1 : -1));
    const ranks = candidates.slice(0, -1).map((entry, index) => ({
        layerId: layerIds.value[index + 1], importance: entry.importance, priority: entry.priority,
    }));
    const selected = currentEditingLayer.value;
    currentEditingLayer.value = sub_maps.value.length + 1;
    const layerId = layerTransformState.value.addLayer({
        gcps: [], edges: [], bounds: document.bounds, importance: document.importance, priority: document.priority,
        buildOptions: { strictMode: strictMode.value, vertexMode: vertexMode.value, supplementPairs: supplementPairsEnabled.value },
    }, ranks);
    if (!layerId) currentEditingLayer.value = selected;
};

const removeSubMap = async () => {
    if (documentEditsBlocked.value || currentEditingLayer.value === 0) return;
    const model = layerTransformState.value;
    const removedId = layerIds.value[currentEditingLayer.value];
    
    // 旧実装 mapedit.js L.1701-1710 に準拠: t('mapedit.confirm_layer_delete') を使用
    const confirmResult = await (window as any).dialog.showMessageBox({
        type: 'info',
        buttons: ['OK', 'Cancel'],
        cancelId: 1,
        message: t('mapedit.confirm_layer_delete')
    });
    if (documentEditsBlocked.value || isUnmounted || model !== layerTransformState.value || confirmResult.response === 1) return;
    const index = layerIds.value.indexOf(removedId) - 1;
    if (index < 0) return;

    const remaining = sub_maps.value.filter((_, subIndex) => subIndex !== index).map(cloneDeep);
    normalizeImportance([...remaining, 0 as any].sort((a, b) => ((a === 0 ? 0 : a.importance) < (b === 0 ? 0 : b.importance) ? 1 : -1)));
    normalizePriority([...remaining].sort((a, b) => a.priority < b.priority ? 1 : -1));
    const remainingIds = layerIds.value.slice(1).filter((id) => id !== removedId);
    const ranks = remaining.map((entry, subIndex) => ({
        layerId: remainingIds[subIndex], importance: entry.importance, priority: entry.priority,
    }));
    currentEditingLayer.value = 0;
    layerTransformState.value.removeLayer(removedId, ranks);
};

const syncLayerRanks = (order: any[], key: 'importance' | 'priority') => {
    const normalized = order.map((entry) => entry === 0 ? 0 : { ...entry });
    if (key === 'importance') normalizeImportance(normalized);
    else normalizePriority(normalized);
    layerTransformState.value.changeLayerRanks(order.flatMap((layer, index) => {
        if (layer === 0) return [];
        const layerId = layerIds.value[sub_maps.value.indexOf(layer) + 1];
        return [{ layerId, [key]: normalized[index][key] }];
    }));
};

const upImportance = () => {
    if (documentEditsBlocked.value || !canUpImportance.value) return;
    const arr = [...importanceSortedSubMaps.value];
    const target = currentEditingLayer.value === 0 ? 0 : sub_maps.value[currentEditingLayer.value - 1];
    const index = arr.indexOf(target);
    arr.splice(index - 1, 2, arr[index], arr[index - 1]);
    syncLayerRanks(arr, 'importance');
};

const downImportance = () => {
    if (documentEditsBlocked.value || !canDownImportance.value) return;
    const arr = [...importanceSortedSubMaps.value];
    const target = currentEditingLayer.value === 0 ? 0 : sub_maps.value[currentEditingLayer.value - 1];
    const index = arr.indexOf(target);
    arr.splice(index, 2, arr[index + 1], arr[index]);
    syncLayerRanks(arr, 'importance');
};

const upPriority = () => {
    if (documentEditsBlocked.value || !canUpPriority.value) return;
    const arr = [...prioritySortedSubMaps.value];
    const index = arr.indexOf(sub_maps.value[currentEditingLayer.value - 1]);
    arr.splice(index - 1, 2, arr[index], arr[index - 1]);
    syncLayerRanks(arr, 'priority');
};

const downPriority = () => {
    if (documentEditsBlocked.value || !canDownPriority.value) return;
    const arr = [...prioritySortedSubMaps.value];
    const index = arr.indexOf(sub_maps.value[currentEditingLayer.value - 1]);
    arr.splice(index, 2, arr[index + 1], arr[index]);
    syncLayerRanks(arr, 'priority');
};
// 旧実装: vueMap.$on('importMap') 相当
// 有効条件: !dirty && status === 'New'
const importMap = async () => {
    if (documentEditsBlocked.value) return;
    // 操作を始めるときに前の通知を消す（成功と後の失敗が並ばないように。ui-grammar §5.3）
    clearOperationNotice();
    modalShow('mapedit.image_uploading');
    const unsubscribe = window.mapedit.onProgress((progress) => {
        modalProgress(progress.text, progress.percent, progress.progress);
    });
    try {
        const arg = await (window as any).dataupload.showDataSelectDialog();
        if (isUnmounted || documentEditsBlocked.value) {
            modalHide();
            return;
        }

        if (arg.err) {
            if (arg.err === 'Canceled') {
                modalHide();
            } else if (arg.err === 'Exist') {
                modalFinish('dataupload.error_exist');
            } else if (arg.err === 'NoTile') {
                modalFinish('dataupload.error_no_tile');
            } else if (arg.err === 'NoTmb') {
                modalFinish('dataupload.error_no_tmb');
            } else if (arg.err === 'NoJson') {
                // 地図の設定（JSON）を外して書き出した zip
                modalFinish('dataupload.error_no_json');
            } else if (arg.err === 'AttributionRequired') {
                modalFinish('mapmodel.image_copyright');
            } else if (arg.err === 'TooLarge') {
                // ZIP ファイルそのものが上限（20 GiB）を超えた。理由の分かる固定文（原文は main のログ）
                modalFinish('dataupload.error_too_large');
            } else if (arg.err === 'ExpandsTooLarge') {
                // 展開後の合計か展開率が上限を超えた
                modalFinish('dataupload.error_expands_too_large');
            } else if (arg.err === 'EntryTooLarge') {
                // ZIP の中の 1 ファイルが上限（4 GiB 未満）を超えた
                modalFinish('dataupload.error_entry_too_large');
            } else if (arg.err === 'NoSpace') {
                // 展開先の空きが足りない。必要な大きさと空きを出す
                modalFinish('dataupload.error_no_space', { required: arg.errSpace?.required ?? '', free: arg.errSpace?.free ?? '' });
            } else if (arg.err === 'TooManyEntries') {
                // 件数か中央ディレクトリの大きさが上限を超えた ZIP（末尾の記録で判定）
                modalFinish('dataupload.error_too_many_entries');
            } else if (arg.err === 'PoiImageTooLarge') {
                // POI の画像1枚が 20 MiB の上限を超えた。どの画像かを ZIP 内の名前で添える
                modalFinish('dataupload.error_poi_image_too_large', { name: arg.errEntry ?? '' });
            } else if (arg.err === 'PoiDocumentTooLarge') {
                // POI の文書 1 件が 256 MiB の上限を超えた。どの文書かを ZIP 内の名前で添える
                modalFinish('dataupload.error_poi_document_too_large', { name: arg.errEntry ?? '' });
            } else if (arg.err === 'PoiTooManyEntries') {
                // POI の中身（POI データと画像）の件数が 512 の上限を超えた
                modalFinish('dataupload.error_poi_too_many_entries');
            } else if (arg.err === 'Corrupt') {
                // ZIP の読み取りの例外・zlib の例外。原文は出さない
                modalFinish('dataupload.error_corrupt');
            } else if (arg.err === 'InvalidTinInput') {
                // 対応点・必須エッジが三角網に合わない地図。どの層のどの対応点・どの必須エッジかを出す（MaplatEditor#375）
                const message = tinInputIssueMessageOf(arg.errIssue);
                modalFinish(message.key, message.params);
            } else {
                console.error('[importMap]', arg.err);
                modalFinish('dataupload.error_upload');
            }
        } else {
            modalFinish('dataupload.success_upload');
            // 旧実装: mapDataCommon(arg[0], arg[1]) 相当
            const { mapData: histMap, tins: compiledTins } = arg;
            // インポートで新規作成された地図のuid/revision/slugを正本として追跡 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
            adoptLoaded({ uid: histMap.uid, slug: histMap.mapID, revision: histMap.revision });
            mapID.value = histMap.mapID;
            setMapDocument(histMap);
            keptSinceAction = false;
            originalMapData.value = cloneDeep(mapData.value);
            await withoutHistoryAsync('W4', () => initializeLayerTransformState(compiledTins));
            resetHistoryBase();
            // タイル・マーカー反映
            if (histMap.url_) await loadMapTiles();
            gcpsToMarkers();
            // 非参照 object 要素 (地図内定義型 POI) を含む zip のインポート
            // 成功時にアラートを出す (既存 info ダイアログ文法)。検出は object のみ — URL 文字列は
            // 変換導線が存在しないため対象外 (案内先のない要素で出すのは誤誘導になる)。
            // 既存 DB 内データへの遡及通知は行わない (zip インポート時のみ)
            if (Array.isArray(histMap.pois) && histMap.pois.some(isNonReferenceObjectEntry)) {
                notifyOperation({
                    type: 'info', message: t('mapedit.import_inline_poi_alert')
                });
            }
            // 取込のホストになった新規エディタの下書きを畳む。
            //
            // 取込導線は /mapedit?new=1&import=1 で **新規エディタ**を開くため、mount 時に
            // newMapUid が採番され draftLifecycle がその identity で開かれる。取込が成功すると
            // adoptLoaded がサーバ採番 uid を正本に引き取るが、identity は newMapUid のままで、
            // かつ **履歴が dirty のまま**残る。∴ debounce 後の下書き書き込みが走り、
            // 取り込んだ地図とは別に baseRevision:null の下書き（＝一覧に下書きカードとして出る）
            // が1件生まれていた。実測では取込完了の約1.8秒後に出現する。
            //
            // 保存経路 (:174-183) が保存後の後片付けの整理で確立した
            //   originalMapData 更新 → markHistorySaved → markSaved → rebase → flush
            // と同一手順を踏む。originalMapData は上で更新済みのため残り4つをここで行う。
            // markHistorySaved を省くと dirty が残り、rebase 後の identity で
            // 「保存済み地図の下書き」が書かれてしまう（実測で確認済み）。
            markHistorySaved();
            await draftLifecycle.markSaved();
            draftLifecycle.rebase(histMap.uid, histMap.revision);
            await draftLifecycle.flush();
        }
    } finally {
        unsubscribe();
    }
};

const chooseMapExport = async (hasSaved: boolean) => {
    const buttons = hasSaved
        ? [
            t('editor_ui.export_save_and_run'),
            t('editor_ui.export_saved_only'),
            t('common.cancel'),
        ]
        : [t('editor_ui.export_save_and_run'), t('common.cancel')];
    const result = await (window as any).dialog.showMessageBox({
        type: 'info',
        buttons,
        cancelId: buttons.length - 1,
        message: t('editor_ui.export_dirty_prompt'),
    });
    if (result.response === 0) return 'save' as const;
    if (hasSaved && result.response === 1) return 'saved' as const;
    return 'cancel' as const;
};

// 保存済み正本だけを入力にし、編集中state/draftを直接出力しない。
// previewSource()(strict throw あり)+download() の2段呼び出しから、
// strict-freeな新IPC mapedit:download-saved(mapRef) の単一呼び出しへ切替える。
// tins組み立てロジックはserver側(MapPurposeService.downloadSavedMap())へ移管したため削除
// （#113）: 書き出す中身の選択。開くたびに既定（タイル・JSON あり、原画像なし）へ戻す
// （選択を覚えない。人間の判断「まずはこの形。改善は使ってから」）
// （Editor#95）: ファイルの形式も同じ窓で選ぶ。ZIP は従来どおり。MBTiles は Web メルカトルに変換したタイルを 1 ファイルにまとめる
const mapExportOptionsVisible = ref(false);
const mapExportOptions = ref<MapExportOptions>({ ...DEFAULT_MAP_EXPORT_OPTIONS });
const mapExportOptionsSelectable = computed(() => hasAnyMapExportContent(mapExportOptions.value));
type MapExportChoice = { format: 'zip'; options: MapExportOptions } | { format: 'mbtiles'; baseMapUid: string; attributionHtml: string };
const mapExportFormat = ref<'zip' | 'mbtiles'>('zip');
// null は確認中。空の配列は、この地図にメルカトルタイルのセットが 1 つも無い
const mbtilesSources = ref<MbtilesSourceInfo[] | null>(null);
const mbtilesSelectedUid = ref('');
const mbtilesSelected = computed(() => mbtilesSources.value?.find((item) => item.uid === mbtilesSelectedUid.value) ?? null);
const mbtilesReady = computed(() => !!mbtilesSelected.value?.hasTiles && !mbtilesSelected.value.attributionMissing && !mbtilesSelected.value.tilesProblem);
// 失敗の種類ごとの文（保存先を選ぶ前の検査と、書き出しの失敗の両方で使う）
const MBTILES_FAILURE_KEYS: Record<MbtilesFailureInfo['kind'], string> = {
    'tiles-incomplete': 'mbtiles.error_tiles_incomplete',
    'tiles-bad-tilejson': 'mbtiles.error_tiles_bad_tilejson',
    'tiles-invalid': 'mbtiles.error_tiles_invalid',
    'tile-broken': 'mbtiles.error_tile_broken',
    'disk-full': 'mbtiles.error_disk_full',
    'not-writable': 'mbtiles.error_not_writable',
    'target-busy': 'mbtiles.error_target_busy',
    unknown: 'mbtiles.error_unknown',
};
const mbtilesFailureMessage = (failure: MbtilesFailureInfo): string => t(MBTILES_FAILURE_KEYS[failure.kind], failure.params);
const mapExportConfirmable = computed(() =>
    mapExportFormat.value === 'zip' ? mapExportOptionsSelectable.value : mbtilesReady.value);
// 地図を変えたあとにタイルを作り直していない（書き出すのは前に作ったタイル）
const mbtilesTilesStale = computed(() => !!mbtilesSelected.value?.hasTiles && wmtsDirty.value);
let mapExportOptionsResolve: ((value: MapExportChoice | null) => void) | null = null;

const loadMbtilesSources = async (): Promise<void> => {
    mbtilesSources.value = null;
    mbtilesSelectedUid.value = '';
    const uid = mapUid.value;
    if (!uid) { mbtilesSources.value = []; return; }
    try {
        const list = await window.mbtiles.listSources(uid);
        mbtilesSources.value = list;
        // 作り終えているセットを先に選ぶ
        mbtilesSelectedUid.value = (list.find((item) => item.hasTiles) ?? list[0])?.uid ?? '';
    } catch (e) {
        console.error('[mbtiles] listSources', e);
        mbtilesSources.value = [];
    }
};
const selectMapExportFormat = (format: 'zip' | 'mbtiles'): void => {
    mapExportFormat.value = format;
    if (format === 'mbtiles' && mbtilesSources.value === null) void loadMbtilesSources();
};

const askMapExportOptions = (): Promise<MapExportChoice | null> => {
    mapExportOptions.value = { ...DEFAULT_MAP_EXPORT_OPTIONS };
    mapExportFormat.value = 'zip';
    mbtilesSources.value = null;
    mbtilesSelectedUid.value = '';
    mapExportOptionsVisible.value = true;
    return new Promise((resolve) => {
        mapExportOptionsResolve = resolve;
    });
};
const closeMapExportOptions = (value: MapExportChoice | null) => {
    mapExportOptionsVisible.value = false;
    const resolve = mapExportOptionsResolve;
    mapExportOptionsResolve = null;
    resolve?.(value);
};
const confirmMapExportOptions = () => {
    if (!mapExportConfirmable.value) return;
    closeMapExportOptions(mapExportFormat.value === 'zip'
        ? { format: 'zip', options: { ...mapExportOptions.value } }
        : {
            format: 'mbtiles',
            baseMapUid: mbtilesSelectedUid.value,
            // 出典は Core の許可表で洗い、ライセンスは画面の名前で組み立てる（main は受け取った文字列の検査だけをする）
            attributionHtml: mbtilesSelected.value ? buildMbtilesAttributionHtml(mbtilesSelected.value.attributionParts, t) : '',
        });
};
// タイルが無いときの案内: 窓を閉じて、タイルを作る「メルカトルタイル」のタブへ移る
const goMakeMercTiles = () => {
    closeMapExportOptions(null);
    activeTab.value = 'merc';
};
// 帰属表記が無いときの案内: 窓を閉じて、直す場所（このタイルセットのベースマップの編集）へ移る
const goFixMbtilesAttribution = () => {
    const uid = mbtilesSelectedUid.value;
    closeMapExportOptions(null);
    void router.push({ name: 'BaseMapList', query: uid ? { uid } : {} });
};

const downloadSavedMap = async (): Promise<boolean> => {
    if (!mapUid.value) return false;
    const choice = await askMapExportOptions();
    if (!choice) return false; // 選択の画面で取り消した
    if (choice.format === 'mbtiles') return await exportMbtiles(mapUid.value, choice.baseMapUid, choice.attributionHtml);
    const exportOptions = choice.options;
    modalShow('editor_ui.busy_exporting');
    const unsubscribe = window.mapedit.onProgress((progress) => {
        modalProgress(progress.text, progress.percent, progress.progress);
    });
    try {
        const result = await window.mapedit.downloadSaved(mapUid.value, exportOptions);
        if (result === 'Success') {
            modalFinish('mapedit.export_success');
            return true;
        } else if (result === 'Canceled') {
            modalFinish('mapedit.imexport_canceled');
        } else {
            console.error('[exportMap]', result);
            modalFinish('mapedit.export_error');
        }
        return false;
    } catch (e) {
        // 防御的catch。
        // MapPurposeService.downloadSavedMap()は契約上reject しないが、
        // ipcRenderer.invoke('mapedit:download-saved', ...)自体はIPC基盤レベル
        // (HMRによるhandler未登録の隙間等)で reject し得るため、その場合に
        // 進捗モーダルが開いたまま残留することを防ぐ保険として維持する。
        console.error('[exportMap]', e);
        modalFinish('mapedit.export_error');
        return false;
    } finally {
        unsubscribe();
    }
};

// （Editor#95）メルカトルタイルを MBTiles 1 ファイルに書き出す。
// 書き出しの窓は、保存先を選び終えて最初の進み具合が届いてから出す（保存先を選んでいる間に「書いています」と出さない）。
// 書き出しの間は進み具合の下に「中断」を出す
const exportMbtiles = async (mapRef: string, baseMapUid: string, attributionHtml: string): Promise<boolean> => {
    let shown = false;
    const show = (textKey: string, opts?: { cancelable?: boolean }) => {
        modalShow(textKey, undefined, opts && { ...opts, cancelTarget: 'mbtiles' });
        shown = true;
    };
    // 窓がまだ出ていないときは、結果の文を出す窓を開いてから終える
    const finish = (textKey: string, params?: Record<string, unknown>) => {
        if (!shown) show(textKey);
        modalFinish(textKey, params);
    };
    const unsubscribe = window.mapedit.onProgress((progress) => {
        if (!shown) show('mbtiles.writing_tiles', { cancelable: true });
        modalProgress(progress.text, progress.percent, progress.progress);
    });
    try {
        const result = await window.mbtiles.exportFile(mapRef, baseMapUid, attributionHtml);
        switch (result.result) {
            case 'Success':
                finish('mbtiles.success', { count: result.tileCount });
                return true;
            case 'Canceled':
                finish('mapedit.imexport_canceled');
                return false;
            case 'Interrupted':
                finish('mbtiles.interrupted');
                return false;
            case 'NoTiles':
                finish('mbtiles.no_tiles');
                return false;
            case 'NoAttribution':
                finish('mbtiles.attribution_missing');
                return false;
            default: {
                console.error('[exportMbtiles]', result);
                const failure = result.result === 'Error' ? result.failure : undefined;
                // 種類が分かるものは種類ごとの文、分からないものは元のメッセージを詳細として出す
                finish(
                    MBTILES_FAILURE_KEYS[failure?.kind ?? 'unknown'],
                    failure?.params ?? { detail: (result.result === 'Error' && result.message) || '' },
                );
                return false;
            }
        }
    } catch (e) {
        console.error('[exportMbtiles]', e);
        finish('mbtiles.error_unknown', { detail: e instanceof Error ? e.message : String(e) });
        return false;
    } finally {
        unsubscribe();
    }
};

const exportMap = async () => {
    if (exporting.value || saving.value) return;
    // 操作を始めるときに前の通知を消す（成功と後の失敗が並ばないように。ui-grammar §5.3）
    clearOperationNotice();
    exporting.value = true;
    try {
        await runEditorExportDecision({
            dirty: isDirty.value,
            hasSaved: !!mapUid.value,
            choose: chooseMapExport,
            save: saveMap,
            exportSaved: downloadSavedMap,
        });
    } finally {
        exporting.value = false;
    }
};

// メルカトルタイル生成フロー本体（targetBaseMapUid 確定後の実処理）。
interface MercGenerationTarget {
    mode: 'new' | 'existing';
    uid: string;
    slug: string;
    title: string;
    attr: string;
}
const mercModalVisible = ref(false);
const mercExistingEntries = ref<MercExistingEntry[]>([]);
const mercExistingItemsRaw = ref<Array<{ uid: string; mapID: string; data: any; revision: number }>>([]);
const mercNewUid = ref('');
// 初回生成のモーダルの既定値は、表示中の言語ではなく地図の既定言語のスロットから継承する。
// 保存先（generateMercTileSet の inheritedAttr[lang]）も同じ既定言語スロットなので、
// 表示中の言語の値で空を判定して別の言語の欄へ書き込むことがなくなる
const mercDefaultTitle = computed(() => `${localedGet('title', mapData.value.lang || 'ja') || mapData.value.mapID} ${t('merc.default_title_suffix')}`);
const mercDefaultAttr = computed(() => localedGet('attr', mapData.value.lang || 'ja'));
// 実装レビューの指摘: slugSequence.ts の派生 slug 規約（生成部は必ず "-" で始まる、
// 人間指示 2026-08-03）に合わせ、接尾辞形式 {元slug}-merc とする（旧: 接頭辞 merc-{元slug}）。
const mercDefaultSlug = computed(() => `${mapData.value.mapID}-merc`);
const MERC_SLUG_SUFFIX = '-merc';

async function generateMercTileSet(target: MercGenerationTarget): Promise<void> {
    // 局所更新で済ませた三角網は、タイルを作る前に清書する（保存と同じく、全部組み直した三角網から作る）
    await layerTransformState.value.finalizeAll();
    if (!tinObjects.value[0] || typeof tinObjects.value[0] === 'string') return;
    // wmtsEditReady（呼び出し前提）が mainLayerHash の真値を要求するため実質到達しないが、
    // window.wmtsGen.generate() の hash 引数が string 必須のため型を絞る
    if (!mainLayerHash.value) return;
    modalShow('merc.generating_tile');
    const unsubscribe = window.mapedit.onProgress((progress) => {
        modalProgress(progress.text, progress.percent, progress.progress);
    });
    try {
        // targetBaseMapUid は引数列の末尾（design review m-1: 隣接 string 引数との取り違え防止）
        const arg = await window.wmtsGen.generate(
            mapData.value.uid,
            mapData.value.mapID,
            mapData.value.width,
            mapData.value.height,
            JSON.parse(JSON.stringify(tinObjects.value[0].getCompiled())),
            mapData.value.imageExtension || 'jpg',
            mainLayerHash.value,
            target.uid,
            mapData.value.crs,
        );
        if (arg.err || !arg.tileJson) {
            console.error('[generateMercTileSet]', arg.err);
            // 実装レビューの指摘: JPEG デコード予算超過を、画像アップロード（:3311-3333）と同型で
            // 差別化表示する。分岐鍵は arg.errorCode（未知/未設定は従来どおり汎用文言）
            if (arg.errorCode === 'jpeg_machine_limit' && arg.machine) {
                modalFinish('mapedit.error_image_machine_limit', {
                    megapixels: Math.round(arg.machine.megapixels),
                    required: arg.machine.requiredHeapMB,
                    available: arg.machine.availableHeapMB,
                });
            } else if (arg.errorCode === 'jpeg_memory_limit' && arg.prediction && 'requiredMemoryMB' in arg.prediction) {
                modalFinish('mapedit.error_image_memory_limit', {
                    required: arg.prediction.requiredMemoryMB,
                    configured: arg.configuredMB,
                    recommended: arg.prediction.recommendedMemoryMB,
                });
            } else if (arg.errorCode === 'jpeg_resolution_limit' && arg.prediction && 'megapixels' in arg.prediction) {
                modalFinish('mapedit.error_image_resolution_limit', {
                    megapixels: Math.round(arg.prediction.megapixels),
                    configured: arg.configuredMP,
                    recommended: arg.prediction.recommendedResolutionMP,
                });
            } else {
                modalFinish('merc.error_generation');
            }
            return;
        }
        // 旧実装 wmtsGenerate() と同じ: wmtsHash フィールド名は不変(公開するパスは merc と呼び、エディタのコードは wmts の綴りを残す決まり)。旧実装の
        // await 跨ぎ確定パターンも踏襲する
        mapData.value.wmtsHash = arg.hash;
        commitHistorySnapshot();
        const coverageLngLats = bboxToEnvelope(arg.tileJson.bounds);
        const lang = mapData.value.lang || 'ja';
        if (target.mode === 'new') {
            // 実装レビューの指摘: 元地図の帰属・ライセンスを既定値として継承する
            // （BaseMapEdit.vue の既存編集フォームで差し替え可能）。attr のみモーダルに手入力欄が
            // あるため、非空ならその言語スロットだけ上書きし、他言語スロットは元地図の値を保つ
            const inheritedAttr = cloneDeep(mapData.value.attr) || {};
            if (target.attr) inheritedAttr[lang] = target.attr;
            await window.baseMaps.saveUser({
                uid: target.uid,
                slug: target.slug,
                create: true,
                tms: {
                    kind: 'merc',
                    lang,
                    title: { [lang]: target.title },
                    label: { [lang]: target.title },
                    attr: inheritedAttr,
                    dataAttr: cloneDeep(mapData.value.dataAttr) || {},
                    license: mapData.value.license || '',
                    dataLicense: mapData.value.dataLicense || '',
                    licenseNote: cloneDeep(mapData.value.licenseNote) || {},
                    dataLicenseNote: cloneDeep(mapData.value.dataLicenseNote) || {},
                    url: '',
                    minZoom: arg.tileJson.minzoom,
                    maxZoom: arg.tileJson.maxzoom,
                    thumbnail: '',
                    coverageLngLats,
                    tileJsonSourceUrl: null,
                    sourceMapUid: mapData.value.uid,
                },
            });
        } else {
            // 既存マスタ更新: title/attr等の人手編集済みメタデータは保持し、タイル生成結果のみ上書きする
            const existingItem = mercExistingItemsRaw.value.find((item) => item.uid === target.uid);
            if (existingItem) {
                // Vue reactive Proxy は structured clone できず IPC 送信で失敗するため、
                // JSON 往復で plain object へ剥がしてから渡す（appSourceModel.ts の
                // createAppSourceFromBaseMap と同型のパターン）
                const plainData = JSON.parse(JSON.stringify(existingItem.data));
                await window.baseMaps.saveUser({
                    uid: target.uid,
                    slug: existingItem.mapID,
                    expectedRevision: existingItem.revision,
                    tms: { ...plainData, minZoom: arg.tileJson.minzoom, maxZoom: arg.tileJson.maxzoom, coverageLngLats },
                });
            }
        }
        modalFinish('merc.success_generation');
        void refreshMercUsableSet();
    } catch (cause) {
        console.error('[generateMercTileSet]', cause);
        modalFinish('merc.error_generation');
    } finally {
        unsubscribe();
    }
}

// タイルのあるセットが 1 つでもあるかを確かめる（メルカトルタイルのタブを開くとき・生成が終わったとき）
const refreshMercUsableSet = async (): Promise<void> => {
    const uid = mapUid.value;
    if (!uid) { mercHasUsableSet.value = null; return; }
    try {
        const list = await window.mbtiles.listSources(uid);
        // 待っている間に地図が替わっていたら捨てる
        if (mapUid.value === uid) mercHasUsableSet.value = list.some((item) => item.hasTiles);
    } catch (e) {
        console.error('[mercUsableSet]', e);
        mercHasUsableSet.value = null;
    }
};
watch([activeTab, mapUid], ([tab]) => { if (tab === 'merc') void refreshMercUsableSet(); }, { immediate: true });

// 旧実装: vueMap.$on('wmtsGenerate') 相当
// 本ロジックはMapEdit.vueの新規「メルカトルタイル」タブから到達可能になった
// （以前から転用を予定していた地図からのタイル生成に対応）。関数名(wmtsGenerate)は維持し、呼び出し元の
// ボタンのみ休眠inoutタブから新規mercタブへ移設した。有効条件: wmtsEditReady
// 「生成」ボタン押下時: 既存 merc マスタ(この地図由来)を window.baseMaps.list() のclient-side
// フィルタで取得する(新規IPCなし。provider-followups の前例に倣う)。0件なら黙って新規作成、1件以上ならモーダルで選ばせる
async function wmtsGenerate(): Promise<void> {
    if (!mapData.value.uid) return;
    const list = await window.baseMaps.list();
    const matched = list.filter((item) => item.data?.kind === 'merc' && item.data?.sourceMapUid === mapData.value.uid);
    mercExistingItemsRaw.value = matched;
    mercExistingEntries.value = matched.map((item) => ({
        uid: item.uid,
        title: resolveBaseMapSelectorText(item.data, currentLang.value),
        slug: item.mapID,
    }));
    if (matched.length === 0) {
        // 実装レビューの指摘: モーダルを介さない自動作成経路には SlugField の
        // 生存中衝突検査が無い。base_maps.slug は TEXT NOT NULL UNIQUE のため、
        // slugSequence の既存4系統目として "-merc" を使い、衝突時は連番（-merc2…）へ回す
        // （(a) "-copy" / (b) "-poi" / (c) import 衝突採番と同じ reserveSequencedSlug 実装を共有）。
        const reserved = await reserveSequencedSlug(mapData.value.mapID, MERC_SLUG_SUFFIX, 'base-map', mapData.value.mapID);
        if (reserved === null) {
            modalShow('merc.generating_tile');
            modalFinish('merc.error_generation');
            return;
        }
        mercNewUid.value = reserved.uid;
        // 空の判定も地図の既定言語のスロットで行う（mercDefaultAttr。書き込み先の言語と揃える）
        const inheritedAttr = mercDefaultAttr.value;
        if (!inheritedAttr.trim()) {
            mercModalVisible.value = true;
            return;
        }
        await generateMercTileSet({
            mode: 'new',
            uid: reserved.uid,
            slug: reserved.slug,
            title: mercDefaultTitle.value,
            attr: inheritedAttr,
        });
        return;
    }
    mercNewUid.value = crypto.randomUUID();
    mercModalVisible.value = true;
}

function onMercModalCancel(): void {
    mercModalVisible.value = false;
}
async function onMercSelectExisting(uid: string): Promise<void> {
    mercModalVisible.value = false;
    await generateMercTileSet({ mode: 'existing', uid, slug: '', title: '', attr: '' });
}
async function onMercCreateNew(payload: { uid: string; slug: string; title: string; attr: string }): Promise<void> {
    mercModalVisible.value = false;
    await generateMercTileSet({ mode: 'new', ...payload });
}

// --- 対応点の CSV の読み込み（Editor#78） ---
// 流れ: ファイルを選ぶ（main が文字コードを判定して本文を返す）→ 確認の画面（列の対応付け・見本・取り込める行と飛ばす行）→ 取り込む。
// 取り込みは層の編集 1 回（syncLayerData）＝ Undo/Redo 1 段。不正な行は飛ばし、取り込んだ件数と飛ばした行（行番号と理由）を知らせる。
const GCP_CSV_ORIGIN = 'gcp-csv';
const gcpCsvNotice = (type: 'info' | 'success' | 'warning' | 'error', message: string, detail?: string) =>
    notifyOperation({ origin: GCP_CSV_ORIGIN, type, message, detail });
const gcpCsvDialog = ref<{ fileName: string; text: string; encoding: PoiCsvEncoding } | null>(null);
const gcpCsvBusy = ref(false);

const pickGcpCsv = async (): Promise<void> => {
    if (documentEditsBlocked.value || gcpCsvBusy.value) return;
    if (gcpCommandBusyReason()) {
        gcpCsvNotice('warning', t('mapedit.gcp_clipboard_busy'));
        return;
    }
    // 操作を始めるときに前の通知を消す（成功と後の失敗が並ばないように）
    clearOperationNotice();
    gcpCsvBusy.value = true;
    try {
        const picked = await window.mapedit.pickGcpCsv(t('gcpcsv.file_filter'));
        if (isUnmounted || documentEditsBlocked.value) return;
        if (picked.result === 'Canceled') {
            gcpCsvNotice('info', t('mapedit.imexport_canceled'));
            return;
        }
        if (picked.result === 'Error') {
            const key = { 'file-too-large': 'err_file_too_large', 'read-failed': 'err_read', 'not-text': 'err_not_text', 'encoding-unsupported': 'err_encoding' }[picked.code];
            gcpCsvNotice('error', t(`gcpcsv.${key}`, { max: GCP_CSV_MAX_BYTES / (1024 * 1024) }));
            return;
        }
        const read = readGcpCsvTable(picked.text);
        if (!read.ok) {
            gcpCsvNotice('error', read.code === 'csv-too-many-rows' ? t('gcpcsv.err_too_many_rows', { max: read.max })
                : read.code === 'csv-too-many-columns' ? t('gcpcsv.err_too_many_columns', { max: read.max }) : t('gcpcsv.err_empty'));
            return;
        }
        gcpCsvDialog.value = { fileName: picked.fileName, text: picked.text, encoding: picked.encoding };
    } finally {
        gcpCsvBusy.value = false;
    }
};

const onGcpCsvImport = (payload: GcpCsvImportPayload): void => {
    if (documentEditsBlocked.value) { gcpCsvDialog.value = null; return; }
    gcpCsvDialog.value = null;
    // 確認の画面を開いている間に、画面が外れた場合は取り込まない
    if (isUnmounted || payload.rows.length === 0) return;
    const layerIndex = currentEditingLayer.value;
    const replace = payload.mode === 'replace';
    const before = replace ? 0 : gcps.value.length;
    if (replace) {
        gcps.value = [];
        edges.value = [];
    }
    for (const row of payload.rows) gcps.value.push([row.pixel, row.native, layerIndex]);
    const importedIndices = payload.rows.map((_, k) => before + k);
    editingID.value = '';
    multiSelectedGcps.value = importedIndices.length === 1 ? null : importedIndices;
    if (importedIndices.length === 1) editingID.value = String(importedIndices[0] + 1);
    gcpsToMarkers();
    syncLayerData();
    revealPastedGcps(importedIndices);
    const numbers = formatGcpNumbers(importedIndices.map((index) => index + 1));
    const skippedShown = payload.skipped.slice(0, GCP_CSV_SKIPPED_IN_NOTICE).map((skip) => skipLineText(skip, t as never));
    const skippedRest = payload.skipped.length - skippedShown.length;
    const detail = payload.skipped.length === 0 ? undefined : [
        t('gcpcsv.skipped_notice', { count: payload.skipped.length }),
        ...skippedShown,
        ...(skippedRest > 0 ? [t('gcpcsv.skipped_more', { count: skippedRest })] : []),
    ].join('\n');
    gcpCsvNotice(
        payload.skipped.length > 0 ? 'warning' : 'success',
        t(replace ? 'gcpcsv.done_replace' : 'gcpcsv.done', { count: importedIndices.length, numbers }),
        detail,
    );
};

const goBack = async () => {
    if (documentEditsBlocked.value) return;
    await draftLifecycle.flush();
    // 一覧への遷移は navigateBackToList（router.push 一本）に統一する
    // （preview iframe 内の Maplat viewer が joint session history を汚染するため）。
    await navigateBackToList(router, '/maplist');
};

</script>

<template>
    <div class="d-flex flex-column h-100 text-start">
        <DraftConflictDialog
            :visible="!!draftLifecycle.conflictDraft.value"
            @discard="draftLifecycle.resolveConflict('discard')"
            @apply="applyConflictDraft"
        />

        <!-- ProgressModal: 旧実装の #staticModal 相当 -->
        <ProgressModal
            :visible="modalVisible"
            :text="mapImageSources.unresponsive.value ? 'plugin_action.unresponsive' : (modalCancelWaiting ? 'mapedit.import_interrupting' : modalText)"
            :text-params="modalCancelWaiting ? undefined : modalTextParams"
            :percent="modalPercent"
            :progress-text="modalProgressText"
            :enable-close="modalEnableClose || mapImageSources.unresponsive.value"
            :cancelable="modalCancelable && !modalEnableClose"
            :cancel-label="t('mapedit.import_cancel_button')"
            :cancel-enabled="modalCancelable && !modalCancelPending && !modalEnableClose && !mapImageSources.unresponsive.value"
            :close-label="mapImageSources.unresponsive.value ? t('common.close') : undefined"
            @close="onProgressModalClose"
            @cancel="onProgressCancel"
        />
        <!-- プラグインの操作の進み具合。終わるまで閉じられず、済んだら閉じる。応答が無いときだけ閉じられる -->
        <ProgressModal
            :visible="mapActions.running.value"
            :text="mapActions.unresponsive.value ? 'plugin_action.unresponsive' : 'plugin_action.progress'"
            :percent="mapActions.progress.value.percent ?? 100"
            progress-text=""
            :message="mapActions.progress.value.message"
            :enable-close="mapActions.unresponsive.value"
            :close-label="t('common.close')"
            @close="mapActions.closeUnresponsive()"
        />
        <!-- 対応点の CSV の取り込みの確認（Editor#78）。どのタブからでも開けるよう、画面の最上位に置く -->
        <GcpCsvImportDialog
            v-if="gcpCsvDialog"
            :visible="true"
            :file-name="gcpCsvDialog.fileName"
            :text="gcpCsvDialog.text"
            :encoding="gcpCsvDialog.encoding"
            :crs="activeLayerCrs"
            :width="Number(mapData.width)"
            :height="Number(mapData.height)"
            :existing-count="gcps.length"
            @import="onGcpCsvImport"
            @cancel="gcpCsvDialog = null"
        />
        <MapImagePicker
            v-if="mapImagePickerVisible"
            :visible="mapImagePickerVisible"
            :sources="mapImageSources"
            @local="onPickLocal"
            @external="applyExternalPick"
            @close="onMapImagePickerClose"
        />
        <!-- （#113）: 書き出す中身の選択。ビジー表示（z-index 1040）より前面の .modal（1055） -->
        <div v-if="mapExportOptionsVisible" class="modal show d-block" tabindex="-1" role="dialog" aria-modal="true"
             data-testid="map-export-options">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content">
                    <div class="modal-header">
                        <h2 class="modal-title fs-5">{{ t('mbtiles.options_title') }}</h2>
                    </div>
                    <div class="modal-body">
                        <!-- （Editor#95）ファイルの形式。ZIP が既定。MBTiles を選ぶと中身の選択は出さず、書き出すタイルセットを見せる -->
                        <fieldset class="mb-3" data-testid="map-export-format">
                            <legend class="form-label fs-6 mb-1">{{ t('mbtiles.format_label') }}</legend>
                            <div class="form-check">
                                <input id="mapExportFormatZip" type="radio" class="form-check-input" name="mapExportFormat"
                                       data-testid="map-export-format-zip" :checked="mapExportFormat === 'zip'" @change="selectMapExportFormat('zip')" />
                                <label class="form-check-label" for="mapExportFormatZip">{{ t('mbtiles.format_zip') }}</label>
                            </div>
                            <div class="form-check">
                                <input id="mapExportFormatMbtiles" type="radio" class="form-check-input" name="mapExportFormat"
                                       data-testid="map-export-format-mbtiles" :checked="mapExportFormat === 'mbtiles'" @change="selectMapExportFormat('mbtiles')" />
                                <label class="form-check-label" for="mapExportFormatMbtiles">{{ t('mbtiles.format_mbtiles') }}</label>
                                <ContextHelp class="ms-1" :text="t('mbtiles.format_mbtiles_help')" :ariaLabel="t('editor_ui.help_about', { name: t('mbtiles.format_mbtiles') })" data-testid="map-export-format-mbtiles-help" />
                            </div>
                        </fieldset>
                        <div v-if="mapExportFormat === 'mbtiles'" data-testid="map-export-mbtiles">
                            <div v-if="mbtilesSources === null" class="small text-muted" data-testid="map-export-mbtiles-loading">{{ t('mbtiles.checking') }}</div>
                            <template v-else>
                                <div v-if="mbtilesSources.length > 1" class="mb-2">
                                    <label class="form-label" for="mbtilesSourceSelect">{{ t('mbtiles.source_label') }}</label>
                                    <select id="mbtilesSourceSelect" class="form-select form-select-sm" data-testid="map-export-mbtiles-source" v-model="mbtilesSelectedUid">
                                        <option v-for="item in mbtilesSources" :key="item.uid" :value="item.uid">{{ item.title }}</option>
                                    </select>
                                </div>
                                <div v-else-if="mbtilesSources.length === 1" class="mb-2 small" data-testid="map-export-mbtiles-source-name">
                                    <span class="text-muted">{{ t('mbtiles.source_label') }}</span>: {{ mbtilesSources[0].title }}
                                </div>
                                <!-- タイルがまだ無い: 理由と、タイルを作る操作への入口を同じ場所に出す -->
                                <template v-if="mbtilesSources.length === 0 || (mbtilesSelected && !mbtilesSelected.hasTiles)">
                                    <DiagnosticFeedback scope="field" data-testid="map-export-mbtiles-no-tiles"
                                                        :items="[{ key: 'mbtiles-no-tiles', severity: 'warning', message: t('mbtiles.no_tiles') }]" />
                                    <button type="button" class="btn btn-sm btn-outline-primary mt-2" data-testid="map-export-mbtiles-make-tiles"
                                            @click="goMakeMercTiles">{{ t('mbtiles.go_make_tiles') }}</button>
                                </template>
                                <!-- タイルの置き場が不完全・壊れている: 理由と、作り直す操作への入口を同じ場所に出す -->
                                <template v-else-if="mbtilesSelected?.tilesProblem">
                                    <DiagnosticFeedback scope="field" data-testid="map-export-mbtiles-tiles-problem"
                                                        :items="[{ key: 'mbtiles-tiles-problem', severity: 'danger', message: mbtilesFailureMessage(mbtilesSelected.tilesProblem) }]" />
                                    <button type="button" class="btn btn-sm btn-outline-primary mt-2" data-testid="map-export-mbtiles-remake-tiles"
                                            @click="goMakeMercTiles">{{ t('mbtiles.go_make_tiles') }}</button>
                                </template>
                                <!-- 帰属表記が無い: 理由と、直す場所（ベースマップの編集）への入口を、タイルが無いときと同じ作りで出す -->
                                <template v-else-if="mbtilesSelected?.attributionMissing">
                                    <DiagnosticFeedback scope="field" data-testid="map-export-mbtiles-no-attribution"
                                                        :items="[{ key: 'mbtiles-no-attribution', severity: 'danger', message: t('mbtiles.attribution_missing') }]" />
                                    <button type="button" class="btn btn-sm btn-outline-primary mt-2" data-testid="map-export-mbtiles-fix-attribution"
                                            @click="goFixMbtilesAttribution">{{ t('mbtiles.go_fix_attribution') }}</button>
                                </template>
                                <DiagnosticFeedback v-else-if="mbtilesTilesStale" scope="field" data-testid="map-export-mbtiles-stale"
                                                    :items="[{ key: 'mbtiles-stale', severity: 'warning', message: t('mbtiles.tiles_stale') }]" />
                            </template>
                        </div>
                        <div v-show="mapExportFormat === 'zip'">
                        <div class="form-check">
                            <input id="mapExportOptionTiles" type="checkbox" class="form-check-input"
                                   data-testid="map-export-option-tiles" v-model="mapExportOptions.tiles" />
                            <label class="form-check-label" for="mapExportOptionTiles">{{ t('mapedit.export_option_tiles') }}</label>
                            <!-- 「タイル」の説明は既存の i ヘルプ（ContextHelp）で出す -->
                            <ContextHelp
                                :text="t('mapedit.export_option_tiles_help')"
                                :ariaLabel="t('mapedit.export_option_tiles_help')"
                                data-testid="map-export-option-tiles-help"
                            />
                        </div>
                        <div class="form-check">
                            <input id="mapExportOptionJson" type="checkbox" class="form-check-input"
                                   data-testid="map-export-option-json" v-model="mapExportOptions.json" />
                            <label class="form-check-label" for="mapExportOptionJson">{{ t('mapedit.export_option_json') }}</label>
                        </div>
                        <div class="form-check">
                            <input id="mapExportOptionOriginals" type="checkbox" class="form-check-input"
                                   data-testid="map-export-option-originals" v-model="mapExportOptions.originals" />
                            <label class="form-check-label" for="mapExportOptionOriginals">{{ t('mapedit.export_option_originals') }}</label>
                            <ContextHelp class="ms-1" :text="t('mapedit.export_option_originals_help')" :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.export_option_originals') })" data-testid="map-export-option-originals-help" />
                            <!-- ui-grammar §2.4（U1）: ファイルサイズ・個人情報の注意は i に入れず、選んだときに黄色の警告で常に見せる -->
                            <DiagnosticFeedback v-if="mapExportOptions.originals" scope="field"
                                                :items="[{ key: 'export-originals', severity: 'warning', message: t('mapedit.export_option_originals_warning') }]"
                                                data-testid="map-export-option-originals-warning" />
                        </div>
                    
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-outline-secondary" data-testid="map-export-options-cancel"
                                @click="closeMapExportOptions(null)">{{ t('common.cancel') }}</button>
                        <button type="button" class="btn btn-primary" data-testid="map-export-options-confirm"
                                :disabled="!mapExportConfirmable"
                                @click="confirmMapExportOptions">{{ t('editor_ui.export_button') }}</button>
                        <ContextHelp v-if="mapExportFormat === 'zip' && !mapExportOptionsSelectable" :text="t('mapedit.export_option_none_selected')" :ariaLabel="t('editor_ui.unavailable_reason', { name: t('editor_ui.export_button') })" data-testid="map-export-options-none-selected" />
                    </div>
                </div>
            </div>
        </div>
        <div v-if="mapExportOptionsVisible" class="modal-backdrop show"></div>
        <!-- 保存準備区間(予約再確認・TIN計算待ち)もカバーする -->
        <EditorBusyOverlay
            :visible="saveWriting || saving || preparingSave || exporting || adoptionInProgress"
            :label="adoptionInProgress ? t('applist.status.processing') : saving || preparingSave || saveWriting ? t('editor_ui.save_state.saving') : t('editor_ui.busy_exporting')"
        />

        <EditorActionHeader
            ref="editorActionHeaderRef"
            :class="panelRows.length > 0 ? 'mapedit-header--panel-entry' : undefined"
            :title="displayTitle"
            :save-state="saveState"
            :active-lang="currentLang"
            :language-options="SUPPORTED_LANGUAGES"
            :can-undo="canUndo"
            :can-redo="canRedo"
            :save-disabled="!!saveError || !isDirty"
            :saving="saving"
            :actions-disabled="exporting || documentEditsBlocked"
            :discard-draft-visible="saveState === 'draft-restored'"
            @back="goBack"
            @update:active-lang="currentLang = $event"
            @undo="performUndo"
            @redo="performRedo"
            @save="saveMap"
            @discard-draft="discardRestoredDraft"
        >
            <template #actions="{ disabled }">
                <button
                    type="button"
                    class="btn btn-sm btn-outline-primary"
                    data-editor-action="export"
                    :disabled="disabled || exporting"
                    @click="exportMap"
                >
                    {{ t("editor_ui.export_button") }}
                </button>
                <!-- パネル（v2）の入口: エクスポートの後・保存の前に、表示する行があるときだけ置く -->
                <PluginPanelChooser
                    v-if="panelRows.length > 0"
                    ref="pluginPanelChooserRef"
                    :rows="panelRows"
                    :selected-name="panelSelectedName"
                    :disabled="disabled"
                    @select="onPluginPanelSelect"
                />
            </template>
        </EditorActionHeader>
    <OperationNotice />

        <!-- 保存 operation エラー(予約 conflict/ID 重複/保存失敗)は
             DiagnosticFeedback scope="operation"(旧 error ダイアログから移行) -->
        <DiagnosticFeedback
            v-if="saveOperationError"
            scope="operation"
            dismissible
            :items="[{ key: 'save-error', severity: 'danger', message: saveOperationError }]"
            @dismiss="saveOperationError = null"
        />
        <!-- 対応線操作のエラー（EDGE_NOT_FOUND/ZERO_LENGTH）は operation 診断で表示 -->
        <DiagnosticFeedback
            v-if="edgeOperationError"
            scope="operation"
            dismissible
            :items="[{ key: 'edge-error', severity: 'danger', message: edgeOperationError }]"
            @dismiss="edgeOperationError = null"
        />

        <!-- 2. Tabs と 3. Main Content Area を縦にまとめた列と、全タブ共通のパネルの
             枠を並べる容器。ヘッダーの下の残りを使う（枠が無ければ従来どおり） -->
        <div ref="mapEditBodyRef" class="mapedit-body d-flex flex-grow-1" :class="panelSideByWidth ? 'mapedit-body--side' : 'mapedit-body--stack'">
        <div class="mapedit-body__main d-flex flex-column flex-grow-1">
        <!-- 2. Tabs (EditorTabs primitive + 共通の語彙。gcpsEditReady の
             disabled/aria/tabindex は EditorTabs の disabled 機構が担う) -->
        <div class="px-4 mt-2">
            <EditorTabs
                :model-value="activeTab"
                :tabs="[
                    { key: 'metadata', labelKey: 'editor_ui.tabs.metadata' },
                    { key: 'gcps', labelKey: 'editor_ui.tabs.gcps', disabled: !gcpsEditReady, disabledReasonKey: 'editor_ui.tabs.gcps_requires_image', testid: 'map-tab-gcps' },
                    { key: 'settings', labelKey: 'editor_ui.tabs.base_maps', testid: 'map-tab-settings' },
                    { key: 'pois', labelKey: 'editor_ui.tabs.pois', testid: 'map-tab-pois' },
                    { key: 'merc', labelKey: 'editor_ui.tabs.merc', testid: 'map-tab-merc' },
                ]"
                @update:model-value="activeTab = $event"
            />
        </div>

        <!-- 3. Main Content Area -->
        <div class="mapedit-body__content flex-grow-1 position-relative overflow-hidden bg-white border-top" :class="{ 'mapedit-body__content--panel-scroll': panelBandEscape }">
            
            <!-- Tab: Metadata (Full Page Form) -->
            <div v-show="activeTab === 'metadata'" class="h-100 overflow-auto p-3">
                <form class="container-fluid" @submit.prevent>
                    <!-- Row 1 (b決定2): 先頭は タイトル → スラッグ (ID) → デフォルト言語 -->
                    <div class="row g-1 mb-2">
                        <div class="col-md-5">
                            <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_title_label") }} <LangValueChips :model-value="mapData.title" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('mapedit.map_title_desc')" :ariaLabel="t('mapedit.map_title_desc')" /></div>
                            <input data-testid="map-title" type="text" class="form-control form-control-sm" :class="saveError?.title ? 'is-invalid' : ''" v-model="title" :placeholder="t('mapedit.map_title_pf')">
                            <!-- field エラーは共通 DiagnosticFeedback(赤・(i)付き)で表示 -->
                            <DiagnosticFeedback v-if="saveError?.title" scope="field" :items="[{ key: 'title-required', severity: 'danger', message: saveError.title }]" />
                        </div>
                        <!-- Map ID フィールド : 共通 SlugField(可用性診断+予約 lifecycle 内蔵)。
                             手動一意性確認ボタンは撤去。改名は UID 維持の slug 付け替え(保存時に
                             renameFromSlug で原本改名の残作業を引き継ぐ) -->
                        <div class="col-md-4">
                            <SlugField
                                ref="slugField"
                                :model-value="mapData.mapID ?? ''"
                                asset-kind="map"
                                :asset-uid="mapUid || newMapUid"
                                :draft-uid="mapUid || newMapUid"
                                :original-slug="confirmedSlug"
                                :required="true"
                                :disabled="translationMode"
                                input-testid="map-slug"
                                @update:model-value="onMapIDLiveInput"
                                @state-change="slugFieldState = $event"
                            />
                        </div>
                        <div class="col-md-3">
                            <label class="form-label fw-bold small mb-0" for="mapDocumentLanguage">
                                {{ t("editor_ui.default_lang_label") }}
                            </label>
                            <select
                                id="mapDocumentLanguage"
                                class="form-select form-select-sm"
                                data-editor-document-language
                                :value="mapData.lang || 'ja'"
                                :disabled="translationMode"
                                @change="setDocumentLanguage(($event.target as HTMLSelectElement).value as LangCode)"
                            >
                                <option
                                    v-for="language in SUPPORTED_LANGUAGES"
                                    :key="language.code"
                                    :value="language.code"
                                >
                                    {{ language.nativeName }}
                                </option>
                            </select>
                        </div>
                    </div>

                    <div class="row g-1 mb-2">
                        <!-- IIIF のまま配る地図の大きさは IIIF の info.json で決まる（入力欄はもともと読み取り専用）。
                             決まり方を幅と高さの両方の説明として、高さの後ろの i 1 つで示す（読み上げの名前は「地図画像の大きさ」）。
                             2 つのラベルは同じ高さにそろえ、i の有無で入力欄がずれないようにする。
                             拡張子は使わない（タイルの形式は Viewer が info.json から選ぶ）ので出さない -->
                        <div class="col-md-2">
                             <label class="form-label fw-bold small mb-0 d-flex align-items-center gap-1 map-image-size-label">{{ t("mapedit.image_width") }}</label>
                             <input type="number" class="form-control form-control-sm" data-testid="map-image-width" v-model="mapData.width" disabled>
                        </div>
                         <div class="col-md-2">
                             <label class="form-label fw-bold small mb-0 d-flex align-items-center gap-1 map-image-size-label">
                                 {{ t("mapedit.image_height") }}
                                 <ContextHelp v-if="iiifDeliveryMap" data-testid="map-image-size-iiif-help" :text="t('mapedit.iiif_image_size_help')" :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.image_size') })" />
                             </label>
                             <input type="number" class="form-control form-control-sm" data-testid="map-image-height" v-model="mapData.height" disabled>
                        </div>
                         <!-- 旧実装 mapedit.html L.82: v-model="imageExtensionCalc" (computed, read-only) に準拠 -->
                         <div v-if="!iiifDeliveryMap" class="col-md-1">
                             <label class="form-label fw-bold small mb-0">{{ t("mapedit.extension") }}</label>
                             <input type="text" class="form-control form-control-sm" data-testid="map-image-extension" :value="imageExtensionCalc" disabled>
                        </div>
                         <!-- IIIF のまま配る地図は画像を登録できない。押せない理由をボタンの右の i に出す（ui-grammar §2.1） -->
                         <div class="d-flex align-items-start gap-1 pt-4" :class="mapUploadBlocked ? 'col-md-3' : 'col-md-2'">
                            <button class="btn btn-outline-secondary btn-sm w-100 mt-1"
                                    data-testid="map-upload-image"
                                    @click="mapUpload"
                                    :disabled="translationMode || mapUploadBlocked">{{ t("mapedit.upload_map") }}</button>
                            <ContextHelp
                                v-if="mapUploadBlocked"
                                class="mt-1"
                                data-testid="map-upload-image-iiif-reason"
                                :text="t('mapedit.iiif_upload_map_reason')"
                                :ariaLabel="t('editor_ui.unavailable_reason', { name: t('mapedit.upload_map') })"
                            />
                        </div>
                         <!-- プラグインの操作（登録があり、この地図に出すと答えたものだけ）。名前はプラグインの宣言から出す。
                              押せないときは、理由を 1 つ、ボタンの右の i に出す（理由が変わったら i を作り直す）。
                              実行の間（ロックの間）は、理由を出さずに押せなくする。
                              左の「地図画像登録」の i がこのボタンの説明に見えないよう、左に余白（ps-3）を空けて組を分ける -->
                         <div v-for="action in mapHeaderActions" :key="action.name" class="d-flex align-items-start gap-1 pt-4 ps-3 col-md-2">
                            <button class="btn btn-outline-secondary btn-sm w-100 mt-1"
                                    data-testid="plugin-action"
                                    :data-plugin-action="action.name"
                                    @click="runMapAction(action.name)"
                                    :disabled="!action.state.enabled || mapActions.busy.value">{{ action.title }}</button>
                            <ContextHelp
                                v-if="!action.state.enabled"
                                :key="action.state.reason"
                                class="mt-1"
                                data-testid="plugin-action-reason"
                                :text="action.state.reason"
                                :ariaLabel="t('editor_ui.unavailable_reason', { name: action.title })"
                            />
                        </div>
                    </div>

                    <!-- Row 2 -->
                    <div class="row g-1 mb-2">
                        <div class="col-md-4">
                            <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_display_label") }} <LangValueChips :model-value="mapData.label" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('field_help.display_label')" :ariaLabel="t('field_help.display_label')" /></div>
                            <input data-testid="map-label" type="text" class="form-control form-control-sm" v-model="label">
                        </div>
                        <!-- 正式名欄(廃止属性)は削除した。空いた列に他の欄を繰り上げない
                             (レイアウト再編は別タスクの射程であり、本タスクは名称の統一に限る) -->
                        <div class="col-md-4">
                            <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_author") }} <LangValueChips :model-value="mapData.author" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('mapedit.map_author_desc')" :ariaLabel="t('mapedit.map_author_desc')" /></div>
                            <input type="text" class="form-control form-control-sm" v-model="author" :placeholder="t('mapedit.map_author_pf')">
                        </div>
                    </div>

                    <!-- Row 3 -->
                    <div class="row g-1 mb-2">
                         <div class="col-md-3">
                            <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_create_at") }} <LangValueChips :model-value="mapData.createdAt" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('mapedit.map_create_at_desc')" :ariaLabel="t('mapedit.map_create_at_desc')" /></div>
                            <input type="text" class="form-control form-control-sm" v-model="createdAt" :placeholder="t('mapedit.map_create_at_pf')">
                        </div>
                        <div class="col-md-3">
                            <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_era") }} <LangValueChips :model-value="mapData.era" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('mapedit.map_era_desc')" :ariaLabel="t('mapedit.map_era_desc')" /></div>
                            <input type="text" class="form-control form-control-sm" v-model="era" :placeholder="t('mapedit.map_era_pf')">
                        </div>
                        <div class="col-md-3">
                            <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_owner") }} <LangValueChips :model-value="mapData.contributor" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('mapedit.map_owner_desc')" :ariaLabel="t('mapedit.map_owner_desc')" /></div>
                            <input type="text" class="form-control form-control-sm" v-model="contributor" :placeholder="t('mapedit.map_owner_pf')">
                        </div>
                        <div class="col-md-3">
                            <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_mapper") }} <LangValueChips :model-value="mapData.mapper" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('mapedit.map_mapper_desc')" :ariaLabel="t('mapedit.map_mapper_desc')" /></div>
                            <!-- 旧実装 mapedit.html L.125: placeholder は 'mapedit.map_mapper'（_pf なし）-->
                            <input type="text" class="form-control form-control-sm" v-model="mapper" :placeholder="t('mapedit.map_mapper')">
                        </div>
                    </div>

                    <!-- Row 4 : 地図画像の帰属・ライセンス・補足（レビュー指摘で 2行×3列 に再構成） -->
                    <div class="row g-1 mb-2">
                        <div class="col-md-4">
                            <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_copyright") }} <LangValueChips :model-value="mapData.attr" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('field_help.image_attribution')" :ariaLabel="t('field_help.image_attribution')" /></div>
                            <input data-testid="map-attr" type="text" class="form-control form-control-sm" :class="saveError?.attr ? 'is-invalid' : ''" v-model="attr" :placeholder="t('mapedit.map_copyright_pf')">
                            <!-- field エラーは共通 DiagnosticFeedback(赤・(i)付き)で表示 -->
                            <DiagnosticFeedback v-if="saveError?.attr" scope="field" :items="[{ key: 'attr-required', severity: 'danger', message: saveError.attr }]" />
                            <DiagnosticFeedback v-else-if="legacyAttributionWarning" scope="field" :items="[{ key: 'legacy-attr-missing', severity: 'warning', message: t('mapmodel.image_copyright') }]" />
                        </div>
                        <div class="col-md-4">
                            <label class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_image_license") }} <ContextHelp :text="t('field_help.image_license')" :ariaLabel="t('field_help.image_license')" /></label>
                            <LicenseSelect variant="image" test-id="mapedit-image-license" :model-value="mapData.license" :disabled="translationMode" @update:model-value="onMapFieldInput('license', $event)" />
                        </div>
                        <div class="col-md-4">
                            <div data-testid="mapedit-map-image-license-note-div" class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_image_license_note") }} <LangValueChips :model-value="mapData.licenseNote" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('field_help.image_license_note')" :ariaLabel="t('field_help.image_license_note')" /></div>
                            <input data-testid="mapedit-map-image-license-note-input" type="text" class="form-control form-control-sm" v-model="licenseNote" :placeholder="t('mapedit.map_image_license_note')">
                        </div>
                    </div>

                    <!-- Row 4b : データの帰属・ライセンス・補足（レビュー指摘で 2行×3列 に再構成） -->
                    <div class="row g-1 mb-2">
                        <div class="col-md-4">
                            <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_gcp_copyright") }} <LangValueChips :model-value="mapData.dataAttr" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('field_help.data_attribution')" :ariaLabel="t('field_help.data_attribution')" /></div>
                            <input type="text" class="form-control form-control-sm" v-model="dataAttr" :placeholder="t('mapedit.map_gcp_copyright_pf')">
                        </div>
                        <div class="col-md-4">
                            <label class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_gcp_license") }} <ContextHelp :text="t('field_help.data_license')" :ariaLabel="t('field_help.data_license')" /></label>
                            <LicenseSelect variant="data" test-id="mapedit-data-license" :model-value="mapData.dataLicense" :disabled="translationMode" @update:model-value="onMapFieldInput('dataLicense', $event)" />
                        </div>
                        <div class="col-md-4">
                            <div data-testid="mapedit-map-gcp-license-note-div" class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_gcp_license_note") }} <LangValueChips :model-value="mapData.dataLicenseNote" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('field_help.data_license_note')" :ariaLabel="t('field_help.data_license_note')" /></div>
                            <input data-testid="mapedit-map-gcp-license-note-input" type="text" class="form-control form-control-sm" v-model="dataLicenseNote" :placeholder="t('mapedit.map_gcp_license_note')">
                        </div>
                    </div>
                    
                    <!-- Row 5 -->
                    <div class="row g-1 mb-2">
                        <div class="col-md-4">
                             <label class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_source") }} <ContextHelp :text="t('mapedit.map_source_desc')" :ariaLabel="t('mapedit.map_source_desc')" /></label>
                             <input type="text" class="form-control form-control-sm" data-testid="map-reference" v-model="referenceEntry" :disabled="translationMode" :placeholder="t('mapedit.map_source_pf')">
                        </div>
                         <!-- IIIF のまま配る地図のタイルは IIIF の配信先から取る。配信先を入力できない形で見せ、
                              使えない理由を i に出す（ui-grammar §2.1。値は状態の表示 §2.3） -->
                         <div v-if="iiifDeliveryMap" class="col-md-8">
                             <label class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">
                                 {{ t("mapedit.map_tile") }}
                                 <ContextHelp data-testid="map-tile-url-iiif-reason" :text="t('mapedit.iiif_map_tile_reason')" :ariaLabel="t('editor_ui.unavailable_reason', { name: t('mapedit.map_tile') })" />
                             </label>
                             <input type="text" class="form-control form-control-sm" data-testid="map-tile-url-iiif" :value="mapData.delivery.url" disabled>
                        </div>
                         <div v-else class="col-md-8">
                             <label class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_tile") }} <ContextHelp :text="t('mapedit.map_tile_desc')" :ariaLabel="t('mapedit.map_tile_desc')" /></label>
                             <input type="text" class="form-control form-control-sm" data-testid="map-tile-url" data-pending-entry="tileUrl" v-model.lazy="tileUrlEntry" @change="onTileUrlCommitted" :disabled="translationMode" :placeholder="t('mapedit.map_tile_pf')">
                        </div>
                    </div>

                    <!-- Row 6 -->
                     <div class="row g-2">
                         <div class="col-12">
                            <div class="form-label fw-bold small mb-0 d-flex align-items-center gap-1">{{ t("mapedit.map_description") }} <LangValueChips :model-value="mapData.description" :active-lang="currentLang" :default-lang="mapData.lang || 'ja'" :language-options="SUPPORTED_LANGUAGES" @select-language="selectEditorLanguage" /> <ContextHelp :text="t('mapedit.map_description_desc')" :ariaLabel="t('mapedit.map_description_desc')" /></div>
                            <textarea class="form-control form-control-sm" rows="3" v-model="description" :placeholder="t('mapedit.map_description_pf')"></textarea>
                        </div>
                    </div>

                    <!-- IIIF の Manifest が結び付いている地図だけ、写す鍵と取り出し元を選べる -->
                    <div v-if="mapData.iiif?.manifest" class="row g-2 mt-2">
                        <div class="col-12">
                            <IiifBindingPanel
                                :iiif="mapData.iiif"
                                :lang="mapData.lang || 'ja'"
                                :recopy="iiifRecopyPlan"
                                @update:bindings="onIiifBindingsChange"
                                @copy="copyIiifFromManifest"
                                @recopy="compareIiifWithManifest"
                                @apply-recopied="applyIiifRecopied"
                            />
                            <div v-if="iiifCopyError" class="d-flex align-items-start gap-1" data-testid="iiif-recopy-error">
                                <DiagnosticFeedback class="flex-grow-1" scope="section" :items="[{ key: 'iiif-copy-error', severity: 'danger', message: t(iiifCopyError) }]" />
                                <!-- 失敗したときの代わりの手。GCP を失わないよう、取り込みのやり直しは案内しない -->
                                <ContextHelp class="mt-2" :text="t('iiif_metadata.recopy_failed_help')" :ariaLabel="t('editor_ui.help_about', { name: t('iiif_metadata.recopy') })" data-testid="iiif-recopy-failed-help" />
                            </div>
                            <!-- 写した書誌の確認（読み取り専用）。全件を Manifest とこのコマに分けて出す -->
                            <IiifMetadataTable
                                :metadata="mapData.iiif?.copiedMetadata"
                                :lang="mapData.lang || 'ja'"
                            />
                        </div>
                    </div>

                    <!-- サムネイル管理セクション -->
                    <div class="row g-2 mt-2">
                        <div class="col-12">
                            <div class="card">
                                <div class="card-header bg-light fw-bold small py-1">{{ t("mapedit.thumbnail_manage") }}</div>
                                <div class="card-body py-2">
                                    <div class="d-flex gap-3 align-items-start">
                                        <div class="text-center">
                                            <img v-if="thumbnail512Url" :src="thumbnail512Url" class="border rounded" style="width: 96px; height: 96px; object-fit: contain;" alt="512px">
                                            <div v-else class="border rounded text-muted small d-flex align-items-center justify-content-center" style="width: 96px; height: 96px;">512px</div>
                                            <div class="small text-muted mt-1">512px</div>
                                        </div>
                                        <div class="text-center">
                                            <img v-if="thumbnail52Url" :src="thumbnail52Url" class="border rounded" style="width: 52px; height: 52px; object-fit: contain;" alt="52px">
                                            <div v-else class="border rounded text-muted small d-flex align-items-center justify-content-center" style="width: 52px; height: 52px;">52px</div>
                                            <div class="small text-muted mt-1">52px</div>
                                        </div>
                                        <div class="flex-grow-1">
                                            <div class="form-check mb-2">
                                                <input id="derive52" v-model="derive52Model" class="form-check-input" type="checkbox" data-testid="thumbnail-derive-52">
                                                <label class="form-check-label small" for="derive52">{{ t("mapedit.thumbnail_derive_52") }}</label>
                                            </div>
                                            <div class="d-flex gap-2">
                                                <button type="button" class="btn btn-sm btn-outline-secondary" data-testid="thumbnail-replace-512" :disabled="thumbnailReplaceDisabled" @click="replaceThumbnail('512')">{{ t("mapedit.thumbnail_replace_512") }}</button>
                                                <button type="button" class="btn btn-sm btn-outline-secondary" data-testid="thumbnail-replace-52" :disabled="thumbnailReplaceDisabled" @click="replaceThumbnail('52')">{{ t("mapedit.thumbnail_replace_52") }}</button>
                                            </div>
                                            <!-- 規則 書き込み先キーが未確定な理由を、押す前に見せる -->
                                            <DiagnosticFeedback v-if="thumbnailReplaceDisabledReason" scope="section" :items="[{ key: 'thumb-disabled', severity: 'info', message: thumbnailReplaceDisabledReason }]" />
                                            <DiagnosticFeedback v-if="thumbnailError" scope="section" :items="[{ key: 'thumb-error', severity: 'danger', message: thumbnailError }]" />
                                        </div>
                                    </div>
                                    <!-- 規則 ベースマップ管理と同一の i18n キーで同一文言を出す（保存で確定・undo 可能の注記） -->
                                    <DiagnosticFeedback scope="field" :items="[{ key: 'thumbnail-pending', severity: 'warning', message: t('editor_ui.thumbnail_pending_note') }]" data-testid="thumbnail-pending-note" />
                                </div>
                            </div>
                        </div>
                    </div>
                </form>
            </div>

            <!-- Tab: GCP (Map Split View) -->
            <!-- NOTE: v-show を d-flex と同じ div に置くと Bootstrap の display:flex!important に負けて
                 v-show が効かないため、v-show 専用のラッパー div を挟んでいる -->
            <div v-show="activeTab === 'gcps'" class="h-100" :class="{ 'mapedit-gcp-tab--panel-scroll': panelBandEscape }">
            <div class="d-flex flex-column h-100" :class="{ 'mapedit-gcp-column--panel-scroll': panelBandEscape }">
                <!-- 上の帯（副機能選択から診断まで）。パネルの枠を開いている間だけ、
                     高さが足りなければ縮めて中を縦に送る。それ以外のときは
                     この容器は並びの外（display: contents）なので、見た目も動きも従来どおり -->
                <div
                    ref="gcpTopBandRef"
                    class="mapedit-gcp-band mapedit-gcp-band--top"
                    :class="{ 'mapedit-gcp-band--clamped': panelBandTop !== null, 'mapedit-gcp-band--measuring': panelBandMeasuring }"
                    :style="panelBandTop !== null ? { maxHeight: `${panelBandTop}px` } : undefined"
                    @scroll="onGcpBandScroll"
                >
                <!-- Controls Bar -->
                <div class="bg-white border-bottom p-2">
                     <div class="container-fluid">
                        <div class="row g-2 align-items-center">
                            <!-- Function Select -->
                            <div class="col-md-2">
                                <!-- 長い言語（fr など）で見出しが 3 行に折り返して下の帯や候補の表を押し下げないよう、
                                     1 行に収めて全文は title に出す（#369） -->
                                <label class="small fw-bold mb-0 d-block" :class="{ 'text-truncate': crsPanelVisible }" :title="t('mapedit.map_function_select')">{{ t("mapedit.map_function_select") }}</label>
                                <!-- P1/P2 の間は完了まで他の機能に変わらないよう操作不可（P2 でも解除しない）。
                                     CRS の推定の途中も、中止のボタンを隠さないよう変えさせない -->
                                <select class="form-select form-select-sm" v-model="mappingUIRow" data-testid="map-function-select"
                                    :disabled="alignPhase !== 'P0' || crsPanelEstimating">
                                    <option value="layer">{{ t("mapedit.edit_layer") }}</option>
                                    <option value="coordinate">{{ t("mapedit.edit_coordinate") }}</option>
                                    <option value="basemap_align">{{ t("mapedit.edit_basemap_align") }}</option>
                                    <option value="crs">{{ t("mapedit.edit_crs_estimate") }}</option>
                                    <option value="csv">{{ t("mapedit.edit_gcp_csv") }}</option>
                                </select>
                            </div>

                            <!-- Layer Editing Row -->
                            <div class="col-md-10" v-if="mappingUIRow === 'layer'">
                                <div class="row g-2 align-items-end">
                                    <div class="col-md-4">
                                        <label class="small fw-bold mb-0">{{ t("mapedit.map_layer_select") }}</label>
                                        <select class="form-select form-select-sm" v-model.number="selectEditingLayer" data-testid="map-layer-select">
                                            <option :value="0">{{ t("mapedit.map_mainlayer") }}</option>
                                            <option v-for="(_, index) in sub_maps" :key="index + 1" :value="index+1">{{ t("mapedit.map_sublayer") }}{{index+1}}</option>
                                        </select>
                                    </div>
                                    <div class="col-md-3">
                                        <div class="btn-group w-100">
                                            <button class="btn btn-sm btn-outline-secondary" @click="addSubMap">{{ t("mapedit.map_addlayer") }}</button>
                                            <button class="btn btn-sm btn-outline-secondary" @click="removeSubMap" :disabled="currentEditingLayer===0">{{ t("mapedit.map_removelayer") }}</button>
                                        </div>
                                    </div>
                                    <div class="col-md-2 d-flex flex-column align-items-center">
                                         <label class="small fw-bold mb-0">{{ t("mapedit.map_importance") }}: {{ importance }}</label>
                                         <div class="btn-group btn-group-sm">
                                            <button class="btn btn-outline-secondary" @click="upImportance" :disabled="!canUpImportance"><i class="bi bi-arrow-up"></i></button>
                                            <button class="btn btn-outline-secondary" @click="downImportance" :disabled="!canDownImportance"><i class="bi bi-arrow-down"></i></button>
                                        </div>
                                    </div>
                                    <div class="col-md-2 d-flex flex-column align-items-center">
                                         <label class="small fw-bold mb-0">{{ t("mapedit.map_priority") }}: {{ priority }}</label>
                                         <div class="btn-group btn-group-sm">
                                            <button class="btn btn-outline-secondary" @click="upPriority" :disabled="!canUpPriority"><i class="bi bi-arrow-up"></i></button>
                                            <button class="btn btn-outline-secondary" @click="downPriority" :disabled="!canDownPriority"><i class="bi bi-arrow-down"></i></button>
                                        </div>
                                    </div>
                                </div>
                            </div>

                             <!-- Coordinate Editing Row -->
                             <div class="col-md-10" v-if="mappingUIRow === 'coordinate'">
                                 <div class="row g-2 align-items-end">
                                     <div class="col-md-2">
                                         <label class="small fw-bold mb-0">{{ t('mapedit.marker_id') }}</label>
                                         <input type="text" class="form-control form-control-sm" disabled :value="editingID">
                                     </div>
                                      <div class="col-md-2">
                                         <label class="small fw-bold mb-0">X</label>
                                         <input type="text" class="form-control form-control-sm" data-pending-entry="editingX" v-model.lazy.number="editingX" :disabled="editingX === ''">
                                     </div>
                                      <div class="col-md-2">
                                         <label class="small fw-bold mb-0">Y</label>
                                         <input type="text" class="form-control form-control-sm" data-pending-entry="editingY" v-model.lazy.number="editingY" :disabled="editingY === ''">
                                     </div>
                                      <div class="col-md-2">
                                         <label class="small fw-bold mb-0">{{ t('mapedit.longitude') }}</label>
                                         <input type="text" class="form-control form-control-sm" data-pending-entry="editingLong" v-model.lazy.number="editingLong" :disabled="editingLong === ''">
                                     </div>
                                      <div class="col-md-2">
                                         <label class="small fw-bold mb-0">{{ t('mapedit.latitude') }}</label>
                                         <input type="text" class="form-control form-control-sm" data-pending-entry="editingLat" v-model.lazy.number="editingLat" :disabled="editingLat === ''">
                                     </div>
                                 </div>
                             </div>

                             <!-- Base Map Align Row（既存 2 行の前例に倣いインライン・ContextHelp なし） -->
                             <div class="col-md-10" v-if="mappingUIRow === 'basemap_align'">
                                 <div class="row g-2 align-items-end">
                                     <div class="col-md-2">
                                         <label class="small fw-bold mb-0">{{ t('mapedit.mercator_x_shift') }}</label>
                                         <input type="text" class="form-control form-control-sm" disabled :value="alignShiftDisplay.x" data-testid="mapedit-align-shift-x">
                                     </div>
                                     <div class="col-md-2">
                                         <label class="small fw-bold mb-0">{{ t('mapedit.mercator_y_shift') }}</label>
                                         <input type="text" class="form-control form-control-sm" disabled :value="alignShiftDisplay.y" data-testid="mapedit-align-shift-y">
                                     </div>
                                     <div class="col-md-4"></div>
                                     <!-- 第 2 ボタン（相ボタンの一つ左隣）。P0 はリセット（0,0 なら無効）、
                                          P1/P2 はキャンセル（常に押せる） -->
                                     <div class="col-md-2">
                                         <button class="btn btn-sm btn-outline-secondary w-100" data-testid="mapedit-align-second-button"
                                             :disabled="alignSecondButtonDisabled"
                                             @click="onAlignSecondButton">{{ alignSecondButtonLabel }}</button>
                                     </div>
                                     <!-- バー右端の相ボタン（文言は相で切替、対象 OSM のときは無効） -->
                                     <div class="col-md-2">
                                         <button class="btn btn-sm btn-outline-secondary w-100" data-testid="mapedit-align-phase-button"
                                             :disabled="alignPhaseButtonDisabled"
                                             :title="alignPhase === 'P0' && currentBaseMapID === 'osm' ? t('mapedit.basemap_align_osm_target_disabled') : undefined"
                                             @click="onAlignPhaseButton">{{ alignPhaseButtonLabel }}</button>
                                     </div>
                                 </div>
                             </div>

                             <!-- CSV から対応点を読み込む（Editor#78）。押すとファイルを選び、確認の画面（列の対応付け・見本・飛ばす行）が開く。
                                  取り込む前に、この層の今の対応点の数を見せる -->
                             <div class="col-md-10" v-if="mappingUIRow === 'csv'">
                                 <div class="d-flex align-items-center flex-wrap gap-2">
                                     <button class="btn btn-sm btn-primary" data-testid="map-edit-gcp-csv-pick"
                                         :disabled="documentEditsBlocked || gcpCsvBusy" @click="pickGcpCsv">{{ t('gcpcsv.pick_button') }}</button>
                                     <span class="small" data-testid="map-edit-gcp-csv-current">{{ t('gcpcsv.current_count', { count: gcps.length }) }}</span>
                                     <ContextHelp :text="t('gcpcsv.format_help')" :ariaLabel="t('editor_ui.help_about', { name: t('gcpcsv.pick_button') })" />
                                 </div>
                             </div>

                             <!-- CRS 推定（J6-T5a）。副機能選択の「CRS の推定」の行に置く（専用の 1 行を取らない）。
                                  押下条件は GCP 3 点以上・画像読込済み・通常相・編集中でないこと。結果は左のペインに開く -->
                             <div class="col-md-10" v-if="mappingUIRow === 'crs'">
                                 <div class="d-flex align-items-center flex-wrap gap-2">
                                     <button class="btn btn-sm btn-primary" data-testid="map-edit-estimate-crs"
                                         :disabled="estimateCrsDisabled" @click="onEstimateCrsClick">
                                         {{ crsPanelEstimating ? t('mapedit.crs_cancel_estimate_button') : t('mapedit.crs_estimate_button') }}
                                     </button>
                                     <ContextHelp v-if="gcps.length < 3" data-testid="map-edit-estimate-crs-help"
                                         :text="t('mapedit.crs_estimate_disabled_help')"
                                         :ariaLabel="t('editor_ui.unavailable_reason', { name: t('mapedit.crs_estimate_button') })" />
                                     <!-- 推定が変える値（この層の CRS と変換の形）の今の値を、ボタンのそばに出す。
                                          長い言語で行を折り返さないよう、収まらなければ省略して全文は title に出す（#369） -->
                                     <span class="small" :class="{ 'text-truncate': crsPanelVisible }" style="flex: 1 1 0; min-width: 0;" data-testid="map-edit-crs-current"
                                           :title="crsCurrentStateText">{{ crsCurrentStateText }}</span>
                                 </div>
                             </div>
                        </div>
                     </div>
                </div>

                <!-- T4 の構造化診断と採用結果・案内（CRS・y 軸・B→C 切替・自動再計算禁止） -->
                <DiagnosticFeedback v-if="crsDiagnosticItems.length" scope="operation" :items="crsDiagnosticItems"
                    data-testid="map-crs-diagnostics" />
                </div><!-- /上の帯 -->

                <!-- Maps Container -->
                <div class="row gx-2 gy-0 flex-grow-1 border-bottom px-2 mapedit-gcp-maps" :style="gcpMapsRowStyle">
                    <!-- Left: Illustrated Map (Source) / CRS 推定パネル -->
                    <div class="col-6 h-100 position-relative px-1" style="min-height: 0; overflow: hidden">
                        <CrsEstimationPanel
                            v-if="crsPanelVisible"
                            ref="crsPanelRef"
                            :gcps="crsGcpsForEstimate ?? []"
                            :edges="edges"
                            :crs="activeLayerCrs"
                            :vertex-mode="vertexMode"
                            :strict-mode="strictMode"
                            :edit-generation="editGeneration"
                            :layer-index="currentEditingLayer"
                            :width="crsLayerGeometry.width"
                            :height="crsLayerGeometry.height"
                            :bounds="crsLayerGeometry.bounds"
                            :current-setup="crsCurrentSetup"
                            :viewpoint-mode="viewpointModeSelected"
                            :adoption-feedback-items="crsPanelAdoptionFeedbackItems"
                            :adoption-succeeded="crsAdoptedNoticeVisible && crsAdoptedNotice?.generation === editGeneration"
                            :adoption-fallback="crsAdoptedNoticeVisible && Boolean(crsAdoptedNotice?.fallback)"
                            :adoption-fallback-crs="crsAdoptedNoticeVisible ? crsAdoptedNotice?.crs ?? null : null"
                            :adoption-notice-present="crsAdoptedNoticeVisible && crsAdoptedNotice?.generation === editGeneration"
                            :compute-other-layer-modes="crsOtherLayerModes"
                            :other-layers-mark="crsOtherLayersMark"
                            :supplement-pairs="supplementPairsEnabled"
                            @close="closeCrsPanel"
                            @estimating="crsPanelEstimating = $event"
                            @estimate-start="clearCrsAdoptionFeedback"
                            @adopt="adoptCrsEstimation"
                            @selection-change="clearCrsAdoptionFailure"
                            @residuals="onCrsResiduals"
                            @preview="onCrsPreview"
                            @pan-residual="onCrsPanResidual"
                            @cancelled="crsPanelCancelCount += 1"
                        />
                        <!-- #illstMap は v-show で保持し、OpenLayers のインスタンスを壊さない -->
                        <div v-show="!crsPanelVisible" class="w-100 h-100">
                            <div id="illstMap" class="w-100 h-100"></div>
                            <!-- 地図の上の道具（推定・ホーム位置）と帰属表示 -->
                            <div class="map-overlay-tools" data-testid="map-overlay-tools-illst">
                                <div class="map-overlay-tools__row">
                                    <button class="btn map-tool" data-testid="map-edit-estimate-home" :disabled="gcps.length === 0" @click="estimateHomeFromGcps" :title="t('common.estimate')" :aria-label="t('common.estimate')">
                                        <i class="bi bi-magic"></i>
                                    </button>
                                    <button class="btn map-tool" data-testid="map-edit-set-home-illst" :disabled="!enableSetHomeIllst" @click="setHomeIllst" :title="t('mapedit.control_set_home')" :aria-label="t('mapedit.control_set_home')">
                                        <i class="bi bi-house"></i>
                                    </button>
                                </div>
                            </div>
                            <!-- 地図の凡例（MaplatEditor#321 の三角網の印に、人が置く印を足した。普段は畳み、押すと開く） -->
                            <MapLegend side="illst" v-model:open="legendOpen" :show-tin="tinLegendVisible" />
                            <!-- 選んでいる対応点（切り取り・コピーの対象）。選択の色は凡例にある -->
                            <div v-if="selectedGcpIndices.length" class="map-gcp-selection" role="status" data-testid="map-gcp-selection">
                                {{ t('mapedit.gcp_selection_label', { count: selectedGcpIndices.length, numbers: selectedGcpNumbers }) }}
                            </div>
                            <!-- 補完点を指したときの理由（MaplatEditor#321） -->
                            <div v-if="supplementTip?.side === 'illst'" class="map-overlay-tip" data-testid="map-supplement-tip-illst"
                                 :style="{ left: `${supplementTip.x}px`, top: `${supplementTip.y}px` }">{{ supplementTip.text }}</div>
                        </div>
                    </div>

                    <!-- Right: Mercator Map (Destination/Reference) -->
                    <div class="col-6 h-100 position-relative px-1" style="min-height: 0; overflow: hidden">
                        <div id="mercMap" class="w-100 h-100"></div>
                        <!-- 地図の上の道具（推定・ホーム位置）と帰属表示 -->
                        <div class="map-overlay-tools" data-testid="map-overlay-tools-merc">
                            <div class="map-overlay-tools__row">
                                <button class="btn map-tool" data-testid="map-edit-estimate-home" :disabled="gcps.length === 0" @click="estimateHomeFromGcps" :title="t('common.estimate')" :aria-label="t('common.estimate')">
                                    <i class="bi bi-magic"></i>
                                </button>
                                <button class="btn map-tool" data-testid="map-edit-set-home-merc" :disabled="!enableSetHomeMerc" @click="setHomeMerc" :title="t('mapedit.control_set_home')" :aria-label="t('mapedit.control_set_home')">
                                    <i class="bi bi-house"></i>
                                </button>
                            </div>
                        </div>
                        <!-- 地図の凡例（MaplatEditor#321 の三角網の印に、人が置く印を足した。普段は畳み、押すと開く） -->
                        <MapLegend side="merc" v-model:open="legendOpen" :show-tin="tinLegendVisible" />
                        <!-- 補完点を指したときの理由（MaplatEditor#321） -->
                        <div v-if="supplementTip?.side === 'merc'" class="map-overlay-tip" data-testid="map-supplement-tip-merc"
                             :style="{ left: `${supplementTip.x}px`, top: `${supplementTip.y}px` }">{{ supplementTip.text }}</div>
                    </div>
                </div>

                <!-- 補完点の一覧（読み取り専用。MaplatEditor#321）。対応点の表には入れず、格上げの入口だけ持つ -->
                <!-- 下の帯（補完点の一覧と gcp-status-bar）。上の帯と同じく、パネル（v2）の枠を
                     開いている間だけ縮めて中を縦に送る。それ以外のときは並びの外（display: contents） -->
                <div
                    ref="gcpBottomBandRef"
                    class="mapedit-gcp-band mapedit-gcp-band--bottom"
                    :class="{ 'mapedit-gcp-band--clamped': panelBandBottom !== null, 'mapedit-gcp-band--measuring': panelBandMeasuring }"
                    :style="panelBandBottom !== null ? { maxHeight: `${panelBandBottom}px` } : undefined"
                    @scroll="onGcpBandScroll"
                >
                 <!-- 補完点の一覧（読み取り専用。MaplatEditor#321）。対応点の表には入れず、格上げの入口だけ持つ。
                      補完点が無くても、三角網のある層では代わりがきく対応点の検査（#322）の入口として出す。ただし CRS の推定パネルを
                      開いている間は、候補の表の高さを削らないよう、補完点が無ければ出さない。
                      GCP の多い地図では件数が増えて地図と推定の結果を押し下げるので、普段は件数だけを出して畳み、
                      開いたときも高さに上限を付けて中で送る（ui-operation-review U5） -->
                 <details v-if="supplementPoints.length || (tinLegendVisible && !crsPanelVisible)" class="bg-white border-top px-2 py-1 map-supplement-list" data-testid="map-supplement-list" @toggle="onSupplementListToggle">
                    <summary class="small fw-bold" data-testid="map-supplement-list-summary">{{ t("mapedit.tin_supplement_list_title") }}（{{ supplementPoints.length }}）</summary>
                    <div class="d-flex flex-wrap gap-2 map-supplement-list__items mt-1">
                        <div v-for="view in supplementPoints" :key="view.key"
                             class="d-flex align-items-center gap-2 border rounded px-2 py-1 small">
                            <span data-testid="map-supplement-info">{{ supplementPointDescription(view) }}</span>
                            <button type="button" class="btn btn-sm btn-outline-primary" data-testid="map-supplement-promote"
                                    :disabled="documentEditsBlocked" @click="promoteSupplement(view)">
                                {{ t("mapedit.tin_supplement_promote") }}
                            </button>
                        </div>
                    </div>
                    <!-- 補完点で代わりがきく対応点の検査（MaplatEditor#322）。頼まれたときだけ走らせ、結果はこのすぐ下に出す。稀にしか使わないので、下の帯ではなく補完点の欄（普段は畳む）に置く。
                         知らせるだけで、対応点は消さない（消すのは人間） -->
                    <div class="mt-2 border-top pt-1 small" data-testid="map-replaceable-check">
                        <span class="d-flex align-items-center gap-1">
                            <button type="button" class="btn btn-sm btn-outline-primary" data-testid="map-replaceable-check-button"
                                    :disabled="!replaceableCheckAvailable || replaceableCheck?.status === 'running'"
                                    :title="replaceableCheckAvailable ? undefined : t('mapedit.tin_replaceable_unavailable')"
                                    @click="checkReplaceableGcps">
                                {{ t("mapedit.tin_replaceable_check") }}
                            </button>
                            <ContextHelp :text="t('mapedit.tin_replaceable_help')" :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.tin_replaceable_check') })" />
                        </span>
                        <div v-if="!tinLegendVisible" class="text-muted">{{ t("mapedit.tin_replaceable_unavailable") }}</div>
                        <div v-if="replaceableCheck" class="mt-1 map-replaceable-result" role="status" data-testid="map-replaceable-result">
                            <template v-if="replaceableCheck.status === 'running'">
                                <span class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>{{ t("mapedit.tin_replaceable_running", { done: replaceableCheck.done, total: replaceableCheck.total }) }}
                            </template>
                            <DiagnosticFeedback v-else-if="replaceableCheck.status === 'failed'" scope="field"
                                                :items="[{ key: 'replaceable-failed', severity: 'danger', message: t('mapedit.tin_replaceable_failed') }]"
                                                data-testid="map-replaceable-failed" />
                            <span v-else-if="replaceableCheck.items.length === 0">{{ t("mapedit.tin_replaceable_none", { count: replaceableCheck.checked }) }}</span>
                            <template v-else>
                                <div>{{ t("mapedit.tin_replaceable_found", { count: replaceableCheck.items.length }) }}</div>
                                <div v-for="item in replaceableCheck.items" :key="item.gcpIndex"
                                     class="d-flex align-items-center gap-2 mt-1" data-testid="map-replaceable-item">
                                    <span>{{ t("mapedit.tin_replaceable_item", { gcp: item.gcpIndex + 1, edge: `${item.edge[0] + 1} – ${item.edge[1] + 1}` }) }}</span>
                                    <button type="button" class="btn btn-sm btn-outline-primary" data-testid="map-replaceable-select"
                                            @click="selectReplaceableGcp(item)">{{ t("mapedit.tin_replaceable_select") }}</button>
                                </div>
                            </template>
                            <button v-if="replaceableCheck.status !== 'running'" type="button" class="btn btn-sm btn-link p-0 mt-1"
                                    data-testid="map-replaceable-close" @click="closeReplaceableCheck">{{ t("common.close") }}</button>
                        </div>
                    </div>
                </details>

                <!-- Footer Status Bar -->
                <!-- CRS の推定パネルを開いている間は、見出しの文字を省いてアイコン（名前はツールチップと aria-label）に
                     し、項目を横 1 行に詰める（窓の最小 1000×640 で候補の表を 3 行以上見せるため。値と操作は消さない。
                     ui-operation-review U5・U8。#369） -->
                <div class="bg-light p-2 border-top gcp-status-bar" :class="{ 'gcp-status-bar--compact': crsPanelVisible }" data-testid="gcp-status-bar">
                    <div class="container-fluid">
                         <div class="row g-2 align-items-center small gcp-status-grid">
                            <!-- Column 1: Map Outline -->
                             <div class="col-md-3">
                                 <div class="d-flex flex-column">
                                    <span v-if="!crsPanelVisible" class="fw-bold mb-1">{{ t("mapedit.map_outline") }}</span>
                                    <span v-else class="gcp-band-icon" aria-hidden="true" data-testid="map-outline-band-icon"
                                          :title="t('mapedit.map_outline')">
                                        <i class="bi bi-bounding-box" aria-hidden="true"></i>
                                    </span>
                                    <div role="group" :aria-label="t('mapedit.map_outline')">
                                        <div class="form-check form-check-inline m-0 me-2">
                                            <input class="form-check-input" type="radio" name="outlineMode" id="outlinePlain" value="plain" :checked="vertexMode === 'plain'" @click="selectTinBuildOption('vertexMode', 'plain', $event)">
                                            <label class="form-check-label" :class="{ 'text-truncate': crsPanelVisible }" for="outlinePlain" :title="t('mapedit.map_outline_plain')">{{ t("mapedit.map_outline_plain") }}</label>
                                        </div>
                                        <div class="form-check form-check-inline m-0">
                                            <input class="form-check-input" type="radio" name="outlineMode" id="outlineBirdeye" value="birdeye" :checked="vertexMode === 'birdeye'" @click="selectTinBuildOption('vertexMode', 'birdeye', $event)">
                                            <label class="form-check-label" :class="{ 'text-truncate': crsPanelVisible }" for="outlineBirdeye" :title="t('mapedit.map_outline_birdeye')">{{ t("mapedit.map_outline_birdeye") }}</label>
                                        </div>
                                    </div>
                                 </div>
                             </div>

                             <!-- Column 2: Map Error Mode -->
                             <div class="col-md-3">
                                  <div class="d-flex flex-column">
                                    <span v-if="!crsPanelVisible" class="fw-bold mb-1">{{ t("mapedit.map_error") }}</span>
                                    <span v-else class="gcp-band-icon" aria-hidden="true" data-testid="map-error-band-icon"
                                          :title="t('mapedit.map_error')">
                                        <i class="bi bi-exclamation-triangle" aria-hidden="true"></i>
                                    </span>
                                    <div role="group" :aria-label="t('mapedit.map_error')">
                                        <div class="form-check form-check-inline m-0 me-2">
                                            <input class="form-check-input" type="radio" name="strictMode" id="errStrict" value="strict" data-testid="map-error-mode-strict" :checked="strictMode === 'strict'" @click="selectTinBuildOption('strictMode', 'strict', $event)">
                                            <label class="form-check-label" :class="{ 'text-truncate': crsPanelVisible }" for="errStrict" :title="t('mapedit.map_error_valid')">{{ t("mapedit.map_error_valid") }}</label>
                                        </div>
                                        <div class="form-check form-check-inline m-0">
                                            <input class="form-check-input" type="radio" name="strictMode" id="errAuto" value="auto" data-testid="map-error-mode-auto" :checked="strictMode === 'auto'" @click="selectTinBuildOption('strictMode', 'auto', $event)">
                                            <label class="form-check-label" :class="{ 'text-truncate': crsPanelVisible }" for="errAuto" :title="t('mapedit.map_error_auto')">{{ t("mapedit.map_error_auto") }}</label>
                                        </div>
                                        <!-- strictMode 'loose' の地図で、どれも選ばれていない見た目にしない（今の値を操作のそばに出す。ui-operation-review U8） -->
                                        <div class="form-check form-check-inline m-0 ms-2">
                                            <input class="form-check-input" type="radio" name="strictMode" id="errLoose" value="loose" data-testid="map-error-mode-loose" :checked="strictMode === 'loose'" @click="selectTinBuildOption('strictMode', 'loose', $event)">
                                            <label class="form-check-label" :class="{ 'text-truncate': crsPanelVisible }" for="errLoose" :title="t('mapedit.map_error_loose')">{{ t("mapedit.map_error_loose") }}</label>
                                        </div>
                                    </div>
                                 </div>
                             </div>

                             <!-- Column 3: 地図全体の項目。視点の変換モード（MaplatEditor#335。map JSON 最上位の
                                  viewpointMode。推定を経ない地図でも選べる）と、補完点の地図ごとの切り替え
                                  （MaplatEditor#321。map JSON 最上位の supplementPairs: false。全層に同じ値） -->
                             <div class="col-md-3">
                                 <div class="d-flex flex-column mb-1">
                                     <span class="d-flex align-items-center gap-1 mb-1">
                                         <label class="fw-bold" for="viewpointModeSelect">
                                             <span v-if="!crsPanelVisible">{{ t("mapedit.viewpoint_mode_label") }}</span>
                                             <span v-else class="gcp-band-icon" role="img" data-testid="viewpoint-mode-band-icon"
                                                   :title="t('mapedit.viewpoint_mode_label')" :aria-label="t('mapedit.viewpoint_mode_label')">
                                                 <i class="bi bi-arrow-left-right" aria-hidden="true"></i>
                                             </span>
                                         </label>
                                         <ContextHelp :text="t('mapedit.viewpoint_mode_help')" :ariaLabel="t('editor_ui.help_about', { name: t('mapedit.viewpoint_mode_label') })" />
                                     </span>
                                     <select class="form-select form-select-sm" id="viewpointModeSelect" data-testid="map-viewpoint-mode"
                                             :value="viewpointModeSelected" :disabled="documentEditsBlocked" @change="selectViewpointMode($event)">
                                         <option value="grid">{{ t("mapedit.viewpoint_mode_grid") }}</option>
                                         <option value="constant">{{ t("mapedit.viewpoint_mode_constant") }}</option>
                                     </select>
                                 </div>
                                 <div class="form-check form-check-inline m-0">
                                     <input class="form-check-input" type="checkbox" id="supplementPairsToggle" data-testid="map-supplement-toggle"
                                            :checked="supplementPairsEnabled" :disabled="documentEditsBlocked"
                                            :title="t('mapedit.tin_supplement_toggle')" :aria-label="t('mapedit.tin_supplement_toggle')"
                                            @change="selectSupplementPairs(($event.target as HTMLInputElement).checked, $event)">
                                     <label class="form-check-label" for="supplementPairsToggle">
                                         <span v-if="!crsPanelVisible">{{ t("mapedit.tin_supplement_toggle") }}</span>
                                         <span v-else class="gcp-band-icon" role="img" data-testid="supplement-band-icon"
                                               :title="t('mapedit.tin_supplement_toggle')" :aria-label="t('mapedit.tin_supplement_toggle')">
                                             <i class="bi bi-plus-circle" aria-hidden="true"></i>
                                         </span>
                                     </label>
                                 </div>
                             </div>

                             <!-- Column 4: Error status and its action share one flexible column. -->
                             <div class="col-md-3 gcp-error-actions">
                                 <DiagnosticFeedback v-if="gcpErrorStatusMessage" scope="section" data-testid="gcp-error-status" :items="[{ key: 'gcp-error', severity: 'danger', message: gcpErrorStatusMessage }]" />
                                 <button class="btn btn-sm btn-outline-danger text-nowrap" data-testid="gcp-error-next" v-show="errorStatus === 'strict_error'" @click="viewError">
                                     {{ t('mapedit.map_error_next') }}
                                 </button>
                             </div>
                          </div>
                     </div>
                 </div>
                </div><!-- /下の帯 -->
             </div>
            </div><!-- /v-show gcps wrapper -->

            <!-- Tab: Data IO -->
            <!-- 旧実装 mapedit.html L.274-375 の wmtsTab に完全準拠 -->
            <!--
              本ブロックへのUI導線は意図的に撤去済み（activeTabを'inout'へ
              設定する経路が存在しない）。CSV からの対応点の取り込みは、このパネルから地図の編集の画面の
              「CSV から対応点を読み込む」（副機能選択）へ移した（Editor#78）。WMTS生成部分（旧実装 mapedit.html の同タブ下部）は新規
              「メルカトルタイル」タブへ分離・移設済み（地図からのタイル生成）。本ブロックが参照する i18n
              キー（public/locales/*/translation.json の dataio.* 全4キー・
              mapedit.export_map_data）も削除禁止（JSON側にコメント記載不可のため本注記が
              唯一の防御線）。ユーザー向け文言は、公開するパスを merc と呼ぶ決まり（エディタのコードは wmts の綴りを残す）に
              従いwmtsgenerate.*ではなくmerc.*を使う（新規mercタブの生成中モーダル・完了/エラー表示
              とも merc.* を参照）。wmtsgenerate.* 5キーはコードから参照されなくなったが、
              JSON定義自体は休眠保全の対象として削除しない。
            -->
            <div v-show="activeTab === 'inout'" class="h-100 overflow-auto p-4">
                <div class="card mb-4">
                    <div class="card-header bg-light fw-bold">{{ t("dataio.import_title") }}</div>
                    <div class="card-body">
                        <!-- Import Map Data ボタン -->
                        <!-- 旧実装: v-bind:disabled="dirty || status !== 'New'" -->
                        <div class="mb-3">
                            <label class="form-label d-block">{{ t("dataio.import_map_data") }}</label>
                            <button type="button" class="btn btn-outline-secondary"
                                    :disabled="isDirty || mapData.status !== 'New'"
                                    @click="importMap">{{ t("dataio.import_map_data") }}</button>
                        </div>
                    </div>
                </div>

                <div class="card">
                    <div class="card-header bg-light fw-bold">{{ t("dataio.export_title") }}</div>
                    <div class="card-body">
                        <!-- Export Map Data ボタン -->
                        <!-- 旧実装: v-bind:disabled="error || dirty" -->
                        <div class="mb-3">
                            <label class="form-label d-block">{{ t("mapedit.export_map_data") }}</label>
                            <button type="button" class="btn btn-outline-secondary me-3"
                                    :disabled="!!saveError || isDirty"
                                    @click="exportMap">{{ t("mapedit.export_map_data") }}</button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Tab: Mercator Tile Set (休眠inoutタブのWMTS生成部分をここへ分離・移設。
                 CSVインポートはinoutタブ側に残す。生成ロジック自体(wmtsGenerate)は不変・呼び出し元のみ移動) -->
            <div v-show="activeTab === 'merc'" class="h-100 overflow-auto p-4" data-testid="map-merc-tab-pane">
                <div class="card">
                    <!-- 説明文の提示形式を <p> から ContextHelp へ移した（値は不変） -->
                    <div class="card-header bg-light fw-bold d-flex align-items-center gap-1">
                        {{ t("merc.tab_title") }}
                        <ContextHelp :title="t('merc.tab_title')" :text="t('merc.tab_description')" :ariaLabel="t('merc.tab_description')" />
                    </div>
                    <div class="card-body">
                        <!-- 押せない理由は 2 つ: 対応点（GCP）が未完了／既に最新の状態で生成済み。ただしタイルのあるセットが無ければ、地図が変わっていなくても作れる -->
                        <div class="mb-2">
                            <button type="button" class="btn btn-primary" data-testid="merc-generate-button"
                                    :disabled="!wmtsEditReady"
                                    @click="wmtsGenerate">{{ t("merc.generate") }}</button>
                            <DiagnosticFeedback
                                v-if="mercGenerateBlockReason"
                                class="mt-2"
                                scope="section"
                                :data-testid="`merc-generate-reason-${mercGenerateBlockReason}`"
                                :items="[{ key: 'merc-not-ready', severity: 'info', message: mercGenerateBlockReason === 'gcp' ? t('merc.generate_not_ready') : t('merc.generate_up_to_date') }]"
                            />
                        </div>
                    </div>
                </div>
                <MercTileSetModal
                    :visible="mercModalVisible"
                    :existing-entries="mercExistingEntries"
                    :default-title="mercDefaultTitle"
                    :default-slug="mercDefaultSlug"
                    :default-attr="mercDefaultAttr"
                    :new-uid="mercNewUid"
                    @select-existing="onMercSelectExisting"
                    @create-new="onMercCreateNew"
                    @cancel="onMercModalCancel"
                />
            </div>

            <!-- Tab: Base map settings -->
            <!-- NOTE: v-show を d-flex と同じ div に置くと Bootstrap の display:flex!important に負けて
                 v-show が効かない (gcps タブと同じ罠。実害: settings ペインが常時表示になり、後続の
                 POIデータタブを覆い隠していた — 2026-07-12 実機バグ)。v-show 専用ラッパーを挟む -->
            <div v-show="activeTab === 'settings'" class="h-100">
            <div class="h-100 p-4 d-flex flex-column">
                <ResourceSelector class="flex-grow-1 min-h-0" data-testid="map-base-map-selector">
                  <template #list>
                    <ResourceSelectorList
                      ref="baseMapSelectorListRef"
                      v-model:query="baseMapSearchText"
                      :adapter="baseMapVisibilityListAdapter"
                      :placeholder="t('mapedit.base_map_search_placeholder')"
                      :spatial-context="baseMapSpatialContext"
                    >
                      <template #range-filter>
                        <ResourceRangeFilterButton
                          :state="baseMapRangeState"
                          :auto-label="t('range_filter.active_auto')"
                          :manual-label="t('range_filter.active_manual')"
                          :none-label="t('range_filter.button')"
                          test-id="map-base-map-region-button"
                          clear-test-id="map-base-map-region-clear"
                          :clear-title="t('range_filter.clear')"
                          @open="showBaseMapRegionModal = true"
                          @clear="baseMapFilterRegion = null"
                        />
                      </template>
                      <template #item="{ item }">
                        <ResourceMasterRow
                          :item="asResourceListRowFromVisibility(item)"
                          kind="base-map"
                          variant="selector"
                          :disabled="item.locked"
                          @select="setBaseMapEnabled(item, true)"
                        />
                      </template>
                    </ResourceSelectorList>
                    <div v-if="baseMapVisibilityLoading" class="small text-muted">
                        {{ t("applist.loading") }}
                    </div>
                    <!-- section 診断へ移行 -->
                    <DiagnosticFeedback
                        v-else-if="baseMapVisibilityError"
                        scope="section"
                        :items="[{ key: 'basemap-visibility', severity: 'danger', message: baseMapVisibilityError }]"
                    />
                    <!-- google-editor-basemap : キーが無いために出していない google があるとき、
                         出さない理由を添える（「出すが選べない」形へは戻さない） -->
                    <DiagnosticFeedback
                        v-else-if="googleHiddenByMissingKey"
                        data-testid="base-map-google-key-missing"
                        scope="section"
                        :items="[{ key: 'basemap-google-key-missing', severity: 'info', message: t('mapedit.base_map_google_key_missing') }]"
                    />
                    <!-- google-editor-basemap 指示2: Google 源の読込失敗（createSession の非同期失敗）。
                         getError() の文言は載せるが、キーと URL は sanitizeGoogleError で伏せている -->
                    <DiagnosticFeedback
                        v-if="googleBaseMapFailure"
                        data-testid="base-map-google-failed"
                        scope="section"
                        :items="[{ key: 'basemap-google-failed', severity: 'danger', message: googleBaseMapFailure }]"
                    />
                  </template>

                  <template #selected>
                    <h5 class="d-flex align-items-center gap-1">{{ t("mapedit.base_map_visibility") }} <ContextHelp :text="t('mapedit.basemap_settings_note')" :ariaLabel="t('mapedit.basemap_settings_note')" /></h5>
                    <ResourceEmptyState
                      v-if="enabledBaseMaps.length === 0"
                      icon-class="bi bi-layers"
                      :message="t('mapedit.no_selected_base_maps')"
                    />
                    <div v-else class="selected-list">
                        <div
                            v-for="item in enabledBaseMaps"
                            :key="`${item.scope}:${item.mapID}`"
                            class="selected-source border rounded p-2 mb-2"
                            :data-testid="`map-selected-basemap-${item.mapID}`"
                        >
                            <div class="d-flex align-items-center justify-content-between gap-2">
                                <div class="d-flex align-items-center gap-2">
                                    <img :src="baseMapThumbnail(item)" :alt="baseMapTitleForSelected(item)" class="selected-source-thumb" style="width: 48px; height: 48px; object-fit: contain; background: #f8f9fa; border: 1px solid var(--bs-border-color);">
                                    <div class="min-width-0">
                                        <div class="fw-bold text-truncate">
                                            {{ baseMapTitleForSelected(item) }}
                                        </div>
                                        <small class="text-muted text-truncate">{{ item.mapID }} / {{ item.scope }}</small>
                                    </div>
                                </div>
                                <div class="btn-group btn-group-sm">
                                    <!-- locked は × ではなく lock アイコン -->
                                    <span v-if="item.locked" class="text-secondary d-flex align-items-center px-2" :title="t('mapedit.base_map_always_visible')">
                                        <i class="bi bi-lock-fill" aria-hidden="true"></i>
                                    </span>
                                    <button
                                        v-else
                                        type="button"
                                        class="btn btn-outline-danger"
                                        :data-testid="`map-remove-basemap-${item.mapID}`"
                                        @click="setBaseMapEnabled(item, false)"
                                    >×</button>
                                </div>
                            </div>
                        </div>
                    </div>
                  </template>
                </ResourceSelector>
                <!-- 絞り込み範囲の指定モーダル(Geocoder内蔵)。指定した範囲と存在範囲が重なるベースマップに絞り込む -->
                <EnvelopeEditorModal
                    v-if="showBaseMapRegionModal"
                    :model-value="baseMapFilterRegion"
                    title-key="range_filter.modal_title"
                    help-key="range_filter.modal_help_basemap"
                    range-label-key="range_filter.filter_area"
                    :fallback-bbox="baseMapRegionFallbackBbox"
                    @update:model-value="baseMapFilterRegion = $event"
                    @close="showBaseMapRegionModal = false"
                />
            </div>
            </div>

            <!-- Tab: POIデータ。器は mapData.pois 配列、履歴は onPoisChange が
                 documentEdited で積む -->
            <div v-show="activeTab === 'pois'" class="h-100 p-4 overflow-hidden" data-testid="map-pois-tab-pane">
                <!-- 未対応形式の警告。機構 (DiagnosticFeedback + read-only) は AppEdit と
                     共通で、文言キーだけ画面別 — App は preview/export へ反映されないが Map は
                     生値がそのまま出力されるため (人間判断 2026-08-02) -->
                <div class="h-100 d-flex flex-column">
                <DiagnosticFeedback v-if="poisUnsupported" :items="[{ key: 'h', severity: 'warning', message: t('mapedit.poi_format_unsupported') }]" scope="section" class="flex-shrink-0" />
                <PoiReferenceEditor
                    ref="poiRefEditor"
                    class="flex-grow-1"
                    heading-key="poiref.selected_list_map"
                    :pois="poisForEditor"
                    :read-only="poisUnsupported"
                    :host-slug="mapData.mapID"
                    :host-title="mapData.title"
                    :active-lang="currentLang"
                    :default-lang="(mapData.lang || 'ja') as LangCode"
                    :language-options="SUPPORTED_LANGUAGES"
                    :spatial-context="poiSpatialContext"
                    @toggle-spatial-context="showPoiRegionModal = true"
                    @select-language="selectEditorLanguage"
                    @update:pois="onPoisChange"
                >
                  <template #range-filter>
                    <ResourceRangeFilterButton
                      :state="poiRangeState"
                      :auto-label="t('range_filter.active_auto')"
                      :manual-label="t('range_filter.active_manual')"
                      :none-label="t('range_filter.button')"
                      test-id="map-poi-range-button"
                      clear-test-id="map-poi-range-clear"
                      :clear-title="t('range_filter.clear')"
                      @open="showPoiRegionModal = true"
                      @clear="poiFilterRegion = null"
                    />
                  </template>
                </PoiReferenceEditor>
                </div>
                <EnvelopeEditorModal
                    v-if="showPoiRegionModal"
                    :model-value="poiFilterRegion"
                    title-key="range_filter.modal_title"
                    help-key="range_filter.modal_help"
                    range-label-key="range_filter.filter_area"
                    :fallback-bbox="baseMapRegionFallbackBbox"
                    @update:model-value="poiFilterRegion = $event"
                    @close="showPoiRegionModal = false"
                />
            </div>

        </div>
        </div>
        <!-- パネルの枠。全タブで共通。幅や開閉で key を替えず、iframe も作り直さない。
             下置きのときの高さは、対応点タブの帯の配分から渡す。渡す値が無い
             ときは容器の高さの 45% のままで、未登録・枠が無いときはこの要素自体が無い -->
        <div
            v-if="panelFrame !== null"
            class="mapedit-body__panel"
            :class="panelSideByWidth ? 'mapedit-body__panel--side' : 'mapedit-body__panel--stack'"
            :style="panelStackFrame !== null && !panelSideByWidth ? { '--panel-stack-frame': `${panelStackFrame}px` } : undefined"
        >
            <PluginPanelFrame
                ref="pluginPanelFrameRef"
                class="mapedit-body__panel-frame"
                :state="panelFrame.state"
                :title="panelFrame.title"
                :provider="panelFrame.provider"
                :failure="panelFrame.failure"
                @close="onPluginPanelClose"
                @retry="onPluginPanelRetry"
                @container="onPluginPanelContainer"
            />
        </div>
        </div>
    </div>
</template>

<style scoped>
/* パネル（v2）の容器。ヘッダーの下の残りを使い、地図側の列と枠を並べる。
   枠を開いていないときは列が容器を満たすだけなので、見た目は従来どおり */
.mapedit-body {
    min-width: 0;
    min-height: 0;
}
.mapedit-body--side {
    flex-direction: row;
}
.mapedit-body--stack {
    flex-direction: column;
}
.mapedit-body__main {
    min-width: 0;
    min-height: 0;
}
.mapedit-body__panel {
    min-width: 0;
    min-height: 0;
    display: flex;
}
/* 広い画面は本文（枠）を右に 320px（余白はその外側の列に載り、地図側の列に 480px を
    残す）。狭い画面は下に置き、対応点タブでは帯の配分から渡した高さを
    枠に割り当てる。渡す値が無ければ容器の高さの 45% */
.mapedit-body__panel--side {
    flex: 0 0 328px;
    padding: 0 8px 0 0;
}
.mapedit-body__panel--stack {
    flex-grow: 0;
    flex-shrink: 0;
    flex-basis: calc(var(--panel-stack-frame, 45%) + 8px);
    padding: 0 8px 8px;
}
/* 対応点タブの上下の帯（パネル（v2）の枠を開いている間だけ縮めて中を縦に送る）。
   それ以外のときは並びの外なので、この容器が無かったのと同じ並び・高さになる */
.mapedit-gcp-band {
    display: contents;
}
/* 測定中・縮めている間だけ、帯を実際の箱にする（縮まず、中で送れる） */
.mapedit-gcp-band--measuring,
.mapedit-gcp-band--clamped {
    display: flex;
    flex-direction: column;
    flex: 0 0 auto;
    min-height: 0;
    overscroll-behavior: contain;
}
.mapedit-gcp-band--clamped {
    position: relative;
    overflow-y: auto;
}
/* 下帯を自然高より縮めている間は、一覧の高さ制限と独立した縦送りを外す（二重の縦送りを避ける） */
.mapedit-gcp-band--bottom.mapedit-gcp-band--clamped .map-supplement-list__items {
    max-height: none;
    overflow-y: visible;
}
/* 隠れた内容のある側の縁に、操作を覆わない送りの目印を出す */
.mapedit-gcp-band--clamped::before,
.mapedit-gcp-band--clamped::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    height: 6px;
    z-index: 5;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.15s ease-out;
}
.mapedit-gcp-band--clamped::before {
    top: 0;
    background: linear-gradient(rgba(0, 0, 0, 0.18), transparent);
}
.mapedit-gcp-band--clamped::after {
    bottom: 0;
    background: linear-gradient(to top, rgba(0, 0, 0, 0.18), transparent);
}
.mapedit-gcp-band--clamped[data-overflow-top='true']::before {
    opacity: 1;
}
.mapedit-gcp-band--clamped[data-overflow-bottom='true']::after {
    opacity: 1;
}
@media (prefers-reduced-motion: reduce) {
    .mapedit-gcp-band--clamped::before,
    .mapedit-gcp-band--clamped::after {
        transition: none;
    }
}
/* 極端な低さで最小寸法の合計が容器に収まらないときは、最小寸法を保って容器内を縦に送る。
   焦点の移動先を見せ、ページ全体を横には動かさない */
.mapedit-body__content--panel-scroll {
    overflow-y: auto !important;
    overflow-x: hidden !important;
}
.mapedit-gcp-tab--panel-scroll {
    height: auto !important;
    min-height: 100%;
}
.mapedit-gcp-column--panel-scroll {
    height: auto !important;
    min-height: 100%;
}
.mapedit-gcp-column--panel-scroll > .mapedit-gcp-maps {
    margin-left: 0;
    margin-right: 0;
}
.mapedit-body__panel-frame {
    flex: 1 1 0;
    min-width: 0;
    min-height: 0;
}
/* パネルの入口があるときだけ、ヘッダーの操作の並びを狭い画面で折り返す。
   入口が無ければ（プラグイン未登録の画面）この規則は当たらないので、見た目も
   動きも従来どおり。折り返すことで入口（とそれに続く操作）が横にはみ出さず画面の中に届く */
.mapedit-header--panel-entry {
    flex-wrap: wrap;
    row-gap: 0.375rem;
}
.mapedit-header--panel-entry :deep(.editor-action-header__actions) {
    flex: 0 1 auto;
    flex-wrap: wrap;
    row-gap: 0.25rem;
    max-width: 100%;
    margin-left: auto;
    justify-content: flex-end;
}
/* 代わりがきく対応点の検査の結果も、件数が多いときは中で送る（地図を押し下げない。#322） */
.map-replaceable-result {
    max-height: 6.5rem;
    overflow-y: auto;
}
/* 補完点の一覧は開いても 2 行分ほどに抑え、中で送る（地図と推定の結果を押し下げない） */
.map-supplement-list__items {
  max-height: 4.75rem;
  overflow-y: auto;
}
.map-supplement-list > summary {
  cursor: pointer;
}

/* CRS の推定パネルを開いている間の下の帯: 見出しの文字の代わりに出すアイコン（名前は title と aria-label。#369） */
.gcp-band-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 0.875rem;
    height: 0.875rem;
    font-size: 0.8125rem;
    line-height: 1;
    color: var(--bs-secondary-color, #6c757d);
    cursor: help;
}

/* 地図画像の幅・高さのラベル: i を置く高さのラベルと置かない幅のラベルを、i のボタンの高さ（1.5rem）にそろえる */
.map-image-size-label {
    min-height: 1.5rem;
}
/* Ensure map containers fill available space */
.map-container {
    width: 100%;
    height: 100%;
}
@media (min-width: 768px) {
    .gcp-status-grid {
        display: grid;
        grid-template-columns: minmax(0, 1.1fr) minmax(0, 1.15fr) minmax(0, 1.2fr) minmax(240px, 1.5fr);
        gap: 0.5rem;
        margin: 0;
    }
    .gcp-status-grid > * {
        width: auto;
        max-width: none;
        padding: 0;
    }
    .gcp-status-bar--compact {
        padding-top: 0.25rem !important;
        padding-bottom: 0.25rem !important;
        /* 1 行に収めるため、パネル開き中だけ字をわずかに小さくする（#369） */
        font-size: 0.8125rem;
    }

    .gcp-status-bar--compact .gcp-status-grid {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.25rem 0.5rem;
    }

    .gcp-status-bar--compact .gcp-status-grid > * {
        display: flex;
        flex: 0 1 auto;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.25rem 0.375rem;
        width: auto;
        max-width: 100%;
        margin-top: 0;
        padding-left: 0;
        padding-right: 0;
    }

    .gcp-status-bar--compact .gcp-status-grid .flex-column {
        flex-direction: row !important;
        align-items: center;
        gap: 0.375rem;
    }

    /* 選択肢の名前が長い言語（vi など）でも帯を 1 行に保つ。収まらなければ省略し、全文は title に出す（#369） */
    .gcp-status-bar--compact .form-check-inline {
        margin-left: 0.25rem;
        margin-right: 0.25rem;
    }

    /* 省略は template 側の text-truncate（Bootstrap）で行う。ここでは幅の上限だけ */
    .gcp-status-bar--compact .form-check-label {
        max-width: 10rem;
    }

    .gcp-status-bar--compact .gcp-status-grid .mb-1 {
        margin-bottom: 0 !important;
    }

    .gcp-status-bar--compact .gcp-status-grid .form-select {
        width: auto;
    }

    .gcp-error-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: 0.5rem;
        min-width: 0;
    }
    .gcp-error-actions :deep(.editor-diagnostic) {
        flex: 1 1 14rem;
        min-width: 0;
        margin: 0;
    }
    .gcp-error-actions > button {
        flex: 0 0 auto;
    }
}
.z-index-10 {
    z-index: 10;
}
</style>
