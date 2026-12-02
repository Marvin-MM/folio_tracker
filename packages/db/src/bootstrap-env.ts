import { loadMonorepoEnv } from "./env";

/**
 * Side-effect entrypoint imported at line 1 of CLI scripts and `apps/agent-api/src/index.ts`
 * so root `.env.local` (and any app-local override) is populated BEFORE `@repo/db`
 * initializes its singleton database connection.
 */
loadMonorepoEnv();
