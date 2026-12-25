import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgTable,
  real,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export const bytea = customType<{
  data: Buffer;
  driverData: Buffer | Uint8Array | string;
}>({
  dataType() {
    return "bytea";
  },
  fromDriver(value): Buffer {
    if (Buffer.isBuffer(value)) return value;
    if (typeof value === "string") {
      if (value.startsWith("\\x") || value.startsWith("\\X")) {
        return Buffer.from(value.slice(2), "hex");
      }
      return Buffer.from(value, "hex");
    }
    return Buffer.from(value);
  },
  toDriver(value: Buffer): Buffer {
    return value;
  },
});

export const collections = pgTable(
  "collections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    publicSlug: text("public_slug").notNull().unique(),
    ownerTokenHash: bytea("owner_token_hash").notNull().unique(),
    title: text("title").notNull(),
    acceptingGifts: boolean("accepting_gifts").notNull().default(true),
    unlockAt: timestamp("unlock_at", { withTimezone: true })
      .notNull()
      .default(sql`'2026-12-31T18:30:00.000Z'::timestamptz`),
    terrainSeed: integer("terrain_seed").notNull(),
    maxGifts: integer("max_gifts").notNull().default(250),
    giftCount: integer("gift_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "collections_public_slug_check",
      sql`${table.publicSlug} ~ '^[A-Za-z0-9_-]{22}$'`,
    ),
    check(
      "collections_owner_token_hash_check",
      sql`octet_length(${table.ownerTokenHash}) = 32`,
    ),
    check(
      "collections_title_check",
      sql`char_length(${table.title}) BETWEEN 1 AND 240`,
    ),
    check(
      "collections_max_gifts_check",
      sql`${table.maxGifts} BETWEEN 1 AND 500`,
    ),
    check(
      "collections_gift_count_check",
      sql`${table.giftCount} >= 0 AND ${table.giftCount} <= ${table.maxGifts}`,
    ),
  ],
);

export const gifts = pgTable(
  "gifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "restrict" }),
    idempotencyKey: text("idempotency_key").notNull(),
    colorKey: text("color_key").notNull(),
    senderName: text("sender_name").notNull(),
    posX: real("pos_x").notNull(),
    posZ: real("pos_z").notNull(),
    rotationY: real("rotation_y").notNull().default(0),
    placementSeed: integer("placement_seed").notNull(),
    version: integer("version").notNull().default(1),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "gifts_idempotency_key_check",
      sql`char_length(${table.idempotencyKey}) BETWEEN 16 AND 128`,
    ),
    check(
      "gifts_color_key_check",
      sql`${table.colorKey} IN ('crimson','pine','midnight','ivory','plum','slate')`,
    ),
    check(
      "gifts_sender_name_check",
      sql`char_length(${table.senderName}) BETWEEN 1 AND 240`,
    ),
    check(
      "gifts_pos_x_check",
      sql`${table.posX} BETWEEN -15.5 AND 15.5`,
    ),
    check(
      "gifts_pos_z_check",
      sql`${table.posZ} BETWEEN -15.5 AND 15.5`,
    ),
    check(
      "gifts_rotation_y_check",
      sql`${table.rotationY} BETWEEN -3.141593 AND 3.141593`,
    ),
    check("gifts_version_check", sql`${table.version} >= 1`),
    check(
      "gifts_radial_bounds_check",
      sql`(${table.posX}::double precision * ${table.posX}::double precision + ${table.posZ}::double precision * ${table.posZ}::double precision) <= 240.25`,
    ),
    unique("gifts_collection_id_idempotency_key_unique").on(
      table.collectionId,
      table.idempotencyKey,
    ),
    unique("gifts_id_collection_id_unique").on(table.id, table.collectionId),
    index("gifts_collection_created_id_idx").on(
      table.collectionId,
      table.createdAt.asc(),
      table.id.asc(),
    ),
  ],
);

export const giftWishes = pgTable(
  "gift_wishes",
  {
    giftId: uuid("gift_id").primaryKey(),
    collectionId: uuid("collection_id").notNull(),
    wishText: text("wish_text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "gift_wishes_wish_text_check",
      sql`char_length(${table.wishText}) BETWEEN 1 AND 8000`,
    ),
    foreignKey({
      name: "gift_wishes_gift_id_collection_id_gifts_fk",
      columns: [table.giftId, table.collectionId],
      foreignColumns: [gifts.id, gifts.collectionId],
    }).onDelete("cascade"),
  ],
);
