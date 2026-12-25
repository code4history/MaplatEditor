import { BrowserWindow } from 'electron';
import fs from 'fs-extra';
import path from 'path';
import { writeZipStreaming } from './zipWriter';
// @ts-ignore
import recursiveFs from 'recursive-fs';
import SettingsService from '../services/SettingsService';
import * as storeHandler from './store_handler';
import { compactIiifCopiedMetadata, compactMapLangFields } from '../../src/utils/langResource';
// 読み込み元（uid キー）と ZIP 内の出力名（slug 名）の双方を派生規約の単一モジュールから導く
import { thumb512PathFor, thumb52PathFor } from '../../src/utils/thumbnailPaths';
import { ProgressReporter } from './ProgressReporter';
// IIIF のまま配る地図（地図データに delivery を持つ地図）はタイルを同梱しない。
// アプリの書き出しと同じ判定を使う
import { hasIiifDelivery, withoutManualTileUrl } from './iiifDelivery';
import {
  createPoiExternalizationContext,
  externalizeMapDocumentPois,
  writePoiDocuments,
  type IconFile,
  type PoiDocument,
} from '../services/poiReferenceResolver';
import { resolveRuntimeOriginal } from '../services/MapOriginalImageService';
import {
  DEFAULT_MAP_EXPORT_OPTIONS,
  EXPORT_MANIFEST_NAME,
  buildExportManifest,
  isDefaultMapExportContents,
  type MapExportOptions,
} from '../../src/utils/exportOptions';

// download 用の交換形 map JSON を組み立てる。histMap2Store + 言語畳み込みの後、
// pois 内の {poiUid} 参照を resolvePoisArray で export 形 FC へ解決する
// (AppExportService/AppPreviewService と同じ viewer 互換の扱いに統一)。
// icon 参照文法も同時に imgs/... へ解決され 、実体コピー要求 files を返す
// (呼び出し側が ZIP の imgs/... へ同梱する)。
// mapedit:download / mapedit:download-saved の戻り値は 'Success'|'Canceled'|'Error' の文字列契約を保つため、
// warnings はここでは返すのみに留め、呼び出し側で console.warn するか判断させる
// (mapedit.ts:65-82 からそのまま移設。ロジック変更なし)
export async function composeDownloadMapJson(
  mapObject: any, tins: any[]
): Promise<{ compiled: any; warnings: string[]; files: IconFile[]; documents: PoiDocument[] }> {
  // 言語の畳み込みに加え、IIIF の書誌の写し (iiif.copiedMetadata) も交換形へ畳む
  // (アプリの書き出しと同じ関数。写し直しの比較に言語が要る copiedValues は畳まない)
  // IIIF のまま配る地図は、手で入れたタイルの URL を出さない（アプリの書き出しと同じ関数）
  const compiled = withoutManualTileUrl(compactIiifCopiedMetadata(
    compactMapLangFields(await storeHandler.histMap2Store(mapObject, tins)),
  ));
  // 交換形にはv2の内部メタデータ(uid/slug/revision)を含めない (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)
  delete (compiled as any).uid;
  delete (compiled as any).slug;
  delete (compiled as any).revision;
  // タイルを作ったときの三角網の印は Editor 専用。配る地図 JSON には出さない
  delete (compiled as any).wmtsHash;
  let warnings: string[] = [];
  let files: IconFile[] = [];
  let documents: PoiDocument[] = [];

  // POI の読み出しを **app 搬出と同じ readAppDocumentPois へ寄せる**。
  //
  // 従来はここが `Array.isArray((compiled as any).pois)` の生判定だった。∴ 単独形
  // (レイヤ1つを配列に包まず直接置く形) の地図では if 節に入らず、pois が
  // **未処理のまま素通り**していた。「pois が undefined になる」のではなく
  // 「解決されないまま配布 ZIP へ出る」のが正確な壊れ方である:
  //   (1) 登録参照 {poiUid} が editor 内部形のまま残り viewer に解決できない
  //       ∴ 利用者から見て POI が失われる
  //   (2) icon / maplat-asset: の実体が manifest へ集まらず ZIP に同梱されない
  //
  // 上書きレイヤの対応は同じ欠陥を **app 側でだけ** 是正した (AppExportService の該当コメントが
  // 「map 側だけ生判定だったため単独形の地図で POI が丸ごと落ちていた・実データ3件が該当」
  // と記録している)。その是正が地図 ZIP 側に及んでいなかったのを本タスクで揃える
  // (恒久指示「同一扱い処理は共通実装へ徹底」)。
  // 解決を resolvePoisArray (インライン FC 化) から共通 API へ移す。
  // externalizeMapDocumentPois は **アプリ搬出と共有する唯一の実装**であり、
  // 読み出し (readAppDocumentPois) と外部化 (externalizePoisArray) を1本に束ねる。
  // ctx の寿命は **搬出1回＝地図1枚**である (app 搬出は app + 全 map で1つを共有する。
  // 出力プロファイルの差であって契約の差ではない)。
  const ctx = createPoiExternalizationContext();
  const { result } = await externalizeMapDocumentPois(compiled as { pois?: unknown }, ctx);
  if (result) {
    warnings = result.warnings;
    files = result.files;
    documents = result.documents;
  }
  return { compiled, warnings, files, documents };
}

