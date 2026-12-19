import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const options = {
  blueprint: { type: "string" },
  project: { type: "string" },
  agent: { type: "string" },
  summary: { type: "string" },
  "from-id": { type: "string" },
  "from-kind": { type: "string" },
  "from-label": { type: "string" },
  "to-id": { type: "string" },
  "to-kind": { type: "string" },
  "to-label": { type: "string" },
  "flow-id": { type: "string" },
  "flow-label": { type: "string" },
  "from-private": { type: "boolean" },
  "to-private": { type: "boolean" },
  "flow-private": { type: "boolean" },
  "source-repo": { type: "string" },
  "source-path": { type: "string" },
  "source-private": { type: "boolean" },
  help: { type: "boolean" },
} as const;

const usage = `Usage: npm run create-blueprint -- --project NAME --agent NAME --summary TEXT \\
  --from-id ID --from-kind KIND --from-label LABEL --to-id ID --to-kind KIND --to-label LABEL \\
  --flow-id ID --flow-label LABEL [--from-private] [--to-private] [--flow-private] \\
  (--source-repo OWNER/REPO --source-path PATH | --source-private)
   or: npm run create-blueprint -- --blueprint FILE \\
  (--source-repo OWNER/REPO --source-path PATH | --source-private)

The first form writes a two-node starter. The second takes a complete blueprint
document (all nodes and flows) from FILE; it cannot be combined with the starter
flags. Either way the whole document is checked against
src/lib/agent-blueprint.v1.schema.json and its flow steps against its nodes
before anything is written.

Project names must match ^[a-z][a-zA-Z]+$. Node and flow IDs use lowercase letters,
digits, and underscores. Kinds: channel, trigger, compute, tool, data, secret,
agent, job, repo, pwa. Mark nodes or flows that touch personal data as private.
Private node fields and flows are stored for the authorized API; their public
blueprint uses a restricted placeholder.

The blueprint is listed in src/blueprints/manifest.json, from which the app
catalogue loads it. For a public repository give --source-repo and --source-path
("." for the root). For a private one give only --source-private, which records
no repository name or path.`;

const schemaPath = join("src", "lib", "agent-blueprint.v1.schema.json");
const starterKeys = [
  "project", "agent", "summary", "from-id", "from-kind", "from-label",
  "to-id", "to-kind", "to-label", "flow-id", "flow-label",
] as const;
const starterFlags = [...starterKeys, "from-private", "to-private", "flow-private"] as const;

type Source = { repository: string; path?: string };
type ManifestEntry = { file: string; project: string; source: Source };
type Blueprint = {
  project: string;
  nodes: { id: string; private?: boolean }[];
  flows: { id: string; private?: boolean; steps: { from: string; to: string }[] }[];
};

function readSource(values: { "source-repo"?: string; "source-path"?: string; "source-private"?: boolean }): Source {
  const repository = values["source-repo"]?.trim();
  const path = values["source-path"]?.trim();
  if (values["source-private"]) {
    if (repository || path) {
      throw new Error("Use --source-private on its own; do not record a private repository's name or path.");
    }
    return { repository: "private" };
  }
  if (!repository || !path) {
    throw new Error(`Give --source-repo and --source-path, or --source-private.\n${usage}`);
  }
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repository)) {
    throw new Error("Invalid --source-repo; expected OWNER/REPO.");
  }
  return { repository, path };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => actual.includes(key));
}

