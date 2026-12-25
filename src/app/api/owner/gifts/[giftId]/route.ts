import { z } from "zod";
import {
  updateGiftPlacement,
  VersionConflictError,
} from "@/db/queries";
import type {
  UpdateGiftPlacementConflictDto,
  UpdateGiftPlacementResponseDto,
} from "@/lib/api-types";
import {
  getDbServerNow,
  getGiftPlacementCurrent,
} from "@/lib/server/gift-service";
import {
  apiError,
  enforceJsonMutationOrigin,
  formatZodIssues,
  handleApiError,
  jsonNoStore,
  readBoundedJson,
  requireAuthenticatedOwner,
} from "@/lib/server/http";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import {
  placementCoordsSchema,
  rotationYSchema,
  uuidSchema,
} from "@/lib/validation";

export const dynamic = "force-dynamic";

const patchGiftPlacementSchema = z
  .object({
    posX: z.number().finite(),
    posZ: z.number().finite(),
    rotationY: rotationYSchema,
    expectedVersion: z.number().int().min(1),
  })
  .strict()
  .superRefine((val, ctx) => {
    const coords = placementCoordsSchema.safeParse({
      posX: val.posX,
      posZ: val.posZ,
    });
    if (!coords.success) {
      for (const issue of coords.error.issues) {
        ctx.addIssue({
          code: "custom",
          message: issue.message,
          path: issue.path,
        });
      }
    }
  });

interface RouteContext {
  params: Promise<{ giftId: string }>;
}

export async function PATCH(req: Request, context: RouteContext) {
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

  const body = await readBoundedJson(req);
  if (!body.ok) {
    return apiError(body.code, body.message, body.status);
  }

  const parsedBody = patchGiftPlacementSchema.safeParse(body.data);
  if (!parsedBody.success) {
    return apiError(
      "VALIDATION_ERROR",
      "One or more placement fields are invalid.",
      400,
      { details: formatZodIssues(parsedBody.error) },
    );
  }

  const posX = Math.fround(parsedBody.data.posX);
  const posZ = Math.fround(parsedBody.data.posZ);
  const rotationY = Math.fround(parsedBody.data.rotationY);

  try {
    const updated = await updateGiftPlacement({
      collectionId: auth.collectionId,
      giftId: parsedGiftId.data,
      expectedVersion: parsedBody.data.expectedVersion,
      posX: posX === 0 ? 0 : posX,
      posZ: posZ === 0 ? 0 : posZ,
      rotationY: rotationY === 0 ? 0 : rotationY,
    });

    let serverNow: string;
    try {
      serverNow = await getDbServerNow();
    } catch {
      serverNow = new Date().toISOString();
    }

    const dto: UpdateGiftPlacementResponseDto = {
      gift: {
        id: updated.id,
        posX: updated.posX,
        posZ: updated.posZ,
        rotationY: updated.rotationY,
        version: updated.version,
      },
      serverNow,
    };
    return jsonNoStore(dto, 200);
  } catch (err) {
    if (err instanceof VersionConflictError) {
      try {
        const current = await getGiftPlacementCurrent(
          auth.collectionId,
          parsedGiftId.data,
        );
        if (!current) {
          return apiError("GIFT_NOT_FOUND", "Gift not found.", 404);
        }
        const conflictDto: UpdateGiftPlacementConflictDto = {
          error: {
            code: "VERSION_CONFLICT",
            message:
              "Gift placement was updated elsewhere. Refreshing latest position.",
            serverNow: current.serverNow,
          },
          current: {
            id: current.id,
            posX: current.posX,
            posZ: current.posZ,
            rotationY: current.rotationY,
            version: current.version,
          },
        };
        return jsonNoStore(conflictDto, 409);
      } catch (lookupErr) {
        return handleApiError(lookupErr, "owner-gift-conflict-lookup");
      }
    }
    return handleApiError(err, "owner-gift-patch");
  }
}
