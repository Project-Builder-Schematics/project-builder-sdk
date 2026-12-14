// S-001: the coalescing dialect handle factory (ADR-0037, kit-internal). Owns the seam
// ADR-0006 describes: read-through-parse once, hold ONE live AST, mutate it in place across
// a chain, serialize once — lazily, memoized — at whichever flush first drains it.
//
// Kit-internal handle-factory signature is EXECUTOR LATITUDE (design §4.3, Q4, rev 4): this
// module lives under src/core/**, is never a public subpath, and its shape is not
// fitness-pinned. Only the PUBLIC `find(path)` signature and the `Handle<State, Ast, Ops>`
// TYPE (define-dialect.ts) are frozen.

import { currentRun, getSessionAls } from "../services/run-context.ts";
import { dialectError, dialectParseError, isContained } from "../valueobjects/dialect-error.ts";
import { DialectParseError } from "../valueobjects/parse-error.ts";
import { ReadTooLargeError } from "../valueobjects/read-error.ts";
import { resolveSettings, runSetsDialect, settingsKey, type DialectSettings, type ResolvedSettings, type RunDialectSettings } from "../services/dialect-settings.ts";
import { declares, type Requirements, type TypeRun } from "../services/type-run.ts";
import { RequirementNotDeclaredError } from "../valueobjects/requirement-error.ts";

// Refusals that concern one call and leave the Session usable: E-41, A-162, A-169.
type FileRefusal = ReadTooLargeError | DialectParseError | RequirementNotDeclaredError;
const isFileRefusal = (err: unknown): err is FileRefusal =>
  err instanceof ReadTooLargeError || err instanceof DialectParseError || err instanceof RequirementNotDeclaredError;
import type { DirectiveFactory } from "../services/directive-factory.ts";
import type { OpPack, Handle, Query } from "../services/define-dialect.ts";
import type { Session } from "../aggregates/session/session.ts";
import type { ConflictStrategy, Directive } from "../valueobjects/wire.ts";

type RegisteredHandle = { readonly settle: () => Promise<void>; readonly idle: () => Promise<void> };

// What the Session's AST cache asks of a handle (A-168).
interface CachedAst {
  droppable(): boolean;
  drop(): void;
}

// The fields of the run store `defineFactory` installs that a handle step reads.
type HandleRun = {
  session: Session;
  factory: DirectiveFactory;
  dialects: {
    register(handle: RegisteredHandle): void;
    unregister(handle: RegisteredHandle): void;
  };
  astCache: { use(handle: CachedAst): void };
  sessionFailure?: { reason: unknown };
  declaredDialects?: ReadonlySet<string>;
  dialectSettings?: RunDialectSettings;
  requires?: Requirements;
  name?: string;
  typeRun: TypeRun;
};

interface DialectAst<Ast> {
  parse(source: string, options?: { readonly path: string; readonly settings: ResolvedSettings }): Ast;
  print(ast: Ast): string;
  retire?(ast: Ast): void;
}

// `.modify()`'s `fn` is typed `(ast: Ast) => void`, but TS's void-return compatibility lets an
// author pass an async function anyway — this is the runtime check that catches that case.
function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

// Final-verify fix (F-1, position-independent path channel): keyed by the live AST
// instance itself, so an op can recover its handle's author-facing path WITHOUT any
// positional coupling to the op's own (variable-arity, author-optional) argument list. A
// WeakMap entry lives exactly as long as the AST instance it's keyed on (set once in
// #ensureLive, alongside `#live` itself) — no separate cleanup needed.
const astHandlePaths = new WeakMap<object, string>();

// The print an AST had when the query now running on it started. A query that needs the file's text
// reads it here rather than printing the AST again.
const queryPrints = new WeakMap<object, string>();

/** The text of `ast` as the running query sees it, or `undefined` outside a query. */
export function printedForQuery(ast: object): string | undefined {
  return queryPrints.get(ast);
}

// The settings each handle last read its file with, kept for tests of the contract (A-163, A-166);
// the factory has no way to reach or change them.
const handleSettings = new WeakMap<object, () => ResolvedSettings | undefined>();

// What the Session holds of each handle, kept for tests of A-168; the factory has no way to reach it.
const handleCacheState = new WeakMap<object, () => { live: boolean; registered: boolean }>();

/** @internal Whether the handle holds a live AST and whether the Session registry holds the handle. */
export function cacheStateOf(handle: object): { live: boolean; registered: boolean } | undefined {
  return handleCacheState.get(handle)?.();
}

