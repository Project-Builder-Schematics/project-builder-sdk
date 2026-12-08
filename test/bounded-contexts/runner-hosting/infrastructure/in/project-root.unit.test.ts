// sdk#99: the runner's messages name paths relative to the project root it is given with
// `--project-root`, so a runner started in an empty temporary directory (engine rule R-1)
// writes the same text as one started in the project. Without the flag the working
// directory stays the project root.

import { describe, it, expect, afterEach, spyOn } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { runRunner } from "../../../../../src/bounded-contexts/runner-hosting/infrastructure/in/runner.ts";
import { makeInProcessHost } from "../../../../support/in-process-host.ts";

const PROJECT_ROOT = realpathSync(fileURLToPath(new URL("../../../../../", import.meta.url)));
const CANARY_POINTER = `file://${PROJECT_ROOT}/test/fixtures/frame-runner/canary-path-leak/factory.ts`;
const HAPPY_POINTER = `file://${PROJECT_ROOT}/test/fixtures/frame-runner/happy/factory.ts`;

let scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  scratch = [];
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  scratch.push(dir);
  return dir;
}

// A factory outside this repo with its own @pbuilder/sdk copy, so the single-instance probe
// reports a split (R-13).
function splitSdkFactory(): string {
  const dir = tempDir("pbuilder-project-root-split-");
  const sdk = join(dir, "node_modules", "@pbuilder", "sdk");
  mkdirSync(sdk, { recursive: true });
  writeFileSync(join(sdk, "package.json"), JSON.stringify({ name: "@pbuilder/sdk", main: "index.js" }));
  writeFileSync(join(sdk, "index.js"), "module.exports = {};\n");
  writeFileSync(join(dir, "factory.ts"), "export default function factory() {}\n");
  return `file://${dir}/factory.ts`;
}

// R-14: a factory inside this repo, so the probe passes, whose import resolves to no file. The
// loader's message names the import and the importing file, which is anchored, not spelled out.
function missingImportFactory(): string {
  const dir = join(PROJECT_ROOT, "node_modules", ".pbuilder-project-root", `missing-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  scratch.push(dir);
  writeFileSync(join(dir, "factory.ts"), 'import { x } from "./missing.js";\nexport const used = x;\nexport default function factory() {}\n');
  return `file://${dir}/factory.ts`;
}

// Runtime warnings go to console.warn, runner notes to the io's stderr: both are captured.
async function stderrIn(cwd: string, argv: string[]): Promise<{ exitCode: number; stderr: string }> {
  const previous = process.cwd();
  const warnings: string[] = [];
  const warn = spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    warnings.push(args.join(" "));
  });
  process.chdir(cwd);
  try {
    const host = makeInProcessHost({});
    host.sendReady();
    const exitCode = await runRunner(argv, host.io);
    return { exitCode, stderr: warnings.map((line) => `${line}\n`).join("") + host.stderrText() };
  } finally {
    process.chdir(previous);
    warn.mockRestore();
  }
}

