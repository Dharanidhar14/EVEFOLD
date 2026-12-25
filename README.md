# EVEFOLD

EVEFOLD is a time-locked New Year wish-collection web application built as a single Next.js 16 App Router monolith. Someone creates a personal collection, shares a lightweight 2D submission link with friends and family, and manages incoming gifts inside a private, interactive 3D snowy winter diorama.

Wishes stay sealed at the PostgreSQL layer until the fixed global unlock timestamp: **January 1, 2027 at 12:00 AM IST** (`2026-12-31T18:30:00.000Z`).

## How It Works

EVEFOLD is split into three distinct experiences inside one application:

1. **Create a collection (`/`)**
   - Anyone can create a collection without registering an account.
   - Creation returns two separate links:
     - A public submission link (`/c/[publicSlug]`).
     - A private owner-management link (`/manage#<ownerToken>`).
2. **Submit a sealed wish (`/c/[publicSlug]`)**
   - Lightweight 2D page with no Three.js, React Three Fiber, or world-math bundle loaded.
   - Visitors pick one of six gift colors (`crimson`, `pine`, `midnight`, `ivory`, `plum`, `slate`), enter their name, and write a New Year wish.
   - Submissions are validated with Zod, protected by idempotency keys, honeypot checks, and distributed rate limiting, and never expose gift coordinates, owner credentials, or wish text.
3. **Manage and reveal gifts (`/manage`)**
   - Opening `/manage#<ownerToken>` immediately scrubs the token fragment from the URL bar and exchanges it for an `HttpOnly` cookie (`__Host-ny_owner` on HTTPS/Vercel, `ny_owner_dev` on local loopback HTTP).
   - Renders a procedural 3D winter diorama built with Three.js, React Three Fiber, Drei, and GSAP (no external `.glb` models, HDRIs, or physics engine).
   - New gifts arrive with a falling, settling animation and snow puff; previously seen gift UUIDv4 IDs are remembered locally so they stay settled on reload.
   - Owners can hover gifts to see sender names, click to open (`423 Locked` before unlock), drag gifts across the snow, rotate (`±15°`), undo recent moves, pause/resume submissions, rotate the private owner link, or delete (archive) the collection.

## Architecture & Stack

