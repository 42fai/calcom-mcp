/**
 * Tiny Cal.com API v2 client.
 *
 * Single responsibility: make HTTP calls to Cal.com, attach auth headers,
 * map non-2xx responses to branded errors that the MCP tool layer can
 * surface verbatim.
 *
 * No retries, no caching, no SDK. Per docs/SPEC.md §Excluded.
 */

export type CalcomConfig = {
  apiKey: string;
  apiBase: string;
  apiVersion: string;
};

/**
 * Branded error so callers can `instanceof` it instead of string-matching.
 * The `.code` field is what the tool layer maps to user-facing messages.
 */
export class CalcomError extends Error {
  constructor(
    public readonly code:
      | "auth"
      | "not_found"
      | "rate_limit"
      | "bad_request"
      | "server"
      | "network"
      | "malformed",
    message: string,
    public readonly status?: number,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = "CalcomError";
  }
}

/**
 * Read config from env. Throws if CAL_API_KEY is missing or obviously malformed.
 * Called once at server startup — fail fast.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): CalcomConfig {
  const apiKey = env.CAL_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "CAL_API_KEY required (get one at https://app.cal.com/settings/developer/api-keys)",
    );
  }
  if (!apiKey.startsWith("cal_")) {
    throw new Error(
      "CAL_API_KEY must start with 'cal_' or 'cal_live_' (got '" +
        apiKey.slice(0, 6) +
        "...')",
    );
  }
  return {
    apiKey,
    apiBase: env.CAL_API_BASE ?? "https://api.cal.com/v2",
    apiVersion: env.CAL_API_VERSION ?? "2024-08-13",
  };
}

type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /**
   * If false, do NOT send the cal-api-version header.
   * Some Cal.com v2 endpoints (notably GET /event-types and
   * GET /event-types/{id}) return 404 when the versioned header is
   * present. Defaults to true.
   */
  sendVersionHeader?: boolean;
  /**
   * Per-call override of the cal-api-version value. Some endpoints
   * (notably GET /slots) require a newer version than the default.
   * Ignored when sendVersionHeader is false.
   */
  apiVersionOverride?: string;
};

/**
 * One HTTP call. Returns parsed JSON or throws CalcomError.
 *
 * Why a single function instead of a class with methods per endpoint:
 * the tool layer already groups by endpoint. A class would add ceremony
 * without adding clarity. Deep modules, not shallow ones — per the
 * project's coding guidelines.
 */
export async function calcomRequest<T = unknown>(
  config: CalcomConfig,
  path: string,
  {
    method = "GET",
    query,
    body,
    sendVersionHeader = true,
    apiVersionOverride,
  }: RequestOptions = {},
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const url = new URL(config.apiBase.replace(/\/+$/, "") + path);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
  }

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method,
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        ...(sendVersionHeader
          ? { "cal-api-version": apiVersionOverride ?? config.apiVersion }
          : {}),
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    // fetch throws on network failures (DNS, ECONNREFUSED, timeout)
    const msg = err instanceof Error ? err.message : String(err);
    throw new CalcomError("network", `Cal.com network error: ${msg}`);
  }

  const rawText = await response.text();
  let parsed: unknown;
  if (rawText.length === 0) {
    parsed = undefined;
  } else {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new CalcomError(
        "malformed",
        `Cal.com response malformed: ${rawText.slice(0, 200)}`,
        response.status,
        rawText,
      );
    }
  }

  if (response.ok) return parsed as T;

  // Map status codes to branded codes per docs/SPEC.md §Edge cases
  if (response.status === 401 || response.status === 403) {
    throw new CalcomError(
      "auth",
      "Cal.com auth failed (check CAL_API_KEY)",
      response.status,
      parsed,
    );
  }
  if (response.status === 404) {
    throw new CalcomError(
      "not_found",
      "Cal.com resource not found",
      response.status,
      parsed,
    );
  }
  if (response.status === 429) {
    throw new CalcomError(
      "rate_limit",
      "Cal.com rate limit hit (120 req/min default); retry in a few seconds",
      response.status,
      parsed,
    );
  }
  if (response.status >= 500) {
    throw new CalcomError(
      "server",
      `Cal.com server error (${response.status})`,
      response.status,
      parsed,
    );
  }
  // 4xx other than the above
  const detail =
    (parsed && typeof parsed === "object" && "message" in parsed
      ? String((parsed as { message: unknown }).message)
      : undefined) ?? `HTTP ${response.status}`;
  throw new CalcomError(
    "bad_request",
    `Cal.com request rejected: ${detail}`,
    response.status,
    parsed,
  );
}
