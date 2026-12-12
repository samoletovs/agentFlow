import type { AgentBlueprint } from "./blueprint";

export interface SourceAuditEntry {
  project: string | null;
  status: "unverifiable" | "verified" | "failed";
  mapping: "shared" | "local" | null;
  verifiedChecks: number;
  mappedChecks: number;
  blueprintHash: string | null;
}

export interface SourceAuditReport {
  generatedAt: string;
  revision: string | null;
  configurationError: boolean;
  complete: boolean;
  projects: SourceAuditEntry[];
}

export async function loadSourceAudit(signal: AbortSignal): Promise<SourceAuditReport> {
  const response = await fetch("/source-audit.json", { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Source audit report unavailable");
  const report: unknown = await response.json();
  if (!report || typeof report !== "object" || !("generatedAt" in report) ||
      typeof report.generatedAt !== "string" || Number.isNaN(Date.parse(report.generatedAt)) ||
      !("revision" in report) || !(report.revision === null ||
        (typeof report.revision === "string" && /^[a-f0-9]{40,64}$/.test(report.revision))) ||
      !("configurationError" in report) || typeof report.configurationError !== "boolean" ||
      !("complete" in report) || typeof report.complete !== "boolean" ||
      !("projects" in report) || !Array.isArray(report.projects) ||
      !report.projects.every((entry: unknown) => {
        if (!entry || typeof entry !== "object") return false;
        const item = entry as Record<string, unknown>;
        return (typeof item.project === "string" || item.project === null) &&
          (item.blueprintHash === null || (typeof item.blueprintHash === "string" && /^[a-f0-9]{64}$/.test(item.blueprintHash))) &&
          ["verified", "unverifiable", "failed"].includes(item.status as string) &&
          ["shared", "local", null].includes(item.mapping as string | null) &&
          Number.isInteger(item.verifiedChecks) && (item.verifiedChecks as number) >= 0 &&
          Number.isInteger(item.mappedChecks) && (item.mappedChecks as number) >= (item.verifiedChecks as number);
      })) {
    throw new Error("Invalid source audit report");
  }
  return report as SourceAuditReport;
}

export async function matchSourceAudit(report: SourceAuditReport, blueprints: readonly AgentBlueprint[]): Promise<SourceAuditReport> {
  const hashes = await Promise.all(blueprints.map(async (blueprint) => {
    const bytes = new TextEncoder().encode(JSON.stringify(blueprint));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [blueprint.project, Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")] as const;
  }));
  const byProject = new Map(hashes);
  const ambiguous = new Set(hashes.filter(([project], index) => hashes.findIndex(([other]) => other === project) !== index).map(([project]) => project));
  return { ...report, projects: report.projects.filter((entry) =>
    entry.project !== null && !ambiguous.has(entry.project) && entry.blueprintHash !== null && byProject.get(entry.project) === entry.blueprintHash) };
}
