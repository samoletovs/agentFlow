interface SwAPrincipal {
  identityProvider?: unknown;
  userDetails?: unknown;
  userId?: unknown;
  userRoles?: unknown;
}

interface PrivateNode {
  id: string;
  kind: string;
  label: string;
  detail?: string;
  resource?: string;
  private: true;
  url?: string;
}

interface PrivateFlowStep {
  from: string;
  to: string;
  label?: string;
}

interface PrivateFlow {
  id: string;
  label: string;
  trigger?: string;
  private: true;
  steps: PrivateFlowStep[];
}

interface PrivateBlueprint {
  project: string;
  nodes: PrivateNode[];
  flows: PrivateFlow[];
}

interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  jsonBody: unknown;
}

const MAX_PRIVATE_BLUEPRINT_DATA_BYTES = 65_536;

const responseHeaders = {
  "Cache-Control": "private, no-store",
  "Content-Type": "application/json; charset=utf-8",
  Vary: "x-ms-client-principal",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function isOptionalString(value: Record<string, unknown>, key: string): boolean {
  return value[key] === undefined || typeof value[key] === "string";
}

function isPrivateNode(value: unknown): value is PrivateNode {
  return isRecord(value) &&
    hasOnlyKeys(value, ["id", "kind", "label", "detail", "resource", "private", "url"]) &&
    typeof value.id === "string" &&
    typeof value.kind === "string" &&
    typeof value.label === "string" &&
    value.private === true &&
    isOptionalString(value, "detail") &&
    isOptionalString(value, "resource") &&
    isOptionalString(value, "url");
}

function isPrivateFlowStep(value: unknown): value is PrivateFlowStep {
  return isRecord(value) &&
    hasOnlyKeys(value, ["from", "to", "label"]) &&
    typeof value.from === "string" &&
    typeof value.to === "string" &&
    isOptionalString(value, "label");
}

function isPrivateFlow(value: unknown): value is PrivateFlow {
  return isRecord(value) &&
    hasOnlyKeys(value, ["id", "label", "trigger", "private", "steps"]) &&
    typeof value.id === "string" &&
    typeof value.label === "string" &&
    value.private === true &&
    isOptionalString(value, "trigger") &&
    Array.isArray(value.steps) &&
    value.steps.every(isPrivateFlowStep);
}

function isPrivateBlueprint(value: unknown): value is PrivateBlueprint {
  return isRecord(value) &&
    hasOnlyKeys(value, ["project", "nodes", "flows"]) &&
    typeof value.project === "string" &&
    value.project.trim() !== "" &&
    Array.isArray(value.nodes) &&
    value.nodes.every(isPrivateNode) &&
    Array.isArray(value.flows) &&
    value.flows.every(isPrivateFlow);
}

function loadPrivateBlueprints(serialized: string | undefined): PrivateBlueprint[] | null {
  if (!serialized || Buffer.byteLength(serialized, "utf8") > MAX_PRIVATE_BLUEPRINT_DATA_BYTES) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(serialized);
    if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isPrivateBlueprint)) {
      return null;
    }
    const projects = parsed.map((blueprint) => blueprint.project);
    if (new Set(projects).size !== projects.length) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function decodePrincipal(encoded: string | null): SwAPrincipal | null {
  if (!encoded || encoded.length > 65_536 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    return null;
  }
  try {
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded) return null;
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!isRecord(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function isAuthenticatedEntraPrincipal(principal: SwAPrincipal | null): principal is SwAPrincipal {
  return principal !== null &&
    principal.identityProvider === "aad" &&
    typeof principal.userId === "string" &&
    principal.userId.trim() !== "" &&
    Array.isArray(principal.userRoles) &&
    principal.userRoles.includes("authenticated");
}

function isAllowlisted(principal: SwAPrincipal, configuredEmails: string | undefined): boolean {
  if (typeof principal.userDetails !== "string" || principal.userDetails.trim() === "") return false;
  const allowed = new Set((configuredEmails ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean));
  return allowed.has(principal.userDetails.trim().toLowerCase());
}

export function privateBlueprintResponse(
  headers: Pick<Headers, "get">,
  environment: NodeJS.ProcessEnv = process.env,
): ApiResponse {
  // SWA passes its client principal to managed API functions; the route itself
  // also requires the authenticated role at the SWA edge.
  // https://learn.microsoft.com/azure/static-web-apps/user-information
  const principal = decodePrincipal(headers.get("x-ms-client-principal"));
  if (!isAuthenticatedEntraPrincipal(principal)) {
    return { status: 401, headers: responseHeaders, jsonBody: { error: "Authentication required." } };
  }
  if (!isAllowlisted(principal, environment.PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST)) {
    return { status: 403, headers: responseHeaders, jsonBody: { error: "Access denied." } };
  }

  const blueprints = loadPrivateBlueprints(environment.PRIVATE_BLUEPRINT_DATA_JSON);
  if (!blueprints) {
    return { status: 503, headers: responseHeaders, jsonBody: { error: "Private blueprint data is unavailable." } };
  }
  return { status: 200, headers: responseHeaders, jsonBody: { blueprints } };
}
