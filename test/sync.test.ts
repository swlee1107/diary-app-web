/**
 * Tests for the sync engine port (src/lib/sync.ts): snapshot building,
 * upload-skip hash, pull-merge from mock transports, conflict preservation.
 * Semantics mirror the desktop's src/sync/engine.py.
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  getEntry,
  getMeta,
  listConflicts,
  purgeEntry,
  putEntry,
  resetDbForTests,
} from "../src/lib/db";
import { SNAPSHOT_VERSION, snapshotFromDict, toDict } from "../src/lib/merge";
import type { Snapshot } from "../src/lib/merge";
import {
  applyPlan,
  emptyReport,
  loadSyncState,
  saveSyncState,
  snapshotFromDb,
  snapshotHash,
  syncOnce,
  uploadOnly,
  type SnapshotTransport,
} from "../src/lib/sync";

beforeEach(async () => {
  await resetDbForTests();
});

// --- helpers ----------------------------------------------------------------

/** A wire-format snapshot dict. */
function wireSnap(
  deviceId: string,
  entries: Array<Record<string, unknown>> = [],
  extra: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    schema_version: SNAPSHOT_VERSION,
    device_id: deviceId,
    uploaded_at: "2026-12-19 00:00:00",
    entries,
    capsules: [],
    deleted_dates: {},
    deleted_capsules: {},
    ...extra,
  };
}

/** In-memory Drive: files keyed by device_id (IDs derived as "f-{device}"). */
class FakeDrive implements SnapshotTransport {
  files = new Map<string, { payload: unknown; modifiedTime: string }>();
  uploadCalls = 0;
  private clock = 0;

  async listSnapshots() {
    const out: Record<string, { id: string; modifiedTime: string }> = {};
    for (const [device, f] of this.files) {
      out[device] = { id: `f-${device}`, modifiedTime: f.modifiedTime };
    }
    return out;
  }

  async download(fileId: string) {
    for (const [device, f] of this.files) {
      if (`f-${device}` === fileId) {
        return f.payload;
      }
    }
    throw new Error(`no file ${fileId}`);
  }

  async upload(deviceId: string, payload: Record<string, unknown>): Promise<string> {
    this.uploadCalls += 1;
    this.clock += 1;
    this.files.set(deviceId, { payload, modifiedTime: `2026-12-19T00:00:0${this.clock}.000Z` });
    return this.files.get(deviceId)!.modifiedTime;
  }
}

describe("snapshotHash", () => {
  it("excludes uploaded_at (identical content must hash equal)", async () => {
    const a = await snapshotHash(wireSnap("d1", [{ entry_date: "2026-12-01", content: "x" }], { uploaded_at: "2026-12-19 00:00:00" }));
    const b = await snapshotHash(wireSnap("d1", [{ entry_date: "2026-12-01", content: "x" }], { uploaded_at: "2026-12-20 11:11:11" }));
    expect(a).toBe(b);
  });

  it("is independent of entry/capsule list order and key order", async () => {
    const a = await snapshotHash(
      wireSnap("d1", [
        { entry_date: "2026-12-01", content: "a", mood: null, tags: null, updated_at: null, deleted_at: null },
        { entry_date: "2026-12-02", content: "b", mood: null, tags: null, updated_at: null, deleted_at: null },
      ]),
    );
    const b = await snapshotHash(
      wireSnap("d1", [
        { deleted_at: null, updated_at: null, tags: null, mood: null, content: "b", entry_date: "2026-12-02" },
        { deleted_at: null, updated_at: null, tags: null, mood: null, content: "a", entry_date: "2026-12-01" },
      ]),
    );
    expect(a).toBe(b);
  });

  it("changes when the content changes", async () => {
    const a = await snapshotHash(wireSnap("d1", [{ entry_date: "2026-12-01", content: "x" }]));
    const b = await snapshotHash(wireSnap("d1", [{ entry_date: "2026-12-01", content: "y" }]));
    expect(a).not.toBe(b);
  });
});

