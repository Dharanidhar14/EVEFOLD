import {
  ROTATION_Y_MAX,
  ROTATION_Y_MIN,
} from "@/lib/constants";
import { deriveSeed, mulberry32, randomRange } from "./prng";
import {
  DEFAULT_TREE_COUNT,
  MAX_WALKABLE_SLOPE_RAD,
  TREE_RING_MAX_RADIUS,
  TREE_RING_MIN_RADIUS,
} from "./types";
import type { TerrainSample, TreeObstacle, Vec3 } from "./types";

const RADIAL_SMOOTH_EPS = 0.5;

const DRIFT_WAVE_COUNT = 5;
const DRIFT_TAPER_CENTER = 24.0;
const DRIFT_TAPER_SCALE = 4.5;

const RING_RISE_HEIGHT = 1.6;
const RING_RISE_CENTER = 19.5;
const RING_RISE_SCALE = 2.4;

const BOWL_RIM_HEIGHT = 5.2;
const BOWL_RIM_CENTER = 41.0;
const BOWL_RIM_SCALE = 5.5;

const TREE_INNER_MARGIN = 0.2;
const TREE_OUTER_MARGIN = 0.2;
const MAX_TREE_ATTEMPTS_PER_SECTOR = 32;
const TREE_MIN_SCALE = 0.85;
const TREE_MAX_SCALE = 1.4;
const TREE_CLEARANCE_FACTOR = 1.05;
const TREE_PAIR_SPACING_FACTOR = 1.15;

const F32_ROTATION_Y_MIN = Math.fround(ROTATION_Y_MIN);
const F32_ROTATION_Y_MAX = Math.fround(ROTATION_Y_MAX);

interface DriftWave {
  amplitude: number;
  kx: number;
  kz: number;
  phase: number;
}

function sigmoidWithDeriv(u: number): { value: number; deriv: number } {
  if (u >= 45) {
    return { value: 1, deriv: 0 };
  }
  if (u <= -60) {
    return { value: 0, deriv: 0 };
  }
  const value = 1 / (1 + Math.exp(-u));
  return { value, deriv: value * (1 - value) };
}

const CENTER_BOWL_OFFSET =
  RING_RISE_HEIGHT *
    sigmoidWithDeriv((RADIAL_SMOOTH_EPS - RING_RISE_CENTER) / RING_RISE_SCALE)
      .value +
  BOWL_RIM_HEIGHT *
    sigmoidWithDeriv((RADIAL_SMOOTH_EPS - BOWL_RIM_CENTER) / BOWL_RIM_SCALE)
      .value;

function createDriftWaves(terrainSeed: number): DriftWave[] {
  const rng = mulberry32(deriveSeed(terrainSeed, "terrain-waves"));
  const waves: DriftWave[] = [];
  const sectorSpan = (Math.PI * 2) / DRIFT_WAVE_COUNT;

  for (let i = 0; i < DRIFT_WAVE_COUNT; i += 1) {
    const angle =
      i * sectorSpan + randomRange(rng, -0.35 * sectorSpan, 0.35 * sectorSpan);
    const freq = randomRange(rng, 0.18, 0.52);
    // Bound each wave's max slope contribution s_i in [0.018, 0.026] so
    // total |grad D| <= 0.130 and total slope inside R_PLAY stays well below 0.24.
    const maxWaveSlope = randomRange(rng, 0.018, 0.026);
    const amplitude = maxWaveSlope / freq;
    const phase = randomRange(rng, 0, Math.PI * 2);

    waves.push({
      amplitude,
      kx: freq * Math.cos(angle),
      kz: freq * Math.sin(angle),
      phase,
    });
  }

  return waves;
}

function evaluateTerrain(
  x: number,
  z: number,
  waves: ReadonlyArray<DriftWave>
): { height: number; dhdx: number; dhdz: number } {
  const r = Math.hypot(x, z, RADIAL_SMOOTH_EPS);
  const finiteR = Number.isFinite(r);
  const rx = finiteR ? x / r : 0;
  const rz = finiteR ? z / r : 0;

  const taperSig = sigmoidWithDeriv(
    (DRIFT_TAPER_CENTER - r) / DRIFT_TAPER_SCALE
  );
  const t = taperSig.value;
  const dtdr = -taperSig.deriv / DRIFT_TAPER_SCALE;

  let drift = 0;
  let dDriftDx = 0;
  let dDriftDz = 0;

  if (t !== 0 || dtdr !== 0) {
    for (let i = 0; i < waves.length; i += 1) {
      const wave = waves[i];
      if (!wave) continue;
      const arg = wave.kx * x + wave.kz * z + wave.phase;
      const s = Math.sin(arg);
      const c = Math.cos(arg);
      drift += wave.amplitude * s;
      dDriftDx += wave.amplitude * wave.kx * c;
      dDriftDz += wave.amplitude * wave.kz * c;
    }
  }

  const ringSig = sigmoidWithDeriv((r - RING_RISE_CENTER) / RING_RISE_SCALE);
  const bowlSig = sigmoidWithDeriv((r - BOWL_RIM_CENTER) / BOWL_RIM_SCALE);

  const bowlHeight =
    RING_RISE_HEIGHT * ringSig.value +
    BOWL_RIM_HEIGHT * bowlSig.value -
    CENTER_BOWL_OFFSET;
  const dBowldr =
    (RING_RISE_HEIGHT / RING_RISE_SCALE) * ringSig.deriv +
    (BOWL_RIM_HEIGHT / BOWL_RIM_SCALE) * bowlSig.deriv;

  const height = t * drift + bowlHeight;
  const radialSlope = dtdr * drift + dBowldr;
  const dhdx = t * dDriftDx + radialSlope * rx;
  const dhdz = t * dDriftDz + radialSlope * rz;

  return { height, dhdx, dhdz };
}

