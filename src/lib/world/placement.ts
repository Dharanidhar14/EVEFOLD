import {
  MAX_RADIUS_BOUND,
  MAX_RADIUS_SQUARED,
  ROTATION_Y_MAX,
  ROTATION_Y_MIN,
  R_PLAY,
} from "@/lib/constants";
import { deriveSeed, mulberry32, randomRange } from "./prng";
import {
  generateTreeObstacles,
  getGroundHeight,
  getGroundNormal,
  sampleTerrain,
} from "./terrain";
import {
  BEST_CANDIDATE_COUNT,
  DEFAULT_GIFT_GAP,
  DEFAULT_GIFT_RADIUS,
  DRAG_SEPARATION_MAX_ITERATIONS,
  MAX_GIFT_RADIUS,
  MAX_PLACEMENT_SLOPE_RAD,
  MIN_GIFT_RADIUS,
  TREE_CLEARANCE_MARGIN,
} from "./types";
import type {
  DragSeparationInput,
  DragSeparationResult,
  GiftCircle,
  PlaceNextGiftInput,
  PlacedGift,
  PlacementValidationResult,
  RadialValidationResult,
  ScatterGiftsInput,
  TreeObstacle,
} from "./types";

const F32_ROTATION_Y_MIN = Math.fround(ROTATION_Y_MIN);
const F32_ROTATION_Y_MAX = Math.fround(ROTATION_Y_MAX);

const MIN_CANDIDATE_COUNT = 24;
const MAX_CANDIDATE_COUNT = 32;

const GAP_SCALE_TIERS: ReadonlyArray<number> = [1.0, 0.65, 0.35, 0.15, 0.04, 0.0];
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const SPIRAL_FALLBACK_SAMPLES = 4096;
const DRAG_LOCAL_SPIRAL_SAMPLES = 720;
const DRAG_GLOBAL_SPIRAL_SAMPLES = 1024;
const QUANTIZE_SHRINK_FACTOR = 1 - 1e-6;
const QUANTIZE_MAX_STEPS = 8;

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function toSignedInt32(seed: number): number {
  if (!Number.isFinite(seed)) {
    throw new RangeError(`Expected finite int32 seed, received ${String(seed)}`);
  }
  const int32 = Math.trunc(seed) | 0;
  return normalizeZero(int32);
}

/**
 * Checks whether (posX, posZ) lies within axis and radial bounds in both
 * float64 and Math.fround float32 precision.
 */
export function isWithinRadialBounds(
  posX: number,
  posZ: number,
  maxRadiusSq: number = MAX_RADIUS_SQUARED,
  maxAxisBound: number = MAX_RADIUS_BOUND
): boolean {
  if (
    !Number.isFinite(posX) ||
    !Number.isFinite(posZ) ||
    !Number.isFinite(maxRadiusSq) ||
    !Number.isFinite(maxAxisBound) ||
    maxRadiusSq < 0 ||
    maxAxisBound < 0
  ) {
    return false;
  }

  if (Math.abs(posX) > maxAxisBound || Math.abs(posZ) > maxAxisBound) {
    return false;
  }

  const fx = Math.fround(posX);
  const fz = Math.fround(posZ);
  if (Math.abs(fx) > maxAxisBound || Math.abs(fz) > maxAxisBound) {
    return false;
  }

  const f64Sq = posX * posX + posZ * posZ;
  const f32Sq = fx * fx + fz * fz;
  return f64Sq <= maxRadiusSq && f32Sq <= maxRadiusSq;
}

/**
 * Validates (posX, posZ) against radial and axis bounds in float64 and float32.
 */
