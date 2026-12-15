// KIT-05: Ambient SessionContext via AsyncLocalStorage.
// defineFactory returns a runner that builds the context and runs fn inside the ALS.
// The EngineClient is injected by the caller (test passes the fake) — no module global.

import { fileURLToPath } from "node:url";
import type { EngineClient } from "../../../domain/ports/engine-client.ts";
import { PackageReadFailure, type PackageFiles } from "../../../domain/ports/package-files.ts";
import { DirectiveFactory } from "../../../domain/services/directive-factory.ts";
import { Session } from "../../../domain/aggregates/session/session.ts";
import { invalidInput } from "../../../domain/valueobjects/authoring-error.ts";
import { currentRun, getSessionAls } from "../../../domain/services/run-context.ts";
import { schemaPathFor } from "../../../domain/services/schema/schema-files.ts";
import { parseSchema, SchemaParseFailure, formatLocator } from "../../../domain/services/schema/schema-parse.ts";
import { checkResult, validateInput, withDefaults } from "../../../domain/services/schema/schema-validate.ts";
import {
  rejectionFor,
  rejectionForReservedName,
  rejectionForResult,
  rejectionForScopeInput,
} from "../../../domain/services/schema/input-rejection.ts";
import { fitFindings, handedOnFindings, scopeOf, uncheckedFiles, type InScope } from "../../../domain/services/evaluation.ts";
import { isFileRefusal } from "../../../domain/valueobjects/file-refusal.ts";
import { REPLIED_FINDINGS, SCOPE_INPUTS, SOURCED_FINDINGS } from "../../../domain/valueobjects/findings.ts";
import type { UncheckedFile } from "../../../domain/valueobjects/unchecked.ts";
import type { ResultSchema, Schema } from "../../../domain/valueobjects/schema-model.ts";
import type { RunDialectSettings } from "../../../domain/services/dialect-settings.ts";
import { hasRequirements, TypeRun, type Requirements } from "../../../domain/services/type-run.ts";

export type { RunDialectSettings, SettingsLayer } from "../../../domain/services/dialect-settings.ts";
export { TypeRun } from "../../../domain/services/type-run.ts";
export type { Requirements } from "../../../domain/services/type-run.ts";

// ADR-0037: the run-boundary join registry. A dialect handle self-registers here at its
// first op; `defineFactory` drains it (awaits every registered `settle()`) BEFORE
// `session.flush()`, so an unawaited dialect chain still completes and commits, and an
// unawaited THROWING chain rejects the run contained instead of leaking an
// `unhandledRejection`. Kept generic over "anything with a settle()" — this module has no
// knowledge of dialect-handle.ts internals; the handle reaches the run through run-context.ts.
// `idle` waits for the handle's queued ops without fixing its open directive's content, so an op
// that lands after it still reaches the next flush.
interface RegisteredHandle {
  readonly settle: () => Promise<void>;
  readonly idle: () => Promise<void>;
}

export type AstCacheLimit = number | "unbounded";

/** What the cache needs of a handle: whether its live AST may go, and how to let it go. */
interface CachedAst {
  droppable(): boolean;
  drop(): void;
}

/**
 * A-168: the handles of a Session that hold a live AST, least recently used first. Past the limit
 * it drops the oldest droppable one; an entry that is not droppable stays, even when that keeps
 * more than the limit.
 */
export class AstCache {
  // A Set iterates in insertion order, so re-adding an entry on use keeps the oldest first.
  readonly #entries = new Set<CachedAst>();

  constructor(readonly limit: AstCacheLimit) {}

  use(entry: CachedAst): void {
    this.#entries.delete(entry);
    this.#entries.add(entry);
    if (this.limit === "unbounded") return;
    for (const candidate of this.#entries) {
      if (this.#entries.size <= this.limit) return;
      if (candidate !== entry && candidate.droppable()) {
        this.#entries.delete(candidate);
        candidate.drop();
      }
    }
  }
}

export interface DialectRegistry {
  register(handle: RegisteredHandle): void;
  // A-168: a handle whose AST was dropped and has nothing pending leaves, and registers again on its next op.
  unregister(handle: RegisteredHandle): void;
  drain(): Promise<void>;
  // A-9: awaits every registered handle's idle(), and keeps them registered for the run's end.
  settle(): Promise<void>;
}

async function settleAll(handles: ReadonlyArray<RegisteredHandle>, step: (h: RegisteredHandle) => Promise<void>): Promise<void> {
  const results = await Promise.allSettled(handles.map(step));
  const firstRejection = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (firstRejection !== undefined) {
    throw firstRejection.reason;
  }
}

class DialectRegistryImpl implements DialectRegistry {
  #handles = new Set<RegisteredHandle>();

