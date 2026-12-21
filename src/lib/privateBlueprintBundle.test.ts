/// <reference types="node" />
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const publicBlueprintDirectory = join(root, "src", "blueprints");

describe("production browser bundle privacy", { timeout: 120_000 }, () => {
  it("does not include private blueprint labels or details in emitted assets", () => {
    for (const file of readdirSync(publicBlueprintDirectory).filter((name) => name.endsWith(".json") && name !== "manifest.json")) {
      const blueprint = JSON.parse(readFileSync(join(publicBlueprintDirectory, file), "utf8")) as {
        nodes: { private?: boolean; label: string; detail?: string; resource?: string; url?: string }[];
        flows: { private?: boolean }[];
      };
      expect(blueprint.nodes.filter((node) => node.private).every((node) =>
        node.label === "Restricted component" && node.detail === undefined &&
        node.resource === undefined && node.url === undefined,
      )).toBe(true);
      expect(blueprint.flows.some((flow) => flow.private)).toBe(false);
    }

    execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe", timeout: 110_000 });
    const assets = readdirSync(join(root, "dist", "assets"));
    const emitted = assets.map((file) => readFileSync(join(root, "dist", "assets", file), "utf8")).join("\n");

    for (const privateValue of [
      "Memory store",
      "personal-os blob",
      "Allowlisted chat",
      "Personal workspace",
      "Azure Table Storage · conversation state",
      "@samoletovs (allowlisted chat)",
      "Private container · MMK at-rest only",
    ]) {
      expect(emitted).not.toContain(privateValue);
    }
  });
});
