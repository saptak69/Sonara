import { createFileRoute } from "@tanstack/react-router";
import { momentDeps } from "../../../server/api-v1/catalog-deps.ts";
import { libraryDeps } from "../../../server/api-v1/library-deps.ts";
import { handleWeeklyMix } from "../../../server/api-v1/library.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/weekly-mix")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, sharedLimiter, () => handleWeeklyMix(request, libraryDeps, undefined, momentDeps)),
    },
  },
});