export function validateRadialPosition(
  posX: number,
  posZ: number,
  maxRadiusSq: number = MAX_RADIUS_SQUARED,
  maxAxisBound: number = MAX_RADIUS_BOUND
): RadialValidationResult {
  const fx = Math.fround(posX);
  const fz = Math.fround(posZ);
  const float64RadiusSq = posX * posX + posZ * posZ;
  const float32RadiusSq = fx * fx + fz * fz;

  if (
    !Number.isFinite(posX) ||
    !Number.isFinite(posZ) ||
    !Number.isFinite(maxRadiusSq) ||
    !Number.isFinite(maxAxisBound)
  ) {
    return {
      valid: false,
      posX,
      posZ,
      float64RadiusSq,
      float32RadiusSq,
      reason: "non_finite",
    };
  }

  if (
    Math.abs(posX) > maxAxisBound ||
    Math.abs(posZ) > maxAxisBound ||
    Math.abs(fx) > maxAxisBound ||
    Math.abs(fz) > maxAxisBound
  ) {
    return {
      valid: false,
      posX,
      posZ,
      float64RadiusSq,
      float32RadiusSq,
      reason: "axis_bound_exceeded",
    };
  }

  if (float64RadiusSq > maxRadiusSq || float32RadiusSq > maxRadiusSq) {
    return {
      valid: false,
      posX,
      posZ,
      float64RadiusSq,
      float32RadiusSq,
      reason: "radial_bound_exceeded",
    };
  }

  return {
    valid: true,
    posX,
    posZ,
    float64RadiusSq,
    float32RadiusSq,
  };
}

/**
 * Validates (posX, posZ, rotationY) against radial bounds and [ROTATION_Y_MIN, ROTATION_Y_MAX].
 */
export function validateGiftPlacement(
  posX: number,
  posZ: number,
  rotationY: number,
  maxRadiusSq: number = MAX_RADIUS_SQUARED,
  maxAxisBound: number = MAX_RADIUS_BOUND
): PlacementValidationResult {
  const radial = validateRadialPosition(posX, posZ, maxRadiusSq, maxAxisBound);
  const fRot = Math.fround(rotationY);
  const rotationValid =
    Number.isFinite(rotationY) &&
    rotationY >= ROTATION_Y_MIN &&
    rotationY <= ROTATION_Y_MAX &&
    fRot >= ROTATION_Y_MIN &&
    fRot <= ROTATION_Y_MAX;

  return {
    ...radial,
    valid: radial.valid && rotationValid,
    rotationY,
    rotationValid,
  };
}

/**
 * Quantizes (x, z) to float32 via Math.fround while guaranteeing that both
 * float64 and float32 norms stay within maxRadiusSq and maxAxisBound.
 */
export function quantizeCoordinatePair(
  x: number,
  z: number,
  maxRadiusSq: number = MAX_RADIUS_SQUARED,
  maxAxisBound: number = MAX_RADIUS_BOUND
): { posX: number; posZ: number } {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(z) ||
    !Number.isFinite(maxRadiusSq) ||
    !Number.isFinite(maxAxisBound) ||
    maxRadiusSq <= 0 ||
    maxAxisBound <= 0
  ) {
    return { posX: 0, posZ: 0 };
  }

  let cx = normalizeZero(x);
  let cz = normalizeZero(z);

  const maxRadial = Math.min(Math.sqrt(maxRadiusSq), maxAxisBound);
  const distSq = cx * cx + cz * cz;
  if (!Number.isFinite(distSq) || distSq > maxRadiusSq) {
    const dist = Math.hypot(cx, cz);
    if (dist > 0 && Number.isFinite(dist)) {
      const scale = maxRadial / dist;
      cx *= scale;
      cz *= scale;
    } else {
      cx = 0;
      cz = 0;
    }
  }

  if (Math.abs(cx) > maxAxisBound) {
    cx = Math.sign(cx) * maxAxisBound;
  }
  if (Math.abs(cz) > maxAxisBound) {
    cz = Math.sign(cz) * maxAxisBound;
  }

  let fx = Math.fround(cx);
  let fz = Math.fround(cz);

  for (let step = 0; step < QUANTIZE_MAX_STEPS; step += 1) {
    if (isWithinRadialBounds(fx, fz, maxRadiusSq, maxAxisBound)) {
      return {
        posX: normalizeZero(fx),
        posZ: normalizeZero(fz),
      };
    }
    cx *= QUANTIZE_SHRINK_FACTOR;
    cz *= QUANTIZE_SHRINK_FACTOR;
    fx = Math.fround(cx);
    fz = Math.fround(cz);
  }

  if (isWithinRadialBounds(fx, fz, maxRadiusSq, maxAxisBound)) {
    return {
      posX: normalizeZero(fx),
      posZ: normalizeZero(fz),
    };
  }

  return { posX: 0, posZ: 0 };
}

