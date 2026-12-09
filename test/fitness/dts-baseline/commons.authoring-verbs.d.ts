import type { ConflictStrategy, JsonValue } from "../../../domain/valueobjects/wire.ts";
import type { FoundHandle, WritableHandle } from "../../../domain/entities/handle-state.ts";
import type { PendingDirective } from "../pending-directives/render.ts";
import type { GlobOptions } from "../../../domain/services/define-dialect.ts";
/**
 * Locates an existing file and returns a `FoundHandle` for reading or removing it.
 *
 * `read()` resolves `string | undefined`: the content, `undefined` when the path does not
 * exist, or `""` when the file exists but is empty. Branch on the three outcomes with strict
 * `=== undefined` / `=== ""` — NEVER `if (!content)`, which would merge `undefined`, `""`,
 * `"0"` and `"false"` and reintroduce the absent-vs-empty bug. Prefer `classifyContent()`
 * over manual comparisons — it names the trichotomy and gives exhaustive-switch parity.
 *
 * @example
 * const c = await find("src/config.ts").read();
 * if (c === undefined) create("src/config.ts", { template, options });
 * else if (c === "") replaceContent("src/config.ts", seedContent);
 * else replaceContent("src/config.ts", patch(c));
 */
export declare function find(path: string): FoundHandle;
/**
 * Opens every file `pattern` matches as a `FoundHandle`, ordered by path, leaving out every file
 * an `ignore` pattern matches; resolves `[]` when none matches (A-130). `*` matches within one
 * path segment, `?` one character, `**` any number of segments and `{a,b}` either alternative;
 * every other character is literal, so `ignore` is the only way to leave files out. It sees the
 * run (A-131): a file created earlier is listed, one removed earlier is not. Unlike `find`, it
 * is asynchronous, because it lists files first.
 *
 * @example
 * for (const file of await glob("src/domain/**", { ignore: ["**\/*.test.ts"] })) {
 *   const content = await file.read();
 * }
 */
export declare function glob(pattern: string, options?: GlobOptions): Promise<FoundHandle[]>;
/**
 * The typed `invoke` names of a project: `pbuilder-codegen --project` writes
 * `invoke.generated.ts`, which adds one `{ input; result }` entry per declared schematic,
 * keyed `collection:schematic`. Empty until a project adds to it.
 *
 * @example
 * declare module "@pbuilder/sdk/commons" {
 *   interface InvokeRegistry {
 *     "ports:allocate": { input: { service: string }; result: number };
 *   }
 * }
 */
export interface InvokeRegistry {
}
/**
 * A-9: runs the child schematic `name` (`collection:schematic`) with `inputs` and resolves its
 * Result, `undefined` when it returns none. Every edit made before the call is visible to the
 * child, and the child's edits are visible after it. A failed child rejects with a
 * `ChildFailedError` and leaves its edits out; an undeclared collection rejects with an
 * `UndeclaredCollectionError`, an engine that cannot launch a child with an
 * `InvokeUnavailableError`, and an invoke past the run's 32 nested schematics with a
 * `FrameDepthExceededError`. Catching any of them keeps the run going.
 *
 * A name listed in `InvokeRegistry` is typed: its inputs must match the child's Input and the
 * call resolves to its Result. Any other name takes any inputs and resolves to `unknown`.
 *
 * @example
 * const port = await invoke("@company/ports:allocate", { service: "api" });
 */
export declare function invoke<K extends keyof InvokeRegistry>(name: K, ...inputs: {} extends InvokeRegistry[K]["input"] ? [inputs?: InvokeRegistry[K]["input"]] : [inputs: InvokeRegistry[K]["input"]]): Promise<InvokeRegistry[K]["result"]>;
export declare function invoke<N extends string>(name: N extends keyof InvokeRegistry ? never : N, inputs?: {
    readonly [key: string]: JsonValue;
}): Promise<unknown>;
export declare function create(path: string, opts: {
    options: JsonValue | undefined;
    conflict?: ConflictStrategy;
}, template: (options: JsonValue) => string): WritableHandle;
/**
 * Schedules an in-place content replacement for an existing file and returns a `WritableHandle`.
 * A rejected Session (e.g. the target does not exist) throws `AuthoringError`.
 *
 * @example
 * replaceContent("src/config.json", '{ "version": "2.0.0" }');
 */
