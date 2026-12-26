"use client";

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { deriveSeed, mulberry32, randomRange } from "@/lib/world";
import type { SnowBurstHandle } from "./types";

interface SnowParticlesProps {
  terrainSeed: number;
  count: number;
  reducedMotion: boolean;
  paused: boolean;
}

const SNOW_VOLUME_RADIUS = 30.0;
const SNOW_VOLUME_HEIGHT = 20.0;
const SNOW_BASE_Y = -0.6;
const MAX_BURST_PARTICLES = 128;

const AMBIENT_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uHeight;
  uniform float uBaseY;
  uniform float uPixelRatio;
  uniform float uSpeedScale;

  attribute float aSize;
  attribute float aSpeed;
  attribute float aPhase;
  attribute float aDrift;

  varying float vAlpha;

  void main() {
    float fallDist = uTime * aSpeed * uSpeedScale;
    float yLocal = mod(position.y - fallDist - uBaseY, uHeight);
    if (yLocal < 0.0) {
      yLocal += uHeight;
    }
    float y = yLocal + uBaseY;

    float swayT = uTime * (0.42 + aPhase * 0.14) * uSpeedScale + aPhase;
    vec3 pos = vec3(
      position.x + sin(swayT) * aDrift,
      y,
      position.z + cos(swayT * 0.85 + 1.4) * aDrift * 0.82
    );

    float fadeTop = smoothstep(uHeight, uHeight - 2.4, yLocal);
    float fadeBottom = smoothstep(0.0, 1.8, yLocal);
    vAlpha = 0.72 * fadeTop * fadeBottom;

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float dist = max(1.0, -mvPos.z);
    gl_PointSize = clamp((aSize * uPixelRatio * 28.0) / dist, 1.4, 9.0);
  }
`;

const AMBIENT_FRAG = /* glsl */ `
  varying float vAlpha;

  void main() {
    vec2 centered = gl_PointCoord - vec2(0.5);
    float r = length(centered);
    if (r > 0.5) discard;
    float soft = 1.0 - smoothstep(0.08, 0.5, r);
    gl_FragColor = vec4(0.95, 0.90, 1.0, soft * vAlpha);
  }
`;

const VIOLET_MOTE_COUNT = 150;

const MOTE_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uHeight;
  uniform float uBaseY;
  uniform float uPixelRatio;
  uniform float uSpeedScale;

  attribute float aSize;
  attribute float aSpeed;
  attribute float aPhase;
  attribute float aDrift;

  varying float vAlpha;

  void main() {
    float riseDist = uTime * aSpeed * uSpeedScale;
    float yLocal = mod(position.y + riseDist - uBaseY, uHeight);
    if (yLocal < 0.0) {
      yLocal += uHeight;
    }
    float y = yLocal + uBaseY;

    float swayT = uTime * 0.34 * uSpeedScale + aPhase;
    vec3 pos = vec3(
      position.x + sin(swayT) * aDrift,
      y,
      position.z + cos(swayT * 0.78 + 2.1) * aDrift * 0.85
    );

    float fadeTop = smoothstep(uHeight, uHeight - 2.6, yLocal);
    float fadeBottom = smoothstep(0.0, 1.6, yLocal);
    float twinkle = 0.55 + 0.45 * sin(uTime * 1.9 + aPhase * 3.7);
    vAlpha = 0.62 * fadeTop * fadeBottom * twinkle;

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float dist = max(1.0, -mvPos.z);
    gl_PointSize = clamp((aSize * uPixelRatio * 34.0) / dist, 1.6, 11.0);
  }
`;

const MOTE_FRAG = /* glsl */ `
  varying float vAlpha;

  void main() {
    vec2 centered = gl_PointCoord - vec2(0.5);
    float r = length(centered);
    if (r > 0.5) discard;
    float glow = pow(1.0 - r * 2.0, 2.2);
    gl_FragColor = vec4(0.76, 0.52, 1.0, glow * vAlpha);
  }
`;

