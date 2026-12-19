import type { AgentBlueprint } from "./blueprint";
import manifest from "../blueprints/manifest.json";

interface CatalogueManifest {
  blueprints: readonly { file: string; project: string }[];
}

// Orders the catalogue by src/blueprints/manifest.json, so a blueprint is
// registered by listing it there (npm run create-blueprint does this).
export function buildCatalogue(listing: CatalogueManifest, blueprints: Record<string, unknown>): AgentBlueprint[] {
  return listing.blueprints.map(({ file, project }) => {
    const blueprint = blueprints[file];
    if (typeof blueprint !== "object" || blueprint === null) {
      throw new Error(`manifest.json lists ${file}, but no such blueprint was bundled.`);
    }
    const actual = (blueprint as { project?: unknown }).project;
    if (actual !== project) {
      throw new Error(`${file} has project '${String(actual)}', not '${project}' as manifest.json says.`);
    }
    if (!isRecord(blueprint) ||
      !hasOnlyKeys(blueprint, ["version", "project", "agent", "summary", "tags", "stack", "telemetry", "nodes", "flows"])) {
      throw new Error(`${file} contains fields outside the public blueprint schema.`);
    }
    const candidate = blueprint as unknown as AgentBlueprint;
    for (const node of candidate.nodes) {
      const privateNode = node.private === true;
      const allowedKeys = privateNode
        ? ["id", "kind", "label", "private"]
        : ["id", "kind", "label", "detail", "resource", "private", "url"];
      if (!isRecord(node) || !hasOnlyKeys(node, allowedKeys) ||
        (node.private !== undefined && typeof node.private !== "boolean") ||
        (privateNode && node.label !== "Restricted component")) {
        throw new Error(`${file} contains private node data; keep it in the authorized API response.`);
      }
    }
    for (const flow of candidate.flows) {
      if (!isRecord(flow) ||
        !hasOnlyKeys(flow, ["id", "label", "trigger", "private", "steps"]) ||
        flow.private === true ||
        (flow.private !== undefined && typeof flow.private !== "boolean")) {
        throw new Error(`${file} contains private flow data; keep it in the authorized API response.`);
      }
      if (!Array.isArray(flow.steps) || flow.steps.some((step) =>
        !isRecord(step) || !hasOnlyKeys(step, ["from", "to", "label"]))) {
        throw new Error(`${file} contains fields outside the public flow-step schema.`);
      }
    }
    if (candidate.telemetry !== undefined &&
      (!isRecord(candidate.telemetry) || !hasOnlyKeys(candidate.telemetry, ["appInsights", "tracerName"]))) {
      throw new Error(`${file} contains fields outside the public telemetry schema.`);
    }
    return candidate;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

const bundled = import.meta.glob<unknown>(["../blueprints/*.json", "!../blueprints/manifest.json"], {
  eager: true,
  import: "default",
});

export const BLUEPRINTS = buildCatalogue(
  manifest,
  Object.fromEntries(Object.entries(bundled).map(([path, blueprint]) => [path.slice(path.lastIndexOf("/") + 1), blueprint])),
);