export declare function replaceContent(path: string, content: string): WritableHandle;
/**
 * Schedules a file deletion. The file must be present when the deletion reaches the engine:
 * deleting a file that does not exist, or that this run already deleted or moved away, is
 * rejected with an `AuthoringError` whose reason is `path-not-found`.
 *
 * @example
 * remove("src/legacy.ts");
 */
export declare function remove(path: string): void;
/**
 * Schedules a file rename (basename only) and returns a `WritableHandle` for the new path.
 * When the new name already exists in the workspace, `conflict` decides (E-4): `"error"`
 * (the default) rejects and both files stay intact, `"overwrite"` replaces it, and
 * `"keep-existing"` skips the rename. A rejected Session throws `AuthoringError`. A rename to the file's own name is a no-op: nothing
 * is sent.
 *
 * @example
 * rename("src/foo.ts", "bar.ts");
 */
export declare function rename(path: string, newName: string, opts?: {
    conflict?: ConflictStrategy;
}): WritableHandle;
/**
 * Schedules a file move to a different directory and returns a `WritableHandle`.
 * When the destination already exists in the workspace, `conflict` decides (E-4): `"error"`
 * (the default) rejects and both files stay intact, `"overwrite"` gives the destination the
 * source's content and removes the source, and `"keep-existing"` skips the move, leaving both
 * files intact. A rejected Session throws `AuthoringError`.
 * A move whose destination equals its source is a no-op, never a collision: nothing is sent
 * (ADR-0017 self-move amendment).
 *
 * @example
 * move("src/utils/helper.ts", "src/shared");
 */
export declare function move(path: string, toDir: string, opts?: {
    conflict?: ConflictStrategy;
}): WritableHandle;
/**
 * Schedules a file copy to a new path and returns a `WritableHandle` for the destination.
 * When the destination already exists in the workspace, `conflict` decides (E-4): `"error"`
 * (the default) rejects, `"overwrite"` replaces it and `"keep-existing"` skips the copy.
 * A rejected Session throws `AuthoringError`.
 *
 * @example
 * copy("src/template.ts", "src/generated/output.ts");
 */
export declare function copy(from: string, to: string, opts?: {
    conflict?: ConflictStrategy;
}): WritableHandle;
/**
 * Returns the Directives still pending in the active Session's buffer, rendered in
 * author vocabulary.
 *
 * Only what is still pending appears — the honest answer to "what will this Session
 * still emit", not "what has this Session emitted in total." A `read()` (or any flush)
 * drains the pending buffer, so Directives already sent no longer appear.
 *
 * Entries carry verb and path — no content or byte preview — plus an optional `kind`
 * (`"rendered" | "copied"`) present only on the package-local-read verbs whose transport
 * is classified: `create` (inline or `templateFile`, `kind: "rendered"`) and `copyIn`
 * (`kind: "copied"`). The tree→tree `copy` verb also materializes content but predates
 * this axis and is never package-local-read/classified, so it carries no `kind`.
 *
 * Call it inside an active factory invocation, like every other `./commons` verb.
 *
 * @example
 * const run = () => {
 *   create("src/index.ts", { template: "export const version = '1.0.0';", options: {} });
 *   find("src/legacy.ts").remove();
 *   for (const entry of pendingDirectives()) {
 *     console.log(entry.verb, entry.path); // "create src/index.ts", then "remove src/legacy.ts"
 *   }
 * };
 *
 * @throws When called outside an active factory invocation, propagates the standard
 * error — authoring verbs "can only be used while a schematic is running" (ADR-0026: the
 * message no longer enumerates individual verbs, so it covers `pendingDirectives` too).
 */
export declare function pendingDirectives(): PendingDirective[];
