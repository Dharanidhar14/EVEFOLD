import "server-only";

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { withCollectionContext } from "@/db/context";
import { db, type DbInstance } from "@/db/index";
import {
  CollectionClosedError,
  CollectionFullError,
  CollectionNotFoundError,
  GiftNotFoundError,
  resolveCollectionIdBySlug,
} from "@/db/queries";
import { collections, gifts, giftWishes } from "@/db/schema";
import type {
  OwnerCollectionResponseDto,
  OwnerGiftItemDto,
  OwnerGiftsListResponseDto,
} from "@/lib/api-types";
import {
  type GiftColor,
  ROTATION_Y_MAX,
  ROTATION_Y_MIN,
} from "@/lib/constants";
import { createGiftInputSchema, uuidSchema } from "@/lib/validation";
import { hashSeed, placeNextGift, quantizeCoordinatePair } from "@/lib/world";

function toIsoString(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(String(value)).toISOString();
}

export async function getDbServerNow(
  customDb: DbInstance = db,
): Promise<string> {
  const result = await customDb.execute<Record<string, unknown>>(
    sql`SELECT NOW() AS server_now`,
  );
  const raw = result.rows[0]?.server_now;
  if (raw instanceof Date || typeof raw === "string") {
    return toIsoString(raw);
  }
  return new Date().toISOString();
}

export interface HealthStatusResult {
  ok: boolean;
  db: "ok" | "degraded";
  serverNow: string;
}

export async function getHealthStatus(
  customDb: DbInstance = db,
): Promise<HealthStatusResult> {
  try {
    const serverNow = await getDbServerNow(customDb);
    return { ok: true, db: "ok", serverNow };
  } catch {
    return {
      ok: false,
      db: "degraded",
      serverNow: new Date().toISOString(),
    };
  }
}

export interface SubmitGiftBySlugInput {
  idempotencyKey: string;
  colorKey: GiftColor;
  senderName: string;
  wishText: string;
}

export interface SubmitGiftBySlugResult {
  replayed: boolean;
  serverNow: string;
  giftCount: number;
  gift: {
    id: string;
    colorKey: GiftColor;
  };
}

interface LockedCollectionRow {
  id: string;
  terrain_seed: number;
  accepting_gifts: boolean;
  gift_count: number;
  max_gifts: number;
  archived_at: Date | string | null;
  server_now: Date | string;
}

interface ExistingGiftRow {
  id: string;
  color_key: string;
}

