import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_GIFTS,
  GIFT_COLORS,
  GLOBAL_UNLOCK_AT_ISO,
  MAX_GIFTS_LIMIT,
  MAX_IDEMPOTENCY_KEY_LEN,
  MAX_RADIUS_BOUND,
  MAX_RADIUS_SQUARED,
  MIN_IDEMPOTENCY_KEY_LEN,
  ROTATION_Y_MAX,
  ROTATION_Y_MIN,
  R_PLAY,
  SENDER_NAME_MAX_CHARS,
  SENDER_NAME_MAX_GRAPHEMES,
  TITLE_MAX_CHARS,
  TITLE_MAX_GRAPHEMES,
  WISH_TEXT_MAX_CHARS,
  WISH_TEXT_MAX_GRAPHEMES,
} from "@/lib/constants";
import {
  generateInt32Seed,
  generateOwnerToken,
  generatePublicSlug,
  hashOwnerToken,
} from "@/lib/tokens";
import {
  colorKeySchema,
  countGraphemes,
  createCollectionInputSchema,
  createGiftInputSchema,
  idempotencyKeySchema,
  int32SeedSchema,
  ownerTokenSchema,
  placementCoordsSchema,
  publicSlugSchema,
  rotationYSchema,
  senderNameSchema,
  titleSchema,
  updateCollectionSettingsInputSchema,
  updateGiftPlacementInputSchema,
  uuidSchema,
  wishTextSchema,
} from "@/lib/validation";

const SAMPLE_UUID = "11111111-2222-4333-8444-555555555555";
const COMBINING_E = "e\u0301"; // 1 grapheme, 2 UTF-16 code units
const FAMILY_ZWJ = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}"; // 1 grapheme, 11 UTF-16 code units
const FLAG_JP = "\u{1F1EF}\u{1F1F5}"; // 1 grapheme, 4 UTF-16 code units

describe("constants invariants", () => {
  it("locks expected Day 1 domain bounds", () => {
    expect(GLOBAL_UNLOCK_AT_ISO).toBe("2026-12-31T18:30:00.000Z");
    expect(R_PLAY).toBe(15.0);
    expect(MAX_RADIUS_BOUND).toBe(15.5);
    expect(MAX_RADIUS_SQUARED).toBe(240.25);
    expect(ROTATION_Y_MIN).toBe(-3.141593);
    expect(ROTATION_Y_MAX).toBe(3.141593);
    expect(GIFT_COLORS).toEqual([
      "crimson",
      "pine",
      "midnight",
      "ivory",
      "plum",
      "slate",
    ]);
    expect(TITLE_MAX_GRAPHEMES).toBe(80);
    expect(TITLE_MAX_CHARS).toBe(240);
    expect(SENDER_NAME_MAX_GRAPHEMES).toBe(60);
    expect(SENDER_NAME_MAX_CHARS).toBe(240);
    expect(WISH_TEXT_MAX_GRAPHEMES).toBe(2000);
    expect(WISH_TEXT_MAX_CHARS).toBe(8000);
    expect(MIN_IDEMPOTENCY_KEY_LEN).toBe(16);
    expect(MAX_IDEMPOTENCY_KEY_LEN).toBe(128);
    expect(DEFAULT_MAX_GIFTS).toBe(250);
    expect(MAX_GIFTS_LIMIT).toBe(500);
  });
});