/** @internal The settings the handle read its file with, or `undefined` before it resolved any. */
export function settingsReadBy(handle: object): ResolvedSettings | undefined {
  return handleSettings.get(handle)?.();
}

// The dispatcher must decide synchronously whether a method returns the handle or a promise,
// and a function's return type is invisible at runtime — so `query()` brands the function.
// It lives here, not in define-dialect.ts, because define-dialect.ts already imports this
// module: the reverse runtime import would be circular.
const queries = new WeakSet<object>();

/** What a dialect needs of the Run to answer `.types()` (A-169 to A-171). */
export interface TypesRequest {
  readonly path: string;
  readonly run: TypeRun;
  readonly dialectSettings: RunDialectSettings | undefined;
  /** Reads the engine as it is now, flushing nothing: pending edits stay pending. */
  read(path: string): Promise<string | undefined>;
  list(pattern: string, ignore?: readonly string[]): Promise<readonly string[]>;
}

// `.types()` answers from the program of the Run, never from the live AST, so it does not run
// through `runQuery`: the brand carries the dialect's builder.
interface TypeQuery {
  readonly dialect: string;
  readonly capability: string;
  readonly build: (request: TypesRequest) => Promise<unknown>;
}

const typeQueries = new WeakMap<object, TypeQuery>();

/**
 * The op-pack entry that gives a handle `.types()`: it resolves to what `build` returns for the
 * file, once the schematic declared `requires: { [dialect]: [capability] }` (A-169).
 */
export function typeQuery<Ast, R>(dialect: string, capability: string, build: (request: TypesRequest) => Promise<R>): Query<Ast, [], R> {
  const branded = (): R => {
    throw new Error("a type query runs through its handle");
  };
  queries.add(branded);
  typeQueries.set(branded, { dialect, capability, build });
  return branded as unknown as Query<Ast, [], R>;
}

/**
 * Marks an op-pack entry as a query: on the handle it ends the chain and resolves to `fn`'s
 * result instead of returning the handle. It runs in chain order on the live AST, so it sees
 * every op chained before it; it emits nothing, and it rejects if it changes the AST.
 *
 * @example
 * const pack = defineOpPack({
 *   push(ast: string[], line: string) { ast.push(line); },
 *   count: query((ast: string[]) => ast.length),
 * });
 * // await dialect.find("a.lines").push("x").count() -> number of lines, "x" included
 */
export function query<Ast, A extends unknown[], R>(fn: (ast: Ast, ...args: A) => R): Query<Ast, A, R> {
  // A fresh wrapper, so `fn` itself stays a plain op wherever it is reused unwrapped.
  const branded = (ast: Ast, ...args: A): R => fn(ast, ...args);
  queries.add(branded);
  return branded as Query<Ast, A, R>;
}

/**
 * Recovers the author-facing handle path for a live AST instance previously registered by
 * `#ensureLive` — the ONLY channel through which an op function can reach the path for its
 * own `dialectError()`-branded message (design §4.4's "on {path}" clause; unreachable any
 * other way, since `Op<Ast>` and `DialectAst.parse()` carry no path parameter). Throws if
 * called with an AST instance never registered by a handle — a contributor bug, not an
 * author-reachable state.
 */
export function handlePathFor(ast: object): string {
  const path = astHandlePaths.get(ast);
  if (path === undefined) {
    throw new Error("dialect-handle: handlePathFor() called with an unregistered AST instance");
  }
  return path;
}

// A getter-backed modify directive: `content` resolves lazily, exactly once, memoized — at
// whichever flush first `JSON.stringify`s the batch (ADR-0006's "serialize once at flush").
// `pendingDirectives()` never triggers this: `renderPendingDirectives` reads only `verb`/`path` (REQ-MC-05).
//
// Row-145: `resolve` is nulled out immediately after its one use (rather than a separate
// `resolved` boolean) — the memoized getter's closure retained the ts-morph `Project` (via
// this print callback's own closure over the live AST) for the directive's entire lifetime
// even after resolving; nulling the reference makes the `Project`/live AST GC-eligible as
// soon as the content is known. Memory-only, no observable behavioral change (see
// test/core/dialect-handle.test.ts's row-145 note — deliberately untested there).
function lazyModifyDirective(path: string, resolveFn: () => string): Directive {
  let cached: string | undefined;
  let resolve: (() => string) | undefined = resolveFn;
  return {
    op: "modify",
    modify: {
      path,
      get content(): string {
        if (resolve !== undefined) {
          cached = resolve();
          resolve = undefined;
        }
        return cached as string;
      },
    },
  };
}

