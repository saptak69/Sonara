import { createFileRoute } from "@tanstack/react-router";
import { libraryDeps } from "../../../server/api-v1/library-deps.ts";
import { handleCreatePlaylist, handleListPlaylists } from "../../../server/api-v1/library.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/playlists")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, sharedLimiter, () => handleListPlaylists(request, libraryDeps)),
      POST: ({ request }) => guardedRoute(request, sharedLimiter, () => handleCreatePlaylist(request, libraryDeps)),
    },
  },
});
