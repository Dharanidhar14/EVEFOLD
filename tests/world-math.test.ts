import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_GIFTS,
  GIFT_COLORS,
  MAX_GIFTS_LIMIT,
  MAX_RADIUS_BOUND,
  MAX_RADIUS_SQUARED,
  ROTATION_Y_MAX,
  ROTATION_Y_MIN,
  R_PLAY,
} from "@/lib/constants";
import {
  createGiftInputSchema,
  int32SeedSchema,
  placementCoordsSchema,
} from "@/lib/validation";
import {
  BEST_CANDIDATE_COUNT,
  DEFAULT_GIFT_GAP,
  DEFAULT_GIFT_RADIUS,
  DEFAULT_TREE_COUNT,
  DRAG_SEPARATION_MAX_ITERATIONS,
  MAX_GIFT_RADIUS,
  MAX_PLACEMENT_SLOPE_RAD,
  MAX_WALKABLE_SLOPE_RAD,
  MIN_GIFT_RADIUS,
  TERRAIN_BOWL_RADIUS,
  TREE_CLEARANCE_MARGIN,
  TREE_RING_MAX_RADIUS,
  TREE_RING_MIN_RADIUS,
  clampToRadialBounds,
  computeGiftDistance,
  deriveSeed,
  generateGiftRotationY,
  generateTreeObstacles,
  getGiftFootprintRadius,
  getGroundHeight,
  getGroundNormal,
  getMinimumGiftSeparation,
  hashSeed,
  isWithinRadialBounds,
  mulberry32,
  placeNextGift,
  randomRange,
  resolveDragSeparation,
  resolveGiftRadius,
  sampleTerrain,
  scatterGifts,
  validateGiftPlacement,
  validateRadialPosition,
} from "@/lib/world";
import type { GiftCircle, PlacedGift, TreeObstacle } from "@/lib/world";

const SAMPLE_UUID = "11111111-2222-4333-8444-555555555555";
const FLOAT32_OVERFLOW_Z = Math.sqrt(MAX_RADIUS_SQUARED - 25);

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function assertValidPlacedGift(
  gift: PlacedGift,
  terrainSeed: number,
  obstacles: ReadonlyArray<TreeObstacle>,
): void {
  const f64Sq = gift.posX * gift.posX + gift.posZ * gift.posZ;
  const fx = Math.fround(gift.posX);
  const fz = Math.fround(gift.posZ);
  const f32Sq = fx * fx + fz * fz;

  expect(Number.isFinite(gift.posX)).toBe(true);
  expect(Number.isFinite(gift.posZ)).toBe(true);
  expect(f64Sq).toBeLessThanOrEqual(MAX_RADIUS_SQUARED);
  expect(f32Sq).toBeLessThanOrEqual(MAX_RADIUS_SQUARED);
  expect(Math.hypot(gift.posX, gift.posZ)).toBeLessThanOrEqual(R_PLAY);
  expect(isWithinRadialBounds(gift.posX, gift.posZ)).toBe(true);

  expect(gift.rotationY).toBeGreaterThanOrEqual(ROTATION_Y_MIN);
  expect(gift.rotationY).toBeLessThanOrEqual(ROTATION_Y_MAX);
  expect(Math.fround(gift.rotationY)).toBe(gift.rotationY);
  expect(int32SeedSchema.safeParse(gift.placementSeed).success).toBe(true);

  expect(
    placementCoordsSchema.safeParse({ posX: gift.posX, posZ: gift.posZ }).success,
  ).toBe(true);

  const terrain = sampleTerrain(gift.posX, gift.posZ, terrainSeed);
  expect(terrain.slopeAngle).toBeLessThanOrEqual(MAX_PLACEMENT_SLOPE_RAD);
  expect(gift.groundY).toBe(terrain.height);
  expect(gift.normal).toEqual(terrain.normal);

  for (const tree of obstacles) {
    const dist = Math.hypot(gift.posX - tree.x, gift.posZ - tree.z);
    expect(dist).toBeGreaterThanOrEqual(
      tree.clearanceRadius + gift.radius + TREE_CLEARANCE_MARGIN - 1e-12,
    );
  }
}

