import "server-only";

import { createHmac, randomBytes } from "node:crypto";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import type { NextResponse } from "next/server";
import type { ApiErrorPayload } from "@/lib/api-types";
import { apiError } from "./http";

export type RateLimitBucket =
  | "createCollection"
  | "submitGiftIp"
  | "submitGiftCollection"
  | "publicRead"
  | "ownerSession"
  | "ownerRead"
  | "ownerWrite"
  | "ownerRotate";

interface BucketConfig {
  limit: number;
  windowMs: number;
  windowDuration: `${number} ${"s" | "m" | "h"}`;
  failClosed: boolean;
}

const BUCKET_CONFIGS: Record<RateLimitBucket, BucketConfig> = {
  createCollection: {
    limit: 10,
    windowMs: 60 * 60 * 1000,
    windowDuration: "1 h",
    failClosed: true,
  },
  submitGiftIp: {
    limit: 20,
    windowMs: 10 * 60 * 1000,
    windowDuration: "10 m",
    failClosed: true,
  },
  submitGiftCollection: {
    limit: 120,
    windowMs: 10 * 60 * 1000,
    windowDuration: "10 m",
    failClosed: false,
  },
  publicRead: {
    limit: 120,
    windowMs: 60 * 1000,
    windowDuration: "1 m",
    failClosed: false,
  },
  ownerSession: {
    limit: 15,
    windowMs: 10 * 60 * 1000,
    windowDuration: "10 m",
    failClosed: true,
  },
  ownerRead: {
    limit: 120,
    windowMs: 60 * 1000,
    windowDuration: "1 m",
    failClosed: false,
  },
  ownerWrite: {
    limit: 90,
    windowMs: 60 * 1000,
    windowDuration: "1 m",
    failClosed: false,
  },
  ownerRotate: {
    limit: 5,
    windowMs: 60 * 60 * 1000,
    windowDuration: "1 h",
    failClosed: true,
  },
};

const MAX_MEMORY_KEYS = 5000;
const PRUNE_INTERVAL_MS = 60 * 1000;

interface MemoryWindowEntry {
  timestamps: number[];
  windowMs: number;
  expiresAt: number;
}

const memoryWindows = new Map<string, MemoryWindowEntry>();
let lastPruneMs = 0;
let warnedInMemoryFallback = false;

const EPHEMERAL_SALT = randomBytes(32).toString("hex");

let cachedRedisKey: string | null = null;
const cachedLimiters = new Map<RateLimitBucket, Ratelimit>();

function getUpstashCredentials(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (url && token) {
    return { url, token };
  }
  return null;
}

function getUpstashLimiter(bucket: RateLimitBucket): Ratelimit | null {
  const creds = getUpstashCredentials();
  if (!creds) {
    return null;
  }

  const credKey = `${creds.url}:${creds.token.length}`;
  if (cachedRedisKey !== credKey) {
    cachedLimiters.clear();
    cachedRedisKey = credKey;
  }

  const existing = cachedLimiters.get(bucket);
  if (existing) {
    return existing;
  }

  const config = BUCKET_CONFIGS[bucket];
  const redis = new Redis({ url: creds.url, token: creds.token });
  const limiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(config.limit, config.windowDuration),
    prefix: `nyg:rl:${bucket}`,
    analytics: false,
  });
  cachedLimiters.set(bucket, limiter);
  return limiter;
}

function hashRateLimitIdentifier(
  bucket: RateLimitBucket,
  rawIdentifier: string,
): string {
  const day = new Date().toISOString().slice(0, 10);
  const hmacKey =
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() || EPHEMERAL_SALT;
  return createHmac("sha256", hmacKey)
    .update(`${day}:${bucket}:${rawIdentifier}`)
    .digest("hex")
    .slice(0, 32);
}

function pruneMemoryWindows(now: number): void {
  if (
    now - lastPruneMs < PRUNE_INTERVAL_MS &&
    memoryWindows.size < MAX_MEMORY_KEYS
  ) {
    return;
  }
  lastPruneMs = now;

  for (const [key, entry] of memoryWindows) {
    if (entry.expiresAt <= now) {
      memoryWindows.delete(key);
    }
  }

  if (memoryWindows.size >= MAX_MEMORY_KEYS) {
    const excess = memoryWindows.size - MAX_MEMORY_KEYS + 1;
    let removed = 0;
    for (const key of memoryWindows.keys()) {
      memoryWindows.delete(key);
      removed++;
      if (removed >= excess) break;
    }
  }
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds?: number;
  status?: 429 | 503;
  code?: string;
  message?: string;
}

