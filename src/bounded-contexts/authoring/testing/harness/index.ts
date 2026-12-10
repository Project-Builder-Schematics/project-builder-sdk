// ./testing — the third audience, `author-testing` (ADR-0009 amendment, ADR-0033).
// `runFactoryForTest` wraps the normative `ContractFake` with spy-style batch recording; it
// exposes the RESULT of a run, never kit machinery. `RecordingClient` is a local structural
// port (REQ-TES-07) that deliberately never spells out the kit's own port-interface or
// rejection-value type names (FIT-10 scans this file for those literal identifiers) — the
// runner `defineFactory` produces is typed against that same port shape, and the two are
// structurally identical (same four members/signatures), so they are mutually assignable
// under `strictFunctionTypes` without a cast.
import type { Batch, Directive } from "../../domain/valueobjects/wire.ts";
import type { InvokeInputs } from "../../domain/ports/engine-client.ts";
import { AuthoringError } from "../../domain/valueobjects/authoring-error.ts";
import {
  ChildFailedError,
  FRAME_DEPTH_LIMIT,
  FrameDepthExceededError,
  UndeclaredCollectionError,
  UnknownSchematicError,
  type ChildFailureReason,
} from "../../domain/valueobjects/invoke-error.ts";
import type { Role } from "../../domain/valueobjects/findings.ts";
import type { RunDialectSettings } from "../../domain/services/dialect-settings.ts";
import { defineFactory, TypeRun, type AstCacheLimit, type Requirements } from "../../application/usecases/run-factory/context.ts";
import { hasRequirements } from "../../domain/services/type-run.ts";
import { ContractFake } from "../contract-fake.ts";
import { nodePackageFiles } from "../../infrastructure/out/fs/package-files.ts";

interface RecordingClient {
  emit(batch: Batch): Promise<void>;
  read(path: string): Promise<string | undefined>;
  list(pattern: string, ignore?: readonly string[]): Promise<readonly string[]>;
  commit(result?: unknown, modulesWithoutTypes?: readonly string[]): Promise<void>;
  discard(): Promise<void>;
  invoke(name: string, inputs?: InvokeInputs): Promise<unknown>;
}

/**
 * The outcome of running a factory via `runFactoryForTest`.
 *
 * @example
 * const result: RunResult = await runFactoryForTest(run, input);
 * if (result.error === undefined) {
 *   console.log(result.tree.get("src/greeting.ts"));
 * }
 */
export interface RunResult<R = unknown> {
  /**
   * The committed tree (`ContractFake.committedTree()`), path → content. Committed writes
   * ONLY — an unmodified seed path is never present here, even if the factory read it.
   * Content and paths are stored as the factory wrote them — `{= ... =}` placeholders stay as they
   * are — unless the run opts in with `render: true`, which stores what `builder execute` writes.
   */
  tree: ReadonlyMap<string, string>;
  /** One `Batch` per `emit()` call, in call order. */
  emitted: Batch[];
  /**
   * How many reads of each path the fake engine served, in first-read order. A read of an absent
   * path counts; a path the factory never read is not present.
   */
  reads: ReadonlyMap<string, number>;
  /**
   * `undefined` on success. On a rejected write, the attributed `AuthoringError` from the
   * emit seam. On a factory throw, the original thrown value, unmodified.
   */
  error: AuthoringError | unknown;
  /**
   * The Result the run committed (A-14): what the factory returned, validated against the
   * `result` its `schema.json` declares. `null` is a Result; `undefined` means the run
   * committed none, because the factory declares none or the run failed.
   */
  result: R | undefined;
}


export type { Batch, Directive };
export { renderPath, renderTemplate, TemplateRenderError, type RenderRejectionDetail, type RenderRejectionKind } from "../template-render/index.ts";

/**
 * A child schematic a factory under test may invoke (A-9): its bare factory and, to validate its
 * inputs and declare a Result, the directory of its `schema.json`. With the role `evaluation` the
 * child returns its Findings, each sourced with the child's qualified name, and runs in a
 * read-only Frame: its edits never reach the parent (A-120, A-121, E-24).
 *
 * @example
 * const children: Record<string, ChildSchematic> = {
 *   "@company/ui:button": { factory: (input: { name: string }) => `<Button>${input.name}</Button>`, packageDir: import.meta.dir },
 * };
 */
export interface ChildSchematic {
  factory: (input: never) => unknown;
  packageDir?: string | URL;
  role?: Role;
  /** What the child declares it requires of each dialect (CA-44); absent means nothing. */
  requires?: Requirements;
}

function failureReason(err: unknown): ChildFailureReason {
  if (!(err instanceof AuthoringError)) return "exception";
  if (err.reason === "invalid-input" || err.reason === "invalid-result") return err.reason;
  return err.origin === "write-rejected" ? "instruction-rejected" : "exception";
}

