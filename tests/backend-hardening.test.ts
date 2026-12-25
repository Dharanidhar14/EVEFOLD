import { createHash } from "node:crypto";
import { getTableName, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  generateInt32Seed,
  generateOwnerToken,
  generatePublicSlug,
  hashesEqual,
  hashOwnerToken,
} from "@/lib/tokens";
import type { DbInstance } from "@/db";

function tableNameOf(table: unknown): string | undefined {
  return table ? getTableName(table as Table) : undefined;
}

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DUMMY_APP_URL = "postgresql://invalid.local:5432/test_no_connect";

const dialect = new PgDialect();

function renderSql(query: unknown): { sql: string; params: unknown[] } {
  return dialect.sqlToQuery(query as Parameters<PgDialect["sqlToQuery"]>[0]);
}

function clearGlobalPool(): void {
  delete (globalThis as unknown as { __nyGiftPool?: unknown }).__nyGiftPool;
}

async function importDbIndexFresh() {
  vi.resetModules();
  return await import("@/db/index");
}

async function importQueriesWithDummyEnv() {
  vi.stubEnv("APP_DATABASE_URL", DUMMY_APP_URL);
  const mod = await import("@/db/queries");
  return mod;
}

interface RecordedCall {
  kind:
    | "execute"
    | "select"
    | "insert"
    | "update"
    | "transaction_start"
    | "transaction_end";
  sql?: string;
  params?: unknown[];
  table?: unknown;
  fields?: Record<string, unknown>;
  values?: unknown;
  returning?: boolean;
  returningFields?: Record<string, unknown>;
  onConflict?: boolean;
  forMode?: string;
}

interface MockPlan {
  executeHandler?: (
    sqlText: string,
    params: unknown[],
    callIndex: number,
  ) => { rows: Record<string, unknown>[] } | Promise<{ rows: Record<string, unknown>[] }>;
  selectResults?: Record<string, unknown>[][];
  insertResults?: Record<string, unknown>[][];
  updateResults?: Record<string, unknown>[][];
}

function createMockDb(plan: MockPlan = {}) {
  const calls: RecordedCall[] = [];
  let executeIndex = 0;
  const selectQueue = [...(plan.selectResults ?? [])];
  const insertQueue = [...(plan.insertResults ?? [])];
  const updateQueue = [...(plan.updateResults ?? [])];

  const makeQueryChain = (
    entry: RecordedCall,
    queue: Record<string, unknown>[][],
  ) => {
    const chain: Record<string, unknown> = {
      from(table: unknown) {
        entry.table = table;
        return chain;
      },
      values(vals: unknown) {
        entry.values = vals;
        return chain;
      },
      set(vals: unknown) {
        entry.values = vals;
        return chain;
      },
      where() {
        return chain;
      },
      orderBy() {
        return chain;
      },
      limit() {
        return chain;
      },
      for(mode: string) {
        entry.forMode = mode;
        return chain;
      },
      onConflictDoNothing() {
        entry.onConflict = true;
        return chain;
      },
      returning(fields?: Record<string, unknown>) {
        entry.returning = true;
        entry.returningFields = fields;
        return chain;
      },
      then(
        onFulfilled?: (value: Record<string, unknown>[]) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) {
        const result = queue.shift() ?? [];
        return Promise.resolve(result).then(onFulfilled, onRejected);
      },
    };
    return chain;
  };

  const executor = {
    async execute(query: unknown) {
      const rendered = renderSql(query);
      const currentIndex = executeIndex++;
      calls.push({
        kind: "execute",
        sql: rendered.sql,
        params: rendered.params,
      });
      if (plan.executeHandler) {
        return await plan.executeHandler(
          rendered.sql,
          rendered.params,
          currentIndex,
        );
      }
      return { rows: [] };
    },
    select(fields?: Record<string, unknown>) {
      const entry: RecordedCall = { kind: "select", fields };
      calls.push(entry);
      return makeQueryChain(entry, selectQueue);
    },
    insert(table: unknown) {
      const entry: RecordedCall = {
        kind: "insert",
        table,
        returning: false,
        onConflict: false,
      };
      calls.push(entry);
      return makeQueryChain(entry, insertQueue);
    },
    update(table: unknown) {
      const entry: RecordedCall = {
        kind: "update",
        table,
        returning: false,
      };
      calls.push(entry);
      return makeQueryChain(entry, updateQueue);
    },
  };

  const mockDb = {
    ...executor,
    async transaction<T>(fn: (tx: typeof executor) => Promise<T>): Promise<T> {
      calls.push({ kind: "transaction_start" });
      try {
        return await fn(executor);
      } finally {
        calls.push({ kind: "transaction_end" });
      }
    },
  };

  return {
    db: mockDb as unknown as DbInstance,
    calls,
  };
}

