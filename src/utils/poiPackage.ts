export const POI_PACKAGE_MAX_ENTRIES = 512;
// POI payload の**合計**の上限。**POI 単体パッケージだけ**に掛ける
// （地図 ZIP 経路は assertPoiPayloadLimits の applyTotalLimit: false で外す。理由は下の
// assertPoiPayloadLimits の注釈）。
//
// 1 GiB という値の根拠（2026-11-20 実測）:
// - この上限は **展開後（圧縮前）** の宣言サイズの合計に掛かる。
// - 実例（人間が書き出した地図 zip 20th_mapcontest_gp の POI の 1 つ）: pois/20th_mapcontest_gp_quiz.geojson は
//   2,335 バイト、それが参照する hioki_quiz*.png（9 件）は展開後の合計 78,201,777 バイト
//   （1 枚 1,929〜16,849,559 バイト）。画像は PNG のため zip にしてもほとんど縮まず、
//   単体パッケージとして書き出した zip も約 78 MB になる。
//   POI 1 件の書き出しだけで、旧値 100 MiB の 8 割近くに達する。
// - POI 画像は 1 枚あたり 20 MiB（POI_PACKAGE_MAX_IMAGE_BYTES）までしか入れられないため、
//   正当な書き出し物は「枚数 × 20 MiB」の範囲に収まる。
// - 件数上限 512 × 1 枚上限 20 MiB の理論最大 約 10 GiB までは届かないが、
//   zip-bomb 対策の主たる検査は assertArchiveStructure（宣言が書かれる量の上限）と
//   ZIP 全体の MAP_ARCHIVE_LIMITS 側にあり、ここは**通常の書き出し物が確実に通る線**を
//   引くための上限である。
export const POI_PACKAGE_MAX_EXPANDED_BYTES = 1024 * 1024 * 1024;
export const POI_PACKAGE_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
// POI の文書（pois/*.geojson）1 件の上限。画像（20 MiB）とは別に持つ。文書は JSON.parse でメモリに載るので上限が要る。
// 256 MiB の根拠: リモートの POI ソースの登録の上限が 50 MiB（PoiSourceService の REMOTE_MAX_BYTES）で、手元のファイルの登録には
// 上限が無く、Editor が書き出せる文書はそれより大きくなりうる。V8 の文字列の上限（約 512 MiB）の半分を取り、
// 書き出せるものはすべて読み戻せ、解析で文字列の上限に届かないようにする。
export const POI_PACKAGE_MAX_DOCUMENT_BYTES = 256 * 1024 * 1024;

export interface PoiPackageEntryInfo {
  name: string;
  size: number;
  compressedSize: number;
  /** 0 が STORED、8 が DEFLATED */
  method: number;
  isSymlink?: boolean;
}

// 旧 assertSafePoiPackageEntries は**性質の異なる2種類の検査**を1つのループに
// 混ぜていた。地図 ZIP はタイルを再帰的・無制限に同梱する既存形式のため（mapDownloadZip.ts）、
// 後者（容量・件数上限）を地図 ZIP 全体へ適用すると**正当な地図が import できなくなる**。
// ∴ 2つに割り、既存関数は両者の合成として残す（挙動・メッセージとも無変更）。
//
//   (a) assertSafeArchiveEntries  — ZIP 種別に依らず全 entry へ適用する安全検証
//   (b) assertPoiPayloadLimits    — POI payload の容量・件数上限
//
// **(b) は「渡された entry 集合」に対して働き、絞り込みは行わない。**
// 絞り込みを (b) の内側に置くと、POI 単体パッケージ経路で payload 外 entry
// （巨大な README 等）が勘定から外れ、zip-bomb 検知が弱体化する。一方 (b) を
// 地図 ZIP 全体へ掛けると正当な地図を拒否する。∴ **どの集合へ掛けるかは呼び出し側の
// 関心事**とし、判定述語だけを isPoiPayloadEntry として共有する
// （findPoiDocumentEntry / listPoiDocumentEntries と同じ切り分け方である:
//  共通化するのは列挙・判定であって、個数や範囲の要求ではない）。
//
//   POI 単体パッケージ: (b) を全 entry へ（= assertSafePoiPackageEntries）。合計の上限も掛ける
//   地図 ZIP:           (a) を全 entry へ、(b) を isPoiPayloadEntry で絞った集合へ。
//                       **合計の上限は掛けない**（applyTotalLimit: false）

