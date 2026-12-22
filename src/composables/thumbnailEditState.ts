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
//   ペア    = 各サイズが「実体（data URL）」「欠損（missing）」「現物を参照」のいずれか
//
// 保存すると現物が入れ替わる。現物を参照する段には入れ替え前の値（欠損を含む）を
// 埋め戻し、新しい現物と一致する段だけを現物参照に戻す。undo 側も redo 側も同じ規約。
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
  /** 52px の実効画像（data URL）。null で missing52 が無ければ現物を参照 */
  bytes52: string | null;
  /** 512px の実効画像（data URL）。null で missing512 が無ければ現物を参照 */
  bytes512: string | null;
  /** この段ではファイルが存在しない。保存すると削除する。 */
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
  /** 今回書き出した 52px の実体（data URL）。削除なら null、変更なしなら未記録 */
  committed52?: string | null;
  /** 同・512px */
  committed512?: string | null;
  /** 上書き前に存在しなかった側。 */
  missing52?: boolean;
  missing512?: boolean;
  /** 52px 単独置換で 512px を新たに複製した場合だけ、その複製元の 52px パス。 */
  copied512From?: string;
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
    ...(next.bytes52 === null && carry?.missing52 ? { missing52: true } : {}),
    ...(next.bytes512 === null && carry?.missing512 ? { missing512: true } : {}),
    ...(copy512From ? { copy512From } : {}),
  };
}

/** 保存で変更した側だけ、保存前の現物を履歴へ埋め戻して新しい現物との差分にする。 */
export function fillThumbnailEditState(
  state: ThumbnailEditPair | null | undefined,
  record: ThumbnailCommitRecord,
): ThumbnailEditPair | null {
  const pair = state?.target52 === record.target52 ? state : null;
  const normalizeSide = (
    bytes: string | null,
    missing: boolean | undefined,
    committed: string | null | undefined,
    replaced: string | null,
    wasMissing: boolean | undefined,
  ) => {
    // undefined は現物参照、null は欠損、文字列は実体。明示した値は書き換え前の現物に依存しない。
    let value = bytes ?? (missing ? null : undefined);
    if (value === undefined) value = wasMissing ? null : replaced ?? undefined;
    if (value === committed) value = undefined;
    return { bytes: value ?? null, missing: value === null };
  };
  const small = normalizeSide(pair?.bytes52 ?? null, pair?.missing52, record.committed52, record.replaced52, record.missing52);
  // 同じ複製を予約した段は新しい現物を参照する。複製前の段にだけ欠損を埋め戻す。
  const copied = record.copied512From && pair?.copy512From === record.copied512From;
  const large = normalizeSide(pair?.bytes512 ?? null, pair?.missing512, record.committed512,
    record.replaced512, copied ? false : record.missing512);
  if (!small.bytes && !large.bytes && !small.missing && !large.missing) return null;
  return {
    target52: record.target52,
    bytes52: small.bytes,
    bytes512: large.bytes,
    ...(small.missing ? { missing52: true } : {}),
    ...(large.missing ? { missing512: true } : {}),
    ...(!copied && pair?.copy512From && small.bytes ? { copy512From: pair.copy512From } : {}),
  };
}
