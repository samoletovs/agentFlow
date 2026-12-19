import privateBlueprints from "./data/private-blueprints.json";

interface SwAClaim {
  typ?: unknown;
  val?: unknown;
}

interface SwAPrincipal {
  identityProvider?: unknown;
  userRoles?: unknown;
  claims?: unknown;
  userDetails?: unknown;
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

function parsePrincipal(payload: unknown): SwAPrincipal | null {
  try {
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
    const principal = (payload as { clientPrincipal?: unknown }).clientPrincipal;
    if (principal === null || typeof principal !== "object" || Array.isArray(principal)) return null;
    return principal as SwAPrincipal;
  } catch {
    return null;
  }
}

function trustedSwaOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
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

function isAllowlisted(principal: SwAPrincipal, configuredEmails: string | undefined): boolean {
  const allowed = new Set((configuredEmails ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean));
  const claims = Array.isArray(principal.claims) ? principal.claims as SwAClaim[] : [];
  const emailFromClaims = claims.find((claim) =>
    typeof claim?.typ === "string" &&
    ["email", "emails", "preferred_username"].includes(claim.typ) &&
    typeof claim.val === "string" && claim.val.trim().length > 0,
  );
  const email = emailFromClaims && typeof emailFromClaims.val === "string"
    ? emailFromClaims.val
    : typeof principal.userDetails === "string" ? principal.userDetails : null;
  return email !== null && allowed.has(email.trim().toLowerCase());
}

export async function privateBlueprintResponse(
  headers: Pick<Headers, "get">,
  environment: NodeJS.ProcessEnv = process.env,
  fetcher: typeof fetch = fetch,
): Promise<ApiResponse> {
  const cookie = headers.get("cookie");
  if (!cookie || cookie.length > 16_384) {
    return { status: 401, headers: responseHeaders, jsonBody: { error: "Authentication required." } };
  }
  const origin = trustedSwaOrigin(environment.SWA_ORIGIN);
  if (!origin) {
    return { status: 503, headers: responseHeaders, jsonBody: { error: "Authentication service is unavailable." } };
  }

  let principal: SwAPrincipal | null;
  try {
    const response = await fetcher(`${origin}/.auth/me`, {
      method: "GET",
      headers: { Accept: "application/json", Cookie: cookie },
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      return { status: 503, headers: responseHeaders, jsonBody: { error: "Authentication service is unavailable." } };
    }
    principal = parsePrincipal(await response.json());
  } catch {
    return { status: 503, headers: responseHeaders, jsonBody: { error: "Authentication service is unavailable." } };
  }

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
