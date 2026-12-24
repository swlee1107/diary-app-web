/**
 * Pure snapshot merge engine for cloud sync — TypeScript port of the
 * desktop app's `src/sync/merge.py`.
 *
 * Transport-independent and I/O-free: `computeMerge` compares two Snapshot
 * objects and returns a MergePlan of decisions. Applying the plan (and
 * preserving conflict losers) lives in the sync engine.
 *
 * Design rules (mirroring the desktop engine):
 * - The local database is always the master. Anything not decided otherwise
 *   stays as it is locally.
 * - Merging never destroys. When LWW picks a winner over differing content,
 *   the loser is reported as a Conflict so the caller can save it.
 * - Deletions propagate via tombstones carried inside the snapshots. A
 *   tombstone never beats an entry that was edited after the deletion
 *   (edits resurrect and clear the tombstone).
 * - Capsules are merged by uuid (never by per-device ids). Capsule rows are
 *   immutable except the monotonic `opened` flag, so a local capsule
 *   tombstone always wins over a remote copy.
 * - Idempotent: merging the same remote snapshot twice yields an empty plan
 *   the second time.
 *
 * Validated against golden fixtures generated from the Python engine by
 * `diary-app/tools/export_merge_fixtures.py` (see test/merge.test.ts).
 */

import { t, tFormat } from "./i18n";

export const SNAPSHOT_VERSION = 1;

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotError";
  }
}

export interface SnapshotEntry {
  /** 'YYYY-MM-DD' — the merge key. */
  entry_date: string;
  content: string;
  mood: string | null;
  tags: string | null;
  updated_at: string | null;
  /** Set = row is in the trash. */
  deleted_at: string | null;
}

export interface SnapshotCapsule {
  /** The merge key (device-independent). */
  uuid: string;
  open_date: string;
  content: string;
  title: string | null;
  created_at: string | null;
  opened: boolean;
}

export interface Snapshot {
  device_id: string;
  /** By entry_date. */
  entries: Record<string, SnapshotEntry>;
  /** By uuid. */
  capsules: Record<string, SnapshotCapsule>;
  /** date -> deleted_at */
  deleted_dates: Record<string, string>;
  /** uuid -> deleted_at */
  deleted_capsules: Record<string, string>;
  uploaded_at: string | null;
  schema_version: number;
}

export interface Conflict {
  /** "entry" | "capsule" */
  kind: string;
  /** entry_date or capsule uuid. */
  key: string;
  /** "local" | "remote" */
  winner: string;
  winner_content: string;
  winner_updated_at: string | null;
  loser_content: string;
  loser_updated_at: string | null;
  /** "local" | "remote" — whose copy lost. */
  loser_side: string;
  /** device_id of the snapshot we merged against. */
  remote_device: string;
}

export interface MergePlan {
  entry_upserts: SnapshotEntry[];
  entry_deletions: Array<[string, string | null]>;
  tombstone_records: Array<[string, string | null]>;
  capsule_inserts: SnapshotCapsule[];
  /** uuids */
  capsule_opens: string[];
  capsule_deletions: Array<[string, string | null]>;
  capsule_tombstone_records: Array<[string, string | null]>;
  conflicts: Conflict[];
}

export function emptyPlan(): MergePlan {
  return {
    entry_upserts: [],
    entry_deletions: [],
    tombstone_records: [],
    capsule_inserts: [],
    capsule_opens: [],
    capsule_deletions: [],
    capsule_tombstone_records: [],
    conflicts: [],
  };
}

export function planIsEmpty(plan: MergePlan): boolean {
  return (
    plan.entry_upserts.length === 0 &&
    plan.entry_deletions.length === 0 &&
    plan.tombstone_records.length === 0 &&
    plan.capsule_inserts.length === 0 &&
    plan.capsule_opens.length === 0 &&
    plan.capsule_deletions.length === 0 &&
    plan.capsule_tombstone_records.length === 0
  );
}

// --------------------------------------------------------------------------
// Serialization (mirror of Snapshot.to_dict) — also the wire format for
// snapshot-{device_id}.json on Drive.
// --------------------------------------------------------------------------