/**
 * Radially clamps (posX, posZ) to min(maxRadius, MAX_RADIUS_BOUND) and
 * quantizes to float32 so both float64 and float32 bounds hold.
 */
export function clampToRadialBounds(
  posX: number,
  posZ: number,
  maxRadius: number = R_PLAY
): { posX: number; posZ: number } {
  if (!Number.isFinite(posX) || !Number.isFinite(posZ)) {
    return { posX: 0, posZ: 0 };
  }

  const effectiveRadius =
    Number.isFinite(maxRadius) && maxRadius >= 0
      ? Math.min(maxRadius, MAX_RADIUS_BOUND)
      : R_PLAY;
  const maxRadiusSq = Math.min(
    effectiveRadius * effectiveRadius,
    MAX_RADIUS_SQUARED
  );

  return quantizeCoordinatePair(posX, posZ, maxRadiusSq, effectiveRadius);
}

/**
 * Deterministically derives a gift footprint radius in [MIN_GIFT_RADIUS, MAX_GIFT_RADIUS]
 * from a gift's placementSeed.
 */
export function getGiftFootprintRadius(placementSeed: number): number {
  const rng = mulberry32(deriveSeed(placementSeed, "gift-radius"));
  return randomRange(rng, MIN_GIFT_RADIUS, MAX_GIFT_RADIUS);
}

/**
 * Resolves a gift's footprint radius consistently from explicit radius,
 * placementSeed, or DEFAULT_GIFT_RADIUS.
 */
export function resolveGiftRadius(gift: GiftCircle): number {
  if (
    gift.radius !== undefined &&
    Number.isFinite(gift.radius) &&
    gift.radius > 0
  ) {
    return gift.radius;
  }
  if (gift.placementSeed !== undefined && Number.isFinite(gift.placementSeed)) {
    return getGiftFootprintRadius(gift.placementSeed);
  }
  return DEFAULT_GIFT_RADIUS;
}

/**
 * Computes Euclidean XZ distance between two gift footprints.
 */
export function computeGiftDistance(a: GiftCircle, b: GiftCircle): number {
  return Math.hypot(a.posX - b.posX, a.posZ - b.posZ);
}

/**
 * Returns required center-to-center separation distance: radiusA + radiusB + gap.
 */
export function getMinimumGiftSeparation(
  radiusA: number,
  radiusB: number,
  gap: number = 0
): number {
  return radiusA + radiusB + gap;
}

/**
 * Deterministically generates a float32-exact Y rotation within [ROTATION_Y_MIN, ROTATION_Y_MAX].
 */
export function generateGiftRotationY(placementSeed: number): number {
  const rng = mulberry32(deriveSeed(placementSeed, "gift-rot"));
  const raw = randomRange(rng, F32_ROTATION_Y_MIN, F32_ROTATION_Y_MAX);
  const quantized = Math.fround(raw);
  const clamped = Math.min(
    F32_ROTATION_Y_MAX,
    Math.max(F32_ROTATION_Y_MIN, quantized)
  );
  return normalizeZero(clamped);
}

interface CandidateEvaluation {
  valid: boolean;
  minGiftClearance: number;
  score: number;
}

