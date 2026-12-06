import { createFileRoute } from "@tanstack/react-router";
import { libraryDeps } from "../../../server/api-v1/library-deps.ts";
import { handleGetSettings, handlePutSettings } from "../../../server/api-v1/library.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/settings")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, sharedLimiter, () => handleGetSettings(request, libraryDeps)),
      PUT: ({ request }) => guardedRoute(request, sharedLimiter, () => handlePutSettings(request, libraryDeps)),
    },
  },
});
