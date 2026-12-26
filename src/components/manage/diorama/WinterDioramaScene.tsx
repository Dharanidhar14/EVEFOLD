"use client";

import React, {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls, PerformanceMonitor } from "@react-three/drei";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { GiftsLayer } from "./GiftsLayer";
import { SnowParticles } from "./SnowParticles";
import { WinterEnvironment } from "./WinterEnvironment";
import type {
  DioramaHoverInfo,
  GiftLayerHandle,
  QualityConfig,
  QualityTier,
  SnowBurstHandle,
  WinterDioramaSceneProps,
} from "./types";

export type { DioramaHoverInfo, WinterDioramaSceneProps };

const QUALITY_PRESETS: Record<QualityTier, QualityConfig> = {
  high: {
    tier: "high",
    dpr: [1, 2],
    shadowsEnabled: true,
    shadowMapSize: 2048,
    snowCount: 520,
    swayEnabled: true,
  },
  balanced: {
    tier: "balanced",
    dpr: [1, 1.5],
    shadowsEnabled: true,
    shadowMapSize: 1024,
    snowCount: 320,
    swayEnabled: true,
  },
  saver: {
    tier: "saver",
    dpr: [1, 1],
    shadowsEnabled: false,
    shadowMapSize: 1024,
    snowCount: 140,
    swayEnabled: false,
  },
};

function detectWebGLSupport(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2") ??
      canvas.getContext("webgl") ??
      canvas.getContext("experimental-webgl");
    if (!gl) return false;
    if ("getExtension" in gl && typeof gl.getExtension === "function") {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
    return true;
  } catch {
    return false;
  }
}

function detectIsMobile(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.innerWidth < 768 ||
    (typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches)
  );
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

interface ErrorBoundaryProps {
  onError: () => void;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class DioramaErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(): void {
    this.props.onError();
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background:
              "linear-gradient(180deg, #180D2F 0%, #341F56 58%, #5D4380 100%)",
            color: "#EDE9FE",
            fontSize: "0.95rem",
          }}
        >
          Switching to accessible 2D view…
        </div>
      );
    }
    return this.props.children;
  }
}

