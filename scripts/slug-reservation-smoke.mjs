import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";

// SlugReservationService は electron 依存なしの純ロジックにするため、node で直接 import できる。
// (electron の app/ipcMain には依存させない — 接続と instanceId/now を注入する)
import {
  createSlugReservationService,
  slugCheckResultIsAvailable,
} from "../electron/services/SlugReservationService.ts";
import { toRegistryKind, toDraftKind } from "../electron/services/slugReservationKind.ts";
import { createResettableSingleFlight } from "../electron/services/ResettableSingleFlight.ts";
import { makeSmokeScratch } from './smoke-scratch.mjs';
import { readViewSource } from './lib/mapedit-bundle.mjs';

const readSrc = async (rel) => readViewSource(rel);

const projectRoot = path.resolve(new URL("..", import.meta.url).pathname);
const scratchRoot = path.join(projectRoot, ".tmp-smoke");
await mkdir(scratchRoot, { recursive: true });

async function importSource(relativeEntry, fileName) {
  const workDir = await makeSmokeScratch("slug-reservation-renderer-");
  const outDir = path.join(workDir, "dist");
  try {
    await build({
      root: projectRoot,
      logLevel: "error",
      configFile: false,
      build: {
        outDir,
        emptyOutDir: true,
        lib: {
          entry: path.join(projectRoot, relativeEntry),
          formats: ["es"],
          fileName: () => fileName,
        },
        rollupOptions: { external: [] },
      },
    });
    return await import(`${pathToFileURL(path.join(outDir, fileName)).href}?t=${Date.now()}`);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

// --- 一時 DB を作り slug_reservations スキーマを張る ---
function makeDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA journal_mode=WAL");
  db.exec(`
    CREATE TABLE asset_registry (
      uid TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE
    );
    CREATE TABLE slug_reservations (
      slug TEXT PRIMARY KEY,
      asset_uid TEXT NOT NULL,
      asset_kind TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      draft_uid TEXT,
      lease_expires_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  return db;
}

const UID_A = "11111111-1111-4111-8111-111111111111";
const UID_B = "22222222-2222-4222-8222-222222222222";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// --- Part A-1: SqliteDataService が使う resettable single-flight lifecycle ---
// 同期同一key、初期化中reset、失敗後retryを決定論的に物理的に重ねる。
{
  const firstInit = deferred();
  let starts = 0;
  const disposed = [];
  const lifecycle = createResettableSingleFlight({
    initialize: async (key) => {
      starts += 1;
      const value = { key, serial: starts };
      if (starts === 1) await firstInit.promise;
      return value;
    },
    dispose: async (value) => { disposed.push(value); },
  });

  const first = lifecycle.get("same.sqlite");
  const second = lifecycle.get("same.sqlite");
  await Promise.resolve();
  assert.equal(starts, 1, "同期同一keyのgetは単一初期化へcoalesceする");
  firstInit.resolve();
  const [firstValue, secondValue] = await Promise.all([first, second]);
  assert.strictEqual(firstValue, secondValue, "coalesced waiterは同一resourceを受け取る");
  await lifecycle.reset();
  assert.deepEqual(disposed, [firstValue], "published resourceはresetで一度だけdisposeする");
}

{
  const oldInit = deferred();
  let starts = 0;
  const disposed = [];
  const lifecycle = createResettableSingleFlight({
    initialize: async (key) => {
      starts += 1;
      const value = { key, serial: starts };
      if (starts === 1) await oldInit.promise;
      return value;
    },
    dispose: async (value) => { disposed.push(value); },
  });

  const owner = lifecycle.get("old.sqlite");
  await Promise.resolve();
  const resetting = lifecycle.reset();
  const waiter = lifecycle.get("old.sqlite");
  oldInit.resolve();
  await resetting;
  const [ownerValue, waiterValue] = await Promise.all([owner, waiter]);
  assert.equal(starts, 2, "resetで無効化された初期化は新generationで一度だけ再試行する");
  assert.equal(ownerValue.serial, 2, "init ownerへ旧generation resourceを返さない");
  assert.strictEqual(ownerValue, waiterValue, "reset待機callerも新generation resourceを共有する");
  assert.deepEqual(disposed.map((value) => value.serial), [1],
    "旧generation resourceは公開せずdisposeする");
  await lifecycle.reset();
}

{
  const oldInit = deferred();
  let starts = 0;
  const disposed = [];
  const lifecycle = createResettableSingleFlight({
    initialize: async (key) => {
      starts += 1;
      const value = { key, serial: starts };
      if (key === "old-folder.sqlite") await oldInit.promise;
      return value;
    },
    dispose: async (value) => { disposed.push(value); },
  });
  const oldRequest = lifecycle.get("old-folder.sqlite");
  await Promise.resolve();
  const newRequest = lifecycle.get("new-folder.sqlite");
  oldInit.resolve();
  const [oldResult, newResult] = await Promise.all([oldRequest, newRequest]);
  assert.equal(oldResult.key, "new-folder.sqlite",
    "進行中にkeyが変わったownerへ旧folder resourceを返さない");
  assert.equal(newResult.key, "new-folder.sqlite",
    "異なるkeyのwaiterへ旧folder resourceを返さない");
  assert.equal(starts, 2, "旧folder initを破棄して新folderを一度だけ初期化する");
  assert.deepEqual(disposed.map((value) => value.key), ["old-folder.sqlite"]);
  await lifecycle.reset();
}

{
  let starts = 0;
  let fail = true;
  const lifecycle = createResettableSingleFlight({
    initialize: async (key) => {
      starts += 1;
      if (fail) throw new Error("injected init failure");
      return { key, serial: starts };
    },
    dispose: async () => {},
  });
  await assert.rejects(() => lifecycle.get("retry.sqlite"), /injected init failure/);
  await lifecycle.reset();
  fail = false;
  const retried = await lifecycle.get("retry.sqlite");
  assert.equal(retried.serial, 2, "init rejection後もreset/retryできる");
  await lifecycle.reset();
}

{
  let starts = 0;
  let failPublish = true;
  const disposed = [];
  const lifecycle = createResettableSingleFlight({
    initialize: async (key) => ({ key, serial: ++starts }),
    publish: () => {
      if (failPublish) throw new Error("injected publish failure");
    },
    dispose: async (value, published) => { disposed.push({ value, published }); },
  });
  await assert.rejects(() => lifecycle.get("publish.sqlite"), /injected publish failure/);
  assert.equal(disposed.length, 1, "publish途中失敗でもresourceを一度だけdisposeする");
  assert.equal(disposed[0].published, true,
    "publish途中失敗は外部参照/timerを消すためpublished cleanupを通す");
  failPublish = false;
  const retried = await lifecycle.get("publish.sqlite");
  assert.equal(retried.serial, 2, "publish失敗後も同じkeyを再初期化できる");
  await lifecycle.reset();
}
console.log("smoke Part A-1 (DB lifecycle): OK");

const sqliteDataServiceSource = await readSrc("electron/services/SqliteDataService.ts");
assert.match(sqliteDataServiceSource, /createResettableSingleFlight/,
  "SqliteDataService.getDb/reset must use the tested resettable single-flight lifecycle");
assert.doesNotMatch(sqliteDataServiceSource, /initGeneration|initPromise\s*:/,
  "SqliteDataService must not retain a second untested initialization state machine");

// 旧 asset:checkSlug boolean wrapper の戻り値互換（availableのみtrue）。
assert.equal(slugCheckResultIsAvailable("available"), true);
assert.equal(slugCheckResultIsAvailable("taken"), false);
assert.equal(slugCheckResultIsAvailable("reserved-by-other"), false);

// --- Part A0: 公開 check の registry + 予約 Single Source（/D2/D7） ---
{
  const db = makeDb();
  const now = () => new Date("2026-07-15T00:00:00Z").toISOString();
  const draftExists = (kind, draftUid) => kind === "map" && draftUid === "protected-draft";
  const svc = createSlugReservationService({
    db,
    instanceId: "inst-A",
    now,
    draftExists,
    registryOwner: (slug) => {
      const row = db.prepare("SELECT uid, kind FROM asset_registry WHERE slug=?").get(slug);
      return row == null ? null : { uid: String(row.uid), kind: String(row.kind) };
    },
  });
  db.prepare("INSERT INTO asset_registry(uid, kind, slug) VALUES (?, ?, ?)")
    .run(UID_A, "map", "registry-slug");
  assert.equal(svc.check({ slug: "registry-slug" }), "taken", "他uidのregistry行はtaken");
  assert.equal(svc.check({ slug: "registry-slug", excludeUid: UID_A }), "available", "自uidのregistry行は除外");

  assert.equal(svc.reserve({ slug: "reserved", assetUid: UID_B, assetKind: "app", draftUid: "d-B" }).result, "ok");
  assert.equal(svc.check({ slug: "reserved", excludeUid: UID_A }), "reserved-by-other", "他owner予約はreserved");
  assert.equal(svc.check({ slug: "reserved", excludeUid: UID_B }), "available", "自owner予約は除外");
  assert.equal(svc.check({ slug: "fresh", excludeUid: UID_A }), "available", "空きslugはavailable");

  assert.equal(svc.reserve({ slug: "expired-protected-check", assetUid: UID_B, assetKind: "map", draftUid: "protected-draft" }).result, "ok");
  db.prepare("UPDATE slug_reservations SET lease_expires_at=? WHERE slug=?")
    .run("2026-07-14T00:00:00Z", "expired-protected-check");
  assert.equal(svc.check({ slug: "expired-protected-check", excludeUid: UID_A }), "reserved-by-other",
    "expiredでもdraftが残る他owner予約は保護する");
  db.close();
}

// --- Part A1: kind 写像 ---
assert.equal(toRegistryKind("poi-source"), "poi_source");
assert.equal(toRegistryKind("base-map"), "base_map");
assert.equal(toRegistryKind("image-asset"), "asset");
assert.equal(toRegistryKind("map"), "map");
assert.equal(toDraftKind("poi_source"), "poi");
assert.equal(toDraftKind("base_map"), "base-map");
assert.equal(toDraftKind("asset"), "image-asset");

// --- Part A2: reserve 競合 ---
{
  const db = makeDb();
  let clock = Date.parse("2026-07-15T00:00:00Z");
  const now = () => new Date(clock).toISOString();
  const svcA = createSlugReservationService({ db, instanceId: "inst-A", now });
  const svcB = createSlugReservationService({ db, instanceId: "inst-B", now });
  const r1 = svcA.reserve({ slug: "shared", assetUid: UID_A, assetKind: "map", draftUid: "d-A" });
  assert.equal(r1.result, "ok");
  // 別 instance / 別 asset_uid が同 slug を予約 → conflict
  const r2 = svcB.reserve({ slug: "shared", assetUid: UID_B, assetKind: "map", draftUid: "d-B" });
  assert.equal(r2.result, "conflict");
  // check は reserved-by-other（excludeUid=UID_B）
  assert.equal(svcB.check({ slug: "shared", excludeUid: UID_B }), "reserved-by-other");
  // 自 asset_uid の再 reserve は冪等 ok（claim: instance/lease 付け替え）
  const r3 = svcA.reserve({ slug: "shared", assetUid: UID_A, assetKind: "map", draftUid: "d-A" });
  assert.equal(r3.result, "ok");
  const row = db.prepare("SELECT instance_id, asset_uid FROM slug_reservations WHERE slug=?").get("shared");
  assert.equal(row.asset_uid, UID_A);
  db.close();
}

// --- Part A3: move / 元 slug 復帰 release / draft 破棄 release ---
{
  const db = makeDb();
  const now = () => new Date().toISOString();
  const svc = createSlugReservationService({ db, instanceId: "inst-A", now });
  svc.reserve({ slug: "old", assetUid: UID_A, assetKind: "app", draftUid: "d-A" });
  // move: 旧予約解放 + 新予約が単一操作
  const m = svc.move({ fromSlug: "old", toSlug: "new", assetUid: UID_A, assetKind: "app", draftUid: "d-A" });
  assert.equal(m.result, "ok");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("old").c, 0);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("new").c, 1);
  // release（元 slug 復帰 / draft 破棄）
  svc.release({ slug: "new", assetUid: UID_A });
  assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations").get().c, 0);
  db.close();
}

// --- Part A3b: move の後段失敗は旧予約解放を rollback ---
{
  const db = makeDb();
  const now = () => new Date("2026-07-15T00:00:00Z").toISOString();
  const svc = createSlugReservationService({ db, instanceId: "inst-A", now });
  assert.equal(svc.reserve({ slug: "rollback-old", assetUid: UID_A, assetKind: "app", draftUid: "d-A" }).result, "ok");
  db.exec(`
    CREATE TRIGGER fail_move_insert
    BEFORE INSERT ON slug_reservations
    WHEN NEW.slug = 'rollback-new'
    BEGIN
      SELECT RAISE(ABORT, 'injected move failure');
    END;
  `);
  const moved = svc.move({
    fromSlug: "rollback-old",
    toSlug: "rollback-new",
    assetUid: UID_A,
    assetKind: "app",
    draftUid: "d-A",
  });
  assert.equal(moved.result, "error");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("rollback-old").c, 1,
    "old reservation must be restored when acquiring the new slug fails");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("rollback-new").c, 0);
  db.close();
}

// --- Part A3c: expired reservation takeover / draft protection ---
{
  const db = makeDb();
  const now = () => new Date("2026-07-15T00:00:00Z").toISOString();
  const svcA = createSlugReservationService({ db, instanceId: "inst-A", now, draftExists: () => false });
  const svcB = createSlugReservationService({ db, instanceId: "inst-B", now, draftExists: () => false });
  assert.equal(svcA.reserve({ slug: "expired-orphan", assetUid: UID_A, assetKind: "map", draftUid: "d-A" }).result, "ok");
  db.prepare("UPDATE slug_reservations SET lease_expires_at=? WHERE slug=?")
    .run("2026-07-14T00:00:00Z", "expired-orphan");
  assert.equal(svcB.reserve({ slug: "expired-orphan", assetUid: UID_B, assetKind: "asset", draftUid: "d-B" }).result, "ok");
  const takeover = db.prepare(`
    SELECT asset_uid, asset_kind, instance_id, draft_uid, lease_expires_at, updated_at
    FROM slug_reservations WHERE slug=?
  `).get("expired-orphan");
  assert.equal(takeover.asset_uid, UID_B);
  assert.equal(takeover.asset_kind, "asset");
  assert.equal(takeover.instance_id, "inst-B");
  assert.equal(takeover.draft_uid, "d-B");
  assert.ok(String(takeover.lease_expires_at) > now());
  assert.equal(takeover.updated_at, now());
  assert.deepEqual(svcB.promoteWithin(db, { slug: "expired-orphan", assetUid: UID_B }), { ok: true });
  assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("expired-orphan").c, 0);
  db.close();
}

{
  const db = makeDb();
  const now = () => new Date("2026-07-15T00:00:00Z").toISOString();
  let draftChecks = 0;
  const draftExists = (kind, draftUid) => {
    draftChecks += 1;
    return kind === "map" && draftUid === "protected-draft";
  };
  const svcA = createSlugReservationService({ db, instanceId: "inst-A", now, draftExists });
  const svcB = createSlugReservationService({ db, instanceId: "inst-B", now, draftExists });
  assert.equal(svcA.reserve({ slug: "expired-protected", assetUid: UID_A, assetKind: "map", draftUid: "protected-draft" }).result, "ok");
  db.prepare("UPDATE slug_reservations SET lease_expires_at=? WHERE slug=?")
    .run("2026-07-14T00:00:00Z", "expired-protected");
  assert.equal(svcB.check({ slug: "expired-protected", excludeUid: UID_B }), "reserved-by-other");
  assert.equal(svcB.reserve({ slug: "expired-protected", assetUid: UID_B, assetKind: "app", draftUid: "d-B" }).result, "conflict");
  assert.equal(draftChecks, 2, "check and reserve conflicts must both be based on draft protection");
  const protectedRow = db.prepare("SELECT asset_uid, asset_kind, draft_uid FROM slug_reservations WHERE slug=?")
    .get("expired-protected");
  assert.equal(protectedRow.asset_uid, UID_A);
  assert.equal(protectedRow.asset_kind, "map");
  assert.equal(protectedRow.draft_uid, "protected-draft");
  assert.deepEqual(svcB.promoteWithin(db, { slug: "expired-protected", assetUid: UID_B }),
    { ok: false, reason: "conflict" },
    "promote must preserve another asset's expired reservation while its draft exists");
  db.close();
}

// DatabaseSync は同期APIのため、同一threadの2接続barrierは決定的に構成できない。
// 代わりに、所有権SELECTが BEGIN IMMEDIATE 後、書込とCOMMITの前にあることを記録DBで固定する。
{
  const db = makeDb();
  const calls = [];
  const tracedDb = {
    exec(sql) {
      calls.push(`exec:${sql}`);
      return db.exec(sql);
    },
    prepare(sql) {
      calls.push(`prepare:${sql}`);
      return db.prepare(sql);
    },
  };
  const now = () => new Date("2026-07-15T00:00:00Z").toISOString();
  const svc = createSlugReservationService({ db: tracedDb, instanceId: "inst-A", now });
  assert.equal(svc.reserve({ slug: "atomic", assetUid: UID_A, assetKind: "map", draftUid: "d-A" }).result, "ok");
  const beginAt = calls.findIndex((call) => call === "exec:BEGIN IMMEDIATE");
  const selectAt = calls.findIndex((call) => call.startsWith("prepare:SELECT"));
  const writeAt = calls.findIndex((call) => call.startsWith("prepare:INSERT"));
  const commitAt = calls.findIndex((call) => call === "exec:COMMIT");
  assert.ok(beginAt >= 0 && beginAt < selectAt && selectAt < writeAt && writeAt < commitAt,
    `reserve ownership check/write must be enclosed by BEGIN IMMEDIATE: ${calls.join(" | ")}`);
  db.close();
}

// move中のdraft判定結果が変化しても、conflictなら旧予約を失わない。
{
  const db = makeDb();
  const now = () => new Date("2026-07-15T00:00:00Z").toISOString();
  const owner = createSlugReservationService({ db, instanceId: "inst-B", now });
  assert.equal(owner.reserve({ slug: "unstable-target", assetUid: UID_B, assetKind: "map", draftUid: "d-B" }).result, "ok");
  db.prepare("UPDATE slug_reservations SET lease_expires_at=? WHERE slug=?")
    .run("2026-07-14T00:00:00Z", "unstable-target");
  let checks = 0;
  const mover = createSlugReservationService({
    db,
    instanceId: "inst-A",
    now,
    draftExists: () => ++checks >= 2,
  });
  assert.equal(mover.reserve({ slug: "unstable-old", assetUid: UID_A, assetKind: "app", draftUid: "d-A" }).result, "ok");
  const result = mover.move({
    fromSlug: "unstable-old",
    toSlug: "unstable-target",
    assetUid: UID_A,
    assetKind: "app",
    draftUid: "d-A",
  });
  assert.equal(result.result, "conflict");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=? AND asset_uid=?")
    .get("unstable-old", UID_A).c, 1,
    "a normal conflict after the target check must not commit deletion of the old reservation");
  assert.equal(db.prepare("SELECT asset_uid FROM slug_reservations WHERE slug=?").get("unstable-target").asset_uid, UID_B);
  db.close();
}

// draft lookup障害は空き扱いにせず、reserve/moveをrollbackしpromote transactionへ伝播する。
{
  const db = makeDb();
  db.exec("CREATE TABLE promoted_assets (slug TEXT PRIMARY KEY)");
  const now = () => new Date("2026-07-15T00:00:00Z").toISOString();
  const owner = createSlugReservationService({ db, instanceId: "inst-B", now });
  for (const slug of ["lookup-reserve", "lookup-move", "lookup-promote"]) {
    assert.equal(owner.reserve({ slug, assetUid: UID_B, assetKind: "map", draftUid: "d-B" }).result, "ok");
  }
  db.prepare("UPDATE slug_reservations SET lease_expires_at=?")
    .run("2026-07-14T00:00:00Z");
  const failing = createSlugReservationService({
    db,
    instanceId: "inst-A",
    now,
    draftExists: () => { throw new Error("draft lookup failed"); },
  });

  const reserved = failing.reserve({ slug: "lookup-reserve", assetUid: UID_A, assetKind: "app", draftUid: "d-A" });
  assert.equal(reserved.result, "error");
  assert.equal(db.prepare("SELECT asset_uid FROM slug_reservations WHERE slug=?").get("lookup-reserve").asset_uid, UID_B);

  assert.equal(failing.reserve({ slug: "lookup-old", assetUid: UID_A, assetKind: "app", draftUid: "d-A" }).result, "ok");
  let moveChecks = 0;
  const failingMove = createSlugReservationService({
    db,
    instanceId: "inst-A",
    now,
    draftExists: () => {
      moveChecks += 1;
      if (moveChecks === 1) return false;
      throw new Error("draft lookup failed during move");
    },
  });
  const moved = failingMove.move({
    fromSlug: "lookup-old",
    toSlug: "lookup-move",
    assetUid: UID_A,
    assetKind: "app",
    draftUid: "d-A",
  });
  assert.equal(moved.result, "error");
  assert.equal(db.prepare("SELECT asset_uid FROM slug_reservations WHERE slug=?").get("lookup-old").asset_uid, UID_A);
  assert.equal(db.prepare("SELECT asset_uid FROM slug_reservations WHERE slug=?").get("lookup-move").asset_uid, UID_B);

  db.exec("BEGIN IMMEDIATE");
  assert.throws(() => {
    db.prepare("INSERT INTO promoted_assets (slug) VALUES (?)").run("lookup-promote");
    failing.promoteWithin(db, { slug: "lookup-promote", assetUid: UID_A });
  }, /draft lookup failed/);
  db.exec("ROLLBACK");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM promoted_assets").get().c, 0);
  assert.equal(db.prepare("SELECT asset_uid FROM slug_reservations WHERE slug=?").get("lookup-promote").asset_uid, UID_B);
  db.close();
}

// --- Part A4: lease 直接 UPDATE + GC ---
{
  const db = makeDb();
  const now = () => new Date("2026-07-15T00:00:00Z").toISOString();
  const svc = createSlugReservationService({ db, instanceId: "inst-A", now });
  svc.reserve({ slug: "with-draft", assetUid: UID_A, assetKind: "map", draftUid: "d-A" });
  svc.reserve({ slug: "orphan", assetUid: UID_B, assetKind: "map", draftUid: "d-B" });
  // 双方の lease を失効させ、updated_at を 24h 超過へ直接 UPDATE（D8改 の直接 UPDATE 方式）
  db.prepare("UPDATE slug_reservations SET lease_expires_at=?, updated_at=?")
    .run("2026-07-14T00:00:00Z", "2026-07-13T00:00:00Z");
  // draft 存在判定: with-draft の (kind,draft_uid) は生きている / orphan は無い
  const draftExists = (kind, draftUid) => draftUid === "d-A";
  svc.gc({ draftExists });
  // draft 保護: with-draft は残る、orphan は消える
  assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("with-draft").c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("orphan").c, 0);
  db.close();
}

console.log("smoke Part A (service unit): OK");

// --- Part B1: promote conflict / 成立 / rollback ---
// promoteWithin の単体挙動を一時 DB で検証（save 統合は E2E/後続 build で担保）。
{
  const db = makeDb();
  const now = () => new Date("2026-07-15T00:00:00Z").toISOString();
  const svc = createSlugReservationService({ db, instanceId: "inst-A", now });
  // 他 asset_uid の有効予約 → promote conflict（本体を作らないことは呼び出し側が rollback）
  svc.reserve({ slug: "taken", assetUid: UID_B, assetKind: "map", draftUid: "d-B" });
  assert.deepEqual(svc.promoteWithin(db, { slug: "taken", assetUid: UID_A }), { ok: false, reason: "conflict" });
  // 自 asset_uid の予約 → 成立し、予約を消化
  svc.reserve({ slug: "mine", assetUid: UID_A, assetKind: "map", draftUid: "d-A" });
  assert.deepEqual(svc.promoteWithin(db, { slug: "mine", assetUid: UID_A }), { ok: true });
  assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("mine").c, 0);
  // 予約が「無い」slug も成立（registry unique が最終防衛）
  assert.deepEqual(svc.promoteWithin(db, { slug: "fresh", assetUid: UID_A }), { ok: true });
  db.close();
}

// --- Part B2: source 契約 assert ---
const preload = await readSrc("electron/preload.ts");
assert.match(preload, /exposeInMainWorld\(['"]slugReservations['"]/, "preload must expose window.slugReservations");
assert.doesNotMatch(preload, /slugReservations[\s\S]*?ipcRenderer\b(?![.]invoke|[.]on|[.]removeListener)/, "no raw ipcRenderer leak");

const sqlite = await readSrc("electron/services/SqliteDataService.ts");
assert.match(sqlite, /isSlugAvailable[\s\S]{0,400}checkSlugReservation/,
  "legacy boolean API must delegate to the unified tri-state check");
assert.doesNotMatch(sqlite, /private slugReservationDraftExists[\s\S]{0,400}?\bcatch\b/,
  "SqliteDataService must propagate draft lookup/kind conversion failures");
// promote 検証が withTransaction 内(6 helper)へ差し込まれている
assert.match(sqlite, /promoteWithin/, "SqliteDataService must call promoteWithin inside save paths");
// slug_reservations は search/export helper に現れない
assert.doesNotMatch(sqlite, /INSERT INTO (search|export)[\s\S]*slug_reservations/, "reservations must not leak to search/export");

const mapEdit = await readSrc("electron/services/MapEditService.ts");
assert.match(mapEdit, /renameFromSlug/, "MapEditService must use renameFromSlug (D5)");
assert.doesNotMatch(mapEdit, /Change:/, "MapEditService must drop Change: status rescue (D5)");

const storage = await readSrc("electron/adapters/StorageAdapter.ts");
assert.match(storage, /create\?:\s*boolean/, "MapSaveRequest must add create flag (D11)");
assert.match(storage, /renameFromSlug\?:\s*string/, "MapSaveRequest must add renameFromSlug (D5)");

console.log("smoke Part B: OK");

// --- Part B3: 専用 create endpoint の preset uid 転送（フェーズA補完、D11改/case 6） ---
// SlugField は renderer 事前採番 uid で予約する(帰属=asset_uid)。POI/画像アセット/ベースマップの
// 新規保存が同じ uid で行を作らないと promoteWithin が conflict になるため、3経路とも
// preset uid を service 層まで転送していることを source 契約で固定する。
const poiSvcSrc = await readSrc("electron/services/PoiSourceService.ts");
assert.match(poiSvcSrc, /createLocal\(input: \{[^}]*uid\?: string/s,
  "PoiSourceService.createLocal must accept preset uid (D11)");
assert.match(poiSvcSrc, /createPoiSource\(trimmed, \{[\s\S]*?\},\s*presetUid\)/,
  "PoiSourceService.createSource must forward preset uid to createPoiSource");
const imgSvcSrc = await readSrc("electron/services/ImageAssetService.ts");
assert.match(imgSvcSrc, /async add\(input: \{[^}]*uid\?: string/s,
  "ImageAssetService.add must accept preset uid (D11)");
assert.match(imgSvcSrc, /createAsset\(slug, \{[\s\S]*?\},\s*presetUid\)/,
  "ImageAssetService.add must forward preset uid to createAsset");
// saveUserBaseMap: create===true で payload.uid を preset 採用(b)。
// 既存の uid 有無 dispatch(update 経路の NotFound throw=復活防止)は不変。
assert.match(sqlite, /BaseMapSavePayload \{[\s\S]{0,400}?create\?:\s*boolean/,
  "BaseMapSavePayload must add create flag (b)");
assert.match(sqlite, /payload[?]?\.create === true/,
  "saveUserBaseMap must dispatch preset uid on create flag");
console.log("smoke Part B3: OK");

const LOCALES = ["de", "en", "es", "fr", "id", "ja", "ko", "th", "vi", "zh", "zh-TW"];

// --- Part renderer 予約状態機械 ---
{
  const { createSlugReservationHarness } = await importSource(
    "scripts/fixtures/slug-reservation-harness.ts",
    "slugReservationHarness.mjs",
  );
  const calls = { reserve: [], move: [], release: [], check: [] };
  let reserveImpl = async () => ({ result: "ok" });
  let moveImpl = async () => ({ result: "ok" });
  let checkImpl = async () => "available";
  globalThis.window = {
    slugReservations: {
      reserve: async (payload) => { calls.reserve.push(payload); return reserveImpl(payload); },
      move: async (payload) => { calls.move.push(payload); return moveImpl(payload); },
      release: async (payload) => { calls.release.push(payload); },
      check: async (payload) => { calls.check.push(payload); return checkImpl(payload); },
    },
  };

  // reserve conflict/error/throw は held を更新せず、UI向け状態を返す。
  const reserveHarness = createSlugReservationHarness({ currentSlug: "conflict" });
  reserveImpl = async () => ({ result: "conflict" });
  assert.equal(await reserveHarness.reservation.onAvailable("conflict"), "reserved-by-other");
  reserveImpl = async () => ({ result: "error", message: "disk" });
  assert.equal(await reserveHarness.reservation.onAvailable("error"), "check-failed");
  reserveImpl = async () => { throw new Error("ipc"); };
  assert.equal(await reserveHarness.reservation.onAvailable("throw"), "check-failed");
  reserveImpl = async () => ({ result: "ok" });
  assert.equal(await reserveHarness.reservation.onAvailable("held"), "available");
  assert.equal(calls.move.length, 0, "failed reserve must not become held");

  // move conflict は旧 held を維持し、次の move でも旧slugをfromSlugにする。
  moveImpl = async () => ({ result: "conflict" });
  assert.equal(await reserveHarness.reservation.onAvailable("blocked"), "reserved-by-other");
  moveImpl = async () => ({ result: "ok" });
  assert.equal(await reserveHarness.reservation.onAvailable("next"), "available");
  assert.equal(calls.move.at(-1).fromSlug, "held");

  // A/B逆転: stale AはUI状態を上書きせず、実held AからBへ直列moveする。
  let resolveStaleA;
  reserveImpl = ({ slug }) => slug === "a"
    ? new Promise((resolve) => { resolveStaleA = resolve; })
    : Promise.resolve({ result: "ok" });
  moveImpl = async () => ({ result: "ok" });
  const staleHarness = createSlugReservationHarness({ currentSlug: "a" });
  const a = staleHarness.reservation.onAvailable("a");
  staleHarness.setCurrentSlug("b");
  const b = staleHarness.reservation.onAvailable("b");
  await Promise.resolve();
  resolveStaleA({ result: "ok" });
  assert.equal(await a, null, "stale response must not publish a field state");
  assert.equal(await b, "available");
  assert.equal(calls.move.at(-1).fromSlug, "a", "B must move from actual stale-success held A");
  reserveImpl = async () => ({ result: "ok" });
  await staleHarness.reservation.onAvailable("c");
  assert.equal(calls.move.at(-1).fromSlug, "b", "stale A must not overwrite current held B");

  // 後続onAvailableがないinvalid入力への変更では、stale成功分をqueue完了時に解放する。
  {
    const dbHeld = new Set();
    let resolveInvalidA;
    window.slugReservations.reserve = async ({ slug }) => { dbHeld.add(slug); return { result: "ok" }; };
    window.slugReservations.move = async (payload) => new Promise((resolve) => {
      resolveInvalidA = () => {
        dbHeld.delete(payload.fromSlug);
        dbHeld.add(payload.toSlug);
        resolve({ result: "ok" });
      };
    });
    window.slugReservations.release = async ({ slug }) => { dbHeld.delete(slug); };
    const invalidHarness = createSlugReservationHarness({ currentSlug: "h" });
    await invalidHarness.reservation.onAvailable("h");
    const invalidatedMove = invalidHarness.reservation.onAvailable("a");
    invalidHarness.setCurrentSlug("bad slug");
    await Promise.resolve();
    resolveInvalidA();
    assert.equal(await invalidatedMove, null);
    assert.deepEqual([...dbHeld], [], "stale success without a successor must be released");
  }

  // held H から A/B を並行要求してもmutationは直列化する。A成功後にBが失敗した場合、
  // Bは実held Aからmoveを試し、DB/内部heldともAを維持する。
  for (const bFailure of ["conflict", "error", "throw"]) {
    const dbHeld = new Set();
    let resolveA;
    const serialCalls = [];
    window.slugReservations.reserve = async ({ slug }) => {
      dbHeld.add(slug);
      return { result: "ok" };
    };
    window.slugReservations.move = async (payload) => {
      serialCalls.push(payload);
      if (payload.toSlug === "a") {
        return new Promise((resolve) => {
          resolveA = () => {
            dbHeld.delete(payload.fromSlug);
            dbHeld.add(payload.toSlug);
            resolve({ result: "ok" });
          };
        });
      }
      if (payload.toSlug === "b") {
        if (bFailure === "throw") throw new Error("ipc");
        return bFailure === "conflict"
          ? { result: "conflict" }
          : { result: "error", message: "disk" };
      }
      return { result: "conflict" };
    };
    window.slugReservations.release = async ({ slug }) => { dbHeld.delete(slug); };
    const serialHarness = createSlugReservationHarness({ currentSlug: "h" });
    assert.equal(await serialHarness.reservation.onAvailable("h"), "available");
    const moveA = serialHarness.reservation.onAvailable("a");
    serialHarness.setCurrentSlug("b");
    const moveB = serialHarness.reservation.onAvailable("b");
    await Promise.resolve();
    assert.equal(serialCalls.length, 1, "B move must wait until A move settles");
    resolveA();
    assert.equal(await moveA, null);
    assert.equal(await moveB, bFailure === "conflict" ? "reserved-by-other" : "check-failed");
    assert.deepEqual([...dbHeld], ["a"], `B ${bFailure}: DB must retain actual held A`);
    await serialHarness.reservation.onAvailable("probe");
    assert.equal(serialCalls.at(-1).fromSlug, "a", `B ${bFailure}: local held must advance to A`);
    assert.deepEqual([...dbHeld], ["a"]);
  }

  // A成功後、後続A→Bの待機中に入力がinvalid化し、そのBが失敗した場合は、
  // queue末尾でcurrent入力でもない実held Aを解放する。
  for (const bFailure of ["conflict", "error", "throw"]) {
    const dbHeld = new Set();
    const serialCalls = { reserve: [], move: [], release: [] };
    let resolveA;
    let settleB;
    window.slugReservations.reserve = async (payload) => {
      serialCalls.reserve.push(payload);
      if (payload.slug === "probe") return { result: "conflict" };
      dbHeld.add(payload.slug);
      return { result: "ok" };
    };
    window.slugReservations.move = async (payload) => {
      serialCalls.move.push(payload);
      if (payload.toSlug === "a") {
        return new Promise((resolve) => {
          resolveA = () => {
            dbHeld.delete(payload.fromSlug);
            dbHeld.add(payload.toSlug);
            resolve({ result: "ok" });
          };
        });
      }
      return new Promise((resolve, reject) => {
        settleB = () => {
          if (bFailure === "throw") reject(new Error("ipc"));
          else resolve(bFailure === "conflict"
            ? { result: "conflict" }
            : { result: "error", message: "disk" });
        };
      });
    };
    window.slugReservations.release = async (payload) => {
      serialCalls.release.push(payload);
      dbHeld.delete(payload.slug);
    };
    const abandonedHarness = createSlugReservationHarness({ currentSlug: "h" });
    await abandonedHarness.reservation.onAvailable("h");
    const moveA = abandonedHarness.reservation.onAvailable("a");
    abandonedHarness.setCurrentSlug("b");
    const moveB = abandonedHarness.reservation.onAvailable("b");
    await Promise.resolve();
    resolveA();
    assert.equal(await moveA, null);
    await Promise.resolve();
    abandonedHarness.setCurrentSlug("bad slug");
    settleB();
    assert.equal(await moveB, null);
    assert.deepEqual([...dbHeld], [], `stale B ${bFailure}: abandoned held A must be released`);
    assert.ok(serialCalls.release.some((p) => p.slug === "a"));
    assert.equal(await abandonedHarness.reservation.onAvailable("probe"), "reserved-by-other");
    assert.equal(serialCalls.reserve.at(-1).slug, "probe", "internal held must be null after cleanup");
  }

  // stale失敗時でも入力が実held Aへ戻っているならAはcurrentなので解放しない。
  {
    const dbHeld = new Set();
    const moveCalls = [];
    const released = [];
    let settleB;
    window.slugReservations.reserve = async ({ slug }) => { dbHeld.add(slug); return { result: "ok" }; };
    window.slugReservations.move = async (payload) => {
      moveCalls.push(payload);
      if (payload.toSlug === "a") {
        dbHeld.delete(payload.fromSlug);
        dbHeld.add("a");
        return { result: "ok" };
      }
      if (payload.toSlug === "b") {
        return new Promise((resolve) => { settleB = () => resolve({ result: "conflict" }); });
      }
      return { result: "conflict" };
    };
    window.slugReservations.release = async ({ slug }) => { released.push(slug); dbHeld.delete(slug); };
    const currentHeldHarness = createSlugReservationHarness({ currentSlug: "h" });
    await currentHeldHarness.reservation.onAvailable("h");
    await currentHeldHarness.reservation.onAvailable("a");
    const moveB = currentHeldHarness.reservation.onAvailable("b");
    await Promise.resolve();
    currentHeldHarness.setCurrentSlug("a");
    settleB();
    assert.equal(await moveB, null);
    assert.deepEqual([...dbHeld], ["a"]);
    assert.ok(!released.includes("a"), "current held A must not be released");
    await currentHeldHarness.reservation.onAvailable("probe");
    assert.equal(moveCalls.at(-1).fromSlug, "a");
  }

  // confirm: taken/reserved/error は false。変更slugは再reserve成功時のみtrue。
  window.slugReservations.reserve = async (payload) => { calls.reserve.push(payload); return reserveImpl(payload); };
  window.slugReservations.move = async (payload) => { calls.move.push(payload); return moveImpl(payload); };
  window.slugReservations.release = async (payload) => { calls.release.push(payload); };
  window.slugReservations.check = async (payload) => { calls.check.push(payload); return checkImpl(payload); };
  const confirmHarness = createSlugReservationHarness({ originalSlug: "original", currentSlug: "changed" });
  for (const result of ["taken", "reserved-by-other"]) {
    checkImpl = async () => result;
    assert.deepEqual(await confirmHarness.confirmForSave(), { ok: false, state: "reserved-by-other" });
  }
  checkImpl = async () => { throw new Error("offline"); };
  assert.deepEqual(await confirmHarness.confirmForSave(), { ok: false, state: "check-failed" });
  checkImpl = async () => "available";
  reserveImpl = async () => ({ result: "ok" });
  assert.deepEqual(await confirmHarness.confirmForSave(), { ok: true, state: "available" });

  // check後の保存raceでreserve conflictならUI競合 + false。
  const raceHarness = createSlugReservationHarness({ originalSlug: "original", currentSlug: "race" });
  reserveImpl = async () => ({ result: "conflict" });
  assert.deepEqual(await raceHarness.confirmForSave(), { ok: false, state: "reserved-by-other" });

  // 未変更はregistry自己ownerのavailable確認だけでtrue。reserve/moveは呼ばない。
  const unchangedHarness = createSlugReservationHarness({ originalSlug: "same", currentSlug: "same" });
  const writesBefore = calls.reserve.length + calls.move.length;
  checkImpl = async () => "available";
  assert.deepEqual(await unchangedHarness.confirmForSave(), { ok: true, state: "available" });
  assert.equal(calls.reserve.length + calls.move.length, writesBefore);
  checkImpl = async () => "taken";
  assert.deepEqual(await unchangedHarness.confirmForSave(), { ok: false, state: "reserved-by-other" });

  // held は取得時 identity に束縛する。props/current identity が変化しても旧UIDで解放する。
  {
    const identityCalls = { reserve: [], move: [], release: [] };
    window.slugReservations.reserve = async (payload) => { identityCalls.reserve.push(payload); return { result: "ok" }; };
    window.slugReservations.move = async (payload) => { identityCalls.move.push(payload); return { result: "ok" }; };
    window.slugReservations.release = async (payload) => { identityCalls.release.push(payload); };
    window.slugReservations.check = async () => "available";
    const identityHarness = createSlugReservationHarness({ currentSlug: "old", assetUid: UID_A, draftUid: "draft-a" });
    assert.equal(await identityHarness.reservation.onAvailable("old"), "available");
    identityHarness.setIdentity({ assetUid: UID_B, draftUid: "draft-b" });
    await identityHarness.reservation.releaseIfHeld();
    assert.deepEqual(identityCalls.release.at(-1), { slug: "old", assetUid: UID_A });
  }

  // session切替は旧heldを旧UIDでreleaseしてから新identityでreserveする。identity跨ぎmoveは禁止。
  {
    const sequence = [];
    window.slugReservations.reserve = async (payload) => { sequence.push(["reserve", payload]); return { result: "ok" }; };
    window.slugReservations.move = async (payload) => { sequence.push(["move", payload]); return { result: "ok" }; };
    window.slugReservations.release = async (payload) => { sequence.push(["release", payload]); };
    const switched = createSlugReservationHarness({ currentSlug: "old", assetUid: UID_A, draftUid: "draft-a" });
    await switched.reservation.onAvailable("old");
    switched.setIdentity({ assetUid: UID_B, draftUid: "draft-b" });
    switched.setCurrentSlug("new");
    assert.equal(await switched.reservation.onAvailable("new"), "available");
    assert.deepEqual(sequence.slice(-2), [
      ["release", { slug: "old", assetUid: UID_A }],
      ["reserve", { slug: "new", assetUid: UID_B, assetKind: "map", draftUid: "draft-b" }],
    ]);
    assert.ok(!sequence.some(([op, payload]) => op === "move" && payload.fromSlug === "old" && payload.assetUid === UID_B));
  }

  // queued stale cleanupも、mutation enqueue時にsnapshotしたUIDで解放する。
  {
    let finishReserve;
    const releases = [];
    window.slugReservations.reserve = (payload) => new Promise((resolve) => {
      finishReserve = () => resolve({ result: "ok", payload });
    });
    window.slugReservations.release = async (payload) => { releases.push(payload); };
    const queued = createSlugReservationHarness({ currentSlug: "stale", assetUid: UID_A, draftUid: "draft-a" });
    const pending = queued.reservation.onAvailable("stale");
    queued.setIdentity({ assetUid: UID_B, draftUid: "draft-b" });
    queued.setCurrentSlug("bad slug");
    await Promise.resolve();
    finishReserve();
    assert.equal(await pending, null);
    assert.deepEqual(releases, [{ slug: "stale", assetUid: UID_A }]);
  }

  // original復帰のheld解放失敗は保存を止め、再試行成功時だけheldを消して回復する。
  for (const failure of ["conflict", "error", "throw"]) {
    let failRelease = true;
    const retryCalls = { reserve: [], release: [] };
    window.slugReservations.reserve = async (payload) => { retryCalls.reserve.push(payload); return { result: "ok" }; };
    window.slugReservations.release = async (payload) => {
      retryCalls.release.push(payload);
      if (failRelease) {
        if (failure === "throw") throw new Error(failure);
        return { result: failure };
      }
    };
    window.slugReservations.check = async () => "available";
    const restored = createSlugReservationHarness({ originalSlug: "original", currentSlug: "changed", assetUid: UID_A });
    await restored.reservation.onAvailable("changed");
    restored.setCurrentSlug("original");
    assert.deepEqual(await restored.confirmForSave(), { ok: false, state: "check-failed" });
    failRelease = false;
    assert.deepEqual(await restored.confirmForSave(), { ok: true, state: "available" });
    await restored.reservation.onAvailable("probe");
    assert.equal(retryCalls.reserve.at(-1).slug, "probe", "successful retry must clear held");
  }

  // --- counter-based pending が旧 request の finally で新 request の pending を解除しない ---
  {
    let resolveA;
    const harness = createSlugReservationHarness({ currentSlug: "h" });
    // A: 保留中のpromise
    window.slugReservations.reserve = ({ slug }) =>
      slug === "a" ? new Promise((r) => { resolveA = r; }) : Promise.resolve({ result: "ok" });
    window.slugReservations.move = async () => ({ result: "ok" });
    window.slugReservations.release = async () => {};
    const pendingA = harness.reservation.onAvailable("a");
    // A の完了前に slug を "b" に変更して onAvailable("b") を呼ぶ
    harness.setCurrentSlug("b");
    const pendingB = harness.reservation.onAvailable("b");
    // A を完了させる
    await Promise.resolve();
    resolveA({ result: "ok" });
    const resultA = await pendingA;
    const resultB = await pendingB;
    // A は stale なので null、B は最新なので available
    assert.equal(resultA, null, "stale A must return null");
    assert.equal(resultB, "available", "latest B must be available");
  }

  // --- release 失敗が reactive ref をセットし、hasFailedRelease が即座に反映される ---
  // かつ、SlugField の state computed が 'check-failed' になり、close callback が呼ばれないこと(component level behavioral test)。
  {
    window.slugReservations.release = async () => { throw new Error("ipc-fail"); };
    window.slugReservations.reserve = async () => ({ result: "ok" });
    window.slugReservations.check = async () => "available";
    // originalSlug="new" に設定し、"changed" へ予約してから "new" へ復帰させることで
    // SlugField の release失敗検出パス (slug===original && available && hasFailedRelease) を触发する。
    const harness = createSlugReservationHarness({ originalSlug: "new", currentSlug: "new", assetUid: UID_A });
    harness.setAvailabilityInternal("available");
    // slug を "changed" に変更して予約を取得
    harness.setCurrentSlug("changed");
    await harness.reservation.onAvailable("changed");
    // slug を original "new" へ復帰 → sync watch が releaseIfHeld を呼び、失敗する
    harness.setCurrentSlug("new");
    // availability が available のまま (slug===original) なので state computed が check-failed を返す
    await assert.rejects(() => harness.reservation.releaseIfHeld(), /ipc-fail/);
    // composable level: hasFailedRelease は直後に true（reactive ref のため）
    assert.equal(harness.reservation.hasFailedRelease(), true, "hasFailedRelease must reflect rejection immediately");
    // component level behavioral: state computed が 'check-failed' になる
    assert.equal(harness.state.value, "check-failed",
      "SlugField state computed must return check-failed immediately after release failure");
    // 正常系でリセット
    window.slugReservations.release = async () => {};
    harness.setOriginalSlug(undefined);
    await harness.reservation.releaseIfHeld();
    assert.equal(harness.reservation.hasFailedRelease(), false, "hasFailedRelease must clear after successful release");
  }
}

// --- Part SlugField 契約 ---
const slugField = await readSrc("src/components/editor-ui/SlugField.vue");
const slugReservation = await readSrc("src/composables/useSlugReservation.ts");
assert.match(slugField, /assetKind/, "SlugField must accept assetKind prop");
assert.match(slugField, /assetUid/, "SlugField must accept assetUid prop");
assert.match(slugField, /draftUid/, "SlugField must accept draftUid prop");
assert.match(slugField, /originalSlug/, "SlugField must accept originalSlug prop");
assert.match(slugField, /confirmForSave/, "SlugField must expose confirmForSave");
assert.match(slugField, /role="status"/, "SlugField must expose accessible status");
assert.match(slugField, /reserved-by-other/, "SlugField must map reserved-by-other state ()");
assert.match(slugField, /editor_ui\.slug_label/, "SlugField must use editor_ui.slug_label");
assert.match(slugField, /await reservation\.onAvailable/, "SlugField must await reservation result");
assert.match(slugField, /reservationState\.value\s*=\s*result/, "SlugField must reflect reservation result in field state");
assert.doesNotMatch(slugField, /void reservation\.onAvailable/, "SlugField must not discard reservation result");
assert.doesNotMatch(slugField, /void reservation\.releaseIfHeld\(\)/,
  "original slug release must handle rejection and publish check-failed");
// counter-based pending (reservationPendingCount > 0) が onAvailable 中に available を抑制する
assert.match(slugField, /reservationPendingCount/, "SlugField must use counter-based pending ()");
assert.doesNotMatch(slugField, /onAvailablePending\b/, "SlugField must not use boolean onAvailablePending ()");
// hasFailedRelease() は state computed の release失敗検出パス内で呼ばれ、
// Vue computed が再評価されることをregexで保証する。
assert.match(slugField, /hasFailedRelease\(\)\)\s*\{[\s\S]*?return\s+['"]check-failed['"]/,
  "SlugField state computed must return 'check-failed' when hasFailedRelease() is true ()");
// useSlugReservation が reactive ref を export していること（hasFailedRelease内部が .value を使う）
assert.match(slugReservation, /releaseFailed\.value|releasePending\.value/,
  "useSlugReservation must expose releaseFailed/releasePending as reactive refs ()");

// --- Part useSlugAvailability の 6 状態写像（D1） ---
const avail = await readSrc("src/composables/useSlugAvailability.ts");
assert.match(avail, /invalid-format|invalid_format/, "must expose invalid-format state (D1)");
assert.match(avail, /reserved-by-other/, "must map taken -> reserved-by-other (D1)");
assert.match(avail, /check-failed|check_failed/, "must map unavailable -> check-failed (D1)");
assert.match(avail, /window\.slugReservations\.check/, "Slug UI composable must use the new tri-state API");
assert.doesNotMatch(avail, /window\.assets\.checkSlug/, "Slug UI composable must not depend on the legacy API ");

// case 17は5 Edit直書きだけでなく、共通SlugField→composableの依存グラフまで監査する。
assert.match(slugField, /useSlugAvailability/, "SlugField must depend on the sanctioned availability composable");
for (const rel of [
  "src/components/editor-ui/SlugField.vue",
  "src/composables/useSlugAvailability.ts",
  "src/views/MapEdit.vue",
  "src/views/AppEdit.vue",
  "src/views/PoiEdit.vue",
  "src/views/PoiSourceList.vue",
  "src/components/basemap/BaseMapEdit.vue",
  "src/components/assets/AssetEdit.vue",
]) {
  const src = await readSrc(rel);
  assert.doesNotMatch(src, /window\.assets\.checkSlug/, `${rel} must not use legacy checkSlug in the slug UI graph `);
}

// --- Part 新 label キー（11 locale） ---
for (const loc of LOCALES) {
  const t = JSON.parse(await readSrc(`public/locales/${loc}/translation.json`));
  assert.ok(t.editor_ui?.slug_label != null, `editor_ui.slug_label missing in ${loc}`);
  assert.ok(t.editor_ui?.default_lang_label != null, `editor_ui.default_lang_label missing in ${loc}`);
}
const ja = JSON.parse(await readSrc("public/locales/ja/translation.json"));
assert.equal(ja.editor_ui.slug_label, "スラッグ (ID)"); // b 決定2 確定語彙
assert.equal(ja.editor_ui.default_lang_label, "デフォルト言語");

console.log("smoke Part C: OK");

// --- Part D: BaseMap/Asset が SlugField を使い、生 checkSlug が残らない ---
for (const rel of ["src/components/basemap/BaseMapEdit.vue", "src/components/assets/AssetEdit.vue"]) {
  const src = await readSrc(rel);
  assert.match(src, /SlugField/, `${rel} must use SlugField`);
  assert.doesNotMatch(src, /window\.assets\.checkSlug/, `${rel} must drop raw checkSlug `);
  const discard = src.slice(src.indexOf("async function discardDraft"), src.indexOf("function saveFailure"));
  assert.match(discard, /await slugField\.value\?\.release\(\)/,
    `${rel} new draft discard must await slug reservation release`);
  assert.ok(discard.indexOf("await slugField.value?.release()") < discard.indexOf("await draftLifecycle.discard()"),
    `${rel} must release reservation before discarding/closing the draft`);
}
console.log("smoke Part D: OK");

// --- Part E: POI の slug UI は PoiEdit の SlugField に一元化、生 checkSlug 撤去 ---
// POI の新規/複製/インポートは遅延作成へ統一（一覧は行を作らず /poisources/new の
// 未作成モードへ遷移。行の作成は PoiEdit 保存時の createLocal(fc) が担う）。複製は reserveCopySlug
// (共通文法) + duplicateEditorPath 遷移。slug 編集・予約 lifecycle は PoiEdit 側 SlugField が担う。
const poiEditSrc = await readSrc("src/views/PoiEdit.vue");
assert.match(poiEditSrc, /SlugField/, "PoiEdit must use SlugField");
assert.doesNotMatch(poiEditSrc, /window\.assets\.checkSlug/, "PoiEdit must drop raw checkSlug ");
const poiSourceListSrc = await readSrc("src/views/PoiSourceList.vue");
assert.doesNotMatch(poiSourceListSrc, /window\.assets\.checkSlug/, "PoiSourceList must drop raw checkSlug ");
assert.match(poiSourceListSrc, /reserveCopySlug/, "PoiSourceList duplicate must reserve slug via reserveCopySlug (T10)");
assert.doesNotMatch(poiSourceListSrc, /poiSources\.createLocal\(/, "PoiSourceList must not createLocal directly (T10b deferred creation)");
assert.match(poiSourceListSrc, /duplicateEditorPath/, "PoiSourceList duplicate must navigate via duplicateEditorPath (T10b)");
assert.match(poiSourceListSrc, /\/poisources\/new/, "PoiSourceList create must navigate to /poisources/new (T10b)");
console.log("smoke Part E: OK");

// --- Part F1: AppEdit が SlugField、一意性ボタン撤去 ---
const appEditSrc = await readSrc("src/views/AppEdit.vue");
assert.match(appEditSrc, /SlugField/, "AppEdit must use SlugField");
assert.doesNotMatch(appEditSrc, /appedit\.uniqueness_button/, "AppEdit must drop uniqueness button ");
assert.doesNotMatch(appEditSrc, /window\.assets\.checkSlug/, "AppEdit must drop raw checkSlug ");
console.log("smoke Part F1: OK");

// --- Part F2: MapEdit が SlugField、旧改名 flow 撤去、renameFromSlug を保存へ渡す ---
const mapEditVue = await readSrc("src/views/MapEdit.vue");
assert.match(mapEditVue, /SlugField/, "MapEdit must use SlugField");
assert.doesNotMatch(mapEditVue, /mapedit\.uniqueness_button/, "MapEdit must drop uniqueness button ");
assert.doesNotMatch(mapEditVue, /copy_or_move/, "MapEdit must drop copy_or_move dialog ");
assert.doesNotMatch(mapEditVue, /`Change:\$\{/, "MapEdit must drop Change: status (D5)");
assert.match(mapEditVue, /renameFromSlug/, "MapEdit must pass renameFromSlug on rename save (D5)");
assert.doesNotMatch(mapEditVue, /window\.assets\.checkSlug/, "MapEdit must drop raw checkSlug ");
console.log("smoke Part F2: OK");

// --- Part G: 5 Edit 先頭が タイトル→スラッグ(ID)→デフォルト言語、ラベル統一(case 7/b決定2) ---
// 順序は template 内の初出 index で検証する(title label → <SlugField → default_lang_label)。
const EDIT_ORDER = [
  ["src/views/MapEdit.vue", 'mapedit.map_title_label'],
  ["src/views/AppEdit.vue", 'appedit.app_name'],
  ["src/views/PoiEdit.vue", 'poisource.title_label'],
  ["src/components/basemap/BaseMapEdit.vue", 'basemap.modal.title_label'],
  ["src/components/assets/AssetEdit.vue", 'assetlist.title_label'],
];
for (const [rel, titleKey] of EDIT_ORDER) {
  const src = await readSrc(rel);
  assert.match(src, /editor_ui\.default_lang_label/, `${rel} must use editor_ui.default_lang_label `);
  const titleAt = src.indexOf(titleKey);
  const slugAt = src.search(/<SlugField[\s>]/);
  const langAt = src.indexOf("editor_ui.default_lang_label");
  assert.ok(titleAt >= 0 && slugAt >= 0 && langAt >= 0, `${rel} must contain title/slug/default-lang fields`);
  assert.ok(titleAt < slugAt && slugAt < langAt,
    `${rel} field order must be title -> slug -> default language : title@${titleAt} slug@${slugAt} lang@${langAt}`);
}
// 廃止キーは未参照化のみ(削除は T12)。参照が 0 であることを確認。
for (const [rel, keys] of [
  ["src/views/MapEdit.vue", /mapedit\.uniqueness_button|mapedit\.check_uniqueness|mapedit\.copy_or_move/],
  ["src/views/AppEdit.vue", /appedit\.uniqueness_button|appedit\.check_uniqueness/],
]) {
  const src = await readSrc(rel);
  assert.doesNotMatch(src, keys, `${rel} must not reference retired keys (D10)`);
}
console.log("smoke Part G: OK");

// --- Part H: 診断が DiagnosticFeedback/EditorField へ移行、旧 alert/独自 banner 撤去 ---
for (const rel of ["src/views/MapEdit.vue", "src/views/AppEdit.vue", "src/views/PoiEdit.vue", "src/views/PoiSourceList.vue"]) {
  const src = await readSrc(rel);
  assert.match(src, /DiagnosticFeedback|EditorField/, `${rel} must use diagnostic primitives `);
  // 保存 operation エラーは DiagnosticFeedback scope="operation" で表示する
  assert.match(src, /scope="operation"/, `${rel} must surface save errors as operation diagnostics `);
  // window.alert の独自診断は残らない
  assert.doesNotMatch(src, /window\.alert\(|[^.\w]alert\(t\(/, `${rel} must not use raw alert for diagnostics `);
}
// AppEdit の旧 is-invalid 条件付き appIDError banner が残らない
const appH = await readSrc("src/views/AppEdit.vue");
assert.doesNotMatch(appH, /appIDError && appIDError !== 'appedit\.check_uniqueness'/, "AppEdit must drop legacy is-invalid banner");
console.log("smoke Part H: OK");

// --- Part I: EditorTabs が nav-tabs 同等 DOM を出力し、Map/App が採用(case 9/) ---
const tabs = await readSrc("src/components/editor-ui/EditorTabs.vue");
assert.match(tabs, /nav-tabs/, "EditorTabs must output nav-tabs DOM (S6)");
assert.match(tabs, /nav-link/, "EditorTabs must output nav-link");
assert.match(tabs, /aria-selected/, "EditorTabs must set aria-selected");
assert.match(tabs, /role="tab"/, "EditorTabs must set role=tab");
assert.match(tabs, /tabindex/, "EditorTabs must manage tabindex");
assert.match(tabs, /disabledReasonKey|disabled-reason/, "EditorTabs must support disabled reason tooltip");
const mapI = await readSrc("src/views/MapEdit.vue");
assert.match(mapI, /EditorTabs/, "MapEdit must use EditorTabs");
assert.match(mapI, /editor_ui\.tabs\./, "MapEdit must use tab vocabulary");
const appI = await readSrc("src/views/AppEdit.vue");
assert.match(appI, /EditorTabs/, "AppEdit must use EditorTabs");
assert.match(appI, /editor_ui\.tabs\./, "AppEdit must use tab vocabulary");
// tab 語彙(11 locale) の存在
for (const loc of LOCALES) {
  const t = JSON.parse(await readSrc(`public/locales/${loc}/translation.json`));
  assert.ok(t.editor_ui?.tabs != null, `editor_ui.tabs missing in ${loc}`);
}
// ja の確定語彙
const jaI = JSON.parse(await readSrc("public/locales/ja/translation.json"));
assert.equal(jaI.editor_ui.tabs.metadata, "メタデータ編集");
assert.equal(jaI.editor_ui.tabs.gcps, "対応点編集");
assert.equal(jaI.editor_ui.tabs.base_maps, "ベースマップ選択");
assert.equal(jaI.editor_ui.tabs.pois, "POI選択");
assert.equal(jaI.editor_ui.tabs.maps, "地図選択");
assert.equal(jaI.editor_ui.tabs.preview, "プレビュー");
console.log("smoke Part I: OK");

// --- Part J1: placeholder 全角 …(AppEdit picker 系、case 11 = T6 持ち越し) ---
// AppEdit の picker 検索 placeholder(ベースマップ検索)は i18n 値側に半角 ... が残っていた。
for (const loc of LOCALES) {
  const t = JSON.parse(await readSrc(`public/locales/${loc}/translation.json`));
  assert.doesNotMatch(String(t.appedit?.search_base_maps ?? ""), /\.\.\./,
    `appedit.search_base_maps must use full-width … in ${loc} `);
}

// --- Part J2: assetDraftLifecycleCore の checkpoint clean 即時除去(D9/case 10、vite bundle → node) ---
{
  const { mkdir, mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const path = await import("node:path");
  const { build } = await import("vite");
  const projectRoot = new URL("..", import.meta.url).pathname;
  const scratchRoot = path.join(projectRoot, ".tmp-smoke");
  await mkdir(scratchRoot, { recursive: true });
  const workDir = await makeSmokeScratch("t7-draft-core-");
  const entryFile = path.join(workDir, "entry.ts");
  const outFile = path.join(workDir, "dist", "entry.mjs");
  await writeFile(entryFile, `
import assert from "node:assert/strict";
import { createAssetDraftLifecycleCore } from ${JSON.stringify(path.join(projectRoot, "src/composables/assetDraftLifecycleCore.ts"))};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// fake api: put/remove を記録。setTimeoutFn は callback を捕捉して手動実行する
function makeHarness() {
  const api = {
    puts: [] as unknown[],
    removed: [] as Array<{ kind: string; assetUid: string }>,
    put(draft: any) { this.puts.push(draft); return Promise.resolve(); },
    remove(kind: any, assetUid: string) { this.removed.push({ kind, assetUid }); return Promise.resolve(); },
    flushSync() { return { ok: true }; },
  };
  let pending: (() => void | Promise<void>) | null = null;
  const core = createAssetDraftLifecycleCore({
    api,
    delayMs: 1,
    setTimeoutFn: (cb) => { pending = cb; return 0 as any; },
    clearTimeoutFn: () => { pending = null; },
  });
  return { api, core, firePending: async () => { const cb = pending; pending = null; if (cb) await cb(); } };
}

// (1) dirty → 手動 persist → schedule(false)(checkpoint clean)で remove が即時呼ばれる(D9)
{
  const { api, core, firePending } = makeHarness();
  core.open({ kind: "map", assetUid: "uid-1", baseRevision: 3 }, () => ({ v: 1 }));
  core.schedule(true);
  await firePending(); // 手動 persist
  assert.equal(api.puts.length, 1);
  core.schedule(false); // Undo 等で checkpoint clean
  await flush();
  assert.deepEqual(api.removed, [{ kind: "map", assetUid: "uid-1" }]);
}

// (2) wasDirty ガード: 一度も dirty になっていない schedule(false) は remove しない
{
  const { api, core } = makeHarness();
  core.open({ kind: "app", assetUid: "uid-2", baseRevision: null }, () => ({}));
  core.schedule(false);
  await flush();
  assert.deepEqual(api.removed, []);
}

// (3) clean → clean の再 schedule(false) は remove を重ねない(遷移時のみ)
{
  const { api, core, firePending } = makeHarness();
  core.open({ kind: "map", assetUid: "uid-3", baseRevision: 1 }, () => ({}));
  core.schedule(true);
  await firePending();
  core.schedule(false);
  await flush();
  core.schedule(false);
  await flush();
  assert.equal(api.removed.length, 1);
}

console.log("draft core unit: OK");
`);
  await build({
    root: workDir,
    configFile: false,
    logLevel: "error",
    build: {
      outDir: path.join(workDir, "dist"),
      lib: { entry: entryFile, formats: ["es"], fileName: () => "entry.mjs" },
      rollupOptions: { external: ["node:assert/strict"] },
      minify: false,
      emptyOutDir: true,
    },
  });
  await import(path.resolve(outFile));
  await rm(workDir, { recursive: true, force: true });
}
console.log("smoke Part J: OK");

// --- Part K: case 6 新規開始の UID採番→予約成功→初期draft即時保存 を実コードで保証する ---
// 5 Edit とも新規の事前採番 uid で予約・保存し、予約成功(state=available)時に
// 初期draftを即時flushする仕組みを持つ(S3 / b / D11改)。
// Map/App/BaseMap は create: true flag dispatch(b)。POI/Asset は dedicated create endpoint へ uid を通す(D11改)。
const FLAG_EDIT_VIEWS = [
  "src/views/MapEdit.vue",
  "src/views/AppEdit.vue",
  "src/components/basemap/BaseMapEdit.vue",
];
const DEDICATED_EDIT_VIEWS = [
  "src/views/PoiEdit.vue",
  "src/components/assets/AssetEdit.vue",
];
for (const rel of FLAG_EDIT_VIEWS) {
  const src = await readSrc(rel);
  assert.match(src, /create\s*[=:]\s*(true|!)/, `${rel} must pass create flag on new save (case 6/D11)`);
}
for (const rel of [...FLAG_EDIT_VIEWS, ...DEDICATED_EDIT_VIEWS]) {
  const src = await readSrc(rel);
  assert.match(src, /crypto\.randomUUID|newMapUid|newAppUid|document\.value\.uid|modal\.uid|\.uid\b/, `${rel} must use preset uid for new asset `);
}

// 予約成功時に初期draftを即時保存する共通仕組みの存在を検証する。
// SlugField state-change を watch し、available + new asset で flush する。
const persistComposable = await readSrc("src/composables/useInitialDraftPersist.ts");
assert.match(persistComposable, /available/, "useInitialDraftPersist must watch for available state");
assert.match(persistComposable, /flush|persistNow/, "useInitialDraftPersist must flush draft on reservation success");

// 全5 Edit が useInitialDraftPersist を使う
const ALL_EDIT_VIEWS = [...FLAG_EDIT_VIEWS, ...DEDICATED_EDIT_VIEWS];
for (const rel of ALL_EDIT_VIEWS) {
  const src = await readSrc(rel);
  assert.match(src, /useInitialDraftPersist/, `${rel} must use useInitialDraftPersist `);
}

// POI 複製は遅延作成へ統一。reserveCopySlug が uid/slug を事前採番・予約し、
// 一覧は duplicateEditorPath で未作成モードへ遷移するだけ。行の作成は PoiEdit 保存時の
// createLocal({ uid: newPoiUid, fc }) が担う (case 6 の帰属一貫性 = 予約uid = draftUid = create uid)
const poiListSrc = await readSrc("src/views/PoiSourceList.vue");
assert.match(poiListSrc, /reserveCopySlug\(/,
  "POI duplicate must reserve slug via reserveCopySlug ");
assert.match(poiListSrc, /duplicateEditorPath\("\/poisources\/new"/,
  "POI duplicate must navigate to /poisources/new via duplicateEditorPath (T10b deferred creation)");
const poiEditSrcForCreate = await readSrc("src/views/PoiEdit.vue");
assert.match(poiEditSrcForCreate, /createLocal\(\{[^}]*uid: newPoiUid\.value/,
  "POI save in uncreated mode must createLocal with pre-reserved uid ");

console.log("smoke Part K: OK");

// --- Part L: slug reservation IPC runtime validation ---
// 型だけに依存せず、main境界で不正 kind・空 slug/UID・必須フィールド欠落を拒否する。
const ipcSrc = await readSrc("electron/ipc/slugReservations.ts");
assert.match(ipcSrc, /validate|assert|throw|reject/, "slugReservations IPC must validate payloads at main boundary");
// 正しい kind 値のみを受け付ける
assert.match(ipcSrc, /map.*app.*poi-source.*base-map.*image-asset|SlugFieldKind|VALID_KINDS|allowedKinds/, "IPC must validate assetKind against allowed set");
// 空 slug/UID を拒否(generic requireString helper が各フィールドで空を拒否する)
assert.match(ipcSrc, /requireString|!slug|slug\.trim\(\)|slug\.length|isEmpty/, "IPC must reject empty slug");
assert.match(ipcSrc, /requireString.*assetUid|!assetUid|assetUid\.trim\(\)|assetUid\.length/, "IPC must reject empty assetUid");

console.log("smoke Part L: OK");

// --- Part N: case 4 実DB統合 - promote conflict が registerAsset INSERT を rollbackする ---
// Service unit のSQL模擬ではなく、asset_registry + slug_reservations の両テーブルを使い、
// promote conflict 時に asset_registry への INSERT が rollback されることを検証する。
{
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA journal_mode=WAL");
  db.exec(`
    CREATE TABLE asset_registry (
      uid TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE
    );
    CREATE TABLE slug_reservations (
      slug TEXT PRIMARY KEY,
      asset_uid TEXT NOT NULL,
      asset_kind TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      draft_uid TEXT,
      lease_expires_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const now = () => new Date("2026-07-15T00:00:00Z").toISOString();
  const svc = createSlugReservationService({ db, instanceId: "inst-A", now });

  // 他 uid が予約中の slug へ promote → conflict → registerAsset は rollback
  svc.reserve({ slug: "clash", assetUid: UID_B, assetKind: "map", draftUid: "d-B" });
  let threw = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    const promote = svc.promoteWithin(db, { slug: "clash", assetUid: UID_A });
    if (!promote.ok) throw new Error("conflict");
    // promote が conflict なのでここには到達しない
    db.prepare("INSERT INTO asset_registry (uid, kind, slug) VALUES (?, ?, ?)").run(UID_A, "map", "clash");
    db.exec("COMMIT");
  } catch {
    threw = true;
    try { db.exec("ROLLBACK"); } catch { /* transaction already rolled back */ }
  }
  assert.equal(threw, true, "promote conflict must prevent registry INSERT");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM asset_registry WHERE slug=?").get("clash").c, 0,
    "registry must not contain the clashed slug (transaction rollback)");

  // 自 uid の予約 → promote 成立 → registerAsset 成功 → 予約消化
  svc.reserve({ slug: "mine", assetUid: UID_A, assetKind: "map", draftUid: "d-A" });
  db.exec("BEGIN IMMEDIATE");
  const promoteOk = svc.promoteWithin(db, { slug: "mine", assetUid: UID_A });
  assert.deepEqual(promoteOk, { ok: true });
  db.prepare("INSERT INTO asset_registry (uid, kind, slug) VALUES (?, ?, ?)").run(UID_A, "map", "mine");
  db.exec("COMMIT");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM asset_registry WHERE slug=?").get("mine").c, 1,
    "registry must contain the promoted slug");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("mine").c, 0,
    "reservation must be consumed after successful promote");

  db.close();
}
console.log("smoke Part N: OK");

// --- Part O: uid の大小の所有判定は資産の種類に従う ---
// 画像アセット（asset）は保存時に uid を小文字へ揃える（SqliteDataService.createAssetRow）ので
// 予約と promote の照合は大小を区別しない。背景地図などは完全一致で、大小だけが違う uid は
// 別の資産（別の行）として扱う。所有判定を一律に大小区別しないと、大小だけが違う別の背景地図を
// 同じ所有者として扱ってしまう。
{
  const UPPER = "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE";
  const lower = UPPER.toLowerCase();
  const now = () => new Date("2026-07-15T00:00:00Z").toISOString();

  // (1) 背景地図（base_map）: 大小だけが違う uid は別の所有者
  {
    const db = makeDb();
    const svc = createSlugReservationService({ db, instanceId: "inst-A", now });
    assert.equal(svc.reserve({ slug: "case-map", assetUid: UPPER, assetKind: "base_map", draftUid: UPPER }).result, "ok");
    assert.equal(svc.promoteWithin(db, { slug: "case-map", assetUid: lower }).ok, false,
      "base_map では大小だけが違う uid は別所有者で promote は conflict");
    assert.equal(svc.check({ slug: "case-map", excludeUid: lower }), "reserved-by-other",
      "base_map では大小だけが違う uid の予約は他者予約");
    svc.release({ slug: "case-map", assetUid: lower });
    assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("case-map").c, 1,
      "base_map の予約は大小だけが違う uid からの release では消えない");
    assert.deepEqual(svc.promoteWithin(db, { slug: "case-map", assetUid: UPPER }), { ok: true },
      "base_map では完全一致の uid で promote は成立");
    assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("case-map").c, 0,
      "base_map の予約は完全一致の promote で消化される");
    db.close();
  }

  // (2) 画像アセット（asset）: 保存時に uid が小文字へ揃っても自分の予約として扱う
  {
    const db = makeDb();
    const svc = createSlugReservationService({ db, instanceId: "inst-A", now });
    assert.equal(svc.reserve({ slug: "case-asset", assetUid: UPPER, assetKind: "asset", draftUid: UPPER }).result, "ok");
    assert.deepEqual(svc.promoteWithin(db, { slug: "case-asset", assetUid: lower }), { ok: true },
      "asset では保存時に小文字へ揃えた uid でも自分の予約として promote が成立する");
    assert.equal(db.prepare("SELECT COUNT(*) c FROM slug_reservations WHERE slug=?").get("case-asset").c, 0,
      "asset の予約は大小が違っても promote で消化される");
    db.close();
  }

  // (3) registry の所有判定も同じ規約
  {
    const db = makeDb();
    const svc = createSlugReservationService({
      db,
      instanceId: "inst-A",
      now,
      registryOwner: (slug) => {
        const row = db.prepare("SELECT uid, kind FROM asset_registry WHERE slug=?").get(slug);
        return row == null ? null : { uid: String(row.uid), kind: String(row.kind) };
      },
    });
    db.prepare("INSERT INTO asset_registry(uid, kind, slug) VALUES (?, ?, ?)").run(UPPER, "base_map", "reg-map");
    assert.equal(svc.check({ slug: "reg-map", excludeUid: lower }), "taken",
      "base_map の registry 行は大小だけが違う uid からも他者所有");
    assert.equal(svc.check({ slug: "reg-map", excludeUid: UPPER }), "available",
      "base_map の registry 行は完全一致の uid から自分のもの");
    db.prepare("INSERT INTO asset_registry(uid, kind, slug) VALUES (?, ?, ?)").run(lower, "asset", "reg-asset");
    assert.equal(svc.check({ slug: "reg-asset", excludeUid: UPPER }), "available",
      "asset の registry 行は大小だけが違えど自分のもの");
    db.close();
  }
}
console.log("smoke Part O: OK");