export async function submitGiftByPublicSlug(
  publicSlug: string,
  input: SubmitGiftBySlugInput,
  customDb: DbInstance = db,
): Promise<SubmitGiftBySlugResult> {
  const collectionId = await resolveCollectionIdBySlug(publicSlug, customDb);
  if (!collectionId) {
    throw new CollectionNotFoundError();
  }

  return withCollectionContext(
    collectionId,
    async (tx) => {
      const colResult = await tx.execute<Record<string, unknown>>(sql`
        SELECT id, terrain_seed, accepting_gifts, gift_count, max_gifts, archived_at, NOW() AS server_now
        FROM collections
        WHERE id = ${collectionId}::uuid
        FOR UPDATE
      `);

      const col = colResult.rows[0] as LockedCollectionRow | undefined;
      if (!col || col.archived_at !== null) {
        throw new CollectionNotFoundError();
      }

      const serverNow = toIsoString(col.server_now);
      const currentGiftCount = Number(col.gift_count);

      // Check idempotency key inside row lock BEFORE paused/full guards
      const existingResult = await tx.execute<Record<string, unknown>>(sql`
        SELECT id, color_key
        FROM gifts
        WHERE collection_id = ${collectionId}::uuid
          AND idempotency_key = ${input.idempotencyKey}
        LIMIT 1
      `);
      const existing = existingResult.rows[0] as ExistingGiftRow | undefined;
      if (existing) {
        return {
          replayed: true,
          serverNow,
          giftCount: currentGiftCount,
          gift: {
            id: String(existing.id),
            colorKey: String(existing.color_key) as GiftColor,
          },
        };
      }

      if (!col.accepting_gifts) {
        throw new CollectionClosedError();
      }
      if (currentGiftCount >= Number(col.max_gifts)) {
        throw new CollectionFullError();
      }

      const existingGifts = await tx
        .select({
          posX: gifts.posX,
          posZ: gifts.posZ,
          placementSeed: gifts.placementSeed,
        })
        .from(gifts)
        .where(eq(gifts.collectionId, collectionId));

      const rawPlacementSeed = hashSeed(`${collectionId}:${input.idempotencyKey}`) | 0;
      const placementSeed = rawPlacementSeed === 0 ? 0 : rawPlacementSeed;

      const placed = placeNextGift({
        terrainSeed: Number(col.terrain_seed),
        placementSeed,
        existingGifts,
      });

      const quantized = quantizeCoordinatePair(placed.posX, placed.posZ);
      const clampedRotationY = Math.min(
        ROTATION_Y_MAX,
        Math.max(ROTATION_Y_MIN, Math.fround(placed.rotationY)),
      );
      const rotationY = clampedRotationY === 0 ? 0 : clampedRotationY;

      const validated = createGiftInputSchema.parse({
        collectionId,
        idempotencyKey: input.idempotencyKey,
        colorKey: input.colorKey,
        senderName: input.senderName,
        posX: quantized.posX,
        posZ: quantized.posZ,
        rotationY,
        placementSeed,
        wishText: input.wishText,
      });

      const [inserted] = await tx
        .insert(gifts)
        .values({
          collectionId: validated.collectionId,
          idempotencyKey: validated.idempotencyKey,
          colorKey: validated.colorKey,
          senderName: validated.senderName,
          posX: validated.posX,
          posZ: validated.posZ,
          rotationY: validated.rotationY,
          placementSeed: validated.placementSeed,
        })
        .onConflictDoNothing({
          target: [gifts.collectionId, gifts.idempotencyKey],
        })
        .returning({
          id: gifts.id,
          colorKey: gifts.colorKey,
        });

      if (!inserted) {
        const raceResult = await tx.execute<Record<string, unknown>>(sql`
          SELECT id, color_key
          FROM gifts
          WHERE collection_id = ${collectionId}::uuid
            AND idempotency_key = ${input.idempotencyKey}
          LIMIT 1
        `);
        const raceRow = raceResult.rows[0] as ExistingGiftRow | undefined;
        if (!raceRow) {
          throw new Error("Gift insert conflict could not be resolved");
        }
        return {
          replayed: true,
          serverNow,
          giftCount: currentGiftCount,
          gift: {
            id: String(raceRow.id),
            colorKey: String(raceRow.color_key) as GiftColor,
          },
        };
      }

      await tx
        .update(collections)
        .set({
          giftCount: sql`${collections.giftCount} + 1`,
          updatedAt: sql`NOW()`,
        })
        .where(eq(collections.id, collectionId));

      // Plain INSERT with NO .returning() so FORCE RLS pre-unlock SELECT policy is never triggered
      await tx.insert(giftWishes).values({
        giftId: inserted.id,
        collectionId,
        wishText: validated.wishText,
      });

      return {
        replayed: false,
        serverNow,
        giftCount: currentGiftCount + 1,
        gift: {
          id: inserted.id,
          colorKey: inserted.colorKey as GiftColor,
        },
      };
    },
    customDb,
  );
}

