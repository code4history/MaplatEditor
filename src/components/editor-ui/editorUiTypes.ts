export type EditorSaveState = 'dirty' | 'saving' | 'saved' | 'draft-restored';

export const EDITOR_SAVE_STATE_META = {
  dirty: {
    key: 'editor_ui.save_state.dirty',
    className: 'text-warning',
  },
  saving: {
    key: 'editor_ui.save_state.saving',
    className: 'text-muted',
  },
  saved: {
    key: 'editor_ui.save_state.saved',
    className: 'text-success',
  },
  'draft-restored': {
    key: 'editor_ui.save_state.draft_restored',
    className: 'text-info',
  },
} as const satisfies Record<
  EditorSaveState,
  { key: string; className: string }
>;

export type DiagnosticSeverity = 'info' | 'success' | 'warning' | 'danger';
export type DiagnosticScope = 'field' | 'section' | 'operation';

export interface DiagnosticItem {
  key: string;            // v-for 用の安定キー
  severity: DiagnosticSeverity;
  message: string;        // 表示文字列（i18n 解決済み。生エラーメッセージ可）
  /** 文の後ろに出す、押せる語（「飛ばした行を見る」など）。押すと run を呼ぶ */
  action?: { label: string; run: () => void };
  /** 長い一覧の行。ほかの行を押し下げず、帯の下に重ねて出す（開いても地図の高さが変わらない） */
  overlay?: boolean;
}

// info には印を付けない。重さは箱の色と文で示す。「i」の形は、押すと説明が開く ContextHelp にだけ使う
// （同じ見た目なら同じ挙動。2026-12-05 の決定・MaplatEditor#340・docs/ui-grammar.md §3.1）
export const DIAGNOSTIC_SEVERITY_ICON: Record<DiagnosticSeverity, string | null> = {
  info: null,
  success: 'bi-check-circle',
  warning: 'bi-exclamation-triangle',
  danger: 'bi-exclamation-octagon',
};
