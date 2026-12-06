import { createFileRoute } from "@tanstack/react-router";
import { catalogDeps } from "../../../server/api-v1/catalog-deps.ts";
import { handleExplore } from "../../../server/api-v1/catalog.ts";
import { createRouteLimiter, guardedRoute } from "../../../server/api-v1/rate-limit.ts";

const check = createRouteLimiter();

export const Route = createFileRoute("/api/v1/explore")({
  server: {
    handlers: {
      GET: ({ request }) => guardedRoute(request, check, () => handleExplore(request, catalogDeps)),
    },
  },
});