export async function getOwnerCollectionPayload(
  collectionId: string,
  customDb: DbInstance = db,
): Promise<OwnerCollectionResponseDto | null> {
  const validCollectionId = uuidSchema.parse(collectionId);

  return withCollectionContext(
    validCollectionId,
    async (tx) => {
      const [col] = await tx
        .select({
          title: collections.title,
          publicSlug: collections.publicSlug,
          acceptingGifts: collections.acceptingGifts,
          unlockAt: collections.unlockAt,
          serverNow: sql<Date | string>`NOW()`,
          isUnlocked: sql<boolean>`${collections.unlockAt} <= NOW()`,
          terrainSeed: collections.terrainSeed,
          maxGifts: collections.maxGifts,
          giftCount: collections.giftCount,
        })
        .from(collections)
        .where(
          and(
            eq(collections.id, validCollectionId),
            isNull(collections.archivedAt),
          ),
        );

      if (!col) {
        return null;
      }

      const giftRows = await tx
        .select({
          id: gifts.id,
          colorKey: gifts.colorKey,
          senderName: gifts.senderName,
          posX: gifts.posX,
          posZ: gifts.posZ,
          rotationY: gifts.rotationY,
          placementSeed: gifts.placementSeed,
          version: gifts.version,
          openedAt: gifts.openedAt,
        })
        .from(gifts)
        .where(eq(gifts.collectionId, validCollectionId))
        .orderBy(asc(gifts.createdAt), asc(gifts.id));

      const dtoGifts: OwnerGiftItemDto[] = giftRows.map((row) => ({
        id: row.id,
        colorKey: row.colorKey as GiftColor,
        senderName: row.senderName,
        posX: row.posX,
        posZ: row.posZ,
        rotationY: row.rotationY,
        placementSeed: row.placementSeed,
        version: row.version,
        openedAt: row.openedAt ? toIsoString(row.openedAt) : null,
      }));

      return {
        collection: {
          title: col.title,
          publicSlug: col.publicSlug,
          acceptingGifts: col.acceptingGifts,
          unlockAt: toIsoString(col.unlockAt),
          serverNow: toIsoString(col.serverNow),
          isUnlocked: Boolean(col.isUnlocked),
          terrainSeed: col.terrainSeed,
          maxGifts: col.maxGifts,
          giftCount: col.giftCount,
        },
        gifts: dtoGifts,
      };
    },
    customDb,
  );
}

export async function getOwnerGiftsPayload(
  collectionId: string,
  customDb: DbInstance = db,
): Promise<OwnerGiftsListResponseDto | null> {
  const validCollectionId = uuidSchema.parse(collectionId);

  return withCollectionContext(
    validCollectionId,
    async (tx) => {
      const [col] = await tx
        .select({
          unlockAt: collections.unlockAt,
          serverNow: sql<Date | string>`NOW()`,
          isUnlocked: sql<boolean>`${collections.unlockAt} <= NOW()`,
        })
        .from(collections)
        .where(
          and(
            eq(collections.id, validCollectionId),
            isNull(collections.archivedAt),
          ),
        );

      if (!col) {
        return null;
      }

      const giftRows = await tx
        .select({
          id: gifts.id,
          colorKey: gifts.colorKey,
          senderName: gifts.senderName,
          posX: gifts.posX,
          posZ: gifts.posZ,
          rotationY: gifts.rotationY,
          placementSeed: gifts.placementSeed,
          version: gifts.version,
          openedAt: gifts.openedAt,
        })
        .from(gifts)
        .where(eq(gifts.collectionId, validCollectionId))
        .orderBy(asc(gifts.createdAt), asc(gifts.id));

      return {
        gifts: giftRows.map((row) => ({
          id: row.id,
          colorKey: row.colorKey as GiftColor,
          senderName: row.senderName,
          posX: row.posX,
          posZ: row.posZ,
          rotationY: row.rotationY,
          placementSeed: row.placementSeed,
          version: row.version,
          openedAt: row.openedAt ? toIsoString(row.openedAt) : null,
        })),
        unlockAt: toIsoString(col.unlockAt),
        serverNow: toIsoString(col.serverNow),
        isUnlocked: Boolean(col.isUnlocked),
      };
    },
    customDb,
  );
}

export interface GiftPlacementCurrent {
  id: string;
  posX: number;
  posZ: number;
  rotationY: number;
  version: number;
  serverNow: string;
}

