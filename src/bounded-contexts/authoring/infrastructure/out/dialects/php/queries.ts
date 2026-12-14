import type { Node } from "web-tree-sitter";
import { withTree, type PhpDocument } from "./ast.ts";
import { TYPE_DECLARATIONS, statements, topLevelTypes, variableName } from "./syntax.ts";

export type PhpReadValue = { text: string; constant: boolean; value?: string | number; name?: string };
export type PhpCallEntry = { callee: string; line: number; column: number; args: PhpReadValue[] };
export type PhpUseEntry = { name: string; alias?: string; kind: "class" | "function" | "const"; namespace: string; line: number; column: number };
export type PhpMemberEntry = {
  name: string;
  kind: "constant" | "property" | "method" | "case";
  type?: string;
  modifiers: string[];
  attributes: string[];
  line: number;
  column: number;
};
export type PhpTypeEntry = {
  name: string;
  namespace: string;
  kind: "class" | "interface" | "trait" | "enum";
  modifiers: string[];
  attributes: string[];
  extends: string[];
  implements: string[];
  traits: string[];
  members: PhpMemberEntry[];
  line: number;
  column: number;
};

type Reader = (node: Node) => PhpReadValue;

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", v: "\v", e: "\x1b", f: "\f", "\\": "\\", $: "$", '"': '"' };
const CALLS = [
  "function_call_expression",
  "member_call_expression",
  "nullsafe_member_call_expression",
  "scoped_call_expression",
  "object_creation_expression",
];

export function placeOf(node: Node): { line: number; column: number } {
  return { line: node.startPosition.row + 1, column: node.startPosition.column + 1 };
}