describe("world module constants", () => {
  it("re-exports canonical shared and world constants", () => {
    expect(R_PLAY).toBe(15.0);
    expect(MAX_RADIUS_BOUND).toBe(15.5);
    expect(MAX_RADIUS_SQUARED).toBe(240.25);
    expect(ROTATION_Y_MIN).toBe(-3.141593);
    expect(ROTATION_Y_MAX).toBe(3.141593);
    expect(GIFT_COLORS).toHaveLength(6);
    expect(DEFAULT_MAX_GIFTS).toBe(250);
    expect(MAX_GIFTS_LIMIT).toBe(500);

    expect(TREE_RING_MIN_RADIUS).toBe(16.0);
    expect(TREE_RING_MAX_RADIUS).toBe(27.0);
    expect(TERRAIN_BOWL_RADIUS).toBe(54.0);
    expect(DEFAULT_TREE_COUNT).toBe(32);
    expect(MAX_PLACEMENT_SLOPE_RAD).toBe(0.24);
    expect(MAX_WALKABLE_SLOPE_RAD).toBe(0.35);
    expect(DEFAULT_GIFT_RADIUS).toBe(0.48);
    expect(MIN_GIFT_RADIUS).toBe(0.42);
    expect(MAX_GIFT_RADIUS).toBe(0.54);
    expect(DEFAULT_GIFT_GAP).toBe(0.25);
    expect(TREE_CLEARANCE_MARGIN).toBe(0.15);
    expect(BEST_CANDIDATE_COUNT).toBeGreaterThanOrEqual(24);
    expect(BEST_CANDIDATE_COUNT).toBeLessThanOrEqual(32);
    expect(DRAG_SEPARATION_MAX_ITERATIONS).toBe(16);
  });
});

describe("1. PRNG and seed hashing edge cases", () => {
  it.each([0, -0, -1, -2147483648, 2147483647, 42])(
    "mulberry32(%s) is deterministic and strictly in [0, 1) over 10,000 draws",
    (seed) => {
      const rngA = mulberry32(seed);
      const rngB = mulberry32(seed);

      for (let i = 0; i < 10_000; i += 1) {
        const a = rngA();
        const b = rngB();
        expect(a).toBe(b);
        expect(Number.isFinite(a)).toBe(true);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThan(1);
      }
    },
  );

  it("treats 0 and -0 identically in mulberry32 and hashSeed", () => {
    expect(hashSeed(0)).toBe(hashSeed(-0));
    const rngZero = mulberry32(0);
    const rngNegZero = mulberry32(-0);
    for (let i = 0; i < 32; i += 1) {
      expect(rngZero()).toBe(rngNegZero());
    }
  });

  it("hashSeed produces distinct uint32 hashes and handles non-finite inputs", () => {
    const intInputs = [0, 1, -1, -2147483648, 2147483647, 42];
    const stringInputs = ["", "a", "b", "terrain-waves", "tree-ring"];
    const intHashes = intInputs.map((v) => hashSeed(v));
    const strHashes = stringInputs.map((v) => hashSeed(v));

    for (const h of [...intHashes, ...strHashes]) {
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(0xffffffff);
    }

    expect(new Set(intHashes).size).toBe(intInputs.length);
    expect(new Set(strHashes).size).toBe(stringInputs.length);

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const h = hashSeed(bad);
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(0xffffffff);

      const rng = mulberry32(bad);
      const draw = rng();
      expect(draw).toBeGreaterThanOrEqual(0);
      expect(draw).toBeLessThan(1);
    }
  });

  it("deriveSeed and randomRange are deterministic and bounded", () => {
    const s1 = deriveSeed(42, "place-gift", -2147483648);
    const s2 = deriveSeed(42, "place-gift", -2147483648);
    const s3 = deriveSeed(42, "place-gift", 2147483647);

    expect(s1).toBe(s2);
    expect(s1).not.toBe(s3);

    const rng = mulberry32(s1);
    for (let i = 0; i < 1000; i += 1) {
      const val = randomRange(rng, -3.5, 7.25);
      expect(val).toBeGreaterThanOrEqual(-3.5);
      expect(val).toBeLessThan(7.25);
    }
  });
});

