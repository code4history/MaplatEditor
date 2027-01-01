// アプリの ZIP（アプリの書き出しが作る規定配置の ZIP）のインポート。
//
// 2 段で行う。
//   1. 調べる（inspect）… ZIP を開いて中身を読み、取り込む物（アプリ・地図・ベースマップ・POI）と、
//      同じ ID が手元にあるもの・参照が欠けているものを一覧にする。**何も書かない・展開しない**
//   2. 取り込む（run）… 利用者が選んだ扱い（上書き・別名・既存を使う）で登録する。途中で止められ、止めたら何も残らない
//
// 同じ作りに合わせたもの（二重の実装を作らない）:
//   - 入口の検査（大きさ・件数・展開後の大きさ・パスの安全）… DataUploadService.openImportableZip
//   - 地図 1 枚の読み込みと登録 … DataUploadService.prepareExtractedMap / placeExtractedMap
//   - POI の復元 … DataUploadService.restorePoiDocuments
//   - 失敗の補償 … DataUploadService.compensate（残ったものは residue として申告する）
//   - 失敗コードの写し方 … describeImportError
//   - 中断 … ImportCancelToken（確定の直前に tryCommit。確定した後の中断は受理せず、済んだ作業を捨てない）
//   - 空き slug の解決 … resolveImportSlug
//
// 順序（どこで止まっても取り込み前の状態に戻る）:
//   展開（作業フォルダ）→ 全地図の検査 → POI の復元 → ベースマップ・地図の登録 → スプラッシュ → 確定（tryCommit）→ アプリの登録
//   登録した物は、作った順に undo を積み、失敗・中断では逆順に戻す。上書きは、古いファイルを隣へ退けてから新しい物を置き、
//   成功のあとで退けた物を消す（失敗なら戻す）。
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { collectAboutPackagedImages } from '../../src/utils/appAbout';
import fs from 'fs-extra';
import { BrowserWindow, dialog } from 'electron';
import { dialogDefaultPath, rememberDialogPath } from '../utils/dialogFolders';
import SettingsService from './SettingsService';
import { fileDialogLabel } from '../utils/fileDialogLabels';
import SqliteDataService from './SqliteDataService';
import dataUploadService, {
  collectManagedPoiDests,
  describeImportError,
  detachResidue,
  managedDestOf,
  rewriteManagedPois,
  type MapImportTx,
  type PreparedMap,
} from './DataUploadService';
import { resolveImportSlug } from './importSlugResolver';
import { ImportCancelToken } from './importCancelToken';
import { ProgressReporter } from '../utils/ProgressReporter';
import type { ZipArchive, ZipEntry } from '../utils/zipArchive';
import type { CompensationResidue } from './PoiPackageService';
import type {
  AppImportDecisions,
  AppImportInspectResult,
  AppImportItem,
  AppImportMissing,
  AppImportPlan,
  AppImportPoiEntry,
  AppImportRunResult,
  AppImportSummaryItem,
  ImportChoice,
} from '../../src/types/appImport';
import {
  APP_JSON_MAX_BYTES,
  APP_ZIP_EXTRACT_PREFIXES,
  appIdOfEntry,
  baseMapDataFromSettingFile,
  composeImportedAppDocument,
  parseAppZipJson,
  type AppZipBaseMapRef,
  type AppZipMapRef,
  type ParsedAppZip,
  type ResolvedRef,
} from './appImportPlan';
import { entryNameKey } from '../../src/utils/poiPackage';
import { readAppDocumentPois } from '../../src/utils/appPoisFormat';
import { BASE_MAP_LANG_ATTRS, BASE_MAP_META_LANG_ATTRS } from '../../src/utils/langResource';
import { thumb512PathFor, thumb52PathFor } from '../../src/utils/thumbnailPaths';
import { hasTileUrlPlaceholders, isAllowedStyleUrl } from '../../src/utils/baseMapEditorDocument';
import { lowerExtOf, newSplashName } from './assetImageRefs';
import { readViewerSettingsFromIndexHtml, type ViewerSettingsReadback } from './exportedViewerOption';
import { summarizeAppImportPlan } from '../../src/utils/appImportPlanView';
import { ZipImportError, assertFreeSpaceForExtraction, mapNoSpaceError } from '../utils/zipImportGuard';

export type {
  AppImportChoice,
  AppImportDecisions,
  AppImportInspectResult,
  AppImportItem,
  AppImportMissing,
  AppImportPlan,
  AppImportRunResult,
  AppImportSummaryItem,
  ImportChoice,
} from '../../src/types/appImport';

/** 取り込みの途中で、利用者の中断の要求を受けたときに投げる印（コード）。取り込み前の状態へ戻して終える */
const INTERRUPTED = 'Interrupted';

/** 上書きで古い物を寄せる先の名前の末尾。取り込みの成功で消し、失敗で戻す */
const RETIRED_SUFFIX = '.importretired';

/** 取り込めない ZIP の判定に使う地図 JSON・設定ファイルの大きさの上限（読み込みは JSON.parse なのでメモリに載る） */
const ENTRY_JSON_MAX_BYTES = 256 * 1024 * 1024;

/** index.html（Viewer の設定を読み戻す）の大きさの上限。書き出される index.html は数 KB */
const INDEX_HTML_MAX_BYTES = 8 * 1024 * 1024;

/** 取り込みが成功した後（確定の後）に片付けるもの。上書きで要らなくなった古い物 */
interface PostCommit {
  /** 上書きで参照が外れた古い POI ソースの uid の候補（まだ参照されているものは消さない） */
  oldPoiUids: Set<string>;
}

const BASE_MAP_LANG_KEYS: readonly string[] = [...BASE_MAP_LANG_ATTRS, ...BASE_MAP_META_LANG_ATTRS, 'label'];

interface Session {
  zipPath: string;
  planKey: string;
}

