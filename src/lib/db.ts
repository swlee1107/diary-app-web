/**
 * IndexedDB persistence layer — browser mirror of the desktop app's
 * src/db.py schema. One entry per entry_date, capsules keyed by uuid,
 * tombstone stores for purges, and a meta store (device id, sync state).
 *
 * Timestamps use SQLite's `datetime('now')` format in UTC
 * ("YYYY-MM-DD HH:MM:SS") so they compare correctly with the desktop's
 * last-write-wins timestamps.
 */
import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Conflict, SnapshotCapsule, SnapshotEntry } from "./merge";

export interface EntryRow {
  entry_date: string; // 'YYYY-MM-DD', primary key
  content: string;
  mood: string | null;
  tags: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CapsuleRow {
  uuid: string; // primary key, device-independent merge key
  open_date: string; // 'YYYY-MM-DD'
  content: string;
  title: string | null;
  created_at: string;
  opened: boolean;
}

interface DiaryDB extends DBSchema {
  entries: {
    key: string;
    value: EntryRow;
    indexes: { "by-updated": string };
  };
  capsules: {
    key: string;
    value: CapsuleRow;
  };
  deleted_dates: {
    key: string;
    value: { entry_date: string; deleted_at: string };
  };
  deleted_capsules: {
    key: string;
    value: { uuid: string; deleted_at: string };
  };
  conflicts: {
    key: number;
    value: ConflictRecord;
    indexes: {};
  };
  meta: {
    key: string;
    value: { key: string; value: unknown };
  };
}

/** A preserved merge loser (desktop keeps these under backups/conflicts/). */
export interface ConflictRecord {
  id?: number;
  created_at: string;
  kind: string;
  key: string;
  winner: string;
  loser_side: string;
  loser_updated_at: string | null;
  loser_content: string;
  remote_device: string;
}

const DB_NAME = "diary-app-web";
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<DiaryDB>> | null = null;

/** Test hook: close and delete the database so the next open is fresh. */
export async function resetDbForTests(): Promise<void> {
  if (dbPromise) {
    const db = await dbPromise;
    db.close();
    dbPromise = null;
  }
  await deleteDB(DB_NAME);
}

function getDb(): Promise<IDBPDatabase<DiaryDB>> {
  if (!dbPromise) {
    dbPromise = openDB<DiaryDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains("entries")) {
          const entries = db.createObjectStore("entries", { keyPath: "entry_date" });
          entries.createIndex("by-updated", "updated_at");
        }
        if (!db.objectStoreNames.contains("capsules")) {
          db.createObjectStore("capsules", { keyPath: "uuid" });
        }
        if (!db.objectStoreNames.contains("deleted_dates")) {
          db.createObjectStore("deleted_dates", { keyPath: "entry_date" });
        }
        if (!db.objectStoreNames.contains("deleted_capsules")) {
          db.createObjectStore("deleted_capsules", { keyPath: "uuid" });
        }
        if (!db.objectStoreNames.contains("conflicts")) {
          db.createObjectStore("conflicts", { keyPath: "id", autoIncrement: true });
        }
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }
      },
    });
  }
  return dbPromise;
}

/** UTC timestamp "YYYY-MM-DD HH:MM:SS.mmm" (SQLite datetime('now') format
 * with milliseconds for finer last-write-wins resolution; plain string
 * comparison stays consistent with the desktop's second-precision stamps).
 * Monotonic within this tab: two saves issued in the same millisecond are
 * guaranteed strictly increasing stamps (clock skew aside). */
let lastStampMs = 0;

