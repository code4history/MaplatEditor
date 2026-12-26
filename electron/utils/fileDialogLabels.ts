// ファイルを選ぶ・保存する窓の「種類」の名前（フィルタの name）。画面の言語（lang）で出す。
//
// main は i18next を使わない（updateMessages.ts と同じ形の表）。electron を import しないので、smoke が node で直接読める。
// 無い言語は en。拡張子（ZIP など）は固有名なのでそのまま、前後の言葉だけを訳す。

export const FILE_DIALOG_LABEL_KEYS = ['mapZip', 'appZip', 'zipFile'] as const;
export type FileDialogLabelKey = (typeof FILE_DIALOG_LABEL_KEYS)[number];

export const FILE_DIALOG_LABELS: Record<string, Record<FileDialogLabelKey, string>> = {
  ja: { mapZip: '地図データの ZIP', appZip: 'アプリの ZIP', zipFile: 'ZIP ファイル' },
  en: { mapZip: 'Map data ZIP', appZip: 'App ZIP', zipFile: 'ZIP file' },
  de: { mapZip: 'Kartendaten-ZIP', appZip: 'App-ZIP', zipFile: 'ZIP-Datei' },
  es: { mapZip: 'ZIP de datos del mapa', appZip: 'ZIP de la aplicación', zipFile: 'Archivo ZIP' },
  fr: { mapZip: 'ZIP de données de carte', appZip: 'ZIP de l’application', zipFile: 'Fichier ZIP' },
  id: { mapZip: 'ZIP data peta', appZip: 'ZIP aplikasi', zipFile: 'Berkas ZIP' },
  ko: { mapZip: '지도 데이터 ZIP', appZip: '앱 ZIP', zipFile: 'ZIP 파일' },
  th: { mapZip: 'ZIP ข้อมูลแผนที่', appZip: 'ZIP ของแอป', zipFile: 'ไฟล์ ZIP' },
  vi: { mapZip: 'ZIP dữ liệu bản đồ', appZip: 'ZIP của ứng dụng', zipFile: 'Tệp ZIP' },
  zh: { mapZip: '地图数据 ZIP', appZip: '应用 ZIP', zipFile: 'ZIP 文件' },
  'zh-TW': { mapZip: '地圖資料 ZIP', appZip: '應用程式 ZIP', zipFile: 'ZIP 檔案' },
};

/** lang の種類の名前（無い言語は en） */
export function fileDialogLabel(lang: string | undefined, key: FileDialogLabelKey): string {
  const table = (lang && FILE_DIALOG_LABELS[lang]) || FILE_DIALOG_LABELS.en;
  return table[key];
}
