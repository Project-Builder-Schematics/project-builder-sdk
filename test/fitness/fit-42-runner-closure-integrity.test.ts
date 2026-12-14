/**
 * FIT-42 — runner closure integrity (Tier B: the real built tree).
 *
 * This file imports `scripts/derive-runner-closure.ts` deliberately: the build and the
 * fitness test must share ONE walk. FIT-27's non-reachability rule names
 * `scripts/regen-corpus.ts` specifically and is corpus-scoped; it does not extend here.
 *
 * S-000 lands the walking-skeleton subset (design §5 Tier B). The remaining RCD/RME/RMD/BPI
 * scenarios arrive in S-002 and the CST/BDI ones in S-003 — each in its own `describe`
 * block, so the extensions do not collide with this one.
 */
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { spawnSync } from "node:child_process";
import {
  BASELINE_RELATIVE_PATH,
  CREATE_REQUIRE_ANCHOR_FILE,
  DIST_ASSETS,
  ENTRY_RELATIVE_PATH,
  MANIFEST_RELATIVE_PATH,
  SANCTIONED_DYNAMIC_IMPORT_FILE,
  VIOLATION_RULES,
  comparePaths,
  deriveRunnerClosure,
  readSpecifiers,
  sha256Bytes,
  type ClosureDerivation,
  type ClosureEdge,
  type ClosurePath,
  type RunnerManifest,
} from "../../scripts/derive-runner-closure.ts";
import { homedir, tmpdir, userInfo } from "node:os";
import { ensureRealClosureDerivation, ensureTscBuild } from "../support/shared-build.ts";
import { scratchDirFactory } from "../support/scratch-dir.ts";
import { RUNNING_AS_ROOT, warnIfPermissionChecksInactive } from "../support/permission-dependent.ts";
import { PROJECT_ROOT, hashFile } from "../support/scratch-consumer.ts";
import {
  astIdentifierOccurrences,
  diffClosureBaseline,
  findBomOffenders,
  findBundlerTargets,
  findCrlfOffenders,
  findDisjointnessViolations,
  findGraphEmitMismatches,
  findIntermediatePackageJsons,
  findPathHygieneViolations,
  hasDrift,
  renderBaselineDrift,
  findLocaleSensitiveApiUsage,
  findUsernamePathSegmentViolations,
  type EmitComparisonEntry,
} from "../support/closure-integrity-checks.ts";
import { findUnclassifiableBundlerConstructs } from "../../scripts/bundler-disjointness.ts";
import { Node, Project, SyntaxKind, type SourceFile } from "ts-morph";
import {
  ADMITTED_GLOBALS,
  ADMITTED_MEMBER_PATHS,
  ADMITTED_NODE_SURFACES,
  DENIED_CAPABILITY_PRIMITIVES,
  SURFACE_EXCLUSIONS,
  SURFACE_NODE_KINDS,
  buildFileContext,
  classifySurfaceNode,
  enumerateCapabilitySurface,
  resetAnchorExemptionLatch,
} from "../../scripts/capability-admission.ts";

const BASELINE_PATH = join(PROJECT_ROOT, BASELINE_RELATIVE_PATH);

interface ClosureBaseline {
  nodes: ClosurePath[];
  edges: ClosureEdge[];
  builtins: string[];
}

const scratchRoot = scratchDirFactory("fit-42-");

const edgeKey = (edge: ClosureEdge): string => `${edge.from} ${edge.to} ${edge.specifier}`;

let distDir = "";
let manifestPath = "";
let manifestRaw = "";
let manifest: RunnerManifest;
let pristineRoot = "";

beforeAll(() => {
  distDir = ensureTscBuild();
  manifestPath = join(distDir, MANIFEST_RELATIVE_PATH);
  manifestRaw = readFileSync(manifestPath, "utf-8");
  manifest = JSON.parse(manifestRaw) as RunnerManifest;

  pristineRoot = mkdtempSync(join(tmpdir(), "fit-42-pristine-"));
  cpSync(distDir, join(pristineRoot, "dist"), { recursive: true });
  cpSync(join(PROJECT_ROOT, "package.json"), join(pristineRoot, "package.json"));
});

afterAll(() => {
  if (pristineRoot !== "") rmSync(pristineRoot, { recursive: true, force: true });
});

// Freezes the derivation and its edge/violation records so an accidental in-place mutation
// by a future test fails loudly instead of silently contaminating a sibling test that shares
// the same memoized result.
function freezeDerivation(derivation: ClosureDerivation): ClosureDerivation {
  for (const edge of derivation.edges) Object.freeze(edge);
  for (const violation of derivation.violations) Object.freeze(violation);
  Object.freeze(derivation.nodes);
  Object.freeze(derivation.edges);
  Object.freeze(derivation.builtins);
  Object.freeze(derivation.violations);
  return Object.freeze(derivation);
}

// distDir is one tree for the whole file (set once in beforeAll) and every consumer below
// only reads the result, so one derivation replaces what used to be a separate walk per `it`.
let distDirDerivation: ClosureDerivation | undefined;
function derivedFromDistDir(): ClosureDerivation {
  if (distDirDerivation === undefined) {
    distDirDerivation = freezeDerivation(ensureRealClosureDerivation());
  }
  return distDirDerivation;
}

describe("FIT-42 S-000 — the build emits a runner manifest", () => {
  it("REQ-BPI-01.1: `bun run build` leaves dist/runner-manifest.json on disk", () => {
    expect(existsSync(manifestPath)).toBe(true);
  });

  it("REQ-RME-01.1: the manifest declares manifestVersion 1 and the sha256 algorithm", () => {
    expect(manifest.manifestVersion).toBe(1);
    expect(manifest.algorithm).toBe("sha256");
  });

  it("REQ-RME-01.1: the manifest carries 41 file records — the 36 closure files, the C#, Python, PHP and Go grammars and package.json", () => {
    expect(manifest.files.length).toBe(41);
  });

  it("R-3/R-7: the grammars the csharp, python, php and go dialects load at run time are listed with the digests of the vendored files", () => {
    for (const asset of DIST_ASSETS) {
      const record = manifest.files.find((entry) => entry.path === `dist/${asset}`);
      expect(record?.sha256).toBe(sha256Bytes(readFileSync(join(PROJECT_ROOT, "src", asset))));
    }
    expect(DIST_ASSETS).toContain("bounded-contexts/authoring/infrastructure/out/dialects/csharp/tree-sitter-c_sharp.wasm");
    expect(DIST_ASSETS).toContain("bounded-contexts/authoring/infrastructure/out/dialects/python/tree-sitter-python.wasm");
    expect(DIST_ASSETS).toContain("bounded-contexts/authoring/infrastructure/out/dialects/php/tree-sitter-php.wasm");
    expect(DIST_ASSETS).toContain("bounded-contexts/authoring/infrastructure/out/dialects/go/tree-sitter-go.wasm");
  });

  it("REQ-RME-01.1: `entry` names the runner and appears exactly once among the file records", () => {
    expect(manifest.entry).toBe("dist/bin/pbuilder-runner.js");
    expect(manifest.files.filter((record) => record.path === manifest.entry).length).toBe(1);
  });

  it("REQ-RME-07.1: `packageVersion` equals the root package.json's version", () => {
    const rootPackage = JSON.parse(readFileSync(join(PROJECT_ROOT, "package.json"), "utf-8")) as {
      version: string;
    };
    expect(manifest.packageVersion).toBe(rootPackage.version);
  });

  it("REQ-RME-06.1: the manifest's raw bytes round-trip through JSON.stringify(_, null, 2)", () => {
    expect(manifestRaw).toBe(`${JSON.stringify(JSON.parse(manifestRaw), null, 2)}\n`);
  });

  it("REQ-RME-02.1: every digest recomputes from the bytes at its own path", () => {
    const mismatched = manifest.files.filter(
      (record) => hashFile(join(PROJECT_ROOT, record.path)) !== record.sha256
    );
    expect(mismatched).toEqual([]);
  });

  it("REQ-BPI-04.1: the generator prints exactly the two pinned identity lines", () => {
    const result = spawnSync("bun", ["scripts/generate-runner-manifest.ts"], {
      cwd: PROJECT_ROOT,
      encoding: "utf-8",
    });
    expect(result.status).toBe(0);
    const [first, second, ...rest] = result.stdout.trimEnd().split("\n");
    expect(first).toBe("runner-manifest: 41 files -> dist/runner-manifest.json");
    expect(second).toMatch(/^runner-manifest-sha256: [\da-f]{64}$/);
    expect(rest).toEqual([]);
  }, 30_000);
});

