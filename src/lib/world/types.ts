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
import type { GiftColor } from "@/lib/constants";

export {
  DEFAULT_MAX_GIFTS,
  GIFT_COLORS,
  MAX_GIFTS_LIMIT,
  MAX_RADIUS_BOUND,
  MAX_RADIUS_SQUARED,
  ROTATION_Y_MAX,
  ROTATION_Y_MIN,
  R_PLAY,
};
export type { GiftColor };

export const TREE_RING_MIN_RADIUS = 16.0;
export const TREE_RING_MAX_RADIUS = 27.0;
export const TERRAIN_BOWL_RADIUS = 54.0;
export const DEFAULT_TREE_COUNT = 32;

export const MAX_PLACEMENT_SLOPE_RAD = 0.24;
export const MAX_WALKABLE_SLOPE_RAD = 0.35;

export const DEFAULT_GIFT_RADIUS = 0.48;
export const MIN_GIFT_RADIUS = 0.42;
export const MAX_GIFT_RADIUS = 0.54;
export const DEFAULT_GIFT_GAP = 0.25;
export const TREE_CLEARANCE_MARGIN = 0.15;

export const BEST_CANDIDATE_COUNT = 28;
export const DRAG_SEPARATION_MAX_ITERATIONS = 16;

export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface TerrainSample {
  x: number;
  z: number;
  height: number;
  normal: Vec3;
  /** Tangent slope magnitude sqrt(dhdx^2 + dhdz^2) */
  slope: number;
  /** Angle from +Y vertical in radians: Math.acos(clamp(normal.y, -1, 1)) */
  slopeAngle: number;
  /** True when finite coordinates and slopeAngle <= MAX_WALKABLE_SLOPE_RAD */
  walkable: boolean;
}

export interface TreeObstacle {
  id: number;
  x: number;
  z: number;
  groundY: number;
  /** XZ collision clearance radius used by gift placement and drag separation */
  clearanceRadius: number;
  /** Visual pine scale factor for deterministic 3D instancing */
  scale: number;
  /** Deterministic Y rotation in [ROTATION_Y_MIN, ROTATION_Y_MAX] */
  rotationY: number;
}

export interface GiftCircle {
  posX: number;
  posZ: number;
  /** Defaults to getGiftFootprintRadius(placementSeed) if placementSeed is set, else DEFAULT_GIFT_RADIUS */
  radius?: number;
  /** Optional persisted int32 placement seed (e.g. from DB OwnerGiftLockedDto) used to recover radius when omitted */
  placementSeed?: number;
}

export interface PlacedGift extends GiftCircle {
  radius: number;
  rotationY: number;
  /** Signed int32 seed in [-2147483648, 2147483647] matching Postgres INTEGER / int32SeedSchema */
  placementSeed: number;
  groundY: number;
  normal: Vec3;
}

export interface PlaceNextGiftInput {
  terrainSeed: number;
  /** Signed int32 placement seed in [-2147483648, 2147483647] */
  placementSeed: number;
  existingGifts: ReadonlyArray<GiftCircle>;
  /** Optional explicit radius; if omitted, derived deterministically from placementSeed in [MIN_GIFT_RADIUS, MAX_GIFT_RADIUS] */
  radius?: number;
  /** Optional precomputed tree obstacles for performance; computed from terrainSeed if omitted */
  obstacles?: ReadonlyArray<TreeObstacle>;
  /** Candidate samples per pass (clamped to [24, 32], default BEST_CANDIDATE_COUNT = 28) */
  candidateCount?: number;
  /** Nominal extra gap between gift footprints (default DEFAULT_GIFT_GAP = 0.25) */
  preferredGap?: number;
  /** Maximum slope angle in radians (default MAX_PLACEMENT_SLOPE_RAD) */
  maxSlopeRad?: number;
  /** Effective clearing radius (default R_PLAY = 15.0; must be > radius when provided) */
  playRadius?: number;
}

export interface ScatterGiftsInput {
  terrainSeed: number;
  /** Explicit per-gift signed int32 placementSeeds; takes precedence over count if provided */
  placementSeeds?: ReadonlyArray<number>;
  /** Number of gifts to scatter when placementSeeds is omitted (default 0 -> []) */
  count?: number;
  /** Base seed used to derive per-gift int32 placementSeeds when placementSeeds is omitted (default terrainSeed) */
  collectionSeed?: number;
  candidateCount?: number;
  preferredGap?: number;
  maxSlopeRad?: number;
  playRadius?: number;
}

export interface RadialValidationResult {
  valid: boolean;
  posX: number;
  posZ: number;
  float64RadiusSq: number;
  float32RadiusSq: number;
  reason?: "non_finite" | "axis_bound_exceeded" | "radial_bound_exceeded";
}

export interface PlacementValidationResult extends RadialValidationResult {
  rotationY: number;
  rotationValid: boolean;
}

export interface DragSeparationInput {
  targetX: number;
  targetZ: number;
  otherGifts: ReadonlyArray<GiftCircle>;
  /** Defaults to DEFAULT_GIFT_RADIUS (0.48) */
  draggedRadius?: number;
  terrainSeed?: number;
  obstacles?: ReadonlyArray<TreeObstacle>;
  /** Extra separation margin beyond r_a + r_b during drag clamping (default 0) */
  minGap?: number;
  /** Radial clamping limit; defaults to R_PLAY (15.0) and is capped at MAX_RADIUS_BOUND (15.5) */
  maxRadius?: number;
  /** Maximum relaxation passes (default DRAG_SEPARATION_MAX_ITERATIONS = 16) */
  maxIterations?: number;
}

export interface DragSeparationResult {
  posX: number;
  posZ: number;
  /** True when target was finite and resolved coordinates satisfy radial bounds, obstacle clearance, and non-overlap */
  valid: boolean;
  /** True when clamping or collision separation displaced the gift from its target */
  moved: boolean;
  /** True when target or an intermediate step was clamped to radial bounds */
  clampedToBounds: boolean;
  /** True when target or relaxation path encountered an existing gift or tree obstacle */
  collided: boolean;
  iterations: number;
}
