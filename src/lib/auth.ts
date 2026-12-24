/**
 * Google sign-in for the web app using Google Identity Services (GIS) token
 * flow. Deliberately NOT the authorization-code flow: Google's token endpoint
 * requires a client_secret for "Web application" clients even when PKCE is
 * used, and a secret cannot live in a public static site. The GIS token
 * client runs fully in the browser (implicit flow) and needs only the
 * client_id, which is not a secret.
 *
 * Scope is the narrowest possible, matching the desktop: drive.appdata only.
 * The access token lives in sessionStorage with a safety margin and is
 * revoked on sign-out. GIS itself is loaded once from accounts.google.com
 * and treated as an injectable boundary (globalThis.google) for tests.
 */

import { t } from "./i18n";

const GSI_SCRIPT_SRC = "https://accounts.google.com/gsi/client";
const SCOPE = "https://www.googleapis.com/auth/drive.appdata";
const CACHE_KEY = "gdrive_token";
/** Keep tokens this many seconds short of their real expiry. */
const EXPIRY_MARGIN_S = 60;

export interface CachedToken {
  token: string;
  expires_at: number; // epoch ms
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
}

interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string }): void;
}

interface TokenClientConfig {
  client_id: string;
  scope: string;
  callback: (response: GoogleTokenResponse) => void;
  error_callback?: (error: { type?: string; message?: string }) => void;
}

interface GsiOauth2 {
  initTokenClient(config: TokenClientConfig): TokenClient;
  revoke(token: string, done?: () => void): void;
}

function gsi(): GsiOauth2 | undefined {
  return (globalThis as unknown as { google?: { accounts: { oauth2: GsiOauth2 } } })?.google
    ?.accounts?.oauth2;
}

// --- token cache (sessionStorage: survives reloads, not tab closes) ---------

function storage(): Storage | undefined {
  try {
    return typeof sessionStorage === "undefined" ? undefined : sessionStorage;
  } catch {
    return undefined; // e.g. cookies disabled
  }
}

export function getCachedToken(): CachedToken | null {
  const raw = storage()?.getItem(CACHE_KEY);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as CachedToken;
    if (typeof parsed.token === "string" && typeof parsed.expires_at === "number") {
      return parsed;
    }
  } catch {
    // fall through
  }
  return null;
}

export function cacheToken(token: string, expiresInS: number): void {
  storage()?.setItem(
    CACHE_KEY,
    JSON.stringify({
      token,
      expires_at: Date.now() + Math.max(0, expiresInS - EXPIRY_MARGIN_S) * 1000,
    } satisfies CachedToken),
  );
}

export function clearCachedToken(): void {
  storage()?.removeItem(CACHE_KEY);
}

function isFresh(cached: CachedToken | null): boolean {
  return cached !== null && cached.token !== "" && Date.now() < cached.expires_at;
}

// --- GIS script loading -------------------------------------------------------

let scriptPromise: Promise<void> | null = null;

/** Load the GIS client script exactly once; resolves when globalThis.google
 * is usable. The site origin must be whitelisted in the OAuth client. */
export function loadGsiScript(): Promise<void> {
  if (gsi() !== undefined) {
    return Promise.resolve();
  }
  if (scriptPromise !== null) {
    return scriptPromise;
  }
  scriptPromise = new Promise<void>((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new Error(t("GIS 스크립트를 로드할 수 없습니다 (브라우저 아님)")));
      return;
    }
    const script = document.createElement("script");
    script.src = GSI_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null; // allow a retry (offline -> online)
      reject(new Error(t("GIS 스크립트 로드 실패")));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

// --- sign in / out ---------------------------------------------------------

let pendingSignIn: ((resolve: (token: string) => void, reject: (err: Error) => void) => void) | null =
  null;

function runTokenClient(clientId: string, interactive: boolean): Promise<string> {
  const oauth2 = gsi();
  if (oauth2 === undefined) {
    return Promise.reject(new Error(t("Google 로그인이 아직 준비되지 않았습니다")));
  }
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (response) => {
        if (settled) {
          return;
        }
        settled = true;
        if (response.error || !response.access_token) {
          reject(new Error(response.error ?? t("토큰을 받지 못했습니다")));
        } else {
          cacheToken(response.access_token, response.expires_in ?? 3600);
          resolve(response.access_token);
        }
      },
      error_callback: (error) => {
        if (settled) {
          return;
        }
        settled = true;
        reject(new Error(error.message ?? error.type ?? "popup_closed"));
      },
    });
    // prompt:'' asks GIS to reuse an existing session silently (no popup).
    client.requestAccessToken({ prompt: interactive ? "consent" : "" });
  });
}

/** Return a usable access token. `interactive` opens the consent popup when
 * needed; silent mode (used by background uploads) never pops UI and rejects
 * instead if the user has not signed in recently enough. */
export async function signIn(clientId: string, interactive = true): Promise<string> {
  if (!clientId) {
    throw new Error(t("클라이언트 ID가 필요합니다"));
  }
  const cached = getCachedToken();
  if (isFresh(cached)) {
    return cached!.token;
  }
  await loadGsiScript();
  if (pendingSignIn !== null) {
    // One popup at a time: piggyback on the in-flight request.
    return new Promise<string>((resolve, reject) => {
      void pendingSignIn?.(resolve, reject);
    });
  }
  const promise = runTokenClient(clientId, interactive);
  pendingSignIn = (resolve, reject) => promise.then(resolve, reject);
  try {
    return await promise;
  } finally {
    pendingSignIn = null;
  }
}

/** Revoke the cached token (best effort) and forget it. */
export async function signOut(): Promise<void> {
  const cached = getCachedToken();
  clearCachedToken();
  if (cached) {
    await new Promise<void>((resolve) => {
      try {
        gsi()?.revoke(cached.token, () => resolve());
        // revoke() without a loaded GIS still clears locally; resolve soon.
        setTimeout(resolve, 3000);
      } catch {
        resolve();
      }
    });
  }
}
