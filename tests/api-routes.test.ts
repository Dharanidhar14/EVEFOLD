import { getTableName, type Table } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { DbInstance } from "@/db";
import { generateOwnerToken, generatePublicSlug } from "@/lib/tokens";
import {
  sanitizeSingleLineText,
  sanitizeWishText,
} from "@/lib/server/sanitization";

// Ensure src/db/index.ts never throws or touches real network if accidentally imported
vi.stubEnv("APP_DATABASE_URL", "postgresql://invalid.local:5432/test_no_connect");

const mockedQueries = vi.hoisted(() => ({
  createCollection: vi.fn(),
  getPublicCollectionBySlug: vi.fn(),
  resolveCollectionIdBySlug: vi.fn(),
  verifyOwnerToken: vi.fn(),
  rotateOwnerToken: vi.fn(),
  updateCollectionSettings: vi.fn(),
  updateGiftPlacement: vi.fn(),
}));

const mockedGiftService = vi.hoisted(() => ({
  getDbServerNow: vi.fn(),
  getHealthStatus: vi.fn(),
  submitGiftByPublicSlug: vi.fn(),
  getOwnerCollectionPayload: vi.fn(),
  getOwnerGiftsPayload: vi.fn(),
  getGiftPlacementCurrent: vi.fn(),
  openGiftForOwner: vi.fn(),
}));

vi.mock("@/db/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/queries")>();
  return {
    ...actual,
    createCollection: mockedQueries.createCollection,
    getPublicCollectionBySlug: mockedQueries.getPublicCollectionBySlug,
    resolveCollectionIdBySlug: mockedQueries.resolveCollectionIdBySlug,
    verifyOwnerToken: mockedQueries.verifyOwnerToken,
    rotateOwnerToken: mockedQueries.rotateOwnerToken,
    updateCollectionSettings: mockedQueries.updateCollectionSettings,
    updateGiftPlacement: mockedQueries.updateGiftPlacement,
  };
});

vi.mock("@/lib/server/gift-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/gift-service")>();
  return {
    ...actual,
    getDbServerNow: mockedGiftService.getDbServerNow,
    getHealthStatus: mockedGiftService.getHealthStatus,
    submitGiftByPublicSlug: mockedGiftService.submitGiftByPublicSlug,
    getOwnerCollectionPayload: mockedGiftService.getOwnerCollectionPayload,
    getOwnerGiftsPayload: mockedGiftService.getOwnerGiftsPayload,
    getGiftPlacementCurrent: mockedGiftService.getGiftPlacementCurrent,
    openGiftForOwner: mockedGiftService.openGiftForOwner,
  };
});

import {
  CollectionClosedError,
  CollectionFullError,
  CollectionNotFoundError,
  GiftNotFoundError,
  VersionConflictError,
} from "@/db/queries";
import {
  MAX_BODY_BYTES,
  OWNER_COOKIE_DEV,
  OWNER_COOKIE_PROD,
  clearOwnerCookie,
  enforceJsonMutationOrigin,
  getClientIp,
  isSecureTransport,
  readBoundedJson,
  readOwnerTokenCookie,
  setOwnerCookie,
} from "@/lib/server/http";
import {
  consumeRateLimit,
  resetRateLimitMemoryForTests,
} from "@/lib/server/rate-limit";
import { proxy } from "@/proxy";

import { GET as healthGet } from "@/app/api/health/route";
import { POST as collectionsPost } from "@/app/api/collections/route";
import { GET as publicCollectionGet } from "@/app/api/c/[publicSlug]/route";
import { POST as submitGiftPost } from "@/app/api/c/[publicSlug]/gifts/route";
import {
  DELETE as ownerSessionDelete,
  POST as ownerSessionPost,
} from "@/app/api/owner/session/route";
import { POST as ownerRotatePost } from "@/app/api/owner/rotate-token/route";
import {
  DELETE as ownerCollectionDelete,
  GET as ownerCollectionGet,
  PATCH as ownerCollectionPatch,
} from "@/app/api/owner/collection/route";
import { GET as ownerGiftsGet } from "@/app/api/owner/gifts/route";
import { PATCH as ownerGiftPatch } from "@/app/api/owner/gifts/[giftId]/route";
import { POST as ownerGiftOpenPost } from "@/app/api/owner/gifts/[giftId]/open/route";

const SAMPLE_COLLECTION_ID = "11111111-1111-4111-8111-111111111111";
const SAMPLE_GIFT_ID = "22222222-2222-4222-8222-222222222222";
const SAMPLE_SLUG = "AbCdEfGhIjKlMnOpQrStUv";
const SAMPLE_TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const UNLOCK_AT_ISO = "2026-12-31T18:30:00.000Z";
const SERVER_NOW_ISO = "2026-12-25T06:00:00.000Z";

function expectNoStoreHeaders(res: Response) {
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(res.headers.get("cdn-cache-control")).toBe("no-store");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
}

