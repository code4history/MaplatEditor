// サムネイル置換の**単一実装**。
//
// 地図管理（MapEdit.vue）とベースマップ管理（BaseMapEdit.vue）は、これまで構造が同型の
// 置換ロジックを 2 本持っていた（プレビュー state / nonce / refreshThumbnails /
// replaceThumbnail / エラー）。同一扱いの処理は「挙動を似せる」のではなく**同一実装へ寄せる**
// （人間の恒久指示・由来）ため、本モジュールへ集約し、差分だけをホストが注入する。
//
// 【確定した意味論】（UI にも同じ言葉で出す。issue #83 の方針）
//   規則 サムネイルの置換は**他の編集操作と同じ下書き編集**である。置換した画像は保存に
//            よってだけファイル（`tmbs/`）へ書き出される。undo / redo で戻せる。保存せずに
//            破棄すれば置換も破棄される（確定までファイルを一切作らないため、残るファイルも
//            孤児画像も無い）。状態の形と保存時の埋め戻しは thumbnailEditState.ts が定義する。
//   規則 文書が「どのファイルをサムネイルとするか」を保持している場合（ベースマップの
//            `thumbnail`）、その**指し先の移動も同じ履歴 1 段**に載せる（1 commit = 1 undo）。
//            52px を書き出す置換のときだけ指し先を動かす（規則 U）。
//   規則 書き込み先のキーが確定していないときは置換ボタンを disabled にして理由を示す。
//            無言の no-op にしない。
//
// 【不変条件 INV-T】52px の所在（`rel52()`）が正本であり、512px の所在は
// `thumb512PathFor(rel52())` からのみ導く。**このモジュールを含め、512px パスの文字列を
// 手で組み立ててはならない**（WebP 化で置いた拡張子の単一変化点を迂回してしまうため）。
// 確定待ちペアの書き出し先も同様に、main 側が `thumb52PathFor` / `thumb512PathFor` から
// 導いた `target52` を返す形で受け取る。
import { computed, ref, type ComputedRef, type Ref, type WritableComputedRef } from "vue";
import type { ThumbnailWrite, ThumbnailWriteResult } from "../types/thumbnailWrite";
import i18next from "i18next";
import { thumb512PathFor } from "../utils/thumbnailPaths";
import {
  buildThumbnailEditPair,
  type ThumbnailCommitRecord,
  type ThumbnailEditPair,
} from "./thumbnailEditState";

export interface ThumbnailReplaceHost {
  /**
   * 52px の**現在の所在**（saveFolder 相対）。**表示解決の入力専用**である。
   *   - プレビュー（52px / 512px）の解決に使う（確定待ちペアがある側はペアの実体を優先する）
   *   - exists52 の判定に使う
   * **規則 T3 のゲートには使わない。** null は「まだ 52px が置かれていない」を意味するだけで、
   * 「置換できない」を意味しない（新規ベースマップは thumbnail 空のまま置換できる）。
   */
  rel52: () => string | null;
  /**
   * 置換の**書き込み先キーと拡張子**。null = キー未確定。
   * **規則 T3 のゲートはこの 1 つだけに依存する**。
   * `copy512From` は 52px 単独置換のとき、512px の実体を引き継ぐ元の 52px パス
   * （issue #192。書き込み先が他者のファイルから自分の uid 名へ変わる場合だけ設定される）。
   * 実体の書き出しは保存時。ここでは宛先だけを決める。
   */
  writeTarget: () => { fileKey: string; ext: string; copy512From?: string } | null;
  /** キー未確定の理由（i18n 済み文言）。writeTarget() が null のときだけ使う */
  disabledReason: () => string;
  /**
   * derive52 チェックボックスを強制 ON にするか。
   * `exists52` は本モジュールが算出して**引数で渡す**（ホストは自前で解決しない）。
   */
  forceDerive52: (ctx: { exists52: boolean }) => boolean;
  /**
   * 52px プレビューの**生 URL を保持する ref**（任意）。
   *   - 与えた場合: この ref を生 URL の正本として `?v=` を付けて表示し、確定待ちペアが
   *     無い側の表示に使う。`rel52()` からの再解決は行わない
   *   - 与えない場合: `rel52()` から毎回 `fileUrl` で解決する
   * ベースマップは**与える**（一覧 IPC が持つレガシー補完 `tmbs/{mapID}_menu.jpg` を温存する
   * 決定を壊さないため）。地図は与えない。
   */
  raw52UrlRef?: Ref<string | null>;
  /**
   * 置換 1 回が新しい**履歴 1 段**として確定するときに呼ばれる。
   * ホストは「文書（指し先）の変更 + サムネイル確定待ち状態」を **1 commit** で履歴へ積むこと
   * （capture は `captureState()` から自動で載る）。`pointer52` は規則 U で動かすべき 52px の
   * 新しい所在（null = 動かさない）。地図は指し先を持たないため無視してよい。
   */
  onEdited: (info: { pointer52: string | null }) => void;
  /**
   * 保存の確定書き込みが終わったときに呼ばれ、履歴の「ファイルの現物」を
   * 書き換えた前の実体へ埋め戻す（fill。thumbnailEditState.ts の規約）。
   */
  onCommitted?: (record: ThumbnailCommitRecord) => void;
}

