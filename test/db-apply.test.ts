/**
 * Tests for the remote-apply DB functions used by the sync engine.
 * Semantics are faithful ports of src/db.py (apply_remote_entry,
 * apply_date_deletion, tombstone bookkeeping, capsule upsert/open).
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  applyCapsuleDeletion,
  applyDateDeletion,
  applyRemoteEntry,
  getEntry,
  listAllEntries,
  listCapsules,
  listDeletedCapsules,
  listDeletedDates,
  markCapsuleOpenedByUuid,
  pruneTombstones,
  putCapsule,
  putEntry,
  recordCapsuleTombstone,
  recordDateTombstone,
  resetDbForTests,
  upsertCapsuleByUuid,
} from "../src/lib/db";

beforeEach(async () => {
  await resetDbForTests();
});

describe("applyRemoteEntry", () => {
  it("inserts a new row preserving the remote timestamps", async () => {
    const written = await applyRemoteEntry({
      entry_date: "2026-12-01",
      content: "원격 일기",
      mood: "😊",
      tags: null,
      updated_at: "2026-12-01 10:00:00",
      deleted_at: null,
    });
    expect(written).toBe(true);
    const e = await getEntry("2026-12-01");
    expect(e?.content).toBe("원격 일기");
    expect(e?.created_at).toBe("2026-12-01 10:00:00");
    expect(e?.updated_at).toBe("2026-12-01 10:00:00");
  });

  it("is a no-op when the content signature is unchanged", async () => {
    await applyRemoteEntry({
      entry_date: "2026-12-01",
      content: "같은 내용",
      mood: "😊",
      tags: "#daily",
      updated_at: "2026-12-01 10:00:00",
      deleted_at: null,
    });
    const written = await applyRemoteEntry({
      entry_date: "2026-12-01",
      content: "같은 내용",
      mood: "😊",
      tags: "#daily",
      updated_at: "2026-12-02 10:00:00",
      deleted_at: null,
    });
    expect(written).toBe(false);
    const e = await getEntry("2026-12-01");
    expect(e?.updated_at).toBe("2026-12-01 10:00:00");
  });

  it("on content change updates and stamps the local apply time", async () => {
    await applyRemoteEntry({
      entry_date: "2026-12-01",
      content: "v1",
      mood: null,
      tags: null,
      updated_at: "2026-12-01 10:00:00",
      deleted_at: null,
    });
    const written = await applyRemoteEntry({
      entry_date: "2026-12-01",
      content: "v2",
      mood: null,
      tags: null,
      updated_at: "2026-12-01 10:00:00",
      deleted_at: null,
    });
    expect(written).toBe(true);
    const e = await getEntry("2026-12-01");
    expect(e?.content).toBe("v2");
    // The update stamps the local apply time (trigger parity), never the
    // remote stamp — otherwise no-op rewrites would ping-pong.
    expect(e?.updated_at).not.toBe("2026-12-01 10:00:00");
    expect(e?.updated_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/);
  });

  it("clears a stale purge tombstone when the entry is (re-)accepted", async () => {
    await putEntry({ entry_date: "2026-12-01", content: "to purge" });
    const { purgeEntry } = await import("../src/lib/db");
    await purgeEntry("2026-12-01");
    expect(await listDeletedDates()).toHaveProperty("2026-12-01");
    await applyRemoteEntry({
      entry_date: "2026-12-01",
      content: "부활",
      mood: null,
      tags: null,
      updated_at: "2026-12-02 10:00:00",
      deleted_at: null,
    });
    expect(await listDeletedDates()).not.toHaveProperty("2026-12-01");
    expect((await getEntry("2026-12-01"))?.content).toBe("부활");
  });
});

describe("tombstone bookkeeping", () => {
  it("recordDateTombstone keeps the newer timestamp", async () => {
    await recordDateTombstone("2026-12-01", "2026-12-05 10:00:00");
    await recordDateTombstone("2026-12-01", "2026-12-03 10:00:00"); // older, ignored
    expect(await listDeletedDates()).toEqual({ "2026-12-01": "2026-12-05 10:00:00" });
  });

  it("recordCapsuleTombstone keeps the newer timestamp", async () => {
    const uuid = "11111111-1111-4111-8111-111111111111";
    await recordCapsuleTombstone(uuid, "2026-12-05 10:00:00");
    await recordCapsuleTombstone(uuid, "2026-12-01 10:00:00");
    expect(await listDeletedCapsules()).toEqual({ [uuid]: "2026-12-05 10:00:00" });
  });

  it("applyDateDeletion hard-deletes and records atomically", async () => {
    await putEntry({ entry_date: "2026-12-01", content: "gone" });
    expect(await applyDateDeletion("2026-12-01", "2026-12-05 00:00:00")).toBe(true);
    expect(await getEntry("2026-12-01")).toBeUndefined();
    expect(await listDeletedDates()).toEqual({ "2026-12-01": "2026-12-05 00:00:00" });
    // Second apply: nothing to remove but tombstone is refreshed via MAX.
    expect(await applyDateDeletion("2026-12-01", "2026-12-03 00:00:00")).toBe(false);
    expect(await listDeletedDates()).toEqual({ "2026-12-01": "2026-12-05 00:00:00" });
  });

  it("applyCapsuleDeletion hard-deletes and records atomically", async () => {
    const uuid = await putCapsule({ open_date: "2031-01-01", content: "x" });
    expect(await applyCapsuleDeletion(uuid, "2026-12-05 00:00:00")).toBe(true);
    expect(await listCapsules()).toHaveLength(0);
    expect(await listDeletedCapsules()).toHaveProperty(uuid);
    expect(await applyCapsuleDeletion(uuid, "2026-12-06 00:00:00")).toBe(false);
    // Second call's newer stamp wins under the MAX rule.
    expect((await listDeletedCapsules())[uuid]).toBe("2026-12-06 00:00:00");
  });

  it("pruneTombstones removes only tombstones older than the TTL", async () => {
    const old = new Date(Date.now() - 91 * 24 * 3600 * 1000);
    const p = (n: number) => String(n).padStart(2, "0");
    const oldStamp = `${old.getUTCFullYear()}-${p(old.getUTCMonth() + 1)}-${p(old.getUTCDate())} 00:00:00`;
    await recordDateTombstone("2026-01-01", oldStamp);
    await recordDateTombstone("2026-12-10", "2026-12-18 00:00:00"); // recent
    const removed = await pruneTombstones(90);
    expect(removed).toBe(1);
    const tombstones = await listDeletedDates();
    expect(tombstones).not.toHaveProperty("2026-01-01");
    expect(tombstones).toHaveProperty("2026-12-10");
  });
});

describe("capsule apply", () => {
  it("markCapsuleOpenedByUuid flips once and is monotonic", async () => {
    const uuid = await putCapsule({ open_date: "2020-01-01", content: "x" });
    expect(await markCapsuleOpenedByUuid(uuid)).toBe(true);
    expect((await listCapsules())[0]?.opened).toBe(true);
    expect(await markCapsuleOpenedByUuid(uuid)).toBe(false);
    expect((await listCapsules())[0]?.opened).toBe(true);
  });

  it("upsertCapsuleByUuid inserts with created_at fallback, then overwrites", async () => {
    const uuid = "22222222-2222-4222-8222-222222222222";
    await upsertCapsuleByUuid({
      uuid,
      open_date: "2031-05-05",
      content: "첫 버전",
      title: "편지",
      created_at: null,
      opened: false,
    });
    const first = (await listCapsules())[0];
    expect(first?.created_at).toMatch(/^\d{4}-\d{2}-\d{2} /);
    await upsertCapsuleByUuid({
      uuid,
      open_date: "2031-05-06",
      content: "수정된 편지",
      title: null,
      created_at: "2020-01-01 00:00:00",
      opened: false,
    });
    const second = (await listCapsules())[0];
    expect(second?.open_date).toBe("2031-05-06");
    expect(second?.content).toBe("수정된 편지");
    expect(second?.title).toBeNull();
    expect(second?.created_at).toBe("2020-01-01 00:00:00");
    expect(second?.opened).toBe(false);
  });
});

describe("listAllEntries", () => {
  it("returns every row including trashed ones (snapshot input)", async () => {
    await putEntry({ entry_date: "2026-12-01", content: "a" });
    await putEntry({ entry_date: "2026-12-02", content: "b" });
    await putEntry({ entry_date: "2026-12-02", deleted_at: "2026-12-03 00:00:00.000" });
    const all = await listAllEntries();
    expect(all).toHaveLength(2);
    expect(all.map((e) => e.entry_date).sort()).toEqual(["2026-12-01", "2026-12-02"]);
  });
});
