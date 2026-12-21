import privateBlueprints from "./data/private-blueprints.json";

interface SwAPrincipal {
  identityProvider?: unknown;
  userDetails?: unknown;
  userRoles?: unknown;
}

interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  jsonBody: unknown;
}

const responseHeaders = {
  "Cache-Control": "private, no-store",
  "Content-Type": "application/json; charset=utf-8",
  Vary: "x-ms-client-principal",
};

function decodePrincipal(encoded: string | null): SwAPrincipal | null {
  if (!encoded || encoded.length > 65_536 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    return null;
  }
  try {
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded) return null;
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as SwAPrincipal;
  } catch {
    return null;
  }
}

function isAuthenticatedEntraPrincipal(principal: SwAPrincipal | null): principal is SwAPrincipal {
  return principal !== null &&
    principal.identityProvider === "aad" &&
    Array.isArray(principal.userRoles) &&
    principal.userRoles.includes("authenticated");
}

// API functions do not receive the claims array, so the allowlist matches
// userDetails, the signed-in user's email address.
function isAllowlisted(principal: SwAPrincipal, configuredEmails: string | undefined): boolean {
  if (typeof principal.userDetails !== "string") return false;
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
  // The header is trusted because SWA-managed functions are reachable only
  // through the Static Web Apps edge, which adds x-ms-client-principal for
  // signed-in users, and staticwebapp.config.json allows only the
  // "authenticated" role on this route.
  // https://learn.microsoft.com/azure/static-web-apps/user-information
  const principal = decodePrincipal(headers.get("x-ms-client-principal"));
  if (!isAuthenticatedEntraPrincipal(principal)) {
    return { status: 401, headers: responseHeaders, jsonBody: { error: "Authentication required." } };
  }
  if (!isAllowlisted(principal, environment.PRIVATE_BLUEPRINT_EMAIL_ALLOWLIST)) {
    return { status: 403, headers: responseHeaders, jsonBody: { error: "Access denied." } };
  }
  return {
    status: 200,
    headers: responseHeaders,
    jsonBody: { blueprints: privateBlueprints },
  };
}