/** 取り込みの途中の作業を積む入れ物。逆順に戻す */
interface UndoStack {
  steps: Array<() => Promise<CompensationResidue[] | void>>;
  /** 上書きで退けた古い物。成功したら消す・失敗したら戻す */
  retired: Array<{ from: string; to: string }>;
}

function localizedText(value: unknown, lang: string): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of [lang, 'ja', 'en']) if (typeof record[key] === 'string' && record[key]) return record[key] as string;
    const first = Object.values(record).find((text) => typeof text === 'string' && text);
    if (typeof first === 'string') return first;
  }
  return '';
}

/** tmbs/ の entry が、取り込む名前の 52px または 512px のサムネイルか（512px の名前は派生規約 thumb512PathFor から導く） */
function isThumbnailOf(entryName: string, slugs: ReadonlySet<string>): boolean {
  for (const slug of slugs) {
    if (entryName.startsWith(`tmbs/${slug}.`)) return true;
    for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
      if (thumb512PathFor(thumb52PathFor(slug, ext)) === entryName) return true;
    }
  }
  return false;
}

/** JSON の entry を読んで解釈する。宣言の大きさが limit を超えるものは読まない（読む量も宣言を超えない: ZipArchive.readBuffer） */
async function readEntryJson(zip: ZipArchive, entry: ZipEntry, limit: number): Promise<unknown> {
  if (entry.size > limit) throw new ZipImportError('too-large', `JSON entry is too large: ${entry.size} bytes exceeds ${limit}`);
  const bytes = await zip.readBuffer(entry, limit);
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new ZipImportError('corrupt', 'JSON entry is not valid JSON');
  }
}

/**
 * 失敗を利用者向けのコードへ写す。地図 ZIP と同じ写し方（describeImportError）に、アプリの ZIP で足す 2 つを加える:
 * パスの検査（../・絶対パス・symlink）に落ちたものは UnsafePath、重複した名前・宣言の大きさの矛盾は Corrupt。
 */
function describeAppImportError(err: any): { message: string; errEntry?: string; errSpace?: { required: string; free: string } } {
  const text = typeof err?.message === 'string' ? err.message : '';
  if (/^Unsafe .* entry: /.test(text)) return { message: 'UnsafePath' };
  if (/^(Duplicate|Invalid) .* entry/.test(text)) return { message: 'Corrupt' };
  if (text === 'mapmodel.image_copyright') return { message: 'AttributionRequired' };
  const { message, errEntry, errSpace } = describeImportError(err);
  return { message, ...(errEntry !== undefined ? { errEntry } : {}), ...(errSpace !== undefined ? { errSpace } : {}) };
}

/** 退避名（`<名前>.importretired`）を除いて、ファイル名が uid のもの（`<uid>.<拡張子>`）か */
function isOwnedBy(name: string, uid: string): boolean {
  return !name.endsWith(RETIRED_SUFFIX) && name.startsWith(`${uid}.`);
}

/** pois の配列から、POI ソースの参照（poiUid）を取り出す */
function poiUidsOf(pois: unknown): string[] {
  if (!Array.isArray(pois)) return [];
  const uids: string[] = [];
  for (const entry of pois) {
    const uid = entry && typeof entry === 'object' ? (entry as { poiUid?: unknown }).poiUid : undefined;
    if (typeof uid === 'string' && uid) uids.push(uid);
  }
  return uids;
}

class AppImportService {
  private readonly sessions = new Map<string, Session>();
  private readonly running = new Map<number, ImportCancelToken>();

  private get saveFolder(): string {
    return SettingsService.get('saveFolder') as string;
  }

  // ---------------------------------------------------------------------------
  // 1. 調べる
  // ---------------------------------------------------------------------------

  /** ZIP を選ぶダイアログを出し、選ばれたら調べる。何も書かない */
  async inspectWithDialog(win: BrowserWindow): Promise<AppImportInspectResult> {
    const picked = await dialog.showOpenDialog(win, {
      defaultPath: dialogDefaultPath('import'),
      properties: ['openFile'],
      filters: [{ name: fileDialogLabel(SettingsService.get('lang') as string | undefined, 'appZip'), extensions: ['zip'] }],
    });
    if (picked.canceled || picked.filePaths.length === 0) return { result: 'Canceled' };
    rememberDialogPath('import', picked.filePaths[0], 'file');
    return this.inspect(picked.filePaths[0]);
  }

  async inspect(zipPath: string): Promise<AppImportInspectResult> {
    try {
      const { zip } = await dataUploadService.openImportableZip(zipPath);
      let analysis: Awaited<ReturnType<AppImportService['analyze']>>;
      try {
        analysis = await this.analyze(zip);
      } finally {
        await zip.close();
      }
      const planKey = createHash('sha256').update(JSON.stringify(analysis.plan)).digest('hex');
      const sessionId = randomUUID();
      // 古い調べ中の物を溜めない（窓ごとに 1 つで足りる。念のため上限を持つ）
      if (this.sessions.size >= 8) this.sessions.delete(this.sessions.keys().next().value as string);
      this.sessions.set(sessionId, { zipPath, planKey });
      return { result: 'Ready', sessionId, plan: analysis.plan, fileName: path.basename(zipPath) };
    } catch (err) {
      console.error('[AppImportService] inspect error', err);
      const { message, errEntry, errSpace } = describeAppImportError(err);
      return { result: 'Error', err: message, ...(errEntry !== undefined ? { errEntry } : {}), ...(errSpace !== undefined ? { errSpace } : {}) };
    }
  }

