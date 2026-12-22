import type { ThumbnailInheritance, ThumbnailWrite, ThumbnailWriteResult } from '../../src/types/thumbnailWrite';
import { dialogDefaultPath, rememberDialogPath } from '../utils/dialogFolders';
import fs from 'fs-extra';
import { constants } from 'node:fs';
import path from 'path';
import { dialog, type BrowserWindow } from 'electron';
import { Jimp } from 'jimp';
import SettingsService from './SettingsService';
import { resourceAssetFileUrl, resourceRoots, isUnderFolder } from '../utils/resourceAssets';
// #105: saveFolder 配下の表示用 URL は file:// から app://local へ移行する
import { localFileUrl, resolveLocalReal } from '../utils/appScheme';
// 512px パスの派生規約は単一関数へ集約する（マイルストーン）。
// electron/ から src/utils/ を import する前例は多数実在する（mapDownloadZip.ts / AppPreviewService.ts ほか）。
import { isBundledThumbnailPath, thumb512PathFor, thumb52PathFor } from '../../src/utils/thumbnailPaths';
// 符号化は宛先の拡張子だけで決まる唯一の実装へ委譲する（規則 C）。
// 52px 経路も同じ関数を通るが、拡張子が変わらないため挙動は不変である。
// 確定待ち（data URL）経路は encodeImageByExt / imageDataUrlByExt が同じ分岐を通る。
import { writeImageByExt, imageDataUrlByExt, imageMimeOfExt, readImageMeta, validateImageDataUrl } from '../utils/thumbnail512Codec';
// 画像の内部名の命名規則（UUID）は assetImageRefs が唯一の定義
import { lowerExtOf, newIconSourceRel, newSplashName } from './assetImageRefs';
// editor-splash-svg (#462): スプラッシュだけ SVG も選べる（他の経路は Jimp で読む ∴ 従来の集合）
import { IMAGE_FILTERS, PWA_ICON_IMAGE_FILTERS, SPLASH_IMAGE_FILTERS, type ImageFilter } from '../utils/imagePickFilters';
// 同: SVG は Jimp でデコードできないので、中身が SVG として正しいかを別に確かめる
import { checkSvgBytes, isSvgExt, svgIntrinsicSizeFromBytes } from '../utils/svgSource';
// SVG のアイコン元画像には、退避用の 512x512 PNG を同じ uuid で描く
import { renderImagePng } from '../utils/pwaChromiumRenderer';
import { PWA_DEFAULT_BACKGROUND } from '../utils/pwaAssets';
import { PREVIEW_MAX_BYTES } from '../utils/pickedPreviewSource';
import { resolveAppSchemeRoots } from './localRoots';
import { readTile } from './localTileRead';

type UploadResult = {
  err?: string;
  path?: string;     // saveFolder相対パス（アプリ設定に記録する値）
  splash?: string;   // スプラッシュのみ: ファイル名
  fileUrl?: string;  // UIプレビュー用file:// URL
};

class AppAssetService {
  private get saveFolder(): string {
    return SettingsService.get('saveFolder') as string;
  }

  private toFileUrl(absPath: string): string {
    // #105: file:// から app://local へ移行（webSecurity:true の下で renderer が読める形）
    return localFileUrl(absPath);
  }

  // filters を省略した経路（PWA アイコン・地図サムネイル等）は従来の集合のまま
  private async pickImage(win: BrowserWindow, filters: ImageFilter[] = IMAGE_FILTERS): Promise<string | null> {
    const ret = await dialog.showOpenDialog(win, {
      defaultPath: dialogDefaultPath('image'),
      properties: ['openFile'],
      filters,
    });
    if (ret.canceled || ret.filePaths.length === 0) return null;
    rememberDialogPath('image', ret.filePaths[0], 'file');
    return ret.filePaths[0];
  }

