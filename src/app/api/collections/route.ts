import { z } from "zod";
import { createCollection } from "@/db/queries";
import type { CreateCollectionResponseDto } from "@/lib/api-types";
import { DEFAULT_MAX_GIFTS, GLOBAL_UNLOCK_AT_ISO } from "@/lib/constants";
import { getDbServerNow } from "@/lib/server/gift-service";
import {
  apiError,
  enforceJsonMutationOrigin,
  formatZodIssues,
  getBaseOrigin,
  getClientIp,
  handleApiError,
  jsonNoStore,
  readBoundedJson,
} from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { sanitizeSingleLineText } from "@/lib/server/sanitization";
import { generateOwnerToken, generatePublicSlug } from "@/lib/tokens";
import { titleSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";

const createCollectionEnvelopeSchema = z
  .object({
    title: z.string(),
    honeypot: z.string().optional(),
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

  const envelope = createCollectionEnvelopeSchema.safeParse(body.data);
  if (!envelope.success) {
    return apiError(
      "VALIDATION_ERROR",
      "One or more fields are invalid.",
      400,
      { details: formatZodIssues(envelope.error) },
    );
  }

  const rateLimited = await enforceRateLimit(
    "createCollection",
    getClientIp(req),
  );
  if (rateLimited) {
    return rateLimited;
  }

  const sanitizedTitle = sanitizeSingleLineText(envelope.data.title);
  const origin = getBaseOrigin(req);

  if (envelope.data.honeypot && envelope.data.honeypot.trim().length > 0) {
    const synthetic: CreateCollectionResponseDto = {
      collection: {
        title: sanitizedTitle || "New Year Wishes",
        publicUrl: `${origin}/c/${generatePublicSlug()}`,
        ownerUrlFragment: `${origin}/manage#${generateOwnerToken()}`,
        unlockAt: GLOBAL_UNLOCK_AT_ISO,
        serverNow: new Date().toISOString(),
        maxGifts: DEFAULT_MAX_GIFTS,
        acceptingGifts: true,
      },
    };
    return jsonNoStore(synthetic, 201);
  }

  const parsedTitle = titleSchema.safeParse(sanitizedTitle);
  if (!parsedTitle.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Collection title is invalid.",
      400,
      { details: formatZodIssues(parsedTitle.error) },
    );
  }

  try {
    const created = await createCollection({ title: parsedTitle.data });
    let serverNow: string;
    try {
      serverNow = await getDbServerNow();
    } catch {
      serverNow = new Date().toISOString();
    }

    const dto: CreateCollectionResponseDto = {
      collection: {
        title: created.collection.title,
        publicUrl: `${origin}/c/${created.collection.publicSlug}`,
        ownerUrlFragment: `${origin}/manage#${created.ownerToken}`,
        unlockAt: created.collection.unlockAt,
        serverNow,
        maxGifts: created.collection.maxGifts,
        acceptingGifts: created.collection.acceptingGifts,
      },
    };
    return jsonNoStore(dto, 201);
  } catch (err) {
    return handleApiError(err, "collections-post");
  }
}