export interface ThumbnailReplace {
  thumbnail512Url: ComputedRef<string | null>;
  thumbnail52Url: ComputedRef<string | null>;
  thumbnailError: Ref<string>;
  thumbnailNonce: Ref<number>;
  /**
   * 52px が実効的に存在するか（ファイルの実体、または確定待ちペアの 52px）。
   * **所有権は本モジュールにある**。派生強制（forceDerive52）の判定に使う。
   */
  exists52: ComputedRef<boolean>;
  /** v-model 用。derive52Forced が真なら常に true を返し set を無視する */
  derive52Model: WritableComputedRef<boolean>;
  derive52Forced: ComputedRef<boolean>;
  /** 規則 T3。`writeTarget() === null` と等価 */
  replaceDisabled: ComputedRef<boolean>;
  replaceDisabledReason: ComputedRef<string>;
  refreshThumbnails: () => Promise<void>;
  replaceThumbnail: (kind: "512" | "52") => Promise<void>;
  /** 履歴の capture に載せる確定待ち状態（ホストの履歴状態の一部として運ぶ） */
  captureState: () => ThumbnailEditPair | null;
  /** 履歴の restore（undo / redo / 下書き復元）で確定待ち状態を戻す */
  restoreState: (state: ThumbnailEditPair | null | undefined) => void;
  /** ベースマップでは文書と同じ IPC に渡し、その保存が成功してから履歴を確定する。 */
  prepareCommit: () => {
    args: ThumbnailWrite;
    commitPending: (result: ThumbnailWriteResult) => Promise<void>;
  } | null;
  /** 保存成功時に確定待ちの実体をファイルへ書き出す（無いときは no-op） */
  commitPending: () => Promise<void>;
}

