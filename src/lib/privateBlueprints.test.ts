import { afterEach, describe, expect, it, vi } from "vitest";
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

// The SWA edge sends the client principal as Base64-encoded JSON without claims.
function principalHeader(overrides: Record<string, unknown> = {}) {
  return Buffer.from(JSON.stringify({
    identityProvider: "aad",
    userId: "0123456789abcdef0123456789abcdef",
    userDetails: "Viewer@EXAMPLE.com",
    userRoles: ["anonymous", "authenticated"],
    ...overrides,
  })).toString("base64");
}

function withPrincipal(header?: string) {
  return new Headers(header === undefined ? {} : { "x-ms-client-principal": header });
}

describe("private blueprint endpoint authorization", () => {
  const environment = {
    PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: " other@example.com ,  VIEWER@example.COM ",
  } as NodeJS.ProcessEnv;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 401 when the SWA principal header is missing", () => {
    const response = privateBlueprintResponse(withPrincipal(), environment);
    expect(response.status).toBe(401);
    expect(response.jsonBody).toEqual({ error: "Authentication required." });
  });

  it.each([
    ["an empty value", ""],
    ["characters outside Base64", "not-a-principal!"],
    ["Base64 with an inserted space", `${principalHeader().slice(0, 8)} ${principalHeader().slice(8)}`],
    ["truncated Base64", principalHeader().slice(0, -3)],
    ["Base64 that is not JSON", Buffer.from("not json").toString("base64")],
    ["JSON null", Buffer.from("null").toString("base64")],
    ["bytes that are not UTF-8", Buffer.concat([
      Buffer.from('{"identityProvider":"aad","userRoles":["authenticated"],"userDetails":"viewer@example.com'),
      Buffer.from([0xff]),
      Buffer.from('"}'),
    ]).toString("base64")],
  ])("returns 401 for a principal header with %s", (_description, header) => {
    expect(privateBlueprintResponse(withPrincipal(header), environment).status).toBe(401);
  });

  it.each([
    ["a non-Entra identity provider", { identityProvider: "github" }],
    ["no authenticated role", { userRoles: ["anonymous"] }],
  ])("returns 401 for %s", (_description, overrides) => {
    expect(privateBlueprintResponse(withPrincipal(principalHeader(overrides)), environment).status).toBe(401);
  });

  it("returns 403 for an authenticated Entra user who is not on the allowlist", () => {
    const response = privateBlueprintResponse(
      withPrincipal(principalHeader({
        userDetails: "another@example.com",
        userRoles: ["anonymous", "authenticated", "admin"],
      })),
      environment,
    );
    expect(response.status).toBe(403);
    expect(response.jsonBody).toEqual({ error: "Access denied." });
  });

  it.each([
    ["missing", {}],
    ["empty", { PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: " , " }],
  ])("fails closed when the server allowlist is %s", (_description, unconfigured) => {
    expect(privateBlueprintResponse(withPrincipal(principalHeader()), unconfigured).status).toBe(403);
  });

  it("returns private data to an allowlisted user without a network call", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network access is not allowed."));
    const response = privateBlueprintResponse(withPrincipal(principalHeader()), environment);
    expect(response.status).toBe(200);
    expect(response.headers).toMatchObject({
      "Cache-Control": "private, no-store",
      Vary: "x-ms-client-principal",
    });
    expect((response.jsonBody as { blueprints: unknown[] }).blueprints).toEqual(expect.arrayContaining([
      expect.objectContaining({
        project: "agentMode",
        nodes: expect.arrayContaining([expect.objectContaining({ detail: "Allowlisted chat" })]),
      }),
    ]));
    expect(fetchSpy).not.toHaveBeenCalled();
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
