import "server-only";

import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { GiftColor } from "@/lib/constants";
import {
  generateInt32Seed,
  generateOwnerToken,
  generatePublicSlug,
  hashesEqual,
  hashOwnerToken,
} from "@/lib/tokens";
import {
  type CreateCollectionInput,
  createCollectionInputSchema,
  type CreateGiftInput,
  createGiftInputSchema,
  ownerTokenSchema,
  publicSlugSchema,
  type UpdateCollectionSettingsInput,
  updateCollectionSettingsInputSchema,
  type UpdateGiftPlacementInput,
  updateGiftPlacementInputSchema,
  uuidSchema,
} from "@/lib/validation";
import { withCollectionContext } from "./context";
import { db, type DbInstance } from "./index";
import { collections, gifts, giftWishes } from "./schema";

export class CollectionNotFoundError extends Error {
  constructor(message = "Collection not found") {
    super(message);
    this.name = "CollectionNotFoundError";
  }
}

export class CollectionClosedError extends Error {
  constructor(message = "Collection is not accepting gifts") {
    super(message);
    this.name = "CollectionClosedError";
  }
}

export class CollectionFullError extends Error {
  constructor(message = "Collection has reached its maximum gift capacity") {
    super(message);
    this.name = "CollectionFullError";
  }
}

export class DuplicateIdempotencyKeyError extends Error {
  constructor(message = "Duplicate idempotency key for collection") {
    super(message);
    this.name = "DuplicateIdempotencyKeyError";
  }
}

export class GiftNotFoundError extends Error {
  constructor(message = "Gift not found") {
    super(message);
    this.name = "GiftNotFoundError";
  }
}

export class VersionConflictError extends Error {
  constructor(message = "Gift placement version conflict") {
    super(message);
    this.name = "VersionConflictError";
  }
}

export class CollectionLockedError extends Error {
  constructor(message = "Collection has not reached its unlock timestamp") {
    super(message);
    this.name = "CollectionLockedError";
  }
}

export interface PgErrorInfo {
  code?: string;
  constraint?: string;
}

export function extractPgError(err: unknown): PgErrorInfo | null {
  let current: unknown = err;
  for (let depth = 0; depth <= 5 && current !== null && typeof current === "object"; depth++) {
    const record = current as Record<string, unknown>;
    if (typeof record.code === "string") {
      return {
        code: record.code,
        ...(typeof record.constraint === "string"
          ? { constraint: record.constraint }
          : {}),
      };
    }
    current = record.cause;
  }
  return null;
}

export interface CollectionDto {
  id: string;
  publicSlug: string;
  title: string;
  acceptingGifts: boolean;
  unlockAt: string;
  terrainSeed: number;
  maxGifts: number;
  giftCount: number;
}

export interface CreateCollectionResult {
  collection: CollectionDto;
  ownerToken: string;
}

export interface PublicCollectionDto {
  title: string;
  unlockAt: string;
  serverNow: string;
  isUnlocked: boolean;
  giftCount: number;
  maxGifts: number;
  acceptingGifts: boolean;
}

export interface CreatedGiftDto {
  id: string;
  collectionId: string;
  colorKey: GiftColor;
  posX: number;
  posZ: number;
  rotationY: number;
  placementSeed: number;
  version: number;
}

export interface OwnerGiftLockedDto {
  id: string;
  colorKey: GiftColor;
  senderName: string;
  posX: number;
  posZ: number;
  rotationY: number;
  placementSeed: number;
  version: number;
  openedAt: Date | null;
}

export interface OwnerGiftUnlockedDto extends OwnerGiftLockedDto {
  wishText: string | null;
}

export type OwnerCollectionResult =
  | {
      collection: CollectionDto & { isUnlocked: false };
      gifts: OwnerGiftLockedDto[];
    }
  | {
      collection: CollectionDto & { isUnlocked: true };
      gifts: OwnerGiftUnlockedDto[];
    };

