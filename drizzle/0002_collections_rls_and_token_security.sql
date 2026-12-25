REVOKE ALL ON TABLE public.collections FROM PUBLIC, app_runtime;
--> statement-breakpoint
GRANT SELECT (
  id,
  public_slug,
  title,
  accepting_gifts,
  unlock_at,
  terrain_seed,
  max_gifts,
  gift_count,
  created_at,
  updated_at,
  archived_at
) ON TABLE public.collections TO app_runtime;
--> statement-breakpoint
GRANT INSERT (
  id,
  public_slug,
  owner_token_hash,
  title,
  accepting_gifts,
  terrain_seed,
  max_gifts,
  gift_count,
  created_at,
  updated_at,
  archived_at
) ON TABLE public.collections TO app_runtime;
--> statement-breakpoint
GRANT UPDATE (
  title,
  accepting_gifts,
  gift_count,
  updated_at,
  archived_at
) ON TABLE public.collections TO app_runtime;
--> statement-breakpoint
ALTER TABLE public.collections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.collections FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS collections_select_policy ON public.collections;
--> statement-breakpoint
CREATE POLICY collections_select_policy ON public.collections
  FOR SELECT
  USING (id = NULLIF(current_setting('app.collection_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS collections_insert_policy ON public.collections;
--> statement-breakpoint
CREATE POLICY collections_insert_policy ON public.collections
  FOR INSERT
  WITH CHECK (id = NULLIF(current_setting('app.collection_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS collections_update_policy ON public.collections;
--> statement-breakpoint
CREATE POLICY collections_update_policy ON public.collections
  FOR UPDATE
  USING (id = NULLIF(current_setting('app.collection_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.collection_id', true), '')::uuid);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.verify_owner_token(p_token_hash bytea)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_collection_id uuid;
BEGIN
  IF p_token_hash IS NULL OR octet_length(p_token_hash) <> 32 THEN
    RETURN NULL;
  END IF;

  SELECT c.id
  INTO v_collection_id
  FROM public.collections AS c
  WHERE c.owner_token_hash = p_token_hash
    AND c.archived_at IS NULL
  LIMIT 1;

  RETURN v_collection_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.verify_owner_token(bytea) FROM PUBLIC, app_runtime;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.verify_owner_token(bytea) TO app_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.rotate_owner_token(
  p_collection_id uuid,
  p_current_hash bytea,
  p_new_hash bytea
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_collection_id IS NULL
    OR p_current_hash IS NULL
    OR p_new_hash IS NULL
    OR octet_length(p_current_hash) <> 32
    OR octet_length(p_new_hash) <> 32
    OR p_new_hash = p_current_hash
    OR NULLIF(current_setting('app.collection_id', true), '')::uuid IS DISTINCT FROM p_collection_id
  THEN
    RETURN false;
  END IF;

  UPDATE public.collections AS c
  SET owner_token_hash = p_new_hash,
      updated_at = NOW()
  WHERE c.id = p_collection_id
    AND c.owner_token_hash = p_current_hash
    AND c.archived_at IS NULL;

  RETURN FOUND;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.rotate_owner_token(uuid, bytea, bytea) FROM PUBLIC, app_runtime;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.rotate_owner_token(uuid, bytea, bytea) TO app_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.get_public_collection_by_slug(p_public_slug text)
RETURNS TABLE (
  title text,
  unlock_at timestamptz,
  server_now timestamptz,
  is_unlocked boolean,
  gift_count integer,
  max_gifts integer,
  accepting_gifts boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_public_slug IS NULL OR p_public_slug !~ '^[A-Za-z0-9_-]{22}$' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    c.title,
    c.unlock_at,
    NOW() AS server_now,
    (c.unlock_at <= NOW()) AS is_unlocked,
    c.gift_count,
    c.max_gifts,
    c.accepting_gifts
  FROM public.collections AS c
  WHERE c.public_slug = p_public_slug
    AND c.archived_at IS NULL
  LIMIT 1;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.get_public_collection_by_slug(text) FROM PUBLIC, app_runtime;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.get_public_collection_by_slug(text) TO app_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.resolve_collection_id_by_slug(p_public_slug text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_collection_id uuid;
BEGIN
  IF p_public_slug IS NULL OR p_public_slug !~ '^[A-Za-z0-9_-]{22}$' THEN
    RETURN NULL;
  END IF;

  SELECT c.id
  INTO v_collection_id
  FROM public.collections AS c
  WHERE c.public_slug = p_public_slug
    AND c.archived_at IS NULL
  LIMIT 1;

  RETURN v_collection_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.resolve_collection_id_by_slug(text) FROM PUBLIC, app_runtime;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.resolve_collection_id_by_slug(text) TO app_runtime;