function makeJsonReq(
  url: string,
  method: string,
  body: unknown,
  headers: Record<string, string> = {},
): Request {
  const origin = new URL(url).origin;
  return new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      origin,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  resetRateLimitMemoryForTests();
  vi.unstubAllEnvs();
  vi.stubEnv("APP_DATABASE_URL", "postgresql://invalid.local:5432/test_no_connect");
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("APP_ORIGIN", "");

  mockedGiftService.getDbServerNow.mockResolvedValue(SERVER_NOW_ISO);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sanitization", () => {
  it("strips Bidi/RTL overrides, zero-width chars, and controls; clamps combining marks; collapses whitespace", () => {
    const dirty =
      " \u202EHello\u200B\u200C\u200D\uFEFF\u061C\u2066\u2069\u200E\u200F\t\n  world\u0007\u007F\u009B!  ";
    expect(sanitizeSingleLineText(dirty)).toBe("Hello world!");

    // NFC + combining mark clamping (including when split by invisible zero-width char)
    const zalgo = "q\u0300\u0301\u200B\u0302\u0303\u0304";
    expect(sanitizeSingleLineText(zalgo)).toBe("q\u0300\u0301");

    const decomposed = "cafe\u0301";
    expect(sanitizeSingleLineText(decomposed)).toBe("caf\u00E9");
  });

  it("preserves LF newlines in wish text while stripping CRLF, controls, Bidi overrides, and clamping marks", () => {
    const dirty =
      "  Line 1\r\nLine\u202E 2\rLine\t3\u0000\u200B\u0085q\u0300\u0301\u0302\u0303  ";
    expect(sanitizeWishText(dirty)).toBe("Line 1\nLine 2\nLine3q\u0300\u0301");
  });
});

describe("http helpers (Origin/CSRF, 16KB cap, IP extraction, cookies)", () => {
  it("rejects oversized bodies via Content-Length and streaming, invalid JSON, and arrays", async () => {
    const declaredTooLarge = new Request("http://localhost:3000/api/collections", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(MAX_BODY_BYTES + 1),
      },
      body: JSON.stringify({ title: "Hi" }),
    });
    expect(await readBoundedJson(declaredTooLarge)).toMatchObject({
      ok: false,
      status: 413,
    });

    // Streamed body exceeding 16KB with no Content-Length header
    const bigPayload = JSON.stringify({ title: "a".repeat(MAX_BODY_BYTES + 64) });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(bigPayload));
        controller.close();
      },
    });
    const streamedTooLarge = new Request("http://localhost:3000/api/collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(await readBoundedJson(streamedTooLarge)).toMatchObject({
      ok: false,
      status: 413,
    });

    const badJson = new Request("http://localhost:3000/api/collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad",
    });
    expect(await readBoundedJson(badJson)).toMatchObject({
      ok: false,
      status: 400,
    });

    const arrayJson = new Request("http://localhost:3000/api/collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "[]",
    });
    expect(await readBoundedJson(arrayJson)).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it("enforces Content-Type, Origin, APP_ORIGIN, and sec-fetch-site", () => {
    const wrongType = new Request("http://localhost:3000/api/collections", {
      method: "POST",
      headers: { "content-type": "text/plain" },
    });
    expect(enforceJsonMutationOrigin(wrongType)?.status).toBe(415);

    const crossOrigin = makeJsonReq(
      "http://localhost:3000/api/collections",
      "POST",
      {},
      { origin: "https://evil.example" },
    );
    expect(enforceJsonMutationOrigin(crossOrigin)?.status).toBe(403);

    const nullOrigin = makeJsonReq(
      "http://localhost:3000/api/collections",
      "POST",
      {},
      { origin: "null" },
    );
    expect(enforceJsonMutationOrigin(nullOrigin)?.status).toBe(403);

    const crossSiteFetch = new Request("http://localhost:3000/api/collections", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "cross-site",
      },
    });
    expect(enforceJsonMutationOrigin(crossSiteFetch)?.status).toBe(403);

    const missingOriginNoSecFetch = new Request(
      "http://localhost:3000/api/collections",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
      },
    );
    expect(enforceJsonMutationOrigin(missingOriginNoSecFetch)).toBeNull();

    const sameOriginSecFetch = new Request(
      "http://localhost:3000/api/collections",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
        },
      },
    );
    expect(enforceJsonMutationOrigin(sameOriginSecFetch)).toBeNull();

    vi.stubEnv("APP_ORIGIN", "https://wishes.example");
    const appOriginMatch = makeJsonReq(
      "http://localhost:3000/api/collections",
      "POST",
      {},
      { origin: "https://wishes.example" },
    );
    expect(enforceJsonMutationOrigin(appOriginMatch)).toBeNull();
  });

  it("extracts IP strictly from x-real-ip or x-vercel-forwarded-for", () => {
    expect(
      getClientIp(
        new Request("http://localhost:3000/", {
          headers: { "x-forwarded-for": "1.2.3.4" },
        }),
      ),
    ).toBe("local-dev");

    expect(
      getClientIp(
        new Request("http://localhost:3000/", {
          headers: {
            "x-forwarded-for": "1.2.3.4",
            "x-vercel-forwarded-for": "203.0.113.9, 10.0.0.1",
          },
        }),
      ),
    ).toBe("203.0.113.9");

    expect(
      getClientIp(
        new Request("http://localhost:3000/", {
          headers: {
            "x-real-ip": "198.51.100.7",
            "x-vercel-forwarded-for": "203.0.113.9",
          },
        }),
      ),
    ).toBe("198.51.100.7");
  });

  it("selects __Host-ny_owner on HTTPS/Vercel and ny_owner_dev only on plain loopback HTTP", () => {
    const httpReq = new Request("http://127.0.0.1:3000/api/owner/session");
    const httpsReq = new Request("https://wishes.example/api/owner/session");

    expect(isSecureTransport(httpReq)).toBe(false);
    expect(isSecureTransport(httpsReq)).toBe(true);

    const httpRes = NextResponse.json({ ok: true });
    setOwnerCookie(httpRes, httpReq, SAMPLE_TOKEN);
    const httpCookie = httpRes.headers.get("set-cookie") ?? "";
    expect(httpCookie).toContain(`${OWNER_COOKIE_DEV}=${SAMPLE_TOKEN}`);
    expect(httpCookie).toContain("HttpOnly");
    expect(httpCookie).toContain("Path=/");
    expect(httpCookie).not.toContain("Secure");
    expect(httpCookie).not.toContain("Domain=");

    const httpsRes = NextResponse.json({ ok: true });
    setOwnerCookie(httpsRes, httpsReq, SAMPLE_TOKEN);
    const httpsCookie = httpsRes.headers.get("set-cookie") ?? "";
    expect(httpsCookie).toContain(`${OWNER_COOKIE_PROD}=${SAMPLE_TOKEN}`);
    expect(httpsCookie).toContain("HttpOnly");
    expect(httpsCookie).toContain("Path=/");
    expect(httpsCookie).toContain("Secure");
    expect(httpsCookie).not.toContain("Domain=");

    // Dev cookie ignored over HTTPS
    expect(
      readOwnerTokenCookie(
        new Request("https://wishes.example/api/owner/collection", {
          headers: { cookie: `${OWNER_COOKIE_DEV}=${SAMPLE_TOKEN}` },
        }),
      ),
    ).toBeNull();

    // Dev cookie accepted over plain HTTP outside Vercel
    expect(
      readOwnerTokenCookie(
        new Request("http://127.0.0.1:3000/api/owner/collection", {
          headers: { cookie: `${OWNER_COOKIE_DEV}=${SAMPLE_TOKEN}` },
        }),
      ),
    ).toBe(SAMPLE_TOKEN);

    // Clear cookie sets Max-Age=0
    const cleared = new NextResponse(null, { status: 204 });
    clearOwnerCookie(cleared, httpsReq);
    expect(cleared.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});

describe("rate-limit", () => {
  it("enforces in-memory sliding window and warns once locally", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    for (let i = 0; i < 5; i++) {
      const res = await consumeRateLimit("ownerRotate", SAMPLE_COLLECTION_ID);
      expect(res.allowed).toBe(true);
    }

    const blocked = await consumeRateLimit("ownerRotate", SAMPLE_COLLECTION_ID);
    expect(blocked.allowed).toBe(false);
    expect(blocked.status).toBe(429);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
  });

  it("fails closed on Vercel without Upstash for auth/mutation buckets and open for read buckets", async () => {
    vi.stubEnv("VERCEL", "1");

    for (const bucket of [
      "ownerSession",
      "createCollection",
      "submitGiftIp",
      "ownerRotate",
    ] as const) {
      const res = await consumeRateLimit(bucket, "203.0.113.10");
      expect(res.allowed).toBe(false);
      expect(res.status).toBe(503);
    }

    for (const bucket of ["publicRead", "ownerRead"] as const) {
      const res = await consumeRateLimit(bucket, "203.0.113.10");
      expect(res.allowed).toBe(true);
    }
  });
});

