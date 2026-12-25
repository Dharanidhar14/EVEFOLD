import "server-only";

import { NextResponse } from "next/server";
import { ZodError } from "zod";
import {
  CollectionClosedError,
  CollectionFullError,
  CollectionLockedError,
  CollectionNotFoundError,
  extractPgError,
  GiftNotFoundError,
  VersionConflictError,
  verifyOwnerToken,
} from "@/db/queries";
import type { ApiErrorPayload } from "@/lib/api-types";
import { ownerTokenSchema } from "@/lib/validation";

export const MAX_BODY_BYTES = 16384;

export const OWNER_COOKIE_PROD = "__Host-ny_owner";
export const OWNER_COOKIE_DEV = "ny_owner_dev";
const OWNER_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

const SAFE_HOST_RE = /^[A-Za-z0-9.\-:\[\]]+$/;

const TRANSIENT_PG_CODES = new Set([
  "08000",
  "08001",
  "08003",
  "08004",
  "08006",
  "53300",
  "57P01",
  "57P02",
  "57P03",
]);

const TRANSIENT_NET_CODES = new Set([
  "ENOTFOUND",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ECONNRESET",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
]);

export function noStoreHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  headers.set(
    "Cache-Control",
    "private, no-store, no-cache, must-revalidate, max-age=0",
  );
  headers.set("CDN-Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return headers;
}

export function jsonNoStore<T>(
  body: T,
  status = 200,
  extraHeaders?: HeadersInit,
): NextResponse<T> {
  const headers = noStoreHeaders(extraHeaders);
  return NextResponse.json(body, { status, headers });
}

export function emptyNoStore(
  status = 204,
  extraHeaders?: HeadersInit,
): NextResponse {
  return new NextResponse(null, { status, headers: noStoreHeaders(extraHeaders) });
}

export function apiError(
  code: string,
  message: string,
  status: number,
  extra?: Omit<ApiErrorPayload["error"], "code" | "message">,
  extraHeaders?: HeadersInit,
): NextResponse<ApiErrorPayload> {
  const payload: ApiErrorPayload = {
    error: {
      code,
      message,
      ...(extra ?? {}),
    },
  };
  return jsonNoStore(payload, status, extraHeaders);
}

export type BoundedJsonResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: 400 | 413; code: string; message: string };

export async function readBoundedJson(
  req: Request,
  maxBytes = MAX_BODY_BYTES,
): Promise<BoundedJsonResult> {
  const contentLengthHeader = req.headers.get("content-length")?.trim();
  if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        code: "BODY_TOO_LARGE",
        message: `Request body exceeds maximum size of ${maxBytes} bytes.`,
      };
    }
  }

  let rawText: string;
  if (req.body) {
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return {
            ok: false,
            status: 413,
            code: "BODY_TOO_LARGE",
            message: `Request body exceeds maximum size of ${maxBytes} bytes.`,
          };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    rawText = new TextDecoder("utf-8", { fatal: false }).decode(merged);
  } else {
    rawText = await req.text();
    if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
      return {
        ok: false,
        status: 413,
        code: "BODY_TOO_LARGE",
        message: `Request body exceeds maximum size of ${maxBytes} bytes.`,
      };
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      status: 400,
      code: "INVALID_JSON",
      message: "Request body must be valid JSON.",
    };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_JSON_BODY",
      message: "Request body must be a JSON object.",
    };
  }

  return { ok: true, data: parsed as Record<string, unknown> };
}

