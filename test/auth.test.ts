/**
 * Tests for the Google Identity Services token flow (lib/auth.ts).
 * GIS itself is faked: the module must treat it as an injectable boundary
 * (globalThis.google), keep the access token in sessionStorage with a safety
 * margin, and revoke it on sign-out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Callback = (response: Record<string, unknown>) => void;

/** Install a sessionStorage stub and return the backing map. */
function stubStorage(): Map<string, string> {
  const store = new Map<string, string>();
  (globalThis as { sessionStorage?: unknown }).sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  return store;
}

/** Install a fake GIS oauth2 namespace; captures the initTokenClient config. */
function stubGoogle() {
  let captured: { config: Record<string, unknown>; request: (opts?: Record<string, unknown>) => void } | null = null;
  const revoked: string[] = [];
  (globalThis as { google?: unknown }).google = {
    accounts: {
      oauth2: {
        initTokenClient(config: Record<string, unknown>) {
          const self = {
            requestAccessToken: (opts?: Record<string, unknown>) => {
              void opts;
            },
          };
          captured = { config, request: (opts?: Record<string, unknown>) => self.requestAccessToken(opts) };
          return self;
        },
        revoke(token: string, done?: () => void) {
          revoked.push(token);
          done?.();
        },
      },
    },
  };
  return {
    get config() {
      return captured?.config;
    },
    request: (opts?: Record<string, unknown>) => captured?.request(opts),
    revoked,
  };
}

beforeEach(() => {
  stubStorage();
  delete (globalThis as { google?: unknown }).google;
});

afterEach(() => {
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  delete (globalThis as { google?: unknown }).google;
  vi.restoreAllMocks();
});

describe("token cache", () => {
  it("starts empty", async () => {
    const { getCachedToken } = await import("../src/lib/auth");
    expect(getCachedToken()).toBeNull();
  });

  it("round-trips a token with expiry margin", async () => {
    const { cacheToken, getCachedToken } = await import("../src/lib/auth");
    cacheToken("tok-1", 3600);
    const cached = getCachedToken();
    expect(cached?.token).toBe("tok-1");
    // expires_at must be at least 30s earlier than the raw expiry.
    expect((cached?.expires_at ?? 0) < Date.now() + 3600 * 1000).toBe(true);
    expect((cached?.expires_at ?? 0) > Date.now() + 3500 * 1000).toBe(true);
  });

  it("clearCachedToken empties the cache", async () => {
    const { cacheToken, clearCachedToken, getCachedToken } = await import("../src/lib/auth");
    cacheToken("tok-1", 3600);
    clearCachedToken();
    expect(getCachedToken()).toBeNull();
  });
});

describe("signIn", () => {
  it("returns the cached token without touching GIS when still fresh", async () => {
    const { cacheToken, signIn } = await import("../src/lib/auth");
    cacheToken("fresh-token", 3600);
    const g = stubGoogle();
    await expect(signIn("my-client-id")).resolves.toBe("fresh-token");
    expect(g.config).toBeUndefined();
  });

  it("requests a new token via GIS when none is cached", async () => {
    const { signIn } = await import("../src/lib/auth");
    const g = stubGoogle();
    const pending = signIn("my-client-id");
    await new Promise((resolve) => setTimeout(resolve, 0)); // let signIn init GIS
    expect(g.config?.client_id).toBe("my-client-id");
    expect(g.config?.scope).toBe("https://www.googleapis.com/auth/drive.appdata");
    // Simulate GIS invoking the callback with a token.
    (g.config?.callback as Callback)({ access_token: "new-token", expires_in: 3600 });
    await expect(pending).resolves.toBe("new-token");
  });

  it("rejects when GIS reports an error", async () => {
    const { signIn } = await import("../src/lib/auth");
    const g = stubGoogle();
    const pending = signIn("my-client-id");
    await new Promise((resolve) => setTimeout(resolve, 0));
    (g.config?.callback as Callback)({ error: "access_denied" });
    await expect(pending).rejects.toThrow("access_denied");
  });

  it("rejects when GIS is not loaded", async () => {
    const { signIn } = await import("../src/lib/auth");
    await expect(signIn("my-client-id")).rejects.toThrow();
  });

  it("caches the token it obtained", async () => {
    const { getCachedToken, signIn } = await import("../src/lib/auth");
    const g = stubGoogle();
    const pending = signIn("my-client-id");
    await new Promise((resolve) => setTimeout(resolve, 0));
    (g.config?.callback as Callback)({ access_token: "cached-token", expires_in: 3600 });
    await pending;
    expect(getCachedToken()?.token).toBe("cached-token");
  });
});

describe("signOut", () => {
  it("revokes the cached token and clears the cache", async () => {
    const { cacheToken, getCachedToken, signOut } = await import("../src/lib/auth");
    cacheToken("tok-revoke", 3600);
    const g = stubGoogle();
    await signOut();
    expect(g.revoked).toEqual(["tok-revoke"]);
    expect(getCachedToken()).toBeNull();
  });

  it("is a no-op without a cached token", async () => {
    const { signOut } = await import("../src/lib/auth");
    const g = stubGoogle();
    await expect(signOut()).resolves.toBeUndefined();
    expect(g.revoked).toEqual([]);
  });
});
