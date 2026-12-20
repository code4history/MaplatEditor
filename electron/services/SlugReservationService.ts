// Slug Reservation Service。
// 複数 MaplatEditor instance 間で slug を予約・移動・解放・昇格する機構。
// 予約帰属の正本は asset_uid。draft_uid は GC の draft 存在判定専用、
// instance_id は lease 管理専用で、いずれも所有判定には使わない。
// electron の app/ipcMain には依存させず、DB 接続・instanceId・now を注入で受ける
// 純関数ファクトリ（createSlugReservationService）にする。これにより service unit が
// electron 起動なしで node 実行でき、本体（SqliteDataService/ipc）は接続と
// crypto.randomUUID() を渡すだけになる。
import type { DatabaseSync } from 'node:sqlite';

export type SlugReservationResult =
  | { result: 'ok' }
  | { result: 'conflict' }
  | { result: 'error'; message: string };

export type SlugCheckResult = 'available' | 'reserved-by-other' | 'taken';

/** 旧boolean APIの互換写像。三値判定そのものはcheckへ集約する。 */
export const slugCheckResultIsAvailable = (result: SlugCheckResult): boolean =>
  result === 'available';

interface Deps {
  db: DatabaseSync;
  instanceId: string;
  now: () => string; // ISO 文字列
  leaseMs?: number;  // 既定 120000 (2分)
  draftExists?: (assetKind: string, draftUid: string | null) => boolean;
  // asset_registry の所有者（uid と資産の種類）。check の三値判定を予約判定と同じ
  // Single Source に集約する。所有判定の uid の大小の扱いは種類に従うので kind も返す。
  registryOwner?: (slug: string) => { uid: string; kind: string } | null;
}

const LEASE_MS = 120_000;
const GC_STALE_MS = 24 * 60 * 60 * 1000;

