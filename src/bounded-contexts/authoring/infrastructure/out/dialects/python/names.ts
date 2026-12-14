import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";
import { isValidPython, withTree } from "./ast.ts";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

// The keywords of Python. Soft keywords (`match`, `case`, `type`, `_`) are valid names.
const KEYWORDS: ReadonlySet<string> = new Set(
  (
    "False None True and as assert async await break class continue def del elif else except finally for from " +
    "global if import in is lambda nonlocal not or pass raise return try while with yield"
  ).split(" ")
);

const BASES: ReadonlySet<string> = new Set(["identifier", "attribute", "subscript"]);
const MEMBERS: ReadonlySet<string> = new Set(["function_definition", "class_definition", "decorated_definition"]);

/** Rejects `value` for the argument `argument` of `op`, quoting it as the rules phrase it. */
function refuse(op: string, argument: string, value: unknown, why: string): never {
  throw dialectError(`${op} — \`${argument}\` ${JSON.stringify(value)} is ${why}`);
}

function assertString(op: string, argument: string, value: unknown): asserts value is string {
  if (typeof value !== "string") throw dialectError(`${op} — \`${argument}\` must be a string`);
}

/** Whether `value` is a name Python accepts for a variable, a parameter or a package. */
export const isIdentifier = (value: string): boolean => IDENTIFIER.test(value) && !KEYWORDS.has(value);

export function assertIdentifier(op: string, argument: string, value: unknown): asserts value is string {
  assertString(op, argument, value);
  if (!IDENTIFIER.test(value)) refuse(op, argument, value, "not a Python identifier (letters, digits and _, not starting with a digit)");
  if (KEYWORDS.has(value)) refuse(op, argument, value, "a keyword of Python");
}

/** A function name, or a class name and a method name joined by one dot. */
export function assertTarget(op: string, argument: string, value: unknown): asserts value is string {
  assertString(op, argument, value);
  const parts = value.split(".");
  if (parts.length > 2 || !parts.every(isIdentifier)) refuse(op, argument, value, "not a function name or a `Class.method` of identifiers that are not keywords");
}

/** A dotted name; with `relative`, it may start with dots, and dots alone name a package. */
export function assertModule(op: string, argument: string, value: unknown, relative: boolean): asserts value is string {
  assertString(op, argument, value);
  const dots = /^\.*/.exec(value)![0].length;
  if (dots > 0 && !relative) refuse(op, argument, value, "a relative module, which only `from module import name` can import");
  const rest = value.slice(dots);
  if (dots > 0 && rest === "") return;
  const parts = rest.split(".");
  if (!parts.every((part) => IDENTIFIER.test(part))) refuse(op, argument, value, "not a module (identifiers joined by dots)");
  if (parts.some((part) => KEYWORDS.has(part))) refuse(op, argument, value, "a module with a keyword of Python");
}

/** A base must parse as exactly one name, dotted name or subscript of one, such as `Generic[T]`. */
export function assertBase(op: string, argument: string, value: unknown): asserts value is string {
  assertString(op, argument, value);
  const base = value.trim();
  const source = `class C(${base}):\n    pass\n`;
  const single =
    base.length > 0 &&
    !/[\r\n#]/.test(base) &&
    isValidPython(source) &&
    withTree(source, (root) => {
      const bases = root.namedChildren[0]?.childForFieldName("superclasses")?.namedChildren ?? [];
      if (bases.length !== 1 || !BASES.has(bases[0]!.type) || bases[0]!.text !== base) return false;
      let head = bases[0]!.type === "subscript" ? bases[0]!.childForFieldName("value")! : bases[0]!;
      while (head.type === "attribute") head = head.childForFieldName("object")!;
      return head.type === "identifier";
    });
  if (!single) refuse(op, argument, value, "not exactly one base class (a name, a dotted name or a subscript of one)");
}

/**
 * The member `source` as top-level code, its first line's indentation removed from every line;
 * it must be exactly one function, class or assignment.
 */
export function assertMember(op: string, argument: string, value: unknown): string {
  assertString(op, argument, value);
  const lines = value.replace(/^(\s*\r?\n)+/, "").trimEnd().split(/\r?\n/);
  const base = /^[ \t]*/.exec(lines[0] ?? "")![0];
  const code = lines.map((line) => (line.startsWith(base) ? line.slice(base.length) : line)).join("\n");
  const single =
    code.length > 0 &&
    isValidPython(code) &&
    withTree(code, (root) => {
      const statements = root.namedChildren.filter((child) => child.type !== "comment");
      if (statements.length !== 1) return false;
      const statement = statements[0]!;
      if (MEMBERS.has(statement.type)) return true;
      return statement.type === "expression_statement" && statement.namedChildCount === 1 && statement.namedChild(0)!.type === "assignment";
    });
  if (!single) refuse(op, argument, value, "not exactly one member (a function, a class or an assignment)");
  return code;
}

/**
 * `source` as written, without its trailing whitespace; it must be exactly one top-level function
 * definition, async or decorated, whose first line is not indented. Returns its name and text.
 */
export function assertFunction(op: string, argument: string, value: unknown): { code: string; name: string; text: string } {
  assertString(op, argument, value);
  const code = value.replace(/^(\s*\r?\n)+/, "").trimEnd();
  const found =
    code.length > 0 && isValidPython(code)
      ? withTree(code, (root) => {
          const statements = root.namedChildren.filter((child) => child.type !== "comment");
          const statement = statements[0];
          const definition = statement?.type === "decorated_definition" ? statement.childForFieldName("definition") : statement;
          return statements.length === 1 && definition?.type === "function_definition" ? { name: definition.childForFieldName("name")!.text, text: statement!.text } : undefined;
        })
      : undefined;
  if (found === undefined) refuse(op, argument, value, "not exactly one function definition at the top level");
  return { code, ...found };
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
