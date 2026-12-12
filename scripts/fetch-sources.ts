// Fetch the pinned public agent sources named in the source-audit configuration
// into .sources/<name>, checking out only the files that their checks read.
// Validation then audits blueprints against those exact revisions; CI sets
// REQUIRE_BLUEPRINT_SOURCES so an unfetched pinned source fails there.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { posix } from "node:path";
import { isRecord, isValidPin, loadSourceAuditConfig, localConfigPath, pinRequirement } from "./source-audit.js";

interface Pin {
  project: string;
  root: string;
  revision: string;
  repository: string;
  patterns: string[];
}

const manifestPath = "src/blueprints/manifest.json";
const repositoryPattern = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
// Public sources need no credentials; tests point this at a local mirror.
const remoteBase = (process.env.BLUEPRINT_SOURCES_REMOTE || "https://github.com").replace(/\/+$/, "");
const fetchAttempts = 3;

if (process.argv.length > 2) {
  console.error("Usage: fetch-sources.ts");
  process.exit(1);
}

const config = loadSourceAuditConfig();
if (!config.ok) process.exit(1);

const pinnedEntries = Object.entries(config.configured).filter(([, entry]) => isRecord(entry) && Object.hasOwn(entry, "revision"));
if (pinnedEntries.length === 0) {
  console.log("No pinned sources configured; nothing to fetch.");
  process.exit(0);
}

// Validate every pin before touching the disk, so one bad entry fetches nothing.
const publicRepositories = readPublicRepositories();
const errors: string[] = [];
const pins: Pin[] = [];
for (const [project, entry] of pinnedEntries) {
  if (!isRecord(entry) || !isValidPin(entry.root, entry.revision)) {
    errors.push(`'${project}': ${pinRequirement}.`);
    continue;
  }
  const repository = publicRepositories.get(project);
  if (!repository) {
    errors.push(
      `'${project}' has no public repository in ${manifestPath}; only public sources can be pinned. Map a private checkout in ${localConfigPath} without a revision.`,
    );
    continue;
  }
  const checks = Array.isArray(entry.checks) ? entry.checks : [];
  const patterns = checks.map((check: unknown) => {
    const path = isRecord(check) ? check.path ?? check.source : undefined;
    return typeof path === "string" ? sparsePattern(path) : undefined;
  });
  if (patterns.length === 0 || patterns.some((pattern) => pattern === undefined)) {
    errors.push(`'${project}': every check needs a relative path inside the repository.`);
    continue;
  }
  pins.push({ project, root: entry.root as string, revision: entry.revision as string, repository, patterns: [...new Set(patterns as string[])] });
}
if (errors.length > 0) {
  for (const error of errors) console.error(`❌ fetch-sources: ${error}`);
  process.exit(1);
}

let ok = true;
for (const pin of pins) {
  ok = fetchPin(pin) && ok;
}
process.exit(ok ? 0 : 1);

function readPublicRepositories(): Map<string, string> {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));
  } catch {
    console.error(`❌ fetch-sources: cannot read ${manifestPath} as JSON.`);
    process.exit(1);
  }
  const repositories = new Map<string, string>();
  for (const entry of isRecord(manifest) && Array.isArray(manifest.blueprints) ? manifest.blueprints : []) {
    if (
      isRecord(entry) && typeof entry.project === "string" && isRecord(entry.source) &&
      typeof entry.source.repository === "string" && repositoryPattern.test(entry.source.repository)
    ) {
      repositories.set(entry.project, entry.source.repository);
    }
  }
  return repositories;
}

// Anchored non-cone sparse-checkout pattern for one repository path.
function sparsePattern(path: string): string | undefined {
  const normalized = posix.normalize(path.replace(/\\/g, "/")).replace(/\/$/, "");
  if (
    normalized === "" || normalized === "." || normalized === ".." || normalized.startsWith("../") ||
    posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized) || normalized.trim() !== normalized
  ) {
    return undefined;
  }
  return `/${normalized.replace(/[*?[]/g, "\\$&")}`;
}

function fetchPin(pin: Pin): boolean {
  rmSync(pin.root, { recursive: true, force: true });
  mkdirSync(pin.root, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: pin.root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  try {
    git("init", "-q");
    // Audit the committed bytes, whatever the machine's line-ending settings.
    git("config", "core.autocrlf", "false");
    git("remote", "add", "origin", `${remoteBase}/${pin.repository}.git`);
    git("sparse-checkout", "set", "--no-cone", ...pin.patterns);
    for (let attempt = 1; ; attempt++) {
      try {
        git("fetch", "-q", "--no-tags", "--depth", "1", "--filter=blob:none", "origin", pin.revision);
        break;
      } catch (error) {
        if (attempt >= fetchAttempts) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 1000);
      }
    }
    git("-c", "advice.detachedHead=false", "checkout", "-q", "--detach", "FETCH_HEAD");
    const head = git("rev-parse", "--verify", "HEAD");
    if (head !== pin.revision) throw new Error(`checked out ${head} instead`);
  } catch (error) {
    const detail = isRecord(error) && typeof error.stderr === "string" && error.stderr.trim() !== ""
      ? error.stderr.trim()
      : error instanceof Error ? error.message : String(error);
    console.error(`❌ ${pin.project}: cannot fetch pinned revision ${pin.revision} from ${pin.repository}.`);
    console.error(detail.replace(/^/gm, "   "));
    rmSync(pin.root, { recursive: true, force: true });
    return false;
  }
  console.log(`✅ ${pin.project}: fetched pinned source at ${pin.revision} (${pin.patterns.length} path(s)).`);
  return true;
}
