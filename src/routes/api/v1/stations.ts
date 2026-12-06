import { createFileRoute } from "@tanstack/react-router";
import { browseDeps } from "../../../server/api-v1/browse-deps.ts";
import { handleStations } from "../../../server/api-v1/browse.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/stations")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, sharedLimiter, () => handleStations(request, browseDeps)),
    },
  },
});
