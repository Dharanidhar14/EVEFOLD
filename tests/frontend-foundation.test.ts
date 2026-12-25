import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT_DIR = process.cwd();
const SRC_DIR = path.join(ROOT_DIR, "src");
const APP_DIR = path.join(SRC_DIR, "app");
const COMPONENTS_DIR = path.join(SRC_DIR, "components");
const NEXT_DIR = path.join(ROOT_DIR, ".next");

interface ParsedImport {
  specifier: string;
  isTypeOnly: boolean;
  isDynamic: boolean;
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function walkFiles(
  dir: string,
  predicate: (filePath: string) => boolean,
): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }

  const results: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, predicate));
    } else if (entry.isFile() && predicate(fullPath)) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function parseSourceFile(filePath: string): ts.SourceFile {
  const content = fs.readFileSync(filePath, "utf8");
  const scriptKind = filePath.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  return ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
}

function hasUseClientDirective(sourceFile: ts.SourceFile): boolean {
  for (const stmt of sourceFile.statements) {
    if (
      ts.isExpressionStatement(stmt) &&
      ts.isStringLiteralLike(stmt.expression)
    ) {
      if (stmt.expression.text === "use client") {
        return true;
      }
      continue;
    }
    break;
  }
  return false;
}

function extractImports(sourceFile: ts.SourceFile): ParsedImport[] {
  const imports: ParsedImport[] = [];

  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.importClause;
      let isTypeOnly = false;
      if (clause) {
        if (clause.isTypeOnly) {
          isTypeOnly = true;
        } else if (
          !clause.name &&
          clause.namedBindings &&
          ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.length > 0 &&
          clause.namedBindings.elements.every((el) => el.isTypeOnly)
        ) {
          isTypeOnly = true;
        }
      }
      imports.push({
        specifier: stmt.moduleSpecifier.text,
        isTypeOnly,
        isDynamic: false,
      });
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      imports.push({
        specifier: stmt.moduleSpecifier.text,
        isTypeOnly: stmt.isTypeOnly,
        isDynamic: false,
      });
    }
  }

  function visitDynamic(node: ts.Node): void {
    if (
      ts.isCallExpression(node) &&
      node.arguments.length >= 1 &&
      ts.isStringLiteralLike(node.arguments[0]!)
    ) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")
      ) {
        imports.push({
          specifier: node.arguments[0]!.text,
          isTypeOnly: false,
          isDynamic: true,
        });
      }
    }
    ts.forEachChild(node, visitDynamic);
  }

  ts.forEachChild(sourceFile, visitDynamic);
  return imports;
}

function normalizeImportTarget(fromFile: string, specifier: string): string {
  if (specifier.startsWith("@/")) {
    return `src/${specifier.slice(2)}`;
  }
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const resolved = path.resolve(path.dirname(fromFile), specifier);
    return toPosix(path.relative(ROOT_DIR, resolved));
  }
  return specifier;
}

function isForbiddenPackageOrModule(
  fromFile: string,
  specifier: string,
  rules: {
    three?: boolean;
    r3fDrei?: boolean;
    gsap?: boolean;
    db?: boolean;
    tokens?: boolean;
    manage?: boolean;
    world?: boolean;
  },
): string | null {
  const target = normalizeImportTarget(fromFile, specifier);

  if (rules.three && (target === "three" || target.startsWith("three/"))) {
    return `three (${specifier})`;
  }
  if (
    rules.r3fDrei &&
    (target.startsWith("@react-three/") ||
      target === "drei" ||
      target.startsWith("drei/"))
  ) {
    return `React Three Fiber / Drei (${specifier})`;
  }
  if (rules.gsap && (target === "gsap" || target.startsWith("gsap/"))) {
    return `gsap (${specifier})`;
  }
  if (rules.db && (target === "src/db" || target.startsWith("src/db/"))) {
    return `src/db (${specifier})`;
  }
  if (
    rules.tokens &&
    (target === "src/lib/tokens" ||
      target === "src/lib/tokens.ts" ||
      target.startsWith("src/lib/tokens/"))
  ) {
    return `src/lib/tokens (${specifier})`;
  }
  if (
    rules.manage &&
    (target === "src/components/manage" ||
      target.startsWith("src/components/manage/"))
  ) {
    return `src/components/manage (${specifier})`;
  }
  if (
    rules.world &&
    (target === "src/lib/world" || target.startsWith("src/lib/world/"))
  ) {
    return `src/lib/world (${specifier})`;
  }

  return null;
}

