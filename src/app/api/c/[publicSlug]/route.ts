import { getPublicCollectionBySlug } from "@/db/queries";
import type { PublicCollectionResponseDto } from "@/lib/api-types";
import {
  apiError,
  getClientIp,
  handleApiError,
  jsonNoStore,
} from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { publicSlugSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ publicSlug: string }>;
}

export async function GET(req: Request, context: RouteContext) {
  const { publicSlug } = await context.params;
  const parsedSlug = publicSlugSchema.safeParse(publicSlug);
  if (!parsedSlug.success) {
    return apiError("COLLECTION_NOT_FOUND", "Collection not found.", 404);
  }

  const rateLimited = await enforceRateLimit("publicRead", getClientIp(req));
  if (rateLimited) {
    return rateLimited;
  }

  try {
    const collection = await getPublicCollectionBySlug(parsedSlug.data);
    if (!collection) {
      return apiError("COLLECTION_NOT_FOUND", "Collection not found.", 404);
    }

    const dto: PublicCollectionResponseDto = {
      title: collection.title,
      unlockAt: collection.unlockAt,
      serverNow: collection.serverNow,
      isUnlocked: collection.isUnlocked,
      giftCount: collection.giftCount,
      maxGifts: collection.maxGifts,
      acceptingGifts: collection.acceptingGifts,
    };
    return jsonNoStore(dto, 200);
  } catch (err) {
    return handleApiError(err, "public-collection-get");
  }
}
