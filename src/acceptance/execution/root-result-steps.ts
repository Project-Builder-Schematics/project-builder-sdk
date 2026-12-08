import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { StepDefinition, World } from "../runner/steps.ts";
import { PROJECT_ROOT, serveRunner, type RunnerRequest } from "../shared/runner-process.ts";
import { expectNoPathInFailure, hasImportingFactory } from "../runner-hosting/sdk-import-steps.ts";
import { contentOf } from "../shared/factory-run.ts";

/**
 * A-14, E-39, E-40 from the SDK side: the root schematic runs in the real runner process, and
 * this file stands in for the engine on the wire. It answers `ir.emit`, and `ir.commit` by
 * applying the creates (a Commit) or only acknowledging (a Dry Run). What "Launch receives" is
 * the `result` the runner sent with `ir.commit`; carrying it on to Launch is the engine's half.
 */
interface RootRun {
  readonly creates: Array<{ path: string; text: string }>;
  /** `undefined` declares no Result. */
  declared?: string;
  /** JavaScript source of the returned value; `undefined` returns nothing. */
  returns?: string;
  /** R-1: the workspace-relative directory of the root's package; the runner then gets the workspace as --project-root and an empty working directory. */
  packageDir?: string;
  /** R-1: the root's package lives beside the workspace, as an installed collection does. */
  outside?: true;
  /** The folder holding the workspace and any package beside it, removed after the Run. */
  base?: string;
  /** The root throws before it does anything else. */
  fails?: true;
  outcome?: RootOutcome;
}

type Request = RunnerRequest;

interface RootOutcome {
  readonly exitCode: number;
  readonly stderr: string;
  readonly requests: readonly Request[];
  readonly disk: ReadonlyMap<string, string>;
}

function rootRun(world: World): RootRun {
  world.rootRun ??= { creates: [] } satisfies RootRun;
  return world.rootRun as RootRun;
}

function outcome(world: World): RootOutcome {
  const run = rootRun(world).outcome;
  if (run === undefined) throw new Error("the Run was not carried out");
  return run;
}

/** The source of a returned value of the CATALOG's actual type; `function` is not JSON. */
function valueSource(value: string, actual: string): string {
  switch (actual) {
    case "string":
      return JSON.stringify(value);
    case "number":
      return String(Number(value));
    case "function":
      return `() => ${JSON.stringify(value)}`;
    default:
      throw new Error(`no actual type "${actual}"`);
  }
}

let packages = 0;

/**
 * Under this package's node_modules, as the A-16 steps do, so the factory resolves this SDK and
 * the runner's single-instance probe passes. The caller removes the folder.
 */
function writePackage(run: RootRun, dir: string): string {
  mkdirSync(dir, { recursive: true });
  const commons = pathToFileURL(join(PROJECT_ROOT, "src/commons/index.ts")).href;
  const creates = run.creates.map(({ path, text }) => `  create(${JSON.stringify(path)}, { template: ${JSON.stringify(text)}, options: {} });`);
  const factory = [
    `import { create } from ${JSON.stringify(commons)};`,
    "export default function factory() {",
    ...(run.fails ? ['  throw new Error("the root schematic failed");'] : []),
    ...creates,
    ...(run.returns === undefined ? [] : [`  return ${run.returns};`]),
    "}",
    "",
  ].join("\n");
  writeFileSync(join(dir, "factory.js"), factory);
  const schema = run.declared === undefined ? { properties: {} } : { properties: {}, result: { type: run.declared } };
  writeFileSync(join(dir, "schema.json"), JSON.stringify(schema));
  return dir;
}

async function carryOut(world: World, commit: boolean): Promise<void> {
  const run = rootRun(world);
  const base = (run.base = join(PROJECT_ROOT, "node_modules/.pbuilder-acceptance", `root-${process.pid}-${packages++}`));
  const workspace = join(base, "workspace");
  // R-1: the engine starts the runner in an empty directory and names the workspace root.
  const located = run.packageDir !== undefined || run.outside === true;
  let cwd: string | undefined;
  try {
    const dir = writePackage(run, run.outside ? join(base, "package") : join(workspace, run.packageDir ?? ""));
    if (located) cwd = mkdtempSync(join(tmpdir(), "pbuilder-acceptance-cwd-"));
    run.outcome = await serve(dir, commit, located ? ["--project-root", workspace] : [], cwd);
  } finally {
    rmSync(base, { recursive: true, force: true });
    if (cwd !== undefined) rmSync(cwd, { recursive: true, force: true });
  }
}

