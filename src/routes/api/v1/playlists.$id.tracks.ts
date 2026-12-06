import { createFileRoute } from "@tanstack/react-router";
import { libraryDeps } from "../../../server/api-v1/library-deps.ts";
import { handleAddPlaylistTrack, handleRemovePlaylistTrack } from "../../../server/api-v1/library.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/playlists/$id/tracks")({
  server: {
    handlers: {
      POST: ({ request, params }) => guardedRoute(request, sharedLimiter, () => handleAddPlaylistTrack(request, params.id, libraryDeps)),
      DELETE: ({ request, params }) => guardedRoute(request, sharedLimiter, () => handleRemovePlaylistTrack(request, params.id, libraryDeps)),
    },
  },
});