  register(handle: RegisteredHandle): void {
    this.#handles.add(handle);
  }

  unregister(handle: RegisteredHandle): void {
    this.#handles.delete(handle);
  }

  // Promise.allSettled (never a bare Promise.all): every handle's settle() is awaited
  // regardless of others rejecting, so no settlement is left dangling unobserved; the
  // FIRST rejection (author-chain order) is re-thrown into defineFactory's existing catch.
  async drain(): Promise<void> {
    const handles = [...this.#handles];
    this.#handles.clear();
    await settleAll(handles, (h) => h.settle());
  }

  async settle(): Promise<void> {
    await settleAll([...this.#handles], (h) => h.idle());
  }
}

export interface SessionContext {
  session: Session;
  // A-121: the sourced findings invoked children returned during this run; the factory may hand
  // them on with their own `source`.
  receivedFindings: Array<{ [key: string]: unknown }>;
  // E-47: the unchecked files of the invoked children, which the evaluation carries into its own list.
  receivedUnchecked: UncheckedFile[];
  factory: DirectiveFactory;
  dialects: DialectRegistry;
  // A-168: the live ASTs this Session's handles hold, bounded by the limit of the schematic.
  astCache: AstCache;
  // F2 poison flag (ADR-0037 amendment): Session-scoped, first-wins, set by dialect-handle.ts's
  // step wrapper on the FIRST rejection and consulted at every subsequent step/read() entry
  // so a chained op on a DIFFERENT handle is never attempted as a fresh operation
  // (REQ-DG-07.3) — not merely left uncommitted. Never serialized, never crosses the wire.
  // Plain field, no reverse import: context.ts still imports NOTHING from
  // dialect-handle.ts (F2 fitness-guarded) — dialect-handle.ts reaches this via
  // currentContext().
  sessionFailure?: { reason: unknown };
  // ADR-0077 §C: `packageDir` is the SOLE run anchor — seeded ONCE, eagerly, at the
  // pre-`als.run` chokepoint below, never re-derived per scaffold/copyIn call within the
  // same run. Absent for the bare `defineFactory(fn)` untyped opt-out (byte-for-byte
  // unchanged behavior). There is no containment ceiling anchor anymore (the ancestor-
  // marker walk and `package-root-containment` are retired) — a single-field shape,
  // never a differently-shaped regrowth (REQ-FTG-06 guards this statically and at
  // runtime, REQ-MFB-01.3).
  packageAnchors?: { packageDir: string };
  // The package-files adapter the run was given with `packageDir`, kept beside the anchor
  // (never inside it) for the package-local reads of scaffold, copyIn and templateFile.
  packageFiles?: PackageFiles;
  // A-16: the author-defined dialects the running schematic's library declares (CA-5).
  declaredDialects?: ReadonlySet<string>;
  // CA-40: the dialect settings the runner received, resolved per file when a handle opens it.
  dialectSettings?: RunDialectSettings;
  // CA-47: what the running schematic declared it requires of each dialect, and its qualified name.
  requires?: Requirements;
  name?: string;
  // A-170: what the whole Run shares about the type-aware program.
  typeRun: TypeRun;
}

// ADR-04 (stdio-engine-client, REQ-RUN-06): a non-enumerable, non-configurable brand
// stamped on defineFactory's returned wrapper — arity-independent double-wrap detection
// (RUN-06.2 rejected V1's arity-sniffing: an author's bare `(o, unused) => {}` factory must
// never be misclassified). The symbol stays module-private; only the checker is exported,
// so a caller asks "is this already wrapped" without being able to forge the brand via a
// guessed string key.
const DEFINE_FACTORY_BRAND: unique symbol = Symbol("pbuilder.defineFactory.wrapped");

export function isDefineFactoryWrapped(value: unknown): boolean {
  return typeof value === "function" && Reflect.get(value, DEFINE_FACTORY_BRAND) === true;
}

export function currentContext(): SessionContext {
  return currentRun<SessionContext>();
}

// The one gate every package-local read verb (`scaffold`/`copyIn`/`create({templateFile})`)
// passes through: returns the run's sole anchor and the adapter that reads under it, or
// throws the verb's own no-resolution-anchor `invalid-input` when the run opted out of
// `packageDir`.
export function requirePackageAnchors(missingAnchorMessage: string): { packageDir: string; files: PackageFiles } {
  const { packageAnchors, packageFiles } = currentContext();
  if (packageAnchors === undefined) {
    throw invalidInput(missingAnchorMessage);
  }
  // defineFactory sets both together; an anchor without its adapter is an SDK defect, so it
  // must not read as the author forgetting `packageDir`.
  if (packageFiles === undefined) {
    throw new Error("[pbuilder] internal error: the run has a package directory but no package-files adapter");
  }
  return { packageDir: packageAnchors.packageDir, files: packageFiles };
}

// packageDir accepts a directory URL (import.meta.dir is a Bun string; import.meta.url
// is a file URL some authors may pass instead) — never a file URL pointing at a file.
function resolvePackageDir(packageDir: string | URL): string {
  return typeof packageDir === "string" ? packageDir : fileURLToPath(packageDir);
}

// The package folder a run reads, with the port that reads it, and the qualified name of the
// schematic when the runner received one.
type PackageRun = { files: PackageFiles; dir: string; name?: string };

/**
 * How runtime warnings and errors name a factory without leaking a path: by its folder relative
 * to the project root when the package lies inside it, else by its qualified name, else by no
 * name at all.
 */
export function describeFactory({ files, dir, name }: PackageRun): string {
  const relative = files.relativeInsideRoot(dir);
  if (relative !== undefined) return `factory at ${relative}`;
  return name === undefined ? "factory" : `factory ${name}`;
}

// RBV-05.1 runtime literal (slices load-bearing literals, design §4.4): ONE literal covers
// both present-but-unparseable AND invalid-shape schemas, `<problem>` distinguishing them;
// also reused (with no locator) for non-ENOENT read failures (constraint 4) — same
// "could not be read" vocabulary, since both are "the run boundary could not establish
// what this factory's schema contract is" failures.
function malformedSchemaMessage(
  pkg: PackageRun,
  problem: string,
  line: number | undefined,
  column: number | undefined
): string {
  return `[pbuilder] ${describeFactory(pkg)}: schema.json could not be read: ${problem} ${formatLocator(line, column)}`;
}

function noSchemaWarning(pkg: PackageRun): string {
  return `[pbuilder] ${describeFactory(pkg)}: no schema.json found — running WITHOUT schema-derived input validation`;
}

function emptySchemaWarning(pkg: PackageRun): string {
  return `[pbuilder] ${describeFactory(pkg)}: schema.json declares zero properties — no input validation performed`;
}

// Pre-`als.run` schema-conformance check (ADR-0029, REQ-RBV-01/03/05): validates BEFORE
// SessionContext is built, so a rejection throws with nothing buffered — all-or-nothing holds
// trivially and the rejection never reaches the emit seam. Bare `defineFactory(fn)` (no
// `options`) skips this entirely — the untyped opt-out (REQ-TFO-02) stays byte-for-byte
// unchanged. Read-path posture (SEC-3, constraint 4): ONLY ENOENT maps to the opt-out;
// every other read/parse failure fails closed as a plain Error — deliberately NOT an
// AuthoringError: the closed reason enum (authoring-error-contract V3) has no member for
// a corrupt/unreadable schema file, only for author-input rejections (invalid-input /
// reserved-name). A parsed-but-empty schema (zero declared properties) is distinct from no
// schema at all (REQ-RBV-05.2) — it warns and skips validation, it does not opt out.
// Returns the input the factory receives: with the schema's defaults applied (A-161).
function validateAtRunBoundary(pkg: PackageRun, input: unknown, imposed: readonly string[]): { schema?: Schema; input: unknown } {
  let raw: string | undefined;
  try {
    raw = pkg.files.readText(schemaPathFor(pkg.dir));
  } catch (err) {
    if (err instanceof PackageReadFailure) {
      throw new Error(malformedSchemaMessage(pkg, err.problem, undefined, undefined));
    }
    throw err;
  }
  if (raw === undefined) {
    console.warn(noSchemaWarning(pkg));
    return { input };
  }

  let schema: Schema;
  try {
    schema = parseSchema(raw);
  } catch (err) {
    if (err instanceof SchemaParseFailure) {
      throw new Error(malformedSchemaMessage(pkg, err.problem, err.line, err.column));
    }
    throw err;
  }

  if (schema.properties.length === 0) {
    console.warn(emptySchemaWarning(pkg));
    return { schema, input };
  }

  const resolved = withDefaults(schema, input);
  const findings = validateInput(schema, resolved, imposed);
  const [firstFinding] = findings;
  if (firstFinding !== undefined) {
    throw rejectionFor(firstFinding);
  }
  return { schema, input: resolved };
}

// Reserved-lifecycle-name enforcement (S-004, ADR-0028, REQ-RLN-01/02): resolves
// reserved-name status from the factory package's OWN MODULE STRUCTURE only — never from
// resolved run-time inputs (that is REQ-RBV-01.5's territory) or from `schema.json` field
// names (REQ-RLN-01.4). Non-ENOENT scan failures fail closed, same read-path posture as
// `validateAtRunBoundary` (constraint 4).
function checkReservedNames(pkg: PackageRun): void {
  let reserved: string | undefined;
  try {
    reserved = pkg.files.findReservedSibling(pkg.dir);
  } catch (err) {
    if (!(err instanceof PackageReadFailure)) throw err;
    throw new Error(
      `[pbuilder] ${describeFactory(pkg)}: could not scan for reserved lifecycle names: ${err.problem}`
    );
  }
  if (reserved !== undefined) {
    throw rejectionForReservedName(reserved);
  }
}

// A-14 / A-121 / A-124: the Result as it leaves the factory. An evaluation's Findings are checked
// again once sourced and narrowed, since the `source` it adds counts towards the ceiling (E-40).
// E-47, E-48: they then carry the files the evaluation could not check, and are cut to fit.
function handOn(
  declared: ResultSchema | undefined,
  returned: unknown,
  source: string | undefined,
  inScope: InScope | undefined,
  received: ReadonlyArray<{ [key: string]: unknown }>,
  unchecked: { refused: readonly UncheckedFile[]; carried: readonly UncheckedFile[]; stoppedAt?: string }
): unknown {
  const checked = checkResult(declared, returned, source === undefined);
  if ("problem" in checked) throw rejectionForResult(checked.problem);
  if (source === undefined) return checked.result;
  const handed = handedOnFindings(checked.result as { items: Array<{ [key: string]: unknown }> }, source, inScope, received);
  if ("problem" in handed) throw rejectionForResult(handed.problem);
  const fitted = fitFindings(handed.result.items, uncheckedFiles(unchecked.refused, unchecked.carried, handed.result.items, unchecked.stoppedAt));
  const recheck = checkResult(REPLIED_FINDINGS, fitted);
  if ("problem" in recheck) throw rejectionForResult(recheck.problem);
  return recheck.result;
}

/** What a run of a wrapped factory receives besides its input. */
export interface RunDeps {
  client: EngineClient;
  /** The role of the schematic (CA-14), as the runner received it; only `evaluation` changes the run. */
  role?: string;
  /** The qualified name `collection:schematic` of the schematic, as the runner received it. */
  name?: string;
  /** The dialect settings layers the runner received (CA-40); absent means every dialect reads with its defaults. */
  dialectSettings?: RunDialectSettings;
  /** The limit CA-42 resolves for the schematic; absent means every AST stays, because Launch owns the defaults (CA-43). */
  astCacheLimit?: AstCacheLimit;
  /** What the schematic declared it requires of each dialect (CA-47); absent means nothing. */
  requires?: Requirements;
  /** What the Run shares about the type-aware program (A-170); a run that gives none has its own. */
  typeRun?: TypeRun;
}

/**
 * Builds a SessionContext and runs the factory inside it, flushing buffered
 * directives at run end (REQ-KIT-05) — a write-only factory still emits.
 *
 * All-or-nothing contract (ADR-01): on success the full directive batch is committed;
 * if `fn` throws (or the run-end flush rejects), the staged set is discarded and the
 * engine commits NOTHING. The original (or attributed) error propagates to the caller —
 * a thrown factory never leaves a partial set of mutations committed.
 *
 * `options.packageDir` (pass `import.meta.dir`, never `import.meta.url`) opts a factory
 * into schema-derived run-boundary validation against its adjacent `schema.json`; a bare
 * `defineFactory(fn)` call is the untyped opt-out and runs exactly as before this option
 * existed (REQ-TFO-02).
 *
 * @internal Sanctioned callers only — `src/core/**` and
 * `src/bounded-contexts/authoring/testing/**` (enforced by `test/fitness/fit-29-sanctioned-definefactory-caller.test.ts`).
 * Author code never imports this directly; it calls `runFactoryForTest` (test-time) or the
 * future production runner instead — both wrap this SAME seam internally.
 *
 * @param fn - the authoring logic; receives the resolved, schema-validated input and returns
 * the schematic's Result, or nothing when its `schema.json` declares none (A-14). The Result
 * is checked against that declaration before the flush; the runner resolves to the committed
 * copy. A bare `defineFactory(fn)` declares no Result, so `fn` must return nothing.
 * @param options.packageFiles - the package-files adapter the two reads go through; every
 * caller passes it with `packageDir`.
 * @param options.packageDir - opts into schema-derived input validation and reserved-name
 * enforcement (both structural checks against this package's `schema.json`/sibling files).
 * Pass `import.meta.dir` (a directory) — NOT `import.meta.url` (a file URL; a common
 * misuse). Two opt-out tiers: omit `options` entirely for the untyped, unvalidated escape
 * hatch (REQ-TFO-02); pass `{ packageDir }` with no adjacent `schema.json` to opt into the
 * flow loudly-schemaless (a warning fires on every run, REQ-RBV-03).
 *
 * @remarks
 * A factory package must never declare a sibling module named `pre-execute` or
 * `post-execute` (file or directory form, case-insensitive) — these are reserved lifecycle
 * names for future SDK use and are rejected at this boundary (the `reserved-lifecycle-names`
 * domain). `add`/`remove` are NOT reserved by this check (collection-level naming, deferred
 * to a future L2 scope).
 *
 * @example
 * // 1. Generate the typed Input from schema.json:
 * //      pbuilder-codegen <package-dir>
 * import type { Input } from "./schema.generated.ts";
 *
 * // 2. Internal: wrap a bare author fn into a client-driven runner:
 * const bareFactory = (input: Input) => {
 *   create("server.config.ts", {
 *     template: "export const port = {= .port =};",
 *     options: { port: input.port },
 *   });
 * };
 *
 * const runner = defineFactory<Input>(bareFactory, { packageDir: import.meta.dir });
 * await runner(input, { client });
 *
 * The returned runner takes, besides the client, the `role` and the qualified `name` of the
 * schematic it runs, as the caller received them (CA-19). With the role `evaluation`, `fn`
 * returns its Findings, checked against the shape the role imposes, each finding's `source` is
 * set to `name`, and `fn` receives the scope inputs `include` and `exclude`; every `glob` result
 * is narrowed to the scope and so is every finding with a path (A-120 to A-124). Any other role,
 * or none, runs as a generator.
 */
export function defineFactory<O, R = void>(
  fn: (o: O) => R | Promise<R>,
  options?: ({ packageDir: string | URL; packageFiles: PackageFiles } | { packageDir?: undefined; packageFiles?: undefined }) & {
    declaredDialects?: readonly string[];
  }
): (o: O, deps: RunDeps) => Promise<R> {
  const wrapped = async (o: O, { client, role, name, dialectSettings, astCacheLimit, requires, typeRun = new TypeRun() }: RunDeps): Promise<R> => {
    if (role === "evaluation" && name === undefined) {
      throw new Error("defineFactory: an evaluation factory needs the qualified name collection:schematic of the schematic");
    }
    const source = role === "evaluation" ? name : undefined;
    let packageAnchors: SessionContext["packageAnchors"];
    let packageFiles: SessionContext["packageFiles"];
    let schema: Schema | undefined;
    let inScope: InScope | undefined;
    let input: unknown = o;
    if (source !== undefined) {
      const scope = scopeOf(o);
      if ("problem" in scope) throw rejectionForScopeInput(scope.problem);
      inScope = scope.inScope;
    }
    if (options?.packageDir !== undefined) {
      const pkg: PackageRun = { files: options.packageFiles, dir: resolvePackageDir(options.packageDir), name };
      // REQ-RBV-06: exactly TWO reads, in this order — reserved-name check, then schema
      // validation. No third (containment-ceiling) read exists (ADR-0077 §C).
      checkReservedNames(pkg);
      ({ schema, input } = validateAtRunBoundary(pkg, o, source === undefined ? [] : SCOPE_INPUTS));
      packageAnchors = { packageDir: pkg.dir };
      packageFiles = pkg.files;
    }
    if (hasRequirements(requires)) typeRun.track();
    const ctx: SessionContext = {
      session: new Session(client, inScope, (path, read) => typeRun.touched(path, read)),
      factory: new DirectiveFactory(),
      dialects: new DialectRegistryImpl(),
      astCache: new AstCache(astCacheLimit ?? "unbounded"),
      packageAnchors,
      packageFiles,
      declaredDialects: new Set(options?.declaredDialects),
      dialectSettings,
      requires,
      name,
      typeRun,
      receivedFindings: [],
      receivedUnchecked: [],
    };
    // ADR-01: no `finally` — success (commit) and failure (discard) are distinct paths.
    // The final flush is INSIDE the try, so a flush-time emit rejection (already an
    // AuthoringError via Session.flush) skips commit() and routes to discard + re-throw.
    //
    // ADR-0037: the dialect-handle drain runs BETWEEN `als.run` and `session.flush()` — an
    // unawaited dialect chain (forgotten `await`) still completes and commits; a drain
    // rejection (an unawaited chain that threw) routes through the SAME catch below as a
    // flush rejection already does.
    //
    // A-14: the Result is checked after the drain and before the final flush, so an invalid
    // one takes the discard path below and nothing is written. A bare factory, or one with no `result` in its schema,
    // declares none and must return nothing; the commit then carries no Result.
    try {
      let returned: unknown;
      let stoppedAt: string | undefined;
      try {
        returned = await getSessionAls<SessionContext>().run(ctx, () => fn(input as O));
      } catch (thrown) {
        // E-47: an evaluation ends at a refusal nothing caught, with no findings; any other role fails.
        if (source === undefined || !isFileRefusal(thrown)) throw thrown;
        ctx.session.refusals.record(thrown);
        stoppedAt = thrown.path;
        returned = { items: [] };
      }
      try {
        await ctx.dialects.drain();
      } catch (thrown) {
        // A refusal delivered at drain comes from an op the factory did not await. The Session
        // already recorded it, so the file is listed as unchecked and the returned findings stand.
        if (source === undefined || !isFileRefusal(thrown)) throw thrown;
      }
      const unchecked = { refused: ctx.session.refusals.entries(), carried: ctx.receivedUnchecked, stoppedAt };
      const result = handOn(source === undefined ? schema?.result : SOURCED_FINDINGS, returned, source, inScope, ctx.receivedFindings, unchecked);
      await ctx.session.flush();
      await ctx.session.commit(result, [...typeRun.modulesWithoutTypes]);
      return result as R;
    } catch (thrown) {
      // A thrown `undefined` or `null` would read as success to anyone testing the error.
      const err = thrown ?? new Error(`the factory threw ${String(thrown)}`);
      // REQ-10: double-fault preservation. A discard() rejection (E2) must never replace
      // or swallow the factory's original error (E1) — attach it as cause and re-throw E1.
      try {
        await ctx.session.discard();
      } catch (discardErr) {
        // Never clobber a pre-existing cause chain on E1, and never let a frozen/sealed
        // E1 throw on assignment replace E1 itself — either way E1 must survive unchanged.
        if (err instanceof Error && err.cause === undefined) {
          try {
            err.cause = discardErr;
          } catch {
            // E1 rejected the assignment (frozen/sealed) — propagate E1 unchanged.
          }
        }
      }
      throw err;
    }
  };
  Object.defineProperty(wrapped, DEFINE_FACTORY_BRAND, {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return wrapped;
}