describe("2. Terrain continuity, smoothness, and analytic normals", () => {
  const samplePoints: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [1e-6, -1e-6],
    [4.2, -3.7],
    [-11.5, 8.1],
    [14.9, 0],
    [0, -15.0],
    [16.5, 11.2], // perimeter pine ring (~19.9)
    [-22.0, -12.0], // perimeter pine ring (~25.1)
    [30.0, 22.0], // outer bowl (~37.2)
    [0, 54.0], // TERRAIN_BOWL_RADIUS
    [60.0, -60.0], // beyond bowl
    [100.0, 100.0], // far field
  ];

  it.each(samplePoints)(
    "produces finite height, upward unit normal, and matching finite-difference normal at (%s, %s)",
    (x, z) => {
      for (const seed of [-2147483648, 0, 42, 2147483647]) {
        const h = getGroundHeight(x, z, seed);
        const normal = getGroundNormal(x, z, seed);
        const sample = sampleTerrain(x, z, seed);

        expect(Number.isFinite(h)).toBe(true);
        expect(sample.height).toBe(h);
        expect(sample.normal).toEqual(normal);

        const normLen = Math.hypot(normal.x, normal.y, normal.z);
        expect(normal.y).toBeGreaterThan(0);
        expect(Math.abs(normLen - 1)).toBeLessThan(1e-12);

        const eps = 1e-5;
        const dhdx =
          (getGroundHeight(x + eps, z, seed) -
            getGroundHeight(x - eps, z, seed)) /
          (2 * eps);
        const dhdz =
          (getGroundHeight(x, z + eps, seed) -
            getGroundHeight(x, z - eps, seed)) /
          (2 * eps);
        const fdLen = Math.hypot(-dhdx, 1, -dhdz);
        const fdNormal = { x: -dhdx / fdLen, y: 1 / fdLen, z: -dhdz / fdLen };

        expect(Math.abs(normal.x - fdNormal.x)).toBeLessThan(1e-6);
        expect(Math.abs(normal.y - fdNormal.y)).toBeLessThan(1e-6);
        expect(Math.abs(normal.z - fdNormal.z)).toBeLessThan(1e-6);

        // Continuity under small perturbation
        const hStepX = getGroundHeight(x + 1e-4, z, seed);
        const hStepZ = getGroundHeight(x, z + 1e-4, seed);
        expect(Math.abs(hStepX - h)).toBeLessThan(1e-3);
        expect(Math.abs(hStepZ - h)).toBeLessThan(1e-3);

        const expectedSlopeAngle = Math.acos(
          Math.min(1, Math.max(-1, normal.y)),
        );
        expect(Math.abs(sample.slopeAngle - expectedSlopeAngle)).toBeLessThan(
          1e-12,
        );
        expect(sample.walkable).toBe(
          sample.slopeAngle <= MAX_WALKABLE_SLOPE_RAD,
        );
      }
    },
  );

  it("rises smoothly from the clearing into the perimeter pine ring and bowl", () => {
    const seed = 2027;
    const clearingMean =
      (getGroundHeight(0, 0, seed) +
        getGroundHeight(8, 0, seed) +
        getGroundHeight(-8, 6, seed)) /
      3;
    const ringMean =
      (getGroundHeight(22, 0, seed) +
        getGroundHeight(0, 22, seed) +
        getGroundHeight(-22, 0, seed)) /
      3;
    const bowlRimMean =
      (getGroundHeight(54, 0, seed) +
        getGroundHeight(0, 54, seed) +
        getGroundHeight(-54, 0, seed)) /
      3;

    expect(ringMean).toBeGreaterThan(clearingMean);
    expect(bowlRimMean).toBeGreaterThan(ringMean);
  });

  it("handles non-finite coordinates safely", () => {
    for (const [x, z] of [
      [Number.NaN, 0],
      [0, Number.NaN],
      [Number.POSITIVE_INFINITY, 1],
      [1, Number.NEGATIVE_INFINITY],
    ] as const) {
      expect(getGroundHeight(x, z, 42)).toBe(0);
      expect(getGroundNormal(x, z, 42)).toEqual({ x: 0, y: 1, z: 0 });
      const sample = sampleTerrain(x, z, 42);
      expect(sample.height).toBe(0);
      expect(sample.normal).toEqual({ x: 0, y: 1, z: 0 });
      expect(sample.walkable).toBe(false);
    }
  });
});

