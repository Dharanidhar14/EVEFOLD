import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  TERRAIN_BOWL_RADIUS,
  getGroundHeight,
  getGroundNormal,
  mulberry32,
} from "@/lib/world";
import type { GiftArchetypeIndex } from "./types";

export interface GiftArchetypeGeometry {
  readonly index: GiftArchetypeIndex;
  readonly baseWidth: number;
  readonly baseDepth: number;
  readonly baseHeight: number;
  readonly lidWidth: number;
  readonly lidDepth: number;
  readonly lidHeight: number;
  readonly hingeLocalY: number;
  readonly hingeLocalZ: number;
  readonly shadowScale: number;
  readonly ringScale: number;
  readonly basePaper: THREE.BufferGeometry;
  readonly baseRibbon: THREE.BufferGeometry;
  readonly lidPaper: THREE.BufferGeometry;
  readonly lidRibbon: THREE.BufferGeometry;
  dispose: () => void;
}

export interface PineTreeGeometries {
  readonly trunk: THREE.BufferGeometry;
  readonly foliage: THREE.BufferGeometry;
  dispose: () => void;
}

interface ArchetypeSpec {
  index: GiftArchetypeIndex;
  baseWidth: number;
  baseDepth: number;
  baseHeight: number;
  lidOverhang: number;
  lidHeight: number;
  lidOverlap: number;
  ribbonWidth: number;
  bowScale: number;
  bevel: number;
}

// Dimensions normalized so lid XZ half-diagonal <= 1.0 unit;
// scaling each instance by gift.radius keeps boxes snug inside collision circles.
const ARCHETYPE_SPECS: readonly [ArchetypeSpec, ArchetypeSpec, ArchetypeSpec] = [
  {
    index: 0,
    baseWidth: 1.24,
    baseDepth: 1.24,
    baseHeight: 0.9,
    lidOverhang: 0.1,
    lidHeight: 0.24,
    lidOverlap: 0.09,
    ribbonWidth: 0.17,
    bowScale: 1.0,
    bevel: 0.045,
  },
  {
    index: 1,
    baseWidth: 1.46,
    baseDepth: 1.08,
    baseHeight: 0.62,
    lidOverhang: 0.1,
    lidHeight: 0.2,
    lidOverlap: 0.08,
    ribbonWidth: 0.16,
    bowScale: 0.96,
    bevel: 0.04,
  },
  {
    index: 2,
    baseWidth: 1.12,
    baseDepth: 1.12,
    baseHeight: 1.28,
    lidOverhang: 0.1,
    lidHeight: 0.25,
    lidOverlap: 0.09,
    ribbonWidth: 0.155,
    bowScale: 0.94,
    bevel: 0.04,
  },
];

function normalizeForMerge(
  input: THREE.BufferGeometry,
  includeColor = false
): THREE.BufferGeometry {
  const geom = input.index ? input.toNonIndexed() : input.clone();
  input.dispose();

  if (!geom.getAttribute("normal")) {
    geom.computeVertexNormals();
  }
  const posAttr = geom.getAttribute("position");
  if (!geom.getAttribute("uv")) {
    const uvs = new Float32Array(posAttr.count * 2);
    geom.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  }

  if (includeColor && !geom.getAttribute("color")) {
    const colors = new Float32Array(posAttr.count * 3).fill(1);
    geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  }

  const keep = includeColor
    ? new Set(["position", "normal", "uv", "color"])
    : new Set(["position", "normal", "uv"]);

  for (const attrName of Object.keys(geom.attributes)) {
    if (!keep.has(attrName)) {
      geom.deleteAttribute(attrName);
    }
  }

  return geom;
}

function safeMerge(
  parts: THREE.BufferGeometry[],
  includeColor = false
): THREE.BufferGeometry {
  const normalized = parts.map((p) => normalizeForMerge(p, includeColor));
  const merged = mergeGeometries(normalized, false);
  for (const g of normalized) {
    g.dispose();
  }
  if (!merged) {
    throw new Error("mergeGeometries returned null for diorama geometry.");
  }
  return merged;
}

