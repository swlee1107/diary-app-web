/**
 * Sync engine — browser port of the desktop's src/sync/engine.py.
 *
 * syncOnce is the whole cloud round-trip:
 * 1. list other devices' snapshots (one file per device, no shared file)
 * 2. merge each changed snapshot into the local DB (local is master;
 *    losers preserved in the conflicts store)
 * 3. prune tombstones older than the TTL
 * 4. upload this device's fresh snapshot so others can see us — skipped
 *    when the snapshot content hash is unchanged since the last upload
 *    (M1 behaviour parity: re-uploading identical content would bump Drive's
 *    modifiedTime and make every other device re-download and re-merge).
 *
 * All timestamps inside snapshots are SQLite-format UTC strings.
 */
import {
  applyCapsuleDeletion,
  applyDateDeletion,
  applyRemoteEntry,
  getCapsule,
  getMeta,
  listAllEntries,
  listCapsules,
  listDeletedCapsules,
  listDeletedDates,
  markCapsuleOpenedByUuid,
  nowUtc,
  pruneTombstones,
  putMeta,
  recordCapsuleTombstone,
  recordDateTombstone,
  saveConflictRecord,
  upsertCapsuleByUuid,
} from "./db";
import {
  computeMerge,
  SNAPSHOT_VERSION,
  snapshotFromDict,
  SnapshotError,
  toDict,
  type Conflict,
  type MergePlan,
  type Snapshot,
  type SnapshotEntry,
} from "./merge";
import { t, tFormat } from "./i18n";

/** Drive transport surface the engine needs (implemented by lib/drive.ts). */
export interface SnapshotFile {
  id: string;
  modifiedTime: string;
}

export interface SnapshotTransport {
  listSnapshots(): Promise<Record<string, SnapshotFile>>;
  download(fileId: string): Promise<unknown>;
  /** Create or update this device's snapshot. Returns the new modifiedTime. */
  upload(deviceId: string, payload: Record<string, unknown>, fileId?: string): Promise<string>;
}

/** Outcome of one sync round (desktop SyncReport parity). */
export interface SyncReport {
  devices_merged: string[];
  counts: Record<string, number>;
  uploaded: boolean;
  errors: string[];
}

export function emptyReport(): SyncReport {
  return { devices_merged: [], counts: {}, uploaded: false, errors: [] };
}

/** Persisted between rounds in the meta store (desktop SyncState parity). */
export interface SyncState {
  last_sync: string | null;
  seen_modified_times: Record<string, string>;
  last_upload_hash: string | null;
}

export async function loadSyncState(): Promise<SyncState> {
  const stored = await getMeta<SyncState>("sync_state");
  return {
    last_sync: stored?.last_sync ?? null,
    seen_modified_times: stored?.seen_modified_times ?? {},
    last_upload_hash: stored?.last_upload_hash ?? null,
  };
}

export async function saveSyncState(state: SyncState): Promise<void> {
  await putMeta("sync_state", state);
}

/** Local wall-clock stamp "YYYY-MM-DD HH:MM:SS" (display only, desktop parity:
 * last_sync uses local time there too). */
function nowLocalStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  );
}

/** Collect everything this device knows into a Snapshot. */
export async function snapshotFromDb(deviceId: string): Promise<Snapshot> {
  const snap: Snapshot = {
    device_id: deviceId,
    uploaded_at: nowUtc(),
    schema_version: SNAPSHOT_VERSION,
    entries: {},
    capsules: {},
    deleted_dates: {},
    deleted_capsules: {},
  };
  for (const e of await listAllEntries()) {
    snap.entries[e.entry_date] = {
      entry_date: e.entry_date,
      content: e.content,
      mood: e.mood,
      tags: e.tags,
      updated_at: e.updated_at,
      deleted_at: e.deleted_at,
    };
  }
  for (const c of await listCapsules()) {
    snap.capsules[c.uuid] = {
      uuid: c.uuid,
      open_date: c.open_date,
      content: c.content,
      title: c.title,
      created_at: c.created_at,
      opened: c.opened,
    };
  }
  snap.deleted_dates = await listDeletedDates();
  snap.deleted_capsules = await listDeletedCapsules();
  return snap;
}

