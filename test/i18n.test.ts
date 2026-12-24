import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

/** Fresh i18n module per test: lang state is module-level, so isolate via re-import. */
async function freshI18n(): Promise<typeof import("../src/lib/i18n")> {
  vi.resetModules();
  return await import("../src/lib/i18n");
}

describe("i18n", () => {
  it("defaults to English when no preference is stored", async () => {
    const { getLang } = await freshI18n();
    // A public page must not default to identifying the author's language;
    // English is the default, Korean is an explicit choice.
    expect(getLang()).toBe("en");
  });

  it("translates known keys to English by default", async () => {
    const { t } = await freshI18n();
    expect(t("일기")).toBe("Diary");
    expect(t("저장")).toBe("Save");
  });

  it("interpolates {placeholders} via tFormat", async () => {
    const { tFormat } = await freshI18n();
    expect(tFormat("신규 {n}편", { n: 3 })).toBe("3 new");
  });

  it("switches language with setLang and stays consistent", async () => {
    const mod = await freshI18n();
    mod.setLang("ko");
    expect(mod.getLang()).toBe("ko");
    expect(mod.t("저장")).toBe("저장");
    mod.setLang("en");
    expect(mod.getLang()).toBe("en");
    expect(mod.t("저장")).toBe("Save");
  });

  it("has an English entry for every t()/tFormat() key used in src", async () => {
    const { t } = await freshI18n();
    const srcRoot = fileURLToPath(new URL("../src", import.meta.url));
    const files = readdirSync(srcRoot, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".ts"))
      .map((f) => fileURLToPath(new URL(`../src/${f}`, import.meta.url)));
    const keys = new Set<string>();
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/\bt(?:Format)?\("((?:[^"\\]|\\.)*)"/g)) {
        const key = match[1];
        if (key !== undefined) keys.add(key);
      }
    }
    expect(keys.size).toBeGreaterThan(0); // guard: the sweep must actually find call sites
    for (const key of keys) {
      // t() returns the key itself when the EN dict has no entry.
      expect(t(key), `missing English entry for key: ${key}`).not.toBe(key);
    }
  });
});