export interface UpdatedGiftPlacementDto {
  id: string;
  version: number;
  posX: number;
  posZ: number;
  rotationY: number;
}

export interface MarkGiftOpenedDto {
  id: string;
  openedAt: Date | null;
}

export interface UpdatedCollectionSettingsDto extends CollectionDto {
  archivedAt: Date | null;
}

const MAX_SLUG_RETRIES = 3;

interface InsertedCollectionRow {
  id: string;
  public_slug: string;
  title: string;
  accepting_gifts: boolean;
  unlock_at: Date | string;
  terrain_seed: number;
  max_gifts: number;
  gift_count: number;
}

interface PublicCollectionRow {
  title: string;
  unlock_at: Date | string;
  server_now: Date | string;
  is_unlocked: boolean;
  gift_count: number;
  max_gifts: number;
  accepting_gifts: boolean;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(String(value)).toISOString();
}

export async function createCollection(
  input: CreateCollectionInput,
  customDb: DbInstance = db,
): Promise<CreateCollectionResult> {
  const parsed = createCollectionInputSchema.parse(input);
  const ownerToken = generateOwnerToken();
  const ownerTokenHash = hashOwnerToken(ownerToken);
  const terrainSeed = parsed.terrainSeed ?? generateInt32Seed();

  for (let attempt = 0; attempt < MAX_SLUG_RETRIES; attempt++) {
    const id = randomUUID();
    const publicSlug = generatePublicSlug();
    try {
      const result = await withCollectionContext(
        id,
        async (tx) =>
          tx.execute<Record<string, unknown>>(sql`
            INSERT INTO collections (id, public_slug, owner_token_hash, title, terrain_seed, max_gifts)
            VALUES (${id}::uuid, ${publicSlug}, ${ownerTokenHash}::bytea, ${parsed.title}, ${terrainSeed}, ${parsed.maxGifts})
            RETURNING id, public_slug, title, accepting_gifts, unlock_at, terrain_seed, max_gifts, gift_count
          `),
        customDb,
      );

      const row = result.rows[0] as InsertedCollectionRow | undefined;
      if (!row) {
        throw new Error("Failed to insert collection");
      }

      return {
        collection: {
          id: String(row.id),
          publicSlug: String(row.public_slug),
          title: String(row.title),
          acceptingGifts: Boolean(row.accepting_gifts),
          unlockAt: toIsoString(row.unlock_at),
          terrainSeed: Number(row.terrain_seed),
          maxGifts: Number(row.max_gifts),
          giftCount: Number(row.gift_count),
        },
        ownerToken,
      };
    } catch (err) {
      const pgErr = extractPgError(err);
      const isSlugCollision =
        pgErr?.code === "23505" &&
        (pgErr.constraint === undefined ||
          pgErr.constraint.includes("public_slug"));
      if (isSlugCollision && attempt < MAX_SLUG_RETRIES - 1) {
        continue;
      }
      throw err;
    }
  }

  throw new Error("Exhausted public_slug collision retries");
}

export async function getPublicCollectionBySlug(
  publicSlug: string,
  customDb: DbInstance = db,
): Promise<PublicCollectionDto | null> {
  const validSlug = publicSlugSchema.parse(publicSlug);

  const result = await customDb.execute<Record<string, unknown>>(sql`
    SELECT title, unlock_at, server_now, is_unlocked, gift_count, max_gifts, accepting_gifts
    FROM public.get_public_collection_by_slug(${validSlug})
  `);

  const row = result.rows[0] as PublicCollectionRow | undefined;
  if (!row) {
    return null;
  }

  return {
    title: String(row.title),
    unlockAt: toIsoString(row.unlock_at),
    serverNow: toIsoString(row.server_now),
    isUnlocked: Boolean(row.is_unlocked),
    giftCount: Number(row.gift_count),
    maxGifts: Number(row.max_gifts),
    acceptingGifts: Boolean(row.accepting_gifts),
  };
}