export async function getGiftPlacementCurrent(
  collectionId: string,
  giftId: string,
  customDb: DbInstance = db,
): Promise<GiftPlacementCurrent | null> {
  const validCollectionId = uuidSchema.parse(collectionId);
  const validGiftId = uuidSchema.parse(giftId);

  return withCollectionContext(
    validCollectionId,
    async (tx) => {
      const [row] = await tx
        .select({
          id: gifts.id,
          posX: gifts.posX,
          posZ: gifts.posZ,
          rotationY: gifts.rotationY,
          version: gifts.version,
          serverNow: sql<Date | string>`NOW()`,
        })
        .from(gifts)
        .where(
          and(
            eq(gifts.id, validGiftId),
            eq(gifts.collectionId, validCollectionId),
          ),
        );

      if (!row) {
        return null;
      }

      return {
        id: row.id,
        posX: row.posX,
        posZ: row.posZ,
        rotationY: row.rotationY,
        version: row.version,
        serverNow: toIsoString(row.serverNow),
      };
    },
    customDb,
  );
}

export type OpenGiftResult =
  | {
      status: "locked";
      unlockAt: string;
      serverNow: string;
      retryAfterSeconds: number;
    }
  | {
      status: "opened";
      serverNow: string;
      gift: {
        id: string;
        colorKey: GiftColor;
        senderName: string;
        wishText: string;
        openedAt: string;
        createdAt: string;
      };
    };

export async function openGiftForOwner(
  collectionId: string,
  giftId: string,
  customDb: DbInstance = db,
): Promise<OpenGiftResult> {
  const validCollectionId = uuidSchema.parse(collectionId);
  const validGiftId = uuidSchema.parse(giftId);

  return withCollectionContext(
    validCollectionId,
    async (tx) => {
      const [col] = await tx
        .select({
          id: collections.id,
          archivedAt: collections.archivedAt,
          unlockAt: collections.unlockAt,
          serverNow: sql<Date | string>`NOW()`,
          isUnlocked: sql<boolean>`${collections.unlockAt} <= NOW()`,
        })
        .from(collections)
        .where(eq(collections.id, validCollectionId));

      if (!col || col.archivedAt !== null) {
        throw new CollectionNotFoundError();
      }

      const unlockAtIso = toIsoString(col.unlockAt);
      const serverNowIso = toIsoString(col.serverNow);

      if (!col.isUnlocked) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil(
            (new Date(unlockAtIso).getTime() -
              new Date(serverNowIso).getTime()) /
              1000,
          ),
        );
        return {
          status: "locked",
          unlockAt: unlockAtIso,
          serverNow: serverNowIso,
          retryAfterSeconds,
        };
      }

      const [updated] = await tx
        .update(gifts)
        .set({
          openedAt: sql`COALESCE(${gifts.openedAt}, NOW())`,
          updatedAt: sql`NOW()`,
        })
        .where(
          and(
            eq(gifts.id, validGiftId),
            eq(gifts.collectionId, validCollectionId),
          ),
        )
        .returning({
          id: gifts.id,
          colorKey: gifts.colorKey,
          senderName: gifts.senderName,
          openedAt: gifts.openedAt,
        });

      if (!updated) {
        throw new GiftNotFoundError();
      }

      const [wish] = await tx
        .select({
          wishText: giftWishes.wishText,
          createdAt: giftWishes.createdAt,
        })
        .from(giftWishes)
        .where(
          and(
            eq(giftWishes.giftId, validGiftId),
            eq(giftWishes.collectionId, validCollectionId),
          ),
        );

      if (!wish) {
        throw new Error("Gift wish payload unavailable");
      }

      return {
        status: "opened",
        serverNow: serverNowIso,
        gift: {
          id: updated.id,
          colorKey: updated.colorKey as GiftColor,
          senderName: updated.senderName,
          wishText: wish.wishText,
          openedAt: updated.openedAt
            ? toIsoString(updated.openedAt)
            : serverNowIso,
          createdAt: toIsoString(wish.createdAt),
        },
      };
    },
    customDb,
  );
}
