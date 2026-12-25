import "server-only";

import { attachDatabasePool } from "@vercel/functions";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const appDatabaseUrl = process.env.APP_DATABASE_URL?.trim();
if (!appDatabaseUrl) {
  throw new Error(
    "APP_DATABASE_URL is required (must not fall back to DATABASE_URL or DIRECT_URL)",
  );
}

const globalForDb = globalThis as unknown as {
  __nyGiftPool?: Pool;
};

const POSITIVE_DECIMAL_INT_RE = /^[1-9]\d*$/;

export function parsePgPoolMax(
  raw: string | undefined,
  defaultMax = 5,
  hardMax = 50,
): number {
  const trimmed = raw?.trim();
  if (!trimmed || !POSITIVE_DECIMAL_INT_RE.test(trimmed)) {
    return defaultMax;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > hardMax) {
    return defaultMax;
  }
  return parsed;
}

function createPool(connectionString: string): Pool {
  const max = parsePgPoolMax(process.env.PG_POOL_MAX);
  const created = new Pool({
    connectionString,
    max,
    idleTimeoutMillis: 5000,
    connectionTimeoutMillis: 10000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
  });
  created.on("error", (err) => {
    const code =
      err && typeof err === "object" && "code" in err && typeof err.code === "string"
        ? err.code
        : null;
    console.warn("[db] idle pool client error", { code });
  });
  attachDatabasePool(created);
  return created;
}

export const pool: Pool =
  globalForDb.__nyGiftPool ?? createPool(appDatabaseUrl);

if (process.env.NODE_ENV !== "production") {
  globalForDb.__nyGiftPool = pool;
}

export const db = drizzle({ client: pool, schema });

export type DbInstance = typeof db;
export type DbTransaction = Parameters<
  Parameters<DbInstance["transaction"]>[0]
>[0];