describe("3. Perimeter tree obstacles", () => {
  it("generates deterministic, non-overlapping perimeter pines inside [16, 27]", () => {
    const treesA = generateTreeObstacles(42);
    const treesB = generateTreeObstacles(42);
    const treesOther = generateTreeObstacles(99);

    expect(treesA).toEqual(treesB);
    expect(treesA).not.toEqual(treesOther);
    expect(treesA).toHaveLength(DEFAULT_TREE_COUNT);

    for (let i = 0; i < treesA.length; i += 1) {
      const tree = treesA[i]!;
      const radial = Math.hypot(tree.x, tree.z);
      expect(radial).toBeGreaterThanOrEqual(TREE_RING_MIN_RADIUS);
      expect(radial).toBeLessThanOrEqual(TREE_RING_MAX_RADIUS);
      expect(tree.groundY).toBe(getGroundHeight(tree.x, tree.z, 42));
      expect(tree.clearanceRadius).toBeGreaterThan(0);
      expect(tree.scale).toBeGreaterThan(0);
      expect(tree.rotationY).toBeGreaterThanOrEqual(ROTATION_Y_MIN);
      expect(tree.rotationY).toBeLessThanOrEqual(ROTATION_Y_MAX);

      for (let j = i + 1; j < treesA.length; j += 1) {
        const other = treesA[j]!;
        const dist = Math.hypot(tree.x - other.x, tree.z - other.z);
        expect(dist).toBeGreaterThanOrEqual(
          tree.clearanceRadius + other.clearanceRadius,
        );
      }
    }
  });
});

describe("4. Determinism and distinctness of gift scattering", () => {
  it("produces bit-identical placements for identical seeds and distinct placements for different seeds", () => {
    const seeds = [101, 202, 303, 404, 505, -1, 0, -2147483648, 2147483647];

    const run1 = scatterGifts({ terrainSeed: 777, placementSeeds: seeds });
    const run2 = scatterGifts({ terrainSeed: 777, placementSeeds: seeds });
    const diffTerrain = scatterGifts({
      terrainSeed: 778,
      placementSeeds: seeds,
    });
    const diffCollection = scatterGifts({
      terrainSeed: 777,
      count: 9,
      collectionSeed: 888,
    });

    expect(run1).toEqual(run2);
    expect(run1).not.toEqual(diffTerrain);
    expect(run1).not.toEqual(diffCollection);
  });

  it("handles negative, zero, and max signed int32 seeds deterministically", () => {
    for (const seed of [-2147483648, -1, 0, 2147483647]) {
      const a = scatterGifts({ terrainSeed: seed, count: 12 });
      const b = scatterGifts({ terrainSeed: seed, count: 12 });
      expect(a).toHaveLength(12);
      expect(a).toEqual(b);
    }
  });

  it("returns empty array for count 0 / empty placementSeeds and rejects invalid counts", () => {
    expect(scatterGifts({ terrainSeed: 1, count: 0 })).toEqual([]);
    expect(scatterGifts({ terrainSeed: 1, placementSeeds: [] })).toEqual([]);
    expect(() => scatterGifts({ terrainSeed: 1, count: -1 })).toThrow(
      RangeError,
    );
    expect(() => scatterGifts({ terrainSeed: 1, count: 1.5 })).toThrow(
      RangeError,
    );
  });
});

