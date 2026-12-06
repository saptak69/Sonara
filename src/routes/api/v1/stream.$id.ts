import { createFileRoute } from "@tanstack/react-router";
import { catalogDeps } from "../../../server/api-v1/catalog-deps.ts";
import { handleStream } from "../../../server/api-v1/catalog.ts";
import { createRouteLimiter, guardedRoute } from "../../../server/api-v1/rate-limit.ts";

const check = createRouteLimiter();

export const Route = createFileRoute("/api/v1/stream/$id")({
  server: {
    handlers: {
      GET: ({ request, params }) => guardedRoute(request, check, () => handleStream(request, params.id, catalogDeps)),
    },
  },
});
