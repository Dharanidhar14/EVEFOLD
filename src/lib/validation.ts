import { z } from "zod";
import {
  DEFAULT_MAX_GIFTS,
  GIFT_COLORS,
  MAX_GIFTS_LIMIT,
  MAX_IDEMPOTENCY_KEY_LEN,
  MAX_RADIUS_BOUND,
  MAX_RADIUS_SQUARED,
  MIN_IDEMPOTENCY_KEY_LEN,
  ROTATION_Y_MAX,
  ROTATION_Y_MIN,
  SENDER_NAME_MAX_CHARS,
  SENDER_NAME_MAX_GRAPHEMES,
  TITLE_MAX_CHARS,
  TITLE_MAX_GRAPHEMES,
  WISH_TEXT_MAX_CHARS,
  WISH_TEXT_MAX_GRAPHEMES,
} from "./constants";

const graphemeSegmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

export function countGraphemes(value: string): number {
  let count = 0;
  for (const _ of graphemeSegmenter.segment(value)) {
    count++;
  }
  return count;
}

function validateRadialBounds(
  val: { posX: number; posZ: number },
  ctx: z.RefinementCtx,
): void {
  const doubleSq = val.posX * val.posX + val.posZ * val.posZ;
  const fx = Math.fround(val.posX);
  const fz = Math.fround(val.posZ);
  const float32Sq = fx * fx + fz * fz;

  if (doubleSq > MAX_RADIUS_SQUARED || float32Sq > MAX_RADIUS_SQUARED) {
    ctx.addIssue({
      code: "custom",
      message: `Placement coordinates must satisfy posX^2 + posZ^2 <= ${MAX_RADIUS_SQUARED}`,
      path: ["posX"],
    });
  }
}

export const uuidSchema = z.uuid();

export const publicSlugSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);

export const ownerTokenSchema = z.string().min(32).max(128);

export const colorKeySchema = z.enum(GIFT_COLORS);

export const idempotencyKeySchema = z
  .string()
  .min(MIN_IDEMPOTENCY_KEY_LEN)
  .max(MAX_IDEMPOTENCY_KEY_LEN);

export const titleSchema = z
  .string()
  .trim()
  .min(1)
  .max(TITLE_MAX_CHARS)
  .refine((s) => countGraphemes(s) <= TITLE_MAX_GRAPHEMES, {
    message: `Title must be at most ${TITLE_MAX_GRAPHEMES} graphemes`,
  });

export const senderNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(SENDER_NAME_MAX_CHARS)
  .refine((s) => countGraphemes(s) <= SENDER_NAME_MAX_GRAPHEMES, {
    message: `Sender name must be at most ${SENDER_NAME_MAX_GRAPHEMES} graphemes`,
  });

export const wishTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(WISH_TEXT_MAX_CHARS)
  .refine((s) => countGraphemes(s) <= WISH_TEXT_MAX_GRAPHEMES, {
    message: `Wish text must be at most ${WISH_TEXT_MAX_GRAPHEMES} graphemes`,
  });

export const placementCoordsSchema = z
  .object({
    posX: z.number().finite().min(-MAX_RADIUS_BOUND).max(MAX_RADIUS_BOUND),
    posZ: z.number().finite().min(-MAX_RADIUS_BOUND).max(MAX_RADIUS_BOUND),
  })
  .superRefine(validateRadialBounds);

export const rotationYSchema = z
  .number()
  .finite()
  .min(ROTATION_Y_MIN)
  .max(ROTATION_Y_MAX);

export const int32SeedSchema = z.number().int().min(-2147483648).max(2147483647);

export const createCollectionInputSchema = z.object({
  title: titleSchema,
  terrainSeed: int32SeedSchema.optional(),
  maxGifts: z
    .number()
    .int()
    .min(1)
    .max(MAX_GIFTS_LIMIT)
    .default(DEFAULT_MAX_GIFTS),
});

export const createGiftInputSchema = z
  .object({
    collectionId: uuidSchema,
    idempotencyKey: idempotencyKeySchema,
    colorKey: colorKeySchema,
    senderName: senderNameSchema,
    posX: z.number().finite().min(-MAX_RADIUS_BOUND).max(MAX_RADIUS_BOUND),
    posZ: z.number().finite().min(-MAX_RADIUS_BOUND).max(MAX_RADIUS_BOUND),
    rotationY: rotationYSchema.default(0),
    placementSeed: int32SeedSchema,
    wishText: wishTextSchema,
  })
  .superRefine(validateRadialBounds);

export const updateGiftPlacementInputSchema = z
  .object({
    collectionId: uuidSchema,
    giftId: uuidSchema,
    expectedVersion: z.number().int().min(1),
    posX: z.number().finite().min(-MAX_RADIUS_BOUND).max(MAX_RADIUS_BOUND),
    posZ: z.number().finite().min(-MAX_RADIUS_BOUND).max(MAX_RADIUS_BOUND),
    rotationY: rotationYSchema,
  })
  .superRefine(validateRadialBounds);

export const updateCollectionSettingsInputSchema = z
  .object({
    collectionId: uuidSchema,
    title: titleSchema.optional(),
    acceptingGifts: z.boolean().optional(),
    archivedAt: z.date().nullable().optional(),
  })
  .refine(
    (v) =>
      v.title !== undefined ||
      v.acceptingGifts !== undefined ||
      v.archivedAt !== undefined,
    {
      message: "At least one setting field must be provided",
    },
  );

export type CreateCollectionInput = z.input<typeof createCollectionInputSchema>;
export type CreateGiftInput = z.input<typeof createGiftInputSchema>;
export type UpdateGiftPlacementInput = z.input<
  typeof updateGiftPlacementInputSchema
>;
export type UpdateCollectionSettingsInput = z.input<
  typeof updateCollectionSettingsInputSchema
>;