export function snapshotToDict(s: Snapshot): Record<string, unknown> {
  return {
    schema_version: s.schema_version,
    device_id: s.device_id,
    uploaded_at: s.uploaded_at,
    entries: Object.values(s.entries).map((e) => ({ ...e })),
    capsules: Object.values(s.capsules).map((c) => ({ ...c })),
    deleted_dates: { ...s.deleted_dates },
    deleted_capsules: { ...s.deleted_capsules },
  };
}

// Alias kept short at call sites (mirrors the Python to_dict name).
export const toDict = snapshotToDict;

// --------------------------------------------------------------------------
// Parsing (mirror of snapshot_from_dict) — tolerant of wrong-typed junk.
// --------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Python-truthiness (JS differs for [] / {}). */
function pyTruthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  return Boolean(value);
}

function asList(value: unknown, label: string): unknown[] {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    throw new SnapshotError(tFormat("스냅샷의 {label} 필드는 배열이어야 합니다", { label }));
  }
  return value;
}

function requiredStr(raw: unknown, key: string, label: string): string {
  if (!isRecord(raw)) {
    throw new SnapshotError(tFormat("스냅샷의 {label} 항목 형식이 올바르지 않습니다", { label }));
  }
  const value = raw[key];
  if (typeof value !== "string" || value === "") {
    throw new SnapshotError(tFormat("스냅샷의 {label} 항목에 {key}가 없습니다", { label, key }));
  }
  return value;
}

/** Str-or-null getter tolerant of wrong-typed junk (falls back). */
function optStr(raw: unknown, key: string, fallback: string | null = null): string | null {
  if (!isRecord(raw)) return fallback;
  const value = raw[key];
  return typeof value === "string" ? value : fallback;
}

function strMap(value: unknown, label: string): Record<string, string> {
  if (value == null) return {};
  if (!isRecord(value)) {
    throw new SnapshotError(tFormat("스냅샷의 {label} 필드는 객체여야 합니다", { label }));
  }
  const out: Record<string, string> = {};
  for (const [key, ts] of Object.entries(value)) {
    if (key !== "" && typeof ts === "string" && ts !== "") {
      out[key] = ts;
    }
  }
  return out;
}

export function snapshotFromDict(data: unknown): Snapshot {
  if (!isRecord(data)) {
    throw new SnapshotError(t("스냅샷 형식이 올바르지 않습니다 (객체가 아님)"));
  }
  const version = data.schema_version;
  if (typeof version !== "number" || !Number.isInteger(version) || version > SNAPSHOT_VERSION) {
    throw new SnapshotError(
      tFormat("지원하지 않는 스냅샷 버전입니다: {version} (이 앱은 v{max})", {
        version: String(version),
        max: SNAPSHOT_VERSION,
      }),
    );
  }
  const deviceId = data.device_id;
  if (typeof deviceId !== "string" || deviceId === "") {
    throw new SnapshotError(t("스냅샷에 device_id가 없습니다"));
  }

  const entries: Record<string, SnapshotEntry> = {};
  for (const raw of asList(data.entries, "entries")) {
    const entryDate = requiredStr(raw, "entry_date", "entries");
    entries[entryDate] = {
      entry_date: entryDate,
      content: optStr(raw, "content", "") ?? "",
      mood: optStr(raw, "mood"),
      tags: optStr(raw, "tags"),
      updated_at: optStr(raw, "updated_at"),
      deleted_at: optStr(raw, "deleted_at"),
    };
  }

  const capsules: Record<string, SnapshotCapsule> = {};
  for (const raw of asList(data.capsules, "capsules")) {
    const cuuid = requiredStr(raw, "uuid", "capsules");
    capsules[cuuid] = {
      uuid: cuuid,
      open_date: (optStr(raw, "open_date", "") ?? "") || "",
      content: (optStr(raw, "content", "") ?? "") || "",
      title: optStr(raw, "title"),
      created_at: optStr(raw, "created_at"),
      opened: pyTruthy(isRecord(raw) ? raw.opened : undefined),
    };
  }

  return {
    device_id: deviceId,
    entries,
    capsules,
    deleted_dates: strMap(data.deleted_dates, "deleted_dates"),
    deleted_capsules: strMap(data.deleted_capsules, "deleted_capsules"),
    uploaded_at: optStr(data, "uploaded_at"),
    schema_version: version,
  };
}

// --------------------------------------------------------------------------
// Merge decisions (mirror of compute_merge).
// --------------------------------------------------------------------------