/**
 * Inspects rendered JSX text nodes and literal string segments outside
 * import/export declarations and template expression interpolation holes.
 * Valid TypeScript template literals like `${a} ${b}` pass, while raw markdown
 * backticks inside JSX text or rendered string literals fail.
 */
function findBackticksInRenderedText(sourceFile: ts.SourceFile): string[] {
  const violations: string[] = [];

  function recordViolation(node: ts.Node, snippet: string): void {
    const { line } = sourceFile.getLineAndCharacterOfPosition(
      node.getStart(sourceFile),
    );
    violations.push(`line ${line + 1}: ${JSON.stringify(snippet.trim())}`);
  }

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      return;
    }

    if (ts.isJsxText(node)) {
      const text = node.getText(sourceFile);
      if (text.includes("`")) {
        recordViolation(node, text);
      }
      return;
    }

    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node)
    ) {
      // Skip directive prologues ("use client") and type-level string literals
      if (
        !ts.isLiteralTypeNode(node.parent) &&
        node.text.includes("`")
      ) {
        recordViolation(node, node.text);
      }
      return;
    }

    if (
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (node.text.includes("`")) {
        recordViolation(node, node.text);
      }
      return;
    }

    ts.forEachChild(node, visit);
  }

  ts.forEachChild(sourceFile, visit);
  return violations;
}

function stripTsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("1. Visual & CSS standards (stationery aesthetic, zero glassmorphism/pills)", () => {
  it("contains zero backdrop-filter or -webkit-backdrop-filter in globals.css and src/components/**", () => {
    const globalsCssPath = path.join(APP_DIR, "globals.css");
    const globalsCss = stripCssComments(fs.readFileSync(globalsCssPath, "utf8"));

    expect(globalsCss).not.toMatch(/backdrop-filter/i);
    expect(globalsCss).not.toMatch(/-webkit-backdrop-filter/i);

    const componentFiles = walkFiles(COMPONENTS_DIR, (p) =>
      /\.(css|ts|tsx)$/.test(p),
    );
    for (const file of componentFiles) {
      const content = fs.readFileSync(file, "utf8");
      expect(
        content,
        `${toPosix(path.relative(ROOT_DIR, file))} must not use backdrop-filter`,
      ).not.toMatch(/backdrop-filter/i);
    }
  });

  it("removes .badge pill badge classes from globals.css and 'Day 1 Foundation' copy across UI", () => {
    const globalsCssPath = path.join(APP_DIR, "globals.css");
    const globalsCss = stripCssComments(fs.readFileSync(globalsCssPath, "utf8"));

    expect(globalsCss).not.toMatch(/\.badge(?:\b|--)/);
    expect(globalsCss).not.toMatch(/border-radius\s*:\s*999px/);

    const uiFiles = [
      ...walkFiles(APP_DIR, (p) => /\.(ts|tsx)$/.test(p)),
      ...walkFiles(COMPONENTS_DIR, (p) => /\.(ts|tsx)$/.test(p)),
    ];
    for (const file of uiFiles) {
      const content = fs.readFileSync(file, "utf8");
      expect(
        content,
        `${toPosix(path.relative(ROOT_DIR, file))} must not contain "Day 1 Foundation" pill copy`,
      ).not.toContain("Day 1 Foundation");
    }
  });

  it("preserves the :focus-visible outline rule in globals.css", () => {
    const globalsCssPath = path.join(APP_DIR, "globals.css");
    const globalsCss = stripCssComments(fs.readFileSync(globalsCssPath, "utf8"));

    expect(globalsCss).toMatch(
      /:focus-visible\s*\{[^}]*outline\s*:\s*2px\s+solid\s+var\(--accent-midnight\)/s,
    );
  });
});

