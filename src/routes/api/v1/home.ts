import { createFileRoute } from "@tanstack/react-router";
import { catalogDeps, momentDeps } from "../../../server/api-v1/catalog-deps.ts";
import { handleHome } from "../../../server/api-v1/catalog.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/home")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, sharedLimiter, () => handleHome(request, catalogDeps, undefined, momentDeps)),
    },
  },
});