function evaluatePlacementCandidate(
  fx: number,
  fz: number,
  effectivePlayRadius: number,
  effectiveMaxRadiusSq: number,
  radius: number,
  terrainSeed: number,
  maxSlopeRad: number,
  obstacles: ReadonlyArray<TreeObstacle>,
  existingGifts: ReadonlyArray<GiftCircle>,
  existingRadii: ReadonlyArray<number>,
  requiredGap: number
): CandidateEvaluation {
  if (!isWithinRadialBounds(fx, fz, effectiveMaxRadiusSq, effectivePlayRadius)) {
    return { valid: false, minGiftClearance: -Infinity, score: -Infinity };
  }

  const radialDist = Math.hypot(fx, fz);
  if (radialDist > effectivePlayRadius) {
    return { valid: false, minGiftClearance: -Infinity, score: -Infinity };
  }

  const sample = sampleTerrain(fx, fz, terrainSeed);
  if (!Number.isFinite(sample.slopeAngle) || sample.slopeAngle > maxSlopeRad) {
    return { valid: false, minGiftClearance: -Infinity, score: -Infinity };
  }

  for (let i = 0; i < obstacles.length; i += 1) {
    const tree = obstacles[i];
    if (!tree) continue;
    const minTreeDist = tree.clearanceRadius + radius + TREE_CLEARANCE_MARGIN;
    if (Math.hypot(fx - tree.x, fz - tree.z) < minTreeDist) {
      return { valid: false, minGiftClearance: -Infinity, score: -Infinity };
    }
  }

  let minGiftClearance = Infinity;
  for (let i = 0; i < existingGifts.length; i += 1) {
    const other = existingGifts[i];
    const otherRadius = existingRadii[i];
    if (!other || otherRadius === undefined) continue;
    const dist = Math.hypot(fx - other.posX, fz - other.posZ);
    const minRequired = radius + otherRadius + requiredGap;
    if (dist < minRequired) {
      return { valid: false, minGiftClearance: -Infinity, score: -Infinity };
    }
    const clearance = dist - (radius + otherRadius);
    if (clearance < minGiftClearance) {
      minGiftClearance = clearance;
    }
  }

  const boundaryClearance = Math.max(0, effectivePlayRadius - radialDist);
  const score =
    existingGifts.length === 0
      ? 1 + 0.05 * Math.min(boundaryClearance, 2.0)
      : minGiftClearance + 0.05 * Math.min(boundaryClearance, 2.0);

  return { valid: true, minGiftClearance, score };
}

/**
 * Incrementally places the next gift without modifying any existing gifts.
 * Uses Mitchell's best-candidate sampling (k in [24, 32]) with progressive
 * gap tightening down to strict non-overlap (gap = 0) and a deterministic
 * golden-angle spiral fallback at extreme densities.
 */
