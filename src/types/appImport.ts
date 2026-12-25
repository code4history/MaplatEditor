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
  /** envelope-dropped … ZIP の利用範囲の形が正しくない（頂点 3〜256・経緯度の範囲内でない）ため、利用範囲は取り込まない。手元のものを使う場合でも、ZIP 側に落とした値があったことを知らせる */
  notes: Array<'tiles-missing' | 'thumbnail-missing' | 'envelope-dropped'>;
  /** 組み込みのベースマップ（ZIP が定義を持っていても、既存のものを使う） */
  builtin?: true;
}

export interface AppImportMissing {
  kind: 'map' | 'basemap' | 'poi' | 'image';
  name: string;
}

/**
 * ZIP が参照する POI の文書 1 つ。owners は、それを参照するもの（`app` またはアプリの地図の key）。
 * 「既存のものを使う」を選んだ地図の POI は取り込まないので、数えるのも欠けとするのも、取り込む側が参照するものだけ
 */
export interface AppImportPoiEntry {
  name: string;
  /** ZIP に文書が入っている */
  present: boolean;
  owners: string[];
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
  poi: { entries: AppImportPoiEntry[] };
  /** 地図・ベースマップ・画像の欠け（POI の欠けは poi.entries から選択に応じて導く: summarizeAppImportPlan） */
  missing: AppImportMissing[];
}

export interface AppImportDecisions {
  app?: AppImportChoice;
  items?: Record<string, ImportChoice>;
  /** 欠けている参照があっても取り込む（欠けたまま。あとから足せば参照が戻る） */
  allowMissing?: boolean;
}

/** 展開先の空きが足りないとき、画面に出す大きさ（「12.3 GiB」の形の固定文字列） */
export interface AppImportSpaceInfo {
  required: string;
  free: string;
}

export type AppImportInspectResult =
  | { result: 'Canceled' }
  | { result: 'Error'; err: string; errEntry?: string; errSpace?: AppImportSpaceInfo }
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
      /** 欠けたまま取り込んだもの（POI の文書は、その参照を外して取り込んでいる） */
      missing: AppImportMissing[];
      /** Viewer の設定（index.html にだけ書かれる値）を、ZIP から読み戻せたか。読めなければ既定にした */
      viewerSettings: 'restored' | 'defaulted';
    }
  | { result: 'Canceled'; residue?: unknown[] }
  | { result: 'Error'; err: string; errEntry?: string; errSpace?: AppImportSpaceInfo; residue?: unknown[] };

