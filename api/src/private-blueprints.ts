import privateBlueprints from "./data/private-blueprints.json";

interface SwAClaim {
  typ?: unknown;
  val?: unknown;
}

interface SwAPrincipal {
  identityProvider?: unknown;
  userRoles?: unknown;
  claims?: unknown;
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
    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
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
    principal.userRoles.includes("authenticated") &&
    Array.isArray(principal.claims);
}

function isAllowlisted(principal: SwAPrincipal, configuredEmails: string | undefined): boolean {
  const allowed = new Set((configuredEmails ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean));
  const claims = principal.claims as SwAClaim[];
  return claims.some((claim) =>
    typeof claim?.typ === "string" &&
    ["email", "emails", "preferred_username"].includes(claim.typ) &&
    typeof claim.val === "string" &&
    allowed.has(claim.val.trim().toLowerCase()),
  );
}

export function privateBlueprintResponse(
  headers: Pick<Headers, "get">,
  environment: NodeJS.ProcessEnv = process.env,
): ApiResponse {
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
