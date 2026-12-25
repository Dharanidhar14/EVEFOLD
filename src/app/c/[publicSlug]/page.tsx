import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { WinterShell } from "@/components/ui/WinterShell";
import { PublicWishShell } from "@/components/public/PublicWishShell";
import { getPublicCollectionBySlug } from "@/db/queries";
import type { PublicCollectionResponseDto } from "@/lib/api-types";
import { publicSlugSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Send a New Year Wish",
  description:
    "Choose a gift wrap and seal a New Year wish to unlock on January 1, 2027 at 12:00 AM IST.",
  robots: {
    index: false,
    follow: false,
  },
  openGraph: {
    title: "Send a New Year Wish",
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

  if (unavailable) {
    return (
      <WinterShell
        headerRight={
          <span className="shell-header-note">Lightweight 2D Wish Link</span>
        }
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
      headerRight={
        <span className="shell-header-note">Lightweight 2D Wish Link</span>
      }
    >
      <PublicWishShell
        status="ready"
        publicSlug={parsed.data}
        collection={collection}
      />
    </WinterShell>
  );
}
