import type { Node } from "web-tree-sitter";
import { withTree, type CsharpDocument } from "./ast.ts";
import { directive } from "./ops.ts";
import { topLevelTypes } from "./syntax.ts";

export type ReadValue = { text: string; constant: boolean; value?: string | number; name?: string };
export type CallEntry = { callee: string; typeArguments: string[]; line: number; column: number; args: ReadValue[] };
export type UsingEntry = { namespace: string; alias?: string; global: boolean; static: boolean; line: number; column: number };
export type MemberEntry = {
  name: string;
  kind: "field" | "property" | "method" | "constructor" | "event" | "indexer" | "operator" | "type";
  type?: string;
  modifiers: string[];
  attributes: string[];
  line: number;
  column: number;
};
export type TypeEntry = {
  name: string;
  kind: "class" | "record" | "struct" | "interface";
  modifiers: string[];
  attributes: string[];
  bases: string[];
  parameters: { name: string; type: string }[];
  members: MemberEntry[];
  line: number;
  column: number;
};

type Reader = (node: Node) => ReadValue;

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0", a: "\x07", b: "\b", f: "\f", v: "\v" };
const NOT_EXPRESSION: ReadonlySet<string> = new Set(["interpolation_brace", "interpolation_alignment_clause", "interpolation_format_clause"]);

export function placeOf(node: Node): { line: number; column: number } {
  return { line: node.startPosition.row + 1, column: node.startPosition.column + 1 };
}

function decode(body: string): string {
  return body.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|x[0-9a-fA-F]{1,4}|.)/gs, (_, escape: string) => {
    if (escape.length > 1) return String.fromCodePoint(parseInt(escape.slice(1), 16));
    return ESCAPES[escape] ?? escape;
  });
}

function literalValue(node: Node): string | number | undefined {
  switch (node.type) {
    case "string_literal":
      return decode(node.text.slice(1, -1));
    case "verbatim_string_literal":
      return node.text.slice(2, -1).replaceAll('""', '"');
    case "raw_string_literal":
      return node.namedChildren.find((child) => child.type === "raw_string_content")?.text ?? "";
    case "integer_literal":
      return Number(node.text.replaceAll("_", "").replace(/[uUlL]+$/, ""));
    case "real_literal":
      return Number(node.text.replaceAll("_", "").replace(/[fFdDmM]$/, ""));
    default:
      return undefined;
  }
}

/** The initializer of every `const` local and `const` field of the file by name; the first declaration of a name wins. */
function constants(root: Node): Map<string, Node> {
  const found = new Map<string, Node>();
  for (const declaration of root.descendantsOfType(["local_declaration_statement", "field_declaration"])) {
    if (!declaration!.children.some((child) => child.type === "modifier" && child.text === "const")) continue;
    for (const declarator of declaration!.descendantsOfType("variable_declarator")) {
      const name = declarator!.childForFieldName("name")!;
      const initializer = declarator!.namedChildren.find((child) => child.id !== name.id);
      if (initializer !== undefined && !found.has(name.text)) found.set(name.text, initializer);
    }
  }
  return found;
}

function reader(root: Node): Reader {
  const consts = constants(root);

  function resolve(node: Node, followed: Set<string> = new Set()): Node {
    if (node.type !== "identifier" || followed.has(node.text)) return node;
    const initializer = consts.get(node.text);
    if (initializer === undefined) return node;
    followed.add(node.text);
    return resolve(initializer, followed);
  }

  // `seen` holds the resolved nodes being expanded, so a value that leads back to itself is not constant.
  function isConstant(node: Node, seen: Set<number>): boolean {
    const value = resolve(node);
    if (seen.has(value.id)) return false;
    seen.add(value.id);
    try {
      if (literalValue(value) !== undefined) return true;
      if (value.type === "interpolated_string_expression") {
        return value.namedChildren
          .filter((child) => child.type === "interpolation")
          .every((child) => {
            const expression = child.namedChildren.find((part) => !NOT_EXPRESSION.has(part.type));
            return expression !== undefined && isConstant(expression, seen);
          });
      }
      if (value.type === "binary_expression" && value.children.some((child) => !child.isNamed && child.text === "+")) {
        return isConstant(value.childForFieldName("left")!, seen) && isConstant(value.childForFieldName("right")!, seen);
      }
      return false;
    } finally {
      seen.delete(value.id);
    }
  }

  return (node) => {
    const value = literalValue(resolve(node));
    return { text: node.text, constant: isConstant(node, new Set()), ...(value !== undefined && { value }) };
  };
}

/** Runs `fn` over a fresh tree of the document with a reader of C# values (A-150). */
export function withValues<T>(doc: CsharpDocument, fn: (root: Node, read: Reader) => T): T {
  return withTree(doc.text, (root) => fn(root, reader(root)));
}

/** The callee of an invocation or object creation as written without its type arguments, and those type arguments (A-151). */
export function calleeOf(node: Node): { callee: string; typeArguments: string[] } {
  const target = node.childForFieldName(node.type === "invocation_expression" ? "function" : "type")!;
  const lists = target.type === "type_argument_list" ? [target] : target.descendantsOfType("type_argument_list");
  let callee = target.text;
  for (const list of [...lists].reverse()) {
    callee = callee.slice(0, list!.startIndex - target.startIndex) + callee.slice(list!.endIndex - target.startIndex);
  }
  return { callee, typeArguments: lists.at(-1)?.namedChildren.map((type) => type.text) ?? [] };
}