describe("Intl.Segmenter grapheme counting & text bounds", () => {
  it.each([
    { label: "ASCII", input: "abc", expected: 3 },
    { label: "combining acute", input: COMBINING_E, expected: 1 },
    { label: "ZWJ family emoji", input: FAMILY_ZWJ, expected: 1 },
    { label: "regional indicator flag", input: FLAG_JP, expected: 1 },
    {
      label: "mixed graphemes",
      input: `${FAMILY_ZWJ}${COMBINING_E}${FLAG_JP}x`,
      expected: 4,
    },
  ])("counts $label accurately ($expected graphemes)", ({ input, expected }) => {
    expect(countGraphemes(input)).toBe(expected);
  });

  it.each([
    {
      name: "titleSchema",
      schema: titleSchema,
      maxGraphemes: TITLE_MAX_GRAPHEMES,
      maxChars: TITLE_MAX_CHARS,
      validAtMaxGraphemes: COMBINING_E.repeat(80), // 80 graphemes, 160 code points
      validWithZwj: `${FAMILY_ZWJ.repeat(10)}${"a".repeat(70)}`, // 80 graphemes, 140 code points
      overGraphemeLimit: COMBINING_E.repeat(81), // 81 graphemes, 162 code points
      overCharLimitUnderGraphemes: FAMILY_ZWJ.repeat(35), // 35 graphemes, 245 code points > 240
    },
    {
      name: "senderNameSchema",
      schema: senderNameSchema,
      maxGraphemes: SENDER_NAME_MAX_GRAPHEMES,
      maxChars: SENDER_NAME_MAX_CHARS,
      validAtMaxGraphemes: COMBINING_E.repeat(60), // 60 graphemes, 120 code points
      validWithZwj: `${FAMILY_ZWJ.repeat(10)}${"b".repeat(50)}`, // 60 graphemes, 120 code points
      overGraphemeLimit: COMBINING_E.repeat(61), // 61 graphemes, 122 code points
      overCharLimitUnderGraphemes: FAMILY_ZWJ.repeat(35), // 35 graphemes, 245 code points > 240
    },
    {
      name: "wishTextSchema",
      schema: wishTextSchema,
      maxGraphemes: WISH_TEXT_MAX_GRAPHEMES,
      maxChars: WISH_TEXT_MAX_CHARS,
      validAtMaxGraphemes: COMBINING_E.repeat(2000), // 2000 graphemes, 4000 code points
      validWithZwj: `${FAMILY_ZWJ.repeat(100)}${"w".repeat(1900)}`, // 2000 graphemes, 2600 code points
      overGraphemeLimit: "a".repeat(2001), // 2001 graphemes
      overCharLimitUnderGraphemes: FAMILY_ZWJ.repeat(1143), // 1143 graphemes, 8001 code points > 8000
    },
  ])(
    "$name enforces $maxGraphemes graphemes and $maxChars code points",
    ({
      schema,
      maxGraphemes,
      maxChars,
      validAtMaxGraphemes,
      validWithZwj,
      overGraphemeLimit,
      overCharLimitUnderGraphemes,
    }) => {
      expect(countGraphemes(validAtMaxGraphemes)).toBe(maxGraphemes);
      expect([...validAtMaxGraphemes].length).toBeLessThanOrEqual(maxChars);
      expect(schema.safeParse(validAtMaxGraphemes).success).toBe(true);

      expect(countGraphemes(validWithZwj)).toBe(maxGraphemes);
      expect([...validWithZwj].length).toBeLessThanOrEqual(maxChars);
      expect(schema.safeParse(validWithZwj).success).toBe(true);

      expect(schema.safeParse("  hello  ").data).toBe("hello");
      expect(schema.safeParse("   ").success).toBe(false);
      expect(schema.safeParse("").success).toBe(false);

      expect(countGraphemes(overGraphemeLimit)).toBe(maxGraphemes + 1);
      expect(schema.safeParse(overGraphemeLimit).success).toBe(false);

      expect(countGraphemes(overCharLimitUnderGraphemes)).toBeLessThanOrEqual(
        maxGraphemes,
      );
      expect([...overCharLimitUnderGraphemes].length).toBeGreaterThan(maxChars);
      expect(schema.safeParse(overCharLimitUnderGraphemes).success).toBe(false);
    },
  );
});

describe("spatial, rotation, color, and idempotency schemas", () => {
  // Exact float64 radius=15.5 at x=5 -> z=sqrt(240.25-25) rounds UP in float32 (Math.fround)
  // causing Math.fround(5)^2 + Math.fround(z)^2 = 240.25000800305952 > 240.25.
  const float32OverflowZ = Math.sqrt(240.25 - 25);

  it.each([
    { posX: 0, posZ: 0, expected: true, reason: "origin" },
    { posX: 15, posZ: 0, expected: true, reason: "225 <= 240.25" },
    { posX: 15.5, posZ: 0, expected: true, reason: "exact +X boundary" },
    { posX: 0, posZ: -15.5, expected: true, reason: "exact -Z boundary" },
    { posX: 10.96, posZ: 10.96, expected: true, reason: "240.2432 <= 240.25" },
    { posX: 11, posZ: 11, expected: false, reason: "242 > 240.25" },
    { posX: 15.51, posZ: 0, expected: false, reason: "exceeds axis bound 15.5" },
    { posX: 0, posZ: -15.51, expected: false, reason: "exceeds negative axis bound" },
    {
      posX: 5,
      posZ: float32OverflowZ,
      expected: false,
      reason: "Math.fround float32 rounding exceeds 240.25",
    },
    { posX: Number.NaN, posZ: 0, expected: false, reason: "NaN rejected" },
    { posX: Number.POSITIVE_INFINITY, posZ: 0, expected: false, reason: "Infinity rejected" },
  ])("placementCoordsSchema ($posX, $posZ) -> $expected ($reason)", ({ posX, posZ, expected }) => {
    expect(placementCoordsSchema.safeParse({ posX, posZ }).success).toBe(expected);
  });

  it.each([
    { value: -3.141593, expected: true },
    { value: 0, expected: true },
    { value: 3.141593, expected: true },
    { value: -3.141594, expected: false },
    { value: 3.141594, expected: false },
    { value: Number.NaN, expected: false },
  ])("rotationYSchema($value) -> $expected", ({ value, expected }) => {
    expect(rotationYSchema.safeParse(value).success).toBe(expected);
  });

  it("validates all 6 GIFT_COLORS and rejects unknown colors", () => {
    for (const color of GIFT_COLORS) {
      expect(colorKeySchema.safeParse(color).success).toBe(true);
    }
    for (const invalid of ["gold", "emerald", "CRIMSON", "", "silver"]) {
      expect(colorKeySchema.safeParse(invalid).success).toBe(false);
    }
  });

  it.each([
    { key: "a".repeat(16), expected: true },
    { key: "b".repeat(128), expected: true },
    { key: "a".repeat(15), expected: false },
    { key: "b".repeat(129), expected: false },
    { key: "", expected: false },
  ])("idempotencyKeySchema length $key.length -> $expected", ({ key, expected }) => {
    expect(idempotencyKeySchema.safeParse(key).success).toBe(expected);
  });
});

