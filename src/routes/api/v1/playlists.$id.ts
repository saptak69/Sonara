import { createFileRoute } from "@tanstack/react-router";
import { libraryDeps } from "../../../server/api-v1/library-deps.ts";
import { handleDeletePlaylist, handleGetPlaylist, handleUpdatePlaylist } from "../../../server/api-v1/library.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/playlists/$id")({
  server: {
    handlers: {
      GET: ({ request, params }) => guardedRoute(request, sharedLimiter, () => handleGetPlaylist(request, params.id, libraryDeps)),
      PATCH: ({ request, params }) => guardedRoute(request, sharedLimiter, () => handleUpdatePlaylist(request, params.id, libraryDeps)),
      DELETE: ({ request, params }) => guardedRoute(request, sharedLimiter, () => handleDeletePlaylist(request, params.id, libraryDeps)),
    },
  },
});