/** Every invocation and `new` expression whose callee is written as `callee`, or every one when omitted (A-151). */
export function calls(ast: CsharpDocument, callee?: string): CallEntry[] {
  return withValues(ast, (root, read) =>
    root.descendantsOfType(["invocation_expression", "object_creation_expression"]).flatMap((node) => {
      const found = calleeOf(node!);
      if (callee !== undefined && found.callee !== callee) return [];
      return [{ ...found, ...placeOf(node!), args: argumentsOf(node!, read) }];
    })
  );
}

/** The read value of each argument of an invocation or object creation, plus `name` for a named one. */
export function argumentsOf(node: Node, read: Reader): ReadValue[] {
  const list = node.childForFieldName("arguments");
  return (list?.namedChildren ?? [])
    .filter((argument) => argument.type === "argument")
    .map((argument) => {
      const name = argument.childForFieldName("name");
      // `this` and `base` are anonymous nodes, so an argument holding one has no named value child.
      const value = argument.namedChildren.filter((child) => child.id !== name?.id).at(-1) ?? argument.children.at(-1)!;
      return { ...(name !== null && { name: name.text }), ...read(value) };
    });
}

/** Every using directive of the file, inside a block namespace too (A-152). */
export function getUsings(ast: CsharpDocument): UsingEntry[] {
  return withTree(ast.text, (root) =>
    root.descendantsOfType("using_directive").map((node) => {
      const using = directive(node!);
      return {
        namespace: using.target,
        ...(using.alias !== undefined && { alias: using.alias }),
        global: using.global,
        static: using.static,
        ...placeOf(node!),
      };
    })
  );
}

const KINDS: Record<string, TypeEntry["kind"]> = {
  class_declaration: "class",
  record_declaration: "record",
  struct_declaration: "struct",
  interface_declaration: "interface",
};
const NESTED_TYPES: ReadonlySet<string> = new Set([...Object.keys(KINDS), "enum_declaration", "delegate_declaration"]);

const modifiersOf = (node: Node): string[] => node.children.filter((child) => child.type === "modifier").map((child) => child.text);
const attributesOf = (node: Node): string[] =>
  node.children.filter((child) => child.type === "attribute_list").flatMap((list) => list.namedChildren.filter((child) => child.type === "attribute").map((attribute) => attribute.text));

function member(node: Node, name: string, kind: MemberEntry["kind"], at: Node, type?: Node | null): MemberEntry {
  return { name, kind, ...(type != null && { type: type.text }), modifiers: modifiersOf(node), attributes: attributesOf(node), ...placeOf(at) };
}

function membersOf(node: Node, typeName: string): MemberEntry[] {
  switch (node.type) {
    case "field_declaration":
    case "event_field_declaration": {
      const declaration = node.namedChildren.find((child) => child.type === "variable_declaration")!;
      const type = declaration.childForFieldName("type");
      const kind = node.type === "field_declaration" ? "field" : "event";
      return declaration.namedChildren
        .filter((child) => child.type === "variable_declarator")
        .map((declarator) => {
          const name = declarator.childForFieldName("name")!;
          return member(node, name.text, kind, name, type);
        });
    }
    case "property_declaration":
    case "event_declaration": {
      const name = node.childForFieldName("name")!;
      return [member(node, name.text, node.type === "property_declaration" ? "property" : "event", name, node.childForFieldName("type"))];
    }
    case "method_declaration": {
      const name = node.childForFieldName("name")!;
      return [member(node, name.text, "method", name, node.childForFieldName("returns"))];
    }
    case "constructor_declaration":
      return [member(node, typeName, "constructor", node.childForFieldName("name")!)];
    case "indexer_declaration":
      return [member(node, "this", "indexer", node.children.find((child) => child.type === "this") ?? node, node.childForFieldName("type"))];
    case "operator_declaration": {
      const keyword = node.children.findIndex((child) => child.type === "operator");
      return [member(node, `operator${node.children[keyword + 1]!.text}`, "operator", node.children[keyword]!, node.childForFieldName("type"))];
    }
    case "conversion_operator_declaration": {
      const type = node.childForFieldName("type");
      return [member(node, `operator ${type?.text ?? ""}`.trimEnd(), "operator", node.children.find((child) => child.type === "operator") ?? node, type)];
    }
    default:
      if (!NESTED_TYPES.has(node.type)) return [];
      return [member(node, node.childForFieldName("name")!.text, "type", node.childForFieldName("name")!)];
  }
}

/** Every class, record, struct and interface at the top level or in a namespace, with its attributes, bases, parameters and members (A-153). */
export function getTypes(ast: CsharpDocument): TypeEntry[] {
  return withTree(ast.text, (root) =>
    topLevelTypes(root).map((node) => {
      const name = node.childForFieldName("name")!;
      const parameters = node.children.find((child) => child.type === "parameter_list");
      return {
        name: name.text,
        kind: KINDS[node.type]!,
        modifiers: modifiersOf(node),
        attributes: attributesOf(node),
        bases: node.children.find((child) => child.type === "base_list")?.namedChildren.filter((base) => base.type !== "comment").map((base) => base.text) ?? [],
        parameters: (parameters?.namedChildren ?? [])
          .filter((parameter) => parameter.type === "parameter")
          .map((parameter) => ({ name: parameter.childForFieldName("name")!.text, type: parameter.childForFieldName("type")?.text ?? "" })),
        members: (node.childForFieldName("body")?.namedChildren ?? []).flatMap((child) => membersOf(child, name.text)),
        ...placeOf(name),
      };
    })
  );
}
