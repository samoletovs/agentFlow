// Validate every blueprint under src/blueprints/ against the schema and the
// checked-in manifest (src/blueprints/manifest.json).
// Exits non-zero on failure; CI runs this before building.

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { auditSources } from "./source-audit.js";

interface BlueprintShape {
  project: string;
  nodes: { id: string }[];
  flows: { id: string; steps: { from: string; to: string }[] }[];
}

const schemaPath = "src/lib/agent-blueprint.v1.schema.json";
const blueprintsDir = "src/blueprints";
const manifestFile = "manifest.json";
const manifestPath = `${blueprintsDir}/${manifestFile}`;
const repositoryPattern = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--source-audit-only")) {
  console.error("Usage: validate-blueprints.ts [--source-audit-only]");
  process.exit(1);
}
const sourceAuditOnly = args.length === 1;
const requireSources = /^(1|true)$/i.test(process.env.REQUIRE_BLUEPRINT_SOURCES ?? "");
const publicFiles = new Set<string>();

const validate = sourceAuditOnly ? undefined : (() => {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const schema = JSON.parse(readFileSync(schemaPath, "utf-8"));
  return ajv.compile(schema);
})();

const files = readdirSync(blueprintsDir).filter((f: string) => f.endsWith(".json") && f !== manifestFile);

if (files.length === 0) {
  console.error("No blueprint files found.");
  process.exit(1);
}

let ok = true;
// Manifest checks cover every parsed file; source audits use only validated blueprints.
const manifestProjects = new Map<string, unknown>();
const validBlueprints = new Map<string, unknown>();
for (const file of files) {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(join(blueprintsDir, file), "utf-8"));
  } catch {
    ok = false;
    console.error(`❌ ${file}: cannot read blueprint as JSON.`);
    continue;
  }
  manifestProjects.set(file, isRecord(data) ? data.project : undefined);
  for (const issue of publicProjectionIssues(data)) {
    ok = false;
    console.error(`❌ ${file}: ${issue}`);
  }
  if (sourceAuditOnly) {
    if (!hasAuditShape(data)) {
      ok = false;
      console.error(`❌ ${file}: invalid blueprint shape for source audit; run full validation for schema errors.`);
      continue;
    }
    validBlueprints.set(file, data);
    continue;
  }
  if (!validate?.(data)) {
    ok = false;
    console.error(`❌ ${file}`);
    for (const err of validate?.errors ?? []) {
      console.error(`   ${err.instancePath || "/"} ${err.message}`);
    }
    continue;
  }

  validBlueprints.set(file, data);
  const blueprint = data as BlueprintShape;
  // Referential integrity: every flow.step.from/to must resolve to a node.id.
  const nodeIds = new Set(blueprint.nodes.map((n) => n.id));
  for (const flow of blueprint.flows) {
    for (const step of flow.steps) {
      if (!nodeIds.has(step.from)) {
        ok = false;
        console.error(`❌ ${file} flow=${flow.id}: step.from='${step.from}' has no matching node`);
      }
      if (!nodeIds.has(step.to)) {
        ok = false;
        console.error(`❌ ${file} flow=${flow.id}: step.to='${step.to}' has no matching node`);
      }
    }
  }

  console.log(`✅ ${file}  (${blueprint.nodes.length} nodes, ${blueprint.flows.length} flows)`);
}

if ((!sourceAuditOnly || requireSources) && !checkManifest(files, manifestProjects)) {
  ok = false;
}

