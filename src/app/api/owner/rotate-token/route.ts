import { rotateOwnerToken } from "@/db/queries";
import type { RotateTokenResponseDto } from "@/lib/api-types";
import { getDbServerNow } from "@/lib/server/gift-service";
import {
  apiError,
  clearOwnerCookie,
  enforceJsonMutationOrigin,
  getBaseOrigin,
  handleApiError,
  jsonNoStore,
  requireAuthenticatedOwner,
  setOwnerCookie,
} from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const originError = enforceJsonMutationOrigin(req);
  if (originError) {
    return originError;
  }

  const auth = await requireAuthenticatedOwner(req);
  if (!auth.ok) {
    return auth.response;
  }

  const rateLimited = await enforceRateLimit("ownerRotate", auth.collectionId);
  if (rateLimited) {
    return rateLimited;
  }

  try {
    const rotated = await rotateOwnerToken(auth.collectionId, auth.token);
    if (!rotated) {
      const res = apiError(
        "UNAUTHORIZED",
        "Owner session is invalid or has been rotated.",
        401,
      );
      clearOwnerCookie(res, req);
      return res;
    }

    let serverNow: string;
    try {
      serverNow = await getDbServerNow();
    } catch {
      serverNow = new Date().toISOString();
    }

    const origin = getBaseOrigin(req);
    const dto: RotateTokenResponseDto = {
      ownerUrlFragment: `${origin}/manage#${rotated.ownerToken}`,
      serverNow,
    };
    const res = jsonNoStore(dto, 200);
    setOwnerCookie(res, req, rotated.ownerToken);
    return res;
  } catch (err) {
    return handleApiError(err, "owner-rotate-token");
  }
}
