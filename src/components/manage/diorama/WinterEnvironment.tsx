"use client";

import { useEffect, useMemo, useRef } from "react";
import { Environment, Lightformer } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import {
  deriveSeed,
  generateTreeObstacles,
  getGroundHeight,
  mulberry32,
  randomRange,
} from "@/lib/world";
import {
  createPineTreeGeometries,
  createTerrainBowlGeometry,
} from "./geometries";

interface WinterEnvironmentProps {
  terrainSeed: number;
  terrainSegments: number;
  shadowsEnabled: boolean;
  shadowMapSize: number;
  swayEnabled: boolean;
  reducedMotion: boolean;
  paused: boolean;
}

interface TreeInstanceData {
  x: number;
  z: number;
  groundY: number;
  scale: number;
  rotationY: number;
  swayPhase: number;
  swayAmp: number;
  isInner: boolean;
}

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uMid;
  uniform vec3 uHorizon;
  uniform vec3 uSunDir;
  uniform vec3 uSunTint;

  varying vec3 vWorldDir;

  void main() {
    float h = clamp(vWorldDir.y, 0.0, 1.0);
    vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.28, h));
    col = mix(col, uZenith, smoothstep(0.24, 0.88, h));

    float sunDot = max(dot(normalize(vWorldDir), normalize(uSunDir)), 0.0);
    float halo = pow(sunDot, 10.0) * 0.16 + pow(sunDot, 64.0) * 0.2;
    col = mix(col, uSunTint, clamp(halo, 0.0, 0.34));

    gl_FragColor = vec4(col, 1.0);
  }
