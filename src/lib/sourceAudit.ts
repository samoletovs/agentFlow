export interface SourceAuditEntry {
  project: string | null;
  status: "unverifiable" | "verified" | "failed";
  mapping: "shared" | "local" | null;
  verifiedChecks: number;
  mappedChecks: number;
}

export interface SourceAuditReport {
  generatedAt: string;
  revision: string | null;
  configurationError: boolean;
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
      !("projects" in report) || !Array.isArray(report.projects) ||
      !report.projects.every((entry: unknown) => {
        if (!entry || typeof entry !== "object") return false;
        const item = entry as Record<string, unknown>;
        return (typeof item.project === "string" || item.project === null) &&
          ["verified", "unverifiable", "failed"].includes(item.status as string) &&
          ["shared", "local", null].includes(item.mapping as string | null) &&
          Number.isInteger(item.verifiedChecks) && (item.verifiedChecks as number) >= 0 &&
          Number.isInteger(item.mappedChecks) && (item.mappedChecks as number) >= (item.verifiedChecks as number);
      })) {
    throw new Error("Invalid source audit report");
  }
  return report as SourceAuditReport;
}
