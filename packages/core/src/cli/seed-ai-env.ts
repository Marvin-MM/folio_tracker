import "@repo/db/bootstrap-env";
import { seedAiCredentialsFromEnv } from "../services/ai-env-seeder";

const { db, dbConnection } = await import("@repo/db");
try {
  await dbConnection.pragmasReady;
  const summary = await seedAiCredentialsFromEnv({ database: db });
  console.log("Seeded encrypted AI credentials from env:", JSON.stringify(summary));
} catch {
  console.error("Failed to seed AI credentials. Check the database, migrations, and vault configuration.");
  process.exitCode = 1;
} finally {
  dbConnection.client.close();
}
