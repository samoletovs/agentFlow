import { useEffect, useState } from "react";
import { DispatchApplication } from "./components/DispatchApplication";
import { BLUEPRINTS } from "./lib/catalogue";
import { loadSourceAudit, matchSourceAudit, type SourceAuditReport } from "./lib/sourceAudit";

const NODE_KINDS = [
  { kind: "channel", label: "Channel" },
  { kind: "trigger", label: "Trigger" },
  { kind: "compute", label: "Compute" },
  { kind: "agent", label: "Agent" },
  { kind: "tool", label: "Tool" },
  { kind: "data", label: "Data" },
  { kind: "secret", label: "Secret" },
  { kind: "job", label: "Job" },
  { kind: "repo", label: "Repo" },
  { kind: "pwa", label: "App" },
] as const;

export default function App() {
  const [sourceAudit, setSourceAudit] = useState<SourceAuditReport | null>(null);
  const [auditAttempt, setAuditAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    loadSourceAudit(controller.signal).then((report) => matchSourceAudit(report, BLUEPRINTS)).then((report) => {
      if (!controller.signal.aborted) setSourceAudit(report);
    }).catch(() => {
      if (!controller.signal.aborted) setSourceAudit(null);
    });
    return () => controller.abort();
  }, [auditAttempt]);

  return (
    <DispatchApplication
      blueprints={BLUEPRINTS}
      nodeKinds={NODE_KINDS}
      sourceAudit={sourceAudit}
      onCatalogueOpen={() => {
        setSourceAudit(null);
        setAuditAttempt((attempt) => attempt + 1);
      }}
    />
  );
}
