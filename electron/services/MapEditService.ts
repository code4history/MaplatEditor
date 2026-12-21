import path from 'path';
import fs from 'fs-extra';
// #105: ランタイムタイル URL は file:// から app://local へ移行する
import { localFileUrl, normalizeLegacyTileUrl } from '../utils/appScheme';
import SqliteDataService, { RevisionConflictError } from './SqliteDataService';
import type { MapSaveRequest, MapSaveResult } from '../adapters/StorageAdapter';
import * as storeHandler from '../utils/store_handler';
import { deriveRuntimeTileUrl } from '../utils/runtimeTileUrl';
// IIIF のまま配る地図は、手で入れたタイルの URL を読み込み・保存の入口で外す
import { withoutManualTileUrl } from '../utils/iiifDelivery';
import { lacksRequiredAttribution } from '../../src/utils/attributionRequirement';
import SettingsService from './SettingsService';
import { normalizeOriginalExt, resolveRuntimeOriginal } from './MapOriginalImageService';
import MapMutationQueue from './MapMutationQueue';
// 下書き staging (draft-tiles) のパス解決は共通バリデータのみを使う
import { draftTileRoot, isDraftTileUrl, resolveDraftTileDir, resolveStagingDirFromUrl } from './draftTilePaths';
// 512px の中間ファイル名と保存先パスは派生規約の単一モジュールから導く
// （インライン派生を製品コードに残さない）。
import { THUMB_512_TMP_BASENAME, thumb512PathFor, thumb52PathFor } from '../../src/utils/thumbnailPaths';
import { applyTinGeometry, resolveTinBuildOptions } from '../../src/utils/tinOptions';
import { TinInputError, validateTinInputs } from '../../src/utils/tinInputValidation';
// @ts-ignore
import Tin from '@maplat/tin';

// MapDataService.ts の isPreviewDisabled/isStrictErrorCompiled と同一ロジックの
// 3個目の重複実装を避けるため、モジュールレベルの export 関数へ昇格する。
// クラス内の private メソッドは薄いラッパーとしてこれらを呼ぶ
export function isStrictErrorCompiled(compiled: any): boolean {
    return compiled?.strict_status === 'strict_error' || Boolean(compiled?.kinks_points);
}

export function hasStrictError(json: any): boolean {
    if (isStrictErrorCompiled(json.compiled)) return true;
    return Array.isArray(json.sub_maps) && json.sub_maps.some((subMap: any) => isStrictErrorCompiled(subMap.compiled));
}

// 複製のとき、呼び出し側が渡していない配信情報と結び付きの記録を複製元の行から写す。
// 写さないと、IIIF から配信する地図を複製した結果が「配信先も結び付きも無い普通の地図」になる。
// 呼び出し側が値を渡しているときはそちらを優先する（上書きしない）。
function inheritIiifFields(target: any, source: any): void {
    if (target.delivery === undefined && source?.delivery !== undefined) target.delivery = source.delivery;
    if (target.iiif === undefined && source?.iiif !== undefined) target.iiif = source.iiif;
}

class MapEditService {
    // uid正準の読み出し (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。旧保存形のslug参照への保険として
    // slugフォールバック付きの SqliteDataService.findMapByRef で解決する
    async request(uidOrMapID: string) {
        // IIIF のまま配る地図に以前の版で入れたタイルの URL は読まない（url_ も作らない）
        const json = withoutManualTileUrl(await SqliteDataService.findMapByRef(uidOrMapID));

        if (!json) throw new Error(`Map with ID ${uidOrMapID} not found`);

        const saveFolder = SettingsService.get('saveFolder');
        const tileFolder = path.join(saveFolder, "tiles");
        // 内部タイルはuidパス: tiles/{uid}/0/0 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
        const thumbFolder = path.join(tileFolder, json.uid, "0", "0");

        const [store, tins] = await this.normalizeRequestData(json, thumbFolder);
        return {
            ...store,
            mapID: json.slug,
            uid: json.uid,
            revision: json.revision,
            status: 'Update',
            onlyOne: true,
            ...(tins ? { compiledTins: tins } : {}),
        };
    }

