import { describe, expect, it, vi } from "vitest";
import type { AgentBlueprint, BlueprintFlow, BlueprintNode } from "./blueprint";
import { loadPrivateBlueprints, mergePrivateBlueprints } from "./privateBlueprints";

const publicBlueprint: AgentBlueprint = {
  version: "1.0",
  project: "sampleAgent",
  agent: "Sample agent",
  summary: "A sample public blueprint.",
  nodes: [
    { id: "source", kind: "trigger", label: "Source" },
    { id: "sealed", kind: "data", label: "Restricted component", private: true },
  ],
  flows: [{ id: "public", label: "Public flow", steps: [{ from: "source", to: "sealed" }] }],
};

describe("private blueprint client merge", () => {
  it("merges authorized private nodes and flows without mutating public data", () => {
    const privateNode: BlueprintNode = {
      id: "sealed",
      kind: "data",
      label: "Private component",
      detail: "Private detail",
      private: true,
    };
    const privateFlow: BlueprintFlow = {
      id: "private",
      label: "Private flow",
      private: true,
      steps: [{ from: "source", to: "sealed", label: "Private handoff" }],
    };
    const merged = mergePrivateBlueprints([publicBlueprint], [{
      project: "sampleAgent",
      nodes: [privateNode],
      flows: [privateFlow],
    }]);

    expect(merged[0].nodes[1]).toEqual(privateNode);
    expect(merged[0].flows[1]).toEqual(privateFlow);
    expect(publicBlueprint.nodes[1].label).toBe("Restricted component");
    expect(publicBlueprint.flows).toHaveLength(1);
  });

  it("does not fetch private data when the API denies access", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 403 }));
    await expect(loadPrivateBlueprints(undefined, fetcher)).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledWith("/api/private-blueprints", expect.objectContaining({
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    }));
  });
});