function checkMemoryRateLimit(
  bucket: RateLimitBucket,
  hashedKey: string,
): RateLimitResult {
  const config = BUCKET_CONFIGS[bucket];
  const now = Date.now();
  const windowStart = now - config.windowMs;
  const fullKey = `${bucket}:${hashedKey}`;

  pruneMemoryWindows(now);

  const existing = memoryWindows.get(fullKey);
  const activeTimestamps = existing
    ? existing.timestamps.filter((ts) => ts > windowStart)
    : [];

  if (activeTimestamps.length >= config.limit) {
    const oldest = activeTimestamps[0] ?? now;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((oldest + config.windowMs - now) / 1000),
    );
    memoryWindows.set(fullKey, {
      timestamps: activeTimestamps,
      windowMs: config.windowMs,
      expiresAt: oldest + config.windowMs,
    });
    return {
      allowed: false,
      status: 429,
      retryAfterSeconds,
      code: "RATE_LIMITED",
      message: "Too many requests. Please try again later.",
    };
  }

  activeTimestamps.push(now);
  memoryWindows.set(fullKey, {
    timestamps: activeTimestamps,
    windowMs: config.windowMs,
    expiresAt: now + config.windowMs,
  });

  return { allowed: true };
}

export async function consumeRateLimit(
  bucket: RateLimitBucket,
  identifier: string,
): Promise<RateLimitResult> {
  const config = BUCKET_CONFIGS[bucket];
  const hashedKey = hashRateLimitIdentifier(bucket, identifier);
  const upstashLimiter = getUpstashLimiter(bucket);

  if (upstashLimiter) {
    try {
      const result = await upstashLimiter.limit(hashedKey);
      if (!result.success) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((result.reset - Date.now()) / 1000),
        );
        return {
          allowed: false,
          status: 429,
          retryAfterSeconds,
          code: "RATE_LIMITED",
          message: "Too many requests. Please try again later.",
        };
      }
      return { allowed: true };
    } catch {
      console.warn(`[rate-limit:${bucket}] Upstash error`, {
        failClosed: config.failClosed,
      });
      if (config.failClosed) {
        return {
          allowed: false,
          status: 503,
          code: "RATE_LIMIT_UNAVAILABLE",
          message:
            "Rate limit service is temporarily unavailable. Please try again shortly.",
        };
      }
      return { allowed: true };
    }
  }

  if (process.env.VERCEL === "1") {
    if (config.failClosed) {
      return {
        allowed: false,
        status: 503,
        code: "RATE_LIMIT_UNAVAILABLE",
        message:
          "Rate limit service is not configured. Please try again later.",
      };
    }
    return { allowed: true };
  }

  if (!warnedInMemoryFallback) {
    warnedInMemoryFallback = true;
    console.warn(
      "[rate-limit] Upstash credentials not set; using bounded in-memory sliding-window limiter for local development.",
    );
  }

  return checkMemoryRateLimit(bucket, hashedKey);
}

export async function enforceRateLimit(
  bucket: RateLimitBucket,
  identifier: string,
): Promise<NextResponse<ApiErrorPayload> | null> {
  const result = await consumeRateLimit(bucket, identifier);
  if (result.allowed) {
    return null;
  }

  const headers: HeadersInit | undefined =
    result.retryAfterSeconds !== undefined
      ? { "Retry-After": String(result.retryAfterSeconds) }
      : undefined;

  return apiError(
    result.code ?? "RATE_LIMITED",
    result.message ?? "Too many requests. Please try again later.",
    result.status ?? 429,
    result.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: result.retryAfterSeconds }
      : undefined,
    headers,
  );
}

export function resetRateLimitMemoryForTests(): void {
  memoryWindows.clear();
  lastPruneMs = 0;
  warnedInMemoryFallback = false;
}