async function serve(dir: string, commit: boolean, extraArgv: readonly string[], cwd: string | undefined): Promise<RootOutcome> {
  const staged = new Map<string, string>();
  const disk = new Map<string, string>();
  const answer = (request: Request): unknown => {
    switch (request.method) {
      case "ir.emit": {
        const instructions = request.params.batch?.instructions ?? [];
        for (const { create } of instructions) if (create !== undefined) staged.set(create.pathTemplate, create.template);
        return { appliedCount: instructions.length };
      }
      case "ir.commit":
        if (commit) for (const [path, text] of staged) disk.set(path, text);
        return {};
      case "tree.read":
        return null;
      default:
        return {};
    }
  };
  const served = await serveRunner(["--factory", pathToFileURL(join(dir, "factory.js")).href, "--input", "{}", ...extraArgv], answer, cwd);
  return { ...served, disk };
}

const commitRequest = (world: World): Request | undefined => outcome(world).requests.find((request) => request.method === "ir.commit");

function receivedResult(world: World): unknown {
  const params = commitRequest(world)?.params;
  if (params === undefined || !Object.hasOwn(params, "result")) throw new Error("Launch received no Result");
  return params.result;
}

function expectFailure(world: World, text: string): void {
  const run = outcome(world);
  expect(run.exitCode).toBe(1);
  expect(run.stderr).toContain(text);
  expect(commitRequest(world)).toBeUndefined();
}

