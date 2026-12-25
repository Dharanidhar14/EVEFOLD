import type { OpenGiftResponseDto } from "@/lib/api-types";
import { openGiftForOwner } from "@/lib/server/gift-service";
import {
  apiError,
  enforceJsonMutationOrigin,
  handleApiError,
  jsonNoStore,
  requireAuthenticatedOwner,
} from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { uuidSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ giftId: string }>;
}

export async function POST(req: Request, context: RouteContext) {
  const originError = enforceJsonMutationOrigin(req);
  if (originError) {
    return originError;
  }

  const auth = await requireAuthenticatedOwner(req);
  if (!auth.ok) {
    return auth.response;
  }

  const rateLimited = await enforceRateLimit("ownerWrite", auth.collectionId);
  if (rateLimited) {
    return rateLimited;
  }

  const { giftId } = await context.params;
  const parsedGiftId = uuidSchema.safeParse(giftId);
  if (!parsedGiftId.success) {
    return apiError("INVALID_GIFT_ID", "Invalid gift identifier.", 400);
  }

  try {
    const result = await openGiftForOwner(auth.collectionId, parsedGiftId.data);
    if (result.status === "locked") {
      return apiError(
        "LOCKED_UNTIL_NEW_YEAR",
        "This gift remains sealed until New Year.",
        423,
        {
          unlockAt: result.unlockAt,
          serverNow: result.serverNow,
          retryAfterSeconds: result.retryAfterSeconds,
        },
        {
          "Retry-After": String(result.retryAfterSeconds),
        },
      );
    }

    const dto: OpenGiftResponseDto = {
      gift: result.gift,
      serverNow: result.serverNow,
    };
    return jsonNoStore(dto, 200);
  } catch (err) {
    return handleApiError(err, "owner-gift-open");
  }
}