describe("5. Incremental N+1 prefix invariance", () => {
  it("never alters existing gifts 1..N when adding gift N+1", () => {
    const terrainSeed = 2026;
    const baseSeeds = Array.from({ length: 51 }, (_, i) => (i + 1) * 7919);

    const gifts50 = scatterGifts({
      terrainSeed,
      placementSeeds: baseSeeds.slice(0, 50),
    });
    const gifts51 = scatterGifts({
      terrainSeed,
      placementSeeds: baseSeeds,
    });

    expect(gifts50).toHaveLength(50);
    expect(gifts51).toHaveLength(51);

    for (let i = 0; i < 50; i += 1) {
      const g50 = gifts50[i]!;
      const g51 = gifts51[i]!;
      expect(Object.is(g51.posX, g50.posX)).toBe(true);
      expect(Object.is(g51.posZ, g50.posZ)).toBe(true);
      expect(Object.is(g51.rotationY, g50.rotationY)).toBe(true);
      expect(g51).toEqual(g50);
    }

    const frozenPrefix = Object.freeze(
      gifts50.map((g) => Object.freeze({ ...g })),
    );
    const snapshot = structuredClone(gifts50);

    const nextGift = placeNextGift({
      terrainSeed,
      placementSeed: baseSeeds[50]!,
      existingGifts: frozenPrefix,
    });

    expect(nextGift).toEqual(gifts51[50]);
    expect(gifts50).toEqual(snapshot);
  });
});

describe("6. Radial bounds, float32 edge cases, and validation.ts compatibility", () => {
  it.each([
    { posX: 0, posZ: 0, valid: true },
    { posX: 15, posZ: 0, valid: true },
    { posX: 15.5, posZ: 0, valid: true },
    { posX: 0, posZ: -15.5, valid: true },
    { posX: 10.96, posZ: 10.96, valid: true },
    {
      posX: 11,
      posZ: 11,
      valid: false,
      reason: "radial_bound_exceeded" as const,
    },
    {
      posX: 15.51,
      posZ: 0,
      valid: false,
      reason: "axis_bound_exceeded" as const,
    },
    {
      posX: 0,
      posZ: -15.51,
      valid: false,
      reason: "axis_bound_exceeded" as const,
    },
    {
      posX: 5,
      posZ: FLOAT32_OVERFLOW_Z,
      valid: false,
      reason: "radial_bound_exceeded" as const,
    },
    {
      posX: Number.NaN,
      posZ: 0,
      valid: false,
      reason: "non_finite" as const,
    },
    {
      posX: Number.POSITIVE_INFINITY,
      posZ: 0,
      valid: false,
      reason: "non_finite" as const,
    },
    {
      posX: 0,
      posZ: Number.NEGATIVE_INFINITY,
      valid: false,
      reason: "non_finite" as const,
    },
  ])(
    "validates ($posX, $posZ) -> valid=$valid ($reason)",
    ({ posX, posZ, valid, reason }) => {
      expect(isWithinRadialBounds(posX, posZ)).toBe(valid);
      const res = validateRadialPosition(posX, posZ);
      expect(res.valid).toBe(valid);
      if (reason !== undefined) {
        expect(res.reason).toBe(reason);
      }
      expect(placementCoordsSchema.safeParse({ posX, posZ }).success).toBe(
        valid,
      );
    },
  );

  it("validates rotationY bounds in validateGiftPlacement", () => {
    expect(validateGiftPlacement(0, 0, ROTATION_Y_MIN).rotationValid).toBe(
      true,
    );
    expect(validateGiftPlacement(0, 0, ROTATION_Y_MAX).rotationValid).toBe(
      true,
    );
    expect(validateGiftPlacement(0, 0, -3.141594).rotationValid).toBe(false);
    expect(validateGiftPlacement(0, 0, 3.141594).rotationValid).toBe(false);
    expect(validateGiftPlacement(0, 0, Number.NaN).rotationValid).toBe(false);
  });

  it("clampToRadialBounds clamps float32 edge and out-of-bounds points inside MAX_RADIUS_SQUARED", () => {
    const cases: ReadonlyArray<readonly [number, number]> = [
      [5, FLOAT32_OVERFLOW_Z],
      [25, 0],
      [-14, 14],
      [15.5, 0.01],
      [Number.NaN, 1],
    ];

    for (const [x, z] of cases) {
      const clamped = clampToRadialBounds(x, z, MAX_RADIUS_BOUND);
      expect(isWithinRadialBounds(clamped.posX, clamped.posZ)).toBe(true);
      expect(
        placementCoordsSchema.safeParse({
          posX: clamped.posX,
          posZ: clamped.posZ,
        }).success,
      ).toBe(true);
    }
  });

  it("produces gifts accepted by createGiftInputSchema", () => {
    const gifts = scatterGifts({ terrainSeed: -123456, count: 25 });
    const obstacles = generateTreeObstacles(-123456);

    for (let i = 0; i < gifts.length; i += 1) {
      const g = gifts[i]!;
      assertValidPlacedGift(g, -123456, obstacles);

      const parsed = createGiftInputSchema.safeParse({
        collectionId: SAMPLE_UUID,
        idempotencyKey: `idem-key-scatter-${String(i).padStart(4, "0")}`,
        colorKey: GIFT_COLORS[i % GIFT_COLORS.length],
        senderName: "Tester",
        posX: g.posX,
        posZ: g.posZ,
        rotationY: g.rotationY,
        placementSeed: g.placementSeed,
        wishText: "Happy New Year!",
      });
      expect(parsed.success).toBe(true);
    }
  });
});

