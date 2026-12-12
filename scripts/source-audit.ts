import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

const sharedConfigPath = "scripts/blueprint-source-audit.json";
const localConfigPath = "scripts/blueprint-source-audit.local.json";

export interface SourceAuditEntry {
  file: string;
  project: string | null;
  status: "unverifiable" | "verified" | "failed";
  mapping: "shared" | "local" | null;
  verifiedChecks: number;
  mappedChecks: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMetadataCheck(value: unknown): boolean {
  return isRecord(value) && typeof value.field === "string" && typeof value.source === "string" &&
    typeof value.sourceField === "string" && Object.keys(value).length === 3;
}

function fieldAt(value: unknown, pointer: string): unknown {
  if (!pointer.startsWith("/") || /~(?![01])/.test(pointer)) return undefined;
  for (const part of pointer.slice(1).split("/")) {
    const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(value)) {
      if (!/^(0|[1-9]\d*)$/.test(key)) return undefined;
      value = value[Number(key)];
    } else if (isRecord(value) && Object.hasOwn(value, key)) {
      value = value[key];
    } else {
      return undefined;
    }
  }
  return value;
}

function sourcePath(root: string, path: string): string | undefined {
  if (!path || isAbsolute(path)) return undefined;
  const resolved = resolve(root, path);
  const rel = relative(root, resolved);
  return rel === ".." || rel.startsWith(`..${sep}`) ? undefined : resolved;
}