/** Content signature for no-op detection (mood/tags normalized). */
function entrySig(e: SnapshotEntry): string {
  return [e.content, e.mood ?? "", e.tags ?? "", e.deleted_at ?? null].join("\u0000");
}

function capsuleSig(c: SnapshotCapsule): string {
  return [c.content, c.title ?? ""].join("\u0000");
}

export function computeMerge(local: Snapshot, remote: Snapshot): MergePlan {
  const plan = emptyPlan();

  // --- Entries, keyed by entry_date ---
  for (const [entryDate, r] of Object.entries(remote.entries)) {
    const mine = local.entries[entryDate];
    if (mine === undefined) {
      const tomb = local.deleted_dates[entryDate];
      if (tomb !== undefined && !((r.updated_at ?? "") > tomb)) {
        continue; // purged here no earlier than the remote copy: deletion wins
      }
      plan.entry_upserts.push(r); // applying clears a stale tombstone too
      continue;
    }
    if (entrySig(mine) === entrySig(r)) {
      continue; // identical content: nothing to do (keeps merges idempotent)
    }
    if ((r.updated_at ?? "") > (mine.updated_at ?? "")) {
      plan.entry_upserts.push(r);
      plan.conflicts.push({
        kind: "entry",
        key: entryDate,
        winner: "remote",
        winner_content: r.content,
        winner_updated_at: r.updated_at,
        loser_content: mine.content,
        loser_updated_at: mine.updated_at,
        loser_side: "local",
        remote_device: remote.device_id,
      });
    } else {
      // Local wins (ties included). The remote copy lost; preserve it.
      plan.conflicts.push({
        kind: "entry",
        key: entryDate,
        winner: "local",
        winner_content: mine.content,
        winner_updated_at: mine.updated_at,
        loser_content: r.content,
        loser_updated_at: r.updated_at,
        loser_side: "remote",
        remote_device: remote.device_id,
      });
    }
  }

  for (const entryDate of Object.keys(local.entries)) {
    if (Object.hasOwn(remote.entries, entryDate)) continue;
    const tomb = remote.deleted_dates[entryDate];
    const updated = local.entries[entryDate]?.updated_at ?? "";
    if (tomb !== undefined && !(updated > tomb)) {
      plan.entry_deletions.push([entryDate, tomb]);
    }
    // else: edited locally after the remote purge - keep it; the remote
    // device will accept this entry on its next sync and clear its own
    // tombstone, so both sides converge.
  }

  for (const [entryDate, t] of Object.entries(remote.deleted_dates)) {
    if (!Object.hasOwn(local.entries, entryDate) && !Object.hasOwn(local.deleted_dates, entryDate)) {
      plan.tombstone_records.push([entryDate, t]);
    }
  }

  // --- Capsules, keyed by uuid ---
  for (const [cuuid, r] of Object.entries(remote.capsules)) {
    if (Object.hasOwn(local.deleted_capsules, cuuid)) {
      continue; // capsule rows are immutable: a local tombstone always wins
    }
    const mine = local.capsules[cuuid];
    if (mine === undefined) {
      plan.capsule_inserts.push(r);
    } else if (!mine.opened && r.opened) {
      plan.capsule_opens.push(cuuid); // opened never goes backwards
    } else if (capsuleSig(mine) !== capsuleSig(r)) {
      // Defensive: capsules should be immutable; keep local, report.
      plan.conflicts.push({
        kind: "capsule",
        key: cuuid,
        winner: "local",
        winner_content: mine.content,
        winner_updated_at: mine.created_at,
        loser_content: r.content,
        loser_updated_at: r.created_at,
        loser_side: "remote",
        remote_device: remote.device_id,
      });
    }
  }

  for (const cuuid of Object.keys(local.capsules)) {
    if (Object.hasOwn(remote.capsules, cuuid)) continue;
    const t = remote.deleted_capsules[cuuid];
    if (t !== undefined) {
      plan.capsule_deletions.push([cuuid, t]);
    }
  }

  for (const [cuuid, t] of Object.entries(remote.deleted_capsules)) {
    if (!Object.hasOwn(local.capsules, cuuid) && !Object.hasOwn(local.deleted_capsules, cuuid)) {
      plan.capsule_tombstone_records.push([cuuid, t]);
    }
  }

  return plan;
}
