import { DialectParseError } from "./parse-error.ts";
import { NotUtf8Error } from "./not-utf8-error.ts";
import { ReadTooLargeError } from "./read-error.ts";

/** Why the SDK refused a file (E-47). */
export type FileRefusalCause = "not-utf8" | "unparsable" | "read-ceiling";

// A Record keyed by the type, so a cause added to the type and not here fails to compile.
const CAUSES: Record<FileRefusalCause, true> = { "not-utf8": true, unparsable: true, "read-ceiling": true };
export const FILE_REFUSAL_CAUSES = Object.keys(CAUSES) as FileRefusalCause[];

/**
 * A refusal that concerns one file: its content is not valid UTF-8 (E-46), a Dialect cannot parse
 * it (A-162) or it is over the read ceiling (E-41). It leaves the Session usable, so a factory can
 * catch it and skip the file.
 *
 * @example
 * try {
 *   await find("assets/logo.png").read();
 * } catch (error) {
 *   if (!isFileRefusal(error)) throw error;
 *   const { path, cause }: FileRefusal = error;
 * }
 */
export type FileRefusal = Error & { readonly path: string; readonly cause: FileRefusalCause };

/**
 * Whether `error` is a file refusal: a `NotUtf8Error`, a `DialectParseError` or a `ReadTooLargeError`.
 * A missing requirement (`RequirementNotDeclaredError`) is not one.
 *
 * @example
 * for (const file of await ts.glob("src/**\/*.ts")) {
 *   try {
 *     items.push(...(await file.calls("crypto.createHash")));
 *   } catch (error) {
 *     if (!isFileRefusal(error)) throw error;
 *     skipped.push(`${error.path}: ${error.cause}`);
 *   }
 * }
 */
export function isFileRefusal(error: unknown): error is FileRefusal {
  return error instanceof NotUtf8Error || error instanceof DialectParseError || error instanceof ReadTooLargeError;
}