export const ROOT_RESULT_STEPS: readonly StepDefinition[] = [
  {
    // The stand-in engine's disk starts empty for every Run.
    phrase: 'a workspace without the file "{path}"',
    run: (world, [path]) => void expect(rootRun(world).creates.some((create) => create.path === path)).toBe(false),
  },
  {
    phrase: 'a Run whose root schematic creates the file "{path}" with content "{text}"',
    run: (world, [path, text]) => void rootRun(world).creates.push({ path: path as string, text: text as string }),
  },
  {
    phrase: 'the root schematic declares a Result of type "{type}" and returns the value "{value}" of type "{actual}"',
    run: (world, [type, value, actual]) => {
      rootRun(world).declared = type as string;
      rootRun(world).returns = valueSource(value as string, actual as string);
    },
  },
  {
    phrase: 'the root schematic declares a Result of type "{type}" and returns null',
    run: (world, [type]) => {
      rootRun(world).declared = type as string;
      rootRun(world).returns = "null";
    },
  },
  {
    // A JSON string of n bytes holds n - 2 ASCII characters between its quotes.
    phrase: 'the root schematic declares a Result of type "{type}" and returns a value whose JSON encoding is "{n}" bytes',
    run: (world, [type, n]) => {
      if (type !== "string") throw new Error(`a value of ${String(n)} bytes is built only as a string, not ${String(type)}`);
      rootRun(world).declared = type;
      rootRun(world).returns = `"a".repeat(${Number(n) - 2})`;
    },
  },
  {
    phrase: "the root schematic declares no Result",
    run: (world) => void (rootRun(world).declared = undefined),
  },
  {
    phrase: 'the root schematic declares no Result and returns the value "{value}" of type "{actual}"',
    run: (world, [value, actual]) => void (rootRun(world).returns = valueSource(value as string, actual as string)),
  },
  {
    phrase: 'the package of the root schematic lives inside the workspace at the directory "{dir}"',
    run: (world, [dir]) => void (rootRun(world).packageDir = dir as string),
  },
  { phrase: "the package of the root schematic lives outside the workspace", run: (world) => void (rootRun(world).outside = true) },
  { phrase: "a Run whose root schematic fails", run: (world) => void (rootRun(world).fails = true) },
  { phrase: "the Run is committed", run: (world) => carryOut(world, true) },
  {
    phrase: "the Run fails because the root schematic failed",
    run: (world) => {
      const run = outcome(world);
      expect(run.exitCode).not.toBe(0);
      expect(run.requests.some((request) => request.method === "ir.commit")).toBe(false);
      expect(run.stderr).toContain("the root schematic failed");
    },
  },
  {
    phrase: 'the failure names the folder of the root schematic as "{dir}"',
    run: (world, [dir]) => void expect(outcome(world).stderr).toContain(`pbuilder-runner: factory at ${dir as string} failed: the root schematic failed\n`),
  },
  {
    // The runner has no --name for a generator root, so the failure names the factory by no name.
    phrase: "the failure names no path outside the workspace",
    run: (world) => {
      if (hasImportingFactory(world)) return expectNoPathInFailure(world);
      const { stderr } = outcome(world);
      expect(stderr).toContain("pbuilder-runner: factory failed: the root schematic failed\n");
      expect(stderr).not.toContain("../");
      expect(stderr).not.toContain(rootRun(world).base as string);
    },
  },
  { phrase: "the Run is performed as a Dry Run", run: (world) => carryOut(world, false) },
  {
    phrase: "the Commit succeeds",
    run: (world) => {
      const run = outcome(world);
      expect(run.exitCode).toBe(0);
      for (const { path, text } of rootRun(world).creates) expect(run.disk.get(path)).toBe(text);
    },
  },
  {
    phrase: "the Run fails because the Result of the root schematic is invalid",
    run: (world) => {
      expectFailure(world, "invalid Result: ");
      expect(outcome(world).stderr).not.toContain("ceiling");
    },
  },
  {
    phrase: "the Run fails because the Result ceiling was crossed",
    run: (world) => expectFailure(world, "past the 1 MiB ceiling (1048576 bytes)"),
  },
  {
    phrase: 'Launch receives the Result "{value}"',
    run: (world, [value]) => {
      expect(outcome(world).exitCode).toBe(0);
      expect(receivedResult(world)).toBe(value as string);
    },
  },
  {
    phrase: "Launch receives the Result null",
    run: (world) => {
      expect(outcome(world).exitCode).toBe(0);
      expect(receivedResult(world)).toBeNull();
    },
  },
  {
    phrase: 'Launch receives a Result whose JSON encoding is "{n}" bytes',
    run: (world, [n]) => {
      expect(outcome(world).exitCode).toBe(0);
      expect(Buffer.byteLength(JSON.stringify(receivedResult(world)), "utf8")).toBe(Number(n));
    },
  },
  {
    phrase: "Launch receives no Result",
    run: (world) => {
      const params = commitRequest(world)?.params;
      expect(params !== undefined && Object.hasOwn(params, "result")).toBe(false);
    },
  },
  {
    phrase: "no write is attempted on the disk",
    run: (world) => {
      const methods = outcome(world).requests.map((request) => request.method);
      expect(methods).not.toContain("ir.emit");
      expect(methods).not.toContain("ir.commit");
    },
  },
  {
    phrase: 'the file "{path}" does not exist',
    // An authoring scenario ends a factory run instead of carrying out a Run (CATALOG).
    run: (world, [path]) =>
      world.run === undefined
        ? void expect(outcome(world).disk.has(path as string)).toBe(false)
        : void expect(contentOf(world, path as string)).toBeUndefined(),
  },
  {
    phrase: 'the Plan creates exactly the files "{paths}"',
    run: (world, [paths]) => {
      expect(commitRequest(world)).toBeDefined();
      const created = outcome(world)
        .requests.flatMap((request) => request.params.batch?.instructions ?? [])
        .flatMap((instruction) => (instruction.create === undefined ? [] : [instruction.create.pathTemplate]));
      expect(created.join(", ")).toBe(paths as string);
    },
  },
  {
    phrase: "no Plan is obtained",
    run: (world) => void expect(commitRequest(world)).toBeUndefined(),
  },
  {
    phrase: "the workspace is unchanged",
    run: (world) => void expect(outcome(world).disk.size).toBe(0),
  },
];
