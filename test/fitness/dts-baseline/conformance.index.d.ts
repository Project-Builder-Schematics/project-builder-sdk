import type { Dialect, Handle, OpPack } from "../../domain/services/define-dialect.ts";
/**
 * Runtime module contract; native namespace exports also preserve upstream types.
 *
 * @example
 * import type { DialectModule } from "@pbuilder/sdk/conformance";
 * import * as typescript from "@pbuilder/sdk/typescript";
 *
 * const module: DialectModule<typeof typescript.astLibrary> = typescript;
 * const project = new module.astLibrary.Project({ useInMemoryFileSystem: true });
 * const ast = project.createSourceFile("example.ts", "const answer = 1;\n");
 * console.assert(module.astLibrary.Node.isSourceFile(ast));
 */
export interface DialectModule<Library extends object = object> {
    readonly find: (path: string) => Handle<"found", unknown, {}>;
    readonly astLibrary: Library;
}
/**
 * Actual entrypoint, independent adapter-library evidence, and a byte-exact editing exercise.
 * The library exercise receives two arguments; public handle callbacks still receive only the AST.
 *
 * @example
 * // In this repository's test/conformance/ directory:
 * import { testDialect, type DialectFixture } from "@pbuilder/sdk/conformance";
 * import * as module from "@pbuilder/sdk/typescript";
 * import * as expectedAstLibrary from "ts-morph";
 * import { defineDialect } from "../../src/core/define-dialect.ts";
 * import { parse, print } from "../../src/bounded-contexts/authoring/infrastructure/out/dialects/typescript/ast.ts";
 *
 * const exerciseLibrary: DialectFixture<typeof expectedAstLibrary>["libraryExercise"]["modify"] = (ast, library) => {
 *   if (!(ast instanceof library.SourceFile) || !library.Node.isSourceFile(ast)) {
 *     throw new Error("incompatible adapter library");
 *   }
 *   ast.getVariableStatements()[0]!.setDeclarationKind(library.VariableDeclarationKind.Const);
 * };
 * const fixture: DialectFixture<typeof expectedAstLibrary> = {
 *   dialect: defineDialect({ extensions: [".ts"], ast: { parse, print }, ops: {} }),
 *   samples: ["const x = 1;\n"],
 *   module,
 *   expectedAstLibrary,
 *   libraryExercise: {
 *     path: "example.ts", seed: "let answer = 1;\n", expect: "const answer = 1;\n",
 *     modify: exerciseLibrary,
 *   },
 * };
 * await testDialect(fixture);
 */
export interface DialectFixture<Library extends object = object> {
    /** The dialect instance to exercise. */
    dialect: Dialect;
    /** Representative source strings the dialect's parse/print round-trip must survive byte-exact. */
    samples: string[];
    module: DialectModule<Library>;
    /** Independent evidence from the adapter's library dependency, not the tested export. */
    expectedAstLibrary: Library;
    libraryExercise: {
        path: string;
        seed: string;
        expect: string;
        modify: (ast: unknown, library: Library) => void;
    };
    /**
     * A-167, for a dialect that declares settings: for each declared setting that does not name a
     * file, a `sample` that two of its `values` make `read` return differently. A declared setting
     * the fixture does not prove, or one that changes nothing `read` can see, is rejected.
     */
    settingEffects?: Readonly<Record<string, SettingEffect>>;
    /**
     * A-11 stale nodes, for a dialect whose AST hands out nodes: `keep` takes a node from a tree
     * parsed from `seed`, and `use` edits through it. After the tree is re-parsed and retired,
     * `use` must throw.
     */
    staleNode?: {
        seed: string;
        keep: (ast: unknown) => unknown;
        use: (node: unknown) => void;
    };
}
/**
 * What one declared setting changes about how a file is read (A-167): the dialect parses `sample`
 * with each of two `values` of the setting, and `read` must return something different for the two.
 *
 * @example
 * const effect: SettingEffect = {
 *   sample: "enabled: yes\n",
 *   values: ["1.1", "1.2"],
 *   read: (ast) => (ast as { documents: { toJS(): unknown }[] }).documents[0]!.toJS(),
 * };
 */
