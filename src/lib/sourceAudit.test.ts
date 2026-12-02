import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSourceAudit } from "./sourceAudit";

describe("source audit report", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("fetches a fresh snapshot and preserves the audited revision", async () => {
    const report = {
      generatedAt: "2026-01-01T00:00:00.000Z",
      revision: "a".repeat(40),
      configurationError: false,
      projects: [{ project: "sampleAgent", status: "unverifiable", mapping: null, verifiedChecks: 0, mappedChecks: 0 }],
    };
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => report });
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;
    await expect(loadSourceAudit(signal)).resolves.toEqual(report);
    expect(fetch).toHaveBeenCalledWith("/source-audit.json", { signal, cache: "no-store" });
  });

  it("rejects malformed or unavailable reports rather than claiming verification", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ generatedAt: "invalid", revision: null, projects: [] }),
    }));
    await expect(loadSourceAudit(new AbortController().signal)).rejects.toThrow("Invalid source audit report");
  });
});