// Windows の予約名。拡張子を付けても（CON.png）、末尾に空白があっても（CON .png）特別扱いされる。
const WINDOWS_RESERVED_STEM = /^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]|CONIN\$|CONOUT\$)$/i;
// eslint-disable-next-line no-control-regex -- 制御文字を拒否する検査そのもの（意図どおりの正規表現）
const WINDOWS_FORBIDDEN_CHARACTER = /[\x00-\x1f\x7f<>:"|?*]/;

/** どの OS へ運ばれても 1 つのファイルとして書けない名前のセグメントか。判定は OS で変えない。 */
function isUnportableSegment(segment: string): boolean {
  if (/[. ]$/.test(segment) || WINDOWS_FORBIDDEN_CHARACTER.test(segment)) return true;
  const stem = segment.split('.')[0].replace(/ +$/, '');
  return WINDOWS_RESERVED_STEM.test(stem);
}

/**
 * 重複の判定に使う鍵。Windows が落とす末尾のドットと空白を除き、APFS・NTFS が同じファイルとして扱う
 * 大小と Unicode の正規化を畳む。toUpperCase と toLowerCase の往復で ß/ss・ſ/s・ς/σ・ﬁ/fi も同じ鍵になる。
 * ẞ だけは往復しても ß で止まるので、先に ss へ置き換える。
 *
 * 書き出す側の名前予約（poiExportFileName.reservePoiFileBase）と取り込み側の参照と entry 名の突合
 * （PoiPackageService.importManagedPoiDocuments）も同じ鍵で畳む。畳み方を分けると、片方では別名でも
 * もう片方では重複になる名前が作られる。
 */
export function entryNameKey(name: string): string {
  return name
    .split('/')
    .map((segment) =>
      segment.replace(/[. ]+$/, '').replace(/ẞ/g, 'ss').normalize('NFC').toUpperCase().toLowerCase().normalize('NFC'),
    )
    .join('/');
}

/**
 * ZIP の構造の検査。展開の前に呼ぶ。
 *
 * 展開は実際に出てきた byte を数え、宣言の展開後サイズを超えたら止める（electron/utils/zipArchive.ts の EntryVerifier）。
 * ∴ どの方式でも「書かれる量 ≤ Σ 宣言の展開後サイズ」が成り立ち、宣言サイズに掛ける上限が意味を持つ。
 * (A) STORED の宣言と実体の一致（size === compressedSize）は、STORED の entry が ZIP 自身の大きさを超えて
 * 「膨らむ」宣言を持てないことを保証する。
 * (B) は複数の entry が同じデータを指す ZIP を早く落とすための保険で、上限の根拠は (A) と EntryVerifier にある。
 *
 * 検査と展開は同じ中央ディレクトリの値を見るので、別の値を見せる隙は無い。
 * 読み取りの部品や依存の版が上がったら smoke の map-zip-limits がこの前提を見張る。
 */
export function assertArchiveStructure(
  entries: readonly PoiPackageEntryInfo[],
  archiveBytes: number,
  kindLabel: string,
): void {
  if (!Number.isFinite(archiveBytes) || archiveBytes <= 0) {
    throw new Error(`Invalid ${kindLabel} archive size: ${archiveBytes}`);
  }
  let compressedTotal = 0;
  for (const entry of entries) {
    const name = String(entry.name);
    if (
      !Number.isSafeInteger(entry.compressedSize) ||
      entry.compressedSize < 0 ||
      !Number.isSafeInteger(entry.method) ||
      entry.method < 0
    ) {
      throw new Error(`Invalid ${kindLabel} entry size: ${name}`);
    }
    if (entry.method === 0 && entry.size !== entry.compressedSize) {
      throw new Error(`Unsafe ${kindLabel} entry: ${name}`);
    }
    compressedTotal += entry.compressedSize;
  }
  if (compressedTotal > archiveBytes) {
    throw new Error(`Unsafe ${kindLabel} archive: entries overlap`);
  }
}

/** (a) 安全検証。ZIP 種別に依らず全 entry へ適用する。 */
export function assertSafeArchiveEntries(
  entries: readonly PoiPackageEntryInfo[],
  kindLabel = 'POI package',
): void {
  const names = new Set<string>();
  for (const entry of entries) {
    const name = String(entry.name);
    if (
      !name ||
      name.includes('\\') ||
      name.startsWith('/') ||
      /^[A-Za-z]:/.test(name) ||
      name.split('/').some((segment) => segment === '..' || isUnportableSegment(segment)) ||
      // 空のセグメント（a//b）は展開のときに畳まれ、a/b と同じファイルへ上書きされる。末尾はディレクトリの印なので通す
      name.split('/').slice(0, -1).some((segment) => segment === '') ||
      entry.isSymlink
    ) {
      throw new Error(`Unsafe ${kindLabel} entry: ${name}`);
    }
    const key = entryNameKey(name);
    if (names.has(key)) throw new Error(`Duplicate ${kindLabel} entry: ${name}`);
    names.add(key);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new Error(`Invalid ${kindLabel} entry size: ${name}`);
    }
  }
}

