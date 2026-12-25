import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'fs-extra';
import type { FeatureCollection } from 'geojson';
// #105: getFilePath は app://local を返すようになった。実体読取は app://local / file:// 双方を復号する
import { appUrlToLocalPath } from '../utils/appScheme';
import { listIconSets } from '../../src/utils/iconRefs';
import {
  assertArchiveStructure,
  assertSafeArchiveEntries,
  assertPoiPayloadLimits,
  assertSafePoiPackageEntries,
  entryNameKey,
  findPoiDocumentEntry,
  isPoiPayloadEntry,
  POI_PACKAGE_MAX_IMAGE_BYTES,
  rewritePoiMediaReferences,
  type PoiPackageEntryInfo,
} from '../../src/utils/poiPackage';
import { resolveImportSlug } from './importSlugResolver';
import SettingsService from './SettingsService';
import imageAssetService from './ImageAssetService';
import { resolveAssetRefsForExport, resolvePoiFeatureCollection, type IconFile } from './poiReferenceResolver';
import { createPackageImageNames } from '../../src/utils/poiExportFileName';
import { writeZipStreaming, type ZipSourceEntry } from '../utils/zipWriter';
import { POI_ZIP_IMPORT_MAX_BYTES } from '../utils/zipImportGuard';
import { openZipArchive, type ZipArchive } from '../utils/zipArchive';

export type PoiExportInspection = {
  kind: 'geojson' | 'zip';
  slug: string;
  fc: FeatureCollection;
  files: IconFile[];
  warnings: string[];
};

// 補償に到達できなかった残留物。**kind で対象を区別する** —
// asset は「DB は消えたがバイト実体が live path に残る」という部分的な残留があり得るが
// (retainedPath)、poi_sources 行は DB のみのため残留の形が異なる。1つの型に混ぜると
// retainedPath が asset にしか意味を持たない曖昧なフィールドになる。
//
// 地図 ZIP import の補償対象は4つある
// （配置済みファイル → map 行 → poi_sources → asset）。以前の補償は POI 単体パッケージだけを
// 見ていたため asset / poiSource の2枝しか持たず、地図 ZIP 経路で足りていなかった。
// 残り2枝が無いと、タイル数百 MB の残留や孤児 map 行が
// **「完全に巻き戻した」として申告される**（= residue 無しの { err }）。「補償は成功したことにできない」に反する。
// union への追加は後方互換（既存の消費者はログ出力のみ）。
export type CompensationResidue =
  | { kind: 'asset'; assetUid: string; retainedPath?: string; dbError?: string }
  | { kind: 'poiSource'; poiSourceUid: string; slug?: string; dbError?: string }
  /** 配置済みの tile・サムネイル等が消せずに live path に残った */
  | { kind: 'file'; path: string; error: string }
  /** 新規作成した map 行が消せずに DB に残った（slug registry も解放されない） */
  | { kind: 'mapRow'; mapUid: string; dbError: string };

/** 補償を最後まで試み、到達できなかったものを列挙して返す。**空配列 = 完全補償**。 */
export type PoiZipImportCleanup = () => Promise<CompensationResidue[]>;

export interface PoiZipImport {
  fc: FeatureCollection;
  createdAssetUids: string[];
  cleanup: PoiZipImportCleanup;
}

function safeSlug(value: unknown): string {
  // 大小は保つ: pois/<slug>.geojson は1件だけでぶつかる相手がいない。小文字に揃えると
  // 保存ダイアログの既定のファイル名（<slug>.zip）まで変わってしまう
  return String(value ?? 'poi').replace(/[^A-Za-z0-9_-]+/g, '-') || 'poi';
}

