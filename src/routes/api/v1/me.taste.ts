import { createFileRoute } from "@tanstack/react-router";
import { libraryDeps } from "../../../server/api-v1/library-deps.ts";
import { handleResetTaste } from "../../../server/api-v1/library.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/me/taste")({
  server: {
    handlers: {
      DELETE: ({ request }) => guardedRoute(request, sharedLimiter, () => handleResetTaste(request, libraryDeps)),
    },
  },
});
