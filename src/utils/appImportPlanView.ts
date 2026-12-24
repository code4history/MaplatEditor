// アプリの ZIP のインポートの計画（AppImportPlan）を、利用者が選んだ扱いで見たときの数え方。
// 確認の画面（件数・欠けの一覧・進めるかどうか）と、取り込み（欠けの検査・POI を外す対象）が同じ関数を使う。
import type { AppImportMissing, AppImportPlan, ImportChoice } from '../types/appImport';

export interface AppImportPlanSummary {
  /** 取り込む POI の文書の数（ZIP に入っているもの） */
  documents: number;
  /** 欠けているもの（地図・ベースマップ・画像と、取り込む側が参照する POI の文書） */
  missing: AppImportMissing[];
}

/** 「既存のものを使う」を選んだ地図の POI は取り込まないので、数えず、欠けにもしない */
export function summarizeAppImportPlan(plan: AppImportPlan, choices: Readonly<Record<string, ImportChoice | undefined>> | undefined): AppImportPlanSummary {
  const active = new Set<string>(['app']);
  for (const item of plan.items) {
    if (item.kind !== 'map' || (item.status !== 'new' && item.status !== 'conflict')) continue;
    if ((choices?.[item.key] ?? item.defaultChoice) !== 'existing') active.add(item.key);
  }
  let documents = 0;
  const missing: AppImportMissing[] = [...plan.missing];
  for (const entry of plan.poi.entries) {
    if (!entry.owners.some((owner) => active.has(owner))) continue;
    if (entry.present) documents++;
    else missing.push({ kind: 'poi', name: entry.name });
  }
  return { documents, missing };
}