/**
 * POI payload（ZIP 同梱の POI 実体）に当たる entry か。地図 ZIP 側の絞り込みに使う。
 * ディレクトリの entry（名前が `/` で終わる。`imgs/` など）は実体を持たないので数えない
 * （数えると、ファイルがちょうど 512 件の正当な ZIP が件数の上限で拒まれる）。
 */
export function isPoiPayloadEntry(name: string): boolean {
  const value = String(name);
  return /^(?:pois|imgs)\//i.test(value) && !value.endsWith('/');
}

/**
 * (b) の上限で投げる例外。**message の文面は従来どおり**（呼び出し側の文面契約・smoke を壊さない）が、
 * 利用者向けの文言の分岐（地図の取り込みのエラーコード）のために**種別と entry 名を構造で添える**。
 * message の字面から種別を読み取る実装は持たない（文面を直しただけで分岐が壊れるため）。
 *
 * - 'image-too-large'    1 枚の画像が POI_PACKAGE_MAX_IMAGE_BYTES を超えた（entryName がその entry）
 * - 'document-too-large' POI の文書 1 件が POI_PACKAGE_MAX_DOCUMENT_BYTES を超えた（entryName がその entry）
 * - 'too-many-entries'   POI payload の件数が POI_PACKAGE_MAX_ENTRIES を超えた
 * - 'payload-too-large'  合計が POI_PACKAGE_MAX_EXPANDED_BYTES を超えた（POI 単体パッケージのみ）
 */
export type PoiPayloadLimitKind = 'image-too-large' | 'document-too-large' | 'too-many-entries' | 'payload-too-large';

export class PoiPayloadLimitError extends Error {
  readonly kind: PoiPayloadLimitKind;
  /** 上限を超えた entry 名（image-too-large のときだけ）。ZIP 内の名前のまま */
  readonly entryName?: string;

  constructor(kind: PoiPayloadLimitKind, message: string, entryName?: string) {
    super(message);
    this.name = 'PoiPayloadLimitError';
    this.kind = kind;
    this.entryName = entryName;
  }
}

/**
 * (b) POI payload の容量・件数上限。**渡された集合に対して適用する**（絞り込みはしない）。
 * メッセージは kindLabel を取らない — 守っている対象が ZIP 種別に依らず POI payload であり、
 * 地図 ZIP で件数・1 枚の上限を超過した場合も「POI package …」の文面が事実として正しいためである。
 *
 * **合計の上限の当否（applyTotalLimit）は呼び出し側の関心事**である:
 * - POI 単体パッケージ（importPoiZip）: 掛ける（既定）。payload 外 entry（巨大 README 等）も
 *   勘定に入れて zip-bomb を止める
 * - 地図 ZIP（importManagedPoiDocuments を経由）: **掛けない**。地図 ZIP 全体は展開前の
 *   MAP_ARCHIVE_LIMITS（宣言の総量・展開率・件数）と中央ディレクトリの検査で守られており、
 *   タイルにも合計の上限は無い。POI の中身（pois/・imgs/）の合計だけを止めた実績では、
 *   **アプリ自身が書き出した zip を同じアプリが取り込めない**地図ができた
 *   （2026-11-20: imgs/ に 6.9〜19.3 MB の画像が 11 枚・合計約 143 MB の地図 zip が
 *   「POI package is too large」で止まった）。1 枚あたりの上限と件数の上限は両経路で残す。
 */