export function auditSources(
  files: string[],
  projects: Map<string, unknown>,
  blueprints: Map<string, unknown>,
): { ok: boolean; configurationError: boolean; complete: boolean; entries: SourceAuditEntry[] } {
  const entries: SourceAuditEntry[] = files.map((file) => ({
    file,
    project: typeof projects.get(file) === "string" ? projects.get(file) as string : null,
    status: "unverifiable",
    mapping: null,
    verifiedChecks: 0,
    mappedChecks: 0,
  }));
  const configured: Record<string, unknown> = {};
  const origins = new Map<string, "shared" | "local">();
  for (const configPath of [sharedConfigPath, localConfigPath]) {
    if (!existsSync(configPath)) continue;
    let config: unknown;
    try {
      config = JSON.parse(readFileSync(configPath, "utf-8"));
    } catch {
      console.error(`❌ ${configPath}: cannot read configuration as JSON.`);
      return { ok: false, configurationError: true, complete: false, entries };
    }
    if (!isRecord(config) || !isRecord(config.projects) || Object.keys(config).length !== 1) {
      console.error(`❌ ${configPath}: expected an object with a "projects" object.`);
      return { ok: false, configurationError: true, complete: false, entries };
    }
    for (const [project, entry] of Object.entries(config.projects)) {
      if (Object.hasOwn(configured, project)) {
        console.error(`❌ ${configPath}: project '${project}' is already configured in ${sharedConfigPath}.`);
        return { ok: false, configurationError: true, complete: false, entries };
      }
      Object.defineProperty(configured, project, { value: entry, enumerable: true });
      origins.set(project, configPath === sharedConfigPath ? "shared" : "local");
    }
  }

  let ok = true;
  let configurationError = false;
  const ambiguous = new Set<string>();
  for (const project of Object.keys(configured)) {
    const matches = [...projects].filter(([, name]) => name === project).map(([file]) => file);
    if (matches.length === 0) {
      console.error(`❌ source audit: project '${project}' has no matching blueprint.`);
      ok = false;
      configurationError = true;
    } else if (matches.length > 1) {
      console.error(`❌ source audit: project '${project}' is ambiguous; it matches ${matches.join(", ")}.`);
      ambiguous.add(project);
      ok = false;
      configurationError = true;
    }
  }
  for (const report of entries) {
    const file = report.file;
    const project = projects.get(file);
    if (typeof project !== "string" || !blueprints.has(file)) {
      console.log(`⚠️  ${file}: source audit unverifiable (invalid blueprint).`);
      continue;
    }
    if (!Object.hasOwn(configured, project)) {
      console.log(`⚠️  ${file} (${project}): source audit unverifiable (no local source root configured). Add a mapping to ${localConfigPath}.`);
      continue;
    }
    if (ambiguous.has(project)) {
      console.log(`⚠️  ${file} (${project}): source audit unverifiable (ambiguous project identity).`);
      continue;
    }
    const entry = configured[project];
    report.mapping = origins.get(project) ?? null;
    report.status = "failed";
    if (isRecord(entry) && Array.isArray(entry.checks)) report.mappedChecks = entry.checks.length;
    if (
      !isRecord(entry) || typeof entry.root !== "string" || entry.root.trim() === "" ||
      !Array.isArray(entry.checks) || entry.checks.length === 0 ||
      Object.keys(entry).some((key) => key !== "root" && key !== "checks") ||
      !entry.checks.some((check: unknown) => isRecord(check) && check.field === "/project" && isMetadataCheck(check))
    ) {
      console.error(`❌ source audit: '${project}' needs a root, checks, and a /project metadata check.`);
      ok = false;
      continue;
    }
    let root = resolve(entry.root);
    let projectOk = true;
    try {
      if (!statSync(root).isDirectory()) {
        console.error(`❌ ${file} (${project}): source root '${entry.root}' is not a directory.`);
        ok = false;
        continue;
      }
      root = realpathSync(root);
    } catch (error) {
      const code = isRecord(error) && typeof error.code === "string" ? ` (${error.code})` : "";
      console.error(`❌ ${file} (${project}): source root '${entry.root}' is missing or inaccessible${code}.`);
      ok = false;
      continue;
    }
    for (const [index, check] of entry.checks.entries()) {
      const where = `source audit projects.${project}.checks[${index}]`;
      if (
        !isRecord(check) || typeof check.field !== "string" ||
        !check.field.startsWith("/") ||
        !(
          (typeof check.path === "string" && Object.keys(check).length === 2) ||
          isMetadataCheck(check)
        )
      ) {
        console.error(`❌ ${where}: expected {field, path} or {field, source, sourceField}.`);
        projectOk = false;
        continue;
      }
      const field = check.field;
      const value = fieldAt(blueprints.get(file), field);
      const path = (check.path ?? check.source) as string;
      const expected = sourcePath(root, path);
      if (!expected) {
        console.error(`❌ ${where}: ${file} ${field} has invalid source path '${path}' (must stay within the source root).`);
        projectOk = false;
        continue;
      }
      if (!existsSync(expected)) {
        console.error(`❌ ${file} ${field}: expected source '${expected}' does not exist.`);
        projectOk = false;
        continue;
      }
      const actual = realpathSync(expected);
      const actualRelative = relative(root, actual);
      if (actualRelative === ".." || actualRelative.startsWith(`..${sep}`) || isAbsolute(actualRelative)) {
        console.error(`❌ ${file} ${field}: expected source '${expected}' resolves outside the source root.`);
        projectOk = false;
        continue;
      }
      if (typeof check.path === "string") {
        if (value !== check.path) {
          console.error(`❌ ${file} ${field}: does not match expected source path '${check.path}' in '${root}'.`);
          projectOk = false;
        } else {
          report.verifiedChecks++;
        }
      } else {
        let metadata: unknown;
        try {
          metadata = JSON.parse(readFileSync(expected, "utf-8"));
        } catch {
          console.error(`❌ ${file} ${field}: cannot read source metadata '${expected}' as JSON.`);
          projectOk = false;
          continue;
        }
        const sourceValue = fieldAt(metadata, check.sourceField as string);
        if (typeof value !== "string" || typeof sourceValue !== "string" || value !== sourceValue) {
          console.error(`❌ ${file} ${field}: does not match source '${expected}' field '${check.sourceField}'.`);
          projectOk = false;
        } else {
          report.verifiedChecks++;
        }
      }
    }
    if (projectOk) {
      report.status = "verified";
      console.log(`✅ ${file} (${project}): source audit verified ${entry.checks.length} mapped field(s).`);
    } else {
      ok = false;
      console.error(`❌ ${file} (${project}): source audit failed.`);
    }
  }
  return { ok, configurationError, complete: true, entries };
}