describe("2. Precise JSX backtick check across src/app/** and src/components/**", () => {
  it("allows TypeScript template literals in attributes/expressions while banning raw backticks in rendered UI copy", () => {
    const files = [
      ...walkFiles(APP_DIR, (p) => /\.(ts|tsx)$/.test(p)),
      ...walkFiles(COMPONENTS_DIR, (p) => /\.(ts|tsx)$/.test(p)),
    ];
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const sf = parseSourceFile(file);
      const violations = findBackticksInRenderedText(sf);
      expect(
        violations,
        `${toPosix(path.relative(ROOT_DIR, file))} has raw markdown backticks in rendered UI text: ${violations.join(", ")}`,
      ).toEqual([]);
    }
  });
});

describe("3. Strict module boundary & isolation checks", () => {
  it("keeps public/ui components and public routes free of 3D, token, and manage imports (DB allowed only in Server Component page.tsx)", () => {
    const publicAndUiFiles = [
      ...walkFiles(path.join(COMPONENTS_DIR, "public"), (p) =>
        /\.(ts|tsx)$/.test(p),
      ),
      ...walkFiles(path.join(COMPONENTS_DIR, "ui"), (p) =>
        /\.(ts|tsx)$/.test(p),
      ),
      path.join(APP_DIR, "page.tsx"),
      ...walkFiles(path.join(APP_DIR, "c/[publicSlug]"), (p) =>
        /\.(ts|tsx)$/.test(p),
      ),
    ];

    for (const file of publicAndUiFiles) {
      expect(
        fs.existsSync(file),
        `Expected file ${toPosix(path.relative(ROOT_DIR, file))} to exist`,
      ).toBe(true);

      const rel = toPosix(path.relative(ROOT_DIR, file));
      const isPublicPageSsr = rel === "src/app/c/[publicSlug]/page.tsx";
      const sf = parseSourceFile(file);
      const imports = extractImports(sf);

      for (const imp of imports) {
        const forbidden = isForbiddenPackageOrModule(file, imp.specifier, {
          three: true,
          r3fDrei: true,
          gsap: true,
          db: !isPublicPageSsr,
          tokens: true,
          manage: true,
        });
        expect(
          forbidden,
          `${rel} must not import ${forbidden}`,
        ).toBeNull();
      }
    }
  });

  it("ensures src/app/c/[publicSlug]/** and src/components/public/** never import src/lib/world", () => {
    const publicRouteAndComponentFiles = [
      ...walkFiles(path.join(COMPONENTS_DIR, "public"), (p) =>
        /\.(ts|tsx)$/.test(p),
      ),
      ...walkFiles(path.join(APP_DIR, "c/[publicSlug]"), (p) =>
        /\.(ts|tsx)$/.test(p),
      ),
    ];

    expect(publicRouteAndComponentFiles.length).toBeGreaterThan(0);

    for (const file of publicRouteAndComponentFiles) {
      const sf = parseSourceFile(file);
      const imports = extractImports(sf);
      for (const imp of imports) {
        const forbidden = isForbiddenPackageOrModule(file, imp.specifier, {
          world: true,
        });
        expect(
          forbidden,
          `${toPosix(path.relative(ROOT_DIR, file))} must not import ${forbidden}`,
        ).toBeNull();
      }
    }
  });

  it("keeps src/components/manage/** and src/app/manage/** free of DB and token imports (3D and world math live strictly under diorama/)", () => {
    const manageFiles = [
      ...walkFiles(path.join(COMPONENTS_DIR, "manage"), (p) =>
        /\.(ts|tsx)$/.test(p),
      ),
      ...walkFiles(path.join(APP_DIR, "manage"), (p) => /\.(ts|tsx)$/.test(p)),
    ];

    expect(manageFiles.length).toBeGreaterThan(0);

    for (const file of manageFiles) {
      const rel = toPosix(path.relative(ROOT_DIR, file));
      const isDioramaModule = rel.startsWith("src/components/manage/diorama/");
      const sf = parseSourceFile(file);
      const imports = extractImports(sf);
      for (const imp of imports) {
        const forbiddenAlways = isForbiddenPackageOrModule(file, imp.specifier, {
          db: true,
          tokens: true,
        });
        expect(
          forbiddenAlways,
          `${rel} must not import ${forbiddenAlways}`,
        ).toBeNull();

        if (!isDioramaModule) {
          const forbiddenOutsideDiorama = isForbiddenPackageOrModule(
            file,
            imp.specifier,
            {
              three: true,
              r3fDrei: true,
              gsap: true,
            },
          );
          expect(
            forbiddenOutsideDiorama,
            `${rel} must not import ${forbiddenOutsideDiorama} outside diorama/`,
          ).toBeNull();

          if (!imp.isTypeOnly) {
            const forbiddenRuntimeWorld = isForbiddenPackageOrModule(
              file,
              imp.specifier,
              { world: true },
            );
            expect(
              forbiddenRuntimeWorld,
              `${rel} must not have a runtime import of ${forbiddenRuntimeWorld} outside diorama/`,
            ).toBeNull();
          }
        }
      }
    }
  });

  it("keeps ManageShell.tsx, ManageOwnerShell.tsx, and /manage page free of SSR hash/searchParams reads", () => {
    const manageShellFiles = [
      path.join(APP_DIR, "manage/ManageShell.tsx"),
      path.join(COMPONENTS_DIR, "manage/ManageOwnerShell.tsx"),
      path.join(APP_DIR, "manage/page.tsx"),
    ];

    for (const file of manageShellFiles) {
      expect(
        fs.existsSync(file),
        `Expected ${toPosix(path.relative(ROOT_DIR, file))} to exist`,
      ).toBe(true);
      const raw = fs.readFileSync(file, "utf8");
      const code = stripTsComments(raw);
      const sf = parseSourceFile(file);

      expect(hasUseClientDirective(sf)).toBe(false);
      expect(code).not.toMatch(/\bwindow\.location\b/);
      expect(code).not.toMatch(/\blocation\.hash\b/);
      expect(code).not.toMatch(/\bsearchParams\b/);
    }
  });
});

