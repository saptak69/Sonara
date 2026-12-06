import { createFileRoute } from "@tanstack/react-router";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";
import { handleSearchAll } from "../../../server/api-v1/search-all.ts";
import { searchAllDeps } from "../../../server/api-v1/search-all-deps.ts";

export const Route = createFileRoute("/api/v1/search/all")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, sharedLimiter, () => handleSearchAll(request, searchAllDeps)),
    },
  },
});