export function placeNextGift(input: PlaceNextGiftInput): PlacedGift {
  const placementSeed = toSignedInt32(input.placementSeed);

  let radius: number;
  if (input.radius !== undefined) {
    if (!Number.isFinite(input.radius) || input.radius <= 0) {
      throw new RangeError(
        `Gift radius must be a positive finite number, received ${String(input.radius)}`
      );
    }
    radius = input.radius;
  } else {
    radius = getGiftFootprintRadius(placementSeed);
  }

  const playRadius = input.playRadius ?? R_PLAY;
  if (!Number.isFinite(playRadius) || playRadius <= radius) {
    throw new RangeError(
      `playRadius must be finite and greater than gift radius (${radius}), received ${String(playRadius)}`
    );
  }

  const effectivePlayRadius = Math.max(
    0,
    Math.min(playRadius - radius, MAX_RADIUS_BOUND)
  );
  const effectiveMaxRadiusSq = Math.min(
    effectivePlayRadius * effectivePlayRadius,
    MAX_RADIUS_SQUARED
  );

  const candidateCount =
    input.candidateCount !== undefined && Number.isFinite(input.candidateCount)
      ? Math.min(
          MAX_CANDIDATE_COUNT,
          Math.max(MIN_CANDIDATE_COUNT, Math.round(input.candidateCount))
        )
      : BEST_CANDIDATE_COUNT;

  const preferredGap =
    input.preferredGap !== undefined &&
    Number.isFinite(input.preferredGap) &&
    input.preferredGap >= 0
      ? input.preferredGap
      : DEFAULT_GIFT_GAP;

  const maxSlopeRad =
    input.maxSlopeRad !== undefined &&
    Number.isFinite(input.maxSlopeRad) &&
    input.maxSlopeRad > 0
      ? input.maxSlopeRad
      : MAX_PLACEMENT_SLOPE_RAD;

  const obstacles =
    input.obstacles ?? generateTreeObstacles(input.terrainSeed);

  const existingRadii = new Array<number>(input.existingGifts.length);
  for (let i = 0; i < input.existingGifts.length; i += 1) {
    const gift = input.existingGifts[i];
    existingRadii[i] = gift ? resolveGiftRadius(gift) : DEFAULT_GIFT_RADIUS;
  }

  const rng = mulberry32(
    deriveSeed(input.terrainSeed, "place-gift", placementSeed)
  );

  let chosenX = 0;
  let chosenZ = 0;
  let found = false;

  for (let tierIdx = 0; tierIdx < GAP_SCALE_TIERS.length; tierIdx += 1) {
    const gapScale = GAP_SCALE_TIERS[tierIdx] ?? 0;
    const currentGap = preferredGap * gapScale;
    let bestScore = -Infinity;
    let tierFound = false;

    for (let k = 0; k < candidateCount; k += 1) {
      const r = effectivePlayRadius * Math.sqrt(rng());
      const theta = rng() * Math.PI * 2;
      const rawX = r * Math.cos(theta);
      const rawZ = r * Math.sin(theta);

      const quantized = quantizeCoordinatePair(
        rawX,
        rawZ,
        effectiveMaxRadiusSq,
        effectivePlayRadius
      );

      const evalResult = evaluatePlacementCandidate(
        quantized.posX,
        quantized.posZ,
        effectivePlayRadius,
        effectiveMaxRadiusSq,
        radius,
        input.terrainSeed,
        maxSlopeRad,
        obstacles,
        input.existingGifts,
        existingRadii,
        currentGap
      );

      if (evalResult.valid) {
        if (input.existingGifts.length === 0) {
          chosenX = quantized.posX;
          chosenZ = quantized.posZ;
          tierFound = true;
          break;
        }
        if (evalResult.score > bestScore) {
          bestScore = evalResult.score;
          chosenX = quantized.posX;
          chosenZ = quantized.posZ;
          tierFound = true;
        }
      }
    }

    if (tierFound) {
      found = true;
      break;
    }
  }

  if (!found) {
    const spiralAngleOffset = rng() * Math.PI * 2;
    let bestSpiralScore = -Infinity;

    for (let i = 0; i < SPIRAL_FALLBACK_SAMPLES; i += 1) {
      const u = (i + 0.5) / SPIRAL_FALLBACK_SAMPLES;
      const r = effectivePlayRadius * Math.sqrt(u);
      const theta = i * GOLDEN_ANGLE + spiralAngleOffset;
      const rawX = r * Math.cos(theta);
      const rawZ = r * Math.sin(theta);

      const quantized = quantizeCoordinatePair(
        rawX,
        rawZ,
        effectiveMaxRadiusSq,
        effectivePlayRadius
      );

      const evalResult = evaluatePlacementCandidate(
        quantized.posX,
        quantized.posZ,
        effectivePlayRadius,
        effectiveMaxRadiusSq,
        radius,
        input.terrainSeed,
        maxSlopeRad,
        obstacles,
        input.existingGifts,
        existingRadii,
        0
      );

      if (evalResult.valid && evalResult.score > bestSpiralScore) {
        bestSpiralScore = evalResult.score;
        chosenX = quantized.posX;
        chosenZ = quantized.posZ;
        found = true;
      }
    }
  }

  if (!found) {
    throw new Error(
      `Unable to place gift (placementSeed=${placementSeed}) without overlap or constraint violation among ${input.existingGifts.length} existing gifts.`
    );
  }

  const rotationY = generateGiftRotationY(placementSeed);
  const groundY = getGroundHeight(chosenX, chosenZ, input.terrainSeed);
  const normal = getGroundNormal(chosenX, chosenZ, input.terrainSeed);

  return {
    posX: chosenX,
    posZ: chosenZ,
    radius,
    rotationY,
    placementSeed,
    groundY,
    normal,
  };
}