export function createSlugReservationService(deps: Deps) {
  const { db, instanceId, now } = deps;
  const leaseMs = deps.leaseMs ?? LEASE_MS;
  const draftExists = deps.draftExists ?? (() => false);
  const registryOwner = deps.registryOwner ?? (() => null);
  const leaseUntil = (): string => new Date(Date.parse(now()) + leaseMs).toISOString();
  const moveConflict = Symbol('move-conflict');

  const withImmediateTransaction = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // 元のDB errorを維持する。
      }
      throw error;
    }
  };

  type ReservationInput = { slug: string; assetUid: string; assetKind: string; draftUid: string };

  // uid の所有判定は資産の種類ごとの既存の比較に揃える。画像アセット（asset）は保存時に
  // uid を小文字へ揃えて登録する（SqliteDataService.createAssetRow / findAsset）ので、
  // 予約（大文字のまま来た uid）と保存時の promote（小文字へ揃えた uid）が大小だけで
  // ずれないよう、asset の所有判定は大小を区別しない。それ以外（map/app/base_map/
  // poi_source）は完全一致 — 大小だけが違う uid は別の行になり得る別の資産であり、
  // 同じ所有者として扱ってはいけない
  const sameOwnerUid = (assetKind: unknown, ownerUid: unknown, otherUid: unknown): boolean => {
    const a = String(ownerUid ?? "");
    const b = String(otherUid ?? "");
    return String(assetKind ?? "") === "asset"
      ? a.toLowerCase() === b.toLowerCase()
      : a === b;
  };
  // 自分の予約の削除も所有判定と同じ規約（asset 行は大小を区別しない）
  const deleteOwnedReservation = (db: DatabaseSync, slug: string, assetUid: string): void => {
    db.prepare(
      `DELETE FROM slug_reservations
       WHERE slug = ? AND (asset_uid = ? OR (asset_kind = 'asset' AND LOWER(asset_uid) = LOWER(?)))`
    ).run(slug, assetUid, assetUid);
  };
  const conflictsWithOtherOwner = (row: any, assetUid?: string): boolean => {
    if (!row || (assetUid != null && sameOwnerUid(row.asset_kind, row.asset_uid, assetUid))) return false;
    const leaseLive = String(row.lease_expires_at) > now();
    if (leaseLive) return true;
    return draftExists(
      String(row.asset_kind),
      row.draft_uid == null ? null : String(row.draft_uid)
    );
  };

  // BEGIN IMMEDIATE 後に所有権を再判定し、そのまま同じ transaction でclaim/takeoverする。
  // 他assetの期限切れ予約はdraftが残る間だけ保護し、draftなしなら新ownerへ全列を移す。
  const writeReservationWithin = (p: ReservationInput): SlugReservationResult => {
    db.prepare(
      `INSERT INTO slug_reservations (slug, asset_uid, asset_kind, instance_id, draft_uid, lease_expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         asset_uid = excluded.asset_uid,
         asset_kind = excluded.asset_kind,
         instance_id = excluded.instance_id,
         draft_uid = excluded.draft_uid,
         lease_expires_at = excluded.lease_expires_at,
         updated_at = excluded.updated_at`
    ).run(p.slug, p.assetUid, p.assetKind, instanceId, p.draftUid, leaseUntil(), now());
    return { result: 'ok' };
  };

  const acquireWithin = (p: ReservationInput): SlugReservationResult => {
    const existing = db.prepare(
      'SELECT asset_uid, asset_kind, draft_uid, lease_expires_at FROM slug_reservations WHERE slug = ?'
    ).get(p.slug) as any;
    if (conflictsWithOtherOwner(existing, p.assetUid)) return { result: 'conflict' };
    return writeReservationWithin(p);
  };

  return {
    reserve(p: { slug: string; assetUid: string; assetKind: string; draftUid: string }): SlugReservationResult {
      try {
        return withImmediateTransaction(() => acquireWithin(p));
      } catch (e: any) {
        return { result: 'error', message: String(e?.message ?? e) };
      }
    },

    move(p: { fromSlug: string | null; toSlug: string; assetUid: string; assetKind: string; draftUid: string }): SlugReservationResult {
      try {
        return withImmediateTransaction(() => {
          const existing = db.prepare(
            'SELECT asset_uid, asset_kind, draft_uid, lease_expires_at FROM slug_reservations WHERE slug = ?'
          ).get(p.toSlug) as any;
          if (conflictsWithOtherOwner(existing, p.assetUid)) return { result: 'conflict' };
          if (p.fromSlug && p.fromSlug !== p.toSlug) {
            deleteOwnedReservation(db, p.fromSlug, p.assetUid);
          }
          const acquired = acquireWithin({ ...p, slug: p.toSlug });
          if (acquired.result === 'conflict') throw moveConflict;
          return acquired;
        });
      } catch (e: any) {
        if (e === moveConflict) return { result: 'conflict' };
        return { result: 'error', message: String(e?.message ?? e) };
      }
    },

    release(p: { slug: string; assetUid: string }): void {
      deleteOwnedReservation(db, p.slug, p.assetUid);
    },

    check(p: { slug: string; excludeUid?: string }): SlugCheckResult {
      // registryを先に判定する。予約表にも異常な重複行がある場合でも、永続資産の
      // occupied状態を公開契約の taken として優先する。
      const owner = registryOwner(p.slug);
      if (owner != null && (p.excludeUid == null || !sameOwnerUid(owner.kind, owner.uid, p.excludeUid))) return 'taken';
      const row = db.prepare(
        'SELECT asset_uid, asset_kind, draft_uid, lease_expires_at FROM slug_reservations WHERE slug = ?'
      ).get(p.slug) as any;
      if (conflictsWithOtherOwner(row, p.excludeUid)) return 'reserved-by-other';
      return 'available';
    },

    // save 6 経路が withTransaction 内から呼ぶ promote 検証(IPC 非公開)。
    // 対象 slug の有効予約が「無い」or「asset_uid 一致」なら成立。他 asset_uid の有効予約は conflict。
    promoteWithin(txDb: DatabaseSync, p: { slug: string; assetUid: string }): { ok: true } | { ok: false; reason: 'conflict' } {
      const row = txDb.prepare(
        'SELECT asset_uid, asset_kind, draft_uid, lease_expires_at FROM slug_reservations WHERE slug = ?'
      ).get(p.slug) as any;
      if (conflictsWithOtherOwner(row, p.assetUid)) return { ok: false, reason: 'conflict' };
      // 成立: 自 asset_uid の予約を消化(registry unique 制約が最終防衛)
      deleteOwnedReservation(txDb, p.slug, p.assetUid);
      return { ok: true };
    },

    // 自 instance の予約 lease を一括更新(main の 30 秒 timer から呼ぶ)。
    renewOwn(): void {
      db.prepare('UPDATE slug_reservations SET lease_expires_at = ?, updated_at = ? WHERE instance_id = ?')
        .run(leaseUntil(), now(), instanceId);
    },

    // GC: lease 失効 かつ draft なし かつ updated_at から 24h 経過の予約を削除。
    gc(opts: { draftExists: (kind: string, draftUid: string | null) => boolean }): void {
      const rows = db.prepare('SELECT slug, asset_kind, draft_uid, lease_expires_at, updated_at FROM slug_reservations').all() as any[];
      const nowStr = now();
      const staleBefore = new Date(Date.parse(nowStr) - GC_STALE_MS).toISOString();
      for (const row of rows) {
        const leaseLive = String(row.lease_expires_at) > nowStr;
        if (leaseLive) continue;
        if (opts.draftExists(String(row.asset_kind), row.draft_uid == null ? null : String(row.draft_uid))) continue;
        if (String(row.updated_at) > staleBefore) continue; // 24h 未経過は保持
        db.prepare('DELETE FROM slug_reservations WHERE slug = ?').run(row.slug);
      }
    },
  };
}

export type SlugReservationService = ReturnType<typeof createSlugReservationService>;