  discard(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /**
   * ZIP の中身と手元を突き合わせて、取り込みの計画（一覧）を作る。**読むだけ**で、書かない。
   * 取り込みの実行（run）も同じ関数で計画を作り直し、調べたときと同じであることを確かめる。
   */
  private async analyze(zip: ZipArchive): Promise<{
    plan: AppImportPlan;
    parsed: ParsedAppZip;
    names: Set<string>;
    nameKeys: Set<string>;
    mapJsons: Map<string, any>;
    pwaManifest: boolean;
    viewer: ViewerSettingsReadback | null;
    baseMapRoles: Map<string, 'base' | 'overlay'>;
  }> {
    const entries = zip.entries.filter((entry) => !entry.isDirectory);
    const names = new Set(entries.map((entry) => entry.name));
    const nameKeys = new Set(entries.map((entry) => entryNameKey(entry.name)));
    const appEntries = entries.filter((entry) => appIdOfEntry(entry.name) !== null);
    if (appEntries.length === 0) throw 'NoApp';
    if (appEntries.length > 1) throw 'MultipleApps';
    const appEntry = appEntries[0];
    const appID = appIdOfEntry(appEntry.name) as string;
    const parsed = parseAppZipJson(await readEntryJson(zip, appEntry, APP_JSON_MAX_BYTES), appID);
    if (parsed.droppedEnvelopes.length > 0) console.warn('[AppImportService] envelopeLngLats dropped (invalid ring):', parsed.droppedEnvelopes);

    // 地図の名前とベースマップの名前は、ZIP の中の maps/<名前>.json で同じ場所を使う。両方に現れる ZIP は壊れている
    const mapSlugs = new Set(parsed.refs.filter((ref) => ref.kind === 'map').map((ref) => ref.slug));
    if (parsed.refs.some((ref) => ref.kind === 'basemap' && mapSlugs.has(ref.slug))) {
      throw new ZipImportError('corrupt', 'A map and a base map share the same name');
    }

    const baseMaps = await SqliteDataService.listBaseMaps();
    const items: AppImportItem[] = [];
    const mapJsons = new Map<string, any>();
    const baseMapRoles = new Map<string, 'base' | 'overlay'>();
    const missing: AppImportMissing[] = [];
    for (const ref of parsed.refs) {
      const jsonName = `maps/${ref.slug}.json`;
      const inZip = names.has(jsonName);
      const settingJson = inZip ? ((await readEntryJson(zip, entries.find((e) => e.name === jsonName)!, ENTRY_JSON_MAX_BYTES)) as any) : null;
      if (ref.kind === 'map') {
        const local = await SqliteDataService.findMapBySlug(ref.slug);
        if (inZip) mapJsons.set(ref.slug, settingJson);
        const title = inZip ? localizedText(settingJson?.title, parsed.lang) || localizedText(settingJson?.label, parsed.lang) : (local ? localizedText(local.title, parsed.lang) : '');
        const notes: AppImportItem['notes'] = [];
        if (inZip) {
          const hasTiles = [...names].some((name) => name.startsWith(`tiles/${ref.slug}/`));
          if (!hasTiles && !settingJson?.delivery) notes.push('tiles-missing');
          if (!names.has(`tmbs/${ref.slug}.jpg`)) notes.push('thumbnail-missing');
        }
        items.push(this.makeItem('map', ref, title, inZip, local ? { builtin: false } : null, notes));
      } else {
        const local = baseMaps.find((item: any) => item.mapID === ref.slug);
        // ベースマップの役割（base・overlay）は、ZIP の maps/<名前>.json の maptype で決まる（書き出しの読み方と同じ: appSourceModel の composeBaseMapSettingFile）
        if (inZip) baseMapRoles.set(ref.slug, settingJson?.maptype === 'overlay' ? 'overlay' : 'base');
        const title = inZip ? localizedText(settingJson?.title, parsed.lang) : (local ? localizedText(local.data?.title, parsed.lang) : '');
        // 利用範囲の形が正しくなく、取り込まずに落としたものは、確認の画面の注記に出す
        const droppedNote: AppImportItem['notes'] = parsed.droppedEnvelopes.includes(ref.slug) ? ['envelope-dropped'] : [];
        items.push(this.makeItem('basemap', ref, title, inZip, local ? { builtin: local.scope === 'builtin' } : null, droppedNote));
      }
      if (items[items.length - 1].status === 'missing') {
        missing.push({ kind: ref.kind, name: ref.slug });
      }
    }

    // POI の文書: アプリと、取り込む地図が参照するもの。ZIP に無い文書は欠けている参照。
    // 参照するものを控えておく（「既存のものを使う」を選んだ地図の POI は、件数にも欠けにも数えない: summarizeAppImportPlan）
    const poiOwners = new Map<string, string[]>();
    const addPoiOwner = (dest: string, owner: string): void => {
      const owners = poiOwners.get(dest);
      if (!owners) poiOwners.set(dest, [owner]);
      else if (!owners.includes(owner)) owners.push(owner);
    };
    for (const dest of collectManagedPoiDests(parsed.pois)) addPoiOwner(dest, 'app');
    for (const item of items) {
      if (item.kind !== 'map' || (item.status !== 'new' && item.status !== 'conflict')) continue;
      const read = readAppDocumentPois(mapJsons.get(item.slug) as { pois?: unknown });
      for (const dest of collectManagedPoiDests(read.pois)) addPoiOwner(dest, item.key);
    }
    const poiEntries: AppImportPoiEntry[] = [...poiOwners].map(([name, owners]) => ({ name, present: nameKeys.has(entryNameKey(name)), owners }));
    if (parsed.splash && !names.has(`img/${parsed.splash}`)) missing.push({ kind: 'image', name: `img/${parsed.splash}` });
    for (const name of collectAboutPackagedImages(parsed.about)) {
      if (!nameKeys.has(entryNameKey(name))) missing.push({ kind: 'image', name });
    }

    // Viewer の設定（index.html にだけ書かれる値）。読めなければ null（既定にして、結果の知らせに出す）
    let viewer: ViewerSettingsReadback | null = null;
    const indexEntry = entries.find((entry) => entry.name === 'index.html');
    if (indexEntry && indexEntry.size <= INDEX_HTML_MAX_BYTES) {
      try {
        viewer = readViewerSettingsFromIndexHtml((await zip.readBuffer(indexEntry, INDEX_HTML_MAX_BYTES)).toString('utf8'));
      } catch {
        viewer = null;
      }
    }

    const localApp = await SqliteDataService.findAppBySlug(appID);
    const plan: AppImportPlan = {
      app: {
        appID,
        title: localizedText(parsed.appName, parsed.lang) || appID,
        status: localApp ? 'conflict' : 'new',
        choices: localApp ? ['alias', 'overwrite'] : [],
        defaultChoice: 'alias',
      },
      items,
      poi: { entries: poiEntries },
      missing,
    };
    return { plan, parsed, names, nameKeys, mapJsons, pwaManifest: names.has(`pwa/${appID}_manifest.json`), viewer, baseMapRoles };
  }

  private makeItem(
    kind: 'map' | 'basemap',
    ref: AppZipMapRef | AppZipBaseMapRef,
    title: string,
    inZip: boolean,
    local: { builtin: boolean } | null,
    notes: AppImportItem['notes'],
  ): AppImportItem {
    const key = `${kind}:${ref.slug}`;
    // 手元のものを使う・欠けている、のときも、利用範囲を落とした注記だけは残す（ほかの注記は ZIP の中身の話なので出さない）
    const kept = notes.filter((note) => note === 'envelope-dropped');
    if (local?.builtin) {
      // 組み込みのベースマップは上書きも別名もできない（ZIP が定義を持っていても、手元のものを使う）
      return { key, kind, slug: ref.slug, title, status: 'local', choices: [], notes: kept, builtin: true };
    }
    if (inZip && local) {
      return { key, kind, slug: ref.slug, title, status: 'conflict', choices: ['alias', 'overwrite', 'existing'], defaultChoice: 'alias', notes };
    }
    if (inZip) return { key, kind, slug: ref.slug, title, status: 'new', choices: [], notes };
    if (local) return { key, kind, slug: ref.slug, title, status: 'local', choices: [], notes: kept };
    return { key, kind, slug: ref.slug, title, status: 'missing', choices: [], notes: kept };
  }

  // ---------------------------------------------------------------------------
  // 2. 取り込む
  // ---------------------------------------------------------------------------

  /** 走っている取り込みの中断の要求。受理できたら true（確定した後は受理しない＝取り込んだ結果が残る） */
  cancel(senderId: number): { ok: boolean; reason: 'accepted' | 'already_finished' | 'idle' } {
    const token = this.running.get(senderId);
    if (!token) return { ok: false, reason: 'idle' };
    const accepted = token.cancel();
    return { ok: accepted, reason: accepted ? 'accepted' : 'already_finished' };
  }

  async run(
    win: BrowserWindow,
    senderId: number,
    sessionId: string,
    decisions: AppImportDecisions,
  ): Promise<AppImportRunResult> {
    const session = this.sessions.get(sessionId);
    if (!session) return { result: 'Error', err: 'Changed' };
    if (this.running.has(senderId)) return { result: 'Error', err: 'Busy' };
    const token = new ImportCancelToken();
    this.running.set(senderId, token);
    const undo: UndoStack = { steps: [], retired: [] };
    const post: PostCommit = { oldPoiUids: new Set() };
    const workFolder = dataUploadService.newImportWorkFolder();
    let poiRestored: { createdPoiUids: string[]; cleanupAssets: Awaited<ReturnType<typeof dataUploadService.restorePoiDocuments>>['cleanupAssets'] } | null = null;
    try {
      const result = await this.execute(win, token, session, decisions, workFolder, undo, post, (restored) => { poiRestored = restored; });
      // 成功: 退けた古い物と作業フォルダを片付ける。消せなくても取り込みは成功している（残骸は次の取り込みの邪魔をしない名前）
      for (const item of undo.retired) await fs.remove(item.to).catch((e: unknown) => console.warn('[AppImportService] could not remove a retired path', item.to, e));
      await fs.remove(workFolder).catch((e: unknown) => console.warn('[AppImportService] could not remove the import work folder', e));
      // 上書きで要らなくなった古い POI ソース・画像は、確定した後に片付ける（失敗した取り込みの戻しと取り合わない）
      await this.cleanupAfterOverwrite(post);
      BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('applist:refresh'));
      return result;
    } catch (err: any) {
      const interrupted = err === INTERRUPTED;
      if (!interrupted) console.error('[AppImportService] run error', err);
      const residue = await this.rollback(undo, workFolder, detachResidue(err), poiRestored);
      if (residue.length > 0) console.warn('[AppImportService] 補償に到達できなかった残留物があります:', residue);
      if (interrupted) {
        return residue.length > 0 ? { result: 'Canceled', residue } : { result: 'Canceled' };
      }
      const { message, errEntry, errSpace } = describeAppImportError(err);
      return {
        result: 'Error',
        err: message,
        ...(errEntry !== undefined ? { errEntry } : {}),
        ...(errSpace !== undefined ? { errSpace } : {}),
        ...(residue.length > 0 ? { residue } : {}),
      };
    } finally {
      // 取り込みを 1 回走らせたら、調べた結果は使い切り（やり直すときは ZIP を選び直す）
      this.sessions.delete(sessionId);
      if (this.running.get(senderId) === token) this.running.delete(senderId);
    }
  }