/**
 * 開いた ZIP の中央ディレクトリを、安全検証・容量検査の入力形へ変換する共通処理。
 *
 * 地図 ZIP 側（DataUploadService）・アプリ ZIP 側（AppImportService）も同じ変換を要するが、そこで組み直すと
 * 重複名の判定が二重実装になる。判定を1本に保つためここを唯一の変換点とする（恒久指示「同一扱い処理は共通実装へ徹底」）。
 * symlink の判定は ZipArchive が中央ディレクトリの属性から出す（isSymlink）。
 *
 * 同じ名前の entry が 2 つ以上ある ZIP は `Duplicate <kindLabel> entry` で拒む。名前は ZIP に書かれたまま（大小・正規化の
 * 違いは assertSafeArchiveEntries の entryNameKey が畳んで拒む）。中央ディレクトリと展開が別の内容を指す曖昧さを残さないため、
 * 展開の前に必ずここを通る。
 */
export function zipEntryInfos(archive: ZipArchive, kindLabel = 'POI package'): PoiPackageEntryInfo[] {
  const names = new Set<string>();
  for (const entry of archive.entries) {
    if (names.has(entry.name)) throw new Error(`Duplicate ${kindLabel} entry`);
    names.add(entry.name);
  }
  return archive.entries.map((entry) => ({
    name: entry.name,
    size: entry.size,
    compressedSize: entry.compressedSize,
    method: entry.method,
    isSymlink: entry.isSymlink,
  }));
}

// includeImages: false は画像のファイルを入れない。参照（アセットの UUID・アイコンセット・html の
// maplat-asset:<UID>）は値のまま残す（データを黙って消さない。同じ環境へ読み戻せば表示が戻る）
export async function inspectPoiExport(
  fc: FeatureCollection,
  options: { includeImages: boolean } = { includeImages: true },
): Promise<PoiExportInspection> {
  const slug = safeSlug((fc as FeatureCollection & { id?: string | number }).id);
  if (!options.includeImages) {
    return { kind: 'geojson', slug, fc, files: [], warnings: [] };
  }
  // アプリ・地図の書き出しと同じ 2 段: アイコンと image の参照 → html 本文の maplat-asset:<UID>
  // 2 段で imgs/<slug>.<ext> の名前予約を共有する（同じ asset は同じ名前、大小だけ違う slug は連番で分かれる）
  const names = createPackageImageNames();
  const resolved = await resolvePoiFeatureCollection(fc, names);
  const files = new Map(resolved.files.map((file) => [file.dest, file]));
  const assetResolved = await resolveAssetRefsForExport(resolved.fc, files, names);
  const warnings = [...resolved.warnings];
  for (const warning of assetResolved.warnings) {
    if (!warnings.includes(warning)) warnings.push(warning);
  }
  return {
    kind: files.size > 0 ? 'zip' : 'geojson',
    slug,
    fc: assetResolved.entry as FeatureCollection,
    files: [...files.values()],
    warnings,
  };
}

export async function writePoiExport(inspection: PoiExportInspection, filePath: string): Promise<void> {
  const tempFolder = SettingsService.get('tmpFolder') as string;
  await fs.ensureDir(tempFolder);
  const tempPath = path.join(
    tempFolder,
    `poi-export-${crypto.randomUUID()}.${inspection.kind === 'zip' ? 'zip' : 'geojson'}`,
  );
  // 第1エントリはメモリ上の GeoJSON のため一時ファイルへ
  // staging してから writeZipStreaming へ渡す（writeZipStreaming は localPath を disk から読む）。
  const geoJsonStagePath = path.join(tempFolder, `poi-export-${crypto.randomUUID()}.geojson`);
  try {
    if (inspection.kind === 'geojson') {
      await fs.writeFile(tempPath, JSON.stringify(inspection.fc, null, 2), 'utf8');
    } else {
      await fs.writeFile(geoJsonStagePath, JSON.stringify(inspection.fc, null, 2), 'utf8');
      const entries: ZipSourceEntry[] = [
        { entryName: `pois/${inspection.slug}.geojson`, localPath: geoJsonStagePath },
        ...inspection.files.map((file) => ({ entryName: file.dest, localPath: file.src })),
      ];
      for (const file of inspection.files) {
        if (!(await fs.pathExists(file.src))) throw new Error(`Package file not found: ${file.dest}`);
      }
      await writeZipStreaming(tempPath, entries);
    }
    await fs.move(tempPath, filePath, { overwrite: true });
  } finally {
    await fs.remove(tempPath).catch(() => undefined);
    await fs.remove(geoJsonStagePath).catch(() => undefined);
  }
}

