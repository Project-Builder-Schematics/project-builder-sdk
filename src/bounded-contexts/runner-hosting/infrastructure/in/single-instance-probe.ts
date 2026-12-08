// REQ-SEC-07 (ADR-05): at handshake time, before the factory import proceeds, compares the
// runner's OWN resolved `@pbuilder/sdk` package root against the one the factory's module
// graph resolves to — a consistency check for the module-level ALS single-instance pin
// (`context.ts:74`), never an anti-tamper/supply-chain control (A3, explicitly out of
// scope). Resolution-only: `module.createRequire(anchorUrl).resolve(specifier)` never
// executes the target module's top-level code — a pure specifier->path lookup, satisfying
// SEC-07.3 for real, not by convention.
//
// ADR-05 DEVIATION (discovered building this slice, not guessed): ADR-05 names Bun's
// `import.meta.resolveSync` as primary with `createRequire(...).resolve` as fallback "if
// Bun's import.meta.resolve semantics prove unavailable". Both halves of that premise
// proved true here: (1) `import.meta.resolveSync` is Bun-only and untyped under
// `tsconfig.build.json` (this repo's OWN build-time config types `src/**` against plain
// `"node"`, per the project's Node-type-portable-.d.ts convention — verified by running
// `bun run build`, which fails `tsc -p tsconfig.build.json` on `Property 'resolveSync'
// does not exist on type 'ImportMeta'`); (2) `createRequire(...).resolve` does NOT support
// Node's package self-reference resolution in this Bun version (verified empirically:
// `import.meta.resolveSync("@pbuilder/sdk", anchor)` resolves this repo's own package by
// name via its `exports` map, but `createRequire(anchor).resolve("@pbuilder/sdk")` throws
// "Cannot find module" for the identical anchor) — so it is not a drop-in fallback for the
// self-reference case. Given `import.meta.resolveSync` is unusable at compile time for the
// published source tree regardless, `createRequire` is the SOLE mechanism here — fully
// portable, and correct for the REAL production shape of this check (a factory in a
// consumer project resolving `@pbuilder/sdk` as an ordinary `node_modules` dependency,
// never as a self-reference — self-reference only arose in this repo's OWN dogfooding
// tests, not in any real caller).
//
// Constraint 4 (docs/runner-integrity-invariants.md) makes this ENFORCED, not conventional:
// any `createRequire` reference outside this anchored site fails the build (fit-42).
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, isAbsolute, join, relative } from "node:path";

const SDK_SPECIFIER = "@pbuilder/sdk";

export type SingleInstanceProbeResult = { ok: true } | { ok: false; message: string };

// Resolution-only: never `import()`s the target, only locates it.
function resolveSpecifierPath(specifier: string, anchorUrl: string): string {
  return createRequire(anchorUrl).resolve(specifier);
}

// Walks up from a resolved file to its nearest package.json ancestor, so two resolutions
// landing on DIFFERENT files inside the SAME package (e.g. one via `main`, one via a
// deep-import) still compare equal — the comparison unit is the PACKAGE, not one file.
function packageRootFor(filePath: string): string {
  let dir = dirname(filePath);
  for (;;) {
    if (existsSync(join(dir, "package.json"))) return realpathSync(dir);
    const parent = dirname(dir);
    if (parent === dir) return realpathSync(dirname(filePath));
    dir = parent;
  }
}

