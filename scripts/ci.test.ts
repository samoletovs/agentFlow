import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function workflow(name = "ci.yml") {
  // Windows checkouts may convert line endings; the workflow structure is unchanged.
  return readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
}

function jobs(text: string) {
  return text.split(/^ {2}(?=[a-z_]+:\n)/m).slice(1);
}

describe("CI workflow", () => {
  it("runs on every push and pull request without branch or path filters", () => {
    expect(workflow()).toMatch(/^on:\n {2}push:\n {2}pull_request:\n/m);
    expect(workflow()).not.toMatch(/^\s+(branches|branches-ignore|paths|paths-ignore|if):/m);
  });

  it("installs locked dependencies and runs all quality gates in order", () => {
    const commands = [...workflow().matchAll(/^\s+run: (.+)$/gm)].map((match) => match[1]);
    expect(commands).toEqual([
      "npm ci",
      "npm ci --prefix api",
      "node -e 'if (require(\"./staticwebapp.config.json\").platform?.apiRuntime !== \"node:22\") throw new Error(\"SWA API runtime must be node:22\")'",
      "npm run fetch-sources",
      "npm run lint",
      "npx tsc -p tsconfig.json --noEmit && npx tsc -p tsconfig.node.json --noEmit",
      "npm test",
      "npm run test --prefix api",
      "npm run validate-blueprints",
      "npm run build",
      "npm run build:api",
    ]);
    expect(workflow()).toContain("node-version-file: '.nvmrc'");
  });

  it("configures the SWA API to run on Node 22", () => {
    const config = JSON.parse(readFileSync(new URL("../staticwebapp.config.json", import.meta.url), "utf8"));
    expect(config.platform?.apiRuntime).toBe("node:22");
    expect(readFileSync(new URL("../.nvmrc", import.meta.url), "utf8").trim()).toBe("22");
  });

  it("uses the same Node engine for the API and the project", () => {
    const root = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const api = JSON.parse(readFileSync(new URL("../api/package.json", import.meta.url), "utf8"));
    expect(api.engines.node).toBe(root.engines.node);
  });

  it.each(["ci.yml", "swa-deploy.yml"])("requires pinned agent sources before every validation in %s", (name) => {
    const text = workflow(name);
    for (const job of jobs(text).filter((body) => body.includes("npm run build"))) {
      expect(job).toMatch(/^ {4}env:\n {6}REQUIRE_BLUEPRINT_SOURCES: "1"$/m);
      const fetch = job.indexOf("npm run fetch-sources");
      expect(fetch).toBeGreaterThan(job.indexOf("npm ci"));
      for (const gate of ["npm test", "npm run validate-blueprints", "npm run build"]) {
        if (job.includes(gate)) expect(job.indexOf(gate)).toBeGreaterThan(fetch);
      }
    }
    expect(jobs(text).filter((body) => body.includes("npm run build"))).not.toHaveLength(0);
  });

  it("uses read-only permissions and requires no deployment secrets", () => {
    expect(workflow()).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(workflow()).not.toContain("secrets.");
    expect(workflow()).not.toContain("static-web-apps-deploy");
  });

  it("builds and deploys the authenticated API", () => {
    const text = workflow("swa-deploy.yml");
    expect(text).toContain("npm run build:api");
    expect(text).toMatch(/api_location: "api"/);
    expect(readFileSync(new URL("../staticwebapp.config.json", import.meta.url), "utf8"))
      .toContain('"route": "/api/private-blueprints",\n      "allowedRoles": ["authenticated"]');
  });
});
