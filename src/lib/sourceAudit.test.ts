import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentBlueprint } from "./blueprint";
import { loadSourceAudit, matchSourceAudit } from "./sourceAudit";

describe("source audit report", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("fetches a fresh snapshot and preserves the audited revision", async () => {
    const report = {
      generatedAt: "2026-01-01T00:00:00.000Z",
      revision: "a".repeat(40),
      configurationError: false,
      complete: true,
      projects: [{ project: "sampleAgent", status: "unverifiable", mapping: null, verifiedChecks: 0, mappedChecks: 0, blueprintHash: "a".repeat(64) }],
    };
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => report });
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;
    await expect(loadSourceAudit(signal)).resolves.toEqual(report);
    expect(fetch).toHaveBeenCalledWith("/source-audit.json", { signal, cache: "no-store" });
  });

  it("only keeps results for the blueprint contents loaded in the application", async () => {
    const blueprint = { project: "sampleAgent", summary: "original" } as AgentBlueprint;
    const report = {
      generatedAt: "2026-01-01T00:00:00.000Z",
      revision: null,
      configurationError: false,
      complete: true,
      projects: [{
        project: blueprint.project, status: "verified" as const, mapping: "shared" as const,
        verifiedChecks: 1, mappedChecks: 1,
        blueprintHash: "1b0efaf89fbd4d4861456bd0195108e4c86a0ee6942d2817c6c5a1a8f366f2b6",
      }],
    };
    expect((await matchSourceAudit(report, [blueprint])).projects).toEqual(report.projects);
    expect((await matchSourceAudit(report, [{ ...blueprint, summary: "changed" }])).projects).toEqual([]);
    expect((await matchSourceAudit(report, [{ ...blueprint, summary: "changed" }, blueprint])).projects).toEqual([]);
  });

  it("rejects malformed or unavailable reports rather than claiming verification", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ generatedAt: "invalid", revision: null, projects: [] }),
    }));
    await expect(loadSourceAudit(new AbortController().signal)).rejects.toThrow("Invalid source audit report");
  });
});
