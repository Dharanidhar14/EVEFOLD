import type { PlacedGift, TerrainSample, Vec3 } from "@/lib/world";
import { R_PLAY } from "@/lib/constants";

/**
 * Shared radial play clearing boundary (in world units) used by the owner's
 * Day 2/3 3D diorama and enforced by src/lib/world/ and PostgreSQL bounds.
 */
export const OWNER_DIORAMA_PLAY_RADIUS = R_PLAY;

/**
 * Persistence and surface-alignment contract for an individual placed gift in
 * the owner's diorama.
 *
 * Persisted fields (posX, posZ, rotationY, and optional placementSeed) live
 * in PostgreSQL, whereas groundY and normal are derived deterministically on
 * load and drag via getGroundHeight and getGroundNormal from src/lib/world/.
 */
export interface GiftPlacement
  extends Pick<
    PlacedGift,
    "posX" | "posZ" | "rotationY" | "groundY" | "normal"
  > {
  placementSeed?: PlacedGift["placementSeed"];
}

/**
 * Day 2/3 integration contract connecting the /manage owner diorama view
 * with the shared deterministic terrain module in src/lib/world/.
 *
 * Day 1 keeps /manage strictly 2D and server-rendered without importing
 * Three.js, React Three Fiber, Drei, or GSAP.
 */
export interface OwnerDioramaWorldContract {
  readonly playRadius: typeof OWNER_DIORAMA_PLAY_RADIUS;
  readonly terrainSeed: number;
  getGroundHeight: (x: number, z: number, terrainSeed: number) => number;
  getGroundNormal: (x: number, z: number, terrainSeed: number) => Vec3;
  sampleTerrain?: (
    x: number,
    z: number,
    terrainSeed: number
  ) => TerrainSample;
  placements: ReadonlyArray<GiftPlacement>;
}
