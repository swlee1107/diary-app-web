import { describe, expect, it } from "vitest";
import { APP_VERSION } from "../src/version";

describe("toolchain smoke", () => {
  it("injects the package version", () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});