  // サムネイル書き込みの唯一のルーチン。長辺 px へ縮小して saveFolder 相対パスへ書く。
  // 書き込み先の相対パスは thumb52PathFor / thumb512PathFor からのみ導き、ここでは組み立てない。
  private async writeThumbnail(
    image: { clone: () => any },
    px: number,
    relPath: string,
  ): Promise<{ path: string; fileUrl: string }> {
    const dest = path.join(this.saveFolder, relPath);
    await fs.ensureDir(path.dirname(dest));
    const resized = image.clone();
    resizeToLongSide(resized, px);
    await writeImageByExt(resized, dest);
    return { path: relPath, fileUrl: this.toFileUrl(dest) };
  }

  // 非ビルトインTMSのサムネイルのアップロード: アセットの UUID 名への移行でメソッドを IPC ごと撤去した。
  // （この行は smoke が writeThumbnail の切り出しの終端に使う。行頭の文言を変えないこと）
  // src からの呼び出しが 0 件で、名前（mapID）を呼び出し元が決められる口だけが残っていたため
  // （画像の内部名は UUID／uid に統一する）。置換は pickMapThumbnailPair（描画）と
  // writeMapThumbnailPair（保存時の確定）が担う。

  // Maplat地図サムネイルの置換（リソース管理）は issue #83 の方針で**確定待ち（下書き）編集**になった。
  // 置換のこの段階では画像を選んで描画（長辺 512px / 52px へ縮小し、宛先拡張子の形式で符号化）まで
  // 行い、data URL で返すだけである。**ファイルへは書かない**（書くのは保存時の writeMapThumbnailPair）。
  //
  // 拡張子非依存へ一般化し、地図（.jpg 規約）とベースマップ（実 thumbnail の拡張子）で共有する。
  // `ext` は省略時 'jpg'（地図側の既定）。
  //
  // 【返値】
  //   target52   : 保存時の 52px 書き込み先（saveFolder 相対。thumb52PathFor(sanitizeId(key), ext)）
  //   dataUrl52  : kind='52'、または kind='512' かつ derive52 のときだけ
  //   dataUrl512 : kind='512'、または複製元の 512px を引き継ぐとき
  //   err        : 'Canceled' / 'InvalidImage' / 'InvalidPath'
  // ∴ 52px の実体を用意しない呼び出し（kind='512' かつ derive52=false）で dataUrl52 は無い。
  //    呼び出し元が 52px を得るのに 512px 側で代用してはならない（規則 U）。
  async pickMapThumbnailPair(
    win: BrowserWindow,
    mapUid: string,
    kind: '512' | '52',
    derive52: boolean,
    ext: string = 'jpg',
    inherit512?: ThumbnailInheritance,
  ): Promise<{ target52?: string; dataUrl52?: string; dataUrl512?: string; err?: string }> {
    const file = await this.pickImage(win);
    if (!file) return { err: 'Canceled' };
    let image;
    try {
      image = await Jimp.read(file);
    } catch {
      return { err: 'InvalidImage' };
    }
    const rel52 = thumb52PathFor(sanitizeId(mapUid), ext);
    const rel512 = thumb512PathFor(rel52);
    // key が空・拡張子が不正で派生規約の定義域から外れる場合（呼び出し元のガード漏れ）
    if (!rel512) return { err: 'InvalidPath' };
    const result: { target52?: string; dataUrl52?: string; dataUrl512?: string; err?: string } = {
      target52: rel52,
    };
    if (kind === '512') {
      result.dataUrl512 = await imageDataUrlByExt(resizeClone(image, 512), rel512);
      // 「52px も作成する」チェック時: 512px 元画像から 52px を流用生成
      if (derive52) result.dataUrl52 = await imageDataUrlByExt(resizeClone(image, ICON_LONG_SIDE), rel52);
    } else {
      result.dataUrl52 = await imageDataUrlByExt(resizeClone(image, ICON_LONG_SIDE), rel52);
      // 置換時点の実体を履歴とプレビューで共有する。既存の自分の 512px は優先するが、
      // undo で欠損に戻った段では、ディスクに残っている次の段の画像を使わない。
      if (inherit512 && (inherit512.missingTarget52 === rel52 || !this.fileUrlFor(rel512))) {
        result.dataUrl512 = await this.readInheritedThumbnail512(inherit512.from52);
      }
    }
    return result;
  }

