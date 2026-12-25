import "server-only";

import { sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbInstance, type DbTransaction } from "./index";

export async function withCollectionContext<T>(
  collectionId: string,
  fn: (tx: DbTransaction) => Promise<T>,
  customDb: DbInstance = db,
): Promise<T> {
  const validId = z.uuid().parse(collectionId);
  return customDb.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('app.collection_id', ${validId}, true)`,
    );
    return fn(tx);
  });
}
