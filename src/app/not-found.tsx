import Link from "next/link";
import { EditorialEyebrow } from "@/components/ui/EditorialEyebrow";
import { ParticleRays } from "@/components/public/ParticleRays";
import { StationeryCard } from "@/components/ui/StationeryCard";
import { WinterShell } from "@/components/ui/WinterShell";

export default function NotFound() {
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
      <StationeryCard
        narrow
        className="status-state-card"
        aria-labelledby="not-found-heading"
      >
        <EditorialEyebrow items={["Page unavailable", "Link not found"]} />
        <h1
          id="not-found-heading"
          className="display-title display-title--section status-state-title"
        >
          That winter link could not be found.
        </h1>
        <p className="status-state-message">
          Check that the full link was copied, or return home to begin a new New
          Year wish collection.
        </p>
        <div className="status-actions">
          <Link
            href="/"
            className="ui-button ui-button--primary"
            prefetch={false}
          >
            Return home
          </Link>
        </div>
      </StationeryCard>
    </WinterShell>
  );
}