async function sameStoredBytes(slug: string, bytes: Buffer): Promise<string | null> {
  const existing = await imageAssetService.get(slug);
  if (!existing) return null;
  const fileUrl = await imageAssetService.getFilePath(existing.uid);
  if (!fileUrl) return null;
  try {
    // #105: getFilePath は app://local を返す。旧 file:// 互換も残す
    const localPath = appUrlToLocalPath(fileUrl)
      ?? (fileUrl.startsWith('file://') ? fileURLToPath(fileUrl) : null);
    if (localPath === null) return null;
    const stored = await fs.readFile(localPath);
    return stored.equals(bytes) ? existing.uid : null;
  } catch {
    return null;
  }
}

// POI ZIP 同梱画像を asset 登録するときの slug 採番。
// **共有 API resolveImportSlug が正本**（経路5）。以前はここに独自ループがあり、
//   - 候補列が base-2（正本の base-2 と偶然一致していた）
//   - **上限が無く、候補が尽きると無限ループする**（例外も進捗も出ず import が固まる）
//   - 長さ切詰が無く SLUG_MAX 超過を作り得た
// という状態だった。資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まりで slug は種別を跨いで一意 ∴ 採番規則を分けてはならない。
//
// 戻り値が string | null になる点が旧実装との差である。枯渇（null）は **新しい失敗契約を
// 作らず**、呼び出し側の既存 throw 経路へ載せる（補償と residue は従来どおり働く）。
async function availableAssetSlug(base: string): Promise<string> {
  const slug = await resolveImportSlug(base);
  if (!slug) throw new Error(`No available slug for packaged image: ${base}`);
  return slug;
}

/**
 * 地図 ZIP から、**map JSON が参照した managed POI 文書だけ**を editor 正本形へ読む。
 *
 * 地図 ZIP は複数の `pois/*.geojson` を持ち得るため、POI 単体パッケージ用の
 * `importPoiZip`（1件制約つき）では読めない。かといって読み取り・正本化・asset 登録を
 * 二重実装すると変換正本が2つになる。∴ **多対応の本 API を下に置き、
 * `importPoiZip` をその上に再実装する**。
 *
 * - 入力は ZIP のパスと **dest の集合**。ZIP 全体を舐めない（読み取り対象は呼び出し側が決める）
 * - `imgs/` の解決と asset cache は **全 document で1つ**を共有する。
 *   複数 document が同じ `imgs/x.png` を参照しても asset は1件に畳まれる
 * - `cleanup` も全体で1つ（asset 単位の補償であり document 単位ではない）
 * - **`poi_sources` は作らない。** 本 API の責務は正本化した FC を返すところまでであり、
 *   source 行の作成は PoiSourceService の責務である（責務を混ぜない）
 */
export interface ManagedPoiDocumentsImport {
  /** dest（"pois/<name>.geojson"）→ editor 正本形へ正本化済みの FeatureCollection */
  documents: Map<string, FeatureCollection>;
  /** 今回新規作成した asset UID。**全 document 横断で1本**（重複バイトは1つに畳む） */
  createdAssetUids: string[];
  /** 全 document 分をまとめた補償 */
  cleanup: PoiZipImportCleanup;
  /** 未対応形式・解決不能参照などの警告（呼び出し側が集約する） */
  warnings: string[];
}

/** 今回作成した asset を逆順に補償し、到達できなかったものを返す。途中で止めない。 */
function makeAssetCleanup(createdAssetUids: readonly string[]): PoiZipImportCleanup {
  return async () => {
    const residue: CompensationResidue[] = [];
    for (const uid of [...createdAssetUids].reverse()) {
      try {
        const result = await imageAssetService.delete(uid);
        if (result.bytes === 'retained') {
          residue.push({ kind: 'asset', assetUid: uid, retainedPath: result.retainedPath });
        }
      } catch (e) {
        // DB 削除自体が失敗した場合。行が残るため補償未到達である
        residue.push({ kind: 'asset', assetUid: uid, dbError: e instanceof Error ? e.message : String(e) });
      }
    }
    return residue;
  };
}

