GRANT USAGE ON SCHEMA public TO app_runtime;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM app_runtime;
--> statement-breakpoint
REVOKE ALL ON TABLE collections, gifts, gift_wishes FROM PUBLIC, app_runtime;
--> statement-breakpoint
GRANT SELECT ON TABLE collections TO app_runtime;
--> statement-breakpoint
GRANT INSERT (id, public_slug, owner_token_hash, title, accepting_gifts, terrain_seed, max_gifts, gift_count, created_at, updated_at, archived_at) ON TABLE collections TO app_runtime;
--> statement-breakpoint
GRANT UPDATE (title, accepting_gifts, gift_count, owner_token_hash, updated_at, archived_at) ON TABLE collections TO app_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE gifts TO app_runtime;
--> statement-breakpoint
GRANT UPDATE (pos_x, pos_z, rotation_y, version, opened_at, updated_at) ON TABLE gifts TO app_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE gift_wishes TO app_runtime;
--> statement-breakpoint
ALTER TABLE gifts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE gifts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS gifts_select_policy ON gifts;
--> statement-breakpoint
CREATE POLICY gifts_select_policy ON gifts
  FOR SELECT
  USING (collection_id = NULLIF(current_setting('app.collection_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS gifts_insert_policy ON gifts;
--> statement-breakpoint
CREATE POLICY gifts_insert_policy ON gifts
  FOR INSERT
  WITH CHECK (collection_id = NULLIF(current_setting('app.collection_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS gifts_update_policy ON gifts;
--> statement-breakpoint
CREATE POLICY gifts_update_policy ON gifts
  FOR UPDATE
  USING (collection_id = NULLIF(current_setting('app.collection_id', true), '')::uuid)
  WITH CHECK (collection_id = NULLIF(current_setting('app.collection_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE gift_wishes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE gift_wishes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS gift_wishes_select_policy ON gift_wishes;
--> statement-breakpoint
CREATE POLICY gift_wishes_select_policy ON gift_wishes
  FOR SELECT
  USING (
    collection_id = NULLIF(current_setting('app.collection_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM collections c
      WHERE c.id = gift_wishes.collection_id
        AND c.unlock_at <= NOW()
    )
  );
--> statement-breakpoint
DROP POLICY IF EXISTS gift_wishes_insert_policy ON gift_wishes;
--> statement-breakpoint
CREATE POLICY gift_wishes_insert_policy ON gift_wishes
  FOR INSERT
  WITH CHECK (collection_id = NULLIF(current_setting('app.collection_id', true), '')::uuid);