/** Canonical JSON: recursive key sort, no whitespace (python json.dumps
 * sort_keys+separators+ensure_ascii=False equivalent). */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Stable content hash of a snapshot payload (upload change detection).
 * Excludes uploaded_at; entry/capsule lists sorted by their merge keys so
 * listing order cannot change the hash. */
export async function snapshotHash(payload: Record<string, unknown>): Promise<string> {
  const content: Record<string, unknown> = { ...payload };
  delete content.uploaded_at;
  if (Array.isArray(content.entries)) {
    content.entries = [...content.entries].sort((a, b) =>
      String((a as { entry_date?: string }).entry_date ?? "") <
      String((b as { entry_date?: string }).entry_date ?? "")
        ? -1
        : 1,
    );
  }
  if (Array.isArray(content.capsules)) {
    content.capsules = [...content.capsules].sort((a, b) =>
      String((a as { uuid?: string }).uuid ?? "") < String((b as { uuid?: string }).uuid ?? "")
        ? -1
        : 1,
    );
  }
  const canonical = JSON.stringify(canonicalize(content));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Change counts from applying one merge plan (fixed keys, all defined). */
export interface MergeCounts {
  entries_added: number;
  entries_updated: number;
  entries_deleted: number;
  capsules_added: number;
  capsules_opened: number;
  capsules_deleted: number;
  conflicts: number;
}

/** Execute a merge plan against the local DB. Returns change counts. */
export async function applyPlan(
  plan: MergePlan,
  onConflict?: (conflict: Conflict) => void,
): Promise<MergeCounts> {
  const counts: MergeCounts = {
    entries_added: 0,
    entries_updated: 0,
    entries_deleted: 0,
    capsules_added: 0,
    capsules_opened: 0,
    capsules_deleted: 0,
    conflicts: 0,
  };
  const existingDates = new Set((await listAllEntries()).map((e) => e.entry_date));
  for (const r of plan.entry_upserts) {
    const existed = existingDates.has(r.entry_date);
    if (await applyRemoteEntry(r)) {
      if (existed) {
        counts.entries_updated += 1;
      } else {
        counts.entries_added += 1;
      }
    }
  }
  for (const [entryDate, deletedAt] of plan.entry_deletions) {
    if (await applyDateDeletion(entryDate, deletedAt)) {
      counts.entries_deleted += 1;
    }
  }
  for (const [entryDate, deletedAt] of plan.tombstone_records) {
    await recordDateTombstone(entryDate, deletedAt);
  }
  for (const c of plan.capsule_inserts) {
    if (!c.uuid || (await getCapsule(c.uuid)) !== undefined) {
      // Re-check the tombstone guard: compute_merge ran against an older
      // local snapshot when several remotes merge in sequence.
      continue;
    }
    await upsertCapsuleByUuid(c);
    counts.capsules_added += 1;
  }
  for (const uuid of plan.capsule_opens) {
    if (await markCapsuleOpenedByUuid(uuid)) {
      counts.capsules_opened += 1;
    }
  }
  for (const [uuid, deletedAt] of plan.capsule_deletions) {
    if (await applyCapsuleDeletion(uuid, deletedAt)) {
      counts.capsules_deleted += 1;
    }
  }
  for (const [uuid, deletedAt] of plan.capsule_tombstone_records) {
    await recordCapsuleTombstone(uuid, deletedAt);
  }
  for (const conflict of plan.conflicts) {
    counts.conflicts += 1;
    if (onConflict !== undefined) {
      onConflict(conflict);
    } else {
      await saveConflictRecord(conflict);
    }
  }
  return counts;
}

/** Drive RFC3339 modifiedTime -> epoch ms (worst = epoch). */
export function parseModifiedTime(value: string): number {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

/** One full sync round: pull-merge all changed remote snapshots, upload. */
export async function syncOnce(
  client: SnapshotTransport,
  deviceId: string,
  onStatus?: (message: string) => void,
): Promise<SyncReport> {
  onStatus?.(t("클라우드 스냅샷 목록 가져오는 중…"));
  const remoteFiles = await client.listSnapshots();
  const state = await loadSyncState();
  const report = emptyReport();

  // Merge other devices' snapshots, newest first (limits cascading conflicts).
  const others = Object.entries(remoteFiles).filter(([did]) => did !== deviceId);
  others.sort((a, b) => parseModifiedTime(b[1].modifiedTime) - parseModifiedTime(a[1].modifiedTime));

  for (const [did, info] of others) {
    if (state.seen_modified_times[did] === info.modifiedTime) {
      continue; // unchanged since we last merged it
    }
    onStatus?.(tFormat("{did} 기기 스냅샷 병합 중…", { did }));
    let remote: Snapshot;
    try {
      remote = snapshotFromDict(await client.download(info.id));
    } catch (exc) {
      if (exc instanceof SnapshotError) {
        // Malformed snapshot: mark seen so we do not retry it forever.
        state.seen_modified_times[did] = info.modifiedTime;
        report.errors.push(`${did}: ${exc.message}`);
        continue;
      }
      throw exc;
    }
    const local = await snapshotFromDb(deviceId);
    const plan = computeMerge(local, remote);
    const counts = await applyPlan(plan);
    report.devices_merged.push(did);
    for (const [key, value] of Object.entries(counts)) {
      report.counts[key] = (report.counts[key] ?? 0) + value;
    }
    state.seen_modified_times[did] = info.modifiedTime;
  }

  onStatus?.(t("변경 사항 클라우드에 올리는 중…"));
  const fileId = remoteFiles[deviceId]?.id;
  const payload = toDict(await snapshotFromDb(deviceId));
  const newHash = await snapshotHash(payload);
  if (newHash === state.last_upload_hash && fileId !== undefined) {
    // Nothing changed since our last upload and the file is still on the
    // server: skip (identical re-uploads make other devices churn).
  } else {
    const modifiedTime = await client.upload(deviceId, payload, fileId);
    state.seen_modified_times[deviceId] = modifiedTime;
    state.last_upload_hash = newHash;
    report.uploaded = true;
  }
  state.last_sync = nowLocalStamp();
  await saveSyncState(state);

  await pruneTombstones();
  return report;
}

/** Bounded exit-path upload: push our snapshot without merging anything.
 * Cheap, idempotent, never blocks on other devices. */
export async function uploadOnly(client: SnapshotTransport, deviceId: string): Promise<SyncReport> {
  const remoteFiles = await client.listSnapshots();
  const state = await loadSyncState();
  const report = emptyReport();
  const fileId = remoteFiles[deviceId]?.id;
  const payload = toDict(await snapshotFromDb(deviceId));
  const newHash = await snapshotHash(payload);
  if (newHash !== state.last_upload_hash || fileId === undefined) {
    const modifiedTime = await client.upload(deviceId, payload, fileId);
    state.seen_modified_times[deviceId] = modifiedTime;
    state.last_upload_hash = newHash;
    report.uploaded = true;
  }
  state.last_sync = nowLocalStamp();
  await saveSyncState(state);
  return report;
}

/** One-line human summary (desktop SyncReport.summary parity). */
export function reportSummary(report: SyncReport): string {
  const c = report.counts;
  const bits: string[] = [];
  if (c.entries_added) bits.push(tFormat("신규 {n}편", { n: c.entries_added }));
  if (c.entries_updated) bits.push(tFormat("수정 {n}편", { n: c.entries_updated }));
  if (c.entries_deleted) bits.push(tFormat("삭제 {n}편", { n: c.entries_deleted }));
  if (c.capsules_added) bits.push(tFormat("캡슐 {n}개", { n: c.capsules_added }));
  if (c.capsules_opened) bits.push(tFormat("캡슐 열람 {n}개", { n: c.capsules_opened }));
  if (c.capsules_deleted) bits.push(tFormat("캡슐 삭제 {n}개", { n: c.capsules_deleted }));
  let text = bits.length > 0 ? bits.join(" · ") : t("변경 사항 없음");
  if (report.errors.length > 0) {
    text += ` ${tFormat("(오류 {n}건)", { n: report.errors.length })}`;
  }
  return text;
}

// Re-exports for UI convenience.
export type { Conflict, SnapshotEntry };
