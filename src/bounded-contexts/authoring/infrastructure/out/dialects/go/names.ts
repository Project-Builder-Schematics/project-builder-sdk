import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";
import { isValidGo, withTree } from "./ast.ts";

const IDENTIFIER = /^[\p{L}_][\p{L}\p{Nd}_]*$/u;
// The Go spec also forbids U+FFFD, the replacement character, in an import path.
const IMPORT_PATH_ILLEGAL = "!\"#$%&'()*,:;<=>?[\\]^`{|}\uFFFD";

const KEYWORDS: ReadonlySet<string> = new Set(
  (
    "break default func interface select case defer go map struct chan else goto package switch const " +
    "fallthrough if range type continue for import return var"
  ).split(" ")
);

/** Rejects `value` for the argument `argument` of `op`, quoting it as the rules phrase it. */
export function refuse(op: string, argument: string, value: unknown, why: string): never {
  throw dialectError(`${op} — \`${argument}\` ${JSON.stringify(value)} is ${why}`);
}

export function assertString(op: string, argument: string, value: unknown): asserts value is string {
  if (typeof value !== "string") throw dialectError(`${op} — \`${argument}\` must be a string`);
}

export function isIdentifier(value: string): boolean {
  return IDENTIFIER.test(value) && value !== "_" && !KEYWORDS.has(value);
}

export function assertIdentifier(op: string, argument: string, value: unknown): asserts value is string {
  assertString(op, argument, value);
  if (!IDENTIFIER.test(value)) refuse(op, argument, value, "not a Go identifier (letters, digits and _, not starting with a digit)");
  if (value === "_") refuse(op, argument, value, "the blank identifier, which names nothing");
  if (KEYWORDS.has(value)) refuse(op, argument, value, "a keyword of Go");
}

export function assertImportPath(op: string, argument: string, value: unknown): asserts value is string {
  assertString(op, argument, value);
  if (value === "") refuse(op, argument, value, "empty");
  if (/[\s\p{C}]/u.test(value) || [...value].some((char) => IMPORT_PATH_ILLEGAL.includes(char))) {
    refuse(op, argument, value, "not an import path Go accepts (no space, control character or any of !\"#$%&'()*,:;<=>?[\\]^`{|})");
  }
}

/** A type must parse as exactly one Go type. */
export function assertType(op: string, argument: string, value: unknown): asserts value is string {
  assertString(op, argument, value);
  const type = value.trim();
  const single =
    type.length > 0 &&
    withTree(`package p\nvar _ ${type}\n`, (root) => {
      if (root.hasError || root.descendantsOfType("comment").length > 0 || root.namedChildren.length !== 2) return false;
      const declaration = root.namedChildren[1]!;
      const spec = declaration.type === "var_declaration" && declaration.namedChildren.length === 1 ? declaration.namedChildren[0]! : undefined;
      const node = spec?.type === "var_spec" && spec.childForFieldName("value") === null ? spec.childForFieldName("type") : null;
      return node !== null && node !== undefined && node.text === type;
    });
  // isValidGo adds the semicolons Go inserts at line ends, which the grammar alone misses.
  if (!single || !isValidGo(`package p\nvar _ ${type}\n`)) refuse(op, argument, value, "not exactly one Go type");
}

export function assertOptions(op: string, value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw dialectError(`${op} — \`options\` must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw dialectError(`${op} — \`options\` must hold only ${allowed.map((k) => `\`${k}\``).join(", ")}`);
  }
  return value as Record<string, unknown>;
}

/** Text with every whitespace removed, to compare code as written ignoring whitespace. */
export function compact(text: string): string {
  return text.replace(/\s+/g, "");
}
