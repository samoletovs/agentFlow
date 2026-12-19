import { describe, expect, it, vi } from "vitest";
import type { AgentBlueprint, BlueprintFlow, BlueprintNode } from "./blueprint";
import { loadPrivateBlueprints, mergePrivateBlueprints } from "./privateBlueprints";
import { privateBlueprintResponse } from "../../api/src/private-blueprints";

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

function principal(overrides: Record<string, unknown> = {}) {
  return {
    identityProvider: "aad",
    userRoles: ["anonymous", "authenticated"],
    claims: [{ typ: "preferred_username", val: "VIEWER@example.com" }],
    ...overrides,
  };
}

function principalHeader(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64");
}

describe("private blueprint endpoint authorization", () => {
  const environment = { PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: "viewer@example.com" } as NodeJS.ProcessEnv;

  it.each([null, "not-base64", principalHeader({ identityProvider: "aad" })])(
    "returns 401 for a missing, malformed, or unauthenticated SWA principal",
    (encoded) => {
      const response = privateBlueprintResponse(new Headers(
        encoded ? { "x-ms-client-principal": encoded } : undefined,
      ), environment);
      expect(response.status).toBe(401);
    },
  );

  it("returns 401 when the principal is not an authenticated Entra identity", () => {
    const response = privateBlueprintResponse(new Headers({
      "x-ms-client-principal": principalHeader(principal({ identityProvider: "github" })),
    }), environment);
    expect(response.status).toBe(401);
  });

  it("returns 403 for a signed-in identity that is not on the server allowlist", () => {
    const response = privateBlueprintResponse(new Headers({
      "x-ms-client-principal": principalHeader(principal({
        userDetails: "viewer@example.com",
        claims: [{ typ: "preferred_username", val: "another@example.com" }],
        userRoles: ["authenticated", "admin"],
      })),
    }), environment);
    expect(response.status).toBe(403);
  });

  it("returns private data only to an allowlisted Entra principal and disables caching", () => {
    const response = privateBlueprintResponse(new Headers({
      "x-ms-client-principal": principalHeader(principal()),
    }), environment);
    expect(response.status).toBe(200);
    expect(response.headers["Cache-Control"]).toBe("private, no-store");
    expect((response.jsonBody as { blueprints: unknown[] }).blueprints).toEqual(expect.arrayContaining([
      expect.objectContaining({
        project: "agentMode",
        nodes: expect.arrayContaining([expect.objectContaining({ detail: "Allowlisted chat" })]),
      }),
    ]));
  });

  it("fails closed when the server allowlist is not configured", () => {
    const response = privateBlueprintResponse(new Headers({
      "x-ms-client-principal": principalHeader(principal()),
    }), {});
    expect(response.status).toBe(403);
  });
});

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