export default function WinterDioramaScene({
  terrainSeed,
  gifts,
  seenGiftIds,
  selectedGiftId,
  openedGiftId,
  lockedPulseGiftId,
  lockedPulseNonce,
  onGiftsSeen,
  onGiftHover,
  onGiftClick,
  onGiftSelect,
  onGiftMoveCommit,
  onWebGLUnavailable,
}: WinterDioramaSceneProps) {
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const snowBurstRef = useRef<SnowBurstHandle | null>(null);
  const giftLayerRef = useRef<GiftLayerHandle | null>(null);
  const canvasElRef = useRef<HTMLCanvasElement | null>(null);
  const contextLossTimestampsRef = useRef<number[]>([]);
  const unavailableReportedRef = useRef(false);

  const reducedMotion = usePrefersReducedMotion();
  const [webglReady, setWebglReady] = useState<boolean | null>(null);
  const [tabHidden, setTabHidden] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [qualityTier, setQualityTier] = useState<QualityTier>("high");
  const [terrainSegments, setTerrainSegments] = useState<number>(112);

  const reportUnavailable = useCallback(
    (reason: "missing" | "context_lost") => {
      if (unavailableReportedRef.current) return;
      unavailableReportedRef.current = true;
      onWebGLUnavailable(reason);
    },
    [onWebGLUnavailable]
  );

  // Initial capability probe + responsive quality baseline
  useEffect(() => {
    const mobile = detectIsMobile();
    setQualityTier(mobile ? "balanced" : "high");
    setTerrainSegments(mobile ? 72 : 112);

    const supported = detectWebGLSupport();
    setWebglReady(supported);
    if (!supported) {
      reportUnavailable("missing");
    }
  }, [reportUnavailable]);

  // Pause rendering when tab is hidden
  useEffect(() => {
    const handleVisibility = () => {
      setTabHidden(document.hidden);
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  // Context loss / restoration recovery (2+ losses within 60s -> 2D fallback)
  const attachContextListeners = useCallback(
    (canvas: HTMLCanvasElement) => {
      canvasElRef.current = canvas;

      const onLost = (event: Event) => {
        event.preventDefault();
        setContextLost(true);
        giftLayerRef.current?.cancelInteraction();
        onGiftHover(null);

        const now = Date.now();
        const recent = contextLossTimestampsRef.current.filter(
          (t) => now - t < 60_000
        );
        recent.push(now);
        contextLossTimestampsRef.current = recent;

        if (recent.length >= 2) {
          reportUnavailable("context_lost");
        }
      };

      const onRestored = () => {
        setContextLost(false);
      };

      canvas.addEventListener("webglcontextlost", onLost, false);
      canvas.addEventListener("webglcontextrestored", onRestored, false);

      return () => {
        canvas.removeEventListener("webglcontextlost", onLost, false);
        canvas.removeEventListener("webglcontextrestored", onRestored, false);
      };
    },
    [onGiftHover, reportUnavailable]
  );

  const cleanupContextRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      cleanupContextRef.current?.();
      cleanupContextRef.current = null;
    };
  }, []);

  const handleDecline = useCallback(() => {
    setQualityTier((prev) =>
      prev === "high" ? "balanced" : prev === "balanced" ? "saver" : "saver"
    );
  }, []);

  const handleIncline = useCallback(() => {
    setQualityTier((prev) =>
      prev === "saver" ? "balanced" : prev === "balanced" ? "high" : "high"
    );
  }, []);

  const handleFallback = useCallback(() => {
    setQualityTier("saver");
  }, []);

  const qualityConfig = useMemo(
    () => QUALITY_PRESETS[qualityTier],
    [qualityTier]
  );
  const paused = tabHidden || contextLost;

  if (webglReady === false) {
    return null;
  }

  return (
    <DioramaErrorBoundary onError={() => reportUnavailable("context_lost")}>
      <div
        style={{
          width: "100%",
          height: "100%",
          position: "relative",
          touchAction: "none",
          background:
            "linear-gradient(180deg, #180D2F 0%, #341F56 58%, #5D4380 100%)",
        }}
        onPointerLeave={() => onGiftHover(null)}
      >
        {webglReady === true && (
          <Canvas
            shadows="percentage"
            frameloop={paused ? "demand" : "always"}
            dpr={qualityConfig.dpr}
            camera={{ position: [0, 9.6, 28.5], fov: 39, near: 0.5, far: 140 }}
            gl={{
              antialias: true,
              powerPreference: "high-performance",
              toneMapping: THREE.ACESFilmicToneMapping,
              toneMappingExposure: 1.04,
            }}
            onCreated={({ gl }) => {
              // Explicit PCFShadowMap (PCFSoftShadowMap was removed in Three.js r186)
              gl.shadowMap.enabled = qualityConfig.shadowsEnabled;
              gl.shadowMap.type = THREE.PCFShadowMap;

              cleanupContextRef.current?.();
              cleanupContextRef.current = attachContextListeners(gl.domElement);
            }}
          >
            <PerformanceMonitor
              bounds={(refreshrate) => [
                Math.min(40, refreshrate * 0.65),
                Math.max(50, refreshrate * 0.88),
              ]}
              flipflops={3}
              onDecline={handleDecline}
              onIncline={handleIncline}
              onFallback={handleFallback}
            />

            <OrbitControls
              ref={controlsRef}
              makeDefault
              target={[0, 1.3, -2.0]}
              enableDamping
              dampingFactor={0.06}
              enablePan={false}
              minDistance={8}
              maxDistance={46}
              minPolarAngle={0.28}
              maxPolarAngle={Math.PI * 0.475}
              onStart={() => onGiftHover(null)}
            />

            <WinterEnvironment
              terrainSeed={terrainSeed}
              terrainSegments={terrainSegments}
              shadowsEnabled={qualityConfig.shadowsEnabled}
              shadowMapSize={qualityConfig.shadowMapSize}
              swayEnabled={qualityConfig.swayEnabled}
              reducedMotion={reducedMotion}
              paused={paused}
            />

            <SnowParticles
              ref={snowBurstRef}
              terrainSeed={terrainSeed}
              count={qualityConfig.snowCount}
              reducedMotion={reducedMotion}
              paused={paused}
            />

            <GiftsLayer
              ref={giftLayerRef}
              terrainSeed={terrainSeed}
              gifts={gifts}
              seenGiftIds={seenGiftIds}
              selectedGiftId={selectedGiftId}
              openedGiftId={openedGiftId}
              lockedPulseGiftId={lockedPulseGiftId}
              lockedPulseNonce={lockedPulseNonce}
              shadowsEnabled={qualityConfig.shadowsEnabled}
              reducedMotion={reducedMotion}
              paused={paused}
              controlsRef={controlsRef}
              snowBurstRef={snowBurstRef}
              onGiftsSeen={onGiftsSeen}
              onGiftHover={onGiftHover}
              onGiftClick={onGiftClick}
              onGiftSelect={onGiftSelect}
              onGiftMoveCommit={onGiftMoveCommit}
            />
          </Canvas>
        )}
      </div>
    </DioramaErrorBoundary>
  );
}