function createBowLoopGeometry(
  dirX: number,
  dirZ: number,
  loopLen: number,
  loopHeight: number,
  thickness: number
): THREE.BufferGeometry {
  const sideX = -dirZ;
  const sideZ = dirX;
  const points = [
    new THREE.Vector3(dirX * 0.02, 0.02, dirZ * 0.02),
    new THREE.Vector3(
      dirX * loopLen * 0.42 + sideX * 0.03,
      loopHeight * 0.88,
      dirZ * loopLen * 0.42 + sideZ * 0.03
    ),
    new THREE.Vector3(dirX * loopLen, loopHeight * 0.62, dirZ * loopLen),
    new THREE.Vector3(
      dirX * loopLen * 0.72 - sideX * 0.03,
      loopHeight * 0.14,
      dirZ * loopLen * 0.72 - sideZ * 0.03
    ),
    new THREE.Vector3(dirX * 0.03, 0.01, dirZ * 0.03),
  ];

  const curve = new THREE.CatmullRomCurve3(points, false, "catmullrom", 0.55);
  const tube = new THREE.TubeGeometry(curve, 18, thickness, 7, false);
  // Gently flatten vertically so tube reads like folded satin ribbon
  tube.scale(1, 0.66, 1);
  tube.computeVertexNormals();
  return tube;
}

function createBowTailGeometry(
  dirX: number,
  dirZ: number,
  tailLen: number,
  ribbonThickness: number
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(dirX * 0.04, 0.02, dirZ * 0.04),
    new THREE.Vector3(dirX * tailLen * 0.45, 0.032, dirZ * tailLen * 0.45),
    new THREE.Vector3(dirX * tailLen, 0.008, dirZ * tailLen),
  ]);
  const tube = new THREE.TubeGeometry(curve, 10, ribbonThickness, 6, false);
  tube.scale(1, 0.34, 1);
  tube.computeVertexNormals();
  return tube;
}