describe("proxy CSP nonce", () => {
  it("sets nonce CSP without unsafe-eval in production and omits upgrade-insecure-requests on loopback", () => {
    vi.stubEnv("NODE_ENV", "production");

    const loopbackReq = new NextRequest("http://127.0.0.1:3000/manage");
    const loopbackRes = proxy(loopbackReq);
    const loopbackCsp = loopbackRes.headers.get("content-security-policy") ?? "";
    expect(loopbackCsp).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
    expect(loopbackCsp).toContain("'strict-dynamic'");
    expect(loopbackCsp).not.toContain("'unsafe-eval'");
    expect(loopbackCsp).not.toContain("upgrade-insecure-requests");

    const prodReq = new NextRequest("https://wishes.example/manage");
    const prodRes = proxy(prodReq);
    const prodCsp = prodRes.headers.get("content-security-policy") ?? "";
    expect(prodCsp).not.toContain("'unsafe-eval'");
    expect(prodCsp).toContain("upgrade-insecure-requests");
    expect(prodCsp).toContain("font-src 'self'");
    expect(prodCsp).toContain("frame-ancestors 'none'");
  });

  it("includes unsafe-eval in development mode", () => {
    vi.stubEnv("NODE_ENV", "development");
    const req = new NextRequest("http://localhost:3000/");
    const res = proxy(req);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).not.toContain("upgrade-insecure-requests");
  });
});

