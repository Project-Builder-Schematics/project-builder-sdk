import { expect } from "bun:test";
import { AuthoringError, isFileRefusal, pendingDirectives } from "../../commons/index.ts";
import { cacheStateOf } from "../../bounded-contexts/authoring/domain/services/define-dialect.ts";
import { runFactoryForTest, type ChildSchematic, type RunResult } from "../../testing/index.ts";
import type { StepDefinition, World } from "../runner/steps.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PROJECT_ROOT, serveRunner } from "./runner-process.ts";

/**
 * One scenario is one factory run (CATALOG "One run per scenario"). The `the author ...` steps
 * only record actions; `the factory ends` replays them inside the run, because a handle needs the
 * running factory's session and an error thrown there must land in the run's result.
 */
export interface FactoryRun {
  readonly seed: Record<string, string>;
  readonly actions: Array<(handles: Map<string, unknown>) => unknown>;
  /** The handles the last replay opened, kept so a step can inspect one after the run. */
  readonly handles: Map<string, unknown>;
  result?: RunResult;
  /** How many actions ran, so a "leaves the file as it is" scenario cannot pass with none run. */
  ran: number;
  /** The second run of `the same factory runs again`. */
  again?: { readonly result: RunResult; readonly ran: number };
  /** Set by a failure step, so `has its original content` cannot pass on an unexpected failure. */
  failureExpected: boolean;
  /** The pending Directives, written `verb path`, once the last action of the last replay ran. */
  pending?: readonly string[];
  /** The schematic's package, for the verbs that read package files. */
  packageDir?: string;
  /** The author-defined dialects the workspace Manifest declares (A-16). */
  declaredDialects?: string[];
  /** The library the schematic belongs to, whose own Manifest is its resolution scope (CA-5). */
  library?: { readonly name: string; readonly declares: readonly string[] };
  /** The schematic under test, of the collection `app` (CATALOG), and its inputs. */
  schematic?: string;
  inputs?: Record<string, unknown>;
  /** The role of the schematic under test; with `evaluation` the factory returns `findings`. */
  role?: string;
  /** The role and name the runner receives (CA-19): the run then goes through the real runner. */
  runner?: { readonly role: string; readonly name: string };
  /** The findings the last replay reported, in order. */
  findings: Array<Record<string, unknown>>;
  /** The child schematics the factory may invoke (A-9), by qualified name. */
  children?: Record<string, ChildSchematic>;
  /** The dialect settings layers the runner of the factory receives (CA-40). */
  dialectSettings?: NonNullable<Parameters<typeof runFactoryForTest>[2]>["dialectSettings"];
  /** What the runner of the factory receives it requires of each dialect (CA-47). */
  requires?: NonNullable<Parameters<typeof runFactoryForTest>[2]>["requires"];
  /** The limit of the Session's AST cache (A-168); absent means every AST stays (CA-43). */
  astCacheLimit?: NonNullable<Parameters<typeof runFactoryForTest>[2]>["astCacheLimit"];
  /** What the Session held of each handle once the last action ran, before the run's own end drained it. */
  cacheStates: Map<string, { live: boolean; registered: boolean }>;
  /** Whether the test harness renders the templates of every `create` (`render: true`). */
  render?: boolean;
  /** The input the factory body received in the last replay, absent when the body never ran. */
  received?: Record<string, unknown>;
}

/** Where an evaluation that a refusal ended hands over what it reported (E-47). */
export const REPORTED_BEFORE_REFUSAL = "@pbuilder/sdk:reported-before-refusal";

/** The world key of the author-defined dialects a scenario built, by name. */
export const AUTHOR_DIALECTS = "authorDialects";

export function factoryRun(world: World): FactoryRun {
  world.run ??= { seed: {}, actions: [], handles: new Map(), ran: 0, failureExpected: false, findings: [], cacheStates: new Map() } satisfies FactoryRun;
  return world.run as FactoryRun;
}

let packages = 0;

/**
 * Runs a factory that returns `returned` as the root, in the real runner process, handed the role
 * and the name as the engine hands them (CA-19). The package sits under this package's
 * node_modules, as the root-result steps' does, so the single-instance probe passes.
 */