describe("4. Server vs Client component boundaries (Day 2 interactive components)", () => {
  const clientBoundaryFiles = [
    "src/components/ui/RouteErrorState.tsx",
    "src/app/error.tsx",
    "src/app/global-error.tsx",
    "src/app/c/[publicSlug]/error.tsx",
    "src/app/manage/error.tsx",
    "src/components/public/GiftSwatchGrid.tsx",
    "src/components/public/CreateCollectionForm.tsx",
    "src/components/public/PublicWishForm.tsx",
    "src/components/manage/DioramaLoader.tsx",
    "src/components/manage/ManageClient.tsx",
    "src/components/manage/OwnerSettingsDrawer.tsx",
    "src/components/manage/WishRevealModal.tsx",
    "src/components/manage/diorama/WinterDioramaScene.tsx",
    "src/components/manage/diorama/WinterEnvironment.tsx",
    "src/components/manage/diorama/GiftsLayer.tsx",
    "src/components/manage/diorama/SnowParticles.tsx",
  ];

  const serverOnlyFiles = [
    "src/components/ui/WinterShell.tsx",
    "src/components/ui/StationeryCard.tsx",
    "src/components/ui/EditorialEyebrow.tsx",
    "src/components/ui/NoticeNote.tsx",
    "src/components/ui/RouteLoadingState.tsx",
    "src/components/public/CreateCollectionShell.tsx",
    "src/components/public/PublicWishShell.tsx",
    "src/components/manage/ManageOwnerShell.tsx",
    "src/components/manage/worldContract.ts",
    "src/app/manage/ManageShell.tsx",
    "src/app/layout.tsx",
    "src/app/page.tsx",
    "src/app/loading.tsx",
    "src/app/not-found.tsx",
    "src/app/c/[publicSlug]/page.tsx",
    "src/app/c/[publicSlug]/loading.tsx",
    "src/app/manage/page.tsx",
    "src/app/manage/loading.tsx",
  ];

  it("marks only approved interactive components and error boundaries with 'use client'", () => {
    for (const rel of clientBoundaryFiles) {
      const fullPath = path.join(ROOT_DIR, rel);
      expect(fs.existsSync(fullPath), `${rel} must exist`).toBe(true);
      const sf = parseSourceFile(fullPath);
      expect(
        hasUseClientDirective(sf),
        `${rel} must contain "use client"`,
      ).toBe(true);
    }

    for (const rel of serverOnlyFiles) {
      const fullPath = path.join(ROOT_DIR, rel);
      expect(fs.existsSync(fullPath), `${rel} must exist`).toBe(true);
      const sf = parseSourceFile(fullPath);
      expect(
        hasUseClientDirective(sf),
        `${rel} must remain a Server Component without "use client"`,
      ).toBe(false);
    }

    const allowedClientSet = new Set(clientBoundaryFiles);
    const allUiAndAppFiles = [
      ...walkFiles(APP_DIR, (p) => /\.(ts|tsx)$/.test(p)),
      ...walkFiles(COMPONENTS_DIR, (p) => /\.(ts|tsx)$/.test(p)),
    ];
    for (const file of allUiAndAppFiles) {
      const rel = toPosix(path.relative(ROOT_DIR, file));
      const sf = parseSourceFile(file);
      if (hasUseClientDirective(sf)) {
        expect(
          allowedClientSet.has(rel),
          `Unexpected "use client" directive in ${rel}`,
        ).toBe(true);
      }
    }
  });
});

