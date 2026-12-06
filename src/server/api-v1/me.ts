import { requireSessionUser, type SessionLookup } from "./auth.ts";
import { json } from "./respond.ts";

export async function handleMe(request: Request, lookup?: SessionLookup): Promise<Response> {
  const u = await requireSessionUser(request, lookup);
  return json({ id: u.id, name: u.name, email: u.email, image: u.image });
}