export function assertPoiPayloadLimits(
  entries: readonly PoiPackageEntryInfo[],
  options: { applyTotalLimit?: boolean } = {},
): void {
  const applyTotalLimit = options.applyTotalLimit !== false;
  if (entries.length > POI_PACKAGE_MAX_ENTRIES) {
    throw new PoiPayloadLimitError('too-many-entries', 'POI package contains too many entries');
  }
  let total = 0;
  for (const entry of entries) {
    const name = String(entry.name);
    // size の妥当性検査は (a) 側が持つ。ここで再度弾くのは **単独呼び出しへの自衛**である:
    // NaN が1件でも混ざると total が NaN になり、以降の `total > MAX` が恒偽になって
    // 上限判定そのものが無効化する（サイズ上限を黙って素通りさせる最悪の壊れ方）。
    // 合成経路では (a) が先に throw するため、この行に到達するのは単独呼び出しのときだけである。
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new Error(`Invalid POI package entry size: ${name}`);
    }
    total += entry.size;
    if (/^imgs\/.+[^/]$/i.test(name) && entry.size > POI_PACKAGE_MAX_IMAGE_BYTES) {
      throw new PoiPayloadLimitError('image-too-large', `Packaged image is too large: ${name}`, name);
    }
    if (/^pois\/.+[^/]$/i.test(name) && entry.size > POI_PACKAGE_MAX_DOCUMENT_BYTES) {
      throw new PoiPayloadLimitError('document-too-large', `Packaged POI document is too large: ${name}`, name);
    }
    if (applyTotalLimit && total > POI_PACKAGE_MAX_EXPANDED_BYTES) {
      throw new PoiPayloadLimitError('payload-too-large', 'POI package is too large');
    }
  }
}

/**
 * 既存契約の維持。POI 単体パッケージは**全 entry が payload** であるため、
 * (b) を絞り込まずに全 entry へ掛ける（合計の上限も掛ける = applyTotalLimit 既定のまま）。
 *
 * 分割前との差は「多重違反時にどちらのメッセージが返るか」だけである
 * （旧実装は entry ごとに (a)(b) を交互に評価していた）。単一違反の入力に対しては
 * メッセージまで完全に一致する。
 */
export function assertSafePoiPackageEntries(entries: readonly PoiPackageEntryInfo[]): void {
  assertSafeArchiveEntries(entries);
  assertPoiPayloadLimits(entries);
}

/** POI 文書 entry の列挙（共通 primitive）。個数の要求は呼び出し側の関心事とする。 */
export function listPoiDocumentEntries(names: readonly string[]): string[] {
  return names.filter((name) => /^pois\/[^/]+\.geojson$/i.test(name));
}

/** POI 単体パッケージ専用。ちょうど1件という**入力検証**を持つ（地図 ZIP の都合で緩めない）。 */
export function findPoiDocumentEntry(names: readonly string[]): string {
  const matches = listPoiDocumentEntries(names);
  if (matches.length !== 1) {
    throw new Error(`POI package must contain exactly one pois/*.geojson file (found ${matches.length})`);
  }
  return matches[0];
}

type MediaResolver = (value: string) => string | Promise<string>;

/**
 * `properties.html` に埋め込まれた `imgs/<slug>.<ext>` を asset の正本記法へ戻す解決器。
 *
 * `MediaResolver` と分けているのは **正本の記法が違う**ためである。
 * `icon` / `selectedIcon` / `image` の正本は**裸の asset UID**だが、
 * html 本文中の正本は `maplat-asset:<UID>` である（`poiReferenceResolver.ASSET_REF_RE`）。
 * 同じ resolver を使い回すと html に裸 UID が書かれ、viewer からも editor からも
 * 画像として解決できない文字列になる。
 *
 * 戻り値 null は「asset として解決しない（原文を維持する）」を意味する。
 */
export type HtmlAssetRefResolver = (imgsPath: string) => Promise<string | null>;

// html 本文中の imgs 参照。`imgs/icons/<set>/<id>.<ext>`（icon set の実体）は
// スラッシュを許さないこの形にマッチしない ∴ 自然に対象外になる
// （icon set は asset ではないため maplat-asset: 記法を持たない）。
const HTML_IMGS_REF_RE = /imgs\/[A-Za-z0-9._-]+\.[A-Za-z0-9]+/g;