    // 既存ロジックをそのまま抽出（strict throw を含まない）。
    // strict-free な読み出し (MapPurposeService.downloadSavedMap など) から再利用する
    async buildPreviewSource(uidOrMapID: string) {
        const json = withoutManualTileUrl(await SqliteDataService.findMapByRef(uidOrMapID));

        if (!json) throw new Error(`Map with ID ${uidOrMapID} not found`);

        const previewJson = await this.ensurePreviewCompiled(storeHandler.normalizeStoredTransformKeys(json));
        // ↓ ここに従来の hasStrictError チェックは置かない
        const saveFolder = SettingsService.get('saveFolder');
        const tileFolder = path.join(saveFolder, "tiles");
        const thumbFolder = path.join(tileFolder, json.uid, "0", "0");
        const [store] = await this.normalizeRequestData(previewJson, thumbFolder);

        return {
            ...previewJson,
            ...store,
            mapID: json.slug,
            uid: json.uid,
            maptype: 'maplat',
            sub_maps: previewJson.sub_maps ?? store.sub_maps ?? [],
            width: store.width ?? previewJson.width ?? previewJson.compiled?.wh?.[0],
            height: store.height ?? previewJson.height ?? previewJson.compiled?.wh?.[1],
            url: store.url_ ?? previewJson.url,
        };
    }

    // 既存の外部契約(mapedit:preview-source)はこのまま維持
    async requestPreviewSource(uidOrMapID: string) {
        const previewJson = await this.buildPreviewSource(uidOrMapID);
        if (hasStrictError(previewJson)) {
            throw new Error('appedit.preview.strict_error');
        }
        return previewJson;
    }

    private async ensurePreviewCompiled(json: any) {
        if (json.tinEnabled !== false && !json.compiled) {
            json.compiled = await this.createCompiledFromGcps(
                json.gcps,
                json.edges,
                [json.width, json.height],
                null,
                json.strictMode,
                json.vertexMode,
                json,
                0,
            );
        }

        if (Array.isArray(json.sub_maps)) {
            json.sub_maps = await Promise.all(json.sub_maps.map(async (subMap: any, subIndex: number) => {
                if (subMap.tinEnabled === false || subMap.compiled) return subMap;
                return {
                    ...subMap,
                    compiled: await this.createCompiledFromGcps(
                        subMap.gcps,
                        subMap.edges,
                        null,
                        subMap.bounds,
                        json.strictMode,
                        json.vertexMode,
                        // 副層の保存形式に yaxisMode はないため、地図最上位から引き継ぐ。
                        // 補完点の地図ごとの切り替え（supplementPairs）も同じく地図最上位の値を使う。
                        { ...subMap, yaxisMode: subMap.yaxisMode ?? json.yaxisMode, supplementPairs: json.supplementPairs },
                        subIndex + 1,
                    ),
                };
            }));
        }

        return json;
    }

    private async createCompiledFromGcps(gcps: any[] = [], edges: any[] = [], wh: any, bounds: any, strict: any, vertex: any, layer: any = {}, layerIndex = 0) {
        // 対応点・必須エッジの形と数を、計算に入る前に確かめる（MaplatEditor#375）
        const issues = validateTinInputs([{ layerIndex, gcps, edges }]);
        if (issues.length > 0) throw new TinInputError(issues);
        if (gcps.length < 3) throw new Error('appedit.preview.too_less_gcps');
        // 未作成の層は、層の直下の yaxisMode（無ければ Tin の既定）で作る。
        const tinOptions = resolveTinBuildOptions(layer, {
            strictMode: strict || 'strict',
            vertexMode: vertex || 'plain',
        });
        if (!tinOptions) throw new Error('cannot build a TIN for a disabled layer');
        const tin = new Tin(tinOptions);
        const wholeImage = wh?.[0] && wh?.[1] ? wh : null;
        if (!applyTinGeometry(tin, tinOptions, { wh: wholeImage, bounds })) {
            throw new Error('appedit.preview.missing_bounds');
        }
        tin.setPoints(gcps);
        tin.setEdges(edges || []);
        await tin.updateTinAsync();
        const compiled = tin.getCompiled();
        if (isStrictErrorCompiled(compiled)) {
            throw new Error('appedit.preview.strict_error');
        }
        return compiled;
    }

