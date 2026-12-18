/**
 * Golden-fixture tests for the TypeScript merge port.
 *
 * Fixtures are generated from the desktop app's Python engine by
 * diary-app/tools/export_merge_fixtures.py. The port must reproduce the
 * Python decisions exactly: same upserts, deletions, tombstone records,
 * capsule ops and conflict reports for every scenario.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeMerge,
  snapshotFromDict,
  toDict,
  type MergePlan,
  type Snapshot,
} from "../src/lib/merge";

const FIXTURE_DIR = join(import.meta.dirname, "fixtures", "merge");

interface FixtureFile {
  kind: "merge" | "parse";
}

interface MergeFixture extends FixtureFile {
  kind: "merge";
  local: unknown;
  remote: unknown;
  expected: Record<string, unknown>;
}

interface ParseFixture extends FixtureFile {
  kind: "parse";
  input: unknown;
  ok: boolean;
  expected: Record<string, unknown>;
}

function loadFixtures(): Array<{ name: string; data: FixtureFile }> {
  return readdirSync(FIXTURE_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((name) => ({
      name: name.replace(/\.json$/, ""),
      data: JSON.parse(readFileSync(join(FIXTURE_DIR, name), "utf-8")) as FixtureFile,
    }));
}

// Deterministic ordering, matching tools/export_merge_fixtures.py.
const byKey = (a: { entry_date?: string; uuid?: string }, b: { entry_date?: string; uuid?: string }) =>
  (a.entry_date ?? a.uuid ?? "") < (b.entry_date ?? b.uuid ?? "")
    ? -1
    : (a.entry_date ?? a.uuid ?? "") > (b.entry_date ?? b.uuid ?? "")
      ? 1
      : 0;
const byPair = (a: [string, string | null], b: [string, string | null]) =>
  a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : (a[1] ?? "") < (b[1] ?? "") ? -1 : (a[1] ?? "") > (b[1] ?? "") ? 1 : 0;
const byConflict = (a: { kind: string; key: string; winner: string }, b: { kind: string; key: string; winner: string }) =>
  `${a.kind}\u0000${a.key}\u0000${a.winner}` < `${b.kind}\u0000${b.key}\u0000${b.winner}`
    ? -1
    : 1;

/** Normalize a plan into the exact JSON shape of the fixture "expected". */
function planToComparable(plan: MergePlan): Record<string, unknown> {
  return {
    entry_upserts: [...plan.entry_upserts].sort(byKey),
    entry_deletions: [...plan.entry_deletions].sort(byPair),
    tombstone_records: [...plan.tombstone_records].sort(byPair),
    capsule_inserts: [...plan.capsule_inserts].sort(byKey),
    capsule_opens: [...plan.capsule_opens].sort(),
    capsule_deletions: [...plan.capsule_deletions].sort(byPair),
    capsule_tombstone_records: [...plan.capsule_tombstone_records].sort(byPair),
    conflicts: [...plan.conflicts].sort(byConflict),
  };
}

describe("merge port vs Python golden fixtures", () => {
  const fixtures = loadFixtures();
  const mergeFixtures = fixtures.filter((f) => f.data.kind === "merge");

  it("fixture set is present", () => {
    expect(mergeFixtures.length).toBeGreaterThanOrEqual(24);
    expect(fixtures.some((f) => f.name === "multi_change_combo")).toBe(true);
  });

  for (const { name, data } of mergeFixtures) {
    const fix = data as unknown as MergeFixture;
    it(`merge: ${name}`, () => {
      const local = snapshotFromDict(fix.local) as Snapshot;
      const remote = snapshotFromDict(fix.remote) as Snapshot;
      const plan = computeMerge(local, remote);
      expect(planToComparable(plan)).toEqual(fix.expected);
    });
  }
});

describe("snapshot parsing vs Python golden fixtures", () => {
  const fixtures = loadFixtures().filter((f) => f.data.kind === "parse");

  for (const { name, data } of fixtures) {
    const fix = data as unknown as ParseFixture;
    it(`parse: ${name}`, () => {
      let ok = true;
      let parsed: Record<string, unknown> = {};
      try {
        parsed = toDict(snapshotFromDict(fix.input));
      } catch {
        ok = false;
      }
      expect(ok).toBe(fix.ok);
      if (fix.ok) {
        expect(parsed).toEqual(fix.expected);
      }
    });
  }
});
