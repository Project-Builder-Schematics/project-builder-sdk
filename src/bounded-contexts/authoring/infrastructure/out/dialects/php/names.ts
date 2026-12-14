import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";
import { withTree } from "./ast.ts";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const QUALIFIED = /^\\?[A-Za-z_][A-Za-z0-9_]*(\\[A-Za-z_][A-Za-z0-9_]*)*$/;

// The reserved words of PHP and the reserved type names: no class, interface, trait, enum or alias may take them.
const RESERVED: ReadonlySet<string> = new Set(
  (
    "__halt_compiler abstract and array as break callable case catch class clone const continue declare default die do " +
    "echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for " +
    "foreach function global goto if implements include include_once instanceof insteadof interface isset list match " +
    "namespace new or print private protected public readonly require require_once return static switch throw trait try " +
    "unset use var while xor yield int float bool string true false null void iterable object mixed never self parent"
  ).split(" ")
);

/** The built-in types a `from` option cannot import. */
export const BUILT_IN_TYPES: ReadonlySet<string> = new Set(
  "array bool callable false float int iterable mixed never null object parent self static string true void".split(" ")
);

const TYPE_NODES: ReadonlySet<string> = new Set([
  "named_type",
  "primitive_type",
  "optional_type",
  "union_type",
  "intersection_type",
  "disjunctive_normal_form_type",
]);

/** Rejects `value` for the argument `argument` of `op`, quoting it as the rules phrase it. */
export function refuse(op: string, argument: string, value: unknown, why: string): never {
  throw dialectError(`${op} — \`${argument}\` ${JSON.stringify(value)} is ${why}`);
}

function assertString(op: string, argument: string, value: unknown): asserts value is string {
  if (typeof value !== "string") throw dialectError(`${op} — \`${argument}\` must be a string`);
}

export function assertIdentifier(op: string, argument: string, value: unknown): asserts value is string {
  assertString(op, argument, value);
  if (!IDENTIFIER.test(value)) refuse(op, argument, value, "not a PHP name (letters, digits and _, not starting with a digit)");
}

export const isReserved = (name: string): boolean => RESERVED.has(name.toLowerCase());

/** A class, function or constant name: names joined by `\`, optionally starting with `\`, whose last part is not reserved. */
export function assertQualifiedName(op: string, argument: string, value: unknown): asserts value is string {
  assertString(op, argument, value);
  if (!QUALIFIED.test(value)) refuse(op, argument, value, "not a PHP name (names joined by \\)");
  if (isReserved(value.split("\\").at(-1)!)) refuse(op, argument, value, "a name whose last part is a reserved word of PHP");
}

export function assertNamespace(op: string, argument: string, value: unknown): asserts value is string {
  assertString(op, argument, value);
  if (!QUALIFIED.test(value) || value.startsWith("\\")) refuse(op, argument, value, "not a namespace (names joined by \\)");
}

/** A type must parse as exactly one PHP type: a name, a nullable type, a union, an intersection or a union of intersections. */
export function assertType(op: string, argument: string, value: unknown): asserts value is string {
  assertString(op, argument, value);
  const type = value.trim();
  const single =
    type.length > 0 &&
    withTree(`<?php function f(${type} $x) {}`, (root) => {
      if (root.hasError || root.descendantsOfType("comment").length > 0) return false;
      const parameters = root.descendantsOfType("formal_parameters")[0]?.namedChildren ?? [];
      const node = parameters.length === 1 && parameters[0]!.type === "simple_parameter" ? parameters[0]!.childForFieldName("type") : null;
      return node !== null && TYPE_NODES.has(node.type) && node.text === type;
    });
  if (!single) refuse(op, argument, value, "not exactly one PHP type");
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

export function assertBoolean(op: string, argument: string, value: unknown): void {
  if (value !== undefined && typeof value !== "boolean") throw dialectError(`${op} — \`${argument}\` must be a boolean`);
}

/** Text with every whitespace removed, to compare code as written ignoring whitespace. */
export function compact(text: string): string {
  return text.replace(/\s+/g, "");
}

/** A class name as PHP compares it: without a leading `\`, ignoring case. */
export function className(name: string): string {
  return compact(name).replace(/^\\/, "").toLowerCase();
}
