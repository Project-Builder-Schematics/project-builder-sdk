import type { Node } from "web-tree-sitter";
import { classify } from "./assignments.ts";
import { placeOf, type PhpReadValue } from "./queries.ts";
import { variableName } from "./syntax.ts";

/** The value a variable argument holds, traced to one assignment of the same scope (A-236). */
export type PhpResolvedValue = PhpReadValue & { kind: ReturnType<typeof classify>["kind"]; line: number; column: number };

const SCOPES = new Set(["function_definition", "method_declaration", "anonymous_function", "arrow_function", "program"]);
const LOOPS = new Set(["while_statement", "do_statement", "for_statement", "foreach_statement"]);
const DESTRUCTURING = new Set(["list_literal", "pair", "array_element_initializer"]);
// Either side of `$a = &$b` makes the two names one variable, so both count as written.
const OTHER_WRITES = new Set([
  "reference_assignment_expression",
  "update_expression",
  "unset_statement",
  "global_declaration",
  "static_variable_declaration",
  "catch_clause",
  "by_ref",
]);

const scopeOf = (node: Node): Node => {
  let at = node.parent!;
  while (!SCOPES.has(at.type)) at = at.parent!;
  return at;
};

/** A closure's `use (&$x)` writes `$x` in the scope that holds the closure, not in the closure. */
const ownerOf = (variable: Node): Node =>
  variable.parent?.type === "by_ref" && variable.parent.parent?.type === "anonymous_function_use_clause" ? scopeOf(variable.parent.parent.parent!) : scopeOf(variable);

/**
 * What `variable` does at its place: a plain `=` to it, alone or in a destructuring (the assignment),
 * another write, or a read (`undefined`). A foreach writes every variable after `as`.
 */
function writeAt(variable: Node): Node | "other" | undefined {
  let child = variable;
  for (let at = variable.parent; at !== null; child = at, at = at.parent) {
    switch (at.type) {
      case "assignment_expression":
        return at.childForFieldName("left")!.id === child.id ? at : undefined;
      case "augmented_assignment_expression":
        return at.childForFieldName("left")!.id === child.id ? "other" : undefined;
      case "foreach_statement":
        return at.namedChildren[0]!.id === child.id ? undefined : "other";
      default:
        if (OTHER_WRITES.has(at.type)) return "other";
        if (!DESTRUCTURING.has(at.type)) return undefined;
    }
  }
  return undefined;
}

const contains = (outer: Node, inner: Node): boolean => outer.startIndex <= inner.startIndex && inner.endIndex <= outer.endIndex;

/** Whether `variable` is bound by the parameters of `scope` or by the `use` list of a closure, by value. */
function isParameter(scope: Node, name: string): boolean {
  const lists = [scope.childForFieldName("parameters"), ...scope.namedChildren.filter((child) => child.type === "anonymous_function_use_clause")];
  return lists.some((list) => list !== null && list.descendantsOfType("variable_name").some((node) => variableName(node!) === name));
}

/** Whether the scope can write a variable no `variable_name` names: `extract()`, a variable variable `$$name`, or `$GLOBALS` at the top of the file. */
function writesUnseen(scope: Node): boolean {
  const own = (type: string) => scope.descendantsOfType(type).filter((node) => scopeOf(node!).id === scope.id);
  if (own("dynamic_variable_name").length > 0) return true;
  if (scope.type === "program" && own("variable_name").some((node) => variableName(node!) === "GLOBALS")) return true;
  return own("function_call_expression").some((node) => node!.childForFieldName("function")?.text.replace(/^\\/, "").toLowerCase() === "extract");
}

/**
 * Whether another call of the scope takes the variable as a whole argument. A function, method or
 * constructor can take it by reference and write it, as `preg_match` does its third argument, and the
 * signature is not in the file. `isset` and `empty` only read.
 */
function passedElsewhere(scope: Node, call: Node, name: string): boolean {
  return scope.descendantsOfType("argument").some((node) => {
    const value = node!.namedChildren.at(-1);
    if (value?.type !== "variable_name" || variableName(value) !== name || scopeOf(node!).id !== scope.id) return false;
    const owner = node!.parent!.parent!;
    const callee = owner.childForFieldName("function")?.text.toLowerCase();
    return owner.id !== call.id && callee !== "isset" && callee !== "empty";
  });
}

/**
 * The value `argument`, a variable, holds where `call` runs (A-236), or every value that can reach it
 * there (A-266).
 *
 * `resolved` is the right side of the last plain `=` to it before the call in the same scope, when that
 * `=` is a statement of the scope's own body, no other write follows it, and no loop around the call
 * writes the variable.
 *
 * `reaching` lists the right side of every plain `=` to it before the call, when `resolved` is absent,
 * every write of the variable in the scope is a plain `=`, one of them is a statement of the scope's own
 * body before the call, no loop around the call writes it, it is not a parameter or a captured variable,
 * no other call takes it as an argument, and nothing in the scope can write it unseen.
 */
export function tracesOf(argument: Node, call: Node, read: (node: Node) => PhpReadValue): { resolved?: PhpResolvedValue; reaching?: PhpResolvedValue[] } {
  const name = variableName(argument);
  if (name === "this") return {};
  const scope = scopeOf(call);
  const writes = scope
    .descendantsOfType("variable_name")
    .filter((node) => variableName(node!) === name && ownerOf(node!).id === scope.id)
    .map((node) => ({ node: node!, write: writeAt(node!) }))
    .filter(({ write }) => write !== undefined);
  for (let at = call.parent; at !== null && at.id !== scope.id; at = at.parent) {
    if (LOOPS.has(at.type) && writes.some(({ node }) => contains(at!, node))) return {};
  }
  const body = scope.type === "program" ? scope : scope.childForFieldName("body");
  const atTop = (assignment: Node) => assignment.parent!.type === "expression_statement" && body !== null && assignment.parent!.parent?.id === body.id;
  const valueOf = (node: Node, assignment: Node): PhpResolvedValue => {
    const value = assignment.childForFieldName("right")!;
    return { ...read(value), kind: classify(value).kind, ...placeOf(node) };
  };
  // A write whose right side holds the call, as in `$q = run($q)`, runs after the call.
  const before = writes.filter(({ node, write }) => node.endIndex <= call.startIndex && !(write !== "other" && contains(write!.childForFieldName("right")!, call)));
  const last = before.at(-1);
  if (last !== undefined && last.write !== "other" && atTop(last.write!)) return { resolved: valueOf(last.node, last.write!) };
  if (writes.some(({ write }) => write === "other") || isParameter(scope, name) || writesUnseen(scope) || passedElsewhere(scope, call, name)) return {};
  const plain = before as { node: Node; write: Node }[];
  return plain.some(({ write }) => atTop(write)) ? { reaching: plain.map(({ node, write }) => valueOf(node, write)) } : {};
}