const poolsToClose: Array<{ end: () => Promise<void> }> = [];

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  while (poolsToClose.length > 0) {
    const p = poolsToClose.pop();
    if (p) {
      await p.end();
    }
  }
  clearGlobalPool();
});

describe("parsePgPoolMax and src/db/index.ts env guards", () => {
  it("accepts only strict positive decimal integers in [1, 50] and safely falls back to 5", async () => {
    clearGlobalPool();
    vi.stubEnv("APP_DATABASE_URL", DUMMY_APP_URL);
    vi.stubEnv("PG_POOL_MAX", "5");

    const { parsePgPoolMax, pool } = await importDbIndexFresh();
    poolsToClose.push(pool);

    expect(parsePgPoolMax(undefined)).toBe(5);
    expect(parsePgPoolMax("")).toBe(5);
    expect(parsePgPoolMax("   ")).toBe(5);
    expect(parsePgPoolMax("1")).toBe(1);
    expect(parsePgPoolMax("5")).toBe(5);
    expect(parsePgPoolMax(" 12 ")).toBe(12);
    expect(parsePgPoolMax("50")).toBe(50);

    // Out-of-range and overflow values fall back safely to default 5
    expect(parsePgPoolMax("51")).toBe(5);
    expect(parsePgPoolMax("99999999999999")).toBe(5);
    expect(parsePgPoolMax(String(Number.MAX_SAFE_INTEGER))).toBe(5);
    expect(parsePgPoolMax("99999999999999999999999999")).toBe(5);

    // Invalid formats: zero, negative, float, scientific, hex, leading zero, non-numeric, trailing chars
    expect(parsePgPoolMax("0")).toBe(5);
    expect(parsePgPoolMax("-1")).toBe(5);
    expect(parsePgPoolMax("1.5")).toBe(5);
    expect(parsePgPoolMax("1e2")).toBe(5);
    expect(parsePgPoolMax("0x10")).toBe(5);
    expect(parsePgPoolMax("05")).toBe(5);
    expect(parsePgPoolMax("abc")).toBe(5);
    expect(parsePgPoolMax("5abc")).toBe(5);
    expect(parsePgPoolMax("NaN")).toBe(5);
    expect(parsePgPoolMax("Infinity")).toBe(5);

    // Custom default and hardMax bounds
    expect(parsePgPoolMax("10", 3, 8)).toBe(3);
    expect(parsePgPoolMax("8", 3, 8)).toBe(8);
  });

  it("throws loudly when APP_DATABASE_URL is missing and never falls back to DATABASE_URL or DIRECT_URL", async () => {
    clearGlobalPool();
    vi.stubEnv("APP_DATABASE_URL", "");
    vi.stubEnv("DATABASE_URL", "postgresql://owner.local:5432/db");
    vi.stubEnv("DIRECT_URL", "postgresql://owner.local:5432/direct");

    await expect(importDbIndexFresh()).rejects.toThrow(
      /APP_DATABASE_URL is required/,
    );
  });

  it("applies validated PG_POOL_MAX to pg.Pool options", async () => {
    clearGlobalPool();
    vi.stubEnv("APP_DATABASE_URL", DUMMY_APP_URL);
    vi.stubEnv("PG_POOL_MAX", "1e2");

    const invalidMod = await importDbIndexFresh();
    poolsToClose.push(invalidMod.pool);
    expect(invalidMod.pool.options.max).toBe(5);

    clearGlobalPool();
    vi.stubEnv("APP_DATABASE_URL", DUMMY_APP_URL);
    vi.stubEnv("PG_POOL_MAX", "12");

    const validMod = await importDbIndexFresh();
    poolsToClose.push(validMod.pool);
    expect(validMod.pool.options.max).toBe(12);
  });
});