async function runInRunner(
  returned: unknown,
  input: unknown,
  seed: Record<string, string>,
  root: { readonly role: string; readonly name: string }
): Promise<RunResult> {
  const dir = join(PROJECT_ROOT, "node_modules/.pbuilder-acceptance", `factory-${process.pid}-${packages++}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "schema.json"), JSON.stringify({ properties: {} }));
  writeFileSync(join(dir, "factory.js"), `export default () => (${JSON.stringify(returned) ?? "undefined"});\n`);
  const reads = new Map<string, number>();
  let result: unknown;
  try {
    const argv = ["--factory", pathToFileURL(join(dir, "factory.js")).href, "--input", JSON.stringify(input), "--role", root.role, "--name", root.name];
    const served = await serveRunner(argv, (request) => {
      switch (request.method) {
        case "tree.read": {
          const path = request.params.path!;
          reads.set(path, (reads.get(path) ?? 0) + 1);
          return Object.hasOwn(seed, path) ? { content: seed[path] } : null;
        }
        case "ir.emit":
          return { appliedCount: request.params.batch?.instructions.length ?? 0 };
        case "ir.commit":
          result = request.params.result;
          return {};
        default:
          return {};
      }
    });
    const error = served.exitCode === 0 ? undefined : new Error(served.stderr.trim());
    return { tree: new Map(), emitted: [], reads, error, result };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Replays every recorded action in a new run on a copy of the seed. */
async function replay(run: FactoryRun): Promise<{ result: RunResult; ran: number }> {
  let ran = 0;
  const evaluation = (run.runner?.role ?? run.role) === "evaluation";
  run.received = undefined;
  const body = async (input: Record<string, unknown>) => {
    run.received = input;
    run.handles.clear();
    run.pending = undefined;
    run.findings = [];
    try {
      for (const action of run.actions) {
        await action(run.handles);
        ran += 1;
      }
    } catch (error) {
      if (!evaluation || !isFileRefusal(error)) throw error;
      // A factory that throws returns nothing, so an evaluation hands over what it reported (E-47).
      // The action that ended it ran, and the Run goes on without failing.
      ran += 1;
      throw Object.assign(error, { [REPORTED_BEFORE_REFUSAL]: run.findings });
    }
    // A pure copy of the Session buffer, so reading it here changes nothing the steps check.
    run.pending = pendingDirectives().map((entry) => `${entry.verb} ${entry.path}`);
    run.cacheStates.clear();
    for (const [name, handle] of run.handles) {
      const state = cacheStateOf(handle as object);
      if (state !== undefined) run.cacheStates.set(name, state);
    }
    return evaluation ? { items: run.findings } : undefined;
  };
  if (run.runner !== undefined) {
    // The spawned runner cannot call the steps' closures, so the actions run here, outside any
    // Session, and the factory returns what they reported; an action that needs the Session fails.
    run.handles.clear();
    run.findings = [];
    for (const action of run.actions) {
      await action(run.handles);
      ran += 1;
    }
    const returned = evaluation ? { items: run.findings } : undefined;
    return { result: await runInRunner(returned, run.inputs ?? {}, run.seed, run.runner), ran };
  }
  const result = await runFactoryForTest(
    body,
    run.inputs ?? {},
    {
      seed: { ...run.seed },
      packageDir: run.packageDir,
      declaredDialects: run.library?.declares ?? run.declaredDialects,
      children: run.children,
      dialectSettings: run.dialectSettings,
      astCacheLimit: run.astCacheLimit,
      requires: run.requires,
      render: run.render,
      ...(evaluation ? { role: "evaluation" as const, name: `app:${run.schematic}` } : {}),
    }
  );
  return { result, ran };
}

/**
 * Runs the factory if no step ended it yet: assertions about the Session come before `the factory
 * ends`, and a scenario that never ends the factory still runs its author steps (CATALOG).
 */
export async function ranRun(world: World): Promise<FactoryRun> {
  const run = factoryRun(world);
  if (run.result === undefined) ({ result: run.result, ran: run.ran } = await replay(run));
  return run;
}

export function endedRun(world: World): RunResult {
  const result = factoryRun(world).result;
  if (result === undefined) throw new Error("the factory has not ended yet");
  return result;
}

/** Committed writes only reach `tree`, so an unchanged file reads as its seed. */
export function contentOf(world: World, path: string, result: RunResult = endedRun(world)): string | undefined {
  return result.tree.get(path) ?? factoryRun(world).seed[path];
}

/** The run succeeded and every recorded action ran. */
export function expectSuccess(world: World): void {
  expect(endedRun(world).error).toBeUndefined();
  expect(factoryRun(world).ran).toBe(factoryRun(world).actions.length);
}

/** The content of a file the run committed, after checking the run succeeded. */
function committed(world: World, path: string): string {
  expectSuccess(world);
  const content = contentOf(world, path);
  if (content === undefined) throw new Error(`the file "${path}" does not exist`);
  return content;
}

export const FACTORY_RUN_STEPS: readonly StepDefinition[] = [
  {
    phrase: 'a workspace containing the file "{path}" with content "{text}"',
    run: (world, [path, text]) => void (factoryRun(world).seed[path as string] = text as string),
  },
  {
    phrase: 'a workspace containing the file "{path}" with "{n}" bytes of content',
    run: (world, [path, n]) => void (factoryRun(world).seed[path as string] = "a".repeat(Number(n))),
  },
  {
    phrase: 'a workspace containing the file "{path}" with the content:',
    run: (world, [path, content]) => void (factoryRun(world).seed[path as string] = `${content as string}\n`),
  },
  {
    phrase: 'a workspace containing the file "{path}" without a final newline, with the content:',
    run: (world, [path, content]) => void (factoryRun(world).seed[path as string] = content as string),
  },
  {
    phrase: "the factory ends",
    run: async (world) => void (await ranRun(world)),
  },
  {
    phrase: 'the factory fails because the input "{input}" is missing',
    run: (world, [input]) => {
      const run = factoryRun(world);
      run.failureExpected = true;
      const error = endedRun(world).error;
      expect(error).toBeInstanceOf(AuthoringError);
      expect((error as AuthoringError).reason).toBe("invalid-input");
      expect((error as Error).message).toBe(`invalid input: ${input as string} is missing`);
      expect(run.received).toBeUndefined();
    },
  },
  {
    phrase: 'the factory ran without the input "{input}"',
    run: (world, [input]) => {
      expectSuccess(world);
      const received = factoryRun(world).received;
      expect(received).toBeDefined();
      expect(Object.hasOwn(received!, input as string)).toBe(false);
    },
  },
  {
    // Bound for the root factory only: an invoked child's received value is not recorded here.
    phrase: 'the schematic "{name}" received the value "{value}" for the input "{input}"',
    run: (world, [name, value, input]) => {
      const run = factoryRun(world);
      if (run.schematic !== name) throw new Error(`the schematic "${name as string}" is not the factory under test`);
      expectSuccess(world);
      expect(run.received?.[input as string]).toBe(value);
    },
  },
  {
    phrase: "the same factory runs again on the workspace as it was at the start",
    run: async (world) => {
      const run = factoryRun(world);
      run.again = await replay(run);
    },
  },
  {
    phrase: 'the file "{path}" has the content:',
    run: (world, [path, content]) => void expect(committed(world, path as string)).toBe(`${content as string}\n`),
  },
  {
    phrase: 'the file "{path}" has the content, without a final newline:',
    run: (world, [path, content]) => void expect(committed(world, path as string)).toBe(content as string),
  },
  {
    phrase: 'the file "{path}" has content "{text}"',
    run: (world, [path, text]) => void expect(committed(world, path as string)).toBe(text as string),
  },
  {
    phrase: 'the file "{path}" contains "{text}"',
    run: (world, [path, text]) => void expect(committed(world, path as string)).toContain(text as string),
  },
  {
    phrase: 'the file "{path}" does not contain "{text}"',
    run: (world, [path, text]) => void expect(committed(world, path as string)).not.toContain(text as string),
  },
  {
    phrase: 'the number of times "{text}" appears in the file "{path}" is "{n}"',
    run: (world, [text, path, n]) =>
      void expect(committed(world, path as string).split(text as string).length - 1).toBe(Number(n)),
  },
  {
    phrase: 'the import of "{module}" in the file "{path}" is written with "{style}" quotes',
    run: (world, [module, path, style]) => {
      const quote = { double: '"', single: "'" }[style as string];
      if (quote === undefined) throw new Error(`no quote style "${style as string}"`);
      expect(committed(world, path as string)).toContain(`from ${quote}${module as string}${quote}`);
    },
  },
  {
    phrase: 'the content of the file "{path}" is the same after both runs',
    run: (world, [path]) => {
      const again = factoryRun(world).again;
      if (again === undefined) throw new Error("the factory did not run again");
      expect(again.result.error).toBeUndefined();
      expect(again.ran).toBe(factoryRun(world).actions.length);
      expect(contentOf(world, path as string, again.result)).toBe(committed(world, path as string));
    },
  },
  {
    phrase: 'the number of content writes sent for the file "{path}" is "{n}"',
    run: (world, [path, n]) => {
      if (!factoryRun(world).failureExpected) expectSuccess(world);
      const writes = endedRun(world)
        .emitted.flatMap((batch) => batch.instructions)
        .filter((directive) => directive.op === "modify" && directive.modify.path === path);
      expect(writes.length).toBe(Number(n));
    },
  },
  {
    phrase: 'the number of reads of the file "{path}" served by the engine is "{n}"',
    run: (world, [path, n]) => {
      if (!factoryRun(world).failureExpected) expectSuccess(world);
      expect(endedRun(world).reads.get(path as string) ?? 0).toBe(Number(n));
    },
  },
  {
    phrase: 'the file "{path}" has its original content',
    run: (world, [path]) => {
      if (!factoryRun(world).failureExpected) expectSuccess(world);
      expect(contentOf(world, path as string)).toBe(factoryRun(world).seed[path as string]);
    },
  },
  {
    phrase: 'the failure of the factory contains "{text}"',
    run: (world, [text]) => {
      factoryRun(world).failureExpected = true;
      const error = endedRun(world).error;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(text as string);
    },
  },
  {
    phrase: 'the failure of the factory does not contain "{text}"',
    run: (world, [text]) => {
      factoryRun(world).failureExpected = true;
      const error = endedRun(world).error;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(text as string);
      expect((error as Error).cause).toBeUndefined();
    },
  },
];
