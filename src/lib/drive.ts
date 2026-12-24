/**
 * Google Drive REST v3 transport for snapshot files, ported from the
 * desktop's src/sync/gdrive.py. Storage model (desktop parity): every device
 * uploads exactly one ``snapshot-{device_id}.json`` inside the Drive
 * ``appDataFolder`` — there is no shared file, so concurrent devices cannot
 * race; merging is purely local against other devices' snapshots.
 *
 * Auth: a bearer access token comes from an injected supplier (lib/auth.ts
 * GIS flow). A 401 invalidates the cached token once and retries, mirroring
 * the desktop's refresh-on-401.
 */
import { clearCachedToken } from "./auth";
import { tFormat } from "./i18n";
import type { SnapshotFile, SnapshotTransport } from "./sync";

const DRIVE_BASE = "https://www.googleapis.com";
const SNAPSHOT_NAME_FMT = "snapshot-{device_id}.json";

export class DriveClient implements SnapshotTransport {
  constructor(
    private readonly getToken: () => Promise<string>,
    private readonly onTokenExpired?: () => void,
  ) {}

  private async request(
    url: string,
    init: RequestInit,
    retry: { allowed: boolean } = { allowed: true },
  ): Promise<Response> {
    const token = await this.getToken();
    const resp = await fetch(url, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        Authorization: `Bearer ${token}`,
      },
    });
    if (resp.status === 401 && retry.allowed) {
      // Token expired mid-session: drop it so the supplier re-requests.
      clearCachedToken();
      this.onTokenExpired?.();
      return this.request(url, init, { allowed: false });
    }
    if (!resp.ok) {
      const detail = (await resp.text().catch(() => "")).slice(0, 200);
      throw new Error(tFormat("Drive API 오류 (HTTP {status}): {detail}", { status: resp.status, detail }));
    }
    return resp;
  }

  async listSnapshots(): Promise<Record<string, SnapshotFile>> {
    const out: Record<string, SnapshotFile> = {};
    const params = new URLSearchParams({
      spaces: "appDataFolder",
      q: "name contains 'snapshot-' and trashed = false",
      fields: "nextPageToken, files(id, name, modifiedTime)",
      pageSize: "100",
    });
    for (;;) {
      const resp = await this.request(`${DRIVE_BASE}/drive/v3/files?${params}`, { method: "GET" });
      const data = (await resp.json()) as {
        files?: Array<{ id?: string; name?: string; modifiedTime?: string }>;
        nextPageToken?: string;
      };
      for (const item of data.files ?? []) {
        const name = item.name ?? "";
        if (name.startsWith("snapshot-") && name.endsWith(".json")) {
          const deviceId = name.slice("snapshot-".length, name.length - ".json".length);
          if (deviceId && item.id) {
            out[deviceId] = { id: item.id, modifiedTime: item.modifiedTime ?? "" };
          }
        }
      }
      const token = data.nextPageToken;
      if (!token) {
        return out;
      }
      params.set("pageToken", token);
    }
  }

  async download(fileId: string): Promise<unknown> {
    const resp = await this.request(`${DRIVE_BASE}/drive/v3/files/${fileId}?alt=media`, {
      method: "GET",
    });
    return resp.json();
  }

  async upload(
    deviceId: string,
    payload: Record<string, unknown>,
    fileId?: string,
  ): Promise<string> {
    const body = JSON.stringify(payload);
    let resp: Response;
    if (fileId) {
      // Update in place (keeps the file's identity; bumps modifiedTime).
      resp = await this.request(
        `${DRIVE_BASE}/upload/drive/v3/files/${fileId}?uploadType=media&fields=id,modifiedTime`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json; charset=UTF-8" },
          body,
        },
      );
    } else {
      // First upload: create the file inside appDataFolder (multipart).
      const boundary = `diaryapp-${crypto.randomUUID().replaceAll("-", "")}`;
      const metadata = JSON.stringify({
        name: SNAPSHOT_NAME_FMT.replace("{device_id}", deviceId),
        parents: ["appDataFolder"],
      });
      const multipart =
        `--${boundary}\r\n` +
        "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
        `${metadata}\r\n` +
        `--${boundary}\r\n` +
        "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
        `${body}\r\n` +
        `--${boundary}--\r\n`;
      resp = await this.request(
        `${DRIVE_BASE}/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime`,
        {
          method: "POST",
          headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
          body: multipart,
        },
      );
    }
    const data = (await resp.json()) as { modifiedTime?: string };
    return data.modifiedTime ?? "";
  }
}