  private async readInheritedThumbnail512(from52: string): Promise<string | undefined> {
    if (typeof from52 !== 'string' || !/^tmbs\/[^/\\]+\.[A-Za-z0-9]+$/.test(from52)) return;
    const rel = thumb512PathFor(from52);
    if (!rel) return;
    const folder = this.saveFolder;
    const source = await resolveLocalReal(path.join(folder, rel), [folder]);
    if (!source.ok) return;
    const stat = await fs.stat(source.realPath);
    if (!stat.isFile() || stat.size > PREVIEW_MAX_BYTES || !await readImageMeta(source.realPath)) return;
    const bytes = await fs.readFile(source.realPath);
    return `data:${imageMimeOfExt(rel)};base64,${bytes.toString('base64')}`;
  }

  // サムネイル置換の確定（保存時）。pickMapThumbnailPair が用意した data URL を
  // `target52` / `thumb512PathFor(target52)` へ書き出す。書き換える前の実体（data URL）を
  // 返す（履歴の埋め戻しに使う。ファイルが無かった側・書かなかった側は返さない）。
  //
  // issue #192: `copy512From` は 52px 単独置換のときだけ使う。書き込み先が他者の uid 名から
  // 自分の uid 名へ切り替わった直後（ベースマップの複製直後）は、自分の 512px がまだ無い。
  // 52px だけ書くと、置換後の thumbnail（自分の uid 名）から導く 512px が実体を失う。
  // ∴ 元の 52px パスを受け取り、その 512px が実在して自分の 512px が無いときだけ**複製**する
  // （元ファイルは読むだけで書き換えない。既存の自分の 512px は上書きしない）。
  async writeMapThumbnailPair(
    args: ThumbnailWrite,
    saveDocument?: () => Promise<boolean>,
  ): Promise<ThumbnailWriteResult> {
    const { target52, dataUrl52, dataUrl512, copy512From, delete52, delete512 } = args;
    // renderer から渡る相対パスを fs へ直接渡さない（入れ子・絶対パス・`..` を拒否）
    // `\` も区切りとして拒否する（Windows では `..\..\x.png` の形で保存フォルダの外を指せるため）
    const relPattern = /^tmbs\/[^/\\]+\.[A-Za-z0-9]+$/;
    if (!relPattern.test(target52)) return { err: 'InvalidPath' };
    const rel512 = thumb512PathFor(target52);
    if (!rel512) return { err: 'InvalidPath' };
    if ((dataUrl52 && delete52) || (dataUrl512 && delete512)) return { err: 'InvalidImage' };
    const bytes52 = dataUrl52 ? await validateImageDataUrl(dataUrl52, target52) : null;
    const bytes512 = dataUrl512 ? await validateImageDataUrl(dataUrl512, rel512) : null;
    if (dataUrl52 && !bytes52) return { err: 'InvalidImage' };
    if (dataUrl512 && !bytes512) return { err: 'InvalidImage' };
    const folder = this.saveFolder;
    const stage = (rel: string, bytes: Buffer | null) => {
      const dest = path.join(folder, rel);
      const prefix = `${dest}.thumbnail-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      return {
        rel, dest, bytes, temp: `${prefix}.tmp`, backup: `${prefix}.bak`,
        backedUp: false, installed: false, replaced: undefined as string | undefined,
      };
    };
    // 削除も同じ手順で退避する。退避した実体は redo と DB 保存失敗時の復元に使う。
    const large = bytes512 || delete512 ? stage(rel512, bytes512) : null;
    const small = bytes52 || delete52 ? stage(target52, bytes52) : null;
    const staged = [large, small].filter(item => item !== null);
    let committed = false;
    try {
      for (const item of staged) {
        if (!item.bytes) continue;
        await fs.ensureDir(path.dirname(item.dest));
        await fs.writeFile(item.temp, item.bytes, { flag: 'wx' });
      }
      for (const item of staged) {
        if (!(await fs.pathExists(item.dest))) continue;
        await fs.rename(item.dest, item.backup);
        item.backedUp = true;
        const bytes = await fs.readFile(item.backup);
        item.replaced = `data:${imageMimeOfExt(item.rel)};base64,${bytes.toString('base64')}`;
      }
      for (const item of staged) {
        if (!item.bytes) continue;
        await fs.rename(item.temp, item.dest);
        item.installed = true;
      }
      // 競合・重複などで文書を保存できなければ、finally で置換前に戻してから応答する。
      if (saveDocument && !await saveDocument()) return { err: 'SaveRejected' };
      committed = true;
    } catch (cause) {
      console.error('[AppAssetService] failed to write thumbnail pair', cause);
      return { err: 'WriteFailed' };
    } finally {
      for (const item of staged.reverse()) {
        if (committed) {
          if (item.backedUp) await fs.remove(item.backup).catch((cause) => {
            console.warn('[AppAssetService] failed to remove thumbnail backup', item.backup, cause);
          });
          continue;
        }
        // 一時ファイル作成中・退避前の失敗では、まだ触っていない原本を消さない。
        try {
          if (item.backedUp) await fs.rename(item.backup, item.dest);
          else if (item.installed) await fs.remove(item.dest);
        } catch (cause) {
          console.error('[AppAssetService] failed to restore thumbnail', cause);
        }
        if (item.bytes && !item.installed) await fs.remove(item.temp).catch(() => undefined);
      }
    }
    const copied512From = copy512From && bytes52 && !large && await this.copyThumbnail512IfMissing(copy512From, target52)
      ? copy512From : undefined;
    return {
      path: target52, path512: rel512,
      ...(copied512From ? { copied512From, missing512: true } : {}),
      ...(small ? { replaced52: small.replaced, missing52: !small.backedUp } : {}),
      ...(large ? { replaced512: large.replaced, missing512: !large.backedUp } : {}),
    };
  }

  /**
   * issue #192: 52px 単独置換で 512px の対を保つための複製。
   * `fromRel52` の 512px（`thumb512PathFor`）が実在し、`toRel52` の 512px が無いときだけ複製する。
   * 元ファイルは読むだけで、削除・移動・書き換えを一切しない。失敗しても置換自体は成立させる。
   */
  private async copyThumbnail512IfMissing(fromRel52: string, toRel52: string): Promise<boolean> {
    // renderer から渡る相対パスを fs へ直接渡さない（入れ子・絶対パス・`..` を拒否）
    // `\` も区切りとして拒否する（Windows では `..\..\x.png` の形で保存フォルダの外を指せるため）
    const relPattern = /^tmbs\/[^/\\]+\.[A-Za-z0-9]+$/;
    if (!relPattern.test(fromRel52) || !relPattern.test(toRel52)) return false;
    const fromRel512 = thumb512PathFor(fromRel52);
    const toRel512 = thumb512PathFor(toRel52);
    if (!fromRel512 || !toRel512) return false;
    const from = path.join(this.saveFolder, fromRel512);
    const to = path.join(this.saveFolder, toRel512);
    const tmbsDir = path.join(this.saveFolder, 'tmbs');
    if (!isUnderFolder(from, tmbsDir) || !isUnderFolder(to, tmbsDir)) return false;
    try {
      if (!(await fs.pathExists(from)) || (await fs.pathExists(to))) return false;
      await fs.ensureDir(path.dirname(to));
      // 存在確認の直後にほかの書き込みがあっても、それを今回の複製として履歴に載せない。
      await fs.copyFile(from, to, constants.COPYFILE_EXCL);
      return true;
    } catch (e: any) {
      // 52px は置換済みで参照も自分の uid 名へ移る。512px の引き継ぎだけが失敗したことを黙らせない
      console.warn(`[AppAssetService] 512px の引き継ぎに失敗: ${fromRel512} -> ${toRel512} (${e?.message ?? e})`);
      return false;
    }
  }

  // スプラッシュ画像: サイズ自由。img/ へ複製する。
  // 内部名は `{uuid}.{ext}`。元のファイル名を使うと、同じ名前の画像を
  // 別のアプリへ入れたときに先のアプリの画像を上書きしていた（日本語名は sanitize で `__.png` 等へ潰れて衝突した）。
  // ext は元画像の拡張子を小文字にしたもの。形に合わなければ png に変換して書く。
  //
  // editor-splash-svg (#462): SVG も受け付ける。Jimp は SVG を読めないので、SVG のときは
  // 「XML として読める・ルートが <svg>・大きさ（width/height か viewBox）がある」を確かめ、
  // 通ったものを拡張子のまま（=`{uuid}.svg`）img/ へ複製する。壊れていれば今と同じ InvalidImage。
  async uploadSplash(win: BrowserWindow): Promise<UploadResult> {
    const file = await this.pickImage(win, SPLASH_IMAGE_FILTERS);
    if (!file) return { err: 'Canceled' };
    const ext = lowerExtOf(path.basename(file));
    let image;
    if (isSvgExt(ext)) {
      let bytes: Buffer;
      try {
        // 巨大な SVG を main で丸ごと読まない（保存前の表示と同じ 20 MB を上限にする）
        if ((await fs.stat(file)).size > PREVIEW_MAX_BYTES) return { err: 'InvalidImage' };
        bytes = await fs.readFile(file);
      } catch {
        return { err: 'InvalidImage' };
      }
      if (!checkSvgBytes(bytes).ok) return { err: 'InvalidImage' };
    } else {
      try {
        image = await Jimp.read(file);
      } catch {
        return { err: 'InvalidImage' };
      }
    }
    const fileName = newSplashName(ext ?? 'png');
    const dest = path.join(this.saveFolder, 'img', fileName);
    await fs.ensureDir(path.dirname(dest));
    if (ext) {
      // overwrite: false — UUID 名なので衝突しないが、万一あっても既存の画像を上書きしない
      await fs.copy(file, dest, { overwrite: false, errorOnExist: true });
    } else {
      // 拡張子の形（assetImageRefs.ts の ASSET_EXT_FORMS）に合わない名前は png へ変換して書く。この経路は必ず Jimp を通っている
      await image!.write(dest as `${string}.${string}`);
    }
    return { splash: fileName, fileUrl: this.toFileUrl(dest) };
  }

  // PWAアイコン元画像: 512x512以上の正方形 → 512x512 PNG
  // 書き込み先は `pwa/{uuid}.png`。旧 `pwa/{appID}_icon.png` は
  // 同じ appID の別アプリ（取込・複製）の画像を上書きしていた。引数 appID は使わなくなったが、
  // IPC（appassets:upload-pwa-icon）と preload の形を変えないため残す。
  //
  // SVG も受け付ける（人間の指示）。SVG はスプラッシュと同じ検査
  // （`checkSvgBytes`・上限 20MB）に通し、正方形かどうかは `viewBox`（無ければ width/height）で
  // 判定する（大きさの下限 512 は raster だけに課す）。保存は `pwa/{uuid}.svg` にそのまま複製し、
  // **退避用に同じ uuid の `pwa/{uuid}.png`（512x512）も描く**（描けない場合も SVG の登録は成立させる）。
  async uploadPwaIcon(win: BrowserWindow, _appID: string): Promise<UploadResult> {
    const file = await this.pickImage(win, PWA_ICON_IMAGE_FILTERS);
    if (!file) return { err: 'Canceled' };
    const ext = lowerExtOf(path.basename(file));
    if (isSvgExt(ext)) return this.saveSvgPwaIcon(file);
    let image;
    try {
      image = await Jimp.read(file);
    } catch {
      return { err: 'InvalidImage' };
    }
    if (image.width !== image.height) return { err: 'NotSquare' };
    if (image.width < 512) return { err: 'TooSmall' };
    const relPath = newIconSourceRel('png');
    const dest = path.join(this.saveFolder, relPath);
    await fs.ensureDir(path.dirname(dest));
    if (image.width !== 512) image.resize({ w: 512, h: 512 });
    await image.write(dest as `${string}.${string}`);
    return {
      path: relPath,
      fileUrl: this.toFileUrl(dest),
    };
  }

  /** SVG の PWA アイコン元画像を `pwa/{uuid}.svg` へ複製し、退避用の同名 PNG を描く */
  private async saveSvgPwaIcon(file: string): Promise<UploadResult> {
    let bytes: Buffer;
    try {
      // スプラッシュと同じ上限（保存前の表示＝20 MB）で、main が巨大な SVG を丸ごと読まない
      if ((await fs.stat(file)).size > PREVIEW_MAX_BYTES) return { err: 'InvalidImage' };
      bytes = await fs.readFile(file);
    } catch {
      return { err: 'InvalidImage' };
    }
    if (!checkSvgBytes(bytes).ok) return { err: 'InvalidImage' };
    const size = svgIntrinsicSizeFromBytes(bytes);
    if (!size) return { err: 'InvalidImage' };
    // SVG は拡縮しても劣化しないので縦横比は問わない。描画は長い辺に合わせて縦横中央に contain する
    // （書き出しの PWA 画像・下の退避用 PNG とも。余白は背景色）。正方形の要求は raster だけに残す
    const relPath = newIconSourceRel('svg');
    const dest = path.join(this.saveFolder, relPath);
    await fs.ensureDir(path.dirname(dest));
    // UUID 名なので衝突しないが、万一あっても既存の画像を上書きしない
    await fs.copy(file, dest, { overwrite: false, errorOnExist: true });
    // 退避用の PNG（同じ uuid）。jimp の退避経路が iconSource の隣の png を拾う
    try {
      await renderImagePng({
        sourcePath: dest,
        outputPath: dest.replace(/\.svg$/i, '.png'),
        width: 512,
        height: 512,
        background: PWA_DEFAULT_BACKGROUND,
      });
    } catch (e) {
      // 描けなくても SVG の登録は成立させる（書き出しの退避は同梱のデフォルトへ落ちる）
      console.error('[AppAssetService] PWA icon PNG backup failed', e);
    }
    return { path: relPath, fileUrl: this.toFileUrl(dest) };
  }

  // ユーザー定義ベースマップのアイコン自動生成:
  // 存在範囲(coverageLngLats)の矩形をそのまま切り出し、長辺52pxに縮小して保存する
  // (アイコンは長辺52pxの長方形規約。正方形への引き伸ばしはしない)。
  // タイルURLテンプレートと範囲の両方が設定済みの場合のみ有効
  async generateTmsThumbnail(
    mapID: string,
    tms: { url?: string; minZoom?: number; maxZoom?: number },
    coverageLngLats: [number, number][]
  ): Promise<UploadResult> {
    const template = String(tms?.url || '').trim();
    if (!/\{z\}/.test(template) || !/\{x\}/.test(template) || !(/\{y\}/.test(template) || /\{-y\}/.test(template))) {
      return { err: 'InvalidUrl' };
    }
    if (!Array.isArray(coverageLngLats) || coverageLngLats.length === 0) return { err: 'NoCoverage' };

    // 存在範囲のメルカトルbbox
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const point of coverageLngLats) {
      if (!Array.isArray(point) || typeof point[0] !== 'number' || typeof point[1] !== 'number') continue;
      const [x, y] = lngLatToMerc(point[0], point[1]);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const side = Math.max(maxX - minX, maxY - minY);
    if (!Number.isFinite(side) || side <= 0) return { err: 'NoCoverage' };
    const square = { minX, maxX, minY, maxY };

    // 長辺が約256pxになるズームを選ぶ(52pxへの縮小に十分な解像度、タイル数は高々3x3程度)
    const worldSize = MERC_MAX * 2;
    let zoom = Math.round(Math.log2(worldSize / side));
    const minZoom = Number.isFinite(tms.minZoom) ? Number(tms.minZoom) : 0;
    const maxZoom = Number.isFinite(tms.maxZoom) ? Number(tms.maxZoom) : 18;
    zoom = Math.max(0, Math.min(20, Math.max(minZoom, Math.min(maxZoom, zoom))));

    // 対象タイル範囲(タイル数の上限を超える場合はズームを下げて抑制)
    const tileRange = (z: number) => {
      const n = 2 ** z;
      const clampTile = (v: number) => Math.max(0, Math.min(n - 1, v));
      return {
        n,
        x0: clampTile(Math.floor(((square.minX + MERC_MAX) / worldSize) * n)),
        x1: clampTile(Math.floor(((square.maxX + MERC_MAX) / worldSize) * n)),
        y0: clampTile(Math.floor(((MERC_MAX - square.maxY) / worldSize) * n)),
        y1: clampTile(Math.floor(((MERC_MAX - square.minY) / worldSize) * n)),
      };
    };
    let range = tileRange(zoom);
    const tilesInRange = () => (range.x1 - range.x0 + 1) * (range.y1 - range.y0 + 1);
    // タイル数が多すぎる場合はズームを下げる。ただしタイルが存在しないminZoom未満へは
    // 下げない(下げても403/404で1枚も取れず、必ずNoTilesになるだけのため)
    const zoomFloor = Math.max(0, Math.min(zoom, minZoom));
    while (zoom > zoomFloor && tilesInRange() > 64) {
      zoom--;
      range = tileRange(zoom);
    }
    // minZoomの制約で下げられない場合はそのまま取得する(市街地規模×z15で数十枚程度)。
    // 誤って広大な範囲×高minZoomを組んだ場合の暴走だけ止める
    if (tilesInRange() > 400) {
      console.warn(`[generateTmsThumbnail] too many tiles (${tilesInRange()}) at z${zoom} for ${mapID}`);
      return { err: 'TooManyTiles' };
    }

    // タイル取得({-y}はTMS方式の南起点Y)。欠損タイルは白背景のまま残す
    const fetches: Promise<{ tx: number; ty: number; buffer: Buffer } | null>[] = [];
    const failures: string[] = [];
    for (let tx = range.x0; tx <= range.x1; tx++) {
      for (let ty = range.y0; ty <= range.y1; ty++) {
        const url = template
          .replace('{z}', String(zoom))
          .replace('{x}', String(tx))
          .replace('{y}', String(ty))
          .replace('{-y}', String(range.n - 1 - ty));
        fetches.push(
          readTile(url, { localRoots: () => [...resolveAppSchemeRoots().localRoots, ...resourceRoots] })
            .then((buffer) => ({ tx, ty, buffer }))
            .catch((e) => {
              failures.push(`${e?.message || e?.name || 'fetch error'} ${url}`);
              return null;
            })
        );
      }
    }
    const tiles = (await Promise.all(fetches)).filter((tile): tile is { tx: number; ty: number; buffer: Buffer } => tile != null);
    if (tiles.length === 0) {
      // 原因調査用: 失敗理由(ステータス/例外)の代表例をDevToolsコンソールへ転送する
      console.warn(
        `[generateTmsThumbnail] no tiles fetched for ${mapID} at z${zoom} (${failures.length} failures). ` +
          `samples: ${failures.slice(0, 3).join(' | ')}`
      );
      return { err: 'NoTiles' };
    }

    const canvas = new Jimp({
      width: (range.x1 - range.x0 + 1) * 256,
      height: (range.y1 - range.y0 + 1) * 256,
      color: 0xffffffff,
    });
    for (const tile of tiles) {
      let image;
      try {
        image = await Jimp.read(tile.buffer);
      } catch {
        continue;
      }
      if (image.width !== 256 || image.height !== 256) image.resize({ w: 256, h: 256 });
      canvas.composite(image, (tile.tx - range.x0) * 256, (tile.ty - range.y0) * 256);
    }

    // 存在範囲の矩形をキャンバスのピクセル座標へ変換して切り出し → 長辺52pxへ縮小
    const pixelsPerMeter = (range.n * 256) / worldSize;
    const cropX = Math.round((square.minX + MERC_MAX) * pixelsPerMeter - range.x0 * 256);
    const cropY = Math.round((MERC_MAX - square.maxY) * pixelsPerMeter - range.y0 * 256);
    const cropW = Math.round((square.maxX - square.minX) * pixelsPerMeter);
    const cropH = Math.round((square.maxY - square.minY) * pixelsPerMeter);
    const safeX = Math.max(0, Math.min(canvas.width - 1, cropX));
    const safeY = Math.max(0, Math.min(canvas.height - 1, cropY));
    const safeW = Math.max(1, Math.min(cropW, canvas.width - safeX));
    const safeH = Math.max(1, Math.min(cropH, canvas.height - safeY));
    canvas.crop({ x: safeX, y: safeY, w: safeW, h: safeH });

    // crop 済みの中間画像から 512px と 52px を同時生成する（stitch を共有）
    // 512px 側のパスは thumb512PathFor が導く（出力パスは現行と同一。が機械確認する）
    // Maplat地図のサムネイル(tmbs/{mapID}.jpg)と同じ規約のパスに置く。
    // このためベースマップのIDはMaplat地図とID空間を共有し一意である必要がある
    const relPath = thumb52PathFor(sanitizeId(mapID), 'png');
    const relPath512 = thumb512PathFor(relPath);
    if (!relPath512) return { err: 'InvalidPath' };
    // 512px 側を先に書く（writeThumbnail が clone するため元 canvas は非破壊）
    await this.writeThumbnail(canvas, 512, relPath512);
    const written = await this.writeThumbnail(canvas, ICON_LONG_SIDE, relPath);
    return { path: written.path, fileUrl: written.fileUrl };
  }

  // saveFolder相対パス → file:// URL（存在しない場合はnull）
  // ビルトインベースマップのアイコンはアプリ同梱リソースから解決する。
  // 判定を isBundledThumbnailPath へ委ね、52px だけでなくその 512px も同じ分岐へ通す
  // （通さないと saveFolder 分岐へ落ちて必ず null になり 512px プレビューが空になる）。
  // 封じ込めは resolveResourceAsset 側の relPath.includes('..') 拒否が担い、境界は既存と同一である。
  fileUrlFor(relPath: string): string | null {
    if (typeof relPath !== 'string' || !relPath.trim()) return null;
    if (isBundledThumbnailPath(relPath)) {
      return resourceAssetFileUrl(relPath);
    }
    const baseFolder = path.resolve(this.saveFolder);
    const resolved = path.resolve(path.join(baseFolder, relPath));
    // sec-3 : 旧実装は startsWith(baseFolder) だったが末尾 path.sep が無く、兄弟ディレクトリ
    // ({saveFolder}-x) が prefix 一致で通過していた。isUnderFolder で厳密化（sec-2 と同型）。
    if (!isUnderFolder(resolved, this.saveFolder)) return null;
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
    return this.toFileUrl(resolved);
  }
}

const MERC_MAX = 20037508.342789244;

// アイコン規約: 長辺52pxの長方形(縦横比保持)。正方形への引き伸ばしはしない
const ICON_LONG_SIDE = 52;

// 長辺 px への縮小を一般化（52px / 512px 共通）
function resizeToLongSide(image: { width: number; height: number; resize: (size: { w: number; h: number }) => unknown }, px: number): void {
  const longSide = Math.max(image.width, image.height);
  if (longSide === px) return;
  const scale = px / longSide;
  image.resize({
    w: Math.max(1, Math.round(image.width * scale)),
    h: Math.max(1, Math.round(image.height * scale)),
  });
}

// 元画像を壊さず、長辺 px へ縮小したクローンを作る（確定待ちの描画が使う）
function resizeClone(image: { clone: () => any }, px: number): any {
  const resized = image.clone();
  resizeToLongSide(resized, px);
  return resized;
}

function lngLatToMerc(lng: number, lat: number): [number, number] {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const x = (lng * MERC_MAX) / 180;
  const y = (Math.log(Math.tan(((90 + clampedLat) * Math.PI) / 360)) / Math.PI) * MERC_MAX;
  return [x, y];
}

function sanitizeId(value: string): string {
  return String(value || '').replace(/[^\w-]/g, '_');
}

export default new AppAssetService();
