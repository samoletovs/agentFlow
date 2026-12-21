/// <reference types="node" />
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));

describe("production browser bundle privacy", { timeout: 120_000 }, () => {
  it("builds only sanitized public blueprints and no private runtime payload", () => {
    expect(existsSync(join(root, "api", "src", "data", "private-blueprints.json"))).toBe(false);

    execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/validate-blueprints.ts"], {
      cwd: root,
      stdio: "pipe",
      timeout: 30_000,
    });
    execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-b"], {
      cwd: root,
      stdio: "pipe",
      timeout: 60_000,
    });
    execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build"], {
      cwd: root,
      stdio: "pipe",
      timeout: 60_000,
    });
    const assets = readdirSync(join(root, "dist", "assets"));
    const emitted = assets
      .filter((file) => file.endsWith(".js"))
      .map((file) => readFileSync(join(root, "dist", "assets", file), "utf8"))
      .join("\n");

    expect(emitted).not.toContain("PRIVATE_BLUEPRINT_DATA_JSON");
    expect(emitted).not.toContain("Synthetic private detail");
  });
});
