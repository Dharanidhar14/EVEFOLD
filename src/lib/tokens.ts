import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Generates a 128-bit CSPRNG URL-safe base64url public slug (22 chars).
 */
export function generatePublicSlug(): string {
  return randomBytes(16).toString("base64url");
}

/**
 * Generates a 256-bit CSPRNG URL-safe base64url owner token (43 chars).
 */
export function generateOwnerToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Computes the 32-byte SHA-256 digest of an owner token.
 */
export function hashOwnerToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

/**
 * Constant-time comparison of two 32-byte SHA-256 digests.
 */
export function hashesEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== 32 || b.length !== 32) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Generates a random signed 32-bit integer seed for terrain or gift placement.
 */
export function generateInt32Seed(): number {
  return randomBytes(4).readInt32BE(0);
}