/**
 * Deterministic, C-infinity smooth terrain heightfield at (x, z).
 * Returns 0 for non-finite inputs.
 */
export function getGroundHeight(
  x: number,
  z: number,
  terrainSeed: number
): number {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return 0;
  }
  const waves = createDriftWaves(terrainSeed);
  return evaluateTerrain(x, z, waves).height;
}

/**
 * Exact analytic unit surface normal (+Y up, y > 0) matching getGroundHeight.
 * Returns { x: 0, y: 1, z: 0 } for non-finite inputs.
 */
export function getGroundNormal(
  x: number,
  z: number,
  terrainSeed: number
): Vec3 {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return { x: 0, y: 1, z: 0 };
  }
  const waves = createDriftWaves(terrainSeed);
  const { dhdx, dhdz } = evaluateTerrain(x, z, waves);
  const invLen = 1 / Math.hypot(-dhdx, 1, -dhdz);
  return {
    x: -dhdx * invLen,
    y: invLen,
    z: -dhdz * invLen,
  };
}

/**
 * Samples height, analytic normal, tangent slope, slope angle, and walkability at (x, z).
 */
export function sampleTerrain(
  x: number,
  z: number,
  terrainSeed: number
): TerrainSample {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return {
      x,
      z,
      height: 0,
      normal: { x: 0, y: 1, z: 0 },
      slope: 0,
      slopeAngle: 0,
      walkable: false,
    };
  }

  const waves = createDriftWaves(terrainSeed);
  const { height, dhdx, dhdz } = evaluateTerrain(x, z, waves);
  const slope = Math.hypot(dhdx, dhdz);
  const invLen = 1 / Math.hypot(-dhdx, 1, -dhdz);
  const normal: Vec3 = {
    x: -dhdx * invLen,
    y: invLen,
    z: -dhdz * invLen,
  };
  const clampedY = Math.min(1, Math.max(-1, normal.y));
  const slopeAngle = Math.acos(clampedY);

  return {
    x,
    z,
    height,
    normal,
    slope,
    slopeAngle,
    walkable: slopeAngle <= MAX_WALKABLE_SLOPE_RAD,
  };
}

/**
 * Deterministically generates perimeter pine tree obstacles in [16.2, 26.8].
 */
export function generateTreeObstacles(terrainSeed: number): TreeObstacle[] {
  const rng = mulberry32(deriveSeed(terrainSeed, "tree-ring"));
  const waves = createDriftWaves(terrainSeed);
  const obstacles: TreeObstacle[] = [];

  const rMin = TREE_RING_MIN_RADIUS + TREE_INNER_MARGIN;
  const rMax = TREE_RING_MAX_RADIUS - TREE_OUTER_MARGIN;
  const rMinSq = rMin * rMin;
  const rMaxSq = rMax * rMax;
  const sectorSpan = (Math.PI * 2) / DEFAULT_TREE_COUNT;

  for (let i = 0; i < DEFAULT_TREE_COUNT; i += 1) {
    const scale = randomRange(rng, TREE_MIN_SCALE, TREE_MAX_SCALE);
    const rawRotation = randomRange(rng, F32_ROTATION_Y_MIN, F32_ROTATION_Y_MAX);
    const rotationY = Math.min(
      F32_ROTATION_Y_MAX,
      Math.max(F32_ROTATION_Y_MIN, Math.fround(rawRotation))
    );
    const sectorStart = i * sectorSpan;

    let chosenX = 0;
    let chosenZ = 0;
    let bestMargin = -Infinity;
    let foundClear = false;

    for (let attempt = 0; attempt < MAX_TREE_ATTEMPTS_PER_SECTOR; attempt += 1) {
      const angle =
        sectorStart + randomRange(rng, 0.05 * sectorSpan, 0.95 * sectorSpan);
      const radius = Math.sqrt(randomRange(rng, rMinSq, rMaxSq));
      const cx = radius * Math.cos(angle);
      const cz = radius * Math.sin(angle);

      let minMargin = Infinity;
      for (let j = 0; j < obstacles.length; j += 1) {
        const other = obstacles[j];
        if (!other) continue;
        const required = (scale + other.scale) * TREE_PAIR_SPACING_FACTOR;
        const margin = Math.hypot(cx - other.x, cz - other.z) - required;
        if (margin < minMargin) {
          minMargin = margin;
        }
      }

      if (minMargin >= 0) {
        chosenX = cx;
        chosenZ = cz;
        foundClear = true;
        break;
      }

      if (minMargin > bestMargin) {
        bestMargin = minMargin;
        chosenX = cx;
        chosenZ = cz;
      }
    }

    if (!foundClear && obstacles.length === 0) {
      const fallbackAngle = sectorStart + 0.5 * sectorSpan;
      const fallbackRadius = 0.5 * (rMin + rMax);
      chosenX = fallbackRadius * Math.cos(fallbackAngle);
      chosenZ = fallbackRadius * Math.sin(fallbackAngle);
    }

    const groundY = evaluateTerrain(chosenX, chosenZ, waves).height;

    obstacles.push({
      id: i,
      x: chosenX,
      z: chosenZ,
      groundY,
      clearanceRadius: TREE_CLEARANCE_FACTOR * scale,
      scale,
      rotationY,
    });
  }

  return obstacles;
}