describe("sdk#99 — --project-root anchors every path in the runner's messages", () => {
  const cases: Array<{ name: string; argv: () => string[]; shows: (stderr: string) => void }> = [
    {
      name: "the <dir> token of a runtime warning and the scrubbed path of a factory error",
      argv: () => ["--factory", CANARY_POINTER, "--input", JSON.stringify({ canary: "c0ffee", style: "posix" })],
      shows: (stderr) => {
        expect(stderr).toContain("factory at test/fixtures/frame-runner/canary-path-leak");
        expect(stderr).toContain(relative(PROJECT_ROOT, "/home/pbuilder-canary-user/c0ffee-secret-dir/app.module.ts"));
      },
    },
    {
      name: "the --input-file error",
      argv: () => ["--factory", HAPPY_POINTER, "--input-file", join(PROJECT_ROOT, "test", "no-such-input.json")],
      shows: (stderr) => expect(stderr).toContain("could not be read — test/no-such-input.json is not"),
    },
    {
      name: "the single-instance probe's split message",
      argv: () => ["--factory", splitSdkFactory(), "--input", "{}"],
      shows: (stderr) => {
        expect(stderr).toContain('the import "@pbuilder/sdk" resolves to a copy of the SDK other than the one the runner runs from');
        expect(stderr).not.toContain(tmpdir());
      },
    },
    {
      name: "the loader's message for a factory that cannot be loaded",
      argv: () => ["--factory", missingImportFactory(), "--input", "{}"],
      shows: (stderr) => {
        expect(stderr).toContain("factory module could not be resolved or loaded: ");
        expect(stderr).toContain("'./missing.js'");
        expect(stderr).not.toContain(PROJECT_ROOT);
      },
    },
  ];

  for (const { name, argv, shows } of cases) {
    it(`${name}: an empty working directory writes the same text as the project root`, async () => {
      const args = argv();
      const fromProject = await stderrIn(PROJECT_ROOT, args);
      const fromEmpty = await stderrIn(tempDir("pbuilder-project-root-cwd-"), [...args, "--project-root", PROJECT_ROOT]);

      shows(fromProject.stderr);
      expect(fromEmpty).toEqual(fromProject);
    });
  }

  it("without --project-root the working directory is the project root", async () => {
    const elsewhere = tempDir("pbuilder-project-root-legacy-");
    const missing = join(PROJECT_ROOT, "test", "no-such-input.json");
    const { exitCode, stderr } = await stderrIn(elsewhere, ["--factory", HAPPY_POINTER, "--input-file", missing]);

    expect(exitCode).toEqual(1);
    expect(stderr).toEqual(
      `pbuilder-runner: --input-file could not be read — ${relative(elsewhere, missing)} is not a readable file\n`
    );
  });

  for (const value of ["", "relative/root"]) {
    it(`rejects --project-root "${value}" before the handshake: it must be an absolute path`, async () => {
      const { exitCode, stderr } = await stderrIn(PROJECT_ROOT, [
        "--factory",
        HAPPY_POINTER,
        "--input",
        "{}",
        "--project-root",
        value,
      ]);

      expect(exitCode).toEqual(1);
      expect(stderr).toEqual("pbuilder-runner: --project-root must be an absolute path\n");
    });
  }
});

// A factory package outside the project root, linked to this SDK as an installed collection is: the messages
// name it by its qualified name when the engine passes --name, else by no name at all.
function outsideFactory(): string {
  const dir = tempDir("pbuilder-outside-factory-");
  mkdirSync(join(dir, "node_modules", "@pbuilder"), { recursive: true });
  symlinkSync(PROJECT_ROOT, join(dir, "node_modules", "@pbuilder", "sdk"));
  writeFileSync(join(dir, "factory.ts"), 'export default function factory() { throw new Error("boom"); }\n');
  return `file://${dir}/factory.ts`;
}

describe("R-1 — a failing factory is named without a path outside the project", () => {
  const noSchema = "no schema.json found — running WITHOUT schema-derived input validation";

  it("inside the project root, by its folder relative to it", async () => {
    const pointer = `file://${PROJECT_ROOT}/test/fixtures/frame-runner/plain-error/factory.ts`;
    const { stderr } = await stderrIn(tempDir("pbuilder-inside-cwd-"), ["--factory", pointer, "--input", "{}", "--project-root", PROJECT_ROOT]);

    expect(stderr).toContain("pbuilder-runner: factory at test/fixtures/frame-runner/plain-error failed: ");
  });

  it("outside it with --name, by the qualified name, which a generator gets without --role", async () => {
    const args = ["--factory", outsideFactory(), "--input", "{}", "--name", "@company/ui:button", "--project-root", PROJECT_ROOT];
    const { exitCode, stderr } = await stderrIn(PROJECT_ROOT, args);

    expect(exitCode).toEqual(4);
    expect(stderr).toEqual(`[pbuilder] factory @company/ui:button: ${noSchema}\npbuilder-runner: factory @company/ui:button failed: boom\n`);
  });

  it("outside it without --name, by no name", async () => {
    const { exitCode, stderr } = await stderrIn(PROJECT_ROOT, ["--factory", outsideFactory(), "--input", "{}", "--project-root", PROJECT_ROOT]);

    expect(exitCode).toEqual(4);
    expect(stderr).toEqual(`[pbuilder] factory: ${noSchema}\npbuilder-runner: factory failed: boom\n`);
  });
});