const auditFiles = [...validBlueprints.keys()];
const auditProjects = new Map(auditFiles.map((file) => [file, (validBlueprints.get(file) as BlueprintShape).project]));
const audit = auditSources(auditFiles, auditProjects, validBlueprints, {
  requireSources,
  publicFiles,
});
let revision: string | null = null;
try {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const committedMapping = execFileSync("git", ["show", "HEAD:scripts/blueprint-source-audit.json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  // Windows checkouts may convert line endings, which does not change the mapping.
  const normalize = (text: string) => text.replace(/\r\n/g, "\n");
  if (/^[a-f0-9]{40,64}$/.test(head) && normalize(committedMapping) === normalize(readFileSync("scripts/blueprint-source-audit.json", "utf8"))) revision = head;
} catch {
  // Source archives need not contain a Git checkout.
}
mkdirSync("public", { recursive: true });
writeFileSync("public/source-audit.json", JSON.stringify({
  generatedAt: new Date().toISOString(),
  revision,
  configurationError: audit.configurationError,
  complete: audit.complete,
  projects: audit.entries.map((entry) => ({
    ...entry,
    blueprintHash: validBlueprints.has(entry.file)
      ? createHash("sha256").update(JSON.stringify(validBlueprints.get(entry.file))).digest("hex")
      : null,
  })),
}, null, 2) + "\n");
if (!audit.ok) {
  ok = false;
}

if (!ok) {
  process.exit(1);
}
if (!sourceAuditOnly) console.log(`\n${files.length} blueprint(s) validated.`);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasAuditShape(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.version === "string" && typeof value.project === "string" && value.project.trim() !== "" &&
    typeof value.agent === "string" && typeof value.summary === "string" &&
    Array.isArray(value.nodes) && value.nodes.length > 0 &&
    value.nodes.every((node: unknown) => isRecord(node) &&
      typeof node.id === "string" && typeof node.kind === "string" && typeof node.label === "string") &&
    Array.isArray(value.flows) && value.flows.length > 0 &&
    value.flows.every((flow: unknown) => isRecord(flow) &&
      typeof flow.id === "string" && typeof flow.label === "string" &&
      Array.isArray(flow.steps) && flow.steps.length > 0 &&
      flow.steps.every((step: unknown) => isRecord(step) &&
        typeof step.from === "string" && typeof step.to === "string"));
}

function publicProjectionIssues(value: unknown): string[] {
  if (!isRecord(value)) return [];
  const issues: string[] = [];
  if (!hasOnlyKnownKeys(value, ["version", "project", "agent", "summary", "tags", "stack", "telemetry", "nodes", "flows"])) {
    issues.push("public blueprints must use only fields defined by the schema.");
  }
  if (isRecord(value.telemetry) && !hasOnlyKnownKeys(value.telemetry, ["appInsights", "tracerName"])) {
    issues.push("public telemetry must use only fields defined by the schema.");
  }
  if (Array.isArray(value.nodes)) {
    for (const node of value.nodes) {
      if (!isRecord(node)) continue;
      const allowedKeys = node.private === true
        ? ["id", "kind", "label", "private"]
        : ["id", "kind", "label", "detail", "resource", "private", "url"];
      if (!hasOnlyKnownKeys(node, allowedKeys) ||
        (node.private !== undefined && typeof node.private !== "boolean") ||
        (node.private === true && node.label !== "Restricted component")) {
        issues.push("private nodes must use the Restricted component placeholder and omit detail, resource, and URL fields.");
      }
    }
  }
  if (Array.isArray(value.flows)) {
    for (const flow of value.flows) {
      if (!isRecord(flow)) continue;
      if (!hasOnlyKnownKeys(flow, ["id", "label", "trigger", "private", "steps"]) ||
        flow.private === true ||
        (flow.private !== undefined && typeof flow.private !== "boolean")) {
        issues.push("private flows or unknown flow fields must be stored in api/src/data/private-blueprints.json, not in public blueprint files.");
      }
      if (Array.isArray(flow.steps) && flow.steps.some((step) =>
        isRecord(step) && !hasOnlyKnownKeys(step, ["from", "to", "label"]))) {
        issues.push("public flow steps must use only fields defined by the schema.");
      }
    }
  }
  return issues;
}

function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function hasOnlyKnownKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

// Every blueprint file must be listed once, every listed file must exist, and
// each blueprint's project must match its entry. A public source records
// "owner/repo" and a path; a private source records only "private".
function checkManifest(blueprintFiles: string[], blueprintProjects: Map<string, unknown>): boolean {
  if (!existsSync(manifestPath)) {
    if (requireSources) {
      console.error(`❌ ${manifestPath} is required when REQUIRE_BLUEPRINT_SOURCES is enabled.`);
      return false;
    }
    console.warn(`⚠️  ${manifestPath} not found; skipped manifest coverage checks.`);
    return true;
  }

  const errors: string[] = [];
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));
  } catch (error) {
    errors.push(`${manifestFile} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const entries: unknown[] | undefined =
    isRecord(manifest) && Array.isArray(manifest.blueprints) ? manifest.blueprints : undefined;
  if (errors.length === 0 && !entries) {
    errors.push(`${manifestFile} must be an object with a "blueprints" array.`);
  }

  const listed = new Map<string, string>();
  for (const [index, entry] of (entries ?? []).entries()) {
    const where = `${manifestFile} blueprints[${index}]`;
    if (
      !isRecord(entry) ||
      !hasExactKeys(entry, ["file", "project", "source"]) ||
      typeof entry.file !== "string" ||
      typeof entry.project !== "string"
    ) {
      errors.push(`${where} needs string 'file' and 'project' fields and a 'source' object, and nothing else.`);
      continue;
    }
    const source = entry.source;
    if (isRecord(source) && typeof source.repository === "string" && source.repository !== "private") {
      publicFiles.add(entry.file);
    }
    if (isRecord(source) && source.repository === "private") {
      if (!hasExactKeys(source, ["repository"])) {
        errors.push(
          `${where} (${entry.file}): a private source must be exactly {"repository": "private"}; do not record its repository name or path.`,
        );
      }
    } else if (
      !isRecord(source) ||
      !hasExactKeys(source, ["repository", "path"]) ||
      typeof source.repository !== "string" ||
      !repositoryPattern.test(source.repository) ||
      typeof source.path !== "string" ||
      source.path.trim() === ""
    ) {
      errors.push(
        `${where} (${entry.file}): source must be {"repository": "<owner>/<repo>", "path": "<path>"} for a public repository, or {"repository": "private"}.`,
      );
    }
    if (listed.has(entry.file)) {
      errors.push(`${where} lists ${entry.file} more than once; keep one entry per blueprint.`);
      continue;
    }
    listed.set(entry.file, entry.project);
  }

  if (entries) {
    for (const [file, project] of listed) {
      if (!blueprintFiles.includes(file)) {
        errors.push(
          `${manifestFile} lists ${file}, but ${blueprintsDir}/${file} does not exist. Restore the blueprint or remove its manifest entry.`,
        );
      } else if (blueprintProjects.get(file) !== project) {
        errors.push(
          `${file}: project '${String(blueprintProjects.get(file))}' does not match manifest project '${project}'. Update the blueprint's "project" field or its manifest entry.`,
        );
      }
    }
    for (const file of blueprintFiles) {
      if (!listed.has(file)) {
        const project = blueprintProjects.get(file);
        errors.push(
          `${file} is not listed in ${manifestPath}. Add {"file": "${file}", "project": "${typeof project === "string" ? project : "<project>"}", "source": {"repository": "<owner>/<repo>", "path": "<path>"}} to its "blueprints" array; use {"repository": "private"} as the source of a private repository.`,
        );
      }
    }
  }

  for (const error of errors) {
    console.error(`❌ ${error}`);
  }
  if (errors.length === 0) {
    console.log(`✅ ${manifestFile} lists all ${blueprintFiles.length} blueprint(s) with matching projects.`);
  }
  return errors.length === 0;
}
