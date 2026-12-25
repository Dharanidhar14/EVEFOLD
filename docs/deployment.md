# EVEFOLD Production Deployment Guide

This guide covers deploying EVEFOLD as a single production application using the exact architecture implemented in the repository.

## Production Architecture

| Component | Service | Region | Role |
| --- | --- | --- | --- |
| Web app & API routes | Vercel (Hobby or higher) | Singapore (`sin1`) | Hosts Next.js 16 App Router pages (`/`, `/c/[publicSlug]`, `/manage`) and all `/api/*` route handlers |
| Database | Neon PostgreSQL | Singapore (`aws-ap-southeast-1`) | Stores `collections`, `gifts`, and `gift_wishes` with `FORCE ROW LEVEL SECURITY` and DB-enforced unlock time |
| Distributed rate limiting | Upstash Redis | Singapore (`ap-southeast-1`) | Enforces sliding-window rate limits across serverless instances |

No separate Express, Render, or external backend service is required.

> [!CAUTION]
> **Mandatory Pre-Launch Action — Rotate the Neon Owner Password**
> A `neondb_owner` database password was exposed during development. Do **not** reuse it in production. Rotate the `neondb_owner` password in the Neon Console before configuring Vercel environment variables, update `DIRECT_URL` and `DATABASE_URL` in `.env.local`, and re-run `npm run db:provision-role -- --rotate` if you also want a fresh `app_runtime` password.

---

## 1. Neon PostgreSQL Setup

1. Use the existing Neon PostgreSQL project in **Singapore (`aws-ap-southeast-1`)**.
   - Select **Postgres only**. Do not enable Neon Better Auth, Object Storage, Functions, AI Gateway, or Realtime.
2. Rotate the `neondb_owner` password in the Neon Console (**Roles** → `neondb_owner` → **Reset password**).
3. Copy the two owner connection strings (keep them private):
   - **Direct (unpooled)** → `DIRECT_URL` (used for Drizzle migrations, role provisioning, and test cleanup).
   - **Pooled** → `DATABASE_URL` (used by `scripts/provision-role.ts` and test cleanup; never used by Next.js runtime code).
4. **TLS requirement:**
   - Keep TLS enabled. `pg@8.x` treats `sslmode=require` as `verify-full`, but emits a deprecation warning for `pg@9+`. Prefer `sslmode=verify-full&channel_binding=require` when configuring new production strings (and before upgrading to `pg@9+`).
5. **Apply migrations (from a trusted machine with `.env.local`):**
   ```bash
   npm run db:migrate
   ```
   This applies:
   - `drizzle/0000_init.sql` (schema, constraints, immutable `unlock_at` default)
   - `drizzle/0001_rls_and_grants.sql` (`gifts` and `gift_wishes` `FORCE RLS` and grants)
   - `drizzle/0002_collections_rls_and_token_security.sql` (`collections` `FORCE RLS`, column-level grants protecting `owner_token_hash`, and 4 `SECURITY DEFINER` functions)
6. **Provision/verify `app_runtime`:**
   ```bash
   npm run db:provision-role
   ```
   This idempotently ensures `app_runtime` exists with `NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`, probes the connection, and writes `APP_DATABASE_URL` (pooled least-privilege connection) into `.env.local`.
   - Use `npm run db:provision-role -- --rotate` to rotate `app_runtime`'s password cleanly.
   - **Only `APP_DATABASE_URL` should be set in Vercel runtime environments.** Do not expose `DIRECT_URL` or `DATABASE_URL` to the Next.js runtime.

---

## 2. Upstash Redis Setup

1. Create an **Upstash Redis** database in **Singapore (`ap-southeast-1`)**.
2. From the Upstash Console (**REST API** section), copy:
   - `UPSTASH_REDIS_REST_URL`
   - `UPSTASH_REDIS_REST_TOKEN`
3. Why this is required on Vercel:
   - `src/lib/server/rate-limit.ts` uses an in-memory fallback only outside Vercel (`VERCEL !== "1"`).
   - On Vercel (`VERCEL === "1"`), missing or unreachable Upstash credentials cause fail-closed buckets (`createCollection`, `submitGiftIp`, `ownerSession`, `ownerRotate`) to return HTTP **`503`**.

---

## 3. Environment Variables Reference

| Variable | Required | Where Needed | Secret | Purpose |
| --- | --- | --- | --- | --- |
| `APP_DATABASE_URL` | Yes | Local runtime, Vercel Production & Preview | Yes | Pooled `app_runtime` PostgreSQL URL (`NOBYPASSRLS` + `FORCE RLS`). Runtime throws if missing and never falls back to `DATABASE_URL`/`DIRECT_URL`. |
| `UPSTASH_REDIS_REST_URL` | Yes on Vercel (optional locally) | Vercel Production & Preview | No (URL) / treat as sensitive | Upstash Redis REST endpoint for distributed rate limiting. |
| `UPSTASH_REDIS_REST_TOKEN` | Yes on Vercel (optional locally) | Vercel Production & Preview | Yes | Upstash Redis REST token (also used as HMAC key for daily-salted rate-limit identifiers). |
| `APP_ORIGIN` | Strongly recommended in Production | Vercel Production | No | Canonical origin (e.g. `https://evefold.vercel.app`) for strict Origin/CSRF checks and generated share/owner links. |
| `PG_POOL_MAX` | Optional (default `5`) | Local runtime, Vercel | No | Strict positive decimal integer `1`–`50` capping `pg.Pool` connections per serverless instance. Invalid values fall back safely to `5`. |
| `DIRECT_URL` | CLI/migrations only | Local `.env.local` / CI migration job | Yes | Unpooled `neondb_owner` PostgreSQL URL used only by `drizzle-kit`, `scripts/migrate.ts`, `scripts/provision-role.ts`, and `tests/db.integration.test.ts`. |
| `DATABASE_URL` | CLI/scripts only | Local `.env.local` / CI test cleanup | Yes | Pooled `neondb_owner` PostgreSQL URL used by `scripts/provision-role.ts` and test cleanup. Never used by Next.js runtime code. |

