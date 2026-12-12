import { serve } from "inngest/next";
import {
  inngest,
  resolveInngestServeOrigin,
} from "@repo/core/inngest-client";
import { inngestFunctions } from "@/server/inngest/registry";

export const maxDuration = 60;

const serveOrigin = resolveInngestServeOrigin() ?? undefined;

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: inngestFunctions,
  servePath: "/api/inngest",
  ...(serveOrigin ? { serveOrigin } : {}),
});