export function nowUtc(): string {
  let ms = Date.now();
  if (ms <= lastStampMs) {
    ms = lastStampMs + 1;
  }
  lastStampMs = ms;
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}` +
    `.${String(d.getUTCMilliseconds()).padStart(3, "0")}`
  );
}

/** Local calendar date 'YYYY-MM-DD' (desktop parity: capsule locks are local). */
export function todayLocal(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// --- meta -----------------------------------------------------------------

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const db = await getDb();
  const row = await db.get("meta", key);
  return row?.value as T | undefined;
}

export async function putMeta(key: string, value: unknown): Promise<void> {
  const db = await getDb();
  await db.put("meta", { key, value });
}

/** Stable per-browser-install device id (the Drive snapshot file name key). */
export async function getDeviceId(): Promise<string> {
  let id = await getMeta<string>("device_id");
  if (!id) {
    id = crypto.randomUUID();
    await putMeta("device_id", id);
  }
  return id;
}

// --- entries ----------------------------------------------------------------

export async function getEntry(entryDate: string): Promise<EntryRow | undefined> {
  const db = await getDb();
  return db.get("entries", entryDate);
}

/** Create or update an entry, stamping created_at/updated_at. Explicit
 * stamps passed by the caller win (desktop importer parity: seeded/fixture
 * rows keep their original timestamps); ordinary saves are stamped now. */
export async function putEntry(
  entry: Partial<EntryRow> & { entry_date: string },
): Promise<EntryRow> {
  const db = await getDb();
  const tx = db.transaction("entries", "readwrite");
  const existing = await tx.store.get(entry.entry_date);
  const now = nowUtc();
  const row: EntryRow = {
    entry_date: entry.entry_date,
    content: entry.content ?? existing?.content ?? "",
    mood: entry.mood !== undefined ? entry.mood : (existing?.mood ?? null),
    tags: entry.tags !== undefined ? entry.tags : (existing?.tags ?? null),
    created_at: entry.created_at ?? existing?.created_at ?? now,
    // cleared_at style writes pass deleted_at explicitly; ordinary saves keep it.
    deleted_at: entry.deleted_at !== undefined ? entry.deleted_at : (existing?.deleted_at ?? null),
    updated_at: entry.updated_at ?? now,
  };
  await tx.store.put(row);
  await tx.done;
  return row;
}

/** Live entries (trash excluded), newest date first. */
export async function listEntries(): Promise<EntryRow[]> {
  const db = await getDb();
  const all = await db.getAll("entries");
  return all
    .filter((e) => e.deleted_at === null)
    .sort((a, b) => (a.entry_date < b.entry_date ? 1 : a.entry_date > b.entry_date ? -1 : 0));
}

/** Trash rows (deleted_at set), most recently deleted first. */
export async function listTrash(): Promise<EntryRow[]> {
  const db = await getDb();
  const all = await db.getAll("entries");
  return all
    .filter((e) => e.deleted_at !== null)
    .sort((a, b) => ((a.deleted_at ?? "") < (b.deleted_at ?? "") ? 1 : -1));
}

export async function restoreEntry(entryDate: string): Promise<void> {
  const db = await getDb();
  const row = await db.get("entries", entryDate);
  if (row && row.deleted_at !== null) {
    await db.put("entries", { ...row, deleted_at: null, updated_at: nowUtc() });
  }
}

/** Permanently delete an entry and record a tombstone (desktop purge parity). */
export async function purgeEntry(entryDate: string): Promise<void> {
  const db = await getDb();
  const now = nowUtc();
  const tx = db.transaction(["entries", "deleted_dates"], "readwrite");
  await tx.objectStore("entries").delete(entryDate);
  await tx.objectStore("deleted_dates").put({ entry_date: entryDate, deleted_at: now });
  await tx.done;
}

export async function listDeletedDates(): Promise<Record<string, string>> {
  const db = await getDb();
  const rows = await db.getAll("deleted_dates");
  return Object.fromEntries(rows.map((r) => [r.entry_date, r.deleted_at]));
}

export async function recordDeletedDates(map: Record<string, string>): Promise<void> {
  const db = await getDb();
  const tx = db.transaction("deleted_dates", "readwrite");
  for (const [entryDate, deletedAt] of Object.entries(map)) {
    const existing = await tx.store.get(entryDate);
    if (!existing || existing.deleted_at < deletedAt) {
      await tx.store.put({ entry_date: entryDate, deleted_at: deletedAt });
    }
  }
  await tx.done;
}

// --- capsules ---------------------------------------------------------------

function newUuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return "uuid-unsupported";
}

/** Insert or update a capsule by uuid. opened never goes backwards. */
export async function putCapsule(capsule: Partial<CapsuleRow> & { open_date: string; content: string }): Promise<string> {
  const db = await getDb();
  const uuid = capsule.uuid ?? newUuid();
  const tx = db.transaction("capsules", "readwrite");
  const existing = await tx.store.get(uuid);
  const row: CapsuleRow = {
    uuid,
    open_date: capsule.open_date,
    content: capsule.content,
    title: capsule.title !== undefined ? capsule.title : (existing?.title ?? null),
    created_at: existing?.created_at ?? nowUtc(),
    opened: Boolean(existing?.opened) || Boolean(capsule.opened),
  };
  await tx.store.put(row);
  await tx.done;
  return uuid;
}

export async function listCapsules(): Promise<CapsuleRow[]> {
  const db = await getDb();
  const all = await db.getAll("capsules");
  return all.sort((a, b) =>
    a.open_date < b.open_date ? -1 : a.open_date > b.open_date ? 1 : a.created_at < b.created_at ? -1 : 1,
  );
}

export async function getCapsule(uuid: string): Promise<CapsuleRow | undefined> {
  const db = await getDb();
  return db.get("capsules", uuid);
}

/** Mark as opened (monotonic; any date — UI gates the button by open_date). */
export async function openCapsule(uuid: string): Promise<void> {
  const db = await getDb();
  const row = await db.get("capsules", uuid);
  if (row && !row.opened) {
    await db.put("capsules", { ...row, opened: true });
  }
}

/** Permanently delete a capsule and record a tombstone. */
export async function deleteCapsule(uuid: string): Promise<void> {
  const db = await getDb();
  const now = nowUtc();
  const tx = db.transaction(["capsules", "deleted_capsules"], "readwrite");
  await tx.objectStore("capsules").delete(uuid);
  await tx.objectStore("deleted_capsules").put({ uuid, deleted_at: now });
  await tx.done;
}

export async function listDeletedCapsules(): Promise<Record<string, string>> {
  const db = await getDb();
  const rows = await db.getAll("deleted_capsules");
  return Object.fromEntries(rows.map((r) => [r.uuid, r.deleted_at]));
}

export async function recordDeletedCapsules(map: Record<string, string>): Promise<void> {
  const db = await getDb();
  const tx = db.transaction("deleted_capsules", "readwrite");
  for (const [uuid, deletedAt] of Object.entries(map)) {
    const existing = await tx.store.get(uuid);
    if (!existing || existing.deleted_at < deletedAt) {
      await tx.store.put({ uuid, deleted_at: deletedAt });
    }
  }
  await tx.done;
}

// --- sync apply (ports of src/db.py remote-write functions) -----------------

/** Every entry row including trashed ones (snapshot input, date order). */
export async function listAllEntries(): Promise<EntryRow[]> {
  const db = await getDb();
  const all = await db.getAll("entries");
  return all.sort((a, b) => (a.entry_date < b.entry_date ? -1 : a.entry_date > b.entry_date ? 1 : 0));
}

/** Insert/update a remote-winning entry. Faithful port of apply_remote_entry:
 * INSERT preserves the remote timestamps (so other devices tie against the
 * same stamp instead of ping-ponging), UPDATE stamps local apply time, and
 * identical content signatures are a no-op (idempotent re-merge). */
export async function applyRemoteEntry(entry: SnapshotEntry): Promise<boolean> {
  const db = await getDb();
  const tx = db.transaction(["entries", "deleted_dates"], "readwrite");
  const store = tx.objectStore("entries");
  const existing = await store.get(entry.entry_date);
  const sigNew = `${entry.content}\u0000${entry.mood ?? ""}\u0000${entry.tags ?? ""}\u0000${entry.deleted_at}`;
  let written = false;
  if (!existing) {
    const now = nowUtc();
    await store.put({
      entry_date: entry.entry_date,
      content: entry.content,
      mood: entry.mood ?? null,
      tags: entry.tags ?? null,
      created_at: entry.updated_at ?? now,
      updated_at: entry.updated_at ?? now,
      deleted_at: entry.deleted_at,
    });
    written = true;
  } else {
    const sigOld = `${existing.content}\u0000${existing.mood ?? ""}\u0000${existing.tags ?? ""}\u0000${existing.deleted_at}`;
    if (sigOld !== sigNew) {
      await store.put({
        ...existing,
        content: entry.content,
        mood: entry.mood ?? null,
        tags: entry.tags ?? null,
        deleted_at: entry.deleted_at,
        updated_at: nowUtc(),
      });
      written = true;
    }
  }
  if (written) {
    // Accepted as newer than any purge: drop the stale tombstone so the
    // row/tombstone invariant holds (no delete+re-add churn on next sync).
    await tx.objectStore("deleted_dates").delete(entry.entry_date);
  }
  await tx.done;
  return written;
}

/** Upsert a tombstone keeping the newer of the two timestamps. */
async function upsertTombstone(
  storeName: "deleted_dates" | "deleted_capsules",
  key: string,
  deletedAt: string | null | undefined,
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(storeName, "readwrite");
  const stamp = deletedAt ?? nowUtc();
  const existing = await tx.store.get(key);
  if (!existing || existing.deleted_at < stamp) {
    if (storeName === "deleted_dates") {
      await tx.store.put({ entry_date: key, deleted_at: stamp });
    } else {
      await tx.store.put({ uuid: key, deleted_at: stamp });
    }
  }
  await tx.done;
}

/** Record an entry purge tombstone (remote stamp kept unless we have newer). */
export async function recordDateTombstone(entryDate: string, deletedAt?: string | null): Promise<void> {
  await upsertTombstone("deleted_dates", entryDate, deletedAt);
}

/** Record a capsule tombstone (same timestamp rules). */
export async function recordCapsuleTombstone(uuid: string, deletedAt?: string | null): Promise<void> {
  await upsertTombstone("deleted_capsules", uuid, deletedAt);
}

/** Hard-delete the entry for a date and record its tombstone atomically.
 * Returns true when a local row was removed. Port of apply_date_deletion. */
export async function applyDateDeletion(entryDate: string, deletedAt?: string | null): Promise<boolean> {
  const db = await getDb();
  const tx = db.transaction(["entries", "deleted_dates"], "readwrite");
  const existing = await tx.objectStore("entries").get(entryDate);
  await tx.objectStore("entries").delete(entryDate);
  const stamp = deletedAt ?? nowUtc();
  const tomb = await tx.objectStore("deleted_dates").get(entryDate);
  if (!tomb || tomb.deleted_at < stamp) {
    await tx.objectStore("deleted_dates").put({ entry_date: entryDate, deleted_at: stamp });
  }
  await tx.done;
  return existing !== undefined;
}

/** Hard-delete a capsule by uuid and record its tombstone atomically.
 * Port of apply_capsule_deletion. */
export async function applyCapsuleDeletion(uuid: string, deletedAt?: string | null): Promise<boolean> {
  const db = await getDb();
  const tx = db.transaction(["capsules", "deleted_capsules"], "readwrite");
  const existing = await tx.objectStore("capsules").get(uuid);
  await tx.objectStore("capsules").delete(uuid);
  const stamp = deletedAt ?? nowUtc();
  const tomb = await tx.objectStore("deleted_capsules").get(uuid);
  if (!tomb || tomb.deleted_at < stamp) {
    await tx.objectStore("deleted_capsules").put({ uuid, deleted_at: stamp });
  }
  await tx.done;
  return existing !== undefined;
}

/** Remove entry+capsule tombstones older than `days`. Returns removed count. */
export async function pruneTombstones(days = 90): Promise<number> {
  const cutoffMs = Date.now() - days * 24 * 3600 * 1000;
  const cutoff = new Date(cutoffMs);
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${cutoff.getUTCFullYear()}-${p(cutoff.getUTCMonth() + 1)}-${p(cutoff.getUTCDate())} ` +
    `${p(cutoff.getUTCHours())}:${p(cutoff.getUTCMinutes())}:${p(cutoff.getUTCSeconds())}`;
  const db = await getDb();
  let removed = 0;
  const tx = db.transaction(["deleted_dates", "deleted_capsules"], "readwrite");
  for (const storeName of ["deleted_dates", "deleted_capsules"] as const) {
    const rows = await tx.objectStore(storeName).getAll();
    for (const row of rows) {
      if (row.deleted_at < stamp) {
        await tx.objectStore(storeName).delete(storeName === "deleted_dates" ? (row as { entry_date: string }).entry_date : (row as { uuid: string }).uuid);
        removed += 1;
      }
    }
  }
  await tx.done;
  return removed;
}

