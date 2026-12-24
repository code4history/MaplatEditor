// アプリの ZIP のインポートで renderer と main がやり取りする型。electron に依存しない（renderer から import できる）。
// 実装は electron/services/AppImportService.ts。

export type ImportChoice = 'overwrite' | 'alias' | 'existing';
export type AppImportChoice = 'overwrite' | 'alias';

export interface AppImportItem {
  /** `map:<slug>` / `basemap:<slug>`。決定（decisions.items）のキー */
  key: string;
  kind: 'map' | 'basemap';
  /** ZIP の中の名前（slug） */
  slug: string;
  /** 表示名（ZIP の地図・ベースマップの title。無ければ空） */
  title: string;
  /**
   * new      … 手元に同じ ID が無く、ZIP が持っている（新しく登録する）
   * conflict … 手元に同じ ID があり、ZIP も持っている（扱いを選ぶ）
   * local    … ZIP は持たず、手元に同じ ID がある（手元のものを使う）。組み込みのベースマップもここ
   * missing  … ZIP にも手元にも無い（欠けている）
   */
  status: 'new' | 'conflict' | 'local' | 'missing';
  /** 選べる扱い。空なら選ばせない */
  choices: ImportChoice[];
  defaultChoice?: ImportChoice;
  /** ZIP にタイル・サムネイルが同梱されていない（登録はできるが、表示に使えない） */
  notes: Array<'tiles-missing' | 'thumbnail-missing'>;
}

export interface AppImportMissing {
  kind: 'map' | 'basemap' | 'poi' | 'image';
  name: string;
}

export interface AppImportPlan {
  app: {
    appID: string;
    title: string;
    status: 'new' | 'conflict';
    choices: AppImportChoice[];
    defaultChoice: AppImportChoice;
  };
  items: AppImportItem[];
  poi: { documents: number };
  missing: AppImportMissing[];
}

export interface AppImportDecisions {
  app?: AppImportChoice;
  items?: Record<string, ImportChoice>;
  /** 欠けている参照があっても取り込む（欠けたまま。あとから足せば参照が戻る） */
  allowMissing?: boolean;
}

export type AppImportInspectResult =
  | { result: 'Canceled' }
  | { result: 'Error'; err: string; errEntry?: string }
  | { result: 'Ready'; sessionId: string; plan: AppImportPlan; fileName: string };

export interface AppImportSummaryItem {
  kind: 'map' | 'basemap';
  /** ZIP の中の名前 */
  slug: string;
  /** 登録された名前（別名で取り込んだとき slug と違う） */
  savedSlug: string;
  action: 'created' | 'overwritten' | 'existing';
  /** 組み込みのベースマップ（手元のものを使うのが当然なので、結果の知らせには出さない） */
  builtin?: true;
}

export type AppImportRunResult =
  | {
      result: 'Success';
      app: { uid: string; slug: string; requestedSlug: string; action: 'created' | 'overwritten' };
      items: AppImportSummaryItem[];
      poiSources: number;
      missing: AppImportMissing[];
    }
  | { result: 'Canceled'; residue?: unknown[] }
  | { result: 'Error'; err: string; errEntry?: string; residue?: unknown[] };

