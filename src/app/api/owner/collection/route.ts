import { z } from "zod";
import { updateCollectionSettings } from "@/db/queries";
import type {
  OwnerCollectionResponseDto,
  UpdateCollectionResponseDto,
} from "@/lib/api-types";
import { getOwnerCollectionPayload } from "@/lib/server/gift-service";
import {
  apiError,
  clearOwnerCookie,
  emptyNoStore,
  enforceJsonMutationOrigin,
  enforceOriginOnly,
  formatZodIssues,
  handleApiError,
  jsonNoStore,
  readBoundedJson,
  requireAuthenticatedOwner,
} from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { sanitizeSingleLineText } from "@/lib/server/sanitization";
import { titleSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";

const updateCollectionEnvelopeSchema = z
  .object({
    title: z.string().optional(),
    acceptingGifts: z.boolean().optional(),
  })
  .strict();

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
    const payload = await getOwnerCollectionPayload(auth.collectionId);
    if (!payload) {
      return apiError("COLLECTION_NOT_FOUND", "Collection not found.", 404);
    }

    const dto: OwnerCollectionResponseDto = payload;
    return jsonNoStore(dto, 200);
  } catch (err) {
    return handleApiError(err, "owner-collection-get");
  }
}

export async function PATCH(req: Request) {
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

  const body = await readBoundedJson(req);
  if (!body.ok) {
    return apiError(body.code, body.message, body.status);
  }

  const envelope = updateCollectionEnvelopeSchema.safeParse(body.data);
  if (!envelope.success) {
    return apiError(
      "VALIDATION_ERROR",
      "One or more fields are invalid.",
      400,
      { details: formatZodIssues(envelope.error) },
    );
  }

  if (
    envelope.data.title === undefined &&
    envelope.data.acceptingGifts === undefined
  ) {
    return apiError(
      "VALIDATION_ERROR",
      "At least one of title or acceptingGifts must be provided.",
      400,
    );
  }

  let validatedTitle: string | undefined;
  if (envelope.data.title !== undefined) {
    const sanitized = sanitizeSingleLineText(envelope.data.title);
    const parsedTitle = titleSchema.safeParse(sanitized);
    if (!parsedTitle.success) {
      return apiError(
        "VALIDATION_ERROR",
        "Collection title is invalid.",
        400,
        { details: formatZodIssues(parsedTitle.error) },
      );
    }
    validatedTitle = parsedTitle.data;
  }

  try {
    await updateCollectionSettings({
      collectionId: auth.collectionId,
      ...(validatedTitle !== undefined ? { title: validatedTitle } : {}),
      ...(envelope.data.acceptingGifts !== undefined
        ? { acceptingGifts: envelope.data.acceptingGifts }
        : {}),
    });

    const payload = await getOwnerCollectionPayload(auth.collectionId);
    if (!payload) {
      return apiError("COLLECTION_NOT_FOUND", "Collection not found.", 404);
    }

    const dto: UpdateCollectionResponseDto = {
      collection: payload.collection,
    };
    return jsonNoStore(dto, 200);
  } catch (err) {
    return handleApiError(err, "owner-collection-patch");
  }
}

export async function DELETE(req: Request) {
  const originError = enforceOriginOnly(req);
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

  try {
    await updateCollectionSettings({
      collectionId: auth.collectionId,
      archivedAt: new Date(),
    });
    const res = emptyNoStore(204);
    clearOwnerCookie(res, req);
    return res;
  } catch (err) {
    return handleApiError(err, "owner-collection-delete");
  }
}