function tryParseOrigin(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getForwardedOrigin(req: Request): string | null {
  const fwdProto = req.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const fwdHost = req.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim();

  if (
    (fwdProto === "http" || fwdProto === "https") &&
    fwdHost &&
    SAFE_HOST_RE.test(fwdHost)
  ) {
    return tryParseOrigin(`${fwdProto}://${fwdHost}`);
  }
  return null;
}

export function getBaseOrigin(req: Request): string {
  const envOrigin = process.env.APP_ORIGIN?.trim().replace(/\/+$/, "");
  if (envOrigin) {
    return tryParseOrigin(envOrigin) ?? envOrigin;
  }

  const forwardedOrigin = getForwardedOrigin(req);
  if (forwardedOrigin) {
    return forwardedOrigin;
  }

  return new URL(req.url).origin;
}

export function enforceOriginOnly(
  req: Request,
): NextResponse<ApiErrorPayload> | null {
  const secFetchSite = req.headers
    .get("sec-fetch-site")
    ?.trim()
    .toLowerCase();
  if (secFetchSite === "cross-site") {
    return apiError(
      "FORBIDDEN_ORIGIN",
      "Cross-site mutation requests are not allowed.",
      403,
    );
  }

  const originHeader = req.headers.get("origin")?.trim();
  if (originHeader) {
    const requestOrigin = tryParseOrigin(originHeader);
    if (!requestOrigin) {
      return apiError(
        "FORBIDDEN_ORIGIN",
        "Request origin is invalid or not allowed.",
        403,
      );
    }

    const allowedOrigins = new Set<string>();
    const ownUrl = tryParseOrigin(req.url);
    if (ownUrl) {
      allowedOrigins.add(ownUrl);
    }

    const hostHeader = req.headers.get("host")?.trim();
    if (hostHeader && SAFE_HOST_RE.test(hostHeader)) {
      const proto = isSecureTransport(req) ? "https:" : "http:";
      const hostOrigin = tryParseOrigin(`${proto}//${hostHeader}`);
      if (hostOrigin) {
        allowedOrigins.add(hostOrigin);
      }
      // On local non-Vercel loopback, allow the exact Host match across 127.0.0.1 / localhost
      if (process.env.VERCEL !== "1" && proto === "http:") {
        const parsedHost = new URL(`${proto}//${hostHeader}`);
        if (
          parsedHost.hostname === "127.0.0.1" ||
          parsedHost.hostname === "localhost"
        ) {
          allowedOrigins.add(`http://127.0.0.1:${parsedHost.port || "80"}`.replace(/:80$/, ""));
          allowedOrigins.add(`http://localhost:${parsedHost.port || "80"}`.replace(/:80$/, ""));
        }
      }
    }

    const envOrigin = process.env.APP_ORIGIN?.trim();
    if (envOrigin) {
      const parsedEnvOrigin = tryParseOrigin(envOrigin);
      if (parsedEnvOrigin) {
        allowedOrigins.add(parsedEnvOrigin);
      }
    }

    if (process.env.VERCEL === "1") {
      const forwardedOrigin = getForwardedOrigin(req);
      if (forwardedOrigin) {
        allowedOrigins.add(forwardedOrigin);
      }
    }

    if (!allowedOrigins.has(requestOrigin)) {
      return apiError(
        "FORBIDDEN_ORIGIN",
        "Cross-origin mutation requests are not allowed.",
        403,
      );
    }
    return null;
  }

  if (
    secFetchSite !== undefined &&
    secFetchSite !== "" &&
    secFetchSite !== "same-origin"
  ) {
    return apiError(
      "FORBIDDEN_ORIGIN",
      "Mutation request origin could not be verified.",
      403,
    );
  }

  return null;
}

export function enforceJsonMutationOrigin(
  req: Request,
): NextResponse<ApiErrorPayload> | null {
  const contentType = req.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) {
    return apiError(
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json.",
      415,
    );
  }
  return enforceOriginOnly(req);
}

export function getClientIp(req: Request): string {
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }
  const vercelForwarded = req.headers
    .get("x-vercel-forwarded-for")
    ?.split(",")[0]
    ?.trim();
  if (vercelForwarded) {
    return vercelForwarded;
  }
  return "local-dev";
}

export function isSecureTransport(req: Request): boolean {
  if (process.env.VERCEL === "1") {
    return true;
  }
  try {
    if (new URL(req.url).protocol === "https:") {
      return true;
    }
  } catch {
    // Fall through to header check
  }
  const fwdProto = req.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  return fwdProto === "https";
}

export function getOwnerCookieName(req: Request): string {
  return isSecureTransport(req) ? OWNER_COOKIE_PROD : OWNER_COOKIE_DEV;
}

export function setOwnerCookie(
  res: NextResponse,
  req: Request,
  token: string,
): void {
  const secure = isSecureTransport(req);
  const name = secure ? OWNER_COOKIE_PROD : OWNER_COOKIE_DEV;
  res.cookies.set(name, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure,
    maxAge: OWNER_COOKIE_MAX_AGE_SECONDS,
  });
}

export function clearOwnerCookie(res: NextResponse, req: Request): void {
  const secure = isSecureTransport(req);
  if (secure) {
    res.cookies.set(OWNER_COOKIE_PROD, "", {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: true,
      maxAge: 0,
    });
  }
  if (process.env.VERCEL !== "1") {
    res.cookies.set(OWNER_COOKIE_DEV, "", {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: false,
      maxAge: 0,
    });
  }
}

function parseCookies(headerValue: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!headerValue) {
    return map;
  }
  const parts = headerValue.split(";");
  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!name || map.has(name)) continue;
    map.set(name, rawValue);
  }
  return map;
}

export function readOwnerTokenCookie(req: Request): string | null {
  const cookies = parseCookies(req.headers.get("cookie"));
  const prodValue = cookies.get(OWNER_COOKIE_PROD);
  if (prodValue && prodValue.length > 0) {
    return prodValue;
  }
  if (!isSecureTransport(req) && process.env.VERCEL !== "1") {
    const devValue = cookies.get(OWNER_COOKIE_DEV);
    if (devValue && devValue.length > 0) {
      return devValue;
    }
  }
  return null;
}