`NODE_ENV` and `VERCEL` are provided automatically by Vercel and should not be manually overridden.

See `.env.example` for the safe placeholder template.

---

## 4. Vercel Deployment

The repository includes `vercel.json`:

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": "nextjs",
  "regions": ["sin1"]
}
```

### Option A — Import via Vercel Dashboard (recommended)
1. Go to Vercel → **Add New → Project**.
2. Import `https://github.com/Dharanidhar14/EVEFOLD.git` (`main` branch).
3. Confirm settings:
   - **Framework Preset:** Next.js
   - **Build Command:** `npm run build` (default)
   - **Install Command:** `npm install` (default)
   - **Output Directory:** `.next` (default)
   - **Function Region:** `sin1` (Singapore, read from `vercel.json`)
4. Under **Settings → Environment Variables**, add:
   - **Production:** `APP_DATABASE_URL`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `APP_ORIGIN` (optional: `PG_POOL_MAX=5`).
   - **Preview:** Configure separate non-production Neon branch / Upstash values if you use Preview deployments. Do **not** point untrusted PR previews at production data or share `DIRECT_URL`/`DATABASE_URL` with Vercel.
5. Click **Deploy**.

### Option B — Deploy via Vercel CLI
```bash
npm i -g vercel
vercel login
vercel link
# Add env vars via Dashboard or `vercel env add <NAME> production`
vercel --prod
```

---

## 5. Post-Deployment Verification Checklist

After deployment finishes, run these checks against the production URL (`https://<your-domain>`):

1. **Health check:**
   - `GET /api/health` returns HTTP `200` with `{"ok":true,"db":"ok","serverNow":"..."}`.
2. **Homepage & collection creation:**
   - Open `/` on desktop and mobile; create a temporary test collection (`POST /api/collections` → `201`).
   - Confirm both `/c/[publicSlug]` and `/manage#<ownerToken>` links render.
3. **Public wish submission & bundle isolation:**
   - Open `/c/[publicSlug]` in a private/incognito window.
   - Verify the page renders as lightweight 2D HTML with no `<canvas>` element and no coordinates in `GET /api/c/[publicSlug]` (strictly 7 keys).
   - Submit a wish (`POST /api/c/[publicSlug]/gifts` → `201`) and confirm duplicate retry with the same idempotency key does not create a second gift.
4. **Owner auth & production cookie attributes:**
   - Open `/manage#<ownerToken>` and verify the `#...` fragment is immediately scrubbed from the URL bar.
   - Confirm the `Set-Cookie` header from `POST /api/owner/session` uses `__Host-ny_owner`, `HttpOnly`, `Secure`, `SameSite=Lax`, and `Path=/`.
5. **Gift retrieval, dragging, rotation & persistence:**
   - Verify the 3D winter diorama loads without WebGL/CSP/hydration errors.
   - Hover a gift to confirm sender name + sealed status (no wish text).
   - Rotate (`±15°`) or drag a gift (`PATCH /api/owner/gifts/[giftId]` → `200`), reload `/manage`, and verify the updated position persists from Neon.
6. **Pre-unlock protection:**
   - Click `Open` on a gift before `2026-12-31T18:30:00.000Z` and confirm `POST /api/owner/gifts/[giftId]/open` returns HTTP **`423`** with no wish text in the payload.
7. **Rate limiting:**
   - Confirm mutating endpoints return `200`/`201` (not `503` `RATE_LIMIT_UNAVAILABLE`), verifying Upstash Redis is reachable.
8. **Security headers & CSP:**
   - Verify responses include `Content-Security-Policy` (nonce-based, no `'unsafe-eval'`), `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `X-Robots-Tag: noindex, nofollow, noarchive` on `/c/*`, `/manage`, and `/api/*`.
9. **Owner settings, token rotation & cleanup:**
   - Test pausing/resuming submissions (`PATCH /api/owner/collection`).
   - Test rotating the private link (`POST /api/owner/rotate-token` → `200`) and verify the old link returns `401`.
   - Delete the temporary test collection (`DELETE /api/owner/collection` → `204`) and confirm `/api/c/[publicSlug]` returns `404`.

---

## 6. Rollback & Migration Precautions

- **Application rollback:** Use Vercel Dashboard → **Deployments** → select the last healthy deployment → **Instant Rollback**.
- **Database migrations:** Drizzle migrations in `drizzle/` are forward-only SQL scripts. Avoid destructive drops or renaming columns while an older deployment may still be serving traffic (expand/contract instead). Take a Neon branch or snapshot before applying future schema migrations to production.
- **Role/credential rotation:** If `app_runtime`'s password is rotated via `npm run db:provision-role -- --rotate`, update `APP_DATABASE_URL` in Vercel and redeploy immediately so active functions do not fail with authentication errors.
- **Pool sizing:** Keep `PG_POOL_MAX` small (default `5`) on Vercel serverless to stay well within Neon Free connection limits.
