import path from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export const MIGRATIONS_DIR = path.resolve(currentDir, "../drizzle");