const BURST_VERT = /* glsl */ `
  uniform float uPixelRatio;

  attribute float aSize;
  attribute float aAlpha;

  varying float vAlpha;

  void main() {
    vAlpha = aAlpha;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float dist = max(1.0, -mvPos.z);
    gl_PointSize = clamp((aSize * uPixelRatio * 42.0) / dist, 1.5, 18.0);
  }
`;

const BURST_FRAG = /* glsl */ `
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.01) discard;
    vec2 centered = gl_PointCoord - vec2(0.5);
    float r = length(centered);
    if (r > 0.5) discard;
    float soft = 1.0 - smoothstep(0.06, 0.5, r);
    gl_FragColor = vec4(0.95, 0.975, 1.0, soft * vAlpha);
  }
`;

interface BurstSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  baseSize: number;
}

export const SnowParticles = forwardRef<SnowBurstHandle, SnowParticlesProps>(
  function SnowParticles({ terrainSeed, count, reducedMotion, paused }, ref) {
    const timeRef = useRef(0);
    const burstCursorRef = useRef(0);
    const activeBurstCountRef = useRef(0);
    const burstRngRef = useRef<() => number>(mulberry32(99173));

    const ambientGeom = useMemo(() => {
      const rng = mulberry32(deriveSeed(terrainSeed, "snowfall-gpu"));
      const geom = new THREE.BufferGeometry();
      const positions = new Float32Array(count * 3);
      const sizes = new Float32Array(count);
      const speeds = new Float32Array(count);
      const phases = new Float32Array(count);
      const drifts = new Float32Array(count);

      for (let i = 0; i < count; i += 1) {
        const r = Math.sqrt(rng()) * SNOW_VOLUME_RADIUS;
        const theta = rng() * Math.PI * 2;
        positions[i * 3] = Math.cos(theta) * r;
        positions[i * 3 + 1] = SNOW_BASE_Y + rng() * SNOW_VOLUME_HEIGHT;
        positions[i * 3 + 2] = Math.sin(theta) * r;

        sizes[i] = randomRange(rng, 1.8, 4.2);
        speeds[i] = randomRange(rng, 0.55, 1.25);
        phases[i] = randomRange(rng, 0, Math.PI * 2);
        drifts[i] = randomRange(rng, 0.28, 0.92);
      }

      geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geom.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
      geom.setAttribute("aSpeed", new THREE.BufferAttribute(speeds, 1));
      geom.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
      geom.setAttribute("aDrift", new THREE.BufferAttribute(drifts, 1));
      geom.computeBoundingSphere();
      return geom;
    }, [terrainSeed, count]);

    const ambientMat = useMemo(() => {
      return new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uHeight: { value: SNOW_VOLUME_HEIGHT },
          uBaseY: { value: SNOW_BASE_Y },
          uPixelRatio: { value: typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1 },
          uSpeedScale: { value: 1 },
        },
        vertexShader: AMBIENT_VERT,
        fragmentShader: AMBIENT_FRAG,
        transparent: true,
        depthWrite: false,
      });
    }, []);

    const moteGeom = useMemo(() => {
      const rng = mulberry32(deriveSeed(terrainSeed, "violet-motes-gpu"));
      const geom = new THREE.BufferGeometry();
      const positions = new Float32Array(VIOLET_MOTE_COUNT * 3);
      const sizes = new Float32Array(VIOLET_MOTE_COUNT);
      const speeds = new Float32Array(VIOLET_MOTE_COUNT);
      const phases = new Float32Array(VIOLET_MOTE_COUNT);
      const drifts = new Float32Array(VIOLET_MOTE_COUNT);

      for (let i = 0; i < VIOLET_MOTE_COUNT; i += 1) {
        const r = Math.sqrt(rng()) * (SNOW_VOLUME_RADIUS * 0.92);
        const theta = rng() * Math.PI * 2;
        positions[i * 3] = Math.cos(theta) * r;
        positions[i * 3 + 1] = 0.2 + rng() * 14.0;
        positions[i * 3 + 2] = Math.sin(theta) * r;

        sizes[i] = randomRange(rng, 2.0, 4.6);
        speeds[i] = randomRange(rng, 0.14, 0.38);
        phases[i] = randomRange(rng, 0, Math.PI * 2);
        drifts[i] = randomRange(rng, 0.35, 1.05);
      }

      geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geom.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
      geom.setAttribute("aSpeed", new THREE.BufferAttribute(speeds, 1));
      geom.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
      geom.setAttribute("aDrift", new THREE.BufferAttribute(drifts, 1));
      geom.computeBoundingSphere();
      return geom;
    }, [terrainSeed]);

    const moteMat = useMemo(() => {
      return new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uHeight: { value: 14.0 },
          uBaseY: { value: 0.2 },
          uPixelRatio: {
            value:
              typeof window !== "undefined"
                ? Math.min(window.devicePixelRatio || 1, 2)
                : 1,
          },
          uSpeedScale: { value: 1 },
        },
        vertexShader: MOTE_VERT,
        fragmentShader: MOTE_FRAG,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
    }, []);

    // Pre-allocated pooled impact burst buffers (zero runtime GC)
    const burstState = useMemo(() => {
      const slots: BurstSlot[] = new Array(MAX_BURST_PARTICLES);
      for (let i = 0; i < MAX_BURST_PARTICLES; i += 1) {
        slots[i] = {
          active: false,
          x: 0,
          y: -100,
          z: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          age: 0,
          life: 0.6,
          baseSize: 3.0,
        };
      }
      const posArr = new Float32Array(MAX_BURST_PARTICLES * 3);
      const sizeArr = new Float32Array(MAX_BURST_PARTICLES);
      const alphaArr = new Float32Array(MAX_BURST_PARTICLES);
      for (let i = 0; i < MAX_BURST_PARTICLES; i += 1) {
        posArr[i * 3 + 1] = -100;
      }

      const geom = new THREE.BufferGeometry();
      const posAttr = new THREE.BufferAttribute(posArr, 3);
      posAttr.setUsage(THREE.DynamicDrawUsage);
      const sizeAttr = new THREE.BufferAttribute(sizeArr, 1);
      sizeAttr.setUsage(THREE.DynamicDrawUsage);
      const alphaAttr = new THREE.BufferAttribute(alphaArr, 1);
      alphaAttr.setUsage(THREE.DynamicDrawUsage);

      geom.setAttribute("position", posAttr);
      geom.setAttribute("aSize", sizeAttr);
      geom.setAttribute("aAlpha", alphaAttr);

      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uPixelRatio: { value: typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1 },
        },
        vertexShader: BURST_VERT,
        fragmentShader: BURST_FRAG,
        transparent: true,
        depthWrite: false,
      });

      return { slots, posArr, sizeArr, alphaArr, posAttr, sizeAttr, alphaAttr, geom, mat };
    }, []);

    useEffect(() => {
      return () => {
        ambientGeom.dispose();
        moteGeom.dispose();
      };
    }, [ambientGeom, moteGeom]);

    useEffect(() => {
      return () => {
        ambientMat.dispose();
        moteMat.dispose();
        burstState.geom.dispose();
        burstState.mat.dispose();
      };
    }, [ambientMat, moteMat, burstState]);

    useEffect(() => {
      ambientMat.uniforms.uSpeedScale!.value = reducedMotion ? 0.25 : 1.0;
      moteMat.uniforms.uSpeedScale!.value = reducedMotion ? 0.2 : 1.0;
    }, [ambientMat, moteMat, reducedMotion]);

    useImperativeHandle(
      ref,
      () => ({
        triggerBurst(x: number, y: number, z: number, intensity = 1) {
          if (reducedMotion || paused) return;
          const rng = burstRngRef.current;
          const spawnCount = Math.max(4, Math.min(18, Math.round(14 * intensity)));

          for (let i = 0; i < spawnCount; i += 1) {
            const idx = burstCursorRef.current % MAX_BURST_PARTICLES;
            burstCursorRef.current += 1;
            const slot = burstState.slots[idx];
            if (!slot) continue;
            if (!slot.active) {
              activeBurstCountRef.current += 1;
            }

            const ang = (i / spawnCount) * Math.PI * 2 + randomRange(rng, -0.25, 0.25);
            const speedOut = randomRange(rng, 0.75, 2.15) * (0.7 + 0.35 * intensity);
            const speedUp = randomRange(rng, 0.85, 2.1) * (0.75 + 0.25 * intensity);
            const ringR = randomRange(rng, 0.14, 0.36);

            slot.active = true;
            slot.x = x + Math.cos(ang) * ringR;
            slot.y = y + 0.08 + rng() * 0.08;
            slot.z = z + Math.sin(ang) * ringR;
            slot.vx = Math.cos(ang) * speedOut;
            slot.vy = speedUp;
            slot.vz = Math.sin(ang) * speedOut;
            slot.age = 0;
            slot.life = randomRange(rng, 0.42, 0.78);
            slot.baseSize = randomRange(rng, 2.2, 4.6) * (0.85 + 0.25 * intensity);

            burstState.posArr[idx * 3] = slot.x;
            burstState.posArr[idx * 3 + 1] = slot.y;
            burstState.posArr[idx * 3 + 2] = slot.z;
            burstState.sizeArr[idx] = slot.baseSize;
            burstState.alphaArr[idx] = 0.85;
          }

          burstState.posAttr.needsUpdate = true;
          burstState.sizeAttr.needsUpdate = true;
          burstState.alphaAttr.needsUpdate = true;
        },
      }),
      [burstState, paused, reducedMotion]
    );

    useFrame((state, delta) => {
      if (paused) return;
      const dt = Math.min(delta, 0.05);
      timeRef.current += dt;

      const dpr = Math.min(state.gl.getPixelRatio(), 2);
      ambientMat.uniforms.uTime!.value = timeRef.current;
      ambientMat.uniforms.uPixelRatio!.value = dpr;
      moteMat.uniforms.uTime!.value = timeRef.current;
      moteMat.uniforms.uPixelRatio!.value = dpr;
      burstState.mat.uniforms.uPixelRatio!.value = dpr;

      if (activeBurstCountRef.current > 0) {
        const drag = Math.exp(-3.4 * dt);
        const gravity = -3.8;
        let stillActive = 0;

        for (let i = 0; i < MAX_BURST_PARTICLES; i += 1) {
          const slot = burstState.slots[i];
          if (!slot || !slot.active) continue;

          slot.age += dt;
          if (slot.age >= slot.life) {
            slot.active = false;
            burstState.alphaArr[i] = 0;
            burstState.posArr[i * 3 + 1] = -100;
            continue;
          }

          stillActive += 1;
          slot.vx *= drag;
          slot.vz *= drag;
          slot.vy += gravity * dt;

          slot.x += slot.vx * dt;
          slot.y += slot.vy * dt;
          slot.z += slot.vz * dt;

          const t = slot.age / slot.life;
          burstState.posArr[i * 3] = slot.x;
          burstState.posArr[i * 3 + 1] = slot.y;
          burstState.posArr[i * 3 + 2] = slot.z;
          burstState.sizeArr[i] = slot.baseSize * (1 + t * 0.55);
          burstState.alphaArr[i] = (1 - t) * (1 - t) * 0.82;
        }

        activeBurstCountRef.current = stillActive;
        burstState.posAttr.needsUpdate = true;
        burstState.sizeAttr.needsUpdate = true;
        burstState.alphaAttr.needsUpdate = true;
      }
    });

    return (
      <group name="snow-particles">
        <points
          geometry={ambientGeom}
          material={ambientMat}
          frustumCulled={false}
          renderOrder={3}
        />
        <points
          geometry={moteGeom}
          material={moteMat}
          frustumCulled={false}
          renderOrder={3}
        />
        <points
          geometry={burstState.geom}
          material={burstState.mat}
          frustumCulled={false}
          renderOrder={4}
        />
      </group>
    );
  }
);