/**
 * Owns the private state (`#tail`, the live AST, the open directive) behind one dialect
 * handle. `createDialectHandle` below wraps this in the public-shaped object literal the
 * `Handle<State, Ast, Ops>` type describes.
 */
class DialectHandleController<Ast, Ops extends OpPack<Ast>> implements CachedAst {
  #tail: Promise<void> = Promise.resolve();
  readonly #dialectAst: DialectAst<Ast>;
  readonly #ops: Ops;
  readonly #path: string;
  readonly #name: string | undefined;
  #live: Ast | undefined;
  #openDirective: Directive | undefined;
  // engine#382: a file refusal from a chainable op, which returns no promise of its own;
  // the next `await` of the handle, or the run's end, throws it.
  #undelivered: FileRefusal | undefined;
  #registered = false;
  readonly #registration: RegisteredHandle = { settle: () => this.settle(), idle: () => this.#tail };
  // A-168: steps chained and not finished, and whether a step failed; either keeps the AST.
  #queued = 0;
  #failed = false;
  // Mutation-gate baseline (ADR-0037 clause 2), seeded from #ensureLive's own read — the
  // ORIGINAL file content, before any op runs. #ensureOpen compares a fresh print against
  // this to decide whether an op actually changed anything (REQ-TSD-08.4's zero-directive
  // no-op) — never re-derived from a print-after-parse (would cost a redundant print).
  #lastEmittedText: string | undefined;
  // A-7: the Session, and its content version of #path, that #live reflects, own writes included.
  #session: Session | undefined;
  #version: number | undefined;
  // A-9: the Session epoch #live was last checked in; an invoke since then may have changed the file.
  #epoch: number | undefined;
  // A-8: set once the handle re-parsed away from a tree, so a failing .modify() names the remedy.
  #retired = false;
  // The print #live had when the last query ended. Only a query that succeeds sets it, and an op or
  // a modify clears it, so the next query can start from it instead of printing again.
  #settledPrint: { ast: Ast; text: string } | undefined;
  // A-168: the content of #path when its AST was dropped. The next parse starts from it while the
  // path's version and the epoch are the ones #live reflected, and reads the file otherwise.
  #droppedContent: string | undefined;
  readonly #declaration: DialectSettings | undefined;
  #settings: ResolvedSettings | undefined;

  constructor(dialectAst: DialectAst<Ast>, ops: Ops, path: string, name: string | undefined, declaration: DialectSettings | undefined) {
    this.#dialectAst = dialectAst;
    this.#ops = ops;
    this.#path = path;
    this.#name = name;
    this.#declaration = declaration;
  }

  get settings(): ResolvedSettings | undefined {
    return this.#settings;
  }

  // CA-35: the settings of this file, resolved from the layers the runner received.
  async #resolveSettings(session: Session): Promise<ResolvedSettings | undefined> {
    const declaration = this.#declaration;
    if (declaration === undefined) return undefined;
    const key = settingsKey(declaration, this.#name) as string;
    const run = currentRun<HandleRun>().dialectSettings;
    this.#settings = await resolveSettings(declaration, key, run, this.#path, (path) => session.read(path));
    return this.#settings;
  }

  get path(): string {
    return this.#path;
  }