// The engine's wire carries one call at a time, so concurrent invokes from one factory run in turn.
function oneAtATime<T>(run: (name: string, inputs?: InvokeInputs) => Promise<T>): (name: string, inputs?: InvokeInputs) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (name, inputs) => {
    const next = tail.then(() => run(name, inputs));
    tail = next.catch(() => undefined);
    return next;
  };
}

// Runs the child `name` on a fork of `parent`, as the engine forks a child Frame from the parent's
// Staging Tree: a child that succeeds is absorbed, one that fails is dropped. `depth` is the
// invoking Frame's place on the stack, the root at 1; past the limit nothing is resolved or forked.
async function runChild(
  parent: ContractFake,
  name: string,
  inputs: InvokeInputs | undefined,
  children: Readonly<Record<string, ChildSchematic>>,
  depth: number,
  frames: TypeRun[]
): Promise<unknown> {
  if (depth >= FRAME_DEPTH_LIMIT) throw new FrameDepthExceededError();
  if (!/^[^:]+:[^:]+$/.test(name)) throw new Error(`runFactoryForTest: "${name}" is not a qualified name collection:schematic`);
  const child = children[name];
  if (child === undefined) {
    const collection = name.slice(0, name.lastIndexOf(":"));
    if (!Object.keys(children).some((known) => known.startsWith(`${collection}:`))) throw new UndeclaredCollectionError(collection);
    throw new UnknownSchematicError(collection, name.slice(collection.length + 1));
  }
  const fork = parent.fork();
  let running = 0;
  const client: RecordingClient = {
    emit: (batch) => fork.emit(batch),
    read: (path) => fork.read(path),
    list: (pattern, ignore) => fork.list(pattern, ignore),
    commit: async () => {},
    discard: () => fork.discard(),
    invoke: oneAtATime((childName, childInputs) => {
      running++;
      return runChild(fork, childName, childInputs, children, depth + 1, frames).finally(() => running--);
    }),
  };
  // Each Frame builds its own program, as each Frame is its own runner process (A-170).
  const typeRun = new TypeRun();
  if (hasRequirements(child.requires)) typeRun.track();
  frames.push(typeRun);
  const run = defineFactory(
    child.factory as (input: unknown) => unknown,
    child.packageDir !== undefined ? { packageDir: child.packageDir, packageFiles: nodePackageFiles } : undefined
  );
  let result: unknown;
  try {
    result = await run(inputs ?? {}, { client, role: child.role, name, requires: child.requires, typeRun });
  } catch (err) {
    throw new ChildFailedError(name, failureReason(err), err instanceof Error ? err.message : String(err));
  }
  if (running > 0) {
    throw new ChildFailedError(name, "invoke-still-running", "the child returned while an invoke it sent was still running");
  }
  // E-24: an evaluation child's Frame is read-only, so its fork is dropped even when it succeeds.
  if (child.role !== "evaluation") parent.absorb(fork);
  return result;
}

/**
 * Runs a bare author factory in-memory against a normative fake engine and returns what
 * actually happened — closing the gap where a write-only factory (one that buffers
 * directives but is never observed to commit them) has no author-facing test to catch it.
 *
 * `fn` is the bare `(input) => R | Promise<R>` author function — never a
 * `defineFactory`-wrapped runner. `runFactoryForTest` wraps `fn` internally by delegating to
 * `defineFactory`, the SAME seam a future production runner will call (single-wrap-seam
 * invariant) — it never reimplements the wrap. The harness constructs its own in-memory fake
 * and spy client internally — callers never construct or pass a client.
 *
 * 0.x, semver-exempt: this module's result shape may still change before the SDK's first
 * stable release, independent of the kit's own semver policy.
 *
 * `./testing` is the supported author-facing test harness — distinct from `./conformance`,
 * which exercises dialect-authoring conformance, not factory behaviour.
 *
 * @param fn - the bare authoring function; receives the resolved input.
 * @param input - the resolved input passed through to `fn`.
 * @param options.seed - pre-existing tree content visible to the factory's own reads
 * (`Record<string,string>`) — the SOLE seeding channel; never reflected in `result.tree`
 * unless the factory itself modifies the seeded path.
 * @param options.packageDir - opts the run into schema-derived run-boundary validation
 * against an adjacent `schema.json` (pass `import.meta.dir`, never `import.meta.url`); when
 * absent the run is the untyped, unvalidated tier, byte-identical to a run with no
 * `packageDir` at all.
 * @param options.declaredDialects - the names of the author-defined dialects the schematic's
 * library declares in its Manifest; a handle of any other named dialect fails the run (A-16).
 * @param options.role - the role the schematic declares in its Collection definition entry. With
 * `evaluation`, `fn` returns its Findings and `result.result` holds them as they leave the
 * schematic: each with its `source`, and only those inside the scope `include` and `exclude` name.
 * @param options.name - the qualified name `collection:schematic` of the schematic, which an
 * evaluation's findings carry as their `source`; required with the role `evaluation`.
 * @param options.render - renders the content and the path template of every `create` with the
 * engine's own semantics, so the tree holds what `builder execute` writes: `{= =}` actions run, a file-name
 * token such as `__name@dasherize__` becomes its value, and a template the engine rejects (a missing
 * key, a `null`, a pipe on a number, a budget) rejects the Instruction as `unrepresentable-content`, with
 * the render error as the `cause` of the `AuthoringError`. The renderer is a TypeScript port held equal to
 * the engine's by the render section of the conformance corpus. Without it, templates are stored as written.
 * @param options.children - the child schematics the factory may `invoke`, by qualified name
 * (A-9). Each runs on a fork of the run's tree: its edits join the run when it succeeds and are
 * dropped when it fails, and the parent receives its Result or a `ChildFailedError`. A collection
 * no child belongs to is undeclared. Without this option every `invoke` rejects with
 * `InvokeUnavailableError`.
 *
 * @example
 * import { runFactoryForTest } from "@pbuilder/sdk/testing";
 * import { create, AuthoringError } from "@pbuilder/sdk/commons";
 * import { expect, test } from "bun:test";
 *
 * test("factory writes a greeting file", async () => {
 *   const run = (input: { name: string }) => {
 *     create("src/greeting.ts", {
 *       template: "export const greeting = '{= .name =}';",
 *       options: { name: input.name },
 *     });
 *   };
 *
 *   const result = await runFactoryForTest(run, { name: "hello" });
 *
 *   if (result.error !== undefined) {
 *     if (result.error instanceof AuthoringError) {
 *       throw new Error(`unexpected rejection: ${result.error.reason}`);
 *     }
 *     throw result.error;
 *   }
 *
 *   expect(result.tree.get("src/greeting.ts")).toEqual("export const greeting = '{= .name =}';");
 * });
 */