export async function resolveCollectionIdBySlug(
  publicSlug: string,
  customDb: DbInstance = db,
): Promise<string | null> {
  const validSlug = publicSlugSchema.parse(publicSlug);

  const result = await customDb.execute<Record<string, unknown>>(sql`
    SELECT public.resolve_collection_id_by_slug(${validSlug}) AS id
  `);

  const id = result.rows[0]?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export async function verifyOwnerToken(
  ownerToken: string,
  customDb: DbInstance = db,
): Promise<string | null> {
  const validToken = ownerTokenSchema.parse(ownerToken);
  const tokenHash = hashOwnerToken(validToken);

  const result = await customDb.execute<Record<string, unknown>>(sql`
    SELECT public.verify_owner_token(${tokenHash}::bytea) AS id
  `);

  const id = result.rows[0]?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export async function rotateOwnerToken(
  collectionId: string,
  currentOwnerToken: string,
  customDb: DbInstance = db,
): Promise<{ ownerToken: string } | null> {
  const validCollectionId = uuidSchema.parse(collectionId);
  const validCurrentToken = ownerTokenSchema.parse(currentOwnerToken);
  const currentHash = hashOwnerToken(validCurrentToken);
  const newOwnerToken = generateOwnerToken();
  const newHash = hashOwnerToken(newOwnerToken);

  if (hashesEqual(currentHash, newHash)) {
    throw new Error("Generated owner token digest collided with current digest");
  }

  return withCollectionContext(
    validCollectionId,
    async (tx) => {
      const result = await tx.execute<Record<string, unknown>>(sql`
        SELECT public.rotate_owner_token(${validCollectionId}::uuid, ${currentHash}::bytea, ${newHash}::bytea) AS rotated
      `);

      return result.rows[0]?.rotated === true
        ? { ownerToken: newOwnerToken }
        : null;
    },
    customDb,
  );
}

export async function createGift(
  input: CreateGiftInput,
  customDb: DbInstance = db,
): Promise<CreatedGiftDto> {
  const parsed = createGiftInputSchema.parse(input);

  return withCollectionContext(
    parsed.collectionId,
    async (tx) => {
      const [col] = await tx
        .select({
          id: collections.id,
          acceptingGifts: collections.acceptingGifts,
          giftCount: collections.giftCount,
          maxGifts: collections.maxGifts,
          archivedAt: collections.archivedAt,
        })
        .from(collections)
        .where(eq(collections.id, parsed.collectionId))
        .for("update");

      if (!col || col.archivedAt !== null) {
        throw new CollectionNotFoundError();
      }

      const [existingGift] = await tx
        .select({ id: gifts.id })
        .from(gifts)
        .where(
          and(
            eq(gifts.collectionId, parsed.collectionId),
            eq(gifts.idempotencyKey, parsed.idempotencyKey),
          ),
        )
        .limit(1);

      if (existingGift) {
        throw new DuplicateIdempotencyKeyError();
      }

      if (!col.acceptingGifts) {
        throw new CollectionClosedError();
      }
      if (col.giftCount >= col.maxGifts) {
        throw new CollectionFullError();
      }

      let insertedGift: CreatedGiftDto | undefined;
      try {
        const [row] = await tx
          .insert(gifts)
          .values({
            collectionId: parsed.collectionId,
            idempotencyKey: parsed.idempotencyKey,
            colorKey: parsed.colorKey,
            senderName: parsed.senderName,
            posX: parsed.posX,
            posZ: parsed.posZ,
            rotationY: parsed.rotationY,
            placementSeed: parsed.placementSeed,
          })
          .onConflictDoNothing({
            target: [gifts.collectionId, gifts.idempotencyKey],
          })
          .returning({
            id: gifts.id,
            collectionId: gifts.collectionId,
            colorKey: gifts.colorKey,
            posX: gifts.posX,
            posZ: gifts.posZ,
            rotationY: gifts.rotationY,
            placementSeed: gifts.placementSeed,
            version: gifts.version,
          });

        if (row) {
          insertedGift = {
            ...row,
            colorKey: row.colorKey as GiftColor,
          };
        }
      } catch (err) {
        const pgErr = extractPgError(err);
        if (
          pgErr?.code === "23505" &&
          pgErr.constraint === "gifts_collection_id_idempotency_key_unique"
        ) {
          throw new DuplicateIdempotencyKeyError();
        }
        throw err;
      }

      if (!insertedGift) {
        throw new DuplicateIdempotencyKeyError();
      }

      await tx
        .update(collections)
        .set({
          giftCount: sql`${collections.giftCount} + 1`,
          updatedAt: sql`NOW()`,
        })
        .where(eq(collections.id, parsed.collectionId));

      // Plain INSERT without .returning() so pre-unlock RLS SELECT policy is not triggered.
      await tx.insert(giftWishes).values({
        giftId: insertedGift.id,
        collectionId: parsed.collectionId,
        wishText: parsed.wishText,
      });

      return insertedGift;
    },
    customDb,
  );
}

export async function getCollectionByOwnerToken(
  ownerToken: string,
  customDb: DbInstance = db,
): Promise<OwnerCollectionResult | null> {
  const collectionId = await verifyOwnerToken(ownerToken, customDb);
  if (!collectionId) {
    return null;
  }

  return withCollectionContext(
    collectionId,
    async (tx) => {
      const [col] = await tx
        .select({
          id: collections.id,
          publicSlug: collections.publicSlug,
          title: collections.title,
          acceptingGifts: collections.acceptingGifts,
          unlockAt: collections.unlockAt,
          terrainSeed: collections.terrainSeed,
          maxGifts: collections.maxGifts,
          giftCount: collections.giftCount,
          isUnlocked: sql<boolean>`${collections.unlockAt} <= NOW()`,
        })
        .from(collections)
        .where(
          and(
            eq(collections.id, collectionId),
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
        .where(eq(gifts.collectionId, col.id))
        .orderBy(asc(gifts.createdAt), asc(gifts.id));

      const baseGifts: OwnerGiftLockedDto[] = giftRows.map((row) => ({
        ...row,
        colorKey: row.colorKey as GiftColor,
      }));

      const collectionDto: CollectionDto = {
        id: col.id,
        publicSlug: col.publicSlug,
        title: col.title,
        acceptingGifts: col.acceptingGifts,
        unlockAt: col.unlockAt.toISOString(),
        terrainSeed: col.terrainSeed,
        maxGifts: col.maxGifts,
        giftCount: col.giftCount,
      };

      if (!col.isUnlocked) {
        return {
          collection: {
            ...collectionDto,
            isUnlocked: false,
          },
          gifts: baseGifts,
        };
      }

      const wishRows = await tx
        .select({
          giftId: giftWishes.giftId,
          wishText: giftWishes.wishText,
        })
        .from(giftWishes)
        .where(eq(giftWishes.collectionId, col.id));

      const wishMap = new Map<string, string>();
      for (const wish of wishRows) {
        wishMap.set(wish.giftId, wish.wishText);
      }

      const unlockedGifts: OwnerGiftUnlockedDto[] = baseGifts.map((gift) => ({
        ...gift,
        wishText: wishMap.get(gift.id) ?? null,
      }));

      return {
        collection: {
          ...collectionDto,
          isUnlocked: true,
        },
        gifts: unlockedGifts,
      };
    },
    customDb,
  );
}

export async function updateGiftPlacement(
  input: UpdateGiftPlacementInput,
  customDb: DbInstance = db,
): Promise<UpdatedGiftPlacementDto> {
  const parsed = updateGiftPlacementInputSchema.parse(input);

  return withCollectionContext(
    parsed.collectionId,
    async (tx) => {
      const [col] = await tx
        .select({ id: collections.id })
        .from(collections)
        .where(
          and(
            eq(collections.id, parsed.collectionId),
            isNull(collections.archivedAt),
          ),
        );

      if (!col) {
        throw new CollectionNotFoundError();
      }

      const [updated] = await tx
        .update(gifts)
        .set({
          posX: parsed.posX,
          posZ: parsed.posZ,
          rotationY: parsed.rotationY,
          version: sql`${gifts.version} + 1`,
          updatedAt: sql`NOW()`,
        })
        .where(
          and(
            eq(gifts.id, parsed.giftId),
            eq(gifts.collectionId, parsed.collectionId),
            eq(gifts.version, parsed.expectedVersion),
          ),
        )
        .returning({
          id: gifts.id,
          version: gifts.version,
          posX: gifts.posX,
          posZ: gifts.posZ,
          rotationY: gifts.rotationY,
        });

      if (!updated) {
        const [existing] = await tx
          .select({ id: gifts.id })
          .from(gifts)
          .where(
            and(
              eq(gifts.id, parsed.giftId),
              eq(gifts.collectionId, parsed.collectionId),
            ),
          );

        if (!existing) {
          throw new GiftNotFoundError();
        }
        throw new VersionConflictError();
      }

      return updated;
    },
    customDb,
  );
}

export async function markGiftOpened(
  collectionId: string,
  giftId: string,
  customDb: DbInstance = db,
): Promise<MarkGiftOpenedDto> {
  const validCollectionId = uuidSchema.parse(collectionId);
  const validGiftId = uuidSchema.parse(giftId);

  return withCollectionContext(
    validCollectionId,
    async (tx) => {
      const [col] = await tx
        .select({
          id: collections.id,
          archivedAt: collections.archivedAt,
          isUnlocked: sql<boolean>`${collections.unlockAt} <= NOW()`,
        })
        .from(collections)
        .where(eq(collections.id, validCollectionId));

      if (!col || col.archivedAt !== null) {
        throw new CollectionNotFoundError();
      }
      if (!col.isUnlocked) {
        throw new CollectionLockedError();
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
          openedAt: gifts.openedAt,
        });

      if (!updated) {
        throw new GiftNotFoundError();
      }

      return updated;
    },
    customDb,
  );
}

export async function updateCollectionSettings(
  input: UpdateCollectionSettingsInput,
  customDb: DbInstance = db,
): Promise<UpdatedCollectionSettingsDto> {
  const parsed = updateCollectionSettingsInputSchema.parse(input);

  const updates: {
    title?: string;
    acceptingGifts?: boolean;
    archivedAt?: Date | null;
    updatedAt: ReturnType<typeof sql>;
  } = {
    updatedAt: sql`NOW()`,
  };

  if (parsed.title !== undefined) {
    updates.title = parsed.title;
  }
  if (parsed.acceptingGifts !== undefined) {
    updates.acceptingGifts = parsed.acceptingGifts;
  }
  if (parsed.archivedAt !== undefined) {
    updates.archivedAt = parsed.archivedAt;
  }

  return withCollectionContext(
    parsed.collectionId,
    async (tx) => {
      const [updated] = await tx
        .update(collections)
        .set(updates)
        .where(
          and(
            eq(collections.id, parsed.collectionId),
            isNull(collections.archivedAt),
          ),
        )
        .returning({
          id: collections.id,
          publicSlug: collections.publicSlug,
          title: collections.title,
          acceptingGifts: collections.acceptingGifts,
          unlockAt: collections.unlockAt,
          terrainSeed: collections.terrainSeed,
          maxGifts: collections.maxGifts,
          giftCount: collections.giftCount,
          archivedAt: collections.archivedAt,
        });

      if (!updated) {
        throw new CollectionNotFoundError();
      }

      return {
        ...updated,
        unlockAt: updated.unlockAt.toISOString(),
      };
    },
    customDb,
  );
}