describe("FIT-42 S-000 — the derivation is right about the real tree", () => {
  it("REQ-RCD-02.2: the closure derived from the real dist/ is exactly 36 files", () => {
    expect(derivedFromDistDir().nodes.length).toBe(36);
  });

  // RP-12 — the inverse red-proof. `removeComments` is unset, so both files' JSDoc
  // `@example` blocks (one quoting a bare specifier, one a relative one) survive into
  // dist/. Named files, so deleting the examples can never "fix" a regression here.
  it("REQ-RCD-03.3: the two JSDoc-quoting closure files report no violation", () => {
    expect([...derivedFromDistDir().violations]).toEqual([]);
  });

  it("REQ-RCD-03.3: dist/bounded-contexts/authoring/domain/valueobjects/authoring-error.js and dist/bounded-contexts/authoring/application/usecases/run-factory/context.js are ordinary file records", () => {
    const paths = manifest.files.map((record) => record.path);
    expect(paths).toContain("dist/bounded-contexts/authoring/domain/valueobjects/authoring-error.js");
    expect(paths).toContain("dist/bounded-contexts/authoring/application/usecases/run-factory/context.js");
  });

  // judgment-day finding 3: none of the three original assertions here proved the @example
  // JSDoc was still present — deleting it left all three green. Pin the fixture by content.
  it("REQ-RCD-03.3: the two @example blocks — a bare specifier and a relative one — are still emitted", () => {
    const authoringError = readFileSync(join(distDir, "bounded-contexts/authoring/domain/valueobjects/authoring-error.js"), "utf-8");
    const context = readFileSync(join(distDir, "bounded-contexts/authoring/application/usecases/run-factory/context.js"), "utf-8");
    expect(authoringError).toContain('import { AuthoringError } from "@pbuilder/sdk/commons";');
    expect(context).toContain('import type { Input } from "./schema.generated.ts";');
  });

  // engine-client.ts is reachable only via `import type`, so tsc erases the edge: a SOURCE
  // walk yields 37 nodes, the emitted walk 36. This is the 36-vs-37 proof, by name.
  it("REQ-RCD-02.1: dist/bounded-contexts/authoring/domain/ports/engine-client.js exists on disk but is absent from the closure", () => {
    expect(existsSync(join(distDir, "bounded-contexts/authoring/domain/ports/engine-client.js"))).toBe(true);
    expect(derivedFromDistDir().nodes).not.toContain(
      "bounded-contexts/authoring/domain/ports/engine-client.js"
    );
  });

  it("REQ-RCD-02.1: dist/bounded-contexts/authoring/domain/ports/engine-client.js is absent from the manifest's file records", () => {
    expect(manifest.files.map((record) => record.path)).not.toContain("dist/bounded-contexts/authoring/domain/ports/engine-client.js");
  });
});

describe("FIT-42 S-001 — the committed closure-graph baseline", () => {
  // Read-only on purpose. `bun run regen:closure-baseline` is deliberately outside the
  // build so a drifted closure cannot re-baseline itself (design §1.1); a TEST that ran the
  // regenerator against the real tree would reopen that hole one level up.
  it("REQ-BDI-03.1: the committed baseline is byte-identical to a fresh derivation of the real tree", () => {
    const { nodes, edges, builtins } = derivedFromDistDir();
    expect(readFileSync(BASELINE_PATH, "utf-8")).toBe(
      `${JSON.stringify({ nodes, edges, builtins }, null, 2)}\n`
    );
  });

  // Every run of the writer happens at an isolated root, never the repo's own.
  function regenerateAt(root: string): ReturnType<typeof spawnSync> {
    mkdirSync(join(root, "test/fitness"), { recursive: true });
    return spawnSync("bun", ["scripts/regen-closure-baseline.ts", root], {
      cwd: PROJECT_ROOT,
      encoding: "utf-8",
    });
  }

  it("REQ-BDI-03.1: the writer emits exactly {nodes, edges, builtins}, each sorted", () => {
    const root = scratchRoot();
    cpSync(distDir, join(root, "dist"), { recursive: true });

    expect(regenerateAt(root).status).toBe(0);

    const written = JSON.parse(
      readFileSync(join(root, BASELINE_RELATIVE_PATH), "utf-8")
    ) as ClosureBaseline;
    expect(Object.keys(written)).toEqual(["nodes", "edges", "builtins"]);
    expect(written.nodes).toEqual([...written.nodes].sort(comparePaths));
    expect(written.builtins).toEqual([...written.builtins].sort(comparePaths));
    expect(written.edges.map(edgeKey)).toEqual(written.edges.map(edgeKey).sort(comparePaths));
  });

  it("REQ-BDI-03.1: the writer refuses a tree whose derivation reports violations", () => {
    const root = scratchRoot();
    mkdirSync(join(root, "dist/bin"), { recursive: true });
    writeFileSync(join(root, "dist/bin/pbuilder-runner.js"), 'import "ts-morph";\n', "utf-8");

    expect(regenerateAt(root).status).not.toBe(0);
    expect(existsSync(join(root, BASELINE_RELATIVE_PATH))).toBe(false);
  });
});

const EXCLUDED_FROM_MANIFEST = [
  /\.d\.ts$/,
  /^dist\/dialects\//,
  /^dist\/commons\//,
  /^dist\/conformance\//,
  /^dist\/testing\//,
  /(^|\/)node_modules\//,
  /^dist\/runner-manifest\.json$/,
];

describe("FIT-42 S-002 — the manifest agrees with the committed baseline", () => {
  it("REQ-RCD-01.1: the derived closure equals the baseline's node set", () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf-8")) as ClosureBaseline;
    const derived = derivedFromDistDir().nodes;
    expect([...derived].sort(comparePaths)).toEqual([...baseline.nodes].sort(comparePaths));
  });

  // Never a literal six-element array: pinning the identity of today's builtins would turn a
  // legitimate future `node:buffer` into a red build, against the design's permissive bias.
  it("REQ-RCD-04.1: the observed builtin set equals the baseline's builtins row", () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf-8")) as ClosureBaseline;
    const derived = derivedFromDistDir().builtins;
    expect([...derived]).toEqual([...baseline.builtins]);
  });
});

describe("FIT-42 S-002 — the manifest's shape, exclusions, hygiene and ordering", () => {
  it("REQ-RME-01.3: the top-level key set is exactly the seven pinned fields", () => {
    expect(Object.keys(manifest)).toEqual([
      "manifestVersion",
      "algorithm",
      "entry",
      "packageVersion",
      "files",
      "dialects",
      "dialectSettings",
    ]);
  });

  it("REQ-RME-01.3: every file record's key set is exactly {path, sha256}", () => {
    const offenders = manifest.files.filter(
      (record) => JSON.stringify(Object.keys(record)) !== '["path","sha256"]'
    );
    expect(offenders).toEqual([]);
  });

  it("REQ-RME-01.2: exactly one record is package.json and the other 40 start with dist/", () => {
    const paths = manifest.files.map((record) => record.path);
    expect(paths.filter((path) => path === "package.json").length).toBe(1);
    expect(paths.filter((path) => path.startsWith("dist/")).length).toBe(40);
  });

  it("REQ-RME-03.1: no record matches an excluded tree, a .d.ts, or the manifest itself", () => {
    const offenders = manifest.files
      .map((record) => record.path)
      .filter((path) => EXCLUDED_FROM_MANIFEST.some((pattern) => pattern.test(path)));
    expect(offenders).toEqual([]);
  });

  it("REQ-RME-04.1: every record path passes path hygiene", () => {
    expect(findPathHygieneViolations(manifest.files.map((record) => record.path))).toEqual([]);
  });

  it("REQ-RME-05.1: consecutive record paths are strictly ascending under Buffer.compare", () => {
    const paths = manifest.files.map((record) => record.path);
    const notAscending = paths.filter(
      (path, index) => index > 0 && comparePaths(paths[index - 1] as string, path) >= 0
    );
    expect(notAscending).toEqual([]);
  });

  // A bare substring test on the username is undiscriminating: the CI user is named `runner`,
  // which every closure path legitimately contains (`dist/bin/pbuilder-runner.js`). The leak
  // this guards against is an ABSOLUTE path escaping into the manifest, so the identity is
  // tested where it could actually appear — as a path segment — plus the two roots that carry it.
  it("REQ-RMD-05.1.1: the manifest bytes carry no cwd, no home directory and no username segment", () => {
    expect(manifestRaw).not.toContain(process.cwd());
    expect(manifestRaw).not.toContain(homedir());
    const username = userInfo().username;
    const paths = (JSON.parse(manifestRaw) as RunnerManifest).files.map((file) => file.path);
    expect(findUsernamePathSegmentViolations(paths, username)).toEqual([]);
  });
});

