CREATE TABLE "collections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"public_slug" text NOT NULL,
	"owner_token_hash" "bytea" NOT NULL,
	"title" text NOT NULL,
	"accepting_gifts" boolean DEFAULT true NOT NULL,
	"unlock_at" timestamp with time zone DEFAULT '2026-12-31T18:30:00.000Z'::timestamptz NOT NULL,
	"terrain_seed" integer NOT NULL,
	"max_gifts" integer DEFAULT 250 NOT NULL,
	"gift_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "collections_public_slug_unique" UNIQUE("public_slug"),
	CONSTRAINT "collections_owner_token_hash_unique" UNIQUE("owner_token_hash"),
	CONSTRAINT "collections_public_slug_check" CHECK ("collections"."public_slug" ~ '^[A-Za-z0-9_-]{22}$'),
	CONSTRAINT "collections_owner_token_hash_check" CHECK (octet_length("collections"."owner_token_hash") = 32),
	CONSTRAINT "collections_title_check" CHECK (char_length("collections"."title") BETWEEN 1 AND 240),
	CONSTRAINT "collections_max_gifts_check" CHECK ("collections"."max_gifts" BETWEEN 1 AND 500),
	CONSTRAINT "collections_gift_count_check" CHECK ("collections"."gift_count" >= 0 AND "collections"."gift_count" <= "collections"."max_gifts")
);
--> statement-breakpoint
CREATE TABLE "gift_wishes" (
	"gift_id" uuid PRIMARY KEY NOT NULL,
	"collection_id" uuid NOT NULL,
	"wish_text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gift_wishes_wish_text_check" CHECK (char_length("gift_wishes"."wish_text") BETWEEN 1 AND 8000)
);
--> statement-breakpoint
CREATE TABLE "gifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"collection_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"color_key" text NOT NULL,
	"sender_name" text NOT NULL,
	"pos_x" real NOT NULL,
	"pos_z" real NOT NULL,
	"rotation_y" real DEFAULT 0 NOT NULL,
	"placement_seed" integer NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"opened_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gifts_collection_id_idempotency_key_unique" UNIQUE("collection_id","idempotency_key"),
	CONSTRAINT "gifts_id_collection_id_unique" UNIQUE("id","collection_id"),
	CONSTRAINT "gifts_idempotency_key_check" CHECK (char_length("gifts"."idempotency_key") BETWEEN 16 AND 128),
	CONSTRAINT "gifts_color_key_check" CHECK ("gifts"."color_key" IN ('crimson','pine','midnight','ivory','plum','slate')),
	CONSTRAINT "gifts_sender_name_check" CHECK (char_length("gifts"."sender_name") BETWEEN 1 AND 240),
	CONSTRAINT "gifts_pos_x_check" CHECK ("gifts"."pos_x" BETWEEN -15.5 AND 15.5),
	CONSTRAINT "gifts_pos_z_check" CHECK ("gifts"."pos_z" BETWEEN -15.5 AND 15.5),
	CONSTRAINT "gifts_rotation_y_check" CHECK ("gifts"."rotation_y" BETWEEN -3.141593 AND 3.141593),
	CONSTRAINT "gifts_version_check" CHECK ("gifts"."version" >= 1),
	CONSTRAINT "gifts_radial_bounds_check" CHECK (("gifts"."pos_x"::double precision * "gifts"."pos_x"::double precision + "gifts"."pos_z"::double precision * "gifts"."pos_z"::double precision) <= 240.25)
);
--> statement-breakpoint
ALTER TABLE "gift_wishes" ADD CONSTRAINT "gift_wishes_gift_id_collection_id_gifts_fk" FOREIGN KEY ("gift_id","collection_id") REFERENCES "public"."gifts"("id","collection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gifts" ADD CONSTRAINT "gifts_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gifts_collection_created_id_idx" ON "gifts" USING btree ("collection_id","created_at","id");