describe("snapshotFromDb", () => {
  it("collects entries (including trashed), capsules and tombstones", async () => {
    await putEntry({ entry_date: "2026-12-01", content: "살아있음" });
    await putEntry({ entry_date: "2026-12-02", content: "휴지통" });
    await purgeEntry("2026-12-02");
    const snap = await snapshotFromDb("dev-1");
    expect(snap.device_id).toBe("dev-1");
    expect(snap.schema_version).toBe(SNAPSHOT_VERSION);
    expect(Object.keys(snap.entries)).toEqual(["2026-12-01"]);
    // Trashed row is gone but its tombstone rides along.
    expect(snap.deleted_dates["2026-12-02"]).toBeTruthy();
    const dict = toDict(snap);
    expect(Array.isArray(dict.entries)).toBe(true);
    // Round-trips through the junk-tolerant parser.
    expect(snapshotFromDict(dict).device_id).toBe("dev-1");
  });
});

describe("applyPlan", () => {
  it("applies entry upserts and counts changes", async () => {
    const snap = snapshotFromDict(
      wireSnap("other", [
        { entry_date: "2026-12-01", content: "원격", mood: "😊", tags: null, updated_at: "2026-12-05 00:00:00", deleted_at: null },
      ]),
    );
    const plan = (await import("../src/lib/merge")).computeMerge(await snapshotFromDb("me"), snap);
    const counts = await applyPlan(plan);
    expect(counts.entries_added).toBe(1);
    expect((await getEntry("2026-12-01"))?.content).toBe("원격");
  });
});

