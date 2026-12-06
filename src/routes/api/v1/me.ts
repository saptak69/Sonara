import { createFileRoute } from "@tanstack/react-router";
import { handleMe } from "../../../server/api-v1/me.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/me")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, sharedLimiter, () => handleMe(request)),
    },
  },
});