// The manifest is rewritten from its entries, so anything this cannot represent
// would be lost. Refuse instead, before any file is written.
function readManifestEntries(text: string, manifestPath: string): ManifestEntry[] {
  const unsupported = (detail: string) =>
    new Error(`${manifestPath} ${detail}; the generator would not preserve it. Fix it or add the entry by hand.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${manifestPath} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  if (!isPlainObject(parsed) || !hasOnlyKeys(parsed, ["blueprints"]) || !Array.isArray(parsed.blueprints)) {
    throw unsupported('must be an object with only a "blueprints" array');
  }
  return parsed.blueprints.map((entry, index) => {
    if (
      !isPlainObject(entry) ||
      !hasOnlyKeys(entry, ["file", "project", "source"]) ||
      typeof entry.file !== "string" ||
      typeof entry.project !== "string" ||
      !isPlainObject(entry.source) ||
      !Object.values(entry.source).every((item) => typeof item === "string")
    ) {
      throw unsupported(`blueprints[${index}] is not exactly {file, project, source}`);
    }
    return entry as ManifestEntry;
  });
}

// Keeps the manifest's one-entry-per-block layout, so a new entry is a small diff.
function formatManifest(entries: ManifestEntry[], eol: string): string {
  const source = (value: Source) =>
    `{ ${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${JSON.stringify(item)}`).join(", ")} }`;
  const blocks = entries.map((entry) => [
    "    {",
    `      "file": ${JSON.stringify(entry.file)},`,
    `      "project": ${JSON.stringify(entry.project)},`,
    `      "source": ${source(entry.source)}`,
    "    }",
  ].join(eol));
  return ["{", '  "blueprints": [', blocks.join(`,${eol}`), "  ]", "}", ""].join(eol);
}

function readBlueprintDocument(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = isPlainObject(error) && typeof error.code === "string" ? error.code : String(error);
    throw new Error(`--blueprint: cannot read ${path} (${code}).`, { cause: error });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`--blueprint: ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

// The whole document is checked before anything is written, so a rejected
// blueprint never reaches src/blueprints or the manifest.
function checkBlueprint(document: unknown, name: string): Blueprint {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const validate = ajv.compile(JSON.parse(readFileSync(schemaPath, "utf8")));
  if (!validate(document)) {
    const details = (validate.errors ?? []).map((error) => `   ${error.instancePath || "/"} ${error.message}`);
    throw new Error([`${name} does not match ${schemaPath}:`, ...details].join("\n"));
  }
  const blueprint = document as Blueprint;
  const problems: string[] = [];
  const duplicates = (ids: string[]) => [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  for (const id of duplicates(blueprint.nodes.map((node) => node.id))) problems.push(`node id '${id}' is used more than once`);
  for (const id of duplicates(blueprint.flows.map((flow) => flow.id))) problems.push(`flow id '${id}' is used more than once`);
  const nodeIds = new Set(blueprint.nodes.map((node) => node.id));
  for (const flow of blueprint.flows) {
    for (const step of flow.steps) {
      if (!nodeIds.has(step.from)) problems.push(`flow=${flow.id}: step.from='${step.from}' has no matching node`);
      if (!nodeIds.has(step.to)) problems.push(`flow=${flow.id}: step.to='${step.to}' has no matching node`);
    }
  }
  if (problems.length > 0) {
    throw new Error([`${name} is inconsistent:`, ...problems.map((problem) => `   ${problem}`)].join("\n"));
  }
  return blueprint;
}

function starterBlueprint(values: Record<string, string | boolean | undefined>): unknown {
  for (const key of starterKeys) {
    const value = values[key];
    if (typeof value !== "string" || !value.trim()) throw new Error(`Missing or empty --${key}.\n${usage}`);
  }
  if (!/^[a-z][a-zA-Z]+$/.test(values.project as string)) {
    throw new Error("Invalid project name; expected ^[a-z][a-zA-Z]+$.");
  }
  if (values["from-id"] === values["to-id"]) {
    throw new Error("The two node IDs must be different.");
  }
  return {
    version: "1.0",
    project: values.project,
    agent: values.agent,
    summary: values.summary,
    nodes: [
      { id: values["from-id"], kind: values["from-kind"], label: values["from-label"], ...(values["from-private"] && { private: true }) },
      { id: values["to-id"], kind: values["to-kind"], label: values["to-label"], ...(values["to-private"] && { private: true }) },
    ],
    flows: [{
      id: values["flow-id"],
      label: values["flow-label"],
      ...(values["flow-private"] && { private: true }),
      steps: [{ from: values["from-id"], to: values["to-id"] }],
    }],
  };
}

try {
  const { values } = parseArgs({ options });
  if (values.help) {
    console.log(usage);
  } else if (values.blueprint !== undefined) {
    const combined = starterFlags.find((key) => values[key] !== undefined);
    if (combined) {
      throw new Error(`--blueprint cannot be combined with --${combined}; the document defines the whole blueprint.`);
    }
    if (!values.blueprint.trim()) throw new Error(`Missing or empty --blueprint.\n${usage}`);
    const source = readSource(values);
    const document = readBlueprintDocument(values.blueprint);
    create(checkBlueprint(document, values.blueprint), document, source);
  } else {
    const document = starterBlueprint(values);
    const source = readSource(values);
    create(checkBlueprint(document, "The starter blueprint"), document, source);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

function create(blueprint: Blueprint, document: unknown, source: Source) {
  const project = blueprint.project;
  const file = `${project}.json`;
  const destination = join("src", "blueprints", file);
  const manifestPath = join("src", "blueprints", "manifest.json");
  const privateDataPath = join("api", "src", "data", "private-blueprints.json");
  const originalManifest = existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : undefined;
  const originalPrivateData = existsSync(privateDataPath) ? readFileSync(privateDataPath, "utf8") : undefined;
  const sourceDocument = document as Record<string, unknown>;
  const sourceNodes = sourceDocument.nodes as Record<string, unknown>[];
  const sourceFlows = sourceDocument.flows as Record<string, unknown>[];
  const privateNodes = sourceNodes.filter((node) => node.private === true);
  const privateFlows = sourceFlows.filter((flow) => flow.private === true);
  const publicDocument = {
    ...sourceDocument,
    nodes: sourceNodes.map((node) => node.private === true
      ? { id: node.id, kind: node.kind, label: "Restricted component", private: true }
      : node),
    flows: sourceFlows.filter((flow) => flow.private !== true),
  };
  let nextPrivateData: string | undefined;
  if (privateNodes.length > 0 || privateFlows.length > 0) {
    let existingPrivateData: Record<string, unknown>[];
    try {
      const parsed: unknown = originalPrivateData === undefined ? [] : JSON.parse(originalPrivateData);
      if (!Array.isArray(parsed) || !parsed.every((entry) =>
        isPlainObject(entry) && typeof entry.project === "string" &&
        Array.isArray(entry.nodes) && Array.isArray(entry.flows))) {
        throw new Error("expected an array of private blueprint data.");
      }
      existingPrivateData = parsed;
    } catch (error) {
      throw new Error(`${privateDataPath} cannot be read: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
    if (existingPrivateData.some((entry) => entry.project === project)) {
      throw new Error(`${privateDataPath} already contains ${project}; update that private entry by hand.`);
    }
    existingPrivateData.push({ project, nodes: privateNodes, flows: privateFlows });
    nextPrivateData = `${JSON.stringify(existingPrivateData, null, 2)}\n`;
  }
  let nextManifest: string | undefined;
  if (originalManifest !== undefined) {
    const entries = readManifestEntries(originalManifest, manifestPath);
    if (entries.some((entry) => entry.file === file)) {
      throw new Error(`${manifestPath} already lists ${file}. Remove the stale entry or pick another project name.`);
    }
    const eol = originalManifest.includes("\r\n") ? "\r\n" : "\n";
    nextManifest = formatManifest([...entries, { file, project, source }], eol);
  }

  writeFileSync(destination, `${JSON.stringify(publicDocument, null, 2)}\n`, { flag: "wx" });
  try {
    if (nextManifest !== undefined) writeFileSync(manifestPath, nextManifest);
    if (nextPrivateData !== undefined) {
      mkdirSync(join("api", "src", "data"), { recursive: true });
      writeFileSync(privateDataPath, nextPrivateData);
    }
    const runner = fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url));
    const validator = fileURLToPath(new URL("./validate-blueprints.ts", import.meta.url));
    const result = spawnSync(process.execPath, [runner, validator], { stdio: "inherit" });
    if (result.error || result.status !== 0) {
      throw new Error(`Validation failed.${result.error ? ` ${result.error.message}` : ""}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const problems: string[] = [];
    if (originalManifest !== undefined) {
      try {
        writeFileSync(manifestPath, originalManifest);
      } catch (restoreError) {
        problems.push(`could not restore ${manifestPath}: ${String(restoreError)}`);
      }
      if (nextPrivateData !== undefined) {
        try {
          if (originalPrivateData === undefined) rmSync(privateDataPath, { force: true });
          else writeFileSync(privateDataPath, originalPrivateData);
        } catch (restoreError) {
          problems.push(`could not restore ${privateDataPath}: ${String(restoreError)}`);
        }
      }
    }
    try {
      rmSync(destination, { force: true });
    } catch (removeError) {
      problems.push(`could not remove ${destination}: ${String(removeError)}`);
    }
    const undone = originalManifest === undefined ? `Removed ${destination}.` : `Removed ${destination} and restored ${manifestPath}.`;
    throw new Error(
      problems.length > 0 ? `${message} Rollback incomplete: ${problems.join("; ")}.` : `${message} ${undone}`,
      { cause: error },
    );
  }
  console.log(originalManifest === undefined
    ? `Created ${destination}. Add it to ${manifestPath} so the app catalogue loads it.`
    : `Created ${destination} and listed it in ${manifestPath}. The app catalogue loads it from the manifest.`);
}
