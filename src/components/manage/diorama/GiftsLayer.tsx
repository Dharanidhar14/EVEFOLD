"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useFrame, useThree } from "@react-three/fiber";
import gsap from "gsap";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { OwnerGiftItemDto } from "@/lib/api-types";
import { MAX_GIFTS_LIMIT, R_PLAY } from "@/lib/constants";
import { GIFT_PALETTE_META } from "@/lib/palette";
import {
  generateTreeObstacles,
  getGiftFootprintRadius,
  getGroundHeight,
  getGroundNormal,
  quantizeCoordinatePair,
  resolveDragSeparation,
} from "@/lib/world";
import type { GiftCircle } from "@/lib/world";
import { createGiftArchetypes } from "./geometries";
import { createDioramaTextures } from "./textures";
import type {
  DioramaHoverInfo,
  GiftArchetypeIndex,
  GiftLayerHandle,
  SnowBurstHandle,
  WinterDioramaSceneProps,
} from "./types";

interface GiftsLayerProps {
  terrainSeed: number;
  gifts: ReadonlyArray<OwnerGiftItemDto>;
  seenGiftIds: ReadonlySet<string>;
  selectedGiftId: string | null;
  openedGiftId: string | null;
  lockedPulseGiftId: string | null;
  lockedPulseNonce: number;
  shadowsEnabled: boolean;
  reducedMotion: boolean;
  paused: boolean;
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
  snowBurstRef: React.RefObject<SnowBurstHandle | null>;
  onGiftsSeen: WinterDioramaSceneProps["onGiftsSeen"];
  onGiftHover: WinterDioramaSceneProps["onGiftHover"];
  onGiftClick: WinterDioramaSceneProps["onGiftClick"];
  onGiftSelect: WinterDioramaSceneProps["onGiftSelect"];
  onGiftMoveCommit: WinterDioramaSceneProps["onGiftMoveCommit"];
}

interface GiftAnimState {
  id: string;
  archetype: GiftArchetypeIndex;
  bucketIndex: number;
  shadowIndex: number;
  radius: number;
  posX: number;
  posZ: number;
  rotationY: number;
  groundY: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  dropOffsetY: number;
  liftY: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  tiltX: number;
  tiltZ: number;
  jingleOffsetY: number;
  jingleRotX: number;
  jingleRotZ: number;
  lidAngle: number;
}

interface ActivePointerInteraction {
  pointerId: number;
  pointerType: string;
  giftId: string;
  mode: "pressed" | "dragging";
  startClientX: number;
  startClientY: number;
  startTimeMs: number;
  dragStartGroundY: number;
  grabOffsetX: number;
  grabOffsetZ: number;
  snapshotPosX: number;
  snapshotPosZ: number;
  snapshotRotY: number;
  lastTargetX: number;
  lastTargetZ: number;
  lastMoveTimeMs: number;
  velTiltX: number;
  velTiltZ: number;
}

interface ArchetypeMeshRefs {
  basePaper: THREE.InstancedMesh | null;
  baseRibbon: THREE.InstancedMesh | null;
  lidPaper: THREE.InstancedMesh | null;
  lidRibbon: THREE.InstancedMesh | null;
}

const ARCHETYPE_COUNT = 3;
const MAX_CAPACITY = MAX_GIFTS_LIMIT;
const OPEN_LID_ANGLE = (-115 * Math.PI) / 180;
const DRAG_LIFT_HEIGHT = 0.35;
const MOUSE_DRAG_THRESHOLD_PX = 6;
const TOUCH_DRAG_THRESHOLD_PX = 10;
const CLICK_MAX_DURATION_MS = 500;
const MAX_TILT_RAD = (6 * Math.PI) / 180;
const NORMAL_BLEND = 0.65;

const UP_VEC = new THREE.Vector3(0, 1, 0);

function getArchetypeIndex(placementSeed: number): GiftArchetypeIndex {
  const idx = Math.abs(Math.trunc(placementSeed)) % ARCHETYPE_COUNT;
  return (idx === 1 ? 1 : idx === 2 ? 2 : 0) as GiftArchetypeIndex;
}

function initInstanceColor(mesh: THREE.InstancedMesh): void {
  if (!mesh.instanceColor) {
    mesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(MAX_CAPACITY * 3).fill(1),
      3
    );
  }
}

