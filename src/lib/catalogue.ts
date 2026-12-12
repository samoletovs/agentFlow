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
    return blueprint as AgentBlueprint;
  });
}

const bundled = import.meta.glob<unknown>(["../blueprints/*.json", "!../blueprints/manifest.json"], {
  eager: true,
  import: "default",
});

export const BLUEPRINTS = buildCatalogue(
  manifest,
  Object.fromEntries(Object.entries(bundled).map(([path, blueprint]) => [path.slice(path.lastIndexOf("/") + 1), blueprint])),
);
