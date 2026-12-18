/**
 * Tests for the Drive REST transport (lib/drive.ts): endpoint shapes ported
 * from the desktop's gdrive.py, with fetch mocked. Verifies device_id
 * extraction, pagination, media download, multipart create vs media PATCH,
 * the 401 retry, and error propagation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DriveClient } from "../src/lib/drive";

type FetchCall = { url: string; init: RequestInit };

/** Install a fetch stub returning queued responses; records every call. */
function stubFetch(responses: Array<Response | { status: number; body: unknown }>): FetchCall[] {
  const calls: FetchCall[] = [];
  const queue = responses.map((r) =>
    r instanceof Response
      ? r
      : new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), {
          status: r.status,
          headers: { "Content-Type": "application/json" },
        }),
  );
  const fetchMock = vi.fn((_url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(_url), init: init ?? {} });
    const next = queue.shift();
    if (!next) throw new Error("unexpected extra fetch call");
    return Promise.resolve(next);
  });
  (globalThis as { fetch?: unknown }).fetch = fetchMock as typeof fetch;
  return calls;
}

afterEach(() => {
  delete (globalThis as { fetch?: unknown }).fetch;
  vi.restoreAllMocks();
});

describe("DriveClient", () => {
  let tokens: string[];
  let invalidateCount: number;
  let client: DriveClient;

  beforeEach(() => {
    tokens = ["tok-1"];
    invalidateCount = 0;
    client = new DriveClient(
      () => Promise.resolve(tokens[0] ?? ""),
      () => {
        invalidateCount += 1;
        tokens[0] = "tok-2";
      },
    );
  });

  it("lists snapshots, extracting device ids from file names", async () => {
    stubFetch([
      {
        status: 200,
        body: {
          files: [
            { id: "f1", name: "snapshot-abc123.json", modifiedTime: "2026-12-19T00:00:00.000Z" },
            { id: "f2", name: "snapshot-def456.json", modifiedTime: "2026-12-18T00:00:00.000Z" },
            { id: "f3", name: "unrelated.json", modifiedTime: "2026-12-18T00:00:00.000Z" },
          ],
        },
      },
    ]);
    const snapshots = await client.listSnapshots();
    expect(Object.keys(snapshots).sort()).toEqual(["abc123", "def456"]);
    expect(snapshots.abc123).toEqual({ id: "f1", modifiedTime: "2026-12-19T00:00:00.000Z" });
  });

  it("follows nextPageToken pagination", async () => {
    const calls = stubFetch([
      { status: 200, body: { files: [{ id: "f1", name: "snapshot-a.json", modifiedTime: "x" }], nextPageToken: "PAGE2" } },
      { status: 200, body: { files: [{ id: "f2", name: "snapshot-b.json", modifiedTime: "y" }] } },
    ]);
    const snapshots = await client.listSnapshots();
    expect(Object.keys(snapshots).sort()).toEqual(["a", "b"]);
    expect(calls[1]?.url).toContain("pageToken=PAGE2");
  });

  it("sends the appDataFolder query with spaces parameter", async () => {
    const calls = stubFetch([{ status: 200, body: { files: [] } }]);
    await client.listSnapshots();
    expect(calls[0]?.url).toContain("https://www.googleapis.com/drive/v3/files");
    expect(calls[0]?.url).toContain("spaces=appDataFolder");
    expect(decodeURIComponent(calls[0]?.url ?? "").replaceAll("+", " ")).toContain(
      "name contains 'snapshot-'",
    );
    expect(calls[0]?.init.headers).toMatchObject({ Authorization: "Bearer tok-1" });
  });

  it("downloads snapshot JSON via alt=media", async () => {
    stubFetch([{ status: 200, body: { device_id: "abc", entries: [] } }]);
    const payload = (await client.download("f1")) as Record<string, unknown>;
    expect(payload.device_id).toBe("abc");
  });

  it("creates a new snapshot with multipart upload when no file exists", async () => {
    const calls = stubFetch([{ status: 200, body: { id: "new1", modifiedTime: "2026-12-19T01:00:00.000Z" } }]);
    const modifiedTime = await client.upload("dev1", { device_id: "dev1" });
    expect(modifiedTime).toBe("2026-12-19T01:00:00.000Z");
    expect(calls[0]?.url).toContain("https://www.googleapis.com/upload/drive/v3/files");
    expect(calls[0]?.url).toContain("uploadType=multipart");
    const body = String(calls[0]?.init.body ?? "");
    expect(body).toContain("snapshot-dev1.json");
    expect(body).toContain("appDataFolder");
    expect(body).toContain("device_id");
    expect((calls[0]?.init.headers as Record<string, string>)["Content-Type"]).toContain(
      "multipart/related",
    );
  });

  it("updates an existing snapshot with a media PATCH", async () => {
    const calls = stubFetch([{ status: 200, body: { id: "f1", modifiedTime: "2026-12-19T02:00:00.000Z" } }]);
    const modifiedTime = await client.upload("dev1", { device_id: "dev1" }, "f1");
    expect(modifiedTime).toBe("2026-12-19T02:00:00.000Z");
    expect(calls[0]?.url).toContain("/upload/drive/v3/files/f1");
    expect(calls[0]?.url).toContain("uploadType=media");
    expect(calls[0]?.init.method).toBe("PATCH");
  });

  it("retries once after a 401 by invalidating the token", async () => {
    const calls = stubFetch([
      { status: 401, body: { error: "expired" } },
      { status: 200, body: { files: [] } },
    ]);
    const snapshots = await client.listSnapshots();
    expect(snapshots).toEqual({});
    expect(calls).toHaveLength(2);
    expect(invalidateCount).toBe(1);
    expect(calls[1]?.init.headers).toMatchObject({ Authorization: "Bearer tok-2" });
  });

  it("does not retry a second 401", async () => {
    const calls = stubFetch([
      { status: 401, body: { error: "expired" } },
      { status: 401, body: { error: "still expired" } },
    ]);
    await expect(client.listSnapshots()).rejects.toThrow("401");
    expect(calls).toHaveLength(2);
    expect(invalidateCount).toBe(1);
  });

  it("raises on other HTTP errors with a response snippet", async () => {
    stubFetch([{ status: 500, body: "boom" }]);
    await expect(client.listSnapshots()).rejects.toThrow("500");
  });
});