describe("FIT-42 S-002 — the closure's own bytes are line-ending and BOM clean", () => {
  // Memoized like derivedFromDistDir above: both call sites below read the same static,
  // never-mutated file bytes, so one disk read replaces what used to be two.
  let closureFileBytesCache: Array<{ path: string; bytes: Uint8Array }> | undefined;
  function closureFileBytes(): Array<{ path: string; bytes: Uint8Array }> {
    if (closureFileBytesCache === undefined) {
      const files: Array<{ path: string; bytes: Uint8Array }> = [];
      for (const node of derivedFromDistDir().nodes) {
        files.push({ path: `dist/${node}`, bytes: readFileSync(join(distDir, node)) });
        const source = join(PROJECT_ROOT, "src", node.replace(/\.js$/, ".ts"));
        if (existsSync(source)) files.push({ path: `src/${node}`, bytes: readFileSync(source) });
      }
      closureFileBytesCache = files;
    }
    return closureFileBytesCache;
  }

  it("REQ-RMD-03.2: no emitted closure file contains a CRLF pair", () => {
    const emitted = closureFileBytes().filter(({ path }) => path.startsWith("dist/"));
    expect(emitted.length).toBe(36);
    expect(findCrlfOffenders(emitted)).toEqual([]);
  });

  it("REQ-RMD-03.4: no closure source or emitted file begins with a UTF-8 BOM", () => {
    const files = closureFileBytes();
    expect(files.filter(({ path }) => path.startsWith("src/")).length).toBeGreaterThan(0);
    expect(findBomOffenders(files)).toEqual([]);
  });
});

// Every mutating Tier-B case operates on its own copy. The real memoized dist/ is read by
// FIT-04, FIT-14, the dist-runner e2e and this file's own digest checks — mutating it would
// corrupt a tree nothing rebuilds within one `bun test` process.
// Copies come from a snapshot taken ONCE in beforeAll, not from the live dist/: another
// test file's unmemoized `bun run build` deletes and rebuilds the real tree mid-suite, and
// a body-time read of it would race that rebuild five separate times.
function copyPackageRootTo(root: string): string {
  mkdirSync(root, { recursive: true });
  cpSync(join(pristineRoot, "dist"), join(root, "dist"), { recursive: true });
  cpSync(join(pristineRoot, "package.json"), join(root, "package.json"));
  return root;
}

function copiedPackageRoot(): string {
  return copyPackageRootTo(scratchRoot());
}

function runGenerator(root: string, extraEnv?: Record<string, string>): ReturnType<typeof spawnSync> {
  return spawnSync("bun", ["scripts/generate-runner-manifest.ts", root], {
    cwd: PROJECT_ROOT,
    encoding: "utf-8",
    env: extraEnv === undefined ? process.env : { ...process.env, ...extraEnv },
  });
}

const manifestIn = (root: string): string => join(root, "dist", MANIFEST_RELATIVE_PATH);

describe("FIT-42 S-002 — the manifest is deterministic", () => {
  it("REQ-RMD-01.1: two consecutive generator runs on an unchanged tree agree byte for byte", () => {
    const root = copiedPackageRoot();
    expect(runGenerator(root).status).toBe(0);
    const first = readFileSync(manifestIn(root), "utf-8");
    expect(runGenerator(root).status).toBe(0);
    expect(readFileSync(manifestIn(root), "utf-8")).toBe(first);
  }, 30_000);

  it("REQ-RMD-02.1: a root whose path holds a space and a non-ASCII segment yields the canonical bytes", () => {
    const root = copyPackageRootTo(join(scratchRoot(), "prüf ung"));
    expect(root).toMatch(/ /);
    expect(root).toMatch(/[^\x20-\x7e]/);

    expect(runGenerator(root).status).toBe(0);
    expect(readFileSync(manifestIn(root), "utf-8")).toBe(manifestRaw);
  }, 30_000);
});

describe("FIT-42 S-002 — tampering is localised to the file that changed", () => {
  // RP-1.
  it("REQ-RMD-04.1: appending one byte to a copied session.js changes exactly that record", () => {
    const root = copiedPackageRoot();
    expect(runGenerator(root).status).toBe(0);
    const before = JSON.parse(readFileSync(manifestIn(root), "utf-8")) as RunnerManifest;

    appendFileSync(join(root, "dist/bounded-contexts/authoring/domain/aggregates/session/session.js"), "\n");
    expect(runGenerator(root).status).toBe(0);
    const after = JSON.parse(readFileSync(manifestIn(root), "utf-8")) as RunnerManifest;

    expect(after.files.length).toBe(before.files.length);
    expect(after.files.map((r) => r.path)).toEqual(before.files.map((r) => r.path));
    const changed = after.files.filter(
      (record, index) => record.sha256 !== (before.files[index] as { sha256: string }).sha256
    );
    expect(changed.map((record) => record.path)).toEqual(["dist/bounded-contexts/authoring/domain/aggregates/session/session.js"]);
  }, 30_000);
});

describe("FIT-42 S-002 — the generator fails closed and leaves nothing behind", () => {
  // Invoked DIRECTLY, never through the build wrapper: the `prebuild` clean would delete the
  // prepared manifest before the generator ran, making the assertion vacuous.
  it("REQ-BPI-02.1: a violating tree that already holds a manifest ends with no manifest", () => {
    const root = copiedPackageRoot();
    expect(runGenerator(root).status).toBe(0);
    expect(existsSync(manifestIn(root))).toBe(true);

    appendFileSync(join(root, "dist/bounded-contexts/authoring/domain/valueobjects/wire.js"), 'import "ts-morph";\n');
    const result = runGenerator(root);

    expect(result.status).not.toBe(0);
    expect(existsSync(manifestIn(root))).toBe(false);
  }, 30_000);

  // Permission-dependent by SUBJECT (chmod(0o000) does not deny root), so there is no
  // permission-independent leg to keep — but the state is recorded rather than silently skipped.
  it("REQ-BPI-02.2: the unreadable-file check's active state follows the real uid, recorded not assumed", () => {
    warnIfPermissionChecksInactive("REQ-BPI-02.2 unreadable closure file");
    expect(RUNNING_AS_ROOT).toBe(process.getuid?.() === 0);
  });

  it.skipIf(RUNNING_AS_ROOT)(
    "REQ-BPI-02.2: an unreadable closure file leaves no file at all at the manifest path",
    () => {
      const root = copiedPackageRoot();
      rmSync(manifestIn(root), { force: true });
      chmodSync(join(root, "dist/bounded-contexts/authoring/domain/aggregates/session/session.js"), 0o000);

      const result = runGenerator(root);

      expect(result.status).not.toBe(0);
      expect(existsSync(manifestIn(root))).toBe(false);
    }
  );
});