describe("syncOnce", () => {
  it("uploads the first time, then skips identical snapshots (upload-skip)", async () => {
    await putEntry({ entry_date: "2026-12-01", content: "오늘의 일기" });
    const client = new FakeDrive();

    const first = await syncOnce(client, "me");
    expect(first.uploaded).toBe(true);
    expect(client.uploadCalls).toBe(1);

    // Nothing changed: no upload (would bump modifiedTime and cause churn).
    const second = await syncOnce(client, "me");
    expect(second.uploaded).toBe(false);
    expect(client.uploadCalls).toBe(1);

    // A real change re-uploads.
    await putEntry({ entry_date: "2026-12-01", content: "수정함" });
    const third = await syncOnce(client, "me");
    expect(third.uploaded).toBe(true);
    expect(client.uploadCalls).toBe(2);

    const state = await loadSyncState();
    expect(state.last_upload_hash).toBeTruthy();
    expect(state.last_sync).toBeTruthy();
  });

  it("merges other devices' changed snapshots and tracks seen modified times", async () => {
    const client = new FakeDrive();
    client.files.set("phone", {
      payload: wireSnap("phone", [
        { entry_date: "2026-12-10", content: "휴대폰에서 쓴 일기", mood: null, tags: null, updated_at: "2026-12-10 12:00:00", deleted_at: null },
      ]),
      modifiedTime: "2026-12-10T12:00:00.000Z",
    });

    const first = await syncOnce(client, "me");
    expect(first.devices_merged).toEqual(["phone"]);
    expect(first.counts.entries_added).toBe(1);
    expect((await getEntry("2026-12-10"))?.content).toBe("휴대폰에서 쓴 일기");

    // Same modifiedTime: not re-merged.
    const second = await syncOnce(client, "me");
    expect(second.devices_merged).toEqual([]);
    expect((await loadSyncState()).seen_modified_times.phone).toBe("2026-12-10T12:00:00.000Z");
  });

  it("merges newer snapshots first", async () => {
    const client = new FakeDrive();
    client.files.set("old", {
      payload: wireSnap("old", [
        { entry_date: "2026-12-01", content: "old-버전", mood: null, tags: null, updated_at: "2026-12-01 00:00:00", deleted_at: null },
      ]),
      modifiedTime: "2026-12-01T00:00:00.000Z",
    });
    client.files.set("new", {
      payload: wireSnap("new", [
        { entry_date: "2026-12-01", content: "new-버전", mood: null, tags: null, updated_at: "2026-12-09 00:00:00", deleted_at: null },
      ]),
      modifiedTime: "2026-12-09T00:00:00.000Z",
    });
    const report = await syncOnce(client, "me");
    expect(report.devices_merged).toEqual(["new", "old"]);
    // The newer write wins regardless of processing order.
    expect((await getEntry("2026-12-01"))?.content).toBe("new-버전");
  });

  it("collects per-device errors on malformed snapshots and marks them seen", async () => {
    const client = new FakeDrive();
    client.files.set("junk", { payload: { totally: "malformed" }, modifiedTime: "2026-12-10T00:00:00.000Z" });
    const first = await syncOnce(client, "me");
    expect(first.errors).toHaveLength(1);
    expect(first.devices_merged).toEqual([]);
    // Marked seen: no retry storm.
    const second = await syncOnce(client, "me");
    expect(second.errors).toHaveLength(0);
    expect(second.devices_merged).toEqual([]);
  });

  it("applies remote purges to the local DB", async () => {
    await putEntry({ entry_date: "2026-12-01", content: "삭제될 일기", updated_at: "2026-12-01 00:00:00.000" });
    const client = new FakeDrive();
    client.files.set("phone", {
      payload: wireSnap("phone", [], { deleted_dates: { "2026-12-01": "2026-12-19 10:00:00" } }),
      modifiedTime: "2026-12-19T10:00:00.000Z",
    });
    const report = await syncOnce(client, "me");
    expect(report.counts.entries_deleted).toBe(1);
    expect(await getEntry("2026-12-01")).toBeUndefined();
  });

  it("preserves merge losers as conflict records (local wins ties)", async () => {
    await putEntry({ entry_date: "2026-12-01", content: "로컬 버전", updated_at: "2026-12-05 00:00:00.000" });
    const client = new FakeDrive();
    client.files.set("phone", {
      payload: wireSnap("phone", [
        { entry_date: "2026-12-01", content: "원격 버전", mood: null, tags: null, updated_at: "2026-12-05 00:00:00", deleted_at: null },
      ]),
      modifiedTime: "2026-12-05T00:00:00.000Z",
    });
    const report = await syncOnce(client, "me");
    expect(report.counts.conflicts).toBe(1);
    expect((await getEntry("2026-12-01"))?.content).toBe("로컬 버전");
    const conflicts = await listConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.loser_content).toBe("원격 버전");
    expect(conflicts[0]?.remote_device).toBe("phone");
  });
});

describe("uploadOnly", () => {
  it("pushes without merging and skips when unchanged", async () => {
    await putEntry({ entry_date: "2026-12-01", content: "x" });
    const client = new FakeDrive();
    const first = await uploadOnly(client, "me");
    expect(first.uploaded).toBe(true);
    const second = await uploadOnly(client, "me");
    expect(second.uploaded).toBe(false);
    expect(client.uploadCalls).toBe(1);
  });
});

describe("sync state", () => {
  it("starts empty and persists", async () => {
    const state = await loadSyncState();
    expect(state.last_sync).toBeNull();
    expect(state.last_upload_hash).toBeNull();
    expect(state.seen_modified_times).toEqual({});
    state.last_sync = "2026-12-19 00:00:00";
    await saveSyncState(state);
    expect((await getMeta<Record<string, unknown>>("sync_state"))).toBeTruthy();
  });

  it("emptyReport has zeroed counts", () => {
    const r = emptyReport();
    expect(r.uploaded).toBe(false);
    expect(r.devices_merged).toEqual([]);
  });

  it("Snapshot type stays compatible with merge exports", () => {
    const snap: Snapshot = snapshotFromDict(wireSnap("d1"));
    expect(snap.device_id).toBe("d1");
  });
});
