/**
 * FIT-14: package-surface guard (REQ-FPS-02, Gap 11).
 *
 * Baseline-diff mechanism (FIT-04-style): a committed snapshot
 * `test/fitness/pkg-surface-baseline.json` records `{ exports, dependencies, files, bin,
 * shebang, tarball }` as of this change. This test REGENERATES the actual surface
 * (package.json fields + a real `bun pm pack --dry-run` listing + the shipped bin's first
 * line) and diffs it against the committed baseline — any drift (a changed export, an
 * unauthorized `dependencies` entry, a lost `files` entry, a missing shebang, or an
 * unexpected new tarball entry) fails, naming the delta.
 *
 * stage-5-first-dialect (REQ-FPS-02, V4): the baseline's `exports`/`dependencies` fields
 * were regenerated at this change to capture its OWN authorized growth — `./typescript`
 * (5th export entry) and `ts-morph` (first-ever runtime dependency, exact-pinned). The
 * zero-deps invariant this file's tests originally asserted becomes a ONE-deps invariant,
 * still closed (REQ-FPS-02.1) — asserted below against the pinned baseline, not "empty".
 *
 * Self-building via `ensureTscBuild()` so a bare `bun test` on a fresh checkout stays
 * green. It runs the SAME `bun run build` this file used to spawn unconditionally, but
 * memoized: an independent spawn re-runs `prebuild: rm -rf dist`, deleting the tree every
 * other `dist/`-reading file holds paths into, and the resulting failure is intermittent
 * and gets blamed on the wrong test.
 */
import { describe, it, expect, beforeAll } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ensureTscBuild } from "../support/shared-build.ts";

const PROJECT_ROOT = new URL("../../", import.meta.url).pathname;
const BASELINE_PATH = join(PROJECT_ROOT, "test/fitness/pkg-surface-baseline.json");

interface PkgSurfaceBaseline {
  main: string;
  exports: Record<string, { types: string; import: string }>;
  dependencies: Record<string, string>;
  files: string[];
  bin: Record<string, string>;
  shebang: string;
  tarball: string[];
}

beforeAll(() => {
  ensureTscBuild();
});

// Parses `bun pm pack --dry-run`'s "packed <size> <path>" lines into a sorted path list —
// the actual publishable tarball contents.
function parsePackedFileList(stdout: string): string[] {
  return stdout
    .split("\n")
    .filter((line) => line.startsWith("packed "))
    .map((line) => line.replace(/^packed\s+\S+\s+/, "").trim())
    .sort();
}

// Returns tarball paths present in `current` but absent from `baseline` — new entries a
// future change silently introduced (REQ-FPS-02.2: "no OTHER file... has newly entered").
function findNewTarballEntries(baseline: string[], current: string[]): string[] {
  const baselineSet = new Set(baseline);
  return current.filter((path) => !baselineSet.has(path));
}

// Returns tarball paths present in `baseline` but absent from `current` — entries that
// silently disappeared (a lost `files` entry is exactly this drift class).
function findMissingTarballEntries(baseline: string[], current: string[]): string[] {
  const currentSet = new Set(current);
  return baseline.filter((path) => !currentSet.has(path));
}

// REQ-FPS-07: positive credential-filename scan — asserted explicitly, never merely
// inferred from the baseline diff above (S-002.1).
const SECRET_FILENAME_PATTERNS: RegExp[] = [
  /(^|\/)\.env(\..+)?$/,
  /(^|\/)\.npmrc$/,
  /\.pem$/,
  /\.key$/,
  /(^|\/)\.netrc$/,
  /(^|\/)id_rsa/,
  /\.p12$/,
  /\.pfx$/,
  /(^|\/)credentials\.json$/,
];

function scanForSecrets(paths: string[]): string[] {
  return paths.filter((path) => SECRET_FILENAME_PATTERNS.some((pattern) => pattern.test(path)));
}