function versionAt(root: string): string | undefined {
  try {
    const version = (JSON.parse(readFileSync(join(root, "package.json"), "utf-8")) as { version?: unknown }).version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

const versioned = (root: string): string => {
  const version = versionAt(root);
  return version === undefined ? "" : ` (version ${version})`;
};

// R-13: names the import and both versions, never a path (R-4).
function splitMessage(specifier: string, runnerRoot: string, factoryRoot: string): string {
  return (
    `the factory does not start because the import "${specifier}" resolves to a copy of the SDK other than the one ` +
    `the runner runs from${versioned(factoryRoot)}: the factory's module resolution, such as the paths of a ` +
    `tsconfig.json or a node_modules near the factory, sends it there. Point that resolution at the SDK that ` +
    `runs${versioned(runnerRoot)}, or give the copy it reaches as the SDK root`
  );
}

// R-13: every entry point the runner's own package exports, as a factory would import it.
function exportedSpecifiers(runnerRoot: string): string[] {
  const exports = (JSON.parse(readFileSync(join(runnerRoot, "package.json"), "utf-8")) as { exports?: Record<string, unknown> }).exports ?? {};
  return Object.keys(exports)
    .filter((key) => key.startsWith("./") && !key.includes("*") && key !== "./package.json")
    .map((key) => `${SDK_SPECIFIER}/${key.slice(2)}`);
}

// REQ-SEC-07.3: this module IS part of the runner's own SDK copy — its own on-disk
// location needs no specifier resolution, only a realpath + package-root walk.
function runnerOwnPackageRoot(): string {
  return packageRootFor(fileURLToPath(import.meta.url));
}

/**
 * REQ-SEC-07: probes whether `factoryUrl`'s module graph would resolve the SAME
 * `@pbuilder/sdk` copy the runner itself is. MUST be called BEFORE the factory's dynamic
 * import (RUN-02/RUN-03) proceeds — resolution-only, never executes any of the factory's
 * or the resolved package's top-level code. A resolution failure (the factory's location
 * has no resolvable `@pbuilder/sdk` at all) fails closed the same way a split does — never
 * throws, never guesses a match.
 *
 * `resolveSpecifier` is injectable (mirrors this codebase's `FrameChannel`/`RunnerIo`
 * pattern) — production always uses the default (real `createRequire` resolution); tests
 * override it ONLY where real package resolution has an orthogonal fixture-construction
 * problem (this repo's own `package.json` has no CJS-`require`-resolvable `exports`
 * condition, so it cannot itself be used as a synthetic "same package" fixture). The
 * resolution MECHANISM itself (never executes, genuinely finds real packages) is proven
 * with the REAL default resolver in the split/unresolvable test cases.
 *
 * R-13: once the bare specifier matches, every subpath the runner's package exports must land
 * in the same package too, because the factory's own resolution (a tsconfig.json `paths`
 * entry, for one) can send a subpath to another copy while the bare specifier stays put.
 */
export function probeSingleInstance(
  factoryUrl: string,
  resolveSpecifier: (specifier: string, anchorUrl: string) => string = resolveSpecifierPath
): SingleInstanceProbeResult {
  const runnerRoot = runnerOwnPackageRoot();

  let factoryRoot: string;
  try {
    factoryRoot = packageRootFor(resolveSpecifier(SDK_SPECIFIER, factoryUrl));
  } catch {
    // Self-contained fallback: `createRequire` does not resolve a package's OWN name from
    // within itself in this Bun version (the self-reference gap documented above). If the
    // factory's OWN nearest package.json ancestor already IS the runner's package root,
    // there is only ONE copy by construction — no separate specifier resolution can prove
    // more than that. This is the ordinary shape of THIS repo's own dogfooding fixtures
    // (factories living inside @pbuilder/sdk's own source tree); a real external consumer's
    // factory is never inside this package, so it always resolves via the primary path
    // above and never reaches this fallback.
    try {
      if (packageRootFor(fileURLToPath(factoryUrl)) === runnerRoot) return probeSubpaths(factoryUrl, runnerRoot, resolveSpecifier);
    } catch {
      // Falls through to the original resolution failure below.
    }
    // REQ-WPS-07 (judgment-day F9): fixed text only — the resolver's raw error message
    // embeds the factory's ABSOLUTE path ("Cannot find module ... from '/abs/...'") and
    // must never be interpolated.
    return {
      ok: false,
      message: `single-instance probe: could not resolve "${SDK_SPECIFIER}" from the factory's location`,
    };
  }

  if (runnerRoot !== factoryRoot) return { ok: false, message: splitMessage(SDK_SPECIFIER, runnerRoot, factoryRoot) };
  return probeSubpaths(factoryUrl, runnerRoot, resolveSpecifier);
}

// R-13: a subpath that resolves to no file is left to the import, which fails with the loader's
// own message (R-14) only if the factory imports it.
function probeSubpaths(
  factoryUrl: string,
  runnerRoot: string,
  resolveSpecifier: (specifier: string, anchorUrl: string) => string
): SingleInstanceProbeResult {
  for (const specifier of exportedSpecifiers(runnerRoot)) {
    let root: string;
    try {
      root = packageRootFor(resolveSpecifier(specifier, factoryUrl));
    } catch {
      continue;
    }
    if (root !== runnerRoot) return { ok: false, message: splitMessage(specifier, runnerRoot, root) };
  }
  return { ok: true };
}

/** A published dialect, installed into the Cache: `root` is the package the Lock pins. */
export interface PublishedDialect {
  kind?: undefined;
  name: string;
  version: string;
  root: string;
}

/** A local dialect (CA-18): `root` is the folder the engine hashed, `path` its base file. */
export interface LocalDeclaredDialect {
  kind: "local";
  name: string;
  root: string;
  path: string;
}

/** One dialect the Frame's library declares (CA-5): published unless its `kind` is `"local"`. */
export type DeclaredDialect = PublishedDialect | LocalDeclaredDialect;

function isInside(root: string, file: string): boolean {
  try {
    const path = relative(realpathSync(root), realpathSync(file));
    return path !== "" && !path.startsWith("..") && !isAbsolute(path);
  } catch {
    return false;
  }
}

/**
 * The file a declared dialect loads from: the base file of a local one, and for a published one
 * the file its name resolves to from `anchor`, the same resolution a factory's own `import` gets.
 * `anchor` is a file URL or an absolute path. Throws when the name does not resolve.
 */
export function declaredDialectFile(dialect: DeclaredDialect, anchor: string): string {
  return dialect.kind === "local" ? dialect.path : resolveSpecifierPath(dialect.name, anchor);
}

function resolvesInside(dialect: DeclaredDialect, factoryUrl: string, resolveSpecifier: (specifier: string, anchorUrl: string) => string): boolean {
  if (dialect.kind === "local") return isInside(dialect.root, dialect.path);
  try {
    return isInside(dialect.root, resolveSpecifier(dialect.name, factoryUrl));
  } catch {
    return false;
  }
}

/**
 * A-16 / A-4: before the factory starts, resolves each declared dialect's name from the factory's
 * location, the same resolution its own `import` gets, and requires the real path inside the copy
 * the Lock pins. A local dialect's name is no specifier, so its base file's real path must sit inside
 * its folder instead (CA-18). It keeps the dialect that runs the pinned one; it is no security boundary.
 * Resolution-only, like `probeSingleInstance`; an unresolvable name fails the same way.
 */
export function probeDeclaredDialects(
  factoryUrl: string,
  dialects: readonly DeclaredDialect[],
  resolveSpecifier: (specifier: string, anchorUrl: string) => string = resolveSpecifierPath
): SingleInstanceProbeResult {
  const outside = dialects.find((dialect) => !resolvesInside(dialect, factoryUrl, resolveSpecifier));
  if (outside === undefined) return { ok: true };
  const place = outside.kind === "local" ? "the folder of its base file" : "the package the Lock pins";
  return { ok: false, message: `the factory does not start because the dialect "${outside.name}" resolves outside ${place}` };
}
