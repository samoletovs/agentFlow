import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../src/lib/agent-blueprint.v1.schema.json";

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateSchema = ajv.compile(schema);

const root = fileURLToPath(new URL("../", import.meta.url));
const runner = join(root, "node_modules", "tsx", "dist", "cli.mjs");
const validator = join(root, "scripts", "validate-blueprints.ts");
const fixture = {
  version: "1.0",
  project: "sampleAgent",
  agent: "Sample agent",
  summary: "Synthetic validation fixture.",
  nodes: [
    { id: "input", kind: "channel", label: "Input" },
    { id: "handler", kind: "compute", label: "Handler" },
  ],
  flows: [{ id: "message", label: "Message", steps: [{ from: "input", to: "handler" }] }],
};

describe("blueprint schema", () => {
  function validFixture(): Record<string, unknown> {
    return structuredClone(fixture);
  }

  it("accepts supported optional fields", () => {
    const data = validFixture();
    data.tags = ["sample"];
    data.stack = ["typescript"];
    data.telemetry = { appInsights: true, tracerName: "sample-agent" };
    (data.nodes as Record<string, unknown>[])[0] = {
      id: "input",
      kind: "channel",
      label: "Input",
      detail: "Receives requests",
      resource: "public-resource",
      private: false,
      url: "https://example.invalid/input",
    };
    (data.flows as Record<string, unknown>[])[0] = {
      id: "message",
      label: "Message",
      trigger: "User message",
      private: false,
      steps: [{ from: "input", to: "handler", label: "Request" }],
    };

    expect(validateSchema(data)).toBe(true);
  });

  it("accepts public projections without flows when all flows are private", () => {
    const data = validFixture();
    data.flows = [];
    expect(validateSchema(data)).toBe(true);
  });

  it.each(["version", "project", "agent", "summary", "nodes", "flows"] as const)(
    "rejects a missing required top-level field: %s",
    (field) => {
      const data = validFixture();
      delete data[field];
      expect(validateSchema(data)).toBe(false);
    },
  );

  it.each([
    ["version", "2.0"],
    ["project", "Invalid Project"],
    ["agent", 42],
    ["summary", "s".repeat(281)],
    ["tags", "sample"],
    ["tags", [42]],
    ["stack", [42]],
    ["telemetry", "enabled"],
    ["nodes", "input"],
    ["nodes", []],
    ["flows", "message"],
  ])("rejects invalid top-level field %s", (field, value) => {
    const data = validFixture();
    data[field] = value;
    expect(validateSchema(data)).toBe(false);
  });

  it.each([
    { appInsights: "yes" },
    { tracerName: 42 },
  ])("rejects invalid telemetry field types", (telemetry) => {
    const data = validFixture();
    data.telemetry = telemetry;
    expect(validateSchema(data)).toBe(false);
  });

  it("rejects unknown top-level and telemetry properties", () => {
    const data = validFixture();
    data.unknown = true;
    data.telemetry = { unknown: true };
    expect(validateSchema(data)).toBe(false);
  });

  it.each([
    ["missing id", { kind: "channel", label: "Input" }],
    ["missing kind", { id: "input", label: "Input" }],
    ["missing label", { id: "input", kind: "channel" }],
    ["invalid id", { id: "Invalid-ID", kind: "channel", label: "Input" }],
    ["invalid kind", { id: "input", kind: "unknown", label: "Input" }],
    ["invalid label", { id: "input", kind: "channel", label: 42 }],
    ["long label", { id: "input", kind: "channel", label: "l".repeat(61) }],
    ["invalid detail", { id: "input", kind: "channel", label: "Input", detail: 42 }],
    ["long detail", { id: "input", kind: "channel", label: "Input", detail: "d".repeat(201) }],
    ["invalid resource", { id: "input", kind: "channel", label: "Input", resource: 42 }],
    ["invalid private flag", { id: "input", kind: "channel", label: "Input", private: "yes" }],
    ["invalid URL", { id: "input", kind: "channel", label: "Input", url: "not a URI" }],
    ["extra property", { id: "input", kind: "channel", label: "Input", extra: true }],
  ])("rejects a node with %s", (_description, node) => {
    const data = validFixture();
    (data.nodes as unknown[])[0] = node;
    expect(validateSchema(data)).toBe(false);
  });

  it.each([
    ["missing id", { label: "Message", steps: [{ from: "input", to: "handler" }] }],
    ["missing label", { id: "message", steps: [{ from: "input", to: "handler" }] }],
    ["missing steps", { id: "message", label: "Message" }],
    ["invalid id", { id: "Invalid-ID", label: "Message", steps: [{ from: "input", to: "handler" }] }],
    ["invalid label", { id: "message", label: 42, steps: [{ from: "input", to: "handler" }] }],
    ["long label", { id: "message", label: "l".repeat(81), steps: [{ from: "input", to: "handler" }] }],
    ["invalid trigger", { id: "message", label: "Message", trigger: 42, steps: [{ from: "input", to: "handler" }] }],
    ["invalid private flag", { id: "message", label: "Message", private: "yes", steps: [{ from: "input", to: "handler" }] }],
    ["invalid steps", { id: "message", label: "Message", steps: "input" }],
    ["empty steps", { id: "message", label: "Message", steps: [] }],
    ["extra property", { id: "message", label: "Message", steps: [{ from: "input", to: "handler" }], extra: true }],
  ])("rejects a flow with %s", (_description, flow) => {
    const data = validFixture();
    (data.flows as unknown[])[0] = flow;
    expect(validateSchema(data)).toBe(false);
  });

  it.each([
    ["missing from", { to: "handler" }],
    ["missing to", { from: "input" }],
    ["invalid from", { from: 42, to: "handler" }],
    ["invalid to", { from: "input", to: 42 }],
    ["invalid label", { from: "input", to: "handler", label: 42 }],
    ["long label", { from: "input", to: "handler", label: "l".repeat(61) }],
    ["extra property", { from: "input", to: "handler", extra: true }],
  ])("rejects a flow step with %s", (_description, step) => {
    const data = validFixture();
    (data.flows as { steps: unknown[] }[])[0].steps[0] = step;
    expect(validateSchema(data)).toBe(false);
  });
});