export const GiftsLayer = forwardRef<GiftLayerHandle, GiftsLayerProps>(
  function GiftsLayer(
    {
      terrainSeed,
      gifts,
      seenGiftIds,
      selectedGiftId,
      openedGiftId,
      lockedPulseGiftId,
      lockedPulseNonce,
      shadowsEnabled,
      reducedMotion,
      paused,
      controlsRef,
      snowBurstRef,
      onGiftsSeen,
      onGiftHover,
      onGiftClick,
      onGiftSelect,
      onGiftMoveCommit,
    },
    ref
  ) {
    const { camera, gl } = useThree();

    const meshRefs = useRef<[ArchetypeMeshRefs, ArchetypeMeshRefs, ArchetypeMeshRefs]>([
      { basePaper: null, baseRibbon: null, lidPaper: null, lidRibbon: null },
      { basePaper: null, baseRibbon: null, lidPaper: null, lidRibbon: null },
      { basePaper: null, baseRibbon: null, lidPaper: null, lidRibbon: null },
    ]);
    const shadowMeshRef = useRef<THREE.InstancedMesh | null>(null);
    const dragShadowMeshRef = useRef<THREE.Mesh | null>(null);
    const hoverRingMeshRef = useRef<THREE.Mesh | null>(null);
    const openedGlowGroupRef = useRef<THREE.Group | null>(null);
    const openedGlowQuadRef = useRef<THREE.Mesh | null>(null);
    const openedLightRef = useRef<THREE.PointLight | null>(null);

    const animStatesRef = useRef<Map<string, GiftAnimState>>(new Map());
    const bucketGiftIdsRef = useRef<[string[], string[], string[]]>([[], [], []]);
    const startedDropIdsRef = useRef<Set<string>>(new Set());
    const pendingSeenIdsRef = useRef<Set<string>>(new Set());
    const seenFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const dropTimelinesRef = useRef<Map<string, gsap.core.Timeline>>(new Map());
    const liftTweensRef = useRef<Map<string, gsap.core.Tween>>(new Map());
    const jingleTimelinesRef = useRef<Map<string, gsap.core.Timeline>>(new Map());
    const lidTweensRef = useRef<Map<string, gsap.core.Tween>>(new Map());

    const activePointersRef = useRef<Map<number, string>>(new Map());
    const interactionRef = useRef<ActivePointerInteraction | null>(null);
    const hoveredGiftIdRef = useRef<string | null>(null);
    const lastPulseNonceRef = useRef<number>(lockedPulseNonce);
    const lastOpenedIdRef = useRef<string | null>(null);
    const dirtyMatricesRef = useRef<boolean>(true);
    const activeAnimCountRef = useRef<number>(0);
    const glowPhaseRef = useRef<number>(0);

    // Keep latest props in refs so DOM event handlers & GSAP callbacks stay fresh
    const propsRef = useRef({
      gifts,
      seenGiftIds,
      selectedGiftId,
      openedGiftId,
      terrainSeed,
      reducedMotion,
      paused,
      onGiftsSeen,
      onGiftHover,
      onGiftClick,
      onGiftSelect,
      onGiftMoveCommit,
    });
    propsRef.current = {
      gifts,
      seenGiftIds,
      selectedGiftId,
      openedGiftId,
      terrainSeed,
      reducedMotion,
      paused,
      onGiftsSeen,
      onGiftHover,
      onGiftClick,
      onGiftSelect,
      onGiftMoveCommit,
    };

    const giftByIdRef = useRef<Map<string, OwnerGiftItemDto>>(new Map());

    // Precompute obstacles for smooth drag separation
    const treeObstacles = useMemo(
      () => generateTreeObstacles(terrainSeed),
      [terrainSeed]
    );
    const obstaclesRef = useRef(treeObstacles);
    obstaclesRef.current = treeObstacles;

    // Shared procedural singletons (explicitly disposed on unmount)
    const archetypes = useMemo(() => createGiftArchetypes(), []);
    const textures = useMemo(() => createDioramaTextures(), []);

    const materials = useMemo(() => {
      const paper = new THREE.MeshStandardMaterial({
        color: "#FFFFFF",
        vertexColors: false,
        roughness: 0.82,
        metalness: 0.04,
        bumpMap: textures.paper.bumpMap,
        bumpScale: 0.011,
        roughnessMap: textures.paper.roughnessMap,
      });

      const ribbon = new THREE.MeshStandardMaterial({
        color: "#FFFFFF",
        vertexColors: false,
        roughness: 0.28,
        metalness: 0.78,
      });

      const shadow = new THREE.MeshBasicMaterial({
        map: textures.contactShadow,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });

      const dragShadow = new THREE.MeshBasicMaterial({
        map: textures.contactShadow,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });

      const hoverRing = new THREE.MeshBasicMaterial({
        map: textures.hoverRing,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      });

      const glowQuad = new THREE.MeshBasicMaterial({
        map: textures.glow,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

      const innerLiner = new THREE.MeshBasicMaterial({
        color: "#FFE3A1",
        transparent: true,
        opacity: 0.92,
      });

      return { paper, ribbon, shadow, dragShadow, hoverRing, glowQuad, innerLiner };
    }, [textures]);

    const quadGeom = useMemo(() => {
      const g = new THREE.PlaneGeometry(1, 1);
      g.rotateX(-Math.PI / 2);
      return g;
    }, []);

    // Scratch math objects (zero allocations in useFrame / pointermove)
    const scratch = useMemo(
      () => ({
        matParent: new THREE.Matrix4(),
        matHinge: new THREE.Matrix4(),
        matRotX: new THREE.Matrix4(),
        matLid: new THREE.Matrix4(),
        matDecal: new THREE.Matrix4(),
        quatGround: new THREE.Quaternion(),
        quatYaw: new THREE.Quaternion(),
        quatTilt: new THREE.Quaternion(),
        quatFinal: new THREE.Quaternion(),
        eulerTilt: new THREE.Euler(0, 0, 0, "XYZ"),
        vecPos: new THREE.Vector3(),
        vecScale: new THREE.Vector3(),
        vecNorm: new THREE.Vector3(),
        vecUpTmp: new THREE.Vector3(),
        vecNdc: new THREE.Vector2(),
        vecHit: new THREE.Vector3(),
        raycaster: new THREE.Raycaster(),
        dragPlane: new THREE.Plane(UP_VEC, 0),
        colorTmp: new THREE.Color(),
      }),
      []
    );

    const writeAllMatrices = () => {
      const states = animStatesRef.current;
      const buckets = bucketGiftIdsRef.current;
      const shadowMesh = shadowMeshRef.current;
      const activeDragId =
        interactionRef.current?.mode === "dragging"
          ? interactionRef.current.giftId
          : null;

      for (let archIdx = 0; archIdx < ARCHETYPE_COUNT; archIdx += 1) {
        const refs = meshRefs.current[archIdx];
        const arch = archetypes[archIdx];
        const ids = buckets[archIdx];
        if (!refs || !arch || !ids) continue;

        const { basePaper, baseRibbon, lidPaper, lidRibbon } = refs;
        if (!basePaper || !baseRibbon || !lidPaper || !lidRibbon) continue;

        for (let i = 0; i < ids.length; i += 1) {
          const id = ids[i];
          if (!id) continue;
          const st = states.get(id);
          if (!st) continue;

          scratch.vecNorm.set(st.normalX, st.normalY, st.normalZ).normalize();
          scratch.vecNorm.lerp(UP_VEC, 1 - NORMAL_BLEND).normalize();
          scratch.quatGround.setFromUnitVectors(UP_VEC, scratch.vecNorm);
          scratch.quatYaw.setFromAxisAngle(UP_VEC, st.rotationY);
          scratch.eulerTilt.set(
            st.tiltX + st.jingleRotX,
            0,
            st.tiltZ + st.jingleRotZ
          );
          scratch.quatTilt.setFromEuler(scratch.eulerTilt);

          scratch.quatFinal
            .copy(scratch.quatGround)
            .multiply(scratch.quatYaw)
            .multiply(scratch.quatTilt);

          const totalY = st.groundY + st.dropOffsetY + st.liftY + st.jingleOffsetY;
          scratch.vecPos.set(st.posX, totalY, st.posZ);
          scratch.vecScale.set(
            st.radius * st.scaleX,
            st.radius * st.scaleY,
            st.radius * st.scaleZ
          );
          scratch.matParent.compose(
            scratch.vecPos,
            scratch.quatFinal,
            scratch.vecScale
          );

          basePaper.setMatrixAt(i, scratch.matParent);
          baseRibbon.setMatrixAt(i, scratch.matParent);

          // Rear-hinged lid matrix in base-local coordinates
          scratch.matHinge.makeTranslation(0, arch.hingeLocalY, arch.hingeLocalZ);
          scratch.matRotX.makeRotationX(st.lidAngle);
          scratch.matLid
            .copy(scratch.matParent)
            .multiply(scratch.matHinge)
            .multiply(scratch.matRotX);

          lidPaper.setMatrixAt(i, scratch.matLid);
          lidRibbon.setMatrixAt(i, scratch.matLid);

          // Ground contact shadow decal
          if (shadowMesh) {
            if (activeDragId === id) {
              scratch.vecScale.set(0, 0, 0);
              scratch.matDecal.compose(
                scratch.vecPos,
                scratch.quatGround,
                scratch.vecScale
              );
              shadowMesh.setMatrixAt(st.shadowIndex, scratch.matDecal);
            } else {
              const heightAboveGround = Math.max(
                0,
                st.dropOffsetY + st.liftY + st.jingleOffsetY
              );
              const shrink = Math.max(0.28, 1 - heightAboveGround * 0.085);
              const s = st.radius * arch.shadowScale * shrink;
              // Exact terrain normal orientation for decal
              scratch.vecNorm.set(st.normalX, st.normalY, st.normalZ).normalize();
              scratch.quatGround.setFromUnitVectors(UP_VEC, scratch.vecNorm);
              scratch.vecPos
                .set(st.posX, st.groundY, st.posZ)
                .addScaledVector(scratch.vecNorm, 0.022);
              scratch.vecScale.set(s, 1, s);
              scratch.matDecal.compose(
                scratch.vecPos,
                scratch.quatGround,
                scratch.vecScale
              );
              shadowMesh.setMatrixAt(st.shadowIndex, scratch.matDecal);
            }
          }
        }

        basePaper.instanceMatrix.needsUpdate = true;
        baseRibbon.instanceMatrix.needsUpdate = true;
        lidPaper.instanceMatrix.needsUpdate = true;
        lidRibbon.instanceMatrix.needsUpdate = true;

        // Keep InstancedMesh bounding spheres up to date so Three.js raycaster
        // always detects every gift on hover/click after initial load, drops, or drags.
        if (ids.length > 0) {
          basePaper.computeBoundingSphere();
          baseRibbon.computeBoundingSphere();
          lidPaper.computeBoundingSphere();
          lidRibbon.computeBoundingSphere();
        }
      }

      if (shadowMesh) {
        shadowMesh.instanceMatrix.needsUpdate = true;
      }

      // Dedicated expanded shadow decal under actively dragged gift
      const dragShadow = dragShadowMeshRef.current;
      if (dragShadow) {
        if (activeDragId) {
          const st = states.get(activeDragId);
          const arch = st ? archetypes[st.archetype] : undefined;
          if (st && arch) {
            const s = st.radius * arch.shadowScale * 1.18;
            scratch.vecNorm.set(st.normalX, st.normalY, st.normalZ).normalize();
            dragShadow.visible = true;
            dragShadow.position
              .set(st.posX, st.groundY, st.posZ)
              .addScaledVector(scratch.vecNorm, 0.026);
            dragShadow.quaternion.setFromUnitVectors(UP_VEC, scratch.vecNorm);
            dragShadow.scale.set(s, 1, s);
          } else {
            dragShadow.visible = false;
          }
        } else {
          dragShadow.visible = false;
        }
      }

      // Hover or selected golden ring decal
      const ringMesh = hoverRingMeshRef.current;
      if (ringMesh) {
        const ringId =
          activeDragId ??
          hoveredGiftIdRef.current ??
          propsRef.current.selectedGiftId;
        const st = ringId ? states.get(ringId) : undefined;
        const arch = st ? archetypes[st.archetype] : undefined;
        if (st && arch && st.dropOffsetY < 1.2) {
          const s =
            st.radius * arch.ringScale * (activeDragId === ringId ? 1.08 : 1.0);
          scratch.vecNorm.set(st.normalX, st.normalY, st.normalZ).normalize();
          ringMesh.visible = true;
          ringMesh.position
            .set(st.posX, st.groundY, st.posZ)
            .addScaledVector(scratch.vecNorm, 0.032);
          ringMesh.quaternion.setFromUnitVectors(UP_VEC, scratch.vecNorm);
          ringMesh.scale.set(s, 1, s);
        } else {
          ringMesh.visible = false;
        }
      }

      // Shared warm interior glow + point light on opened gift
      const glowGroup = openedGlowGroupRef.current;
      const openId = propsRef.current.openedGiftId;
      if (glowGroup) {
        const st = openId ? states.get(openId) : undefined;
        const arch = st ? archetypes[st.archetype] : undefined;
        if (st && arch && st.lidAngle < -0.15) {
          glowGroup.visible = true;
          scratch.vecNorm.set(st.normalX, st.normalY, st.normalZ).normalize();
          scratch.vecNorm.lerp(UP_VEC, 1 - NORMAL_BLEND).normalize();
          scratch.quatGround.setFromUnitVectors(UP_VEC, scratch.vecNorm);
          scratch.quatYaw.setFromAxisAngle(UP_VEC, st.rotationY);
          scratch.quatFinal.copy(scratch.quatGround).multiply(scratch.quatYaw);

          const baseTopLocalY = (arch.baseHeight + 0.01) * st.radius * st.scaleY;
          scratch.vecUpTmp.copy(UP_VEC).applyQuaternion(scratch.quatFinal);
          scratch.vecPos
            .set(
              st.posX,
              st.groundY + st.dropOffsetY + st.liftY + st.jingleOffsetY,
              st.posZ
            )
            .addScaledVector(scratch.vecUpTmp, baseTopLocalY);
          glowGroup.position.copy(scratch.vecPos);
          glowGroup.quaternion.copy(scratch.quatFinal);
          const w = arch.baseWidth * 0.88 * st.radius * st.scaleX;
          const d = arch.baseDepth * 0.88 * st.radius * st.scaleZ;
          const liner = glowGroup.getObjectByName("opened-inner-liner");
          if (liner) {
            liner.scale.set(w, 1, d);
          }
          const glowQ = openedGlowQuadRef.current;
          if (glowQ) {
            const gScale = Math.max(w, d) * 1.95;
            glowQ.scale.set(gScale, 1, gScale);
          }
        } else {
          glowGroup.visible = false;
        }
      }

      dirtyMatricesRef.current = false;
    };

    const restoreInteractionSnapshot = (interaction: ActivePointerInteraction) => {
      const st = animStatesRef.current.get(interaction.giftId);
      if (st) {
        st.posX = interaction.snapshotPosX;
        st.posZ = interaction.snapshotPosZ;
        st.rotationY = interaction.snapshotRotY;
        st.groundY = getGroundHeight(
          st.posX,
          st.posZ,
          propsRef.current.terrainSeed
        );
        const n = getGroundNormal(
          st.posX,
          st.posZ,
          propsRef.current.terrainSeed
        );
        st.normalX = n.x;
        st.normalY = n.y;
        st.normalZ = n.z;
        st.tiltX = 0;
        st.tiltZ = 0;

        liftTweensRef.current.get(interaction.giftId)?.kill();
        const tween = gsap.to(st, {
          liftY: 0,
          duration: propsRef.current.reducedMotion ? 0 : 0.14,
          ease: "power2.out",
          onUpdate: () => {
            dirtyMatricesRef.current = true;
          },
          onComplete: () => {
            liftTweensRef.current.delete(interaction.giftId);
            dirtyMatricesRef.current = true;
          },
        });
        liftTweensRef.current.set(interaction.giftId, tween);
        dirtyMatricesRef.current = true;
      }
      if (controlsRef.current) {
        controlsRef.current.enabled = true;
      }
      gl.domElement.style.cursor = "auto";
    };

    const cancelActiveInteraction = () => {
      const interaction = interactionRef.current;
      if (!interaction) return;
      interactionRef.current = null;
      try {
        if (gl.domElement.hasPointerCapture(interaction.pointerId)) {
          gl.domElement.releasePointerCapture(interaction.pointerId);
        }
      } catch {
        // Ignore capture release errors
      }
      restoreInteractionSnapshot(interaction);
    };

    useImperativeHandle(
      ref,
      () => ({
        cancelInteraction: cancelActiveInteraction,
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      []
    );

    // Pre-initialize instanceColor buffers before first render
    useLayoutEffect(() => {
      for (let a = 0; a < ARCHETYPE_COUNT; a += 1) {
        const refs = meshRefs.current[a];
        if (!refs) continue;
        if (refs.basePaper) initInstanceColor(refs.basePaper);
        if (refs.baseRibbon) initInstanceColor(refs.baseRibbon);
        if (refs.lidPaper) initInstanceColor(refs.lidPaper);
        if (refs.lidRibbon) initInstanceColor(refs.lidRibbon);
      }
    }, []);

    // Dispose procedural geometries, materials, textures, and active GSAP tweens on unmount
    useEffect(() => {
      const dropTimelines = dropTimelinesRef.current;
      const liftTweens = liftTweensRef.current;
      const jingleTimelines = jingleTimelinesRef.current;
      const lidTweens = lidTweensRef.current;
      const startedDrops = startedDropIdsRef.current;

      return () => {
        if (seenFlushTimerRef.current !== null) {
          clearTimeout(seenFlushTimerRef.current);
          seenFlushTimerRef.current = null;
        }
        pendingSeenIdsRef.current.clear();

        for (const [id, tl] of dropTimelines.entries()) {
          tl.kill();
          startedDrops.delete(id);
        }
        dropTimelines.clear();

        for (const tw of liftTweens.values()) tw.kill();
        liftTweens.clear();

        for (const tl of jingleTimelines.values()) tl.kill();
        jingleTimelines.clear();

        for (const tw of lidTweens.values()) tw.kill();
        lidTweens.clear();

        for (const arch of archetypes) arch.dispose();
        textures.dispose();
        quadGeom.dispose();
        materials.paper.dispose();
        materials.ribbon.dispose();
        materials.shadow.dispose();
        materials.dragShadow.dispose();
        materials.hoverRing.dispose();
        materials.glowQuad.dispose();
        materials.innerLiner.dispose();
      };
    }, [archetypes, textures, quadGeom, materials]);

    // Synchronize gift DTO list -> instanced buckets, colors, and drop animations
    useLayoutEffect(() => {
      const states = animStatesRef.current;
      const buckets: [string[], string[], string[]] = [[], [], []];
      const byId = new Map<string, OwnerGiftItemDto>();
      const activeIds = new Set<string>();
      const newUnseenGifts: Array<{ dto: OwnerGiftItemDto; st: GiftAnimState }> =
        [];

      const cappedCount = Math.min(gifts.length, MAX_CAPACITY);
      const activeDragId = interactionRef.current?.giftId ?? null;

      for (let i = 0; i < cappedCount; i += 1) {
        const dto = gifts[i];
        if (!dto) continue;
        activeIds.add(dto.id);
        byId.set(dto.id, dto);

        const archIdx = getArchetypeIndex(dto.placementSeed);
        const bucket = buckets[archIdx]!;
        const bucketIndex = bucket.length;
        bucket.push(dto.id);

        const alreadySeen =
          seenGiftIds.has(dto.id) || startedDropIdsRef.current.has(dto.id);
        let st = states.get(dto.id);

        if (!st) {
          const groundY = getGroundHeight(dto.posX, dto.posZ, terrainSeed);
          const n = getGroundNormal(dto.posX, dto.posZ, terrainSeed);
          st = {
            id: dto.id,
            archetype: archIdx,
            bucketIndex,
            shadowIndex: i,
            radius: getGiftFootprintRadius(dto.placementSeed),
            posX: dto.posX,
            posZ: dto.posZ,
            rotationY: dto.rotationY,
            groundY,
            normalX: n.x,
            normalY: n.y,
            normalZ: n.z,
            dropOffsetY: alreadySeen || reducedMotion ? 0 : 7.5,
            liftY: 0,
            scaleX: 1,
            scaleY: 1,
            scaleZ: 1,
            tiltX: 0,
            tiltZ: 0,
            jingleOffsetY: 0,
            jingleRotX: 0,
            jingleRotZ: 0,
            lidAngle: dto.id === openedGiftId ? OPEN_LID_ANGLE : 0,
          };
          states.set(dto.id, st);
          if (!alreadySeen) {
            newUnseenGifts.push({ dto, st });
          }
        } else {
          st.archetype = archIdx;
          st.bucketIndex = bucketIndex;
          st.shadowIndex = i;
          // Update server position unless actively dragging this gift
          if (activeDragId !== dto.id) {
            st.posX = dto.posX;
            st.posZ = dto.posZ;
            st.rotationY = dto.rotationY;
            st.groundY = getGroundHeight(dto.posX, dto.posZ, terrainSeed);
            const n = getGroundNormal(dto.posX, dto.posZ, terrainSeed);
            st.normalX = n.x;
            st.normalY = n.y;
            st.normalZ = n.z;
          }
          // Re-queue if StrictMode killed an in-flight drop before it completed
          if (!alreadySeen && !dropTimelinesRef.current.has(dto.id)) {
            newUnseenGifts.push({ dto, st });
          }
        }
      }

      // Prune deleted gifts if any
      for (const existingId of Array.from(states.keys())) {
        if (!activeIds.has(existingId)) {
          dropTimelinesRef.current.get(existingId)?.kill();
          dropTimelinesRef.current.delete(existingId);
          liftTweensRef.current.get(existingId)?.kill();
          liftTweensRef.current.delete(existingId);
          jingleTimelinesRef.current.get(existingId)?.kill();
          jingleTimelinesRef.current.delete(existingId);
          lidTweensRef.current.get(existingId)?.kill();
          lidTweensRef.current.delete(existingId);
          startedDropIdsRef.current.delete(existingId);
          states.delete(existingId);
        }
      }

      bucketGiftIdsRef.current = buckets;
      giftByIdRef.current = byId;

      // Update instance counts and palette colors
      for (let archIdx = 0; archIdx < ARCHETYPE_COUNT; archIdx += 1) {
        const refs = meshRefs.current[archIdx];
        const ids = buckets[archIdx]!;
        if (!refs) continue;
        const { basePaper, baseRibbon, lidPaper, lidRibbon } = refs;
        if (!basePaper || !baseRibbon || !lidPaper || !lidRibbon) continue;

        initInstanceColor(basePaper);
        initInstanceColor(baseRibbon);
        initInstanceColor(lidPaper);
        initInstanceColor(lidRibbon);

        basePaper.count = ids.length;
        baseRibbon.count = ids.length;
        lidPaper.count = ids.length;
        lidRibbon.count = ids.length;

        for (let i = 0; i < ids.length; i += 1) {
          const dto = byId.get(ids[i]!);
          if (!dto) continue;
          const palette = GIFT_PALETTE_META[dto.colorKey];

          scratch.colorTmp.set(palette.box);
          basePaper.setColorAt(i, scratch.colorTmp);
          lidPaper.setColorAt(i, scratch.colorTmp);

          scratch.colorTmp.set(palette.ribbon);
          baseRibbon.setColorAt(i, scratch.colorTmp);
          lidRibbon.setColorAt(i, scratch.colorTmp);
        }

        if (basePaper.instanceColor) basePaper.instanceColor.needsUpdate = true;
        if (lidPaper.instanceColor) lidPaper.instanceColor.needsUpdate = true;
        if (baseRibbon.instanceColor) baseRibbon.instanceColor.needsUpdate = true;
        if (lidRibbon.instanceColor) lidRibbon.instanceColor.needsUpdate = true;
      }

      if (shadowMeshRef.current) {
        shadowMeshRef.current.count = cappedCount;
      }

      dirtyMatricesRef.current = true;
      writeAllMatrices();

      // Schedule staggered drop-from-above entrance for unseen gifts
      if (newUnseenGifts.length > 0) {
        const batchIds = newUnseenGifts.map((entry) => entry.dto.id);

        if (reducedMotion) {
          for (const entry of newUnseenGifts) {
            startedDropIdsRef.current.add(entry.dto.id);
            entry.st.dropOffsetY = 0;
            entry.st.scaleX = 1;
            entry.st.scaleY = 1;
            entry.st.scaleZ = 1;
          }
          dirtyMatricesRef.current = true;
          queueMicrotask(() => {
            propsRef.current.onGiftsSeen(batchIds);
          });
          return;
        }

        const total = newUnseenGifts.length;
        const staggerStep =
          total > 1 ? Math.min(0.18, 2.4 / (total - 1)) : 0;

        const enqueueSeen = (id: string) => {
          pendingSeenIdsRef.current.add(id);
          if (seenFlushTimerRef.current !== null) {
            clearTimeout(seenFlushTimerRef.current);
          }
          seenFlushTimerRef.current = setTimeout(() => {
            seenFlushTimerRef.current = null;
            if (pendingSeenIdsRef.current.size === 0) return;
            const ids = Array.from(pendingSeenIdsRef.current);
            pendingSeenIdsRef.current.clear();
            propsRef.current.onGiftsSeen(ids);
          }, 90);
        };

        newUnseenGifts.forEach((entry, idx) => {
          const { dto, st } = entry;
          startedDropIdsRef.current.add(dto.id);
          st.dropOffsetY = 7.5;
          st.scaleX = 1;
          st.scaleY = 1;
          st.scaleZ = 1;

          const tl = gsap.timeline({
            delay: idx * staggerStep,
            onUpdate: () => {
              dirtyMatricesRef.current = true;
            },
            onComplete: () => {
              dropTimelinesRef.current.delete(dto.id);
              activeAnimCountRef.current = Math.max(
                0,
                activeAnimCountRef.current - 1
              );
              st.dropOffsetY = 0;
              st.scaleX = 1;
              st.scaleY = 1;
              st.scaleZ = 1;
              dirtyMatricesRef.current = true;
              enqueueSeen(dto.id);
            },
          });

          activeAnimCountRef.current += 1;

          tl.to(st, {
            dropOffsetY: 0,
            duration: 0.48,
            ease: "power2.in",
          })
            .call(() => {
              snowBurstRef.current?.triggerBurst(
                st.posX,
                st.groundY,
                st.posZ,
                1.0
              );
            })
            .to(st, {
              scaleX: 1.12,
              scaleZ: 1.12,
              scaleY: 0.84,
              duration: 0.08,
              ease: "power2.out",
            })
            .to(st, {
              dropOffsetY: 0.55,
              scaleX: 0.96,
              scaleZ: 0.96,
              scaleY: 1.06,
              duration: 0.14,
              ease: "power2.out",
            })
            .to(st, {
              dropOffsetY: 0,
              scaleX: 1,
              scaleZ: 1,
              scaleY: 1,
              duration: 0.16,
              ease: "power2.inOut",
            })
            .call(() => {
              snowBurstRef.current?.triggerBurst(
                st.posX,
                st.groundY,
                st.posZ,
                0.45
              );
            });

          dropTimelinesRef.current.set(dto.id, tl);
        });
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [gifts, terrainSeed, seenGiftIds, reducedMotion]);

    // Pre-unlock damped jingle shake
    useEffect(() => {
      if (!lockedPulseGiftId || lockedPulseNonce === lastPulseNonceRef.current) {
        return;
      }
      lastPulseNonceRef.current = lockedPulseNonce;
      const st = animStatesRef.current.get(lockedPulseGiftId);
      if (!st || reducedMotion) return;

      jingleTimelinesRef.current.get(lockedPulseGiftId)?.kill();
      const tl = gsap.timeline({
        onUpdate: () => {
          dirtyMatricesRef.current = true;
        },
        onComplete: () => {
          jingleTimelinesRef.current.delete(lockedPulseGiftId);
          st.jingleOffsetY = 0;
          st.jingleRotX = 0;
          st.jingleRotZ = 0;
          dirtyMatricesRef.current = true;
        },
      });

      tl.to(st, {
        jingleOffsetY: 0.12,
        jingleRotZ: 0.08,
        jingleRotX: 0.03,
        duration: 0.08,
        ease: "power2.out",
      })
        .to(st, {
          jingleOffsetY: 0.04,
          jingleRotZ: -0.075,
          jingleRotX: -0.025,
          duration: 0.1,
          ease: "sine.inOut",
        })
        .to(st, {
          jingleOffsetY: 0,
          jingleRotZ: 0.045,
          jingleRotX: 0.015,
          duration: 0.09,
          ease: "sine.inOut",
        })
        .to(st, {
          jingleRotZ: -0.02,
          jingleRotX: -0.008,
          duration: 0.09,
          ease: "sine.inOut",
        })
        .to(st, {
          jingleRotZ: 0,
          jingleRotX: 0,
          duration: 0.09,
          ease: "power2.out",
        });

      jingleTimelinesRef.current.set(lockedPulseGiftId, tl);
    }, [lockedPulseGiftId, lockedPulseNonce, reducedMotion]);

    // Post-unlock rear-hinged -115° lid open / close
    useEffect(() => {
      const prevId = lastOpenedIdRef.current;
      lastOpenedIdRef.current = openedGiftId;

      if (prevId && prevId !== openedGiftId) {
        const prevSt = animStatesRef.current.get(prevId);
        if (prevSt) {
          lidTweensRef.current.get(prevId)?.kill();
          const tw = gsap.to(prevSt, {
            lidAngle: 0,
            duration: reducedMotion ? 0 : 0.42,
            ease: "power2.inOut",
            onUpdate: () => {
              dirtyMatricesRef.current = true;
            },
            onComplete: () => {
              lidTweensRef.current.delete(prevId);
              dirtyMatricesRef.current = true;
            },
          });
          lidTweensRef.current.set(prevId, tw);
        }
      }

      if (openedGiftId) {
        const openSt = animStatesRef.current.get(openedGiftId);
        if (openSt) {
          lidTweensRef.current.get(openedGiftId)?.kill();
          const tw = gsap.to(openSt, {
            lidAngle: OPEN_LID_ANGLE,
            duration: reducedMotion ? 0 : 0.68,
            ease: "back.out(1.28)",
            onUpdate: () => {
              dirtyMatricesRef.current = true;
            },
            onComplete: () => {
              lidTweensRef.current.delete(openedGiftId);
              dirtyMatricesRef.current = true;
            },
          });
          lidTweensRef.current.set(openedGiftId, tw);
        }
      }
      dirtyMatricesRef.current = true;
    }, [openedGiftId, reducedMotion]);

    // Ensure ring updates when selectedGiftId changes
    useEffect(() => {
      dirtyMatricesRef.current = true;
    }, [selectedGiftId]);

    // Native capture-phase pointer state machine (click vs drag, 2-finger cancel, hover)
    useEffect(() => {
      const dom = gl.domElement;

      const pickGiftAtEvent = (
        clientX: number,
        clientY: number
      ): { giftId: string; rect: DOMRect } | null => {
        const rect = dom.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        scratch.vecNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        scratch.vecNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;

        scratch.raycaster.setFromCamera(scratch.vecNdc, camera);
        const pickTargets: THREE.Object3D[] = [];
        const targetToArch = new Map<THREE.Object3D, GiftArchetypeIndex>();

        for (let archIdx = 0; archIdx < ARCHETYPE_COUNT; archIdx += 1) {
          const refs = meshRefs.current[archIdx];
          if (!refs) continue;
          const idx = archIdx as GiftArchetypeIndex;
          for (const mesh of [
            refs.basePaper,
            refs.baseRibbon,
            refs.lidPaper,
            refs.lidRibbon,
          ]) {
            if (mesh && mesh.count > 0) {
              pickTargets.push(mesh);
              targetToArch.set(mesh, idx);
            }
          }
        }

        if (pickTargets.length === 0) return null;
        const hits = scratch.raycaster.intersectObjects(pickTargets, false);
        for (const hit of hits) {
          if (hit.instanceId === undefined) continue;
          const archIdx = targetToArch.get(hit.object);
          if (archIdx === undefined) continue;
          const giftId = bucketGiftIdsRef.current[archIdx]?.[hit.instanceId];
          if (giftId) {
            return { giftId, rect };
          }
        }
        return null;
      };

      const intersectDragPlane = (
        clientX: number,
        clientY: number,
        planeY: number
      ): THREE.Vector3 | null => {
        const rect = dom.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        scratch.vecNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        scratch.vecNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        scratch.raycaster.setFromCamera(scratch.vecNdc, camera);
        scratch.dragPlane.set(UP_VEC, -planeY);
        const hit = scratch.raycaster.ray.intersectPlane(
          scratch.dragPlane,
          scratch.vecHit
        );
        return hit ? scratch.vecHit : null;
      };

      const clearHover = () => {
        if (hoveredGiftIdRef.current !== null) {
          hoveredGiftIdRef.current = null;
          dirtyMatricesRef.current = true;
          propsRef.current.onGiftHover(null);
        }
      };

      const handlePointerDown = (e: PointerEvent) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;

        activePointersRef.current.set(e.pointerId, e.pointerType);

        // Two-finger pinch cancels any active gift press/drag immediately
        if (activePointersRef.current.size >= 2) {
          if (interactionRef.current) {
            cancelActiveInteraction();
          }
          clearHover();
          return;
        }

        const picked = pickGiftAtEvent(e.clientX, e.clientY);
        if (!picked) {
          return;
        }

        const st = animStatesRef.current.get(picked.giftId);
        const dto = giftByIdRef.current.get(picked.giftId);
        if (!st || !dto) return;

        // If user grabs a falling gift mid-drop, finish its drop smoothly now
        const activeDrop = dropTimelinesRef.current.get(picked.giftId);
        if (activeDrop) {
          activeDrop.kill();
          dropTimelinesRef.current.delete(picked.giftId);
          activeAnimCountRef.current = Math.max(
            0,
            activeAnimCountRef.current - 1
          );
          st.dropOffsetY = 0;
          st.scaleX = 1;
          st.scaleY = 1;
          st.scaleZ = 1;
          dirtyMatricesRef.current = true;
          propsRef.current.onGiftsSeen([picked.giftId]);
        }

        const planeHit = intersectDragPlane(e.clientX, e.clientY, st.groundY);
        const grabOffsetX = planeHit ? planeHit.x - st.posX : 0;
        const grabOffsetZ = planeHit ? planeHit.z - st.posZ : 0;

        interactionRef.current = {
          pointerId: e.pointerId,
          pointerType: e.pointerType,
          giftId: picked.giftId,
          mode: "pressed",
          startClientX: e.clientX,
          startClientY: e.clientY,
          startTimeMs: performance.now(),
          dragStartGroundY: st.groundY,
          grabOffsetX,
          grabOffsetZ,
          snapshotPosX: st.posX,
          snapshotPosZ: st.posZ,
          snapshotRotY: st.rotationY,
          lastTargetX: st.posX,
          lastTargetZ: st.posZ,
          lastMoveTimeMs: performance.now(),
          velTiltX: 0,
          velTiltZ: 0,
        };

        if (controlsRef.current) {
          controlsRef.current.enabled = false;
        }
        try {
          dom.setPointerCapture(e.pointerId);
        } catch {
          // Ignore capture errors on synthetic events
        }

        clearHover();
        propsRef.current.onGiftSelect(picked.giftId);
        dom.style.cursor = "grabbing";
        dirtyMatricesRef.current = true;
      };

      const handlePointerMove = (e: PointerEvent) => {
        const interaction = interactionRef.current;
        if (interaction && interaction.pointerId === e.pointerId) {
          if (activePointersRef.current.size >= 2) {
            cancelActiveInteraction();
            return;
          }

          const dx = e.clientX - interaction.startClientX;
          const dy = e.clientY - interaction.startClientY;
          const threshold =
            interaction.pointerType === "touch"
              ? TOUCH_DRAG_THRESHOLD_PX
              : MOUSE_DRAG_THRESHOLD_PX;

          const st = animStatesRef.current.get(interaction.giftId);
          if (!st) {
            cancelActiveInteraction();
            return;
          }

          if (interaction.mode === "pressed") {
            if (Math.hypot(dx, dy) < threshold) {
              return;
            }
            interaction.mode = "dragging";
            liftTweensRef.current.get(interaction.giftId)?.kill();
            const tw = gsap.to(st, {
              liftY: DRAG_LIFT_HEIGHT,
              duration: propsRef.current.reducedMotion ? 0 : 0.14,
              ease: "power2.out",
              onUpdate: () => {
                dirtyMatricesRef.current = true;
              },
              onComplete: () => {
                liftTweensRef.current.delete(interaction.giftId);
              },
            });
            liftTweensRef.current.set(interaction.giftId, tw);
          }

          const planeHit = intersectDragPlane(
            e.clientX,
            e.clientY,
            interaction.dragStartGroundY
          );
          if (!planeHit) return;

          const rawX = planeHit.x - interaction.grabOffsetX;
          const rawZ = planeHit.z - interaction.grabOffsetZ;

          const otherGifts: GiftCircle[] = [];
          for (const other of propsRef.current.gifts) {
            if (other.id === interaction.giftId) continue;
            const otherState = animStatesRef.current.get(other.id);
            otherGifts.push({
              posX: otherState ? otherState.posX : other.posX,
              posZ: otherState ? otherState.posZ : other.posZ,
              placementSeed: other.placementSeed,
            });
          }

          const resolved = resolveDragSeparation({
            targetX: rawX,
            targetZ: rawZ,
            draggedRadius: st.radius,
            otherGifts,
            terrainSeed: propsRef.current.terrainSeed,
            obstacles: obstaclesRef.current,
            maxRadius: R_PLAY,
          });

          const now = performance.now();
          const dtSec = Math.max(0.008, (now - interaction.lastMoveTimeMs) / 1000);
          const vx = (resolved.posX - interaction.lastTargetX) / dtSec;
          const vz = (resolved.posZ - interaction.lastTargetZ) / dtSec;
          interaction.lastTargetX = resolved.posX;
          interaction.lastTargetZ = resolved.posZ;
          interaction.lastMoveTimeMs = now;

          st.posX = resolved.posX;
          st.posZ = resolved.posZ;
          st.groundY = getGroundHeight(
            st.posX,
            st.posZ,
            propsRef.current.terrainSeed
          );
          const n = getGroundNormal(
            st.posX,
            st.posZ,
            propsRef.current.terrainSeed
          );
          st.normalX = n.x;
          st.normalY = n.y;
          st.normalZ = n.z;

          if (!propsRef.current.reducedMotion) {
            interaction.velTiltZ = Math.max(
              -MAX_TILT_RAD,
              Math.min(MAX_TILT_RAD, -vx * 0.012)
            );
            interaction.velTiltX = Math.max(
              -MAX_TILT_RAD,
              Math.min(MAX_TILT_RAD, vz * 0.012)
            );
            st.tiltX += (interaction.velTiltX - st.tiltX) * 0.35;
            st.tiltZ += (interaction.velTiltZ - st.tiltZ) * 0.35;
          }

          dirtyMatricesRef.current = true;
          return;
        }

        // Hover picking (desktop/mouse only when idle & not dragging OrbitControls)
        if (e.pointerType !== "mouse") {
          return;
        }
        // Self-heal any stale pointer entry if mouse buttons are all released
        if (e.buttons === 0 && activePointersRef.current.size > 0) {
          activePointersRef.current.clear();
        }
        if (activePointersRef.current.size > 0) {
          return;
        }

        const picked = pickGiftAtEvent(e.clientX, e.clientY);
        if (!picked) {
          clearHover();
          dom.style.cursor = "auto";
          return;
        }

        const dto = giftByIdRef.current.get(picked.giftId);
        if (!dto) {
          clearHover();
          return;
        }

        hoveredGiftIdRef.current = picked.giftId;
        dirtyMatricesRef.current = true;
        dom.style.cursor = "pointer";

        const info: DioramaHoverInfo = {
          giftId: dto.id,
          senderName: dto.senderName,
          colorKey: dto.colorKey,
          opened: dto.openedAt !== null,
          screenX: e.clientX - picked.rect.left,
          screenY: e.clientY - picked.rect.top,
        };
        propsRef.current.onGiftHover(info);
      };

      const finishPointer = (e: PointerEvent) => {
        activePointersRef.current.delete(e.pointerId);
        const interaction = interactionRef.current;
        if (!interaction || interaction.pointerId !== e.pointerId) return;

        interactionRef.current = null;
        try {
          if (dom.hasPointerCapture(e.pointerId)) {
            dom.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore release failures
        }
        if (controlsRef.current) {
          controlsRef.current.enabled = true;
        }
        dom.style.cursor = "auto";

        const dto = giftByIdRef.current.get(interaction.giftId);
        const st = animStatesRef.current.get(interaction.giftId);
        if (!dto || !st) return;

        if (interaction.mode === "pressed") {
          const elapsed = performance.now() - interaction.startTimeMs;
          if (elapsed < CLICK_MAX_DURATION_MS) {
            propsRef.current.onGiftClick(dto);
          }
          return;
        }

        // Release after dragging -> quantize within R_PLAY, settle onto snow, commit
        const quantized = quantizeCoordinatePair(
          st.posX,
          st.posZ,
          R_PLAY * R_PLAY,
          R_PLAY
        );
        st.posX = quantized.posX;
        st.posZ = quantized.posZ;
        st.groundY = getGroundHeight(
          st.posX,
          st.posZ,
          propsRef.current.terrainSeed
        );
        const n = getGroundNormal(
          st.posX,
          st.posZ,
          propsRef.current.terrainSeed
        );
        st.normalX = n.x;
        st.normalY = n.y;
        st.normalZ = n.z;

        liftTweensRef.current.get(interaction.giftId)?.kill();
        const settleTw = gsap.to(st, {
          liftY: 0,
          tiltX: 0,
          tiltZ: 0,
          duration: propsRef.current.reducedMotion ? 0 : 0.18,
          ease: "power2.out",
          onUpdate: () => {
            dirtyMatricesRef.current = true;
          },
          onComplete: () => {
            liftTweensRef.current.delete(interaction.giftId);
            dirtyMatricesRef.current = true;
          },
        });
        liftTweensRef.current.set(interaction.giftId, settleTw);
        snowBurstRef.current?.triggerBurst(st.posX, st.groundY, st.posZ, 0.42);
        dirtyMatricesRef.current = true;

        propsRef.current.onGiftMoveCommit({
          giftId: dto.id,
          posX: quantized.posX,
          posZ: quantized.posZ,
          rotationY: Math.fround(st.rotationY),
          expectedVersion: dto.version,
        });
      };

      const handlePointerCancel = (e: PointerEvent) => {
        activePointersRef.current.delete(e.pointerId);
        if (interactionRef.current?.pointerId === e.pointerId) {
          cancelActiveInteraction();
        }
      };

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape" && interactionRef.current) {
          cancelActiveInteraction();
        }
      };

      const handleWindowBlur = () => {
        activePointersRef.current.clear();
        if (interactionRef.current) {
          cancelActiveInteraction();
        }
        clearHover();
      };

      dom.addEventListener("pointerdown", handlePointerDown, { capture: true });
      dom.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", finishPointer);
      window.addEventListener("pointercancel", handlePointerCancel);
      window.addEventListener("keydown", handleKeyDown);
      window.addEventListener("blur", handleWindowBlur);

      return () => {
        dom.removeEventListener("pointerdown", handlePointerDown, {
          capture: true,
        });
        dom.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", finishPointer);
        window.removeEventListener("pointercancel", handlePointerCancel);
        window.removeEventListener("keydown", handleKeyDown);
        window.removeEventListener("blur", handleWindowBlur);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [camera, gl, controlsRef, snowBurstRef, scratch]);

    useFrame((_, delta) => {
      if (paused) return;

      // Gently relax drag tilt when stationary while dragging
      const interaction = interactionRef.current;
      if (interaction && interaction.mode === "dragging" && !reducedMotion) {
        const st = animStatesRef.current.get(interaction.giftId);
        if (st && (Math.abs(st.tiltX) > 0.001 || Math.abs(st.tiltZ) > 0.001)) {
          const decay = Math.exp(-9 * Math.min(delta, 0.05));
          st.tiltX *= decay;
          st.tiltZ *= decay;
          dirtyMatricesRef.current = true;
        }
      }

      if (dirtyMatricesRef.current) {
        writeAllMatrices();
      }

      // Soft pulsing warm glow on opened gift
      if (openedGiftId && openedGlowGroupRef.current?.visible) {
        glowPhaseRef.current += Math.min(delta, 0.05);
        const pulse = reducedMotion
          ? 1
          : 0.9 + Math.sin(glowPhaseRef.current * 2.6) * 0.1;
        materials.glowQuad.opacity = 0.78 * pulse;
        if (openedLightRef.current) {
          openedLightRef.current.intensity = 3.2 * pulse;
        }
      }
    });

    return (
      <group name="gifts-layer">
        {/* 3 archetypes x 4 synchronized InstancedMesh layers */}
        {archetypes.map((arch, idx) => (
          <group key={arch.index} name={`gift-archetype-${arch.index}`}>
            <instancedMesh
              ref={(el) => {
                meshRefs.current[idx]!.basePaper = el;
              }}
              args={[arch.basePaper, materials.paper, MAX_CAPACITY]}
              count={0}
              castShadow={shadowsEnabled}
              receiveShadow={shadowsEnabled}
              frustumCulled={false}
              dispose={null}
            />
            <instancedMesh
              ref={(el) => {
                meshRefs.current[idx]!.baseRibbon = el;
              }}
              args={[arch.baseRibbon, materials.ribbon, MAX_CAPACITY]}
              count={0}
              castShadow={shadowsEnabled}
              receiveShadow={shadowsEnabled}
              frustumCulled={false}
              dispose={null}
            />
            <instancedMesh
              ref={(el) => {
                meshRefs.current[idx]!.lidPaper = el;
              }}
              args={[arch.lidPaper, materials.paper, MAX_CAPACITY]}
              count={0}
              castShadow={shadowsEnabled}
              receiveShadow={shadowsEnabled}
              frustumCulled={false}
              dispose={null}
            />
            <instancedMesh
              ref={(el) => {
                meshRefs.current[idx]!.lidRibbon = el;
              }}
              args={[arch.lidRibbon, materials.ribbon, MAX_CAPACITY]}
              count={0}
              castShadow={shadowsEnabled}
              receiveShadow={shadowsEnabled}
              frustumCulled={false}
              dispose={null}
            />
          </group>
        ))}

        {/* Instanced radial contact shadow decals */}
        <instancedMesh
          ref={shadowMeshRef}
          args={[quadGeom, materials.shadow, MAX_CAPACITY]}
          count={0}
          frustumCulled={false}
          renderOrder={1}
          dispose={null}
        />

        {/* Expanded softer shadow for actively dragged gift */}
        <mesh
          ref={dragShadowMeshRef}
          geometry={quadGeom}
          material={materials.dragShadow}
          visible={false}
          renderOrder={1}
          dispose={null}
        />

        {/* Golden hover/selection ring decal */}
        <mesh
          ref={hoverRingMeshRef}
          geometry={quadGeom}
          material={materials.hoverRing}
          visible={false}
          renderOrder={2}
          dispose={null}
        />

        {/* Shared hero interior glow & warm point light for opened gift */}
        <group ref={openedGlowGroupRef} visible={false} name="opened-gift-glow">
          <mesh
            name="opened-inner-liner"
            geometry={quadGeom}
            material={materials.innerLiner}
            position={[0, 0.008, 0]}
            dispose={null}
          />
          <mesh
            ref={openedGlowQuadRef}
            geometry={quadGeom}
            material={materials.glowQuad}
            position={[0, 0.14, 0]}
            renderOrder={3}
            dispose={null}
          />
          <pointLight
            ref={openedLightRef}
            color="#FFD584"
            intensity={3.2}
            distance={4.8}
            decay={2}
            position={[0, 0.42, 0]}
          />
        </group>
      </group>
    );
  }
);