  private interruptionPoint(token: ImportCancelToken): void {
    if (token.interrupted) throw INTERRUPTED;
  }

  /** 作ったものを、作った順の逆に戻す。**途中で止めず**、到達できなかったものを残留として返す */
  private async rollback(
    undo: UndoStack,
    workFolder: string,
    inherited: CompensationResidue[],
    poiRestored: { createdPoiUids: string[]; cleanupAssets: Awaited<ReturnType<typeof dataUploadService.restorePoiDocuments>>['cleanupAssets'] } | null,
  ): Promise<CompensationResidue[]> {
    const residue: CompensationResidue[] = [...inherited];
    for (const step of [...undo.steps].reverse()) {
      try {
        const left = await step();
        if (left) residue.push(...left);
      } catch (e) {
        residue.push({ kind: 'file', path: '(rollback step)', error: e instanceof Error ? e.message : String(e) });
      }
    }
    // 上書きで退けた古い物を戻す（新しい物は上の undo が消した後）
    for (const item of [...undo.retired].reverse()) {
      try {
        if (await fs.pathExists(item.to)) {
          await fs.remove(item.from);
          await fs.rename(item.to, item.from);
        }
      } catch (e) {
        residue.push({ kind: 'file', path: item.to, error: e instanceof Error ? e.message : String(e) });
      }
    }
    // POI の復元は、作った POI ソースと asset を戻す（登録した順の最初に作るので、最後に戻す）
    if (poiRestored) {
      residue.push(...(await dataUploadService.compensate({ createdPoiUids: poiRestored.createdPoiUids, cleanupAssets: poiRestored.cleanupAssets })));
    }
    residue.push(...(await dataUploadService.compensate({ tmpExtractFolder: workFolder })));
    return residue;
  }

