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

describe("private blueprint endpoint authorization", () => {
  const environment = {
    PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: "viewer@example.com",
    SWA_ORIGIN: "https://agentflow.example.com",
  } as NodeJS.ProcessEnv;

  function authenticatedLookup(authenticatedPrincipal: unknown) {
    return vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ clientPrincipal: authenticatedPrincipal })));
  }

  it("rejects a caller-supplied principal header without a SWA session cookie", async () => {
    const fetcher = authenticatedLookup(principal());
    const response = await privateBlueprintResponse(new Headers({
      "x-ms-client-principal": "forged-principal-header",
    }), environment, fetcher);
    expect(response.status).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not trust a spoofed principal header over the identity returned by SWA", async () => {
    const fetcher = authenticatedLookup(principal({
      claims: [{ typ: "preferred_username", val: "another@example.com" }],
    }));
    const response = await privateBlueprintResponse(new Headers({
      cookie: "swa-session=valid-session",
      "x-ms-client-principal": "forged-principal-header",
    }), environment, fetcher);
    expect(response.status).toBe(403);
    expect(fetcher).toHaveBeenCalledWith(
      "https://agentflow.example.com/.auth/me",
      expect.objectContaining({ headers: expect.objectContaining({ Cookie: "swa-session=valid-session" }) }),
    );
  });

  it.each([
    ["anonymous", { clientPrincipal: null }],
    ["a non-Entra identity", { clientPrincipal: principal({ identityProvider: "github" }) }],
  ])("returns 401 for %s", async (_description, responseBody) => {
    const response = await privateBlueprintResponse(
      new Headers({ cookie: "swa-session=not-authenticated" }),
      environment,
      vi.fn(async () => new Response(JSON.stringify(responseBody))),
    );
    expect(response.status).toBe(401);
  });

  it("returns 403 for an authenticated identity that is not on the server allowlist", async () => {
    const response = await privateBlueprintResponse(
      new Headers({ cookie: "swa-session=another-user" }),
      environment,
      authenticatedLookup(principal({
        userDetails: "viewer@example.com",
        claims: [{ typ: "preferred_username", val: "another@example.com" }],
        userRoles: ["authenticated", "admin"],
      })),
    );
    expect(response.status).toBe(403);
  });

  it("returns private data only to the platform-authenticated allowlisted principal", async () => {
    const response = await privateBlueprintResponse(
      new Headers({ cookie: "swa-session=valid-session" }),
      environment,
      authenticatedLookup(principal()),
    );
    expect(response.status).toBe(200);
    expect(response.headers["Cache-Control"]).toBe("private, no-store");
    expect((response.jsonBody as { blueprints: unknown[] }).blueprints).toEqual(expect.arrayContaining([
      expect.objectContaining({
        project: "agentMode",
        nodes: expect.arrayContaining([expect.objectContaining({ detail: "Allowlisted chat" })]),
      }),
    ]));
  });

  it("fails closed when the server allowlist or trusted SWA origin is not configured", async () => {
    const noAllowlist = await privateBlueprintResponse(
      new Headers({ cookie: "swa-session=valid-session" }),
      { ...environment, PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: "" },
      authenticatedLookup(principal()),
    );
    expect(noAllowlist.status).toBe(403);
    const noOrigin = await privateBlueprintResponse(
      new Headers({ cookie: "swa-session=valid-session" }),
      { PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: "viewer@example.com" },
    );
    expect(noOrigin.status).toBe(503);
  });

  it("rejects untrusted or non-HTTPS SWA origins", async () => {
    const response = await privateBlueprintResponse(
      new Headers({ cookie: "swa-session=valid-session" }),
      { ...environment, SWA_ORIGIN: "http://attacker.example.com" },
      authenticatedLookup(principal()),
    );
    expect(response.status).toBe(503);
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
