// A-9: what a parent receives instead of a Result when `invoke` does not return one. These are
// author-facing data types: a parent catches them to recover from a child's failure.

/**
 * A-9: the closed set of reasons a child schematic fails.
 *
 * @example
 * const retryable: ChildFailureReason[] = ["exception"];
 */
export type ChildFailureReason =
  | "exception"
  | "invalid-input"
  | "invalid-result"
  | "runner-guard"
  | "instruction-rejected"
  | "invoke-still-running";

export const CHILD_FAILURE_REASONS: readonly ChildFailureReason[] = [
  "exception",
  "invalid-input",
  "invalid-result",
  "runner-guard",
  "instruction-rejected",
  "invoke-still-running",
];

/**
 * The child schematic failed: its edits are discarded and it returned no Result. Catching it
 * leaves the parent's Session usable.
 *
 * @example
 * try {
 *   await invoke("@company/ui:button", { name: "save" });
 * } catch (error) {
 *   if (!(error instanceof ChildFailedError) || error.reason !== "invalid-input") throw error;
 * }
 */
export class ChildFailedError extends Error {
  /** The child's qualified name, `collection:schematic`. */
  readonly child: string;
  readonly reason: ChildFailureReason;

  constructor(child: string, reason: ChildFailureReason, detail: string) {
    super(`the child schematic "${child}" failed (${reason}): ${detail}`);
    this.name = "ChildFailedError";
    this.child = child;
    this.reason = reason;
  }
}

/**
 * CA-5: the invoked name's collection is not declared in the parent's resolution scope; nothing ran.
 *
 * @example
 * await invoke("forms:render").catch((error) => {
 *   if (!(error instanceof UndeclaredCollectionError)) throw error;
 * });
 */
export class UndeclaredCollectionError extends Error {
  readonly collection: string;

  constructor(collection: string) {
    super(
      `the collection "${collection}" is not declared in the Manifest of this schematic's library; declare it, or invoke a collection the library declares`
    );
    this.name = "UndeclaredCollectionError";
    this.collection = collection;
  }
}

/**
 * CA-5: the invoked name's collection is declared, but has no schematic of that name; nothing ran.
 *
 * @example
 * await invoke("@company/ui:buton").catch((error) => {
 *   if (!(error instanceof UnknownSchematicError)) throw error;
 * });
 */
export class UnknownSchematicError extends Error {
  readonly collection: string;
  readonly schematic: string;

  constructor(collection: string, schematic: string) {
    super(`the collection "${collection}" has no schematic "${schematic}"; check the name, or invoke a schematic the collection declares`);
    this.name = "UnknownSchematicError";
    this.collection = collection;
    this.schematic = schematic;
  }
}

/**
 * The engine running this factory cannot launch a child schematic; nothing ran.
 *
 * @example
 * const result = await invoke("lib:child").catch((error) => {
 *   if (error instanceof InvokeUnavailableError) return undefined;
 *   throw error;
 * });
 */
export class InvokeUnavailableError extends Error {
  constructor() {
    super("this engine cannot invoke a child schematic; upgrade the Project Builder CLI");
    this.name = "InvokeUnavailableError";
  }
}

/** E-2: the most Frames a Run's stack holds, the root Frame included. It has no setting. */
export const FRAME_DEPTH_LIMIT = 32;

/**
 * E-2: the invoke would put more than `limit` Frames on the Run's stack; nothing ran. It is the
 * invoking factory's own error, not its child's: uncaught, it fails that factory's Frame.
 *
 * @example
 * await invoke("lib:tree-node").catch((error) => {
 *   if (!(error instanceof FrameDepthExceededError)) throw error;
 * });
 */
export class FrameDepthExceededError extends Error {
  readonly limit: number;

  constructor(limit: number = FRAME_DEPTH_LIMIT) {
    super(`the invoke would exceed the limit of ${limit} nested schematics on this run's stack; nothing ran`);
    this.name = "FrameDepthExceededError";
    this.limit = limit;
  }
}
