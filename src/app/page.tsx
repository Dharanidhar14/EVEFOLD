import { WinterShell } from "@/components/ui/WinterShell";
import { CreateCollectionShell } from "@/components/public/CreateCollectionShell";
import { ParticleRays } from "@/components/public/ParticleRays";

export const dynamic = "force-dynamic";

export default function HomePage() {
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
            introDuration={1.6}
            lightMode={false}
          />
        </div>
      }
    >
      <CreateCollectionShell />
      <span className="home-signature">R DHARANIDHAR REDDY</span>
    </WinterShell>
  );
}
