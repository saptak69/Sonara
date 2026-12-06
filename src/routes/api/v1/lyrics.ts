import { createFileRoute } from "@tanstack/react-router";
import { catalogDeps } from "../../../server/api-v1/catalog-deps.ts";
import { handleLyrics } from "../../../server/api-v1/catalog.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/lyrics")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, sharedLimiter, () => handleLyrics(request, catalogDeps)),
    },
  },
});
