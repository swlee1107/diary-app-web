/**
 * Tests for the IndexedDB layer, run against fake-indexeddb.
 * Semantics mirror the desktop app's src/db.py.
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  deleteCapsule,
  getDeviceId,
  getEntry,
  getMeta,
  listCapsules,
  listEntries,
  openCapsule,
  putCapsule,
  putEntry,
  putMeta,
  purgeEntry,
  resetDbForTests,
} from "../src/lib/db";

beforeEach(async () => {
  await resetDbForTests();
});

describe("entries", () => {
  it("round-trips an entry", async () => {
    await putEntry({ entry_date: "2026-12-18", content: "오늘의 일기", mood: "😊", tags: "#daily" });
    const e = await getEntry("2026-12-18");
    expect(e?.content).toBe("오늘의 일기");
    expect(e?.mood).toBe("😊");
    expect(e?.tags).toBe("#daily");
    expect(e?.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/);
    expect(e?.updated_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/);
    expect(e?.deleted_at).toBeNull();
  });

  it("stamps updated_at on every save and preserves created_at", async () => {
    await putEntry({ entry_date: "2026-12-18", content: "v1" });
    const first = await getEntry("2026-12-18");
    await putEntry({ entry_date: "2026-12-18", content: "v2" });
    const second = await getEntry("2026-12-18");
    expect(second?.content).toBe("v2");
    expect(second?.created_at).toBe(first?.created_at);
    expect(second?.updated_at === first?.updated_at).toBe(false);
  });

  it("lists entries newest first and hides trashed rows", async () => {
    await putEntry({ entry_date: "2026-12-17", content: "어제" });
    await putEntry({ entry_date: "2026-12-18", content: "오늘" });
    await putEntry({ entry_date: "2026-12-16", content: "휴지통" });
    await purgeEntry("2026-12-16");
    const all = await listEntries();
    expect(all.map((e) => e.entry_date)).toEqual(["2026-12-18", "2026-12-17"]);
    expect(all[0]?.content).toBe("오늘");
  });
});

describe("capsules", () => {
  it("round-trips a capsule with a uuid", async () => {
    const uuid = await putCapsule({ open_date: "2031-01-01", content: "미래의 나에게", title: "편지" });
    expect(uuid).toMatch(/^[0-9a-f-]{36}$/);
    const caps = await listCapsules();
    expect(caps).toHaveLength(1);
    expect(caps[0]?.content).toBe("미래의 나에게");
    expect(caps[0]?.title).toBe("편지");
    expect(caps[0]?.opened).toBe(false);
  });

  it("opened flag is monotonic", async () => {
    const uuid = await putCapsule({ open_date: "2020-01-01", content: "과거의 편지" });
    await openCapsule(uuid);
    expect((await listCapsules())[0]?.opened).toBe(true);
    // Re-saving with opened=false must not close an opened capsule.
    await putCapsule({ uuid, open_date: "2020-01-01", content: "과거의 편지" });
    expect((await listCapsules())[0]?.opened).toBe(true);
  });

  it("delete creates a tombstone", async () => {
    const uuid = await putCapsule({ open_date: "2031-01-01", content: "삭제될 편지" });
    await deleteCapsule(uuid);
    expect(await listCapsules()).toHaveLength(0);
  });
});

describe("meta", () => {
  it("persists key/value pairs", async () => {
    expect(await getMeta("device_id")).toBeUndefined();
    await putMeta("device_id", "abc-123");
    expect(await getMeta("device_id")).toBe("abc-123");
  });

  it("device id is a stable uuid across calls", async () => {
    const a = await getDeviceId();
    const b = await getDeviceId();
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(a).toBe(b);
  });
});