function buildGiftArchetype(spec: ArchetypeSpec): GiftArchetypeGeometry {
  const lidWidth = spec.baseWidth + spec.lidOverhang;
  const lidDepth = spec.baseDepth + spec.lidOverhang;
  const ribbonThickness = 0.022;

  // Hinge pivot sits at rear top edge of the box base: (0, baseHeight, -lidDepth / 2)
  const hingeLocalY = spec.baseHeight;
  const hingeLocalZ = -lidDepth / 2;
  const lidLocalCenterY = spec.lidHeight * 0.5 - spec.lidOverlap;
  const lidLocalCenterZ = lidDepth * 0.5;
  const lidTopLocalY = spec.lidHeight - spec.lidOverlap;

  // 1. Base paper (bottom rests cleanly at y = 0)
  const basePaperRaw = new RoundedBoxGeometry(
    spec.baseWidth,
    spec.baseHeight,
    spec.baseDepth,
    3,
    spec.bevel
  );
  basePaperRaw.translate(0, spec.baseHeight * 0.5, 0);
  const basePaper = normalizeForMerge(basePaperRaw);

  // 2. Base crossed satin ribbons
  const baseBandX = new RoundedBoxGeometry(
    spec.baseWidth + ribbonThickness * 2,
    spec.baseHeight - 0.015,
    spec.ribbonWidth,
    2,
    0.01
  );
  baseBandX.translate(0, spec.baseHeight * 0.5, 0);

  const baseBandZ = new RoundedBoxGeometry(
    spec.ribbonWidth,
    spec.baseHeight - 0.015,
    spec.baseDepth + ribbonThickness * 2,
    2,
    0.01
  );
  baseBandZ.translate(0, spec.baseHeight * 0.5, 0);

  const baseRibbon = safeMerge([baseBandX, baseBandZ]);

  // 3. Lid paper in hinge-local space
  const lidPaperRaw = new RoundedBoxGeometry(
    lidWidth,
    spec.lidHeight,
    lidDepth,
    3,
    spec.bevel * 0.85
  );
  lidPaperRaw.translate(0, lidLocalCenterY, lidLocalCenterZ);
  const lidPaper = normalizeForMerge(lidPaperRaw);

  // 4. Lid crossed ribbons + double-loop bow + tails + knot (all in hinge-local space)
  const lidRibbonParts: THREE.BufferGeometry[] = [];

  const lidBandX = new RoundedBoxGeometry(
    lidWidth + ribbonThickness * 2,
    spec.lidHeight + ribbonThickness * 1.4,
    spec.ribbonWidth,
    2,
    0.01
  );
  lidBandX.translate(0, lidLocalCenterY + ribbonThickness * 0.3, lidLocalCenterZ);
  lidRibbonParts.push(lidBandX);

  const lidBandZ = new RoundedBoxGeometry(
    spec.ribbonWidth,
    spec.lidHeight + ribbonThickness * 1.4,
    lidDepth + ribbonThickness * 2,
    2,
    0.01
  );
  lidBandZ.translate(0, lidLocalCenterY + ribbonThickness * 0.3, lidLocalCenterZ);
  lidRibbonParts.push(lidBandZ);

  const bowY = lidTopLocalY + ribbonThickness * 0.9;
  const bowLen = 0.36 * spec.bowScale;
  const bowHeight = 0.25 * spec.bowScale;
  const bowTube = 0.052 * spec.bowScale;

  // Double-loop crossed bow (4 loops at 45°/135° offsets for lush silhouette)
  const loopAngles = [0.22, Math.PI + 0.22, Math.PI * 0.5 - 0.16, -Math.PI * 0.5 - 0.16];
  for (let i = 0; i < loopAngles.length; i += 1) {
    const ang = loopAngles[i] ?? 0;
    const scaleFactor = i < 2 ? 1.0 : 0.84;
    const loop = createBowLoopGeometry(
      Math.cos(ang),
      Math.sin(ang),
      bowLen * scaleFactor,
      bowHeight * scaleFactor,
      bowTube * (i < 2 ? 1.0 : 0.9)
    );
    loop.translate(0, bowY, lidLocalCenterZ);
    lidRibbonParts.push(loop);
  }

  // Two gently resting ribbon tails angled toward the front corners
  const tailAngles = [Math.PI * 0.25 + 0.32, Math.PI * 0.75 - 0.24];
  for (const ang of tailAngles) {
    const tail = createBowTailGeometry(
      Math.cos(ang),
      Math.sin(ang),
      0.34 * spec.bowScale,
      0.044 * spec.bowScale
    );
    tail.translate(0, bowY, lidLocalCenterZ);
    lidRibbonParts.push(tail);
  }

  // Center knot
  const knot = new RoundedBoxGeometry(
    0.16 * spec.bowScale,
    0.105 * spec.bowScale,
    0.145 * spec.bowScale,
    2,
    0.035 * spec.bowScale
  );
  knot.translate(0, bowY + 0.045 * spec.bowScale, lidLocalCenterZ);
  lidRibbonParts.push(knot);

  const lidRibbon = safeMerge(lidRibbonParts);

  const maxSpan = Math.max(lidWidth, lidDepth);
  return {
    index: spec.index,
    baseWidth: spec.baseWidth,
    baseDepth: spec.baseDepth,
    baseHeight: spec.baseHeight,
    lidWidth,
    lidDepth,
    lidHeight: spec.lidHeight,
    hingeLocalY,
    hingeLocalZ,
    shadowScale: maxSpan * 1.45,
    ringScale: maxSpan * 1.58,
    basePaper,
    baseRibbon,
    lidPaper,
    lidRibbon,
    dispose: () => {
      basePaper.dispose();
      baseRibbon.dispose();
      lidPaper.dispose();
      lidRibbon.dispose();
    },
  };
}

