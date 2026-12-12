import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const runner = join(root, "node_modules", "tsx", "dist", "cli.mjs");
const fetcher = join(root, "scripts", "fetch-sources.ts");
const validator = join(root, "scripts", "validate-blueprints.ts");
const checks = [
  { field: "/project", source: "project.yaml", sourceField: "/name" },
  { field: "/nodes/1/label", path: "agent/main.py" },
];
const blueprint = {
  version: "1.0",
  project: "sampleAgent",
  agent: "Sample agent",
  summary: "Synthetic fetch fixture.",
  nodes: [
    { id: "input", kind: "channel", label: "Input" },
    { id: "handler", kind: "compute", label: "agent/main.py" },
  ],
  flows: [{ id: "message", label: "Message", steps: [{ from: "input", to: "handler" }] }],
};

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args,
  ], { cwd, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

describe("shared source-audit configuration", () => {
  it("pins each mapping to a public manifest source without naming repositories", () => {
    const config = JSON.parse(readFileSync(join(root, "scripts", "blueprint-source-audit.json"), "utf8")) as {
      projects: Record<string, { root: string; revision: string; checks: { field: string }[] }>;
    };
    const manifest = JSON.parse(readFileSync(join(root, "src", "blueprints", "manifest.json"), "utf8")) as {
      blueprints: { project: string; source: { repository: string } }[];
    };
    const sources = new Map(manifest.blueprints.map((entry) => [entry.project, entry.source.repository]));
    expect(Object.keys(config.projects).length).toBeGreaterThan(0);
    for (const [project, entry] of Object.entries(config.projects)) {
      expect(entry.root).toBe(`.sources/${project}`);
      expect(entry.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(entry.checks.map((check) => check.field)).toContain("/project");
      expect(sources.get(project)).toMatch(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/);
      expect(JSON.stringify(config)).not.toContain(sources.get(project));
    }
  });
});

describe("fetch-sources", { timeout: 60_000 }, () => {
  let directory: string;
  let remote: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "agentflow-fetch-test-"));
    remote = join(directory, "remote");
    mkdirSync(join(directory, "src", "blueprints"), { recursive: true });
    mkdirSync(join(directory, "scripts"));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function writeConfig(projects: unknown) {
    writeFileSync(join(directory, "scripts", "blueprint-source-audit.json"), JSON.stringify({ projects }));
  }

  function writeManifest(source: unknown) {
    writeFileSync(join(directory, "src", "blueprints", "manifest.json"), JSON.stringify({ blueprints: [
      { file: "sample.json", project: "sampleAgent", source },
    ] }));
  }

  function publish(files: Record<string, string>) {
    const repository = join(remote, "example", "sample.git");
    if (!existsSync(repository)) {
      mkdirSync(repository, { recursive: true });
      git(repository, "init", "-q");
      git(repository, "config", "uploadpack.allowFilter", "true");
      git(repository, "config", "uploadpack.allowAnySHA1InWant", "true");
    }
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(repository, file)), { recursive: true });
      writeFileSync(join(repository, file), content);
    }
    git(repository, "add", ".");
    git(repository, "commit", "-q", "-m", "publish");
    return git(repository, "rev-parse", "HEAD");
  }

  function run(script: string, ...args: string[]) {
    const result = spawnSync(process.execPath, [runner, script, ...args], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, BLUEPRINT_SOURCES_REMOTE: pathToFileURL(remote).href, REQUIRE_BLUEPRINT_SOURCES: "1" },
      timeout: 50_000,
    });
    if (result.error) throw result.error;
    return result;
  }

  it("checks out only the mapped files at the pinned revision so validation can verify them", () => {
    const pinned = publish({ "project.yaml": "name: sampleAgent\n", "agent/main.py": "", "private/notes.txt": "unmapped" });
    publish({ "project.yaml": "name: renamed\n" });
    writeManifest({ repository: "example/sample", path: "." });
    writeConfig({ sampleAgent: { root: ".sources/sampleAgent", revision: pinned, checks } });
    mkdirSync(join(directory, ".sources", "sampleAgent", "stale"), { recursive: true });

    let result = run(fetcher);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`sampleAgent: fetched pinned source at ${pinned}`);
    const checkout = join(directory, ".sources", "sampleAgent");
    expect(git(checkout, "rev-parse", "HEAD")).toBe(pinned);
    expect(readFileSync(join(checkout, "project.yaml"), "utf8")).toBe("name: sampleAgent\n");
    expect(existsSync(join(checkout, "agent", "main.py"))).toBe(true);
    expect(existsSync(join(checkout, "private"))).toBe(false);
    expect(existsSync(join(checkout, "stale"))).toBe(false);

    writeFileSync(join(directory, "src", "blueprints", "sample.json"), JSON.stringify(blueprint));
    result = run(validator, "--source-audit-only");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("sample.json (sampleAgent): source audit verified 2 mapped field(s)");
  });

  it("fails and removes the checkout when the pinned revision cannot be fetched", () => {
    publish({ "project.yaml": "name: sampleAgent\n" });
    writeManifest({ repository: "example/sample", path: "." });
    writeConfig({ sampleAgent: { root: ".sources/sampleAgent", revision: "f".repeat(40), checks } });
    mkdirSync(join(directory, ".sources", "sampleAgent", "stale"), { recursive: true });

    const result = run(fetcher);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`sampleAgent: cannot fetch pinned revision ${"f".repeat(40)}`);
    expect(existsSync(join(directory, ".sources", "sampleAgent"))).toBe(false);
  });

  it.each([
    ["a private manifest source", { repository: "private" }, ".sources/sampleAgent", "'sampleAgent' has no public repository"],
    ["a project missing from the manifest", undefined, ".sources/sampleAgent", "'sampleAgent' has no public repository"],
    ["a root outside .sources", { repository: "example/sample", path: "." }, "source", "a pinned revision must be a full lowercase commit SHA"],
  ])("refuses %s without fetching anything", (_name, source, sourceRoot, message) => {
    if (source) writeManifest(source);
    else writeFileSync(join(directory, "src", "blueprints", "manifest.json"), JSON.stringify({ blueprints: [] }));
    writeConfig({ sampleAgent: { root: sourceRoot, revision: "a".repeat(40), checks } });

    const result = run(fetcher);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(existsSync(join(directory, ".sources"))).toBe(false);
    expect(existsSync(join(directory, sourceRoot))).toBe(false);
  });

  it("ignores unpinned local mappings", () => {
    writeManifest({ repository: "private" });
    writeConfig({});
    writeFileSync(join(directory, "scripts", "blueprint-source-audit.local.json"), JSON.stringify({ projects: {
      sampleAgent: { root: "../sampleAgent", checks },
    } }));
    const result = run(fetcher);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("No pinned sources configured");
    expect(existsSync(join(directory, ".sources"))).toBe(false);
  });
});