describe("API Route Handlers", () => {
  it("GET /api/health returns 200 ok and 503 degraded with no-store headers", async () => {
    mockedGiftService.getHealthStatus.mockResolvedValueOnce({
      ok: true,
      db: "ok",
      serverNow: SERVER_NOW_ISO,
    });
    const okRes = await healthGet();
    expect(okRes.status).toBe(200);
    expectNoStoreHeaders(okRes);
    expect(await okRes.json()).toEqual({
      ok: true,
      db: "ok",
      serverNow: SERVER_NOW_ISO,
    });

    mockedGiftService.getHealthStatus.mockResolvedValueOnce({
      ok: false,
      db: "degraded",
      serverNow: SERVER_NOW_ISO,
    });
    const badRes = await healthGet();
    expect(badRes.status).toBe(503);
    expectNoStoreHeaders(badRes);
  });

  it("POST /api/collections creates collection cleanly and handles honeypot synthetically", async () => {
    mockedQueries.createCollection.mockResolvedValueOnce({
      collection: {
        id: SAMPLE_COLLECTION_ID,
        publicSlug: SAMPLE_SLUG,
        title: "Winter Circle",
        acceptingGifts: true,
        unlockAt: UNLOCK_AT_ISO,
        terrainSeed: 42,
        maxGifts: 250,
        giftCount: 0,
      },
      ownerToken: SAMPLE_TOKEN,
    });

    const res = await collectionsPost(
      makeJsonReq("http://localhost:3000/api/collections", "POST", {
        title: "  \u202EWinter\tCircle  ",
      }),
    );
    expect(res.status).toBe(201);
    expectNoStoreHeaders(res);
    const json = await res.json();
    expect(json).toEqual({
      collection: {
        title: "Winter Circle",
        publicUrl: `http://localhost:3000/c/${SAMPLE_SLUG}`,
        ownerUrlFragment: `http://localhost:3000/manage#${SAMPLE_TOKEN}`,
        unlockAt: UNLOCK_AT_ISO,
        serverNow: SERVER_NOW_ISO,
        maxGifts: 250,
        acceptingGifts: true,
      },
    });
    expect("id" in json.collection).toBe(false);
    expect("ownerTokenHash" in json.collection).toBe(false);
    expect("terrainSeed" in json.collection).toBe(false);
    expect(mockedQueries.createCollection).toHaveBeenCalledWith({
      title: "Winter Circle",
    });

    // Honeypot returns synthetic 201 without DB write
    mockedQueries.createCollection.mockClear();
    const botRes = await collectionsPost(
      makeJsonReq("http://localhost:3000/api/collections", "POST", {
        title: "Spam",
        honeypot: "filled-by-bot",
      }),
    );
    expect(botRes.status).toBe(201);
    expect(mockedQueries.createCollection).not.toHaveBeenCalled();

    // Extra property rejected by .strict()
    const extraRes = await collectionsPost(
      makeJsonReq("http://localhost:3000/api/collections", "POST", {
        title: "Valid",
        unexpected: true,
      }),
    );
    expect(extraRes.status).toBe(400);
  });

  it("GET /api/c/[publicSlug] returns 404 on invalid/missing slug and exact 7 public keys on success", async () => {
    const invalidRes = await publicCollectionGet(
      new Request("http://localhost:3000/api/c/bad-slug"),
      { params: Promise.resolve({ publicSlug: "bad-slug" }) },
    );
    expect(invalidRes.status).toBe(404);
    expectNoStoreHeaders(invalidRes);

    mockedQueries.getPublicCollectionBySlug.mockResolvedValueOnce(null);
    const missingRes = await publicCollectionGet(
      new Request(`http://localhost:3000/api/c/${SAMPLE_SLUG}`),
      { params: Promise.resolve({ publicSlug: SAMPLE_SLUG }) },
    );
    expect(missingRes.status).toBe(404);

    mockedQueries.getPublicCollectionBySlug.mockResolvedValueOnce({
      title: "New Year Keepsake",
      unlockAt: UNLOCK_AT_ISO,
      serverNow: SERVER_NOW_ISO,
      isUnlocked: false,
      giftCount: 4,
      maxGifts: 250,
      acceptingGifts: true,
    });
    const okRes = await publicCollectionGet(
      new Request(`http://localhost:3000/api/c/${SAMPLE_SLUG}`),
      { params: Promise.resolve({ publicSlug: SAMPLE_SLUG }) },
    );
    expect(okRes.status).toBe(200);
    expectNoStoreHeaders(okRes);
    const body = await okRes.json();
    expect(Object.keys(body).sort()).toEqual([
      "acceptingGifts",
      "giftCount",
      "isUnlocked",
      "maxGifts",
      "serverNow",
      "title",
      "unlockAt",
    ]);
  });

  it("POST /api/c/[publicSlug]/gifts enforces idempotency key, honeypot, privacy, and error mapping", async () => {
    const url = `http://localhost:3000/api/c/${SAMPLE_SLUG}/gifts`;
    const ctx = { params: Promise.resolve({ publicSlug: SAMPLE_SLUG }) };

    // Missing Idempotency-Key -> 400
    const noKeyRes = await submitGiftPost(
      makeJsonReq(url, "POST", {
        colorKey: "crimson",
        senderName: "Alex",
        wishText: "Happy New Year!",
      }),
      ctx,
    );
    expect(noKeyRes.status).toBe(400);

    // Honeypot -> synthetic 201 without DB call
    const botRes = await submitGiftPost(
      makeJsonReq(
        url,
        "POST",
        {
          colorKey: "pine",
          senderName: "Bot",
          wishText: "Buy now",
          honeypot: "http://spam.example",
        },
        { "idempotency-key": "idem-bot-key-123456" },
      ),
      ctx,
    );
    expect(botRes.status).toBe(201);
    expect(mockedGiftService.submitGiftByPublicSlug).not.toHaveBeenCalled();

    // Fresh submit -> 201 with zero wishText/senderName/coords
    mockedGiftService.submitGiftByPublicSlug.mockResolvedValueOnce({
      replayed: false,
      serverNow: SERVER_NOW_ISO,
      giftCount: 5,
      gift: { id: SAMPLE_GIFT_ID, colorKey: "crimson" },
    });
    const createdRes = await submitGiftPost(
      makeJsonReq(
        url,
        "POST",
        {
          colorKey: "crimson",
          senderName: "  Alex\u202E  ",
          wishText: "Secret wish\r\nLine 2",
        },
        { "idempotency-key": "idem-real-key-123456" },
      ),
      ctx,
    );
    expect(createdRes.status).toBe(201);
    expectNoStoreHeaders(createdRes);
    const createdJson = await createdRes.json();
    expect(createdJson).toEqual({
      replayed: false,
      serverNow: SERVER_NOW_ISO,
      giftCount: 5,
      gift: { id: SAMPLE_GIFT_ID, colorKey: "crimson" },
    });
    expect("wishText" in createdJson).toBe(false);
    expect("senderName" in createdJson).toBe(false);
    expect("posX" in createdJson).toBe(false);
    expect(mockedGiftService.submitGiftByPublicSlug).toHaveBeenCalledWith(
      SAMPLE_SLUG,
      {
        idempotencyKey: "idem-real-key-123456",
        colorKey: "crimson",
        senderName: "Alex",
        wishText: "Secret wish\nLine 2",
      },
    );

    // Replayed -> 200
    mockedGiftService.submitGiftByPublicSlug.mockResolvedValueOnce({
      replayed: true,
      serverNow: SERVER_NOW_ISO,
      giftCount: 5,
      gift: { id: SAMPLE_GIFT_ID, colorKey: "crimson" },
    });
    const replayRes = await submitGiftPost(
      makeJsonReq(
        url,
        "POST",
        {
          colorKey: "crimson",
          senderName: "Alex",
          wishText: "Secret wish",
        },
        { "idempotency-key": "idem-real-key-123456" },
      ),
      ctx,
    );
    expect(replayRes.status).toBe(200);

    // Domain error mappings & transient DB outage (no hostname leak)
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockedGiftService.submitGiftByPublicSlug.mockRejectedValueOnce(
      new CollectionNotFoundError(),
    );
    expect(
      (
        await submitGiftPost(
          makeJsonReq(
            url,
            "POST",
            { colorKey: "ivory", senderName: "A", wishText: "B" },
            { "idempotency-key": "idem-err-key-111111" },
          ),
          ctx,
        )
      ).status,
    ).toBe(404);

    mockedGiftService.submitGiftByPublicSlug.mockRejectedValueOnce(
      new CollectionClosedError(),
    );
    const closedRes = await submitGiftPost(
      makeJsonReq(
        url,
        "POST",
        { colorKey: "ivory", senderName: "A", wishText: "B" },
        { "idempotency-key": "idem-err-key-222222" },
      ),
      ctx,
    );
    expect(closedRes.status).toBe(403);
    expect((await closedRes.json()).error.code).toBe("SUBMISSIONS_PAUSED");

    mockedGiftService.submitGiftByPublicSlug.mockRejectedValueOnce(
      new CollectionFullError(),
    );
    const fullRes = await submitGiftPost(
      makeJsonReq(
        url,
        "POST",
        { colorKey: "ivory", senderName: "A", wishText: "B" },
        { "idempotency-key": "idem-err-key-333333" },
      ),
      ctx,
    );
    expect(fullRes.status).toBe(409);
    expect((await fullRes.json()).error.code).toBe("COLLECTION_FULL");

    mockedGiftService.submitGiftByPublicSlug.mockRejectedValueOnce(
      Object.assign(new Error("connect ENOTFOUND ep-secret.neon.tech"), {
        code: "ENOTFOUND",
      }),
    );
    const outageRes = await submitGiftPost(
      makeJsonReq(
        url,
        "POST",
        { colorKey: "ivory", senderName: "A", wishText: "B" },
        { "idempotency-key": "idem-err-key-444444" },
      ),
      ctx,
    );
    expect(outageRes.status).toBe(503);
    const outageText = await outageRes.text();
    expect(outageText).not.toContain("ep-secret.neon.tech");
    warnSpy.mockRestore();
  });

  it("handles owner session exchange, logout, rotation, settings, gifts, placement conflict, and 423/200 open", async () => {
    const devCookieHeader = `${OWNER_COOKIE_DEV}=${SAMPLE_TOKEN}`;

    // Unauthenticated guards -> 401
    expect(
      (await ownerCollectionGet(new Request("http://127.0.0.1:3000/api/owner/collection"))).status,
    ).toBe(401);
    expect(
      (await ownerGiftsGet(new Request("http://127.0.0.1:3000/api/owner/gifts"))).status,
    ).toBe(401);

    // POST /api/owner/session invalid format -> 401
    const shortRes = await ownerSessionPost(
      makeJsonReq("http://127.0.0.1:3000/api/owner/session", "POST", {
        token: "too-short",
      }),
    );
    expect(shortRes.status).toBe(401);

    // POST /api/owner/session valid -> 200 + cookie
    mockedQueries.verifyOwnerToken.mockResolvedValue(SAMPLE_COLLECTION_ID);
    mockedGiftService.getOwnerCollectionPayload.mockResolvedValue({
      collection: {
        title: "Winter Circle",
        publicSlug: SAMPLE_SLUG,
        acceptingGifts: true,
        unlockAt: UNLOCK_AT_ISO,
        serverNow: SERVER_NOW_ISO,
        isUnlocked: false,
        terrainSeed: 42,
        maxGifts: 250,
        giftCount: 1,
      },
      gifts: [
        {
          id: SAMPLE_GIFT_ID,
          colorKey: "crimson",
          senderName: "Alex",
          posX: 1.5,
          posZ: -2.0,
          rotationY: 0.25,
          placementSeed: 7,
          version: 1,
          openedAt: null,
        },
      ],
    });
    const loginRes = await ownerSessionPost(
      makeJsonReq("https://wishes.example/api/owner/session", "POST", {
        token: SAMPLE_TOKEN,
      }),
    );
    expect(loginRes.status).toBe(200);
    expect(loginRes.headers.get("set-cookie")).toContain(
      `${OWNER_COOKIE_PROD}=${SAMPLE_TOKEN}`,
    );
    expect(await loginRes.json()).toEqual({
      authenticated: true,
      unlockAt: UNLOCK_AT_ISO,
      serverNow: SERVER_NOW_ISO,
      isUnlocked: false,
    });

    // DELETE /api/owner/session -> 204 clears cookie
    const logoutRes = await ownerSessionDelete(
      new Request("https://wishes.example/api/owner/session", {
        method: "DELETE",
      }),
    );
    expect(logoutRes.status).toBe(204);
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");

    // POST /api/owner/rotate-token -> 200 + fresh cookie
    const rotatedToken = generateOwnerToken();
    mockedQueries.rotateOwnerToken.mockResolvedValueOnce({
      ownerToken: rotatedToken,
    });
    const rotateRes = await ownerRotatePost(
      makeJsonReq(
        "http://127.0.0.1:3000/api/owner/rotate-token",
        "POST",
        {},
        { cookie: devCookieHeader },
      ),
    );
    expect(rotateRes.status).toBe(200);
    expect(rotateRes.headers.get("set-cookie")).toContain(
      `${OWNER_COOKIE_DEV}=${rotatedToken}`,
    );
    expect(await rotateRes.json()).toEqual({
      ownerUrlFragment: `http://127.0.0.1:3000/manage#${rotatedToken}`,
      serverNow: SERVER_NOW_ISO,
    });

    // GET /api/owner/collection -> zero wishText/createdAt/ownerTokenHash
    const colRes = await ownerCollectionGet(
      new Request("http://127.0.0.1:3000/api/owner/collection", {
        headers: { cookie: devCookieHeader },
      }),
    );
    expect(colRes.status).toBe(200);
    const colJson = await colRes.json();
    expect("ownerTokenHash" in colJson.collection).toBe(false);
    expect("wishText" in colJson.gifts[0]).toBe(false);
    expect("createdAt" in colJson.gifts[0]).toBe(false);

    // PATCH /api/owner/collection empty -> 400
    const emptyPatch = await ownerCollectionPatch(
      makeJsonReq(
        "http://127.0.0.1:3000/api/owner/collection",
        "PATCH",
        {},
        { cookie: devCookieHeader },
      ),
    );
    expect(emptyPatch.status).toBe(400);

    // PATCH /api/owner/collection valid -> 200
    mockedQueries.updateCollectionSettings.mockResolvedValueOnce({});
    const okPatch = await ownerCollectionPatch(
      makeJsonReq(
        "http://127.0.0.1:3000/api/owner/collection",
        "PATCH",
        { title: "  Renamed  ", acceptingGifts: false },
        { cookie: devCookieHeader },
      ),
    );
    expect(okPatch.status).toBe(200);
    expect(mockedQueries.updateCollectionSettings).toHaveBeenCalledWith({
      collectionId: SAMPLE_COLLECTION_ID,
      title: "Renamed",
      acceptingGifts: false,
    });

    // DELETE /api/owner/collection -> 204 + clears cookie
    mockedQueries.updateCollectionSettings.mockResolvedValueOnce({});
    const delColRes = await ownerCollectionDelete(
      makeJsonReq(
        "http://127.0.0.1:3000/api/owner/collection",
        "DELETE",
        {},
        { cookie: devCookieHeader },
      ),
    );
    expect(delColRes.status).toBe(204);
    expect(delColRes.headers.get("set-cookie")).toContain("Max-Age=0");

    // GET /api/owner/gifts
    mockedGiftService.getOwnerGiftsPayload.mockResolvedValueOnce({
      gifts: [
        {
          id: SAMPLE_GIFT_ID,
          colorKey: "crimson",
          senderName: "Alex",
          posX: 1.5,
          posZ: -2.0,
          rotationY: 0.25,
          placementSeed: 7,
          version: 1,
          openedAt: null,
        },
      ],
      unlockAt: UNLOCK_AT_ISO,
      serverNow: SERVER_NOW_ISO,
      isUnlocked: false,
    });
    const giftsRes = await ownerGiftsGet(
      new Request("http://127.0.0.1:3000/api/owner/gifts", {
        headers: { cookie: devCookieHeader },
      }),
    );
    expect(giftsRes.status).toBe(200);
    expect("wishText" in (await giftsRes.json()).gifts[0]).toBe(false);

    // PATCH /api/owner/gifts/[giftId] -> 400 invalid UUID, 400 out-of-bounds, 200 ok, 409 conflict
    const badUuidRes = await ownerGiftPatch(
      makeJsonReq(
        "http://127.0.0.1:3000/api/owner/gifts/not-a-uuid",
        "PATCH",
        { posX: 0, posZ: 0, rotationY: 0, expectedVersion: 1 },
        { cookie: devCookieHeader },
      ),
      { params: Promise.resolve({ giftId: "not-a-uuid" }) },
    );
    expect(badUuidRes.status).toBe(400);

    const oobRes = await ownerGiftPatch(
      makeJsonReq(
        `http://127.0.0.1:3000/api/owner/gifts/${SAMPLE_GIFT_ID}`,
        "PATCH",
        { posX: 12, posZ: 12, rotationY: 0, expectedVersion: 1 },
        { cookie: devCookieHeader },
      ),
      { params: Promise.resolve({ giftId: SAMPLE_GIFT_ID }) },
    );
    expect(oobRes.status).toBe(400);

    mockedQueries.updateGiftPlacement.mockResolvedValueOnce({
      id: SAMPLE_GIFT_ID,
      posX: 2.5,
      posZ: -1.5,
      rotationY: 0.5,
      version: 2,
    });
    const patchOkRes = await ownerGiftPatch(
      makeJsonReq(
        `http://127.0.0.1:3000/api/owner/gifts/${SAMPLE_GIFT_ID}`,
        "PATCH",
        { posX: 2.5, posZ: -1.5, rotationY: 0.5, expectedVersion: 1 },
        { cookie: devCookieHeader },
      ),
      { params: Promise.resolve({ giftId: SAMPLE_GIFT_ID }) },
    );
    expect(patchOkRes.status).toBe(200);
    expect(await patchOkRes.json()).toEqual({
      gift: {
        id: SAMPLE_GIFT_ID,
        posX: 2.5,
        posZ: -1.5,
        rotationY: 0.5,
        version: 2,
      },
      serverNow: SERVER_NOW_ISO,
    });

    mockedQueries.updateGiftPlacement.mockRejectedValueOnce(
      new VersionConflictError(),
    );
    mockedGiftService.getGiftPlacementCurrent.mockResolvedValueOnce({
      id: SAMPLE_GIFT_ID,
      posX: 3.0,
      posZ: -1.0,
      rotationY: 0.1,
      version: 3,
      serverNow: SERVER_NOW_ISO,
    });
    const conflictRes = await ownerGiftPatch(
      makeJsonReq(
        `http://127.0.0.1:3000/api/owner/gifts/${SAMPLE_GIFT_ID}`,
        "PATCH",
        { posX: 2.5, posZ: -1.5, rotationY: 0.5, expectedVersion: 1 },
        { cookie: devCookieHeader },
      ),
      { params: Promise.resolve({ giftId: SAMPLE_GIFT_ID }) },
    );
    expect(conflictRes.status).toBe(409);
    expect(await conflictRes.json()).toEqual({
      error: {
        code: "VERSION_CONFLICT",
        message:
          "Gift placement was updated elsewhere. Refreshing latest position.",
        serverNow: SERVER_NOW_ISO,
      },
      current: {
        id: SAMPLE_GIFT_ID,
        posX: 3.0,
        posZ: -1.0,
        rotationY: 0.1,
        version: 3,
      },
    });

    // POST /api/owner/gifts/[giftId]/open -> 423 + Retry-After pre-unlock, 200 post-unlock, 404 missing
    mockedGiftService.openGiftForOwner.mockResolvedValueOnce({
      status: "locked",
      unlockAt: UNLOCK_AT_ISO,
      serverNow: SERVER_NOW_ISO,
      retryAfterSeconds: 563400,
    });
    const lockedRes = await ownerGiftOpenPost(
      makeJsonReq(
        `http://127.0.0.1:3000/api/owner/gifts/${SAMPLE_GIFT_ID}/open`,
        "POST",
        {},
        { cookie: devCookieHeader },
      ),
      { params: Promise.resolve({ giftId: SAMPLE_GIFT_ID }) },
    );
    expect(lockedRes.status).toBe(423);
    expect(lockedRes.headers.get("retry-after")).toBe("563400");
    expectNoStoreHeaders(lockedRes);
    const lockedJson = await lockedRes.json();
    expect(lockedJson).toEqual({
      error: {
        code: "LOCKED_UNTIL_NEW_YEAR",
        message: "This gift remains sealed until New Year.",
        unlockAt: UNLOCK_AT_ISO,
        serverNow: SERVER_NOW_ISO,
        retryAfterSeconds: 563400,
      },
    });

    mockedGiftService.openGiftForOwner.mockResolvedValueOnce({
      status: "opened",
      serverNow: "2027-01-01T00:00:05.000Z",
      gift: {
        id: SAMPLE_GIFT_ID,
        colorKey: "crimson",
        senderName: "Alex",
        wishText: "Happy New Year!",
        openedAt: "2027-01-01T00:00:05.000Z",
        createdAt: "2026-12-28T16:12:00.000Z",
      },
    });
    const openedRes = await ownerGiftOpenPost(
      makeJsonReq(
        `http://127.0.0.1:3000/api/owner/gifts/${SAMPLE_GIFT_ID}/open`,
        "POST",
        {},
        { cookie: devCookieHeader },
      ),
      { params: Promise.resolve({ giftId: SAMPLE_GIFT_ID }) },
    );
    expect(openedRes.status).toBe(200);
    expect(await openedRes.json()).toEqual({
      gift: {
        id: SAMPLE_GIFT_ID,
        colorKey: "crimson",
        senderName: "Alex",
        wishText: "Happy New Year!",
        openedAt: "2027-01-01T00:00:05.000Z",
        createdAt: "2026-12-28T16:12:00.000Z",
      },
      serverNow: "2027-01-01T00:00:05.000Z",
    });

    mockedGiftService.openGiftForOwner.mockRejectedValueOnce(
      new GiftNotFoundError(),
    );
    const missingGiftRes = await ownerGiftOpenPost(
      makeJsonReq(
        `http://127.0.0.1:3000/api/owner/gifts/${SAMPLE_GIFT_ID}/open`,
        "POST",
        {},
        { cookie: devCookieHeader },
      ),
      { params: Promise.resolve({ giftId: SAMPLE_GIFT_ID }) },
    );
    expect(missingGiftRes.status).toBe(404);
  });
});