/** Set opened=true for a capsule (monotonic). Returns true if it changed. */
export async function markCapsuleOpenedByUuid(uuid: string): Promise<boolean> {
  const db = await getDb();
  const row = await db.get("capsules", uuid);
  if (!row || row.opened) {
    return false;
  }
  await db.put("capsules", { ...row, opened: true });
  return true;
}

/** Insert or update a capsule by uuid, decided by the merge engine: straight
 * overwrite of open_date/content/title/opened, created_at kept when absent.
 * Port of upsert_capsule_by_uuid. */
export async function upsertCapsuleByUuid(capsule: SnapshotCapsule): Promise<boolean> {
  const db = await getDb();
  const existing = await db.get("capsules", capsule.uuid);
  await db.put("capsules", {
    uuid: capsule.uuid,
    open_date: capsule.open_date,
    content: capsule.content,
    title: capsule.title ?? null,
    created_at: capsule.created_at ?? existing?.created_at ?? nowUtc(),
    opened: Boolean(capsule.opened),
  });
  return true;
}

/** Preserve a merge loser (desktop parity: backups/conflicts/ files). */
export async function saveConflictRecord(conflict: Conflict): Promise<void> {
  const db = await getDb();
  await db.add("conflicts", {
    created_at: nowUtc(),
    kind: conflict.kind,
    key: conflict.key,
    winner: conflict.winner,
    loser_side: conflict.loser_side,
    loser_updated_at: conflict.loser_updated_at,
    loser_content: conflict.loser_content,
    remote_device: conflict.remote_device,
  });
}

/** All preserved conflicts, newest first. */
export async function listConflicts(): Promise<ConflictRecord[]> {
  const db = await getDb();
  const rows = await db.getAll("conflicts");
  return rows.sort((a, b) => ((a.created_at ?? "") < (b.created_at ?? "") ? 1 : -1));
}