describe("tokens helpers", () => {
  it("preserves existing token/slug/seed exports", () => {
    const slug = generatePublicSlug();
    const token = generateOwnerToken();
    const digest = hashOwnerToken(token);
    const seed = generateInt32Seed();

    expect(slug).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(digest.length).toBe(32);
    expect(
      digest.equals(createHash("sha256").update(token, "utf8").digest()),
    ).toBe(true);
    expect(Number.isInteger(seed)).toBe(true);
    expect(seed).toBeGreaterThanOrEqual(-2147483648);
    expect(seed).toBeLessThanOrEqual(2147483647);
  });

  it("hashesEqual compares 32-byte digests in constant time and rejects invalid lengths", () => {
    const a = Buffer.alloc(32, 0xab);
    const b = Buffer.alloc(32, 0xab);
    const flipFirst = Buffer.from(a);
    flipFirst[0] = (flipFirst[0] ?? 0) ^ 0x01;
    const flipLast = Buffer.from(a);
    flipLast[31] = (flipLast[31] ?? 0) ^ 0x80;

    expect(hashesEqual(a, b)).toBe(true);
    expect(hashesEqual(a, flipFirst)).toBe(false);
    expect(hashesEqual(a, flipLast)).toBe(false);

    // Non-32-byte buffers always return false without throwing
    expect(hashesEqual(Buffer.alloc(31, 0xab), Buffer.alloc(31, 0xab))).toBe(
      false,
    );
    expect(hashesEqual(Buffer.alloc(33, 0xab), Buffer.alloc(33, 0xab))).toBe(
      false,
    );
    expect(hashesEqual(Buffer.alloc(0), Buffer.alloc(0))).toBe(false);
    expect(hashesEqual(a, Buffer.alloc(16, 0xab))).toBe(false);
    expect(hashesEqual(a, Buffer.alloc(33, 0xab))).toBe(false);
  });
});

describe("extractPgError", () => {
  it("extracts direct and nested cause PG errors up to depth limit and ignores non-errors", async () => {
    const { extractPgError } = await importQueriesWithDummyEnv();

    expect(
      extractPgError({ code: "23505", constraint: "collections_public_slug_key" }),
    ).toEqual({ code: "23505", constraint: "collections_public_slug_key" });

    expect(extractPgError({ code: "42501" })).toEqual({ code: "42501" });

    // Depth 1 nested cause
    expect(extractPgError({ cause: { code: "23514", constraint: "chk" } })).toEqual({
      code: "23514",
      constraint: "chk",
    });

    // Depth 5 nested cause (still within depth <= 5)
    let depth5: Record<string, unknown> = { code: "22P02" };
    for (let i = 0; i < 5; i++) {
      depth5 = { cause: depth5 };
    }
    expect(extractPgError(depth5)).toEqual({ code: "22P02" });

    // Depth 6 nested cause (past depth limit)
    const depth6 = { cause: depth5 };
    expect(extractPgError(depth6)).toBeNull();

    // Non-error values
    expect(extractPgError(null)).toBeNull();
    expect(extractPgError(undefined)).toBeNull();
    expect(extractPgError("23505")).toBeNull();
    expect(extractPgError(42)).toBeNull();
    expect(extractPgError({})).toBeNull();
    expect(extractPgError({ code: 23505 })).toBeNull();
  });
});

