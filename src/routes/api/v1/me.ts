import { createFileRoute } from "@tanstack/react-router";
import { handleMe } from "../../../server/api-v1/me.ts";
import { createRouteLimiter, guardedRoute } from "../../../server/api-v1/rate-limit.ts";

const check = createRouteLimiter();

export const Route = createFileRoute("/api/v1/me")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, check, () => handleMe(request)),
    },
  },
});
