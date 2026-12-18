/**
 * Deployment configuration. The Google OAuth client_id is intentionally
 * user-supplied and stored in localStorage: this repo is public, and a
 * client_id alone is not a secret (it appears in every authorization URL and
 * in the page source of any GIS integration). The matching OAuth "Web
 * application" client must have its authorized JavaScript origin set to the
 * site origin (e.g. https://swlee1107.github.io).
 */

const CLIENT_ID_KEY = "client_id";

/** Placeholder for a build-time default; empty means "ask the user". */
export const DEFAULT_CLIENT_ID = "";

export function getClientId(): string {
  if (typeof localStorage === "undefined") {
    return DEFAULT_CLIENT_ID;
  }
  return localStorage.getItem(CLIENT_ID_KEY) ?? DEFAULT_CLIENT_ID;
}

export function setClientId(id: string): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  const trimmed = id.trim();
  if (trimmed) {
    localStorage.setItem(CLIENT_ID_KEY, trimmed);
  } else {
    localStorage.removeItem(CLIENT_ID_KEY);
  }
}
