import { createFileRoute } from "@tanstack/react-router";
import { browseDeps } from "../../../server/api-v1/browse-deps.ts";
import { handleAlbum } from "../../../server/api-v1/browse.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/album/$id")({
  server: {
    handlers: {
      GET: ({ request, params }) => guardedRoute(request, sharedLimiter, () => handleAlbum(request, params.id, browseDeps)),
    },
  },
});