/** The value of a double-quoted string body, as PHP decodes its escapes; an unknown escape keeps its backslash. */
function decode(body: string): string {
  return body.replace(/\\(u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/gs, (escape: string, code: string) => {
    if (/^u\{/.test(code)) {
      const point = parseInt(code.slice(2, -1), 16);
      return point <= 0x10ffff ? String.fromCodePoint(point) : escape;
    }
    if (/^x[0-9a-fA-F]/.test(code)) return String.fromCharCode(parseInt(code.slice(1), 16));
    if (/^[0-7]/.test(code)) return String.fromCharCode(parseInt(code, 8) & 0xff);
    return ESCAPES[code] ?? escape;
  });
}

// A heredoc or nowdoc is not read: its value depends on the indentation of its closing marker.
function literalValue(node: Node): string | number | undefined {
  switch (node.type) {
    case "string":
      return node.text.replace(/^[bB]?'|'$/g, "").replace(/\\(['\\])/g, "$1");
    case "encapsed_string":
      if (!node.namedChildren.every((child) => child.type === "string_content" || child.type === "escape_sequence")) return undefined;
      return decode(node.text.replace(/^[bB]?"|"$/g, ""));
    case "integer": {
      const digits = node.text.replaceAll("_", "");
      if (/^0[0-7]+$/.test(digits)) return parseInt(digits, 8);
      if (/^0[oO]/.test(digits)) return parseInt(digits.slice(2), 8);
      return Number(digits);
    }
    case "float":
      return Number(node.text.replaceAll("_", ""));
    default:
      return undefined;
  }
}

/** The type declaration that holds `node`, or `undefined` outside any type. */
function enclosingType(node: Node): Node | undefined {
  for (let at = node.parent; at !== null; at = at.parent) if (TYPE_DECLARATIONS.has(at.type)) return at;
  return undefined;
}

/**
 * The initializer of every `const` of the file, keyed by scope and name: `:NAME` for a constant
 * declared outside any type, `<type id>:NAME` for one of a type. The first declaration of a name wins.
 */
function constants(root: Node): Map<string, Node> {
  const found = new Map<string, Node>();
  for (const element of root.descendantsOfType("const_element")) {
    const [name, ...rest] = element!.namedChildren;
    const initializer = rest.at(-1);
    const key = `${enclosingType(element!)?.id ?? ""}:${name?.text}`;
    if (name !== undefined && initializer !== undefined && !found.has(key)) found.set(key, initializer);
  }
  return found;
}

/** The scoped key a bare name or `self::NAME` / `static::NAME` refers to. */
function constantKey(node: Node): string | undefined {
  if (node.type === "name") return `:${node.text}`;
  if (node.type !== "class_constant_access_expression") return undefined;
  const scope = node.namedChildren[0];
  const type = enclosingType(node);
  if (scope?.type !== "relative_scope" || scope.text === "parent" || type === undefined) return undefined;
  return `${type.id}:${node.namedChildren.at(-1)?.text}`;
}

function reader(root: Node): Reader {
  const consts = constants(root);

  function resolve(node: Node, followed: Set<string> = new Set()): Node {
    const key = constantKey(node);
    if (key === undefined || followed.has(key)) return node;
    const initializer = consts.get(key);
    if (initializer === undefined) return node;
    followed.add(key);
    return resolve(initializer, followed);
  }

  // `seen` holds the resolved nodes being expanded, so a value that leads back to itself is not constant.
  function isConstant(node: Node, seen: Set<number>): boolean {
    const value = resolve(node);
    if (seen.has(value.id)) return false;
    seen.add(value.id);
    try {
      if (literalValue(value) !== undefined) return true;
      if (value.type === "parenthesized_expression") return value.namedChildren.length === 1 && isConstant(value.namedChildren[0]!, seen);
      if (value.type === "binary_expression" && value.childForFieldName("operator")?.text === ".") {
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

/** Runs `fn` over a fresh tree of the document with a reader of PHP values (A-200). */
export function withValues<T>(doc: PhpDocument, fn: (root: Node, read: Reader) => T): T {
  return withTree(doc.text, (root) => fn(root, reader(root)));
}

/** The argument list of a call or `new`, null when a `new` has none. */
function argumentList(node: Node): Node | null {
  if (node.type !== "object_creation_expression") return node.childForFieldName("arguments");
  const target = node.namedChildren.find((child) => child.type !== "attribute_list") ?? null;
  if (target?.type === "anonymous_class") return target.namedChildren.find((child) => child.type === "arguments") ?? null;
  return node.namedChildren.find((child) => child.type === "arguments") ?? null;
}

/** The callee as written before the argument list: the class of a `new`, `class` for an anonymous class (A-201). */
export function calleeOf(node: Node): string {
  if (node.type === "object_creation_expression") {
    const target = node.namedChildren.find((child) => child.type !== "arguments" && child.type !== "attribute_list");
    return target === undefined || target.type === "anonymous_class" ? "class" : target.text;
  }
  const list = node.childForFieldName("arguments")!;
  return node.text.slice(0, list.startIndex - node.startIndex).trimEnd();
}

/** The read value of each argument, plus `name` for a named one; a spread argument is not constant. */
export function argumentsOf(node: Node, read: Reader): PhpReadValue[] {
  return (argumentList(node)?.namedChildren ?? [])
    .filter((argument) => argument.type === "argument")
    .map((argument) => {
      const name = argument.childForFieldName("name");
      const value = argument.namedChildren.filter((child) => child.id !== name?.id && child.type !== "comment").at(-1)!;
      return { ...(name !== null && { name: name.text }), ...read(value) };
    });
}

/** Every function call, method call, static call and `new` whose callee is written as `callee`, or every one when omitted (A-201). */
export function calls(ast: PhpDocument, callee?: string): PhpCallEntry[] {
  return withValues(ast, (root, read) =>
    root.descendantsOfType(CALLS).flatMap((node) => {
      const found = calleeOf(node!);
      if (callee !== undefined && found !== callee) return [];
      return [{ callee: found, ...placeOf(node!), args: argumentsOf(node!, read) }];
    })
  );
}

const withoutLeadingSlash = (name: string): string => name.replace(/\s+/g, "").replace(/^\\/, "");

/** The kind a use statement or one of its clauses imports. */
function useKind(node: Node): PhpUseEntry["kind"] | undefined {
  const keyword = node.childForFieldName("type")?.text ?? node.children.find((child) => child.text === "function" || child.text === "const")?.text;
  return keyword === "function" || keyword === "const" ? keyword : undefined;
}

/** Each name a use statement imports, as `{ name, alias?, kind, node }`, with a group's prefix joined (A-202). */
export function usesOf(statement: Node): { name: string; alias?: string; kind: PhpUseEntry["kind"]; node: Node }[] {
  const group = statement.childForFieldName("body");
  const prefix = group === null ? "" : `${withoutLeadingSlash(statement.namedChildren.find((child) => child.type === "namespace_name")?.text ?? "")}\\`;
  const clauses = (group ?? statement).namedChildren.filter((child) => child.type === "namespace_use_clause");
  return clauses.map((clause) => {
    const alias = clause.childForFieldName("alias");
    const target = clause.namedChildren.find((child) => child.id !== alias?.id)!;
    return {
      name: prefix + withoutLeadingSlash(target.text),
      ...(alias !== null && { alias: alias.text }),
      kind: useKind(clause) ?? useKind(statement) ?? "class",
      node: target,
    };
  });
}

/** Every name the use statements of the file import, with the namespace whose code the statement belongs to (A-202). */
export function getUses(ast: PhpDocument): PhpUseEntry[] {
  return withTree(ast.text, (root) =>
    statements(root)
      .filter((statement) => statement.node.type === "namespace_use_declaration")
      .flatMap((statement) =>
        usesOf(statement.node).map(({ name, alias, kind, node }) => ({
          name,
          ...(alias !== undefined && { alias }),
          kind,
          namespace: statement.namespace,
          ...placeOf(node),
        }))
      )
  );
}

const KINDS: Record<string, PhpTypeEntry["kind"]> = {
  class_declaration: "class",
  interface_declaration: "interface",
  trait_declaration: "trait",
  enum_declaration: "enum",
};

// `&` before a method name is a `reference_modifier` in the grammar, but it marks a return by reference.
const modifiersOf = (node: Node): string[] =>
  node.namedChildren.filter((child) => child.type.endsWith("_modifier") && child.type !== "reference_modifier").map((child) => child.text);
const attributesOf = (node: Node): string[] =>
  (node.childForFieldName("attributes")?.namedChildren ?? []).flatMap((group) => group.namedChildren.filter((child) => child.type === "attribute").map((attribute) => attribute.text));
const namesIn = (node: Node | undefined): string[] => (node?.namedChildren ?? []).filter((child) => child.type !== "comment").map((child) => child.text);

function member(node: Node, name: string, kind: PhpMemberEntry["kind"], at: Node, type?: Node | null): PhpMemberEntry {
  return { name, kind, ...(type != null && { type: type.text }), modifiers: modifiersOf(node), attributes: attributesOf(node), ...placeOf(at) };
}

function membersOf(node: Node): PhpMemberEntry[] {
  switch (node.type) {
    case "const_declaration":
      return node.namedChildren
        .filter((child) => child.type === "const_element")
        .map((element) => member(node, element.namedChildren[0]!.text, "constant", element.namedChildren[0]!, node.childForFieldName("type")));
    case "property_declaration":
      return node.namedChildren
        .filter((child) => child.type === "property_element")
        .map((element) => {
          const name = element.childForFieldName("name")!;
          return member(node, variableName(name), "property", name, node.childForFieldName("type"));
        });
    case "method_declaration": {
      const name = node.childForFieldName("name")!;
      const promoted = (node.childForFieldName("parameters")?.namedChildren ?? [])
        .filter((parameter) => parameter.type === "property_promotion_parameter")
        .map((parameter) => {
          const variable = parameter.childForFieldName("name")!;
          return member(parameter, variableName(variable), "property", variable, parameter.childForFieldName("type"));
        });
      return [member(node, name.text, "method", name, node.childForFieldName("return_type")), ...promoted];
    }
    case "enum_case": {
      const name = node.childForFieldName("name")!;
      return [member(node, name.text, "case", name)];
    }
    default:
      return [];
  }
}

/** Every class, interface, trait and enum at the top level or in a namespace, with its namespace, attributes, parents, traits and members (A-203). */
export function getTypes(ast: PhpDocument): PhpTypeEntry[] {
  return withTree(ast.text, (root) =>
    topLevelTypes(root).map(({ node, namespace }) => {
      const name = node.childForFieldName("name")!;
      const body = node.childForFieldName("body")?.namedChildren ?? [];
      return {
        name: name.text,
        namespace,
        kind: KINDS[node.type]!,
        modifiers: modifiersOf(node),
        attributes: attributesOf(node),
        extends: namesIn(node.namedChildren.find((child) => child.type === "base_clause")),
        implements: namesIn(node.namedChildren.find((child) => child.type === "class_interface_clause")),
        traits: body.filter((child) => child.type === "use_declaration").flatMap((use) => use.namedChildren.filter((child) => child.type === "name" || child.type === "qualified_name").map((child) => child.text)),
        members: body.flatMap(membersOf),
        ...placeOf(name),
      };
    })
  );
}