export function useThumbnailReplace(host: ThumbnailReplaceHost): ThumbnailReplace {
  /** 確定待ちの置換結果。履歴 1 段と対で動き、undo/redo ごとに入れ替わる */
  const pending = ref<ThumbnailEditPair | null>(null);
  // ファイル側の解決結果（確定待ちペアが無い側の表示に使う）
  const resolved512Url = ref<string | null>(null);
  // ホストが raw52UrlRef を与えない場合の受け皿（地図側）。与えた場合はそちらが正本。
  const ownRaw52Url = ref<string | null>(null);
  const raw52Url = host.raw52UrlRef ?? ownRaw52Url;
  const ownsRaw52 = host.raw52UrlRef === undefined;
  const resolved52Exists = ref(false);
  const thumbnailError = ref("");
  // ファイルの表示に付ける cache buster（?v={nonce}）。確定待ちペアの data URL には付けない。
  const thumbnailNonce = ref(0);
  // 「512px から 52px も作成する」チェックボックス（既定 ON）
  const derive52FromUpload = ref(true);

  const withCacheBuster = (url: string | null): string | null =>
    url ? `${url}?v=${thumbnailNonce.value}` : null;

  const thumbnail512Url = computed<string | null>(() =>
    pending.value?.bytes512 ?? withCacheBuster(resolved512Url.value),
  );
  const thumbnail52Url = computed<string | null>(() =>
    pending.value?.bytes52 ?? withCacheBuster(raw52Url.value),
  );

  const exists52 = computed<boolean>(
    () => pending.value?.bytes52 != null || resolved52Exists.value,
  );

  const derive52Forced = computed(() => host.forceDerive52({ exists52: exists52.value }));
  const derive52Model = computed<boolean>({
    get: () => (derive52Forced.value ? true : derive52FromUpload.value),
    set: (value: boolean) => { derive52FromUpload.value = value; },
  });

  // 規則 T3。rel52() を混ぜてはならない（混ぜると thumbnail 空の新規ベースマップで
  // 置換が塞がれ、サムネイルの e2e が RED になる＝機能が落ちる）
  const replaceDisabled = computed(() => host.writeTarget() === null);
  const replaceDisabledReason = computed(() => (replaceDisabled.value ? host.disabledReason() : ""));

  async function refreshThumbnails(): Promise<void> {
    const rel52 = host.rel52();
    try {
      // 512px の所在は派生規約の単一関数からのみ導く（INV-T）
      const rel512 = rel52 ? thumb512PathFor(rel52) : null;
      const url512 = rel512 ? await window.appAssets.fileUrl(rel512) : null;
      resolved512Url.value = url512;
    } catch {
      resolved512Url.value = null;
    }
    try {
      const url52 = rel52 ? await window.appAssets.fileUrl(rel52) : null;
      // exists52 の所有権は本モジュールにある。ホストは forceDerive52 の引数として受け取る
      resolved52Exists.value = !!url52;
      if (ownsRaw52) ownRaw52Url.value = url52;
    } catch {
      resolved52Exists.value = false;
      if (ownsRaw52) ownRaw52Url.value = null;
    }
  }

  async function replaceThumbnail(kind: "512" | "52"): Promise<void> {
    const target = host.writeTarget();
    // 規則 T3 / 規則 書き込み先キーが未確定なら 1 バイトも書かない。
    // UI 側はこの状態でボタンを disabled にして理由を常時表示しているため通常は到達しないが、
    // 「無言の no-op」を残さないために理由を出す。
    if (!target) { thumbnailError.value = host.disabledReason(); return; }
    thumbnailError.value = "";
    const derive52 = kind === "512" ? derive52Model.value : false;
    try {
      // 描画（長辺 512px / 52px へ縮小し、宛先拡張子の形式で符号化）までを main が行い、
      // data URL で受け取る。**ファイルへは書かない**（保存時に writeThumbnailPair が書く）
      const rendered = await window.appAssets.pickMapThumbnailPair(
        target.fileKey, kind, derive52, target.ext,
      );
      if (rendered?.err || !rendered.target52) {
        if (rendered?.err !== "Canceled") thumbnailError.value = i18next.t("appedit.error_invalid_image");
        return;
      }
      // 規則 U: **この呼び出しが 52px の実体を用意したときだけ**指し先を動かす。
      // kind='512' かつ derive52 OFF では 52px を作らないため動かさない（512px を掴んではならない）。
      const next = buildThumbnailEditPair(pending.value, {
        target52: rendered.target52,
        bytes52: rendered.dataUrl52 ?? null,
        bytes512: rendered.dataUrl512 ?? null,
        copy512From: kind === "52" ? target.copy512From : undefined,
      });
      pending.value = next;
      const pointer52 = next.bytes52 && next.target52 !== host.rel52() ? next.target52 : null;
      // ホストはここで履歴 1 段を積む（指し先の移動と置換結果を同じ段へ）
      host.onEdited({ pointer52 });
    } catch (cause) {
      console.error("Failed to replace thumbnail", cause);
      thumbnailError.value = i18next.t("appedit.error_invalid_image");
    } finally {
      // 置換後は nonce を上げてファイル側の表示を強制再読込（確定待ち data URL は毎回新しい文字列）
      thumbnailNonce.value++;
      await refreshThumbnails();
    }
  }

  const captureState = (): ThumbnailEditPair | null => pending.value;

  const restoreState = (state: ThumbnailEditPair | null | undefined): void => {
    pending.value = state ?? null;
    // 履歴の restore ごとにプレビューを解決し直す（データ URL 側は computed が即時に追随する）
    void refreshThumbnails();
  };

  function prepareCommit() {
    const pair = pending.value;
    if (!pair) return null;
    const args: ThumbnailWrite = {
      target52: pair.target52,
      dataUrl52: pair.bytes52,
      dataUrl512: pair.bytes512,
      copy512From: pair.copy512From,
      delete52: pair.missing52 === true && pair.bytes52 === null,
      delete512: pair.missing512 === true && pair.bytes512 === null,
    };
    // IPC の応答までに別の編集が入っても、送った段の実体を基準に履歴を更新する。
    async function commitPending(result: ThumbnailWriteResult): Promise<void> {
      if (result.err) throw new Error(result.err);
      host.onCommitted?.({
        target52: args.target52,
        replaced52: result.replaced52 ?? null,
        replaced512: result.replaced512 ?? null,
        committed52: args.delete52 ? null : args.dataUrl52 ?? undefined,
        committed512: args.delete512 ? null : args.dataUrl512 ?? undefined,
        missing52: result.missing52,
        missing512: result.missing512,
      });
      thumbnailNonce.value++;
      await refreshThumbnails();
    }
    return { args, commitPending };
  }

  async function commitPending(): Promise<void> {
    const commit = prepareCommit();
    if (commit) await commit.commitPending(await window.appAssets.writeMapThumbnailPair(commit.args));
  }

  return {
    thumbnail512Url,
    thumbnail52Url,
    thumbnailError,
    thumbnailNonce,
    exists52,
    derive52Model,
    derive52Forced,
    replaceDisabled,
    replaceDisabledReason,
    refreshThumbnails,
    replaceThumbnail,
    captureState,
    restoreState,
    prepareCommit,
    commitPending,
  };
}
