import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withCollectionContext } from "@/db/context";
import type { DbInstance } from "@/db/index";
import {
  CollectionFullError,
  CollectionLockedError,
  type CreatedGiftDto,
  DuplicateIdempotencyKeyError,
  createCollection,
  createGift,
  extractPgError,
  getCollectionByOwnerToken,
  getPublicCollectionBySlug,
  markGiftOpened,
  resolveCollectionIdBySlug,
  rotateOwnerToken,
  updateCollectionSettings,
  verifyOwnerToken,
} from "@/db/queries";
import * as schema from "@/db/schema";
import { collections, giftWishes, gifts } from "@/db/schema";
import { GLOBAL_UNLOCK_AT_ISO } from "@/lib/constants";
import {
  generateOwnerToken,
  generatePublicSlug,
  hashOwnerToken,
} from "@/lib/tokens";
import {
  clampToRadialBounds,
  isWithinRadialBounds,
  scatterGifts,
} from "@/lib/world/placement";
import {
  cleanupTestCollections,
  createAsyncAdminClient,
  setCollectionUnlockedForTest,
} from "./helpers/admin-db";
import { createPoolConfig } from "./helpers/test-dns";

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const PUBLIC_COLLECTION_KEYS = [
  "acceptingGifts",
  "giftCount",
  "isUnlocked",
  "maxGifts",
  "serverNow",
  "title",
  "unlockAt",
];