describe("5. Error boundary sanitization & App Router foundation presence", () => {
  const errorBoundaryFiles = [
    "src/components/ui/RouteErrorState.tsx",
    "src/app/error.tsx",
    "src/app/c/[publicSlug]/error.tsx",
    "src/app/manage/error.tsx",
    "src/app/global-error.tsx",
  ];

  it.each(errorBoundaryFiles)(
    "%s does not render error.message or error.stack",
    (rel) => {
      const fullPath = path.join(ROOT_DIR, rel);
      expect(fs.existsSync(fullPath), `${rel} must exist`).toBe(true);
      const code = stripTsComments(fs.readFileSync(fullPath, "utf8"));

      expect(code).not.toMatch(/\berror\.message\b/);
      expect(code).not.toMatch(/\berror\.stack\b/);
    },
  );

  it("includes all required App Router loading, error, global-error, and not-found files", () => {
    const requiredFiles = [
      "src/app/loading.tsx",
      "src/app/error.tsx",
      "src/app/global-error.tsx",
      "src/app/not-found.tsx",
      "src/app/c/[publicSlug]/loading.tsx",
      "src/app/c/[publicSlug]/error.tsx",
      "src/app/manage/loading.tsx",
      "src/app/manage/error.tsx",
    ];

    for (const rel of requiredFiles) {
      expect(
        fs.existsSync(path.join(ROOT_DIR, rel)),
        `Missing required App Router file: ${rel}`,
      ).toBe(true);
    }

    const globalErrorSrc = fs.readFileSync(
      path.join(APP_DIR, "global-error.tsx"),
      "utf8",
    );
    expect(globalErrorSrc).toMatch(/<html\b/);
    expect(globalErrorSrc).toMatch(/<body\b/);
  });
});

