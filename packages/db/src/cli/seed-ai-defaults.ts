import { loadMonorepoEnv } from "../env";
import { seedAiDefaults } from "../seed-ai-defaults";

loadMonorepoEnv();
const { db, dbConnection } = await import("../index");
try {
  await dbConnection.pragmasReady;
  console.log("Seeded AI defaults:", JSON.stringify(await seedAiDefaults(db)));
} catch {
  console.error("Failed to seed AI defaults. Check the database configuration and migrations.");
  process.exitCode = 1;
} finally {
  dbConnection.client.close();
}
