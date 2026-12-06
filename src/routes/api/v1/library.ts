import { createFileRoute } from "@tanstack/react-router";
import { libraryDeps } from "../../../server/api-v1/library-deps.ts";
import { handleLibrary } from "../../../server/api-v1/library.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/library")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, sharedLimiter, () => handleLibrary(request, libraryDeps)),
    },
  },
});
