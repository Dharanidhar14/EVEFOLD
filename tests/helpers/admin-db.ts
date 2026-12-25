import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { z } from "zod";
import * as schema from "@/db/schema";
import { createPoolConfig } from "./test-dns";

const uuidSchema = z.uuid();

export interface AdminDbClient {
  adminPool: Pool;
  adminDb: NodePgDatabase<typeof schema>;
}

export function createAdminClient(): AdminDbClient {
  const directUrl = process.env.DIRECT_URL;
  if (!directUrl) {
    throw new Error("DIRECT_URL is required for admin test helper");
  }

  const adminPool = new Pool({
    connectionString: directUrl,
    max: 1,
    idleTimeoutMillis: 5000,
    connectionTimeoutMillis: 10000,
  });

  const adminDb = drizzle({ client: adminPool, schema });
  return { adminPool, adminDb };
}

export async function createAsyncAdminClient(): Promise<AdminDbClient> {
  const directUrl = process.env.DIRECT_URL;
  if (!directUrl) {
    throw new Error("DIRECT_URL is required for admin test helper");
  }

  const config = await createPoolConfig(directUrl, 1, 10000);
  const adminPool = new Pool(config);
  const adminDb = drizzle({ client: adminPool, schema });
  return { adminPool, adminDb };
}

export async function setCollectionUnlockedForTest(
  adminPool: Pool,
  collectionId: string,
): Promise<void> {
  const validId = uuidSchema.parse(collectionId);
  const result = await adminPool.query<{ id: string }>(
    `UPDATE collections
     SET unlock_at = NOW() - interval '1 minute',
         updated_at = NOW()
     WHERE id = $1::uuid
     RETURNING id`,
    [validId],
  );
  if (result.rowCount !== 1) {
    throw new Error(`Expected 1 collection row updated for unlock test fixture`);
  }
}

export async function cleanupTestCollections(
  adminPool: Pool,
  collectionIds: readonly string[],
  publicSlugs: readonly string[] = [],
): Promise<{
  remainingGifts: number;
  remainingWishes: number;
  remainingCollections: number;
}> {
  const validIds = collectionIds.filter((id) => uuidSchema.safeParse(id).success);

  const matchedIdsRes = await adminPool.query<{ id: string }>(
    `SELECT id
     FROM collections
     WHERE id = ANY($1::uuid[])
        OR public_slug = ANY($2::text[])`,
    [validIds, [...publicSlugs]],
  );

  const targetIds = Array.from(
    new Set([...validIds, ...matchedIdsRes.rows.map((row) => row.id)]),
  );

  if (targetIds.length === 0) {
    return {
      remainingGifts: 0,
      remainingWishes: 0,
      remainingCollections: 0,
    };
  }

  await adminPool.query(
    `DELETE FROM gifts WHERE collection_id = ANY($1::uuid[])`,
    [targetIds],
  );

  await adminPool.query(
    `DELETE FROM collections WHERE id = ANY($1::uuid[])`,
    [targetIds],
  );

  const [giftsCountRes, wishesCountRes, collectionsCountRes] = await Promise.all([
    adminPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM gifts WHERE collection_id = ANY($1::uuid[])`,
      [targetIds],
    ),
    adminPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM gift_wishes WHERE collection_id = ANY($1::uuid[])`,
      [targetIds],
    ),
    adminPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM collections WHERE id = ANY($1::uuid[])`,
      [targetIds],
    ),
  ]);

  return {
    remainingGifts: Number(giftsCountRes.rows[0]?.count ?? "0"),
    remainingWishes: Number(wishesCountRes.rows[0]?.count ?? "0"),
    remainingCollections: Number(collectionsCountRes.rows[0]?.count ?? "0"),
  };
}
