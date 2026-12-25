import { config as loadEnv } from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import path from "node:path";
import { Pool } from "pg";

loadEnv({ path: path.resolve(process.cwd(), ".env.local"), override: true });

async function main(): Promise<void> {
  const directUrl = process.env.DIRECT_URL?.trim();
  if (!directUrl) {
    throw new Error("Missing required environment variable: DIRECT_URL");
  }

  const pool = new Pool({
    connectionString: directUrl,
    max: 1,
    connectionTimeoutMillis: 15000,
  });

  try {
    const db = drizzle(pool);
    await migrate(db, { migrationsFolder: "./drizzle" });
    console.log("Migrations applied cleanly");
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "Unknown error";
  console.error(`Migration failed: ${message}`);
  process.exitCode = 1;
});