/**
 * Incrementally scatters a sequence of gifts such that scatterGifts(..., N) is
 * always an exact prefix of scatterGifts(..., N + 1).
 */
export function scatterGifts(input: ScatterGiftsInput): PlacedGift[] {
  const obstacles = generateTreeObstacles(input.terrainSeed);
  const placed: PlacedGift[] = [];

  if (input.placementSeeds !== undefined) {
    for (let i = 0; i < input.placementSeeds.length; i += 1) {
      const rawSeed = input.placementSeeds[i];
      if (rawSeed === undefined) continue;
      const placementSeed = toSignedInt32(rawSeed);
      const nextGift = placeNextGift({
        terrainSeed: input.terrainSeed,
        placementSeed,
        existingGifts: placed,
        obstacles,
        candidateCount: input.candidateCount,
        preferredGap: input.preferredGap,
        maxSlopeRad: input.maxSlopeRad,
        playRadius: input.playRadius,
      });
      placed.push(nextGift);
    }
    return placed;
  }

  const count = input.count ?? 0;
  if (count === 0) {
    return [];
  }
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(
      `Gift count must be a non-negative integer, received ${String(count)}`
    );
  }

  const collectionSeed = input.collectionSeed ?? input.terrainSeed;
  for (let i = 0; i < count; i += 1) {
    const placementSeed = normalizeZero(
      deriveSeed(collectionSeed, "gift-seq", i) | 0
    );
    const nextGift = placeNextGift({
      terrainSeed: input.terrainSeed,
      placementSeed,
      existingGifts: placed,
      obstacles,
      candidateCount: input.candidateCount,
      preferredGap: input.preferredGap,
      maxSlopeRad: input.maxSlopeRad,
      playRadius: input.playRadius,
    });
    placed.push(nextGift);
  }

  return placed;
}

function isDragPositionValid(
  fx: number,
  fz: number,
  draggedRadius: number,
  otherGifts: ReadonlyArray<GiftCircle>,
  otherRadii: ReadonlyArray<number>,
  obstacles: ReadonlyArray<TreeObstacle>,
  minGap: number,
  effectiveMaxRadiusSq: number,
  effectiveMaxRadius: number
): boolean {
  if (!isWithinRadialBounds(fx, fz, effectiveMaxRadiusSq, effectiveMaxRadius)) {
    return false;
  }

  for (let i = 0; i < obstacles.length; i += 1) {
    const tree = obstacles[i];
    if (!tree) continue;
    if (Math.hypot(fx - tree.x, fz - tree.z) < tree.clearanceRadius + draggedRadius) {
      return false;
    }
  }

  for (let i = 0; i < otherGifts.length; i += 1) {
    const other = otherGifts[i];
    const otherRadius = otherRadii[i];
    if (!other || otherRadius === undefined) continue;
    if (
      Math.hypot(fx - other.posX, fz - other.posZ) <
      draggedRadius + otherRadius + minGap
    ) {
      return false;
    }
  }

  return true;
}

function computePushDirection(
  x: number,
  z: number,
  obstacleX: number,
  obstacleZ: number
): { nx: number; nz: number } {
  const dx = x - obstacleX;
  const dz = z - obstacleZ;
  const dist = Math.hypot(dx, dz);
  if (dist >= 1e-9) {
    return { nx: dx / dist, nz: dz / dist };
  }
  const obstacleRadial = Math.hypot(obstacleX, obstacleZ);
  if (obstacleRadial >= 1e-9) {
    return { nx: -obstacleX / obstacleRadial, nz: -obstacleZ / obstacleRadial };
  }
  return { nx: 1, nz: 0 };
}