describe("6. Next.js (.next/) bundle & chunk isolation for /c/[publicSlug]", () => {
  const buildManifestPath = path.join(NEXT_DIR, "build-manifest.json");
  const hasNextBuild = fs.existsSync(buildManifestPath);

  it("checks build-manifest presence when REQUIRE_NEXT_BUILD=1", () => {
    if (process.env.REQUIRE_NEXT_BUILD === "1") {
      expect(
        hasNextBuild,
        ".next/build-manifest.json must exist after npm.cmd run build",
      ).toBe(true);
    } else {
      expect(typeof hasNextBuild).toBe("boolean");
    }
  });

  it.skipIf(!hasNextBuild)(
    "confirms zero 3D, GSAP, or src/lib/world symbols in /c/[publicSlug] client manifests and chunks",
    () => {
      const manifestPaths = new Set<string>([buildManifestPath]);

      const appBuildManifestPath = path.join(
        NEXT_DIR,
        "app-build-manifest.json",
      );
      if (fs.existsSync(appBuildManifestPath)) {
        manifestPaths.add(appBuildManifestPath);
      }

      const publicRouteServerDir = path.join(
        NEXT_DIR,
        "server/app/c/[publicSlug]",
      );
      for (const file of walkFiles(publicRouteServerDir, (p) =>
        /manifest/i.test(path.basename(p)),
      )) {
        manifestPaths.add(file);
      }

      const chunkPaths = new Set<string>();
      const chunkRefRegex = /static\/chunks\/[^\s"'`\\,]+\.js/g;

      const buildManifest = JSON.parse(
        fs.readFileSync(buildManifestPath, "utf8"),
      ) as {
        rootMainFiles?: string[];
        polyfillFiles?: string[];
        pages?: Record<string, string[]>;
      };

      for (const chunk of [
        ...(buildManifest.rootMainFiles ?? []),
        ...(buildManifest.polyfillFiles ?? []),
        ...(buildManifest.pages?.["/c/[publicSlug]"] ?? []),
        ...(buildManifest.pages?.["/_app"] ?? []),
      ]) {
        chunkPaths.add(chunk);
      }

      if (fs.existsSync(appBuildManifestPath)) {
        const appBuildManifest = JSON.parse(
          fs.readFileSync(appBuildManifestPath, "utf8"),
        ) as { pages?: Record<string, string[]> };
        for (const chunk of appBuildManifest.pages?.["/c/[publicSlug]/page"] ??
          []) {
          chunkPaths.add(chunk);
        }
      }

      for (const manifestFile of manifestPaths) {
        if (
          manifestFile === buildManifestPath ||
          manifestFile === appBuildManifestPath
        ) {
          continue;
        }
        const raw = fs.readFileSync(manifestFile, "utf8");
        for (const match of raw.matchAll(chunkRefRegex)) {
          chunkPaths.add(match[0]);
        }
      }

      const forbiddenBundlePatterns: ReadonlyArray<readonly [string, RegExp]> = [
        ["@react-three", /@react-three/],
        ["three.js module/WebGL markers", /\b(?:PCFShadowMap|WebGLRenderer|three\.module)\b|node_modules[\\/]+three\b/],
        ["gsap", /\bgsap\b/],
        [
          "src/lib/world symbols",
          /\b(?:getGroundHeight|getGroundNormal|placeNextGift|scatterGifts|mulberry32|TREE_RING_MIN_RADIUS|resolveDragSeparation)\b/,
        ],
      ];

      for (const manifestFile of manifestPaths) {
        if (
          manifestFile === buildManifestPath ||
          manifestFile === appBuildManifestPath
        ) {
          continue;
        }
        const raw = fs.readFileSync(manifestFile, "utf8");
        for (const [label, pattern] of forbiddenBundlePatterns) {
          expect(
            pattern.test(raw),
            `${toPosix(path.relative(ROOT_DIR, manifestFile))} must not reference ${label}`,
          ).toBe(false);
        }
      }

      expect(chunkPaths.size).toBeGreaterThan(0);

      for (const relChunk of chunkPaths) {
        const fullChunkPath = path.join(NEXT_DIR, relChunk);
        if (!fs.existsSync(fullChunkPath)) {
          continue;
        }
        const chunkContent = fs.readFileSync(fullChunkPath, "utf8");
        for (const [label, pattern] of forbiddenBundlePatterns) {
          expect(
            pattern.test(chunkContent),
            `Chunk ${relChunk} loaded by /c/[publicSlug] must not contain ${label}`,
          ).toBe(false);
        }
      }
    },
  );
});
