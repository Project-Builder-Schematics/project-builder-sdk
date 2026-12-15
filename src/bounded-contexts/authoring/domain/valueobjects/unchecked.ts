import { DialectParseError } from "./parse-error.ts";
import type { FileRefusal, FileRefusalCause } from "./file-refusal.ts";
import { ReadTooLargeError } from "./read-error.ts";

/** A file an evaluation could not check (E-47). `stopped` marks the refusal that ended the evaluation. */
export interface UncheckedFile {
  readonly path: string;
  readonly cause: FileRefusalCause;
  readonly message: string;
  readonly stopped?: true;
}

// What the refusal said, with no bytes of the file and no path (the entry names it).
function messageOf(refusal: FileRefusal): string {
  if (refusal instanceof ReadTooLargeError) return `the file is ${refusal.size} bytes, over the read limit of ${refusal.limit} bytes`;
  if (refusal instanceof DialectParseError) {
    return refusal.line === undefined ? "could not be parsed" : `could not be parsed (first syntax error at line ${refusal.line}, column ${refusal.column})`;
  }
  return "the content is not valid UTF-8 text";
}

/** The file refusals of one run, by path (E-47): a path read twice is one entry, the first refusal's. */
export class RefusalLedger {
  readonly #byPath = new Map<string, UncheckedFile>();

  record(refusal: FileRefusal): void {
    if (!this.#byPath.has(refusal.path)) this.#byPath.set(refusal.path, { path: refusal.path, cause: refusal.cause, message: messageOf(refusal) });
  }

  entries(): readonly UncheckedFile[] {
    return [...this.#byPath.values()];
  }
}
