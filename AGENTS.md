---
description: Day 1-3 invariants and Windows tooling notes for the New Year Gift Experience monolith
---

# New Year Gift Experience — Project Guardrails

## Tooling (Windows PowerShell 5.1)
- `npm.ps1` is blocked by execution policy here; always invoke `npm.cmd` and `npx.cmd` instead.
- `pnpm`, `psql`, `docker`, `neonctl`, and `vercel` are not installed on PATH.

## Locked Stack & Invariants
- Monolith: Next.js 16 App Router, React 19, TypeScript (`strict: true`), Drizzle ORM + `drizzle-orm/node-postgres` + `pg.Pool` (`attachDatabasePool`), Zod, Neon Free (`aws-ap-southeast-1`), Vercel Hobby (`sin1`), Upstash Redis Free (`ap-southeast-1`).
- 3D: Three.js `0.186-0.188` (WebGL2, use `THREE.PCFShadowMap` — `PCFSoftShadowMap` was removed in r186), R3F v9, Drei, GSAP `3.15.1`. Pure procedural geometry, no physics engine, no `.glb`/HDRI.
- Routes: `/` (create collection), `/c/[publicSlug]` (lightweight 2D submission only — no 3D bundle, no `gifts[]` array), `/manage` (owner 3D diorama; `#ownerToken` fragment exchanged into `__Host-ny_owner` cookie, `Path=/`).
- Unlock: fixed global `2026-12-31T18:30:00.000Z` enforced by PostgreSQL primary `NOW()` + `gift_wishes` split + `FORCE ROW LEVEL SECURITY` (`app_runtime`, `NOBYPASSRLS`). Plain `INSERT` on `gift_wishes` (no `RETURNING`).
- IDs & privacy: UUIDv4 (`gen_random_uuid()`, never `uuidv7()`). Owner may see `sender_name` on hover pre-unlock; `wish_text` and `created_at` are never exposed pre-unlock.
- World math: `R_PLAY = 15.0`, DB radial CHECK `<= 240.25` cast to `double precision` (`BETWEEN -15.5 AND 15.5`), colors `crimson | pine | midnight | ivory | plum | slate`. Persist `pos_x, pos_z, rotation_y` only (derive `pos_y` and normal from `getGroundHeight/Normal`).
- Secrets: never commit or log `.env*`, tokens, or wishes; never invent credentials.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