// REQ-FPS-07.3: credential shapes looked for in the content of every shipped file. A finding
// names the file and the pattern only, so a real secret never reaches the test output.
const SECRET_CONTENT_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: "private key header", pattern: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/ },
  { name: "npm token", pattern: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { name: "GitHub token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{80,255})\b/ },
  { name: "AWS access key", pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/ },
  { name: "npm _authToken line", pattern: /_authToken\s*=\s*(?!\\?\$\{[A-Za-z_]\w*\}[`"\x27;,)\s]*$)\S/m },
];

function scanContentForSecrets(files: Array<{ path: string; content: string }>): string[] {
  return files.flatMap(({ path, content }) =>
    SECRET_CONTENT_PATTERNS.filter(({ pattern }) => pattern.test(content)).map(({ name }) => `${path}: ${name}`)
  );
}

describe("FIT-14 — package surface guard (baseline diff)", () => {
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf-8")) as PkgSurfaceBaseline;
  const pkgJson = JSON.parse(readFileSync(join(PROJECT_ROOT, "package.json"), "utf-8")) as {
    main?: string;
    exports: PkgSurfaceBaseline["exports"];
    files: string[];
    bin: Record<string, string>;
    dependencies?: Record<string, string>;
  };

  // Computed once (S-002.1) and reused by the tarball-drift test below plus the new
  // REQ-PPH-05.2/REQ-FPS-07.1 checks — avoids a second redundant `bun pm pack --dry-run`.
  let freshTarball: string[] = [];
  beforeAll(() => {
    const result = spawnSync("bun", ["pm", "pack", "--dry-run"], { cwd: PROJECT_ROOT, encoding: "utf-8" });
    if (result.status !== 0) {
      throw new Error(
        `FIT-14: bun pm pack --dry-run failed.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`
      );
    }
    freshTarball = parsePackedFileList(result.stdout);
  });

  it("exports map is unchanged from the committed baseline (REQ-FPS-02.1)", () => {
    expect(pkgJson.exports).toEqual(baseline.exports);
  });

  // SDK #91: `main` is the ONLY field Bun's NODE_PATH leg consults, so an external
  // factory's ability to resolve this package rides on it. It is baselined here because
  // its ABSENCE is what broke, and an absent field is exactly what a surface guard that
  // only diffs present fields would let back in silently. FIT-47 proves the behaviour.
  it("main is unchanged from the committed baseline (SDK #91)", () => {
    expect(pkgJson.main).toEqual(baseline.main);
  });

  it("REQ-FPS-02.1: exports map is EXACTLY the eighteen authorized entries, no more, no less", () => {
    expect(Object.keys(pkgJson.exports).sort()).toEqual(
      [".", "./commons", "./conformance", "./dialect", "./testing", "./typescript", "./react", "./json", "./nestjs", "./angular", "./yaml", "./css", "./csharp", "./aspnet", "./msbuild", "./python", "./php", "./go"].sort()
    );
  });

  it("files field is unchanged from the committed baseline", () => {
    expect(pkgJson.files).toEqual(baseline.files);
  });

  it("bin field matches the committed baseline (the codegen and conformance bins, REQ-FPS-02.1, CA-13)", () => {
    expect(pkgJson.bin).toEqual(baseline.bin);
  });

  it("dependencies is unchanged from the committed baseline (REQ-FPS-02.1)", () => {
    expect(pkgJson.dependencies ?? {}).toEqual(baseline.dependencies);
  });

  it("REQ-FPS-02.1: dependencies are EXACTLY @ts-morph/common, jsonc-parser, postcss, saxes, ts-morph, web-tree-sitter, and yaml, each exact-pinned (no caret/tilde)", () => {
    const deps = pkgJson.dependencies ?? {};
    expect(Object.keys(deps)).toEqual(["@ts-morph/common", "jsonc-parser", "postcss", "saxes", "ts-morph", "web-tree-sitter", "yaml"]);
    for (const version of Object.values(deps)) expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  // RED-PROOF: a caret/tilde-ranged version would fail the exact-pin assertion above.
  it("[red-proof] a caret-ranged ts-morph version would fail the exact-pin pattern", () => {
    expect("^28.0.0").not.toMatch(/^\d+\.\d+\.\d+$/);
    expect("~28.0.0").not.toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("the shipped dist/bin artifact's first line is exactly the pinned shebang", () => {
    const distBin = readFileSync(join(PROJECT_ROOT, "dist/bin/pbuilder-codegen.js"), "utf-8");
    const firstLine = distBin.split("\n")[0];
    expect(firstLine).toEqual(baseline.shebang);
  });

  // CA-13: the conformance fixture runs under the Bun the runners use, never under Node.
  it("the shipped conformance bin's first line runs it under Bun", () => {
    const distBin = readFileSync(join(PROJECT_ROOT, "dist/bin/pbuilder-conformance.js"), "utf-8");
    expect(distBin.split("\n")[0]).toEqual("#!/usr/bin/env bun");
  });

  it("the publishable tarball contains no file beyond the committed baseline (REQ-FPS-02.2)", () => {
    const newEntries = findNewTarballEntries(baseline.tarball, freshTarball);
    const missingEntries = findMissingTarballEntries(baseline.tarball, freshTarball);

    expect(newEntries).toEqual([]);
    expect(missingEntries).toEqual([]);
  });

  it("REQ-PPH-05.2: the fresh build's tarball ships zero .d.ts.map entries", () => {
    expect(freshTarball.filter((path) => path.endsWith(".d.ts.map"))).toEqual([]);
  });

  it("REQ-PPH-06.1: the committed baseline's tarball ships zero .d.ts.map entries", () => {
    expect(baseline.tarball.filter((path) => path.endsWith(".d.ts.map"))).toEqual([]);
  });

  it("the committed baseline ships no dist/core/** entries (the kit barrel is gone)", () => {
    expect(baseline.tarball.filter((path) => path.startsWith("dist/core/"))).toEqual([]);
  });

  it("REQ-FPS-07.1: the fresh tarball listing is positively scanned and contains no secret-like filenames", () => {
    expect(scanForSecrets(freshTarball)).toEqual([]);
  });

  // RED-PROOF: a simulated tarball listing containing a .env file is caught (REQ-FPS-07.2).
  it("[red-proof] REQ-FPS-07.2: a simulated tarball listing containing a .env file is caught", () => {
    const simulated = [...freshTarball, ".env"];
    expect(scanForSecrets(simulated)).toEqual([".env"]);
  });

  it("REQ-FPS-07.3: no file in the fresh tarball holds content that looks like a credential", () => {
    const files = freshTarball.map((path) => ({ path, content: readFileSync(join(PROJECT_ROOT, path), "utf-8") }));
    expect(scanContentForSecrets(files)).toEqual([]);
  });

  // RED-PROOF: each credential shape in a simulated shipped file is caught, and the finding names
  // the file and the pattern, never the value. The fake values are built here, so no
  // credential-shaped literal sits in the repository.
  it("an _authToken value is exempt only when it is a whole ${NAME} reference", () => {
    const auth = `_auth${"Token"}`;
    const flagged = (value: string) => scanContentForSecrets([{ path: "f", content: `//h/:${auth}=${value}\n` }]).length;
    for (const value of ["${X}literal", "${", " ${", "${X", "abc${X}"]) expect(flagged(value)).toBe(1);
    for (const value of ["${NPM_TOKEN}", "\\${NPM_TOKEN}"]) expect(flagged(value)).toBe(0);
    expect(scanContentForSecrets([{ path: "f", content: `return `+"`//h/:"+`${auth}=\\${"$"}{NPM_TOKEN}`+"`;" }])).toEqual([]);
  });

  it("[red-proof] REQ-FPS-07.4: credential-shaped content is caught without echoing it", () => {
    const fakes: Array<[string, string]> = [
      ["private key header", `-----BEGIN ${"RSA "}PRIVATE KEY-----\nMIIE`],
      ["npm token", `"npm_${"a1B2".repeat(9)}"`],
      ["GitHub token", `token: gh${"p"}_${"Z9y8".repeat(9)}`],
      ["GitHub token", `github_${"pat"}_${"x".repeat(22)}_${"Y".repeat(59)}`],
      ["AWS access key", `key = AK${"IA"}${"Q".repeat(16)}`],
      ["npm _authToken line", `//registry.npmjs.org/:_auth${"Token"}=${"t".repeat(20)}`],
    ];
    for (const [pattern, content] of fakes) {
      const findings = scanContentForSecrets([{ path: "dist/leak.js", content: `const x = 1;\n${content}\n` }]);
      expect(findings).toEqual([`dist/leak.js: ${pattern}`]);
      expect(findings.join("\n")).not.toContain(content.slice(-12));
    }
  });

  it("the codegen bin's file is present in the tarball listing", () => {
    expect(baseline.tarball).toContain("dist/bin/pbuilder-codegen.js");
  });

  it("REQ-PMF-03: the runner manifest is a deliberately baselined member of the published surface", () => {
    expect(baseline.tarball).toContain("dist/runner-manifest.json");
  });

  // RED-PROOF: a simulated new tarball entry is detected as drift.
  it("[red-proof] a simulated new tarball file is flagged as a newly-entered file", () => {
    const simulatedCurrent = [...baseline.tarball, "dist/unexpected-leak.js"].sort();
    const newEntries = findNewTarballEntries(baseline.tarball, simulatedCurrent);
    expect(newEntries).toEqual(["dist/unexpected-leak.js"]);
  });

  // RED-PROOF: a simulated lost `files`-declared entry is detected as drift.
  it("[red-proof] a simulated missing tarball file is flagged as a lost entry", () => {
    const simulatedCurrent = baseline.tarball.filter((p) => p !== "dist/bin/pbuilder-codegen.js");
    const missingEntries = findMissingTarballEntries(baseline.tarball, simulatedCurrent);
    expect(missingEntries).toEqual(["dist/bin/pbuilder-codegen.js"]);
  });

  // RED-PROOF: an identical listing produces no drift.
  it("[red-proof] an unchanged listing produces no new or missing entries", () => {
    expect(findNewTarballEntries(baseline.tarball, baseline.tarball)).toEqual([]);
    expect(findMissingTarballEntries(baseline.tarball, baseline.tarball)).toEqual([]);
  });
});