describe("7. 250-gift packing, separation, slope & tree avoidance, and distribution quality", () => {
  it.each([0, -2147483648, 2147483647, 1337])(
    "packs DEFAULT_MAX_GIFTS (250) gifts without overlap or constraint violations for seed %s",
    (seed) => {
      const gifts = scatterGifts({
        terrainSeed: seed,
        count: DEFAULT_MAX_GIFTS,
      });
      const obstacles = generateTreeObstacles(seed);

      expect(gifts).toHaveLength(DEFAULT_MAX_GIFTS);

      let innerCount = 0;
      let midCount = 0;
      let outerCount = 0;
      const quadrants = new Set<string>();

      for (let i = 0; i < gifts.length; i += 1) {
        const a = gifts[i]!;
        assertValidPlacedGift(a, seed, obstacles);

        const r = Math.hypot(a.posX, a.posZ);
        if (r < 5) innerCount += 1;
        else if (r < 10) midCount += 1;
        else outerCount += 1;

        quadrants.add(`${a.posX >= 0 ? "+" : "-"}${a.posZ >= 0 ? "+" : "-"}`);

        for (let j = i + 1; j < gifts.length; j += 1) {
          const b = gifts[j]!;
          const dist = computeGiftDistance(a, b);
          const minSep = getMinimumGiftSeparation(a.radius, b.radius, 0);
          expect(dist).toBeGreaterThanOrEqual(minSep - 1e-12);
        }
      }

      // Natural non-degenerate distribution across clearing bands and quadrants
      expect(innerCount).toBeGreaterThanOrEqual(10);
      expect(midCount).toBeGreaterThanOrEqual(40);
      expect(outerCount).toBeGreaterThanOrEqual(60);
      expect(quadrants.size).toBe(4);
    },
  );

  it("throws RangeError on invalid radius or playRadius in placeNextGift", () => {
    expect(() =>
      placeNextGift({
        terrainSeed: 1,
        placementSeed: 1,
        existingGifts: [],
        radius: 0,
      }),
    ).toThrow(RangeError);

    expect(() =>
      placeNextGift({
        terrainSeed: 1,
        placementSeed: 1,
        existingGifts: [],
        radius: 0.5,
        playRadius: 0.5,
      }),
    ).toThrow(RangeError);
  });
});

