import type { EngineClient } from "../../../domain/ports/engine-client.ts";
import { type PackageFiles } from "../../../domain/ports/package-files.ts";
import { DirectiveFactory } from "../../../domain/services/directive-factory.ts";
import { Session } from "../../../domain/aggregates/session/session.ts";
import type { RunDialectSettings } from "../../../domain/services/dialect-settings.ts";
export type { RunDialectSettings, SettingsLayer } from "../../../domain/services/dialect-settings.ts";
interface RegisteredHandle {
    readonly settle: () => Promise<void>;
    readonly idle: () => Promise<void>;
}
export interface DialectRegistry {
    register(handle: RegisteredHandle): void;
    drain(): Promise<void>;
    settle(): Promise<void>;
}
export interface SessionContext {
    session: Session;
    receivedFindings: Array<{
        [key: string]: unknown;
    }>;
    factory: DirectiveFactory;
    dialects: DialectRegistry;
    sessionFailure?: {
        reason: unknown;
    };
    packageAnchors?: {
        packageDir: string;
    };
    packageFiles?: PackageFiles;
    declaredDialects?: ReadonlySet<string>;
    dialectSettings?: RunDialectSettings;
}
export declare function isDefineFactoryWrapped(value: unknown): boolean;
export declare function currentContext(): SessionContext;
export declare function requirePackageAnchors(missingAnchorMessage: string): {
    packageDir: string;
    files: PackageFiles;
};
type PackageRun = {
    files: PackageFiles;
    dir: string;
    name?: string;
};
/**
 * How runtime warnings and errors name a factory without leaking a path: by its folder relative
 * to the project root when the package lies inside it, else by its qualified name, else by no
 * name at all.
 */
export declare function describeFactory({ files, dir, name }: PackageRun): string;
/** What a run of a wrapped factory receives besides its input. */
export interface RunDeps {
    client: EngineClient;
    /** The role of the schematic (CA-14), as the runner received it; only `evaluation` changes the run. */
    role?: string;
    /** The qualified name `collection:schematic` of the schematic, as the runner received it. */
    name?: string;
    /** The dialect settings layers the runner received (CA-40); absent means every dialect reads with its defaults. */
    dialectSettings?: RunDialectSettings;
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
export declare function defineFactory<O, R = void>(fn: (o: O) => R | Promise<R>, options?: ({
    packageDir: string | URL;
    packageFiles: PackageFiles;
} | {
    packageDir?: undefined;
    packageFiles?: undefined;
}) & {
    declaredDialects?: readonly string[];
}): (o: O, deps: RunDeps) => Promise<R>;
