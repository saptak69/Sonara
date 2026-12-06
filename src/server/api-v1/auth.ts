import { json } from "./respond.ts";

export type SessionLookup = (
  bearerToken: string,
) => Promise<{ id: string; email: string | null; name: string | null; image: string | null } | null>;

function unauthorized(): Response {
  return json({ error: "unauthorized" }, { status: 401 });
}

// Lazy so this module (and its tests) load under plain node without the DB/auth stack.
const defaultLookup: SessionLookup = async (token) => {
  const { getSessionUser } = await import("../../lib/auth/verify.server.ts");
  return getSessionUser(token);
};

function bearerOf(request: Request): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  return match ? match[1] : null;
}

export async function requireSessionUser(request: Request, lookup: SessionLookup = defaultLookup) {
  const token = bearerOf(request);
  if (!token) throw unauthorized();
  let user;
  try {
    user = await lookup(token);
  } catch (e) {
    // getSessionUser returns null for invalid/expired tokens; it only throws on
    // infrastructure failure (DB/auth backend). Explicit auth rejections -> 401,
    // anything else -> 503 (fail closed, never authenticated).
    const status = (e as { status?: unknown } | null)?.status;
    if (status === 401 || status === 403) throw unauthorized();
    console.error("[api-v1] session lookup failed", e);
    throw json({ error: "unavailable" }, { status: 503, headers: { "Retry-After": "5" } });
  }
  if (!user) throw unauthorized();
  return user;
}

/** Returns the caller's user id, or throws a 401 Response. */
export async function requireUser(request: Request, lookup?: SessionLookup): Promise<string> {
  return (await requireSessionUser(request, lookup)).id;
}