function validate(cwd: string, ...args: string[]) {
  return validateWith({}, cwd, ...args);
}

function validateWith(env: Record<string, string>, cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [runner, validator, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, REQUIRE_BLUEPRINT_SOURCES: "", ...env },
    timeout: 10_000,
  });
  if (result.error) throw result.error;
  return result;
}

describe("blueprint validation gate", { timeout: 15_000 }, () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "agentflow-blueprint-test-"));
    mkdirSync(join(directory, "src", "lib"), { recursive: true });
    mkdirSync(join(directory, "src", "blueprints"));
    copyFileSync(
      join(root, "src", "lib", "agent-blueprint.v1.schema.json"),
      join(directory, "src", "lib", "agent-blueprint.v1.schema.json"),
    );
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function writeFixture(data: typeof fixture, file = "sample.json") {
    writeFileSync(join(directory, "src", "blueprints", file), JSON.stringify(data));
  }

  function writeManifest(blueprints: unknown[]) {
    writeFileSync(join(directory, "src", "blueprints", "manifest.json"), JSON.stringify({ blueprints }));
  }

  function writeAudit(projects: unknown, local = false) {
    mkdirSync(join(directory, "scripts"), { recursive: true });
    writeFileSync(join(directory, "scripts", `blueprint-source-audit${local ? ".local" : ""}.json`), JSON.stringify({ projects }));
  }

  function report() {
    return JSON.parse(readFileSync(join(directory, "public", "source-audit.json"), "utf8")) as {
      generatedAt: string;
      revision: string | null;
      configurationError: boolean;
      complete: boolean;
      projects: { file: string; project: string; status: string; mapping: string | null; verifiedChecks: number; mappedChecks: number; blueprintHash: string | null }[];
    };
  }

  const sampleEntry = {
    file: "sample.json",
    project: "sampleAgent",
    source: { repository: "example/sample-agent", path: "agent" },
  };

  it("validates every shipped blueprint against the manifest", () => {
    const result = validate(root);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/[1-9]\d* blueprint\(s\) validated/);
    expect(result.stdout).toMatch(/manifest\.json lists all [1-9]\d* blueprint\(s\)/);
  });

  it.each([
    ["private node fields", {
      ...fixture,
      nodes: [{ id: "input", kind: "channel", label: "Private label", private: true }, fixture.nodes[1]],
    }],
    ["an unknown private node field", {
      ...fixture,
      nodes: [{ id: "input", kind: "channel", label: "Restricted component", private: true, description: "PRIVATE_SENTINEL" }, fixture.nodes[1]],
    }],
    ["an unknown public node field", {
      ...fixture,
      nodes: [{ id: "input", kind: "channel", label: "Input", description: "PRIVATE_SENTINEL" }, fixture.nodes[1]],
    }],
    ["private flows", {
      ...fixture,
      flows: [{ ...fixture.flows[0], private: true }],
    }],
    ["an unknown public flow field", {
      ...fixture,
      flows: [{ ...fixture.flows[0], description: "PRIVATE_SENTINEL" }],
    }],
    ["an unknown public flow-step field", {
      ...fixture,
      flows: [{ ...fixture.flows[0], steps: [{ from: "input", to: "handler", description: "PRIVATE_SENTINEL" }] }],
    }],
  ])("rejects %s in the public catalogue", (_description, data) => {
    writeFixture(data as typeof fixture);
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/private nodes must use|private flows or unknown flow fields|public blueprints must use|schema/);
  });

  it("reports projects without a source configuration as unverifiable", () => {
    writeFixture(fixture);
    const result = validate(directory);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("(sampleAgent): source audit unverifiable (no local source root configured)");
    expect(result.stdout).toContain("scripts/blueprint-source-audit.local.json");
    expect(result.stdout).not.toContain("source audit verified");
    expect(report().projects).toEqual([{
      file: "sample.json", project: "sampleAgent", status: "unverifiable",
      mapping: null, verifiedChecks: 0, mappedChecks: 0,
      blueprintHash: createHash("sha256").update(JSON.stringify(fixture)).digest("hex"),
    }]);
    expect(Date.parse(report().generatedAt)).not.toBeNaN();
    expect(report().configurationError).toBe(false);
    expect(report().complete).toBe(true);
  });

  it.each([[], ["--source-audit-only"]])("requires mappings for public but not private manifest entries in required mode (%s)", (...args) => {
    writeFixture(fixture);
    writeFixture({ ...fixture, project: "privateAgent" }, "private.json");
    writeManifest([sampleEntry, { file: "private.json", project: "privateAgent", source: { repository: "private" } }]);

    const optional = validateWith({ REQUIRE_BLUEPRINT_SOURCES: "" }, directory, ...args);
    expect(optional.status, optional.stderr).toBe(0);

    const required = validateWith({ REQUIRE_BLUEPRINT_SOURCES: "1" }, directory, ...args);
    expect(required.status).toBe(1);
    expect(required.stderr).toContain("sample.json (sampleAgent): public source has no source audit mapping");
    expect(report().projects).toEqual(expect.arrayContaining([
      expect.objectContaining({ file: "sample.json", status: "failed", mapping: null }),
      expect.objectContaining({ file: "private.json", status: "unverifiable", mapping: null }),
    ]));

    writeManifest([{ file: "private.json", project: "privateAgent", source: { repository: "private" } }]);
    rmSync(join(directory, "src", "blueprints", "sample.json"));
    const privateOnly = validateWith({ REQUIRE_BLUEPRINT_SOURCES: "1" }, directory, ...args);
    expect(privateOnly.status, privateOnly.stderr).toBe(0);
    expect(report().projects[0]).toMatchObject({ file: "private.json", status: "unverifiable" });
  });

  it.each([[], ["--source-audit-only"]])("requires a valid manifest in required mode (%s)", (...args) => {
    writeFixture(fixture);
    const missing = validateWith({ REQUIRE_BLUEPRINT_SOURCES: "1" }, directory, ...args);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("src/blueprints/manifest.json");
    writeFileSync(join(directory, "src", "blueprints", "manifest.json"), "invalid");
    expect(validateWith({ REQUIRE_BLUEPRINT_SOURCES: "1" }, directory, ...args).status).toBe(1);
  });

  it("reports configuration errors instead of presenting them as ordinary missing mappings", () => {
    writeFixture(fixture);
    writeAudit({ sampleAgent: {} });
    writeAudit({ sampleAgent: {} }, true);
    expect(validate(directory).status).toBe(1);
    expect(report().configurationError).toBe(true);
    expect(report().complete).toBe(false);
  });

  it("only links to a revision when the shared mapping matches its committed contents", () => {
    writeFixture(fixture);
    writeAudit({});
    writeFileSync(join(directory, "scripts", "blueprint-source-audit.json"), JSON.stringify({ projects: {} }, null, 2) + "\n");
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
    };
    git("init");
    git("add", "scripts/blueprint-source-audit.json");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "mapping");
    expect(validate(directory).status).toBe(0);
    expect(report().revision).toMatch(/^[a-f0-9]{40,64}$/);
    const mappingPath = join(directory, "scripts", "blueprint-source-audit.json");
    writeFileSync(mappingPath, readFileSync(mappingPath, "utf8").replace(/\n/g, "\r\n"));
    expect(validate(directory).status).toBe(0);
    expect(report().revision).toMatch(/^[a-f0-9]{40,64}$/);
    writeAudit({ changed: {} });
    expect(validate(directory).status).toBe(1);
    expect(report().revision).toBeNull();
  });

  it("runs source audits alone and fails when mapped metadata drifts", () => {
    writeFixture(fixture);
    writeManifest([{ ...sampleEntry, project: "different" }]);
    rmSync(join(directory, "src", "lib", "agent-blueprint.v1.schema.json"));
    mkdirSync(join(directory, "source"));
    writeFileSync(join(directory, "source", "manifest.json"), JSON.stringify({ name: "sampleAgent" }));
    writeAudit({ sampleAgent: { root: "source", checks: [
      { field: "/project", source: "manifest.json", sourceField: "/name" },
    ] } }, true);

    let result = validate(directory, "--source-audit-only");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("source audit verified 1 mapped field(s)");
    expect(result.stdout).not.toContain("blueprint(s) validated");

    writeFileSync(join(directory, "source", "manifest.json"), JSON.stringify({ name: "renamed" }));
    result = validate(directory, "--source-audit-only");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("sample.json /project: does not match source");
  });

  it.each([
    ["--unknown"],
    ["--source-audit-only", "--unknown"],
    ["--source-audit-only", "--source-audit-only"],
  ])("rejects unsupported arguments: %s %s", (...args) => {
    const result = validate(directory, ...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage:");
    expect(result.stdout).not.toContain("source audit");
  });

  it.each([
    ["invalid JSON", "{", "cannot read blueprint as JSON"],
    ["null", "null", "invalid blueprint shape"],
    ["missing project", JSON.stringify({ ...fixture, project: undefined }), "invalid blueprint shape"],
    ["empty project", JSON.stringify({ ...fixture, project: " " }), "invalid blueprint shape"],
    ["missing nodes", JSON.stringify({ ...fixture, nodes: undefined }), "invalid blueprint shape"],
    ["invalid flow steps", JSON.stringify({ ...fixture, flows: [{ ...fixture.flows[0], steps: null }] }), "invalid blueprint shape"],
  ])("rejects %s in source-only mode", (_name, content, message) => {
    writeFileSync(join(directory, "src", "blueprints", "sample.json"), content);
    rmSync(join(directory, "src", "lib", "agent-blueprint.v1.schema.json"));
    mkdirSync(join(directory, "source"));
    writeFileSync(join(directory, "source", "manifest.json"), JSON.stringify({ name: "sampleAgent" }));
    writeAudit({ sampleAgent: { root: "source", checks: [
      { field: "/project", source: "manifest.json", sourceField: "/name" },
    ] } });

    const result = validate(directory, "--source-audit-only");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`sample.json: ${message}`);
    expect(result.stderr).not.toContain("    at ");
    expect(result.stdout).not.toContain("sample.json");
  });

  it("fails for invalid unmapped blueprints while auditing other valid files", () => {
    writeFixture(fixture);
    writeFileSync(join(directory, "src", "blueprints", "invalid.json"), "null");
    const result = validate(directory, "--source-audit-only");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("invalid.json: invalid blueprint shape");
    expect(result.stdout).not.toContain("invalid.json");
    expect(result.stdout).toContain("sample.json (sampleAgent): source audit unverifiable");
  });

  it.each([
    { mode: "full validation", args: [] as string[], message: "/nodes must NOT have fewer than 1 items" },
    { mode: "source-only mode", args: ["--source-audit-only"], message: "invalid.json: invalid blueprint shape" },
  ])("does not let invalid project identities make valid source audits ambiguous in $mode", ({ args, message }) => {
    writeFixture(fixture);
    writeFileSync(join(directory, "src", "blueprints", "invalid.json"), JSON.stringify({ ...fixture, nodes: [] }));
    mkdirSync(join(directory, "source"));
    writeFileSync(join(directory, "source", "manifest.json"), JSON.stringify({ name: "sampleAgent" }));
    writeAudit({ sampleAgent: { root: "source", checks: [
      { field: "/project", source: "manifest.json", sourceField: "/name" },
    ] } });

    const result = validate(directory, ...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(result.stderr).not.toContain("ambiguous");
    expect(result.stdout).not.toContain("invalid.json");
    expect(result.stdout).toContain("sample.json (sampleAgent): source audit verified 1 mapped field(s)");
  });

  it("verifies mapped project identity, resource metadata, and source paths", () => {
    const data = {
      ...fixture,
      nodes: [{ ...fixture.nodes[0], resource: "queue" }, { ...fixture.nodes[1], label: "handler.ts" }],
    };
    writeFixture(data);
    writeManifest([sampleEntry]);
    mkdirSync(join(directory, "source"));
    writeFileSync(join(directory, "source", "manifest.json"), JSON.stringify({ name: "sampleAgent", resource: "queue" }));
    writeFileSync(join(directory, "source", "handler.ts"), "");
    writeAudit({ sampleAgent: { root: "source", checks: [
      { field: "/project", source: "manifest.json", sourceField: "/name" },
      { field: "/nodes/0/resource", source: "manifest.json", sourceField: "/resource" },
      { field: "/nodes/1/label", path: "handler.ts" },
    ] } });

    let result = validate(directory);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("source audit verified 3 mapped field(s)");
    expect(report().projects[0]).toMatchObject({
      status: "verified", mapping: "shared", verifiedChecks: 3, mappedChecks: 3,
    });

    writeFileSync(join(directory, "source", "manifest.json"), JSON.stringify({ name: "renamed", resource: "new-queue" }));
    rmSync(join(directory, "source", "handler.ts"));
    result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("sample.json /project: does not match source");
    expect(result.stderr).toContain("sample.json /nodes/0/resource: does not match source");
    expect(result.stderr).toContain("field '/resource'");
    expect(result.stderr).toContain("sample.json /nodes/1/label: expected source");
    expect(result.stderr).toContain("handler.ts");
    expect(report().projects[0]).toMatchObject({
      status: "failed", mapping: "shared", verifiedChecks: 0, mappedChecks: 3,
    });
  });

  it("fails for a missing configured source root instead of treating it as unavailable", () => {
    writeFixture(fixture);
    writeAudit({ sampleAgent: { root: "missing-source", checks: [
      { field: "/project", source: "manifest.json", sourceField: "/name" },
    ] } });
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("source root 'missing-source' is missing");
    expect(result.stdout).not.toContain("source audit verified");
  });

  it("reports a dangling source-root symlink as an audit failure", ({ skip }) => {
    writeFixture(fixture);
    try {
      symlinkSync(join(directory, "missing"), join(directory, "source"), "dir");
    } catch (error) {
      if (["EPERM", "EACCES", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) skip();
      throw error;
    }
    writeAudit({ sampleAgent: { root: "source", checks: [
      { field: "/project", source: "manifest.json", sourceField: "/name" },
    ] } });
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("sample.json (sampleAgent): source root 'source' is missing or inaccessible (ENOENT)");
    expect(result.stderr).not.toContain("    at ");
    expect(result.stdout).not.toContain("source audit verified");
  });

  it("rejects incomplete or unknown audit mappings", () => {
    writeFixture(fixture);
    writeAudit({ sampleAgent: { root: ".", checks: [{ field: "/nodes/0/label", path: "input" }] }, unknown: {} });
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("needs a root, checks, and a /project metadata check");
    expect(result.stderr).toContain("project 'unknown' has no matching blueprint");
    expect(report().configurationError).toBe(true);
    expect(report().complete).toBe(true);
  });

  it("verifies a known project while rejecting an unknown project mapping", () => {
    writeFixture(fixture);
    mkdirSync(join(directory, "source"));
    writeFileSync(join(directory, "source", "manifest.json"), JSON.stringify({ name: "sampleAgent" }));
    const mapping = { root: "source", checks: [
      { field: "/project", source: "manifest.json", sourceField: "/name" },
    ] };
    writeAudit({ sampleAgent: mapping, unknown: mapping });
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("sample.json (sampleAgent): source audit verified 1 mapped field(s)");
    expect(result.stderr).toContain("project 'unknown' has no matching blueprint");
    expect(result.stderr).not.toContain("project 'sampleAgent' has no matching blueprint");
  });

  it.each([[], ["--source-audit-only"]])("rejects ambiguous project mappings instead of verifying either blueprint (%s)", (...args) => {
    writeFixture(fixture);
    writeFixture(fixture, "duplicate.json");
    writeManifest([sampleEntry, { ...sampleEntry, file: "duplicate.json" }]);
    mkdirSync(join(directory, "source"));
    writeFileSync(join(directory, "source", "manifest.json"), JSON.stringify({ name: "sampleAgent" }));
    writeAudit({ sampleAgent: { root: "source", checks: [
      { field: "/project", source: "manifest.json", sourceField: "/name" },
    ] } });
    const result = validate(directory, ...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("project 'sampleAgent'");
    expect(result.stderr).toContain("duplicate.json");
    expect(result.stderr).toContain("sample.json");
    expect(result.stdout).not.toContain("source audit verified");
    expect(report().configurationError).toBe(true);
  });

  it.each([
    { field: "/project", source: "manifest.json" },
    { field: "/project", source: "manifest.json", sourceField: 42 },
    { field: "/project", source: "manifest.json", sourceField: "/name", extra: true },
  ])("rejects malformed required project metadata checks during mapping validation", (check) => {
    writeFixture(fixture);
    writeAudit({ sampleAgent: { root: "missing-source", checks: [check] } });
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("needs a root, checks, and a /project metadata check");
    expect(result.stderr).not.toContain("source root 'missing-source'");
  });

  it("rejects mapped paths outside the source root", () => {
    writeFixture(fixture);
    mkdirSync(join(directory, "source"));
    writeAudit({ sampleAgent: { root: "source", checks: [
      { field: "/project", source: "../manifest.json", sourceField: "/name" },
    ] } });
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("sample.json /project has invalid source path '../manifest.json'");
  });

  it("rejects symlinks to sources outside the source root", ({ skip }) => {
    writeFixture(fixture);
    mkdirSync(join(directory, "source"));
    writeFileSync(join(directory, "manifest.json"), JSON.stringify({ name: "sampleAgent" }));
    try {
      symlinkSync(join(directory, "manifest.json"), join(directory, "source", "manifest.json"));
    } catch (error) {
      if (["EPERM", "EACCES", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) skip();
      throw error;
    }
    writeAudit({ sampleAgent: { root: "source", checks: [
      { field: "/project", source: "manifest.json", sourceField: "/name" },
    ] } });
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("sample.json /project: expected source");
    expect(result.stderr).toContain("resolves outside the source root");
  });

  it("combines local and shared audit configurations without overriding shared checks", () => {
    writeFixture(fixture);
    writeFixture({ ...fixture, project: "otherAgent" }, "other.json");
    mkdirSync(join(directory, "source"));
    writeFileSync(join(directory, "source", "manifest.json"), JSON.stringify({ name: "sampleAgent" }));
    writeFileSync(join(directory, "source", "other.json"), JSON.stringify({ name: "otherAgent" }));
    writeAudit({ sampleAgent: { root: "source", checks: [
      { field: "/project", source: "manifest.json", sourceField: "/name" },
    ] } });
    writeAudit({ otherAgent: { root: "source", checks: [
      { field: "/project", source: "other.json", sourceField: "/name" },
    ] } }, true);
    let result = validate(directory);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("sample.json (sampleAgent): source audit verified 1 mapped field(s)");
    expect(result.stdout).toContain("other.json (otherAgent): source audit verified 1 mapped field(s)");
    expect(report().projects).toEqual(expect.arrayContaining([
      expect.objectContaining({ project: "sampleAgent", mapping: "shared", status: "verified", verifiedChecks: 1 }),
      expect.objectContaining({ project: "otherAgent", mapping: "local", status: "verified", verifiedChecks: 1 }),
    ]));
    expect(JSON.stringify(report())).not.toContain("source/manifest.json");
    writeAudit({ sampleAgent: { root: "missing", checks: [] } }, true);
    result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("project 'sampleAgent' is already configured");
  });

  it("does not print source content when metadata is not JSON", () => {
    writeFixture(fixture);
    mkdirSync(join(directory, "source"));
    writeFileSync(join(directory, "source", "manifest.json"), "sensitive-source-content");
    writeAudit({ sampleAgent: { root: "source", checks: [
      { field: "/project", source: "manifest.json", sourceField: "/name" },
    ] } });
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cannot read source metadata");
    expect(result.stderr).not.toContain("sensitive-source-content");
  });

  it("verifies YAML metadata without printing invalid source content", () => {
    writeFixture(fixture);
    mkdirSync(join(directory, "source"));
    writeFileSync(join(directory, "source", "project.yaml"), "name: sampleAgent\npurpose: Example\n");
    writeAudit({ sampleAgent: { root: "source", checks: [
      { field: "/project", source: "project.yaml", sourceField: "/name" },
    ] } });
    let result = validate(directory);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("sample.json (sampleAgent): source audit verified 1 mapped field(s)");

    writeFileSync(join(directory, "source", "project.yaml"), "name: [sensitive-source-content\n");
    result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cannot read source metadata");
    expect(result.stderr).toContain("as YAML");
    expect(result.stderr).not.toContain("sensitive-source-content");
  });

  describe("pinned sources", { timeout: 30_000 }, () => {
    const checks = [{ field: "/project", source: "project.yaml", sourceField: "/name" }];
    const required = { REQUIRE_BLUEPRINT_SOURCES: "1" };

    beforeEach(() => {
      writeManifest([sampleEntry]);
    });

    function git(cwd: string, ...args: string[]) {
      const result = spawnSync("git", [
        "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args,
      ], { cwd, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    }

    function commitSource(content: string) {
      const source = join(directory, ".sources", "sample");
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, "project.yaml"), content);
      if (!existsSync(join(source, ".git"))) git(source, "init", "-q");
      git(source, "add", ".");
      git(source, "commit", "-q", "-m", "source");
      return git(source, "rev-parse", "HEAD");
    }

    it("reports an unfetched pinned source as unverifiable unless sources are required", () => {
      writeFixture(fixture);
      writeAudit({ sampleAgent: { root: ".sources/sample", revision: "a".repeat(40), checks } });

      let result = validateWith({ REQUIRE_BLUEPRINT_SOURCES: "" }, directory);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("sample.json (sampleAgent): source audit unverifiable (pinned source not fetched into '.sources/sample')");
      expect(result.stdout).toContain("npm run fetch-sources");
      expect(result.stdout).not.toContain("source audit verified");
      expect(report().projects[0]).toMatchObject({ status: "unverifiable", mapping: "shared", verifiedChecks: 0, mappedChecks: 1 });

      result = validateWith(required, directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("sample.json (sampleAgent): source root '.sources/sample' is missing or inaccessible (ENOENT)");
      expect(result.stderr).toContain("npm run fetch-sources");
      expect(report().projects[0]).toMatchObject({ status: "failed", mapping: "shared", verifiedChecks: 0, mappedChecks: 1 });
    });

    it("verifies a source at its pinned revision and fails when the checkout or its metadata drifts", () => {
      writeFixture(fixture);
      const pinned = commitSource("name: sampleAgent\n");
      writeAudit({ sampleAgent: { root: ".sources/sample", revision: pinned, checks } });
      let result = validateWith(required, directory);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("sample.json (sampleAgent): source audit verified 1 mapped field(s)");
      expect(report().projects[0]).toMatchObject({ status: "verified", verifiedChecks: 1, mappedChecks: 1 });

      writeFileSync(join(directory, ".sources", "sample", "project.yaml"), "name: edited\n");
      result = validateWith(required, directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("source root '.sources/sample' has local changes");

      const renamed = commitSource("name: renamed\n");
      result = validateWith(required, directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`source root '.sources/sample' is not checked out at pinned revision ${pinned}`);
      expect(result.stdout).not.toContain("source audit verified");

      writeAudit({ sampleAgent: { root: ".sources/sample", revision: renamed, checks } });
      result = validateWith(required, directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("sample.json /project: does not match source");
      expect(report().projects[0]).toMatchObject({ status: "failed", verifiedChecks: 0, mappedChecks: 1 });
    });

    it("does not trust the enclosing repository as a pinned checkout", () => {
      writeFixture(fixture);
      git(directory, "init", "-q");
      mkdirSync(join(directory, ".sources", "sample"), { recursive: true });
      writeFileSync(join(directory, ".sources", "sample", "project.yaml"), "name: sampleAgent\n");
      git(directory, "add", ".");
      git(directory, "commit", "-q", "-m", "enclosing");
      writeAudit({ sampleAgent: { root: ".sources/sample", revision: git(directory, "rev-parse", "HEAD"), checks } });
      const result = validateWith(required, directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("is not checked out at pinned revision");
    });

    it.each([
      ["an abbreviated revision", { root: ".sources/sample", revision: "abc1234" }],
      ["an uppercase revision", { root: ".sources/sample", revision: "A".repeat(40) }],
      ["a root outside .sources", { root: "source", revision: "a".repeat(40) }],
      ["a root that leaves .sources", { root: ".sources/..", revision: "a".repeat(40) }],
      ["a nested root", { root: ".sources/sample/agent", revision: "a".repeat(40) }],
    ])("rejects a pinned mapping with %s", (_name, pin) => {
      writeFixture(fixture);
      mkdirSync(join(directory, "source"));
      writeFileSync(join(directory, "source", "project.yaml"), "name: sampleAgent\n");
      writeAudit({ sampleAgent: { ...pin, checks } });
      const result = validateWith({ REQUIRE_BLUEPRINT_SOURCES: "" }, directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("a pinned revision must be a full lowercase commit SHA with a root of .sources/<name>");
      expect(result.stdout).not.toContain("source audit verified");
    });
  });

  it("accepts a schema-valid blueprint with resolvable flow steps", () => {
    writeFixture(fixture);
    const result = validate(directory);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("src/blueprints/manifest.json not found");
  });

  it("accepts blueprints that match the manifest, including a private source", () => {
    writeFixture(fixture);
    writeFixture({ ...fixture, project: "privateAgent" }, "private.json");
    writeManifest([sampleEntry, { file: "private.json", project: "privateAgent", source: { repository: "private" } }]);
    const result = validate(directory);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("manifest.json lists all 2 blueprint(s)");
    expect(result.stdout).not.toContain("manifest.json  (");
  });

  it("rejects a manifest entry whose blueprint file is missing", () => {
    writeFixture(fixture);
    writeManifest([sampleEntry, { file: "gone.json", project: "goneAgent", source: { repository: "private" } }]);
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("manifest.json lists gone.json, but src/blueprints/gone.json does not exist");
  });

  it("rejects a blueprint file that the manifest does not list", () => {
    writeFixture(fixture);
    writeFixture({ ...fixture, project: "otherAgent" }, "other.json");
    writeManifest([sampleEntry]);
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("other.json is not listed in src/blueprints/manifest.json");
    expect(result.stderr).toContain('"project": "otherAgent"');
  });

  it("rejects a blueprint whose project does not match its manifest entry", () => {
    writeFixture({ ...fixture, project: "renamedAgent" });
    writeManifest([sampleEntry]);
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("sample.json: project 'renamedAgent' does not match manifest project 'sampleAgent'");
  });

  it.each([
    ["a duplicate entry", [sampleEntry, sampleEntry], "lists sample.json more than once"],
    ["an entry without a project", [{ file: "sample.json", source: sampleEntry.source }], "needs string 'file' and 'project'"],
    ["a private source with a path", [{ ...sampleEntry, source: { repository: "private", path: "agent" } }], "a private source must be exactly"],
    ["a public source without a path", [{ ...sampleEntry, source: { repository: "example/sample-agent" } }], "source must be"],
    ["a malformed repository", [{ ...sampleEntry, source: { repository: "sample-agent", path: "agent" } }], "source must be"],
  ])("rejects a manifest with %s", (_description, entries, message) => {
    writeFixture(fixture);
    writeManifest(entries);
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });

  it("rejects an unsupported schema version", () => {
    writeFixture({ ...fixture, version: "2.0" });
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("/version");
  });

  it.each(["from", "to"] as const)("rejects a flow whose %s node does not exist", (endpoint) => {
    const data = structuredClone(fixture);
    data.flows[0].steps[0][endpoint] = "missing";
    writeFixture(data);
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`step.${endpoint}='missing' has no matching node`);
  });

  it("rejects an empty blueprint directory instead of passing an empty check", () => {
    const result = validate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("No blueprint files found.");
  });
});
