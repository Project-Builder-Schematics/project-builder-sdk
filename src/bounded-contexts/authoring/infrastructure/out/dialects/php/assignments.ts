import type { Node } from "web-tree-sitter";
import { withTree, type PhpDocument } from "./ast.ts";
import { CALLS, compact, interpolates, literalValue, placeOf } from "./queries.ts";
import { variableName } from "./syntax.ts";

export type PhpAssignedValue = {
  kind: "string" | "number" | "boolean" | "null" | "interpolated" | "concatenation" | "call" | "identifier" | "other";
  text: string;
  string?: string;
};
export type PhpAssignmentEntry = {
  kind: "variable" | "property" | "constant" | "key";
  target: string;
  name: string;
  value: PhpAssignedValue;
  line: number;
  column: number;
};

type Target = { kind: PhpAssignmentEntry["kind"]; node: Node; name: string };

const SOURCES = ["assignment_expression", "const_element", "property_element", "property_promotion_parameter", "function_call_expression", "array_element_initializer"];
const NUMBERS = new Set(["integer", "float"]);

const isConcatenation = (node: Node): boolean => node.type === "binary_expression" && node.childForFieldName("operator")?.text === ".";
const significant = (node: Node): Node[] => node.namedChildren.filter((child) => child.type !== "comment");

/** The value of a quoted string or numeric literal, or of a `.` concatenation of only those. */
function joined(node: Node): string | undefined {
  if (!isConcatenation(node)) {
    const value = literalValue(node);
    return value === undefined ? undefined : String(value);
  }
  const left = joined(node.childForFieldName("left")!);
  const right = joined(node.childForFieldName("right")!);
  return left === undefined || right === undefined ? undefined : left + right;
}

/** The value kind by syntax alone: a named constant is never resolved (A-231). */
export function classify(node: Node): PhpAssignedValue {
  const text = node.text;
  switch (node.type) {
    case "string":
    case "encapsed_string": {
      const value = literalValue(node);
      return value === undefined ? { kind: "interpolated", text } : { kind: "string", text, string: String(value) };
    }
    case "integer":
    case "float":
      return { kind: "number", text };
    case "unary_op_expression": {
      const sign = node.children[0]!.type;
      return (sign === "-" || sign === "+") && NUMBERS.has(node.childForFieldName("argument")?.type ?? "") ? { kind: "number", text } : { kind: "other", text };
    }
    case "boolean":
      return { kind: "boolean", text };
    case "null":
      return { kind: "null", text };
    case "heredoc":
    case "nowdoc": {
      const value = literalValue(node);
      if (value !== undefined) return { kind: "string", text, string: String(value) };
      return { kind: node.type === "heredoc" && interpolates(node) ? "interpolated" : "other", text };
    }
    case "binary_expression": {
      const value = isConcatenation(node) ? joined(node) : undefined;
      if (value !== undefined) return { kind: "string", text, string: value };
      return { kind: isConcatenation(node) ? "concatenation" : "other", text };
    }
    case "variable_name":
    case "name":
    case "qualified_name":
      return { kind: "identifier", text };
    default:
      return { kind: CALLS.includes(node.type) ? "call" : "other", text };
  }
}

/** The key of an array element: the literal's value when it is one, else its text. */
const keyName = (node: Node): string => String(literalValue(node) ?? node.text);

/** The target of each slot of a destructuring list: the node after `=>` when keyed; a skipped slot has none. */
function slots(list: Node): Node[] {
  const found: Node[] = [];
  let slot: Node | undefined;
  for (const child of list.children) {
    if (child.type === "," || child.type === "]" || child.type === ")") {
      if (slot !== undefined) found.push(slot);
      slot = undefined;
    } else if (child.isNamed && child.type !== "comment") {
      slot = child;
    }
  }
  return found;
}

/** What an assignment to `node` assigns: a variable, a property, an element, or each target of a destructuring. */
function targetsOf(node: Node): Target[] {
  switch (node.type) {
    case "variable_name":
      return [{ kind: "variable", node, name: variableName(node) }];
    case "member_access_expression":
      return [{ kind: "property", node, name: node.childForFieldName("name")!.text }];
    case "scoped_property_access_expression":
      return [{ kind: "property", node, name: variableName(node.childForFieldName("name")!) }];
    case "subscript_expression": {
      const index = significant(node)[1];
      return index === undefined ? [] : [{ kind: "key", node, name: keyName(index) }];
    }
    case "list_literal":
      return slots(node).flatMap(targetsOf);
    default:
      return [];
  }
}

/** What `define('NAME', value)` defines; `plain` is false unless it has exactly the two positional arguments PHP 8 reads. */
export function defineOf(call: Node): { constant: Node; name: string; value: Node; plain: boolean } | undefined {
  if (call.type !== "function_call_expression") return undefined;
  const target = call.childForFieldName("function")!;
  if (compact(target.text).toLowerCase().replace(/^\\/, "") !== "define" || !["name", "qualified_name"].includes(target.type)) return undefined;
  const given = significant(call.childForFieldName("arguments")!);
  const [constant, value] = given.map((argument) => argument.namedChildren.at(-1)!);
  const name = constant === undefined ? undefined : literalValue(constant);
  if (typeof name !== "string" || value === undefined) return undefined;
  return { constant: constant!, name, value, plain: given.length === 2 && given.every((argument) => argument.childForFieldName("name") === null) };
}

function entriesOf(node: Node): PhpAssignmentEntry[] {
  const entry = ({ kind, node: at, name }: Target, value: Node): PhpAssignmentEntry => ({ kind, target: at.text, name, value: classify(value), ...placeOf(at) });
  switch (node.type) {
    case "assignment_expression": {
      const value = node.childForFieldName("right")!;
      return targetsOf(node.childForFieldName("left")!).map((target) => entry(target, value));
    }
    case "const_element": {
      const [name, ...rest] = significant(node);
      const value = rest.at(-1);
      return value === undefined ? [] : [entry({ kind: "constant", node: name!, name: name!.text }, value)];
    }
    case "property_element":
    case "property_promotion_parameter": {
      const value = node.childForFieldName("default_value");
      const name = node.childForFieldName("name")!;
      return value === null ? [] : [entry({ kind: "property", node: name, name: variableName(name) }, value)];
    }
    case "array_element_initializer": {
      const [key, value] = significant(node);
      if (value === undefined || value.type === "by_ref" || !node.children.some((child) => child.type === "=>")) return [];
      return [entry({ kind: "key", node: key!, name: keyName(key!) }, value)];
    }
    default: {
      const define = defineOf(node);
      return define === undefined ? [] : [entry({ kind: "constant", node: define.constant, name: define.name }, define.value)];
    }
  }
}

/** Every value the file assigns to a variable, a property, a constant or a key, in the order a walk meets the targets (A-230, A-231). */
export function getAssignments(ast: PhpDocument): PhpAssignmentEntry[] {
  return withTree(ast.text, (root) => root.descendantsOfType(SOURCES).flatMap((node) => entriesOf(node!)));
}