  private async execute(
    win: BrowserWindow,
    token: ImportCancelToken,
    session: Session,
    decisions: AppImportDecisions,
    workFolder: string,
    undo: UndoStack,
    post: PostCommit,
    onPoiRestored: (restored: { createdPoiUids: string[]; cleanupAssets: Awaited<ReturnType<typeof dataUploadService.restorePoiDocuments>>['cleanupAssets'] }) => void,
  ): Promise<AppImportRunResult> {
    // 入口の検査は、調べたときと同じものを、取り込みの直前にもう一度通す（その間に ZIP が差し替わっても、検査を通ったものだけを使う）
    const { zip } = await dataUploadService.openImportableZip(session.zipPath);
    try {
      return await this.executeWithZip(zip, win, token, session, decisions, workFolder, undo, post, onPoiRestored);
    } finally {
      await zip.close();
    }
  }

  private async executeWithZip(
    zip: ZipArchive,
    win: BrowserWindow,
    token: ImportCancelToken,
    session: Session,
    decisions: AppImportDecisions,
    workFolder: string,
    undo: UndoStack,
    post: PostCommit,
    onPoiRestored: (restored: { createdPoiUids: string[]; cleanupAssets: Awaited<ReturnType<typeof dataUploadService.restorePoiDocuments>>['cleanupAssets'] }) => void,
  ): Promise<AppImportRunResult> {
    const saveFolder = this.saveFolder;
    const analysis = await this.analyze(zip);
    const planKey = createHash('sha256').update(JSON.stringify(analysis.plan)).digest('hex');
    if (planKey !== session.planKey) throw 'Changed';
    const { plan, parsed } = analysis;

    // 選ばれた扱いを確かめる（選べないものは受け付けない）
    const choiceOf = new Map<string, ImportChoice>();
    for (const item of plan.items) {
      if (item.choices.length === 0) continue;
      const chosen = decisions.items?.[item.key] ?? item.defaultChoice!;
      if (!item.choices.includes(chosen)) throw 'InvalidChoice';
      choiceOf.set(item.key, chosen);
    }
    const appChoice = plan.app.status === 'conflict' ? (decisions.app ?? plan.app.defaultChoice) : null;
    if (appChoice !== null && !plan.app.choices.includes(appChoice)) throw 'InvalidChoice';
    // 欠けの数え方は確認の画面と同じ（「既存のものを使う」を選んだ地図の POI は数えない）
    const view = summarizeAppImportPlan(plan, Object.fromEntries(choiceOf));
    if (view.missing.length > 0 && decisions.allowMissing !== true) throw 'MissingRefs';

    // 取り込む（ZIP から登録する）ものと、手元のものを使うもの
    const importing = plan.items.filter((item) => (item.status === 'new' || item.status === 'conflict') && choiceOf.get(item.key) !== 'existing');
    const importSlugs = new Set(importing.map((item) => item.slug));
    const poiMissing = new Set(plan.poi.entries.filter((entry) => !entry.present).map((entry) => entry.name));
    const splashInZip = parsed.splash && analysis.names.has(`img/${parsed.splash}`) ? parsed.splash : null;

    // ---- 展開（作業フォルダへ。必要な entry だけ。止められる） ----
    const wantedEntry = (name: string): boolean => {
      if (!APP_ZIP_EXTRACT_PREFIXES.some((prefix) => name.startsWith(prefix))) return false;
      const parts = name.split('/');
      const [top, second] = parts;
      if (top === 'img') return splashInZip !== null && name === `img/${splashInZip}`;
      if (top === 'maps') return parts.length === 2 && second.endsWith('.json') && importSlugs.has(second.slice(0, -'.json'.length));
      if (top === 'tiles' || top === 'merc') return importSlugs.has(second);
      if (top === 'tmbs') return parts.length === 2 && isThumbnailOf(name, importSlugs);
      return false;
    };
    const toExtract = zip.entries.filter((entry) => !entry.isDirectory && wantedEntry(entry.name));
    const reporter = new ProgressReporter('appimport:progress', toExtract.length + importing.length + 4, 'appimport.progress', 'appimport.done', { minPercentDelta: 0 });
    reporter.setWindow(win);
    let step = 0;
    reporter.update(step);
    await fs.ensureDir(workFolder);
    // 展開の前に空きを確かめ、途中のディスクの失敗も空き不足へ写す（地図 ZIP の取り込みと同じ部品）。
    // 展開は共有の extractEntries（同時に数本）で、大きな entry の途中でもチャンクごとに中断の要求を見て止める
    // （止めたら書きかけのファイルをその場で消す。作業フォルダの残りは呼び出し側の補償が消す）
    const declaredTotal = toExtract.reduce((sum, entry) => sum + entry.size, 0);
    try {
      await assertFreeSpaceForExtraction(workFolder, declaredTotal);
      await zip.extractEntries(toExtract, workFolder, {
        hook: () => this.interruptionPoint(token),
        onEntry: () => {
          step++;
          if (step % 25 === 0) reporter.update(step);
        },
      });
    } catch (error) {
      throw await mapNoSpaceError(error, workFolder, declaredTotal);
    }
    this.interruptionPoint(token);

    // ---- 全地図の検査（まだ何も登録しない。壊れた地図があれば、ここで止まる） ----
    const prepared = new Map<string, PreparedMap>();
    for (const item of importing) {
      if (item.kind !== 'map') continue;
      // 同梱されていないタイル・サムネイルは、取り込み前の一覧で知らせている（notes）。ここでは欠けを許す
      prepared.set(item.slug, await dataUploadService.prepareExtractedMap(workFolder, {
        mapID: item.slug,
        contents: { tiles: false, json: true, originals: false },
      }));
    }
    const settingFiles = new Map<string, Record<string, unknown>>();
    for (const item of importing) {
      if (item.kind !== 'basemap') continue;
      let json: Record<string, unknown>;
      try {
        json = await fs.readJson(path.join(workFolder, 'maps', `${item.slug}.json`));
        if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('not an object');
      } catch {
        throw new ZipImportError('corrupt', `Base map definition is not valid JSON: ${item.slug}`);
      }
      // 配信先の URL は、Editor がベースマップを保存するときと同じ基準（provider の style は https など）で通す。
      // 通らないものは、何も登録する前にここで止める
      const { data } = baseMapDataFromSettingFile(json, item.slug, BASE_MAP_LANG_KEYS);
      const kind = data.kind;
      const url = typeof data.url === 'string' ? data.url : '';
      const style = typeof data.style === 'string' ? data.style : '';
      if ((kind === 'mapbox' || kind === 'maplibre') && !isAllowedStyleUrl(style, kind)) {
        throw new ZipImportError('corrupt', `Base map style URL is not allowed: ${item.slug}`);
      }
      if (kind === 'tms' && !(/^https?:\/\//i.test(url) && hasTileUrlPlaceholders(url))) {
        throw new ZipImportError('corrupt', `Base map tile URL is not allowed: ${item.slug}`);
      }
      settingFiles.set(item.slug, json);
    }
    this.interruptionPoint(token);
    reporter.update(++step);

    // ---- POI の復元（アプリと、取り込む地図の参照の和集合。同じ文書は POI ソース 1 つに畳む） ----
    const keepPois = (pois: readonly unknown[]): unknown[] =>
      pois.filter((entry) => {
        const dest = managedDestOf(entry);
        return dest === null || !poiMissing.has(dest);
      });
    const appPoisKept = keepPois(parsed.pois);
    const mapPoisKept = new Map<string, unknown[]>();
    const dests: string[] = [...collectManagedPoiDests(appPoisKept)];
    for (const [slug, p] of prepared) {
      const read = readAppDocumentPois(p.mapData as { pois?: unknown });
      if (read.pois.length === 0) continue;
      const kept = keepPois(read.pois);
      mapPoisKept.set(slug, kept);
      for (const dest of collectManagedPoiDests(kept)) if (!dests.includes(dest)) dests.push(dest);
    }
    let byDest = new Map<string, string>();
    let poiSourceCount = 0;
    let aboutImages: ReadonlyMap<string, string> = new Map();
    const wantedImages = collectAboutPackagedImages(parsed.about);
    if (dests.length > 0 || wantedImages.length > 0) {
      const restored = await dataUploadService.restorePoiDocuments(session.zipPath, dests, { warnUnreferenced: false, images: wantedImages });
      aboutImages = restored.images;
      onPoiRestored({ createdPoiUids: restored.createdPoiUids, cleanupAssets: restored.cleanupAssets });
      byDest = restored.byDest;
      poiSourceCount = restored.createdPoiUids.length;
      if (restored.warnings.length > 0) console.warn('[AppImportService] POI restore warnings:', restored.warnings);
    }
    for (const [slug, kept] of mapPoisKept) {
      const p = prepared.get(slug)!;
      if (collectManagedPoiDests(kept).length > 0) (p.mapData as any).pois = rewriteManagedPois(kept, byDest);
      else (p.mapData as any).pois = kept;
    }
    const appPois = collectManagedPoiDests(appPoisKept).length > 0 ? rewriteManagedPois(appPoisKept, byDest) : appPoisKept;
    this.interruptionPoint(token);
    reporter.update(++step);

    // ---- ベースマップ・地図の登録 ----
    const resolved: ResolvedRef[] = [];
    const summary: AppImportSummaryItem[] = [];
    for (const index of parsed.refs.keys()) {
      const item = plan.items[index];
      this.interruptionPoint(token);
      const choice = choiceOf.get(item.key);
      if (item.status === 'missing') { resolved.push(null); continue; }
      if (item.kind === 'map') {
        if (item.status === 'local' || choice === 'existing') {
          const local = await SqliteDataService.findMapBySlug(item.slug);
          if (!local) throw 'Changed';
          resolved.push({ kind: 'map', uid: local.uid, slug: local.slug });
          summary.push({ kind: 'map', slug: item.slug, savedSlug: local.slug, action: 'existing' });
        } else {
          const placed = await this.placeMap(prepared.get(item.slug)!, item, choice, undo, saveFolder, post).catch((e: unknown) => { throw e === 'Exist' ? 'ExistMap' : e; });
          resolved.push({ kind: 'map', uid: placed.uid, slug: placed.slug });
          summary.push({ kind: 'map', slug: item.slug, savedSlug: placed.slug, action: placed.action });
        }
      } else {
        if (item.status === 'local' || choice === 'existing') {
          const local = (await SqliteDataService.listBaseMaps()).find((b: any) => b.mapID === item.slug);
          if (!local) throw 'Changed';
          resolved.push({
            kind: 'basemap', uid: local.uid, slug: local.mapID,
            // 役割は手元のマスタではなく、ZIP の maps/<名前>.json の maptype から（ZIP に無いときだけ、手元のマスタの値）
            role: analysis.baseMapRoles.get(item.slug) ?? (local.data?.maptype === 'overlay' ? 'overlay' : 'base'),
            builtin: local.scope === 'builtin',
          });
          summary.push({ kind: 'basemap', slug: item.slug, savedSlug: local.mapID, action: 'existing', ...(local.scope === 'builtin' ? { builtin: true as const } : {}) });
        } else {
          const placed = await this.placeBaseMap(settingFiles.get(item.slug)!, item, choice, workFolder, undo, saveFolder);
          resolved.push({ kind: 'basemap', uid: placed.uid, slug: placed.slug, role: placed.role, builtin: false });
          summary.push({ kind: 'basemap', slug: item.slug, savedSlug: placed.slug, action: placed.action });
        }
      }
      reporter.update(++step);
    }

    // ---- スプラッシュ ----
    let splashName: string | undefined;
    if (splashInZip) {
      const ext = lowerExtOf(splashInZip);
      if (ext) {
        splashName = newSplashName(ext);
        const dest = path.join(saveFolder, 'img', splashName);
        await fs.ensureDir(path.dirname(dest));
        await fs.copy(path.join(workFolder, 'img', splashInZip), dest);
        undo.steps.push(async () => { await fs.remove(dest); });
      }
    }
    this.interruptionPoint(token);
    reporter.update(step + 1);

    // ---- アプリ文書の組み立てと確定 ----
    const requestedSlug = parsed.appID;
    const existingApp = appChoice === 'overwrite' ? await SqliteDataService.findAppBySlug(requestedSlug) : null;
    if (appChoice === 'overwrite' && !existingApp) throw 'Changed';
    const appSlug = existingApp ? existingApp.slug : await resolveImportSlug(requestedSlug);
    if (appSlug === null) throw 'ExistApp';
    const document = composeImportedAppDocument({
      parsed, slug: appSlug, resolved, pois: appPois, splashName, aboutImages, pwaManifest: analysis.pwaManifest, viewer: analysis.viewer,
    });
    if (existingApp) {
      // 上書きで置き換わる古いアプリが持っていた POI ソース。画像（スプラッシュ・PWA のアイコン）は消さない（複製したアプリが同じ名前の画像を共有しており、通常のアプリの削除も画像を消さない）。確定した後に片付ける
      for (const uid of poiUidsOf(existingApp.pois)) post.oldPoiUids.add(uid);
    }
    // 確定の直前。ここまでに中断が受理されていたら確定せず戻す。確定したら、以後の中断は受理しない（済んだ作業を捨てない）
    if (!token.tryCommit()) throw INTERRUPTED;
    let appUid: string;
    if (existingApp) {
      appUid = existingApp.uid;
      await SqliteDataService.upsertApp(appUid, appSlug, document);
      undo.steps.push(async () => { await SqliteDataService.upsertApp(existingApp.uid, existingApp.slug, existingApp); });
    } else {
      try {
        ({ uid: appUid } = await SqliteDataService.createApp(appSlug, document));
      } catch (e: any) {
        if (e?.kind === 'slug-reservation-conflict' || /^Slug already in use: /.test(String(e?.message ?? ''))) throw 'ExistApp';
        throw e;
      }
      const createdUid = appUid;
      undo.steps.push(async () => { await SqliteDataService.deleteApp(createdUid); });
    }
    reporter.update(toExtract.length + importing.length + 4);

    return {
      result: 'Success',
      app: { uid: appUid, slug: appSlug, requestedSlug, action: existingApp ? 'overwritten' : 'created' },
      items: summary,
      poiSources: poiSourceCount,
      missing: view.missing,
      viewerSettings: analysis.viewer ? 'restored' : 'defaulted',
    };
  }

  /**
   * 成功の後の片付け。上書きで要らなくなった古い物（アプリが使っていた POI ソース）を消す。画像は消さない。
   * POI ソースは、ほかのアプリ・地図がまだ参照しているものは消さない。消せなくても取り込みは成功している
   */
  private async cleanupAfterOverwrite(post: PostCommit): Promise<void> {
    for (const uid of post.oldPoiUids) {
      try {
        if ((await SqliteDataService.findPoiSourceReferences(uid)).length === 0) await SqliteDataService.deletePoiSource(uid);
      } catch (e) {
        console.warn('[AppImportService] could not remove an old POI source', uid, e);
      }
    }
  }

  /** 退ける（上書きのとき、古い物を隣の名前へ寄せる。成功したら消す・失敗したら戻す） */
  private async retire(undo: UndoStack, target: string): Promise<void> {
    if (!(await fs.pathExists(target))) return;
    const to = `${target}${RETIRED_SUFFIX}`;
    await fs.remove(to);
    await fs.rename(target, to);
    undo.retired.push({ from: target, to });
  }

  private async placeMap(
    prepared: PreparedMap,
    item: AppImportItem,
    choice: ImportChoice | undefined,
    undo: UndoStack,
    saveFolder: string,
    post: PostCommit,
  ): Promise<{ uid: string; slug: string; action: 'created' | 'overwritten' }> {
    const tx: MapImportTx = { placedPaths: [] };
    if (choice === 'overwrite') {
      const existing = await SqliteDataService.findMapBySlug(item.slug);
      if (!existing) throw 'Changed';
      const uid: string = existing.uid;
      for (const poiUid of poiUidsOf(existing.pois)) post.oldPoiUids.add(poiUid);
      // 古いタイル・サムネイル・原画像を退けてから、新しい物を置く
      await this.retire(undo, path.join(saveFolder, 'tiles', uid));
      await this.retire(undo, path.join(saveFolder, 'tmbs', `${uid}.jpg`));
      const thumb512 = thumb512PathFor(thumb52PathFor(uid, 'jpg'));
      if (thumb512) await this.retire(undo, path.join(saveFolder, thumb512));
      const originalsDir = path.join(saveFolder, 'originals');
      if (await fs.pathExists(originalsDir)) {
        for (const name of await fs.readdir(originalsDir)) {
          if (isOwnedBy(name, uid)) await this.retire(undo, path.join(originalsDir, name));
        }
      }
      // 巻き戻し: 置いた新しい物を消し、地図の中身を元へ戻す（退けた物は rollback が戻す）
      undo.steps.push(async () => {
        const residue = await dataUploadService.compensate({ placedPaths: tx.placedPaths });
        await SqliteDataService.upsertMap(uid, existing.slug, existing);
        return residue;
      });
      await dataUploadService.placeExtractedMap(prepared, existing.slug, tx, { existingUid: uid });
      return { uid, slug: existing.slug, action: 'overwritten' };
    }
    const slug = await resolveImportSlug(prepared.mapID);
    if (slug === null) throw 'ExistMap';
    undo.steps.push(() => dataUploadService.compensate({ placedPaths: tx.placedPaths, mapUid: tx.mapUid }));
    const uid = await dataUploadService.placeExtractedMap(prepared, slug, tx);
    return { uid, slug, action: 'created' };
  }

  private async placeBaseMap(
    setting: Record<string, unknown>,
    item: AppImportItem,
    choice: ImportChoice | undefined,
    workFolder: string,
    undo: UndoStack,
    saveFolder: string,
  ): Promise<{ uid: string; slug: string; role: 'base' | 'overlay'; action: 'created' | 'overwritten' }> {
    const overwrite = choice === 'overwrite';
    const existing = overwrite
      ? (await SqliteDataService.listBaseMaps()).find((b: any) => b.mapID === item.slug && b.scope === 'user')
      : undefined;
    if (overwrite && !existing) throw 'Changed';
    const slug = overwrite ? (existing as any).mapID as string : await resolveImportSlug(item.slug);
    if (slug === null) throw 'ExistBaseMap';
    const uid: string = overwrite ? (existing as any).uid : randomUUID();
    const { data, role } = baseMapDataFromSettingFile(setting, slug, BASE_MAP_LANG_KEYS);

    // サムネイル: ZIP の tmbs/<名前>.<拡張子>（と 512px）を、置き場の tmbs/<uid>.<拡張子> へ。組み込みの画像（basemap_icons/）はそのまま
    const placed: string[] = [];
    if (overwrite) {
      const tmbsDir = path.join(saveFolder, 'tmbs');
      const tmbNames = (await fs.pathExists(tmbsDir)) ? await fs.readdir(tmbsDir) : [];
      for (const name of tmbNames) {
        if (!isOwnedBy(name, uid)) continue;
        await this.retire(undo, path.join(tmbsDir, name));
        const name512 = thumb512PathFor(`tmbs/${name}`);
        if (name512) await this.retire(undo, path.join(saveFolder, name512));
      }
      await this.retire(undo, path.join(saveFolder, 'merc', uid));
    }
    const thumbnail = typeof setting.thumbnail === 'string' ? setting.thumbnail : '';
    const tmb = /^tmbs\/([A-Za-z0-9_-]+)\.([A-Za-z0-9]{1,5})$/.exec(thumbnail);
    if (tmb && tmb[1] === item.slug) {
      const rel = thumb52PathFor(uid, tmb[2]);
      const from = path.join(workFolder, thumbnail);
      if (await fs.pathExists(from)) {
        const to = path.join(saveFolder, rel);
        await fs.ensureDir(path.dirname(to));
        await fs.copy(from, to);
        placed.push(to);
        const rel512From = thumb512PathFor(thumbnail);
        const rel512To = thumb512PathFor(rel);
        if (rel512From && rel512To && (await fs.pathExists(path.join(workFolder, rel512From)))) {
          await fs.copy(path.join(workFolder, rel512From), path.join(saveFolder, rel512To));
          placed.push(path.join(saveFolder, rel512To));
        }
        data.thumbnail = rel;
      } else {
        delete data.thumbnail;
      }
    } else if (!(thumbnail.startsWith('basemap_icons/') && !thumbnail.includes('..'))) {
      delete data.thumbnail;
    }
    // merc のタイルは merc/<マスタの uid>/ に置く
    if (data.kind === 'merc') {
      const from = path.join(workFolder, 'merc', item.slug);
      if (await fs.pathExists(from)) {
        const to = path.join(saveFolder, 'merc', uid);
        await fs.ensureDir(path.dirname(to));
        await fs.move(from, to, { overwrite: true });
        placed.push(to);
      }
    }
    const previous = existing ? { slug: (existing as any).mapID as string, data: (existing as any).data } : null;
    // 巻き戻し: 置いた物を消す。新規ならマスタの行も消す。上書きなら中身を元へ戻す（退けた物は rollback が戻す）
    undo.steps.push(async () => {
      const residue = await dataUploadService.compensate({ placedPaths: placed });
      // 戻しは保存の検査（帰属表記など）を通さない。元の定義をそのまま書き戻す
      if (previous) await SqliteDataService.restoreUserBaseMapData(uid, previous.data);
      else await SqliteDataService.deleteUserBaseMap(uid);
      return residue;
    });
    const tms = { ...data };
    delete tms.mapID;
    await SqliteDataService.saveUserBaseMap(overwrite ? { uid, slug, tms } : { uid, slug, tms, create: true });
    return { uid, slug, role, action: overwrite ? 'overwritten' : 'created' };
  }
}

export default new AppImportService();
