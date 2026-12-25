import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SubmitGiftResponseDto } from "@/lib/api-types";
import { submitGiftByPublicSlug } from "@/lib/server/gift-service";
import {
  apiError,
  enforceJsonMutationOrigin,
  formatZodIssues,
  getClientIp,
  handleApiError,
  jsonNoStore,
  readBoundedJson,
} from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import {
  sanitizeSingleLineText,
  sanitizeWishText,
} from "@/lib/server/sanitization";
import {
  colorKeySchema,
  idempotencyKeySchema,
  publicSlugSchema,
  senderNameSchema,
  wishTextSchema,
} from "@/lib/validation";

export const dynamic = "force-dynamic";

const submitGiftEnvelopeSchema = z
  .object({
    colorKey: colorKeySchema,
    senderName: z.string(),
    wishText: z.string(),
    honeypot: z.string().optional(),
  })
  .strict();

interface RouteContext {
  params: Promise<{ publicSlug: string }>;
}

export async function POST(req: Request, context: RouteContext) {
  const { publicSlug } = await context.params;
  const parsedSlug = publicSlugSchema.safeParse(publicSlug);
  if (!parsedSlug.success) {
    return apiError("COLLECTION_NOT_FOUND", "Collection not found.", 404);
  }

  const originError = enforceJsonMutationOrigin(req);
  if (originError) {
    return originError;
  }

  const rawIdempotencyKey = req.headers.get("idempotency-key")?.trim();
  const parsedIdempotencyKey = idempotencyKeySchema.safeParse(rawIdempotencyKey);
  if (!parsedIdempotencyKey.success) {
    return apiError(
      "INVALID_IDEMPOTENCY_KEY",
      "A valid Idempotency-Key header (16-128 characters) is required.",
      400,
    );
  }

  const body = await readBoundedJson(req);
  if (!body.ok) {
    return apiError(body.code, body.message, body.status);
  }

  const envelope = submitGiftEnvelopeSchema.safeParse(body.data);
  if (!envelope.success) {
    return apiError(
      "VALIDATION_ERROR",
      "One or more fields are invalid.",
      400,
      { details: formatZodIssues(envelope.error) },
    );
  }

  const ipRateLimited = await enforceRateLimit("submitGiftIp", getClientIp(req));
  if (ipRateLimited) {
    return ipRateLimited;
  }

  const colRateLimited = await enforceRateLimit(
    "submitGiftCollection",
    parsedSlug.data,
  );
  if (colRateLimited) {
    return colRateLimited;
  }

  if (envelope.data.honeypot && envelope.data.honeypot.trim().length > 0) {
    const synthetic: SubmitGiftResponseDto = {
      replayed: false,
      serverNow: new Date().toISOString(),
      giftCount: 1,
      gift: {
        id: randomUUID(),
        colorKey: envelope.data.colorKey,
      },
    };
    return jsonNoStore(synthetic, 201);
  }

  const sanitizedSenderName = sanitizeSingleLineText(envelope.data.senderName);
  const sanitizedWishText = sanitizeWishText(envelope.data.wishText);

  const parsedSender = senderNameSchema.safeParse(sanitizedSenderName);
  if (!parsedSender.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Sender name is invalid.",
      400,
      { details: formatZodIssues(parsedSender.error) },
    );
  }

  const parsedWish = wishTextSchema.safeParse(sanitizedWishText);
  if (!parsedWish.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Wish message is invalid.",
      400,
      { details: formatZodIssues(parsedWish.error) },
    );
  }

  try {
    const result = await submitGiftByPublicSlug(parsedSlug.data, {
      idempotencyKey: parsedIdempotencyKey.data,
      colorKey: envelope.data.colorKey,
      senderName: parsedSender.data,
      wishText: parsedWish.data,
    });

    const dto: SubmitGiftResponseDto = {
      replayed: result.replayed,
      serverNow: result.serverNow,
      giftCount: result.giftCount,
      gift: {
        id: result.gift.id,
        colorKey: result.gift.colorKey,
      },
    };
    return jsonNoStore(dto, result.replayed ? 200 : 201);
  } catch (err) {
    return handleApiError(err, "submit-gift");
  }
}
