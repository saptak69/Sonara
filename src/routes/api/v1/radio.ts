import { createFileRoute } from "@tanstack/react-router";
import { catalogDeps, momentDeps } from "../../../server/api-v1/catalog-deps.ts";
import { handleRadio } from "../../../server/api-v1/catalog.ts";
import { guardedRoute, sharedLimiter } from "../../../server/api-v1/rate-limit.ts";

export const Route = createFileRoute("/api/v1/radio")({
  server: {
    handlers: {
      POST: ({ request }) => guardedRoute(request, sharedLimiter, () => handleRadio(request, catalogDeps, undefined, momentDeps)),
    },
  },
});