// JD finding 4: an `as { version: string }` assertion let a versionless package.json produce
// a manifest silently missing `packageVersion` — no non-zero exit, no stderr line. These prove
// the guard actually fails the build instead of trusting the assertion.
describe("FIT-42 S-002 — the generator fails closed on an invalid package.json#version", () => {
  function withVersion(root: string, version: unknown): void {
    const packageJsonPath = join(root, "package.json");
    const pkg = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as Record<string, unknown>;
    if (version === undefined) {
      delete pkg.version;
    } else {
      pkg.version = version;
    }
    writeFileSync(packageJsonPath, JSON.stringify(pkg));
  }

  it("REQ-RME-07.1: package.json with no `version` field fails closed and removes a pre-existing manifest", () => {
    const root = copiedPackageRoot();
    expect(runGenerator(root).status).toBe(0);
    expect(existsSync(manifestIn(root))).toBe(true);

    withVersion(root, undefined);
    const result = runGenerator(root);

    expect(result.status).not.toBe(0);
    expect(existsSync(manifestIn(root))).toBe(false);
  }, 30_000);

  // Triangulates the non-string class with ONE representative (a number): `undefined` above
  // and a number both fail `typeof version !== "string"` the same way, so this is not
  // re-asserting the same branch — it proves the guard rejects the type, not just absence.
  it("REQ-RME-07.1: a non-string `version` (a number) fails closed and removes a pre-existing manifest", () => {
    const root = copiedPackageRoot();
    expect(runGenerator(root).status).toBe(0);
    expect(existsSync(manifestIn(root))).toBe(true);

    withVersion(root, 2);
    const result = runGenerator(root);

    expect(result.status).not.toBe(0);
    expect(existsSync(manifestIn(root))).toBe(false);
  }, 30_000);

  // A distinct branch from "non-string": typeof is "string" but the value is empty, so a
  // `typeof !== "string"` check alone would let it through.
  it("REQ-RME-07.1: an empty-string `version` fails closed and removes a pre-existing manifest", () => {
    const root = copiedPackageRoot();
    expect(runGenerator(root).status).toBe(0);
    expect(existsSync(manifestIn(root))).toBe(true);

    withVersion(root, "");
    const result = runGenerator(root);

    expect(result.status).not.toBe(0);
    expect(existsSync(manifestIn(root))).toBe(false);
  }, 30_000);

  // REQ-DGN-01.1 (S-004): a version failure gets its OWN rule — never `unreadable-file`. The
  // file WAS read; its content (a missing/empty `version` field) is structurally invalid.
  it("REQ-RME-07.1 / REQ-DGN-01.1: the failure names package.json and the missing version concretely on stderr", () => {
    const root = copiedPackageRoot();
    withVersion(root, undefined);
    const result = runGenerator(root);

    expect(result.stderr).toBe(
      [
        "runner-manifest: src/package.json — package.json#version is missing, non-string, or empty.",
        '  found: package.json is missing a non-empty "version" field (found: undefined)     (emitted: dist/package.json)',
        "  rule:  Zero silent skips — packageVersion must be a non-empty string, and a version failure is never misreported as an unreadable file: the file WAS read, its content is structurally invalid.",
        '  why:   package.json is missing a non-empty "version" field (found: undefined) — the engine needs packageVersion to tell a version mismatch apart from an integrity mismatch (REQ-RME-07.1); a manifest missing it, or built from a version that was never genuinely there, would misattribute a future failure.',
        '  fix:   set a non-empty "version" string in package.json.',
        "",
        "No manifest was written; dist/runner-manifest.json does not exist.",
        "",
      ].join("\n")
    );
  }, 30_000);
});

// Reads go through the beforeAll snapshot, never the live dist/: another file's unmemoized
// build deletes and rebuilds the real tree mid-suite.
const snapshotDist = (): string => join(pristineRoot, "dist");

// Same memoization as derivedFromDistDir: snapshotDist() is one static, never-mutated tree
// for the whole file, and every consumer below only reads the result.
let snapshotDerivation: ClosureDerivation | undefined;
function derivedFromSnapshot(): ClosureDerivation {
  if (snapshotDerivation === undefined) {
    snapshotDerivation = freezeDerivation(deriveRunnerClosure(snapshotDist(), ENTRY_RELATIVE_PATH));
  }
  return snapshotDerivation;
}

describe("FIT-42 S-003 — the real tree honours Constraints 2, 4 and 5", () => {
  it("REQ-CST-03.3: exactly one dynamic import() in the closure, and it is in the runner-hosting runner.js", () => {
    const counts = derivedFromSnapshot()
      .nodes.map((node) => ({
        node,
        count: readSpecifiers(join(snapshotDist(), node)).dynamicImportCount,
      }))
      .filter(({ count }) => count > 0);
    expect(counts).toEqual([{ node: SANCTIONED_DYNAMIC_IMPORT_FILE, count: 1 }]);
  });

  it("REQ-CST-03.3: the sanctioned site carries the SANCTIONED-FACTORY-IMPORT marker in source", () => {
    const source = readFileSync(join(PROJECT_ROOT, "src/bounded-contexts/runner-hosting/infrastructure/in/runner.ts"), "utf-8");
    expect(source).toContain("SANCTIONED-FACTORY-IMPORT");
  });

  // Titled against the admission mechanism, not the retired text-matching deny-scan — the
  // wording REQ-CST-04.3's MODIFIED block exists to stop (W-10b).
  it("REQ-CST-04.3: capability-admission classification reports zero violations against the real closure", () => {
    expect([...derivedFromSnapshot().violations]).toEqual([]);
  });

  // Non-vacuity: the anchored file really does hold createRequire references, so "no violations"
  // above is an exemption working, not a file that happens to be clean. Counted by AST identifier
  // occurrence and pinned EXACTLY (REQ-CST-04.3's own MODIFIED text; never a substring count,
  // never a threshold — R1-10). The real anchor carries 10 substring hits, 8 of them inside
  // comments, and exactly 2 identifier occurrences.
  it("REQ-CST-04.3: the anchored probe genuinely references createRequire and is not flagged", () => {
    const probe = readFileSync(join(snapshotDist(), CREATE_REQUIRE_ANCHOR_FILE), "utf-8");
    expect(astIdentifierOccurrences(probe, "createRequire")).toBe(2);
    const flagged = derivedFromSnapshot().violations.filter(
      (violation) => violation.file === CREATE_REQUIRE_ANCHOR_FILE
    );
    expect(flagged).toEqual([]);
  });

  it("REQ-CST-05.1: no package.json sits between the runner entry and the package root", () => {
    expect(findIntermediatePackageJsons(pristineRoot, `dist/${ENTRY_RELATIVE_PATH}`)).toEqual([]);
    expect(existsSync(join(snapshotDist(), "package.json"))).toBe(false);
    expect(existsSync(join(snapshotDist(), "bin/package.json"))).toBe(false);
  });
});