  get cacheState(): { live: boolean; registered: boolean } {
    return { live: this.#live !== undefined, registered: this.#registered };
  }

  // A-16: a handle opened inside a run fails the run at its end even when no step follows.
  // Outside a run there is no declared set yet, so the first step checks instead.
  checkDeclaredInRun(): void {
    const run = getSessionAls().getStore() as HandleRun | undefined;
    if (run === undefined) return;
    const declaration = this.#declaration;
    const resolves = declaration !== undefined && runSetsDialect(run.dialectSettings, settingsKey(declaration, this.#name) as string);
    if (resolves) this.#enqueue(() => this.#resolveSettings(run.session).then(() => undefined));
    else if (this.#name !== undefined) this.#enqueue(() => {});
  }

  #assertDeclared(ctx: HandleRun): void {
    if (this.#name !== undefined && ctx.declaredDialects?.has(this.#name) !== true) {
      throw dialectError(
        `the dialect "${this.#name}" is not declared in the Manifest of this schematic's library — ` +
          `add it to the "dialects" section of its project-builder.json.`
      );
    }
  }

  get ops(): Ops {
    return this.#ops;
  }

  // The ONE containment primitive (ADR-0037, Q3): chains `step` onto `#tail` and
  // EAGER-marks the updated `#tail` handled, synchronously, in the same turn — before
  // returning to the caller. This closes the pre-drain `unhandledRejection` window for a
  // forgotten-`await` throwing chain; the real rejection stays observable on `#tail` for
  // author-`await` and `settle()`, and on the returned step-result promise for callers
  // (like `read()`) that surface the step's value.
  //
  // F2 poison flag (ADR-0037 amendment, REQ-DG-07.3): every step and every read() route
  // through this ONE wrapper. SAME-handle fail-closed sequencing is emergent — a rejected
  // `#tail` already skips `guardedStep` via ordinary promise-chain semantics, no flag
  // needed. The flag exists for the CROSS-handle case: a different handle's `#tail` is
  // independent, so without this check its step WOULD run (mutate/buffer) even though
  // nothing ever commits. `ctx.sessionFailure` is consulted at step entry (never attempted as a
  // fresh operation) and set FIRST-WINS on catch (the earliest rejection in the Session is the
  // one every later op/read surfaces, unchanged).
  //
  // engine#382, A-162: a file refusal does not fail the Session, so the author can catch it and
  // continue; `delivers` says whether the author receives this step's promise. The handle's tail
  // recovers from it, and a later op on the same file meets the same limit.
  #chain<T>(step: () => T | Promise<T>, delivers = true): Promise<T> {
    const guardedStep = async (): Promise<T> => {
      const ctx = currentRun<HandleRun>();
      if (ctx.sessionFailure !== undefined) {
        this.#queued -= 1;
        throw ctx.sessionFailure.reason;
      }
      try {
        this.#assertDeclared(ctx);
        return await step();
      } catch (err) {
        if (isFileRefusal(err)) {
          this.#undelivered = delivers ? undefined : (this.#undelivered ?? err);
          throw err;
        }
        this.#failed = true;
        if (ctx.sessionFailure === undefined) {
          ctx.sessionFailure = { reason: err };
        }
        throw ctx.sessionFailure.reason;
      } finally {
        this.#queued -= 1;
      }
    };
    this.#queued += 1;
    const result = this.#tail.then(guardedStep);
    this.#tail = result.then(
      () => undefined,
      (err: unknown) => {
        if (!isFileRefusal(err)) throw err;
      }
    );
    this.#tail.catch(() => {
      // Eager shadow-catch — intentionally empty. See module doc + ADR-0037.
    });
    this.#registerOnce();
    return result;
  }

  #enqueue(step: () => void | Promise<void>): void {
    void this.#chain(step, false);
  }

  #throwUndelivered(): void {
    const err = this.#undelivered;
    this.#undelivered = undefined;
    if (err !== undefined) throw err;
  }

  #bufferDirective(build: (factory: DirectiveFactory) => Directive): void {
    this.#enqueue(() => {
      const { session, factory } = currentRun<HandleRun>();
      session.buffer(build(factory));
    });
  }

  #registerOnce(): void {
    if (this.#registered) return;
    this.#registered = true;
    currentRun<HandleRun>().dialects.register(this.#registration);
  }

  // A-168: called after the freshness loop, so #live is the AST the step is about to use.
  #use(): void {
    currentRun<HandleRun>().astCache.use(this);
  }

  droppable(): boolean {
    const { session } = currentRun<HandleRun>();
    return (
      this.#live !== undefined &&
      this.#queued === 0 &&
      !this.#failed &&
      this.#undelivered === undefined &&
      !this.#hasOpenPendingDirective(session)
    );
  }

  // A drained directive prints the AST it was built from, so its content is read before the AST goes.
  drop(): void {
    this.#droppedContent = this.#openDirective?.op === "modify" ? this.#openDirective.modify.content : this.#lastEmittedText;
    this.#dialectAst.retire?.(this.#live as Ast);
    this.#retired = true;
    this.#live = undefined;
    this.#openDirective = undefined;
    this.#settledPrint = undefined;
    this.#registered = false;
    currentRun<HandleRun>().dialects.unregister(this.#registration);
  }

  // A-7: #live is a cache of the path's content, fresh while no other writer moved the path's
  // content version since it was parsed. Callers loop `while (!#isFresh()) await #reparse()` and
  // run the op in the same synchronous turn as the last check, so no write can land in between.
  #isFresh(): boolean {
    const { session } = currentRun<HandleRun>();
    return (
      this.#live !== undefined &&
      session === this.#session &&
      session.versionOf(this.#path) === this.#version &&
      session.epoch === this.#epoch
    );
  }

  // The read flushes pending edits first; a version that moves while the read is in flight means
  // the content read is already stale, so the caller's loop reads again.
  async #reparse(): Promise<void> {
    const { session } = currentRun<HandleRun>();
    const version = session.versionOf(this.#path);
    const epoch = session.epoch;
    // Only the epoch moved: an invoke ran, and the file is re-parsed only if the child changed it.
    const recheck = this.#live !== undefined && session === this.#session && version === this.#version;
    const retained = this.#live === undefined && session === this.#session && version === this.#version && epoch === this.#epoch;
    let content: string | undefined;
    if (retained && this.#droppedContent !== undefined) {
      await session.flush();
      content = this.#droppedContent;
    } else {
      content = await session.read(this.#path);
    }
    if (session.versionOf(this.#path) !== version) return;
    if (recheck && content === this.#printContained()) {
      this.#epoch = epoch;
      return;
    }
    if (content === undefined) {
      throw dialectError(`"${this.#path}" does not exist — create it first in this run`);
    }
    const settings = await this.#resolveSettings(session);
    if (session.versionOf(this.#path) !== version) return;
    let next: Ast;
    try {
      next = this.#dialectAst.parse(content, { path: this.#path, settings: settings ?? {} });
    } catch (cause) {
      throw dialectParseError(this.#path, cause);
    }
    // The drained directive prints the AST it was built from; fix its content before retiring it.
    if (this.#openDirective?.op === "modify") void this.#openDirective.modify.content;
    if (this.#live !== undefined) {
      this.#dialectAst.retire?.(this.#live);
      this.#retired = true;
    }
    this.#live = next;
    this.#droppedContent = undefined;
    astHandlePaths.set(next as object, this.#path);
    this.#lastEmittedText = content;
    this.#openDirective = undefined;
    this.#session = session;
    this.#version = version;
    this.#epoch = epoch;
  }

  #printContained(ast: Ast = this.#live as Ast): string {
    try {
      return this.#dialectAst.print(ast);
    } catch {
      throw dialectError(`could not print "${this.#path}"`);
    }
  }

  // Shared predicate (row-141/row-136): is this handle's own AST-op directive still
  // buffered, undrained? #ensureOpen consults it to skip re-registration while the prior
  // directive is still pending; runReplaceContent consults the SAME check to reject a
  // conflicting .replaceContent() (ADR-0039). `session` is passed in rather than re-derived
  // via currentRun() — both call sites already have it in scope from their own context
  // lookup.
  #hasOpenPendingDirective(session: Session): boolean {
    return this.#openDirective !== undefined && session.isPending(this.#openDirective);
  }

  // FIT-19 orphan guard (ADR-0037): re-registers a FRESH directive whenever the prior one
  // is no longer present in the session's pending buffer (an IDENTITY check, never a value
  // check) — this is what turns a global flush mid-chain into the split-into-two-modifies
  // contract (REQ-MC-02), with no edit lost and no double-buffer.
  //
  // Mutation gate (ADR-0037 clause 2, row-141): registration only happens if the op
  // actually changed the print vs #lastEmittedText — a true no-op (e.g. removeImport on an
  // absent binding) never registers, so its run emits ZERO directives (REQ-TSD-08.4). Must
  // be called AFTER the op has run (never before) so the print reflects its effect.
  //
  // Judgment-day round 2 (convergence fix, generalizes round 1's Issue 1): a directive can
  // drain WITHOUT this handle's own read() ever running — a DIFFERENT handle's read() is
  // ALSO a global flush-before-read (ADR-0015) and drains this handle's open directive too.
  // So the "was it drained?" re-baseline can't live only in read() (round 1's fix) — it has
  // to run HERE, right before the gate, for BOTH drain sources. When #hasOpenPendingDirective
  // is false but #openDirective is still set, the prior directive was drained (by either
  // path) since it was last registered: re-baseline #lastEmittedText to its content — the
  // getter memoized the print the instant flush's JSON.stringify walked it (module doc,
  // "serialize once ... at whichever flush first" — the value is already fixed, no fresh
  // print needed nor possible after the op already mutated the live AST past it) — and clear
  // #openDirective so the zero-directive gate below re-evaluates against the fresh baseline
  // instead of unconditionally re-registering a byte-identical directive.
  #ensureOpen(): void {
    const { session } = currentRun<HandleRun>();
    // An async op let another writer change the path; printing #live now would erase that write.
    if (session.versionOf(this.#path) !== this.#version) {
      throw dialectError(`"${this.#path}" changed while an op on it ran — await each op before another writer edits the file`);
    }
    if (this.#hasOpenPendingDirective(session)) {
      return;
    }
    if (this.#openDirective !== undefined) {
      if (this.#openDirective.op === "modify") {
        this.#lastEmittedText = this.#openDirective.modify.content;
      }
      this.#openDirective = undefined;
    }
    if (this.#printContained() === this.#lastEmittedText) {
      return;
    }
    const live = this.#live as Ast;
    this.#openDirective = lazyModifyDirective(this.#path, () => this.#printContained(live));
    session.buffer(this.#openDirective);
    this.#version = session.versionOf(this.#path);
  }

  // Shared containment primitive (ADR-0037 amendment clause 1): runs `fn`, awaits a
  // thenable result INSIDE the try (so an async op's rejection is contained, never an
  // unhandled rejection), and on catch discriminates by the WeakSet brand (`isContained`,
  // NEVER `message.startsWith`) — a caught error already carrying the brand (an author's
  // deliberate `dialectError` reject) is RETHROWN VERBATIM (REQ-DG-06.5, no double-wrap, no
  // `.cause`); any foreign error is wrapped fresh via `dialectError(foreignTail)`.
  //
  // Synchronous for a synchronous `fn`, so an op and the #ensureOpen after it run in the turn of
  // the freshness check (A-7); only a thenable result returns a promise.
  #invokeContained(fn: () => unknown, foreignTail: string): Promise<void> | undefined {
    const rethrow = (caught: unknown): never => {
      if (isContained(caught)) throw caught;
      throw dialectError(foreignTail);
    };
    let result: unknown;
    try {
      result = fn();
    } catch (caught) {
      rethrow(caught);
    }
    return isThenable(result) ? Promise.resolve(result).then(() => undefined, rethrow) : undefined;
  }

  // Chaining is the WRAPPER's job (createDialectHandle, below) — these return void; the
  // wrapper's dispatchers always return the public handle object, never `this` controller.
  // `opName` names the tail for BOTH the foreign-wrap message (constraint: `{op}() on
  // "{path}" threw`) and #ensureOpen runs AFTER the op (never before) — the mutation gate
  // needs the op's effect already applied to compare against the baseline.
  //
  // Final-verify fix (F-1): the author-facing path is NEVER threaded as a runtime arg to
  // `fn` — a trailing positional arg collided with the `options` slot whenever an
  // add-op's OWN optional trailing param was omitted (the common call form), silently
  // rendering "on \"undefined\"" in the collision message. The path channel is now
  // POSITION-INDEPENDENT: `astHandlePaths` (module scope above), keyed by the live AST
  // instance itself, set once in #ensureLive. An op needing the path for its own
  // dialectError()-branded message calls the exported `handlePathFor(ast)` — no arity
  // coupling to the author's own (variable, optional) argument list, so this is immune to
  // however many params the author did or didn't supply.
  runOp(fn: (ast: Ast, ...args: unknown[]) => void, args: unknown[], opName: string): void {
    this.#enqueue(async () => {
      while (!this.#isFresh()) await this.#reparse();
      this.#use();
      this.#settledPrint = undefined;
      const pending = this.#invokeContained(() => fn(this.#live as Ast, ...args), `${opName}() on "${this.#path}" threw`);
      if (pending !== undefined) await pending;
      this.#ensureOpen();
    });
  }

  // Sequenced on #tail like an op, but it never calls #ensureOpen: a query only reads the live
  // AST, so it registers no directive (#ensureLive's first read still drains, as for an op).
  // The print comparison is what keeps it read-only: a query that edits the AST would
  // otherwise smuggle its edit into the next op's directive. `.inspect()` runs through here too,
  // under its own name and its own wording for a change.
  runQuery(
    fn: (ast: Ast, ...args: unknown[]) => unknown,
    args: unknown[],
    name: string,
    changed = `${name}() is a query and must not change`
  ): Promise<unknown> {
    return this.#chain(async () => {
      while (!this.#isFresh()) await this.#reparse();
      this.#use();
      const live = this.#live as Ast;
      const settled = this.#settledPrint;
      this.#settledPrint = undefined;
      const before = settled?.ast === live ? settled.text : this.#printContained();
      let result: unknown;
      queryPrints.set(live as object, before);
      try {
        await this.#invokeContained(async () => {
          result = await fn(live, ...args);
        }, `${name}() on "${this.#path}" threw`);
      } finally {
        queryPrints.delete(live as object);
      }
      const after = this.#printContained();
      if (after !== before) {
        throw dialectError(`${changed} "${this.#path}"`);
      }
      this.#settledPrint = { ast: live, text: after };
      return result;
    });
  }

  // Council fix pass (security note 1, ADR-0037): an ASYNC `fn` is awaited INSIDE the SAME
  // shared containment `runOp` uses (`#invokeContained`) — the enqueued step already runs
  // in the async `#tail` chain, so awaiting is natural. Without this, `fn`'s returned
  // promise floats unobserved: a rejection surfaces as an uncontained `unhandledRejection`
  // (leaking the raw internal message) while the run COMMITS as if successful, and a
  // resolve-after-delay's mutation may race the print.
  runModify(fn: (ast: Ast) => void): void {
    this.#enqueue(async () => {
      while (!this.#isFresh()) await this.#reparse();
      this.#use();
      this.#settledPrint = undefined;
      const remedy = this.#retired
        ? ` — if it uses a node kept from before "${this.#path}" was re-parsed, look the node up again inside .modify()`
        : "";
      const pending = this.#invokeContained(() => fn(this.#live as Ast), `modify() on "${this.#path}" threw${remedy}`);
      if (pending !== undefined) await pending;
      this.#ensureOpen();
    });
  }

  // ADR-0039 (row-136, amended by ADR-0050): rejects when this handle's own open AST-op
  // directive is STILL PENDING (undrained) — the IDENTICAL predicate #ensureOpen already
  // tests. This guard follows the SEMANTICS (wholesale replace clobbering a pending
  // structured edit), not the verb spelling — it lives here, never on `.modify(fn)`
  // (REQ-MC-08.5: `.modify(fn)` coalesces freely, no guard). Checked INSIDE the enqueued
  // step (not at call time): #openDirective is only set once addImport's own async step has
  // actually run, which #tail sequencing guarantees has happened by the time THIS step
  // executes. `.read()` remains the documented escape (it drains the pending directive
  // first, so a `.replaceContent()` chained after a `.read()` is unaffected).
  runReplaceContent(content: string): void {
    this.#enqueue(() => {
      const { session, factory } = currentRun<HandleRun>();
      if (this.#hasOpenPendingDirective(session)) {
        throw dialectError(
          `cannot .replaceContent() "${this.#path}" while a structured edit is pending — the pending edit would be lost; call .read() to commit it first, then .replaceContent()`
        );
      }
      session.buffer(factory.modify({ path: this.#path, content }));
    });
  }

  runRename(newName: string, opts?: { conflict?: ConflictStrategy }): void {
    this.#relocate((factory) => factory.rename({ path: this.#path, newName, conflict: opts?.conflict }));
  }

  runMove(toDir: string, opts?: { conflict?: ConflictStrategy }): void {
    this.#relocate((factory) => factory.move({ path: this.#path, toDir, conflict: opts?.conflict }));
  }

  // The handle's own rename or move, buffered after its still-pending edit, is not another writer:
  // the next op joins that edit, which reaches the engine before the relocation, as it did before
  // A-7. With nothing pending the version moves, and the next op reads the old path again.
  #relocate(build: (factory: DirectiveFactory) => Directive): void {
    this.#enqueue(() => {
      const { session, factory } = currentRun<HandleRun>();
      const absorb = this.#hasOpenPendingDirective(session) && session === this.#session && session.versionOf(this.#path) === this.#version;
      session.buffer(build(factory));
      if (absorb) this.#version = session.versionOf(this.#path);
    });
  }

  runCopy(to: string, opts?: { conflict?: ConflictStrategy }): void {
    this.#bufferDirective((factory) => factory.copy({ from: this.#path, to, conflict: opts?.conflict }));
  }

  runRemove(): void {
    this.#bufferDirective((factory) => factory.remove({ path: this.#path }));
  }

  // Sequenced on #tail (author order): a mid-chain read must observe every op enqueued
  // before it. Session.read is the GLOBAL flush-before-read (ADR-0015) — this drains this
  // handle's own open directive (and every other handle's), which is exactly what makes
  // read-your-own-writes hold (REQ-MC-02.2). The drain itself needs no re-baseline here:
  // #ensureOpen (judgment-day round 2) detects a drained-but-still-set #openDirective on
  // the NEXT op, from EITHER drain source (this handle's own read(), like this one, or a
  // different handle's), and re-baselines from the drained directive's memoized content —
  // one mechanism instead of two subtly different ones.
  read(): Promise<string | undefined> {
    return this.#chain(async () => {
      const { session } = currentRun<HandleRun>();
      return session.read(this.#path);
    });
  }

  // A-169: asks the program of the Run for the types of this file. It runs in chain order but reads
  // nothing of the live AST, so the answer describes the file as it was when the Run started.
  runTypes({ dialect, capability, build }: TypeQuery): Promise<unknown> {
    return this.#chain(() => {
      const { requires, name, session, typeRun, dialectSettings } = currentRun<HandleRun>();
      if (!declares(requires, dialect, capability)) throw new RequirementNotDeclaredError(dialect, capability, name);
      return build({
        path: this.#path,
        run: typeRun,
        dialectSettings,
        read: (path) => session.peek(path),
        list: (pattern, ignore) => session.peekList(pattern, ignore),
      });
    });
  }

  // Awaited by the run-boundary drain, and delegated to by `then()` for an author `await`.
  // Force-resolves the open directive's getter AFTER `#tail` settles, so a print-throw
  // surfaces here (at drain) rather than silently later.
  settle(): Promise<void> {
    return this.#tail.then(() => {
      this.#throwUndelivered();
      if (this.#openDirective?.op === "modify") {
        // Trigger (and thereby memoize) the lazy getter now.
        void this.#openDirective.modify.content;
      }
    });
  }

  then<TResult1 = void, TResult2 = never>(
    onfulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): PromiseLike<TResult1 | TResult2> {
    return this.#tail.then(() => this.#throwUndelivered()).then(onfulfilled, onrejected);
  }
}

