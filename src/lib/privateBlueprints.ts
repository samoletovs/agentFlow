import type { AgentBlueprint, BlueprintFlow, BlueprintNode } from "./blueprint";

const PRIVATE_BLUEPRINT_TIMEOUT_MS = 10_000;

export interface PrivateBlueprintData {
  project: string;
  nodes: BlueprintNode[];
  flows: BlueprintFlow[];
}

export class PrivateBlueprintUnavailableError extends Error {
  constructor() {
    super("Private blueprint data is unavailable.");
    this.name = "PrivateBlueprintUnavailableError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBlueprintNode(value: unknown): value is BlueprintNode {
  return isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.kind === "string" &&
    typeof value.label === "string" &&
    (value.detail === undefined || typeof value.detail === "string") &&
    (value.resource === undefined || typeof value.resource === "string") &&
    (value.private === undefined || typeof value.private === "boolean") &&
    (value.url === undefined || typeof value.url === "string");
}

function isBlueprintFlowStep(value: unknown): value is BlueprintFlow["steps"][number] {
  return isRecord(value) &&
    typeof value.from === "string" &&
    typeof value.to === "string" &&
    (value.label === undefined || typeof value.label === "string");
}

function isBlueprintFlow(value: unknown): value is BlueprintFlow {
  return isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.label === "string" &&
    (value.trigger === undefined || typeof value.trigger === "string") &&
    (value.private === undefined || typeof value.private === "boolean") &&
    Array.isArray(value.steps) &&
    value.steps.every(isBlueprintFlowStep);
}

function isPrivateBlueprintData(value: unknown): value is PrivateBlueprintData {
  return isRecord(value) &&
    typeof value.project === "string" &&
    Array.isArray(value.nodes) &&
    value.nodes.every(isBlueprintNode) &&
    Array.isArray(value.flows) &&
    value.flows.every(isBlueprintFlow);
}

export async function loadPrivateBlueprints(
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<PrivateBlueprintData[] | null> {
  const timeout = AbortSignal.timeout(PRIVATE_BLUEPRINT_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetcher("/api/private-blueprints", {
    signal: requestSignal,
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (response.status === 401 || response.status === 403) return null;
  if (response.status === 503) throw new PrivateBlueprintUnavailableError();
  if (!response.ok) {
    throw new Error(`Private blueprint access is unavailable (HTTP ${response.status}).`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error("The private blueprint service returned unreadable data.", { cause: error });
  }
  if (!isRecord(payload) || !Array.isArray(payload.blueprints) ||
    !payload.blueprints.every(isPrivateBlueprintData)) {
    throw new Error("The private blueprint service returned invalid data.");
  }
  return payload.blueprints;
}

export function mergePrivateBlueprints(
  publicBlueprints: readonly AgentBlueprint[],
  privateData: readonly PrivateBlueprintData[],
): AgentBlueprint[] {
  const projects = new Map(publicBlueprints.map((blueprint) => [blueprint.project, blueprint]));
  const privateByProject = new Map<string, PrivateBlueprintData>();

  for (const data of privateData) {
    if (!projects.has(data.project) || privateByProject.has(data.project)) {
      throw new Error(`The private blueprint service returned an unknown or duplicate project '${data.project}'.`);
    }
    privateByProject.set(data.project, data);
  }

  return publicBlueprints.map((blueprint) => {
    const data = privateByProject.get(blueprint.project);
    if (!data) return blueprint;

    const privateNodes = new Map<string, BlueprintNode>();
    for (const node of data.nodes) {
      if (node.private !== true || typeof node.id !== "string" || privateNodes.has(node.id) ||
        !blueprint.nodes.some((candidate) => candidate.id === node.id && candidate.private === true)) {
        throw new Error(`The private blueprint service returned an invalid node for '${blueprint.project}'.`);
      }
      privateNodes.set(node.id, node);
    }

    const publicFlowIds = new Set(blueprint.flows.map((flow) => flow.id));
    for (const flow of data.flows) {
      if (flow.private !== true || typeof flow.id !== "string" || publicFlowIds.has(flow.id)) {
        throw new Error(`The private blueprint service returned an invalid flow for '${blueprint.project}'.`);
      }
      publicFlowIds.add(flow.id);
    }

    return {
      ...blueprint,
      nodes: blueprint.nodes.map((node) => privateNodes.get(node.id) ?? node),
      flows: [...blueprint.flows, ...data.flows],
    };
  });
}