describe("FIT-42 S-003 — the closure graph is the one the sources describe", () => {
  const relativeOnly = (specifiers: readonly string[]): string[] =>
    specifiers.filter((specifier) => specifier.startsWith("./") || specifier.startsWith("../"));

  function emitComparison(): EmitComparisonEntry[] {
    return derivedFromSnapshot().nodes.map((node) => {
      const source = readSpecifiers(join(PROJECT_ROOT, "src", node.replace(/\.js$/, ".ts")));
      return {
        path: node,
        emitted: relativeOnly(readSpecifiers(join(snapshotDist(), node)).staticSpecifiers),
        source: relativeOnly(source.staticSpecifiers),
        sourceTypeOnly: relativeOnly(source.typeOnlyStatic),
      };
    });
  }

  it("REQ-BDI-02.1: every closure file's specifier multiset survives emission unchanged", () => {
    const entries = emitComparison();
    expect(entries.length).toBe(36);
    expect(findGraphEmitMismatches(entries)).toEqual([]);
  });

  // BDI-02.2 by name: both carry type-only imports, which is exactly the erasure that would
  // false-alarm a naive dist-vs-src comparison.
  it("REQ-BDI-02.2: session.ts and stdio-engine-client.ts carry type-only imports and are not flagged", () => {
    const named = emitComparison().filter((entry) =>
      ["bounded-contexts/authoring/domain/aggregates/session/session.js", "acl/irwire/stdio-engine-client.js"].includes(entry.path)
    );
    expect(named.map((entry) => entry.path).sort()).toEqual([
      "acl/irwire/stdio-engine-client.js",
      "bounded-contexts/authoring/domain/aggregates/session/session.js",
    ]);
    expect(named.every((entry) => entry.sourceTypeOnly.length > 0)).toBe(true);
    expect(findGraphEmitMismatches(named)).toEqual([]);
  });

  // REQ-PTH-01.6: the real package.json#scripts, real closure path set — sibling positive
  // (non-vacuity) for the resolution-based mechanism, same fixture REQ-BDI-01.1 already
  // exercises.
  it("REQ-BDI-01.1 / REQ-PTH-01.6: every bundler target in package.json#scripts lands outside the closure", () => {
    const scripts = (
      JSON.parse(readFileSync(join(PROJECT_ROOT, "package.json"), "utf-8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    const targets = findBundlerTargets(scripts);
    const closurePaths = derivedFromSnapshot().nodes.map(
      (node) => `dist/${node}`
    );

    // Non-vacuous: the codegen bundle IS a real target and IS correctly judged outside.
    expect(targets.map((target) => target.target)).toContain("dist/bin/pbuilder-codegen.js");
    expect(closurePaths).not.toContain("dist/bin/pbuilder-codegen.js");
    expect(findDisjointnessViolations(targets, closurePaths)).toEqual([]);
    expect(findUnclassifiableBundlerConstructs(scripts)).toEqual([]);
  });

  it("REQ-BDI-03.1: the derived graph shows no drift against the committed baseline", () => {
    const observed = derivedFromSnapshot();
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf-8")) as ClosureBaseline;
    const drift = diffClosureBaseline(observed, baseline);
    expect(baseline.edges.length).toBeGreaterThan(0);
    // On failure, the instructional drift message (added node/edge, how to reconcile) IS the
    // assertion's own failure output — not just a bare boolean a maintainer has to decode.
    const drifted = hasDrift(drift);
    expect(
      drifted,
      drifted
        ? renderBaselineDrift(drift, {
            observed: observed.nodes.length,
            baseline: baseline.nodes.length,
          })
        : undefined
    ).toBe(false);
  });
});

describe("FIT-42 S-003 — the one real-tree negative, and the epilogue each tool prints", () => {
  // RP-4's Tier-B half. QA's tier rule allows exactly one real-tree negative; the other
  // eleven red-proofs are synthetic, in the negative file.
  it("REQ-CST-01.1: a bare specifier planted in a copied real tree fails, naming the src file", () => {
    const root = copiedPackageRoot();
    appendFileSync(join(root, "dist/bounded-contexts/authoring/domain/valueobjects/wire.js"), 'import { Project } from "ts-morph";\n');

    const result = runGenerator(root);
    const stderr = result.stderr as unknown as string;

    expect(result.status).not.toBe(0);
    expect(existsSync(manifestIn(root))).toBe(false);
    expect(stderr).toBe(
      [
        "runner-manifest: src/bounded-contexts/authoring/domain/valueobjects/wire.ts — bare specifier in the runner closure.",
        '  found: import { Project } from "ts-morph";     (emitted: dist/bounded-contexts/authoring/domain/valueobjects/wire.js:29)',
        "  rule:  Constraint 3 — no bare third-party specifier inside the closure.",
        "  why:   \"ts-morph\" resolves into node_modules/, which the manifest does not cover, so it would execute unverified during the bootstrap.",
        '  fix:   move the code that needs "ts-morph" behind the factory import, or into a module outside the runner closure (src/commons/**, src/dialects/**). If the runner must genuinely depend on it, the closure contract has changed — read docs/runner-integrity-invariants.md#constraint-3 and agree it with the engine before regenerating any baseline.',
        "",
        "No manifest was written; dist/runner-manifest.json does not exist.",
        "",
      ].join("\n")
    );
  }, 30_000);

  it("REQ-CST-06.1: the baseline writer's failure names the baseline, never the manifest", () => {
    const root = copiedPackageRoot();
    mkdirSync(join(root, "test/fitness"), { recursive: true });
    appendFileSync(join(root, "dist/bounded-contexts/authoring/domain/valueobjects/wire.js"), 'import { Project } from "ts-morph";\n');

    const result = spawnSync("bun", ["scripts/regen-closure-baseline.ts", root], {
      cwd: PROJECT_ROOT,
      encoding: "utf-8",
    });
    const stderr = result.stderr as unknown as string;

    expect(result.status).not.toBe(0);
    expect(stderr).toBe(
      [
        "regen-closure-baseline: refusing to write a baseline from a tree that cannot build.",
        "",
        "runner-manifest: src/bounded-contexts/authoring/domain/valueobjects/wire.ts — bare specifier in the runner closure.",
        '  found: import { Project } from "ts-morph";     (emitted: dist/bounded-contexts/authoring/domain/valueobjects/wire.js:29)',
        "  rule:  Constraint 3 — no bare third-party specifier inside the closure.",
        "  why:   \"ts-morph\" resolves into node_modules/, which the manifest does not cover, so it would execute unverified during the bootstrap.",
        '  fix:   move the code that needs "ts-morph" behind the factory import, or into a module outside the runner closure (src/commons/**, src/dialects/**). If the runner must genuinely depend on it, the closure contract has changed — read docs/runner-integrity-invariants.md#constraint-3 and agree it with the engine before regenerating any baseline.',
        "",
        "No baseline was written; test/fitness/runner-closure-graph-baseline.json is unchanged.",
        "",
      ].join("\n")
    );
  }, 30_000);
});

// ===========================================================================================
// S-001 — capability-admission property (ADR-0079/0080). FIT-CAP-TOTALITY,
// FIT-MANIFEST-BYTE-NEUTRAL, and the exact-membership pins REQ-CAP-01.4/.5 + REQ-CAP-04.4/.5/.6
// demand.
// ===========================================================================================

describe("FIT-42 S-001 — the closed unions are pinned by exact membership", () => {
  it("REQ-CAP-01.4: the SurfaceNodeKind union is exactly the pinned five-member set", () => {
    const kinds: string[] = [...SURFACE_NODE_KINDS].sort();
    expect(kinds).toEqual(["callee", "member-path", "meta-property", "module-specifier", "value-reference"].sort());
  });

  it("REQ-CAP-01.5: the surface exclusions (E1-E4) are exactly the pinned four-member set", () => {
    const exclusions: string[] = [...SURFACE_EXCLUSIONS].sort();
    expect(exclusions).toEqual(["declaration-name", "jsdoc-rooted", "property-name", "type-position"].sort());
  });

  it("REQ-CAP-01.6 [red-proof]: silently narrowing the union or widening an exclusion is caught", () => {
    // (a) a SurfaceNodeKind union with one member silently removed keeps totality trivially
    // true (the surface just shrinks with it) — the exact-membership assertion above is what
    // catches the narrowing, not the totality count.
    const narrowed = new Set([...SURFACE_NODE_KINDS]);
    narrowed.delete("member-path");
    expect(narrowed.size).toBe(SURFACE_NODE_KINDS.size - 1);
    expect(() => {
      const kinds: string[] = [...narrowed].sort();
      expect(kinds).toEqual([...SURFACE_NODE_KINDS].sort());
    }).toThrow();

    // (b) an exclusion table with a fifth, unauthorised entry silently added.
    const widened = new Set([...SURFACE_EXCLUSIONS, "computed-access"]);
    expect(widened.size).toBe(SURFACE_EXCLUSIONS.size + 1);
    expect(() => {
      const exclusions: string[] = [...widened].sort();
      expect(exclusions).toEqual([...SURFACE_EXCLUSIONS].sort());
    }).toThrow();
  });

  // REQ-PRM-01.1: the exact set, verbatim from the signed scenario text.
  it("REQ-PRM-01.1: the denied-primitive register is exactly the pinned 11-member set", () => {
    expect([...DENIED_CAPABILITY_PRIMITIVES].sort()).toEqual(
      [
        "eval",
        "Function",
        "createRequire",
        "Bun.plugin",
        "process.binding",
        "node:vm",
        "node:child_process",
        "node:worker_threads",
        "WebAssembly",
        "module.register",
        "module.registerHooks",
      ].sort()
    );
  });

  // REQ-CAP-04.4: probe-verified against the REAL runner closure on THIS branch (23 files,
  // 423 call/`new` sites) — 21 distinct free identifiers, not design.md's originally
  // probe-recorded 22. Traced and reconciled: design.md's probe ran at HEAD e6dcde2; two
  // closure files (core/context.ts, core/wire.ts) since gained JSDoc-comment-only byte edits
  // (unrelated template-syntax doc updates, `git diff e6dcde2 HEAD`, verified — zero AST/
  // identifier-surface change), which cannot move an identifier count. The count itself was
  // re-derived here via a scope-chain walk cross-checked against a raw `rg` scan of every
  // closure file for common global names (Math, TypeError, RangeError, WeakMap, BigInt,
  // Bun, …) — none appear in real (non-comment, non-string) code. 21 is this branch's true,
  // verified count; flagged for the owner to reconcile design.md's prose (a documentation
  // drift, not an implementation defect — see this slice's apply-progress note).
  it("REQ-CAP-04.4: ADMITTED_GLOBALS matches its pinned 21-member list exactly", () => {
    expect([...ADMITTED_GLOBALS].sort()).toEqual(
      [
        "Array",
        "Buffer",
        "Date",
        "Error",
        "JSON",
        "Map",
        "Number",
        "Object",
        "Promise",
        "Reflect",
        "Set",
        "String",
        "Symbol",
        "SyntaxError",
        "URL",
        "clearTimeout",
        "console",
        "globalThis",
        "process",
        "setTimeout",
        "undefined",
      ].sort()
    );
  });

  it("REQ-CAP-04.4: ADMITTED_NODE_SURFACES matches its pinned 6-module list exactly", () => {
    expect([...ADMITTED_NODE_SURFACES.keys()].sort()).toEqual(
      ["node:async_hooks", "node:console", "node:fs", "node:module", "node:path", "node:url"].sort()
    );
  });

  // node:fs admits reads only. lstatSync is the read that does not follow a final symlink, which
  // the scaffold walk needs to tell a symlink from what it points at.
  it("REQ-CAP-04.4: node:fs admits exactly its pinned read-only names", () => {
    expect([...ADMITTED_NODE_SURFACES.get("node:fs")!].sort()).toEqual(
      ["existsSync", "lstatSync", "readFileSync", "readdirSync", "realpathSync", "statSync"].sort()
    );
  });

  // REQ-CAP-04.6, plan-verify iteration-2/3: 30-member set, not design.md's originally
  // probe-recorded 28 — same e6dcde2-vs-HEAD provenance note as ADMITTED_GLOBALS above (the
  // two JSDoc-only diffs cannot move a member-path count either). Cross-checked directly
  // against `rg -n 'process\.'` over the 23 real closure files: exactly 8 distinct
  // `process.*` paths are referenced in real (non-comment) code, matching this table's own
  // `process.*` subset one for one.
  it("REQ-CAP-04.6: ADMITTED_MEMBER_PATHS matches its pinned 30-member list exactly", () => {
    expect([...ADMITTED_MEMBER_PATHS].sort()).toEqual(
      [
        "Array.isArray",
        "Buffer.alloc",
        "Buffer.byteLength",
        "Buffer.concat",
        "Buffer.from",
        "Buffer.isBuffer",
        "JSON.parse",
        "JSON.stringify",
        "Number.MAX_SAFE_INTEGER",
        "Number.isInteger",
        "Object.defineProperty",
        "Object.entries",
        "Object.getPrototypeOf",
        "Object.hasOwn",
        "Object.keys",
        "Object.prototype",
        "Promise.allSettled",
        "Promise.race",
        "Promise.resolve",
        "Reflect.get",
        "Symbol.for",
        "console.warn",
        "process.argv.slice",
        "process.cwd",
        "process.exit",
        "process.stderr",
        "process.stderr.write",
        "process.stdin",
        "process.stdout",
        "process.stdout.write.bind",
      ].sort()
    );
  });
});

describe("FIT-42 S-001 — FIT-CAP-TOTALITY: classified-node count equals present-node count", () => {
  // An INDEPENDENT raw count of capability-surface-shaped nodes, deliberately implemented as
  // a single flat pass (never delegating to enumerateCapabilitySurface's own two-phase
  // callee-then-leftover walk) so a mutant that silently narrows the real enumerator cannot
  // also narrow this count the same way. Mirrors E1-E4 by hand rather than importing the
  // production exclusion predicates.
  function isStructurallyExcluded(id: Node): boolean {
    const parent = id.getParent();
    if (!parent) return true;
    if (Node.isVariableDeclaration(parent) && parent.getNameNode() === id) return true;
    if (Node.isBindingElement(parent) && (parent.getNameNode() === id || parent.getPropertyNameNode() === id)) return true;
    if (Node.isParameterDeclaration(parent) && parent.getNameNode() === id) return true;
    if (Node.isFunctionDeclaration(parent) && parent.getNameNode() === id) return true;
    if (Node.isClassDeclaration(parent) && parent.getNameNode() === id) return true;
    if (Node.isImportSpecifier(parent) || Node.isImportClause(parent) || Node.isNamespaceImport(parent)) return true;
    if (Node.isExportSpecifier(parent) && parent.getExportDeclaration().getModuleSpecifier() !== undefined) return true;
    if (Node.isCatchClause(parent)) return true;
    if (Node.isPropertyDeclaration(parent) && parent.getNameNode() === id) return true;
    if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) return true;
    if (Node.isPropertyAssignment(parent) && parent.getNameNode() === id) return true;
    // A SHORTHAND property name is NOT excluded: `{ process }` has no enclosing access to stand
    // in as the surface node, so the name itself is the reference.
    if (Node.isPropertySignature(parent) && parent.getNameNode() === id) return true;
    if (Node.isMethodDeclaration(parent) && parent.getNameNode() === id) return true;
    if (Node.isMethodSignature(parent) && parent.getNameNode() === id) return true;
    if (Node.isGetAccessorDeclaration(parent) && parent.getNameNode() === id) return true;
    if (Node.isSetAccessorDeclaration(parent) && parent.getNameNode() === id) return true;
    if (parent.getKind() === SyntaxKind.MetaProperty) return true;
    if (id.getFirstAncestorByKind(SyntaxKind.JSDoc) !== undefined) return true;
    if (id.getFirstAncestorByKind(SyntaxKind.JSDocTag) !== undefined) return true;
    if (id.getFirstAncestorByKind(SyntaxKind.TypeReference) !== undefined) return true;
    return false;
  }

  function independentSurfaceCount(sourceFile: SourceFile): number {
    let count = 0;
    for (const d of sourceFile.getImportDeclarations()) {
      if (d.getModuleSpecifierValue().startsWith("node:")) count++;
    }
    for (const d of sourceFile.getExportDeclarations()) {
      const v = d.getModuleSpecifierValue();
      if (v !== undefined && v.startsWith("node:")) count++;
    }
    count += sourceFile.getDescendantsOfKind(SyntaxKind.MetaProperty).length;

    const callees = new Set<Node>();
    for (const call of [
      ...sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression),
      ...sourceFile.getDescendantsOfKind(SyntaxKind.NewExpression),
    ]) {
      if (Node.isCallExpression(call) && call.getExpression().getKind() === SyntaxKind.ImportKeyword) continue;
      callees.add(call.getExpression());
    }
    // A tagged template's TAG is a callee: `` C`return process.version` `` invokes C.
    for (const tagged of sourceFile.getDescendantsOfKind(SyntaxKind.TaggedTemplateExpression)) {
      callees.add(tagged.getTag());
    }
    count += callees.size;

    // A node is "consumed by a callee" only if it is a LINK IN THE CALLEE'S OWN CHAIN — the
    // callee expression itself, or (walking down through non-computed member accesses) one
    // of its own property-access segments and their root identifier. NEVER an ARGUMENT
    // reached by walking further up through an enclosing call — `createRequire(anchorUrl)`
    // nested inside the callee `createRequire(anchorUrl).resolve` must not swallow
    // `anchorUrl` (an argument, not part of the callee chain).
    // A chain link is `a.b` OR `a[b]`: both are member accesses, so both are chain links for
    // the purpose of "what is one surface node".
    const linkBase = (node: Node): Node | undefined =>
      Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node) ? node.getExpression() : undefined;

    const consumedByCallee = new Set<Node>();
    for (const callee of callees) {
      let cur: Node = callee;
      for (let base = linkBase(cur); base !== undefined; base = linkBase(cur)) {
        consumedByCallee.add(cur);
        cur = base;
      }
      consumedByCallee.add(cur);
    }
    const insideACallee = (node: Node): boolean => consumedByCallee.has(node);

    // Every remaining maximal member chain (member-path) or standalone Identifier
    // (value-reference) counts once — found via the SAME "maximal access, not itself inside an
    // already-counted callee" shape, but walked top-down over every access instead of bottom-up
    // per callee. The chain's ROOT need not be an identifier: `"".constructor.constructor` and
    // `this.g.eval` are member paths whose base is a literal / `this`.
    const countedRoots = new Set<Node>();
    for (const access of [
      ...sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression),
      ...sourceFile.getDescendantsOfKind(SyntaxKind.ElementAccessExpression),
    ]) {
      const parent = access.getParent();
      if (parent !== undefined && linkBase(parent) === access) continue;
      if (insideACallee(access)) continue;
      let root: Node = access;
      for (let base = linkBase(root); base !== undefined; base = linkBase(root)) root = base;
      if (Node.isIdentifier(root)) countedRoots.add(root);
      count++;
    }
    for (const id of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (isStructurallyExcluded(id)) continue;
      if (countedRoots.has(id)) continue;
      if (insideACallee(id)) continue;
      count++;
    }
    return count;
  }

  const project = new Project({ compilerOptions: { allowJs: true }, skipAddingFilesFromTsConfig: true });
  const parse = (path: string, source: string): SourceFile =>
    project.createSourceFile(path, source, { overwrite: true });

  const ADMITTED_VIA = ["local", "closure-import", "admitted-global", "admitted-builtin-surface", "exempt-anchor"];

  /**
   * The DISPOSITION half of totality: every surface node classifies into exactly one of
   * `{admitted, violation, unclassifiable}` AND the record is well-formed. `classified.length ===
   * surface.length` cannot express that — `Array.prototype.map` always returns an array of equal
   * length, so it is structurally incapable of failing (ADR-0080 anticipated exactly this).
   */
  function assertTotalDispositions(sourceFile: SourceFile, file: ClosurePath, isAnchorFile: boolean): void {
    resetAnchorExemptionLatch();
    const ctx = buildFileContext(sourceFile, { file, isAnchorFile });
    for (const node of enumerateCapabilitySurface(sourceFile)) {
      const disposition = classifySurfaceNode(node, ctx);
      if (disposition.kind === "admitted") {
        expect(ADMITTED_VIA).toContain(disposition.via);
      } else if (disposition.kind === "violation") {
        expect(VIOLATION_RULES).toContain(disposition.rule);
        expect(disposition.detail.length > 0).toBe(true);
      } else {
        expect(disposition.kind).toBe("unclassifiable");
        expect(disposition.detail.length > 0).toBe(true);
      }
    }
  }

  it("REQ-CAP-01.1: totality holds on the real closure — classified count equals an independent present count", () => {
    for (const node of derivedFromDistDir().nodes) {
      const absolute = join(distDir, node);
      const sourceFile = parse(absolute, readFileSync(absolute, "utf-8"));
      expect(enumerateCapabilitySurface(sourceFile).length).toBe(independentSurfaceCount(sourceFile));
      assertTotalDispositions(sourceFile, node, node === CREATE_REQUIRE_ANCHOR_FILE);
    }
  });

  // Totality on CLEAN files alone can never catch a divergence that only a violating or
  // unclassifiable node produces, and every one of the change's own red corpora is a file the
  // pass never saw. `fail-closed/` is deliberately absent: its fixtures are JSON fault-injection
  // recipes (a package.json override, a closure file to chmod), not JS source with a capability
  // surface — the property they carry is FIT-FAILCLOSED-BICONDITIONAL's, over the real closure
  // files this pass already covers.
  it("REQ-CAP-01.1: totality holds over the committed deny-scan/ and green/ corpora too", () => {
    const corpusDirs = [
      join(PROJECT_ROOT, "test/fixtures/red/runner-tripwires/deny-scan"),
      join(PROJECT_ROOT, "test/fixtures/red/runner-tripwires/green"),
    ];
    const files = corpusDirs.flatMap((dir) =>
      readdirSync(dir)
        .filter((name) => name.endsWith(".js"))
        .map((name) => join(dir, name))
    );
    expect(files.length).toBe(11);
    for (const absolute of files) {
      const sourceFile = parse(absolute, readFileSync(absolute, "utf-8"));
      expect(enumerateCapabilitySurface(sourceFile).length).toBe(independentSurfaceCount(sourceFile));
      assertTotalDispositions(sourceFile, "entry.js", false);
    }
  });

  it("REQ-CAP-01.2 [red-proof]: an ENUMERATOR that drops one SurfaceNodeKind is caught, naming the kind", () => {
    // ADR-0080 chose the enumerator/classifier split precisely because the detectable mutation
    // lives on the ENUMERATOR: a classifier mutation that routes a node to a pass path cannot
    // move `classified.length`. So the mutant is a shim over the real enumerator that silently
    // drops one kind — the exact shape of "an unrecognised node routed to silent pass" — and the
    // independent oracle is what notices. Every one of the five kinds is mutated in turn, against
    // a fixture that genuinely exercises it, so no kind is proven only by its siblings.
    const fixture = parse(
      "cap-0102-mutant-fixture.js",
      [
        'import { existsSync } from "node:fs";',    // module-specifier
        "export const here = import.meta.url;",      // meta-property
        "const local = 1;",
        'export const found = existsSync(".");',     // callee
        "export const out = process.stdout;",        // member-path
        "export const copy = local;",                // value-reference
      ].join("\n")
    );
    const present = independentSurfaceCount(fixture);
    expect(enumerateCapabilitySurface(fixture).length).toBe(present);

    for (const dropped of SURFACE_NODE_KINDS) {
      const ofKind = enumerateCapabilitySurface(fixture).filter((node) => node.kind === dropped);
      // Non-vacuity of the mutation: the fixture must actually exercise the kind being dropped,
      // or "the count fell" would prove nothing about that kind.
      expect(ofKind.length > 0).toBe(true);

      const mutantSurface = enumerateCapabilitySurface(fixture).filter((node) => node.kind !== dropped);
      expect(mutantSurface.length).toBe(present - ofKind.length);
      // The failure names the dropped kind and the classified-vs-present counts, which is what
      // REQ-CAP-01.2's THEN requires of it.
      expect(() => {
        expect(
          mutantSurface.length,
          `mutant enumerator dropped SurfaceNodeKind "${dropped}": classified ${mutantSurface.length} < present ${present}`
        ).toBe(present);
      }).toThrow(`mutant enumerator dropped SurfaceNodeKind "${dropped}"`);
    }
  });
});

