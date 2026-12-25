# Database Security (`0002_collections_rls_and_token_security.sql`)

Migration `0002_collections_rls_and_token_security.sql` closes the two remaining tenant- and credential-isolation gaps on `public.collections` on top of `0000_init.sql` and `0001_rls_and_grants.sql`.

## Role Split (Neon)

| Role | Flags | Purpose |
| --- | --- | --- |
| `neondb_owner` | `rolsuper = false`, `rolbypassrls = true`, `rolcreatedb = true`, `rolcreaterole = true` | Schema owner and migration runner; owns the `SECURITY DEFINER` functions below so they can look up and rotate credentials under `FORCE ROW LEVEL SECURITY`. |
| `app_runtime` | `rolsuper = false`, `rolbypassrls = false`, `rolcreatedb = false`, `rolcreaterole = false` | Least-privilege application role; cannot create schema objects, cannot bypass RLS, and cannot read or directly mutate `owner_token_hash`. |

`0002` revokes and re-grants privileges on `public.collections` only. Existing `public.gifts` and `public.gift_wishes` grants and `FORCE ROW LEVEL SECURITY` policies from `0001_rls_and_grants.sql` remain unchanged.

## Gap A — Protecting `owner_token_hash` (Column-Level Grants)

All table-level and column-level privileges on `public.collections` are revoked from `PUBLIC` and `app_runtime`, then replaced with explicit column-level grants:

| Privilege | Granted Columns on `public.collections` | Explicitly Omitted |
| --- | --- | --- |
| `SELECT` | `id`, `public_slug`, `title`, `accepting_gifts`, `unlock_at`, `terrain_seed`, `max_gifts`, `gift_count`, `created_at`, `updated_at`, `archived_at` | `owner_token_hash` |
| `INSERT` | `id`, `public_slug`, `owner_token_hash`, `title`, `accepting_gifts`, `terrain_seed`, `max_gifts`, `gift_count`, `created_at`, `updated_at`, `archived_at` | `unlock_at` (stays locked to the DB default) |
| `UPDATE` | `title`, `accepting_gifts`, `gift_count`, `updated_at`, `archived_at` | `id`, `public_slug`, `owner_token_hash`, `unlock_at`, `terrain_seed`, `max_gifts`, `created_at` |

Consequences for runtime queries:
- `SELECT *` or `RETURNING *` on `public.collections` fails with a permission error; always project allowed columns explicitly.
- `ON CONFLICT (owner_token_hash) DO UPDATE` cannot be used to probe hashes because `app_runtime` lacks `SELECT` on `owner_token_hash`.
- `gift_wishes_select_policy` continues to work unchanged because `app_runtime` retains `SELECT` on `collections(id, unlock_at)` and `app.collection_id` matches `c.id`.

## Gap B — Tenant Isolation on `public.collections` (`FORCE RLS`)

Both `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` are applied to `public.collections`, scoped to the transaction-local setting `app.collection_id`:

- `collections_select_policy` (`FOR SELECT`): `USING (id = NULLIF(current_setting('app.collection_id', true), '')::uuid)`
- `collections_insert_policy` (`FOR INSERT`): `WITH CHECK (id = NULLIF(current_setting('app.collection_id', true), '')::uuid)`
- `collections_update_policy` (`FOR UPDATE`): `USING` and `WITH CHECK` on `id = NULLIF(current_setting('app.collection_id', true), '')::uuid`

When `app.collection_id` is unset or empty, `NULLIF(..., '')::uuid` evaluates to `NULL` and queries fail closed with zero rows. When creating a collection, application code must generate the UUIDv4 `id`, call `set_config('app.collection_id', id, true)` in the same transaction, and pass `id` explicitly in the `INSERT`.

## `SECURITY DEFINER` Functions

All four functions are owned by `neondb_owner`, declare `SET search_path = pg_catalog, public`, contain no dynamic SQL, use schema-qualified references (`public.collections`), and have `ALL` revoked from `PUBLIC` and `app_runtime` followed by `GRANT EXECUTE ... TO app_runtime`.

| Signature | Volatility | Validation & Behavior |
| --- | --- | --- |
| `public.verify_owner_token(p_token_hash bytea) RETURNS uuid` | `STABLE` | Returns `NULL` if hash is `NULL` or `octet_length <> 32`. Returns matching active (`archived_at IS NULL`) collection `id`, never `owner_token_hash`. |
| `public.rotate_owner_token(p_collection_id uuid, p_current_hash bytea, p_new_hash bytea) RETURNS boolean` | `VOLATILE` | Returns `false` if any arg is `NULL`, either hash is not 32 bytes, `p_new_hash = p_current_hash`, or `app.collection_id` is distinct from `p_collection_id`. Atomically updates `owner_token_hash` and `updated_at = NOW()` when `id`, `owner_token_hash`, and `archived_at IS NULL` match; returns `FOUND`. |
| `public.get_public_collection_by_slug(p_public_slug text) RETURNS TABLE (title text, unlock_at timestamptz, server_now timestamptz, is_unlocked boolean, gift_count integer, max_gifts integer, accepting_gifts boolean)` | `STABLE` | Returns empty set if slug is `NULL` or fails `^[A-Za-z0-9_-]{22}$`. Returns strictly the 7 public metadata fields for an active collection with `server_now = NOW()` and `is_unlocked = (unlock_at <= NOW())`. Never exposes `id`, `public_slug`, `owner_token_hash`, `terrain_seed`, coordinates, or wishes. |
| `public.resolve_collection_id_by_slug(p_public_slug text) RETURNS uuid` | `STABLE` | Returns `NULL` if slug is `NULL` or fails `^[A-Za-z0-9_-]{22}$`. Returns active collection `id` solely for setting transaction-local `app.collection_id` inside trusted server submission handlers. |
