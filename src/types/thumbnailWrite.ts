// 地図単体の書き込みとベースマップ保存に共通の IPC 契約。
/** 複製後、52px だけを置換するときの 512px の引き継ぎ元。 */
export interface ThumbnailInheritance {
  from52: string;
  /** undo でこの宛先の 512px が欠損に戻った場合、ディスクにはまだ保存版が残っている。 */
  missingTarget52?: string;
}

export interface ThumbnailWrite {
  target52: string;
  dataUrl52?: string | null;
  dataUrl512?: string | null;
  copy512From?: string;
  delete52?: boolean;
  delete512?: boolean;
}

export interface ThumbnailWriteResult {
  path?: string;
  path512?: string;
  // 上書き・削除前の実体。missing は変更した側だけに付ける。
  replaced52?: string;
  replaced512?: string;
  missing52?: boolean;
  missing512?: boolean;
  /** 52px 単独置換で 512px を新たに複製した場合だけ、その複製元の 52px パス。 */
  copied512From?: string;
  err?: string;
}