/**
 * ZIP から、参照された dest の POI 文書と、それが参照する画像を読み、asset へ登録する。
 * source が path のときは自分で開いて閉じる。開いた ZipArchive のときは、その archive を使い、閉じるのは呼び出し側。
 */
export async function importManagedPoiDocuments(
  source: string | ZipArchive,
  dests: readonly string[],
  options: { applyTotalLimit?: boolean } = {},
): Promise<ManagedPoiDocumentsImport> {
  if (typeof source !== 'string') return importManagedPoiDocumentsFrom(source, dests, options);
  // 大きさと末尾の記録の検査は openZipArchive が先に行う（件数を細工した ZIP でメモリが尽きない）
  const archive = await openZipArchive(source, 'POI package');
  try {
    return await importManagedPoiDocumentsFrom(archive, dests, options);
  } finally {
    await archive.close();
  }
}

async function importManagedPoiDocumentsFrom(
  zip: ZipArchive,
  dests: readonly string[],
  options: { applyTotalLimit?: boolean },
): Promise<ManagedPoiDocumentsImport> {
  const archiveBytes = zip.size;
  const infos = zipEntryInfos(zip);

  assertArchiveStructure(infos, archiveBytes, 'POI package');
  // (a) 安全検証は **絞り込み前に ZIP 全体へ**。API 自衛であり冪等
  //     （地図 ZIP の主たる検証点は DataUploadService.extractZip の展開前である）。
  assertSafeArchiveEntries(infos);
  // (b) 容量・件数上限は **POI payload にのみ**。地図 ZIP のタイルは既存形式どおり無制限。
  //     合計の上限の当否（applyTotalLimit）は**呼び出し側の関心事**:
  //     - POI 単体パッケージ（importPoiZip）は true（既定）。payload 外 entry も勘定に入れる
  //     - 地図 ZIP（DataUploadService.restoreManagedPois）は false。地図 ZIP 全体は
  //       MAP_ARCHIVE_LIMITS で守られており、POI の中身の合計だけを止めた実績では
  //       **書き出した本人が取り込めない地図**ができた（poiPackage.ts の定数の注釈を参照）。
  //       1 枚あたり 20 MiB と 512 件の上限はどちらの経路でも残す
  assertPoiPayloadLimits(infos.filter((info) => isPoiPayloadEntry(info.name)), {
    applyTotalLimit: options.applyTotalLimit,
  });

  const entries = zip.entries.filter((entry) => !entry.isDirectory);
  // 参照と entry 名の突合も重複検査（entryNameKey）と同じ鍵で畳む（畳み方を揃える）。
  // 古い ZIP の大小違いの参照も同じ entry へ着地する。entry 名の重複検査は assertSafeArchiveEntries が済んでいる
  const byName = new Map(entries.map((entry) => [entryNameKey(entry.name), entry]));

  const createdAssetUids: string[] = [];
  // 全 document で共有する解決キャッシュ。同じ imgs/x.png を複数 document が参照しても
  // asset は1つに畳まれる
  const resolvedPaths = new Map<string, string>();
  const warnings: string[] = [];
  const tempFolder = SettingsService.get('tmpFolder') as string;
  await fs.ensureDir(tempFolder);

  const cleanup = makeAssetCleanup(createdAssetUids);

  const resolveMediaOnce = async (value: string): Promise<string> => {
    const cached = resolvedPaths.get(value);
    if (cached) return cached;

    const iconMatch = /^imgs\/icons\/([^/]+)\/([^/.]+)\.[^/]+$/.exec(value);
    if (iconMatch) {
      const [, setId, iconId] = iconMatch;
      const set = listIconSets().find((entry) => entry.setId === setId);
      if (!set || !set.iconIds.includes(iconId)) {
        throw new Error(`Unknown packaged icon: ${value}`);
      }
      const ref = `${setId}:${iconId}`;
      resolvedPaths.set(value, ref);
      return ref;
    }

    const assetMatch = /^imgs\/([^/]+)\.([A-Za-z0-9]+)$/.exec(value);
    if (!assetMatch) return value;
    const entry = byName.get(entryNameKey(value));
    if (!entry) throw new Error(`Packaged image is missing: ${value}`);
    // 読むのは POI payload（pois/・imgs/）だけで、1 枚の上限は上の assertPoiPayloadLimits が検査済み。読む側も同じ上限を持つ
    const bytes = await zip.readBuffer(entry, POI_PACKAGE_MAX_IMAGE_BYTES);
    const [, baseSlug, ext] = assetMatch;
    const reusedUid = await sameStoredBytes(baseSlug, bytes);
    if (reusedUid) {
      resolvedPaths.set(value, reusedUid);
      return reusedUid;
    }

    const slug = await availableAssetSlug(baseSlug);
    const tempPath = path.join(tempFolder, `poi-import-${crypto.randomUUID()}.${ext.toLowerCase()}`);
    try {
      await fs.writeFile(tempPath, bytes);
      const result = await imageAssetService.add({ slug, title: { ja: slug }, sourcePath: tempPath });
      if (!('result' in result) || result.result !== 'Success') {
        if ('uid' in result && result.uid) createdAssetUids.push(result.uid);
        // 一時ファイルのパスは利用者に見せず、ZIP の中の名前で言い換える
        const reason =
          'result' in result && result.result === 'Error'
            ? (result.message || result.code).split(tempPath).join(value)
            : 'Image asset registration failed';
        throw new Error(reason);
      }
      createdAssetUids.push(result.uid);
      resolvedPaths.set(value, result.uid);
      return result.uid;
    } finally {
      await fs.remove(tempPath).catch(() => undefined);
    }
  };

  // 「空き slug を探してから登録する」手続きはアトミックではない（slugSequence が予約を持たないのは
  // 設計どおり）。rewritePoiMediaReferences は features を並列に解決するため、このままでは2画像が
  // 同じ採番候補（base-2）を掴み、片方が 'Exist' になって取り込み全体が失敗する。
  // 1 回の取り込みの中では登録を直列化して自己競合を起こさない（取り込み同士の競合は今までどおり
  // 'Exist' → 失敗になる）。
  let mediaQueue: Promise<unknown> = Promise.resolve();
  const resolveMedia = (value: string): Promise<string> => {
    const run = mediaQueue.then(() => resolveMediaOnce(value));
    mediaQueue = run.then(() => undefined, () => undefined);
    return run;
  };

  // html 本文の imgs 参照を asset の正本記法へ戻す。
  //
  // 搬出側 (poiReferenceResolver.resolveAssetRefsForExport) は features[].properties.html の
  // `maplat-asset:<UID>` を `imgs/<slug>.<ext>` へ置換して同梱する。その逆変換が無いと
  // **ZIP 相対参照が DB へそのまま入り**、再搬出で前の ZIP のパスが漏れ出す。
  //
  // resolveMedia と分ける理由: icon の正本は裸の asset UID だが、html 本文の正本は
  // `maplat-asset:<UID>` である。同じ resolver を使うと html に裸 UID が書かれ、
  // viewer からも editor からも画像として解決できない文字列になる。
  const resolveHtmlAssetRef = async (imgsPath: string): Promise<string | null> => {
    // html は **利用者が書く自由記述**である。ZIP に無い imgs/... は我々が書いた参照ではない
    // ∴ Error にせず原文のまま残す。pois/*.geojson や icon の欠損を Error にする契約
    // とはここが違う — 搬出側は html へ書いた imgs/... を必ず同梱するため、
    // 「我々が書いた参照」は常に byName に居る
    if (!byName.has(entryNameKey(imgsPath))) return null;
    const resolved = await resolveMedia(imgsPath);
    // icon set 参照 (`setId:iconId`) や未解決の原文はそのまま残す — asset ではない
    return resolved === imgsPath || resolved.includes(':') ? null : resolved;
  };

  const documents = new Map<string, FeatureCollection>();
  try {
    for (const dest of dests) {
      // 重複参照（複数 entry が同じ dest を指す）は1回だけ正本化する
      if (documents.has(dest)) continue;
      const entry = byName.get(entryNameKey(dest));
      // 参照されているのに ZIP に無い → Error。黙って落とすと POI が欠けた地図が生まれる
      if (!entry) throw new Error(`Packaged POI document is missing: ${dest}`);

      // 展開の例外（CRC 不正・zlib の破損）は JSON の誤りと別物である。
      // try の外で読み、例外の原形のまま呼び出し側の classifyZipReadError へ届かせる
      // （try の中に置くと「GeoJSON is not valid JSON」に化けて、壊れた ZIP と判定できない）
      const documentBytes = await zip.readBuffer(entry, POI_PACKAGE_MAX_IMAGE_BYTES);
      let fc: FeatureCollection;
      try {
        fc = JSON.parse(documentBytes.toString('utf8')) as FeatureCollection;
      } catch {
        throw new Error('POI package GeoJSON is not valid JSON');
      }
      documents.set(dest, await rewritePoiMediaReferences(
        fc, resolveMedia, resolveHtmlAssetRef) as FeatureCollection);
    }
    return { documents, createdAssetUids, cleanup, warnings };
  } catch (error) {
    // 途中失敗の補償。**残留は握り潰さずログへ出す**（補償は成功したことにできない）。
    // 本 API は throw で失敗を伝えるため戻り値に residue を載せられない。地図 ZIP 経路では
    // 呼び出し側（DataUploadService）が自前の cleanup で residue を集約する。
    const residue = await cleanup();
    if (residue.length > 0) {
      console.warn('[PoiPackageService] 補償に到達できなかった残留物があります (importManagedPoiDocuments):', residue);
    }
    throw error;
  }
}