describe("8. Bounded 2D drag separation resolver", () => {
  it("moves ONLY the dragged gift when colliding with another gift", () => {
    const others: ReadonlyArray<GiftCircle> = Object.freeze([
      Object.freeze({ posX: 2.0, posZ: 3.0, radius: 0.5 }),
      Object.freeze({ posX: -4.0, posZ: 1.0, radius: 0.48 }),
    ]);
    const snapshot = structuredClone(others);

    const res = resolveDragSeparation({
      targetX: 2.0,
      targetZ: 3.0,
      otherGifts: others,
      draggedRadius: 0.48,
    });

    expect(others).toEqual(snapshot);
    expect(res.valid).toBe(true);
    expect(res.moved).toBe(true);
    expect(res.collided).toBe(true);
    expect(isWithinRadialBounds(res.posX, res.posZ)).toBe(true);
    expect(Math.hypot(res.posX - 2.0, res.posZ - 3.0)).toBeGreaterThanOrEqual(
      0.5 + 0.48 - 1e-12,
    );
    expect(Math.hypot(res.posX + 4.0, res.posZ - 1.0)).toBeGreaterThanOrEqual(
      0.48 + 0.48 - 1e-12,
    );
  });

  it("clamps targets dragged beyond R_PLAY or float32 boundary inside radial bounds", () => {
    const outsideTargets: ReadonlyArray<readonly [number, number]> = [
      [20, 0],
      [0, -15.51],
      [5, FLOAT32_OVERFLOW_Z],
    ];

    for (const [tx, tz] of outsideTargets) {
      const res = resolveDragSeparation({
        targetX: tx,
        targetZ: tz,
        otherGifts: [],
        draggedRadius: 0.48,
      });

      expect(res.valid).toBe(true);
      expect(res.moved).toBe(true);
      expect(res.clampedToBounds).toBe(true);
      expect(isWithinRadialBounds(res.posX, res.posZ)).toBe(true);
      expect(Math.hypot(res.posX, res.posZ)).toBeLessThanOrEqual(R_PLAY + 1e-6);
    }

    const edgeRes = resolveDragSeparation({
      targetX: 5,
      targetZ: FLOAT32_OVERFLOW_Z,
      otherGifts: [],
      draggedRadius: 0.48,
      maxRadius: MAX_RADIUS_BOUND,
    });
    expect(edgeRes.valid).toBe(true);
    expect(edgeRes.moved).toBe(true);
    expect(edgeRes.clampedToBounds).toBe(true);
    expect(isWithinRadialBounds(edgeRes.posX, edgeRes.posZ)).toBe(true);
  });

  it("resolves collisions against multi-gift clusters and tree obstacles", () => {
    const cluster: ReadonlyArray<GiftCircle> = [
      { posX: 0, posZ: 0, radius: 0.5 },
      { posX: 1.05, posZ: 0, radius: 0.5 },
      { posX: 0.52, posZ: 0.92, radius: 0.5 },
    ];
    const syntheticObstacle: TreeObstacle = {
      id: 0,
      x: 0.5,
      z: -1.1,
      groundY: 0,
      clearanceRadius: 1.1,
      scale: 1.0,
      rotationY: 0,
    };

    const res = resolveDragSeparation({
      targetX: 0.5,
      targetZ: 0.25,
      otherGifts: cluster,
      obstacles: [syntheticObstacle],
      draggedRadius: 0.48,
    });

    expect(res.valid).toBe(true);
    expect(res.collided).toBe(true);
    expect(isWithinRadialBounds(res.posX, res.posZ)).toBe(true);
    expect(
      Math.hypot(res.posX - syntheticObstacle.x, res.posZ - syntheticObstacle.z),
    ).toBeGreaterThanOrEqual(syntheticObstacle.clearanceRadius + 0.48 - 1e-12);
    for (const g of cluster) {
      expect(Math.hypot(res.posX - g.posX, res.posZ - g.posZ)).toBeGreaterThanOrEqual(
        (g.radius ?? DEFAULT_GIFT_RADIUS) + 0.48 - 1e-12,
      );
    }
  });

  it("returns valid=false for non-finite targets or impossible overcrowded regions", () => {
    const nanRes = resolveDragSeparation({
      targetX: Number.NaN,
      targetZ: 0,
      otherGifts: [],
    });
    expect(nanRes.valid).toBe(false);

    const packedRing: GiftCircle[] = [{ posX: 0, posZ: 0, radius: 0.5 }];
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      packedRing.push({
        posX: 0.8 * Math.cos(a),
        posZ: 0.8 * Math.sin(a),
        radius: 0.5,
      });
    }
    const impossible = resolveDragSeparation({
      targetX: 0,
      targetZ: 0,
      otherGifts: packedRing,
      draggedRadius: 0.5,
      maxRadius: 0.9,
    });
    expect(impossible.valid).toBe(false);
  });
});