describe("compound input schemas", () => {
  it("validates createCollectionInputSchema defaults and maxGifts bounds", () => {
    const minimal = createCollectionInputSchema.parse({ title: "NY 2027" });
    expect(minimal.maxGifts).toBe(250);
    expect(minimal.terrainSeed).toBeUndefined();

    expect(
      createCollectionInputSchema.safeParse({
        title: "Full",
        terrainSeed: 42,
        maxGifts: 500,
      }).success,
    ).toBe(true);
    expect(
      createCollectionInputSchema.safeParse({ title: "Low", maxGifts: 0 }).success,
    ).toBe(false);
    expect(
      createCollectionInputSchema.safeParse({ title: "High", maxGifts: 501 }).success,
    ).toBe(false);
    expect(
      int32SeedSchema.safeParse(2147483648).success,
    ).toBe(false);
    expect(
      int32SeedSchema.safeParse(-2147483648).success,
    ).toBe(true);
  });

  it("validates createGiftInputSchema and updateGiftPlacementInputSchema radial bounds", () => {
    const validCreate = {
      collectionId: SAMPLE_UUID,
      idempotencyKey: "idem-key-1234567890",
      colorKey: "crimson" as const,
      senderName: "Alice",
      posX: 15,
      posZ: 0,
      placementSeed: 99,
      wishText: "Best wishes!",
    };
    const parsed = createGiftInputSchema.parse(validCreate);
    expect(parsed.rotationY).toBe(0);

    expect(
      createGiftInputSchema.safeParse({ ...validCreate, posX: 11, posZ: 11 }).success,
    ).toBe(false);

    expect(
      updateGiftPlacementInputSchema.safeParse({
        collectionId: SAMPLE_UUID,
        giftId: SAMPLE_UUID,
        expectedVersion: 1,
        posX: 15,
        posZ: 0,
        rotationY: 1.5,
      }).success,
    ).toBe(true);

    expect(
      updateGiftPlacementInputSchema.safeParse({
        collectionId: SAMPLE_UUID,
        giftId: SAMPLE_UUID,
        expectedVersion: 0,
        posX: 0,
        posZ: 0,
        rotationY: 0,
      }).success,
    ).toBe(false);

    expect(
      updateGiftPlacementInputSchema.safeParse({
        collectionId: SAMPLE_UUID,
        giftId: SAMPLE_UUID,
        expectedVersion: 1,
        posX: 11,
        posZ: 11,
        rotationY: 0,
      }).success,
    ).toBe(false);
  });

  it("requires at least one mutable field in updateCollectionSettingsInputSchema", () => {
    expect(
      updateCollectionSettingsInputSchema.safeParse({
        collectionId: SAMPLE_UUID,
      }).success,
    ).toBe(false);

    expect(
      updateCollectionSettingsInputSchema.safeParse({
        collectionId: SAMPLE_UUID,
        acceptingGifts: false,
      }).success,
    ).toBe(true);
  });
});

describe("token utilities", () => {
  it("generates valid 22-char base64url public slugs", () => {
    const slugs = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const slug = generatePublicSlug();
      expect(slug).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(publicSlugSchema.safeParse(slug).success).toBe(true);
      slugs.add(slug);
    }
    expect(slugs.size).toBe(20);
  });

  it("generates 256-bit owner tokens and deterministic 32-byte SHA-256 hashes", () => {
    const tokenA = generateOwnerToken();
    const tokenB = generateOwnerToken();

    expect(tokenA).not.toBe(tokenB);
    expect(ownerTokenSchema.safeParse(tokenA).success).toBe(true);
    expect(uuidSchema.safeParse(SAMPLE_UUID).success).toBe(true);

    const hashA1 = hashOwnerToken(tokenA);
    const hashA2 = hashOwnerToken(tokenA);
    const hashB = hashOwnerToken(tokenB);

    expect(Buffer.isBuffer(hashA1)).toBe(true);
    expect(hashA1.length).toBe(32);
    expect(hashA1.equals(hashA2)).toBe(true);
    expect(hashA1.equals(hashB)).toBe(false);
  });

  it("generates valid signed 32-bit integer seeds", () => {
    for (let i = 0; i < 20; i++) {
      const seed = generateInt32Seed();
      expect(int32SeedSchema.safeParse(seed).success).toBe(true);
    }
  });
});