- **Framework:** Next.js 16 (`App Router`, Route Handlers, Node CSP nonce proxy in `src/proxy.ts`), React 19, TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`)
- **3D Diorama (`/manage` only):** Three.js `0.188` (WebGL2, `THREE.PCFShadowMap`), React Three Fiber v9, Drei, GSAP `3.15.1`
- **Database:** Neon PostgreSQL (Singapore, `aws-ap-southeast-1`), Drizzle ORM (`drizzle-orm/node-postgres`), `pg.Pool` with `@vercel/functions` `attachDatabasePool`
- **Rate Limiting:** Upstash Redis (`@upstash/redis`, `@upstash/ratelimit`) with bounded in-memory sliding-window fallback for local development
- **Validation:** Zod v4
- **Hosting Target:** Vercel (Singapore, `sin1`, configured in `vercel.json`)

The frontend and backend run together as one Next.js deployment on Vercel. No separate Express or Render server is used.

## Key Security & Time-Lock Properties

- **Separate `gift_wishes` table:** Wish text is stored in `public.gift_wishes`, separate from `public.gifts`, and inserted via plain `INSERT` without `RETURNING`.
- **Database-enforced unlock:** `collections.unlock_at` defaults to `'2026-12-31T18:30:00.000Z'` and cannot be inserted or updated by `app_runtime`. Reads check PostgreSQL primary `NOW()` rather than client clocks.
- **PostgreSQL `FORCE ROW LEVEL SECURITY`:** Enabled and forced on `collections`, `gifts`, and `gift_wishes`, scoped to transaction-local `set_config('app.collection_id', <uuid>, true)` inside `withCollectionContext`.
- **Least-privilege runtime role (`app_runtime`):** `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`, with column-level `GRANT`s that omit `collections.owner_token_hash` from `SELECT`/`UPDATE` and omit `collections.unlock_at` from `INSERT`/`UPDATE`.
- **Scoped `SECURITY DEFINER` functions:** `verify_owner_token`, `rotate_owner_token`, `get_public_collection_by_slug`, and `resolve_collection_id_by_slug` (owned by `neondb_owner`, fixed `search_path = pg_catalog, public`, zero dynamic SQL, `EXECUTE` granted only to `app_runtime`). See [docs/database-security.md](docs/database-security.md).
- **Strict public DTO:** `GET /api/c/[publicSlug]` returns only `title`, `unlockAt`, `serverNow`, `isUnlocked`, `giftCount`, `maxGifts`, and `acceptingGifts`.
- **Owner cookie & CSRF protection:** `POST /api/owner/session` verifies the 256-bit capability token and sets an `HttpOnly`, `SameSite=Lax` cookie (`Secure`, `Path=/`, `__Host-` prefix on HTTPS/Vercel). Mutations verify request `Origin`; `POST`/`PATCH` routes also enforce JSON `Content-Type` and a 16 KB body limit.
- **Production CSP & headers:** Per-request script nonces via `src/proxy.ts` (no `'unsafe-eval'` in production), HSTS on non-loopback production HTTPS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `X-Robots-Tag: noindex, nofollow, noarchive` on `/c/*`, `/manage`, and `/api/*`.
- **Minimal browser storage:** `localStorage` is used solely in `/manage` to store an array of already-seen opaque gift UUIDv4 identifiers for arrival animations. No owner tokens, sender names, or wishes are stored in browser storage.

## API Routes

| Route | Methods | Purpose |
| --- | --- | --- |
| `/api/health` | `GET` | Liveness and PostgreSQL connectivity check |
| `/api/collections` | `POST` | Create a new collection (returns public & owner URLs) |
| `/api/c/[publicSlug]` | `GET` | Return the strict 7-field public collection metadata DTO |
| `/api/c/[publicSlug]/gifts` | `POST` | Submit a gift and wish (idempotent, capacity-safe) |
| `/api/owner/session` | `POST`, `DELETE` | Exchange capability token for owner cookie / sign out |
| `/api/owner/collection` | `GET`, `PATCH`, `DELETE` | Read owner view, update title/submissions, archive collection |
| `/api/owner/rotate-token` | `POST` | Atomically rotate owner capability token |
| `/api/owner/gifts` | `GET` | List owner gifts (no wish text pre-unlock) |
| `/api/owner/gifts/[giftId]` | `PATCH` | Persist gift position (`posX`, `posZ`, `rotationY`) with optimistic `version` check |
| `/api/owner/gifts/[giftId]/open` | `POST` | Return `423 Locked` before unlock; reveal wish text after unlock |

## Project Structure

```text
.
├── docs/
│   ├── database-security.md   # Role split, FORCE RLS, and SECURITY DEFINER details
│   └── deployment.md          # Vercel + Neon + Upstash production deployment guide
├── drizzle/                   # SQL migrations (0000–0002) and metadata snapshots
├── scripts/
│   ├── migrate.ts             # Runs Drizzle migrations via DIRECT_URL
│   └── provision-role.ts      # Provisions/verifies app_runtime and writes APP_DATABASE_URL
├── src/
│   ├── app/                   # App Router pages (/, /c/[publicSlug], /manage) and /api/* routes
│   ├── components/
│   │   ├── manage/            # Owner UI, settings drawer, reveal modal, and procedural 3D diorama
│   │   ├── public/            # Lightweight 2D collection creation & wish submission components
│   │   └── ui/                # Shared stationery cards, loading/error states, and shell
│   ├── db/                    # pg.Pool connection, RLS context wrapper, schema, and queries
│   ├── lib/
│   │   ├── server/            # HTTP/CSRF helpers, cookies, rate limiter, sanitization, gift service
│   │   └── world/             # Pure deterministic terrain heightfield & scatter math (zero React/Three)
│   └── proxy.ts               # Per-request CSP nonce and production HSTS middleware
├── tests/                     # Unit, validation, frontend/bundle isolation, API, and live DB suites
├── .env.example               # Safe placeholder environment-variable template
├── next.config.ts             # Security headers and Next.js configuration
└── vercel.json                # Vercel framework & Singapore (sin1) region config
```

## Prerequisites

- **Node.js** 20+ (tested on Node 26)
- **npm** (`npm.cmd` / `npx.cmd` on Windows PowerShell if `npm.ps1` is blocked by execution policy)
- A **Neon PostgreSQL** project (recommended region: `aws-ap-southeast-1`)
- An **Upstash Redis** database (optional locally; required for Vercel production)

## Local Development Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```
   *(On Windows PowerShell with restricted execution policy, use `npm.cmd` and `npx.cmd`.)*

2. **Create `.env.local`:**
   Copy `.env.example` to `.env.local` and fill in your Neon URLs:
   - `DIRECT_URL` — unpooled owner connection (migrations, provisioning, test cleanup).
   - `DATABASE_URL` — pooled owner connection (used by `scripts/provision-role.ts` and test cleanup).
   - `APP_DATABASE_URL` — populated/verified automatically by `npm run db:provision-role`.

3. **Apply migrations and provision `app_runtime`:**
   ```bash
   npm run db:migrate
   npm run db:provision-role
   ```
   *(Re-running `db:provision-role` is idempotent. Pass `-- --rotate` to rotate `app_runtime`'s password.)*

4. **Start the development server:**
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000`.

## Scripts & Verification

```bash
npm run typecheck         # TypeScript strict check (tsc --noEmit)
npm run build             # Next.js production build
npm run start             # Serve the built production app
npm test                  # Run Vitest suites (requires DB connectivity for tests/db.integration.test.ts)
npm run db:generate       # Generate Drizzle SQL migrations from src/db/schema.ts
npm run db:migrate        # Apply SQL migrations using DIRECT_URL
npm run db:provision-role # Create/verify least-privilege app_runtime role
```

To run the local test suites without live database connectivity:

```bash
npx vitest run tests/world-math.test.ts tests/validation.test.ts tests/frontend-foundation.test.ts tests/backend-hardening.test.ts tests/api-routes.test.ts
```

Set `REQUIRE_NEXT_BUILD=1` after `npm run build` to also enforce the `.next/` public-route 3D bundle isolation check inside `tests/frontend-foundation.test.ts`.

If a local ISP/router DNS resolver refuses `*.aws.neon.tech` during database tests, you can opt into a specific resolver strictly for Vitest via `TEST_DNS_SERVERS=8.8.8.8` (TLS verification remains strict).

## Deployment

EVEFOLD deploys as a single Vercel project in Singapore (`sin1`) connected to Neon PostgreSQL (`aws-ap-southeast-1`) and Upstash Redis (`ap-southeast-1`). See [docs/deployment.md](docs/deployment.md) for the full step-by-step guide, environment-variable matrix, credential rotation warning, and post-deployment checklist.

## Security Considerations

- Never commit `.env.local` or real database/Redis credentials.
- Rotate any database password that was ever shared in chat, logs, or screenshots before going live.
- On Vercel production (`VERCEL=1`), `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are mandatory; otherwise fail-closed endpoints (`createCollection`, `submitGiftIp`, `ownerSession`, `ownerRotate`) return HTTP `503`.
- Before upgrading to `pg@9+`, update `sslmode=require` to `sslmode=verify-full` in your Neon connection strings.
