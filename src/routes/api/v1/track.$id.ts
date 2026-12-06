import { createFileRoute } from "@tanstack/react-router";
import { catalogDeps } from "../../../server/api-v1/catalog-deps.ts";
import { handleTrack } from "../../../server/api-v1/catalog.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/track/$id")({
  server: {
    handlers: {
      GET: ({ request, params }) => guardedRoute(request, sharedLimiter, () => handleTrack(request, params.id, catalogDeps)),
    },
  },
});