`;

const SUN_POSITION: [number, number, number] = [18, 16, 14];
const OUTER_TREE_COUNT = 28;
const OUTER_RING_MIN = 28.5;
const OUTER_RING_MAX = 42.5;

const LIGHT_OFFSETS: ReadonlyArray<[number, number, number]> = [
  [0.98, 0.92, 0.15],
  [-0.86, 1.05, -0.45],
  [0.32, 1.72, 0.72],
  [-0.58, 1.88, 0.56],
  [0.44, 2.48, -0.32],
  [0.0, 3.84, 0.0],
];

export function WinterEnvironment({
  terrainSeed,
  terrainSegments,
  shadowsEnabled,
  shadowMapSize,
  swayEnabled,
  reducedMotion,
  paused,
}: WinterEnvironmentProps) {
  const { gl } = useThree();
  const dirLightRef = useRef<THREE.DirectionalLight | null>(null);
  const trunkMeshRef = useRef<THREE.InstancedMesh | null>(null);
  const foliageMeshRef = useRef<THREE.InstancedMesh | null>(null);
  const fairyLightMeshRef = useRef<THREE.InstancedMesh | null>(null);
  const swayTimeRef = useRef(0);

  const scratchDummy = useMemo(() => new THREE.Object3D(), []);

  const terrainGeom = useMemo(
    () => createTerrainBowlGeometry(terrainSeed, terrainSegments),
    [terrainSeed, terrainSegments]
  );

  const treeGeoms = useMemo(() => createPineTreeGeometries(), []);

  const fairyLightGeom = useMemo(() => new THREE.SphereGeometry(0.056, 8, 8), []);

  const fairyLightMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: "#FFFFFF",
        toneMapped: false,
      }),
    []
  );

  const skyMaterial = useMemo(() => {
    const sunDir = new THREE.Vector3(...SUN_POSITION).normalize();
    return new THREE.ShaderMaterial({
      uniforms: {
        uZenith: { value: new THREE.Color("#180D2F") },
        uMid: { value: new THREE.Color("#341F56") },
        uHorizon: { value: new THREE.Color("#6B4E91") },
        uSunDir: { value: sunDir },
        uSunTint: { value: new THREE.Color("#E9D5FF") },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
  }, []);

  const trunkMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: "#4E3A2B",
        roughness: 0.94,
        metalness: 0.0,
      }),
    []
  );

  const foliageMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: "#FFFFFF",
        vertexColors: true,
        roughness: 0.88,
        metalness: 0.0,
      }),
    []
  );

  const snowMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: "#FFFFFF",
        vertexColors: true,
        roughness: 0.92,
        metalness: 0.0,
      }),
    []
  );

  // Inner collision-synced ring from src/lib/world + visual-only distant backdrop ring
  const trees = useMemo<TreeInstanceData[]>(() => {
    const inner = generateTreeObstacles(terrainSeed);
    const list: TreeInstanceData[] = inner.map((tree) => ({
      x: tree.x,
      z: tree.z,
      groundY: tree.groundY,
      scale: tree.scale,
      rotationY: tree.rotationY,
      swayPhase: tree.id * 1.17 + tree.x * 0.13,
      swayAmp: 0.016,
      isInner: true,
    }));

    const rng = mulberry32(deriveSeed(terrainSeed, "outer-backdrop-trees"));
    const sectorSpan = (Math.PI * 2) / OUTER_TREE_COUNT;
    for (let i = 0; i < OUTER_TREE_COUNT; i += 1) {
      const angle =
        i * sectorSpan + randomRange(rng, 0.1 * sectorSpan, 0.9 * sectorSpan);
      const radius = Math.sqrt(
        randomRange(
          rng,
          OUTER_RING_MIN * OUTER_RING_MIN,
          OUTER_RING_MAX * OUTER_RING_MAX
        )
      );
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const groundY = getGroundHeight(x, z, terrainSeed);
      list.push({
        x,
        z,
        groundY,
        scale: randomRange(rng, 1.05, 1.75),
        rotationY: randomRange(rng, -Math.PI, Math.PI),
        swayPhase: i * 0.89 + 3.1,
        swayAmp: 0.012,
        isInner: false,
      });
    }

    return list;
  }, [terrainSeed]);

  const innerTreeCount = useMemo(
    () => trees.filter((t) => t.isInner).length,
    [trees]
  );
  const totalFairyLights = innerTreeCount * LIGHT_OFFSETS.length;

  // Write static trunk, initial foliage & minimal fairy-light transforms
  useEffect(() => {
    const trunkMesh = trunkMeshRef.current;
    const foliageMesh = foliageMeshRef.current;
    const lightMesh = fairyLightMeshRef.current;
    if (!trunkMesh || !foliageMesh) return;

    trunkMesh.count = trees.length;
    foliageMesh.count = trees.length;

    const warmPearl = new THREE.Color("#FFEAC2");
    const softLavender = new THREE.Color("#E4C4FF");
    let lightIdx = 0;

    for (let i = 0; i < trees.length; i += 1) {
      const t = trees[i];
      if (!t) continue;
      scratchDummy.position.set(t.x, t.groundY, t.z);
      scratchDummy.rotation.set(0, t.rotationY, 0);
      scratchDummy.scale.setScalar(t.scale);
      scratchDummy.updateMatrix();
      trunkMesh.setMatrixAt(i, scratchDummy.matrix);
      foliageMesh.setMatrixAt(i, scratchDummy.matrix);

      if (lightMesh && t.isInner) {
        const cosR = Math.cos(t.rotationY);
        const sinR = Math.sin(t.rotationY);
        for (let j = 0; j < LIGHT_OFFSETS.length; j += 1) {
          const offset = LIGHT_OFFSETS[j]!;
          const lx = offset[0] * t.scale;
          const ly = offset[1] * t.scale;
          const lz = offset[2] * t.scale;
          const wx = t.x + lx * cosR + lz * sinR;
          const wz = t.z - lx * sinR + lz * cosR;
          const isTopStar = j === LIGHT_OFFSETS.length - 1;
          scratchDummy.position.set(wx, t.groundY + ly, wz);
          scratchDummy.rotation.set(0, 0, 0);
          scratchDummy.scale.setScalar(isTopStar ? 1.4 : 0.95);
          scratchDummy.updateMatrix();
          lightMesh.setMatrixAt(lightIdx, scratchDummy.matrix);
          lightMesh.setColorAt(
            lightIdx,
            isTopStar || (i + j) % 2 === 0 ? warmPearl : softLavender
          );
          lightIdx += 1;
        }
      }
    }

    trunkMesh.instanceMatrix.needsUpdate = true;
    foliageMesh.instanceMatrix.needsUpdate = true;
    trunkMesh.computeBoundingSphere();
    foliageMesh.computeBoundingSphere();
    if (lightMesh) {
      lightMesh.count = lightIdx;
      lightMesh.instanceMatrix.needsUpdate = true;
      if (lightMesh.instanceColor) lightMesh.instanceColor.needsUpdate = true;
      lightMesh.computeBoundingSphere();
    }
  }, [trees, scratchDummy]);

  // Force directional light shadow map reallocation & sync renderer shadow toggle
  useEffect(() => {
    gl.shadowMap.enabled = shadowsEnabled;
    gl.shadowMap.type = THREE.PCFShadowMap;
    gl.shadowMap.needsUpdate = shadowsEnabled;

    const light = dirLightRef.current;
    if (!light) return;
    light.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    if (light.shadow.map) {
      light.shadow.map.dispose();
      light.shadow.map = null;
    }
    light.shadow.needsUpdate = shadowsEnabled;
  }, [gl, shadowMapSize, shadowsEnabled]);

  useEffect(() => {
    return () => {
      terrainGeom.dispose();
    };
  }, [terrainGeom]);

  useEffect(() => {
    return () => {
      treeGeoms.dispose();
      fairyLightGeom.dispose();
      fairyLightMat.dispose();
      skyMaterial.dispose();
      trunkMat.dispose();
      foliageMat.dispose();
      snowMat.dispose();
    };
  }, [treeGeoms, fairyLightGeom, fairyLightMat, skyMaterial, trunkMat, foliageMat, snowMat]);

  useFrame((_, delta) => {
    if (paused || !swayEnabled || reducedMotion) return;
    const foliageMesh = foliageMeshRef.current;
    if (!foliageMesh) return;

    swayTimeRef.current += Math.min(delta, 0.05);
    const time = swayTimeRef.current;

    for (let i = 0; i < trees.length; i += 1) {
      const t = trees[i];
      if (!t) continue;
      const swayX = Math.sin(time * 0.72 + t.swayPhase) * t.swayAmp;
      const swayZ = Math.cos(time * 0.56 + t.swayPhase * 1.2) * t.swayAmp * 0.8;
      scratchDummy.position.set(t.x, t.groundY, t.z);
      scratchDummy.rotation.set(swayX, t.rotationY, swayZ);
      scratchDummy.scale.setScalar(t.scale);
      scratchDummy.updateMatrix();
      foliageMesh.setMatrixAt(i, scratchDummy.matrix);
    }

    foliageMesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <group name="winter-environment">
      <color attach="background" args={["#23133D"]} />
      <fog attach="fog" args={["#321F4E", 26, 70]} />

      {/* Twilight violet winter sky gradient dome */}
      <mesh name="sky-dome" material={skyMaterial} frustumCulled={false}>
        <sphereGeometry args={[95, 32, 24]} />
      </mesh>

      {/* Soft lavender moonlight & snow bounce */}
      <hemisphereLight args={["#CCB7F2", "#4E3B6E", 1.2]} />

      {/* Pale moon-silver-lavender key light with PCFShadowMap */}
      <directionalLight
        ref={dirLightRef}
        position={SUN_POSITION}
        color="#F6EEFF"
        intensity={2.55}
        castShadow={shadowsEnabled}
        shadow-mapSize={[shadowMapSize, shadowMapSize]}
        shadow-camera-left={-19}
        shadow-camera-right={19}
        shadow-camera-top={19}
        shadow-camera-bottom={-19}
        shadow-camera-near={1}
        shadow-camera-far={65}
        shadow-normalBias={0.04}
        shadow-bias={-0.0002}
        shadow-radius={3}
      />

      {/* Procedural Lightformer reflections for metallic satin ribbons (no HDRI) */}
      <Environment resolution={64} frames={1} environmentIntensity={0.55}>
        <Lightformer
          form="rect"
          intensity={2.4}
          color="#FFF4DF"
          position={[12, 10, 8]}
          scale={[10, 10, 1]}
          target={[0, 0, 0]}
        />
        <Lightformer
          form="ring"
          intensity={1.25}
          color="#CFE2F8"
          position={[0, 14, 0]}
          rotation={[Math.PI / 2, 0, 0]}
          scale={18}
        />
        <Lightformer
          form="rect"
          intensity={0.95}
          color="#E7EFF8"
          position={[-12, 5, -10]}
          scale={[14, 8, 1]}
          target={[0, 0, 0]}
        />
      </Environment>

      {/* Displaced snow bowl clearing */}
      <mesh
        name="snow-bowl"
        geometry={terrainGeom}
        material={snowMat}
        receiveShadow={shadowsEnabled}
      />

      {/* Instanced pine ring (collision-synced inner + distant outer backdrop) */}
      <instancedMesh
        ref={trunkMeshRef}
        args={[treeGeoms.trunk, trunkMat, trees.length]}
        castShadow={shadowsEnabled}
        receiveShadow={shadowsEnabled}
        frustumCulled={false}
        dispose={null}
      />
      <instancedMesh
        ref={foliageMeshRef}
        args={[treeGeoms.foliage, foliageMat, trees.length]}
        castShadow={shadowsEnabled}
        receiveShadow={shadowsEnabled}
        frustumCulled={false}
        dispose={null}
      />
      {/* Minimal glowing fairy-light dots on inner evergreen ring */}
      {totalFairyLights > 0 && (
        <instancedMesh
          ref={fairyLightMeshRef}
          args={[fairyLightGeom, fairyLightMat, totalFairyLights]}
          frustumCulled={false}
          dispose={null}
        />
      )}
    </group>
  );
}