/**
 * Builds the public-shaped `Handle<"found", Ast, Ops>` object backed by a
 * `DialectHandleController`. Op methods are attached dynamically from `ops`' own keys —
 * `Object.keys(ops)` is exactly the set `OpMethods<Ast, Ops>` describes at the type level.
 */
export function createDialectHandle<Ast, Ops extends OpPack<Ast>>(
  dialectAst: DialectAst<Ast>,
  ops: Ops,
  path: string,
  name?: string,
  settings?: DialectSettings
): Handle<"found", Ast, Ops> {
  const controller = new DialectHandleController<Ast, Ops>(dialectAst, ops, path, name, settings);
  controller.checkDeclaredInRun();

  // Every chaining method returns `handle` (the PUBLIC wrapper below), never the
  // controller directly — the author-facing chain must keep landing on an object that
  // carries `.modify`/`.push`(op methods)/etc., which the controller itself does not expose.
  // Safe forward reference: these are closures, only evaluated when called — by then
  // `handle` below is already assigned.
  const base = {
    read: () => controller.read(),
    modify: (fn: (ast: Ast) => void) => {
      controller.runModify(fn);
      return handle;
    },
    inspect: (fn: (ast: Ast) => unknown) => controller.runQuery(fn, [], "inspect", "inspect() must not change"),
    replaceContent: (content: string) => {
      controller.runReplaceContent(content);
      return handle;
    },
    rename: (newName: string, opts?: { conflict?: ConflictStrategy }) => {
      controller.runRename(newName, opts);
      return handle;
    },
    move: (toDir: string, opts?: { conflict?: ConflictStrategy }) => {
      controller.runMove(toDir, opts);
      return handle;
    },
    copy: (to: string, opts?: { conflict?: ConflictStrategy }) => {
      controller.runCopy(to, opts);
      return handle;
    },
    remove: () => {
      controller.runRemove();
    },
    then: (
      onfulfilled?: ((value: void) => unknown) | null,
      onrejected?: ((reason: unknown) => unknown) | null
    ) => controller.then(onfulfilled, onrejected),
  };

  // The op-derived members — one bound dispatcher per key in `ops` (exactly what
  // `OpMethods<Ast, Ops>` describes at the type level): a query resolves to its value, any
  // other op chains.
  const opMethods = Object.fromEntries(
    Object.keys(ops).map((opName) => [
      opName,
      (...args: unknown[]) => {
        const op = ops[opName] as (ast: Ast, ...a: unknown[]) => unknown;
        const types = typeQueries.get(op);
        if (types !== undefined) return controller.runTypes(types);
        if (queries.has(op)) return controller.runQuery(op, args, opName);
        controller.runOp(op, args, opName);
        return handle;
      },
    ])
  );

  const handle = Object.assign({}, base, opMethods) as unknown as Handle<"found", Ast, Ops>;
  // A getter, not a copied value: a relocation returns this same handle, so `path` must report
  // whatever path the controller's next op acts on.
  Object.defineProperty(handle, "path", { get: () => controller.path, enumerable: true });
  handleSettings.set(handle, () => controller.settings);
  handleCacheState.set(handle, () => controller.cacheState);
  return handle;
}
