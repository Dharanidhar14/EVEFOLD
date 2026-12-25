# World Mathematics (`src/lib/world/`)

Pure, deterministic TypeScript world mathematics shared by server-side gift placement, database persistence validation, and the future 3D winter diorama. Zero React, Three.js, R3F, GSAP, Zod, Node, or DOM/browser dependencies; zero calls to `Math.random()`.

## Modules

- `types.ts` — Shared world constants (re-exporting `@/lib/constants`) and interfaces.
- `prng.ts` — 32-bit hashing (`hashSeed`, `deriveSeed`) and `mulberry32` PRNG.
- `terrain.ts` — $C^\infty$ terrain heightfield (`getGroundHeight`), exact analytic surface normals (`getGroundNormal`), slope/walkability sampling (`sampleTerrain`), and perimeter pine obstacle generation (`generateTreeObstacles`).
- `placement.ts` — Float32-safe radial validation/quantization, deterministic gift radius & rotation, incremental best-candidate placement (`placeNextGift`, `scatterGifts`), and 2D drag separation (`resolveDragSeparation`).
- `index.ts` — Public barrel re-exporting all types, constants, and functions.

## Seed Derivation & Signed Int32 Compatibility

- `hashSeed(input)` maps strings (FNV-1a + Murmur3 `fmix32`) and numbers (with `-0` normalized to `0`, `NaN`/`Infinity` mapped to a canonical string, and integer seeds in `[-2147483648, 4294967295]` mixed bijectively via `(n >>> 0) ^ 0x9e3779b9`) into unsigned 32-bit integers (`uint32`).
- `deriveSeed(baseSeed, ...parts)` folds domain tags (e.g. `"terrain-waves"`, `"tree-ring"`, `"place-gift"`, `"gift-seq"`, `"gift-radius"`, `"gift-rot"`) to produce isolated sub-streams.
- `mulberry32(seed)` normalizes any finite seed via `Math.trunc(seed) >>> 0`, so negative, zero, and `2147483647` PostgreSQL `INTEGER` seeds behave deterministically.
- `scatterGifts` derives sequential gift seeds as signed `int32` (`deriveSeed(...) | 0`) matching `int32SeedSchema` and PostgreSQL `INTEGER`.

## Terrain Heightfield & Analytic Normals

The heightfield $h(x, z)$ is $C^\infty$-smooth everywhere, including $(0, 0)$:

1. **Smoothed radius**: $r(x, z) = \operatorname{hypot}(x, z, \varepsilon)$ with $\varepsilon = 0.5$, eliminating any cusp at the origin and preventing overflow on large inputs.
2. **Seeded snow drifts**: $D(x, z)$ sums 5 low-frequency trigonometric plane waves (`terrain-waves`), modulated by a smooth logistic taper $t(r) = \sigma((24 - r)/4.5)$ so gentle drifts inside `R_PLAY = 15.0` fade smoothly into the outer bowl.
3. **Perimeter rise & diorama bowl**: $B(r)$ combines two logistic rises—a gentle lift through the perimeter pine ring (`16..27`) and an outer diorama rim rising toward `TERRAIN_BOWL_RADIUS = 54.0`—shifted so the clearing center sits near `y = 0`.
4. **Analytic normals**: `getGroundNormal` differentiates $t(r)D(x, z) + B(r)$ via exact product and chain rules, returning normalized $(-h_x, 1, -h_z)$ with `y > 0`.
5. **Perimeter pine obstacles**: `generateTreeObstacles(terrainSeed)` places `32` trees in `[16.2, 26.8]` across jittered angular sectors with pairwise spacing checks and `groundY = getGroundHeight(x, z, terrainSeed)`.

## Incremental Best-Candidate Scatter Strategy

`placeNextGift` uses **incremental Mitchell's best-candidate sampling** (`k` clamped to `[24, 32]`, default `28`) instead of batch Poisson-disc relaxation:

- Each gift derives its own PRNG stream from `(terrainSeed, "place-gift", placementSeed)`.
- Adding gift `N + 1` never moves or mutates gifts `1..N`, so `scatterGifts(..., N)` is always an exact prefix of `scatterGifts(..., N + 1)`.
- Candidates are sampled area-uniformly across the effective clearing (`r = R_eff * sqrt(u)`), quantized **before** constraint evaluation, filtered by radial bounds, `slopeAngle <= MAX_PLACEMENT_SLOPE_RAD` (`0.24 rad`), tree obstacle clearance, and gift separation (`r_a + r_b + gap`), and scored to maximize nearest-gift clearance with a mild rim tie-breaker to avoid rings, grids, or tree-shaped clustering.
- `resolveGiftRadius` recovers deterministic per-gift radii from `placementSeed` when omitted (e.g. after reloading `OwnerGiftLockedDto` records from PostgreSQL).

## Radial & Float32 (`Math.fround`) Bounds

PostgreSQL stores `pos_x` and `pos_z` as `REAL` (IEEE-754 float32), and `src/lib/validation.ts` enforces `|posX| <= 15.5`, `|posZ| <= 15.5`, and `posX^2 + posZ^2 <= 240.25` in both float64 and `Math.fround` float32:

- `isWithinRadialBounds` and `validateRadialPosition` reject non-finite values and verify both float64 and `Math.fround` float32 norms.
- `quantizeCoordinatePair` and `clampToRadialBounds` clamp to bounds, round via `Math.fround`, and nudge inward by `1 - 1e-6` (up to 8 steps) if float32 rounding pushes the squared norm past `maxRadiusSq`.
- `generateGiftRotationY` clamps inside `[Math.fround(ROTATION_Y_MIN), Math.fround(ROTATION_Y_MAX)]` so rotations survive JSON and float32 round-trips bit-identically.

## High-Density Tightening, Spiral Fallback & Drag Separation

- **Progressive gap tightening**: `placeNextGift` starts at `preferredGap = 0.25` (`gapScale = 1.0`) and steps through `[1.0, 0.65, 0.35, 0.15, 0.04, 0.0]` only if a pass finds zero valid candidates. Even at `gapScale = 0.0`, `dist >= r_a + r_b` is strictly enforced (zero overlap).
- **Golden-angle spiral fallback**: If all randomized tiers miss at extreme densities (e.g. packing `250..500` gifts), a deterministic `4096`-point golden-angle spiral scans the clearing (quantizing each point first) at `gap = 0`, throwing an explicit `Error` if no non-overlapping valid position exists.
- **Drag separation**: `resolveDragSeparation` moves **only** the dragged gift (never mutating `otherGifts`), running up to `16` iterative push-out passes against gifts and trees with per-step radial quantization, followed by a bounded local/global spiral search (first at `minGap`, then `minGap = 0`) if needed, reporting `valid: false` if no valid slot exists.
