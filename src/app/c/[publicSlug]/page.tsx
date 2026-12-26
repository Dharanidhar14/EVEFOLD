import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { WinterShell } from "@/components/ui/WinterShell";
import { PublicWishShell } from "@/components/public/PublicWishShell";
import { ParticleRays } from "@/components/public/ParticleRays";
import { getPublicCollectionBySlug } from "@/db/queries";
import type { PublicCollectionResponseDto } from "@/lib/api-types";
import { publicSlugSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Send a Wish · EVEFOLD",
  description:
    "Choose a gift wrap and seal a New Year wish to unlock on January 1, 2027 at 12:00 AM IST.",
  robots: {
    index: false,
    follow: false,
  },
  openGraph: {
    title: "Send a Wish · EVEFOLD",
    description:
      "Seal a New Year wish to unlock on January 1, 2027 at 12:00 AM IST.",
    type: "website",
  },
};

interface PublicCollectionPageProps {
  params: Promise<{ publicSlug: string }>;
}

export default async function PublicCollectionPage({
  params,
}: PublicCollectionPageProps) {
  const { publicSlug } = await params;
  const parsed = publicSlugSchema.safeParse(publicSlug);
  if (!parsed.success) {
    notFound();
  }

  let collection: PublicCollectionResponseDto | null = null;
  let unavailable = false;

  try {
    const row = await getPublicCollectionBySlug(parsed.data);
    if (row) {
      collection = {
        title: row.title,
        unlockAt: row.unlockAt,
        serverNow: row.serverNow,
        isUnlocked: row.isUnlocked,
        giftCount: row.giftCount,
        maxGifts: row.maxGifts,
        acceptingGifts: row.acceptingGifts,
      };
    }
  } catch {
    unavailable = true;
  }

  const raysBackground = (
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
  );

  if (unavailable) {
    return (
      <WinterShell
        className="shell--home-rays shell--wish-dark"
        background={raysBackground}
        headerRight={<span aria-hidden="true" />}
      >
        <PublicWishShell status="unavailable" />
      </WinterShell>
    );
  }

  if (!collection) {
    notFound();
  }

  return (
    <WinterShell
      className="shell--home-rays shell--wish-dark"
      background={raysBackground}
      headerRight={<span aria-hidden="true" />}
    >
      <PublicWishShell
        status="ready"
        publicSlug={parsed.data}
        collection={collection}
      />
    </WinterShell>
  );
}