/**
 * Resolves 2D drag clamping and circle separation moving ONLY the dragged gift
 * and never mutating otherGifts.
 */
export function resolveDragSeparation(
  input: DragSeparationInput
): DragSeparationResult {
  if (!Number.isFinite(input.targetX) || !Number.isFinite(input.targetZ)) {
    return {
      posX: 0,
      posZ: 0,
      valid: false,
      moved: false,
      clampedToBounds: false,
      collided: false,
      iterations: 0,
    };
  }

  const draggedRadius =
    input.draggedRadius !== undefined &&
    Number.isFinite(input.draggedRadius) &&
    input.draggedRadius > 0
      ? input.draggedRadius
      : DEFAULT_GIFT_RADIUS;

  const minGap =
    input.minGap !== undefined &&
    Number.isFinite(input.minGap) &&
    input.minGap >= 0
      ? input.minGap
      : 0;

  const effectiveMaxRadius = Math.max(
    0,
    Math.min(
      input.maxRadius !== undefined &&
        Number.isFinite(input.maxRadius) &&
        input.maxRadius > 0
        ? input.maxRadius
        : R_PLAY,
      MAX_RADIUS_BOUND
    )
  );
  const effectiveMaxRadiusSq = Math.min(
    effectiveMaxRadius * effectiveMaxRadius,
    MAX_RADIUS_SQUARED
  );

  const maxIterations =
    input.maxIterations !== undefined &&
    Number.isInteger(input.maxIterations) &&
    input.maxIterations > 0
      ? input.maxIterations
      : DRAG_SEPARATION_MAX_ITERATIONS;

  const obstacles =
    input.obstacles ??
    (input.terrainSeed !== undefined
      ? generateTreeObstacles(input.terrainSeed)
      : []);

  const otherRadii = new Array<number>(input.otherGifts.length);
  for (let i = 0; i < input.otherGifts.length; i += 1) {
    const gift = input.otherGifts[i];
    otherRadii[i] = gift ? resolveGiftRadius(gift) : DEFAULT_GIFT_RADIUS;
  }

  let clampedToBounds = !isWithinRadialBounds(
    input.targetX,
    input.targetZ,
    effectiveMaxRadiusSq,
    effectiveMaxRadius
  );

  const initialClamped = quantizeCoordinatePair(
    input.targetX,
    input.targetZ,
    effectiveMaxRadiusSq,
    effectiveMaxRadius
  );
  let x = initialClamped.posX;
  let z = initialClamped.posZ;

  let collided = false;
  let iterations = 0;

  for (let iter = 0; iter < maxIterations; iter += 1) {
    iterations = iter + 1;
    let hadOverlap = false;

    for (let i = 0; i < input.otherGifts.length; i += 1) {
      const other = input.otherGifts[i];
      const otherRadius = otherRadii[i];
      if (!other || otherRadius === undefined) continue;

      const dist = Math.hypot(x - other.posX, z - other.posZ);
      const required = draggedRadius + otherRadius + minGap;
      if (dist < required) {
        hadOverlap = true;
        collided = true;
        const { nx, nz } = computePushDirection(x, z, other.posX, other.posZ);
        const pushDist = required + 1e-4;
        x = other.posX + nx * pushDist;
        z = other.posZ + nz * pushDist;
      }
    }

    for (let i = 0; i < obstacles.length; i += 1) {
      const tree = obstacles[i];
      if (!tree) continue;

      const dist = Math.hypot(x - tree.x, z - tree.z);
      const required = tree.clearanceRadius + draggedRadius;
      if (dist < required) {
        hadOverlap = true;
        collided = true;
        const { nx, nz } = computePushDirection(x, z, tree.x, tree.z);
        const pushDist = required + 1e-4;
        x = tree.x + nx * pushDist;
        z = tree.z + nz * pushDist;
      }
    }

    if (
      !isWithinRadialBounds(x, z, effectiveMaxRadiusSq, effectiveMaxRadius)
    ) {
      clampedToBounds = true;
    }
    const clamped = quantizeCoordinatePair(
      x,
      z,
      effectiveMaxRadiusSq,
      effectiveMaxRadius
    );
    x = clamped.posX;
    z = clamped.posZ;

    if (!hadOverlap) {
      break;
    }
  }

  if (
    isDragPositionValid(
      x,
      z,
      draggedRadius,
      input.otherGifts,
      otherRadii,
      obstacles,
      minGap,
      effectiveMaxRadiusSq,
      effectiveMaxRadius
    )
  ) {
    return {
      posX: x,
      posZ: z,
      valid: true,
      moved: clampedToBounds || collided,
      clampedToBounds,
      collided,
      iterations,
    };
  }

  // Fallback: bounded local & clearing spiral search, quantizing before checking
  const gapTiers = minGap > 0 ? [minGap, 0] : [0];
  const maxLocalRadius = Math.max(4.0, Math.min(effectiveMaxRadius, 8.0));

  for (let t = 0; t < gapTiers.length; t += 1) {
    const gap = gapTiers[t] ?? 0;
    let bestX = 0;
    let bestZ = 0;
    let bestDistSq = Infinity;
    let spiralFound = false;

    for (let i = 0; i < DRAG_LOCAL_SPIRAL_SAMPLES; i += 1) {
      const u = (i + 1) / DRAG_LOCAL_SPIRAL_SAMPLES;
      const r = maxLocalRadius * Math.sqrt(u);
      const theta = i * GOLDEN_ANGLE;
      const rawX = initialClamped.posX + r * Math.cos(theta);
      const rawZ = initialClamped.posZ + r * Math.sin(theta);

      if (
        !isWithinRadialBounds(
          rawX,
          rawZ,
          effectiveMaxRadiusSq,
          effectiveMaxRadius
        )
      ) {
        continue;
      }

      const quantized = quantizeCoordinatePair(
        rawX,
        rawZ,
        effectiveMaxRadiusSq,
        effectiveMaxRadius
      );

      if (
        isDragPositionValid(
          quantized.posX,
          quantized.posZ,
          draggedRadius,
          input.otherGifts,
          otherRadii,
          obstacles,
          gap,
          effectiveMaxRadiusSq,
          effectiveMaxRadius
        )
      ) {
        const dx = quantized.posX - initialClamped.posX;
        const dz = quantized.posZ - initialClamped.posZ;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestX = quantized.posX;
          bestZ = quantized.posZ;
          spiralFound = true;
        }
      }
    }

    if (!spiralFound) {
      for (let i = 0; i < DRAG_GLOBAL_SPIRAL_SAMPLES; i += 1) {
        const u = (i + 0.5) / DRAG_GLOBAL_SPIRAL_SAMPLES;
        const r = effectiveMaxRadius * Math.sqrt(u);
        const theta = i * GOLDEN_ANGLE;
        const quantized = quantizeCoordinatePair(
          r * Math.cos(theta),
          r * Math.sin(theta),
          effectiveMaxRadiusSq,
          effectiveMaxRadius
        );

        if (
          isDragPositionValid(
            quantized.posX,
            quantized.posZ,
            draggedRadius,
            input.otherGifts,
            otherRadii,
            obstacles,
            gap,
            effectiveMaxRadiusSq,
            effectiveMaxRadius
          )
        ) {
          const dx = quantized.posX - initialClamped.posX;
          const dz = quantized.posZ - initialClamped.posZ;
          const dSq = dx * dx + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestX = quantized.posX;
            bestZ = quantized.posZ;
            spiralFound = true;
          }
        }
      }
    }

    if (spiralFound) {
      return {
        posX: bestX,
        posZ: bestZ,
        valid: true,
        moved: true,
        clampedToBounds,
        collided: true,
        iterations,
      };
    }
  }

  return {
    posX: x,
    posZ: z,
    valid: false,
    moved: clampedToBounds || collided,
    clampedToBounds,
    collided: true,
    iterations,
  };
}
