import { createFileRoute } from "@tanstack/react-router";
import { handleVersion } from "../../../server/api-v1/library.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/version")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, sharedLimiter, async () => handleVersion(request)),
    },
  },
});