    private async normalizeRequestData(
        json: storeHandler.HistMapStore & { url_?: string },
        thumbFolder: string,
    ) {
        // 地図画像サイズが確定しているか確認
        const whReady = (json.width && json.height) || (json.compiled && json.compiled.wh);

        if (!whReady) {
            // サイズ未確定の従来形式を返す前にも、変換の宣言を検査する。
            const store = storeHandler.normalizeStoredTransformKeys(json);
            storeHandler.validateStoredTransformLayers(store);
            return [store] as const;
        }

        // url_ の導出は共通実装 deriveRuntimeTileUrl() が正本。
        // DataUploadService.extractZip も同じ関数を呼ぶ（二重実装の一本化）。
        // whReady ガード（上）と store2HistMap（下）は呼び出し側の関心事として据え置く
        const url_ = await deriveRuntimeTileUrl(json, thumbFolder);
        const [store, tins] = await storeHandler.store2HistMap(json, true);
        return [{ ...store, url_ }, tins] as const;
    }
    /**
     * 旧実装 mapedit.save() 相当 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり: uid正準 + revision楽観ロック)
     * request:
     * - mapObject: フロントエンドから渡される地図データ (mapID = slug)
     * - tins: 各レイヤーのコンパイル済みTINデータの配列（文字列またはオブジェクト）
     * - uid: 既存地図の更新/改名時の正本キー。無指定なら新規作成
     * - slug: 保存するslug (省略時は mapObject.mapID)
     * - expectedRevision: 楽観ロック。不一致なら revision-conflict を返す
     * - copyFromUid: 複製元uid (新規作成 + 複製元ファイルのコピー)
     */
    async save(request: MapSaveRequest): Promise<MapSaveResult> {
        // IIIF のまま配る地図は、タイルの URL を保存しない（画面に残っていても、以前の版で入れたものでも）
        const mapObject = withoutManualTileUrl(request.mapObject);
        const tins = request.tins.length === 0 ? ['tooLessGcps'] : request.tins;
        const slug = (request.slug ?? mapObject.mapID) as string;
        // 互換フォールバック: 明示のuidが無い場合、複製でなければ読み出し時に付与された
        // mapObject.uid を既存地図の更新とみなす (旧 status ベース呼び出しの救済)
        const uid: string | undefined =
            request.uid ?? (request.copyFromUid ? undefined : mapObject.uid ?? undefined);
        // 期の旧 app://local は同一 origin の新形へ正規化してから tmp/staging/複製の判定に使う
        // v1.0.0 の下書きに残る file://…/{z}/{x}/{y}.<ext> も同じ入口で正規化する
        // （しないと staging と判定されず、Success のままタイル・原本が移らず下書き削除で失われる）
        const url_ = normalizeLegacyTileUrl(mapObject.url_ as string | undefined);
        // 従来の imageExtension 変数は legacy 分岐(copySourceUid/renamedFromSlug)
        // 専用に維持する (slug キーの originals ファイル名計算にそのまま使う、無変更)。
        // normalizedExt は tmpCheck 分岐 (新規原本アップロード) の canonical(uid キー)化専用に
        // 新設する。allowed set 外・trim 後 empty のみのフォールバックは normalizeOriginalExt に集約
        const imageExtension: string = mapObject.imageExtension || mapObject.imageExtention || 'jpg';
        const normalizedExt = normalizeOriginalExt(mapObject.imageExtension, mapObject.imageExtention);

        // histMap2Store でシリアライズ（旧実装: storeHandler.histMap2Store）
        const compiled = await storeHandler.histMap2Store(mapObject, tins);

        const saveFolder = SettingsService.get('saveFolder') as string;
        const tileFolder = path.join(saveFolder, 'tiles');
        const originalFolder = path.join(saveFolder, 'originals');
        const thumbFolder = path.join(saveFolder, 'tmbs');

        const tmpFolder = SettingsService.get('tmpFolder') as string;
        const tmpTileFolder = path.join(tmpFolder, 'tiles');
        const tmpUrl = localFileUrl(tmpTileFolder);

        const regex = new RegExp(`^${tmpUrl}`);
        // tmpCheck は後方互換（過去の正規形式 = 修正前に作られ tmp が生存している draft）
        // のため存置する。新規アップロードは stagingCheck（draft-tiles）に乗る
        const tmpCheck = url_ && url_.match(regex);

        // 下書き staging (draft-tiles) 判定。移動元 dir の導出は
        // 共通バリデータ resolveStagingDirFromUrl のみ（プレフィックス判定・包含検証とも同関数系。
        // regex は使わない）。staging プレフィックス一致かつ導出 null は「DB write 前に Error」
        // （表。正規フローで発生せず、利用者への対処も移動元不存在と同一 = 再アップロード）
        const stagingUrlCandidate = isDraftTileUrl(draftTileRoot, url_);
        const stagingDir = stagingUrlCandidate && url_ ? resolveStagingDirFromUrl(draftTileRoot, url_) : null;
        if (stagingUrlCandidate && !stagingDir) {
            return { result: 'Error', errorKey: 'mapedit.staging.missing_tiles' };
        }
        const stagingCheck = stagingDir !== null;

        // IIIF から配信する地図はタイルの実体を持たない ∴ url_ が無い（deriveRuntimeTileUrl が
        // url も tiles/<uid>/0/0 も無いとき undefined を返す）。staging/tmp の移動が起きない
        // ため、取り込みで下書きに置いたサムネイルだけを tmbs の正しい場所へ移す分岐を持つ
        const urlLessDeliveryMap = !url_ && Boolean((mapObject as any).delivery);

        // 新規原本アップロード(tmpCheck/stagingCheck)で未対応拡張子なら、DB write に
        // 一切触れる前に reject する。既存地図の更新(両検査とも false)は従来どおり legacy
        // imageExtension をそのまま使うため、この reject の対象外
        if ((tmpCheck || stagingCheck) && normalizedExt === null) {
            return { result: 'Error', errorKey: 'mapedit.originals.unsupported_extension' };
        }

        // 保存前実在ガード — 移動元が保存開始時点で既に消えている場合、
        // DB に一切触れる前に明示 Error を返す（「DB 行だけコミットされ画像喪失」の根絶。
        // 原本の解決の未対応拡張子 precheck と同型・同位置）
        if (tmpCheck || stagingCheck) {
            const moveSourceFolder = stagingCheck ? stagingDir! : tmpTileFolder;
            if (!(await fs.pathExists(moveSourceFolder))) {
                return { result: 'Error', errorKey: 'mapedit.staging.missing_tiles' };
            }
        }

        // 同一 uid への save/rename/clone/delete/migration を直列化する。
        // queue 対象外は「request.create が truthy ではなく、かつ uid も未指定」の従来型
        // サーバ採番 create 経路のみ(まだ存在しない map identity への書込みで、他 mutation
        // と衝突しうる既存 identity が無いため queue 直列化の対象外としても安全)
        const queueUid = request.create === true ? (request.uid ?? undefined) : (uid ?? undefined);

        const body = async (): Promise<MapSaveResult> => {
            // Read the saved value after entering the per-UID queue so an older concurrent
            // request cannot overwrite attribution added by the preceding save.
            const existingMap = uid ? await SqliteDataService.findMapByRef(uid) : null;
            if (lacksRequiredAttribution(mapObject) && (!existingMap || !lacksRequiredAttribution(existingMap))) {
                return { result: 'Error', errorKey: 'mapmodel.image_copyright' };
            }
            // フォルダの確保
            await fs.ensureDir(tileFolder);
            await fs.ensureDir(originalFolder);
            await fs.ensureDir(thumbFolder);

            // --- DB操作: uid正準のslug/document書込 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり) ---
            // 改名はuid維持のslug付替えになり、tiles/tmbs(uidキー)の移動が不要になる。
            // 複製(copyFromUid)は新uidを採番し、複製元uidのファイルをコピーする
            let savedUid: string;
            let savedRevision: number;
            let copySourceUid: string | null = null;
            let copySourceSlug: string | null = null;
            // clone 分岐で複製元原本を resolveRuntimeOriginal() で解決するために
            // 複製元の DB 上の imageExtension/imageExtention を extHint として保持する
            let copySourceImageExtension: string | undefined;
            let renamedFromSlug: string | null = null;
            try {
                if (request.create === true) {
                    // 新規作成の明示合図: rendererが事前採番したuidを採用し、
                    // unique制約 + 予約promoteで二重作成/他者占有を防ぐ。uid有無ではなくcreateフラグで
                    // 分岐するため、既存update経路の復活防止不変条件(lookup失敗=エラー)を侵さない。
                    // excludeUid=事前採番uid: 自分の予約(帰属=asset_uid)を空き扱いにする
                    if (!(await SqliteDataService.isSlugAvailable(slug, request.uid ?? undefined))) {
                        throw new Error('Exist');
                    }
                    // 複製は create 経路に乗る(事前採番uid=予約帰属)。複製元の
                    // tiles/tmbs/原本コピーは従来 copy 経路と同じ後段ファイル操作を使う
                    if (request.copyFromUid) {
                        const source = await SqliteDataService.findMap(request.copyFromUid);
                        if (source) {
                            copySourceUid = source.uid;
                            copySourceSlug = source.slug;
                            copySourceImageExtension = source.imageExtension || source.imageExtention || undefined;
                            inheritIiifFields(compiled, source);
                        }
                    }
                    const created = await SqliteDataService.createMap(slug, compiled, request.uid ?? undefined);
                    savedUid = created.uid;
                    savedRevision = 1;
                } else if (uid) {
                    const existing = await SqliteDataService.findMap(uid);
                    if (!existing) throw new Error(`Map with uid ${uid} not found`);
                    if (existing.slug !== slug) {
                        // 改名先slugの空きを確認 (グローバル一意: 地図/アプリ/ベースマップ横断)
                        if (!(await SqliteDataService.isSlugAvailable(slug, uid))) {
                            throw new Error('Exist');
                        }
                        renamedFromSlug = existing.slug;
                    } else if (request.renameFromSlug && request.renameFromSlug !== slug &&
                               !(await SqliteDataService.findMapBySlug(request.renameFromSlug))) {
                        // 再試行の救済: 前回の保存がDBコミット後のファイル操作で失敗した場合、
                        // DB上のslugは既に改名済みで existing.slug === slug となり renamedFromSlug が
                        // 立たない。editorが成功(saved)まで保持し続ける明示フィールド renameFromSlug を
                        // 手掛かりに、旧slugが孤児(どの地図にも属さない)であれば原本(originals)改名の
                        // 残作業として引き継ぐ。旧status文字列への埋め込みは全廃した。
                        renamedFromSlug = request.renameFromSlug;
                    }
                    const { revision } = await SqliteDataService.upsertMap(
                        uid, slug, compiled, request.expectedRevision ?? undefined
                    );
                    savedUid = uid;
                    savedRevision = revision;
                } else {
                    // 新規 / 複製 (従来のserver採番経路、後方互換) — 新しくslugを名乗るので空きを確認
                    if (!(await SqliteDataService.isSlugAvailable(slug))) {
                        throw new Error('Exist');
                    }
                    if (request.copyFromUid) {
                        const source = await SqliteDataService.findMap(request.copyFromUid);
                        if (source) {
                            copySourceUid = source.uid;
                            copySourceSlug = source.slug;
                            copySourceImageExtension = source.imageExtension || source.imageExtention || undefined;
                            inheritIiifFields(compiled, source);
                        }
                    }
                    const created = await SqliteDataService.createMap(slug, compiled);
                    savedUid = created.uid;
                    savedRevision = 1;
                }
            } catch (e: any) {
                if (e instanceof RevisionConflictError) {
                    return { error: 'revision-conflict', current: e.current };
                }
                if (e && e.message === 'Exist') return { result: 'Exist' };
                // registerAsset/renameAssetSlug のslug衝突(レース先取り)と slug 予約 promote conflict
                // も duplicate として写像する
                if (e && typeof e.message === 'string' && e.message.startsWith('Slug already in use')) {
                    return { result: 'Exist' };
                }
                if (e?.kind === 'slug-reservation-conflict') return { result: 'Exist' };
                console.error('[MapEditService.save] Error:', e);
                return { result: 'Error' };
            }

            const newTile = path.join(tileFolder, savedUid);
            // legacy(slug キー)の原本パス。renamedFromSlug 分岐専用(原本のライフサイクルの扱いで copySourceUid 分岐は resolveRuntimeOriginal 経由の canonical 複写へ移行し、本変数を参照しなくなった)
            const newOriginal = path.join(originalFolder, `${slug}.${imageExtension}`);
            const newThumbnail = path.join(thumbFolder, `${savedUid}.jpg`);

            // tmpCheck 分岐でタイル本体の移動が成功した場合のみ設定する恒久タイルURL。
            // post-commit Error 経路(405-410行)へは意図的に含めない(YAGNI)
            let newTileUrl: string | undefined;
            // --- ファイル操作 (DBコミット後・ここでの失敗はDBを巻き戻さない) ---
            try {
                if (tmpCheck || stagingCheck) {
                    // 新規原本アップロードは canonical(uid キー)へ書き込む。
                    // normalizedExt は 両検査分岐の直前で null チェック済みのため non-null
                    const canonicalOriginal = path.join(originalFolder, `${savedUid}.${normalizedExt}`);
                    // 移動元は stagingCheck なら共通バリデータで導出済みの
                    // staging dir、後方互換 tmpCheck なら従来の tmp/tiles（移動ロジック自体は不変）
                    const moveSourceFolder = stagingCheck ? stagingDir! : tmpTileFolder;
                    // staging/tmp フォルダからの永続フォルダへの移動 (uidパス)
                    try { await fs.remove(newTile); } catch { /* noop */ }
                    await fs.move(moveSourceFolder, newTile);
                    if (stagingCheck) {
                        // staging 分岐の newTileUrl は regex を使わず
                        // startsWith/slice 方式で構築する（clone 分岐と同方式。
                        // パスに regex メタ文字や $ 特殊置換が含まれる環境での破損を構造的に排除）。
                        // url_ は resolveStagingDirFromUrl 由来のため通常必ずプレフィックスに一致する
                        const stagingUrlPrefix = localFileUrl(stagingDir!) + '/';
                        if (url_ && url_.startsWith(stagingUrlPrefix)) {
                            newTileUrl = localFileUrl(newTile) + '/' + url_.slice(stagingUrlPrefix.length);
                        }
                    } else {
                        // tmp プレフィックス文字列置換方式。url_ は tmpCheck 判定
                        // により regex(^tmpUrl) に必ずマッチすることが保証されているため、
                        // 置換後は元の {z}/{x}/{y}.ext サフィックスがそのまま保持される。
                        // 置換を関数形式にする(設計レビューの指摘): 第2引数が文字列だと
                        // $&/$`/$'/$n が特殊置換パターンとして解釈され、saveFolder パスに $ が
                        // 含まれる場合に恒久URLが破損する(実測確認済み)。関数形式なら戻り値が
                        // そのままリテラルとして挿入されるため、この種の解釈は一切発生しない
                        newTileUrl = url_!.replace(regex, () => localFileUrl(newTile));
                    }
                    const tmpOriginal = path.join(newTile, `original.${normalizedExt}`);
                    try { await fs.remove(canonicalOriginal); } catch { /* noop */ }
                    if (await fs.pathExists(tmpOriginal)) {
                        await fs.move(tmpOriginal, canonicalOriginal);
                    }
                    const tmpThumb = path.join(newTile, 'thumbnail.jpg');
                    try { await fs.remove(newThumbnail); } catch { /* noop */ }
                    if (await fs.pathExists(tmpThumb)) {
                        await fs.move(tmpThumb, newThumbnail);
                    }
                    // タイル出力フォルダの 512px 中間ファイルを tmbs/ 配下の uid 名へ移動する。
                    // 両辺とも派生規約の単一モジュールから導く（拡張子は THUMB_512_EXT が決める）
                    const tmpThumb512 = path.join(newTile, THUMB_512_TMP_BASENAME);
                    const newThumbnail512 = path.join(saveFolder, thumb512PathFor(thumb52PathFor(savedUid, 'jpg'))!);
                    try { await fs.remove(newThumbnail512); } catch { /* noop */ }
                    if (await fs.pathExists(tmpThumb512)) {
                        await fs.move(tmpThumb512, newThumbnail512);
                    }
                    // renamedFromSlug の legacy 原本クリーンアップは削除する。canonical
                    // 書込み先が uid キーになったことで新旧ファイル名の衝突が起こらなくなったため
                    // 不要になった。legacy ファイルは非破壊方針により
                    // 原本の移行と削除が扱うまで放置してよい(旧実装の掃除処理を意図的に削除)
                } else if (copySourceUid) {
                    // 複製: 複製元uidのtiles/tmbsを新キーへコピー
                    const oldTile = path.join(tileFolder, copySourceUid);
                    const oldThumbnail = path.join(thumbFolder, `${copySourceUid}.jpg`);
                    if (await fs.pathExists(oldTile)) {
                        await fs.copy(oldTile, newTile);
                        // 複製元のタイルコピーが実行された場合のみ、レンダラーが保持している
                        // 複製元タイルURL(url_)を複製先タイルURLへ置換した恒久URLを構築する。
                        // 新規原本アップロード(tmpCheck)分岐と同じ「result.url経由でapplySuccessが汎用適用する」
                        // 契約を再利用する(レンダラー側の変更は不要)。
                        // 正規表現ではなく startsWith/slice を使う(tmpCheck分岐の正規表現方式と異なり、
                        // oldTileのパスに正規表現特殊文字(括弧等)が含まれていても安全なため。
                        // 詳細は設計レビューで見つかった $ 特殊シーケンスハザードの
                        // 教訓を踏まえ、置換対象文字列に対する解釈を一切発生させない構築方式を採用する)。
                        // 設計レビューの指摘: 区切り文字(/)を跨がない前方一致は誤検出になり得るため、
                        // プレフィックス直後がパス区切りであることまで判定する(区切り込みで判定)。
                        const oldTileUrlPrefix = localFileUrl(oldTile) + '/';
                        if (url_ && url_.startsWith(oldTileUrlPrefix)) {
                            newTileUrl = localFileUrl(newTile) + '/' + url_.slice(oldTileUrlPrefix.length);
                        }
                    }
                    if (await fs.pathExists(oldThumbnail)) await fs.copy(oldThumbnail, newThumbnail);
                    // 複製元の 512px サムネイルも複製する（複製地図が 512px を持てない問題の修正）
                    const oldThumbnail512 = path.join(saveFolder, thumb512PathFor(thumb52PathFor(copySourceUid, 'jpg'))!);
                    const newThumbnail512 = path.join(saveFolder, thumb512PathFor(thumb52PathFor(savedUid, 'jpg'))!);
                    if (await fs.pathExists(oldThumbnail512)) await fs.copy(oldThumbnail512, newThumbnail512);
                    // 原本は複製元 uid の canonical-first / legacy-fallback 解決結果を
                    // 複製先の canonical 名 (uid キー) へ複写する。旧実装の legacy slug キー複写
                    // (`${copySourceSlug}.${imageExtension}` -> `${slug}.${imageExtension}`) は廃止する
                    // (原本の解決の導入以降の新規保存は canonical 名で書かれるため、複製先も canonical 名に揃える)。
                    // 複製元が解決不能 (ambiguous/missing legacy 等) でも clone の DB 行/tiles/tmbs は
                    // 成功させる (milestone : best-effort、source は非破壊)
                    try {
                        const resolved = await resolveRuntimeOriginal(copySourceUid, copySourceSlug!, copySourceImageExtension);
                        if (resolved) {
                            const canonicalDestOriginal = path.join(originalFolder, `${savedUid}.${resolved.ext}`);
                            await fs.copy(resolved.path, canonicalDestOriginal);
                        } else {
                            console.warn(`[MapEditService.save] clone: source original unresolved for copySourceUid=${copySourceUid} slug=${copySourceSlug}; skipping original copy (tiles/tmbs still copied)`);
                        }
                    } catch (e) {
                        console.warn(`[MapEditService.save] clone: failed to copy resolved original for copySourceUid=${copySourceUid}`, e);
                    }
                } else if (renamedFromSlug && renamedFromSlug !== slug) {
                    // 改名: tiles/tmbsはuidキーのため移動不要。原本(slugキー)のみ改名。
                    // 再試行でも安全なように「移動先が無く移動元がある」場合のみ移動する
                    // (移動先が既にあれば改名は完了済みか新しい原本が置かれている)
                    const oldOriginal = path.join(originalFolder, `${renamedFromSlug}.${imageExtension}`);
                    if (!(await fs.pathExists(newOriginal)) && (await fs.pathExists(oldOriginal))) {
                        await fs.move(oldOriginal, newOriginal);
                    }
                } else if (urlLessDeliveryMap) {
                    // タイルの実体を持たない地図は tiles/<uid> を作らない。取り込みの下書きに
                    // 置いた 52px／512px のサムネイルだけを、既存の地図と同じ tmbs の場所へ移す
                    const draftDir = resolveDraftTileDir(draftTileRoot, savedUid);
                    if (draftDir && (await fs.pathExists(draftDir))) {
                        const draftThumb = path.join(draftDir, 'thumbnail.jpg');
                        try { await fs.remove(newThumbnail); } catch { /* noop */ }
                        if (await fs.pathExists(draftThumb)) {
                            await fs.move(draftThumb, newThumbnail);
                        }
                        const draftThumb512 = path.join(draftDir, THUMB_512_TMP_BASENAME);
                        const newThumbnail512 = path.join(saveFolder, thumb512PathFor(thumb52PathFor(savedUid, 'jpg'))!);
                        try { await fs.remove(newThumbnail512); } catch { /* noop */ }
                        if (await fs.pathExists(draftThumb512)) {
                            await fs.move(draftThumb512, newThumbnail512);
                        }
                        // 中身を移し終えた空の下書きのフォルダだけを片付ける（他のものは残す）
                        try {
                            if ((await fs.readdir(draftDir)).length === 0) await fs.remove(draftDir);
                        } catch { /* noop */ }
                    }
                }
            } catch (e: any) {
                // DBは既にコミット済み: 確定したuid/slug/revisionを返してレンダラ側の
                // 編集状態を補正し、再試行が偽のrevision-conflictや'Exist'にならないようにする
                console.error('[MapEditService.save] post-commit file operation failed:', e);
                return { result: 'Error', uid: savedUid, slug, revision: savedRevision };
            }
            return newTileUrl
                ? { result: 'Success', uid: savedUid, slug, revision: savedRevision, url: newTileUrl }
                : { result: 'Success', uid: savedUid, slug, revision: savedRevision };
        };

        return queueUid ? MapMutationQueue.run(queueUid, 'map-save', body) : body();
    }
}

export default new MapEditService();