describe("FIT-42 S-001 — FIT-MANIFEST-BYTE-NEUTRAL", () => {
  // The property is REPRODUCIBILITY OF THE DERIVATION, asserted as a RELATION between two
  // regenerations of the same tree — never equality against a recorded digest constant.
  //
  // A digest constant cannot express it. The manifest embeds `packageVersion` and package.json's
  // own sha256, so ANY version change falsifies the constant while the derivation is provably
  // unchanged. `publish.yml` stamps `0.0.0-dev.<sha>` and rebuilds BEFORE its suite gate, so a
  // standing constant made the hardened publish job permanently red — REQ-PPI-03.3 false in the
  // real workflow, the 0.1.0 release blocked, and the first person to hit it invited to add
  // `continue-on-error`, which is the outcome ruling 6 exists to prevent. It also made every
  // unrelated version bump pay a manual three-place re-pin (W-7). The relational form is what
  // design.md §7 specifies for the STANDING gate ("byte-reproducible from a fresh derivation");
  // the cross-tree sha comparison stays a one-shot SLICE gate, recorded in this change's
  // apply-progress rather than asserted here.
  function regenerateInto(root: string, mutate?: (root: string) => void): string {
    cpSync(distDir, join(root, "dist"), { recursive: true });
    cpSync(join(PROJECT_ROOT, "package.json"), join(root, "package.json"));
    mutate?.(root);
    const result = spawnSync("bun", ["scripts/generate-runner-manifest.ts", root], {
      cwd: PROJECT_ROOT,
      encoding: "utf-8",
    });
    expect(result.status).toBe(0);
    return readFileSync(join(root, "dist", MANIFEST_RELATIVE_PATH), "utf-8");
  }

  it("REQ-CAP-06.1: regenerating from the built tree reproduces the manifest's bytes exactly", () => {
    expect(regenerateInto(scratchRoot())).toBe(manifestRaw);
  });

  it("REQ-CAP-06.1: the relation is version-INVARIANT — it holds under publish.yml's own version stamp", () => {
    // publish.yml's real sequence: stamp `0.0.0-dev.<sha>`, rebuild, THEN gate on the suite. The
    // stamp is derived from the LIVE version so it is distinct from it whatever that version is —
    // including when the suite is itself running inside the publish job, already stamped.
    const stampedVersion = `0.0.0-dev.${manifest.packageVersion.replace(/\W/g, "").slice(-7).padStart(7, "0")}x`;
    const stamp = (root: string): void => {
      const path = join(root, "package.json");
      const manifestPackage = JSON.parse(readFileSync(path, "utf-8")) as { version: string };
      writeFileSync(path, `${JSON.stringify({ ...manifestPackage, version: stampedVersion }, null, 2)}\n`, "utf-8");
    };
    expect(stampedVersion).not.toBe(manifest.packageVersion);
    const stamped = regenerateInto(scratchRoot(), stamp);
    const stampedAgain = regenerateInto(scratchRoot(), stamp);

    // Reproducible under the stamp...
    expect(stampedAgain).toBe(stamped);
    // ...and not blind to it: the stamped manifest genuinely differs from the unstamped one, so
    // the invariance is a property of the RELATION, not of a gate that ignores the version.
    expect(stamped).not.toBe(manifestRaw);
    expect((JSON.parse(stamped) as RunnerManifest).packageVersion).toBe(stampedVersion);
  });

  it("REQ-CAP-06.1 [red-proof]: perturbing one closure file's bytes changes the regenerated manifest", () => {
    // Exercises the DERIVATION, not the hash function: the previous red-proof asserted only
    // `sha256(x + "\n") !== sha256(x)`, which is true of sha256 and says nothing about whether
    // the generator reads the bytes it claims to.
    const perturbedPath = `dist/${ENTRY_RELATIVE_PATH}`;
    const perturbed = regenerateInto(scratchRoot(), (root) => {
      appendFileSync(join(root, perturbedPath), "\n// perturbation\n", "utf-8");
    });
    expect(perturbed).not.toBe(manifestRaw);

    const before = (JSON.parse(manifestRaw) as RunnerManifest).files.find((f) => f.path === perturbedPath);
    const after = (JSON.parse(perturbed) as RunnerManifest).files.find((f) => f.path === perturbedPath);
    expect(before?.sha256 === after?.sha256).toBe(false);
  });
});

