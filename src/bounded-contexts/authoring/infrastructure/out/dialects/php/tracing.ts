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

/**
 * The value `argument`, a variable, holds where `call` runs: the right side of the last plain `=` to it
 * before the call in the same scope, when that `=` is a statement of the scope's own body, no other
 * write follows it, and no loop around the call writes the variable.
 */
export function resolvedOf(argument: Node, call: Node, read: (node: Node) => PhpReadValue): PhpResolvedValue | undefined {
  const name = variableName(argument);
  if (name === "this") return undefined;
  const scope = scopeOf(call);
  const writes = scope
    .descendantsOfType("variable_name")
    .filter((node) => variableName(node!) === name && ownerOf(node!).id === scope.id)
    .map((node) => ({ node: node!, write: writeAt(node!) }))
    .filter(({ write }) => write !== undefined);
  for (let at = call.parent; at !== null && at.id !== scope.id; at = at.parent) {
    if (LOOPS.has(at.type) && writes.some(({ node }) => node.startIndex >= at!.startIndex && node.endIndex <= at!.endIndex)) return undefined;
  }
  const last = writes.filter(({ node }) => node.endIndex <= call.startIndex).at(-1);
  if (last === undefined || last.write === "other") return undefined;
  const assignment = last.write!;
  const statement = assignment.parent!;
  const body = scope.type === "program" ? scope : scope.childForFieldName("body");
  if (statement.type !== "expression_statement" || body === null || statement.parent?.id !== body.id) return undefined;
  const value = assignment.childForFieldName("right")!;
  return { ...read(value), kind: classify(value).kind, ...placeOf(last.node) };
}