describe("queries RLS hardening & SECURITY DEFINER alignment (mocked DB)", () => {
  it("getPublicCollectionBySlug returns strictly the 7 approved public keys", async () => {
    const { getPublicCollectionBySlug } = await importQueriesWithDummyEnv();
    const slug = generatePublicSlug();
    const unlockAt = new Date("2026-12-31T18:30:00.000Z");
    const serverNow = new Date("2026-12-25T06:00:00.000Z");

    const mock = createMockDb({
      executeHandler: () => ({
        rows: [
          {
            // Approved 7 columns
            title: "Winter Wishes",
            unlock_at: unlockAt,
            server_now: serverNow,
            is_unlocked: false,
            gift_count: 12,
            max_gifts: 250,
            accepting_gifts: true,
            // Extra sensitive fields that must NEVER leak even if present
            id: "11111111-1111-4111-8111-111111111111",
            public_slug: slug,
            terrain_seed: 999,
            owner_token_hash: Buffer.alloc(32, 1),
            pos_x: 1.5,
            pos_z: -2.0,
            wish_text: "secret wish",
          },
        ],
      }),
    });

    const dto = await getPublicCollectionBySlug(slug, mock.db);
    expect(dto).not.toBeNull();
    expect(Object.keys(dto!).sort()).toEqual([
      "acceptingGifts",
      "giftCount",
      "isUnlocked",
      "maxGifts",
      "serverNow",
      "title",
      "unlockAt",
    ]);
    expect(dto).toEqual({
      title: "Winter Wishes",
      unlockAt: "2026-12-31T18:30:00.000Z",
      serverNow: "2026-12-25T06:00:00.000Z",
      isUnlocked: false,
      giftCount: 12,
      maxGifts: 250,
      acceptingGifts: true,
    });

    const sqlText = mock.calls[0]?.sql ?? "";
    expect(sqlText).toContain("public.get_public_collection_by_slug");
    expect(sqlText).not.toContain("owner_token_hash");
    expect(mock.calls[0]?.params).toEqual([slug]);

    const emptyMock = createMockDb({ executeHandler: () => ({ rows: [] }) });
    expect(await getPublicCollectionBySlug(slug, emptyMock.db)).toBeNull();
  });

  it("resolveCollectionIdBySlug calls public.resolve_collection_id_by_slug", async () => {
    const { resolveCollectionIdBySlug } = await importQueriesWithDummyEnv();
    const slug = generatePublicSlug();
    const id = "22222222-2222-4222-8222-222222222222";

    const mock = createMockDb({
      executeHandler: () => ({ rows: [{ id }] }),
    });
    expect(await resolveCollectionIdBySlug(slug, mock.db)).toBe(id);
    expect(mock.calls[0]?.sql).toContain("public.resolve_collection_id_by_slug");
    expect(mock.calls[0]?.params).toEqual([slug]);

    const missingMock = createMockDb({ executeHandler: () => ({ rows: [{ id: null }] }) });
    expect(await resolveCollectionIdBySlug(slug, missingMock.db)).toBeNull();
  });

  it("verifyOwnerToken hashes the token and calls public.verify_owner_token without touching owner_token_hash", async () => {
    const { verifyOwnerToken } = await importQueriesWithDummyEnv();
    const token = generateOwnerToken();
    const expectedHash = hashOwnerToken(token);
    const id = "33333333-3333-4333-8333-333333333333";

    const mock = createMockDb({
      executeHandler: () => ({ rows: [{ id }] }),
    });
    expect(await verifyOwnerToken(token, mock.db)).toBe(id);
    expect(mock.calls[0]?.sql).toContain("public.verify_owner_token");
    expect(mock.calls[0]?.sql).not.toContain("owner_token_hash");
    expect(mock.calls[0]?.sql).not.toContain("FROM collections");
    expect(Buffer.isBuffer(mock.calls[0]?.params?.[0])).toBe(true);
    expect((mock.calls[0]?.params?.[0] as Buffer).equals(expectedHash)).toBe(true);

    const invalidMock = createMockDb({ executeHandler: () => ({ rows: [{ id: null }] }) });
    expect(await verifyOwnerToken(token, invalidMock.db)).toBeNull();
  });

  it("rotateOwnerToken sets app.collection_id before calling public.rotate_owner_token with distinct digests", async () => {
    const { rotateOwnerToken } = await importQueriesWithDummyEnv();
    const collectionId = "44444444-4444-4444-8444-444444444444";
    const currentToken = generateOwnerToken();
    const currentHash = hashOwnerToken(currentToken);

    const mock = createMockDb({
      executeHandler: (sqlText) => {
        if (sqlText.includes("rotate_owner_token")) {
          return { rows: [{ rotated: true }] };
        }
        return { rows: [] };
      },
    });

    const result = await rotateOwnerToken(collectionId, currentToken, mock.db);
    expect(result).not.toBeNull();
    expect(result!.ownerToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result!.ownerToken).not.toBe(currentToken);

    const execCalls = mock.calls.filter((c) => c.kind === "execute");
    expect(execCalls).toHaveLength(2);
    expect(execCalls[0]?.sql).toContain("set_config('app.collection_id'");
    expect(execCalls[0]?.params).toEqual([collectionId]);
    expect(execCalls[1]?.sql).toContain("public.rotate_owner_token");
    expect(execCalls[1]?.params?.[0]).toBe(collectionId);
    expect((execCalls[1]?.params?.[1] as Buffer).equals(currentHash)).toBe(true);
    expect(
      (execCalls[1]?.params?.[2] as Buffer).equals(
        hashOwnerToken(result!.ownerToken),
      ),
    ).toBe(true);
    expect(hashesEqual(currentHash, execCalls[1]?.params?.[2] as Buffer)).toBe(
      false,
    );

    const deniedMock = createMockDb({
      executeHandler: (sqlText) =>
        sqlText.includes("rotate_owner_token")
          ? { rows: [{ rotated: false }] }
          : { rows: [] },
    });
    expect(
      await rotateOwnerToken(collectionId, currentToken, deniedMock.db),
    ).toBeNull();
  });

  it("createCollection pre-generates UUIDv4, sets app.collection_id before INSERT, and retries slug collisions in fresh tx", async () => {
    const { createCollection } = await importQueriesWithDummyEnv();
    let insertAttempts = 0;
    const seenIds: string[] = [];
    const seenSlugs: string[] = [];

    const mock = createMockDb({
      executeHandler: (sqlText, params) => {
        if (sqlText.includes("set_config")) {
          seenIds.push(String(params[0]));
          return { rows: [] };
        }
        if (sqlText.includes("INSERT INTO collections")) {
          insertAttempts++;
          const id = String(params[0]);
          const slug = String(params[1]);
          seenSlugs.push(slug);
          if (insertAttempts === 1) {
            throw {
              code: "23505",
              constraint: "collections_public_slug_unique",
            };
          }
          return {
            rows: [
              {
                id,
                public_slug: slug,
                title: "New Year Box",
                accepting_gifts: true,
                unlock_at: new Date("2026-12-31T18:30:00.000Z"),
                terrain_seed: 42,
                max_gifts: 100,
                gift_count: 0,
              },
            ],
          };
        }
        return { rows: [] };
      },
    });

    const created = await createCollection(
      { title: "New Year Box", terrainSeed: 42, maxGifts: 100 },
      mock.db,
    );

    expect(insertAttempts).toBe(2);
    expect(seenIds).toHaveLength(2);
    expect(seenIds[0]).toMatch(UUID_V4_RE);
    expect(seenIds[1]).toMatch(UUID_V4_RE);
    expect(seenIds[0]).not.toBe(seenIds[1]);
    expect(seenSlugs[0]).not.toBe(seenSlugs[1]);
    expect(created.collection.id).toBe(seenIds[1]);
    expect(created.collection.publicSlug).toBe(seenSlugs[1]);
    expect("ownerTokenHash" in created.collection).toBe(false);

    // Every INSERT is immediately preceded by set_config inside its own tx
    const txStarts = mock.calls.filter((c) => c.kind === "transaction_start");
    expect(txStarts).toHaveLength(2);
    const execCalls = mock.calls.filter((c) => c.kind === "execute");
    expect(execCalls[0]?.sql).toContain("set_config('app.collection_id'");
    expect(execCalls[1]?.sql).toContain("INSERT INTO collections");
    expect(execCalls[1]?.params?.[0]).toBe(seenIds[0]);
    expect(execCalls[2]?.sql).toContain("set_config('app.collection_id'");
    expect(execCalls[3]?.sql).toContain("INSERT INTO collections");
    expect(execCalls[3]?.params?.[0]).toBe(seenIds[1]);

    // RETURNING must never include owner_token_hash
    const returningPart = execCalls[1]?.sql?.split("RETURNING")[1] ?? "";
    expect(returningPart).not.toContain("owner_token_hash");
  });

  it("getCollectionByOwnerToken never queries owner_token_hash and gates gift_wishes by isUnlocked", async () => {
    const { getCollectionByOwnerToken } = await importQueriesWithDummyEnv();
    const token = generateOwnerToken();
    const collectionId = "55555555-5555-4555-8555-555555555555";
    const giftId = "66666666-6666-4666-8666-666666666666";
    const slug = generatePublicSlug();

    // Unmatched token returns null before opening an RLS transaction
    const noMatchMock = createMockDb({
      executeHandler: () => ({ rows: [{ id: null }] }),
    });
    expect(await getCollectionByOwnerToken(token, noMatchMock.db)).toBeNull();
    expect(
      noMatchMock.calls.filter((c) => c.kind === "transaction_start"),
    ).toHaveLength(0);

    // Locked collection: skips gift_wishes
    const lockedMock = createMockDb({
      executeHandler: (sqlText) =>
        sqlText.includes("verify_owner_token")
          ? { rows: [{ id: collectionId }] }
          : { rows: [] },
      selectResults: [
        [
          {
            id: collectionId,
            publicSlug: slug,
            title: "Locked Box",
            acceptingGifts: true,
            unlockAt: new Date("2026-12-31T18:30:00.000Z"),
            terrainSeed: 7,
            maxGifts: 250,
            giftCount: 1,
            isUnlocked: false,
          },
        ],
        [
          {
            id: giftId,
            colorKey: "crimson",
            senderName: "Alex",
            posX: 1,
            posZ: 2,
            rotationY: 0,
            placementSeed: 3,
            version: 1,
            openedAt: null,
          },
        ],
      ],
    });

    const lockedResult = await getCollectionByOwnerToken(token, lockedMock.db);
    expect(lockedResult).not.toBeNull();
    expect(lockedResult!.collection.isUnlocked).toBe(false);
    expect("ownerTokenHash" in lockedResult!.collection).toBe(false);
    expect(lockedResult!.gifts).toHaveLength(1);
    expect("wishText" in lockedResult!.gifts[0]!).toBe(false);

    const lockedSelects = lockedMock.calls.filter((c) => c.kind === "select");
    expect(lockedSelects.map((c) => tableNameOf(c.table))).toEqual([
      "collections",
      "gifts",
    ]);
    expect(Object.keys(lockedSelects[0]?.fields ?? {})).not.toContain(
      "ownerTokenHash",
    );
    expect(
      lockedMock.calls.some((c) => (c.sql ?? "").includes("owner_token_hash")),
    ).toBe(false);

    // Unlocked collection: reads gift_wishes and attaches wishText
    const unlockedMock = createMockDb({
      executeHandler: (sqlText) =>
        sqlText.includes("verify_owner_token")
          ? { rows: [{ id: collectionId }] }
          : { rows: [] },
      selectResults: [
        [
          {
            id: collectionId,
            publicSlug: slug,
            title: "Unlocked Box",
            acceptingGifts: true,
            unlockAt: new Date("2026-12-31T18:30:00.000Z"),
            terrainSeed: 7,
            maxGifts: 250,
            giftCount: 1,
            isUnlocked: true,
          },
        ],
        [
          {
            id: giftId,
            colorKey: "pine",
            senderName: "Sam",
            posX: 0,
            posZ: 0,
            rotationY: 0,
            placementSeed: 9,
            version: 1,
            openedAt: null,
          },
        ],
        [{ giftId, wishText: "Happy New Year!" }],
      ],
    });

    const unlockedResult = await getCollectionByOwnerToken(
      token,
      unlockedMock.db,
    );
    expect(unlockedResult).not.toBeNull();
    expect(unlockedResult!.collection.isUnlocked).toBe(true);
    expect(unlockedResult!.gifts[0]).toMatchObject({
      id: giftId,
      wishText: "Happy New Year!",
    });
    expect(
      unlockedMock.calls
        .filter((c) => c.kind === "select")
        .map((c) => tableNameOf(c.table)),
    ).toEqual(["collections", "gifts", "gift_wishes"]);
  });

  it("updateCollectionSettings executes inside withCollectionContext and omits ownerTokenHash", async () => {
    const { CollectionNotFoundError, updateCollectionSettings } =
      await importQueriesWithDummyEnv();
    const collectionId = "77777777-7777-4777-8777-777777777777";
    const slug = generatePublicSlug();

    const mock = createMockDb({
      updateResults: [
        [
          {
            id: collectionId,
            publicSlug: slug,
            title: "Renamed",
            acceptingGifts: false,
            unlockAt: new Date("2026-12-31T18:30:00.000Z"),
            terrainSeed: 1,
            maxGifts: 100,
            giftCount: 2,
            archivedAt: null,
          },
        ],
      ],
    });

    const updated = await updateCollectionSettings(
      { collectionId, title: "Renamed", acceptingGifts: false },
      mock.db,
    );
    expect(updated.title).toBe("Renamed");
    expect(updated.acceptingGifts).toBe(false);
    expect(mock.calls[0]?.kind).toBe("transaction_start");
    expect(mock.calls[1]?.sql).toContain("set_config('app.collection_id'");
    expect(mock.calls[1]?.params).toEqual([collectionId]);
    const updateCall = mock.calls.find((c) => c.kind === "update");
    expect(tableNameOf(updateCall?.table)).toBe("collections");
    expect(Object.keys(updateCall?.returningFields ?? {})).not.toContain(
      "ownerTokenHash",
    );

    const missingMock = createMockDb({ updateResults: [[]] });
    await expect(
      updateCollectionSettings({ collectionId, title: "Missing" }, missingMock.db),
    ).rejects.toBeInstanceOf(CollectionNotFoundError);
  });

  it("createGift checks idempotency before capacity/closed and uses plain gift_wishes INSERT without RETURNING", async () => {
    const {
      CollectionClosedError,
      CollectionFullError,
      createGift,
      DuplicateIdempotencyKeyError,
    } = await importQueriesWithDummyEnv();

    const collectionId = "88888888-8888-4888-8888-888888888888";
    const giftId = "99999999-9999-4999-8999-999999999999";
    const baseInput = {
      collectionId,
      idempotencyKey: "idem-key-1234567890",
      colorKey: "crimson" as const,
      senderName: "Alex",
      posX: 1,
      posZ: 2,
      rotationY: 0,
      placementSeed: 123,
      wishText: "Best wishes!",
    };

    // 1. Duplicate idempotency key takes priority over closed AND full collection
    const dupMock = createMockDb({
      selectResults: [
        [
          {
            id: collectionId,
            acceptingGifts: false,
            giftCount: 10,
            maxGifts: 10,
            archivedAt: null,
          },
        ],
        [{ id: giftId }],
      ],
    });
    await expect(createGift(baseInput, dupMock.db)).rejects.toBeInstanceOf(
      DuplicateIdempotencyKeyError,
    );
    expect(dupMock.calls[1]?.sql).toContain("set_config('app.collection_id'");
    expect(
      dupMock.calls.find(
        (c) => c.kind === "select" && tableNameOf(c.table) === "collections",
      )?.forMode,
    ).toBe("update");

    // 2. Full collection with fresh idempotency key throws CollectionFullError
    const fullMock = createMockDb({
      selectResults: [
        [
          {
            id: collectionId,
            acceptingGifts: true,
            giftCount: 10,
            maxGifts: 10,
            archivedAt: null,
          },
        ],
        [],
      ],
    });
    await expect(createGift(baseInput, fullMock.db)).rejects.toBeInstanceOf(
      CollectionFullError,
    );

    // 3. Closed collection with fresh idempotency key throws CollectionClosedError
    const closedMock = createMockDb({
      selectResults: [
        [
          {
            id: collectionId,
            acceptingGifts: false,
            giftCount: 2,
            maxGifts: 10,
            archivedAt: null,
          },
        ],
        [],
      ],
    });
    await expect(createGift(baseInput, closedMock.db)).rejects.toBeInstanceOf(
      CollectionClosedError,
    );

    // 4. Happy path inserts gift with onConflictDoNothing and inserts gift_wishes WITHOUT .returning()
    const okMock = createMockDb({
      selectResults: [
        [
          {
            id: collectionId,
            acceptingGifts: true,
            giftCount: 2,
            maxGifts: 10,
            archivedAt: null,
          },
        ],
        [],
      ],
      insertResults: [
        [
          {
            id: giftId,
            collectionId,
            colorKey: "crimson",
            posX: 1,
            posZ: 2,
            rotationY: 0,
            placementSeed: 123,
            version: 1,
          },
        ],
      ],
    });
    const createdGift = await createGift(baseInput, okMock.db);
    expect(createdGift.id).toBe(giftId);

    const giftInsert = okMock.calls.find(
      (c) => c.kind === "insert" && tableNameOf(c.table) === "gifts",
    );
    expect(giftInsert?.onConflict).toBe(true);
    expect(giftInsert?.returning).toBe(true);

    const wishInsert = okMock.calls.find(
      (c) => c.kind === "insert" && tableNameOf(c.table) === "gift_wishes",
    );
    expect(wishInsert).toBeDefined();
    expect(wishInsert?.returning).toBe(false);
    expect(wishInsert?.values).toEqual({
      giftId,
      collectionId,
      wishText: "Best wishes!",
    });
  });
});
