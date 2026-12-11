import { serve } from "inngest/next";
import { inngest } from "@repo/core/inngest-client";
import { inngestFunctions } from "@/server/inngest/registry";

export const maxDuration = 60;

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: inngestFunctions,
});
