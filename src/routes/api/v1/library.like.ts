import { createFileRoute } from "@tanstack/react-router";
import { libraryDeps } from "../../../server/api-v1/library-deps.ts";
import { handleLike } from "../../../server/api-v1/library.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/library/like")({
  server: {
    handlers: {
      PUT: ({ request }) => guardedRoute(request, sharedLimiter, () => handleLike(request, libraryDeps)),
    },
  },
});