export async function importPoiZip(filePath: string): Promise<PoiZipImport> {
  // POI 単体のパッケージは、展開後の合計の上限（POI_PACKAGE_MAX_EXPANDED_BYTES = 1 GiB、assertSafePoiPackageEntries）が
  // あるので、ZIP の大きさの上限は従来のまま 2 GiB（POI_ZIP_IMPORT_MAX_BYTES）。地図 ZIP の上限（20 GiB）は使わない。
  // 末尾の記録（件数・中央ディレクトリの大きさ）も開く前に見る（openZipArchive）。
  const zip = await openZipArchive(filePath, 'POI package', { maxBytes: POI_ZIP_IMPORT_MAX_BYTES });
  try {
    // POI 単体パッケージは **全 entry が payload** であるため、上限も全 entry へ掛ける。
    // 委譲先の importManagedPoiDocuments は (b) を pois/+imgs/ へ絞るため、委譲だけに任せると
    // **payload 外 entry（巨大 README・512 超の docs/ 等）による zip-bomb 検知が消える**。
    // ∴ 委譲の前に合成関数を全 entry へ直接呼ぶ。
    const infos = zipEntryInfos(zip);
    assertArchiveStructure(infos, zip.size, 'POI package');
    assertSafePoiPackageEntries(infos);

    const entries = zip.entries.filter((entry) => !entry.isDirectory);
    // 1件制約は POI 単体パッケージの入力検証として維持する（地図 ZIP の都合で緩めない）
    const poiEntryName = findPoiDocumentEntry(entries.map((entry) => entry.name));

    // 合計の上限も掛ける（true を明示）。上の assertSafePoiPackageEntries と同じ方針であり、
    // 委譲先の既定に任せても同じ結果になるが、**どちらの経路の呼び出しか**を呼び口で読めるようにする
    const imported = await importManagedPoiDocuments(zip, [poiEntryName], { applyTotalLimit: true });
    return {
      fc: imported.documents.get(poiEntryName)!,
      createdAssetUids: imported.createdAssetUids,
      cleanup: imported.cleanup,
    };
  } finally {
    await zip.close();
  }
}