// html は string か LangResource（{ja: "...", en: "..."}）のどちらかである。
// 搬出側 replaceAssetRefsInLangValue と同じ2形を受ける（copy-on-write）。
async function rewriteHtmlAssetRefs(
  value: unknown,
  resolve: HtmlAssetRefResolver,
): Promise<{ value: unknown; changed: boolean }> {
  if (typeof value === 'string') {
    const found = [...new Set(value.match(HTML_IMGS_REF_RE) ?? [])];
    if (found.length === 0) return { value, changed: false };
    let out = value;
    let changed = false;
    for (const ref of found) {
      const uid = await resolve(ref);
      if (!uid) continue;
      out = out.split(ref).join(`maplat-asset:${uid}`);
      changed = true;
    }
    return { value: out, changed };
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const object = value as Record<string, unknown>;
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [lang, text] of Object.entries(object)) {
      const rewritten = await rewriteHtmlAssetRefs(text, resolve);
      next[lang] = rewritten.value;
      if (rewritten.changed) changed = true;
    }
    return { value: changed ? next : object, changed };
  }
  return { value, changed: false };
}

async function rewriteImage(value: unknown, resolve: MediaResolver): Promise<unknown> {
  if (typeof value === 'string') return resolve(value);
  if (Array.isArray(value)) return Promise.all(value.map((entry) => rewriteImage(entry, resolve)));
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    if (typeof object.src !== 'string') return value;
    return { ...object, src: await resolve(object.src) };
  }
  return value;
}

async function rewriteProperties(
  properties: Record<string, unknown>,
  resolve: MediaResolver,
  resolveHtmlAssetRef?: HtmlAssetRefResolver,
): Promise<Record<string, unknown>> {
  let changed: Record<string, unknown> | null = null;
  for (const key of ['icon', 'selectedIcon'] as const) {
    if (typeof properties[key] !== 'string') continue;
    const next = await resolve(properties[key] as string);
    if (next !== properties[key]) {
      if (!changed) changed = { ...properties };
      changed[key] = next;
    }
  }
  if ('image' in properties) {
    const next = await rewriteImage(properties.image, resolve);
    if (JSON.stringify(next) !== JSON.stringify(properties.image)) {
      if (!changed) changed = { ...properties };
      changed.image = next;
    }
  }
  // html 本文の imgs 参照を maplat-asset: へ戻す（搬出 resolveAssetRefsForExport の逆）。
  // resolveHtmlAssetRef 未指定の呼び出し側は従来どおり html を触らない
  if (resolveHtmlAssetRef && 'html' in properties) {
    const rewritten = await rewriteHtmlAssetRefs(properties.html, resolveHtmlAssetRef);
    if (rewritten.changed) {
      if (!changed) changed = { ...properties };
      changed.html = rewritten.value;
    }
  }
  return changed ?? properties;
}

export async function rewritePoiMediaReferences<T>(
  document: T,
  resolve: MediaResolver,
  resolveHtmlAssetRef?: HtmlAssetRefResolver,
): Promise<T> {
  if (!document || typeof document !== 'object' || Array.isArray(document)) return document;
  const fc = document as Record<string, unknown>;
  let output = await rewriteProperties(fc, resolve, resolveHtmlAssetRef);

  // FC.properties（layer metadata の正本位置）の icon 参照書き換え
  const fcProps = fc.properties;
  if (fcProps && typeof fcProps === 'object' && !Array.isArray(fcProps)) {
    const changedProps = await rewriteProperties(fcProps as Record<string, unknown>, resolve, resolveHtmlAssetRef);
    if (changedProps !== fcProps) {
      output = output === fc ? { ...fc } : output;
      output.properties = changedProps;
    }
  }

  if (Array.isArray(fc.features)) {
    const originalFeatures = fc.features;
    const features = await Promise.all(originalFeatures.map(async (feature) => {
      if (!feature || typeof feature !== 'object' || Array.isArray(feature)) return feature;
      const row = feature as Record<string, unknown>;
      if (!row.properties || typeof row.properties !== 'object' || Array.isArray(row.properties)) return feature;
      const properties = await rewriteProperties(
        row.properties as Record<string, unknown>, resolve, resolveHtmlAssetRef);
      return properties === row.properties ? feature : { ...row, properties };
    }));
    if (features.some((feature, index) => feature !== originalFeatures[index])) {
      output = output === fc ? { ...fc } : output;
      output.features = features;
    }
  }
  return output as T;
}