describe("9. JSON serialization, DB-DTO reload, and Math.fround round-trip stability", () => {
  it("preserves coordinates, rotations, terrain sampling, and N+1 placement across JSON + float32 DB reload", () => {
    const terrainSeed = -555123;
    const seeds = Array.from({ length: 21 }, (_, i) => i * 104729 - 500000);
    const full = scatterGifts({ terrainSeed, placementSeeds: seeds });
    const prefix20 = full.slice(0, 20);
    const expected21 = full[20]!;

    // Simulate JSON response + Postgres REAL (float32) OwnerGiftLockedDto without radius
    const serialized = JSON.parse(JSON.stringify(prefix20)) as Array<{
      posX: number;
      posZ: number;
      rotationY: number;
      placementSeed: number;
    }>;

    const reloadedDtos: GiftCircle[] = serialized.map((row) => ({
      posX: Math.fround(row.posX),
      posZ: Math.fround(row.posZ),
      placementSeed: row.placementSeed,
    }));

    for (let i = 0; i < prefix20.length; i += 1) {
      const orig = prefix20[i]!;
      const dto = reloadedDtos[i]!;
      const row = serialized[i]!;

      expect(Object.is(dto.posX, orig.posX)).toBe(true);
      expect(Object.is(dto.posZ, orig.posZ)).toBe(true);
      expect(Object.is(Math.fround(row.rotationY), orig.rotationY)).toBe(true);
      expect(resolveGiftRadius(dto)).toBe(orig.radius);
      expect(getGiftFootprintRadius(orig.placementSeed)).toBe(orig.radius);
      expect(generateGiftRotationY(orig.placementSeed)).toBe(orig.rotationY);
      expect(getGroundHeight(dto.posX, dto.posZ, terrainSeed)).toBe(
        orig.groundY,
      );
      expect(getGroundNormal(dto.posX, dto.posZ, terrainSeed)).toEqual(
        orig.normal,
      );
    }

    const nextAfterReload = placeNextGift({
      terrainSeed,
      placementSeed: seeds[20]!,
      existingGifts: reloadedDtos,
    });
    expect(nextAfterReload).toEqual(expected21);
  });
});

describe("10. Static purity check for src/lib/world/", () => {
  it("contains zero Math.random calls or forbidden runtime/framework/browser imports", () => {
    const worldDir = path.resolve(process.cwd(), "src/lib/world");
    const tsFiles = fs
      .readdirSync(worldDir)
      .filter((name) => name.endsWith(".ts"))
      .sort();

    expect(tsFiles).toEqual([
      "index.ts",
      "placement.ts",
      "prng.ts",
      "terrain.ts",
      "types.ts",
    ]);

    const forbiddenPatterns: ReadonlyArray<readonly [string, RegExp]> = [
      ["Math.random", /\bMath\.random\b/],
      ["react import/usage", /\bfrom\s+["']react(?:\/|["'])|["']react-dom["']/],
      ["three import", /\bfrom\s+["']three(?:\/|["'])/],
      ["@react-three import", /@react-three\//],
      ["gsap import", /\bfrom\s+["']gsap(?:\/|["'])/],
      ["zod import", /\bfrom\s+["']zod(?:\/|["'])/],
      ["server-only import", /["']server-only["']/],
      ["node: builtin import", /["']node:/],
      ["DOM/browser global", /\b(?:window|document|navigator|crypto|localStorage|sessionStorage)\b/],
    ];

    const importRegex =
      /(?:import|export)\s+(?:type\s+)?(?:[^"']*\s+from\s+)?["']([^"']+)["']/g;

    for (const file of tsFiles) {
      const fullPath = path.join(worldDir, file);
      const raw = fs.readFileSync(fullPath, "utf8");
      const code = stripComments(raw);

      for (const [label, pattern] of forbiddenPatterns) {
        expect(
          pattern.test(code),
          `${file} must not contain ${label}`,
        ).toBe(false);
      }

      for (const match of code.matchAll(importRegex)) {
        const specifier = match[1];
        expect(specifier).toBeDefined();
        const allowed =
          specifier === "@/lib/constants" ||
          (specifier?.startsWith("./") ?? false);
        expect(
          allowed,
          `${file} has disallowed import specifier "${specifier}"`,
        ).toBe(true);
      }
    }
  });
});