export function createGiftArchetypes(): readonly [
  GiftArchetypeGeometry,
  GiftArchetypeGeometry,
  GiftArchetypeGeometry,
] {
  return [
    buildGiftArchetype(ARCHETYPE_SPECS[0]),
    buildGiftArchetype(ARCHETYPE_SPECS[1]),
    buildGiftArchetype(ARCHETYPE_SPECS[2]),
  ];
}

/**
 * Generates stacked, softly displaced evergreen pine geometries with
 * vertex-colored normal-up snow caps (shadow-safe on Three.js r188).
 */
export function createPineTreeGeometries(): PineTreeGeometries {
  // Trunk sinks slightly below y = 0 so slopes never leave floating trunks
  const trunkRaw = new THREE.CylinderGeometry(0.14, 0.24, 1.15, 7, 1);
  trunkRaw.translate(0, 0.28, 0);
  const trunk = normalizeForMerge(trunkRaw, false);

  const tiers = [
    { radius: 1.18, height: 1.42, y: 1.28, radialSegs: 11, rot: 0.0 },
    { radius: 0.96, height: 1.32, y: 2.02, radialSegs: 10, rot: 0.42 },
    { radius: 0.72, height: 1.18, y: 2.7, radialSegs: 9, rot: 0.94 },
    { radius: 0.46, height: 0.96, y: 3.32, radialSegs: 8, rot: 1.35 },
  ];

  const foliageParts: THREE.BufferGeometry[] = [];
  const pineDark = new THREE.Color("#1D3F35");
  const pineMid = new THREE.Color("#295647");
  const snowShadow = new THREE.Color("#D5E1EF");
  const snowCap = new THREE.Color("#EEF3F9");
  const tmpColor = new THREE.Color();

  for (let tIdx = 0; tIdx < tiers.length; tIdx += 1) {
    const tier = tiers[tIdx];
    if (!tier) continue;
    const rng = mulberry32(4200 + tIdx * 97);
    const cone = new THREE.ConeGeometry(
      tier.radius,
      tier.height,
      tier.radialSegs,
      3,
      false
    );
    const pos = cone.getAttribute("position");

    // Organic scalloped bough silhouette
    for (let i = 0; i < pos.count; i += 1) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const radial = Math.hypot(vx, vz);
      const hNorm = (vy + tier.height * 0.5) / tier.height; // 0 bottom .. 1 tip

      if (radial > 0.001 && hNorm < 0.96) {
        const angle = Math.atan2(vz, vx);
        const scallop = 0.88 + 0.16 * Math.abs(Math.sin(angle * (tier.radialSegs * 0.5)));
        const droop = (1 - hNorm) * 0.08 * Math.sin(angle * 3.0 + tIdx);
        const jitter = (rng() - 0.5) * 0.035;
        pos.setX(i, vx * scallop + vx * jitter);
        pos.setZ(i, vz * scallop + vz * jitter);
        pos.setY(i, vy - droop);
      }
    }

    cone.rotateY(tier.rot);
    cone.translate(0, tier.y, 0);
    cone.computeVertexNormals();

    const nonIdx = normalizeForMerge(cone, true);
    const nPos = nonIdx.getAttribute("position");
    const nNorm = nonIdx.getAttribute("normal");
    const nCol = nonIdx.getAttribute("color");

    for (let i = 0; i < nPos.count; i += 1) {
      const px = nPos.getX(i);
      const py = nPos.getY(i);
      const pz = nPos.getZ(i);
      const ny = nNorm.getY(i);
      const localH = (py - (tier.y - tier.height * 0.5)) / tier.height;
      const angle = Math.atan2(pz, px);
      const radial = Math.hypot(px, pz);
      const snowWave = 0.12 * Math.sin(angle * 5.0 + tIdx * 1.9);
      const upFactor = Math.max(0, Math.min(1, (ny + 0.15) * 1.25));

      // Top third + upper upward-facing scalloped ridges collect fluffy snow
      const capThreshold = 0.56 - snowWave - (tIdx === tiers.length - 1 ? 0.14 : 0);
      let snowAmt = 0;
      if (ny > -0.1) {
        const heightSnow = Math.max(
          0,
          Math.min(1, (localH - capThreshold) / 0.24)
        );
        const ridgeSnow =
          radial > tier.radius * 0.52 && localH > 0.14 && upFactor > 0.35
            ? Math.max(0, Math.min(0.65, (0.55 + snowWave - localH * 0.2)))
            : 0;
        snowAmt = Math.max(heightSnow, ridgeSnow);
      }

      if (ny < -0.35) {
        // Underside shadow green
        tmpColor.copy(pineDark);
      } else {
        const gMix = Math.max(0, Math.min(1, localH * 0.8 + upFactor * 0.25));
        tmpColor.lerpColors(pineDark, pineMid, gMix);
        if (snowAmt > 0) {
          const sTone = upFactor > 0.65 ? snowCap : snowShadow;
          tmpColor.lerp(sTone, Math.min(1, snowAmt * 0.96));
        }
      }

      nCol.setXYZ(i, tmpColor.r, tmpColor.g, tmpColor.b);
    }
    nCol.needsUpdate = true;
    foliageParts.push(nonIdx);
  }

  const foliage = safeMerge(foliageParts, true);

  return {
    trunk,
    foliage,
    dispose: () => {
      trunk.dispose();
      foliage.dispose();
    },
  };
}

