import type { OwnerGiftsListResponseDto } from "@/lib/api-types";
import { getOwnerGiftsPayload } from "@/lib/server/gift-service";
import {
  apiError,
  handleApiError,
  jsonNoStore,
  requireAuthenticatedOwner,
} from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await requireAuthenticatedOwner(req);
  if (!auth.ok) {
    return auth.response;
  }

  const rateLimited = await enforceRateLimit("ownerRead", auth.collectionId);
  if (rateLimited) {
    return rateLimited;
  }

  try {
    const payload = await getOwnerGiftsPayload(auth.collectionId);
    if (!payload) {
      return apiError("COLLECTION_NOT_FOUND", "Collection not found.", 404);
    }

    const dto: OwnerGiftsListResponseDto = payload;
    return jsonNoStore(dto, 200);
  } catch (err) {
    return handleApiError(err, "owner-gifts-get");
  }
}