// ===========================================================================================
// S-003 — FIT-PATH-SPELLING-INVARIANCE (ADR-0081, design.md §6 TD-9): disjointness verdicts
// are invariant under spelling. A deterministic cross-product enumerator over the flag/path
// grammar, checked against Node's OWN `resolve`/`relative` semantics as an INDEPENDENT
// ground-truth oracle — same "two independently-implemented checks must agree" shape as
// FIT-CAP-TOTALITY, so a regression in the production `collides()` logic cannot also move
// the oracle it is being checked against.
// ===========================================================================================

describe("FIT-42 S-003 — FIT-PATH-SPELLING-INVARIANCE: disjointness verdicts are invariant under spelling", () => {
  const FLAGS = ["--outdir", "--outfile", "-o"] as const;

  // Representative path spellings spanning every escaping class this slice closes, plus
  // ordinary well-formed spellings — the committed grammar the enumerator tries every
  // candidate reading of.
  const PATH_SPELLINGS = [
    "dist/transport",
    "./dist/transport",
    ".//dist/transport",
    "dist/transport/",
    "../dist/transport",
    ".",
    "dist/transport/runner.js",
    "./dist/transport/runner.js",
    "dist/bin/pbuilder-codegen.js",
  ];

  const CLOSURE_PATHS = ["dist/bin/pbuilder-runner.js", "dist/transport/runner.js"];

  // Ground-truth oracle: Node's OWN `posix.relative` (never the production module's
  // `posix.resolve` + `startsWith` implementation, even though both ultimately call into
  // `node:path` — the INDEPENDENCE that matters is the comparison ALGORITHM, not the
  // underlying path-resolution primitive, matching QA TD-9's own framing).
  function groundTruthCollides(flag: string, target: string, closurePath: string): boolean {
    const resolvedTarget = posix.resolve("/", target);
    const resolvedClosurePath = posix.resolve("/", closurePath);
    const relative = posix.relative(resolvedTarget, resolvedClosurePath);
    if (flag !== "--outdir") return relative === "";
    return relative === "" || (!relative.startsWith("..") && !posix.isAbsolute(relative));
  }

  it("REQ-PTH-01: every candidate reading of every flag/path combination agrees with the ground-truth oracle", () => {
    const disagreements: string[] = [];
    for (const flag of FLAGS) {
      for (const target of PATH_SPELLINGS) {
        const targets = [{ script: "probe", flag, target }];
        for (const closurePath of CLOSURE_PATHS) {
          const productionVerdict =
            findDisjointnessViolations(targets, [closurePath]).length > 0;
          const oracleVerdict = groundTruthCollides(flag, target, closurePath);
          if (productionVerdict !== oracleVerdict) {
            disagreements.push(
              `flag=${flag} target="${target}" closurePath="${closurePath}": production=${productionVerdict} oracle=${oracleVerdict}`
            );
          }
        }
      }
    }
    expect(disagreements).toEqual([]);
  });

  it("REQ-PTH-01 [red-proof]: the oracle itself is not vacuous — it disagrees with a deliberately wrong verdict", () => {
    // Proves the comparison above can actually fail: a target that is NOT dist/transport
    // must NOT be reported as colliding with dist/transport/runner.js.
    const wrongVerdict = true; // dist/bin/pbuilder-codegen.js does not collide with dist/transport/runner.js
    const oracleVerdict = groundTruthCollides(
      "--outdir",
      "dist/bin/pbuilder-codegen.js",
      "dist/transport/runner.js"
    );
    expect(oracleVerdict).toBe(false);
    expect(oracleVerdict === wrongVerdict).toBe(false);
  });
});