export async function runFactoryForTest<O, R = void>(
  fn: (input: O) => R | Promise<R>,
  input: O,
  options?: {
    seed?: Record<string, string>;
    packageDir?: string | URL;
    declaredDialects?: readonly string[];
    role?: Role;
    name?: string;
    children?: Readonly<Record<string, ChildSchematic>>;
    /** The dialect settings layers the runner would receive (CA-40). */
    dialectSettings?: RunDialectSettings;
    /** The AST cache limit CA-42 resolves for the schematic (A-168); absent means every AST stays (CA-43). */
    astCacheLimit?: AstCacheLimit;
    /** What the schematic declares it requires of each dialect (CA-47); absent means nothing. */
    requires?: Requirements;
    /** Renders the content and the path template of every `create` as `builder execute` does (A-174). */
    render?: boolean;
  }
): Promise<RunResult<R>> {
  if (options?.role === "evaluation" && options.name === undefined) {
    throw new Error("runFactoryForTest: an evaluation factory needs options.name, the qualified name collection:schematic");
  }
  const fake = new ContractFake({ seed: options?.seed ?? {}, render: options?.render });
  const emitted: Batch[] = [];
  const reads = new Map<string, number>();
  let committed: R | undefined;
  let reported: readonly string[] = [];
  const typeRun = new TypeRun();
  if (hasRequirements(options?.requires)) typeRun.track();
  const frames: TypeRun[] = [typeRun];
  const children = options?.children;
  const client: RecordingClient = {
    emit(batch) {
      emitted.push(batch);
      return fake.emit(batch);
    },
    read(path) {
      reads.set(path, (reads.get(path) ?? 0) + 1);
      return fake.read(path);
    },
    list(pattern, ignore) {
      return fake.list(pattern, ignore);
    },
    commit(result, modulesWithoutTypes) {
      committed = result as R | undefined;
      reported = modulesWithoutTypes ?? [];
      return fake.commit();
    },
    discard() {
      return fake.discard();
    },
    invoke: oneAtATime((name, inputs) => {
      return children === undefined ? fake.invoke(name, inputs) : runChild(fake, name, inputs, children, 1, frames);
    }),
  };

  const run = defineFactory<O, R>(
    fn,
    options?.packageDir !== undefined
      ? { packageDir: options.packageDir, packageFiles: nodePackageFiles, declaredDialects: options.declaredDialects }
      : { declaredDialects: options?.declaredDialects }
  );

  let error: AuthoringError | unknown;
  try {
    await run(input, { client, role: options?.role, name: options?.name, dialectSettings: options?.dialectSettings, astCacheLimit: options?.astCacheLimit, requires: options?.requires, typeRun });
  } catch (caught) {
    error = caught;
  }

  const outcome: RunResult<R> = { tree: fake.committedTree(), emitted, reads, error, result: committed };
  // Not a field of the result (A-170, A-172 are checked by the acceptance suite only): a symbol the result does not list.
  Object.defineProperty(outcome, Symbol.for("@pbuilder/sdk:test/type-report"), { value: { builds: frames.reduce((sum, frame) => sum + frame.builds, 0), modulesWithoutTypes: [...new Set([...reported, ...frames.flatMap((frame) => [...frame.modulesWithoutTypes])])] } });
  return outcome;
}
