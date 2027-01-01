/// <reference types="node" />
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import manifest from "../blueprints/manifest.json";
import { DispatchApplication } from "../components/DispatchApplication";
import { BLUEPRINTS, buildCatalogue } from "./catalogue";

const root = fileURLToPath(new URL("../../", import.meta.url));
const architecture = {
  version: "1.0",
  project: "fieldAgent",
  agent: "Field agent",
  summary: "Routes field reports to the right team.",
  nodes: [
    { id: "reports", kind: "channel", label: "Report inbox" },
    { id: "router", kind: "agent", label: "Report router" },
    { id: "directory", kind: "data", label: "Team directory" },
    { id: "pager", kind: "tool", label: "Team pager" },
  ],
  flows: [
    { id: "route", label: "Route a field report", steps: [
      { from: "reports", to: "router", label: "new report" },
      { from: "router", to: "directory", label: "look up owner" },
    ] },
    { id: "escalate", label: "Escalate an urgent report", steps: [{ from: "router", to: "pager", label: "page the owner" }] },
  ],
};

describe("app catalogue", { timeout: 30_000 }, () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "agentflow-catalogue-test-"));
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it("renders a blueprint created with --blueprint without registering it in App.tsx", () => {
    const blueprints = join(directory, "src", "blueprints");
    mkdirSync(join(directory, "src", "lib"), { recursive: true });
    mkdirSync(blueprints);
    copyFileSync(
      join(root, "src", "lib", "agent-blueprint.v1.schema.json"),
      join(directory, "src", "lib", "agent-blueprint.v1.schema.json"),
    );
    writeFileSync(join(blueprints, "manifest.json"), '{\n  "blueprints": []\n}\n');
    writeFileSync(join(directory, "architecture.json"), JSON.stringify(architecture));

    const result = spawnSync(process.execPath, [
      join(root, "node_modules", "tsx", "dist", "cli.mjs"),
      join(root, "scripts", "create-blueprint.ts"),
      "--blueprint", "architecture.json", "--source-repo", "example/field-agent", "--source-path", ".",
    ], { cwd: directory, encoding: "utf8", timeout: 20_000, env: { ...process.env, REQUIRE_BLUEPRINT_SOURCES: "" } });
    if (result.error) throw result.error;
    expect(result.status, result.stderr).toBe(0);

    const files = readdirSync(blueprints).filter((file) => file !== "manifest.json");
    const catalogue = buildCatalogue(
      JSON.parse(readFileSync(join(blueprints, "manifest.json"), "utf8")),
      Object.fromEntries(files.map((file) => [file, JSON.parse(readFileSync(join(blueprints, file), "utf8"))])),
    );
    expect(catalogue.map((blueprint) => blueprint.project)).toEqual(["fieldAgent"]);

    const html = renderToStaticMarkup(<DispatchApplication blueprints={catalogue} nodeKinds={[]} />);
    expect(html).toContain('data-testid="dispatch-stage"');
    expect(html).toContain("Route a field report");
    expect(html).toContain("Escalate an urgent report");
  });

  it("loads every manifest entry into the app catalogue in manifest order", () => {
    expect(BLUEPRINTS.map((blueprint) => blueprint.project)).toEqual(manifest.blueprints.map((entry) => entry.project));
  });

  it.each([
    ["a listed file without a blueprint", {}, "lists missing.json, but no such blueprint was bundled"],
    ["a blueprint for another project", { "missing.json": { ...architecture } }, "missing.json has project 'fieldAgent', not 'missing'"],
  ])("refuses %s", (_description, modules, message) => {
    expect(() => buildCatalogue({ blueprints: [{ file: "missing.json", project: "missing" }] }, modules)).toThrow(message);
  });

  it("rejects private blueprint fields from the browser catalogue", () => {
    const privateNode = { ...architecture, nodes: [
      ...architecture.nodes,
      { id: "sealed", kind: "data", label: "Private label", private: true },
    ] };
    expect(() => buildCatalogue(
      { blueprints: [{ file: "sealed.json", project: "fieldAgent" }] },
      { "sealed.json": privateNode },
    )).toThrow("contains private node data");

    const privateFlow = { ...architecture, flows: [
      ...architecture.flows,
      { id: "sealed", label: "Private flow", private: true, steps: [{ from: "reports", to: "router" }] },
    ] };
    expect(() => buildCatalogue(
      { blueprints: [{ file: "sealed.json", project: "fieldAgent" }] },
      { "sealed.json": privateFlow },
    )).toThrow("contains private flow data");
  });

  it.each([
    ["a private node with an unknown field", {
      ...architecture,
      nodes: [{ id: "sealed", kind: "data", label: "Restricted component", private: true, description: "PRIVATE_SENTINEL" }],
    }],
    ["a public node with an unknown field", {
      ...architecture,
      nodes: [{ id: "source", kind: "trigger", label: "Source", description: "PRIVATE_SENTINEL" }],
    }],
    ["a public flow with an unknown field", {
      ...architecture,
      flows: [{ id: "route", label: "Route", description: "PRIVATE_SENTINEL", steps: [{ from: "reports", to: "router" }] }],
    }],
    ["a flow step with an unknown field", {
      ...architecture,
      flows: [{ id: "route", label: "Route", steps: [{ from: "reports", to: "router", description: "PRIVATE_SENTINEL" }] }],
    }],
  ])("rejects %s", (_description, blueprint) => {
    expect(() => buildCatalogue(
      { blueprints: [{ file: "invalid.json", project: "fieldAgent" }] },
      { "invalid.json": blueprint },
    )).toThrow(/fields outside|private node data|private flow data/);
  });
});
