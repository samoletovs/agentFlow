import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentBlueprint, BlueprintFlow, BlueprintNode } from "./blueprint";
import {
  loadPrivateBlueprints,
  mergePrivateBlueprints,
  PrivateBlueprintUnavailableError,
} from "./privateBlueprints";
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

const syntheticBlueprints = [{
  project: "sampleAgent",
  nodes: [{
    id: "sealed",
    kind: "data",
    label: "Synthetic private node",
    detail: "Synthetic private detail",
    private: true,
  }],
  flows: [{
    id: "restricted",
    label: "Synthetic private flow",
    private: true,
    steps: [{ from: "source", to: "sealed", label: "Synthetic handoff" }],
  }],
}];

const runtimeEnvironment = {
  PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: " other@example.invalid , VIEWER@example.invalid ",
  PRIVATE_BLUEPRINT_DATA_JSON: JSON.stringify(syntheticBlueprints),
} as NodeJS.ProcessEnv;

function principalHeader(overrides: Record<string, unknown> = {}) {
  return Buffer.from(JSON.stringify({
    identityProvider: "aad",
    userId: "test-principal-id",
    userDetails: "Viewer@example.invalid",
    userRoles: ["anonymous", "authenticated"],
    ...overrides,
  })).toString("base64");
}

function withPrincipal(header?: string) {
  return new Headers(header === undefined ? {} : { "x-ms-client-principal": header });
}

describe("private blueprint endpoint authorization and runtime source", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("requires a SWA principal with an Entra identity and authenticated role", () => {
    expect(privateBlueprintResponse(withPrincipal(), runtimeEnvironment).status).toBe(401);
    expect(privateBlueprintResponse(
      withPrincipal(principalHeader({ identityProvider: "github" })),
      runtimeEnvironment,
    ).status).toBe(401);
    expect(privateBlueprintResponse(
      withPrincipal(principalHeader({ userRoles: ["anonymous"] })),
      runtimeEnvironment,
    ).status).toBe(401);
    expect(privateBlueprintResponse(
      withPrincipal(principalHeader({ userId: "" })),
      runtimeEnvironment,
    ).status).toBe(401);
  });

  it("rejects malformed principal headers", () => {
    for (const header of ["", "not-base64!", Buffer.from("not JSON").toString("base64")]) {
      expect(privateBlueprintResponse(withPrincipal(header), runtimeEnvironment).status).toBe(401);
    }
  });

  it("returns 403 for a valid Entra principal that is not allowlisted", () => {
    const response = privateBlueprintResponse(
      withPrincipal(principalHeader({ userDetails: "stranger@example.invalid" })),
      runtimeEnvironment,
    );
    expect(response.status).toBe(403);
    expect(response.jsonBody).toEqual({ error: "Access denied." });
  });

  it.each([
    ["missing", { PRIVATE_BLUEPRINT_DATA_JSON: JSON.stringify(syntheticBlueprints) }],
    ["empty", {
      PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: " , ",
      PRIVATE_BLUEPRINT_DATA_JSON: JSON.stringify(syntheticBlueprints),
    }],
  ])("fails closed when the server allowlist is %s", (_description, environment) => {
    expect(privateBlueprintResponse(
      withPrincipal(principalHeader()),
      environment,
    ).status).toBe(403);
  });

  it.each([
    ["missing", { PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: "viewer@example.invalid" }],
    ["malformed", {
      PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: "viewer@example.invalid",
      PRIVATE_BLUEPRINT_DATA_JSON: "{",
    }],
    ["oversized", {
      PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: "viewer@example.invalid",
      PRIVATE_BLUEPRINT_DATA_JSON: "x".repeat(65_537),
    }],
    ["invalid shape", {
      PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST: "viewer@example.invalid",
      PRIVATE_BLUEPRINT_DATA_JSON: JSON.stringify([{ project: "sampleAgent", nodes: [], flows: [{}] }]),
    }],
  ])("returns 503 when the protected runtime source is %s", (_description, environment) => {
    const response = privateBlueprintResponse(withPrincipal(principalHeader()), environment);
    expect(response.status).toBe(503);
    expect(response.jsonBody).toEqual({ error: "Private blueprint data is unavailable." });
  });

  it("serves validated runtime data only to an allowlisted Entra principal", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network access is not allowed."));
    const response = privateBlueprintResponse(withPrincipal(principalHeader()), runtimeEnvironment);
    expect(response.status).toBe(200);
    expect(response.headers).toMatchObject({
      "Cache-Control": "private, no-store",
      Vary: "x-ms-client-principal",
    });
    expect(response.jsonBody).toEqual({ blueprints: syntheticBlueprints });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps the production endpoint behind the SWA authenticated role", () => {
    const config = JSON.parse(
      readFileSync(new URL("../../staticwebapp.config.json", import.meta.url), "utf8"),
    ) as { routes: { route: string; allowedRoles?: string[] }[] };
    expect(config.routes.find((route) => route.route === "/api/private-blueprints")?.allowedRoles)
      .toEqual(["authenticated"]);
  });
});

describe("private blueprint client merge", () => {
  it("merges authorized private nodes and flows without mutating public data", () => {
    const privateNode: BlueprintNode = {
      id: "sealed",
      kind: "data",
      label: "Synthetic private node",
      detail: "Synthetic private detail",
      private: true,
    };
    const privateFlow: BlueprintFlow = {
      id: "restricted",
      label: "Synthetic private flow",
      private: true,
      steps: [{ from: "source", to: "sealed", label: "Synthetic handoff" }],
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

  it.each([401, 403])("does not fetch private data when the API returns %i", async (status) => {
    const fetcher = vi.fn(async () => new Response(null, { status }));
    await expect(loadPrivateBlueprints(undefined, fetcher)).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledWith("/api/private-blueprints", expect.objectContaining({
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    }));
  });

  it("reports an unavailable protected source without treating the user as unauthorized", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 503 }));
    await expect(loadPrivateBlueprints(undefined, fetcher)).rejects.toBeInstanceOf(
      PrivateBlueprintUnavailableError,
    );
  });
});
