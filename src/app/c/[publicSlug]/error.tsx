"use client";

import { ParticleRays } from "@/components/public/ParticleRays";
import { RouteErrorState } from "@/components/ui/RouteErrorState";
import { WinterShell } from "@/components/ui/WinterShell";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  void error;

  return (
    <WinterShell
      className="shell--home-rays"
      background={
        <div className="particle-rays-layer" aria-hidden="true">
          <ParticleRays
            color="#a855f7"
            particleColor="#6a00cd"
            intensity={0.68}
            spread={2.05}
            length={0.95}
            originX={0.5}
            angle={0}
            rayCount={12}
            particleCount={16500}
            particleSize={1}
            speed={1}
            sparkle={1}
            hoverRadius={0.16}
            rippleStrength={1}
            rippleSpeed={1}
            intro={true}
            introDuration={1.4}
            lightMode={false}
          />
        </div>
      }
    >
      <RouteErrorState
        eyebrow="Invitation unavailable"
        title="We could not open this gift link"
        message="Something interrupted this invitation card. You can try loading it again or return home to start a new collection."
        reset={reset}
      />
    </WinterShell>
  );
}