/**
 * Generates an evenly tessellated snow bowl disk using elliptical grid mapping
 * (no center triangle pinch artifacts) displaced by getGroundHeight and lit
 * using exact analytic normals from getGroundNormal.
 */
export function createTerrainBowlGeometry(
  terrainSeed: number,
  segments: number
): THREE.BufferGeometry {
  const radius = TERRAIN_BOWL_RADIUS;
  const geom = new THREE.PlaneGeometry(2, 2, segments, segments);
  geom.rotateX(-Math.PI / 2);

  const pos = geom.getAttribute("position");
  const norm = geom.getAttribute("normal");
  const colors = new Float32Array(pos.count * 3);

  const snowBright = new THREE.Color("#F0F4FA");
  const snowCool = new THREE.Color("#DCE6F3");
  const snowRim = new THREE.Color("#E8EEF7");
  const tmpColor = new THREE.Color();

  for (let i = 0; i < pos.count; i += 1) {
    const u = pos.getX(i); // in [-1, 1]
    const v = pos.getZ(i); // in [-1, 1]

    // Elliptical grid map from square [-1,1]^2 to disk of TERRAIN_BOWL_RADIUS
    const x = radius * u * Math.sqrt(Math.max(0, 1 - (v * v) * 0.5));
    const z = radius * v * Math.sqrt(Math.max(0, 1 - (u * u) * 0.5));

    const y = getGroundHeight(x, z, terrainSeed);
    const n = getGroundNormal(x, z, terrainSeed);

    pos.setXYZ(i, x, y, z);
    norm.setXYZ(i, n.x, n.y, n.z);

    // Subtle cool-blue tint in shallow hollows & gentle warm-white on crests
    const dist = Math.hypot(x, z);
    const driftMix = Math.max(0, Math.min(1, 0.55 + y * 0.14 - Math.max(0, dist - 22) * 0.01));
    tmpColor.lerpColors(snowCool, snowBright, driftMix);
    if (dist > 26) {
      tmpColor.lerp(snowRim, Math.min(1, (dist - 26) / 22));
    }
    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }

  geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  pos.needsUpdate = true;
  norm.needsUpdate = true;
  geom.computeBoundingSphere();

  return geom;
}