// ===========================================================================================
// S-004 — REQ-RMD-01.2: locale independence, structural not behavioural. Retired (ruling 7):
// the LC_ALL child-process comparison this REQ used to run — Bun's default collator resolves
// en-US regardless of the locale env, so that scenario could never fail its own mutation
// (satisfied-in-intent only). Replaced by a source scan a planted mutation CAN fail.
// ===========================================================================================

describe("FIT-42 S-004 — REQ-RMD-01.2: no locale-sensitive API in the generator's source", () => {
  // Real transitive closure via readSpecifiers' own relative-import following — never a
  // hand-maintained file list that a future helper could silently fall outside of.
  function collectTransitiveScriptFiles(entryAbsolutePath: string): string[] {
    const visited = new Set<string>();
    const queue = [entryAbsolutePath];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      if (visited.has(current)) continue;
      visited.add(current);
      const { staticSpecifiers } = readSpecifiers(current);
      for (const specifier of staticSpecifiers) {
        if (specifier.startsWith("./") || specifier.startsWith("../")) {
          queue.push(join(dirname(current), specifier));
        }
      }
    }
    return [...visited];
  }

  function generatorSourceFiles(): Array<{ path: string; source: string }> {
    const entry = join(PROJECT_ROOT, "scripts/generate-runner-manifest.ts");
    return collectTransitiveScriptFiles(entry).map((absolutePath) => ({
      path: absolutePath.slice(PROJECT_ROOT.length + 1),
      source: readFileSync(absolutePath, "utf-8"),
    }));
  }

  it("REQ-RMD-01.2.1: the generator + its transitive helpers include no locale-sensitive API", () => {
    const files = generatorSourceFiles();
    // Non-vacuous: the transitive walk actually reaches more than just the entry file.
    expect(files.map((f) => f.path).sort()).toEqual(
      [
        "scripts/generate-runner-manifest.ts",
        "scripts/derive-runner-closure.ts",
        "scripts/capability-admission.ts",
        "src/bounded-contexts/authoring/domain/services/dialect-settings.ts",
        "src/bounded-contexts/authoring/domain/services/glob-match.ts",
        "src/bounded-contexts/authoring/domain/services/published-settings.ts",
        "src/bounded-contexts/authoring/domain/valueobjects/dialect-error.ts",
        "src/bounded-contexts/authoring/domain/valueobjects/parse-error.ts",
        "src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/settings.ts",
        "src/bounded-contexts/authoring/infrastructure/out/dialects/yaml/settings.ts",
      ].sort()
    );
    expect(findLocaleSensitiveApiUsage(files)).toEqual([]);
  });

  it("REQ-RMD-01.2.2 [red-proof]: a planted .localeCompare() call is caught, naming the file and line", () => {
    const files = [
      {
        path: "scripts/generate-runner-manifest.ts",
        source: ["const sorted = paths.sort((a, b) => a.localeCompare(b));", "export {};"].join("\n"),
      },
    ];
    expect(findLocaleSensitiveApiUsage(files)).toEqual([
      { path: "scripts/generate-runner-manifest.ts", line: 1, api: ".localeCompare(" },
    ]);
  });

  it("REQ-RMD-01.2.2 [red-proof]: Intl.Collator and the two toLocale*Case forms are each caught", () => {
    const files = [
      {
        path: "a.ts",
        source: ["const c = new Intl.Collator();", "x.toLocaleUpperCase();", "y.toLocaleLowerCase();"].join("\n"),
      },
    ];
    expect(findLocaleSensitiveApiUsage(files)).toEqual([
      { path: "a.ts", line: 1, api: "Intl.Collator" },
      { path: "a.ts", line: 2, api: ".toLocaleUpperCase(" },
      { path: "a.ts", line: 3, api: ".toLocaleLowerCase(" },
    ]);
  });
});
