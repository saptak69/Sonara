import { createFileRoute } from "@tanstack/react-router";
import { catalogDeps } from "../../../server/api-v1/catalog-deps.ts";
import { handleSearch } from "../../../server/api-v1/catalog.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/search")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, sharedLimiter, () => handleSearch(request, catalogDeps)),
    },
  },
});
