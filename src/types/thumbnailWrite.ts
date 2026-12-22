// 地図単体の書き込みとベースマップ保存に共通の IPC 契約。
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
  err?: string;
}
