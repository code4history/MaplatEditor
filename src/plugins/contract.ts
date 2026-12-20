// Editor の画面の差し込み口の、実行時の契約（型だけ。import に副作用を持たせない）。
//
// プラグインは、manifest の contributes.editor に宣言（値）を書き、登録のときに実装（関数の組）を渡す。
// 実装の関数はすべて Promise を返し、引数と返り値は JSON の値だけにする（素の組・配列・文字列・有限の数・
// 真偽・null。返り値の中に undefined の欄・Date・Map などが 1 つでも在ると、ホストはその答えの全部を捨てる）
// （同じ契約を、同じプロセスの中のプラグインと、別のプロセスへ中継するプラグインの両方に使うため）。
//
// Editor の画面を取り込むホストは、このファイルを型として読む（写しを作らない）。
// manifest の宣言の型も、ここから読める。
import type { Localized } from "@maplat/core/common";
import type { PluginManifest } from "./coreManifestTypes.bridge";

export type { Localized } from "@maplat/core/common";
export type {
  EditorActionDeclaration,
  EditorContributions,
  EditorSourceDeclaration,
  PluginManifest,
} from "./coreManifestTypes.bridge";

// ---------------------------------------------------------------------------
// 登録の表
// ---------------------------------------------------------------------------

export type EditorPluginState = "checking" | "active" | "blocked";

/**
 * 表が付ける符号。デスクトップの zip のプラグインの署名・失効・差し戻し・無効化は
 * main が止め、表まで来ないので、ここには無い。
 */
export type EditorPluginBlockCode =
  | "invalid-manifest" // 形・宣言と実装の食い違い
  | "host-version" // requires.host を満たさない
  | "duplicate"
  | "entitlement" // 検証器が不許可にした（細部は verdict）
  | "no-verifier"; // entitlement があるのに検証器が無い

export interface EditorPluginEntry {
  /** 登録ごとに表が採番する。同じ id を登録し直すと変わる */
  key: string;
  id: string;
  manifest: PluginManifest;
  state: EditorPluginState;
  block?: { code: EditorPluginBlockCode; verdict?: EntitlementDenied };
}

export interface EditorPluginHostApi {
  /** run の間だけ効く。知らない・終わった invocationId は黙って捨てる */
  reportProgress(
    invocationId: string,
    progress: { message: Localized; percent?: number },
  ): void;
}

export interface EditorPluginRegistry {
  register(manifest: PluginManifest, impl: EditorPluginImpl): () => void;
  subscribe(listener: () => void): () => void;
  list(): EditorPluginEntry[];
  setEntitlementVerifier(verifier: EntitlementVerifier | null): void;
  readonly host: EditorPluginHostApi;
}

export interface EditorPluginImpl {
  actions?: Record<string, EditorActionImpl>;
  sources?: Record<string, EditorSourceImpl>;
  exportHooks?: EditorExportHooksImpl;
}

// ---------------------------------------------------------------------------
// actions
// ---------------------------------------------------------------------------

export type EditorActionPlace = "mapEdit.header" | "assetList.row" | "mapList.row";

export interface EditorTarget {
  kind: "map" | "asset";
  uid: string;
}

export type EditorActionAvailability = true | false | { disabled: Localized };
export type EditorResult = { ok: true } | { err: Localized };

export interface EditorActionImpl {
  /** キーは uid。答えの無い uid は false */
  canRun(targets: EditorTarget[]): Promise<Record<string, EditorActionAvailability>>;
  run(args: {
    invocationId: string;
    targets: EditorTarget[];
    locale: string;
  }): Promise<EditorResult>;
}

// ---------------------------------------------------------------------------
// sources
// ---------------------------------------------------------------------------

export type EditorSourcePlace = "mapImage" | "asset" | "iiifImport";

export interface EditorSourceItem {
  id: string;
  title: string;
  thumbnailUrl: string | null;
  width: number;
  height: number;
  publishable: boolean;
}

export interface EditorSourceList {
  list(args: { q?: string; cursor?: string; locale: string }): Promise<{
    items: EditorSourceItem[];
    next?: string;
    truncated?: boolean;
  }>;
}

export interface MapImagePickResult {
  delivery: { type: "iiifImage"; url: string };
  width: number;
  height: number;
  warnings?: Localized[];
}

export interface MapImageSourceImpl extends EditorSourceList {
  pick(
    id: string,
    context: { mapUid: string; locale: string },
  ): Promise<MapImagePickResult | { err: Localized }>;
}

export interface AssetSourceImpl extends EditorSourceList {
  pick(id: string, context: { locale: string }): Promise<{ uid: string } | { err: Localized }>;
}

export interface IiifImportSourceImpl extends EditorSourceList {
  pick(id: string, context: { locale: string }): Promise<{ url: string } | { err: Localized }>;
}

export type EditorSourceImpl = MapImageSourceImpl | AssetSourceImpl | IiifImportSourceImpl;

// ---------------------------------------------------------------------------
// exportHooks（契約だけ。この版のホストは呼ばない）
// ---------------------------------------------------------------------------

export interface EditorExportTarget {
  kind: "map" | "app";
  uid: string;
}

export type EditorExportOption =
  | { key: string; type: "boolean"; label: Localized; help?: Localized; default: boolean }
  | {
      key: string;
      type: "select";
      label: Localized;
      help?: Localized;
      choices: Array<{ value: string; label: Localized }>;
      default: string;
    };

export type EditorExportVerdict =
  | { result: "pass" }
  | { result: "warn"; items: Localized[] }
  | { result: "block"; items: Localized[] };

export interface EditorExportHooksImpl {
  options(target: EditorExportTarget): Promise<EditorExportOption[]>;
  validate(args: {
    target: EditorExportTarget;
    pluginOptions: Record<string, boolean | string>;
    locale: string;
  }): Promise<EditorExportVerdict>;
}

// ---------------------------------------------------------------------------
// 権利
// ---------------------------------------------------------------------------

export type EntitlementDenyCode =
  | "no-license" | "expired" | "not-included" // デスクトップ
  | "plan" | "role" // 同じプロセスの中でプラグインを登録するホスト
  | "unavailable"; // 確かめられなかった

export interface EntitlementDenied {
  allowed: false;
  code: EntitlementDenyCode;
  detail?: Localized;
}

export type EntitlementVerdict = { allowed: true } | EntitlementDenied;

export interface EntitlementVerifier {
  verify(request: {
    pluginId: string;
    productId: string;
    requiredEntitlement: string;
  }): Promise<EntitlementVerdict>;
  /** 権利が変わったら知らせる。表が確かめ直す */
  subscribe?(listener: () => void): () => void;
}
