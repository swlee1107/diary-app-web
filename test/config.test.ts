/**
 * Tests for deployment config (client_id storage). The repo is public, so a
 * client_id alone (never a secret) is safe to keep in localStorage.
 */
import { afterEach, describe, expect, it } from "vitest";
import { getClientId, setClientId, DEFAULT_CLIENT_ID } from "../src/config";

/** Minimal localStorage stub (the vitest node env has none). */
function stubStorage(): void {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
}

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("client id config", () => {
  it("defaults to the built-in placeholder", () => {
    stubStorage();
    expect(getClientId()).toBe(DEFAULT_CLIENT_ID);
    expect(DEFAULT_CLIENT_ID).toBe("");
  });

  it("persists a trimmed id and clears on empty", () => {
    stubStorage();
    setClientId("  1234.apps.googleusercontent.com  ");
    expect(getClientId()).toBe("1234.apps.googleusercontent.com");
    setClientId("   ");
    expect(getClientId()).toBe("");
  });
});
