// サムネイル置換の**確定待ち（下書き）状態**と、その履歴・保存の共通規約。
//
// 【意味論】（issue #83 の方針。地図とベースマップで同じ）
//   サムネイルの置換は**他の編集操作と同じ**下書き編集である。置換した画像は保存時にだけ
//   `tmbs/` へ書き出す（＝保存するまでファイルは変わらない）。undo / redo は履歴 1 段で
//   戻せる。保存せずに破棄すれば置換も破棄される（置換用のファイルを作らないため、
//   残るファイルも孤児画像も無い）。
//
// 【履歴 1 段が持つ形】`ThumbnailEditPair | null`
//   null    = この段に置換も無い（各サイズとも**ファイルの現物**が実効値）
//   ペア    = 各サイズの実効値が `bytesXX`（data URL）。null の側はファイルの現物のまま
//
// 【保存時の埋め戻し（fill）】保存は実効ペアをファイルへ書き出す。書き出す前には、
//   置き換える前のファイルの実体を捕まえる。書き出し後に「ファイルの現物」を意味する
//   null を、その捕まえた実体で埋め戻す（`fillThumbnailEditState`）。これを怠ると、
//   保存後に undo しても「ファイルの現物」が保存済みの新しい画像を指してしまい、
//   置換が undo できなくなる。ファイルが**無かった**側（新規作成された側）は null の
//   まま残す。その側の実効値は履歴の指し先（文書の thumbnail）の移動で決まり、
//   指し先ごと undo すれば元のプリセット等へ戻るため、実体の埋め戻しは要らない。
//
// 本モジュールは副作用なしの純関数のみを持つ（履歴機構そのものは各ホストの
// UndoStack が担う。二重実装をしない）。

/** 履歴 1 段が持つサムネイル置換の確定待ち状態 */
export interface ThumbnailEditPair {
  /**
   * 保存時に 52px を書き出す**相対パス**（`tmbs/{fileKey}.{ext}`。main 側が sanitize 済み）。
   * 512px の書き出し先は `thumb512PathFor(target52)` からのみ導く（INV-T）。
   */
  target52: string;
  /** 52px の実効画像（data URL）。null = 52px はファイルの現物のまま（保存でも書き換えない） */
  bytes52: string | null;
  /** 512px の実効画像（data URL）。null = 512px はファイルの現物のまま */
  bytes512: string | null;
  /** 確定時に上書きする前のファイルが存在しなかった側。undo 後の保存で削除する。 */
  missing52?: boolean;
  missing512?: boolean;
  /**
   * issue #192: 52px 単独置換で、宛先の 512px が無いときだけこの 52px の 512px を引き継ぐ元
   * （`tmbs/…` の相対パス）。コピーは保存時に行い、元ファイルは読むだけで書き換えない。
   */
  copy512From?: string;
}

/** 保存の確定書き込みの記録（履歴の埋め戻し・正規化の入力） */
export interface ThumbnailCommitRecord {
  /** 書き出した 52px の相対パス（ペアの target52 と一致する） */
  target52: string;
  /** 書き換える前にファイルが実在した 52px の実体（data URL）。無かったら null */
  replaced52: string | null;
  /** 同・512px */
  replaced512: string | null;
  /** 今回書き出した 52px の実体（data URL）。書かなかったら null / 未記録 */
  committed52?: string | null;
  /** 同・512px */
  committed512?: string | null;
  /** 上書き前に存在しなかった側。 */
  missing52?: boolean;
  missing512?: boolean;
}

/**
 * 置換 1 回の結果から「新しい履歴 1 段のペア」を作る。
 * 前の段が**同じ宛先**のペアのとき、置換しなかった側の実効値を引き継ぐ
 * （例: 52px を置換した後に 512px だけを置換しても、52px の実効値は先の置換のまま）。
 */
export function buildThumbnailEditPair(
  previous: ThumbnailEditPair | null | undefined,
  next: { target52: string; bytes52: string | null; bytes512: string | null; copy512From?: string },
): ThumbnailEditPair {
  const carry = previous && previous.target52 === next.target52 ? previous : null;
  const copy512From = next.copy512From ?? carry?.copy512From;
  return {
    target52: next.target52,
    bytes52: next.bytes52 ?? carry?.bytes52 ?? null,
    bytes512: next.bytes512 ?? carry?.bytes512 ?? null,
    ...(copy512From ? { copy512From } : {}),
  };
}

/**
 * 保存の確定書き込みの後、履歴 1 段を正規化する（同じ宛先の段だけを対象にする）。
 *   1. 「ファイルの現物」（null）だった側を、書き換える前に捕まえた実体へ埋め戻す。
 *      これを怠ると保存後に undo しても「ファイルの現物」が保存済みの新しい画像を指してしまい、
 *      置換が undo できなくなる。ファイルが**無かった**側は null のまま残す
 *      （その側の実効値は履歴の指し先の移動で決まり、指し先ごと undo すれば元へ戻る）。
 *   2. 今回書き出した実体と一致する側は null（＝ファイルの現物）へ寄せる。保存後は
 *      プレビューもファイルの所在から解決する（保存済みの内容と同一なので往復しても同じ）。
 */
export function fillThumbnailEditState(
  state: ThumbnailEditPair | null | undefined,
  record: ThumbnailCommitRecord,
): ThumbnailEditPair | null {
  const sameTarget = state && state.target52 === record.target52;
  const normalizeSide = (
    pairBytes: string | null,
    committed: string | null | undefined,
    replaced: string | null,
    missing: boolean,
  ): string | null => {
    const written = committed != null || replaced != null;
    if (!written) return pairBytes; // この側は書き換えていない
    if (committed != null && pairBytes === committed) return null; // 保存済みの実体 = ファイルの現物
    if (pairBytes === null) return missing ? null : replaced; // 元から無いファイルは「無い」を履歴に保持
    return pairBytes; // 別の実体（別段の置換）
  };
  const bytes52 = normalizeSide(sameTarget ? state.bytes52 : null, record.committed52, record.replaced52, record.missing52 === true);
  const bytes512 = normalizeSide(sameTarget ? state.bytes512 : null, record.committed512, record.replaced512, record.missing512 === true);
  // 両側とも実体が無くなった段は「ファイルの現物」そのもの（＝null）に戻す
  const missing52 = record.missing52 ?? (sameTarget ? state!.missing52 : undefined);
  const missing512 = record.missing512 ?? (sameTarget ? state!.missing512 : undefined);
  if (bytes52 === null && bytes512 === null && !missing52 && !missing512) return null;
  return sameTarget
    ? { ...state!, bytes52, bytes512, missing52, missing512 }
    : { target52: record.target52, bytes52, bytes512, missing52, missing512 };
}