export type OwnerAuthResult =
  | { ok: true; collectionId: string; token: string }
  | { ok: false; response: NextResponse<ApiErrorPayload> };

export async function requireAuthenticatedOwner(
  req: Request,
): Promise<OwnerAuthResult> {
  const rawToken = readOwnerTokenCookie(req);
  if (!rawToken) {
    return {
      ok: false,
      response: apiError(
        "UNAUTHORIZED",
        "Owner session cookie is missing or invalid.",
        401,
      ),
    };
  }

  const parsedToken = ownerTokenSchema.safeParse(rawToken);
  if (!parsedToken.success) {
    return {
      ok: false,
      response: apiError(
        "UNAUTHORIZED",
        "Owner session cookie is missing or invalid.",
        401,
      ),
    };
  }

  try {
    const collectionId = await verifyOwnerToken(parsedToken.data);
    if (!collectionId) {
      return {
        ok: false,
        response: apiError(
          "UNAUTHORIZED",
          "Owner session is invalid or has been rotated.",
          401,
        ),
      };
    }
    return {
      ok: true,
      collectionId,
      token: parsedToken.data,
    };
  } catch (err) {
    return {
      ok: false,
      response: handleApiError(err, "owner-auth"),
    };
  }
}

export function isTransientDbError(err: unknown): boolean {
  const pgErr = extractPgError(err);
  if (pgErr?.code) {
    if (
      TRANSIENT_PG_CODES.has(pgErr.code) ||
      TRANSIENT_NET_CODES.has(pgErr.code)
    ) {
      return true;
    }
  }

  let current: unknown = err;
  for (
    let depth = 0;
    depth <= 5 && current !== null && typeof current === "object";
    depth++
  ) {
    const record = current as Record<string, unknown>;
    if (typeof record.message === "string") {
      const lower = record.message.toLowerCase();
      if (
        lower.includes("timeout expired") ||
        lower.includes("connection terminated") ||
        lower.includes("failed to connect") ||
        lower.includes("enotfound") ||
        lower.includes("econnrefused") ||
        lower.includes("econnreset")
      ) {
        return true;
      }
    }
    current = record.cause;
  }

  return false;
}

export function formatZodIssues(err: ZodError): Array<{
  path: string;
  code: string;
  message: string;
}> {
  return err.issues.map((issue) => ({
    path: issue.path.join("."),
    code: issue.code,
    message: issue.message,
  }));
}

export function handleApiError(
  err: unknown,
  context: string,
): NextResponse<ApiErrorPayload> {
  if (err instanceof CollectionNotFoundError) {
    return apiError("COLLECTION_NOT_FOUND", "Collection not found.", 404);
  }
  if (err instanceof CollectionClosedError) {
    return apiError(
      "SUBMISSIONS_PAUSED",
      "This collection is not currently accepting new wishes.",
      403,
    );
  }
  if (err instanceof CollectionFullError) {
    return apiError(
      "COLLECTION_FULL",
      "This collection has reached its maximum gift capacity.",
      409,
    );
  }
  if (err instanceof GiftNotFoundError) {
    return apiError("GIFT_NOT_FOUND", "Gift not found.", 404);
  }
  if (err instanceof VersionConflictError) {
    return apiError(
      "VERSION_CONFLICT",
      "Gift placement version conflict.",
      409,
    );
  }
  if (err instanceof CollectionLockedError) {
    return apiError(
      "LOCKED_UNTIL_NEW_YEAR",
      "This gift remains sealed until New Year.",
      423,
    );
  }
  if (err instanceof ZodError) {
    return apiError(
      "VALIDATION_ERROR",
      "One or more fields are invalid.",
      400,
      { details: formatZodIssues(err) },
    );
  }

  const pgErr = extractPgError(err);
  if (isTransientDbError(err)) {
    console.warn(`[api:${context}] database unavailable`, {
      code: pgErr?.code ?? "unknown",
    });
    return apiError(
      "DATABASE_UNAVAILABLE",
      "Service is temporarily unavailable. Please try again shortly.",
      503,
    );
  }

  if (pgErr?.code === "22P02") {
    return apiError("INVALID_INPUT", "Invalid input format.", 400);
  }
  if (pgErr?.code === "23514") {
    return apiError(
      "CONSTRAINT_VIOLATION",
      "Input violates allowed bounds or constraints.",
      422,
    );
  }
  if (pgErr?.code === "23505") {
    return apiError("CONFLICT", "A conflicting record already exists.", 409);
  }

  const errorName = err instanceof Error ? err.name : "UnknownError";
  console.error(`[api:${context}] unhandled error`, {
    name: errorName,
    pgCode: pgErr?.code ?? null,
  });
  return apiError(
    "INTERNAL_ERROR",
    "An unexpected error occurred.",
    500,
  );
}