describe("live Neon PostgreSQL database & RLS integration", () => {
  let adminPool: Pool;
  let testAppPool: Pool;
  let testAppDb: DbInstance;

  const trackedCollectionIds: string[] = [];
  const trackedPublicSlugs: string[] = [];

  let collectionA: {
    id: string;
    publicSlug: string;
    ownerToken: string;
  };
  let collectionB: {
    id: string;
    publicSlug: string;
    ownerToken: string;
  };
  let giftA: {
    id: string;
    idempotencyKey: string;
    rotationY: number;
  };
  let giftB: {
    id: string;
    idempotencyKey: string;
  };

  beforeAll(async () => {
    const admin = await createAsyncAdminClient();
    adminPool = admin.adminPool;

    const appDatabaseUrl = process.env.APP_DATABASE_URL?.trim();
    if (!appDatabaseUrl) {
      throw new Error("APP_DATABASE_URL is required for integration tests");
    }

    const appPoolConfig = await createPoolConfig(appDatabaseUrl, 5, 10000);
    testAppPool = new Pool(appPoolConfig);
    testAppDb = drizzle({ client: testAppPool, schema });
  });

  afterAll(async () => {
    try {
      if (adminPool) {
        const remaining = await cleanupTestCollections(
          adminPool,
          trackedCollectionIds,
          trackedPublicSlugs,
        );
        expect(remaining.remainingGifts).toBe(0);
        expect(remaining.remainingWishes).toBe(0);
        expect(remaining.remainingCollections).toBe(0);
      }
    } finally {
      await Promise.allSettled([
        testAppPool ? testAppPool.end() : Promise.resolve(),
        adminPool ? adminPool.end() : Promise.resolve(),
      ]);
    }
  });

  it("1. connects to live PostgreSQL as app_runtime over active TLS", async () => {
    const res = await testAppDb.execute(sql`SELECT current_user, version()`);
    const row = res.rows[0] as
      | { current_user?: string; version?: string }
      | undefined;

    expect(row?.current_user).toBe("app_runtime");
    expect(row?.version).toContain("PostgreSQL");

    const client = await testAppPool.connect();
    try {
      const tlsClient = client as unknown as {
        connection?: {
          stream?: {
            encrypted?: boolean;
            authorized?: boolean;
            getProtocol?: () => string | null;
          };
        };
      };
      expect(tlsClient.connection?.stream?.encrypted).toBe(true);
      expect(tlsClient.connection?.stream?.authorized).toBe(true);
      expect(tlsClient.connection?.stream?.getProtocol?.()).toBe("TLSv1.3");

      const clientRes = await client.query<{ current_user: string }>(
        `SELECT current_user`,
      );
      expect(clientRes.rows[0]?.current_user).toBe("app_runtime");
    } finally {
      client.release();
    }

    // Neon terminates TLS at its proxy so pg_stat_ssl reports the internal
    // proxy->compute hop; verify strict TLSv1.3 directly on the client TLSSocket.
    const adminClient = await adminPool.connect();
    try {
      const adminTlsClient = adminClient as unknown as {
        connection?: {
          stream?: {
            encrypted?: boolean;
            authorized?: boolean;
            getProtocol?: () => string | null;
          };
        };
      };
      expect(adminTlsClient.connection?.stream?.encrypted).toBe(true);
      expect(adminTlsClient.connection?.stream?.authorized).toBe(true);
      expect(adminTlsClient.connection?.stream?.getProtocol?.()).toBe("TLSv1.3");
    } finally {
      adminClient.release();
    }
  });

  it("2. verifies executed migrations, schema tables, RLS policies, and SECURITY DEFINER functions", async () => {
    const migrationsRes = await adminPool.query<{
      id: number;
      hash: string;
      created_at: string;
    }>(
      `SELECT id, hash, created_at::text AS created_at
       FROM drizzle.__drizzle_migrations
       ORDER BY id ASC`,
    );
    expect(migrationsRes.rows.length).toBeGreaterThanOrEqual(3);

    const tablesRes = await adminPool.query<{ tablename: string }>(
      `SELECT tablename
       FROM pg_tables
       WHERE schemaname = 'public'
         AND tablename IN ('collections', 'gifts', 'gift_wishes')
       ORDER BY tablename`,
    );
    expect(tablesRes.rows.map((r) => r.tablename)).toEqual([
      "collections",
      "gift_wishes",
      "gifts",
    ]);

    const policiesRes = await adminPool.query<{
      tablename: string;
      policyname: string;
    }>(
      `SELECT tablename, policyname
       FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename IN ('collections', 'gifts', 'gift_wishes')
       ORDER BY tablename, policyname`,
    );
    expect(policiesRes.rows).toEqual([
      { tablename: "collections", policyname: "collections_insert_policy" },
      { tablename: "collections", policyname: "collections_select_policy" },
      { tablename: "collections", policyname: "collections_update_policy" },
      { tablename: "gift_wishes", policyname: "gift_wishes_insert_policy" },
      { tablename: "gift_wishes", policyname: "gift_wishes_select_policy" },
      { tablename: "gifts", policyname: "gifts_insert_policy" },
      { tablename: "gifts", policyname: "gifts_select_policy" },
      { tablename: "gifts", policyname: "gifts_update_policy" },
    ]);

    const procsRes = await adminPool.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      owner_is_super: boolean;
      public_execute_revoked: boolean;
      runtime_can_execute: boolean;
    }>(
      `SELECT
         p.proname,
         p.prosecdef,
         p.proconfig,
         r.rolsuper AS owner_is_super,
         (
           p.proacl IS NOT NULL
           AND NOT EXISTS (
             SELECT 1
             FROM aclexplode(p.proacl) AS acl
             WHERE acl.grantee = 0
               AND acl.privilege_type = 'EXECUTE'
           )
         ) AS public_execute_revoked,
         has_function_privilege('app_runtime', p.oid, 'EXECUTE') AS runtime_can_execute
       FROM pg_proc p
       JOIN pg_roles r ON r.oid = p.proowner
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname = ANY($1::text[])
       ORDER BY p.proname`,
      [
        [
          "get_public_collection_by_slug",
          "resolve_collection_id_by_slug",
          "rotate_owner_token",
          "verify_owner_token",
        ],
      ],
    );
    expect(procsRes.rows).toHaveLength(4);
    expect(procsRes.rows.map((r) => r.proname)).toEqual([
      "get_public_collection_by_slug",
      "resolve_collection_id_by_slug",
      "rotate_owner_token",
      "verify_owner_token",
    ]);
    for (const proc of procsRes.rows) {
      expect(proc.prosecdef).toBe(true);
      expect(proc.proconfig).toContain("search_path=pg_catalog, public");
      expect(proc.owner_is_super).toBe(false);
      expect(proc.public_execute_revoked).toBe(true);
      expect(proc.runtime_can_execute).toBe(true);
    }
  });

  it("3. verifies UUIDv4 defaults, CHECK constraints, foreign key actions, and indexes", async () => {
    const checkConstraintsRes = await adminPool.query<{
      relname: string;
      conname: string;
    }>(
      `SELECT c.relname, con.conname
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       WHERE con.connamespace = 'public'::regnamespace
         AND con.contype = 'c'
         AND c.relname IN ('collections', 'gifts', 'gift_wishes')
       ORDER BY c.relname, con.conname`,
    );
    expect(checkConstraintsRes.rows).toEqual([
      { relname: "collections", conname: "collections_gift_count_check" },
      { relname: "collections", conname: "collections_max_gifts_check" },
      { relname: "collections", conname: "collections_owner_token_hash_check" },
      { relname: "collections", conname: "collections_public_slug_check" },
      { relname: "collections", conname: "collections_title_check" },
      { relname: "gift_wishes", conname: "gift_wishes_wish_text_check" },
      { relname: "gifts", conname: "gifts_color_key_check" },
      { relname: "gifts", conname: "gifts_idempotency_key_check" },
      { relname: "gifts", conname: "gifts_pos_x_check" },
      { relname: "gifts", conname: "gifts_pos_z_check" },
      { relname: "gifts", conname: "gifts_radial_bounds_check" },
      { relname: "gifts", conname: "gifts_rotation_y_check" },
      { relname: "gifts", conname: "gifts_sender_name_check" },
      { relname: "gifts", conname: "gifts_version_check" },
    ]);

    const fkRes = await adminPool.query<{
      relname: string;
      conname: string;
      confdeltype: string;
    }>(
      `SELECT c.relname, con.conname, con.confdeltype::text AS confdeltype
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       WHERE con.connamespace = 'public'::regnamespace
         AND con.contype = 'f'
         AND c.relname IN ('gifts', 'gift_wishes')
       ORDER BY c.relname, con.conname`,
    );
    expect(fkRes.rows).toEqual([
      {
        relname: "gift_wishes",
        conname: "gift_wishes_gift_id_collection_id_gifts_fk",
        confdeltype: "c",
      },
      {
        relname: "gifts",
        conname: "gifts_collection_id_collections_id_fk",
        confdeltype: "r",
      },
    ]);

    const indexRes = await adminPool.query<{ indexname: string }>(
      `SELECT indexname
       FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename = 'gifts'
         AND indexname = 'gifts_collection_created_id_idx'`,
    );
    expect(indexRes.rows).toEqual([
      { indexname: "gifts_collection_created_id_idx" },
    ]);

    const uuidRes = await adminPool.query<{ id: string }>(
      `SELECT gen_random_uuid()::text AS id`,
    );
    expect(uuidRes.rows[0]?.id).toMatch(UUID_V4_REGEX);

    // FK ON DELETE RESTRICT & ON DELETE CASCADE probes on adminPool
    const fkFixture = await createCollection(
      {
        title: "FK & Constraint Fixture",
        maxGifts: 5,
      },
      testAppDb,
    );
    trackedCollectionIds.push(fkFixture.collection.id);
    trackedPublicSlugs.push(fkFixture.collection.publicSlug);
    expect(fkFixture.collection.id).toMatch(UUID_V4_REGEX);

    const fkGift = await createGift(
      {
        collectionId: fkFixture.collection.id,
        idempotencyKey: "fk-probe-idempotency-key-01",
        colorKey: "pine",
        senderName: "FK Probe",
        posX: 1,
        posZ: 1,
        rotationY: 0,
        placementSeed: 11,
        wishText: "FK cascade wish",
      },
      testAppDb,
    );
    expect(fkGift.id).toMatch(UUID_V4_REGEX);

    let restrictErr: unknown;
    try {
      await adminPool.query(`DELETE FROM collections WHERE id = $1::uuid`, [
        fkFixture.collection.id,
      ]);
    } catch (err) {
      restrictErr = err;
    }
    // PostgreSQL 18 raises 23001 (restrict_violation) for ON DELETE RESTRICT.
    expect(extractPgError(restrictErr)).toEqual({
      code: "23001",
      constraint: "gifts_collection_id_collections_id_fk",
    });

    await adminPool.query(`DELETE FROM gifts WHERE id = $1::uuid`, [fkGift.id]);
    const cascadedWishes = await adminPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM gift_wishes WHERE gift_id = $1::uuid`,
      [fkGift.id],
    );
    expect(Number(cascadedWishes.rows[0]?.count ?? "-1")).toBe(0);

    // Runtime CHECK probes on collections inside matching withCollectionContext (FORCE RLS)
    const badSlug = generatePublicSlug();
    trackedPublicSlugs.push(badSlug);
    const validHash = hashOwnerToken(`check-probe-${badSlug}-0123456789abcdef`);

    const collectionCheckCases: Array<() => Promise<unknown>> = [
      () => {
        const probeId = randomUUID();
        return withCollectionContext(
          probeId,
          async (tx) =>
            tx.execute(
              sql`INSERT INTO collections (id, public_slug, owner_token_hash, title, terrain_seed, max_gifts)
                  VALUES (${probeId}::uuid, 'bad-slug', ${validHash}::bytea, 'Valid Title', 1, 10)`,
            ),
          testAppDb,
        );
      },
      () => {
        const probeId = randomUUID();
        return withCollectionContext(
          probeId,
          async (tx) =>
            tx.execute(
              sql`INSERT INTO collections (id, public_slug, owner_token_hash, title, terrain_seed, max_gifts)
                  VALUES (${probeId}::uuid, ${badSlug}, ${Buffer.from("short-hash")}::bytea, 'Valid Title', 1, 10)`,
            ),
          testAppDb,
        );
      },
      () => {
        const probeId = randomUUID();
        return withCollectionContext(
          probeId,
          async (tx) =>
            tx.execute(
              sql`INSERT INTO collections (id, public_slug, owner_token_hash, title, terrain_seed, max_gifts)
                  VALUES (${probeId}::uuid, ${badSlug}, ${validHash}::bytea, '', 1, 10)`,
            ),
          testAppDb,
        );
      },
      () => {
        const probeId = randomUUID();
        return withCollectionContext(
          probeId,
          async (tx) =>
            tx.execute(
              sql`INSERT INTO collections (id, public_slug, owner_token_hash, title, terrain_seed, max_gifts)
                  VALUES (${probeId}::uuid, ${badSlug}, ${validHash}::bytea, 'Valid Title', 1, 501)`,
            ),
          testAppDb,
        );
      },
    ];

    for (const runProbe of collectionCheckCases) {
      let err: unknown;
      try {
        await runProbe();
      } catch (e) {
        err = e;
      }
      expect(extractPgError(err)?.code).toBe("23514");
    }

    // Runtime CHECK probes on gifts & gift_wishes inside withCollectionContext
    const giftCheckCases: Array<() => Promise<unknown>> = [
      () =>
        withCollectionContext(
          fkFixture.collection.id,
          async (tx) =>
            tx.insert(gifts).values({
              collectionId: fkFixture.collection.id,
              idempotencyKey: "check-probe-color-0001",
              colorKey: "neon",
              senderName: "Sender",
              posX: 0,
              posZ: 0,
              rotationY: 0,
              placementSeed: 1,
            }),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          fkFixture.collection.id,
          async (tx) =>
            tx.insert(gifts).values({
              collectionId: fkFixture.collection.id,
              idempotencyKey: "check-probe-rot-00001",
              colorKey: "crimson",
              senderName: "Sender",
              posX: 0,
              posZ: 0,
              rotationY: 4.0,
              placementSeed: 1,
            }),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          fkFixture.collection.id,
          async (tx) =>
            tx.insert(gifts).values({
              collectionId: fkFixture.collection.id,
              idempotencyKey: "short",
              colorKey: "crimson",
              senderName: "Sender",
              posX: 0,
              posZ: 0,
              rotationY: 0,
              placementSeed: 1,
            }),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          fkFixture.collection.id,
          async (tx) =>
            tx.insert(gifts).values({
              collectionId: fkFixture.collection.id,
              idempotencyKey: "check-probe-sender-001",
              colorKey: "crimson",
              senderName: "",
              posX: 0,
              posZ: 0,
              rotationY: 0,
              placementSeed: 1,
            }),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          fkFixture.collection.id,
          async (tx) =>
            tx.insert(gifts).values({
              collectionId: fkFixture.collection.id,
              idempotencyKey: "check-probe-ver-00001",
              colorKey: "crimson",
              senderName: "Sender",
              posX: 0,
              posZ: 0,
              rotationY: 0,
              placementSeed: 1,
              version: 0,
            }),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          fkFixture.collection.id,
          async (tx) => {
            const [tempGift] = await tx
              .insert(gifts)
              .values({
                collectionId: fkFixture.collection.id,
                idempotencyKey: "check-probe-wish-0001",
                colorKey: "ivory",
                senderName: "Sender",
                posX: 0,
                posZ: 0,
                rotationY: 0,
                placementSeed: 1,
              })
              .returning({ id: gifts.id });
            if (!tempGift) {
              throw new Error("Expected tempGift row");
            }
            await tx.insert(giftWishes).values({
              giftId: tempGift.id,
              collectionId: fkFixture.collection.id,
              wishText: "",
            });
          },
          testAppDb,
        ),
    ];

    for (const runProbe of giftCheckCases) {
      let err: unknown;
      try {
        await runProbe();
      } catch (e) {
        err = e;
      }
      expect(extractPgError(err)?.code).toBe("23514");
    }
  });

  it("4. creates a collection with global unlock_at and returns strictly 7-key public DTO", async () => {
    const created = await createCollection(
      {
        title: "New Year Wishes 2027",
        maxGifts: 50,
      },
      testAppDb,
    );
    trackedCollectionIds.push(created.collection.id);
    trackedPublicSlugs.push(created.collection.publicSlug);

    collectionA = {
      id: created.collection.id,
      publicSlug: created.collection.publicSlug,
      ownerToken: created.ownerToken,
    };

    expect(created.collection.id).toMatch(UUID_V4_REGEX);
    expect(created.collection.publicSlug).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(created.ownerToken.length).toBeGreaterThanOrEqual(32);
    expect(created.collection.unlockAt).toBe(GLOBAL_UNLOCK_AT_ISO);
    expect(created.collection.giftCount).toBe(0);
    expect(created.collection.maxGifts).toBe(50);
    expect(created.collection.acceptingGifts).toBe(true);

    const hashLenRes = await adminPool.query<{ len: number }>(
      `SELECT octet_length(owner_token_hash) AS len
       FROM collections
       WHERE id = $1::uuid`,
      [created.collection.id],
    );
    expect(hashLenRes.rows[0]?.len).toBe(32);

    const pub = await getPublicCollectionBySlug(
      created.collection.publicSlug,
      testAppDb,
    );
    expect(pub).not.toBeNull();
    expect(Object.keys(pub as object).sort()).toEqual(PUBLIC_COLLECTION_KEYS);
    expect(pub?.title).toBe("New Year Wishes 2027");
    expect(pub?.unlockAt).toBe(GLOBAL_UNLOCK_AT_ISO);
    expect(pub?.isUnlocked).toBe(false);
    expect(pub?.giftCount).toBe(0);
    expect(pub?.maxGifts).toBe(50);
    expect(pub?.acceptingGifts).toBe(true);
    expect(new Date(pub!.serverNow).toISOString()).toBe(pub?.serverNow);
    expect(Date.parse(pub!.serverNow)).toBeLessThan(Date.parse(pub!.unlockAt));
    expect("id" in (pub as object)).toBe(false);
    expect("publicSlug" in (pub as object)).toBe(false);
    expect("terrainSeed" in (pub as object)).toBe(false);
    expect("gifts" in (pub as object)).toBe(false);
    expect("ownerTokenHash" in (pub as object)).toBe(false);
    expect("posX" in (pub as object)).toBe(false);
    expect("posZ" in (pub as object)).toBe(false);
    expect("senderName" in (pub as object)).toBe(false);
    expect("wishText" in (pub as object)).toBe(false);
  });

  it("5. inserts a gift row and returns a privacy-preserving created gift DTO", async () => {
    const idempotencyKey = "test-idempotency-key-0001";
    const inserted = await createGift(
      {
        collectionId: collectionA.id,
        idempotencyKey,
        colorKey: "crimson",
        senderName: "Alice",
        posX: 3.5,
        posZ: -4.25,
        rotationY: 0.75,
        placementSeed: 42,
        wishText: "Wishing you a joyful New Year!",
      },
      testAppDb,
    );

    giftA = {
      id: inserted.id,
      idempotencyKey,
      rotationY: inserted.rotationY,
    };

    expect(inserted.id).toMatch(UUID_V4_REGEX);
    expect(inserted.collectionId).toBe(collectionA.id);
    expect(inserted.colorKey).toBe("crimson");
    expect(inserted.version).toBe(1);
    expect("wishText" in inserted).toBe(false);
    expect("createdAt" in inserted).toBe(false);

    const persistedGiftRes = await adminPool.query<{
      id: string;
      collection_id: string;
      sender_name: string;
    }>(
      `SELECT id, collection_id, sender_name FROM gifts WHERE id = $1::uuid`,
      [inserted.id],
    );
    expect(persistedGiftRes.rows[0]).toEqual({
      id: inserted.id,
      collection_id: collectionA.id,
      sender_name: "Alice",
    });

    const pubAfter = await getPublicCollectionBySlug(
      collectionA.publicSlug,
      testAppDb,
    );
    expect(pubAfter?.giftCount).toBe(1);
  });

  it("6. persists plain gift_wishes pre-unlock and rejects INSERT ... RETURNING on gift_wishes", async () => {
    const adminWishRes = await adminPool.query<{
      gift_id: string;
      collection_id: string;
      wish_text: string;
    }>(
      `SELECT gift_id, collection_id, wish_text
       FROM gift_wishes
       WHERE gift_id = $1::uuid`,
      [giftA.id],
    );
    expect(adminWishRes.rows[0]).toEqual({
      gift_id: giftA.id,
      collection_id: collectionA.id,
      wish_text: "Wishing you a joyful New Year!",
    });

    // Pre-unlock INSERT ... RETURNING on gift_wishes must fail with 42501 because SELECT RLS policy is false
    let returningErr: unknown;
    try {
      await withCollectionContext(
        collectionA.id,
        async (tx) => {
          const [tempGift] = await tx
            .insert(gifts)
            .values({
              collectionId: collectionA.id,
              idempotencyKey: "temp-returning-probe-key",
              colorKey: "pine",
              senderName: "Probe",
              posX: 1,
              posZ: 1,
              rotationY: 0,
              placementSeed: 7,
            })
            .returning({ id: gifts.id });

          if (!tempGift) {
            throw new Error("Expected temporary gift insert to return id");
          }

          await tx
            .update(collections)
            .set({ giftCount: sql`${collections.giftCount} + 1` })
            .where(eq(collections.id, collectionA.id));

          await tx.execute(
            sql`INSERT INTO gift_wishes (gift_id, collection_id, wish_text)
                VALUES (${tempGift.id}::uuid, ${collectionA.id}::uuid, 'probe')
                RETURNING gift_id`,
          );
        },
        testAppDb,
      );
    } catch (err) {
      returningErr = err;
    }
    expect(extractPgError(returningErr)?.code).toBe("42501");

    const pubAfterRollback = await getPublicCollectionBySlug(
      collectionA.publicSlug,
      testAppDb,
    );
    expect(pubAfterRollback?.giftCount).toBe(1);
  });

  it("7. enforces per-collection (collection_id, idempotency_key) uniqueness", async () => {
    await expect(
      createGift(
        {
          collectionId: collectionA.id,
          idempotencyKey: giftA.idempotencyKey,
          colorKey: "ivory",
          senderName: "Alice Duplicate",
          posX: 2,
          posZ: 2,
          rotationY: 0,
          placementSeed: 99,
          wishText: "Duplicate submission should roll back",
        },
        testAppDb,
      ),
    ).rejects.toBeInstanceOf(DuplicateIdempotencyKeyError);

    const pubA = await getPublicCollectionBySlug(
      collectionA.publicSlug,
      testAppDb,
    );
    expect(pubA?.giftCount).toBe(1);

    // Same idempotency_key in a second collection must succeed
    const createdB = await createCollection(
      { title: "Collection B" },
      testAppDb,
    );
    trackedCollectionIds.push(createdB.collection.id);
    trackedPublicSlugs.push(createdB.collection.publicSlug);
    collectionB = {
      id: createdB.collection.id,
      publicSlug: createdB.collection.publicSlug,
      ownerToken: createdB.ownerToken,
    };

    const insertedB = await createGift(
      {
        collectionId: collectionB.id,
        idempotencyKey: giftA.idempotencyKey,
        colorKey: "plum",
        senderName: "Bob in B",
        posX: -1.5,
        posZ: 2.5,
        rotationY: 0.25,
        placementSeed: 108,
        wishText: "Same idempotency key in collection B is valid",
      },
      testAppDb,
    );

    giftB = {
      id: insertedB.id,
      idempotencyKey: giftA.idempotencyKey,
    };

    expect(insertedB.collectionId).toBe(collectionB.id);
    const pubB = await getPublicCollectionBySlug(
      collectionB.publicSlug,
      testAppDb,
    );
    expect(pubB?.giftCount).toBe(1);
  });

  it("8. enforces max_gifts limit, idempotent retry at capacity, and SQL gift_count CHECK", async () => {
    const capped = await createCollection(
      {
        title: "Max Gifts Capped Fixture",
        maxGifts: 2,
      },
      testAppDb,
    );
    trackedCollectionIds.push(capped.collection.id);
    trackedPublicSlugs.push(capped.collection.publicSlug);

    await createGift(
      {
        collectionId: capped.collection.id,
        idempotencyKey: "capped-gift-key-00001",
        colorKey: "crimson",
        senderName: "One",
        posX: 1,
        posZ: 1,
        rotationY: 0,
        placementSeed: 1,
        wishText: "First",
      },
      testAppDb,
    );

    const secondIdemKey = "capped-gift-key-00002";
    await createGift(
      {
        collectionId: capped.collection.id,
        idempotencyKey: secondIdemKey,
        colorKey: "pine",
        senderName: "Two",
        posX: -1,
        posZ: -1,
        rotationY: 0,
        placementSeed: 2,
        wishText: "Second",
      },
      testAppDb,
    );

    await expect(
      createGift(
        {
          collectionId: capped.collection.id,
          idempotencyKey: "capped-gift-key-00003",
          colorKey: "slate",
          senderName: "Three",
          posX: 2,
          posZ: -2,
          rotationY: 0,
          placementSeed: 3,
          wishText: "Third should fail capacity",
        },
        testAppDb,
      ),
    ).rejects.toBeInstanceOf(CollectionFullError);

    // Idempotent retry of #2 when gift_count === max_gifts must throw DuplicateIdempotencyKeyError (R4)
    await expect(
      createGift(
        {
          collectionId: capped.collection.id,
          idempotencyKey: secondIdemKey,
          colorKey: "pine",
          senderName: "Two Retry",
          posX: -1,
          posZ: -1,
          rotationY: 0,
          placementSeed: 2,
          wishText: "Second retry",
        },
        testAppDb,
      ),
    ).rejects.toBeInstanceOf(DuplicateIdempotencyKeyError);

    // SQL CHECK collections_gift_count_check must reject gift_count > max_gifts and gift_count < 0
    let overCheckErr: unknown;
    try {
      await withCollectionContext(
        capped.collection.id,
        async (tx) =>
          tx.execute(
            sql`UPDATE collections SET gift_count = max_gifts + 1 WHERE id = ${capped.collection.id}::uuid`,
          ),
        testAppDb,
      );
    } catch (err) {
      overCheckErr = err;
    }
    expect(extractPgError(overCheckErr)?.code).toBe("23514");

    let underCheckErr: unknown;
    try {
      await withCollectionContext(
        capped.collection.id,
        async (tx) =>
          tx.execute(
            sql`UPDATE collections SET gift_count = -1 WHERE id = ${capped.collection.id}::uuid`,
          ),
        testAppDb,
      );
    } catch (err) {
      underCheckErr = err;
    }
    expect(extractPgError(underCheckErr)?.code).toBe("23514");

    const pubCapped = await getPublicCollectionBySlug(
      capped.collection.publicSlug,
      testAppDb,
    );
    expect(pubCapped?.giftCount).toBe(2);
  });

  it("9. serializes concurrent gift submissions with FOR UPDATE so gift_count never exceeds max_gifts", async () => {
    const concurrentCol = await createCollection(
      {
        title: "Concurrent Capacity Fixture",
        maxGifts: 3,
      },
      testAppDb,
    );
    trackedCollectionIds.push(concurrentCol.collection.id);
    trackedPublicSlugs.push(concurrentCol.collection.publicSlug);

    const attempts = Array.from({ length: 8 }, (_, idx) => ({
      collectionId: concurrentCol.collection.id,
      idempotencyKey: `concurrent-gift-key-000${idx}`,
      colorKey: "midnight" as const,
      senderName: `Concurrent Sender ${idx}`,
      posX: (idx - 3.5) * 0.8,
      posZ: 1.5,
      rotationY: 0.1 * idx,
      placementSeed: 200 + idx,
      wishText: `Concurrent wish #${idx}`,
    }));

    const results = await Promise.all(
      attempts.map((a) =>
        createGift(a, testAppDb).then(
          (gift) => ({ ok: true as const, gift }),
          (err: unknown) => ({ ok: false as const, err }),
        ),
      ),
    );

    const succeeded = results.filter(
      (r): r is { ok: true; gift: CreatedGiftDto } => r.ok,
    );
    const failed = results.filter(
      (r): r is { ok: false; err: unknown } => !r.ok,
    );

    expect(succeeded).toHaveLength(3);
    expect(failed).toHaveLength(5);
    for (const failure of failed) {
      expect(failure.err).toBeInstanceOf(CollectionFullError);
    }

    const pub = await getPublicCollectionBySlug(
      concurrentCol.collection.publicSlug,
      testAppDb,
    );
    expect(pub?.giftCount).toBe(3);

    const countRes = await adminPool.query<{
      gift_count: number;
      gifts_rows: string;
      wishes_rows: string;
    }>(
      `SELECT
         c.gift_count,
         (SELECT COUNT(*)::text FROM gifts g WHERE g.collection_id = c.id) AS gifts_rows,
         (SELECT COUNT(*)::text FROM gift_wishes w WHERE w.collection_id = c.id) AS wishes_rows
       FROM collections c
       WHERE c.id = $1::uuid`,
      [concurrentCol.collection.id],
    );
    expect(countRes.rows[0]?.gift_count).toBe(3);
    expect(Number(countRes.rows[0]?.gifts_rows)).toBe(3);
    expect(Number(countRes.rows[0]?.wishes_rows)).toBe(3);
  });

  it("10. enforces radial boundary DB CHECK constraints on INSERT/UPDATE in parity with world math", async () => {
    const radialCol = await createCollection(
      {
        title: "Radial Boundary DB Check Fixture",
        maxGifts: 30,
      },
      testAppDb,
    );
    trackedCollectionIds.push(radialCol.collection.id);
    trackedPublicSlugs.push(radialCol.collection.publicSlug);

    // Seed one gift for UPDATE boundary checks
    const targetGift = await createGift(
      {
        collectionId: radialCol.collection.id,
        idempotencyKey: "radial-update-target-001",
        colorKey: "ivory",
        senderName: "Target",
        posX: 0,
        posZ: 0,
        rotationY: 0,
        placementSeed: 501,
        wishText: "Radial update target",
      },
      testAppDb,
    );

    const scattered = scatterGifts({
      terrainSeed: radialCol.collection.terrainSeed,
      count: 4,
    });
    const clamped = clampToRadialBounds(20, 20);

    const validCoords: Array<{ label: string; x: number; z: number }> = [
      { label: "origin", x: 0, z: 0 },
      { label: "pos-x-edge", x: 15.5, z: 0 },
      { label: "neg-z-edge", x: 0, z: -15.5 },
      { label: "diagonal-edge", x: 10.96, z: 10.96 },
      { label: "clamped", x: clamped.posX, z: clamped.posZ },
      ...scattered.map((g, i) => ({
        label: `scatter-${i}`,
        x: g.posX,
        z: g.posZ,
      })),
    ];

    for (let i = 0; i < validCoords.length; i += 1) {
      const point = validCoords[i];
      if (!point) continue;
      expect(isWithinRadialBounds(point.x, point.z)).toBe(true);

      await withCollectionContext(
        radialCol.collection.id,
        async (tx) => {
          await tx.insert(gifts).values({
            collectionId: radialCol.collection.id,
            idempotencyKey: `radial-valid-${i}-${point.label}`,
            colorKey: "crimson",
            senderName: "ValidBoundary",
            posX: point.x,
            posZ: point.z,
            rotationY: 0,
            placementSeed: 600 + i,
          });
        },
        testAppDb,
      );

      await withCollectionContext(
        radialCol.collection.id,
        async (tx) => {
          await tx
            .update(gifts)
            .set({ posX: point.x, posZ: point.z })
            .where(eq(gifts.id, targetGift.id));
        },
        testAppDb,
      );
    }

    const float32OverflowZ = Math.sqrt(240.25 - 25);
    const invalidNumericCoords: Array<{ label: string; x: number; z: number }> =
      [
        { label: "11-11", x: 11, z: 11 },
        { label: "axis-pos-x", x: 15.51, z: 0 },
        { label: "axis-neg-z", x: 0, z: -15.51 },
        { label: "f32-rounding-overflow", x: 5, z: float32OverflowZ },
      ];

    for (let i = 0; i < invalidNumericCoords.length; i += 1) {
      const point = invalidNumericCoords[i];
      if (!point) continue;
      expect(isWithinRadialBounds(point.x, point.z)).toBe(false);

      let insertErr: unknown;
      try {
        await withCollectionContext(
          radialCol.collection.id,
          async (tx) => {
            await tx.insert(gifts).values({
              collectionId: radialCol.collection.id,
              idempotencyKey: `radial-invalid-${i}-${point.label}`,
              colorKey: "plum",
              senderName: "InvalidBoundary",
              posX: point.x,
              posZ: point.z,
              rotationY: 0,
              placementSeed: 700 + i,
            });
          },
          testAppDb,
        );
      } catch (err) {
        insertErr = err;
      }
      expect(extractPgError(insertErr)?.code).toBe("23514");

      let updateErr: unknown;
      try {
        await withCollectionContext(
          radialCol.collection.id,
          async (tx) => {
            await tx
              .update(gifts)
              .set({ posX: point.x, posZ: point.z })
              .where(eq(gifts.id, targetGift.id));
          },
          testAppDb,
        );
      } catch (err) {
        updateErr = err;
      }
      expect(extractPgError(updateErr)?.code).toBe("23514");
    }

    // Non-finite REAL literals ('NaN', 'Infinity', '-Infinity') must match world-math false and fail CHECK 23514
    const nonFiniteLiterals: Array<{
      label: string;
      jsVal: number;
      pgLiteral: string;
    }> = [
      { label: "nan", jsVal: Number.NaN, pgLiteral: "'NaN'::real" },
      { label: "pos-inf", jsVal: Number.POSITIVE_INFINITY, pgLiteral: "'Infinity'::real" },
      { label: "neg-inf", jsVal: Number.NEGATIVE_INFINITY, pgLiteral: "'-Infinity'::real" },
    ];

    for (let i = 0; i < nonFiniteLiterals.length; i += 1) {
      const nf = nonFiniteLiterals[i];
      if (!nf) continue;
      expect(isWithinRadialBounds(nf.jsVal, 0)).toBe(false);
      expect(isWithinRadialBounds(0, nf.jsVal)).toBe(false);

      let insertErr: unknown;
      try {
        await withCollectionContext(
          radialCol.collection.id,
          async (tx) => {
            await tx.execute(
              sql`INSERT INTO gifts (collection_id, idempotency_key, color_key, sender_name, pos_x, pos_z, rotation_y, placement_seed)
                  VALUES (${radialCol.collection.id}::uuid, ${`radial-nonfinite-${i}-${nf.label}`}, 'slate', 'NonFinite', ${sql.raw(nf.pgLiteral)}, 0, 0, ${800 + i})`,
            );
          },
          testAppDb,
        );
      } catch (err) {
        insertErr = err;
      }
      expect(extractPgError(insertErr)?.code).toBe("23514");

      let updateErr: unknown;
      try {
        await withCollectionContext(
          radialCol.collection.id,
          async (tx) => {
            await tx.execute(
              sql`UPDATE gifts SET pos_x = ${sql.raw(nf.pgLiteral)}, pos_z = 0 WHERE id = ${targetGift.id}::uuid`,
            );
          },
          testAppDb,
        );
      } catch (err) {
        updateErr = err;
      }
      expect(extractPgError(updateErr)?.code).toBe("23514");
    }

    // Float32 magnitude overflow (1e39::real) rejects with 22003 (numeric_value_out_of_range), distinct from 23514
    let f32OverflowInsertErr: unknown;
    try {
      await withCollectionContext(
        radialCol.collection.id,
        async (tx) => {
          await tx.execute(
            sql`INSERT INTO gifts (collection_id, idempotency_key, color_key, sender_name, pos_x, pos_z, rotation_y, placement_seed)
                VALUES (${radialCol.collection.id}::uuid, 'radial-f32-overflow-1e39', 'slate', 'Overflow', '1e39'::real, 0, 0, 900)`,
          );
        },
        testAppDb,
      );
    } catch (err) {
      f32OverflowInsertErr = err;
    }
    expect(extractPgError(f32OverflowInsertErr)?.code).toBe("22003");
  });

  it("11. enforces FORCE ROW LEVEL SECURITY under app_runtime when app.collection_id is unset", async () => {
    const rlsRes = await adminPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relnamespace = 'public'::regnamespace
         AND relname IN ('gifts', 'gift_wishes')
       ORDER BY relname`,
    );
    expect(rlsRes.rows).toEqual([
      {
        relname: "gift_wishes",
        relrowsecurity: true,
        relforcerowsecurity: true,
      },
      {
        relname: "gifts",
        relrowsecurity: true,
        relforcerowsecurity: true,
      },
    ]);

    const giftsRes = await testAppPool.query<{ id: string }>(
      `SELECT id FROM gifts`,
    );
    expect(giftsRes.rows).toEqual([]);

    const wishesRes = await testAppPool.query<{ gift_id: string }>(
      `SELECT gift_id FROM gift_wishes`,
    );
    expect(wishesRes.rows).toEqual([]);

    const updateRes = await testAppPool.query(
      `UPDATE gifts SET rotation_y = 0.1 WHERE id = $1::uuid`,
      [giftA.id],
    );
    expect(updateRes.rowCount).toBe(0);

    let insertGiftErr: unknown;
    try {
      await testAppPool.query(
        `INSERT INTO gifts (collection_id, idempotency_key, color_key, sender_name, pos_x, pos_z, rotation_y, placement_seed)
         VALUES ($1::uuid, $2, 'slate', 'NoContext', 0, 0, 0, 1)`,
        [collectionA.id, "no-rls-context-probe-1"],
      );
    } catch (err) {
      insertGiftErr = err;
    }
    expect(extractPgError(insertGiftErr)?.code).toBe("42501");

    let insertWishErr: unknown;
    try {
      await testAppPool.query(
        `INSERT INTO gift_wishes (gift_id, collection_id, wish_text)
         VALUES ($1::uuid, $2::uuid, 'no-rls-context-wish')`,
        [giftA.id, collectionA.id],
      );
    } catch (err) {
      insertWishErr = err;
    }
    expect(extractPgError(insertWishErr)?.code).toBe("42501");
  });

  it("12. enforces least-privilege app_runtime role flags, table grants, DDL denial, and column restrictions", async () => {
    const roleRes = await adminPool.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolcanlogin: boolean;
    }>(
      `SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolcanlogin
       FROM pg_roles
       WHERE rolname = 'app_runtime'`,
    );
    expect(roleRes.rows[0]).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolcanlogin: true,
    });

    const tablePrivRes = await adminPool.query<{
      table_name: string;
      privilege_type: string;
    }>(
      `SELECT table_name, privilege_type
       FROM information_schema.table_privileges
       WHERE grantee = 'app_runtime'
         AND table_schema = 'public'
         AND table_name IN ('collections', 'gifts', 'gift_wishes')`,
    );
    const disallowedPrivs = tablePrivRes.rows.filter(
      (r) =>
        r.privilege_type === "DELETE" ||
        r.privilege_type === "TRUNCATE" ||
        (r.table_name === "gift_wishes" && r.privilege_type === "UPDATE"),
    );
    expect(disallowedPrivs).toEqual([]);

    const deniedStatements: Array<() => Promise<unknown>> = [
      () =>
        withCollectionContext(
          collectionA.id,
          async (tx) =>
            tx.execute(
              sql`DELETE FROM collections WHERE id = ${collectionA.id}::uuid`,
            ),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          collectionA.id,
          async (tx) =>
            tx.execute(sql`DELETE FROM gifts WHERE id = ${giftA.id}::uuid`),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          collectionA.id,
          async (tx) =>
            tx.execute(
              sql`DELETE FROM gift_wishes WHERE gift_id = ${giftA.id}::uuid`,
            ),
          testAppDb,
        ),
      () => testAppPool.query(`TRUNCATE gifts`),
      () => testAppPool.query(`TRUNCATE collections`),
      () => testAppPool.query(`TRUNCATE gift_wishes`),
      () =>
        withCollectionContext(
          collectionA.id,
          async (tx) =>
            tx.execute(
              sql`UPDATE gift_wishes SET wish_text = 'tampered' WHERE gift_id = ${giftA.id}::uuid`,
            ),
          testAppDb,
        ),
      () =>
        testAppPool.query(
          `CREATE TABLE public.unauthorized_runtime_probe (id int)`,
        ),
      () =>
        withCollectionContext(
          collectionA.id,
          async (tx) =>
            tx.execute(
              sql`UPDATE collections SET max_gifts = 500 WHERE id = ${collectionA.id}::uuid`,
            ),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          collectionA.id,
          async (tx) =>
            tx.execute(
              sql`UPDATE collections SET terrain_seed = 999 WHERE id = ${collectionA.id}::uuid`,
            ),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          collectionA.id,
          async (tx) =>
            tx.execute(
              sql`UPDATE gifts SET collection_id = ${collectionB.id}::uuid WHERE id = ${giftA.id}::uuid`,
            ),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          collectionA.id,
          async (tx) =>
            tx.execute(
              sql`UPDATE gifts SET idempotency_key = 'tampered-idem-key-001' WHERE id = ${giftA.id}::uuid`,
            ),
          testAppDb,
        ),
    ];

    for (const runDenied of deniedStatements) {
      let err: unknown;
      try {
        await runDenied();
      } catch (e) {
        err = e;
      }
      expect(extractPgError(err)?.code).toBe("42501");
    }
  });

  it("13. denies cross-collection reads on gifts and gift_wishes both pre-unlock and post-unlock", async () => {
    // Pre-unlock cross-collection read while scoped to Collection B
    await withCollectionContext(
      collectionB.id,
      async (tx) => {
        const crossGifts = await tx
          .select({ id: gifts.id })
          .from(gifts)
          .where(eq(gifts.collectionId, collectionA.id));
        expect(crossGifts).toEqual([]);

        const crossWishes = await tx
          .select({ giftId: giftWishes.giftId })
          .from(giftWishes)
          .where(eq(giftWishes.collectionId, collectionA.id));
        expect(crossWishes).toEqual([]);
      },
      testAppDb,
    );

    // Post-unlock cross-collection read against a separate unlocked collection
    const unlockedOther = await createCollection(
      {
        title: "Cross-Tenant Unlocked Target",
      },
      testAppDb,
    );
    trackedCollectionIds.push(unlockedOther.collection.id);
    trackedPublicSlugs.push(unlockedOther.collection.publicSlug);

    await createGift(
      {
        collectionId: unlockedOther.collection.id,
        idempotencyKey: "cross-read-unlocked-001",
        colorKey: "pine",
        senderName: "Target Sender",
        posX: 2,
        posZ: 2,
        rotationY: 0,
        placementSeed: 321,
        wishText: "Private unlocked wish",
      },
      testAppDb,
    );
    await setCollectionUnlockedForTest(adminPool, unlockedOther.collection.id);

    await withCollectionContext(
      collectionB.id,
      async (tx) => {
        const crossUnlockedGifts = await tx
          .select({ id: gifts.id })
          .from(gifts)
          .where(eq(gifts.collectionId, unlockedOther.collection.id));
        expect(crossUnlockedGifts).toEqual([]);

        const crossUnlockedWishes = await tx
          .select({ giftId: giftWishes.giftId, wishText: giftWishes.wishText })
          .from(giftWishes)
          .where(eq(giftWishes.collectionId, unlockedOther.collection.id));
        expect(crossUnlockedWishes).toEqual([]);
      },
      testAppDb,
    );
  });

  it("14. denies cross-collection writes across UPDATE and INSERT on gifts and gift_wishes", async () => {
    await withCollectionContext(
      collectionB.id,
      async (tx) => {
        const updatedRows = await tx
          .update(gifts)
          .set({ rotationY: 2.5 })
          .where(eq(gifts.id, giftA.id))
          .returning({ id: gifts.id });
        expect(updatedRows).toEqual([]);
      },
      testAppDb,
    );

    // Verify giftA was untouched
    await withCollectionContext(
      collectionA.id,
      async (tx) => {
        const [row] = await tx
          .select({ rotationY: gifts.rotationY })
          .from(gifts)
          .where(eq(gifts.id, giftA.id));
        expect(row?.rotationY).toBeCloseTo(giftA.rotationY, 5);
      },
      testAppDb,
    );

    // INSERT into gifts referencing Collection A while scoped to Collection B -> 42501
    let crossGiftInsertErr: unknown;
    try {
      await withCollectionContext(
        collectionB.id,
        async (tx) => {
          await tx.insert(gifts).values({
            collectionId: collectionA.id,
            idempotencyKey: "cross-tenant-insert-probe",
            colorKey: "plum",
            senderName: "Mallory",
            posX: 0,
            posZ: 0,
            rotationY: 0,
            placementSeed: 1,
          });
        },
        testAppDb,
      );
    } catch (err) {
      crossGiftInsertErr = err;
    }
    expect(extractPgError(crossGiftInsertErr)?.code).toBe("42501");

    // INSERT into gift_wishes referencing Collection A while scoped to Collection B -> 42501
    let crossWishInsertErr: unknown;
    try {
      await withCollectionContext(
        collectionB.id,
        async (tx) => {
          await tx.insert(giftWishes).values({
            giftId: giftA.id,
            collectionId: collectionA.id,
            wishText: "Cross-tenant wish probe",
          });
        },
        testAppDb,
      );
    } catch (err) {
      crossWishInsertErr = err;
    }
    expect(extractPgError(crossWishInsertErr)?.code).toBe("42501");
  });

  it("15. isolates transaction-local app.collection_id on a max: 1 pool across commits and rollbacks", async () => {
    const appDatabaseUrl = process.env.APP_DATABASE_URL?.trim();
    if (!appDatabaseUrl) {
      throw new Error("APP_DATABASE_URL is required");
    }

    const singleConnConfig = await createPoolConfig(appDatabaseUrl, 1, 10000);
    const singleConnPool = new Pool(singleConnConfig);
    const singleConnDb = drizzle({ client: singleConnPool, schema });

    try {
      // 1. Scoped transaction for Collection A on the sole physical connection
      const giftsA = await withCollectionContext(
        collectionA.id,
        async (tx) => tx.select({ id: gifts.id }).from(gifts),
        singleConnDb,
      );
      expect(giftsA).toHaveLength(1);
      expect(giftsA[0]?.id).toBe(giftA.id);

      // 2. Immediately check un-scoped query on the SAME physical connection
      const afterCommitSetting = await singleConnPool.query<{ cid: string | null }>(
        `SELECT NULLIF(current_setting('app.collection_id', true), '') AS cid`,
      );
      expect(afterCommitSetting.rows[0]?.cid).toBeNull();

      const afterCommitGifts = await singleConnPool.query<{ id: string }>(
        `SELECT id FROM gifts`,
      );
      expect(afterCommitGifts.rows).toEqual([]);

      // 3. Scoped transaction for Collection B sees ONLY Collection B's seeded giftB
      const giftsB = await withCollectionContext(
        collectionB.id,
        async (tx) => tx.select({ id: gifts.id }).from(gifts),
        singleConnDb,
      );
      expect(giftsB).toHaveLength(1);
      expect(giftsB[0]?.id).toBe(giftB.id);

      // 4. Trigger rollback on error inside Collection A context, then verify no leak
      await expect(
        withCollectionContext(
          collectionA.id,
          async () => {
            throw new Error("intentional rollback check");
          },
          singleConnDb,
        ),
      ).rejects.toThrow("intentional rollback check");

      const afterRollbackSetting = await singleConnPool.query<{ cid: string | null }>(
        `SELECT NULLIF(current_setting('app.collection_id', true), '') AS cid`,
      );
      expect(afterRollbackSetting.rows[0]?.cid).toBeNull();

      const afterRollbackGifts = await singleConnPool.query<{ id: string }>(
        `SELECT id FROM gifts`,
      );
      expect(afterRollbackGifts.rows).toEqual([]);
    } finally {
      await singleConnPool.end();
    }
  });

  it("16. blocks wish_text and created_at pre-unlock in both DAL and direct app_runtime queries", async () => {
    const ownerView = await getCollectionByOwnerToken(
      collectionA.ownerToken,
      testAppDb,
    );
    expect(ownerView).not.toBeNull();
    expect(ownerView?.collection.isUnlocked).toBe(false);
    expect(ownerView?.gifts).toHaveLength(1);

    const firstGift = ownerView?.gifts[0];
    expect(firstGift).toBeDefined();
    expect(firstGift?.id).toBe(giftA.id);
    expect(firstGift?.senderName).toBe("Alice");
    expect("wishText" in (firstGift as object)).toBe(false);
    expect("createdAt" in (firstGift as object)).toBe(false);

    // Direct SELECT on gift_wishes inside valid collection context still returns 0 rows pre-unlock
    const directWishes = await withCollectionContext(
      collectionA.id,
      async (tx) => {
        return tx
          .select({ giftId: giftWishes.giftId, wishText: giftWishes.wishText })
          .from(giftWishes)
          .where(eq(giftWishes.collectionId, collectionA.id));
      },
      testAppDb,
    );
    expect(directWishes).toEqual([]);

    await expect(
      markGiftOpened(collectionA.id, giftA.id, testAppDb),
    ).rejects.toBeInstanceOf(CollectionLockedError);
  });

  it("17. allows authorized owner wish retrieval once unlock_at <= NOW()", async () => {
    const createdUnlocked = await createCollection(
      {
        title: "Unlocked Time-Boundary Fixture",
      },
      testAppDb,
    );
    trackedCollectionIds.push(createdUnlocked.collection.id);
    trackedPublicSlugs.push(createdUnlocked.collection.publicSlug);

    const expectedWish = "Happy 2027 from the post-unlock fixture!";
    const unlockedGift = await createGift(
      {
        collectionId: createdUnlocked.collection.id,
        idempotencyKey: "unlocked-fixture-idem-0001",
        colorKey: "midnight",
        senderName: "Bob",
        posX: -2.5,
        posZ: 4.0,
        rotationY: -1.1,
        placementSeed: 777,
        wishText: expectedWish,
      },
      testAppDb,
    );

    await setCollectionUnlockedForTest(adminPool, createdUnlocked.collection.id);

    const ownerView = await getCollectionByOwnerToken(
      createdUnlocked.ownerToken,
      testAppDb,
    );
    expect(ownerView).not.toBeNull();
    if (!ownerView || !ownerView.collection.isUnlocked) {
      throw new Error("Expected unlocked collection view");
    }
    expect(ownerView.collection.isUnlocked).toBe(true);
    expect(ownerView.gifts).toHaveLength(1);

    const retrievedGift = ownerView.gifts[0];
    expect(retrievedGift).toBeDefined();
    if (!retrievedGift || !("wishText" in retrievedGift)) {
      throw new Error("Expected unlocked gift DTO with wishText property");
    }
    expect(retrievedGift.id).toBe(unlockedGift.id);
    expect(retrievedGift.senderName).toBe("Bob");
    expect(retrievedGift.wishText).toBe(expectedWish);
    expect("createdAt" in retrievedGift).toBe(false);

    const opened = await markGiftOpened(
      createdUnlocked.collection.id,
      unlockedGift.id,
      testAppDb,
    );
    expect(opened.id).toBe(unlockedGift.id);
    expect(opened.openedAt).toBeInstanceOf(Date);
  });

  it("18. enforces immutable unlock_at on both INSERT and UPDATE for app_runtime", async () => {
    const unlockColPrivRes = await adminPool.query<{ privilege_type: string }>(
      `SELECT privilege_type
       FROM information_schema.column_privileges
       WHERE grantee = 'app_runtime'
         AND table_schema = 'public'
         AND table_name = 'collections'
         AND column_name = 'unlock_at'
         AND privilege_type IN ('INSERT', 'UPDATE')`,
    );
    expect(unlockColPrivRes.rows).toEqual([]);

    const probeId = randomUUID();
    const probeSlug = generatePublicSlug();
    trackedPublicSlugs.push(probeSlug);
    const probeHash = hashOwnerToken(`probe-token-${probeSlug}-0123456789abcdef`);
    let insertErr: unknown;
    try {
      await withCollectionContext(
        probeId,
        async (tx) =>
          tx.execute(
            sql`INSERT INTO collections (id, public_slug, owner_token_hash, title, terrain_seed, unlock_at)
                VALUES (${probeId}::uuid, ${probeSlug}, ${probeHash}::bytea, 'Blocked Unlock Insert', 123, NOW())`,
          ),
        testAppDb,
      );
    } catch (err) {
      insertErr = err;
    }
    expect(extractPgError(insertErr)?.code).toBe("42501");

    const tempCol = await createCollection(
      { title: "Temp Unlock Grant Check" },
      testAppDb,
    );
    trackedCollectionIds.push(tempCol.collection.id);
    trackedPublicSlugs.push(tempCol.collection.publicSlug);

    let updateErr: unknown;
    try {
      await withCollectionContext(
        tempCol.collection.id,
        async (tx) =>
          tx.execute(
            sql`UPDATE collections SET unlock_at = NOW() WHERE id = ${tempCol.collection.id}::uuid`,
          ),
        testAppDb,
      );
    } catch (err) {
      updateErr = err;
    }
    expect(extractPgError(updateErr)?.code).toBe("42501");

    const unlockRowRes = await withCollectionContext(
      tempCol.collection.id,
      async (tx) =>
        tx.execute<{ unlock_at: Date | string }>(
          sql`SELECT unlock_at FROM collections WHERE id = ${tempCol.collection.id}::uuid`,
        ),
      testAppDb,
    );
    const unlockAtVal = unlockRowRes.rows[0]?.unlock_at;
    expect(
      unlockAtVal instanceof Date
        ? unlockAtVal.toISOString()
        : new Date(String(unlockAtVal)).toISOString(),
    ).toBe(GLOBAL_UNLOCK_AT_ISO);
  });

  it("19. enforces FORCE ROW LEVEL SECURITY on collections across unset and cross-tenant contexts", async () => {
    const rlsRes = await adminPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relnamespace = 'public'::regnamespace
         AND relname = 'collections'`,
    );
    expect(rlsRes.rows).toEqual([
      {
        relname: "collections",
        relrowsecurity: true,
        relforcerowsecurity: true,
      },
    ]);

    // Unset app.collection_id -> 0 rows on SELECT/UPDATE, 42501 on INSERT
    const unsetSelect = await testAppPool.query<{ id: string }>(
      `SELECT id FROM collections`,
    );
    expect(unsetSelect.rows).toEqual([]);

    const unsetUpdate = await testAppPool.query(
      `UPDATE collections SET title = 'Blocked Unset Update' WHERE id = $1::uuid`,
      [collectionA.id],
    );
    expect(unsetUpdate.rowCount).toBe(0);

    const probeSlugUnset = generatePublicSlug();
    trackedPublicSlugs.push(probeSlugUnset);
    const probeHash = hashOwnerToken(`rls-unset-${probeSlugUnset}-0123456789abcdef`);
    let unsetInsertErr: unknown;
    try {
      await testAppPool.query(
        `INSERT INTO collections (id, public_slug, owner_token_hash, title, terrain_seed)
         VALUES ($1::uuid, $2, $3, 'Blocked Unset Insert', 1)`,
        [randomUUID(), probeSlugUnset, probeHash],
      );
    } catch (err) {
      unsetInsertErr = err;
    }
    expect(extractPgError(unsetInsertErr)?.code).toBe("42501");

    // Cross-tenant while scoped to Collection B -> SELECT/UPDATE Collection A denied, INSERT with non-matching id -> 42501
    await withCollectionContext(
      collectionB.id,
      async (tx) => {
        const crossSelect = await tx
          .select({ id: collections.id })
          .from(collections)
          .where(eq(collections.id, collectionA.id));
        expect(crossSelect).toEqual([]);

        const crossUpdate = await tx
          .update(collections)
          .set({ title: "Blocked Cross-Tenant Update" })
          .where(eq(collections.id, collectionA.id))
          .returning({ id: collections.id });
        expect(crossUpdate).toEqual([]);
      },
      testAppDb,
    );

    const probeSlugCross = generatePublicSlug();
    trackedPublicSlugs.push(probeSlugCross);
    let crossInsertErr: unknown;
    try {
      await withCollectionContext(
        collectionB.id,
        async (tx) =>
          tx.execute(
            sql`INSERT INTO collections (id, public_slug, owner_token_hash, title, terrain_seed)
                VALUES (${randomUUID()}::uuid, ${probeSlugCross}, ${probeHash}::bytea, 'Blocked Cross Insert', 1)`,
          ),
        testAppDb,
      );
    } catch (err) {
      crossInsertErr = err;
    }
    expect(extractPgError(crossInsertErr)?.code).toBe("42501");

    const titleCheck = await adminPool.query<{ title: string }>(
      `SELECT title FROM collections WHERE id = $1::uuid`,
      [collectionA.id],
    );
    expect(titleCheck.rows[0]?.title).toBe("New Year Wishes 2027");
  });

  it("20. denies app_runtime SELECT and UPDATE access to collections.owner_token_hash", async () => {
    const hashPrivRes = await adminPool.query<{ privilege_type: string }>(
      `SELECT privilege_type
       FROM information_schema.column_privileges
       WHERE grantee = 'app_runtime'
         AND table_schema = 'public'
         AND table_name = 'collections'
         AND column_name = 'owner_token_hash'
       ORDER BY privilege_type`,
    );
    expect(hashPrivRes.rows.map((r) => r.privilege_type)).toEqual(["INSERT"]);

    const forgedHash = hashOwnerToken(`forged-hash-attempt-${generateOwnerToken()}`);

    const deniedStatements: Array<() => Promise<unknown>> = [
      () =>
        withCollectionContext(
          collectionA.id,
          async (tx) =>
            tx.execute(
              sql`SELECT owner_token_hash FROM collections WHERE id = ${collectionA.id}::uuid`,
            ),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          collectionA.id,
          async (tx) =>
            tx.execute(
              sql`SELECT * FROM collections WHERE id = ${collectionA.id}::uuid`,
            ),
          testAppDb,
        ),
      () =>
        withCollectionContext(
          collectionA.id,
          async (tx) =>
            tx.execute(
              sql`UPDATE collections SET owner_token_hash = ${forgedHash}::bytea WHERE id = ${collectionA.id}::uuid`,
            ),
          testAppDb,
        ),
    ];

    for (const runDenied of deniedStatements) {
      let err: unknown;
      try {
        await runDenied();
      } catch (e) {
        err = e;
      }
      expect(extractPgError(err)?.code).toBe("42501");
    }
  });

  it("21. validates verifyOwnerToken and rotateOwnerToken rotation, mismatch, and archival invariants", async () => {
    const rotCol = await createCollection(
      { title: "Owner Token Rotation Fixture" },
      testAppDb,
    );
    trackedCollectionIds.push(rotCol.collection.id);
    trackedPublicSlugs.push(rotCol.collection.publicSlug);

    const oldToken = rotCol.ownerToken;
    const oldHash = hashOwnerToken(oldToken);
    const wrongToken = generateOwnerToken();
    const wrongHash = hashOwnerToken(wrongToken);
    const freshHash = hashOwnerToken(generateOwnerToken());

    // verifyOwnerToken: valid returns UUID, wrong returns null, short rejected by Zod / SQL returns null
    expect(await verifyOwnerToken(oldToken, testAppDb)).toBe(
      rotCol.collection.id,
    );
    expect(await verifyOwnerToken(wrongToken, testAppDb)).toBeNull();
    await expect(verifyOwnerToken("too-short", testAppDb)).rejects.toThrow();

    const shortSqlRes = await testAppPool.query<{ id: string | null }>(
      `SELECT public.verify_owner_token($1::bytea) AS id`,
      [Buffer.from("short")],
    );
    expect(shortSqlRes.rows[0]?.id).toBeNull();

    const nullSqlRes = await testAppPool.query<{ id: string | null }>(
      `SELECT public.verify_owner_token(NULL::bytea) AS id`,
    );
    expect(nullSqlRes.rows[0]?.id).toBeNull();

    // rotate_owner_token returns false when app.collection_id is unset
    const unsetRotateRes = await testAppPool.query<{ rotated: boolean }>(
      `SELECT public.rotate_owner_token($1::uuid, $2::bytea, $3::bytea) AS rotated`,
      [rotCol.collection.id, oldHash, freshHash],
    );
    expect(unsetRotateRes.rows[0]?.rotated).toBe(false);

    // rotate_owner_token returns false when app.collection_id is mismatched
    const mismatchRotateRes = await withCollectionContext(
      collectionA.id,
      async (tx) =>
        tx.execute<{ rotated: boolean }>(
          sql`SELECT public.rotate_owner_token(${rotCol.collection.id}::uuid, ${oldHash}::bytea, ${freshHash}::bytea) AS rotated`,
        ),
      testAppDb,
    );
    expect(mismatchRotateRes.rows[0]?.rotated).toBe(false);

    // rotate_owner_token returns false for wrong current hash
    const wrongHashRotateRes = await withCollectionContext(
      rotCol.collection.id,
      async (tx) =>
        tx.execute<{ rotated: boolean }>(
          sql`SELECT public.rotate_owner_token(${rotCol.collection.id}::uuid, ${wrongHash}::bytea, ${freshHash}::bytea) AS rotated`,
        ),
      testAppDb,
    );
    expect(wrongHashRotateRes.rows[0]?.rotated).toBe(false);

    // rotate_owner_token returns false when new_hash === current_hash
    const sameHashRotateRes = await withCollectionContext(
      rotCol.collection.id,
      async (tx) =>
        tx.execute<{ rotated: boolean }>(
          sql`SELECT public.rotate_owner_token(${rotCol.collection.id}::uuid, ${oldHash}::bytea, ${oldHash}::bytea) AS rotated`,
        ),
      testAppDb,
    );
    expect(sameHashRotateRes.rows[0]?.rotated).toBe(false);

    // DAL rotateOwnerToken with wrong current token returns null
    expect(
      await rotateOwnerToken(rotCol.collection.id, wrongToken, testAppDb),
    ).toBeNull();

    // Valid rotation returns only { ownerToken }, invalidates old token, activates new token
    const rotated = await rotateOwnerToken(
      rotCol.collection.id,
      oldToken,
      testAppDb,
    );
    expect(rotated).not.toBeNull();
    expect(Object.keys(rotated as object)).toEqual(["ownerToken"]);
    const newToken = rotated!.ownerToken;
    expect(newToken).not.toBe(oldToken);

    expect(await verifyOwnerToken(oldToken, testAppDb)).toBeNull();
    expect(await getCollectionByOwnerToken(oldToken, testAppDb)).toBeNull();

    expect(await verifyOwnerToken(newToken, testAppDb)).toBe(
      rotCol.collection.id,
    );
    const reloaded = await getCollectionByOwnerToken(newToken, testAppDb);
    expect(reloaded?.collection.id).toBe(rotCol.collection.id);

    // Archive collection via updateCollectionSettings (wrapped in withCollectionContext)
    const archived = await updateCollectionSettings(
      { collectionId: rotCol.collection.id, archivedAt: new Date() },
      testAppDb,
    );
    expect(archived.archivedAt).toBeInstanceOf(Date);

    // Archived collection rejects verifyOwnerToken, getCollectionByOwnerToken, and rotate_owner_token
    expect(await verifyOwnerToken(newToken, testAppDb)).toBeNull();
    expect(await getCollectionByOwnerToken(newToken, testAppDb)).toBeNull();

    const archivedRotateRes = await withCollectionContext(
      rotCol.collection.id,
      async (tx) =>
        tx.execute<{ rotated: boolean }>(
          sql`SELECT public.rotate_owner_token(${rotCol.collection.id}::uuid, ${hashOwnerToken(newToken)}::bytea, ${freshHash}::bytea) AS rotated`,
        ),
      testAppDb,
    );
    expect(archivedRotateRes.rows[0]?.rotated).toBe(false);
  }, 60000);

  it("22. enforces privacy and archival filtering on getPublicCollectionBySlug and resolveCollectionIdBySlug", async () => {
    // Invalid slug rejected by Zod in DAL and returns empty/null in SQL functions
    await expect(
      getPublicCollectionBySlug("bad-slug", testAppDb),
    ).rejects.toThrow();
    await expect(
      resolveCollectionIdBySlug("bad-slug", testAppDb),
    ).rejects.toThrow();

    const invalidPubSql = await testAppPool.query(
      `SELECT * FROM public.get_public_collection_by_slug('bad-slug')`,
    );
    expect(invalidPubSql.rows).toEqual([]);

    const nullPubSql = await testAppPool.query(
      `SELECT * FROM public.get_public_collection_by_slug(NULL)`,
    );
    expect(nullPubSql.rows).toEqual([]);

    const invalidResolveSql = await testAppPool.query<{ id: string | null }>(
      `SELECT public.resolve_collection_id_by_slug('bad-slug') AS id`,
    );
    expect(invalidResolveSql.rows[0]?.id).toBeNull();

    const nullResolveSql = await testAppPool.query<{ id: string | null }>(
      `SELECT public.resolve_collection_id_by_slug(NULL) AS id`,
    );
    expect(nullResolveSql.rows[0]?.id).toBeNull();

    // Unknown valid-format slug -> null
    const unknownSlug = generatePublicSlug();
    expect(await getPublicCollectionBySlug(unknownSlug, testAppDb)).toBeNull();
    expect(await resolveCollectionIdBySlug(unknownSlug, testAppDb)).toBeNull();

    // Active collection -> strictly 7 keys from getPublicCollectionBySlug, UUID from resolveCollectionIdBySlug
    const activePub = await getPublicCollectionBySlug(
      collectionA.publicSlug,
      testAppDb,
    );
    expect(activePub).not.toBeNull();
    expect(Object.keys(activePub as object).sort()).toEqual(
      PUBLIC_COLLECTION_KEYS,
    );
    expect(
      await resolveCollectionIdBySlug(collectionA.publicSlug, testAppDb),
    ).toBe(collectionA.id);

    // Archived collection -> null from both functions
    const archCol = await createCollection(
      { title: "Archived Slug Visibility Fixture" },
      testAppDb,
    );
    trackedCollectionIds.push(archCol.collection.id);
    trackedPublicSlugs.push(archCol.collection.publicSlug);

    await updateCollectionSettings(
      { collectionId: archCol.collection.id, archivedAt: new Date() },
      testAppDb,
    );

    expect(
      await getPublicCollectionBySlug(archCol.collection.publicSlug, testAppDb),
    ).toBeNull();
    expect(
      await resolveCollectionIdBySlug(archCol.collection.publicSlug, testAppDb),
    ).toBeNull();

    // app_runtime without app.collection_id cannot bypass collections RLS to list slugs
    const slugListRes = await testAppPool.query<{ public_slug: string }>(
      `SELECT public_slug FROM collections`,
    );
    expect(slugListRes.rows).toEqual([]);

    const idSlugListRes = await testAppPool.query<{
      id: string;
      public_slug: string;
    }>(`SELECT id, public_slug FROM collections`);
    expect(idSlugListRes.rows).toEqual([]);
  });
});
