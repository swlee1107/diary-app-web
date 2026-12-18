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
  meta: {
    key: string;
    value: { key: string; value: unknown };
  };
}

const DB_NAME = "diary-app-web";
const DB_VERSION = 1;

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
 * comparison stays consistent with the desktop's second-precision stamps). */
export function nowUtc(): string {
  const d = new Date();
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

/** Create or update an entry, stamping created_at/updated_at. */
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
    created_at: existing?.created_at ?? now,
    updated_at: now,
    // cleared_at style writes pass deleted_at explicitly; ordinary saves keep it.
    deleted_at: entry.deleted_at !== undefined ? entry.deleted_at : (existing?.deleted_at ?? null),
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
