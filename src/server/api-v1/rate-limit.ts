import { clientKey, createRateLimiter } from "../../lib/stream-guard.ts";
import { json } from "./respond.ts";

/**
 * Per-client limiter for /api/v1 routes. Returns a 429 Response when the caller
 * is over the limit, otherwise null. Counts live in memory per instance.
 */
export function createRouteLimiter({ limit = 120, windowMs = 60_000 }: { limit?: number; windowMs?: number } = {}) {
  const hit = createRateLimiter({ limit, windowMs });
  return function check(request: Request): Response | null {
    if (hit(clientKey(request.headers))) return null;
    return json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": String(Math.ceil(windowMs / 1000)) } });
  };
}

/** Runs a handler behind a limiter; a thrown Response (e.g. 401) becomes the response. */
export async function guardedRoute(
  request: Request,
  check: (r: Request) => Response | null,
  run: () => Promise<Response>,
): Promise<Response> {
  const limited = check(request);
  if (limited) return limited;
  try {
    return await run();
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}

/** One 120/min bucket per client, shared by every /api/v1 route that uses it. */
export const sharedLimiter = createRouteLimiter();
