import { z } from "zod";
import { verifyOwnerToken } from "@/db/queries";
import type { OwnerSessionResponseDto } from "@/lib/api-types";
import { getOwnerCollectionPayload } from "@/lib/server/gift-service";
import {
  apiError,
  clearOwnerCookie,
  emptyNoStore,
  enforceJsonMutationOrigin,
  enforceOriginOnly,
  formatZodIssues,
  getClientIp,
  handleApiError,
  jsonNoStore,
  readBoundedJson,
  setOwnerCookie,
} from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { ownerTokenSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";

const sessionRequestEnvelopeSchema = z
  .object({
    token: z.string(),
  })
  .strict();

export async function POST(req: Request) {
  const originError = enforceJsonMutationOrigin(req);
  if (originError) {
    return originError;
  }

  const body = await readBoundedJson(req);
  if (!body.ok) {
    return apiError(body.code, body.message, body.status);
  }

  const rateLimited = await enforceRateLimit("ownerSession", getClientIp(req));
  if (rateLimited) {
    return rateLimited;
  }

  const envelope = sessionRequestEnvelopeSchema.safeParse(body.data);
  if (!envelope.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Invalid session request body.",
      400,
      { details: formatZodIssues(envelope.error) },
    );
  }

  const parsedToken = ownerTokenSchema.safeParse(envelope.data.token);
  if (!parsedToken.success) {
    return apiError("INVALID_OWNER_TOKEN", "Invalid owner token.", 401);
  }

  try {
    const collectionId = await verifyOwnerToken(parsedToken.data);
    if (!collectionId) {
      return apiError("INVALID_OWNER_TOKEN", "Invalid owner token.", 401);
    }

    const payload = await getOwnerCollectionPayload(collectionId);
    if (!payload) {
      return apiError("INVALID_OWNER_TOKEN", "Invalid owner token.", 401);
    }

    const dto: OwnerSessionResponseDto = {
      authenticated: true,
      unlockAt: payload.collection.unlockAt,
      serverNow: payload.collection.serverNow,
      isUnlocked: payload.collection.isUnlocked,
    };
    const res = jsonNoStore(dto, 200);
    setOwnerCookie(res, req, parsedToken.data);
    return res;
  } catch (err) {
    return handleApiError(err, "owner-session-post");
  }
}

export async function DELETE(req: Request) {
  const originError = enforceOriginOnly(req);
  if (originError) {
    return originError;
  }

  const res = emptyNoStore(204);
  clearOwnerCookie(res, req);
  return res;
}
