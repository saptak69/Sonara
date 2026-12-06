import { createFileRoute } from "@tanstack/react-router";
import { handleMe } from "../../../server/api-v1/me.ts";

export const Route = createFileRoute("/api/v1/me")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          return await handleMe(request);
        } catch (e) {
          if (e instanceof Response) return e;
          throw e;
        }
      },
    },
  },
});
