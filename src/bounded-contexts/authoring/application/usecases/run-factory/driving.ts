// What a driving adapter in another context needs from the run-factory use case besides
// defineFactory: it reaches Authoring through this application layer, never its domain
// (CODE-LAYOUT:131).

import { AuthoringError, type AuthoringOrigin } from "../../../domain/valueobjects/authoring-error.ts";
import { NotUtf8Error } from "../../../domain/valueobjects/not-utf8-error.ts";
import { DialectParseError } from "../../../domain/valueobjects/parse-error.ts";
import { ReadTooLargeError } from "../../../domain/valueobjects/read-error.ts";
import { locateFirstJsonSyntaxError } from "../../../domain/services/schema/schema-locate.ts";
import { formatLocator } from "../../../domain/services/schema/schema-parse.ts";

/** The origin of an Authoring rejection, or `undefined` for any other error. */
export function authoringOrigin(err: unknown): AuthoringOrigin | undefined {
  return err instanceof AuthoringError ? err.origin : undefined;
}

/**
 * R-16: the structured fault a factory that failed on a file refusal leaves for the engine, as the
 * runner writes it on stderr before its note; `undefined` for any other error.
 */
export function refusalFault(err: unknown): { kind: string; path: string; size?: number; limit?: number } | undefined {
  if (err instanceof ReadTooLargeError) return { kind: "read_ceiling_exceeded", path: err.path, size: err.size, limit: err.limit };
  if (err instanceof NotUtf8Error) return { kind: "not_utf8", path: err.path };
  if (err instanceof DialectParseError) return { kind: "unparsable", path: err.path };
  return undefined;
}

/** Where `raw`, already rejected by `JSON.parse`, breaks: "(line L, column C)" or "(position unknown)". */
export function describeJsonSyntaxError(raw: string): string {
  const locator = locateFirstJsonSyntaxError(raw);
  return formatLocator(locator?.line, locator?.column);
}