export interface SettingEffect {
    sample: string;
    values: readonly [unknown, unknown];
    read: (ast: unknown) => unknown;
}
/**
 * One op-invocation recipe `testOpPack` applies to a seeded target: seed the file, run the
 * op `chain` (named pack ops and/or the universal `.modify`), and assert the coalesced
 * `modify`'s content is BYTE-EXACT `expect` — a full-output comparison, never a substring,
 * so one assertion proves both the op's intended effect AND that every other region is
 * byte-stable (REQ-DC-02's unchanged-elsewhere).
 *
 * @example
 * const exercise: OpExercise = {
 *   seed: "export const x = 1;",
 *   chain: [{ op: "addImport", args: ["readFileSync", "node:fs"] }],
 *   expect: 'import { readFileSync } from "node:fs";\nexport const x = 1;',
 * };
 */
export interface OpExercise {
    /** Initial content seeded at `path` (flush-seed-rule, REQ-MC-04) — never a `create()` target. */
    seed: string;
    /** Optional target path; the kit defaults to a stable name using `baseDialect.extensions[0]`. */
    path?: string;
    /** Ops applied in order: a named pack op (`op` + `args`), or the universal `.modify`. */
    chain: ReadonlyArray<{
        readonly op: string;
        readonly args: readonly unknown[];
    } | {
        readonly modify: (ast: unknown) => void;
    }>;
    /** BYTE-EXACT printed content of the coalesced `modify` directive after the chain runs. */
    expect: string;
}
/**
 * Fixture passed to `testOpPack` to drive the conformance suite.
 * The fixture supplies the op-pack under test, the base dialect it augments, and the
 * op-invocation recipes (`exercises`) the kit needs to actually apply each op and assert
 * byte-exact effects — REQUIRED at the type level so an exercise-less fixture cannot
 * silently skip `testOpPack`'s load-bearing per-op assertions (REQ-DC-02..04).
 *
 * @example
 * const fixture: OpPackFixture = {
 *   opPack: myInsertImportOps,
 *   baseDialect: myTypeScriptDialect,
 *   exercises: [
 *     {
 *       seed: "export const x = 1;",
 *       chain: [{ op: "addImport", args: ["readFileSync", "node:fs"] }],
 *       expect: 'import { readFileSync } from "node:fs";\nexport const x = 1;',
 *     },
 *   ],
 * };
 */
export interface OpPackFixture {
    /** The op-pack to exercise against a real base dialect (not a mock). */
    opPack: OpPack;
    /** The base dialect that holds the live AST — required by ADR-0012 (op-packs tested against real dialects). */
    baseDialect: Dialect;
    /** The op-invocation recipes `testOpPack` applies — REQUIRED (rev 5, ADR-0012 amendment). */
    exercises: readonly OpExercise[];
}
export declare function testDialect<Library extends object>(fixture: DialectFixture<Library>): Promise<void>;
/**
 * Runs the conformance suite for an op-pack against a REAL base dialect (never a mock,
 * ADR-0012): for each of `fixture.exercises`, asserts single-op fidelity +
 * unchanged-elsewhere (REQ-DC-02) / coalescing-to-one content-verified (REQ-DC-03) via a
 * no-read run, seam-serializability (REQ-DC-04) over every emitted directive, and — for
 * every multi-op exercise — the read-boundary split (REQ-DC-05.2's live counterpart): a
 * mid-chain `read()` must force exactly TWO cumulative modify directives, never one. Finally,
 * asserts `fixture.baseDialect` survives the four mandatory adversarial samples' round-trip +
 * real-base probe (REQ-DC-06/REQ-DC-08 — additive, not opt-out-able, same mechanism
 * `testDialect` runs), unconditionally on every call whose exercises pass.
 *
 * @example
 * await testOpPack({
 *   opPack: myInsertImportOps,
 *   baseDialect: myTypeScriptDialect,
 *   exercises: [
 *     {
 *       seed: "export const x = 1;",
 *       chain: [{ op: "addImport", args: ["readFileSync", "node:fs"] }],
 *       expect: 'import { readFileSync } from "node:fs";\nexport const x = 1;',
 *     },
 *   ],
 * });
 */
export declare function testOpPack(fixture: OpPackFixture): Promise<void>;