// mapedit.ts:171-227 (旧 mapedit:download ハンドラ本体) から compose 呼び出し以降を統合。
// compose を内部で呼ぶため mapObject/tins を受け取る。
// tmpFolder/saveFolder/tileFolder/thumbFolder の解決は SettingsService を使用する (既存と同一)
export async function buildAndWriteMapZip(
  win: BrowserWindow,
  mapObject: any,
  tins: any[],
  slug: string,
  fileKey: string,
  targetFilePath: string,
  // #113: 書き出す中身。省略時は既定（現行と同じ: タイルと JSON。原画像なし）
  options: MapExportOptions = DEFAULT_MAP_EXPORT_OPTIONS,
): Promise<void> {
  const tmpFolder = SettingsService.get('tmpFolder') as string;
  const saveFolder = SettingsService.get('saveFolder') as string;
  const tileFolder = path.join(saveFolder, 'tiles');
  const thumbFolder = path.join(saveFolder, 'tmbs');

  // histMap2Store で store 形式に変換してから JSON 保存。
  // エクスポート(交換形)ではデフォルト言語のみの言語別フィールドを
  // プレーン文字列に畳み込む (多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まり)。pois 内の {poiUid} 参照は export 形 FC へ
  // 解決する (viewer 互換)。renderer には warnings を表示する経路が未配線のため
  // console.warn で可視化するに留める (品質レビューでの判断)
  const { compiled, warnings, files, documents } = await composeDownloadMapJson(mapObject, tins);
  if (warnings.length > 0) {
    console.warn('[mapDownloadZip] POI reference warnings:', warnings);
  }
  const tmpFile = path.join(tmpFolder, `${slug}.json`);
  await fs.ensureDir(tmpFolder);
  await fs.writeFile(tmpFile, JSON.stringify(compiled));

  // 外部化した POI 実体 (pois/<name>.geojson) を一時領域へ書き出す。
  // map JSON の pois が指す dest と 1:1 で対応する ∴ ここを書かないと
  // **参照だけがあって実体が無い ZIP** になる。
  //
  // 書き出しは **アプリ搬出と共有する writePoiDocuments** が担う。
  // 従来ここで JSON.stringify (minify) していたためアプリ ZIP の pretty と食い違い、
  // 同じ dest の同じ実体が経路によって別物になっていた (2026-08-03 人間指摘)。
  // 境界検査 (dest が pois/ の外へ出ていないか) も共有側にしか無かった。
  // 一時ディレクトリを出力ルートに見立てて渡し、その下の pois/ へ書かせる
  const poiStageDir = path.join(tmpFolder, `${slug}-poi-stage`);
  await fs.remove(poiStageDir).catch(() => undefined);
  const poiTmpFiles = await writePoiDocuments(poiStageDir, documents);

  // （#113）: 区分ごとに積む。
  //   json      = maps/{slug}.json・pois/*.geojson・imgs/…
  //   tiles     = tmbs/{slug}.jpg・512px・tiles/{slug}/…
  //   originals = originals/{slug}.{ext}
  // 既定のときの積む順は従来と同じ（maps → tmbs → 512px → pois → imgs → tiles）に保つ。
  const jsonTargets: [string, string, string][] = [[tmpFile, 'maps', `${slug}.json`]];
  const tileTargets: [string, string, string][] = [
    [path.join(thumbFolder, `${fileKey}.jpg`), 'tmbs', `${slug}.jpg`],
  ];

  // 512px サムネイル ((G) で app 搬出には入っていたが地図 ZIP には無かった)。
  // 読み込みは uid キー、ZIP 内は slug 名 (資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり)。
  // **旧 ZIP 互換のため実体が無い場合は黙って省略する** — targets は下の addLocalFile が
  // fs.existsSync で存在確認するため、ここへ積むだけで不在時は自動的にスキップされる
  // (通常サムネイル・タイルと同じ扱い)。
  const src512 = thumb512PathFor(thumb52PathFor(fileKey, 'jpg'))!;
  const out512 = thumb512PathFor(thumb52PathFor(slug, 'jpg'))!;
  tileTargets.push([path.join(saveFolder, src512), path.posix.dirname(out512), path.posix.basename(out512)]);

  // 外部化した POI 実体を pois/<name>.geojson として同梱する
  for (let i = 0; i < documents.length; i++) {
    jsonTargets.push([poiTmpFiles[i], 'pois', path.posix.basename(documents[i].dest)]);
  }

  // 解決済み POI icon の実体: zip ルート相対 imgs/... へ同梱
  // (viewer は icon をページ URL 基準で解決するため、index.html と同階層に置かれる想定の配置)
  for (const file of files) {
    const destSegments = file.dest.split('/');
    const zipName = destSegments.pop()!;
    jsonTargets.push([file.src, destSegments.join('/'), zipName]);
  }

  // タイルファイルを再帰的に収集(読み込みはtiles/{uid}、zip内はtiles/{slug})
  // IIIF のまま配る地図は画像を配信元から読むので、タイルの実体を同梱しない
  // (サムネイルは下の tileTargets で今のまま積む)
  const iiifDelivery = hasIiifDelivery(compiled);
  const tileFileTargets: [string, string, string][] = [];
  const tileRoot = path.join(tileFolder, fileKey);
  if (!iiifDelivery) {
    try {
      const { files: tileFiles } = await recursiveFs.read(tileRoot);
      for (const file of tileFiles) {
        const localPath = path.resolve(file);
        const zipName = path.basename(localPath);
        const relDir = path.relative(tileRoot, path.dirname(localPath));
        const zipPath = ['tiles', slug, ...relDir.split(path.sep).filter(Boolean)].join('/');
        tileFileTargets.push([localPath, zipPath, zipName]);
      }
    } catch (_e) { /* タイルなし */ }
  }

  // 原画像（選んだときだけ）。内部は uid キー、ZIP 内は slug 名（資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まり）。実体が無ければ黙って省く
  const originalTargets: [string, string, string][] = [];
  if (options.originals) {
    const original = await resolveRuntimeOriginal(
      fileKey, slug, mapObject?.imageExtension ?? mapObject?.imageExtention,
    );
    if (original && fs.existsSync(original.path)) {
      originalTargets.push([original.path, 'originals', `${slug}.${original.ext}`]);
    }
  }

  // ZIP に追加するファイルリスト: [localPath, zipDir, zipName]
  const targets: [string, string, string][] = [];
  if (options.json) targets.push(jsonTargets[0]);
  if (options.tiles) targets.push(...tileTargets);
  if (options.json) targets.push(...jsonTargets.slice(1));
  if (options.tiles) targets.push(...tileFileTargets);
  targets.push(...originalTargets);

  // 目録: **実際に積んだ**区分を書く。tiles は tiles/{slug}/… が 1 件以上あり、
  // かつ tmbs/{slug}.jpg が実在するときだけ true（申し送り）。
  // contents が既定と同じなら目録を入れない ∴ 既定の書き出し物は現行とバイト単位で同じ中身になる
  const exists = (target: [string, string, string]) => fs.existsSync(target[0]);
  const contents: MapExportOptions = {
    tiles: options.tiles && !iiifDelivery && tileFileTargets.some(exists) && exists(tileTargets[0]),
    json: options.json && exists(jsonTargets[0]),
    originals: originalTargets.length > 0,
  };
  let manifestFile: string | null = null;
  if (!isDefaultMapExportContents(contents)) {
    manifestFile = path.join(tmpFolder, `${slug}-${EXPORT_MANIFEST_NAME}`);
    await fs.writeFile(manifestFile, buildExportManifest(contents));
    targets.push([manifestFile, '', EXPORT_MANIFEST_NAME]);
  }

  // 全メモリ方式の zip 書き出しを writeZipStreaming へ寄せる。
  // targets（[localPath, zipDir, zipName]）を、実在ファイルだけ ZipSourceEntry へ写像する
  // （fs.existsSync スキップは従来と同じ）。エントリ名は [zipDir, zipName] を '/' で繋ぐ
  // （AppExportService の前例と同一規則。zipDir が空のときは zipName のみ）。
  const entries = targets
    .filter(([localPath]) => fs.existsSync(localPath))
    .map(([localPath, zipDir, zipName]) => ({
      entryName: [zipDir, zipName].filter((segment) => segment !== '').join('/'),
      localPath,
    }));

  const reporter = new ProgressReporter(
    'mapedit:taskProgress',
    entries.length,
    'mapdownload.adding_zip',
    'mapdownload.creating_zip'
  );
  reporter.setWindow(win);
  reporter.update(0);

  const zipFilePath = path.join(tmpFolder, `${slug}.zip`);
  // staging パスは slug 由来の決定的パス。'wx' 化後は
  // 残留ファイルがあると EEXIST で地図 DL が失敗し得るため、書き出し前に非存在を保証する
  // （poiStageDir の先行削除と同じ既存慣行。成功時は fs.move が staging を移動して消える）。
  await fs.remove(zipFilePath).catch(() => undefined);
  // 進捗は「実際に書いたファイル数」で送る（分母は絞り込み後件数）。
  await writeZipStreaming(zipFilePath, entries, {
    onEntry: (i) => reporter.update(i + 1),
  });

  await fs.remove(tmpFile);
  if (manifestFile) await fs.remove(manifestFile).catch(() => undefined);
  // 外部化 POI の一時領域も後始末する
  await fs.remove(poiStageDir).catch(() => undefined);
  try {
    await fs.move(zipFilePath, targetFilePath, { overwrite: true });
  } catch (error) {
    // 保存先へ置けなかった（書けない場所・空き不足・使用中）。作業用の置き場に完成した ZIP を残さない
    await fs.remove(zipFilePath).catch(() => undefined);
    throw error;
  }
}