describe("gift-service invariants (real implementation with mocked DB)", () => {
  it("submits gifts with server-derived placement and plain gift_wishes INSERT without RETURNING", async () => {
    const actualService = await vi.importActual<
      typeof import("@/lib/server/gift-service")
    >("@/lib/server/gift-service");
    const slug = generatePublicSlug();
    mockedQueries.resolveCollectionIdBySlug.mockResolvedValueOnce(
      SAMPLE_COLLECTION_ID,
    );

    const recorded: Array<{
      kind: string;
      table?: string;
      returning?: boolean;
      values?: Record<string, unknown>;
    }> = [];

    const makeChain = (
      entry: (typeof recorded)[number],
      result: Record<string, unknown>[],
    ) => {
      const chain: Record<string, unknown> = {
        from(t: Table) {
          entry.table = getTableName(t);
          return chain;
        },
        values(v: Record<string, unknown>) {
          entry.values = v;
          return chain;
        },
        set() {
          return chain;
        },
        where() {
          return chain;
        },
        onConflictDoNothing() {
          return chain;
        },
        returning() {
          entry.returning = true;
          return chain;
        },
        then(
          onFulfilled?: (val: Record<string, unknown>[]) => unknown,
          onRejected?: (err: unknown) => unknown,
        ) {
          return Promise.resolve(result).then(onFulfilled, onRejected);
        },
      };
      return chain;
    };

    let executeCall = 0;
    const executor = {
      async execute() {
        executeCall++;
        if (executeCall === 1) {
          return { rows: [] }; // set_config
        }
        if (executeCall === 2) {
          return {
            rows: [
              {
                id: SAMPLE_COLLECTION_ID,
                terrain_seed: 1234,
                accepting_gifts: true,
                gift_count: 1,
                max_gifts: 250,
                archived_at: null,
                server_now: SERVER_NOW_ISO,
              },
            ],
          };
        }
        return { rows: [] }; // no existing idempotency key
      },
      select() {
        const entry = { kind: "select" };
        recorded.push(entry);
        return makeChain(entry, [{ posX: 0, posZ: 0, placementSeed: 1 }]);
      },
      insert(t: Table) {
        const name = getTableName(t);
        const entry = { kind: "insert", table: name, returning: false };
        recorded.push(entry);
        return makeChain(
          entry,
          name === "gifts"
            ? [{ id: SAMPLE_GIFT_ID, colorKey: "pine" }]
            : [],
        );
      },
      update(t: Table) {
        const entry = { kind: "update", table: getTableName(t) };
        recorded.push(entry);
        return makeChain(entry, []);
      },
    };

    const mockDb = {
      ...executor,
      async transaction<T>(fn: (tx: typeof executor) => Promise<T>): Promise<T> {
        return fn(executor);
      },
    } as unknown as DbInstance;

    const result = await actualService.submitGiftByPublicSlug(
      slug,
      {
        idempotencyKey: "idem-service-key-1234",
        colorKey: "pine",
        senderName: "Sam",
        wishText: "Happy 2027!",
      },
      mockDb,
    );

    expect(result).toEqual({
      replayed: false,
      serverNow: SERVER_NOW_ISO,
      giftCount: 2,
      gift: { id: SAMPLE_GIFT_ID, colorKey: "pine" },
    });

    const giftInsert = recorded.find(
      (r) => r.kind === "insert" && r.table === "gifts",
    );
    expect(giftInsert?.returning).toBe(true);
    expect(
      Math.hypot(
        Number(giftInsert?.values?.posX),
        Number(giftInsert?.values?.posZ),
      ),
    ).toBeGreaterThan(0);

    const wishInsert = recorded.find(
      (r) => r.kind === "insert" && r.table === "gift_wishes",
    );
    expect(wishInsert).toBeDefined();
    expect(wishInsert?.returning).toBe(false);
  });

  it("never queries gift_wishes when opening a gift before unlock", async () => {
    const actualService = await vi.importActual<
      typeof import("@/lib/server/gift-service")
    >("@/lib/server/gift-service");

    const queriedTables: string[] = [];
    const executor = {
      async execute() {
        return { rows: [] };
      },
      select() {
        return {
          from(t: Table) {
            queriedTables.push(getTableName(t));
            return this;
          },
          where() {
            return Promise.resolve([
              {
                id: SAMPLE_COLLECTION_ID,
                archivedAt: null,
                unlockAt: new Date(UNLOCK_AT_ISO),
                serverNow: SERVER_NOW_ISO,
                isUnlocked: false,
              },
            ]);
          },
        };
      },
    };
    const mockDb = {
      ...executor,
      async transaction<T>(fn: (tx: typeof executor) => Promise<T>): Promise<T> {
        return fn(executor);
      },
    } as unknown as DbInstance;

    const result = await actualService.openGiftForOwner(
      SAMPLE_COLLECTION_ID,
      SAMPLE_GIFT_ID,
      mockDb,
    );
    expect(result.status).toBe("locked");
    expect(queriedTables).toEqual(["collections"]);
  });
});
