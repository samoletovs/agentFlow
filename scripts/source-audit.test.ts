import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { auditSources } from "./source-audit.js";

vi.mock("node:fs", () => ({
  existsSync: vi.fn(),
  readFileSync: vi.fn(),
  realpathSync: vi.fn(),
  statSync: vi.fn(),
}));

describe("source audit filesystem failures", () => {
  afterEach(() => {
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  it.each(["stat", "realpath"] as const)("reports a root %s failure without throwing", (operation) => {
    vi.mocked(existsSync).mockImplementation((path) => path !== "scripts/blueprint-source-audit.local.json");
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ projects: { sampleAgent: {
      root: "source",
      checks: [{ field: "/project", source: "manifest.json", sourceField: "/name" }],
    } } }));
    vi.mocked(statSync).mockReturnValue({ isDirectory: () => true } as ReturnType<typeof statSync>);
    const failure = Object.assign(new Error("access denied"), { code: "EACCES" });
    if (operation === "stat") vi.mocked(statSync).mockImplementation(() => { throw failure; });
    else vi.mocked(realpathSync).mockImplementation(() => { throw failure; });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(auditSources(["sample.json"], new Map([["sample.json", "sampleAgent"]]), new Map([["sample.json", {}]])).ok).toBe(false);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("sample.json (sampleAgent): source root 'source'"));
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("EACCES"));
  });
});
