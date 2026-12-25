export {
  BEST_CANDIDATE_COUNT,
  DEFAULT_GIFT_GAP,
  DEFAULT_GIFT_RADIUS,
  DEFAULT_MAX_GIFTS,
  DEFAULT_TREE_COUNT,
  DRAG_SEPARATION_MAX_ITERATIONS,
  GIFT_COLORS,
  MAX_GIFTS_LIMIT,
  MAX_GIFT_RADIUS,
  MAX_PLACEMENT_SLOPE_RAD,
  MAX_RADIUS_BOUND,
  MAX_RADIUS_SQUARED,
  MAX_WALKABLE_SLOPE_RAD,
  MIN_GIFT_RADIUS,
  ROTATION_Y_MAX,
  ROTATION_Y_MIN,
  R_PLAY,
  TERRAIN_BOWL_RADIUS,
  TREE_CLEARANCE_MARGIN,
  TREE_RING_MAX_RADIUS,
  TREE_RING_MIN_RADIUS,
} from "./types";

export type {
  DragSeparationInput,
  DragSeparationResult,
  GiftCircle,
  GiftColor,
  PlaceNextGiftInput,
  PlacedGift,
  PlacementValidationResult,
  RadialValidationResult,
  ScatterGiftsInput,
  TerrainSample,
  TreeObstacle,
  Vec2,
  Vec3,
} from "./types";

export { deriveSeed, hashSeed, mulberry32, randomRange } from "./prng";

export {
  generateTreeObstacles,
  getGroundHeight,
  getGroundNormal,
  sampleTerrain,
} from "./terrain";

export {
  clampToRadialBounds,
  computeGiftDistance,
  generateGiftRotationY,
  getGiftFootprintRadius,
  getMinimumGiftSeparation,
  isWithinRadialBounds,
  placeNextGift,
  quantizeCoordinatePair,
  resolveDragSeparation,
  resolveGiftRadius,
  scatterGifts,
  validateGiftPlacement,
  validateRadialPosition,
} from "./placement";
